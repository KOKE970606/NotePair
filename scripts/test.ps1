# 一条命令跑两套测试：先服务端 npm test，再桌面端 node --test。最后一行说两套都过了，还是哪一套没过。
# 给 AI 和发布脚本用（publish.ps1 第 2 步）：powershell -File scripts\test.ps1。两套都过了退出码是 0，否则是 1。
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot

# 外部命令用 cmd 包一层：输出照常显示，PowerShell 5.1 不会把 stderr 当成出错。
function Invoke-Shown([string]$dir, [string]$command) {
  Push-Location $dir
  try { cmd /c "$command 2>&1" | Out-Host; return $LASTEXITCODE } finally { Pop-Location }
}

$failed = @()

Write-Host ''
Write-Host '== 服务端测试（services\doubear：npm test）' -ForegroundColor Cyan
if ((Invoke-Shown (Join-Path $repo 'services\doubear') 'npm test') -ne 0) { $failed += '服务端' }

Write-Host ''
Write-Host '== 桌面端测试（desktop：node --test）' -ForegroundColor Cyan
# 桌面端有个别计时类测试偶尔不稳，没过就再跑一次，两次都没过才算。
if ((Invoke-Shown (Join-Path $repo 'desktop') 'node --test') -ne 0) {
  Write-Host '桌面端测试没过，再跑一次确认…' -ForegroundColor Yellow
  if ((Invoke-Shown (Join-Path $repo 'desktop') 'node --test') -ne 0) { $failed += '桌面端（连着两次）' }
}

Write-Host ''
if ($failed.Count) {
  Write-Host "没过：$($failed -join '、')。" -ForegroundColor Red
  exit 1
}
Write-Host '两套都过了。' -ForegroundColor Green
exit 0
