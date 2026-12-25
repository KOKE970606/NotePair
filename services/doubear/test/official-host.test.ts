import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { copyFileSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync,
  statSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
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
import type { HostStatus } from '../src/official-host.ts';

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

for (const channel of ['acceptance', 'stable']) test(
  '官方主机：管理员一次确认，真实进程验签备份切版，失败回退，客户端只跟健康版 ' + channel, windows, async t => {
  const tmp = mkdtempSync(join(tmpdir(), 'np-主机-'));
  const root = join(tmp, 'journal'), base = join(tmp, 'DouBear-Host');
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const identity = { channel, publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64') };
  const dual = channel === 'stable';
  const [A, B, C] = dual ? ['0.7.1', '0.7.2', '0.7.3'] : ['0.0.71', '0.0.72', '0.0.73'];
  const broken = dual ? '0.7.4' : C;
  const home = join(tmp, 'updates', channel + '-' + feed.officialSource(identity).slice(-16));
  function checkSource(item: string, source: string, version: string) {
    const record = JSON.parse(readFileSync(join(home, 'source-' + item + '.json'), 'utf8'));
    assert.deepEqual(record, { source, version, kind: item.replace('rollback-', ''), at: new Date(record.at).toISOString() });
  }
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
  let latest = A, failure = '', downloads = 0, routes = 'cnb';
  const probe = Promise.withResolvers<void>(), switched = Promise.withResolvers<void>();
  const pauses = new Map<string, ReturnType<typeof Promise.withResolvers<void>>>();
  const cnb = 'https://cnb.cool/BearDouDou/NotePair/-/releases/';
  const simulated = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (failure === 'offline') throw Error('离线');
    const domestic = url.startsWith(cnb);
    if (dual && (domestic ? routes === 'github' : routes === 'cnb')) throw Error('单源不可达');
    if (!dual) assert.equal(domestic, false);
    const tag = dual ? 'v' : 'np-check-v';
    if (/^https:\/\/api\.github\.com\//.test(url)) {
      const version = url.includes('/tags/') ? url.split('/tags/' + tag).pop() : dual && routes === 'skew' ? A : latest;
      const row = { tag_name: tag + version, draft: false, prerelease: !dual };
      return Response.json(dual || url.includes('/tags/') ? row : [row]);
    }
    const version = url === cnb + 'latest/download/' + feed.manifestName ? latest : url.split('/download/' + tag)[1].split('/')[0];
    if (url.endsWith(feed.manifestName)) {
      if (failure === 'missing' || (failure === 'noRollback' && version === A)) return new Response(null, { status: 404 });
      if (failure === 'withdrawn') return Response.json(manifests.get(A));
      if (failure === 'changed') {
        const { signed } = structuredClone(manifests.get(version)) as { signed: { notes: { zh: string } } };
        signed.notes.zh = '同版另一个构建';
        return Response.json({ signed, signature: sign(null, Buffer.from(JSON.stringify(signed)), privateKey).toString('base64') });
      }
      return Response.json(manifests.get(version));
    }
    downloads++;
    if (failure === 'interrupted') throw Error('下载中断');
    if (failure === 'tamper') return new Response('下载被篡改');
    if (failure === 'slow') {
      if (domestic) await wait(30_000, undefined, { signal: init?.signal ?? undefined });
      if (new Headers(init?.headers).has('range')) {
        await probe.promise;
        return new Response(Readable.toWeb(createReadStream(join(tmp, version + '.zip'),
          { end: 512 * 1024 - 1 })) as ReadableStream);
      }
      await switched.promise;
      throw Error('切源后中断');
    }
    if (url.endsWith(feed.names.client)) {
      const bytes = client(version), pause = pauses.get(version);
      if (!pause) return new Response(bytes);
      return new Response(new ReadableStream({
        async start(controller) {
          await wait(550);
          controller.enqueue(bytes.subarray(0, 8));
          await pause.promise;
          controller.enqueue(bytes.subarray(8));
          controller.close();
        },
      }));
    }
    assert.ok(url.endsWith(feed.names.host));
    return new Response(Readable.toWeb(createReadStream(join(tmp, version + '.zip'))) as ReadableStream);
  };
  let crashes = 0;
  const options = { root, base, host: '127.0.0.1' as const, port: 0, fetchImpl: simulated,
    onUnexpectedExit() { crashes++; } };
  let host: Awaited<ReturnType<typeof startOfficialHost>> | undefined;
  let releaseConnections = () => {};
  let closePreview = async () => {};
  t.after(async () => {
    releaseConnections();
    probe.resolve();
    switched.resolve();
    for (const pause of pauses.values()) pause.resolve();
    // 即使断言提前失败，先放开浏览器和测试连接，再停服并等待 Windows 释放临时程序目录。
    try { await closePreview(); }
    finally {
      await host?.close();
      await rm(tmp, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 });
    }
  });
  const server = join(base, 'services', 'doubear');
  mkdirSync(join(base, 'desktop'), { recursive: true });
  copyFileSync(process.execPath, join(base, 'node.exe'));
  copyFileSync(shared, join(base, 'desktop', 'official-feed.cjs'));
  writeFileSync(join(base, 'desktop', 'app-config.json'), JSON.stringify({ edition: 'host', officialUpdate: identity }));
  for (const part of ['src', 'prompts', 'package.json', 'web']) copyTree(join(service, part), join(server, part));
  if (browserCheck && !dual) copyTree(resolve(service, '../../assets/looseleaf'), join(base, 'assets', 'looseleaf'));
  await release(B);
  if (dual) await release(C);
  const entry = join(server, 'src', 'server.ts');
  writeFileSync(entry, 'process.exit(1);');
  await release(broken);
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
  async function until(phase: string, reauth = false, match = (_: HostStatus) => true) {
    const deadline = Date.now() + 35_000;
    let last;
    while (Date.now() < deadline) {
      const r = await get(update).catch(() => null);
      if (r?.status === 401 && reauth) await auth();
      if (r?.ok) {
        last = await r.json();
        if (last.phase === phase && match(last)) return last;
      }
      await wait(100);
    }
    assert.fail(phase + ' 未到达，最后状态 ' + JSON.stringify(last));
  }
  await auth('setup');
  await until('current');
  if (dual) {
    checkSource('manifest', 'cnb', A);
    routes = 'github';
    await host.check();
    checkSource('manifest', 'github', A);
    routes = 'skew';
  }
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
  if (dual) {
    // 国内先有新包。确认前版本撤回、同版换签或断网时，都必须留在原主机。
    checkSource('manifest', 'cnb', B);
    routes = 'cnb';
    for (failure of ['withdrawn', 'changed', 'missing', 'offline']) {
      assert.equal((await post(update, { target: B })).status, 202);
      assert.equal((await until('downloadFailed')).current, A);
      assert.equal(downloads, 0);
    }
    // 国内源一直未给出首字节。实际探路和切源都能在旧主机本机管理接口看到，测速字节不能算进主机包。
    routes = 'skew';
    failure = 'slow';
    assert.equal((await post(update, { target: B })).status, 202);
    const first = await until('downloading', false, s => s.transfer?.stage === 'probing');
    assert.equal(first.transfer.kind, 'host');
    assert.equal(first.transfer.source, 'cnb');
    assert.equal(first.transfer.total, statSync(join(tmp, B + '.zip')).size);
    assert.equal(first.transfer.bytes, 0);
    probe.resolve();
    const next = await until('downloading', false, s => s.transfer?.stage === 'switched');
    assert.equal(next.transfer.source, 'github');
    assert.equal(next.transfer.bytes, 0);
    assert.equal(next.transfer.switched, true);
    failure = 'tamper';
    switched.resolve();
    assert.equal((await until('downloadFailed')).transfer, undefined);
    assert.equal((await get(manifest)).status, 404);
    routes = 'cnb';
    failure = 'noRollback';
    assert.equal((await post(update, { target: B })).status, 202);
    assert.equal((await until('downloadFailed')).current, A);
    assert.equal((await get(manifest)).status, 404);
    // 来源记录写不进去也能继续验证并升级，不能修改占位目录。
    mkdirSync(join(home, 'source-rollback-client.json'));
  }
  let page;
  const faults: string[] = [], submissions: string[] = [];
  if (browserCheck && !dual) {
    const { chromium } = createRequire(import.meta.url)('playwright');
    const browser = await chromium.launch({ channel: 'chrome', headless: true });
    closePreview = () => browser.close();
    const context = await browser.newContext({ locale: 'zh-CN', serviceWorkers: 'block', reducedMotion: 'reduce' });
    page = await context.newPage();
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
    // 独立窄屏页面只替换轮询的返回值，核对旧启动器、试线路、重下和校验都不触发安装。
    const preview = await context.newPage();
    await preview.setViewportSize({ width: 375, height: 700 });
    const sample: HostStatus = { phase: 'downloading', current: A, target: B };
    let posts = 0;
    await preview.route('**/api/admin/host-update', (route: {
      request(): { method(): string }; fulfill(body: { json: HostStatus }): Promise<void>;
    }) => {
      if (route.request().method() !== 'GET') posts++;
      return route.fulfill({ json: sample });
    });
    await preview.goto(origin() + '/admin#host');
    const message = preview.locator('#hostUpdateMsg');
    const info = preview.locator('#hostTransferInfo');
    await message.filter({ hasText: '正在下载并核对主机和客户端' }).waitFor();
    assert.equal(await preview.locator('#hostTransfer').isVisible(), false);
    sample.transfer = { version: B, kind: 'host', rollback: false, switched: false,
      source: 'cnb', stage: 'probing', bytes: 25e6, total: 100e6 };
    await message.filter({ hasText: '正在试另一条线路' }).waitFor();
    assert.match(await info.textContent(), /25% .*腾讯 CNB/);
    await preview.evaluate('NotePair.set("en")');
    assert.match(await message.textContent(), /Trying another source/);
    sample.transfer = { ...sample.transfer, source: 'github', stage: 'switched', bytes: 0, switched: true };
    await message.filter({ hasText: 'Switched sources' }).waitFor();
    assert.match(await info.textContent(), /^0% .*GitHub/);
    sample.transfer = { ...sample.transfer, stage: 'verifying', bytes: 100e6 };
    await message.filter({ hasText: 'Verifying the host package' }).waitFor();
    assert.match(await info.textContent(), /^100% .*GitHub/);
    assert.equal(await preview.locator('#hostUpdate').evaluate((el: HTMLElement) => el.scrollWidth <= el.clientWidth), true);
    assert.equal(posts, 0);
    await preview.close();
  }
  for (failure of ['interrupted', 'tamper', '']) {
    assert.equal((await post(update, { target: B })).status, 202);
    await until(failure ? 'downloadFailed' : 'backupFailed');
    assert.equal((await (await get('/api/version')).json()).version, A);
    assert.equal((await get(manifest)).status, 404);
  }
  if (dual) {
    assert.deepEqual(readdirSync(join(home, 'source-rollback-client.json')), []);
    rmSync(join(home, 'source-rollback-client.json'), { recursive: true });
  }
  rmSync(backups);
  // Chrome 会预先连上 TCP，但未必发送请求。再保留一条只有半截 HTTP 请求头的连接。
  const sockets = [connect(host.port, '127.0.0.1'), connect(host.port, '127.0.0.1')];
  await Promise.all(sockets.map(socket => once(socket, 'connect')));
  for (const socket of sockets) socket.on('error', () => {});
  sockets[1].write('GET /api/auth/status HTTP/1.1\r\nHost: 127.0.0.1');
  // 一台客户端的保存还没有传完，主机应等它写完再备份，同时拒绝新写入。
  const writing = request(origin() + '/api/notes/day-meta', { method: 'POST', headers: { cookie } });
  const saved = once(writing, 'response');
  releaseConnections = () => {
    sockets.forEach(socket => socket.destroy());
    void saved.catch(() => {});
    writing.destroy();
  };
  writing.write('{"date":"' + date + '",');
  for (const version of [B, A]) pauses.set(version, Promise.withResolvers<void>());
  if (page) await page.locator('#hostInstall').click();
  else assert.equal((await post(update, { target: B })).status, 202);
  assert.equal((await post(update, { target: B })).status, 409);
  for (const [version, pause] of pauses) {
    const { transfer } = await until('downloading', false, s => s.transfer?.version === version &&
      s.transfer.kind === 'client' && s.transfer.bytes === 8);
    assert.equal(transfer.source, dual ? 'cnb' : 'github');
    assert.equal(transfer.total, client(version).length);
    assert.equal(transfer.rollback, version === A);
    assert.ok(transfer.speed > 0 && transfer.eta > 0);
    if (page) {
      const text = page.locator('#hostUpdateMsg');
      const info = page.locator('#hostTransferInfo');
      await text.filter({ hasText: version === A ? 'client recovery package' : 'client installer' }).waitFor();
      await info.filter({ hasText: '8 B /' }).waitFor();
      assert.equal(await page.locator('#hostInstall').isVisible(), false);
      assert.equal(await page.locator('#hostProgress').evaluate((p: HTMLProgressElement) => p.value), 8);
      assert.match(await info.textContent(), /% · 8 B .*GitHub .*B\/s .*About .* s left/);
      await page.evaluate('NotePair.set("zh-CN")');
      assert.match(await text.textContent(), version === A ? /客户端恢复包/ : /配套客户端/);
      assert.match(await info.textContent(), /约剩 .* 秒/);
      await page.evaluate('NotePair.set("en")');
    }
    pause.resolve();
  }
  pauses.clear();
  assert.equal((await until('saving')).transfer, undefined);
  if (page) {
    await page.locator('#hostUpdateMsg').filter({ hasText: 'Waiting for saves' }).waitFor();
    assert.equal(await page.locator('#hostTransfer').isVisible(), false);
  }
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
  let working = B;
  if (dual) {
    for (const item of ['manifest', 'host', 'client']) checkSource(item, 'cnb', B);
    for (const item of ['rollback-manifest', 'rollback-client']) checkSource(item, 'cnb', A);
    latest = A;
    await host.check();
    assert.equal((await post(update, { target: A })).status, 409);
    assert.equal((await (await get(manifest)).json()).signed.version, B);
    // 旧客户端缓存损坏。国内源中断时只用 GitHub 补取原版，再换到新主机。
    const [prior] = JSON.parse(readFileSync(join(home, 'active.json'), 'utf8'));
    writeFileSync(join(home, prior.folder, 'client.exe'), '损坏的旧缓存');
    assert.equal((await get('/api/official-update/client?version=' + B)).status, 404);
    routes = 'github';
    latest = C;
    await host.check();
    assert.equal((await until('ready')).target, C);
    assert.equal((await post(update, { target: C })).status, 202);
    assert.equal((await until('updated', true)).current, C);
    for (const item of ['manifest', 'host', 'client']) checkSource(item, 'github', C);
    checkSource('rollback-client', 'github', B);
    assert.deepEqual(Buffer.from(await (await get('/api/official-update/client?version=' + B)).arrayBuffer()), client(B));
    working = C;
  }
  latest = broken;
  await host.check();
  assert.equal((await until('ready')).target, broken);
  assert.equal((await post(update, { target: broken })).status, 202);
  assert.equal((await until('rolledBack', true)).current, working);
  assert.equal((await get(manifest + '?version=' + broken)).status, 404);
  assert.equal((await (await get(manifest)).json()).signed.version, working);
  await host.close();
  failure = 'offline';
  host = await startOfficialHost(options);
  assert.equal((await (await get('/api/version')).json()).version, working);
  assert.equal((await (await get('/api/notes/day-meta?date=' + date, cookie)).json()).mood, 'good');
  assert.deepEqual(await feed.discover(identity, { host: origin() }), manifests.get(working));
  // 模拟掉电留下半写的版本指针。保留手账和旧版本，不从残缺内容里提取运行路径。
  await host.close();
  writeFileSync(join(home, 'active.json'), '[{"version":');
  host = await startOfficialHost(options);
  await auth();
  assert.equal((await until('rolledBack')).current, A);
  assert.equal((await get(manifest)).status, 404);
  assert.equal((await (await get('/api/notes/day-meta?date=' + date, cookie)).json()).mood, 'good');
  assert.equal(crashes, 0, '受控的换版、回退和关闭不能被认作服务崩溃');
});
