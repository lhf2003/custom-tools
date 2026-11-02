param([switch]$SkipSmoke, [switch]$Force, [switch]$SkipDownload)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$cache = Join-Path $repoRoot 'Temp/monitor-dependencies'
$sdkDirectory = Join-Path $cache 'dotnet'
$dotnetExe = Join-Path $sdkDirectory 'dotnet.exe'
$sdkVersion = '10.0.403'
$sdkHash = '7a114c318fa7f1d9822991b534b2814d0e78386ceda816b371f5141acefe741d87ccb606ede06cadac8f9ac5070e32b708a67bbd1619ff5e5a7858a27874ef48'
$project = Join-Path $repoRoot 'sidecar/monitor/FlowHub.Monitor.csproj'
$output = Join-Path $repoRoot 'src-tauri/resources/monitor'
$stamp = Join-Path $output 'build-input.sha256'
$licenseDirectory = Join-Path $repoRoot 'sidecar/monitor/licenses'
function Get-BuildFingerprint {
    $sourceDirectory = Split-Path -Parent $project
    $inputs = @(Get-ChildItem -LiteralPath $sourceDirectory -File | Where-Object { $_.Extension -in @('.cs', '.csproj', '.manifest', '.Config', '.json', '.py') } | Sort-Object Name)
    $inputs += @(Get-ChildItem -LiteralPath $licenseDirectory -File -Recurse | Sort-Object FullName)
    $lines = @($inputs | ForEach-Object { $_.FullName.Substring($sourceDirectory.Length + 1) + ':' + (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash })
    $lines += 'setup-monitor.ps1:' + (Get-FileHash -LiteralPath $PSCommandPath -Algorithm SHA256).Hash
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        return ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes(($lines -join "`n"))))).Replace('-', '').ToLowerInvariant()
    } finally { $sha.Dispose() }
}
$requiredResources = @('FlowHub.Monitor.exe', 'FlowHub.Monitor.dll', 'FlowHub.Monitor.runtimeconfig.json', 'FlowHub.Monitor.deps.json', 'LibreHardwareMonitorLib.dll', 'coreclr.dll', 'hostfxr.dll', 'hostpolicy.dll', 'System.Private.CoreLib.dll', 'LibreHardwareMonitor-LICENSE.txt', 'LibreHardwareMonitor-THIRD-PARTY-NOTICES.txt', 'FlowHub.Monitor-NOTICES.txt')
$resourcesComplete = @($requiredResources | Where-Object { -not (Test-Path -LiteralPath (Join-Path $output $_)) }).Count -eq 0
if (-not $Force -and (Test-Path -LiteralPath $stamp) -and $resourcesComplete) {
    if ((Get-Content -LiteralPath $stamp -Raw).Trim() -eq (Get-BuildFingerprint)) {
        Write-Host 'Monitor build is up to date.'
        exit 0
    }
}
New-Item -ItemType Directory -Force -Path $cache | Out-Null
if (-not (Test-Path -LiteralPath $dotnetExe)) {
    $archive = Join-Path $cache "dotnet-sdk-$sdkVersion-win-x64.zip"
    if (-not (Test-Path -LiteralPath $archive)) {
        if ($SkipDownload) { throw 'The local .NET SDK is absent and downloads are disabled.' }
        Write-Host "Downloading .NET SDK $sdkVersion to the repository build cache..."
        Invoke-WebRequest -UseBasicParsing -Uri "https://builds.dotnet.microsoft.com/dotnet/Sdk/$sdkVersion/dotnet-sdk-$sdkVersion-win-x64.zip" -OutFile $archive
    }
    if ((Get-FileHash -LiteralPath $archive -Algorithm SHA512).Hash.ToLowerInvariant() -ne $sdkHash) {
        throw 'The .NET SDK archive failed its SHA512 integrity check.'
    }
    Expand-Archive -LiteralPath $archive -DestinationPath $sdkDirectory -Force
}
if ((& $dotnetExe --version).Trim() -ne $sdkVersion) {
    throw "The build cache must contain .NET SDK $sdkVersion."
}
$env:DOTNET_CLI_TELEMETRY_OPTOUT = '1'
$env:DOTNET_NOLOGO = '1'
$env:DOTNET_CLI_HOME = Join-Path $cache 'cli-home'
$packageCache = Join-Path $cache 'packages'
$restoreArguments = @('restore', $project, '--packages', $packageCache)
if (Test-Path -LiteralPath (Join-Path $repoRoot 'sidecar/monitor/packages.lock.json')) {
    $restoreArguments += '--locked-mode'
}
& $dotnetExe @restoreArguments
if ($LASTEXITCODE -ne 0) { throw 'Monitor dependency restore failed.' }
& $dotnetExe publish $project --configuration Release --runtime win-x64 --self-contained true --no-restore --output $output
if ($LASTEXITCODE -ne 0) { throw 'Monitor publish failed.' }

# Committed notices keep packaging reproducible and available offline.
Copy-Item -LiteralPath (Join-Path $licenseDirectory 'LibreHardwareMonitor.txt') -Destination (Join-Path $output 'LibreHardwareMonitor-LICENSE.txt') -Force
Copy-Item -LiteralPath (Join-Path $licenseDirectory 'LibreHardwareMonitor-THIRD-PARTY-NOTICES.txt') -Destination (Join-Path $output 'LibreHardwareMonitor-THIRD-PARTY-NOTICES.txt') -Force
"LibreHardwareMonitorLib 0.9.6`nSource: https://github.com/LibreHardwareMonitor/LibreHardwareMonitor/tree/3d331e3370efb858411f19511373eff65a218701`nLicense: MPL-2.0`n" | Set-Content -LiteralPath (Join-Path $output 'FlowHub.Monitor-NOTICES.txt') -Encoding utf8
if (-not $SkipSmoke) {
    & python (Join-Path $repoRoot 'sidecar/monitor/smoke_monitor.py') --exe (Join-Path $output 'FlowHub.Monitor.exe')
    if ($LASTEXITCODE -ne 0) { throw 'Monitor smoke test failed.' }
}
Write-Host "Monitor published to $output"
Get-BuildFingerprint | Set-Content -LiteralPath $stamp -Encoding ascii
