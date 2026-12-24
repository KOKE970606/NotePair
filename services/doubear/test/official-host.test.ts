import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { copyFileSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync,
  statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { request } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { copyTree, defaultBackupDir, listBackups } from '../src/backup.ts';
import { extractHost } from '../src/host-archive.ts';
import { startOfficialHost } from '../src/host-launcher.ts';

const service = resolve(import.meta.dirname, '..');
const shared = resolve(service, '..', '..', 'desktop', 'official-feed.cjs');
const feed = createRequire(import.meta.url)(shared);
const windows = { skip: process.platform !== 'win32' };
const browserCheck = process.argv.includes('--browser');
function zip(script: string, env: Record<string, string>) {
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; " + script],
  { env: { ...process.env, ...env }, windowsHide: true });
}

test('官方主机拒绝 ZIP 的越界路径，不写手账目录', windows, async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'np-zip-'));
  try {
    const file = join(tmp, 'host.zip');
    zip("$z=[IO.Compression.ZipFile]::Open($env:NP_FILE,'Create');" +
      "try { [void]$z.CreateEntry('DouBear-Host/../journal') } finally { $z.Dispose() }", { NP_FILE: file });
    await assert.rejects(extractHost(file, tmp));
    assert.deepEqual(readdirSync(tmp), ['host.zip']);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('官方主机：管理员一次确认，真实进程验签备份切版，失败回退，客户端只跟健康版', windows, async t => {
  const tmp = mkdtempSync(join(tmpdir(), 'np-主机-'));
  const root = join(tmp, 'journal'), base = join(tmp, 'DouBear-Host');
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const identity = { channel: 'acceptance', publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64') };
  const A = '0.0.71', B = '0.0.72', C = '0.0.73';
  const manifests = new Map<string, object>();
  const client = (version: string) => Buffer.from('虚构客户端 ' + version);
  async function release(version: string) {
    writeFileSync(join(base, 'desktop', 'version.json'), JSON.stringify({ version }));
    const files: Record<string, object> = {};
    for (const kind of ['host', 'client', 'solo']) {
      const hash = createHash('sha256');
      const data = kind === 'client' ? client(version) : Buffer.from(kind);
      let size = data.length;
      if (kind === 'host' && version !== A) {
        const file = join(tmp, version + '.zip');
        zip('[IO.Compression.ZipFile]::CreateFromDirectory($env:NP_APP,$env:NP_FILE,"NoCompression",$true)',
          { NP_APP: base, NP_FILE: file });
        for await (const part of createReadStream(file)) hash.update(part);
        size = statSync(file).size;
      } else hash.update(data);
      files[kind] = { name: feed.names[kind], size, sha256: hash.digest('hex') };
    }
    const signed = { schema: 1, channel: identity.channel, version, platform: 'win32', arch: 'x64',
      notes: { zh: '主机测试', en: 'Test release' }, files };
    manifests.set(version, { signed, signature: sign(null, Buffer.from(JSON.stringify(signed)), privateKey).toString('base64') });
  }
  let latest = A, failure = '', downloads = 0;
  const simulated = async (input: string | URL | Request) => {
    const url = String(input);
    if (failure === 'offline') throw Error('离线');
    if (/^https:\/\/api\.github\.com\//.test(url)) {
      const version = url.includes('/tags/') ? url.split('np-check-v').pop() : latest;
      const row = { tag_name: 'np-check-v' + version, draft: false, prerelease: true };
      return Response.json(url.includes('/tags/') ? row : [row]);
    }
    const version = url.split('np-check-v')[1].split('/')[0];
    if (url.endsWith(feed.manifestName)) return Response.json(manifests.get(version));
    downloads++;
    if (failure === 'interrupted') throw Error('下载中断');
    if (failure === 'tamper') return new Response('下载被篡改');
    if (url.endsWith(feed.names.client)) return new Response(client(version));
    assert.ok(url.endsWith(feed.names.host));
    return new Response(Readable.toWeb(createReadStream(join(tmp, version + '.zip'))) as ReadableStream);
  };
  const options = { root, base, host: '127.0.0.1' as const, port: 0, fetchImpl: simulated };
  let host: Awaited<ReturnType<typeof startOfficialHost>> | undefined;
  t.after(async () => {
    await host?.close();
    rmSync(tmp, { recursive: true, force: true, maxRetries: 4 });
  });
  const server = join(base, 'services', 'doubear');
  mkdirSync(join(base, 'desktop'), { recursive: true });
  copyFileSync(process.execPath, join(base, 'node.exe'));
  copyFileSync(shared, join(base, 'desktop', 'official-feed.cjs'));
  writeFileSync(join(base, 'desktop', 'app-config.json'), JSON.stringify({ edition: 'host', officialUpdate: identity }));
  for (const part of ['src', 'prompts', 'package.json', 'web']) copyTree(join(service, part), join(server, part));
  if (browserCheck) copyTree(resolve(service, '../../assets/looseleaf'), join(base, 'assets', 'looseleaf'));
  await release(B);
  const entry = join(server, 'src', 'server.ts');
  writeFileSync(entry, 'process.exit(1);');
  await release(C);
  copyFileSync(join(service, 'src', 'server.ts'), entry);
  await release(A);
  // 验证备份失败时无需重启，保留已打开的旧主机和登录态。
  mkdirSync(root);
  const backups = defaultBackupDir(root);
  writeFileSync(backups, '模拟备份目录不可写');
  host = await startOfficialHost(options);
  const origin = () => 'http://127.0.0.1:' + host!.port;
  let admin = '';
  const post = (path: string, body: object, cookie = admin, source = origin()) =>
    fetch(origin() + path, { method: 'POST', headers: { cookie, origin: source, 'Content-Type': 'application/json' },
      body: JSON.stringify(body) });
  const get = (path: string, cookie = admin) => fetch(origin() + path, { headers: { cookie } });
  const update = '/api/admin/host-update';
  const manifest = '/api/official-update/manifest';
  const auth = async (action = 'login') => {
    const r = await post('/api/admin/' + action, { password: 'test-password' });
    assert.equal(r.status, 200);
    admin = r.headers.get('set-cookie')!.split(';')[0];
  };
  async function until(phase: string, reauth = false) {
    const deadline = Date.now() + 35_000;
    let last;
    while (Date.now() < deadline) {
      const r = await get(update).catch(() => null);
      if (r?.status === 401 && reauth) await auth();
      if (r?.ok) {
        last = await r.json();
        if (last.phase === phase) return last;
      }
      await wait(100);
    }
    assert.fail(phase + ' 未到达，最后状态 ' + JSON.stringify(last));
  }
  await auth('setup');
  await until('current');
  const user = await post('/api/auth/register', { name: '隔离账号', password: 'test-1234' }, '');
  assert.equal(user.status, 200);
  const cookie = user.headers.get('set-cookie')!.split(';')[0];
  const date = (await (await get('/api/notes/status', cookie)).json()).today;
  const save = (mood: string) => post('/api/notes/day-meta', { date, weather: 'rain', mood }, cookie);
  assert.equal((await save('good')).status, 200);
  latest = B;
  await host.check();
  assert.equal((await until('ready')).target, B);
  assert.equal((await post(update, { target: B }, cookie)).status, 401);
  assert.equal((await post(update, { target: B }, admin, 'http://localhost:1')).status, 403);
  assert.equal((await post(update, { target: A })).status, 409);
  assert.equal((await get(manifest + '?version=' + B)).status, 404);
  assert.equal(downloads, 0);
  let page;
  const faults: string[] = [], submissions: string[] = [];
  if (browserCheck) {
    const { chromium } = createRequire(import.meta.url)('playwright');
    const browser = await chromium.launch({ channel: 'chrome', headless: true });
    t.after(() => browser.close());
    page = await browser.newPage({ locale: 'zh-CN', serviceWorkers: 'block', reducedMotion: 'reduce' });
    page.on('pageerror', (e: Error) => faults.push(e.message));
    page.on('request', (r: { method(): string; url(): string }) => {
      if (r.method() === 'POST' && r.url().endsWith(update)) submissions.push(r.url());
    });
    await page.goto(origin() + '/admin#host');
    await page.locator('#loginPw').fill('test-password');
    await page.locator('#loginForm button').click();
    await page.locator('#hostInstall').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#hostInstall').textContent(), '升级到 ' + B);
    assert.equal(await page.locator('#hostUpdateNotes').textContent(), '主机测试');
    await page.evaluate('NotePair.set("en")');
    assert.equal(await page.locator('#hostInstall').textContent(), 'Update to ' + B);
    assert.equal(await page.locator('#hostUpdateNotes').textContent(), 'Test release');
    assert.deepEqual(submissions, []);
  }
  for (failure of ['interrupted', 'tamper', '']) {
    assert.equal((await post(update, { target: B })).status, 202);
    await until(failure ? 'downloadFailed' : 'backupFailed');
    assert.equal((await (await get('/api/version')).json()).version, A);
    assert.equal((await get(manifest)).status, 404);
  }
  rmSync(backups);
  // Chrome 会预先连上 TCP，但未必发送请求。再保留一条只有半截 HTTP 请求头的连接。
  const sockets = [connect(host.port, '127.0.0.1'), connect(host.port, '127.0.0.1')];
  await Promise.all(sockets.map(socket => once(socket, 'connect')));
  for (const socket of sockets) socket.on('error', () => {});
  sockets[1].write('GET /api/auth/status HTTP/1.1\r\nHost: 127.0.0.1');
  t.after(() => sockets.forEach(socket => socket.destroy()));
  // 一台客户端的保存还没有传完，主机应等它写完再备份，同时拒绝新写入。
  const writing = request(origin() + '/api/notes/day-meta', { method: 'POST', headers: { cookie } });
  t.after(() => writing.destroy());
  const saved = once(writing, 'response');
  writing.write('{"date":"' + date + '",');
  if (page) await page.locator('#hostInstall').click();
  else assert.equal((await post(update, { target: B })).status, 202);
  assert.equal((await post(update, { target: B })).status, 409);
  await until('saving');
  assert.ok(sockets.every(socket => !socket.destroyed));
  assert.equal((await save('')).status, 503);
  assert.equal((await get(manifest)).status, 503);
  const states = await Promise.all(Array.from({ length: 10 }, async () => (await (await get(update)).json()).phase));
  assert.ok(states.every(phase => phase === 'saving'));
  writing.end('"weather":"rain","mood":""}');
  const [complete] = await saved;
  complete.resume();
  assert.equal(complete.statusCode, 200);
  // 若只调用 server.close()，预连接会拖住旧进程；主动放掉替身使失败测试也能正常收场。
  let stuck = false;
  const guard = setTimeout(() => {
    stuck = sockets.some(socket => !socket.destroyed);
    sockets.forEach(socket => socket.destroy());
  }, 5_000);
  assert.equal((await until('updated', true)).current, B);
  clearTimeout(guard);
  assert.ok(!stuck && sockets.every(socket => socket.destroyed), '升级不应等待浏览器的半开连接');
  if (page) {
    await page.locator('#loginMsg').filter({ hasText: 'The host is now on ' + B }).waitFor({ state: 'visible' });
    assert.deepEqual(submissions, [origin() + update]);
    assert.deepEqual(faults, []);
  }
  const backup = listBackups(backups, 'release').find(n => n.endsWith(B));
  assert.ok(backup);
  const snapshot = new DatabaseSync(join(backups, backup, 'data', 'doubear.sqlite'), { readOnly: true });
  try { assert.equal(snapshot.prepare('SELECT mood FROM note_day_meta').get()?.mood, ''); }
  finally { snapshot.close(); }
  assert.equal((await (await get('/api/notes/day-meta?date=' + date, cookie)).json()).mood, '');
  assert.equal((await save('good')).status, 200);
  for (const version of [A, B]) {
    const served = await feed.discover(identity, { host: origin(), version });
    assert.deepEqual(served, manifests.get(version));
    const file = join(tmp, 'client-' + version);
    await feed.download(identity, served, 'client', file, { host: origin() });
    assert.equal(existsSync(file), true);
  }
  latest = C;
  await host.check();
  assert.equal((await until('ready')).target, C);
  assert.equal((await post(update, { target: C })).status, 202);
  assert.equal((await until('rolledBack', true)).current, B);
  assert.equal((await get(manifest + '?version=' + C)).status, 404);
  assert.equal((await (await get(manifest)).json()).signed.version, B);
  await host.close();
  failure = 'offline';
  host = await startOfficialHost(options);
  assert.equal((await (await get('/api/version')).json()).version, B);
  assert.equal((await (await get('/api/notes/day-meta?date=' + date, cookie)).json()).mood, 'good');
  assert.deepEqual(await feed.discover(identity, { host: origin() }), manifests.get(B));
  // 模拟掉电留下半写的版本指针。保留手账和旧版本，不从残缺内容里提取运行路径。
  await host.close();
  const home = join(tmp, 'updates', identity.channel + '-' + feed.officialSource(identity).slice(-16));
  writeFileSync(join(home, 'active.json'), '[{"version":');
  host = await startOfficialHost(options);
  await auth();
  assert.equal((await until('rolledBack')).current, A);
  assert.equal((await get(manifest)).status, 404);
  assert.equal((await (await get('/api/notes/day-meta?date=' + date, cookie)).json()).mood, 'good');
});
