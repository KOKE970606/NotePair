# 停止豆豆小镇服务：只结束端口上确认是豆豆小镇的 node 进程，别的进程不碰。
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$port = if ($env:DOUBEAR_WEB_PORT) { [int]$env:DOUBEAR_WEB_PORT } else { 6820 }

function Test-DouBearProcess([int]$ProcessId, [int]$Port) {
  $info = Get-CimInstance Win32_Process -Filter "ProcessId=$ProcessId" -ErrorAction SilentlyContinue
  if (-not $info) { return $false }
  if ($info.Name -ne 'node.exe') { return $false }
  if ($info.CommandLine -notmatch 'server\.ts') { return $false }
  try {
    $r = Invoke-WebRequest "http://127.0.0.1:$Port/api/auth/status" -UseBasicParsing -TimeoutSec 3
    return ($r.StatusCode -eq 200 -and $r.Content -match 'hasUsers')
  } catch {
    return $false
  }
}

$busy = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $busy) {
  Write-Host "端口 $port 上没有豆豆小镇服务在运行。"
  exit 0
}

$ownerPid = $busy.OwningProcess
$proc = Get-Process -Id $ownerPid -ErrorAction SilentlyContinue
if (-not (Test-DouBearProcess $ownerPid $port)) {
  Write-Host "端口 $port 被 PID $ownerPid（$($proc.ProcessName)）占用，但不是豆豆小镇服务，没有结束它。" -ForegroundColor Yellow
  exit 1
}

Write-Host "正在结束豆豆小镇服务 PID $ownerPid…" -ForegroundColor Yellow
# 留个记号，服务那个黑窗口就知道是有意停的，安静关掉。
Set-Content -Path (Join-Path $env:TEMP "doubear-host-$port.stopping") -Value $ownerPid -Encoding ASCII
Stop-Process -Id $ownerPid -Force -ErrorAction SilentlyContinue
for ($i = 0; $i -lt 20; $i++) {
  Start-Sleep -Milliseconds 300
  if (-not (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)) { break }
}
if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) {
  Write-Host "端口 $port 还被占用，没退干净。" -ForegroundColor Red
  exit 1
}
Write-Host "豆豆小镇服务已结束（PID $ownerPid）。" -ForegroundColor Green
exit 0
