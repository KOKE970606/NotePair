@echo off
setlocal
chcp 65001 >nul
set "NODE_OPTIONS="
set "NODE_PATH="
echo NotePair - offline local build check (Windows x64, Node.js 24.14.0)
echo No installation. Do not open the generated packages.
node --disable-warning=ExperimentalWarning "%~dp0scripts\verify-local-solo.mjs"
set "rc=%ERRORLEVEL%"
if not "%rc%"=="0" echo FAILED - see the first error above.
pause
exit /b %rc%
