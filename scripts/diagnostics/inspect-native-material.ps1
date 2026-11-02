#Requires -Version 7.0
<#
.SYNOPSIS
Read native FlowHub HWND material configuration without changing any windows.
.DESCRIPTION
Enumerates only top-level windows owned by flowhub.exe. Reads DWM backdrop,
dark-mode, cloaking, visibility, bounds and styles. No UI activation, messages,
style writes, settings writes, or process restarts are performed.
Backdrop values: 0=Auto, 1=None, 2=MainWindow (Mica), 3=TransientWindow (Acrylic),
4=TabbedWindow (Mica Alt). A successful read proves configuration, not pixels.
.EXAMPLE
pwsh -NoProfile -File scripts/diagnostics/inspect-native-material.ps1
.EXAMPLE
pwsh -NoProfile -File scripts/diagnostics/inspect-native-material.ps1 -ProcessId 1234
#>
[CmdletBinding()]
param([ValidateRange(1, 2147483647)][Nullable[int]]$ProcessId)
$ErrorActionPreference = 'Stop'
$taskProcesses = if ($PSBoundParameters.ContainsKey('ProcessId')) {
    @(Get-Process -Id $ProcessId)
} else { @(Get-Process -Name flowhub -ErrorAction SilentlyContinue) }
if ($taskProcesses | Where-Object { $_.ProcessName -ine 'flowhub' }) { throw 'Only flowhub.exe may be inspected.' }
if (-not ('FlowHub.Diagnostics.MaterialProbe' -as [type])) {
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
namespace FlowHub.Diagnostics {
  public sealed class AttributeValue { public int HResult; public int? Value; }
  public sealed class MaterialWindow {
    public uint ProcessId; public string Hwnd; public string Role; public string ClassName;
    public bool Visible; public bool Minimized; public string Style; public string ExtendedStyle;
    public int X; public int Y; public int Width; public int Height;
    public bool ClientReadSucceeded; public uint Dpi;
    public int ClientX; public int ClientY; public int ClientWidth; public int ClientHeight;
    public AttributeValue SystemBackdrop; public AttributeValue ImmersiveDark; public AttributeValue Cloaked;
  }
  public static class MaterialProbe {
    private delegate bool EnumCallback(IntPtr hwnd, IntPtr extra);
    [StructLayout(LayoutKind.Sequential)] private struct RECT { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] private struct POINT { public int X, Y; }
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumCallback cb, IntPtr extra);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetWindowTextW(IntPtr hwnd, StringBuilder value, int max);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetClassNameW(IntPtr hwnd, StringBuilder value, int max);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
    [DllImport("user32.dll")] private static extern bool GetClientRect(IntPtr hwnd, out RECT rect);
    [DllImport("user32.dll")] private static extern bool ClientToScreen(IntPtr hwnd, ref POINT point);
    [DllImport("user32.dll")] private static extern uint GetDpiForWindow(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] private static extern IntPtr GetWindowLongPtrW(IntPtr hwnd, int index);
    [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out int value, int size);
    private static AttributeValue Read(IntPtr hwnd, int attribute) {
      int value; int result=DwmGetWindowAttribute(hwnd,attribute,out value,sizeof(int));
      return new AttributeValue { HResult=result, Value=result==0?(int?)value:null };
    }
    public static MaterialWindow[] Inspect(uint[] pids) {
      var targets=new HashSet<uint>(pids); var windows=new List<MaterialWindow>();
      var previousDpi=SetThreadDpiAwarenessContext(new IntPtr(-4));
      try {
      EnumWindows(delegate(IntPtr hwnd, IntPtr extra) {
        uint pid; GetWindowThreadProcessId(hwnd,out pid); if(!targets.Contains(pid))return true;
        var title=new StringBuilder(256); GetWindowTextW(hwnd,title,title.Capacity);
        string role=title.ToString()=="FlowHub"?"main":title.ToString()=="FlowHub 工作台"?"workbench":title.ToString()=="FlowHub 快速卡片"?"quick-cards":title.ToString()=="FlowHub 系统监控"?"system-monitor":null;
        if(role==null)return true;
        var klass=new StringBuilder(128); GetClassNameW(hwnd,klass,klass.Capacity);
        RECT rect; GetWindowRect(hwnd,out rect);
        RECT client; var origin=new POINT();
        bool clientRead=GetClientRect(hwnd,out client) && ClientToScreen(hwnd,ref origin);
        windows.Add(new MaterialWindow { ProcessId=pid,Hwnd="0x"+hwnd.ToInt64().ToString("X"),Role=role,ClassName=klass.ToString(),Visible=IsWindowVisible(hwnd),Minimized=IsIconic(hwnd),Style="0x"+GetWindowLongPtrW(hwnd,-16).ToInt64().ToString("X"),ExtendedStyle="0x"+GetWindowLongPtrW(hwnd,-20).ToInt64().ToString("X"),X=rect.Left,Y=rect.Top,Width=rect.Right-rect.Left,Height=rect.Bottom-rect.Top,ClientReadSucceeded=clientRead,Dpi=GetDpiForWindow(hwnd),ClientX=origin.X,ClientY=origin.Y,ClientWidth=client.Right-client.Left,ClientHeight=client.Bottom-client.Top,SystemBackdrop=Read(hwnd,38),ImmersiveDark=Read(hwnd,20),Cloaked=Read(hwnd,14) });
        return true;
      },IntPtr.Zero);
      } finally {
        if(previousDpi!=IntPtr.Zero) SetThreadDpiAwarenessContext(previousDpi);
      }
      return windows.ToArray();
    }
  }
}
'@
}
$taskOs = Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
$taskPersonalize = Get-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize'
[pscustomobject]@{
    CapturedAtUtc = [DateTime]::UtcNow.ToString('o')
    Mode = 'read-only; DWM configuration is not proof of rendered material'
    OsBuild = '{0}.{1}' -f $taskOs.CurrentBuild,$taskOs.UBR
    EnableTransparency = $taskPersonalize.EnableTransparency
    AppsUseLightTheme = $taskPersonalize.AppsUseLightTheme
    Processes = @($taskProcesses | ForEach-Object {
        [pscustomobject]@{ ProcessId=$_.Id; Path=$_.Path; Started=$_.StartTime; ExecutableModified=(Get-Item -LiteralPath $_.Path).LastWriteTime }
    })
    Windows = [FlowHub.Diagnostics.MaterialProbe]::Inspect([uint32[]]@($taskProcesses | ForEach-Object { $_.Id }))
} | ConvertTo-Json -Depth 5
