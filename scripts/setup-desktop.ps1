# 第一次打包前的本机设置：服务器根地址 + 签名来源。
# 结果只写到 desktop\local.json 和 desktop\.local\（都被 Git 忽略）。
[CmdletBinding()]
param([switch]$Force)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$desktop = Join-Path $repo 'desktop'
$localFile = Join-Path $desktop 'local.json'
$localDir = Join-Path $desktop '.local'

if ((Test-Path $localFile) -and -not $Force) {
  Write-Host "本机设置已存在：$localFile（要重做加 -Force）"
  exit 0
}

New-Item -ItemType Directory -Force -Path $localDir | Out-Null

# 默认地址：本机第一条非回环 IPv4 + 6820
$port = if ($env:DOUBEAR_WEB_PORT) { $env:DOUBEAR_WEB_PORT } else { '6820' }
$ip = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
  Where-Object { $_.IPAddress -ne '127.0.0.1' -and $_.IPAddress -ne '0.0.0.0' } |
  Select-Object -First 1 -ExpandProperty IPAddress
$defaultUrl = if ($ip) { "http://${ip}:$port" } else { "http://127.0.0.1:$port" }

Write-Host ''
Write-Host '== 服务器根地址 ==' -ForegroundColor Cyan
Write-Host '这是另一台电脑打开桌面工作区时连的地址，要稳定、局域网能访问。'
do {
  $serverUrl = Read-Host "服务器根地址（不含路径）[$defaultUrl]"
  if ([string]::IsNullOrWhiteSpace($serverUrl)) { $serverUrl = $defaultUrl }
  $serverUrl = $serverUrl.Trim().TrimEnd('/')
  if ($serverUrl -notmatch '^https?://[^/\s]+$') {
    Write-Host '格式不对：要 http://主机:端口，不要带路径。' -ForegroundColor Yellow
  }
} while ($serverUrl -notmatch '^https?://[^/\s]+$')

Write-Host ''
Write-Host '== 签名来源 ==' -ForegroundColor Cyan
$published = '0.0.0'
$versionFile = Join-Path $desktop 'version.json'
if (Test-Path $versionFile) {
  try { $published = [string](Get-Content $versionFile -Raw -Encoding UTF8 | ConvertFrom-Json).version } catch {}
}
$built = Get-ChildItem (Join-Path $desktop 'dist') -Filter '*.exe' -Recurse -ErrorAction SilentlyContinue
$everBuilt = ($published -ne '0.0.0') -or [bool]$built
Write-Host '1) 已有密码保护的证书（.pfx）'
if (-not $everBuilt) {
  Write-Host '2) 新建本机测试证书（第一次打包默认）'
}
$defaultChoice = if ($everBuilt) { '1' } else { '2' }
$choice = Read-Host "选 1 或 2 [$defaultChoice]"
if ([string]::IsNullOrWhiteSpace($choice)) { $choice = $defaultChoice }

$certPath = ''
$passwordProtected = ''

if ($choice -eq '2') {
  if ($everBuilt) {
    throw '已经出过包，不能再新建测试证书。请用已有证书。'
  }
  Write-Host '新建本机测试证书，只用于这台机器上的测试安装包。'
  $pwd1 = Read-Host '给证书设一个密码' -AsSecureString
  $pwd2 = Read-Host '再输一次' -AsSecureString
  $plain1 = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($pwd1))
  $plain2 = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($pwd2))
  if ($plain1 -ne $plain2 -or $plain1.Length -lt 4) {
    throw '两次密码不一样，或少于 4 位。'
  }
  $cert = New-SelfSignedCertificate `
    -Type CodeSigningCert `
    -Subject 'CN=DouBear Local Test' `
    -CertStoreLocation 'Cert:\CurrentUser\My' `
    -KeyExportPolicy Exportable `
    -KeyAlgorithm RSA `
    -KeyLength 2048 `
    -NotAfter (Get-Date).AddYears(3)
  $pfx = Join-Path $localDir 'doubear-test.pfx'
  $secure = ConvertTo-SecureString -String $plain1 -AsPlainText -Force
  Export-PfxCertificate -Cert $cert -FilePath $pfx -Password $secure | Out-Null
  $certPath = $pfx
  $passwordProtected = ConvertFrom-SecureString -SecureString $secure
  Write-Host "已生成本机测试证书：$pfx" -ForegroundColor Green
} else {
  do {
    $inputPath = Read-Host 'PFX 证书路径'
    if ([string]::IsNullOrWhiteSpace($inputPath)) { Write-Host '不能为空。' }
  } while ([string]::IsNullOrWhiteSpace($inputPath))
  $certPath = $inputPath.Trim('"').Trim()
  if (-not (Test-Path $certPath)) { throw "找不到证书文件：$certPath" }
  $pwd = Read-Host 'PFX 密码' -AsSecureString
  # 先试着导入一次，密码不对立刻报
  $null = Import-PfxCertificate -FilePath $certPath -CertStoreLocation 'Cert:\CurrentUser\My' -Password $pwd
  $passwordProtected = ConvertFrom-SecureString -SecureString $pwd
}

$config = [ordered]@{
  serverUrl = $serverUrl
  certPfx = $certPath
  certPasswordProtected = $passwordProtected
  createdAt = (Get-Date).ToString('o')
}
[IO.File]::WriteAllText($localFile, ($config | ConvertTo-Json -Depth 4), (New-Object System.Text.UTF8Encoding($false)))

Write-Host ''
Write-Host "写出 $localFile" -ForegroundColor Green
Write-Host '这个文件被 Git 忽略；私钥不会进仓库，也不会放进安装包。'
