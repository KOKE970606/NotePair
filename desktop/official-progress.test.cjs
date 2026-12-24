// 只替换网络与协调器入口。使用一次性签名、实际分块、真实缓存和安装前二次确认。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const coordinator = require('./local-solo-update.cjs');
const feed = require('./official-feed.cjs');
const { createOfficialUpdate } = require('./official-update.cjs');

const from = '0.7.1', to = '0.7.2';
const host = 'https://test.invalid';
const api = 'https://api.github.com/repos/BearDouDou/NotePair/releases';
function fixture(t, kind, realCoordinator = false) {
  const temp = fs.mkdtempDisposableSync(path.join(os.tmpdir(), 'np-progress-'));
  t.after(() => temp.remove());
  const base = temp.path;
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const identity = { channel: 'stable', publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64') };
  const state = { latest: to, note: '更新', offline: false, calls: [], downloaded: [] };
  const bytes = (item, v) => Buffer.alloc(v === from ? 4 : 12, item.charCodeAt(0));
  function manifest(version) {
    const files = {};
    for (const [item, name] of Object.entries(feed.names)) {
      const data = bytes(item, version);
      files[item] = { name, size: data.length, sha256: crypto.createHash('sha256').update(data).digest('hex') };
    }
    const signed = { schema: 1, version, channel: 'stable', platform: 'win32', arch: 'x64',
      notes: { zh: version === from ? '旧版' : state.note, en: 'Update' }, files };
    return Response.json({ signed, signature: crypto.sign(null, Buffer.from(JSON.stringify(signed)), privateKey).toString('base64') });
  }
  function file(version) {
    state.downloaded.push(version);
    const data = bytes(kind, version);
    return new Response(new ReadableStream({
      start(c) {
        c.enqueue(data.subarray(0, data.length / 2));
        c.enqueue(data.subarray(data.length / 2));
        c.close();
      },
    }));
  }
  async function fetchImpl(url) {
    state.calls.push(url);
    if (state.offline) throw Error('模拟离线');
    const missing = () => new Response(null, { status: 404 });
    if (kind === 'client') {
      const u = new URL(url);
      const v = u.searchParams.get('version') || state.latest;
      if (u.origin !== host || !v) return missing();
      if (u.pathname === '/api/official-update/manifest') return manifest(v);
      if (u.pathname === '/api/official-update/client') return file(v);
    } else {
      if (url === api + '/latest' || url === api + '/tags/v' + from) {
        const v = url.endsWith('/latest') ? state.latest : from;
        return v ? Response.json({ draft: false, prerelease: false, tag_name: 'v' + v }) : missing();
      }
      for (const v of [from, to]) {
        if (url === feed.stableAsset('github', v, feed.manifestName)) return manifest(v);
        if (url === feed.stableAsset('github', v, feed.names.solo)) return file(v);
      }
    }
    return missing();
  }
  if (!realCoordinator) t.mock.method(coordinator, 'createCoordinatedUpdate', (_, packages) => packages);
  const make = opts => createOfficialUpdate({
    base, identity, kind, from, host: kind === 'client' ? host : undefined, fetchImpl, now: () => 100, ...opts,
  });
  return { state, base, identity, make };
}

for (const kind of ['solo', 'client']) {
  test(kind + ' 按回退包和目标包的实际大小汇总，跳过有效缓存，单包缺失只重算该包', async t => {
    const { state, base, identity, make } = fixture(t, kind);
    const observed = [];
    const load = async packages => {
      observed.length = state.downloaded.length = 0;
      assert.equal(await packages.latestVersion(), to);
      await packages.preload(to, value => observed.push(value));
    };
    const first = make();
    await load(first);
    assert.deepEqual(state.downloaded, [from, to]);
    assert.deepEqual(observed, [0, 2 / 16, 4 / 16, 10 / 16, 1]);
    const old = await first.verifiedPackage(base, identity, from);
    const target = await first.verifiedPackage(base, identity, to);
    assert.equal(await first.confirm(to), true);
    for (const cached of [first, make()]) {
      await load(cached);
      assert.deepEqual(observed, []);
      assert.deepEqual(state.downloaded, []);
      assert.equal(await cached.confirm(to), true);
    }
    fs.unlinkSync(old.file);
    const retry = make();
    await load(retry);
    assert.deepEqual(state.downloaded, [from]);
    assert.deepEqual(observed, [0, 0.5, 1]);
    fs.writeFileSync(target.file, Buffer.alloc(12));
    await assert.rejects(retry.verifiedPackage(base, identity, to), /摘要/);
    assert.equal(await retry.confirm(to), false);
    await load(retry);
    assert.deepEqual(state.downloaded, [to]);
    assert.deepEqual(observed, [0, 0.5, 1]);
    if (kind === 'client') assert.ok(state.calls.every(href => new URL(href).origin === host));
  });
}

test('强制查新只重置检查时间。断网不确认，清单换签、撤回、主机回退均撤销旧就绪状态', async t => {
  const { base, identity, state, make } = fixture(t, 'client');
  const packages = make();
  assert.equal(await packages.latestVersion(), to);
  await packages.preload(to);
  const count = state.calls.length;
  assert.equal(await packages.latestVersion(), to);
  packages.refreshNow();
  assert.equal(state.calls.length, count);
  assert.equal(await packages.latestVersion(), to);
  assert.equal(state.calls.length, count + 1);
  await packages.verifiedPackage(base, identity, to);
  state.offline = true;
  await assert.rejects(packages.confirm(to), /模拟离线/);
  state.offline = false;
  assert.equal(await packages.confirm(to), true);
  state.note = '同版换签';
  assert.equal(await packages.confirm(to), false);
  await assert.rejects(packages.verifiedPackage(base, identity, to), /清单/);
  await packages.preload(to);
  assert.deepEqual(state.downloaded, [from, to, to]);
  assert.equal(await packages.confirm(to), true);
  for (const latest of [from, null]) {
    state.latest = latest;
    assert.equal(await packages.confirm(to), false);
    await assert.rejects(packages.preload(to), /目标/);
    state.latest = to;
    assert.equal(await packages.confirm(to), false);
    await packages.preload(to);
    assert.equal(await packages.confirm(to), true);
  }
  assert.ok(state.calls.every(href => new URL(href).origin === host));
});

test('单机取消分块传输不残留半包，重试保留已经核验的回退包，显示出错不影响下载', async t => {
  const { state, base, identity, make } = fixture(t, 'solo');
  const packages = make(), observed = [];
  await packages.latestVersion();
  await assert.rejects(packages.preload(to, fraction => {
    observed.push(fraction);
    if (fraction > 0.25) packages.cancel();
  }), { name: 'AbortError' });
  assert.deepEqual(observed, [0, 2 / 16, 4 / 16, 10 / 16]);
  assert.equal(fs.readdirSync(base, { recursive: true }).some(file => /\.(new|part)-/.test(file)), false);
  await assert.rejects(packages.verifiedPackage(base, identity, to));
  assert.equal(await packages.latestVersion(), to);
  await packages.preload(to, () => { throw Error('进度显示不可用'); });
  assert.deepEqual(state.downloaded, [from, to, to]);
  assert.equal(await packages.confirm(to), true);
});

test('客户端实际显示下载后才就绪。主机换签、撤回或离线时点击不退出，重连复用缓存不闪下载', async t => {
  const { state, make } = fixture(t, 'client', true);
  const changes = [];
  let quits = 0;
  const update = make({
    available: () => true, idleSeconds: () => 0, inFront: () => true,
    onStatus: item => changes.push(item), quit: () => quits++,
  });
  update.start([]);
  await update.check();
  const progress = changes.filter(item => item.phase === 'downloading').map(item => item.progress);
  assert.deepEqual(progress, [0, 0, 0.12, 0.25, 0.62, 1]);
  assert.equal(changes[0].detail.stage, 'rollback');
  assert.deepEqual(changes[2].detail, { stage: 'download', rollback: true, bytes: 2, total: 4, source: 'host' });
  assert.deepEqual(changes[4].detail, { stage: 'download', rollback: false, bytes: 6, total: 12, source: 'host' });
  assert.equal(changes[5].detail.stage, 'verifying');
  const waiting = { phase: 'ready', version: to, detail: { stage: 'waiting', reason: 'idle' } };
  assert.deepEqual(update.status(), waiting);
  state.note = '同版本的另一份清单';
  assert.equal(await update.install(), false);
  assert.equal(update.status().phase, 'idle');
  await update.checkNow();
  assert.equal(update.status().phase, 'ready');
  assert.deepEqual(state.downloaded, [from, to, to]);
  state.latest = from;
  assert.equal(await update.installOnQuit(), false);
  assert.equal(update.status().phase, 'idle');
  state.latest = to;
  changes.length = 0;
  await update.checkNow();
  assert.deepEqual(changes, [waiting]);
  state.offline = true;
  assert.equal(await update.install(), false);
  assert.notEqual(update.status().phase, 'ready');
  assert.equal(update.requested(), false);
  assert.equal(quits, 0);
  assert.ok(state.calls.every(href => new URL(href).origin === host));
});
