# AgArmor · Windows Uninstaller (full rollback to original state)

$ErrorActionPreference = 'Continue'
try { $PSNativeCommandUseErrorActionPreference = $false } catch {}
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch {}
try { chcp 65001 > $null 2>&1 } catch {}

$Kit = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
$Cli = Join-Path $Kit 'bin\agarmor.mjs'

Write-Host '==============================================' -ForegroundColor Yellow
Write-Host '  AgArmor · Windows Uninstaller' -ForegroundColor Yellow
Write-Host '==============================================' -ForegroundColor Yellow
Write-Host ''

function Pause-IfInteractive($msg = 'Press Enter to exit') {
  try { if ([Console]::IsInputRedirected) { return }; Read-Host $msg } catch {}
}
function Confirm-OrProceed($msg) {
  # When stdin is redirected (non-interactive), Read-Host returns empty; proceed by default.
  try {
    if ([Console]::IsInputRedirected) { Write-Host $msg -ForegroundColor DarkGray; return $true }
    return ((Read-Host $msg) -match '^[Yy]')
  } catch { return $true }
}

if (-not (Test-Path $Cli)) { Write-Host 'Incomplete package (missing bin\agarmor.mjs)' -ForegroundColor Red; Pause-IfInteractive; exit 1 }
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Write-Host 'Node.js was not found' -ForegroundColor Red; Pause-IfInteractive; exit 1 }

if (-not (Confirm-OrProceed 'This will restore exe / asar / rules / hooks / settings and stop the divert proxy. Continue? [y/N]')) { Write-Host 'Cancelled'; exit 0 }

Write-Host ''
Write-Host '[*] Stopping Antigravity (including child tree, waiting for handles to release)' -ForegroundColor Cyan
$stopScript = Join-Path $Kit 'scripts\stop-host.ps1'
if (Test-Path $stopScript) { . $stopScript } else { function Stop-AntigravityAndWait { param($TimeoutSeconds) Start-Sleep -Seconds 6; return 1 } }
Stop-AntigravityAndWait -TimeoutSeconds 25 | Out-Null
$left = @(Get-Process -Name 'Antigravity', 'language_server' -ErrorAction SilentlyContinue).Count
Write-Host ('[*] Remaining processes: ' + $left) -ForegroundColor DarkGray

Write-Host '[*] Rolling back layers' -ForegroundColor Cyan
& node $Cli uninstall --apply
$code = $LASTEXITCODE

try {
  $removedAutoStart = $false
  $startup = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup'
  foreach ($name in @('agarmor-divert.lnk', '无限N代-反重力-代理.lnk')) {
    $lnk = Join-Path $startup $name
    if (Test-Path $lnk) { Remove-Item $lnk -Force; $removedAutoStart = $true }
  }
  $runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
  if ((Test-Path $runKey) -and (Get-ItemProperty -Path $runKey -Name 'AgArmorDivert' -ErrorAction SilentlyContinue)) {
    Remove-ItemProperty -Path $runKey -Name 'AgArmorDivert' -ErrorAction SilentlyContinue
    $removedAutoStart = $true
  }
  if ($removedAutoStart) { Write-Host '[*] Removed autostart entry' -ForegroundColor Cyan }
} catch {}

Write-Host ''
Write-Host '[*] Restarting Antigravity' -ForegroundColor Cyan
& node $Cli app start | Out-Null

Write-Host ''
if ($code -eq 0) { Write-Host '[OK] Uninstalled; host restored to unarmored state.' -ForegroundColor Green }
else { Write-Host '[!] One or more layers failed to restore (see output above); re-run or inspect manually.' -ForegroundColor Yellow }
Write-Host ''
Pause-IfInteractive
