namespace FlowHub.Monitor;

internal sealed record SensorReading(string Id, string Label, double? Value, string Unit);
internal sealed record HardwareReading(
    string Id,
    string Name,
    string Kind,
    double? LoadPercent,
    double? TemperatureC,
    IReadOnlyList<SensorReading> Sensors,
    IReadOnlyList<double> Cores);
internal sealed record MonitorSample(long SampledAtMs, IReadOnlyList<HardwareReading> Hardware, IReadOnlyList<string> Issues);
