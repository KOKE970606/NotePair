// 仅在临时目录签极小样本。下载入口按约定单独拼写，避免误把实现中的路径错误带进预期值。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hash, sha } from './build.mjs';
import { runCnb, verifyDiscovery, verifyMirrors } from './cnb.mjs';
import { assetsAt, copyPrograms, description, finishPackage } from '../release-public.mjs';
import { createKey, getIdentity, signRelease } from '../sign-official.mjs';

const fixed = ['DouBear-Solo-win-x64.exe', 'DouBear-Client-win-x64.exe', 'DouBear-Host-win-x64.zip'];
const manifest = 'NotePair-update.json', sums = 'SHA256SUMS.txt';
const github = 'https://github.com/BearDouDou/NotePair/releases/';
const cnb = 'https://cnb.cool/BearDouDou/NotePair/-/releases/';
const latestApi = 'https://api.github.com/repos/BearDouDou/NotePair/releases/latest';
const write = (file, record) => fs.writeFileSync(file, JSON.stringify(record));
const quiet = () => {};

async function fixture(t, { version = '0.7.1', prior = '0.7.0', published = false } = {}) {
  const temp = fs.mkdtempDisposableSync(path.join(os.tmpdir(), 'np-mirrors-'));
  t.after(() => temp.remove());
  const root = temp.path;
  const keyFile = path.join(root, 'test.pem');
  createKey(keyFile);
  const identity = getIdentity('stable', keyFile);
  const tag = 'v' + version;
  const dir = fs.mkdtempSync(path.join(root, tag + '-'));
  const out = path.join(dir, 'packages'), folder = path.join(dir, 'assets'), sample = path.join(dir, 'sample');
  for (const d of [out, folder, sample]) fs.mkdirSync(d);
  const branded = ['Setup.exe', 'Client.exe', 'Host.zip'].map(s => 'NotePair-' + version + '-' + s);
  for (const [i, name] of fixed.entries()) {
    const bytes = Buffer.from(name + ' 测试包 ' + version);
    fs.writeFileSync(path.join(out, name.replace('-win-', '-' + version + '-win-')), bytes);
    fs.writeFileSync(path.join(out, branded[i]), bytes);
  }
  const { signed: { notes } } = await signRelease({ ...identity, version, keyFile, out });
  copyPrograms(out, folder, version, identity);
  const body = description(tag, new Set(), { notes });
  const commit = '2'.repeat(40);
  const previous = { version: prior, commit: '1'.repeat(40), identity, sample: 'prior' };
  const target = { version, identity, notes, body, commit, previous };
  const checksums = finishPackage(dir, body, target);
  const sampleFile = path.join(sample, 'sample.json');
  write(sampleFile, { version });
  const record = { version, commit, identity, folder: path.basename(dir), previous: prior,
    previousSample: hash(previous.sample), checksums, sample: sha(sampleFile) + '  sample.json' };
  const last = path.join(root, 'last-public.json');
  const marker = path.join(root, tag + '.json');
  write(last, published ? record : previous);
  write(marker, record);
  write(path.join(root, 'v' + prior + '.json'), previous);
  // 检核只需要候选记录和公钥。
  fs.unlinkSync(keyFile);
  const plan = { ...target, assets: assetsAt(dir, target) };
  const urls = new Map();
  for (const site of [github, cnb]) {
    for (const { name, file } of plan.assets) {
      const bytes = fs.readFileSync(file);
      urls.set(site + 'download/' + tag + '/' + name, bytes);
      if (!branded.includes(name)) urls.set(site + 'latest/download/' + name, bytes);
    }
  }
  const output = [];
  const settings = { root, resolveTag: () => ({ commit, files: new Set() }), log: s => output.push(s) };
  return { record, last, marker, previous, folder, version, urls, plan, settings, output };
}

test('发布前后离线准备复用同一目录，按最后一件放出签名清单，未发布不能误报双源通过', async t => {
  const { version, record, last, folder, urls, settings, output } = await fixture(t);
  settings.fetchImpl = () => assert.fail('离线核验不能联网');
  const entries = fs.readdirSync(folder);
  const original = fs.readFileSync(last);
  await runCnb(['prepare', version], settings);
  assert.match(output[0], /仅离线.*未上传/);
  assert.ok(output.includes(folder));
  assert.equal(entries.length, 8);
  for (const name of entries) assert.ok(output.some(s => s.endsWith(cnb + 'download/v0.7.1/' + name)));
  assert.ok(output.at(-2).endsWith('/' + manifest));
  assert.ok(output.at(-1).endsWith(cnb + 'latest/download/' + manifest));
  await assert.rejects(runCnb(['verify', version], settings), /尚无此版/);
  assert.deepEqual(fs.readFileSync(last), original);
  write(last, record);
  const count = output.length;
  await runCnb(['prepare', version], settings);
  assert.deepEqual(output.slice(count), output.slice(0, count));
  settings.fetchImpl = url => url === latestApi ? Response.json({ tag_name: 'v' + version, prerelease: false, draft: false })
    : new Response(urls.get(url));
  await runCnb(['verify', version], settings);
  assert.match(output.at(-1), /已核验 26 个入口/);
  assert.deepEqual(fs.readdirSync(folder), entries);
});

test('附件正确时也要分别从匿名 API 和国内直链发现本次签名版本，不准另一站代答', async t => {
  const { version, plan, urls } = await fixture(t, { published: true });
  for (const failed of ['github', 'cnb']) {
    const fetchImpl = url => {
      if (url === latestApi) return failed === 'github' ? new Response(null, { status: 403 }) :
        Response.json({ tag_name: 'v' + version, draft: false, prerelease: false });
      if (failed === 'cnb' && url === cnb + 'latest/download/' + manifest) return new Response('无清单');
      return new Response(urls.get(url));
    };
    await assert.rejects(verifyDiscovery(plan, fetchImpl, quiet), new RegExp(failed + '$'));
  }
});

test('拒绝回退、旧版补发、预发布、换签、标签变动、记录损坏和来源不明的命令', async t => {
  const { version, record, last, marker, previous, settings } = await fixture(t);
  for (const args of [['prepare', '0.7.0'], ['verify', '../0.7.1'], ['upload', version],
    ['verify', version, '--ignore-checks'], ['prepare', '0.7.1-test']]) {
    await assert.rejects(runCnb(args, settings));
  }
  const check = (opts = settings) => runCnb(['prepare', version], opts);
  await assert.rejects(check({ ...settings, resolveTag: () => ({ commit: '0'.repeat(40), files: new Set() }) }));
  for (const change of [{ phase: 'A' }, { version: '0.7.2' }, { previous: '../bad' },
    { checksums: '' }, { previousSample: '' }, { sample: 'other' }, { folder: '../outside' }]) {
    write(marker, { ...record, ...change });
    await assert.rejects(check());
  }
  write(marker, record);
  for (const newer of [{ ...record, checksums: 'changed' }, { ...previous, version: '0.7.2' }]) {
    write(last, newer);
    await assert.rejects(check());
  }
  const changed = { ...previous, identity: { ...previous.identity, publicKey: 'other' } };
  write(last, changed);
  write(path.join(settings.root, 'v0.7.0.json'), changed);
  await assert.rejects(check(), /签名来源/);
});

test('已发布候选的夹带文件、被改动的三包、兼容件、校验表和签名清单在联网前被拦截', async t => {
  const { version, folder, settings } = await fixture(t, { published: true });
  let calls = 0;
  const check = () => runCnb(['verify', version], { ...settings, fetchImpl: () => { calls++; } });
  const signedFile = path.join(folder, manifest);
  const original = fs.readFileSync(signedFile);
  const forged = JSON.parse(original);
  forged.signed.notes.zh = '另一份说明';
  write(signedFile, forged);
  await assert.rejects(check(), /签名无效/);
  fs.writeFileSync(signedFile, original);
  for (const name of fs.readdirSync(folder)) {
    const file = path.join(folder, name);
    const bytes = fs.readFileSync(file);
    fs.writeFileSync(file, Buffer.alloc(bytes.length));
    await assert.rejects(check());
    fs.writeFileSync(file, bytes);
  }
  fs.writeFileSync(path.join(folder, 'source.zip'), '模拟额外附件');
  await assert.rejects(check(), /清单外/);
  assert.equal(calls, 0);
});

test('逐个匿名 GET 两地的八件版本链接和五件固定入口，允许各自 CDN，日志不写跳转授权参数', async t => {
  const { urls, plan, output, settings } = await fixture(t, { version: '0.7.2', prior: '0.7.1' });
  const seen = [], cdn = new Map();
  const receipts = await verifyMirrors(plan, async (url, init) => {
    assert.equal(init.method, 'GET');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'manual');
    assert.equal(init.cache, 'no-store');
    assert.ok(init.signal instanceof AbortSignal);
    const headers = new Headers(init.headers);
    assert.ok(!headers.has('cookie') && !headers.has('authorization'));
    if (cdn.has(url)) {
      const bytes = cdn.get(url);
      return new Response(bytes, { headers: { 'content-length': String(bytes.length) } });
    }
    assert.ok(urls.has(url), url);
    seen.push(url);
    const host = url.startsWith(cnb) ? 'asset.cnb.cool' : 'release-assets.githubusercontent.com';
    const dest = 'https://' + host + '/' + seen.length + '?signature=private';
    cdn.set(dest, urls.get(url));
    return Response.redirect(dest, 302);
  }, settings.log);
  assert.equal(receipts.length, 26);
  assert.equal(seen.length, 26);
  assert.deepEqual(new Set(seen), new Set(urls.keys()));
  for (const source of ['github', 'cnb']) {
    const items = receipts.filter(r => r.source === source && r.latest);
    assert.deepEqual(items.map(r => r.name), [...fixed, sums, manifest]);
  }
  assert.doesNotMatch(output.join('\n'), /signature|private/);
});

test('两地不互相补齐，汇总缺件、错版、超长、断网、过期清单，修复后原候选可复核', async t => {
  const { urls, plan, version, settings, output } = await fixture(t, { published: true });
  const bad = new Map([
    [github + 'download/v0.7.1/' + fixed[0], () => new Response(null, { status: 404 })],
    [github + 'latest/download/' + sums, () => { throw new Error('private'); }],
    [cnb + 'download/v0.7.1/' + fixed[1], bytes => new Response(bytes, { headers: { 'content-length': '0' } })],
    [cnb + 'download/v0.7.1/' + manifest, bytes => new Response(bytes.subarray(1))],
    [cnb + 'latest/download/' + fixed[2], bytes => new Response(Buffer.alloc(bytes.length + 1))],
    [cnb + 'latest/download/' + manifest, bytes => new Response(Buffer.alloc(bytes.length))],
  ]);
  settings.fetchImpl = url => bad.has(url) ? bad.get(url)(urls.get(url)) : new Response(urls.get(url));
  await assert.rejects(runCnb(['verify', version], settings), err => {
    for (const url of bad.keys()) assert.ok(err.message.includes(url), url);
    assert.match(err.message, /失败 6 项/);
    assert.match(err.message, /HTTP 404/);
    assert.match(err.message, /文件超过/);
    assert.doesNotMatch(err.message, /private/);
    return true;
  });
  assert.equal(output.length, 20);
  bad.clear();
  assert.equal((await verifyMirrors(plan, settings.fetchImpl, quiet)).length, 26);
});

test('不接受跨来源、跨协议、空跳转、认证网址、无限跳转或自动跳转', async t => {
  const { urls, plan } = await fixture(t);
  const url = cnb + 'latest/download/' + manifest;
  for (const link of ['https://github.com/file', 'http://asset.cnb.cool/file',
    'https://asset.cnb.cool.example.org/file', 'https://unused@asset.cnb.cool/file', 'https://asset.cnb.cool:888/file',
    null, url, 'automatic']) {
    let redirected = 0;
    const fetchImpl = async name => {
      if (name === url) {
        redirected++;
        if (link === 'automatic') return { redirected: true };
        return new Response(null, { status: 302, headers: link ? { location: link } : {} });
      }
      if (!urls.has(name)) redirected++;
      return new Response(urls.get(name));
    };
    await assert.rejects(verifyMirrors(plan, fetchImpl, quiet), /跳转/);
    assert.equal(redirected, link === url ? 5 : 1);
  }
});
