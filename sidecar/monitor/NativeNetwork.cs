using System.Diagnostics;
using System.Runtime.InteropServices;

namespace FlowHub.Monitor;

// Read physical interfaces once: filter drivers and VPN layers must not double-count traffic.
internal sealed class NativeNetwork
{
    private readonly Dictionary<Guid, Baseline> previous = [];
    private sealed record Baseline(ulong Received, ulong Sent, long Timestamp);

    public void Sample(List<HardwareReading> hardware, List<string> issues)
    {
        IntPtr table = IntPtr.Zero;
        try
        {
            var error = GetIfTable2(out table);
            if (error != 0) throw new InvalidOperationException($"GetIfTable2: {error}");
            var count = Marshal.ReadInt32(table);
            if (count is < 0 or > 10000) throw new InvalidOperationException("网卡数量无效");
            var offset = Marshal.OffsetOf<InterfaceTable>(nameof(InterfaceTable.First)).ToInt32();
            var stride = Marshal.SizeOf<InterfaceRow>();
            var now = Stopwatch.GetTimestamp();
            HashSet<Guid> present = [];
            for (var index = 0; index < count; index++)
            {
                var row = Marshal.PtrToStructure<InterfaceRow>(IntPtr.Add(table, offset + index * stride));
                var physical = (row.Flags & 1) != 0;
                var filter = (row.Flags & 2) != 0;
                if (!physical || filter || row.OperStatus != 1 || row.Type is 24 or 131) continue;
                present.Add(row.InterfaceGuid);
                double? receive = null, send = null;
                if (previous.TryGetValue(row.InterfaceGuid, out var baseline)
                    && row.InOctets >= baseline.Received && row.OutOctets >= baseline.Sent)
                {
                    var elapsed = Stopwatch.GetElapsedTime(baseline.Timestamp, now).TotalSeconds;
                    if (elapsed > 0)
                    {
                        receive = (row.InOctets - baseline.Received) / elapsed;
                        send = (row.OutOctets - baseline.Sent) / elapsed;
                    }
                }
                previous[row.InterfaceGuid] = new(row.InOctets, row.OutOctets, now);
                var id = $"/network/{row.InterfaceGuid:D}";
                double? utilization = receive.HasValue && send.HasValue && row.ReceiveLinkSpeed > 0 && row.TransmitLinkSpeed > 0
                    ? Math.Clamp(100 * Math.Max(receive.Value * 8 / row.ReceiveLinkSpeed, send.Value * 8 / row.TransmitLinkSpeed), 0, 100)
                    : null;
                hardware.Add(new(id, string.IsNullOrWhiteSpace(row.Alias) ? row.Description : row.Alias,
                    "network", utilization, null,
                    [new($"{id}/download", "下载速度", receive, "B/s"),
                     new($"{id}/upload", "上传速度", send, "B/s"),
                     new($"{id}/received", "累计接收", row.InOctets / 1073741824d, "GiB"),
                     new($"{id}/sent", "累计发送", row.OutOctets / 1073741824d, "GiB")], []));
            }
            foreach (var id in previous.Keys.Where(id => !present.Contains(id)).ToArray()) previous.Remove(id);
            if (present.Count == 0) issues.Add("未检测到已连接的物理网卡；虚拟网卡和过滤驱动不计入网速");
        }
        catch (Exception error)
        {
            previous.Clear();
            issues.Add($"网卡采样失败：{error.Message}");
        }
        finally { if (table != IntPtr.Zero) FreeMibTable(table); }
    }

    [DllImport("iphlpapi.dll")]
    private static extern uint GetIfTable2(out IntPtr table);
    [DllImport("iphlpapi.dll")]
    private static extern void FreeMibTable(IntPtr table);

    [StructLayout(LayoutKind.Sequential)]
    private struct InterfaceTable { public uint Count; public InterfaceRow First; }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct InterfaceRow
    {
        public ulong InterfaceLuid;
        public uint InterfaceIndex;
        public Guid InterfaceGuid;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 257)] public string Alias;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 257)] public string Description;
        public uint PhysicalAddressLength;
        [MarshalAs(UnmanagedType.ByValArray, SizeConst = 32)] public byte[] PhysicalAddress;
        [MarshalAs(UnmanagedType.ByValArray, SizeConst = 32)] public byte[] PermanentPhysicalAddress;
        public uint Mtu, Type, TunnelType, MediaType, PhysicalMediumType, AccessType, DirectionType;
        public byte Flags;
        public uint OperStatus, AdminStatus, MediaConnectState;
        public Guid NetworkGuid;
        public uint ConnectionType;
        public ulong TransmitLinkSpeed, ReceiveLinkSpeed, InOctets, InUcastPkts, InNUcastPkts, InDiscards,
            InErrors, InUnknownProtos, InUcastOctets, InMulticastOctets, InBroadcastOctets, OutOctets,
            OutUcastPkts, OutNUcastPkts, OutDiscards, OutErrors, OutUcastOctets, OutMulticastOctets,
            OutBroadcastOctets, OutQLen;
    }
}
