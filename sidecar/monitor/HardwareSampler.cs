using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text.RegularExpressions;
using LibreHardwareMonitor.Hardware;

namespace FlowHub.Monitor;

internal sealed partial class HardwareSampler : IDisposable
{
    private Computer? computer;
    private DateTimeOffset retryAt;
    private string? initializationIssue;
    private readonly HashSet<string> observedRates = [];
    private readonly NativeNetwork network = new();
    private readonly NativeDisks disks = new();
    private readonly bool elevated = IsElevated();
    private string? driverIssue;

    public MonitorSample Sample()
    {
        List<HardwareReading> hardware = [];
        List<string> issues = [];
        EnsureComputer();
        if (initializationIssue is not null) issues.Add(initializationIssue);
        if (driverIssue is not null) issues.Add(driverIssue);
        if (computer is not null)
        {
            try
            {
                foreach (var item in computer.Hardware)
                    Collect(item, hardware, issues);
            }
            catch (Exception error) { issues.Add($"设备枚举失败：{error.Message}"); }
        }
        ReadMemory(hardware, issues);
        ReadVolumes(hardware, issues);
        network.Sample(hardware, issues);
        disks.Sample(hardware, issues);
        if (!hardware.Any(h => h.Kind == "cpu")) issues.Add("未检测到可读取的 CPU 传感器");
        if (!hardware.Any(h => h.Kind == "gpu")) issues.Add("未检测到可读取的显卡传感器");
        foreach (var item in hardware.Where(h => h.Kind is "cpu" or "gpu"))
        {
            if (item.TemperatureC is null)
                issues.Add($"{item.Name}：温度不可用，传感器可能未提供数据{(!elevated ? "或需要管理员权限" : "")}");
            if (!item.Sensors.Any(s => s.Unit == "W" && s.Value.HasValue))
                issues.Add($"{item.Name}：功耗不可用，传感器可能未提供数据{(!elevated ? "或需要管理员权限" : "")}");
        }
        return new(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), hardware, issues.Distinct().ToArray());
    }

    private void EnsureComputer()
    {
        if (computer is not null || DateTimeOffset.UtcNow < retryAt) return;
        var candidate = new Computer
        {
            IsCpuEnabled = true,
            IsGpuEnabled = true,
            // Physical memory and mounted volume capacities come directly from Windows.
            IsMemoryEnabled = false,
            IsMotherboardEnabled = true,
            IsNetworkEnabled = false,
            IsStorageEnabled = true,
        };
        try
        {
            driverIssue = NativeDriverAccess.CheckPawnIo();
            candidate.Open();
            computer = candidate;
            initializationIssue = null;
        }
        catch (Exception error)
        {
            initializationIssue = $"硬件采集初始化失败：{error.Message}（10 秒后重试）";
            Console.Error.WriteLine(initializationIssue);
            try { candidate.Close(); } catch (Exception closeError) { Console.Error.WriteLine(closeError.Message); }
            retryAt = DateTimeOffset.UtcNow.AddSeconds(10);
        }
    }

    private void Collect(IHardware item, List<HardwareReading> output, List<string> issues)
    {
        var kind = Kind(item.HardwareType);
        var updated = true;
        try { item.Update(); }
        catch (Exception error)
        {
            updated = false;
            issues.Add($"{item.Name}：采样失败（{error.Message}）");
        }
        if (kind is not null)
        {
            List<(ISensor Source, SensorReading Value)> readings = [];
            try
            {
                foreach (var sensor in item.Sensors)
                {
                    try
                    {
                        var unit = Unit(sensor.SensorType);
                        if (unit is null) continue;
                        var id = sensor.Identifier.ToString();
                        var isRate = sensor.SensorType is SensorType.Load or SensorType.Throughput;
                        var firstRate = isRate && !observedRates.Contains(id);
                        double? value = updated && !firstRate ? Finite(sensor.Value) : null;
                        if (driverIssue is not null && RequiresPawnIo(item, sensor)) value = null;
                        if (updated && isRate) observedRates.Add(id);
                        if (value is < 0 && sensor.SensorType is SensorType.Load or SensorType.Throughput) value = null;
                        readings.Add((sensor, new(id, sensor.Name, value, unit)));
                    }
                    catch (Exception error) { issues.Add($"{item.Name}：传感器读取失败（{error.Message}）"); }
                }
            }
            catch (Exception error) { issues.Add($"{item.Name}：传感器枚举失败（{error.Message}）"); }
            var load = PickLoad(kind, readings);
            var temperatures = readings.Where(r => r.Source.SensorType == SensorType.Temperature
                && !r.Source.Name.Contains("Distance", StringComparison.OrdinalIgnoreCase)).ToArray();
            // Prefer package/core sensors; otherwise show the hottest reported sensor explicitly as a summary.
            var primaryTemp = temperatures.FirstOrDefault(r => r.Source.Name is "CPU Package" or "CPU (Tctl/Tdie)" or "GPU Core").Value?.Value;
            var temperature = primaryTemp ?? temperatures.Select(r => r.Value.Value).Max();
            var cores = readings.Where(r => r.Source.SensorType == SensorType.Load && CoreName().IsMatch(r.Source.Name))
                .OrderBy(r => r.Source.Index).ToArray();
            output.Add(new(item.Identifier.ToString(), item.Name, kind, load, temperature,
                readings.Select(r => r.Value).ToArray(),
                cores.Length > 0 && cores.All(r => r.Value.Value.HasValue) ? cores.Select(r => r.Value.Value!.Value).ToArray() : []));
        }
        try
        {
            foreach (var child in item.SubHardware) Collect(child, output, issues);
        }
        catch (Exception error) { issues.Add($"{item.Name}：子设备采样失败（{error.Message}）"); }
    }

    private static double? PickLoad(string kind, List<(ISensor Source, SensorReading Value)> readings)
    {
        var loads = readings.Where(r => r.Source.SensorType == SensorType.Load).ToArray();
        // The sensor names are fixed by the pinned LHM release, not localized OS counter names.
        var preferred = kind switch
        {
            "cpu" => new[] { "CPU Total" },
            "gpu" => ["GPU Core"],
            "storage" => ["Total Activity", "Used Space"],
            "network" => ["Network Utilization"],
            _ => [],
        };
        foreach (var name in preferred)
        {
            var match = loads.FirstOrDefault(r => r.Source.Name == name);
            if (match.Source is not null) return match.Value.Value is double value ? Math.Clamp(value, 0, 100) : null;
        }
        if (kind == "gpu")
            return loads.Where(r => r.Source.Name.StartsWith("D3D ", StringComparison.Ordinal))
                .Select(r => r.Value.Value is double value ? (double?)Math.Clamp(value, 0, 100) : null).Max();
        return null;
    }

    private static string? Kind(HardwareType type) => type switch
    {
        HardwareType.Cpu => "cpu",
        HardwareType.GpuNvidia or HardwareType.GpuAmd or HardwareType.GpuIntel => "gpu",
        HardwareType.Memory => "memory",
        HardwareType.Network => "network",
        HardwareType.Storage => "storage",
        HardwareType.Motherboard or HardwareType.SuperIO or HardwareType.EmbeddedController => "motherboard",
        _ => null,
    };

    private static bool RequiresPawnIo(IHardware hardware, ISensor sensor) => hardware.HardwareType switch
    {
        HardwareType.Cpu => sensor.SensorType is SensorType.Temperature or SensorType.Power or SensorType.Clock or SensorType.Voltage or SensorType.Current,
        // Integrated-GPU power uses CPU MSR; IGCL temperature/clock/voltage and
        // discrete Intel GPUs use the graphics driver's APIs independently.
        HardwareType.GpuIntel => hardware.Identifier.ToString().StartsWith("/gpu-intel-integrated/", StringComparison.Ordinal)
            && sensor.SensorType == SensorType.Power && sensor.Name == "GPU Power",
        HardwareType.SuperIO or HardwareType.EmbeddedController => true,
        _ => false,
    };

    private static string? Unit(SensorType type) => type switch
    {
        SensorType.Load or SensorType.Control or SensorType.Level or SensorType.Humidity => "%",
        SensorType.Temperature => "°C",
        SensorType.Power => "W",
        SensorType.Fan => "RPM",
        SensorType.Clock => "MHz",
        SensorType.Data => "GiB",
        SensorType.SmallData => "MiB",
        SensorType.Throughput => "B/s",
        SensorType.Voltage => "V",
        SensorType.Current => "A",
        SensorType.Frequency => "Hz",
        SensorType.Flow => "L/h",
        SensorType.Factor => "",
        SensorType.TimeSpan => "s",
        SensorType.Timing => "ns",
        SensorType.Energy => "mWh",
        SensorType.Noise => "dBA",
        SensorType.Conductivity => "µS/cm",
        _ => null,
    };

    private static double? Finite(float? value) => value.HasValue && float.IsFinite(value.Value) ? value.Value : null;

    private static void ReadMemory(List<HardwareReading> hardware, List<string> issues)
    {
        var status = new MemoryStatus { Length = (uint)Marshal.SizeOf<MemoryStatus>() };
        if (!GlobalMemoryStatusEx(ref status) || status.TotalPhysical == 0)
        {
            issues.Add($"Windows 内存信息读取失败（{Marshal.GetLastWin32Error()}）");
            hardware.Add(new("/memory/physical", "物理内存", "memory", null, null, [], []));
            return;
        }
        var used = status.TotalPhysical - Math.Min(status.AvailablePhysical, status.TotalPhysical);
        hardware.Add(new("/memory/physical", "物理内存", "memory", 100d * used / status.TotalPhysical, null,
            [new("/memory/used", "已用内存", used / 1073741824d, "GiB"),
             new("/memory/available", "可用内存", status.AvailablePhysical / 1073741824d, "GiB"),
             new("/memory/total", "内存总量", status.TotalPhysical / 1073741824d, "GiB")], []));
    }

    private static void ReadVolumes(List<HardwareReading> hardware, List<string> issues)
    {
        try
        {
            foreach (var drive in DriveInfo.GetDrives().Where(d => d.DriveType is DriveType.Fixed or DriveType.Removable))
            {
                try
                {
                    if (!drive.IsReady) continue;
                    var total = drive.TotalSize;
                    var free = drive.TotalFreeSpace;
                    var id = $"/volume/{drive.Name.TrimEnd('\\').ToLowerInvariant()}";
                    var used = total - free;
                    hardware.Add(new(id, $"{drive.Name} {drive.VolumeLabel}".Trim(), "storage", total > 0 ? 100d * used / total : null, null,
                        [new($"{id}/used", "已用容量", used / 1073741824d, "GiB"),
                         new($"{id}/free", "可用容量", free / 1073741824d, "GiB"),
                         new($"{id}/total", "总容量", total / 1073741824d, "GiB")], []));
                }
                catch (Exception error) { issues.Add($"{drive.Name} 容量读取失败：{error.Message}"); }
            }
        }
        catch (Exception error) { issues.Add($"磁盘卷枚举失败：{error.Message}"); }
    }

    private static bool IsElevated()
    {
        using var identity = WindowsIdentity.GetCurrent();
        return new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator);
    }

    public void Dispose()
    {
        try { computer?.Close(); }
        catch (Exception error) { Console.Error.WriteLine($"关闭硬件采集失败：{error.Message}"); }
        computer = null;
        disks.Dispose();
    }

    [GeneratedRegex(@"^CPU Core #\d+(?: Thread #\d+)?$")]
    private static partial Regex CoreName();

    [StructLayout(LayoutKind.Sequential)]
    private struct MemoryStatus
    {
        public uint Length;
        public uint Load;
        public ulong TotalPhysical;
        public ulong AvailablePhysical;
        public ulong TotalPageFile;
        public ulong AvailablePageFile;
        public ulong TotalVirtual;
        public ulong AvailableVirtual;
        public ulong AvailableExtendedVirtual;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GlobalMemoryStatusEx(ref MemoryStatus buffer);
}
