// 安装、进程和注册表均用替身。验签、文件核对和观察握手在一次性目录中真实执行。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const feed = require('./official-feed.cjs');
const { officialPackages } = require('./official-update.cjs');
const { run, watchPendingOpen } = require('./local-solo-install.cjs');

const from = '0.7.2', to = '0.7.3';
function mock(t, kind = 'solo') {
  const temp = fs.mkdtempDisposableSync(path.join(os.tmpdir(), 'np-quit-'));
  t.after(() => temp.remove());
  const base = temp.path;
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const identity = { channel: 'stable', publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64') };
  const source = feed.officialSource(identity);
  const product = kind === 'solo' ? 'DouBearSolo' : 'DouBearClient';
  const folder = path.join(base, 'Programs', product), exe = path.join(folder, product + '.exe');
  const dir = path.join(base, product, 'updates', source);
  const pending = path.join(dir, 'pending-open.json'), failed = path.join(dir, 'failed.json');
  const registry = { folder, source, machine: false, running: false,
    command: '"' + path.join(folder, 'Uninstall ' + product + '.exe') + '" /currentuser' };
  function put(version) {
    const app = path.join(folder, 'resources/app');
    fs.mkdirSync(app, { recursive: true });
    fs.writeFileSync(exe, version);
    fs.writeFileSync(path.join(folder, 'Uninstall ' + product + '.exe'), '卸载器替身');
    fs.writeFileSync(path.join(app, 'app-config.json'), JSON.stringify({ edition: kind, officialUpdate: identity }));
    fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: product.toLowerCase(),
      productName: product, main: 'main.cjs', version }));
    registry.version = version;
    registry.absent = false;
  }
  const file = version => path.join(dir, version, feed.names[kind]);
  for (const version of [from, to]) {
    const files = {};
    for (const [key, name] of Object.entries(feed.names)) {
      const content = key + '/' + version;
      files[key] = { name, size: content.length, sha256: crypto.createHash('sha256').update(content).digest('hex') };
    }
    const signed = { schema: 1, channel: identity.channel, version, platform: 'win32', arch: 'x64',
      notes: { zh: '测试', en: 'Test' }, files };
    const signature = crypto.sign(null, Buffer.from(JSON.stringify(signed)), privateKey).toString('base64');
    fs.mkdirSync(path.join(dir, version), { recursive: true });
    fs.writeFileSync(file(version), kind + '/' + version);
    fs.writeFileSync(path.join(dir, version, feed.manifestName), JSON.stringify({ signed, signature }));
  }
  put(from);
  const calls = [], state = { breakInstall: false };
  const request = { kind, base, identity, exe, from, to, token: 'd'.repeat(32), pid: 42, stayClosed: true };
  function operations(token) {
    const work = path.join(dir, 'swap-' + token);
    fs.mkdirSync(work);
    return {
      work, localAppData: base, feed: officialPackages(kind), state: () => registry, alive: () => registry.running,
      wait(done, ms) {
        if (ms === 300000) fs.writeFileSync(path.join(work, 'go'), token);
        return done();
      },
      async launch(target, args) {
        if (target === exe) calls.push('打开桌面');
        assert.equal(path.dirname(target), work);
        assert.deepEqual(args, ['/S', '/currentuser', '--updated']);
        const [app, version] = fs.readFileSync(target, 'utf8').split('/');
        assert.equal(app, kind);
        calls.push(version);
        if (state.breakInstall && version === to) {
          fs.rmSync(folder, { recursive: true });
          registry.absent = true;
          return { exitCode: 1, signalCode: null };
        }
        put(version);
        return { exitCode: 0, signalCode: null };
      },
    };
  }
  async function watch() {
    const ready = Promise.withResolvers(), arm = Promise.withResolvers(), event = Promise.withResolvers();
    let task;
    registry.running = true;
    const handle = await watchPendingOpen({ kind, base, identity, exe, from: to }, async req => {
      const ops = operations(req.token);
      ops.wait = async (done, ms) => {
        if (ms === 20000) {
          assert.equal(fs.readFileSync(path.join(ops.work, 'ready'), 'utf8'), req.token);
          ready.resolve();
          await arm.promise;
        } else if (ms === 90000) await event.promise;
        return done();
      };
      task = run(req, ops);
      task.catch(ready.reject);
      await ready.promise;
      return { alive: () => true, go() { fs.writeFileSync(path.join(ops.work, 'go'), req.token); arm.resolve(); } };
    });
    return { handle, finish(exit = true) { registry.running = !exit; event.resolve(); return task; } };
  }
  return { calls, state, file, pending, failed, request, registry, operations, watch,
    go: () => run(request, operations(request.token)) };
}

for (const kind of ['solo', 'client']) {
  test('退出时只安装，不重开；手动启动健康后只确认一次 ' + kind, async t => {
    const f = mock(t, kind);
    assert.equal(await f.go(), 'installed');
    assert.deepEqual(f.calls, [to]);
    assert.ok(!fs.readFileSync(f.pending, 'utf8').includes('Programs'));
    const first = await f.watch();
    first.handle.cancel();
    assert.equal(await first.finish(), 'cancelled');
    assert.equal(first.handle.healthy(), false);
    const offline = await f.watch();
    assert.equal(await offline.finish(false), 'deferred');
    assert.equal(offline.handle.healthy(), true);
    assert.equal(offline.handle.healthy(), false);
    assert.equal((await f.watch()).handle, null);
    assert.deepEqual(f.calls, [to]);
    assert.ok(!fs.existsSync(f.pending) && !fs.existsSync(f.failed));
  });

  test('安装失败或手动打开后异常退出时只回退程序，保持关闭 ' + kind, async t => {
    for (const initial of [true, false]) {
      const f = mock(t, kind);
      f.state.breakInstall = initial;
      if (initial) assert.equal(await f.go(), 'restored');
      else {
        assert.equal(await f.go(), 'installed');
        const open = await f.watch();
        assert.equal(await open.finish(), 'restored');
        assert.equal(open.handle.healthy(), false);
      }
      assert.deepEqual(f.calls, [to, from]);
      assert.deepEqual(JSON.parse(fs.readFileSync(f.failed)), { version: to, reason: initial ? 'install' : 'startup' });
      assert.ok(!fs.existsSync(f.pending));
    }
  });
}

test('健康即撤销恢复，迟到的旧轮次、替换的新安装或损坏的回退包都不能触发覆盖', async t => {
  for (const change of ['healthy', 'replaced', 'moved', 'stale', 'corrupt']) {
    const f = mock(t);
    await f.go();
    const open = await f.watch();
    if (change === 'healthy') assert.equal(open.handle.healthy(), true);
    if (change === 'replaced') fs.appendFileSync(f.request.exe, '手动安装');
    if (change === 'moved') f.registry.folder = f.request.base;
    if (change === 'stale') {
      const newer = await f.watch();
      assert.equal(open.handle.healthy(), false);
      assert.equal(await newer.finish(false), 'deferred');
    }
    if (change === 'corrupt') fs.writeFileSync(f.file(from), '无效包');
    assert.equal(await open.finish(), change === 'corrupt' ? 'recovery-blocked' : 'cancelled');
    assert.equal(fs.existsSync(f.failed), change === 'corrupt');
    assert.deepEqual(f.calls, [to]);
  }
});

test('未放行、占用中、验签失败或助手目录不属于本次更新时不启动任何程序', async t => {
  for (const change of ['cancel', 'busy', 'tamper', 'folder']) {
    const f = mock(t);
    const ops = f.operations(change === 'folder' ? 'f'.repeat(32) : f.request.token);
    if (change === 'cancel') ops.wait = done => done();
    if (change === 'busy') f.registry.running = true;
    if (change === 'tamper') fs.writeFileSync(f.file(to), '错误');
    if (change === 'folder') await assert.rejects(run(f.request, ops));
    else assert.equal(await run(f.request, ops), { cancel: 'cancelled', busy: 'busy', tamper: 'restored' }[change]);
    assert.deepEqual(f.calls, []);
    assert.ok(!fs.existsSync(f.pending));
  }
});

test('拒绝非本机来源、伪造标记、变更签名、失效安装或替换缓存', async t => {
  for (const change of ['source', 'kind', 'to', 'token', 'previous', 'target', 'exe', 'registry', 'cache']) {
    const f = mock(t);
    await f.go();
    if (change === 'registry') f.registry.machine = true;
    else if (change === 'cache') fs.writeFileSync(f.file(to), '无效包');
    else {
      const record = JSON.parse(fs.readFileSync(f.pending));
      record[change] = ['previous', 'target'].includes(change) ? 'A'.repeat(86) + '==' : 'other';
      fs.writeFileSync(f.pending, JSON.stringify(record));
    }
    assert.equal((await f.watch()).handle, null);
    assert.deepEqual(f.calls, [to]);
  }
});
