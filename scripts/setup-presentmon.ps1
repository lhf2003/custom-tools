param()

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$outputDirectory = Join-Path $repoRoot 'src-tauri/resources/presentmon'
$downloadPath = Join-Path $outputDirectory 'PresentMon.exe.download'
$executablePath = Join-Path $outputDirectory 'PresentMon.exe'
$expectedHash = '364e5d98d4d134bd54dd25c22ed2ca2f4883f8bc3ed6502bee0c151e3436d30c'
$releaseUrl = 'https://github.com/GameTechDev/PresentMon/releases/download/v2.3.1/PresentMon-2.3.1-x64.exe'
$licenseSource = Join-Path $repoRoot 'sidecar/monitor/licenses/PresentMon.txt'
$licenseDestination = Join-Path $outputDirectory 'LICENSE.txt'

New-Item -ItemType Directory -Force -Path $outputDirectory | Out-Null
if (-not (Test-Path -LiteralPath $licenseSource -PathType Leaf)) {
    throw "PresentMon license 缺失：$licenseSource"
}
# License text is versioned with this repository, from the same v2.3.1 release.
Copy-Item -LiteralPath $licenseSource -Destination $licenseDestination -Force
if ((Test-Path -LiteralPath $executablePath) -and (Get-FileHash -LiteralPath $executablePath -Algorithm SHA256).Hash -eq $expectedHash) {
    Write-Output 'PresentMon 2.3.1 已就绪（SHA256 校验通过）。'
    return
}

Invoke-WebRequest -UseBasicParsing -Uri $releaseUrl -OutFile $downloadPath
$actualHash = (Get-FileHash -LiteralPath $downloadPath -Algorithm SHA256).Hash
if ($actualHash -ne $expectedHash) {
    throw "PresentMon SHA256 校验失败：$actualHash"
}
Move-Item -LiteralPath $downloadPath -Destination $executablePath -Force
Write-Output 'PresentMon 2.3.1 已下载并校验。'
