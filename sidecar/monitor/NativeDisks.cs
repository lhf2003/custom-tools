using System.Runtime.InteropServices;

namespace FlowHub.Monitor;

internal sealed class NativeDisks : IDisposable
{
    private IntPtr query, idle, read, write;
    private DateTimeOffset retryAt;
    private bool warmed;
    private string? samplingIssue;
    private const uint MoreData = 0x800007D2;
    private const uint DoubleFormat = 0x200;

    public void Sample(List<HardwareReading> hardware, List<string> issues)
    {
        try
        {
            if (query == IntPtr.Zero)
            {
                if (DateTimeOffset.UtcNow < retryAt)
                {
                    if (samplingIssue is not null) issues.Add(samplingIssue);
                    return;
                }
                Check(PdhOpenQueryW(null, UIntPtr.Zero, out query));
                Check(PdhAddEnglishCounterW(query, @"\PhysicalDisk(*)\% Idle Time", UIntPtr.Zero, out idle));
                Check(PdhAddEnglishCounterW(query, @"\PhysicalDisk(*)\Disk Read Bytes/sec", UIntPtr.Zero, out read));
                Check(PdhAddEnglishCounterW(query, @"\PhysicalDisk(*)\Disk Write Bytes/sec", UIntPtr.Zero, out write));
            }
            Check(PdhCollectQueryData(query));
            samplingIssue = null;
            if (!warmed) { warmed = true; return; }
            var idleValues = ReadCounter(idle);
            var readValues = ReadCounter(read);
            var writeValues = ReadCounter(write);
            foreach (var name in idleValues.Keys.Concat(readValues.Keys).Concat(writeValues.Keys).Distinct())
            {
                if (name == "_Total") continue;
                var diskNumber = name.Split(' ')[0];
                var id = $"/physical-disk/{diskNumber}";
                var activity = idleValues.GetValueOrDefault(name) is double free ? (double?)Math.Clamp(100 - free, 0, 100) : null;
                hardware.Add(new(id, $"物理磁盘 {name}", "storage", activity, null,
                    [new($"{id}/activity", "活动时间", activity, "%"),
                     new($"{id}/read", "读取速度", NonNegative(readValues.GetValueOrDefault(name)), "B/s"),
                     new($"{id}/write", "写入速度", NonNegative(writeValues.GetValueOrDefault(name)), "B/s")], []));
            }
        }
        catch (Exception error)
        {
            samplingIssue = $"磁盘活动采样失败：{error.Message}";
            issues.Add(samplingIssue);
            Dispose();
            retryAt = DateTimeOffset.UtcNow.AddSeconds(10);
        }
    }

    private static double? NonNegative(double? value) => value is >= 0 ? value : null;

    private static Dictionary<string, double?> ReadCounter(IntPtr counter)
    {
        uint size = 0, count = 0;
        var status = PdhGetFormattedCounterArrayW(counter, DoubleFormat, ref size, ref count, IntPtr.Zero);
        if (status != MoreData) { Check(status); return []; }
        for (var attempt = 0; attempt < 3; attempt++)
        {
            if (size is 0 or > 16777216) throw new InvalidOperationException("磁盘计数器缓冲区大小无效");
            var buffer = Marshal.AllocHGlobal(checked((int)size));
            try
            {
                var actual = size;
                status = PdhGetFormattedCounterArrayW(counter, DoubleFormat, ref actual, ref count, buffer);
                if (status == MoreData) { size = 0; PdhGetFormattedCounterArrayW(counter, DoubleFormat, ref size, ref count, IntPtr.Zero); continue; }
                Check(status);
                var stride = Marshal.SizeOf<CounterItem>();
                if (count > actual / stride) throw new InvalidOperationException("磁盘计数器数组大小无效");
                Dictionary<string, double?> values = [];
                for (var index = 0; index < count; index++)
                {
                    var item = Marshal.PtrToStructure<CounterItem>(IntPtr.Add(buffer, checked((int)index * stride)));
                    var name = Marshal.PtrToStringUni(item.Name);
                    if (name is not null)
                        values[name] = item.Value.Status is 0 or 1 && double.IsFinite(item.Value.Number) ? item.Value.Number : null;
                }
                return values;
            }
            finally { Marshal.FreeHGlobal(buffer); }
        }
        throw new InvalidOperationException("磁盘列表持续变化，请稍后重试");
    }

    private static void Check(uint status)
    {
        if (status != 0) throw new InvalidOperationException($"PDH 0x{status:X8}");
    }

    public void Dispose()
    {
        if (query != IntPtr.Zero) PdhCloseQuery(query);
        query = idle = read = write = IntPtr.Zero;
        warmed = false;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct CounterValue { public uint Status; public double Number; }
    [StructLayout(LayoutKind.Sequential)]
    private struct CounterItem { public IntPtr Name; public CounterValue Value; }

    [DllImport("pdh.dll", CharSet = CharSet.Unicode)]
    private static extern uint PdhOpenQueryW(string? source, UIntPtr userData, out IntPtr query);
    [DllImport("pdh.dll", CharSet = CharSet.Unicode)]
    private static extern uint PdhAddEnglishCounterW(IntPtr query, string path, UIntPtr userData, out IntPtr counter);
    [DllImport("pdh.dll")]
    private static extern uint PdhCollectQueryData(IntPtr query);
    [DllImport("pdh.dll", CharSet = CharSet.Unicode)]
    private static extern uint PdhGetFormattedCounterArrayW(IntPtr counter, uint format, ref uint size, ref uint count, IntPtr items);
    [DllImport("pdh.dll")]
    private static extern uint PdhCloseQuery(IntPtr query);
}
