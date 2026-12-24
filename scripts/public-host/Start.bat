@echo off
setlocal
cd /d "%~dp0"
set "DOUBEAR_HOST=127.0.0.1"
if /I "%~1"=="lan" set "DOUBEAR_HOST=0.0.0.0"
set "DOUBEAR_ADMIN_ACCESS=local"
set "DOUBEAR_WEB_PORT=16831"
set "DOUBEAR_ROOT=%LOCALAPPDATA%\DouBearHost\journal"
set "DOUBEAR_MODEL_SETTINGS_ROOT="
set "DOUBEAR_SOLO="
set "DOUBEAR_CHECK_TOOLS="
set "NODE_OPTIONS="
set "NODE_PATH="
echo NotePair - Leave this window open. Press Ctrl+C to stop.
echo Admin: http://127.0.0.1:16831/admin
echo Desktop on this PC: http://127.0.0.1:16831
if /I "%~1"=="lan" (
  echo Trusted LAN only. Client URL: http://YOUR-LAN-IP:16831
  powershell.exe -NoProfile -Command "Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -match '^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)' } | ForEach-Object { Write-Host ('http://' + $_.IPAddress + ':16831') }"
)
"%~dp0node.exe" "%~dp0services\doubear\src\host-launcher.ts"
if errorlevel 1 pause
