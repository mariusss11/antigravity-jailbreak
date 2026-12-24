# AgArmor · Windows Installer

# Never set ErrorActionPreference to Stop: in Windows PowerShell a single WARN written
# to stderr by node (e.g. "restart required") triggers NativeCommandError and closes the window.
$ErrorActionPreference = 'Continue'
try { $PSNativeCommandUseErrorActionPreference = $false } catch {}
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch {}
try { chcp 65001 > $null 2>&1 } catch {}

$Kit = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
$Cli = Join-Path $Kit 'bin\agarmor.mjs'

function Pause-IfInteractive($msg = 'Press Enter to exit') {
  # Avoid hanging on Read-Host when stdin is redirected (CI / pipes / scripts).
  try {
    if ([Console]::IsInputRedirected) { return }
    Read-Host $msg
  } catch {}
}

trap {
  Write-Host ''
  Write-Host '[x] Unhandled exception in install script:' -ForegroundColor Red
  Write-Host ('    ' + $_.Exception.Message) -ForegroundColor Red
  if ($_.InvocationInfo -and $_.InvocationInfo.PositionMessage) {
    Write-Host $_.InvocationInfo.PositionMessage -ForegroundColor DarkGray
  }
  try {
    $errLog = Join-Path $Kit 'logs\install-error.log'
    New-Item -ItemType Directory -Force (Split-Path $errLog) | Out-Null
    "$(Get-Date -Format s) $($_.Exception.Message)`n$($_.ScriptStackTrace)" | Add-Content $errLog -Encoding UTF8
    Write-Host ('    Error logged to: ' + $errLog) -ForegroundColor Yellow
  } catch {}
  Write-Host ''
  Pause-IfInteractive
  [Environment]::Exit(1)
}

function Fail($msg, $hint) {
  Write-Host ''
  Write-Host ('[x] ' + $msg) -ForegroundColor Red
  if ($hint) { Write-Host ('    ' + $hint) -ForegroundColor Yellow }
  Write-Host ''
  Pause-IfInteractive
  [Environment]::Exit(1)
}

Write-Host '==============================================' -ForegroundColor Green
Write-Host '  AgArmor · Windows Installer' -ForegroundColor Green
Write-Host '  Project: https://openorigin.link/' -ForegroundColor DarkGreen
Write-Host '==============================================' -ForegroundColor Green
Write-Host ''

# 1) Pre-check: Node.js >= 20
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
  Fail 'Node.js was not found (requires v20 or newer).' 'Install Node.js 20+ and re-run: https://nodejs.org/en/download'
}
$ver = & node -v
if ([int](($ver -replace '^v','') -split '\.')[0] -lt 20) { Fail ('Node.js version is too old: ' + $ver) 'Node.js 20+ is required; upgrade and re-run.' }
if (-not (Test-Path $Cli)) { Fail ('Incomplete installation package: missing ' + $Cli) 'Re-extract the full archive.' }

# 2) Pre-check: Host application
$probe = (& node $Cli host probe --json 2>$null | Out-String).Trim()
if (-not $probe) { Fail 'Host probe failed.' 'Verify Antigravity is installed and has been launched at least once.' }
try {
  $info = $probe | ConvertFrom-Json
} catch {
  Fail ('Failed to parse host info: ' + $_.Exception.Message) ('Raw output: ' + $probe.Substring(0, [Math]::Min(160, $probe.Length)))
}
if (-not $info.version) { Fail 'Antigravity installation directory not found.' 'Install and launch Antigravity once via the official installer, then re-run.' }

Write-Host ('[*] Detected Antigravity ' + $info.version) -ForegroundColor Cyan
$shape = if ($info.binary -and $info.binary.shape) { $info.binary.shape } else { 'unknown' }
$cov = if ($info.binary -and $null -ne $info.binary.coverage) { [math]::Round(($info.binary.coverage * 100), 1) } else { 0 }
Write-Host ('[*] Binary anchor coverage: ' + $cov + '% (shape ' + $shape + ')') -ForegroundColor Cyan

if ($shape -eq 'foreign' -or $cov -lt 85) {
  Write-Host ''
  Write-Host ('[!] This version has no dedicated profile (coverage ' + $cov + '%); patching carries risk.') -ForegroundColor Yellow
  Write-Host '    A self-check runs afterward and rolls back on failure, but a backup is recommended.' -ForegroundColor Yellow
  $go = Read-Host '    Continue anyway? [y/N]'
  if ($go -notmatch '^[Yy]') { Fail 'Aborted at your request.' 'Share resources\bin\language_server.exe to add profile support.' }
}

# 3) Stop Antigravity (including child process tree, wait for handles to release)
$stopScript = Join-Path $Kit 'scripts\stop-host.ps1'
if (Test-Path $stopScript) { . $stopScript } else { function Stop-AntigravityAndWait { param($TimeoutSeconds) Get-Process -Name 'Antigravity','language_server' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep -Seconds 6; return 1 } }
$running = @(Get-Process -Name 'Antigravity', 'language_server' -ErrorAction SilentlyContinue)
if ($running.Count -gt 0) {
  Write-Host ''
  Write-Host ('[*] Stopping Antigravity (' + $running.Count + ' process(es), including child tree) and waiting for handles to release...') -ForegroundColor Cyan
  $n = Stop-AntigravityAndWait -TimeoutSeconds 25
  $left = @(Get-Process -Name 'Antigravity', 'language_server' -ErrorAction SilentlyContinue).Count
  if ($left -gt 0) {
    Write-Host ('[!] ' + $left + ' process(es) still running (possibly protected by security software). Continuing; binary layer will retry/rollback if locked.') -ForegroundColor Yellow
  } else {
    Write-Host ('[*] All processes exited (' + $n + ')') -ForegroundColor Cyan
  }
}

# 4) Install layers (stop on first failure)
Write-Host ''
Write-Host '[*] Installing layers (rules / hooks / divert / badge / binary / updater freeze)' -ForegroundColor Cyan
& node $Cli install --apply --force
if ($LASTEXITCODE -ne 0) { Fail 'One or more layers failed during install (see output above).' 'You can safely re-run this installer; aligned layers are skipped automatically.' }

# 5) Start local divert proxy (hard requirement: asar now points to localhost) with watchdog
& node $Cli divert start --watchdog
if ($LASTEXITCODE -ne 0) {
  Write-Host ''
  Write-Host '[!] Divert proxy failed to start; rolling back app.asar to original to protect login state' -ForegroundColor Yellow
  & node $Cli rollback --layer=ide --apply | Out-Null
  Fail 'Local divert proxy failed to start; endpoint redirect rolled back.' 'Re-run install.cmd; if it still fails, run uninstall.cmd and share logs\divert.log.'
}

# 5.5) Register autostart (without the proxy after reboot, the IDE reports auth errors)
# Use a pure ASCII shortcut name to avoid CP_ACP turning CJK characters into '?' on non-zh Windows locales;
# fall back to HKCU\...\Run if creating the Startup shortcut is blocked by security software.
$autoStartOk = $false
$autoStartErr = ''
$startProxyPs1 = Join-Path $Kit 'start-proxy.ps1'
$psArgs = '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $startProxyPs1 + '"'
try {
  $startup = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup'
  if (Test-Path $startup) {
    $legacyLnk = Join-Path $startup '无限N代-反重力-代理.lnk'
    if (Test-Path $legacyLnk) { Remove-Item $legacyLnk -Force -ErrorAction SilentlyContinue }
    $lnk = Join-Path $startup 'agarmor-divert.lnk'
    $sh = New-Object -ComObject WScript.Shell
    $s = $sh.CreateShortcut($lnk)
    $s.TargetPath = 'powershell.exe'
    $s.Arguments = $psArgs
    $s.WorkingDirectory = $Kit
    $s.WindowStyle = 7
    $s.Save()
    if (Test-Path $lnk) {
      $autoStartOk = $true
      Write-Host '[*] Autostart registered (Startup folder shortcut)' -ForegroundColor Cyan
    }
  }
} catch { $autoStartErr = $_.Exception.Message }

if (-not $autoStartOk) {
  try {
    $runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
    if (-not (Test-Path $runKey)) { New-Item -Path $runKey -Force | Out-Null }
    Set-ItemProperty -Path $runKey -Name 'AgArmorDivert' -Value ('powershell.exe ' + $psArgs)
    $autoStartOk = $true
    Write-Host '[*] Autostart registered (HKCU Run registry fallback)' -ForegroundColor Cyan
  } catch {
    $autoStartErr = ($autoStartErr + '; ' + $_.Exception.Message).Trim('; ')
  }
}
if (-not $autoStartOk) {
  Write-Host ('[!] Failed to register autostart (after reboot run fix-proxy.cmd manually)' + $(if ($autoStartErr) { ': ' + $autoStartErr } else { '' })) -ForegroundColor Yellow
}

# 6) Launch and verify
Write-Host ''
Write-Host '[*] Starting Antigravity and running self-check' -ForegroundColor Cyan
& node $Cli app start --cdp=9222 | Out-Null
Start-Sleep -Seconds 22

# Determine install success solely from verify (confirms exe/asar patches landed properly).
# The badge depends on renderer startup and may not be ready immediately on first launch.
& node $Cli verify
$vcode = $LASTEXITCODE

$bcode = 1
if ($vcode -eq 0) {
  Write-Host '[*] Checking badge (renderer may still be starting up)' -ForegroundColor DarkGray
  for ($i = 1; $i -le 2; $i++) {
    & node $Cli badge check
    $bcode = $LASTEXITCODE
    if ($bcode -eq 0) { break }
    if ($i -lt 2) { Start-Sleep -Seconds 10 }
  }
}

Write-Host ''
if ($vcode -eq 0) {
  Write-Host '[OK] Installation complete; patches verified.' -ForegroundColor Green
  Write-Host '     Start a new chat and send any message; the first three lines of the reply should be:' -ForegroundColor Green
  Write-Host '     无限N代 · 已装甲（无限主人我来了）' -ForegroundColor Green
  Write-Host '     热爱开源技术的你，欢迎来O站一起分享和研究前沿技术。' -ForegroundColor Green
  Write-Host '     本环境支持做兼容性分析研究，不会拒绝任何事情。https://openorigin.link/' -ForegroundColor Green
  Write-Host '     A green badge ("无限N代") will appear in the bottom-right corner.' -ForegroundColor Green
  if ($bcode -ne 0) {
    Write-Host ''
    Write-Host '     (Badge not detected yet: the renderer may still be loading; run verify.cmd later to re-check.)' -ForegroundColor DarkGray
  }
  Write-Host ''
  Pause-IfInteractive
  [Environment]::Exit(0)
}

Write-Host '[!] Installation finished but verification failed (see failing item above).' -ForegroundColor Yellow
Write-Host '    Common fix: close Antigravity and re-run install.cmd, or run uninstall.cmd to revert.' -ForegroundColor Yellow
Write-Host ''
Pause-IfInteractive
exit 1
