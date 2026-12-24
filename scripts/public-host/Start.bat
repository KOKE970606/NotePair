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
set "DOUBEAR_MANAGED_HOST="
set "DOUBEAR_HOST_PROBE="
if not exist "%~dp0node.exe" goto incomplete
if not exist "%~dp0host-console.mjs" goto incomplete
if not exist "%~dp0host-messages.mjs" goto incomplete
if not exist "%~dp0services\doubear\src\host-launcher.ts" goto incomplete
set "previousCP="
for /f "tokens=2 delims=:" %%p in ('chcp 2^>nul') do set "previousCP=%%p"
chcp 65001 >nul 2>&1
"%~dp0node.exe" "%~dp0host-console.mjs"
set "result=%errorlevel%"
if defined previousCP chcp %previousCP% >nul 2>&1
if not "%result%"=="0" pause
exit /b %result%

:incomplete
echo NotePair - Extract the entire Host ZIP, then run Start.bat again.
pause
exit /b 1
