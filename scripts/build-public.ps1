# 公开版单独组装，不读取内部主机地址、证书或更新目录，不调用正式发布脚本。
# Windows PowerShell 5.1 / PowerShell 7，Windows x64，已安装 Node 24.14.0，在 desktop 运行过 npm ci。
[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidatePattern('^\d+\.\d+\.\d+$')][string]$Version,
  [Parameter(Mandatory)][string]$OutputDir,
  [string]$NodeLicense,
  # 开源发布从隔离的源码快照编译，仅复用本机的已安装构建工具。
  [string]$ToolsDesktop,
  [ValidateSet('stable','acceptance')][string]$OfficialChannel,
  [string]$OfficialKeyFile,
  [string]$OfficialNotesFile,
  # 仅 build-local-solo.ps1 传入。与正式发行快照互斥，永远不读签名私钥。
  [string]$LocalSoloSource,
  [string]$LocalSoloPublicKey
)
$ErrorActionPreference = 'Stop'
$localSolo = $PSBoundParameters.ContainsKey('LocalSoloSource') -or $PSBoundParameters.ContainsKey('LocalSoloPublicKey')
$official = $PSBoundParameters.ContainsKey('OfficialChannel') -or $PSBoundParameters.ContainsKey('OfficialKeyFile') -or $PSBoundParameters.ContainsKey('OfficialNotesFile')
if ($official -and ($localSolo -or -not $OfficialChannel -or -not $OfficialKeyFile)) {
  throw '官方构建须单独指定渠道和仓库外密钥，不能与本机打包混用。'
}
if ($localSolo -and ($ToolsDesktop -or $LocalSoloSource -cnotmatch '^[a-f0-9]{64}\z' -or
    $LocalSoloPublicKey -cnotmatch '^MCowBQYDK2VwAyEA[A-Za-z0-9+/]{43}=\z')) {
  throw '本机构建需要独立的单机来源与公钥，不能用于公开发行快照。'
}
. (Join-Path $PSScriptRoot 'desktop-package.ps1')
$repo = Split-Path -Parent $PSScriptRoot
$desktop = Join-Path $repo 'desktop'
$snapshot = [bool]$ToolsDesktop
if (-not $snapshot) { $ToolsDesktop = $desktop }
$modules = Join-Path $ToolsDesktop 'node_modules'
$src = Join-Path $repo 'services\doubear'
$pkg = Get-Content "$desktop\package.json" -Raw -Encoding utf8 | ConvertFrom-Json
$out = [IO.Path]::GetFullPath($OutputDir)
if (Test-Path -LiteralPath $out) { throw '为避免覆盖已验证的安装包，输出目录需使用新名字。' }
$stageRoot = Join-Path $desktop ('build\public-' + [guid]::NewGuid().ToString('N').Substring(0,8))
if ($localSolo -and $env:DOUBEAR_VERIFY_LOCAL_SOLO -eq '1') {
  # 双击检核的两套组装文件同虚构手账放在一起，不在仓库里留下可执行程序。
  $stageRoot = Join-Path ([IO.Path]::GetTempPath()) ('stage-' + [guid]::NewGuid().ToString('N').Substring(0,8))
}
New-Item -ItemType Directory -Path $out,$stageRoot | Out-Null
Write-Host "组装目录 $stageRoot"
$node = (Get-Command node.exe).Source
if ((Get-FileHash $node).Hash -ne '63C259C81E5D472B5F11C8D506070130CB04A1ECF84B80377A34ED6EC9048088') {
  throw '请使用 Node.js 官方 Windows x64 v24.14.0，或核对新版校验值与许可后再打包。'
}
if ($official) {
  $signer = Join-Path $PSScriptRoot 'sign-official.mjs'
  $toolRepo = Split-Path -Parent $ToolsDesktop
  $keyInfo = & $node $signer identity $OfficialChannel $OfficialKeyFile $toolRepo
  if ($LASTEXITCODE -ne 0) { throw '未能核对官方签名密钥。' }
  $officialInfo = $keyInfo | ConvertFrom-Json
  if ($officialInfo.source -cnotmatch '^official-(stable|acceptance)-[0-9a-f]{64}\z') { throw '官方来源标识有误。' }
}
if (-not $NodeLicense) {
  $NodeLicense = Join-Path $stageRoot 'node-LICENSE.txt'
  Invoke-WebRequest 'https://raw.githubusercontent.com/nodejs/node/v24.14.0/LICENSE' -OutFile $NodeLicense
}
if ((Get-FileHash $NodeLicense).Hash -ne '4573185D56580DA2B890BA34A85A409257640F1C5632EADE4300137266194D18') { throw 'Node 许可文件版本不匹配。' }
function Write-PublicText($File, $Value) {
  [IO.File]::WriteAllText($File, $Value, [Text.UTF8Encoding]::new($false))
}
function Copy-PublicDownloads($Node, $NamesFile, $Folder, $Version) {
  # 只复制已组装完成的程序，不二次构建。旧版签名和本机配对仍使用原包名。
  $json = & $Node $NamesFile $Version
  if ($LASTEXITCODE -ne 0 -or -not $json) { throw '不能确认公开包名称。' }
  $plan = $json | ConvertFrom-Json
  if ($plan.brandedDownloads.Count -notin 0,3 -or $plan.buildNames.Count -ne 3 + $plan.brandedDownloads.Count) {
    throw '公开包名称清单不完整。'
  }
  # 先核对全部路径，再以不覆盖方式复制。任何一件不符都不能产生校验表或签名。
  $copies = @(for ($i = 0; $i -lt $plan.brandedDownloads.Count; $i++) {
    $source = Get-Item -LiteralPath (Join-Path $Folder $plan.buildNames[$i])
    $dest = Join-Path $Folder $plan.brandedDownloads[$i]
    if ($source.PSIsContainer -or ($source.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        $source.Length -le 0 -or (Test-Path -LiteralPath $dest)) { throw '原包无效或下载名已存在。' }
    [pscustomobject]@{ Source=$source; Dest=$dest }
  })
  foreach ($item in $copies) {
    [IO.File]::Copy($item.Source.FullName, $item.Dest, $false)
    if ((Get-Item -LiteralPath $item.Dest).Length -ne $item.Source.Length -or
        (Get-FileHash -Algorithm SHA256 -LiteralPath $item.Dest).Hash -cne
        (Get-FileHash -Algorithm SHA256 -LiteralPath $item.Source.FullName).Hash) {
      throw '公开下载包与原始构建不一致。'
    }
  }
}
function Copy-PublicHost($Dest) {
  $service = Join-Path $Dest 'services\doubear'
  New-Item -ItemType Directory -Force -Path $service,"$Dest\desktop","$Dest\licenses","$Dest\assets\art\town-v1" | Out-Null
  foreach ($part in 'src','prompts','web') {
    $target = Join-Path $service $part
    New-Item -ItemType Directory -Force -Path $target | Out-Null
    if ($snapshot) {
      $files = @(Get-ChildItem -LiteralPath (Join-Path $src $part) -File -Recurse | ForEach-Object {
        $_.FullName.Substring($repo.Length + 1)
      })
    } else {
      $files = @(git -C $repo ls-files -- "services/doubear/$part")
      if ($LASTEXITCODE -ne 0) { throw "无法读取 $part 文件清单" }
      # 开发时也要把新增的主机依赖带进隔离打包验证。只补明确列出的模块。
      if ($part -eq 'src') {
        foreach ($name in 'host-launcher.ts','host-archive.ts','official-host.ts','first-page.ts',
                  'folder-sync.ts','folder-files.ts','folder-exchange.ts','folder-content.ts','folder-images.ts',
                  'folder-privacy.ts','folder-work.ts') {
          $item = "services/doubear/src/$name"
          if ($item -notin $files -and (Test-Path -LiteralPath (Join-Path $repo $item))) { $files += $item }
        }
      }
    }
    if (-not $files.Count) { throw "没有找到 $part 文件清单" }
    foreach ($file in $files) {
      if ($file -notmatch '\.(ts|md|html|css|js)$') { throw "核对未识别的主机文件 $file" }
      $to = Join-Path $Dest $file
      New-Item -ItemType Directory -Force -Path (Split-Path -Parent $to) | Out-Null
      Copy-Item -LiteralPath (Join-Path $repo $file) -Destination $to
    }
  }
  Copy-Item -LiteralPath "$src\package.json" -Destination $service
  Copy-Item -LiteralPath "$repo\assets\art\town-v1\letter-paper-fiber.svg" -Destination "$Dest\assets\art\town-v1"
  Copy-Item -LiteralPath $node -Destination "$Dest\node.exe"
  Copy-Item -LiteralPath $NodeLicense -Destination "$Dest\licenses\Node.js-LICENSE.txt"
  Write-PublicText "$Dest\desktop\version.json" (@{ version=$Version } | ConvertTo-Json)
}
$editions = 'Solo','Client'
if ($localSolo) {
  $editions = @('Solo')
} else {
  $hostDir = Join-Path $stageRoot 'DouBear-Host'
  New-Item -ItemType Directory $hostDir | Out-Null
  Copy-DouBearExtraResources $desktop $hostDir ($pkg.build.extraResources | Where-Object { $_.to -in @('assets/looseleaf','assets/fonts','licenses') })
  Copy-PublicHost $hostDir
  Copy-Item -LiteralPath "$desktop\official-feed.cjs" -Destination "$hostDir\desktop"
  $hostConfig = @{ edition='host' }
  if ($official) { $hostConfig.officialUpdate = $officialInfo.identity }
  Write-PublicText "$hostDir\desktop\app-config.json" ($hostConfig | ConvertTo-Json -Depth 4)
  # 主机独有的入口按文件名直接复制，开发中尚未提交也能打包。不要放进单机共用的 Copy-PublicHost。
  foreach ($file in 'Start.bat','Start-LAN.bat','host-console.mjs','host-messages.mjs','使用说明.md') {
    Copy-Item -LiteralPath "$PSScriptRoot\public-host\$file" -Destination $hostDir
  }
  Compress-Archive -LiteralPath $hostDir -DestinationPath "$out\DouBear-Host-$Version-win-x64.zip" -CompressionLevel Optimal
}
if (-not $localSolo) {
  & "$PSScriptRoot\build-keycount.ps1" -Force
  & "$PSScriptRoot\build-tray-helper.ps1" -Force
}
foreach ($edition in $editions) {
  $solo = $edition -eq 'Solo'
  $product = "DouBear$edition"
  $shortcut = if ($solo) { 'NotePair · Standalone' } else { 'NotePair · Self-hosted Client' }
  $stage = Join-Path $stageRoot $product
  New-Item -ItemType Directory -Path $stage | Out-Null
  Get-ChildItem -LiteralPath "$modules\electron\dist" | Where-Object Name -ne 'resources' | Copy-Item -Destination $stage -Recurse
  Rename-Item -LiteralPath "$stage\electron.exe" -NewName "$product.exe"
  $resources = Join-Path $stage 'resources'
  $app = Join-Path $resources 'app'
  New-Item -ItemType Directory -Path $app | Out-Null
  foreach ($entry in $pkg.build.files) {
    if ($localSolo -and $entry -in 'keycount/keycount.exe','tray-helper/tray-helper.exe') { continue }
    if ($entry -ne 'app-config.json') { Copy-DouBearAppEntry $desktop $app $entry }
  }
  if ($localSolo) {
    # 本机打包不替换仓库开发或检核中的小助手。
    New-Item -ItemType Directory -Path "$app\keycount","$app\tray-helper" -Force | Out-Null
    & "$PSScriptRoot\build-keycount.ps1" -Force -OutputDir "$app\keycount"
    & "$PSScriptRoot\build-tray-helper.ps1" -Force -OutputDir "$app\tray-helper"
  }
  Copy-DouBearExtraResources $desktop $resources $pkg.build.extraResources
  if ($solo) { Copy-PublicHost $resources }
  elseif ($official) {
    Copy-Item -LiteralPath $node -Destination "$resources\node.exe"
    Copy-Item -LiteralPath $NodeLicense -Destination "$resources\licenses\Node.js-LICENSE.txt"
  }
  $metadata = @{ name=$product.ToLowerInvariant(); productName=$product; main='main.cjs'; version=$Version; author='DouBear'; license=$pkg.license }
  Write-PublicText "$app\package.json" ($metadata | ConvertTo-Json)
  $appConfig = @{ edition=$edition.ToLowerInvariant(); serverUrl='http://127.0.0.1:16831' }
  if ($localSolo) { $appConfig.localBuild = @{ source=$LocalSoloSource; publicKey=$LocalSoloPublicKey } }
  if ($official) { $appConfig.officialUpdate = $officialInfo.identity }
  Write-PublicText "$app\app-config.json" ($appConfig | ConvertTo-Json)
  $rcedit = Join-Path $modules 'electron-winstaller\vendor\rcedit.exe'
  if (Test-Path $rcedit) {
    & $rcedit "$stage\$product.exe" --set-icon "$desktop\assets\icon.ico" --set-file-version "$Version.0" --set-product-version "$Version.0" --set-version-string ProductName $product --set-version-string FileDescription $shortcut --set-version-string CompanyName 'DouBear'
    if ($LASTEXITCODE -ne 0) { throw "图标与版本写入失败 $edition" }
  }
  $artifact = "DouBear-$edition-$Version-win-x64.exe"
  $config = @{
    electronVersion=(Get-Content "$modules\electron\dist\version" -Raw).Trim()
    appId="com.doubear.public.$($edition.ToLowerInvariant())"; productName=$product
    artifactName=$artifact
    win=@{ executableName=$product; icon=(Join-Path $desktop 'assets\icon.ico'); signExecutable=$false }
    nsis=@{
      oneClick=$false; perMachine=$false; allowToChangeInstallationDirectory=$true
      installerLanguages=$pkg.build.nsis.installerLanguages; include=$pkg.build.nsis.include
      createDesktopShortcut=$false; createStartMenuShortcut=$false; shortcutName=$shortcut
      deleteAppDataOnUninstall=$false; runAfterFinish=$false
    }
    extraMetadata=$metadata
    directories=@{output=$out}
  }
  if ($localSolo) {
    # 只给本机版追加来源，原脚本按字节复制，避免将仓库路径拼进 NSIS 源码。
    Copy-Item -LiteralPath (Join-Path $desktop $config.nsis.include) -Destination "$stageRoot\np-installer.nsh"
    $config.nsis.include = Join-Path $stageRoot 'np-local.nsh'
    $config.nsis.allowElevation = $false
    $header = '!define NP_LOCAL_SOURCE "' + $LocalSoloSource + '"' + [Environment]::NewLine
    Write-PublicText $config.nsis.include ($header + '!include "${__FILEDIR__}\np-installer.nsh"' + [Environment]::NewLine)
  }
  if ($official) {
    Copy-Item -LiteralPath (Join-Path $desktop $config.nsis.include) -Destination "$stageRoot\np-installer.nsh" -Force
    $config.nsis.include = Join-Path $stageRoot 'np-official.nsh'
    $config.nsis.allowElevation = $false
    $header = '!define NP_OFFICIAL_SOURCE "' + $officialInfo.source + '"' + [Environment]::NewLine
    Write-PublicText $config.nsis.include ($header + '!include "${__FILEDIR__}\np-installer.nsh"' + [Environment]::NewLine)
  }
  $configPath = Join-Path $stageRoot "$product.json"
  Write-PublicText $configPath ($config | ConvertTo-Json -Depth 10)
  Push-Location $desktop
  try {
    & "$modules\.bin\electron-builder.cmd" --prepackaged $stage --win nsis --x64 --config $configPath --publish never
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath "$out\$artifact")) { throw "$edition 安装包构建失败" }
    if ($localSolo -or $official) {
      $installer = Get-Item -LiteralPath "$out\$artifact"
      if (($installer.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
          [Diagnostics.FileVersionInfo]::GetVersionInfo($installer.FullName).ProductVersion -cne $Version) {
        throw '安装包类型或产品版本不符。'
      }
    }
  } finally { Pop-Location }
}
if (-not $localSolo) {
  Copy-PublicDownloads $node (Join-Path $PSScriptRoot 'public-release\names.cjs') $out $Version
}
Get-ChildItem -LiteralPath $out -File | Where-Object Extension -in '.exe','.zip' | ForEach-Object {
  (Get-FileHash -LiteralPath $_.FullName).Hash.ToLowerInvariant() + '  ' + $_.Name
} | Set-Content -Encoding ascii -LiteralPath "$out\SHA256SUMS.txt"
if ($official) {
  & $node $signer sign $OfficialChannel $OfficialKeyFile $toolRepo $Version $out $officialInfo.identity.publicKey $OfficialNotesFile
  if ($LASTEXITCODE -ne 0) { throw '官方更新清单签名失败，不能发布。' }
}
if (-not $localSolo) { Write-Host "候选包已放在 $out。没有发布、安装或重启任何主机。" }
