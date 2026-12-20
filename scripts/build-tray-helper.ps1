# 编译桌面收纳盒小助手：desktop\tray-helper\TrayHelper.cs → tray-helper.exe。
# 用 Windows 自带的 .NET Framework 编译器，不新增依赖。源码没变就不重编。
# 必须编成 x64：STRRET 在 64 位下是 272 字节，跟 32 位布局不一样。
[CmdletBinding()]
param([switch]$Force, [string]$OutputDir)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$dir = Join-Path $repo 'desktop\tray-helper'
$source = Join-Path $dir 'TrayHelper.cs'
if (!$OutputDir) { $OutputDir = $dir }
$exe = Join-Path $OutputDir 'tray-helper.exe'
if (-not $Force -and (Test-Path $exe) -and (Get-Item $exe).LastWriteTimeUtc -ge (Get-Item $source).LastWriteTimeUtc) { return }
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { $csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe' }
if (-not (Test-Path $csc)) { throw '没找到 Windows 自带的 .NET 编译器（csc.exe），编不了桌面收纳盒小助手。' }
$out = & $csc /nologo /optimize+ /target:exe /platform:x64 /r:System.Drawing.dll /r:System.Windows.Forms.dll "/out:$exe" $source 2>&1
if ($LASTEXITCODE -ne 0) { $out | Out-Host; throw '桌面收纳盒小助手编译失败。' }
Write-Host "桌面收纳盒小助手已编好：$exe"
