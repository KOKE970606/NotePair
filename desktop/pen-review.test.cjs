// 全程使用临时管道和主机替身，既不发现真实资料，也不请求模型。
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { mkdir, mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { promisify } = require('node:util');
const { createPen } = require('./pen.cjs');
const { listen } = require('./cli/transport.cjs');
const { createNotesDesktop } = require('./notes-local.cjs');

const input = { command: 'review status' };
const options = { notes: { getVerifiedUserId: () => 'test' }, available: () => true, town: {} };
const today = '2028-03-01', nextAt = '2028-03-01T07:01:05.000Z';
const counts = { ready: 23, empty: 2, running: 1, waiting: 1, stopped: 1, queued: 2 };
const days = [
  { date: '2028-02-29', status: 'failed', attempts: 2, nextAt },
  { date: '2028-02-28', status: 'stopped', attempts: 5 },
  { date: '2028-02-27', status: 'ready' },
  { date: '2028-02-26', status: 'empty' },
  { date: '2028-02-25', status: 'running' },
  { date: '2028-02-24', status: 'queued' },
  { date: '2028-02-23', status: 'ready' },
];
const expected = { today, configured: true, days, counts };
const secret = '模拟内部信息';
const user = { user: secret, days: [{ date: today, status: 'ready' },
  ...days.map(({ nextAt, ...row }) => ({ ...row, retryAt: nextAt, body: secret, nextAt: secret }))] };
const review = { configured: true, users: [user], counts: { ...counts, extra: secret }, lastFailure: secret };
const raw = { today, review, kb: secret, backup: secret };

test('每日整理进度只保留六个历史计数和此前七天，拒绝越权参数、错误账号和断线', async () => {
  const requests = [];
  let owner = 'test', connected = true;
  const pen = createPen({ ...options, notes: { getVerifiedUserId: () => owner },
    reviewStatus: async (...args) => { requests.push(args); return Response.json(raw); } });
  await assert.rejects(createPen(options)(input), /定制单机版/);
  await assert.rejects(pen({ command: 'review start' }), /不认识/);
  for (const key of ['method', 'url', 'path', 'body', 'user', 'date', 'confirm'])
    await assert.rejects(pen({ ...input, [key]: 'x' }), /不接受参数/);
  await assert.rejects(pen(input, () => false), /不可用/);
  owner = null;
  await assert.rejects(pen(input), /不可用/);
  owner = 'test';
  assert.deepEqual(await pen(input), expected);
  assert.deepEqual(requests, [[]]);
  for (const change of [() => { owner = 'other'; }, () => { connected = false; }]) {
    const switched = createPen({ ...options, notes: { getVerifiedUserId: () => owner },
      reviewStatus: async () => { change(); return Response.json(raw); } });
    await assert.rejects(switched(input, () => connected), /不可用/);
  }
});

test('多账号、旧主机、坏日期、越界计数与原文错误均不透传，也不伪造零进度', async () => {
  const withDay = day => ({ users: [{ ...user, days: [day] }] });
  const bad = [null, { ...raw, today: secret }];
  for (const delta of [
    { users: [] }, { users: [user, user] }, { users: [null] }, { configured: 'true' }, { counts: undefined },
    ...[-1, 1.2, '2', null, Number.MAX_SAFE_INTEGER + 1].map(ready => ({ counts: { ...counts, ready } })),
    ...[{ date: '2028-02-30' }, { date: '2028-02-22' }, { date: '2028-03-02' }, { date: secret },
      { status: secret }, { attempts: -1 }, { attempts: '2' }, { retryAt: secret }, { retryAt: nextAt + secret }]
      .map(delta => withDay({ ...user.days[1], ...delta })),
    { users: [{ days: [days[2], days[2]] }] },
  ]) bad.push({ ...raw, review: { ...review, ...delta } });
  for (const reviewStatus of [...bad.map(data => async () => Response.json(data)),
    async () => { throw Error(secret); }, async () => new Response(secret), async () => Response.json(raw, { status: 403 })]) {
    await assert.rejects(createPen({ ...options, reviewStatus })(input),
      e => /无法确认每日整理进度/.test(e.message) && !e.message.includes(secret));
  }
});

test('跨日查询只核对已验证账号，不加载新一天或触发写入', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pen-review-day-'));
  const calls = [];
  let date = '2028-02-29';
  const notes = createNotesDesktop({ root, serverUrl: 'https://example.invalid', now: () => new Date(date + 'T02:00:00Z'),
    fetchImpl: async (url, init) => {
      const path = new URL(url).pathname;
      calls.push([path, init.method]);
      if (path === '/api/notes/status') return Response.json({ user: { id: 'test', name: secret }, today: date });
      if (path === '/api/notes/day') return Response.json({ date, notes: [] });
      return Response.json({ dates: [] });
    } });
  t.after(async () => { await notes.shutdown(); await rm(root, { recursive: true, force: true, maxRetries: 3 }); });
  const pen = createPen({ ...options, notes, reviewStatus: async () => Response.json(raw) });
  await assert.rejects(pen(input), /不可用/);
  assert.ok(await notes.start());
  await notes.flush();
  calls.length = 0;
  date = today;
  assert.deepEqual(await pen(input), expected);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, []);
  await notes.shutdown();
  await assert.rejects(pen(input), /不可用/);
});

test('真实 CLI 只选单机管道，多开须明确目标，二次过滤多余字段和错误原文', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pen-review-pipe-'));
  const env = { APPDATA: root, LOCALAPPDATA: root, DOUBEAR_CHECK_HOME: join(root, 'check') };
  const solo = join(root, 'DouBearSolo', 'desktop'), other = join(root, 'doubear-desktop');
  const pipes = [], calls = [];
  t.after(async () => {
    for (const pipe of pipes) pipe.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  for (const dir of [solo, other]) await mkdir(dir, { recursive: true });
  const cli = async (...args) => JSON.parse((await promisify(execFile)(process.execPath,
    [join(__dirname, 'cli/doubear.cjs'), 'review', 'status', ...args], { env, cwd: root, windowsHide: true })).stdout);
  const reject = (args, reason) => assert.rejects(cli(...args),
    e => e.code === 1 && !e.stdout && reason.test(e.stderr) && !e.stderr.includes(secret));
  pipes.push(await listen(other, async () => { calls.push('其他版本'); return expected; }));
  await reject([], /定制单机版/);
  const pen = createPen({ ...options, reviewStatus: async () => Response.json(raw) });
  let reply;
  pipes.push(await listen(solo, async request => { calls.push(request); return reply ?? pen(request); }));
  await reject([], /多个版本/);
  const target = ['--target', 'solo'];
  assert.deepEqual(await cli(...target), { ok: true, ...expected });
  pipes[0].close();
  reply = { ...expected, user: secret, counts: review.counts, days: days.map(d => ({ ...d, body: secret })) };
  assert.deepEqual(await cli(), { ok: true, ...expected });
  for (const args of [['--target=personal'], ['--target=client'], ['--check'], ['--profile', solo], [...target, ...target],
    ['--date', today], ['--file', '不存在'], ['--stdin'], ['--json', '{}'], ['--confirm'], ['retry']])
    await reject(args, /review status/);
  reply = { ...expected, days: [{ ...days[0], nextAt: secret }] };
  await reject([], /无法确认/);
  reply = { ok: false, error: secret };
  await reject([], /无法确认/);
  assert.deepEqual(calls, [input, input, input, input]);
});
