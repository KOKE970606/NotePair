@echo off
setlocal
cd /d "%~dp0"
node "%~dp0scripts\check-solo.mjs"
if errorlevel 1 pause
