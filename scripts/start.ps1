# 豆豆熊一键启动：检查运行环境、端口，打印本机和局域网地址，然后启动服务。
# 这个黑窗口不要关；关掉服务就停。密码、密钥、日记内容都不会打印。
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$port = if ($env:DOUBEAR_WEB_PORT) { [int]$env:DOUBEAR_WEB_PORT } else { 6820 }

function Find-Node {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  foreach ($candidate in @(
    (Join-Path $env:ProgramFiles 'nodejs\node.exe'),
    (Join-Path ${env:ProgramFiles(x86)} 'nodejs\node.exe')
  )) {
    if ($candidate -and (Test-Path $candidate)) { return $candidate }
  }
  return $null
}

$node = Find-Node
if (-not $node) {
  Write-Host '没找到 Node.js，先用 winget 安装（需要一点时间）…' -ForegroundColor Yellow
  $winget = Get-Command winget -ErrorAction SilentlyContinue
  if ($winget) {
    & winget install --id OpenJS.NodeJS.LTS --silent --accept-package-agreements --accept-source-agreements
    if ($LASTEXITCODE -ne 0) {
      Write-Host "winget 安装返回 $LASTEXITCODE。" -ForegroundColor Yellow
    }
    $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
    $node = Find-Node
  }
}
if (-not $node) {
  Write-Host '没有 Node.js。请手动安装：https://nodejs.org/zh-cn/download（勾选 Add to PATH），装好后再双击 start.bat。' -ForegroundColor Red
  Read-Host '按回车关闭'
  exit 1
}

$nodeVersion = (& $node -v).TrimStart('v')
if ([int]($nodeVersion.Split('.')[0]) -lt 22) {
  Write-Host "Node 版本过低：$nodeVersion（需要 >= 22.6）。请升级 Node.js。" -ForegroundColor Red
  Read-Host '按回车关闭'
  exit 1
}

# 端口被占用：停下，写清楚 PID，不继续启动
$busy = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if ($busy) {
  $ownerPid = $busy.OwningProcess
  $proc = Get-Process -Id $ownerPid -ErrorAction SilentlyContinue
  Write-Host "端口 $port 已经被占用，豆豆熊没有启动。" -ForegroundColor Red
  if ($proc) {
    Write-Host "占用 PID：$ownerPid（$($proc.ProcessName)）" -ForegroundColor Yellow
  } else {
    Write-Host "占用 PID：$ownerPid" -ForegroundColor Yellow
  }
  Write-Host "先关掉这个进程，或者设 DOUBEAR_WEB_PORT 换一个端口，再双击 start.bat。"
  Read-Host '按回车关闭'
  exit 1
}

Write-Host ''
Write-Host '豆豆熊服务正在启动。这个黑窗口不要关，关掉它服务就停。' -ForegroundColor Green
Write-Host ''
Write-Host "本机        http://127.0.0.1:$port/" -ForegroundColor Cyan
Write-Host "本机管理页  http://127.0.0.1:$port/admin" -ForegroundColor Cyan

$ips = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
  Where-Object { $_.IPAddress -ne '127.0.0.1' -and $_.IPAddress -ne '0.0.0.0' } |
  Select-Object -ExpandProperty IPAddress -Unique)
foreach ($ip in $ips) {
  Write-Host "局域网      http://${ip}:$port/" -ForegroundColor Cyan
}
if ($ips.Count -eq 0) {
  Write-Host '（没读到局域网 IPv4，确认这台机器已经连上网络）' -ForegroundColor Yellow
}

Write-Host ''
Write-Host "如果别的电脑打不开：右键管理员运行 scripts\firewall.ps1（只放行 TCP $port）。" -ForegroundColor Yellow
Write-Host ''

Set-Location (Join-Path $root 'services\doubear')
$env:DOUBEAR_HOST = '0.0.0.0'
$env:DOUBEAR_WEB_PORT = "$port"
& $node 'src/server.ts'
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
