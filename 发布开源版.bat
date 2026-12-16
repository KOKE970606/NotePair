@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0" || exit /b 1
where.exe node.exe >nul 2>&1
if errorlevel 1 (
    echo 没找到 Node.js，请安装项目使用的 Node.js 24 后重试。
    if "%~1"=="" pause
    exit /b 1
)
node.exe "%~dp0scripts\release-public.mjs" %*
set "rc=%errorlevel%"
if "%~1"=="" pause
exit /b %rc%
