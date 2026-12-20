# 构建桌面安装包；只有构建和签名都成功才记下新版本。
# 先自己组装 win-unpacked，再让 electron-builder 只打 NSIS 安装包。
# 这样绕开 electron-builder 解包后重命名目录在本机会遇到的 EPERM。
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][ValidatePattern('^\d+\.\d+\.\d+$')][string]$Version,
  [switch]$SkipSign,
  [switch]$Acceptance,
  [ValidatePattern('^M[0-9]+$')][string]$AcceptanceMilestone = 'M3',
  # 发布脚本先把安装包和清单放到这里，等新主机确认起来了才挪进主机的更新目录。
  [string]$FeedDir
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'desktop-package.ps1')

function Write-Utf8NoBom([string]$path, [string]$text) {
  [IO.File]::WriteAllText($path, $text, (New-Object System.Text.UTF8Encoding($false)))
}

$repo = Split-Path -Parent $PSScriptRoot
$desktop = Join-Path $repo 'desktop'
$pkgFile = Join-Path $desktop 'package.json'
$localFile = Join-Path $desktop 'local.json'
$versionFile = Join-Path $desktop 'version.json'
$dist = Join-Path $desktop 'dist'
$stage = Join-Path $desktop 'build\stage'
if ($Acceptance) {
  $SkipSign = $true
  $qaSlug = $AcceptanceMilestone.ToLowerInvariant()
  $qaProduct = "DouBear $AcceptanceMilestone QA"
  $acceptanceRoot = Join-Path $dist ("$qaSlug-acceptance-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
  New-Item -ItemType Directory -Path $acceptanceRoot | Out-Null
  $dist = Join-Path $acceptanceRoot 'installer'
  $stage = Join-Path $acceptanceRoot 'stage'
}

if ($Acceptance) {
  # 联调脚本启动独立服务，再为该进程覆盖地址。验收快捷方式不会连接正式主机。
  $serverUrl = 'http://127.0.0.1:16820'
} else {
  if (-not (Test-Path $localFile)) {
    throw '还没有本机设置。先运行 scripts\setup-desktop.ps1。'
  }
  $local = Get-Content $localFile -Raw -Encoding UTF8 | ConvertFrom-Json
  $serverUrl = ([string]$local.serverUrl).TrimEnd('/')
  if ($serverUrl -notmatch '^https?://[^/\s]+$') {
    throw "local.json 里的 serverUrl 不对：$serverUrl"
  }
}

# 打包时把服务器地址和“只认这把证书”的公钥写进程序；文件被 Git 忽略
$publisherCert = ''
if (-not $SkipSign) {
  $pfx = [string]$local.certPfx
  if (-not [IO.Path]::IsPathRooted($pfx)) { $pfx = Join-Path $desktop $pfx }
  if (-not (Test-Path $pfx)) { throw "签名证书不见了：$pfx" }
  if (-not $local.certPasswordProtected) { throw 'local.json 里没有证书密码。' }
  $secure = ConvertTo-SecureString -String ([string]$local.certPasswordProtected)
  $pubCert = Import-PfxCertificate -FilePath $pfx -CertStoreLocation 'Cert:\CurrentUser\My' -Password $secure
  $publisherCert = [Convert]::ToBase64String($pubCert.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Cert))
}
$appConfig = @{ serverUrl = $serverUrl; publisherCert = $publisherCert } | ConvertTo-Json
if (-not $Acceptance) { Write-Utf8NoBom (Join-Path $desktop 'app-config.json') $appConfig }

# 版本号临时写进 package.json，失败要还原
$pkgRaw = Get-Content $pkgFile -Raw -Encoding UTF8
$pkg = $pkgRaw | ConvertFrom-Json
$pkg.version = $Version
# 只换版本号那一处，其余照原样：ConvertTo-Json 会把整份文件写成很怪的缩进。
$versionPattern = New-Object System.Text.RegularExpressions.Regex('"version"\s*:\s*"[^"]*"')
$pkgText = $versionPattern.Replace($pkgRaw, "`"version`": `"$Version`"", 1)
if (-not $Acceptance) { Write-Utf8NoBom $pkgFile $pkgText }

$installer = $null
try {
  Write-Host "组装手账熊 $Version（服务器 $serverUrl）…" -ForegroundColor Cyan

  $electronDist = Join-Path $desktop 'node_modules\electron\dist'
  if (-not (Test-Path (Join-Path $electronDist 'electron.exe'))) {
    throw '没找到 Electron 运行时，先运行 scripts\check-build-env.ps1。'
  }

  if (Test-Path -LiteralPath $stage) {
    $resolvedStage = (Resolve-Path -LiteralPath $stage).Path
    if (-not $resolvedStage.StartsWith($desktop + '\', [StringComparison]::OrdinalIgnoreCase)) { throw '构建目录不在桌面项目内' }
    Remove-Item -LiteralPath $resolvedStage -Recurse -Force
  }
  New-Item -ItemType Directory -Force $stage | Out-Null
  cmd /c "robocopy `"$electronDist`" `"$stage`" /MIR /NFL /NDL /NJH /NJS /NP" | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "复制 Electron 运行时失败（robocopy $LASTEXITCODE）" }

  Remove-Item (Join-Path $stage 'resources\default_app.asar') -Force -ErrorAction SilentlyContinue
  $appDir = Join-Path $stage 'resources\app'
  New-Item -ItemType Directory -Force $appDir | Out-Null
  # 直接复用 electron-builder 的应用清单。app-config.json 按本次构建生成。
  foreach ($entry in $pkg.build.files) {
    # 检核版可能正在使用开发目录里的程序。发布时直接在本次安装包内重编，不覆盖开发副本。
    if ($entry -eq 'keycount/keycount.exe') {
      $outDir = New-Item -ItemType Directory -Force -Path (Join-Path $appDir 'keycount')
      & (Join-Path $PSScriptRoot 'build-keycount.ps1') -Force -OutputDir $outDir.FullName
      continue
    }
    if ($entry -eq 'tray-helper/tray-helper.exe') {
      $outDir = New-Item -ItemType Directory -Force -Path (Join-Path $appDir 'tray-helper')
      & (Join-Path $PSScriptRoot 'build-tray-helper.ps1') -Force -OutputDir $outDir.FullName
      continue
    }
    Copy-DouBearAppEntry $desktop $appDir $entry
  }
  $keycount = Join-Path $appDir 'keycount\keycount.exe'
  $trayHelper = Join-Path $appDir 'tray-helper\tray-helper.exe'
  foreach ($helper in @($keycount, $trayHelper)) {
    if (-not (Test-Path -LiteralPath $helper -PathType Leaf) -or (Get-Item -LiteralPath $helper).Length -le 0) {
      throw "打包缺少可执行的小助手：$helper"
    }
  }
  $stagedPackage = $pkg
  if ($Acceptance) {
    $stagedPackage = $pkg | ConvertTo-Json -Depth 20 | ConvertFrom-Json
    $stagedPackage | Add-Member -NotePropertyName productName -NotePropertyValue $qaProduct -Force
  }
  Write-Utf8NoBom (Join-Path $appDir 'package.json') ($stagedPackage | ConvertTo-Json -Depth 20)
  Write-Utf8NoBom (Join-Path $appDir 'app-config.json') $appConfig
  $resources = Join-Path $stage 'resources'
  Copy-DouBearExtraResources $desktop $resources $pkg.build.extraResources
  if (-not (Test-Path -LiteralPath (Join-Path $resources 'assets\art\desktop-tray\tray-work.png') -PathType Leaf)) {
    throw '打包缺少桌面收纳盒美术资源 assets\art\desktop-tray'
  }

  # 主进程脚本引用的本地模块必须都在包里；漏一个安装后就会启动崩溃。
  foreach ($entry in Get-ChildItem $appDir -Filter '*.cjs' -File) {
    $text = Get-Content $entry.FullName -Raw -Encoding UTF8
    foreach ($match in [regex]::Matches($text, "require\(['""]\./([^'""]+)['""]\)")) {
      $dep = Join-Path $appDir $match.Groups[1].Value
      if (-not (Test-Path $dep)) {
        throw "打包缺少 $($entry.Name) 依赖的 $($match.Groups[1].Value)，主程序会启动失败。"
      }
    }
  }

  Rename-Item (Join-Path $stage 'electron.exe') 'DouBear.exe'
  $appExePath = Join-Path $stage 'DouBear.exe'

  # 图标和版本号写进 exe（rcedit 随 electron-builder 一起带下来）
  $rcedit = Join-Path $desktop 'node_modules\electron-winstaller\vendor\rcedit.exe'
  if (Test-Path $rcedit) {
    & $rcedit $appExePath `
      --set-icon (Join-Path $desktop 'assets\icon.ico') `
      --set-file-version "$Version.0" `
      --set-product-version "$Version.0" `
      --set-version-string 'ProductName' 'DouBear' `
      --set-version-string 'FileDescription' '手账熊' `
      --set-version-string 'CompanyName' 'DouBear'
    if ($LASTEXITCODE -ne 0) { throw "写 exe 图标/版本失败（rcedit $LASTEXITCODE）" }
  } else {
    Write-Host '没找到 rcedit，exe 图标和版本先用 Electron 默认值。' -ForegroundColor Yellow
  }

  # 先签程序本体，安装后留着的就是这份
  $cert = $null
  if (-not $SkipSign) {
    $pfx = [string]$local.certPfx
    if (-not [IO.Path]::IsPathRooted($pfx)) { $pfx = Join-Path $desktop $pfx }
    if (-not (Test-Path $pfx)) { throw "签名证书不见了：$pfx" }
    if (-not $local.certPasswordProtected) { throw 'local.json 里没有证书密码。' }
    $secure = ConvertTo-SecureString -String ([string]$local.certPasswordProtected)
    $cert = Import-PfxCertificate -FilePath $pfx -CertStoreLocation 'Cert:\CurrentUser\My' -Password $secure
    Write-Host '签名程序本体…'
    $sig = Set-AuthenticodeSignature -FilePath $appExePath -Certificate $cert -HashAlgorithm SHA256
    if (-not $sig.SignerCertificate) { throw "签名失败：$appExePath" }
    $sig = Set-AuthenticodeSignature -FilePath $keycount -Certificate $cert -HashAlgorithm SHA256
    if (-not $sig.SignerCertificate) { throw "签名失败：$keycount" }
    $sig = Set-AuthenticodeSignature -FilePath $trayHelper -Certificate $cert -HashAlgorithm SHA256
    if (-not $sig.SignerCertificate) { throw "签名失败：$trayHelper" }
  }

  Write-Host '打 NSIS 安装包…'
  # 目录必须是新建的，哪怕 dist 已有同版本的安装包也不参与本次选取。
  $outputDir = if ($Acceptance) { $dist } else { Join-Path $desktop ('build\nsis-' + [guid]::NewGuid().ToString('N')) }
  New-Item -ItemType Directory -Path $outputDir | Out-Null
  $builderConfig = @()
  if ($Acceptance) {
    $config = $pkg.build | ConvertTo-Json -Depth 20 | ConvertFrom-Json
    $config.appId = "com.doubear.desktop.${qaSlug}qa"
    $config.productName = $qaProduct
    $config.win | Add-Member -NotePropertyName executableName -NotePropertyValue 'DouBear' -Force
    $qaInclude = Join-Path $acceptanceRoot 'installer.qa.nsh'
    Write-Utf8NoBom $qaInclude '; 验收版使用独立的安装身份和快捷方式。'
    $config.nsis.include = $qaInclude
    $config.nsis.shortcutName = "手账熊 $AcceptanceMilestone 验收"
    $config.nsis.createDesktopShortcut = $true
    $config.nsis.createStartMenuShortcut = $true
    $config.nsis | Add-Member -NotePropertyName runAfterFinish -NotePropertyValue $false -Force
    $config.nsis | Add-Member -NotePropertyName artifactName -NotePropertyValue "$qaProduct Setup $Version.exe" -Force
    $configFile = Join-Path $acceptanceRoot 'electron-builder.qa.json'
    Write-Utf8NoBom $configFile ($config | ConvertTo-Json -Depth 20)
    $builderConfig = @('--config', $configFile)
  }
  Push-Location $desktop
  try {
    & (Join-Path $desktop 'node_modules\.bin\electron-builder.cmd') `
      --prepackaged $stage `
      --win nsis `
      --x64 `
      --config.directories.output=$outputDir `
      --config.extraMetadata.version=$Version @builderConfig
    if ($LASTEXITCODE -ne 0) { throw "electron-builder 构建失败（exit=$LASTEXITCODE）" }
  } finally {
    Pop-Location
  }

  $product = if ($Acceptance) { $qaProduct } else { 'DouBear' }
  $installer = Get-DouBearInstaller -Folder $outputDir -Version $Version -Product $product
  if ($Acceptance) {
    Write-Host "隔离验收包：$($installer.FullName)" -ForegroundColor Green
    return
  }

  if ($cert) {
    Write-Host "签名安装包 $($installer.Name)…"
    $sig = Set-AuthenticodeSignature -FilePath $installer.FullName -Certificate $cert -HashAlgorithm SHA256
    if (-not $sig.SignerCertificate) { throw "签名失败：$($installer.FullName)" }
    if ($sig.Status -eq 'HashMismatch' -or $sig.Status -eq 'NotSigned') {
      throw "签名校验失败：$($installer.Name)（$($sig.Status)）"
    }
  }

  # 校验和签名完成后，仍按原有目录交付本次产物。
  New-Item -ItemType Directory -Force $dist | Out-Null
  $installer.Refresh()
  $hash = (Get-FileHash -LiteralPath $installer.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
  $size = $installer.Length
  $installer = Move-Item -LiteralPath $installer.FullName -Destination (Join-Path $dist $installer.Name) -Force -PassThru
  foreach ($name in @("$($installer.Name).blockmap", 'builder-debug.yml', 'builder-effective-config.yaml')) {
    $artifact = Join-Path $outputDir $name
    if (Test-Path -LiteralPath $artifact -PathType Leaf) {
      Move-Item -LiteralPath $artifact -Destination (Join-Path $dist $name) -Force
    }
  }
  if (-not (Get-ChildItem -LiteralPath $outputDir -Force)) { [IO.Directory]::Delete($outputDir) }

  # 发布到主机更新源：安装包 + 清单；序号只在构建成功后递增
  $feedRoot = if ($env:DOUBEAR_ROOT) { $env:DOUBEAR_ROOT } else { Join-Path $env:USERPROFILE 'DouBear' }
  $feedDir = if ($FeedDir) { $FeedDir } else { Join-Path $feedRoot 'desktop-updates' }
  New-Item -ItemType Directory -Force $feedDir | Out-Null
  $sequence = 1
  if (Test-Path $versionFile) {
    try {
      $prev = Get-Content $versionFile -Raw -Encoding UTF8 | ConvertFrom-Json
      if ($prev.sequence) { $sequence = [int]$prev.sequence + 1 }
    } catch {}
  }
  $published = Join-Path $feedDir $installer.Name
  Copy-Item -LiteralPath $installer.FullName -Destination $published -Force
  $manifest = [ordered]@{
    version = $Version
    sequence = $sequence
    file = $installer.Name
    size = $size
    sha256 = $hash
    builtAt = (Get-Date).ToString('o')
  }
  # 旧版配不上主机时：desktop/package.json 的 forceUpdateBelow 写上版本号，低于它的桌面下好新版就马上装（用户 11-27）。
  # 平时留空，各台电脑等你离开键盘鼠标一会儿再自己装。
  $floor = [string]$pkg.forceUpdateBelow
  if ($floor -match '^\d+\.\d+\.\d+$') { $manifest.forceUpdateBelow = $floor }
  $publishedFile = Get-Item -LiteralPath $published
  Assert-DouBearManifest $manifest $publishedFile $Version
  $jsonBytes = [Text.Encoding]::UTF8.GetBytes(($manifest | ConvertTo-Json))

  # latest.json 用同一把私钥签；客户端先验清单再下载
  $sigPath = Join-Path $feedDir 'latest.json.sig'
  if ($cert) {
    $rsa = [System.Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPrivateKey($cert)
    $signature = $rsa.SignData(
      $jsonBytes,
      [System.Security.Cryptography.HashAlgorithmName]::SHA256,
      [System.Security.Cryptography.RSASignaturePadding]::Pkcs1
    )
    Assert-DouBearSignatures $publishedFile $publisherCert $jsonBytes $signature
    Write-Utf8NoBom $sigPath ([Convert]::ToBase64String($signature))
  } else {
    Remove-Item $sigPath -Force -ErrorAction SilentlyContinue
  }
  [IO.File]::WriteAllBytes((Join-Path $feedDir 'latest.json'), $jsonBytes)

  # 两格缩进手写，和仓库里别的 JSON 一样（ConvertTo-Json 的缩进很怪）。
  $builtAt = (Get-Date).ToString('o')
  Write-Utf8NoBom $versionFile "{`n  `"version`": `"$Version`",`n  `"sequence`": $sequence,`n  `"builtAt`": `"$builtAt`",`n  `"installer`": `"$($installer.Name)`"`n}`n"

  Write-Host ''
  Write-Host "构建成功：$($installer.FullName)" -ForegroundColor Green
  Write-Host "桌面版本：$Version"
} catch {
  # 失败不记版本，package.json 还原
  if (-not $Acceptance) { Write-Utf8NoBom $pkgFile $pkgRaw }
  throw
}
