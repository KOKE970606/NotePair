# 检核：用开发中的代码、在一份数据副本上试新东西。正在用的主机、手账熊和真实记录都不动。
# 由仓库根目录的 检核.bat 调用。关掉检核版手账熊，检核主机跟着停。
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$port = 16820
$source = if ($env:DOUBEAR_CHECK_SOURCE) { $env:DOUBEAR_CHECK_SOURCE } else { Join-Path $env:USERPROFILE 'DouBear' }
$checkHome = if ($env:DOUBEAR_CHECK_HOME) { $env:DOUBEAR_CHECK_HOME } else { Join-Path $env:LOCALAPPDATA 'DouBear-check' }
$checkRoot = Join-Path $checkHome 'root'
$profileDir = Join-Path $checkHome 'profile'
$electron = Join-Path $repo 'desktop\node_modules\electron\dist\electron.exe'

function Fail([string]$text) {
  Write-Host ''
  Write-Host $text -ForegroundColor Red
  exit 1
}

$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { Fail '没有 Node.js，先双击 start.bat 按提示装好。' }
if (-not (Test-Path $electron)) { Fail '没找到开发用的 Electron（desktop\node_modules），先运行一次打包环境检查 scripts\check-build-env.ps1。' }

# 上一次检核没关干净的主机：确认是手账熊自己的才结束它。
$busy = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if ($busy) {
  $info = Get-CimInstance Win32_Process -Filter "ProcessId=$($busy.OwningProcess)" -ErrorAction SilentlyContinue
  if ($info -and $info.Name -eq 'node.exe' -and $info.CommandLine -match 'server\.ts') {
    Stop-Process -Id $busy.OwningProcess -Force
    Start-Sleep -Milliseconds 800
  } else {
    Fail "端口 $port 被别的程序占着，检核主机起不来。"
  }
}

# 键盘和鼠标计数小助手：源码改过才重编。
& (Join-Path $PSScriptRoot 'build-keycount.ps1')
# 桌面收纳盒小助手：源码改过才重编。
& (Join-Path $PSScriptRoot 'build-tray-helper.ps1')

Write-Host '== 复制一份最新的数据' -ForegroundColor Cyan
& $node (Join-Path $PSScriptRoot 'check-copy.mjs') $source $checkRoot
if ($LASTEXITCODE -ne 0) { Fail '数据副本没复制成功。' }
foreach ($dir in @('assets', 'note-assets')) {
  $from = Join-Path $source "data\$dir"
  if (-not (Test-Path $from)) { continue }
  cmd /c "robocopy `"$from`" `"$(Join-Path $checkRoot "data\$dir")`" /MIR /NFL /NDL /NJH /NJS /NP" | Out-Null
  if ($LASTEXITCODE -ge 8) { Fail "图片没复制成功（robocopy $LASTEXITCODE）。" }
}

# 检核版手账熊在本机还记着上一次检核的贴、图片和未补传的图章。
# 副本每次都是新复制的，旧记录会比副本新，一存就被判成「已在别处改过」。
# 所以每次都清掉，只留登录和抽屉状态（tools.json、last-identity.json）。
$localCache = Join-Path $profileDir 'sticky-m2'
if (Test-Path $localCache) {
  Get-ChildItem $localCache -Directory | ForEach-Object {
    Get-ChildItem $_.FullName -Directory | ForEach-Object {
      foreach ($dir in @('notes', 'assets')) {
        $target = Join-Path $_.FullName $dir
        if (Test-Path $target) { Remove-Item $target -Recurse -Force }
      }
      $stamps = Join-Path $_.FullName 'day-meta.json'
      if (Test-Path -LiteralPath $stamps -PathType Leaf) { Remove-Item -LiteralPath $stamps -Force }
    }
  }
}

Write-Host '== 用开发中的代码起检核主机' -ForegroundColor Cyan
$env:DOUBEAR_ROOT = $checkRoot
$env:DOUBEAR_WEB_PORT = "$port"
$env:DOUBEAR_HOST = '127.0.0.1'
# 检核主机读来信时带上草稿（信封上贴「草稿」小胶带）；正式主机不设这个，永远只给已寄出的。
$env:DOUBEAR_LETTER_DRAFTS = '1'
# 检核主机的管理页「知识库」一页多一个「当成已经跨日，跑一次后台寄送」，不用等到明天看自动寄送。
$env:DOUBEAR_CHECK_TOOLS = '1'
$hostProc = Start-Process -FilePath $node -ArgumentList 'src/server.ts' -WorkingDirectory (Join-Path $repo 'services\doubear') -NoNewWindow -PassThru
try {
  $up = $false
  for ($i = 0; $i -lt 30 -and -not $up; $i++) {
    Start-Sleep -Seconds 1
    if ($hostProc.HasExited) { break }
    try { $up = (Invoke-WebRequest "http://127.0.0.1:$port/api/auth/status" -UseBasicParsing -TimeoutSec 2).StatusCode -eq 200 } catch {}
  }
  if (-not $up) { Fail '检核主机没起来，原因在上面几行。' }

  Write-Host '== 打开检核版手账熊' -ForegroundColor Cyan
  Write-Host '  小镇窗口右下角有一行红字「检核版」。手账记录写入副本。'
  Write-Host '  收纳盒连接真实 Windows 桌面。Delete、右键菜单和外拖创建快捷方式都会作用于真实桌面。' -ForegroundColor Yellow
  Write-Host '  第一次检核要用平时的账号登录一次，之后会记住。'
  Write-Host "  写信、改信：浏览器打开 http://127.0.0.1:$port/admin （管理密码和正在用的一样）。草稿在检核版里也看得到。"
  Write-Host "  知识库：手账抽屉里拖出放大镜；管理页「知识库」一页能看攒进来的条目，还能「当成已经跨日，跑一次后台寄送」。"
  Write-Host '  退出手账熊以后，管理页还开着；在这个黑窗口按回车，检核才结束。'
  $env:DOUBEAR_SERVER_URL = "http://127.0.0.1:$port"
  $env:DOUBEAR_TEST_USER_DATA = $profileDir
  $env:DOUBEAR_CHECK = '1'
  $app = Start-Process -FilePath $electron -ArgumentList "`"$(Join-Path $repo 'desktop')`"" -PassThru
  $app.WaitForExit()
  # 手账熊关了，管理页还要能接着检核：等这里按回车，再停检核主机。
  Write-Host ''
  Write-Host "检核版手账熊已关。管理页 http://127.0.0.1:$port/admin 还开着，可以接着看。" -ForegroundColor Cyan
  if (-not $hostProc.HasExited) { [void](Read-Host '看完了在这里按回车，结束检核') }
} finally {
  if (-not $hostProc.HasExited) { Stop-Process -Id $hostProc.Id -Force -ErrorAction SilentlyContinue }
}
Write-Host ''
Write-Host '检核结束，检核主机已停。正在用的主机和数据没有动过。' -ForegroundColor Green
