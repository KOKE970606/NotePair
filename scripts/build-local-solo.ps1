# 仅打本机已配对的单机版。首次从确定要使用的分支执行 -Pair，之后只需给出更高版本号。
[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidatePattern('^\d+\.\d+\.\d+$')][string]$Version,
  [switch]$Pair,
  [string]$NodeLicense
)
$ErrorActionPreference = 'Stop'
$node = (Get-Command node.exe).Source
if ((Get-FileHash -LiteralPath $node).Hash -ne '63C259C81E5D472B5F11C8D506070130CB04A1ECF84B80377A34ED6EC9048088') {
  throw '请使用 Node.js 官方 Windows x64 v24.14.0。'
}
$mode = if ($Pair) { 'pair' } else { 'build' }
$arguments = @("$PSScriptRoot\local-solo-build.cjs", $Version, $mode)
if ($NodeLicense) { $arguments += (Resolve-Path -LiteralPath $NodeLicense).Path }
& $node @arguments
if ($LASTEXITCODE -ne 0) { throw '本机单机版构建失败。' }
