# 构建桌面安装包；只有构建和签名都成功才记下新版本。
# 先自己组装 win-unpacked，再让 electron-builder 只打 NSIS 安装包。
# 这样绕开 electron-builder 解包后重命名目录在本机会遇到的 EPERM。
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$Version,
  [switch]$SkipSign,
  [switch]$Acceptance,
  [ValidatePattern('^M[0-9]+$')][string]$AcceptanceMilestone = 'M3',
  # 发布脚本先把安装包和清单放到这里，等新主机确认起来了才挪进主机的更新目录。
  [string]$FeedDir
)

$ErrorActionPreference = 'Stop'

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
  # 键盘和鼠标计数小助手：每次打包都重编一遍，随安装包一起装。
  & (Join-Path $PSScriptRoot 'build-keycount.ps1') -Force
  # 桌面收纳盒小助手：每次打包都重编一遍，随安装包一起装。
  & (Join-Path $PSScriptRoot 'build-tray-helper.ps1') -Force
  New-Item -ItemType Directory -Force $stage | Out-Null
  cmd /c "robocopy `"$electronDist`" `"$stage`" /MIR /NFL /NDL /NJH /NJS /NP" | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "复制 Electron 运行时失败（robocopy $LASTEXITCODE）" }

  Remove-Item (Join-Path $stage 'resources\default_app.asar') -Force -ErrorAction SilentlyContinue
  $appDir = Join-Path $stage 'resources\app'
  New-Item -ItemType Directory -Force $appDir | Out-Null
  # 直接复用 electron-builder 的应用清单。app-config.json 按本次构建生成。
  foreach ($entry in $pkg.build.files) {
    if ($entry -eq 'app-config.json') { continue }
    if ($entry -match '^([\w.-]+)/\*\*$') {
      Copy-Item -LiteralPath (Join-Path $desktop $Matches[1]) -Destination $appDir -Recurse -Force
    } elseif ($entry -match '^[\w.-]+\.[\w-]+$') {
      Copy-Item -LiteralPath (Join-Path $desktop $entry) -Destination $appDir -Force
    } else {
      throw "Windows 预组装无法处理 package.json build.files 条目：$entry"
    }
  }
  $stagedPackage = $pkg
  if ($Acceptance) {
    $stagedPackage = $pkg | ConvertTo-Json -Depth 20 | ConvertFrom-Json
    $stagedPackage | Add-Member -NotePropertyName productName -NotePropertyValue $qaProduct -Force
  }
  Write-Utf8NoBom (Join-Path $appDir 'package.json') ($stagedPackage | ConvertTo-Json -Depth 20)
  Write-Utf8NoBom (Join-Path $appDir 'app-config.json') $appConfig
  $sharedAssets = Join-Path $stage 'resources\assets'
  $sharedFonts = Join-Path $sharedAssets 'fonts'
  New-Item -ItemType Directory -Force $sharedFonts | Out-Null
  Copy-Item (Join-Path $repo 'assets\looseleaf') $sharedAssets -Recurse -Force
  $artAssets = Join-Path $sharedAssets 'art'
  $townAssets = Join-Path $artAssets 'town-v1'
  New-Item -ItemType Directory -Force $townAssets | Out-Null
  Copy-Item (Join-Path $repo 'assets\art\town-v1\polaroid-next') $townAssets -Recurse -Force
  Copy-Item (Join-Path $repo 'assets\art\desktop-tray') $artAssets -Recurse -Force
  if (-not (Test-Path (Join-Path $artAssets 'desktop-tray\tray-work.png'))) {
    throw '打包缺少桌面收纳盒美术资源 assets\art\desktop-tray'
  }
  foreach ($name in @('font-face.css', 'LXGWWenKaiLite-Regular.ttf', 'OFL-LXGW-WenKai-Lite.txt', 'LXGWMarkerGothic-Regular.ttf', 'OFL-LXGW-Marker-Gothic.txt', 'Yozai-Regular.ttf', 'OFL-Yozai.txt')) {
    Copy-Item (Join-Path $repo "assets\fonts\$name") $sharedFonts -Force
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
    $keycount = Join-Path $appDir 'keycount\keycount.exe'
    $sig = Set-AuthenticodeSignature -FilePath $keycount -Certificate $cert -HashAlgorithm SHA256
    if (-not $sig.SignerCertificate) { throw "签名失败：$keycount" }
    $trayHelper = Join-Path $appDir 'tray-helper\tray-helper.exe'
    $sig = Set-AuthenticodeSignature -FilePath $trayHelper -Certificate $cert -HashAlgorithm SHA256
    if (-not $sig.SignerCertificate) { throw "签名失败：$trayHelper" }
  }

  Write-Host '打 NSIS 安装包…'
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
      --config.directories.output=$dist `
      --config.extraMetadata.version=$Version @builderConfig
    if ($LASTEXITCODE -ne 0) { throw "electron-builder 构建失败（exit=$LASTEXITCODE）" }
  } finally {
    Pop-Location
  }

  $installer = Get-ChildItem $dist -Filter "DouBear Setup $Version.exe" -File -ErrorAction SilentlyContinue |
    Select-Object -First 1
  if (-not $installer) {
    $installer = Get-ChildItem $dist -Filter '*Setup*.exe' -File -ErrorAction SilentlyContinue |
      Sort-Object LastWriteTime -Descending |
      Select-Object -First 1
  }
  if (-not $installer) { throw '构建结束但没找到安装包 exe。' }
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
  Copy-Item $installer.FullName $published -Force
  $hash = (Get-FileHash $published -Algorithm SHA256).Hash.ToLower()
  $manifest = [ordered]@{
    version = $Version
    sequence = $sequence
    file = $installer.Name
    size = (Get-Item $published).Length
    sha256 = $hash
    builtAt = (Get-Date).ToString('o')
  }
  # 旧版配不上主机时：desktop/package.json 的 forceUpdateBelow 写上版本号，低于它的桌面下好新版就马上装（用户 11-27）。
  # 平时留空，各台电脑等你离开键盘鼠标一会儿再自己装。
  $floor = [string]$pkg.forceUpdateBelow
  if ($floor -match '^\d+\.\d+\.\d+$') { $manifest.forceUpdateBelow = $floor }
  Write-Utf8NoBom (Join-Path $feedDir 'latest.json') ($manifest | ConvertTo-Json)

  # latest.json 用同一把私钥签；客户端先验清单再下载
  $sigPath = Join-Path $feedDir 'latest.json.sig'
  if ($cert) {
    $rsa = [System.Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPrivateKey($cert)
    $jsonBytes = [IO.File]::ReadAllBytes((Join-Path $feedDir 'latest.json'))
    $signature = $rsa.SignData(
      $jsonBytes,
      [System.Security.Cryptography.HashAlgorithmName]::SHA256,
      [System.Security.Cryptography.RSASignaturePadding]::Pkcs1
    )
    Write-Utf8NoBom $sigPath ([Convert]::ToBase64String($signature))
  } else {
    Remove-Item $sigPath -Force -ErrorAction SilentlyContinue
  }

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
