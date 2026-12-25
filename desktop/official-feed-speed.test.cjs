// 只替换网络和时钟，分块、临时签名、磁盘写入与完整性检查走正式实现。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const feed = require('./official-feed.cjs');
const version = '0.7.3';
const KiB = 1024, sample = 512 * KiB;
const content = Buffer.alloc(4 * 1024 * KiB, 83);
const size = content.length;
const sha256 = crypto.createHash('sha256').update(content).digest('hex');
function fixture(t, channel = 'stable') {
  const root = fs.mkdtempDisposableSync(path.join(os.tmpdir(), 'np-speed-'));
  t.after(() => root.remove());
  const dest = path.join(root.path, 'verified');
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const identity = { channel, publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64') };
  const files = {};
  for (const [kind, name] of Object.entries(feed.names)) files[kind] = { name, size, sha256 };
  const signed = { schema: 1, version, channel, platform: 'win32', arch: 'x64', notes: { zh: '隔离测试', en: 'Test' }, files };
  const envelope = { signed, signature: crypto.sign(null, Buffer.from(JSON.stringify(signed)), privateKey).toString('base64') };
  let now = 0;
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  t.mock.method(performance, 'now', () => now);
  function tick(ms) { now += ms; t.mock.timers.tick(ms); }
  return { identity, envelope, dest, tick };
}

// 首个请求一直保留，测试控制它何时吐出数据。后续请求由每个场景自己应答。
async function start(f, reply, extra = {}) {
  const first = Promise.withResolvers();
  const calls = [], events = [], verified = [];
  let stream, next;
  const run = feed.download(f.identity, f.envelope, extra.host ? 'client' : 'solo', f.dest, {
    ...extra,
    fetchImpl(url, init) {
      calls.push({ url, ...init });
      if (calls.length > 1) return reply(url, init, calls.length);
      return new Response(new ReadableStream({ start(c) { stream = c; first.resolve(); } }));
    },
    onProgress(bytes, total, details) {
      events.push({ bytes, total, ...details });
      next?.resolve();
    },
    onVerified(item) { verified.push(item); },
  });
  await first.promise;
  let sent = 0;
  return {
    run, calls, events, verified,
    send(n) {
      next = Promise.withResolvers();
      stream.enqueue(content.subarray(sent, sent + n));
      sent += n;
      return next.promise;
    },
    finish() {
      stream.enqueue(content.subarray(sent));
      stream.close();
      return run;
    },
  };
}
function partial() {
  return new Response(content.subarray(0, sample), { status: 206,
    headers: { 'Content-Range': 'bytes 0-' + (sample - 1) + '/' + size, 'Content-Length': String(sample) } });
}

test('首字节等满三秒，按签名版本探测 CNB 后从零切换，只记录真正验过的包', async t => {
  const f = fixture(t);
  const s = await start(f, (_, init) => init.headers.Range ? partial() : new Response(content));
  f.tick(2999);
  assert.equal(s.calls.length, 1);
  f.tick(1);
  assert.equal(s.calls[0].signal.aborted, false);
  assert.equal(await s.run, f.dest);
  const target = feed.stableAsset('cnb', version, feed.names.solo);
  assert.deepEqual(s.calls.map(c => c.url), [feed.stableAsset('github', version, feed.names.solo), target, target]);
  assert.deepEqual(s.calls.map(c => c.headers.Range), [undefined, 'bytes=0-524287', undefined]);
  assert.equal(s.calls[1].credentials, 'omit');
  assert.equal(s.calls[0].signal.aborted, true);
  assert.deepEqual(s.events.map(e => [e.source, e.stage, e.bytes]), [
    ['github', 'download', 0], ['github', 'probing', 0], ['cnb', 'switched', 0], ['cnb', 'verifying', size],
  ]);
  assert.deepEqual(s.verified, [{ source: 'cnb', version, kind: 'solo' }]);
  assert.deepEqual(fs.readFileSync(f.dest), content);
});

test('持续慢满十秒，探测期间仍写原文件，较快线路若发错包还可返回原源重试一次', async t => {
  const f = fixture(t);
  f.envelope = await feed.discover(f.identity, { fetchImpl: href => href.startsWith('https://cnb.cool/')
    ? Response.json(f.envelope) : new Response(null, { status: 404 }) });
  const probe = Promise.withResolvers();
  const s = await start(f, (_, init, i) => init.headers.Range ? probe.promise : new Response(i === 3 ? Buffer.alloc(size) : content));
  await s.send(64 * KiB);
  f.tick(5000);
  await s.send(64 * KiB);
  assert.equal(s.events.at(-1).speed, Math.ceil(128 * KiB / 5));
  assert.equal(s.events.at(-1).eta, 155);
  f.tick(4999);
  assert.equal(s.calls.length, 1);
  f.tick(1);
  assert.equal(s.calls[1].url, feed.stableAsset('github', version, feed.names.solo));
  f.tick(500);
  await s.send(32 * KiB);
  assert.equal(s.events.at(-1).stage, 'probing');
  assert.equal(s.events.at(-1).bytes, 160 * KiB);
  probe.resolve(partial());
  await s.run;
  assert.equal(s.calls.length, 4);
  assert.deepEqual(s.events.filter(e => e.stage === 'switched').map(e => [e.source, e.bytes]), [['github', 0], ['cnb', 0]]);
  assert.deepEqual(s.verified, [{ source: 'cnb', version, kind: 'solo' }]);
  assert.deepEqual(fs.readdirSync(path.dirname(f.dest)), ['verified']);
  assert.deepEqual(fs.readFileSync(f.dest), content);
});

test('重下成本太高不切换，忽略 Range 的响应读取到上限即取消', async t => {
  const f = fixture(t);
  let canceled = false, chunks = 0;
  const stopped = Promise.withResolvers(), release = Promise.withResolvers();
  const s = await start(f, async () => {
    await release.promise;
    return new Response(new ReadableStream({
      pull(c) { chunks++; c.enqueue(content.subarray(0, 64 * KiB)); },
      cancel() { canceled = true; stopped.resolve(); },
    }));
  });
  await s.send(size / 4);
  f.tick(10_000);
  f.tick(3000);
  await s.send(size / 16);
  release.resolve();
  await stopped.promise;
  // 原线路约剩 29 秒，另一条线路全量重下约 24 秒，收益不足 10 秒。
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(canceled, true);
  assert.ok(chunks <= 10);
  assert.equal(s.events.at(-1).stage, 'download');
  assert.equal(s.calls.length, 2);
  await s.finish();
  assert.deepEqual(s.verified, [{ source: 'github', version, kind: 'solo' }]);
});

test('原线路恢复后先完成，取消探测且不再上报，已到九成不另测', async t => {
  const f = fixture(t);
  const s = await start(f, (_, { signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }));
  f.tick(3000);
  assert.equal(s.calls.length, 2);
  await s.finish();
  assert.equal(s.calls[1].signal.aborted, true);
  assert.equal(s.events.at(-1).stage, 'verifying');
  f.dest += '-late';
  const late = await start(f, partial);
  await late.send(size - KiB);
  f.tick(10_000);
  await late.finish();
  assert.equal(late.calls.length, 1);
});

test('探测拒绝跨站跳转，短时间不重复探测，主动取消同时停掉两路且不留半包', async t => {
  const f = fixture(t);
  const s = await start(f, () => Response.redirect('https://github.com/untrusted'));
  f.tick(3000);
  await new Promise(resolve => setImmediate(resolve));
  f.tick(7000);
  assert.equal(s.calls.length, 2);
  assert.equal(s.events.at(-1).stage, 'download');
  await s.finish();
  const ctrl = new AbortController();
  f.dest += '-abort';
  const canceled = await start(f, () => new Response(new ReadableStream()), { signal: ctrl.signal });
  f.tick(3000);
  const rejected = assert.rejects(canceled.run, { name: 'AbortError' });
  ctrl.abort();
  await rejected;
  assert.equal(canceled.calls.length, 2);
  assert.ok(canceled.calls.every(c => c.signal.aborted));
  assert.deepEqual(canceled.verified, []);
  assert.deepEqual(fs.readdirSync(path.dirname(f.dest)), ['verified']);
});

for (const channel of ['stable', 'acceptance']) {
  test(channel + ' 单一来源下载再慢也不绕过自部署主机或验收渠道', async t => {
    const f = fixture(t, channel);
    const host = channel === 'stable' ? 'https://host.invalid' : undefined;
    const s = await start(f, partial, { host });
    f.tick(3000);
    await s.send(1024);
    f.tick(7000);
    await s.finish();
    assert.equal(s.calls.length, 1);
    assert.equal(s.verified[0].source, host ? 'host' : 'github');
  });
}

test('清单、签名、包大小和摘要失败可区分，断网与 5xx 不误报校验失败', async t => {
  const f = fixture(t);
  const bad = { code: 'ERR_UPDATE_VERIFY' };
  assert.throws(() => feed.verifyManifest(f.identity, { ...f.envelope, signature: 'X' }), bad);
  await assert.rejects(feed.discover(f.identity, {
    fetchImpl: url => url.startsWith('https://cnb.cool/') ? new Response('{') : new Response(null, { status: 502 }),
  }), bad);
  const run = fetchImpl => feed.download(f.identity, f.envelope, 'solo', f.dest, { fetchImpl });
  await assert.rejects(run(() => new Response(content, { headers: { 'Content-Length': '1' } })), bad);
  await assert.rejects(run(() => new Response(Buffer.alloc(size))), bad);
  await assert.rejects(run(() => new Response(null, { status: 503 })), e => e.code !== bad.code);
  await assert.rejects(run(() => { throw new Error('断网'); }), e => e.code !== bad.code);
});
