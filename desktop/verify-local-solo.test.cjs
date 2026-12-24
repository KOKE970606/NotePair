// 双击入口的轻量回归。只给临时目录里的文字样本签名，不运行打包器、服务或安装器。
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLocalUpdate } = require('./local-solo-update.cjs');
const { describePackage, feedDirectory, installerName } = require('./local-solo-feed.cjs');
const script = import('../scripts/verify-local-solo.mjs');

function temp(t) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'NotePair-test-pack-'));
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));
  return work;
}

test('双击入口仅运行检核，保留终端与退出码，子进程使用隔离目录且不继承凭证', async t => {
  const bat = fs.readFileSync(path.join(__dirname, '../检核本机打包.bat'), 'utf8');
  assert.match(bat, /^[\x00-\x7f]+$/);
  assert.match(bat, /node --disable-warning=ExperimentalWarning "%~dp0scripts\\verify-local-solo\.mjs"\s+set "rc=%ERRORLEVEL%"[\s\S]*pause\s+exit \/b %rc%/);
  const { isolatedEnv } = await script;
  const work = temp(t);
  const env = isolatedEnv(work, { Path: 'tools', LOCALAPPDATA: 'real', APPDATA: 'real', GITHUB_TOKEN: 'real',
    DOUBEAR_ROOT: 'real', CSC_LINK: 'real', NODE_OPTIONS: 'real', USERPROFILE: 'real', ELECTRON_BUILDER_CACHE: 'real' });
  assert.equal(env.Path, 'tools');
  assert.ok(!Object.values(env).includes('real'));
  for (const key of ['LOCALAPPDATA', 'APPDATA', 'DOUBEAR_ROOT', 'ELECTRON_BUILDER_CACHE', 'PSModuleAnalysisCachePath']) {
    assert.equal(path.dirname(env[key]), work);
  }
  assert.equal(env.DOUBEAR_WEB_PORT, '0');
  assert.equal(env.DOUBEAR_VERIFY_LOCAL_SOLO, '1');
});

test('离线工具缺件则停止，缓存和签名目录隔离', async t => {
  const { copyTools } = await script;
  const base = temp(t), dest = path.join(base, 'copy'), cache = path.join(base, 'cache');
  assert.throws(() => copyTools(cache, dest), /离线缓存/);
  for (const file of ['7zip@1.0.0/bin/7za.exe', 'nsis-3.0.4.1/makensis.exe', 'nsis-resources-3.4.1/WinShell.dll',
    'downloads/x/7zip-win-x64.tar.gz', 'downloads/y/nsis-3.0.4.1.7z', 'downloads/z/nsis-resources-3.4.1.7z',
    'NotePairKeys/solo-key.json']) {
    fs.mkdirSync(path.dirname(path.join(cache, file)), { recursive: true });
    fs.writeFileSync(path.join(cache, file), 'fixture');
  }
  copyTools(cache, dest);
  assert.ok(!fs.existsSync(path.join(dest, 'NotePairKeys')));
  const tool = '7zip@1.0.0/bin/7za.exe';
  fs.writeFileSync(path.join(dest, tool), 'copy');
  assert.equal(fs.readFileSync(path.join(cache, tool), 'utf8'), 'fixture');
});

test('检核要看到 A、B 都验签、生成备份并安全停服，缺一步不能通过', async t => {
  const { checkHandoff } = await script;
  const base = temp(t), exe = path.join(base, 'DouBearSolo.exe');
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const identity = { source: 'a'.repeat(64), publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64') };
  const feed = await feedDirectory(base, identity, true);
  for (const version of ['0.0.71', '0.0.72']) {
    const dir = path.join(feed, version);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, installerName(version)), version);
    const data = Buffer.from(JSON.stringify(await describePackage(dir, identity, version)));
    fs.writeFileSync(path.join(dir, 'manifest.json'), data);
    fs.writeFileSync(path.join(dir, 'manifest.sig'), crypto.sign(null, data, privateKey));
  }
  const events = [];
  const service = {
    backupForUpgrade(version) {
      events.push(version);
      const dir = path.join(base, 'DouBearSolo/journal/backups', 'sample_发布前-' + version, 'data');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'doubear.sqlite'), 'fixture');
      return true;
    },
    stop() { events.push('停服'); return true; },
  };
  const check = overrides => checkHandoff({ createLocalUpdate, base, exe, identity, service: { ...service, ...overrides } });
  await assert.rejects(check({ backupForUpgrade: () => false }), /备份失败/);
  assert.deepEqual(events, []);
  await check();
  assert.deepEqual(events, ['0.0.72', '停服']);
  await assert.rejects(check({ stop: () => false }), /未能安全关闭/);
  fs.appendFileSync(path.join(feed, '0.0.71', installerName('0.0.71')), 'bad');
  await assert.rejects(check(), /没有接受/);
  assert.deepEqual(events, ['0.0.72', '停服', '0.0.72']);
});
