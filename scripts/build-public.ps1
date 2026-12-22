# 公开版单独组装，不读取内部主机地址、证书或更新目录，不调用正式发布脚本。
# Windows PowerShell 5.1 / PowerShell 7，Windows x64，已安装 Node 24.14.0，在 desktop 运行过 npm ci。
[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidatePattern('^\d+\.\d+\.\d+$')][string]$Version,
  [Parameter(Mandatory)][string]$OutputDir,
  [string]$NodeLicense,
  # 开源发布从隔离的源码快照编译，仅复用本机的已安装构建工具。
  [string]$ToolsDesktop
)
$ErrorActionPreference = 'Stop'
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
New-Item -ItemType Directory -Path $out,$stageRoot | Out-Null
Write-Host "组装目录 $stageRoot"
$node = (Get-Command node.exe).Source
if ((Get-FileHash $node).Hash -ne '63C259C81E5D472B5F11C8D506070130CB04A1ECF84B80377A34ED6EC9048088') {
  throw '请使用 Node.js 官方 Windows x64 v24.14.0，或核对新版校验值与许可后再打包。'
}
if (-not $NodeLicense) {
  $NodeLicense = Join-Path $stageRoot 'node-LICENSE.txt'
  Invoke-WebRequest 'https://raw.githubusercontent.com/nodejs/node/v24.14.0/LICENSE' -OutFile $NodeLicense
}
if ((Get-FileHash $NodeLicense).Hash -ne '4573185D56580DA2B890BA34A85A409257640F1C5632EADE4300137266194D18') { throw 'Node 许可文件版本不匹配。' }
function Write-PublicText($File, $Value) {
  [IO.File]::WriteAllText($File, $Value, [Text.UTF8Encoding]::new($false))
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
$hostDir = Join-Path $stageRoot 'DouBear-Host'
New-Item -ItemType Directory $hostDir | Out-Null
Copy-DouBearExtraResources $desktop $hostDir ($pkg.build.extraResources | Where-Object { $_.to -in @('assets/looseleaf','assets/fonts','licenses') })
Copy-PublicHost $hostDir
foreach ($file in 'Start.bat','Start-LAN.bat','使用说明.md') {
  Copy-Item -LiteralPath "$PSScriptRoot\public-host\$file" -Destination $hostDir
}
Compress-Archive -LiteralPath $hostDir -DestinationPath "$out\DouBear-Host-$Version-win-x64.zip" -CompressionLevel Optimal
& "$PSScriptRoot\build-keycount.ps1" -Force
& "$PSScriptRoot\build-tray-helper.ps1" -Force
foreach ($edition in 'Solo','Client') {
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
    if ($entry -ne 'app-config.json') { Copy-DouBearAppEntry $desktop $app $entry }
  }
  Copy-DouBearExtraResources $desktop $resources $pkg.build.extraResources
  if ($solo) { Copy-PublicHost $resources }
  $metadata = @{ name=$product.ToLowerInvariant(); productName=$product; main='main.cjs'; version=$Version; author='DouBear'; license=$pkg.license }
  Write-PublicText "$app\package.json" ($metadata | ConvertTo-Json)
  Write-PublicText "$app\app-config.json" (@{ edition=$edition.ToLowerInvariant(); serverUrl='http://127.0.0.1:16831' } | ConvertTo-Json)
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
  $configPath = Join-Path $stageRoot "$product.json"
  Write-PublicText $configPath ($config | ConvertTo-Json -Depth 10)
  Push-Location $desktop
  try {
    & "$modules\.bin\electron-builder.cmd" --prepackaged $stage --win nsis --x64 --config $configPath --publish never
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath "$out\$artifact")) { throw "$edition 安装包构建失败" }
  } finally { Pop-Location }
}
Get-ChildItem -LiteralPath $out -File | Where-Object Extension -in '.exe','.zip' | ForEach-Object {
  (Get-FileHash -LiteralPath $_.FullName).Hash.ToLowerInvariant() + '  ' + $_.Name
} | Set-Content -Encoding ascii -LiteralPath "$out\SHA256SUMS.txt"
Write-Host "试用包已放在 $out。没有发布、安装或重启任何主机。"
