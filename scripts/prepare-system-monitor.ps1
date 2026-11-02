$ErrorActionPreference = 'Stop'

# npm may inherit a different PowerShell edition's module search path.
Import-Module (Join-Path $PSHOME 'Modules/Microsoft.PowerShell.Utility/Microsoft.PowerShell.Utility.psd1')
Import-Module (Join-Path $PSHOME 'Modules/Microsoft.PowerShell.Archive/Microsoft.PowerShell.Archive.psd1')

& (Join-Path $PSScriptRoot 'setup-monitor.ps1') -SkipSmoke
if ($LASTEXITCODE -and $LASTEXITCODE -ne 0) { throw '硬件采集器构建失败。' }
& (Join-Path $PSScriptRoot 'setup-presentmon.ps1')
if ($LASTEXITCODE -and $LASTEXITCODE -ne 0) { throw '帧率采集器准备失败。' }
