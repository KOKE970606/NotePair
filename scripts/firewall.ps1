# 只给豆豆小镇放行一个 TCP 端口的入站；需要管理员权限。
[CmdletBinding()]
param([int]$Port = 6820)

$ErrorActionPreference = 'Stop'

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Host '需要管理员权限，正在重新打开…'
  Start-Process powershell -Verb RunAs -ArgumentList @(
    '-NoProfile', '-ExecutionPolicy', 'Bypass',
    '-File', "`"$PSCommandPath`"", '-Port', "$Port"
  )
  exit
}

$name = "DouBear $Port"
Get-NetFirewallRule -DisplayName $name -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule `
  -DisplayName $name `
  -Description '豆豆小镇本机服务的局域网入站（只这一个端口）' `
  -Direction Inbound `
  -Action Allow `
  -Protocol TCP `
  -LocalPort $Port `
  -Profile Any | Out-Null

Write-Host "已放行 TCP $Port 入站（规则：$name）。只放开这一个端口。" -ForegroundColor Green
Read-Host '按回车关闭'
