# 正式包和验收包只认本次构建目录的唯一产物，不从历史目录挑选。
function Get-DouBearInstaller([string]$Folder, [string]$Version, [string]$Product = 'DouBear') {
  $expected = "$Product Setup $Version.exe"
  $files = @(Get-ChildItem -LiteralPath $Folder -Filter '*.exe' -File -Force -ErrorAction Stop)
  if ($files.Count -ne 1 -or $files[0].Name -cne $expected) {
    throw "应当只有一个安装包 $expected，实际找到 $($files.Count) 个：$($files.Name -join '、')"
  }
  $file = $files[0]
  if ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "安装包不能是链接：$expected" }
  $actual = [Diagnostics.FileVersionInfo]::GetVersionInfo($file.FullName).ProductVersion
  if ($actual -cne $Version) { throw "安装包产品版本不符：需要 $Version，实际为 $actual" }
  return $file
}

function Assert-DouBearManifest($Manifest, [IO.FileInfo]$Installer, [string]$Version) {
  if ($Manifest.version -isnot [string] -or $Manifest.version -cne $Version -or
      $Manifest.file -isnot [string] -or $Manifest.file -cne $Installer.Name) {
    throw '更新清单的版本或文件名与安装包不符。'
  }
  if (($Manifest.size -isnot [long] -and $Manifest.size -isnot [int]) -or
      $Manifest.size -ne $Installer.Length -or $Installer.Length -le 0) {
    throw '更新清单的字节数与安装包不符。'
  }
  $hash = (Get-FileHash -LiteralPath $Installer.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($Manifest.sha256 -isnot [string] -or $Manifest.sha256 -cne $hash) {
    throw '更新清单的 SHA256 与安装包不符。'
  }
}

# 与桌面更新器保持一致，核对安装包签名、固定的公钥证书和清单原文签名。
function Get-DouBearStagedInstaller([string]$Folder, [string]$Version, [string]$PublisherCert, [byte[]]$ExpectedManifest) {
  $installer = Get-DouBearInstaller -Folder $Folder -Version $Version
  $bytes = [IO.File]::ReadAllBytes((Join-Path $Folder 'latest.json'))
  if ($ExpectedManifest -and [Convert]::ToBase64String($bytes) -cne [Convert]::ToBase64String($ExpectedManifest)) {
    throw '提交后暂存清单发生变化。'
  }
  $manifest = [Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json -ErrorAction Stop
  Assert-DouBearManifest $manifest $installer $Version
  $sigPath = Join-Path $Folder 'latest.json.sig'
  if (-not (Test-Path -LiteralPath $sigPath -PathType Leaf)) { throw '暂存处缺少更新清单签名。' }
  $signature = [Convert]::FromBase64String([IO.File]::ReadAllText($sigPath))
  Assert-DouBearSignatures $installer $PublisherCert $bytes $signature
  return @{ Installer = $installer; Manifest = $manifest; Bytes = $bytes; Signature = $signature }
}

function Assert-DouBearSignatures([IO.FileInfo]$Installer, [string]$PublisherCert, [byte[]]$Bytes, [byte[]]$Signature) {
  $auth = Get-AuthenticodeSignature -LiteralPath $Installer.FullName
  if (-not $PublisherCert -or -not $auth.SignerCertificate -or $auth.Status -in @('HashMismatch', 'NotSigned') -or
      [Convert]::ToBase64String($auth.SignerCertificate.RawData) -cne $PublisherCert) {
    throw '安装包签名无效或与发布证书不符。'
  }
  $rsa = [Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPublicKey($auth.SignerCertificate)
  try {
    if (-not $rsa.VerifyData($Bytes, $Signature, [Security.Cryptography.HashAlgorithmName]::SHA256,
          [Security.Cryptography.RSASignaturePadding]::Pkcs1)) { throw '更新清单签名无效。' }
  } finally { $rsa.Dispose() }
}

# Windows 预组装只支持项目清单实际使用的写法。遇到新写法先报错，避免悄悄扩大复制范围。
function Copy-DouBearAppEntry([string]$Desktop, [string]$AppDir, [string]$Entry) {
  if ($Entry -eq 'app-config.json') { return } # 由本次构建生成
  if ($Entry -match '^([\w-]+)/\*\*$') {
    Copy-Item -LiteralPath (Join-Path $Desktop $Matches[1]) -Destination $AppDir -Recurse -Force
  } elseif ($Entry -match '^([\w-]+/)?[\w.-]+\.[\w-]+$') {
    $target = Join-Path $AppDir $Entry
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $target) | Out-Null
    Copy-Item -LiteralPath (Join-Path $Desktop $Entry) -Destination $target -Force
  } else {
    throw "Windows 预组装无法处理 package.json build.files 条目：$Entry"
  }
}

function Copy-DouBearExtraResources([string]$Desktop, [string]$Resources, $Entries) {
  foreach ($entry in $Entries) {
    # 根目录只取这四份授权文件，不能作为普通资源目录递归复制。
    if ($entry.to -ceq 'licenses' -and $entry.from -ceq '..') {
      $allowed = @('LICENSE', 'NOTICE', 'ARTWORK.md', 'THIRD_PARTY_NOTICES.md')
      if ($entry.filter -isnot [array] -or $entry.filter.Count -ne $allowed.Count -or
          @($allowed | Where-Object { $entry.filter -cnotcontains $_ }).Count) {
        throw '根目录授权文件清单不完整或包含额外文件'
      }
      $target = Join-Path $Resources 'licenses'
      New-Item -ItemType Directory -Force -Path $target | Out-Null
      foreach ($name in $allowed) {
        Copy-Item -LiteralPath (Join-Path $Desktop "../$name") -Destination $target -Force -ErrorAction Stop
      }
      continue
    }
    if ($entry.to -notmatch '^assets(/[\w-]+)+$' -or $entry.from -cne "../$($entry.to)") {
      throw "Windows 预组装无法处理资源目录：$($entry.from)"
    }
    $source = Join-Path $Desktop $entry.from
    $target = Join-Path $Resources $entry.to
    if (-not $entry.PSObject.Properties['filter']) {
      $parent = Split-Path -Parent $target
      New-Item -ItemType Directory -Force -Path $parent | Out-Null
      Copy-Item -LiteralPath $source -Destination $parent -Recurse -Force
      continue
    }
    if (-not $entry.filter) { throw "资源清单为空：$($entry.from)" }
    New-Item -ItemType Directory -Force -Path $target | Out-Null
    foreach ($file in $entry.filter) {
      if ($file -notmatch '^[\w-]+(\.[\w-]+)+$') { throw "Windows 预组装仅支持明确的资源文件名：$file" }
      Copy-Item -LiteralPath (Join-Path $source $file) -Destination $target -Force
    }
  }
}
