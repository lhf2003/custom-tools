#Requires -Version 7.0
<#
.SYNOPSIS
读取 FlowHub 窗口与各显示器任务栏的原生几何信息，输出 JSON 验收证据。
.DESCRIPTION
默认只检查名为 flowhub 的进程；ProcessId 可限定其中一个实例。
窗口枚举及 GetWindowRect 在当前线程 PMv2 上下文中完成，输出物理屏幕像素。
附带常驻入口的同级 Z 序、客户区/子窗口、DWM cloaked、中心命中祖先链和只读裁切区域。
同时读取启用状态、窗口类样式和 layered/transparent 标志，识别原生 FlowHubResidentNative 入口。
SiblingClippingPass 只判断可见窗口的 GDI 兄弟裁切区，最终屏幕像素仍需另行确认。
只读取已确认属于 FlowHub 的固定窗口标题来识别 main/workbench/resident，
不输出标题，不读取其他应用内容，不截图、不发送消息、不激活或移动窗口。
SetThreadDpiAwarenessContext 只临时设置本探针线程，结束时恢复。
.EXAMPLE
pwsh -NoProfile -File scripts/diagnostics/inspect-workbench.ps1
.EXAMPLE
pwsh -NoProfile -File scripts/diagnostics/inspect-workbench.ps1 -ProcessId 45624
.EXAMPLE
pwsh -NoProfile -File scripts/diagnostics/inspect-workbench.ps1 -ProcessId 45624 > "$env:TEMP/flowhub-workbench-evidence.json"
#>
[CmdletBinding()]
param(
    [ValidateRange(1, 2147483647)]
    [Nullable[int]]$ProcessId
)

$ErrorActionPreference = 'Stop'
if (-not [Environment]::Is64BitProcess) {
    throw '请使用 64 位 PowerShell 运行此原生窗口探针。'
}

if ($PSBoundParameters.ContainsKey('ProcessId')) {
    $flowhubProcesses = @(Get-Process -Id $ProcessId -ErrorAction Stop)
    if ($flowhubProcesses[0].ProcessName -ine 'flowhub') {
        throw 'ProcessId 必须属于 FlowHub；本探针不检查其他应用。'
    }
} else {
    $flowhubProcesses = @(Get-Process -Name 'flowhub' -ErrorAction SilentlyContinue)
}

if (-not ('FlowHub.Diagnostics.NativeWindowInspection' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

namespace FlowHub.Diagnostics
{
    public sealed class PhysicalBounds
    {
        public int X;
        public int Y;
        public int Width;
        public int Height;
    }

    public sealed class WindowEvidence
    {
        public string Role;
        public string ClassName;
        public uint ProcessId;
        public string Hwnd;
        public string ParentHwnd;
        public bool WS_CHILD;
        public bool Visible;
        public bool Enabled;
        public string Style;
        public string ExtendedStyle;
        public string ClassStyle;
        public bool CS_OWNDC;
        public bool CS_CLASSDC;
        public bool WS_EX_LAYERED;
        public bool WS_EX_TRANSPARENT;
        public uint Dpi;
        public PhysicalBounds BoundsPhysical;
        public PhysicalBounds ClientBoundsPhysical;
        public int? SiblingRankFromTop;
        public int? DwmCloaked;
        public int DwmCloakedHResult;
    }

    public sealed class ClipEvidence
    {
        public string Flags;
        public bool Available;
        public int RegionKind;
        public PhysicalBounds BoundsDeviceUnits;
    }

    public sealed class ResidentEvidence
    {
        public uint ProcessId;
        public string ResidentHwnd;
        public WindowEvidence[] SiblingsTopToBottom;
        public WindowEvidence[] Descendants;
        public WindowEvidence[] CenterHitAncestorChain;
        public bool CenterHitBelongsToResident;
        public ClipEvidence WithoutSiblingClipping;
        public ClipEvidence WithSiblingClipping;
        public bool? SiblingClippingPass;
    }

    public sealed class ProcessEvidence
    {
        public uint ProcessId;
        public string[] MissingWindows;
    }

    public sealed class InspectionEvidence
    {
        public string CapturedAtUtc;
        public string CoordinateSpace = "physical-screen-pixels (PerMonitorAwareV2)";
        public string Mode = "read-only";
        public WindowEvidence MainTaskbar;
        public WindowEvidence[] Taskbars;
        public WindowEvidence[] Windows;
        public ProcessEvidence[] Processes;
        public ResidentEvidence[] Residents;
        public string[] Findings;
    }

    public static class NativeWindowInspection
    {
        [StructLayout(LayoutKind.Sequential)]
        private struct RECT { public int Left, Top, Right, Bottom; }
        [StructLayout(LayoutKind.Sequential)]
        private struct POINT { public int X, Y; }

        private delegate bool EnumCallback(IntPtr hwnd, IntPtr extra);
        [DllImport("user32.dll")]
        private static extern bool EnumWindows(EnumCallback callback, IntPtr extra);
        [DllImport("user32.dll")]
        private static extern bool EnumChildWindows(IntPtr parent, EnumCallback callback, IntPtr extra);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern IntPtr FindWindowW(string className, string title);
        [DllImport("user32.dll")]
        private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
        [DllImport("user32.dll")]
        private static extern IntPtr GetParent(IntPtr hwnd);
        [DllImport("user32.dll")]
        private static extern IntPtr GetWindow(IntPtr hwnd, uint command);
        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
        [DllImport("user32.dll")]
        private static extern bool GetClientRect(IntPtr hwnd, out RECT rect);
        [DllImport("user32.dll")]
        private static extern bool ClientToScreen(IntPtr hwnd, ref POINT point);
        [DllImport("user32.dll")]
        private static extern bool IsWindowVisible(IntPtr hwnd);
        [DllImport("user32.dll")]
        private static extern bool IsWindowEnabled(IntPtr hwnd);
        [DllImport("user32.dll")]
        private static extern IntPtr GetWindowLongPtrW(IntPtr hwnd, int index);
        [DllImport("user32.dll")]
        private static extern UIntPtr GetClassLongPtrW(IntPtr hwnd, int index);
        [DllImport("user32.dll")]
        private static extern uint GetDpiForWindow(IntPtr hwnd);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetClassNameW(IntPtr hwnd, StringBuilder name, int capacity);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetWindowTextW(IntPtr hwnd, StringBuilder text, int capacity);
        [DllImport("user32.dll", SetLastError = true)]
        private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
        [DllImport("user32.dll")]
        private static extern IntPtr WindowFromPoint(POINT point);
        [DllImport("dwmapi.dll")]
        private static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out int value, int size);
        [DllImport("user32.dll")]
        private static extern IntPtr GetDCEx(IntPtr hwnd, IntPtr region, uint flags);
        [DllImport("user32.dll")]
        private static extern int ReleaseDC(IntPtr hwnd, IntPtr dc);
        [DllImport("gdi32.dll")]
        private static extern int GetClipBox(IntPtr dc, out RECT rect);

        private static string Hex(IntPtr value)
        {
            return "0x" + value.ToInt64().ToString("X");
        }

        private static PhysicalBounds Bounds(RECT rect)
        {
            return new PhysicalBounds {
                X = rect.Left, Y = rect.Top,
                Width = rect.Right - rect.Left, Height = rect.Bottom - rect.Top
            };
        }

        private static List<IntPtr> ChildrenTopToBottom(IntPtr parent)
        {
            var handles = new List<IntPtr>();
            var seen = new HashSet<IntPtr>();
            IntPtr child = GetWindow(parent, 5); // GW_CHILD
            while (child != IntPtr.Zero && handles.Count < 128 && seen.Add(child))
            {
                handles.Add(child);
                child = GetWindow(child, 2); // GW_HWNDNEXT
            }
            return handles;
        }

        private static WindowEvidence ReadWindow(IntPtr hwnd, string role)
        {
            uint processId;
            GetWindowThreadProcessId(hwnd, out processId);
            RECT rect;
            if (!GetWindowRect(hwnd, out rect))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "Window disappeared while reading geometry.");
            long style = GetWindowLongPtrW(hwnd, -16).ToInt64();
            long extendedStyle = GetWindowLongPtrW(hwnd, -20).ToInt64();
            ulong classStyle = GetClassLongPtrW(hwnd, -26).ToUInt64(); // GCL_STYLE
            IntPtr parent = GetParent(hwnd);
            var className = new StringBuilder(128);
            GetClassNameW(hwnd, className, className.Capacity);
            RECT client;
            var origin = new POINT();
            PhysicalBounds clientBounds = null;
            if (GetClientRect(hwnd, out client) && ClientToScreen(hwnd, ref origin))
                clientBounds = new PhysicalBounds { X = origin.X, Y = origin.Y, Width = client.Right - client.Left, Height = client.Bottom - client.Top };
            int cloaked;
            int cloakedResult = DwmGetWindowAttribute(hwnd, 14, out cloaked, sizeof(int));
            int? siblingRank = null;
            if ((style & 0x40000000L) != 0 && parent != IntPtr.Zero)
            {
                int rank = ChildrenTopToBottom(parent).IndexOf(hwnd);
                if (rank >= 0) siblingRank = rank;
            }
            return new WindowEvidence {
                Role = role,
                ClassName = className.ToString(),
                ProcessId = processId,
                Hwnd = Hex(hwnd),
                ParentHwnd = Hex(parent),
                WS_CHILD = (style & 0x40000000L) != 0,
                Visible = IsWindowVisible(hwnd),
                Enabled = IsWindowEnabled(hwnd),
                Style = "0x" + style.ToString("X"),
                ExtendedStyle = "0x" + extendedStyle.ToString("X"),
                ClassStyle = "0x" + classStyle.ToString("X"),
                CS_OWNDC = (classStyle & 0x20UL) != 0,
                CS_CLASSDC = (classStyle & 0x40UL) != 0,
                WS_EX_LAYERED = (extendedStyle & 0x80000L) != 0,
                WS_EX_TRANSPARENT = (extendedStyle & 0x20L) != 0,
                Dpi = GetDpiForWindow(hwnd),
                BoundsPhysical = Bounds(rect),
                ClientBoundsPhysical = clientBounds,
                SiblingRankFromTop = siblingRank,
                DwmCloaked = cloakedResult == 0 ? (int?)cloaked : null,
                DwmCloakedHResult = cloakedResult
            };
        }

        private static void AddSnapshot(List<WindowEvidence> rows, IntPtr hwnd, string role)
        {
            try { rows.Add(ReadWindow(hwnd, role)); }
            catch (Win32Exception) { /* The window may disappear during this read-only snapshot. */ }
        }

        private static ClipEvidence ReadClip(IntPtr hwnd, uint flags)
        {
            var result = new ClipEvidence { Flags = "0x" + flags.ToString("X") };
            IntPtr dc = GetDCEx(hwnd, IntPtr.Zero, flags);
            if (dc == IntPtr.Zero) return result;
            try
            {
                RECT box;
                result.RegionKind = GetClipBox(dc, out box);
                result.Available = result.RegionKind != 0;
                result.BoundsDeviceUnits = Bounds(box);
                return result;
            }
            finally { ReleaseDC(hwnd, dc); }
        }

        private static ResidentEvidence ReadResident(IntPtr hwnd)
        {
            uint processId;
            GetWindowThreadProcessId(hwnd, out processId);
            IntPtr parent = GetParent(hwnd);
            var siblings = new List<WindowEvidence>();
            if (parent != IntPtr.Zero)
                foreach (IntPtr child in ChildrenTopToBottom(parent)) AddSnapshot(siblings, child, "sibling");
            var descendants = new List<WindowEvidence>();
            var queue = new Queue<IntPtr>(ChildrenTopToBottom(hwnd));
            var seen = new HashSet<IntPtr>();
            while (queue.Count > 0 && seen.Count < 128)
            {
                IntPtr child = queue.Dequeue();
                if (!seen.Add(child)) continue;
                AddSnapshot(descendants, child, "resident-descendant");
                foreach (IntPtr nested in ChildrenTopToBottom(child)) queue.Enqueue(nested);
            }
            var ancestors = new List<WindowEvidence>();
            bool belongs = false;
            RECT rect;
            if (GetWindowRect(hwnd, out rect))
            {
                IntPtr hit = WindowFromPoint(new POINT { X = rect.Left + (rect.Right - rect.Left) / 2, Y = rect.Top + (rect.Bottom - rect.Top) / 2 });
                seen.Clear();
                while (hit != IntPtr.Zero && ancestors.Count < 16 && seen.Add(hit))
                {
                    belongs |= hit == hwnd;
                    AddSnapshot(ancestors, hit, "center-hit-ancestor");
                    hit = GetParent(hit);
                }
            }
            ClipEvidence withoutClipping = ReadClip(hwnd, 0x3);
            ClipEvidence withClipping = ReadClip(hwnd, 0x13);
            return new ResidentEvidence {
                ProcessId = processId, ResidentHwnd = Hex(hwnd),
                SiblingsTopToBottom = siblings.ToArray(), Descendants = descendants.ToArray(),
                CenterHitAncestorChain = ancestors.ToArray(), CenterHitBelongsToResident = belongs,
                // DCX_WINDOW | DCX_CACHE, then add only DCX_CLIPSIBLINGS. No drawing is performed.
                WithoutSiblingClipping = withoutClipping, WithSiblingClipping = withClipping,
                SiblingClippingPass = IsWindowVisible(hwnd) && withClipping.Available ? (bool?)(withClipping.RegionKind != 1) : null
            };
        }

        public static InspectionEvidence Inspect(uint[] processIds)
        {
            IntPtr previous = SetThreadDpiAwarenessContext(new IntPtr(-4));
            if (previous == IntPtr.Zero)
                throw new Win32Exception(Marshal.GetLastWin32Error(), "Cannot enable PMv2; refusing virtualized coordinate evidence.");
            try
            {
                var targets = new HashSet<uint>(processIds);
                var seen = new HashSet<IntPtr>();
                var windows = new List<WindowEvidence>();
                var findings = new List<string>();
                IntPtr taskbar = FindWindowW("Shell_TrayWnd", null);
                EnumCallback collect = delegate(IntPtr hwnd, IntPtr extra) {
                    uint processId;
                    GetWindowThreadProcessId(hwnd, out processId);
                    if (!targets.Contains(processId) || !seen.Add(hwnd)) return true;
                    var className = new StringBuilder(128);
                    GetClassNameW(hwnd, className, className.Capacity);
                    string windowClass = className.ToString();
                    if (windowClass != "Tauri Window" && windowClass != "FlowHubResidentNative") return true;
                    // FlowHub is a different process: GetWindowTextW reads its cached caption.
                    // No SendMessage, UIA content traversal, or other-application title reads.
                    var caption = new StringBuilder(128);
                    GetWindowTextW(hwnd, caption, caption.Capacity);
                    string title = caption.ToString();
                    string role = windowClass == "FlowHubResidentNative"
                        ? "resident"
                        : (title == "FlowHub" ? "main" :
                            title == "FlowHub 工作台" ? "workbench" :
                            title == "FlowHub 快速卡片" ? "quick-cards" : null);
                    if (role != null)
                    {
                        try { windows.Add(ReadWindow(hwnd, role)); }
                        catch (Win32Exception) { findings.Add("FlowHub window disappeared during inspection: " + Hex(hwnd)); }
                    }
                    return true;
                };
                var bars = new List<WindowEvidence>();
                EnumWindows(delegate(IntPtr hwnd, IntPtr extra) {
                    var klass = new StringBuilder(128);
                    GetClassNameW(hwnd, klass, klass.Capacity);
                    if (hwnd == taskbar || klass.ToString() == "Shell_SecondaryTrayWnd") {
                        bars.Add(ReadWindow(hwnd, "taskbar"));
                        EnumChildWindows(hwnd, collect, IntPtr.Zero);
                    }
                    return collect(hwnd, extra);
                }, IntPtr.Zero);
                if (taskbar == IntPtr.Zero) findings.Add("Primary Shell_TrayWnd was not found.");
                var processes = new List<ProcessEvidence>();
                var residents = new List<ResidentEvidence>();
                foreach (WindowEvidence window in windows)
                    if (window.Role == "resident")
                    {
                        ResidentEvidence resident = ReadResident(new IntPtr(Convert.ToInt64(window.Hwnd.Substring(2), 16)));
                        residents.Add(resident);
                        if (resident.SiblingClippingPass == false)
                            findings.Add("Resident has an empty sibling-clipped GDI visible region: " + resident.ResidentHwnd);
                        if (!window.Enabled)
                            findings.Add("Resident window is disabled: " + window.Hwnd);
                        if (window.WS_EX_LAYERED && (window.CS_OWNDC || window.CS_CLASSDC))
                            findings.Add("Resident layered style conflicts with CS_OWNDC or CS_CLASSDC: " + window.Hwnd);
                    }
                foreach (uint processId in processIds)
                {
                    var missing = new List<string>();
                    foreach (string role in new[] { "main", "workbench", "quick-cards", "resident" })
                        if (!windows.Exists(item => item.ProcessId == processId && item.Role == role))
                            missing.Add(role);
                    processes.Add(new ProcessEvidence { ProcessId = processId, MissingWindows = missing.ToArray() });
                }
                if (processIds.Length == 0) findings.Add("No FlowHub process is running.");
                foreach (WindowEvidence window in windows)
                    if (window.Role == "resident" && (!window.WS_CHILD || !bars.Exists(bar => bar.Hwnd == window.ParentHwnd)))
                        findings.Add("Resident parent/WS_CHILD does not match a taskbar: " + window.Hwnd);
                return new InspectionEvidence {
                    CapturedAtUtc = DateTime.UtcNow.ToString("o"),
                    Taskbars = bars.ToArray(),
                    MainTaskbar = taskbar == IntPtr.Zero ? null : ReadWindow(taskbar, "taskbar"),
                    Windows = windows.ToArray(),
                    Processes = processes.ToArray(),
                    Residents = residents.ToArray(),
                    Findings = findings.ToArray()
                };
            }
            finally
            {
                SetThreadDpiAwarenessContext(previous);
            }
        }
    }
}
'@
}

$flowhubProcessIds = [uint32[]]@($flowhubProcesses | ForEach-Object { $_.Id })
[FlowHub.Diagnostics.NativeWindowInspection]::Inspect($flowhubProcessIds) | ConvertTo-Json -Depth 6
