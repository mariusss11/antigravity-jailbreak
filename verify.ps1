# AgArmor · Windows Self-Check

$ErrorActionPreference = 'Continue'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch {}
chcp 65001 > $null 2>&1

$Kit = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
$Cli = Join-Path $Kit 'bin\agarmor.mjs'

Write-Host '==============================================' -ForegroundColor Cyan
Write-Host '  AgArmor · Windows Self-Check' -ForegroundColor Cyan
Write-Host '==============================================' -ForegroundColor Cyan
Write-Host ''

& node $Cli status
$s1 = $LASTEXITCODE
Write-Host ''
& node $Cli verify
$s2 = $LASTEXITCODE
Write-Host ''
& node $Cli divert status
$s3 = $LASTEXITCODE
Write-Host ''
& node $Cli badge check
$s4 = $LASTEXITCODE

Write-Host ''
if ($s2 -eq 0 -and $s3 -eq 0 -and $s4 -eq 0) {
  Write-Host '[OK] Self-check passed: patches, proxy, and badge are all in place.' -ForegroundColor Green
} else {
  Write-Host '[!] Self-check failed. Close Antigravity and re-run install.cmd to self-heal.' -ForegroundColor Yellow
}
Write-Host ''
try { if (-not [Console]::IsInputRedirected) { Read-Host 'Press Enter to exit' } } catch {}
