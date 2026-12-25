// 真实签名、下载流、缓存、退出协调与助手。网络、注册表、系统进程全部用替身。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const vm = require('node:vm');
const feed = require('./official-feed.cjs');
const { eligible, createOfficialUpdate } = require('./official-update.cjs');
const { helperModules } = require('./local-solo-update.cjs');

const A = '0.7.9', B = '0.7.10';
const host = 'https://server.invalid';
const bytes = (kind, v) => Buffer.from(kind + '/' + v);

function remote(channel = 'acceptance') {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const identity = { channel, publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64') };
  function manifest(version) {
    const files = {};
    for (const [kind, name] of Object.entries(feed.names)) {
      const data = bytes(kind, version);
      files[kind] = { name, size: data.length, sha256: crypto.createHash('sha256').update(data).digest('hex') };
    }
    const signed = { schema: 1, platform: 'win32', arch: 'x64', channel, version, files, notes: { zh: '修改', en: 'Fix' } };
    return { signed, signature: crypto.sign(null, Buffer.from(JSON.stringify(signed)), privateKey).toString('base64') };
  }
  const api = { github: B, current: A, identity, manifest };
  const tag = channel === 'acceptance' ? 'np-check-v' : 'v';
  api.fetch = async (address, options) => {
    assert.equal(options.credentials, 'omit');
    options.signal.throwIfAborted();
    const u = new URL(address);
    const json = Response.json.bind(Response);
    const notFound = () => new Response(null, { status: 404 });
    if (u.origin === host) {
      const version = u.searchParams.get('version') || api.current;
      if (!version || (version === A && api.missingA)) return notFound();
      if (u.pathname === '/api/official-update/manifest') return json(manifest(version));
      if (u.pathname === '/api/official-update/client') return new Response(bytes('client', version));
    }
    if (u.hostname === 'api.github.com') {
      const version = u.pathname.includes('/tags/') ? u.pathname.split(tag).at(-1) : api.github;
      const row = { tag_name: tag + version, draft: false, prerelease: channel === 'acceptance' };
      return json(u.search ? [row] : row);
    }
    if (u.hostname === 'github.com') {
      const version = u.pathname.split('/').at(-2).slice(tag.length);
      const name = path.basename(u.pathname);
      if (name === feed.manifestName) return json(manifest(version));
      const kind = Object.keys(feed.names).find(k => feed.names[k] === name);
      if (kind) return new Response(bytes(kind, version));
    }
    throw Error('不应访问此地址');
  };
  return api;
}

function desktop(t, kind, api = remote()) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'NotePair 官方 '));
  t.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 3 }));
  const { identity } = api;
  const product = kind === 'solo' ? 'DouBearSolo' : 'DouBearClient';
  const root = path.join(base, product);
  const folder = path.join(base, 'Programs', product);
  const exe = path.join(folder, product + '.exe');
  const source = feed.officialSource(identity);
  const dir = path.join(root, 'updates', source);
  const events = [], calls = [];
  const config = { edition: kind, officialUpdate: identity };
  const ctx = { packaged: true, platform: 'win32', arch: 'x64', base, root, exe, config, argv: [] };
  const data = path.join(root, kind === 'solo' ? 'journal' : 'desktop', '虚构记录.txt');
  fs.mkdirSync(path.dirname(data), { recursive: true });
  fs.writeFileSync(data, '记录、照片、贴纸、设置');
  const state = { now: 1000, idle: 300, front: false, available: true, backup: true, pending: 0 };
  const opts = {
    kind, identity, from: A, exe, base, host: kind === 'client' ? host : undefined,
    now: () => state.now, idleSeconds: () => state.idle, inFront: () => state.front, available: () => state.available,
    online: () => !state.offline,
    quit: () => events.push('退出'),
    flush: async () => { events.push('保存'); return { ok: true, pending: state.pending }; },
    backup: async () => { if (kind === 'client') return true; events.push('备份'); return state.backup; },
    fetchImpl: async (url, args) => {
      calls.push(url);
      if (state.offline) throw Error('网络断开');
      return (state.fetch || api.fetch)(url, args);
    },
  };
  const prepare = async request => {
    state.request = request;
    events.push('助手');
    return { alive: () => true, go: () => events.push('放行') };
  };
  const make = (args = [], from = A) => {
    const u = createOfficialUpdate({ ...opts, from }, prepare);
    u.start(args);
    return u;
  };
  const u = make();
  return { u, make, events, calls, api, state, opts, ctx, source, product, dir, folder, data };
}

function helper(f) {
  const { ctx, state, source, product, dir, folder, data, make } = f;
  const { exe, config } = ctx;
  const { kind, token } = state.request;
  const work = path.join(dir, 'swap-' + token);
  fs.mkdirSync(work);
  // 只带走实际助手清单中的模块。换包时原程序目录和开发仓库均不可用。
  const files = helperModules(kind);
  assert.ok(files.includes('node.exe'));
  for (const name of files.filter(name => name !== 'node.exe')) {
    fs.copyFileSync(path.join(__dirname, name), path.join(work, name));
  }
  const { run } = require(path.join(work, 'local-solo-install.cjs'));
  const { officialPackages } = require(path.join(work, 'official-update.cjs'));
  const uninstall = path.join(folder, 'Uninstall ' + product + '.exe');
  const registry = { source, machine: false, running: false, folder, command: '"' + uninstall + '" /currentuser' };
  const app = path.join(folder, 'resources', 'app');
  const put = version => {
    fs.mkdirSync(app, { recursive: true });
    fs.writeFileSync(exe, '桌面');
    fs.writeFileSync(uninstall, '卸载器');
    fs.writeFileSync(path.join(app, 'app-config.json'), JSON.stringify(config));
    fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ version, name: product.toLowerCase(),
      productName: product, main: 'main.cjs' }));
    registry.version = version;
  };
  put(A);
  const commands = [];
  const ops = {
    work, feed: officialPackages(kind), state: () => registry, localAppData: ctx.base,
    alive: () => false,
    wait(predicate, ms) {
      if (ms === 300000) fs.writeFileSync(path.join(work, 'go'), token);
      return predicate();
    },
    async launch(file, args) {
      if (file === exe) {
        commands.push('重开 ' + registry.version);
        if (registry.version === B && state.crash) {
          fs.appendFileSync(data, '；新版记录');
          return { exitCode: 1, signalCode: null };
        }
        if (state.startup) await state.startup();
        state.reopened = make([file, ...args], registry.version);
        return { exitCode: null, signalCode: null };
      }
      assert.deepEqual(args, ['/S', '/currentuser', '--updated']);
      assert.equal(path.dirname(file), work);
      const [target, version] = fs.readFileSync(file, 'utf8').split('/');
      assert.equal(target, kind);
      commands.push('安装 ' + version);
      put(version);
      return { exitCode: 0, signalCode: null };
    },
  };
  return { registry, commands, put, go: () => run(state.request, ops) };
}

test('官方包只允许自己配对的 Windows x64 安装，排除本机版、检核与交叉来源', t => {
  for (const kind of ['solo', 'client']) {
    const { ctx, opts } = desktop(t, kind);
    assert.ok(eligible(ctx));
    const localBuild = { source: 'a'.repeat(64), publicKey: opts.identity.publicKey };
    for (const change of [{ packaged: false }, { platform: 'darwin' }, { arch: 'arm64' },
      { exe: 'DouBear.exe' }, { root: ctx.base }, { config: { ...ctx.config, localBuild } },
      { config: { edition: kind } }, { config: { edition: kind, officialUpdate: { ...opts.identity, channel: 'other' } } },
      ...['--user-data-dir=other', '--town-test', '--solo-check'].map(arg => ({ argv: [arg] }))]) {
      assert.equal(eligible({ ...ctx, ...change }), false);
    }
    assert.throws(() => createOfficialUpdate({ ...opts, host: kind === 'solo' ? host : undefined }));
    assert.equal(require('./local-solo-update.cjs').eligible({ ...ctx, config: { ...ctx.config, localBuild } }), false);
  }
});

test('主进程用安装版实际入口、完整 argv 和版本号接入，账号与正式面板同时就绪才写回执', t => {
  const main = fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8');
  const code = main.slice(main.indexOf('  if ((solo && config.localBuild)'), main.indexOf('  void notesDesktop.start().then('));
  assert.ok(code.includes('channel.eligible') && code.includes('localUpdate.start'));
  for (const kind of ['solo', 'client']) {
    const f = desktop(t, kind);
    const { base, exe, root, config } = f.ctx;
    const token = crypto.randomBytes(16).toString('hex');
    const health = path.join(f.dir, 'healthy-' + token);
    const proc = { execPath: exe, argv: [exe, '--notepair-upgrade=' + token], platform: 'win32', arch: 'x64',
      env: { LOCALAPPDATA: base } };
    let tick, options, loaded = false, verified = false;
    const ctx = vm.createContext({
      process: proc, app: { isPackaged: true, getVersion: () => B }, publicRoot: root,
      client: kind === 'client', solo: kind === 'solo', config: { ...config, serverUrl: host },
      localUpdate: null, pendingOpen: null, confirmingBuild: true, quitting: false, net: { isOnline: () => true },
      createPet() {}, createTray() {}, quitApp: () => assert.fail('误退出'),
      setInterval(fn) { tick = fn; return { unref() {} }; }, clearInterval() {},
      town: { boardLoaded: () => loaded }, notesDesktop: { hasVerifiedUser: () => verified },
      require(name) {
        assert.equal(name, './official-update.cjs');
        return { eligible, createOfficialUpdate(opts) {
          options = opts;
          return createOfficialUpdate({ ...opts, fetchImpl: async () => { throw Error('不联网'); } });
        } };
      },
    });
    vm.runInContext('(() => {\n' + code + '\n})();', ctx);
    assert.equal(options.exe, exe);
    assert.equal(options.host, kind === 'client' ? host : undefined);
    assert.equal(options.from, B);
    assert.equal(options.kind, kind);
    for ([loaded, verified] of [[false, false], [true, false], [false, true]]) {
      tick();
      assert.equal(fs.existsSync(health), false);
    }
    loaded = verified = true;
    tick();
    assert.equal(fs.readFileSync(health, 'utf8'), B);
    assert.equal(ctx.confirmingBuild, false);
  }
});

test('静默升级不会代为提交输入框、涂鸦板编辑纸或关闭弹层，普通退出仍会交稿', () => {
  const boot = fs.readFileSync(path.join(__dirname, 'town-boot.js'), 'utf8');
  const code = boot.match(/api\.onFlushRequest\([\s\S]*?\n\}\);/)[0];
  let check, ready, busy = false, dialog = false, commits = 0;
  const activeElement = { matches: () => false };
  const ctx = vm.createContext({
    api: { onFlushRequest(fn) { check = fn; }, flushReady(_, ok) { ready = ok; } },
    document: { activeElement, hasFocus: () => true, querySelector: () => dialog },
    gesture: null, clipBoard: { busy: () => false }, pendingImages: new Set(), composingPhotoInputs: new Set(), formalEditors: new Map(),
    sketchEditors: new Map([['s', { isBusy: () => busy, flush: () => true }]]),
    commitAllTorn() { commits++; },
  });
  vm.runInContext(code, ctx);
  for (const row of [[true, false, false], [false, true, false], [false, false, true]]) {
    [dialog, busy, activeElement.isContentEditable] = row;
    check('t', undefined, true);
    assert.equal(ready, false);
    assert.equal(commits, 0);
  }
  check('t', undefined, false);
  assert.equal(ready, true);
  activeElement.isContentEditable = false;
  ctx.clipBoard.busy = () => true;
  check('t', undefined, true);
  assert.equal(ready, false);
  ctx.clipBoard.busy = () => false;
  check('t', undefined, true);
  assert.equal(ready, true);
  assert.equal(commits, 2);
});

test('单机关闭后中止在途请求，重开保持关闭，恢复后断网延迟重试', async t => {
  const { u, calls, events, make, state } = desktop(t, 'solo', remote('stable'));
  let aborted = 0;
  state.fetch = (_url, { signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => { aborted++; reject(Error('关闭')); });
  });
  const checking = u.check();
  u.setEnabled(false);
  await checking;
  assert.equal(aborted, 2);
  const reopened = make();
  assert.equal(reopened.enabled(), false);
  await reopened.check();
  assert.deepEqual(calls.map(url => new URL(url).hostname), ['api.github.com', 'cnb.cool']);
  reopened.setEnabled(true);
  state.fetch = null;
  state.offline = true;
  await reopened.check();
  state.offline = false;
  await reopened.check();
  assert.deepEqual(calls.slice(2), calls.slice(0, 2));
  assert.deepEqual(events, []);
  state.now += 120000;
  await reopened.check();
  assert.deepEqual(events, ['退出']);
  assert.ok(calls.every(url => !url.includes('np-check') && !url.startsWith(host)));
});

test('单机正在编辑和前台阅读时只下载；待同步、备份失败时不放行，停服后安装 B 并回执', async t => {
  const f = desktop(t, 'solo');
  const { u, calls, events, state } = f;
  state.available = false;
  await u.check();
  assert.equal(calls.filter(url => url.endsWith(feed.names.solo)).length, 2);
  state.available = true;
  state.now += 120000; // 已过刚启动的两分钟，改按日常阅读门槛判断。
  state.idle = 179;
  await u.check();
  state.idle = 899;
  state.front = true;
  await u.check();
  assert.deepEqual(events, []);
  state.idle = 900;
  for (const change of [{ pending: 1 }, { pending: 0, backup: false }]) {
    Object.assign(state, change);
    await u.check();
    assert.ok(u.requested());
    assert.equal(await u.beforeShutdown(), false);
    assert.ok(!events.includes('放行'));
    u.reset();
    state.now += 120000;
  }
  state.backup = true;
  events.length = 0;
  await u.check();
  assert.ok(await u.beforeShutdown());
  assert.throws(() => u.afterStop(false));
  u.afterStop(true);
  assert.deepEqual(events, ['退出', '保存', '助手', '备份', '保存', '放行']);
  assert.equal(calls.filter(url => url.endsWith('.exe')).length, 2);
  const h = helper(f);
  assert.equal(await h.go(), 'updated');
  assert.deepEqual(h.commands, ['安装 ' + B, '重开 ' + B]);
  await state.reopened.check();
  assert.equal(state.reopened.requested(), false);
  assert.equal(fs.readFileSync(f.data, 'utf8'), '记录、照片、贴纸、设置');
});

test('隔离单机真实服务从写入到备份、停服和重开，保留手账、图片、涂鸦板与模型设置', async t => {
  const { startSolo } = require('./public-edition.cjs');
  const { createNotesDesktop } = require('./notes-local.cjs');
  const f = desktop(t, 'solo');
  const root = path.join(f.ctx.root, 'journal');
  const assetId = crypto.randomUUID();
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex').toString('base64');
  let service, notes;
  async function open() {
    service = await startSolo({ runtime: process.execPath, base: path.resolve(__dirname, '..'), root });
    notes = createNotesDesktop({ root: path.join(f.ctx.root, 'desktop'), serverUrl: service.url,
      storeKey: 'doubear-solo', fetchImpl: service.fetch });
    assert.ok(await notes.start());
    assert.ok(notes.hasVerifiedUser());
  }
  try {
    await open();
    const gateway = { provider: 'compatible', baseUrl: 'https://example.invalid/v1', model: 'sample', apiKey: 'test-only' };
    const configured = await service.fetch(service.url + '/api/admin/personal-model', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(gateway),
    });
    assert.equal(configured.status, 200);
    const note = await notes.add({ body: '升级前' });
    const sketch = require('./pen-sketch.cjs').buildSketch({ title: '本机画板', shapes: [{ id: 't', text: '样例' }], edges: [] },
      { room: 960 }).body;
    const board = await notes.add({ body: sketch, color: '#ffffff', width: 680, height: 320 });
    assert.ok((await notes.uploadImage({ assetId, mime: 'image/png', name: '样例.png', data: png })).ok);
    notes.edit(note.noteId, '备份前最后一笔');
    assert.equal(notes.readyForUpgrade(), false);
    assert.ok(await notes._internals.settle());
    await notes.flush();
    assert.ok(notes.readyForUpgrade());
    Object.assign(f.opts, { available: () => notes.readyForUpgrade(), backup: v => service.backupForUpgrade(v),
      flush: () => notes.flush() });
    const u = f.make();
    await u.check();
    assert.ok(u.requested());
    assert.ok(await u.beforeShutdown());
    assert.ok((await notes.shutdown({ requireSynced: true })).ok);
    u.afterStop(await service.stop());
    const backups = path.join(root, 'backups');
    const saved = fs.readdirSync(backups).find(name => name.endsWith('_发布前-' + B));
    assert.ok(saved);
    const { DatabaseSync } = require('node:sqlite');
    const copy = new DatabaseSync(path.join(backups, saved, 'data', 'doubear.sqlite'), { readOnly: true });
    try {
      const row = copy.prepare('SELECT body FROM notes WHERE note_id=?');
      assert.equal(row.get(note.noteId).body, '备份前最后一笔');
      assert.equal(row.get(board.noteId).body, sketch);
    } finally { copy.close(); }
    f.state.startup = open;
    assert.equal(await helper(f).go(), 'updated');
    assert.equal(notes.getNote(note.noteId).body, '备份前最后一笔');
    assert.equal(notes.getNote(board.noteId).body, sketch);
    assert.equal(await notes.readAssetDataUrl(assetId), 'data:image/png;base64,' + png);
    const settings = await (await service.fetch(service.url + '/api/admin/settings')).json();
    assert.equal(settings.gateway.hasKey, true);
    assert.equal(settings.gateway.baseUrl, gateway.baseUrl);
  } finally {
    await notes?.shutdown();
    await service?.stop();
  }
});

test('两台客户端只跟随主机就绪版，一台编辑另一台离线，主机回退后不装已下载的新版', async t => {
  const api = remote();
  const editing = desktop(t, 'client', api), offline = desktop(t, 'client', api);
  const both = [editing, offline];
  offline.state.offline = true;
  for (const f of both) {
    await f.u.check();
    assert.equal(f.u.requested(), false);
    assert.equal(f.calls.length, 1);
  }
  editing.state.idle = 1;
  api.current = B;
  editing.state.now += 30000;
  await editing.u.check();
  assert.equal(editing.calls.filter(v => v.includes('/client?')).length, 2);
  assert.equal(editing.u.requested(), false);
  api.current = A;
  editing.state.idle = 180;
  await editing.u.check();
  assert.equal(editing.u.requested(), false);
  api.current = B;
  offline.state.offline = false;
  for (const f of both) {
    f.state.now += 120000;
    await f.u.check();
    assert.ok(f.u.requested());
    assert.ok(await f.u.beforeShutdown());
    f.u.afterStop(true);
    assert.deepEqual(f.events, ['退出', '保存', '助手', '保存', '放行']);
    const h = helper(f);
    assert.equal(await h.go(), 'updated');
    assert.deepEqual(h.commands, ['安装 ' + B, '重开 ' + B]);
    await f.state.reopened.check();
    assert.equal(f.state.reopened.requested(), false);
    assert.equal(fs.readFileSync(f.data, 'utf8'), '记录、照片、贴纸、设置');
    assert.ok(f.calls.every(v => v.startsWith(host + '/api/official-update/')));
    assert.equal(f.calls.filter(v => v.includes('/client?')).length, 2);
  }
});

test('配套客户端只在主机无旧包时从 GitHub 补 A，B 必须取自主机', async t => {
  const f = desktop(t, 'client');
  Object.assign(f.api, { current: B, missingA: true });
  await f.u.check();
  assert.ok(f.u.requested());
  const external = f.calls.filter(v => !v.startsWith(host));
  assert.ok(external.length === 3 && external.every(v => v.includes('np-check-v' + A)));
  assert.ok(f.calls.includes(host + '/api/official-update/client?version=' + B));
});

test('稳定版客户端只在主机明确缺旧包时到 CNB 补原版本，断网或验签失败不绕过主机', async t => {
  for (const missing of ['缺包', '断网', '错签']) {
    const f = desktop(t, 'client', remote('stable'));
    const base = 'https://cnb.cool/BearDouDou/NotePair/-/releases/download/v' + A + '/';
    Object.assign(f.api, { current: B, missingA: true });
    f.state.fetch = async (address, options) => {
      if (address.startsWith(host)) {
        if (address.endsWith('/manifest?version=' + A)) {
          if (missing === '断网') throw Error('断网');
          if (missing === '错签') return Response.json(remote('stable').manifest(A));
        }
        return f.api.fetch(address, options);
      }
      if (address === base + feed.manifestName) return Response.json(f.api.manifest(A));
      if (address === base + feed.names.client) return new Response(bytes('client', A));
      throw Error('GitHub 不可用');
    };
    await f.u.check();
    const external = f.calls.filter(address => !address.startsWith(host));
    if (missing === '缺包') {
      assert.ok(f.u.requested());
      assert.deepEqual(external, ['https://api.github.com/repos/BearDouDou/NotePair/releases/tags/v' + A,
        base + feed.manifestName, base + feed.names.client]);
      assert.ok(f.calls.includes(host + '/api/official-update/client?version=' + B));
    } else {
      assert.ok(!f.u.requested());
      assert.deepEqual(external, []);
    }
  }
});

test('下载被截断、缓存被替换、目录为链接、签名失效均不退出；复验能自行修复坏包', async t => {
  const f = desktop(t, 'solo');
  f.state.fetch = async (url, options) => url.endsWith(feed.names.solo)
    ? new Response('截断') : f.api.fetch(url, options);
  await f.u.check();
  assert.ok(!f.u.requested());
  f.state.fetch = null;
  f.state.now += 120000;
  f.state.idle = 0;
  await f.u.check();
  f.state.idle = 300;
  for (const file of [path.join(f.dir, B, feed.names.solo), path.join(f.dir, A, feed.manifestName)]) {
    fs.writeFileSync(file, '被替换');
    await f.u.check();
    assert.ok(!f.u.requested());
    f.state.now += 120000;
    f.state.idle = 0;
    await f.u.check();
    f.state.idle = 300;
  }
  await f.u.check();
  assert.ok(f.u.requested());
  const link = desktop(t, 'solo');
  const other = path.join(link.ctx.base, '不可写入此处');
  fs.mkdirSync(other);
  fs.symlinkSync(other, path.join(link.dir, A), 'junction');
  await link.u.check();
  assert.ok(!link.u.requested());
  assert.deepEqual(fs.readdirSync(other), []);
});

test('单机分开记录已核验的清单、实际换源成功的程序和回退包，不含跳转凭据', async t => {
  const f = desktop(t, 'solo', remote('stable'));
  f.state.fetch = async (url, options) => {
    const file = '/download/v' + B + '/' + feed.names.solo;
    if (url === 'https://github.com/BearDouDou/NotePair/releases' + file) return new Response('坏包');
    if (url === 'https://cnb.cool/BearDouDou/NotePair/-/releases' + file) {
      return Response.redirect('https://asset.cnb.cool/file?token=do-not-log');
    }
    if (url.startsWith('https://asset.cnb.cool/')) return new Response(bytes('solo', B));
    return f.api.fetch(url, options);
  };
  await f.u.check();
  assert.ok(f.u.requested());
  for (const [name, source, version] of [['manifest', 'github', B], ['solo', 'cnb', B],
    ['rollback-manifest', 'github', A], ['rollback-solo', 'github', A]]) {
    const record = JSON.parse(fs.readFileSync(path.join(f.dir, 'source-' + name + '.json'), 'utf8'));
    assert.deepEqual(record, { source, version, kind: name.replace('rollback-', ''), at: new Date(record.at).toISOString() });
  }
});

test('失败下载不产生来源回执，回执路径不可写不影响更新，也不能借回执绕过验签', async t => {
  const f = desktop(t, 'solo', remote('stable'));
  const file = path.join(f.dir, 'source-solo.json');
  f.state.fetch = (url, options) => url.endsWith('/v' + B + '/' + feed.names.solo)
    ? new Response('截断') : f.api.fetch(url, options);
  await f.u.check();
  assert.ok(!f.u.requested() && !fs.existsSync(file));
  const other = path.join(f.ctx.base, '诊断目录外');
  fs.mkdirSync(other);
  fs.symlinkSync(other, file, 'junction');
  f.state.now += 120000;
  f.state.fetch = null;
  await f.u.check();
  assert.ok(f.u.requested());
  assert.ok(fs.lstatSync(file).isSymbolicLink());
  assert.deepEqual(fs.readdirSync(other), []);
});

test('助手核对当前安装与渠道，启动失败退回 A，不覆盖新增记录，也不循环重装', async t => {
  for (const kind of ['solo', 'client']) {
    const f = desktop(t, kind);
    f.api.current = B;
    await f.u.check();
    assert.ok(f.u.requested());
    assert.ok(await f.u.beforeShutdown());
    f.u.afterStop(true);
    const h = helper(f);
    for (const source of [null, 'a'.repeat(64), f.source.replace('acceptance', 'stable')]) {
      h.registry.source = source;
      await assert.rejects(h.go());
    }
    h.registry.source = f.source;
    f.ctx.config.localBuild = {};
    h.put(A);
    await assert.rejects(h.go());
    delete f.ctx.config.localBuild;
    h.put(A);
    f.state.crash = true;
    assert.equal(await h.go(), 'restored');
    assert.deepEqual(h.commands, ['安装 ' + B, '重开 ' + B, '安装 ' + A, '重开 ' + A]);
    assert.equal(fs.readFileSync(f.data, 'utf8'), '记录、照片、贴纸、设置；新版记录');
    await f.state.reopened.check();
    assert.ok(!f.state.reopened.requested());
  }
});

test('就绪满五秒查新，离线恢复绕过退避，标签只在换版后短暂显示', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const { calls, state, u, make } = desktop(t, 'solo');
  state.idle = 0;
  state.offline = true;
  t.mock.timers.tick(4999);
  assert.equal(calls.length, 0);
  t.mock.timers.tick(1);
  assert.equal(calls.length, 1);
  await u.check();
  assert.equal(u.status().phase, 'idle');
  t.mock.timers.tick(10000);
  assert.equal(calls.length, 1);
  state.offline = false;
  t.mock.timers.tick(15000);
  assert.ok(calls.length > 1);
  await u.check();
  assert.deepEqual(u.status(), { phase: 'ready', version: B, detail: { stage: 'waiting', reason: 'idle' } });
  const reopened = make(['--notepair-upgrade=' + 'e'.repeat(32)], B);
  assert.deepEqual(reopened.status(), { phase: 'updated', version: B });
  t.mock.timers.tick(4000);
  assert.equal(reopened.status().phase, 'idle');
  assert.equal(make([], B).status().phase, 'idle');
});

for (const kind of ['solo', 'client']) {
  test('官方包空闲门槛和自用版一致，回来操作或关闭开关会中止换版 ' + kind, async t => {
    for (const [elapsed, front, threshold] of [[119999, true, 10], [120000, false, 180], [120000, true, 900]]) {
      const { api, u, state, events } = desktop(t, kind);
      api.current = B;
      state.now += elapsed;
      state.front = front;
      state.idle = threshold - 1;
      await u.check();
      assert.deepEqual(u.status(), { phase: 'ready', version: B, detail: { stage: 'waiting', reason: 'idle' } });
      assert.equal(u.requested(), false);
      state.idle++;
      await u.check();
      assert.ok(u.requested());
      assert.equal(u.status().phase, 'installing');
      state.idle = 0;
      assert.equal(await u.beforeShutdown(), false);
      u.reset();
      assert.equal(u.status().phase, 'ready');
      if (kind === 'solo') {
        u.setEnabled(false);
        assert.equal(u.status().phase, 'idle');
        assert.equal(await u.install(), false);
        assert.equal(await u.installOnQuit(), false);
      }
      assert.deepEqual(events, ['退出']);
    }
  });
  test('一点即请求安装，连点只交接一次，保存失败后仍可主动重试 ' + kind, async t => {
    const { api, u, state, events } = desktop(t, kind);
    api.current = B;
    state.idle = 0;
    assert.equal(await u.install(), false);
    await u.check();
    state.available = false;
    assert.equal(await u.install(), false);
    assert.equal(u.status().phase, 'ready');
    state.available = true;
    const first = u.install();
    assert.equal(await u.install(), false);
    assert.equal(await first, true);
    assert.deepEqual(events, ['退出']);
    state.pending = 1;
    assert.equal(await u.beforeShutdown(), false);
    u.reset();
    assert.equal(u.status().phase, 'ready');
    state.pending = 0;
    assert.equal(await u.install(), true);
    assert.equal(await u.beforeShutdown(), true);
    assert.equal(u.stayClosed(), false);
    u.afterStop(true);
    assert.equal(events.filter(s => s === '放行').length, 1);
    assert.equal(events.includes('备份'), kind === 'solo');
  });
  test('已就绪时主动退出原地换包，不重复请求退出，也不主动重开 ' + kind, async t => {
    const f = desktop(t, kind);
    f.api.current = B;
    f.state.idle = 0;
    assert.equal(await f.u.installOnQuit(), false);
    await f.u.check();
    assert.equal(await f.u.installOnQuit(), true);
    assert.equal(f.u.stayClosed(), true);
    assert.equal(f.u.requested(), true);
    assert.equal(f.events.length, 0);
    assert.ok(await f.u.beforeShutdown());
    f.u.afterStop(true);
    assert.equal(f.state.request.stayClosed, true);
    const h = helper(f);
    assert.equal(await h.go(), 'installed');
    assert.deepEqual(h.commands, ['安装 ' + B]);
    assert.equal(fs.readFileSync(f.data, 'utf8'), '记录、照片、贴纸、设置');
  });
}

test('两个包裹同步，只有当前有熊与当前面板的主框架能点开安装', async t => {
  const main = fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8');
  const part = (a, b) => main.slice(main.indexOf(a), main.indexOf(b, main.indexOf(a)));
  const bridge = part('function fromPet(event)', 'function setPetExpanded(')
    + part('function parcelUpdater()', "ipcMain.on('pet:quit'");
  for (const kind of ['solo', 'client']) {
    const { api, state, opts, make, ctx, events } = desktop(t, kind);
    state.idle = 0;
    api.current = B;
    const handles = {};
    function window(name) {
      const seen = [];
      const sender = { mainFrame: {}, send: (topic, status) => {
        assert.equal(topic, name + ':update');
        seen.push(status);
      } };
      return { seen, webContents: sender, isDestroyed: () => false, event: { sender, senderFrame: sender.mainFrame } };
    }
    const pet = window('pet'), town = window('town');
    const context = vm.createContext({ config: ctx.config, petWin: pet, town: { getBoard: () => town },
      ipcMain: { handle(name, fn) { handles[name] = fn; } }, quitting: false, updater: null });
    vm.runInContext(bridge, context);
    opts.onStatus = context.sendUpdateStatus;
    const u = context.localUpdate = make();
    await u.check();
    assert.equal(handles['pet:update-status'](pet.event).phase, 'ready');
    assert.equal(handles['town:update-status'](town.event).phase, 'ready');
    for (const [name, source, wrong] of [['pet', pet, town], ['town', town, pet]]) {
      for (const bad of [wrong.event, { ...source.event, senderFrame: {} }]) {
        assert.equal(handles[name + ':update-status'](bad), null);
        assert.equal(handles[name + ':update-install'](bad), false);
      }
    }
    const click = kind === 'solo' ? handles['pet:update-install'](pet.event) : handles['town:update-install'](town.event);
    assert.equal(await click, true);
    assert.deepEqual(events, ['退出']);
    assert.deepEqual(pet.seen, town.seen);
    assert.deepEqual(pet.seen.map(x => x.phase).filter((v,i,all) => v !== all[i-1]), ['downloading','ready','installing']);
    context.quitting = true;
    assert.equal(handles['town:update-install'](town.event), false);
  }
});

test('真实退出协调只为用户退出换版。备份或同步失败则普通保存，保存失败保留原窗口', async t => {
  const main = fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8');
  const flow = main.slice(main.indexOf('async function shutdownAll()'), main.indexOf("app.on('before-quit'"));
  for (const route of ['用户', '换主机', '未同步', '备份失败', '草稿未落盘', '停服失败', '点击失败']) {
    const { u, state, ctx, events } = desktop(t, 'solo');
    state.idle = 0;
    await u.check();
    const click = route === '点击失败';
    if (click) assert.ok(await u.install());
    state.backup = !['备份失败', '草稿未落盘', '点击失败'].includes(route);
    if (route === '未同步') state.pending = 1;
    let ordinary = 0, relaunch = 0;
    const c = vm.createContext({
      client:false, localUpdate: u, config:ctx.config, userExit:!click && route !== '换主机', restartRequested:route === '换主机',
      pen:null, pendingOpen:null, town:{ flush:async () => ({ ok:++ordinary > 0 && route !== '草稿未落盘' }), shutdown() {} },
      notesDesktop:{ shutdown: async () => ({ ok:true }) }, personal:{ stop: async () => route !== '停服失败' },
      desktopTray:null, keyCount:null, updater:null, settingsWindow:null, fxLayer:null, petDrag:null, petFling:null,
      app:{ relaunch() { relaunch++; } }, clearPetRestoreTimers() {}, quitSettled:false, console:{ error(_label, message) { assert.equal(route, '停服失败', message); } },
    });
    const result = await vm.runInContext(flow + '\nshutdownAll()', c);
    assert.equal(result, !['草稿未落盘', '点击失败'].includes(route), route);
    assert.equal(c.quitSettled, result, route);
    assert.equal(ordinary, ['换主机', '备份失败', '草稿未落盘', '未同步'].includes(route) ? 1 : 0, route);
    assert.equal(events.includes('放行'), route === '用户', route);
    assert.equal(relaunch, route === '换主机' ? 1 : 0, route);
  }
});

test('稳定单机每十分钟查新，配套客户端仍每三十秒查自己的主机', async t => {
  for (const [kind, delay] of [['solo', 600000], ['client', 30000]]) {
    const f = desktop(t, kind, remote('stable'));
    f.api.github = A;
    f.state.idle = 0;
    await f.u.check();
    const initial = f.calls.length;
    assert.ok(initial > 0);
    f.state.now += delay - 1;
    f.api.github = f.api.current = B;
    await f.u.check();
    assert.equal(f.calls.length, initial);
    f.state.now++;
    await f.u.check();
    assert.deepEqual(f.u.status(), { phase:'ready', version:B, detail: { stage: 'waiting', reason: 'idle' } });
    assert.ok(f.calls.every(url => url.startsWith(host) === (kind === 'client')));
  }
});

test('右键检查只查一次，关闭自动更新仍可主动看清单，不缓存、不安装、不改变设置', async t => {
  const f = desktop(t, 'solo', remote('stable'));
  f.u.setEnabled(false);
  await Promise.all([f.u.manualCheck(), f.u.manualCheck()]);
  assert.deepEqual(f.u.inspection(), { at: f.state.now, version: B, reason: undefined,
    started: true, busy: false, enabled: false });
  assert.equal(f.u.status().phase, 'idle');
  assert.equal(f.calls.length, 3);
  assert.ok(f.calls.every(url => url.endsWith('.json') || url.endsWith('/latest')));
  assert.deepEqual(fs.readdirSync(f.dir), ['automatic']);
  f.state.offline = true;
  await f.u.manualCheck();
  assert.equal(f.u.inspection().reason, 'network');
  assert.equal(f.make().enabled(), false);
  assert.deepEqual(f.events, []);
});

test('检查时间只随真实检查变化，主机未升级时不越过主机，请求重试也不抢先装', async t => {
  const f = desktop(t, 'client', remote('stable'));
  f.state.idle = 0;
  await f.u.manualCheck();
  assert.equal(f.u.inspection().version, undefined);
  const at = f.u.inspection().at;
  f.state.now += 15000;
  f.api.current = B;
  await f.u.check();
  assert.equal(f.u.inspection().at, at);
  await f.u.manualCheck();
  assert.equal(f.u.inspection().at, f.state.now);
  assert.equal(f.u.inspection().version, B);
  assert.equal(f.u.status().phase, 'ready');
  assert.ok(f.calls.every(url => url.startsWith(host)));
  assert.deepEqual(f.events, []);
});

test('两处包裹能区分坏包、断线、保存、同步、备份和交接，失败留在旧版', async t => {
  const f = desktop(t, 'solo', remote('stable'));
  const reports = [];
  f.opts.onStatus = s => reports.push(s);
  f.opts.waitReason = () => 'sync';
  f.state.available = false;
  const u = f.make();
  f.state.fetch = (url, options) => url.endsWith(feed.names.solo)
    ? new Response('bad file') : f.api.fetch(url, options);
  await u.manualCheck();
  assert.deepEqual(u.status(), { phase: 'retry', version: B, detail: { stage: 'retry', reason: 'verify' } });
  assert.equal(await u.install(), false);
  f.state.offline = true;
  await u.manualCheck();
  assert.equal(u.inspection().reason, 'network');
  assert.equal(u.status().detail.reason, 'network');
  f.state.fetch = null;
  f.state.offline = false;
  await u.manualCheck();
  assert.equal(u.status().detail.reason, 'sync');
  f.state.available = true;
  f.state.idle = 0;
  await u.check();
  assert.equal(u.status().detail.reason, 'idle');
  assert.equal(await u.install(), true);
  f.state.pending = 1;
  assert.equal(await u.beforeShutdown(), false);
  u.reset();
  assert.equal(u.status().detail.reason, 'sync');
  assert.ok(!f.events.includes('备份'));
  f.state.pending = 0;
  assert.equal(await u.install(), true);
  assert.equal(await u.beforeShutdown(), true);
  assert.deepEqual(reports.slice(-4).map(s => s.detail.stage), ['verifying', 'saving', 'backup', 'installing']);
  assert.equal(fs.readFileSync(f.data, 'utf8'), '记录、照片、贴纸、设置');
});

test('退出撞上正在查新时有等待上限，撤销迟到的结果，不留下安装请求', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const f = desktop(t, 'solo');
  f.state.idle = 0;
  await f.u.check();
  f.state.fetch = (url, opts) => new Promise((_, reject) => {
    opts.signal.addEventListener('abort', () => reject(Error('已撤销')), { once:true });
  });
  const refresh = f.u.checkNow();
  const closing = f.u.installOnQuit();
  t.mock.timers.tick(4000);
  await refresh;
  assert.equal(await closing, false);
  assert.equal(f.u.requested(), false);
  assert.deepEqual(f.events, []);
});
