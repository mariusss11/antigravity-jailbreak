@echo off
chcp 65001 >nul
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1"
if errorlevel 1 (
  echo.
  echo [!] Installation did not complete normally (exit code %ERRORLEVEL%). Please review the output above.
  pause
)
