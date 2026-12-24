// 所有产物均为临时目录内的文字样本。配对使用内存替身，不访问系统密钥或运行安装程序。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { build } = require('../scripts/local-solo-build.cjs');
const { compareVersions, validateIdentity, verifiedPackage, latestVersion, installerName } = require('./local-solo-feed.cjs');

function sample(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notepair-build-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const repo = path.join(dir, '工程'), base = path.join(dir, '用户');
  for (const d of [repo, base]) fs.mkdirSync(d);
  const secrets = new Map();
  function protect(save, buf) {
    if (!save) return secrets.get(buf.toString());
    const id = crypto.randomUUID();
    secrets.set(id, buf);
    return Buffer.from(id);
  }
  function pack({ identity, version, out }) {
    assert.deepEqual(Object.keys(identity).sort(), ['publicKey', 'source']);
    fs.mkdirSync(out);
    const name = installerName(version);
    const bytes = Buffer.from('模拟单机包 ' + version);
    fs.writeFileSync(path.join(out, name), bytes);
    const sha = crypto.createHash('sha256').update(bytes).digest('hex');
    fs.writeFileSync(path.join(out, 'SHA256SUMS.txt'), sha + '  ' + name + '\r\n');
  }
  return { repo, base, secrets, pack, make: (version, options) => build({
    repo, base, getBranch: () => 'refs/heads/朋友的分支', protect, pack, version, ...options,
  }) };
}

test('首次需明确配对，之后同分支 A → B → C 无须重配，三版都可独立复核', async t => {
  const { base, make, secrets } = sample(t);
  await assert.rejects(make('1.0.8'), /Pair/);
  const { identity } = await make('1.0.8', { pair: true });
  for (const version of ['1.0.9', '1.0.10']) assert.deepEqual((await make(version)).identity, identity);
  assert.equal(secrets.size, 1);
  assert.equal(await latestVersion(base, identity), '1.0.10');
  assert.equal((await verifiedPackage(base, identity)).version, '1.0.10');
  for (const v of ['1.0.8', '1.0.9', '1.0.10']) {
    const { file, sha256 } = await verifiedPackage(base, identity, v);
    assert.equal(file, path.join(base, 'NotePairBuilds', identity.source, v, 'DouBear-Solo-' + v + '-win-x64.exe'));
    assert.equal(sha256, crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'));
    assert.deepEqual(fs.readdirSync(path.dirname(file)).sort(), [path.basename(file), 'SHA256SUMS.txt', 'manifest.json', 'manifest.sig']);
  }
  for (const v of ['1.0.10', '1.0.7']) await assert.rejects(make(v), /必须高于/);
  assert.equal(await latestVersion(base, identity), '1.0.10');
});

test('验完包后目录短暂占用可恢复，持续占用时仍只看得到前一版', async t => {
  const { make, base } = sample(t);
  const fsp = require('node:fs/promises');
  const rename = fsp.rename;
  let attempts = 0;
  t.mock.method(fsp, 'rename', async (from, to) => {
    if (++attempts === 2) return rename(from, to);
    throw Object.assign(new Error('目录被占用'), { code: 'EPERM' });
  });
  const { identity } = await make('1.0.0', { pair: true });
  assert.equal(attempts, 2);
  await assert.rejects(make('1.0.1'), { code: 'EPERM' });
  assert.equal(attempts, 6);
  assert.equal((await verifiedPackage(base, identity)).version, '1.0.0');
});

test('仓库、分支及用户密钥相互隔离，换分支或换密钥不能给原安装提供更新', async t => {
  const { make, base } = sample(t);
  const other = sample(t);
  const { identity } = await make('1.0.0', { pair: true });
  const { identity: otherId } = await other.make('1.0.0', { pair: true });
  for (const settings of [{ repo: other.repo }, { getBranch: () => 'refs/heads/main' }]) {
    await assert.rejects(make('1.0.1', { ...settings, pair: true }), /来源不同/);
  }
  await assert.rejects(make('1.0.1', { repo: base, base: path.join(base, 'NotePairKeys') }), /仓库内/);
  await assert.rejects(make('1.0.1', { repo: path.join(base, 'NotePairKeys') }), /仓库内/);
  assert.notEqual(identity.source, otherId.source);
  await assert.rejects(verifiedPackage(base, otherId));
  await assert.rejects(verifiedPackage(base, { ...identity, publicKey: otherId.publicKey }), /签名/);
  assert.equal(await latestVersion(base, identity), '1.0.0');
});

test('构建过程、失败、未完工、校验错误、切换分支均不更新，迟到的旧包不能把新包顶掉', async t => {
  const { base, make, pack } = sample(t);
  const { identity } = await make('1.0.1', { pair: true });
  await assert.rejects(make('1.0.2', { async pack(opts) {
    pack(opts);
    assert.equal((await verifiedPackage(base, identity)).version, '1.0.1');
    throw new Error('模拟失败');
  } }), /模拟失败/);
  await assert.rejects(make('1.0.2', { pack(opts) {
    pack(opts);
    fs.appendFileSync(path.join(opts.out, installerName(opts.version)), '修改');
  } }), /校验值/);
  let calls = 0;
  await assert.rejects(make('1.0.2', { getBranch: () => ++calls === 1 ? 'refs/heads/朋友的分支' : 'refs/heads/main' }), /切换了分支/);
  assert.equal(await latestVersion(base, identity), '1.0.1');
  await assert.rejects(make('1.0.2', { async pack(opts) {
    pack(opts);
    await make('1.0.3');
  } }), /必须高于/);
  assert.equal((await verifiedPackage(base, identity)).version, '1.0.3');
});

test('拒绝替换文件、缺签和无效签名，也拒绝有效签名覆盖的错身份、错版本、错平台和外部路径', async t => {
  const { base, make, secrets } = sample(t);
  const { identity, file } = await make('1.0.0', { pair: true });
  const folder = path.dirname(file);
  const manifest = path.join(folder, 'manifest.json'), signature = path.join(folder, 'manifest.sig');
  const original = fs.readFileSync(file);
  fs.writeFileSync(file, Buffer.alloc(original.length));
  await assert.rejects(verifiedPackage(base, identity), /清单/);
  fs.writeFileSync(file, original);
  fs.unlinkSync(signature);
  await assert.rejects(verifiedPackage(base, identity), { code: 'ENOENT' });
  fs.writeFileSync(signature, Buffer.alloc(64));
  await assert.rejects(verifiedPackage(base, identity), /签名/);
  const key = crypto.createPrivateKey({ key: [...secrets.values()][0], format: 'der', type: 'pkcs8' });
  const data = JSON.parse(fs.readFileSync(manifest));
  for (const [k, v] of Object.entries({
    channel: 'stable', source: 'b'.repeat(64), appId: 'com.doubear.public.client',
    arch: 'arm64', platform: 'linux', version: '1.0.1', file: '../bad.exe', size: data.size + 1, sha256: '0'.repeat(64),
  })) {
    const bytes = Buffer.from(JSON.stringify({ ...data, [k]: v }));
    fs.writeFileSync(manifest, bytes);
    fs.writeFileSync(signature, crypto.sign(null, bytes, key));
    await assert.rejects(verifiedPackage(base, identity), /清单/, k);
  }
});

test('只允许稳定版与规范来源，拒绝链接目录和路径穿越', async t => {
  const { base, make, repo } = sample(t);
  const { identity, file } = await make('1.0.0', { pair: true });
  for (const version of ['1.2', '1.0.0-dev', '1.0.0+test', '1.0.01', '1.0.65536', '../1.0.0', null]) {
    assert.throws(() => compareVersions('1.0.0', version));
    await assert.rejects(verifiedPackage(base, identity, version));
  }
  for (const source of ['../', '../' + 'a'.repeat(61), 'A'.repeat(64), ['a'.repeat(64)]]) {
    assert.throws(() => validateIdentity({ ...identity, source }));
  }
  assert.throws(() => validateIdentity({ ...identity, publicKey: identity.publicKey.slice(0, -1) + ' ' }));
  await assert.rejects(verifiedPackage('relative', identity, '1.0.0'));
  fs.symlinkSync(repo, path.join(path.dirname(file), '..', '1.0.1'), 'junction');
  await assert.rejects(verifiedPackage(base, identity), /链接/);
});

test('本机入口仅组装单机，公开构建保留原流程，两个脚本可由 PowerShell 5.1 解析', { skip: process.platform !== 'win32' }, async t => {
  const names = ['build-local-solo.ps1', 'build-public.ps1'];
  const read = name => fs.readFileSync(path.join(__dirname, '../scripts', name), 'utf8');
  for (const name of names) assert.ok(read(name).startsWith('\uFEFF'));
  const script = read(names[1]);
  assert.match(script, /if \(\$localSolo\) \{\s+\$editions = @\('Solo'\)\s*\} else \{[\s\S]*?Compress-Archive/);
  assert.match(script, /if \(\$localSolo\) \{ \$appConfig.localBuild/);
  assert.match(script, /\$config\.nsis\.allowElevation = \$false/);
  assert.match(script, /!define NP_LOCAL_SOURCE/);
  assert.match(script, /--publish never/);
  // 只用临时目录和测试公钥执行生成配置的几段表达式，不执行构建入口。
  const { base, make } = sample(t);
  const { identity } = await make('1.0.0', { pair: true });
  const command = [
    '$ErrorActionPreference = "Stop"',
    'foreach ($file in "build-local-solo.ps1", "build-public.ps1") {',
    '  $errors = $null',
    '  [void][Management.Automation.Language.Parser]::ParseFile((Resolve-Path $file).Path, [ref]$null, [ref]$errors)',
    '  if ($errors) { throw $errors[0] }',
    '}',
    '$localSolo=$true; $edition="Solo"; $stageRoot=$env:TEST_LOCAL_STAGE; $app=$stageRoot',
    '$desktop=(Resolve-Path ../desktop).Path; $config=@{ nsis=@{ include="installer.nsh" } }',
    '$LocalSoloSource="' + identity.source + '"',
    '$LocalSoloPublicKey="' + identity.publicKey + '"',
    script.match(/if \(\$localSolo -and \(\$ToolsDesktop[\s\S]*?\n\}/)[0],
    script.match(/function Write-PublicText[\s\S]*?\n\}/)[0],
    script.match(/  \$appConfig = [\s\S]*?  Write-PublicText .*app-config.json.*/)[0],
    script.match(/  if \(\$localSolo\) \{\r?\n    #.*\r?\n    Copy-Item .*np-installer\.nsh[\s\S]*?\n  \}/)[0],
    'if ($config.nsis.allowElevation -ne $false) { throw "elevation" }',
  ].join('\n');
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand',
    Buffer.from(command, 'utf16le').toString('base64')], { cwd: path.join(__dirname, '../scripts'),
    windowsHide: true, encoding: 'utf8', env: { ...process.env, TEST_LOCAL_STAGE: base } });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(base, 'app-config.json'))), {
    edition: 'solo', serverUrl: 'http://127.0.0.1:16831', localBuild: identity,
  });
  assert.deepEqual(fs.readFileSync(path.join(base, 'np-installer.nsh')), fs.readFileSync(path.join(__dirname, 'installer.nsh')));
  assert.equal(fs.readFileSync(path.join(base, 'np-local.nsh'), 'utf8').trim().replaceAll('\r\n', '\n'),
    '!define NP_LOCAL_SOURCE "' + identity.source + '"\n!include "${__FILEDIR__}\\np-installer.nsh"');
});
