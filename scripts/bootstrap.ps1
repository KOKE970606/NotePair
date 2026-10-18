<#
  DouBear 本机引导脚本（Windows / PowerShell 5.1 或 7 均可）

  一条命令把首版需要的运行时拉起来：
    1. 下载并静默安装官方 SiYuan（默认 3.8.7，可改）
    2. 建独立测试工作空间（不动你日常库）
    3. 生成 API token，写进数据根的 config/doubear.toml（不进 Git）
    4. 无界面启动 SiYuan 内核 HTTP 服务（127.0.0.1:6806）
    5. 冒烟：调一次 DouBear CLI

  用法：
    powershell -ExecutionPolicy Bypass -File scripts\bootstrap.ps1
    powershell -ExecutionPolicy Bypass -File scripts\bootstrap.ps1 -Root D:\DouBear -Restart
    powershell -ExecutionPolicy Bypass -File scripts\bootstrap.ps1 -SkipInstall

  说明：
    - 需要 Node >= 22.6（服务层直接跑 TypeScript，不引第三方依赖）。
    - 令牌只落在 <Root>\config\doubear.toml，仓库里没有它。
    - 可反复执行；不加 -Restart 时不会打断正在跑的内核。
#>
[CmdletBinding()]
param(
  [string]$Root = (Join-Path $env:USERPROFILE 'DouBear'),
  [int]$Port = 6806,
  [string]$SiYuanVersion = '3.8.7',
  [string]$Mirror = 'https://gh-proxy.com/',
  [int]$Connections = 8,
  [switch]$SkipInstall,
  [switch]$Restart
)

$ErrorActionPreference = 'Stop'

function Write-Step($msg) { Write-Host "==> $msg" -ForegroundColor Cyan }
function Write-Ok($msg) { Write-Host "    $msg" -ForegroundColor Green }
function Write-Utf8NoBom([string]$path, [string]$text) {
  [IO.File]::WriteAllText($path, $text, (New-Object System.Text.UTF8Encoding($false)))
}

$installDir = Join-Path $env:LOCALAPPDATA 'Programs\SiYuan'
$kernel = Join-Path $installDir 'resources\kernel\SiYuan-Kernel.exe'
$ws = Join-Path $Root 'siyuan'
$confDir = Join-Path $Root 'config'
$confFile = Join-Path $confDir 'doubear.toml'
$logDir = Join-Path $Root 'logs'
$kernelLog = Join-Path $logDir 'kernel.log'

# ---------- 0. 环境检查 ----------
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw "找不到 node，请先装 Node >= 22.6" }
$nodeVersion = (node -v).TrimStart('v')
if ([int]($nodeVersion.Split('.')[0]) -lt 22) { throw "Node 版本过低：$nodeVersion（需要 >= 22.6）" }

# ---------- 1. 安装 ----------
if (-not $SkipInstall -and -not (Test-Path $kernel)) {
  Write-Step "安装 SiYuan $SiYuanVersion 到 $installDir"
  $tmp = Join-Path $env:TEMP "doubear-siyuan-$SiYuanVersion"
  New-Item -ItemType Directory -Force -Path $tmp | Out-Null
  $exe = Join-Path $tmp "siyuan-$SiYuanVersion-win.exe"
  $gh = "https://github.com/siyuan-note/siyuan/releases/download/v$SiYuanVersion/siyuan-$SiYuanVersion-win.exe"
  $url = if ($Mirror) { $Mirror.TrimEnd('/') + '/' + $gh } else { $gh }

  if (-not (Test-Path $exe)) {
    $head = curl.exe -sSI -L --max-time 30 $url
    $len = ($head | Select-String -Pattern '^content-length:\s*(\d+)' -CaseSensitive:$false).Matches.Groups[1].Value
    if (-not $len) { throw "拿不到安装包大小，检查网络或改 -Mirror" }
    $size = [int64]$len
    Write-Ok ("下载 {0:N0} MB（{1} 线程）" -f ($size / 1MB), $Connections)
    $chunk = [int64][math]::Ceiling($size / $Connections)
    $procs = @()
    for ($i = 0; $i -lt $Connections; $i++) {
      $s = $i * $chunk
      $e = [math]::Min($s + $chunk - 1, $size - 1)
      $part = Join-Path $tmp ("part{0:D2}" -f $i)
      if ((Test-Path $part) -and ((Get-Item $part).Length -eq ($e - $s + 1))) { continue }
      $procs += Start-Process -FilePath 'curl.exe' -NoNewWindow -PassThru -ArgumentList @(
        '-sS', '-L', '--max-time', '2400', '-r', "$s-$e", '-o', $part, $url)
    }
    $procs | ForEach-Object { $_.WaitForExit() }
    $parts = (Get-ChildItem $tmp -Filter 'part*' | Sort-Object Name).FullName
    if (Test-Path $exe) { Remove-Item $exe -Force }
    cmd /c "copy /b $($parts -join '+') `"$exe`" >NUL"
    if ((Get-Item $exe).Length -ne $size) { throw "安装包拼接后大小不一致" }
    Write-Ok "校验通过"
  }

  $p = Start-Process -FilePath $exe -ArgumentList @('/S', "/D=$installDir") -Wait -PassThru
  if ($p.ExitCode -ne 0 -or -not (Test-Path $kernel)) { throw "安装失败（exit=$($p.ExitCode)）" }
  Write-Ok "已安装 $installDir"
} else {
  Write-Step "SiYuan 已就位，跳过安装"
}

# ---------- 2. 工作空间 ----------
Write-Step "准备数据目录 $Root"
foreach ($d in @($ws, (Join-Path $ws 'conf'), (Join-Path $ws 'data'), (Join-Path $ws 'temp'),
                 $confDir, $logDir, (Join-Path $Root 'events'), (Join-Path $Root 'model-calls'),
                 (Join-Path $Root 'ledgers'), (Join-Path $env:USERPROFILE '.config\siyuan'))) {
  New-Item -ItemType Directory -Force -Path $d | Out-Null
}
$wsConf = Join-Path $ws 'conf\conf.json'

# ---------- 3. 令牌与配置 ----------
$token = ''
if (Test-Path $confFile) {
  $m = Select-String -Path $confFile -Pattern '^\s*token\s*=\s*"([^"]*)"' | Select-Object -First 1
  if ($m) { $token = $m.Matches.Groups[1].Value }
}
if (-not $token) {
  $bytes = New-Object byte[] 24
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $token = -join ($bytes | ForEach-Object { $_.ToString('x2') })
  Write-Step "生成新令牌"
}

if (-not (Test-Path $wsConf)) {
  $obj = @{
    lang = 'zh-CN'
    system = @{ workspaceDir = $ws; container = 'windows'; id = '' }
    api = @{ token = $token }
    appearance = @{ mode = 0 }
  }
  Write-Utf8NoBom $wsConf ($obj | ConvertTo-Json -Depth 6)
} else {
  $c = [IO.File]::ReadAllText($wsConf, [Text.Encoding]::UTF8) | ConvertFrom-Json
  if (-not $c.api) { $c | Add-Member -NotePropertyName api -NotePropertyValue @{ token = $token } }
  else { $c.api | Add-Member -NotePropertyName token -NotePropertyValue $token -Force }
  Write-Utf8NoBom $wsConf ($c | ConvertTo-Json -Depth 8)
}

if (-not (Test-Path $confFile)) {
  $rootEsc = $Root.Replace('\', '\\')
  $lines = @(
    '[siyuan]',
    "url = ""http://127.0.0.1:$Port""",
    "token = ""$token""",
    'notebook = ""',
    '',
    '[paths]',
    "root = ""$rootEsc""",
    '',
    '[models.high_frequency]', 'provider = ""', 'model = ""', '',
    '[models.mid_frequency]', 'provider = ""', 'model = ""', '',
    '[models.low_frequency]', 'provider = ""', 'model = ""', ''
  )
  Write-Utf8NoBom $confFile ($lines -join "`r`n")
  Write-Ok "写入 $confFile"
} else { Write-Ok "沿用已有配置（令牌不打印）" }

# ---------- 4. 起内核 ----------
$listening = $false
try { $listening = (Test-NetConnection -ComputerName 127.0.0.1 -Port $Port -InformationLevel Quiet -WarningAction SilentlyContinue) } catch {}
if ($listening -and $Restart) {
  Write-Step "重启内核"
  Get-Process SiYuan-Kernel -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $kernel } | Stop-Process -Force
  Start-Sleep -Seconds 2
  $listening = $false
}
if (-not $listening) {
  Write-Step "启动思源内核（无界面）"
  Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
  Start-Process -FilePath $kernel -WindowStyle Hidden -ArgumentList @(
    'serve', '-w', $ws, '--port', "$Port", '--mode', 'prod') `
    -RedirectStandardOutput $kernelLog -RedirectStandardError (Join-Path $logDir 'kernel.err.log') | Out-Null
  $up = $false
  for ($i = 0; $i -lt 60; $i++) {
    Start-Sleep -Milliseconds 500
    try {
      $r = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/system/version" -Method Post `
        -Headers @{ Authorization = "Token $token" } -ContentType 'application/json' -Body '{}' -TimeoutSec 2
      if ($r.code -eq 0) { $up = $true; break }
    } catch {}
  }
  if (-not $up) { throw "内核没起来，看 $kernelLog" }
}
$ver = (Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/system/version" -Method Post `
  -Headers @{ Authorization = "Token $token" } -ContentType 'application/json' -Body '{}' -TimeoutSec 5).data
Write-Ok "内核在线：v$ver @ http://127.0.0.1:$Port"

# ---------- 5. 冒烟 ----------
Write-Step "DouBear 冒烟"
Push-Location (Join-Path $PSScriptRoot '..\services\doubear')
try {
  node src/cli.ts status
  if ($LASTEXITCODE -ne 0) { throw "CLI 冒烟失败" }
} finally { Pop-Location }

Write-Host ""
Write-Host "就绪。常用命令（在仓库根目录执行）：" -ForegroundColor Green
Write-Host "  node services/doubear/src/cli.ts status"
Write-Host "  node services/doubear/src/cli.ts save --text ""今天想做：整理面包店记录"""
Write-Host "  node services/doubear/src/cli.ts clockout"
Write-Host "  node services/doubear/src/cli.ts image --file assets/art/town-v1/frame-daisy.png"
Write-Host "数据根：$Root（配置含令牌，不进 Git）"
