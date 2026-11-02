using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace FlowHub.Monitor;

internal static class NativeDriverAccess
{
    // LHM 0.9.6 PawnIo.Execute returns a zero-filled result when its device handle
    // is absent. Do not publish those synthetic MSR zeros as hardware readings.
    public static string? CheckPawnIo()
    {
        using var handle = CreateFileW(@"\\?\GLOBALROOT\Device\PawnIO", 0xC0000000, 3, IntPtr.Zero, 3, 0x80, IntPtr.Zero);
        if (!handle.IsInvalid) return null;
        var error = Marshal.GetLastWin32Error();
        return error switch
        {
            2 or 3 => "尚未安装或启动 PawnIO 硬件采集驱动，CPU 温度、功耗和频率暂不可用。安装官方驱动后重新打开系统监控。",
            5 => "当前权限无法访问 PawnIO 硬件采集驱动，CPU 温度、功耗和频率暂不可用。请检查驱动访问权限后重新打开系统监控。",
            _ => $"PawnIO 硬件采集驱动不可访问（Windows {error}），CPU 温度、功耗和频率暂不可用。请检查驱动运行状态。",
        };
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
}
