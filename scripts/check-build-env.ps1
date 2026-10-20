# 打包环境检查：Node、npm、桌面依赖、NSIS、签名工具。
# 能自动装的自动装；装不上给出官方地址，不静默失败。
[CmdletBinding()]
param([switch]$Quiet)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$desktop = Join-Path $repo 'desktop'

function Say($text, $color = 'Gray') {
  if (-not $Quiet) { Write-Host $text -ForegroundColor $color }
}

function Find-Node {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  foreach ($candidate in @(
    (Join-Path $env:ProgramFiles 'nodejs\node.exe'),
    (Join-Path ${env:ProgramFiles(x86)} 'nodejs\node.exe')
  )) {
    if ($candidate -and (Test-Path $candidate)) { return $candidate }
  }
  return $null
}

$node = Find-Node
if (-not $node) {
  Say '没有 Node.js，尝试用 winget 安装…' 'Yellow'
  $winget = Get-Command winget -ErrorAction SilentlyContinue
  if ($winget) {
    & winget install --id OpenJS.NodeJS.LTS --silent --accept-package-agreements --accept-source-agreements
    $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
    $node = Find-Node
  }
}
if (-not $node) {
  throw '没有 Node.js。请安装：https://nodejs.org/zh-cn/download（勾选 Add to PATH）'
}
$nodeVersion = (& $node -v).TrimStart('v')
if ([int]($nodeVersion.Split('.')[0]) -lt 22) {
  throw "Node 版本过低：$nodeVersion（需要 >= 22.6）"
}
Say "Node $nodeVersion"

if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
  throw '没有 npm。请重装 Node.js，或把 npm 加进 PATH。'
}

# Electron 二进制走国内镜像，避免 GitHub 下载失败
if (-not $env:ELECTRON_MIRROR) { $env:ELECTRON_MIRROR = 'https://npmmirror.com/mirrors/electron/' }
if (-not $env:ELECTRON_BUILDER_BINARIES_MIRROR) {
  $env:ELECTRON_BUILDER_BINARIES_MIRROR = 'https://npmmirror.com/mirrors/electron-builder-binaries/'
}

$electronDir = Join-Path $desktop 'node_modules\electron'
$builderDir = Join-Path $desktop 'node_modules\electron-builder'
if (-not (Test-Path $electronDir) -or -not (Test-Path $builderDir)) {
  Say '安装桌面构建依赖（Electron / electron-builder，第一次会比较久）…' 'Yellow'
  Push-Location $desktop
  try {
    & npm install --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw 'npm install 失败。检查网络，或到 desktop 目录手动执行 npm install。' }
  } finally {
    Pop-Location
  }
}
Say 'Electron / electron-builder 已就位'

# 签名工具：优先 signtool；没有就用 PowerShell 内置 Authenticode 签
$signtool = $null
$cmd = Get-Command signtool.exe -ErrorAction SilentlyContinue
if ($cmd) { $signtool = $cmd.Source }
if (-not $signtool) {
  $kitsRoot = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\bin'
  if (Test-Path $kitsRoot) {
    $kits = Get-ChildItem $kitsRoot -Directory | Sort-Object Name -Descending
    foreach ($kit in $kits) {
      $candidate = Join-Path $kit.FullName 'x64\signtool.exe'
      if (Test-Path $candidate) { $signtool = $candidate; break }
    }
  }
}
if ($signtool) {
  Say "签名工具：$signtool"
} else {
  Say '没找到 signtool（Windows SDK）。将用 PowerShell 内置 Authenticode 签名，可以签，但系统不一定信任自签证书。' 'Yellow'
  Say '要装 Windows SDK 可到：https://developer.microsoft.com/windows/downloads/windows-sdk/' 'Yellow'
}

# NSIS 由 electron-builder 首次构建时自动下载；这里只提示
$nsisCache = Join-Path $env:LOCALAPPDATA 'electron-builder\Cache\nsis'
if (-not (Test-Path $nsisCache)) {
  Say '第一次构建会下载 NSIS 安装包工具（已配置镜像）。'
}

Say '打包环境检查通过。' 'Green'
