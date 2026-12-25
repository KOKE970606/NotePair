@echo off
setlocal
cd /d "%~dp0"
set "NODE_OPTIONS="
set "NODE_PATH="
set "ELECTRON_RUN_AS_NODE="
node "%~dp0scripts\check-solo.mjs" --first-day-check --english
if errorlevel 1 pause
