// 在临时目录验证桌面主进程的升级协调。不启动安装器、不枚举桌面或实际进程。
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const { eligible, createLocalUpdate } = require('./local-solo-update.cjs');
const { compareVersions, validateIdentity } = require('./local-solo-feed.cjs');

function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'NotePair-update-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const identity = { source: 'a'.repeat(64), publicKey: crypto.generateKeyPairSync('ed25519')
    .publicKey.export({ format: 'der', type: 'spki' }).toString('base64') };
  const exe = path.join(base, 'Programs', 'DouBearSolo', 'DouBearSolo.exe');
  const root = path.join(base, 'DouBearSolo');
  const ctx = { base, exe, root, config: { edition: 'solo', localBuild: identity },
    packaged: true, platform: 'win32', arch: 'x64', argv: [] };
  const events = [];
  const config = {
    idle: 300, available: true, front: false, backup: true, ready: true,
    saved: { ok: true, pending: 0 }, version: '1.0.10',
  };
  const opts = {
    base, identity, from: '1.0.9', exe,
    idleSeconds: () => config.idle, inFront: () => config.front, available: () => config.available,
    quit() { events.push('申请退出'); },
    async backup(v) { events.push('备份 ' + v); return config.backup; },
    async flush() { events.push('保存'); return config.saved; },
  };
  const packages = {
    validateIdentity, compareVersions, latestVersion: async () => config.version,
    async verifiedPackage(b, id, v) {
      assert.equal(b, base);
      assert.equal(id, identity);
      events.push('验包 ' + v);
      if (v === config.bad) throw Error('验包失败');
    },
  };
  const make = () => createLocalUpdate(opts, packages, async request => {
    events.push('助手准备');
    assert.equal(request.to, config.version);
    assert.equal(request.from, opts.from);
    assert.equal(request.exe, exe);
    assert.equal(request.identity, identity);
    assert.match(request.token, /^[a-f0-9]{32}$/);
    return { alive: () => config.ready, go: () => events.push('放行') };
  });
  return { config, opts, events, make, ctx, dir: path.join(root, 'updates') };
}

test('只允许配对的 Windows x64 单机安装，正式包、内部、客户端与检核绝不触发', t => {
  const { ctx } = fixture(t);
  assert.equal(eligible(ctx), true);
  for (const override of [{ packaged: false }, { platform: 'darwin' }, { arch: 'arm64' },
    { config: { edition: 'solo' } }, { config: { ...ctx.config, edition: 'client' } },
    { exe: path.join(ctx.base, 'DouBear.exe') }, { config: { edition: 'solo', localBuild: {} } },
    { root: ctx.base }, ...['--town-test', '--user-data-dir=other', '--solo-check'].map(arg => ({ argv: [arg] }))]) {
    assert.equal(eligible({ ...ctx, ...override }), false);
  }
});

test('编辑、前台阅读和忙碌时不退出，空闲后仅申请一次，停服成功才放行', async t => {
  const { config, events, make } = fixture(t);
  const u = make();
  await u.check();
  u.start([]);
  config.idle = 1;
  await u.check();
  config.idle = 300;
  config.front = true;
  await u.check();
  config.front = false;
  config.available = false;
  await u.check();
  assert.deepEqual(events, []);
  config.available = true;
  await Promise.all([u.check(), u.check()]);
  assert.equal(u.requested(), true);
  await u.check();
  assert.equal(await u.beforeShutdown(), true);
  assert.deepEqual(events, ['验包 1.0.9', '验包 1.0.10', '申请退出', '保存', '助手准备', '备份 1.0.10', '保存']);
  assert.throws(() => u.afterStop(false));
  assert.ok(!events.includes('放行'));
  u.afterStop(true);
  assert.equal(events.at(-1), '放行');
});

test('保存、待同步、备份、窗口异常、助手退出或重新操作时保留旧版', async t => {
  for (const change of [{ saved: { ok: false } }, { saved: { ok: true, pending: 1 } },
    { saved: { ok: true, crashed: true, pending: 0 } }, { backup: false }, { ready: false }, { idle: 0 }]) {
    const { config, events, make } = fixture(t);
    const u = make();
    u.start([]);
    await u.check();
    Object.assign(config, change);
    assert.equal(await u.beforeShutdown(), false);
    u.reset();
    assert.equal(u.requested(), false);
    u.afterStop(true);
    assert.ok(!events.includes('放行'));
    if (change.saved) assert.ok(!events.includes('助手准备'));
    if (change.ready === false) assert.ok(!events.includes('备份 1.0.10'));
  }
});

test('设置关闭后重启保持，新版健康回执只认随机标识，失败版本不反复重装', async t => {
  const { make, dir, opts, events, config } = fixture(t);
  make().setEnabled(false);
  const u = make();
  assert.equal(u.enabled(), false);
  const token = 'd'.repeat(32);
  u.start(['--notepair-upgrade=../x', '--notepair-upgrade=' + token]);
  assert.equal(fs.readFileSync(path.join(dir, 'healthy-' + token), 'utf8'), opts.from);
  await u.check();
  u.setEnabled(true);
  fs.writeFileSync(path.join(dir, 'failed-' + opts.identity.source + '.json'), JSON.stringify({ version: config.version }));
  await u.check();
  config.version = opts.from;
  await u.check();
  config.version = '1.0.8';
  await u.check();
  assert.deepEqual(events, []);
  config.version = '1.0.11';
  await u.check();
  assert.equal(u.requested(), true);
});

test('只有新旧包都通过核对才申请退出，备份期间有人回到电脑也不切换', async t => {
  for (const bad of ['1.0.9', '1.0.10']) {
    const { make, config } = fixture(t);
    const u = make();
    u.start([]);
    config.bad = bad;
    await u.check();
    assert.equal(u.requested(), false);
  }
  const { opts, config, make, events } = fixture(t);
  opts.backup = async () => { config.idle = 0; return true; };
  const u = make();
  u.start([]);
  await u.check();
  assert.equal(await u.beforeShutdown(), false);
  assert.ok(!events.includes('放行'));
});
