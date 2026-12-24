# 供自用发布脚本调用。只在主机健康检查通过后写入更新目录。
function Get-DouBearPublishRoot {
  $encoded = & node (Join-Path $PSScriptRoot 'publish-root.mjs')
  if ($LASTEXITCODE -ne 0 -or -not $encoded) { throw '无法确认发布数据根。' }
  return [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($encoded))
}

function Set-DouBearFeedFile($Source, $Target, $Backup) {
  if ([IO.File]::Exists($Target)) {
    [IO.File]::Replace($Source, $Target, $Backup)
  } else {
    [IO.File]::Move($Source, $Target)
  }
}

function Restore-DouBearFeedPair($Pending, $Signature, $Manifest) {
  $oldSig = Join-Path $Pending 'before.sig'
  $oldJson = Join-Path $Pending 'before.json'
  $nextJson = Join-Path $Pending 'next.json'
  if ([IO.File]::Exists($oldJson) -and -not [IO.File]::Exists($Manifest)) {
    [IO.File]::Move($oldJson, $Manifest)
  }
  # 清单最后替换。新清单还在，说明发布未完成，旧清单对应的签名必须放回。
  if ([IO.File]::Exists($oldSig) -and [IO.File]::Exists($nextJson)) {
    Set-DouBearFeedFile $oldSig $Signature (Join-Path $Pending 'next.sig')
  }
  foreach ($name in 'before.sig','before.json','next.sig','next.json') {
    [IO.File]::Delete((Join-Path $Pending $name))
  }
}

function Publish-DouBearFeed($Directory, $Release, $Version) {
  $pending = Join-Path $Directory '.doubear-publish'
  $null = [IO.Directory]::CreateDirectory($pending)
  if ([IO.File]::GetAttributes($pending) -band [IO.FileAttributes]::ReparsePoint) { throw '临时更新目录不能是链接。' }
  $lock = [IO.FileStream]::new((Join-Path $pending 'writing.lock'), [IO.FileMode]::OpenOrCreate,
    [IO.FileAccess]::ReadWrite, [IO.FileShare]::None, 1, [IO.FileOptions]::DeleteOnClose)
  try {
    $sig = Join-Path $Directory 'latest.json.sig'
    $json = Join-Path $Directory 'latest.json'
    # 上次进程意外中断时，先收尾，再写新文件。
    Restore-DouBearFeedPair $pending $sig $json
    $target = Join-Path $Directory $Release.Installer.Name
    if (-not [IO.File]::Exists($target)) {
      $copy = Join-Path $pending $Release.Installer.Name
      try {
        [IO.File]::Delete($copy)
        [IO.File]::Copy($Release.Installer.FullName, $copy)
        Assert-DouBearManifest $Release.Manifest (Get-Item -LiteralPath $copy) $Version
        [IO.File]::Move($copy, $target)
      } finally { [IO.File]::Delete($copy) }
    } else {
      Assert-DouBearManifest $Release.Manifest (Get-Item -LiteralPath $target) $Version
    }
    # 保留已验签的原始字节。两个文件都写好后，先切签名，最后切清单。
    $nextSig = Join-Path $pending 'next.sig'
    $nextJson = Join-Path $pending 'next.json'
    [IO.File]::WriteAllText($nextSig, [Convert]::ToBase64String($Release.Signature))
    [IO.File]::WriteAllBytes($nextJson, $Release.Bytes)
    try {
      Set-DouBearFeedFile $nextSig $sig (Join-Path $pending 'before.sig')
      Set-DouBearFeedFile $nextJson $json (Join-Path $pending 'before.json')
    } finally {
      Restore-DouBearFeedPair $pending $sig $json
    }
  } finally { $lock.Dispose() }
}
