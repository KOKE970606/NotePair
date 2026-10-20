# 交互发布：先做打包环境引导，再显示版本并询问；
# 输入 Q 退出；只有大写 Y 才构建。
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$desktop = Join-Path $repo 'desktop'
$versionFile = Join-Path $desktop 'version.json'
$localFile = Join-Path $desktop 'local.json'

function Get-CurrentVersion {
  if (Test-Path $versionFile) {
    try { return [string](Get-Content $versionFile -Raw -Encoding UTF8 | ConvertFrom-Json).version } catch {}
  }
  return '0.0.0'
}

function Get-NextVersion([string]$current) {
  $p = $current.Split('.') | ForEach-Object { [int]$_ }
  if ($p[0] -eq 0 -and $p[1] -eq 0 -and $p[2] -eq 0) { return '0.1.0' }
  return "$($p[0]).$($p[1]).$($p[2] + 1)"
}

# 1. 先检查 / 引导打包环境（含 Node、Electron、NSIS、签名工具）
& (Join-Path $PSScriptRoot 'check-build-env.ps1')

# 2. 第一次打包：在本机设置（服务器地址、签名来源）引导完再问版本
if (-not (Test-Path $localFile)) {
  Write-Host ''
  Write-Host '第一次打包，先做本机设置。' -ForegroundColor Cyan
  & (Join-Path $PSScriptRoot 'setup-desktop.ps1')
}

# 3. 显示当前版本和建议下一版
$current = Get-CurrentVersion
$next = Get-NextVersion $current

Write-Host ''
Write-Host '== 豆豆小镇桌面发布 ==' -ForegroundColor Cyan
Write-Host "当前桌面版本：$current"
Write-Host "建议下一版：  $next"
$typed = Read-Host "直接回车用 $next，或输入更高的版本号（输入 Q 退出）"

if ($typed -match '^\s*[Qq]\s*$') {
  Write-Host '已退出，没有构建。'
  exit 0
}

$target = if ([string]::IsNullOrWhiteSpace($typed)) { $next } else { $typed.Trim() }
if ($target -notmatch '^\d+\.\d+\.\d+$') { throw "版本号要是 x.y.z：$target" }
if ([version]$target -le [version]$current) {
  throw "版本号必须高于已经发布过的 $current（这次是 $target）"
}

# 4. 只有大写 Y 才构建
$confirm = Read-Host "确认构建 $target ？输入大写 Y 继续（其他键取消）"
if ($confirm -match '^\s*[Qq]\s*$') {
  Write-Host '已退出，没有构建。'
  exit 0
}
if ($confirm.Trim() -cne 'Y') {
  Write-Host '已取消，没有构建。'
  exit 0
}

& (Join-Path $PSScriptRoot 'build-desktop.ps1') -Version $target
