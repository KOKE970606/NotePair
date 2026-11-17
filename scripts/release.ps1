# 发布一版。两个入口共用这一份：
#   build_doubear_desk.bat   → 小版本号自动加一（也可以传版本号：release.ps1 0.3.0）
#   release_doubear_desk.bat → -Ask：显示当前版本，问你用哪个版本号，输入大写 Y 才开始
# 选好版本后交给 publish.ps1：测试、打包、记版本、换正式主机、放出安装包，一步不成就停。
[CmdletBinding()]
param(
  [string]$Version,
  [switch]$Ask
)

$ErrorActionPreference = 'Stop'
$desktop = Join-Path (Split-Path -Parent $PSScriptRoot) 'desktop'
$versionFile = Join-Path $desktop 'version.json'

# 正式版只发已经提交的代码：先看一眼，还有改动就不往下走，免得问完版本号才发现。
& (Join-Path $PSScriptRoot 'publish.ps1') -CheckOnly
if ($LASTEXITCODE -ne 0) { exit 1 }

# 打包环境（Node、Electron、NSIS、签名工具）；第一次打包先做本机设置（服务器地址、签名来源）。
& (Join-Path $PSScriptRoot 'check-build-env.ps1')
if (-not (Test-Path (Join-Path $desktop 'local.json'))) {
  Write-Host ''
  Write-Host '第一次打包，先做本机设置。' -ForegroundColor Cyan
  & (Join-Path $PSScriptRoot 'setup-desktop.ps1')
}

$current = '0.0.0'
if (Test-Path $versionFile) {
  try { $current = [string](Get-Content $versionFile -Raw -Encoding UTF8 | ConvertFrom-Json).version } catch {}
}
$p = $current.Split('.') | ForEach-Object { [int]$_ }
$next = if ($current -eq '0.0.0') { '0.1.0' } else { "$($p[0]).$($p[1]).$($p[2] + 1)" }

$target = if ([string]::IsNullOrWhiteSpace($Version)) { $next } else { $Version.Trim() }
if ($Ask) {
  Write-Host ''
  Write-Host '== 豆豆小镇发布 ==' -ForegroundColor Cyan
  Write-Host "当前版本：  $current"
  Write-Host "建议下一版：$next"
  $typed = Read-Host "直接回车用 $next，或输入更高的版本号（输入 Q 退出）"
  if ($typed -match '^\s*[Qq]\s*$') { Write-Host '已退出，没有发布。'; exit 0 }
  if (-not [string]::IsNullOrWhiteSpace($typed)) { $target = $typed.Trim() }
}
if ($target -notmatch '^\d+\.\d+\.\d+$') { throw "版本号要是 x.y.z：$target" }
if ([version]$target -le [version]$current) { throw "版本号必须高于已经发布过的 $current（这次是 $target）" }
if ($Ask) {
  $confirm = Read-Host "确认发布 $target ？输入大写 Y 继续（其他键取消）"
  if ($confirm.Trim() -cne 'Y') { Write-Host '已取消，没有发布。'; exit 0 }
}

Write-Host ''
Write-Host "版本：$current → $target" -ForegroundColor Cyan
& (Join-Path $PSScriptRoot 'publish.ps1') -Version $target
exit $LASTEXITCODE
