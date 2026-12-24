// 不运行构建脚本、安装器或卸载器。可另用 node installer-language.test.cjs --compile 离线核对本机 NSIS 模板。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const pkg = require('./package.json');
const read = file => fs.readFileSync(path.join(__dirname, file), 'utf8');
const nsis = read('installer.nsh').replaceAll('\r\n', '\n');
const personal = read('../scripts/build-desktop.ps1');
const separate = read('../scripts/build-public.ps1');
const editions = [
  ['com.doubear.desktop', 'DouBear', 'NotePair', 'NotePair', '手账熊', '豆豆熊', '豆豆小镇'],
  ['com.doubear.public.solo', 'DouBearSolo', 'NotePair · 单机版', 'NotePair · Standalone', '手账熊 · 单机版'],
  ['com.doubear.public.client', 'DouBearClient', 'NotePair · 自部署客户端', 'NotePair · Self-hosted Client', '手账熊 · 自部署客户端'],
  ['com.doubear.desktop.m3qa', 'DouBear M3 QA', 'NotePair M3 验收', 'NotePair M3 QA', '手账熊 M3 验收'],
];

// 仅取构建脚本中组装配置的表达式，在 5.1 用虚构变量求值。解析完整脚本时不执行。
function configurations() {
  const command = [
    "$ErrorActionPreference = 'Stop'",
    '$env:PSModulePath = [IO.Path]::Combine($PSHOME, "Modules")',
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
    'foreach ($file in "../scripts/build-desktop.ps1", "../scripts/build-public.ps1") {',
    '  $errors = $null',
    '  [void][Management.Automation.Language.Parser]::ParseFile((Resolve-Path $file).Path, [ref]$null, [ref]$errors)',
    '  if ($errors) { throw $errors[0] }',
    '}',
    '$pkg = Get-Content package.json -Raw -Encoding UTF8 | ConvertFrom-Json',
    '$Version = $pkg.version',
    '$desktop = (Get-Location).Path',
    '$configs = @($pkg.build)',
    'foreach ($edition in "Solo", "Client") {',
    separate.match(/  \$solo = [\s\S]*?  \$shortcut = .*/)[0],
    separate.match(/  \$artifact = .*/)[0],
    '$configs += @{',
    separate.match(/    appId="com\.doubear\.public[\s\S]*?\n    \}/)[0],
    '}', '}',
    '$AcceptanceMilestone = "M3"',
    personal.match(/  \$qaSlug = .*\r?\n  \$qaProduct = .*/)[0],
    personal.match(/    \$config = \$pkg\.build [\s\S]*? -NotePropertyName artifactName .*/)[0],
    '$configs += $config',
    'ConvertTo-Json -InputObject $configs -Depth 20 -Compress',
  ].join('\n');
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand',
    Buffer.from(command, 'utf16le').toString('base64')], { cwd: __dirname, windowsHide: true, encoding: 'utf8' });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout.replace(/^\uFEFF/, ''));
}

test('个人、单机、自部署和验收配置都交给双语向导，保留机器身份和更新边界', { skip: process.platform !== 'win32' }, () => {
  assert.ok([personal, separate].every(s => s.startsWith('\uFEFF')));
  const configs = configurations();
  assert.equal(configs.length, editions.length);
  configs.forEach(({ appId, productName, win, nsis: options, artifactName }, i) => {
    const [id, product, , en] = editions[i];
    assert.deepEqual([appId, productName, win.executableName || productName], [id, product, i === 3 ? 'DouBear' : product]);
    assert.equal(options.include, 'installer.nsh');
    assert.equal(options.shortcutName, en);
    assert.deepEqual(options.installerLanguages, ['en_US', 'zh_CN']);
    assert.equal(options.allowToChangeInstallationDirectory, true);
    for (const key of ['oneClick', 'perMachine', 'createDesktopShortcut', 'createStartMenuShortcut', 'deleteAppDataOnUninstall'])
      assert.equal(options[key], false, key);
    assert.ok(!options.displayLanguageSelector && options.multiLanguageInstaller !== false);
    assert.equal(options.runAfterFinish, i ? false : undefined);
    if (i === 1 || i === 2) assert.equal(artifactName, 'DouBear-' + product.slice(7) + '-' + pkg.version + '-win-x64.exe');
    if (i === 3) assert.equal(options.artifactName, product + ' Setup ' + pkg.version + '.exe');
  });
  assert.match(personal, /\$floor = \[string\]\$pkg\.forceUpdateBelow/);
  assert.match(personal, /Assert-DouBearSignatures \$publishedFile \$publisherCert/);
  assert.doesNotMatch(separate, /publisherCert|desktop-updates/);
});

test('向导和卸载器按 Windows 主语言号选简中或英文，静默时没有选语言步骤', () => {
  assert.match(nsis, /GetUserDefaultUILanguage\(\)[\s\S]*?& 0x3ff[\s\S]*?LANGUAGE 1033[\s\S]*?\$0 = 4[\s\S]*?LANGUAGE 2052/);
  for (const name of ['preInit', 'customUnInit']) assert.ok(nsis.includes('!macro ' + name + '\n  !insertmacro npLanguage'));
  assert.doesNotMatch(nsis, /LANGDLL_DISPLAY|pet\.json/);
  assert.doesNotMatch(nsis.match(/!macro npLanguage[\s\S]*?!macroend/)[0], /MessageBox|WriteReg|ReadReg/);
  for (const line of nsis.split('\n').filter(line => line.includes('MessageBox'))) assert.match(line, / \/SD ID(NO|OK)/);
  assert.match(nsis, /\$\(npPair\).*\/SD IDNO/);
  assert.match(nsis, /!define \/redef UNINSTALL_DISPLAY_NAME "\$\(npName\) \$\{VERSION\}"/);
  assert.match(nsis, /!define \/redef APP_FILENAME "\$\{PRODUCT_NAME\}"/);
  assert.match(nsis, /!undef allowToChangeInstallationDirectory/);
  assert.match(nsis, /!macro customUnInstall\s+\$\{IfNot\} \$\{isUpdated\}/);
  assert.match(nsis, /StrCpy \$launchLink "\$appExe"/);
  assert.match(nsis, /CreateShortCut "\$PLUGINSDIR\\NotePair\.lnk" "\$appExe"/);
  assert.doesNotMatch(nsis, /^\s*(?:Delete |Rename |CreateShortCut "\$(?:DESKTOP|SMPROGRAMS))/m);
  assert.match(nsis, /CopyFileW\(w r1, w r0, i 1\)[\s\S]*?Call npCheckLink\s+\$\{If\} \$npOwned = 1\s+!insertmacro npClean/);
  assert.match(nsis, /npCheckLink\s+\$\{If\} \$npOwned = 1\s+StrCpy \$0 \$npLink\s+System::Call 'kernel32::DeleteFileW/);
  assert.match(nsis, /GetPath[\s\S]*?\$INSTDIR\\\$\{PRODUCT_FILENAME\}\.exe[\s\S]*?CompareStringOrdinal[\s\S]*?GetArguments[\s\S]*?StrCmp \$2 ""[\s\S]*?PKEY_AppUserModel_ID[\s\S]*?CompareStringOrdinal.*APP_ID/);
  // Windows 目标路径不区分大小写，AppUserModelID 必须逐字匹配。
  assert.match(nsis, /CompareStringOrdinal\(w r2, i -1, w r4, i -1, i 1\)/);
  assert.match(nsis, /CompareStringOrdinal\(p r7, i -1, w "\$\{APP_ID\}", i -1, i 0\)/);
  assert.match(nsis, /!ifdef NP_PERSONAL\s+StrCpy \$npAllowLegacy 1[\s\S]*?StrCpy \$npAllowLegacy 0\s+!else/);
});

// 快捷方式使用内存替身。模拟新钩子接手时仍存在的文件，不假设旧版卸载器一定保留了它们。
function linkFixture([id, product, zh, en, ...legacy]) {
  const exe = product.endsWith(' QA') ? 'DouBear' : product;
  const target = 'D:\\安装 样例\\' + product + '\\' + exe + '.exe';
  const link = { target, id, args: '' };
  const owned = (name, file) => file?.target?.toUpperCase() === target.toUpperCase() && file.args === '' &&
    (file.id === id || (product === 'DouBear' && legacy.includes(name) && !file.id));
  function apply(files, name, action) {
    if (action === 'cancel' || action === 'updated') return;
    if (action !== 'uninstall') {
      if (!files.has(name)) files.set(name, link);
      if (!owned(name, files.get(name))) return;
    }
    for (const old of new Set([...legacy, zh, en])) {
      if ((action === 'uninstall' || name !== old) && owned(old, files.get(old))) files.delete(old);
    }
  }
  return { exe, link, product, zh, en, legacy, apply };
}

for (const edition of editions) {
  const { product, zh, en, legacy, exe, link, apply } = linkFixture(edition);
  test(product + ' 的首装、覆盖、换语言、卸载、冲突与取消（快捷方式替身）', () => {
    const files = new Map();
    apply(files, zh, 'install');
    assert.deepEqual([...files], [[zh, link]]);
    for (const name of legacy) files.set(name, product === 'DouBear' ? { ...link, id: '' } : link);
    apply(files, zh, 'updated');
    assert.equal(files.size, 1 + legacy.length);
    apply(files, en, 'silent');
    assert.deepEqual([...files], [[en, link]]);
    apply(files, zh, 'install');
    apply(files, en, 'cancel');
    assert.deepEqual([...files], [[zh, link]]);
    apply(files, en, 'uninstall');
    assert.equal(files.size, 0);
    for (const other of [{ ...link, target: 'D:\\其他\\' + exe + '.exe' }, { ...link, id: 'other' },
      { ...link, args: '--custom' }, { target: null }]) {
      const collision = new Map([[zh, other], [legacy[0], link]]);
      apply(collision, zh, 'install');
      assert.deepEqual([...collision], [[zh, other], [legacy[0], link]]);
      collision.set(legacy[0], other);
      apply(collision, en, 'uninstall');
      assert.deepEqual([...collision], [[zh, other], [legacy[0], other]]);
    }
    // 即使是同名可执行文件，只认本版约定的入口。
    for (const [otherId, , ...names] of editions) if (otherId !== link.id) {
      const others = new Map(names.map(name => [name, link]));
      const before = [...others];
      apply(others, zh, 'install');
      apply(others, en, 'uninstall');
      assert.deepEqual([...others], before);
    }
  });
}

test('四版共存时隔离两个入口，旧名回流后再升级和卸载仅处理所属版本', () => {
  const all = editions.map(linkFixture);
  for (const current of all) {
    const menu = new Map(), desktop = new Map();
    for (const app of all) {
      app.apply(menu, app.zh, 'install');
      app.apply(desktop, app.zh, 'install');
    }
    assert.equal(menu.size, all.length);
    // 模拟旧安装器回退后留下的入口。只对个人版允许无标识的旧名。
    const { apply, zh, en, link, legacy: [old] } = current;
    const prior = { ...link, target: link.target.toLowerCase(), id: current.product === 'DouBear' ? '' : link.id };
    const other = { ...link, id: link.id.toUpperCase() };
    const untouched = new Map(menu);
    untouched.delete(zh);
    for (const files of [menu, desktop]) {
      files.delete(zh);
      files.set(old, prior);
    }
    desktop.set(en, other);
    for (const files of [menu, desktop]) apply(files, en, 'silent');
    assert.deepEqual(menu, new Map([...untouched, [en, link]]));
    assert.deepEqual(desktop, new Map([...untouched, [old, prior], [en, other]]));
    for (const files of [menu, desktop]) apply(files, zh, 'uninstall');
    assert.deepEqual(menu, untouched);
    assert.deepEqual(desktop, new Map([...untouched, [en, other]]));
  }
});

// 不能调用 electron-builder 的完整构建，它会执行中间产物。这里只调用本机 makensis，
// 用二进制读取器拆出卸载器，按本仓库锁定的 NSIS 3.0.4.1 格式读取两张语言表。
function resources(file) {
  const data = fs.readFileSync(file);
  const magic = data.indexOf(Buffer.from('efbeadde4e756c6c736f6674496e7374', 'hex'));
  assert.ok(magic > 0);
  const chunk = magic + 24;
  const size = data.readUInt32LE(chunk);
  const raw = data.subarray(chunk + 4, chunk + 4 + (size & 0x7fffffff));
  const header = size >>> 31 ? require('node:zlib').inflateRawSync(raw) : raw;
  // 第 3、4、5 个块（从 0 开始）分别是 UTF-16 字符串、语言表和控制颜色。
  const strings = header.readUInt32LE(28), start = header.readUInt32LE(36), end = header.readUInt32LE(44);
  assert.equal(header.readUInt32LE(40), 2);
  const result = {};
  for (const base of [start, (start + end) / 2]) {
    const rows = [];
    for (let i = base + 10; i < base + (end - start) / 2; i += 4) {
      const offset = strings + 2 * header.readUInt32LE(i);
      if (offset < start) rows.push(header.toString('utf16le', offset, start).split('\0', 1)[0]);
    }
    result[header.readUInt16LE(base)] = rows;
  }
  return result;
}

if (process.argv.includes('--compile')) test('离线编译四种身份的安装与卸载样例，回读实际语言表', async t => {
  require('app-builder-lib');
  const { AppInfo } = require('app-builder-lib/out/appInfo');
  const { getWindowsInstallationDirName } = require('app-builder-lib/out/targets/targetUtil');
  const { NsisTarget } = require('app-builder-lib/out/targets/nsis/NsisTarget');
  const { NsisScriptGenerator, nsisEscapeString } = require('app-builder-lib/out/targets/nsis/nsisScriptGenerator');
  const { LangConfigurator, createAddLangsMacro, addCustomMessageFileInclude } = require('app-builder-lib/out/targets/nsis/nsisLang');
  const { nsisTemplatesDir, UninstallerReader } = require('app-builder-lib/out/targets/nsis/nsisUtil');
  const cache = process.env.ELECTRON_BUILDER_CACHE || path.join(process.env.LOCALAPPDATA, 'electron-builder', 'Cache');
  function cached(pattern) {
    const file = fs.globSync(pattern, { cwd: cache })[0];
    assert.ok(file, '本机缓存中找不到 ' + pattern);
    return path.join(cache, file);
  }
  const compiler = cached('nsis-3.0.4.1/*/Bin/makensis.exe');
  const plugins = path.dirname(cached('nsis-resources-3.4.1/*/plugins/x86-unicode/WinShell.dll'));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'NotePair 安装 '));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const sample = path.join(root, 'mock.bin');
  fs.writeFileSync(sample, 'sample');
  const source = path.join(root, '双语 $100');
  fs.mkdirSync(source);
  const configs = configurations();
  configs.push({ ...configs[1], nsis: { ...configs[1].nsis, allowElevation: false }, localSource: 'a'.repeat(64) });
  for (const i of [1, 2]) configs.push({ ...configs[i], nsis: { ...configs[i].nsis, allowElevation: false },
    officialSource: 'official-acceptance-' + 'b'.repeat(64) });
  for (const config of configs) {
    const [, product, zh, en, ...legacy] = editions.find(([id]) => id === config.appId);
    const info = { config, metadata: pkg, cancellationToken: { cancelled: false } };
    const appInfo = new AppInfo(info, null, config.win);
    let seq = 0;
    const packager = {
      config, info, appInfo, getResource: async () => null, expandMacro: s => s,
      getTempFile: async name => path.join(source, ++seq + name),
    };
    const target = new NsisTarget(packager, root, 'nsis', { refCount: 0 });
    const defs = {
      APP_ID: config.appId, APP_GUID: 'sample', UNINSTALL_APP_KEY: 'sample', PRODUCT_NAME: product,
      PRODUCT_FILENAME: appInfo.productFilename, APP_FILENAME: getWindowsInstallationDirName(appInfo, true),
      VERSION: pkg.version, APP_DESCRIPTION: pkg.description, APP_64: sample, APP_64_UNPACKED_SIZE: 1,
      UNINSTALLER_OUT_FILE: sample, COMPRESS: 'auto', APP_INSTALLER_STORE_FILE: 'mock\\sample.exe', COMPRESSION_METHOD: '7z',
    };
    await target.configureDefines(config.nsis.oneClick, defs);
    const header = new NsisScriptGenerator();
    const langs = new LangConfigurator(config.nsis);
    header.include(path.join(nsisTemplatesDir, 'include', 'StdUtils.nsh'));
    header.addIncludeDir(path.join(nsisTemplatesDir, 'include'));
    header.flags(['updated', 'force-run', 'keep-shortcuts', 'no-desktop-shortcut', 'delete-app-data', 'allusers', 'currentuser']);
    createAddLangsMacro(header, langs);
    header.addPluginDir('x86-unicode', plugins);
    for (const name of ['messages.yml', 'assistedMessages.yml']) await addCustomMessageFileInclude(name, packager, header, langs);
    const include = path.join(source, config.nsis.include);
    fs.copyFileSync(path.join(__dirname, config.nsis.include), include);
    if (config.localSource || config.officialSource) {
      const wrapper = path.join(source, 'np-paired.nsh');
      fs.copyFileSync(include, path.join(source, 'np-installer.nsh'));
      const definition = config.localSource ? 'NP_LOCAL_SOURCE' : 'NP_OFFICIAL_SOURCE';
      fs.writeFileSync(wrapper, '!define ' + definition + ' "' + (config.localSource || config.officialSource)
        + '"\n!include "${__FILEDIR__}\\np-installer.nsh"\n');
      header.include(wrapper);
    } else header.include(include);
    const input = header.build() + fs.readFileSync(path.join(nsisTemplatesDir, 'installer.nsi'), 'utf8');
    for (const un of [true, false]) {
      const variant = config.localSource ? '-local' : config.officialSource ? '-official' : '';
      const out = path.join(root, config.appId + variant + (un ? '-un' : '') + '.exe');
      const args = ['-WX', '-V4', '-OUTPUTCHARSET', 'UTF8', '-INPUTCHARSET', 'UTF8', '-XUnicode true',
        '-XSetCompressor zlib', '-XOutFile "' + out + '"',
        ...Object.entries(defs).map(([key, v]) => '-D' + key + (v === null ? '' : '=' + nsisEscapeString(String(v)))),
        ...(un ? ['-DBUILD_UNINSTALLER'] : []), '-'];
      const result = spawnSync(compiler, args, { input, cwd: nsisTemplatesDir, encoding: 'utf8', windowsHide: true,
        env: { ...process.env, NSISDIR: path.dirname(path.dirname(compiler)) } });
      assert.ifError(result.error);
      const log = result.stdout;
      assert.equal(result.status, 0, log.slice(-900) + result.stderr);
      if (config.localSource || config.officialSource) {
        assert.match(log, /nsProcess::_FindProcess/);
        assert.doesNotMatch(log, /taskkill|Stop-Process/);
        if (!un) {
          const key = product === 'DouBearClient' ? 'Client' : 'Standalone';
          assert.match(log, new RegExp('WriteRegStr:.*' + key + '.*Source.*' + (config.localSource || config.officialSource)));
          const markerLines = log.split('\n').filter(line => line.includes(key) && line.includes('Source')).join('\n');
          assert.match(markerLines, /ReadRegStr/i);
        }
      }
      assert.doesNotMatch(log, /Delete:.*\.lnk|MUI_LANGDLL_DISPLAY|StrCpy \$isTryToKeepShortcuts "false"/);
      if (!un) {
        assert.match(log, /!insertmacro: MUI_PAGE_DIRECTORY/);
        assert.match(log, /--keep-shortcuts/);
        assert.ok(log.includes('StrCpy $INSTDIR "$0\\' + product + '"'));
        assert.ok(log.includes('StrCpy $launchLink "$appExe"'));
      }
      const names = new Set([...log.matchAll(/StrCpy \$npLink "\$(?:DESKTOP|SMPROGRAMS)\\([^"]+)\.lnk"/g)].map(m => m[1]));
      assert.deepEqual(names, new Set(['$(npName)', ...legacy, ...(zh === en ? [] : [zh, en])]));
      if (un) await UninstallerReader.exec(out, out + '.bin');
      const tables = resources(un ? out + '.bin' : out);
      assert.deepEqual(Object.keys(tables), ['1033', '2052']);
      for (const [lcid, name, caption, running] of [[1033, en, un ? 'Choose Uninstallation Options' : 'Choose Installation Options', 'is running'],
        [2052, zh, un ? '卸载选项' : '安装选项', '正在运行']]) {
        const rows = tables[lcid];
        assert.ok(rows.includes(name) && rows.includes(caption) && rows.some(s => s.includes(running)), name);
        assert.ok(!rows.some(s => /DouBear|手账熊/.test(s)), name);
        const notice = lcid === 2052 ? /手账和历史记录会保留.*同一个 Windows 账户重新安装单机版/ : /journal and its history will stay.*same Windows account/;
        assert.equal(rows.some(s => notice.test(s)), Boolean(un && config.officialSource && product === 'DouBearSolo'), name);
      }
      if (!un) assert.ok(tables[2052].some(s => s.includes('移除旧版文件')));
      t.diagnostic([config.appId, un ? '卸载' : '安装', zh, en].join(' | '));
    }
  }
});
