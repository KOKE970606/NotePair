# 发布一版：检查都已提交 → 备份正在用的数据 → 跑测试 → 打安装包 → 记版本并提交 → 换正式主机并确认 → 放出安装包。
# 由 build_doubear_desk.bat / release_doubear_desk.bat 调用。换主机前失败不切换，切换后失败明确报告恢复状态。
# 正式主机只从正式文件夹（默认是仓库旁边的 <仓库名>-release）跑，开发文件夹的改动不会漏进去。
[CmdletBinding()]
param(
  [string]$Version,
  # 只检查能不能发布（都已提交），不做别的。打包脚本一开头先用它，免得问完版本号才发现还有改动。
  [switch]$CheckOnly
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'desktop-package.ps1')
. (Join-Path $PSScriptRoot 'publish-feed.ps1')
$repo = Split-Path -Parent $PSScriptRoot
$port = if ($env:DOUBEAR_WEB_PORT) { [int]$env:DOUBEAR_WEB_PORT } else { 6820 }
$releaseDir = if ($env:DOUBEAR_RELEASE_DIR) { $env:DOUBEAR_RELEASE_DIR } else { Join-Path (Split-Path -Parent $repo) ((Split-Path -Leaf $repo) + '-release') }
$staging = Join-Path $repo 'desktop\build\feed-staging'

function Step([string]$text) { Write-Host ''; Write-Host "== $text" -ForegroundColor Cyan }
function Stop-Release([string]$text, [string]$state = '正在用的主机和客户端都没动。') {
  Write-Host ''
  Write-Host $text -ForegroundColor Red
  Write-Host "这次没有发布。$state" -ForegroundColor Yellow
  exit 1
}
# 外部命令用 cmd 包一层：输出照常显示，PowerShell 5.1 不会把 stderr 当成出错。
function Invoke-Shown([string]$dir, [string]$command) {
  Push-Location $dir
  try { cmd /c "$command 2>&1" | Out-Host; return $LASTEXITCODE } finally { Pop-Location }
}
# 只要 git 的正文输出，换行符提示之类的 stderr 丢掉。
function Get-GitText([string]$dir, [string]$arguments) {
  $text = cmd /c "git -C `"$dir`" $arguments 2>nul"
  return @{ Code = $LASTEXITCODE; Text = @($text) }
}
function Get-HostVersion {
  try {
    $r = Invoke-WebRequest "http://127.0.0.1:$port/api/version" -UseBasicParsing -TimeoutSec 3
    return [string]($r.Content | ConvertFrom-Json).version
  } catch { return $null }
}
function Wait-HostVersion([string]$expected, [int]$seconds = 90) {
  for ($i = 0; $i -lt $seconds; $i++) {
    if ((Get-HostVersion) -eq $expected) {
      # 版本来自文件，再确认新进程已经能读库。空手账的 hasUsers 是 false，同样可用。
      try {
        $r = Invoke-WebRequest "http://127.0.0.1:$port/api/auth/status" -UseBasicParsing -TimeoutSec 3
        if (($r.Content | ConvertFrom-Json).hasUsers -is [bool]) { return $true }
      } catch { }
    }
    Start-Sleep -Seconds 1
  }
  return $false
}
function Start-ReleaseHost {
  Start-Process -FilePath (Join-Path $releaseDir 'start.bat') -WorkingDirectory $releaseDir | Out-Null
}
function Stop-Host {
  & (Join-Path $PSScriptRoot 'stop.ps1') | Out-Host
  return $LASTEXITCODE
}

# ---- 1. 都已提交 ----
$status = Get-GitText $repo 'status --porcelain'
if ($status.Code -ne 0) { Stop-Release '读不了仓库状态（git status 出错）。' }
$dirty = @($status.Text | Where-Object { $_ })
if ($dirty.Count) {
  Write-Host ''
  Write-Host '还有改动没提交，正式版只发已经提交的代码：' -ForegroundColor Red
  $dirty | Select-Object -First 15 | ForEach-Object { Write-Host "  $_" }
  if ($dirty.Count -gt 15) { Write-Host "  …还有 $($dirty.Count - 15) 个" }
  Write-Host '先提交（或检核后让 AI 提交），再来发布。没有构建。' -ForegroundColor Yellow
  exit 1
}
if ($CheckOnly) { exit 0 }

if ($Version -notmatch '^\d+\.\d+\.\d+$') { Stop-Release "版本号要是 x.y.z：$Version" }
$tag = "v$Version"
if ((Get-GitText $repo "rev-parse -q --verify refs/tags/$tag").Code -eq 0) { Stop-Release "已经有 $tag 这个发布记号了，换一个更高的版本号。" }

# ---- 1b. 先备份正在用的数据：换主机出了岔子，数据还能拿回来 ----
Step '备份正在用的数据'
# 备份和更新目录共用主机解析出的根，不改测试进程的环境变量。
$dataRoot = Get-DouBearPublishRoot
$feedDir = Join-Path $dataRoot 'desktop-updates'
& node (Join-Path $PSScriptRoot 'backup.mjs') --kind release --note $Version --root $dataRoot
if ($LASTEXITCODE -ne 0) { Stop-Release '数据没备份成功，先不发布。' }

# ---- 2. 测试 ----
Step '跑测试（服务端、桌面端）'
# 见 scripts/test.ps1：服务端 npm test，桌面端 node --test（没过再跑一次，两次都没过才算）。
& (Join-Path $PSScriptRoot 'test.ps1')
if ($LASTEXITCODE -ne 0) { Stop-Release '测试没过（哪一套见上面最后一行）。' }

# ---- 3. 打安装包（先放在暂存处，不给客户端） ----
Step "打安装包 $Version"
if (Test-Path $staging) { Remove-Item $staging -Recurse -Force }
try {
  & (Join-Path $PSScriptRoot 'build-desktop.ps1') -Version $Version -FeedDir $staging
  $config = Get-Content -LiteralPath (Join-Path $repo 'desktop\app-config.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  $approved = Get-DouBearStagedInstaller $staging $Version $config.publisherCert
} catch {
  Stop-Release "打包失败：$($_.Exception.Message)"
}

# ---- 4. 记版本：提交一次「发布 x.y.z」并打记号 ----
Step '记下版本'
$changed = @((Get-GitText $repo 'status --porcelain').Text | Where-Object { $_ } | ForEach-Object { $_.Substring(3).Trim('"') })
$unexpected = @($changed | Where-Object { $_ -notin @('desktop/package.json', 'desktop/version.json') })
if ($unexpected.Count) { Stop-Release "打包后多出了意料外的改动：$($unexpected -join '、')" '安装包已打好但没放出去，主机没动。' }
if ((Invoke-Shown $repo 'git add desktop/package.json desktop/version.json') -ne 0 -or
    (Invoke-Shown $repo "git commit -q -m `"发布 $Version`"") -ne 0 -or
    (Invoke-Shown $repo "git tag $tag") -ne 0) {
  Stop-Release '版本没能提交。' '安装包已打好但没放出去，主机没动。'
}
Write-Host "已提交「发布 $Version」，记号 $tag。没有推送到 GitHub。"

# ---- 5. 换正式主机，并确认它真的起来了 ----
Step '换正式主机'
$previous = $null
if (Test-Path (Join-Path $releaseDir '.git')) {
  $head = Get-GitText $releaseDir 'rev-parse HEAD'
  if ($head.Code -ne 0 -or -not $head.Text[0]) {
    Stop-Release '找不到正式文件夹的原提交，无法保证回退。' "版本 $Version 已提交，主机没动，安装包没放出去。"
  }
  $previous = [string]$head.Text[0]
}
$previousVersion = Get-HostVersion
try {
  $null = Get-DouBearStagedInstaller $staging $Version $config.publisherCert $approved.Bytes
  if ((Get-DouBearPublishRoot) -ne $dataRoot) { throw '备份后主机数据根发生变化。' }
} catch {
  Stop-Release "切换前核验失败：$($_.Exception.Message)" "版本 $Version 已提交，安装包没放出去。主机没动。"
}
if ((Stop-Host) -ne 0) { Stop-Release "端口 $port 被别的程序占着，没法换主机。" "版本 $Version 已提交，安装包没放出去。主机没动。" }
try {
  if ($previous) {
    if ((Invoke-Shown $releaseDir "git checkout -q --detach --force $tag") -ne 0) { throw '正式文件夹切不到新版本。' }
  } else {
    Write-Host "第一次发布：建正式文件夹 $releaseDir"
    if ((Invoke-Shown $repo "git worktree add -q --detach `"$releaseDir`" $tag") -ne 0) { throw '建不了正式文件夹。' }
  }
  Start-ReleaseHost
  Write-Host "等待新主机通过健康检查（版本 $Version）…"
  if (-not (Wait-HostVersion $Version)) { throw '新主机未通过健康检查。' }
} catch {
  $reason = $_.Exception.Message
  try {
    # 启动命令抛错时也可能已有进程。端口仍被占用时不能切换运行中的代码。
    if ((Stop-Host) -ne 0) { throw "无法确认端口 $port 已停，未回退文件，请检查主机进程。" }
    if (-not $previous) { throw '没有上一版可供切换，请检查正式文件夹。' }
    if ((Invoke-Shown $releaseDir "git checkout -q --detach --force $previous") -ne 0) { throw '无法切回上次提交，请检查正式文件夹。' }
    Start-ReleaseHost
    if (-not $previousVersion -or -not (Wait-HostVersion $previousVersion 60)) { throw '已换回上次提交，但未确认旧主机恢复，请检查主机。' }
    $state = "已换回上一版 $previousVersion，主机照常在跑。"
  } catch {
    $state = "未确认恢复：$($_.Exception.Message)"
  }
  Stop-Release $reason "$state 版本 $Version 已提交，安装包没放出去。"
}
Write-Host "新主机已起来，版本 $Version。" -ForegroundColor Green

# ---- 6. 放出安装包：主机确认没问题之后才让客户端更新 ----
Step '放出安装包'
try {
  $release = Get-DouBearStagedInstaller $staging $Version $config.publisherCert $approved.Bytes
  if ((Get-DouBearPublishRoot) -ne $dataRoot) { throw '主机数据根发生变化。' }
  Publish-DouBearFeed $feedDir $release $Version
} catch {
  Stop-Release "放出安装包失败：$($_.Exception.Message)" "主机已是 $Version，请核对更新目录。"
}

Write-Host ''
Write-Host '== 发布好了 ==' -ForegroundColor Green
Write-Host "版本：      $Version（记号 $tag，未推送）"
Write-Host "正式主机：  已起来，从 $releaseDir 运行"
Write-Host "安装包：    $($release.Installer.Name) 已放出，各台电脑的手账熊会自己更新"
exit 0
