# 编译键盘和鼠标计数小助手：desktop\keycount\KeyCount.cs → keycount.exe。
# 用 Windows 自带的 .NET Framework 编译器，不新增依赖。源码没变就不重编。
[CmdletBinding()]
param([switch]$Force, [string]$OutputDir)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$dir = Join-Path $repo 'desktop\keycount'
$source = Join-Path $dir 'KeyCount.cs'
if (!$OutputDir) { $OutputDir = $dir }
$exe = Join-Path $OutputDir 'keycount.exe'
if (-not $Force -and (Test-Path $exe) -and (Get-Item $exe).LastWriteTimeUtc -ge (Get-Item $source).LastWriteTimeUtc) { return }
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { $csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe' }
if (-not (Test-Path $csc)) { throw '没找到 Windows 自带的 .NET 编译器（csc.exe），编不了计数小助手。' }
$out = & $csc /nologo /optimize+ /target:exe /platform:anycpu "/out:$exe" $source 2>&1
if ($LASTEXITCODE -ne 0) { $out | Out-Host; throw '计数小助手编译失败。' }
Write-Host "计数小助手已编好：$exe"
