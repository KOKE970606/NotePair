// 真实测试签名与流式下载，所有网络都由本地替身提供。
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash, sign } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const feed = require('./official-feed.cjs');
const signer = import('../scripts/sign-official.mjs');
const version = '0.7.2';
const api = 'https://api.github.com/repos/BearDouDou/NotePair/releases';
const url = 'https://github.com/BearDouDou/NotePair/releases/download/';
const cnb = 'https://cnb.cool/BearDouDou/NotePair/-/releases/';
const latestCNB = cnb + 'latest/download/' + feed.manifestName;
const cnbAt = (v, file = feed.manifestName) => cnb + 'download/v' + v + '/' + file;
const bytes = kind => Buffer.from('虚构的公开安装包-' + kind);
async function sample(t, channel = 'stable') {
  const { createKey, getIdentity, signRelease } = await signer;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'np-official-fixture-'));
  t.after(() => fs.rmSync(dir, { force: true, recursive: true, maxRetries: 3 }));
  const keyFile = path.join(dir, 'fixture.pem');
  createKey(keyFile);
  const identity = getIdentity(channel, keyFile);
  const out = path.join(dir, '版本目录');
  fs.mkdirSync(out);
  for (const [kind, name] of Object.entries(feed.names)) {
    fs.writeFileSync(path.join(out, name.replace('-win-x64.', '-' + version + '-win-x64.')), bytes(kind));
  }
  const envelope = await signRelease({ ...identity, keyFile, version, out });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, feed.manifestName))), envelope);
  return { keyFile, identity, dir, envelope, out };
}

test('官方构建独占密钥文件。三个固定包各自校验，拒绝替换、错签、跨渠道及无效版本', async t => {
  const { dir, out, identity, keyFile, envelope } = await sample(t);
  const { getIdentity, createKey, signRelease } = await signer;
  assert.throws(() => getIdentity('stable', keyFile, dir), /仓库/);
  assert.throws(() => createKey(keyFile), /EEXIST/);
  await assert.rejects(signRelease({ ...identity, keyFile, version, out, publicKey: 'changed' }), /改变/);
  assert.equal(feed.officialSource(identity), 'official-stable-' + createHash('sha256').update(identity.publicKey).digest('hex'));
  assert.equal(feed.compareVersions('0.10.0', '0.9.91'), 1);
  for (const v of ['1.0.0-rc', '01.2.3', '65536.0.0', '1.2.3/..', null]) {
    assert.throws(() => feed.compareVersions(v, version));
  }
  assert.throws(() => feed.verifyManifest(identity, { signed: envelope.signed }));
  assert.throws(() => feed.verifyManifest({ ...identity, channel: 'acceptance' }, envelope));
  const other = await sample(t);
  assert.throws(() => feed.verifyManifest(other.identity, envelope));
  for (const mutate of [
    o => o.version = '2.0.0-beta', o => o.arch = 'arm64', o => o.platform = 'linux',
    o => o.files.solo.name = o.files.client.name, o => o.files.host.name = '../host.zip',
    o => o.files.client.size = 0, o => o.files.client.url = 'https://example.invalid',
    o => delete o.files.host, o => o.notes.en = '', o => o.channel = 'internal',
  ]) {
    const signed = structuredClone(envelope.signed);
    mutate(signed);
    assert.throws(() => feed.verifyManifest(identity, { ...envelope, signed }));
    const signature = sign(null, Buffer.from(JSON.stringify(signed)), fs.readFileSync(keyFile)).toString('base64');
    assert.throws(() => feed.verifyManifest(identity, { signed, signature }));
  }
  for (const kind of Object.keys(feed.names)) {
    const file = path.join(dir, kind);
    fs.writeFileSync(file, bytes(kind));
    assert.equal(await feed.verifyFile(identity, envelope, kind, file), file);
    fs.writeFileSync(file, Buffer.alloc(bytes(kind).length));
    await assert.rejects(feed.verifyFile(identity, envelope, kind, file), /摘要/);
  }
});

test('正式版排除预发布，验收独立选择 A 或 B，明确取旧版时严格核对标签与清单', async t => {
  for (const channel of ['stable', 'acceptance']) {
    const { identity, envelope } = await sample(t, channel);
    const acceptance = channel === 'acceptance';
    const tag = (acceptance ? 'np-check-v' : 'v') + version;
    const release = { draft: false, prerelease: acceptance, tag_name: tag };
    const calls = [];
    const fetchImpl = async (href, init) => {
      assert.equal(init.credentials, 'omit');
      assert.equal(init.redirect, 'manual');
      assert.deepEqual(Object.keys(init.headers).sort(), ['Accept', 'User-Agent']);
      calls.push(href);
      if (href.startsWith(cnb)) return new Response(null, { status: 404 });
      if (href === api + '?per_page=30') return Response.json([
        { ...release, tag_name: 'np-check-v0.7.1' }, { ...release, tag_name: 'v0.9.0', prerelease: false },
        { ...release, draft: true, tag_name: 'np-check-v0.7.3' }, release,
      ]);
      if (href === api + '/latest' || href === api + '/tags/' + tag) return Response.json(release);
      assert.equal(href, url + tag + '/NotePair-update.json');
      return Response.json(envelope);
    };
    assert.deepEqual(await feed.discover(identity, { fetchImpl }), envelope);
    const manifest = url + tag + '/' + feed.manifestName;
    assert.deepEqual(calls, acceptance ? [api + '?per_page=30', manifest] : [api + '/latest', latestCNB, manifest]);
    calls.length = 0;
    assert.deepEqual(await feed.discover(identity, { fetchImpl, version }), envelope);
    assert.deepEqual(calls, [api + '/tags/' + tag, ...(acceptance ? [] : [cnbAt(version)]), manifest]);
    const rejected = async () => Response.json({ ...release, prerelease: !acceptance });
    await assert.rejects(feed.discover(identity, { version, fetchImpl: rejected }));
    await assert.rejects(feed.discover(identity, { version: '1.1.1', fetchImpl: async () => Response.json(release) }));
    assert.equal(await feed.discover(identity, { fetchImpl: async () => new Response(null, { status: 404 }) }), null);
    await assert.rejects(feed.discover(identity, { fetchImpl: async () => { throw Error('断网'); } }), /断网/);
  }
});

test('配套客户端仅从指定主机读当前或已缓存版本，连接拒绝重定向，签名限制可安装包类型', async t => {
  const { identity, envelope, dir } = await sample(t);
  const host = 'http://host.test:16831';
  const fetchImpl = async href => {
    assert.ok(href.startsWith(host + '/api/official-update/'));
    if (href.endsWith('/manifest') || href.endsWith('/manifest?version=' + version)) return Response.json(envelope);
    assert.ok(href.endsWith('/client?version=' + version));
    return new Response(bytes('client'));
  };
  assert.deepEqual(await feed.discover(identity, { host, fetchImpl }), envelope);
  assert.deepEqual(await feed.discover(identity, { host, version, fetchImpl }), envelope);
  const file = path.join(dir, 'client.exe');
  await feed.download(identity, envelope, 'client', file, { host, fetchImpl });
  assert.deepEqual(fs.readFileSync(file), bytes('client'));
  await assert.rejects(feed.download(identity, envelope, 'solo', file, { host, fetchImpl }));
  await assert.rejects(feed.discover(identity, { host, fetchImpl: async () => Response.redirect('https://example.invalid') }));
  await assert.rejects(feed.discover(identity, { host, fetchImpl: async () => new Response(' '.repeat(65537)) }));
});

test('下载中断、超长、错包、拒绝其他来源均不残留半包，不覆盖原包', async t => {
  const { identity, envelope, dir } = await sample(t);
  const file = path.join(dir, 'app.exe');
  const content = bytes('solo');
  const mirror = 'https://release-assets.githubusercontent.com/fixture';
  const fetchImpl = async href => {
    if (href === mirror) return new Response(content);
    assert.equal(href, url + 'v' + version + '/' + feed.names.solo);
    return Response.redirect(mirror, 302);
  };
  await feed.download(identity, envelope, 'solo', file, { fetchImpl });
  const bad = [() => Response.redirect('https://example.invalid'),
    () => new Response(Buffer.alloc(content.length)), () => new Response(content.subarray(1)),
    () => new Response(Buffer.alloc(content.length + 1)),
    () => new Response(content, { headers: { 'Content-Length': '1000000000' } }),
    () => new Response(new ReadableStream({ pull(c) { c.error(new Error('中断')); } }))];
  for (const f of bad) {
    await assert.rejects(feed.download(identity, envelope, 'solo', file + '.new', { fetchImpl: f }));
    assert.ok(!fs.existsSync(file + '.new'));
  }
  await assert.rejects(feed.download(identity, envelope, 'solo', file, { fetchImpl }), /EEXIST/);
  assert.ok(!fs.readdirSync(dir).some(n => n.startsWith('.part-')));
  assert.deepEqual(fs.readFileSync(file), content);
});

const release = v => Response.json({ draft: false, prerelease: false, tag_name: 'v' + v });
const missing = () => new Response(null, { status: 404 });
function another({ envelope, keyFile }, v, note = '') {
  const signed = structuredClone(envelope.signed);
  signed.version = v;
  signed.notes.zh += note;
  const signature = sign(null, Buffer.from(JSON.stringify(signed)), fs.readFileSync(keyFile)).toString('base64');
  return { signed, signature };
}

test('GitHub 完全不可达，CNB 匿名直链独立查新、取回指定旧版和三种包，记录只含来源、版本、种类', async t => {
  const s = await sample(t);
  const older = another(s, '0.7.1');
  const all = new Map([[latestCNB, JSON.stringify(s.envelope)], [cnbAt('0.7.1'), JSON.stringify(older)]]);
  for (const [kind, file] of Object.entries(feed.names)) all.set(cnbAt(version, file), bytes(kind));
  const calls = [], verified = [], cdn = new Map();
  const opts = {
    onVerified: item => verified.push(item),
    async fetchImpl(href, init) {
      calls.push(href);
      assert.equal(init.credentials, 'omit');
      assert.equal(init.redirect, 'manual');
      assert.deepEqual(Object.keys(init.headers).sort(), ['Accept', 'User-Agent']);
      if (cdn.has(href)) return new Response(cdn.get(href));
      if (!all.has(href)) throw Error('无此公开文件');
      const next = 'https://asset.cnb.cool/test/' + cdn.size + '?auth=temporary';
      cdn.set(next, all.get(href));
      return Response.redirect(next);
    },
  };
  const found = await feed.discover(s.identity, opts);
  assert.deepEqual(found, s.envelope);
  assert.deepEqual(await feed.discover(s.identity, { ...opts, version: '0.7.1' }), older);
  const kinds = Object.keys(feed.names);
  for (const kind of kinds) {
    const file = path.join(s.dir, kind);
    assert.equal(await feed.download(s.identity, found, kind, file, opts), file);
    assert.deepEqual(fs.readFileSync(file), bytes(kind));
  }
  assert.deepEqual(calls.filter(href => !cdn.has(href) && !href.startsWith(api)), [...all.keys()]);
  assert.deepEqual(verified, [
    { source: 'cnb', version, kind: 'manifest' }, { source: 'cnb', version: '0.7.1', kind: 'manifest' },
    ...kinds.map(kind => ({ source: 'cnb', version, kind })),
  ]);
});

test('两源不同步时取已验签的较高版本，同版分歧拒绝，任一来源失效时另一来源仍须通过核验', async t => {
  const s = await sample(t);
  const high = another(s, '0.7.10');
  const conflict = another(s, version, '不同的说明');
  const fake = (await sample(t)).envelope;
  const attempts = [
    [s.envelope, high, high, 'cnb'], [high, s.envelope, high, 'github'],
    [s.envelope, s.envelope, s.envelope, 'github'], [s.envelope, conflict, '失败'],
    [fake, s.envelope, s.envelope, 'cnb'], [high, fake, high, 'github'],
    [fake, fake, '失败'], [null, null, null], [s.envelope, null, s.envelope, 'github'],
    [null, s.envelope, s.envelope, 'cnb'],
  ];
  for (const [gh, cn, result, source] of attempts) {
    const events = [];
    const run = feed.discover(s.identity, {
      onVerified: item => events.push(item),
      fetchImpl: async href => {
        if (href === latestCNB) return cn ? Response.json(cn) : missing();
        if (href === api + '/latest') return gh ? release(gh.signed.version) : missing();
        if (gh && href === url + 'v' + gh.signed.version + '/' + feed.manifestName) return Response.json(gh);
        throw Error('不应访问的地址');
      },
    });
    if (result === '失败') await assert.rejects(run);
    else assert.deepEqual(await run, result);
    assert.deepEqual(events, source ? [{ source, version: result.signed.version, kind: 'manifest' }] : []);
  }
  await assert.rejects(feed.discover(s.identity, {
    version: '0.7.1', fetchImpl: async href => href === cnbAt('0.7.1') ? Response.json(s.envelope) : missing(),
  }), /版本/);
});

test('超时或异常不妨碍另一源，元数据整轮使用同一超时，取消时不采用已经返回的任一清单', async t => {
  const { identity, envelope } = await sample(t);
  const delays = [], seen = [];
  const deadline = new AbortController();
  t.mock.method(AbortSignal, 'timeout', ms => { delays.push(ms); return deadline.signal; });
  const events = [];
  const found = await feed.discover(identity, {
    onVerified: item => events.push(item),
    fetchImpl: async (href, { signal }) => {
      seen.push(href);
      if (href === latestCNB) return new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(Error('超时')));
      });
      if (href === api + '/latest') return release(version);
      setImmediate(() => deadline.abort());
      return Response.json(envelope);
    },
  });
  assert.deepEqual(seen, [api + '/latest', latestCNB, url + 'v' + version + '/' + feed.manifestName]);
  assert.deepEqual(found, envelope);
  assert.deepEqual(delays, [20_000]);
  assert.deepEqual(events, [{ source: 'github', kind: 'manifest', version }]);
  t.mock.restoreAll();
  const controller = new AbortController();
  await assert.rejects(feed.discover(identity, {
    signal: controller.signal,
    onVerified: item => events.push(item),
    fetchImpl: async (href, { signal }) => {
      if (href === latestCNB) return new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(Error('停止')));
      });
      if (href === api + '/latest') return release(version);
      setImmediate(() => controller.abort());
      return Response.json(envelope);
    },
  }), { name: 'AbortError' });
  assert.equal(events.length, 1);
});

test('拒绝跨源跳转、无效域名、凭据、非 HTTPS、额外端口、超大清单和超出跳转次数', async t => {
  const { identity } = await sample(t);
  const cdn = 'https://asset.cnb.cool/test';
  const bad = ['https://asset.cnb.cool.invalid/file', 'http://asset.cnb.cool/test',
    'https://user@asset.cnb.cool/file', 'https://asset.cnb.cool:9443/file',
    'https://github.com/test', 'https://release-assets.githubusercontent.com/file'];
  for (const href of bad) assert.throws(() => feed.redirectTarget('cnb', latestCNB, href));
  assert.throws(() => feed.redirectTarget('github', api, cdn));
  for (const name of ['../x', '/host', '?secret', '#anchor']) assert.throws(() => feed.stableAsset('cnb', version, name));
  for (const target of [bad[0], cdn, null]) {
    const calls = [];
    await assert.rejects(feed.discover(identity, {
      fetchImpl: async href => {
        if (href === api + '/latest') return missing();
        calls.push(href);
        return target ? Response.redirect(target) : new Response(' '.repeat(65537));
      },
    }));
    assert.equal(calls.length, target === cdn ? 5 : 1);
  }
});

test('文件下载中断、错误摘要及流停顿后用新文件重试，固定同一版本，两源皆错不落盘，取消不换源', async t => {
  const s = await sample(t);
  const target = path.join(s.dir, 'standalone.exe');
  const expected = bytes('solo'), name = feed.names.solo;
  const signed = await feed.discover(s.identity, {
    fetchImpl: async href => href === latestCNB ? Response.json(s.envelope) : missing(),
  });
  const first = cnbAt(version, name);
  const second = url + 'v' + version + '/' + name;
  for (const mode of ['中断', '错包', '两源故障', '取消', '停滞']) {
    const controller = new AbortController();
    const events = [], calls = [];
    const timer = globalThis.setTimeout;
    // 只缩短第一源的等待，重试时保留正常的写盘时间。
    if (mode === '停滞') t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) =>
      timer(fn, !calls.length && ms === 20_000 ? 20 : ms, ...args));
    const run = feed.download(s.identity, signed, 'solo', target, {
      signal: controller.signal, onVerified: item => events.push(item),
      async fetchImpl(href) {
        calls.push(href);
        if (href === second && mode !== '两源故障') return new Response(expected);
        if (mode === '停滞') return new Response(new ReadableStream({ start(c) { c.enqueue(Buffer.from('x')); } }));
        if (mode === '取消') controller.abort();
        if (mode === '中断') return new Response(expected.subarray(1));
        return new Response(Buffer.alloc(expected.length));
      },
    });
    if (mode === '两源故障' || mode === '取消') {
      await assert.rejects(run);
      assert.deepEqual(events, []);
      assert.ok(!fs.existsSync(target));
    } else {
      assert.equal(await run, target);
      assert.deepEqual(fs.readFileSync(target), expected);
      assert.deepEqual(events, [{ source: 'github', kind: 'solo', version }]);
      fs.unlinkSync(target);
    }
    assert.deepEqual(calls, mode === '取消' ? [first] : [first, second]);
    assert.ok(!fs.readdirSync(s.dir).some(name => name.startsWith('.part-')));
    t.mock.restoreAll();
  }
});

test('下载按签名大小逐块报告，坏包换源从零重新计量，摘要通过并独占落盘后才报满', async t => {
  const s = await sample(t);
  const dest = path.join(s.dir, 'progress.exe');
  const payload = bytes('solo'), size = payload.length;
  const progress = [], sources = [];
  const opts = {
    fetchImpl: async href => {
      const first = href.startsWith(url);
      const data = first ? Buffer.alloc(size) : payload;
      const split = first ? 2 : 7;
      // 可信分母来自清单，不依赖 HTTP 响应带 Content-Length。
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(data.subarray(0, split));
          controller.enqueue(data.subarray(split));
          controller.close();
        },
      }));
    },
    onVerified: ({ source }) => sources.push(source),
    onProgress: (received, total) => progress.push([received, total, fs.existsSync(dest)]),
  };
  await feed.download(s.identity, s.envelope, 'solo', dest, opts);
  assert.deepEqual(progress, [[0, size, false], [2, size, false], [0, size, false], [7, size, false], [size, size, true]]);
  assert.deepEqual(sources, ['cnb']);
  assert.deepEqual(fs.readFileSync(dest), payload);
  progress.length = 0;
  await assert.rejects(feed.download(s.identity, s.envelope, 'solo', dest, opts), /EEXIST/);
  assert.ok(progress.every(([received]) => received < size));
  assert.deepEqual(sources, ['cnb']);
});
