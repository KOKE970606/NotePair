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
      if (href === api + '?per_page=30') return Response.json([
        { ...release, tag_name: 'np-check-v0.7.1' }, { ...release, tag_name: 'v0.9.0', prerelease: false },
        { ...release, draft: true, tag_name: 'np-check-v0.7.3' }, release,
      ]);
      if (href === api + '/latest' || href === api + '/tags/' + tag) return Response.json(release);
      assert.equal(href, url + tag + '/NotePair-update.json');
      return Response.json(envelope);
    };
    assert.deepEqual(await feed.discover(identity, { fetchImpl }), envelope);
    assert.equal(calls[0], api + (acceptance ? '?per_page=30' : '/latest'));
    assert.deepEqual(await feed.discover(identity, { fetchImpl, version }), envelope);
    assert.equal(calls[2], api + '/tags/' + tag);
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
