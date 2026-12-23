const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { build } = require('./package.json');

// 只加载打包的纯校验与复制函数，不启动构建、签名、发布或小助手。
function fixture(t, body) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'doubear-package-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const command = `
    $ErrorActionPreference = 'Stop'
    # Node 可能从 PowerShell 7 继承模块路径，5.1 只加载自己的系统模块。
    $env:PSModulePath = [IO.Path]::Combine($PSHOME, 'Modules')
    [Console]::OutputEncoding = [Text.Encoding]::UTF8
    $desktop = (Get-Location).Path
    $root = $env:DOUBEAR_FIXTURE
    . (Join-Path $desktop '../scripts/desktop-package.ps1')
    function Assert-Rejected([scriptblock]$action, [string]$message) {
      try { & $action | Out-Null } catch {
        if ($_.Exception.Message -notmatch $message) { throw }
        return
      }
      throw "未能拦截：$message"
    }
    try { ${body} } catch { Write-Host $_.Exception.Message $_.ScriptStackTrace; exit 1 }
  `;
  const result = spawnSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64'),
  ], { cwd: __dirname, env: { ...process.env, DOUBEAR_FIXTURE: root }, encoding: 'utf8', windowsHide: true });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout || result.stderr);
  return root;
}

test('NSIS 只认本次唯一产物，分开核对正式包和验收包，拒绝版本、清单或签名异常', {
  skip: process.platform !== 'win32',
}, t => {
  fixture(t, `
    # 借用本机已有的 PE 版本信息，仅复制文件，不运行副本。
    $sample = Join-Path $root 'sample.exe'
    Copy-Item -LiteralPath (Join-Path $PSHOME 'powershell.exe') -Destination $sample
    $v = [Diagnostics.FileVersionInfo]::GetVersionInfo($sample).ProductVersion
    $name = "DouBear Setup $v.exe"
    $out = (New-Item -ItemType Directory -Path (Join-Path $root 'current')).FullName
    Copy-Item -LiteralPath $sample -Destination (Join-Path $root $name)
    Assert-Rejected { Get-DouBearInstaller $out $v } '实际找到 0'
    $path = Join-Path $out $name
    Copy-Item -LiteralPath $sample -Destination $path
    $file = Get-DouBearInstaller $out $v
    if ($file.FullName -cne $path) { throw '选中了历史包' }
    $extra = Join-Path $out 'other.exe'
    [IO.File]::WriteAllText($extra, 'extra')
    Assert-Rejected { Get-DouBearInstaller $out $v } '实际找到 2'
    Remove-Item -LiteralPath $extra
    $wrong = "DouBear Setup 0.0.0.exe"
    Rename-Item -LiteralPath $path -NewName $wrong
    Assert-Rejected { Get-DouBearInstaller $out '0.0.0' } '产品版本不符'
    $qa = "DouBear M3 QA Setup $v.exe"
    Rename-Item -LiteralPath (Join-Path $out $wrong) -NewName $qa
    Assert-Rejected { Get-DouBearInstaller $out $v } '实际找到 1'
    $accepted = Get-DouBearInstaller $out $v 'DouBear M3 QA'
    if ($accepted.Name -cne $qa) { throw '验收包名称错误' }
    Rename-Item -LiteralPath $accepted.FullName -NewName $name
    $manifest = @{ version=$v; file=$name; size=$file.Length; sha256=(Get-FileHash -LiteralPath $path).Hash.ToLowerInvariant() }
    Assert-DouBearManifest $manifest $file $v
    foreach ($case in @(
      @('version', '0.0.0', '版本'), @('file', $qa, '文件名'), @('size', 0, '字节数'),
      @('size', [string]$file.Length, '字节数'), @('sha256', ('0' * 64), 'SHA256')
    )) {
      $bad = $manifest.Clone()
      $bad[$case[0]] = $case[1]
      Assert-Rejected { Assert-DouBearManifest $bad $file $v } $case[2]
    }
    [IO.File]::WriteAllText((Join-Path $out 'latest.json'), ($manifest | ConvertTo-Json))
    Assert-Rejected { Get-DouBearStagedInstaller $out $v '' } '缺少更新清单签名'
    [IO.File]::WriteAllText((Join-Path $out 'latest.json.sig'), 'AA==')
    function Get-AuthenticodeSignature { return @{ Status = 'NotSigned' } }
    Assert-Rejected { Get-DouBearStagedInstaller $out $v 'fake' } '安装包签名无效'
    # 在签名边界放替身，验证其余流程只接受提交前相同的清单原文。
    function Assert-DouBearSignatures { if ($args[1] -cne 'fake') { throw '未传发布证书' } }
    $approved = Get-DouBearStagedInstaller $out $v 'fake'
    $verified = Get-DouBearStagedInstaller $out $v 'fake' $approved.Bytes
    if ($verified.Installer.FullName -cne $path) { throw '清单对应的发布路径有误' }
    $manifest.sequence = 2
    [IO.File]::WriteAllText((Join-Path $out 'latest.json'), ($manifest | ConvertTo-Json))
    Assert-Rejected { Get-DouBearStagedInstaller $out $v 'fake' $approved.Bytes } '暂存清单发生变化'
  `);
});

test('网页预载、连接页和手账共用包内 WOFF2 字库，保留许可和仓库原稿', () => {
  const fonts = build.extraResources.find(e => e.to === 'assets/fonts').filter;
  const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
  const css = read('assets/fonts/font-face.css');
  const entry = read('services/doubear/web/index.html');
  const page = read('services/doubear/web/page.css');
  const connect = read('desktop/connect.html');
  assert.doesNotMatch([css, entry, page, connect, ...fonts].join('\n'), /\.ttf|font\/ttf|truetype/i);
  assert.match(entry, /LXGWWenKaiLite-Regular\.woff2" as="font" type="font\/woff2" crossorigin/);
  for (const text of [page, connect]) assert.match(text, /LXGWWenKaiLite-Regular\.woff2/);
  for (const name of ['LXGWWenKaiLite', 'LXGWMarkerGothic', 'Yozai']) {
    const font = name + '-Regular.woff2';
    assert.ok(fonts.includes(font) && css.includes(font), font);
    assert.ok(fs.existsSync(path.join(__dirname, '../assets/fonts', name + '-Regular.ttf')));
    const data = fs.readFileSync(path.join(__dirname, '../assets/fonts', font));
    assert.equal(data.toString('ascii', 0, 4), 'wOF2');
    assert.equal(data.readUInt32BE(8), data.length);
  }
  for (const license of ['OFL-LXGW-WenKai-Lite.txt', 'OFL-LXGW-Marker-Gothic.txt', 'OFL-Yozai.txt']) {
    assert.ok(fonts.includes(license) && read('assets/fonts/' + license).length > 0);
  }
});

test('相纸清单覆盖九宫格底纸和各色胶带实际请求的图片（已停用雏菊贴花）', async t => {
  const { makeCardContent } = await import('./photo-card.js');
  const artwork = build.extraResources.find(entry => entry.to === 'assets/art/town-v1/polaroid-next');
  const css = ['town.css', 'photo-wall.css'].map(name => {
    const text = fs.readFileSync(path.join(__dirname, name), 'utf8');
    assert.match(text, /paper-base\.webp['"]\) 96 fill \/ 16px/);
    return text;
  }).join('\n');
  const { imageInfo } = require('./image-format.cjs');
  for (const [name, width, height] of [['paper-base', 1122, 1402]]) {
    const file = path.join(__dirname, artwork.from, name);
    assert.ok(fs.existsSync(file + '.png'));
    assert.deepEqual(imageInfo(fs.readFileSync(file + '.webp')), { mime: 'image/webp', width, height });
  }
  const images = new Set([...css.matchAll(/url\(['"]?(\.\.\/assets\/art\/town-v1\/polaroid-next\/[^'")]+)['"]?\)/g)].map(match => match[1]));
  const previous = global.document;
  t.after(() => {
    if (previous === undefined) delete global.document;
    else global.document = previous;
  });
  global.document = { createElement: () => ({ setAttribute() {}, append() {}, addEventListener() {} }) };
  for (const frame of ['daisy', 'sage-tape', 'terracotta-tape', 'yellow-tape', 'blue-tape', 'pink-tape']) {
    const face = { append(el) { if (el.src && el.src !== 'photo') images.add(el.src); } };
    makeCardContent(face, { frame, tapeLayout: 'sides', tapeCount: 2 }, () => 'photo');
  }
  assert.deepEqual([...images].sort(), artwork.filter.map(name => `${artwork.from}/${name}`).sort());
  assert.ok(![...images].some(src => src.includes('flower-daisy')));
});

test('预组装只带小助手程序和相纸运行图，保留信纸、字体许可、收纳盒与知识库资源', {
  skip: process.platform !== 'win32',
}, t => {
  const root = fixture(t, `
    $pkg = Get-Content -LiteralPath (Join-Path $desktop 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    $app = (New-Item -ItemType Directory -Path (Join-Path $root 'resources/app') -Force).FullName
    $before = (New-Item -ItemType Directory -Path (Join-Path $root 'before')).FullName
    foreach ($helper in @('keycount', 'tray-helper')) {
      $dir = (New-Item -ItemType Directory -Path (Join-Path $before $helper)).FullName
      Copy-Item -Path (Join-Path $desktop "$helper/*.cs") -Destination $dir
      [IO.File]::WriteAllText((Join-Path $dir "$helper.exe"), 'fixture')
    }
    Copy-Item -LiteralPath (Join-Path $desktop '../assets/art/town-v1/polaroid-next') -Destination $before -Recurse
    foreach ($entry in $pkg.build.files) {
      $src = if ($entry -match '^(keycount|tray-helper)/') { $before } else { $desktop }
      Copy-DouBearAppEntry $src $app $entry
    }
    Copy-DouBearExtraResources $desktop (Join-Path $root 'resources') $pkg.build.extraResources
  `);
  const resources = path.join(root, 'resources');
  const before = path.join(root, 'before');
  const photo = 'assets/art/town-v1/polaroid-next';
  const after = [path.join(resources, photo), ...['keycount', 'tray-helper'].map(h => path.join(resources, 'app', h))];
  assert.deepEqual(fs.readdirSync(after[0]).sort(), ['paper-base.webp']);
  assert.deepEqual(fs.readdirSync(path.join(resources, 'assets/art/desktop-tray')).sort(),
    require('./tray-box-physics.cjs').artFiles().sort());
  for (const dir of after.slice(1)) assert.deepEqual(fs.readdirSync(dir), [path.basename(dir) + '.exe']);
  for (const file of ['fx.html', 'tray-stage.html']) {
    const html = fs.readFileSync(path.join(resources, 'app', file), 'utf8');
    for (const [, ref] of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
      assert.ok(fs.statSync(path.join(resources, 'app', ref)).isFile(), file + ' → ' + ref);
    }
  }
  const notices = ['ARTWORK.md', 'LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.md'];
  assert.deepEqual(fs.readdirSync(path.join(resources, 'licenses')).sort(), notices);
  for (const name of notices) {
    assert.deepEqual(fs.readFileSync(path.join(resources, 'licenses', name)),
      fs.readFileSync(path.join(__dirname, '..', name)), name);
  }
  assert.ok(fs.statSync(path.join(resources, 'app/LICENSING.md')).size > 0);
  assert.ok(fs.statSync(path.join(resources, 'assets/looseleaf/LICENSE')).size > 0);
  const fonts = fs.readdirSync(path.join(resources, 'assets/fonts'));
  const fontCss = fs.readFileSync(path.join(resources, 'assets/fonts/font-face.css'), 'utf8');
  for (const [, font] of fontCss.matchAll(/url\(['"]?\.\/([^'")]+\.(?:ttf|woff2))/g)) assert.ok(fonts.includes(font), font);
  for (const license of ['OFL-LXGW-WenKai-Lite.txt', 'OFL-LXGW-Marker-Gothic.txt', 'OFL-Yozai.txt']) {
    assert.ok(fonts.includes(license));
  }
  for (const item of ['app/photo-camera.svg', 'app/photo-window.cjs', 'app/photo-caption.cjs', 'app/photo-preload.cjs', 'app/photo-cache.cjs',
    'app/photo-wall.html', 'app/photo-wall.css', 'app/photo-wall.js', 'app/photo-words.js', 'app/doodle-words.js', 'app/kb.js', 'app/kb-lens.svg',
    'assets/looseleaf/ink-stamp.svg', 'assets/art/desktop-tray/tray-work.png', 'assets/art/desktop-tray/tray-topics.webp']) {
    assert.ok(fs.statSync(path.join(resources, item)).size > 0);
  }
  for (const { from, to, filter } of build.extraResources) {
    const source = path.join(__dirname, from);
    for (const name of filter || fs.readdirSync(source, { recursive: true })) {
      const input = path.join(source, name);
      if (fs.statSync(input).isFile()) assert.equal(fs.statSync(path.join(resources, to, name)).size, fs.statSync(input).size, name);
    }
  }
  const sizes = dirs => dirs.flatMap(dir => fs.readdirSync(dir).map(name => fs.statSync(path.join(dir, name)).size));
  const oldFiles = sizes(after.map(dir => path.join(before, path.basename(dir))));
  const newFiles = sizes(after);
  const sum = values => values.reduce((total, value) => total + value, 0);
  t.diagnostic(`相纸与助手夹具从 ${oldFiles.length} 件减至 ${newFiles.length} 件，少 ${sum(oldFiles) - sum(newFiles)} 字节（未压缩）`);
});

test('授权清单只允许规定的四个文件，不能整目录复制或夹带配置', {
  skip: process.platform !== 'win32',
}, t => {
  fixture(t, `
    $target = Join-Path $root 'resources'
    $entry = [pscustomobject]@{ from = '..'; to = 'licenses' }
    Assert-Rejected { Copy-DouBearExtraResources $desktop $target @($entry) } '授权文件清单'
    $entry | Add-Member -NotePropertyName filter -NotePropertyValue @('LICENSE','NOTICE','ARTWORK.md','desktop/local.json')
    Assert-Rejected { Copy-DouBearExtraResources $desktop $target @($entry) } '授权文件清单'
    if (Test-Path -LiteralPath $target) { throw '错误的授权清单不应创建目录' }
  `);
});
