# 直接发布：先检查打包环境，自动递增版本并构建；也可传版本号。
# 用法：powershell -ExecutionPolicy Bypass -File scripts\release.ps1
#       powershell -ExecutionPolicy Bypass -File scripts\release.ps1 0.3.0
[CmdletBinding()]
param([string]$Version)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$desktop = Join-Path $repo 'desktop'
$versionFile = Join-Path $desktop 'version.json'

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

function Assert-TargetVersion([string]$target, [string]$current) {
  if ($target -notmatch '^\d+\.\d+\.\d+$') { throw "版本号要是 x.y.z：$target" }
  if ([version]$target -le [version]$current) {
    throw "版本号必须高于已经发布过的 $current（这次是 $target）"
  }
}

& (Join-Path $PSScriptRoot 'check-build-env.ps1')

$current = Get-CurrentVersion
$target = if ([string]::IsNullOrWhiteSpace($Version)) { Get-NextVersion $current } else { $Version.Trim() }
Assert-TargetVersion $target $current

if (-not (Test-Path (Join-Path $desktop 'local.json'))) {
  Write-Host '还没有本机设置，先做一次首次打包设置。' -ForegroundColor Yellow
  & (Join-Path $PSScriptRoot 'setup-desktop.ps1')
}

Write-Host ''
Write-Host "桌面版本：$current → $target" -ForegroundColor Cyan
& (Join-Path $PSScriptRoot 'build-desktop.ps1') -Version $target
