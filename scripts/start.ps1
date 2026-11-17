# 豆豆小镇一键启动：检查运行环境、端口，打印本机和局域网地址，然后启动服务。
# 这个黑窗口不要关；关掉服务就停。密码、密钥、日记内容都不会打印。
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$port = if ($env:DOUBEAR_WEB_PORT) { [int]$env:DOUBEAR_WEB_PORT } else { 6820 }
# 发布脚本换主机前会留这个记号；主机停了以后有记号就安静关窗，没有就是意外停了。
$stopMarker = Join-Path $env:TEMP "doubear-host-$port.stopping"

# 正式主机只从正式文件夹跑：开发文件夹里双击 start.bat，会转去正式文件夹启动。
$releaseDir = if ($env:DOUBEAR_RELEASE_DIR) { $env:DOUBEAR_RELEASE_DIR } else { Join-Path (Split-Path -Parent $root) ((Split-Path -Leaf $root) + '-release') }
$releaseStart = Join-Path $releaseDir 'scripts\start.ps1'
if ((Test-Path $releaseStart) -and ((Resolve-Path $releaseDir).Path.TrimEnd('\') -ne $root.TrimEnd('\'))) {
  Write-Host "从正式文件夹启动：$releaseDir" -ForegroundColor Cyan
  & $releaseStart
  exit $LASTEXITCODE
}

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

# 端口被占用：先确认是不是豆豆小镇自己的服务；是的话可以结束它再启动
$busy = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if ($busy) {
  $ownerPid = $busy.OwningProcess
  $proc = Get-Process -Id $ownerPid -ErrorAction SilentlyContinue
  if (Test-DouBearProcess $ownerPid $port) {
    Write-Host "端口 $port 上已经是豆豆小镇服务（PID $ownerPid）。" -ForegroundColor Yellow
    $answer = Read-Host '输入 Y 结束它并重新启动；直接回车退出'
    if ($answer -match '^[Yy]$') {
      Write-Host "正在结束旧服务 PID $ownerPid…" -ForegroundColor Yellow
      Set-Content -Path $stopMarker -Value $ownerPid -Encoding ASCII
      Stop-Process -Id $ownerPid -Force -ErrorAction SilentlyContinue
      for ($i = 0; $i -lt 20; $i++) {
        Start-Sleep -Milliseconds 300
        if (-not (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)) { break }
      }
      if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) {
        Write-Host "旧服务还没退干净，端口 $port 仍被占用。" -ForegroundColor Red
        Read-Host '按回车关闭'
        exit 1
      }
      Write-Host '旧服务已结束，重新启动。' -ForegroundColor Green
    } else {
      Write-Host '没有重启，旧服务继续运行。'
      exit 0
    }
  } else {
    Write-Host "端口 $port 已经被占用，豆豆小镇没有启动。" -ForegroundColor Red
    if ($proc) {
      Write-Host "占用 PID：$ownerPid（$($proc.ProcessName)）" -ForegroundColor Yellow
    } else {
      Write-Host "占用 PID：$ownerPid" -ForegroundColor Yellow
    }
    Write-Host "这个不是豆豆小镇服务，脚本不会结束它。先手动关掉，或者设 DOUBEAR_WEB_PORT 换一个端口，再双击 start.bat。"
    Read-Host '按回车关闭'
    exit 1
  }
}

Write-Host ''
Write-Host '豆豆小镇服务正在启动。这个黑窗口不要关，关掉它服务就停。' -ForegroundColor Green
Write-Host ''
Write-Host "本机        http://127.0.0.1:$port/   （管理页 /admin）" -ForegroundColor Cyan

# 只列一条真能连的局域网地址：跳过 169.254 链路本地和没有默认网关的适配器
$lan = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
  Where-Object {
    $_.IPAddress -ne '127.0.0.1' -and $_.IPAddress -ne '0.0.0.0' -and
    $_.IPAddress -notlike '169.254.*' -and $_.PrefixOrigin -ne 'WellKnown'
  } |
  ForEach-Object {
    $cfg = Get-NetIPConfiguration -InterfaceAlias $_.InterfaceAlias -ErrorAction SilentlyContinue
    [pscustomobject]@{ Ip = $_.IPAddress; Gw = [bool]($cfg -and $cfg.IPv4DefaultGateway) }
  } |
  Sort-Object -Property Gw -Descending |
  Select-Object -Property Ip -First 1)
if ($lan) {
  Write-Host "局域网      http://$($lan.Ip):$port/" -ForegroundColor Cyan
} else {
  Write-Host '局域网      （没读到可用的 IPv4，确认这台机器已连上网络）' -ForegroundColor Yellow
}

Write-Host ''
Write-Host "如果别的电脑打不开：右键管理员运行 scripts\firewall.ps1（只放行 TCP $port）。" -ForegroundColor Yellow
Write-Host ''

Set-Location (Join-Path $root 'services\doubear')
$env:DOUBEAR_HOST = '0.0.0.0'
$env:DOUBEAR_WEB_PORT = "$port"
Remove-Item $stopMarker -Force -ErrorAction SilentlyContinue
& $node 'src/server.ts'
# 是发布或 stop.bat 停的：安静关窗。不是的话就是意外停了，把窗口留着看原因。
if (Test-Path $stopMarker) {
  Remove-Item $stopMarker -Force -ErrorAction SilentlyContinue
  exit 0
}
Write-Host ''
Write-Host '豆豆小镇服务意外停了，原因在上面几行。重新双击 start.bat 可以再启动。' -ForegroundColor Red
Read-Host '按回车关闭'
exit 0
