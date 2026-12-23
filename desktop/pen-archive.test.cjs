const test = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { mkdir, mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { promisify } = require('node:util');
const { createPen, openPen } = require('./pen.cjs');
const { listen } = require('./cli/transport.cjs');

const options = {
  available: () => true, town: {},
  notes: {
    snapshot: () => ({ user: { id: 'test' }, today: '2026-12-23' }),
    penDay: async () => ({ date: '2026-12-23', notes: [], assets: [] }),
  },
};
const command = 'photo archive';
const status = {
  codexPhotos: true, antigravityPhotos: false,
  codexProgress: { state: 'running', archived: 5, skipped: 2, pending: 1 },
};
const extra = { ...status, token: '模拟内部信息', codexProgress: { ...status.codexProgress, path: '模拟内部信息' } };

// 同时隔离自动发现和显式目标，管道只连测试替身。
async function sandbox(t) {
  const root = await mkdtemp(join(tmpdir(), 'pen-archive-'));
  const env = { ...process.env, APPDATA: root, LOCALAPPDATA: root, DOUBEAR_CHECK_HOME: join(root, 'check') };
  const solo = join(root, 'DouBearSolo', 'desktop'), personal = join(root, 'doubear-desktop');
  const pipes = [];
  t.after(async () => {
    for (const pipe of pipes) pipe.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  for (const dir of [solo, personal]) await mkdir(dir, { recursive: true });
  const cli = async (...args) => JSON.parse((await promisify(execFile)(process.execPath,
    [join(__dirname, 'cli/doubear.cjs'), ...args], { env, cwd: root, windowsHide: true })).stdout);
  return { cli, pipes, solo, personal };
}

function refused(promise, reason) {
  return assert.rejects(promise, e => {
    assert.equal(e.code, 1);
    assert.equal(e.stdout, '');
    assert.match(e.stderr, reason);
    assert.doesNotMatch(e.stderr, /模拟内部信息/);
    return true;
  });
}

test('photo archive 默认只查，明确开关仅改一个来源，自动目标遇多开即停止', async t => {
  const { cli, pipes, solo, personal } = await sandbox(t);
  const calls = [];
  pipes.push(await openPen(solo, { ...options, photoArchive: async ({ signal, ...init }) => {
    calls.push(init);
    return Response.json({ ...extra, ...JSON.parse(init.body ?? '{}') });
  } }));
  const call = (...args) => cli('photo', 'archive', ...args);
  assert.deepEqual(await call(), { ok: true, ...status });
  assert.deepEqual(await call('--antigravity', 'on'), { ok: true, ...status, antigravityPhotos: true });
  pipes.push(await openPen(personal, options));
  await refused(call('--antigravity', 'on'), /多个版本/);
  assert.deepEqual(await call('--target', 'solo', '--antigravity=off'), { ok: true, ...status });
  for (const args of [['--antigravity', 'yes'], ['--antigravity=off', '--antigravity=on'],
    ['--profile', solo], ['--check'], ['--target', 'personal'], ['--target=solo', '--target=solo'],
    ['--file', '不存在'], ['--stdin'], ['--json', '{}'], ['on']])
    await refused(call(...args), /antigravity|只能选一个目标/);
  await refused(cli('status', '--antigravity=on'), /仅用于 photo archive/);
  assert.deepEqual(calls, [{ method: 'GET' }, ...[true, false].map(antigravityPhotos => ({
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ antigravityPhotos }),
  }))]);
});

test('归档动作拒绝越权参数、非单机版、切换账号与失去连接', async () => {
  const input = { command, antigravity: 'on' };
  let calls = 0, connected = true, id = 'test';
  const setup = { ...options, photoArchive: async () => { calls++; return Response.json(status); } };
  const pen = createPen(setup);
  await assert.rejects(createPen(options)(input), /正式单机版/);
  await assert.rejects(pen({ ...input, url: '/' }), /不接受参数/);
  await assert.rejects(pen({ command, antigravity: true }), /on 或 off/);
  await assert.rejects(createPen({ ...setup, available: () => false })(input), /账号或日期/);
  await assert.rejects(createPen({ ...setup, notes: {
    ...options.notes, penDay: async () => { connected = false; },
  } })(input, () => connected), /已断开/);
  await assert.rejects(createPen({ ...setup, notes: {
    snapshot: () => ({ ...options.notes.snapshot(), user: { id } }), penDay: async () => { id = 'other'; },
  } })(input), /账号或日期/);
  assert.equal(calls, 0);
  connected = true;
  await assert.rejects(createPen({ ...options, photoArchive: async () => {
    connected = false;
    return Response.json(status);
  } })({ command }, () => connected), /已断开/);
});

test('归档只返回开关和进度，拒绝无效状态、计数或未确认的变更，不透传主机与管道错误', async t => {
  let reply = extra;
  const pen = createPen({ ...options, photoArchive: async () => Response.json(reply) });
  assert.deepEqual(await pen({ command }), status);
  await assert.rejects(pen({ command, antigravity: 'on' }), /未能确认/);
  for (const bad of [{ state: '模拟内部信息' }, { archived: -1 }, { skipped: 1.1 }, { pending: '3' }]) {
    reply = { ...status, codexProgress: { ...status.codexProgress, ...bad } };
    await assert.rejects(pen({ command }), /未能确认/);
  }
  for (const photoArchive of [async () => { throw Error('模拟内部信息'); },
    async () => Response.json(extra, { status: 403 })])
    await assert.rejects(createPen({ ...options, photoArchive })({ command }), /^Error: 未能确认照片归档状态，请核对单机版连接$/);
  const { cli, pipes, solo } = await sandbox(t);
  pipes.push(await listen(solo, async () => reply));
  const call = () => cli('photo', 'archive');
  reply = extra;
  assert.deepEqual(await call(), { ok: true, ...status });
  reply = { ...extra, antigravityPhotos: 1 };
  await refused(call(), /未能确认/);
  reply = { ok: false, error: '模拟内部信息' };
  await refused(call(), /无法确认/);
});
