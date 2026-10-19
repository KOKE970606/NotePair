$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$port = 6820
$url = "http://127.0.0.1:$port/"
$admin = "http://127.0.0.1:$port/admin"

$node = $null
$cmd = Get-Command node -ErrorAction SilentlyContinue
if ($cmd) { $node = $cmd.Source }
if (-not $node) {
  $candidate = Join-Path $env:ProgramFiles "nodejs\node.exe"
  if (Test-Path $candidate) { $node = $candidate }
}
if (-not $node) {
  Write-Host "找不到 Node.js。请先安装，并勾选 Add to PATH。"
  exit 1
}

$busy = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
if ($busy) {
  Write-Host "6820 上已经有一份服务，这个窗口看不到它的日志。"
  Write-Host "登录  $url"
  Write-Host "管理  $admin"
  Write-Host "先关掉那份服务，再双击 start.bat，日志才会留在这个黑窗口里。"
  Read-Host "按回车关闭这个窗口"
  exit 0
}

Write-Host "豆豆熊服务已启动。这个黑窗口不要关，关掉服务就停。"
Write-Host "登录  $url"
Write-Host "管理  $admin"
Write-Host "下面是服务日志。"
Write-Host ""
Set-Location (Join-Path $root "services\doubear")
& $node "src/server.ts"
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }