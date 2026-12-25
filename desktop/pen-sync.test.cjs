// 只用临时会话、虚构路径和主机替身。所有 CLI 调用都指向隔离目录。
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { mkdir, mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { promisify } = require('node:util');
const vm = require('node:vm');
const { createPen } = require('./pen.cjs');
const { listen } = require('./cli/transport.cjs');
const { SYNC_ERRORS } = require('./cli/doubear.cjs');

const folder = 'G:\\My Drive\\手账交换';
const options = { notes: { getVerifiedUserId: () => 'test', readyForUpgrade: () => true }, available: () => true, town: {} };
const status = { command: 'sync status' };
const enable = { command: 'sync enable', folder, confirm: true };
const now = { command: 'sync now' };
const disable = { command: 'sync disable', confirm: true };
const off = { enabled: false, state: 'off', lastRun: null, published: 0, received: 0, conflicts: 0, skipped: 0,
  pending: 0, invalid: 0, issue: null, reasons: {}, publishedTotal: 0, receivedTotal: 0, conflictTotal: 0, desktopPending: false };
const active = { ...off, enabled: true, state: 'running' };
const done = { ...active, state: 'idle', lastRun: '2026-12-25T00:05:14.000Z', published: 4, received: 3, conflicts: 1,
  publishedTotal: 7, receivedTotal: 6, conflictTotal: 1, skipped: 2, pending: 1, invalid: 1, issue: 'incomplete',
  reasons: { privacy: 2, conflict: 1, malformed: 1, missing: 1 } };
const extra = { path: folder, text: '测试机密', user: '内部' };

test('文件夹同步仅由正式个人单机版授权，官方、开发、检核及临时参数均不给能力', async () => {
  const source = readFileSync(join(__dirname, 'main.cjs'), 'utf8');
  const gates = source.slice(source.indexOf('const archiveEnabled'), source.indexOf('// 退出时装好的新版'));
  const gate = ({ argv = [], env = {}, platform = 'win32', config = {}, ...rest } = {}) => vm.runInNewContext(
    gates + '\n!!folderSyncEnabled', { app: { isPackaged: true }, solo: true, soloCheck: false, config,
      process: { platform, argv, env }, ...rest });
  assert.equal(gate(), true);
  assert.equal(gate({ config: { localBuild: {} } }), true);
  for (const entry of [
    { app: { isPackaged: false } }, { config: { officialUpdate: {} } }, { solo: false }, { soloCheck: true },
    { platform: 'linux' }, { env: { DOUBEAR_CHECK: '1' } }, { env: { DOUBEAR_VERIFY_LOCAL_SOLO: '1' } },
    { env: { DOUBEAR_TEST_USER_DATA: 'mock' } }, { argv: ['--User-Data-Dir=mock'] }, { argv: ['--user-data-dir', 'mock'] },
    { argv: ['--solo-check'] }, { argv: ['--town-test'] }, { argv: ['--first-day-check'] },
  ]) assert.equal(gate(entry), false);
  // 截在生成主机进程之前。父环境变量不授予这个能力，同名小写变量也不能穿透。
  const code = readFileSync(join(__dirname, 'public-edition.cjs'), 'utf8');
  const start = code.slice(code.indexOf('function startSolo('), code.indexOf('const child = spawn('));
  for (const [args, allowed] of [[{}, false], [{ nativeImage: {} }, false], [{ folderSync: true }, false],
    [{ folderSync: '1', nativeImage: {} }, false], [{ folderSync: true, nativeImage: {} }, true]]) {
    const env = await vm.runInNewContext(start + '\nresolve(env); }); }\nstartSolo(args)', {
      args, process: { env: { DOUBEAR_FOLDER_SYNC: '1', doubear_folder_sync: '1' } },
    });
    assert.equal(env.DOUBEAR_FOLDER_SYNC, allowed ? '1' : undefined);
    assert.equal(env.doubear_folder_sync, undefined);
  }
});

test('同步只接受固定动作和明确确认，保护登录身份，拒绝相对路径、根目录和网络路径', async () => {
  const requests = [];
  let owner = 'first', connected = true, change = () => {};
  const pen = createPen({ ...options, notes: { ...options.notes, getVerifiedUserId: () => owner },
    folderSync: async ({ signal, ...init }) => {
      requests.push(init);
      change();
      const action = init.body && JSON.parse(init.body).action;
      return Response.json({ ...(action === 'disable' ? off : action ? active : done), ...extra });
    } });
  await assert.rejects(createPen(options)(status), /定制单机版/);
  for (const bad of [{ ...enable, confirm: false }, { ...disable, confirm: 1 }, { command: 'sync disable' },
    { ...now, confirm: true }, { ...status, folder }, { ...status, method: 'POST' }, { ...status, user: 'second' },
    { ...enable, url: 'https://invalid.test' }, { command: 'sync upload' }]) await assert.rejects(pen(bad));
  for (const path of [undefined, '', '.', '..', 'G:', 'G:local', 'G:/', '/tmp/data', 'G:\\\\cache', '\\\\server\\drive',
    '\\\\?\\G:\\Drive', 'G:/foo/../dir', 'G:/foo/data:alt', 'G:/foo/.', 'G:\\root\\dir '])
    await assert.rejects(pen({ ...enable, folder: path }));
  await assert.rejects(pen(enable, () => false), /不可用/);
  owner = null;
  await assert.rejects(pen(enable), /不可用/);
  assert.deepEqual(requests, []);
  owner = 'first';
  assert.deepEqual(await pen(status), done);
  assert.deepEqual(await pen(enable), active);
  assert.deepEqual(await pen(now), active);
  assert.deepEqual(await pen(disable), off);
  const bodies = [{ action: 'enable', folder, confirm: true }, { action: 'now' }, { action: 'disable', confirm: true }];
  assert.deepEqual(requests, [{ method: 'GET' }, ...bodies.map(body => ({
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }))]);
  for (change of [() => { owner = 'second'; }, () => { connected = false; }])
    await assert.rejects(pen(enable, () => connected), /不可用/);
  assert.equal(requests.length, 6);
});

test('桌面未就绪时只读查询立即提示，主动同步允许原有送稿队列先完成', async () => {
  let busy = true;
  const pen = createPen({ ...options, notes: { ...options.notes, readyForUpgrade: () => !busy },
    folderSync: async () => Response.json(active) });
  assert.equal((await pen(status)).desktopPending, true);
  const run = pen(now);
  busy = false;
  assert.equal((await run).desktopPending, false);
});

test('两端不转发异常原文、内部字段或伪造状态，启停开关必须吻合', async () => {
  const focused = createPen({ ...options, folderSync: async () => Response.json({
    ...done, details: { path: 1, credential: 1, fileName: folder, other: 1 },
  }) });
  assert.deepEqual((await focused(status)).details, { path: 1, credential: 1 });
  for (const code of [400, 404, 409, 503, 500]) {
    const pen = createPen({ ...options, folderSync: async () => Response.json(extra, { status: code }) });
    await assert.rejects(pen(enable), e => e.message === (SYNC_ERRORS[code] || SYNC_ERRORS.unknown));
  }
  const hidden = e => e.message === SYNC_ERRORS.unknown;
  for (const delta of [{ state: 'off' }, { lastRun: folder }, { state: '内部' }, { enabled: 1 }, { reasons: null },
    { reasons: { privacy: '秘密' } }, { details: { image: folder } }, { details: null }, { details: [] },
    { issue: '内部' }, { received: 1.2 }, { pending: -1 }, { skipped: '2' }, { conflicts: null },
    { published: Number.MAX_SAFE_INTEGER + 1 }, { invalid: false }, { receivedTotal: 0 }, { conflictTotal: 9 }])
    await assert.rejects(createPen({ ...options, folderSync: async () => Response.json({ ...done, ...delta }) })(status), hidden);
  for (const folderSync of [async () => { throw Error(folder); }, async () => new Response(folder)])
    await assert.rejects(createPen({ ...options, folderSync })(enable), hidden);
  const pen = createPen({ ...options, folderSync: async () => Response.json(off) });
  await assert.rejects(pen(enable), hidden);
  await assert.rejects(pen(now), hidden);
  await assert.rejects(createPen({ ...options, folderSync: async () => Response.json(active) })(disable), hidden);
});

test('真实 CLI 固定单机管道，启停均须明确确认，禁止重复参数和其他入口误传目录', async t => {
  const root = await mkdtemp(join(tmpdir(), 'np-sync-'));
  const env = { APPDATA: root, LOCALAPPDATA: root, DOUBEAR_CHECK_HOME: join(root, 'check') };
  const solo = join(root, 'DouBearSolo', 'desktop');
  await mkdir(solo, { recursive: true });
  const calls = [];
  let reply = { ...done, ...extra, reasons: { ...done.reasons, extra: folder } };
  const pipe = await listen(solo, async input => { calls.push(input); return reply; });
  t.after(async () => { pipe.close(); await rm(root, { recursive: true, force: true, maxRetries: 3 }); });
  const cli = async (...args) => JSON.parse((await promisify(execFile)(process.execPath,
    [join(__dirname, 'cli/doubear.cjs'), ...args], { env, cwd: root, windowsHide: true })).stdout);
  const reject = (args, reason) => assert.rejects(cli(...args), e =>
    e.code === 1 && !e.stdout && reason.test(e.stderr) && !/内部|测试机密|手账交换/.test(e.stderr));
  const target = ['--target', 'solo', 'sync'];
  for (const args of [['sync', 'status'], ['sync', 'status', '--target', 'personal'], ['sync', 'status', '--profile', solo],
    ['sync', 'status', '--check'], ['sync', 'now', '--target=client'], [...target, 'enable', '--folder', folder],
    [...target, 'enable', '--confirm'], [...target, 'status', '--target=solo'], [...target, 'status', '--file', folder],
    [...target, 'enable', '--folder', folder, '--folder', folder, '--confirm'], [...target, 'now', '--confirm'],
    [...target, 'disable'], [...target, 'disable', '--confirm', '--confirm'], ['work', 'start', '--confirm', '--folder', folder],
    ['jot', '--folder', folder]]) await reject(args, /sync|--folder|--confirm/);
  assert.deepEqual(calls, []);
  assert.deepEqual(await cli(...target, 'status'), { ok: true, ...done });
  reply = active;
  assert.deepEqual(await cli(...target, 'enable', '--folder', folder, '--confirm'), { ok: true, ...active });
  assert.deepEqual(await cli(...target, 'now'), { ok: true, ...active });
  reply = off;
  assert.deepEqual(await cli(...target, 'disable', '--confirm'), { ok: true, ...off });
  reply = { ok: false, error: '内部' };
  await reject([...target, 'status'], /无法确认/);
  reply = { ok: false, error: SYNC_ERRORS[400] };
  await reject([...target, 'enable', '--folder', folder, '--confirm'], /专用/);
  reply = { ...done, lastRun: folder };
  await reject([...target, 'status'], /无法确认/);
  assert.deepEqual(calls, [status, enable, now, disable, status, enable, status]);
});
