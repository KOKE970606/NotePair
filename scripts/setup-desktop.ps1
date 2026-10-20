# 第一次打包前的本机设置：服务器根地址 + 签名来源。
# 默认一键：不再提问——自动挑局域网地址、自动建本机测试证书、写好 local.json 就走。
# 要改地址或换证书时才用 -Force 进入问答。
# 结果只写到 desktop\local.json 和 desktop\.local\（都被 Git 忽略）。
[CmdletBinding()]
param([switch]$Force)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$desktop = Join-Path $repo 'desktop'
$localFile = Join-Path $desktop 'local.json'
$localDir = Join-Path $desktop '.local'
$pfxPath = Join-Path $localDir 'doubear-test.pfx'
$pwFile = Join-Path $localDir 'cert-password.txt'

$port = if ($env:DOUBEAR_WEB_PORT) { $env:DOUBEAR_WEB_PORT } else { '6820' }

# 已经设置过就直接放行：一键部署不再问第二次
if ((Test-Path $localFile) -and -not $Force) {
  Write-Host "本机设置已存在：$localFile（要重做加 -Force）"
  exit 0
}

New-Item -ItemType Directory -Force -Path $localDir | Out-Null

# 默认地址：挑一张有默认网关的真实网卡，跳过 169.254 这类链路本地地址
function Get-LanIp {
  $all = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
    Where-Object {
      $_.IPAddress -ne '127.0.0.1' -and
      $_.IPAddress -notlike '169.254.*' -and
      $_.PrefixOrigin -ne 'WellKnown'
    }
  foreach ($a in $all) {
    $cfg = Get-NetIPConfiguration -InterfaceAlias $a.InterfaceAlias -ErrorAction SilentlyContinue
    if ($cfg -and $cfg.IPv4DefaultGateway) { return $a.IPAddress }
  }
  $first = $all | Select-Object -First 1
  if ($first) { return $first.IPAddress }
  return '127.0.0.1'
}

$lanIp = Get-LanIp
$defaultUrl = "http://${lanIp}:$port"

# 证书：没有就自动生成一张本机测试证书，密码存在 .local 里，不进仓库
if (-not (Test-Path $pwFile)) {
  $chars = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'.ToCharArray()
  $rand = New-Object System.Random
  $pw = -join (1..24 | ForEach-Object { $chars[$rand.Next(0, $chars.Length)] })
  [IO.File]::WriteAllText($pwFile, $pw, (New-Object System.Text.UTF8Encoding($false)))
}
$plain = (Get-Content $pwFile -Raw).Trim()

# existing pfx must match the stored password, otherwise regenerate
function Test-PfxPassword([string]$path, [string]$pw) {
  try {
    $null = Import-PfxCertificate -FilePath $path -CertStoreLocation 'Cert:\CurrentUser\My' -Password (ConvertTo-SecureString $pw -AsPlainText -Force) -ErrorAction Stop
    return $true
  } catch {
    return $false
  }
}
if ((Test-Path $pfxPath) -and -not (Test-PfxPassword $pfxPath $plain)) {
  Write-Host 'pfx password mismatch, regenerating local test cert'
  Remove-Item $pfxPath -Force
}

if (-not (Test-Path $pfxPath)) {
  $cert = New-SelfSignedCertificate `
    -Type CodeSigningCert `
    -Subject 'CN=DouBear Local Test' `
    -CertStoreLocation 'Cert:\CurrentUser\My' `
    -KeyExportPolicy Exportable `
    -KeyAlgorithm RSA `
    -KeyLength 2048 `
    -NotAfter (Get-Date).AddYears(3)
  Export-PfxCertificate -Cert $cert -FilePath $pfxPath `
    -Password (ConvertTo-SecureString $plain -AsPlainText -Force) | Out-Null
}

$serverUrl = $defaultUrl
$certPath = $pfxPath

# -Force 才走问答：改地址、换证书
if ($Force) {
  Write-Host ''
  Write-Host '== 服务器根地址 ==' -ForegroundColor Cyan
  Write-Host '另一台电脑打开桌面工作区时连的地址，要稳定、局域网能访问。'
  do {
    $typed = Read-Host "服务器根地址（不含路径）[$defaultUrl]"
    if ([string]::IsNullOrWhiteSpace($typed)) { $typed = $defaultUrl }
    $typed = $typed.Trim().TrimEnd('/')
    if ($typed -notmatch '^https?://[^/\s]+$') {
      Write-Host '格式不对：要 http://主机:端口，不要带路径。' -ForegroundColor Yellow
    }
  } while ($typed -notmatch '^https?://[^/\s]+$')
  $serverUrl = $typed

  Write-Host ''
  Write-Host '== 签名来源 ==' -ForegroundColor Cyan
  Write-Host '1) 沿用本机测试证书（默认）'
  Write-Host '2) 指定已有证书（.pfx）'
  $choice = Read-Host '选 1 或 2 [1]'
  if ([string]::IsNullOrWhiteSpace($choice)) { $choice = '1' }
  if ($choice -eq '2') {
    do {
      $typedPath = Read-Host 'PFX 证书路径'
      if ([string]::IsNullOrWhiteSpace($typedPath)) { Write-Host '不能为空。' }
    } while ([string]::IsNullOrWhiteSpace($typedPath))
    $typedPath = $typedPath.Trim('"').Trim()
    if (-not (Test-Path $typedPath)) { throw "找不到证书文件：$typedPath" }
    $pwd = Read-Host 'PFX 密码' -AsSecureString
    $null = Import-PfxCertificate -FilePath $typedPath -CertStoreLocation 'Cert:\CurrentUser\My' -Password $pwd
    $certPath = $typedPath
    $plain = $null
    $passwordProtected = ConvertFrom-SecureString -SecureString $pwd
  }
}

if (-not $passwordProtected) {
  $passwordProtected = ConvertFrom-SecureString -SecureString (ConvertTo-SecureString $plain -AsPlainText -Force)
}

$config = [ordered]@{
  serverUrl = $serverUrl
  certPfx = $certPath
  certPasswordProtected = $passwordProtected
  createdAt = (Get-Date).ToString('o')
}
[IO.File]::WriteAllText($localFile, ($config | ConvertTo-Json -Depth 4), (New-Object System.Text.UTF8Encoding($false)))

Write-Host ''
Write-Host "服务器根地址：$serverUrl"
Write-Host "签名证书：    $certPath"
Write-Host "写出 $localFile（Git 忽略；私钥不进仓库，也不进安装包）" -ForegroundColor Green
Write-Host '要改地址或换证书：scripts\setup-desktop.ps1 -Force'
