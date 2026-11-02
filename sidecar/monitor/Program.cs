using System.Text;
using System.Text.Json;
using FlowHub.Monitor;

// WinExe avoids allocating a console. The parent supplies inherited stdio pipes.
await using var protocol = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
await using var diagnostics = new StreamWriter(Console.OpenStandardError(), new UTF8Encoding(false)) { AutoFlush = true };
Console.SetError(diagnostics);
// Third-party diagnostics must never corrupt the NDJSON protocol.
Console.SetOut(diagnostics);
using var stop = new CancellationTokenSource();
using var input = new StreamReader(Console.OpenStandardInput(), Encoding.UTF8);
_ = Task.Run(async () =>
{
    try
    {
        while (!stop.IsCancellationRequested)
        {
            var line = await input.ReadLineAsync(stop.Token);
            if (line is null || line.Trim().Equals("quit", StringComparison.OrdinalIgnoreCase))
            {
                await stop.CancelAsync();
                break;
            }
        }
    }
    catch (OperationCanceledException) { }
    catch (IOException) { await stop.CancelAsync(); }
});

var json = new JsonSerializerOptions { PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower };
using var sampler = new HardwareSampler();
using var timer = new PeriodicTimer(TimeSpan.FromSeconds(1));
try
{
    while (!stop.IsCancellationRequested)
    {
        var sample = sampler.Sample();
        if (stop.IsCancellationRequested) break;
        await protocol.WriteLineAsync(JsonSerializer.Serialize(sample, json));
        if (!await timer.WaitForNextTickAsync(stop.Token)) break;
    }
}
catch (OperationCanceledException) { }
catch (IOException) { /* The parent closed its read pipe. */ }
finally { await stop.CancelAsync(); }
