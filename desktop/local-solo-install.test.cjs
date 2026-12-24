// 临时目录中的虚构程序与本次测试专用签名。替身只记录启动参数，不碰注册表或系统进程。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { run, childEnv } = require('./local-solo-install.cjs');
const feed = require('./local-solo-feed.cjs');

async function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'notepair-install-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 3 }));
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const identity = { source: 'a'.repeat(64), publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64') };
  const folder = path.join(base, 'Programs', 'DouBearSolo');
  const updates = path.join(base, 'DouBearSolo', 'updates');
  const work = path.join(updates, '本机 助手');
  const exe = path.join(folder, 'DouBearSolo.exe');
  const uninstall = path.join(folder, 'Uninstall DouBearSolo.exe');
  const app = path.join(folder, 'resources', 'app');
  const cfg = path.join(app, 'app-config.json');
  const from = '0.7.9', to = '0.7.10', token = crypto.randomBytes(16).toString('hex');
  const request = { base, identity, from, to, exe, token, pid: 12345 };
  const registry = { folder, source: identity.source, command: '"' + uninstall + '" /currentuser', machine: false, running: false, absent: false };
  const healthy = path.join(updates, 'healthy-' + token);
  const failure = () => JSON.parse(fs.readFileSync(path.join(updates, 'failed-' + identity.source + '.json'), 'utf8'));
  const ready = path.join(work, 'ready');
  const journal = path.join(base, 'DouBearSolo', 'journal', '记录.txt');
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(path.dirname(journal));
  fs.writeFileSync(journal, '旧版记录');
  function put(version) {
    fs.mkdirSync(app, { recursive: true });
    fs.writeFileSync(exe, '虚构程序');
    fs.writeFileSync(uninstall, '虚构卸载器');
    fs.writeFileSync(cfg, JSON.stringify({ edition: 'solo', localBuild: identity }));
    fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({
      version, name: 'doubearsolo', productName: 'DouBearSolo', main: 'main.cjs',
    }));
    registry.version = version;
    registry.absent = false;
  }
  put(from);
  const feedDir = await feed.feedDirectory(base, identity, true);
  const installer = version => path.join(feedDir, version, feed.installerName(version));
  for (const version of [from, to]) {
    const dir = path.join(feedDir, version);
    fs.mkdirSync(dir);
    fs.writeFileSync(installer(version), version);
    const descriptor = Buffer.from(JSON.stringify(await feed.describePackage(dir, identity, version)));
    fs.writeFileSync(path.join(dir, 'manifest.json'), descriptor);
    fs.writeFileSync(path.join(dir, 'manifest.sig'), crypto.sign(null, descriptor, privateKey));
  }
  const stages = [];
  const behavior = { go: token };
  const ops = {
    work, localAppData: base, feed, state: () => registry,
    alive(pid) { assert.equal(pid, request.pid); return false; },
    async wait(done, ms) {
      if (ms === 300000) {
        assert.equal(fs.readFileSync(ready, 'utf8'), token);
        fs.writeFileSync(path.join(work, 'go'), behavior.go);
      }
      return done();
    },
    async launch(file, args) {
      const live = { exitCode: null, signalCode: null };
      const stopped = { exitCode: 1, signalCode: null };
      if (file === exe) {
        if (!args.length) {
          stages.push('重开 A');
          return live;
        }
        assert.deepEqual(args, ['--notepair-upgrade=' + token]);
        stages.push('重开 B');
        if (behavior.startup === '退出') {
          fs.appendFileSync(journal, '；新版记录');
          return stopped;
        }
        if (behavior.startup !== '超时') fs.writeFileSync(healthy, to);
        return live;
      }
      assert.equal(path.dirname(file), work);
      assert.deepEqual(args, ['/S', '/currentuser', '--updated']);
      const version = fs.readFileSync(file, 'utf8');
      stages.push(version);
      if (version === to && behavior.install === '超时') return live;
      if (version === to && behavior.install === '旧包已卸载') {
        fs.rmSync(folder, { recursive: true });
        registry.absent = true;
        registry.version = null;
        return stopped;
      }
      put(version);
      if (version === to && behavior.install === '被替换') registry.folder = base;
      return { exitCode: 0, signalCode: null };
    },
  };
  return { request, ops, go: () => run(request, ops), stages, failure, behavior, registry, installer, journal, cfg, ready };
}

test('本机换包助手只在旧进程退出后换包，复核新版并等待同一轮的启动确认', async t => {
  const f = await fixture(t);
  assert.equal(await f.go(), 'updated');
  assert.deepEqual(f.stages, [f.request.to, '重开 B']);
  assert.equal(fs.readFileSync(f.journal, 'utf8'), '旧版记录');
});

test('来源、安装身份、当前用户、卸载器、同版和降级校验不过时不发 ready', async t => {
  const f = await fixture(t);
  for (const option of [{ stayClosed: true }, { watchOpen: true }, { stayClosed: 'true' }]) {
    await assert.rejects(run({ ...f.request, ...option }, f.ops));
  }
  for (const wrong of [{ machine: true }, { source: null }, { source: 'c'.repeat(64) }, { folder: f.request.base }, { command: '"elsewhere.exe" /currentuser' },
    { version: f.request.to }]) {
    await assert.rejects(run(f.request, { ...f.ops, state: () => ({ ...f.registry, ...wrong }) }));
  }
  for (const to of [f.request.from, '0.6.10', '0.7.10-beta', '1.0.0/../other']) {
    await assert.rejects(run({ ...f.request, to }, f.ops));
  }
  fs.writeFileSync(f.cfg, JSON.stringify({ edition: 'solo', localBuild: { ...f.request.identity, source: 'b'.repeat(64) } }));
  await assert.rejects(f.go());
  assert.equal(fs.existsSync(f.ready), false);
  assert.deepEqual(f.stages, []);
});

test('拒绝其他轮次的放行，旧程序未退出不执行任何安装器', async t => {
  const f = await fixture(t);
  f.behavior.go = 'b'.repeat(32);
  assert.equal(await f.go(), 'cancelled');
  assert.deepEqual(f.stages, []);
  const other = await fixture(t);
  other.ops.alive = () => true;
  assert.equal(await other.go(), 'busy');
  assert.deepEqual(other.stages, []);
});

test('主进程退出后或新版启动失败时，等同名子进程退出再安装或恢复', async t => {
  const f = await fixture(t);
  f.behavior.startup = '退出';
  let checks = 0;
  const wait = f.ops.wait;
  f.ops.wait = async (done, ms) => {
    if (ms !== 15000) return wait(done, ms);
    f.registry.running = true;
    assert.equal(done(), false);
    checks++;
    f.registry.running = false;
    return done();
  };
  assert.equal(await f.go(), 'restored');
  assert.ok(checks >= 4);
  assert.deepEqual(f.stages, [f.request.to, '重开 B', f.request.from, '重开 A']);
});

test('同名进程一直占用或验签期间重新打开，取消安装，不把新版列入失败记录', async t => {
  for (const when of ['退出后', '验签后']) {
    const f = await fixture(t);
    if (when === '退出后') f.registry.running = true;
    else f.ops.feed = { ...feed, async verifiedPackage(...args) {
      const spec = await feed.verifiedPackage(...args);
      if (spec.version === f.request.to) f.registry.running = true;
      return spec;
    } };
    assert.equal(await f.go(), 'busy');
    assert.deepEqual(f.stages, []);
    assert.throws(f.failure, { code: 'ENOENT' });
  }
});

test('系统查询、安装与重开不继承 Node 或 Electron 的启动选项', () => {
  const env = { SystemRoot: 'Windows', NODE_OPTIONS: '--require=unexpected', node_path: '.', Electron_Run_As_Node: '1' };
  assert.deepEqual(childEnv(env), { SystemRoot: 'Windows' });
  assert.equal(env.NODE_OPTIONS, '--require=unexpected');
});

test('放行后恢复包损坏、目标包损坏或验签后被替换均不安装，能重开原版', async t => {
  for (const which of ['from', 'to', 'race']) {
    const f = await fixture(t);
    if (which === 'race') {
      f.ops.feed = { ...feed, async verifiedPackage(...args) {
        const spec = await feed.verifiedPackage(...args);
        if (spec.version === f.request.to) fs.writeFileSync(spec.file, '替换');
        return spec;
      } };
    } else fs.writeFileSync(f.installer(f.request[which]), '替换');
    assert.equal(await f.go(), 'restored');
    assert.deepEqual(f.stages, ['重开 A']);
    assert.equal(f.failure().version, f.request.to);
  }
});

test('旧包已卸载且安装中断，或新版未确认就退出，恢复已验签旧程序并保留新记录', async t => {
  for (const startup of [false, true]) {
    const f = await fixture(t);
    if (startup) f.behavior.startup = '退出';
    else f.behavior.install = '旧包已卸载';
    assert.equal(await f.go(), 'restored');
    assert.deepEqual(f.stages, [f.request.to, ...(startup ? ['重开 B'] : []), f.request.from, '重开 A']);
    assert.equal(fs.readFileSync(f.journal, 'utf8'), startup ? '旧版记录；新版记录' : '旧版记录');
    assert.deepEqual(f.failure(), { version: f.request.to, reason: startup ? 'startup' : 'install' });
  }
});

test('安装器仍在运行、新版未退出或目标被其他安装接管，禁止覆盖或强关', async t => {
  for (const [flags, reason] of [
    [{ install: '超时' }, 'installer-timeout'], [{ startup: '超时' }, 'health-timeout'],
    [{ install: '被替换' }, 'recovery-blocked'],
  ]) {
    const f = await fixture(t);
    Object.assign(f.behavior, flags);
    assert.equal(await f.go(), reason);
    assert.deepEqual(f.stages, [f.request.to, ...(flags.startup ? ['重开 B'] : [])]);
    assert.deepEqual(f.failure(), { version: f.request.to, reason });
  }
});
