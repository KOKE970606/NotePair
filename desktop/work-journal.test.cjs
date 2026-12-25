// 使用临时单机目录、隔离管道和模型替身，不访问已有资料或真实飞书。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const child = require('node:child_process');
const { promisify } = require('node:util');
const { createPen, openPen } = require('./pen.cjs');
const { workReceipt } = require('./cli/doubear.cjs');

const options = {
  town: {}, available: () => true,
  notes: { snapshot: () => ({ user: { id: 'test' }, today: '2026-01-02' }) },
};
const endpoint = '/api/admin/work-journal';
const input = { command: 'work status' };
const start = { command: 'work start', lark: true, confirm: true };
const clear = { command: 'work clear-reports', days: 1, weeks: 1, confirm: true };
const status = { enabled: false, lark: false, state: 'off', pending: 0, notes: 1, boards: 0, open: 0, captions: 0 };
const active = { ...status, enabled: true, lark: true, state: 'running' };
const legacy = { days: 1, weeks: 1 };
const empty = { days: 0, weeks: 0 };

test('对话记手账只传开关、计数和固定错误类别，旧命令和其他参数被拒绝', async () => {
  const receipt = { status: { ...status, extra: '内部' }, legacy: { ...legacy, raw: '内部' }, report: '内部' };
  const pen = createPen({ ...options, workJournal: async () => Response.json(receipt) });
  assert.deepEqual(await pen(input), { status, legacy });
  const retry = { ...active, state: 'retry' };
  for (const issue of ['quota', 'request', 'timeout', 'length', 'format', 'filtered', 'local', 'rejected', 'rate', 'auth']) {
    const response = { legacy, status: { ...retry, issue, raw: '不要转发的内容' } };
    assert.deepEqual(workReceipt(response, input), { status: { ...retry, issue }, legacy });
  }
  for (const larkIssue of ['unavailable', 'retry', 'partial']) {
    const response = { legacy, status: { ...retry, issue: '内部', larkIssue } };
    assert.deepEqual(workReceipt(response, input), { legacy, status: { ...retry, larkIssue } });
  }
  assert.deepEqual(workReceipt({ legacy, status: { ...retry, larkIssue: '内部', issue: ['quota'] } }, input), { status: retry, legacy });
  for (const delta of [{ state: '内部' }, { state: 'idle' }, { pending: -1 }, { notes: null }, { open: 1.5 },
    { boards: '2' }, { captions: -1 }, { lark: true }, { lark: 'false' }])
    assert.throws(() => workReceipt({ legacy, status: { ...status, ...delta } }, input), /不完整/);
  for (const counts of [undefined, { days: 0 }, { ...legacy, days: -1 }, { ...legacy, weeks: '1' }])
    assert.throws(() => workReceipt({ status, legacy: counts }, input), /不完整/);
  await assert.rejects(createPen(options)(input), /单机版/);
  for (const command of ['work day', 'work week']) await assert.rejects(pen({ command }), /不认识/);
  for (const key of ['enabled', 'date', 'lark', 'confirm', 'days']) await assert.rejects(pen({ ...input, [key]: true }), /不接受参数/);
});

test('开始和清理各自确认，限定请求字段，数量变化和回执不明都不重发', async () => {
  const calls = [];
  let receipt = { legacy, status: active };
  const pen = createPen({ ...options, workJournal: async ({ signal, ...init }) => {
    calls.push(init);
    return Response.json(receipt);
  } });
  for (const bad of [{ command: 'work start' }, { ...start, confirm: false }, { ...start, lark: 'on' },
    { ...start, confirm: 1 }, { ...start, days: 1 }, { ...clear, lark: true }, { ...clear, confirm: false },
    { ...clear, days: -1 }, { ...clear, weeks: 1.5 }, { command: clear.command, confirm: true }])
    await assert.rejects(pen(bad), /确认|参数|核对/);
  assert.equal(calls.length, 0);
  assert.deepEqual(await pen(input), receipt);
  assert.deepEqual(await pen(start), receipt);
  receipt = { legacy, status: { ...active, lark: false } };
  assert.deepEqual(await pen({ command: start.command, confirm: true }), receipt);
  receipt = { legacy: empty, status };
  assert.deepEqual(await pen(clear), receipt);
  const bodies = [{ enabled: true, lark: true }, { enabled: true, lark: false }, { clearReports: legacy }];
  assert.deepEqual(calls, [{ method: 'GET' }, ...bodies.map(body => ({
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }))]);
  await assert.rejects(pen(start), /无法确认/);
  receipt = { legacy, status: active };
  await assert.rejects(pen(clear), /无法确认/);
  assert.equal(calls.length, 6);
  for (const [code, reason] of [[409, /旧报告数量已变化/], [403, /无法确认/]]) {
    const bad = createPen({ ...options, workJournal: async () => Response.json({ error: '内部' }, { status: code }) });
    await assert.rejects(bad(clear), e => reason.test(e.message) && !e.message.includes('内部'));
  }
  let connected = true;
  const disconnected = createPen({ ...options, workJournal: async () => { connected = false; return Response.json(receipt); } });
  await assert.rejects(disconnected(start, () => connected), /断开/);
});

test('临时管道模拟飞书授权，CLI 核对两项开关，过滤多余字段并拒绝错误回执', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'work-pipe-'));
  const solo = path.join(root, 'DouBearSolo', 'desktop');
  fs.mkdirSync(solo, { recursive: true });
  const calls = [];
  let response = { legacy: { ...legacy, path: '内部' }, status: { ...active, raw: '内部' }, report: '内部' };
  const pipe = await require('./cli/transport.cjs').listen(solo, async request => {
    calls.push(request);
    return response;
  });
  t.after(() => {
    pipe.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const env = { APPDATA: root, LOCALAPPDATA: root, DOUBEAR_CHECK_HOME: path.join(root, 'check') };
  const cli = async (...args) => JSON.parse((await promisify(child.execFile)(process.execPath,
    [path.join(__dirname, 'cli/doubear.cjs'), ...args], { cwd: root, env, windowsHide: true })).stdout);
  const connect = () => cli('work', 'start', '--lark', '--confirm');
  assert.deepEqual(await connect(), { ok: true, status: active, legacy });
  response = { legacy, status: { ...active, lark: false } };
  await assert.rejects(connect(), /无法确认/);
  response = { ok: false, error: '内部' };
  await assert.rejects(connect(), e => /无法确认/.test(e.stderr) && !e.stderr.includes('内部'));
  for (const args of [['work', 'start', '--confirm', '--target', 'personal'],
    ['work', 'status', '--lark'], ['status', '--confirm'], ['work', 'start', '--confirm', '--profile', root]])
    await assert.rejects(cli(...args), /work/);
  assert.deepEqual(calls, [start, start, start]);
});

test('隔离单机主机和临时管道不继承旧授权，自动补记月历，停用和清理旧报告不伤手账', async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'work-solo-')));
  let host, pipe;
  t.after(async () => {
    pipe?.close();
    await host?.stop();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const home = path.join(root, '.codex'), dir = path.join(home, 'sessions', '2026', '01', '02');
  const solo = path.join(root, 'DouBearSolo', 'desktop'), cwd = path.join(root, '园艺');
  const timestamp = '2026-01-02T04:00:00.000Z';
  const lines = rows => rows.map(r => JSON.stringify(r)).join('\n') + '\n';
  for (const p of [dir, solo, cwd]) fs.mkdirSync(p, { recursive: true });
  fs.writeFileSync(path.join(dir, 'rollout-2026-01-02T04-00-00-' + randomUUID() + '.jsonl'), lines([
    { type: 'session_meta', timestamp, payload: { source: 'vscode', cwd } },
    { type: 'response_item', timestamp, payload: { type: 'message', role: 'user',
      content: [{ type: 'input_text', text: '想给花园加点阴凉\n密码：测试机密' }] } },
    { type: 'response_item', timestamp, payload: { type: 'message', role: 'assistant', phase: 'final_answer',
      content: [{ type: 'output_text', text: '先试一棵树' }] } },
  ]));
  for (const [i, name] of ['antigravity', 'antigravity-cli'].entries()) {
    const log = path.join(root, '.gemini', name, 'brain', randomUUID(), '.system_generated', 'logs');
    fs.mkdirSync(log, { recursive: true });
    fs.writeFileSync(path.join(log, 'transcript.jsonl'), lines([
      { type: 'USER_INPUT', source: 'USER_EXPLICIT', created_at: timestamp, status: 'DONE',
        content: '<USER_REQUEST>看一看' + (i ? '树种' : '树苗') + '</USER_REQUEST>' },
      { type: 'PLANNER_RESPONSE', source: 'MODEL', created_at: timestamp, status: 'DONE',
        content: '已经列出选择', thinking: '测试机密' },
    ]));
  }
  // 子进程只用临时用户目录，启动主机前拦截全部外部请求。模型替身只返回虚构花园素材。
  const mock = async () => {
    const fs = await import('node:fs');
    if ((await import('node:os')).homedir() !== process.env.HOME) throw Error('未隔离');
    globalThis.fetch = async (url, init) => {
      if (String(url).endsWith('/remains_percent')) return Response.json({
        base_resp: { status_code: 0 }, model_remains: [{ model_name: 'general',
          current_interval_used_percent: '1%', current_interval_total_percent: '100%',
          current_weekly_used_percent: '1%', current_weekly_total_percent: '100%' }] });
      const body = JSON.parse(init.body), prompt = body.messages[1].content, groups = JSON.parse(prompt);
      if (!String(url).endsWith('/chat/completions') || init.redirect !== 'error' ||
          /测试机密|work-solo-/.test(prompt) || !Array.isArray(groups)) throw Error('材料不符');
      const seen = ['树种', '树苗', '先试'].filter(s => prompt.includes(s));
      fs.appendFileSync(process.env.HOME + '/seen', seen.join(' '));
      const content = JSON.stringify({ groups: groups.map(({ n, items }) => ({
        n, topics: [{ title: '树荫', text: '想把阴凉留给小径。', refs: [items[0].id], tasks: [], diagram: [] }],
      })) });
      return Response.json({ choices: [{ message: { content } }] });
    };
    fs.writeFileSync(process.env.HOME + '/isolated', 'yes');
  };
  const env = { HOME: root, USERPROFILE: root, CODEX_HOME: home, APPDATA: root, LOCALAPPDATA: root,
    DOUBEAR_CHECK_HOME: path.join(root, 'check'), DOUBEAR_TICK_MS: '100', DOUBEAR_AUTO_BACKUP: '0' };
  const spawn = child.spawn;
  t.mock.method(child, 'spawn', (exe, args, opts) => spawn(exe, [
    '--import', 'data:text/javascript,' + encodeURIComponent('await (' + mock.toString() + ')()'), ...args,
  ], { ...opts, env: { ...opts.env, ...env } }));
  const { startSolo } = require('./public-edition.cjs');
  const launch = installed => startSolo({ runtime: process.execPath, root: path.join(root, 'journal'),
    nativeImage: installed ? {} : undefined, base: path.resolve(__dirname, '..') });
  const get = suffix => host.fetch(host.url + suffix);
  const read = async suffix => {
    const r = await get(suffix);
    assert.equal(r.status, 200);
    return r.json();
  };
  const post = (suffix, data) => host.fetch(host.url + suffix, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  async function ready() {
    for (let i = 0; i < 120; i++) {
      const { status } = await read(endpoint);
      if (status.notes && !status.pending && status.state !== 'running') return status;
      if (status.state === 'retry') assert.fail(JSON.stringify(status));
      await new Promise(done => setTimeout(done, 100));
    }
    assert.fail(JSON.stringify((await read(endpoint)).status));
  }
  host = await launch(false);
  assert.equal((await read('/api/admin/status')).workJournal, undefined);
  assert.equal((await get(endpoint)).status, 404);
  const { user } = await read('/api/notes/status');
  await host.stop();
  const journal = path.join(root, 'journal');
  fs.mkdirSync(path.join(journal, 'config'), { recursive: true });
  fs.writeFileSync(path.join(journal, 'config', 'models.json'), JSON.stringify({ workReports: true, workLark: true }));
  const dbFile = path.join(journal, 'data', 'doubear.sqlite');
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(dbFile);
  try {
    db.exec('CREATE TABLE IF NOT EXISTS work_reports(user_id TEXT,kind TEXT,date TEXT,input_hash TEXT,report_json TEXT,PRIMARY KEY(user_id,kind,date))');
    for (const owner of [user.id, 'other']) for (const kind of ['day', 'week'])
      db.prepare('INSERT INTO work_reports VALUES(?,?,?,?,?)').run(owner, kind, '2026-01-02', 'test', '{"raw":"内部"}');
  } finally { db.close(); }

  host = await launch(true);
  assert.equal(fs.readFileSync(path.join(root, 'isolated'), 'utf8'), 'yes');
  const capabilities = await read('/api/admin/status');
  assert.equal(capabilities.workReports, undefined);
  assert.equal(capabilities.workJournal, true);
  assert.equal((await get('/api/admin/work-reports')).status, 404);
  const before = await read(endpoint);
  assert.equal(before.status.enabled, false);
  assert.equal(before.status.lark, false);
  assert.deepEqual(before.legacy, legacy);
  assert.doesNotMatch(JSON.stringify(before), /内部/);
  assert.equal((await fetch(host.url + endpoint)).status, 404);
  for (const query of ['?date=2026-01-02', '?kind=day', '?kind=raw', '?path=local'])
    assert.equal((await get(endpoint + query)).status, 400);
  for (const data of [{ enabled: 1 }, { enabled: true }, { enabled: true, lark: false, codexPhotos: true },
    { enabled: false, lark: true }, { clearReports: { days: 1 } }, { clearReports: legacy, enabled: true }])
    assert.equal((await post(endpoint, data)).status, 400);
  assert.equal((await post('/api/admin/personal-model', { provider: 'compatible', baseUrl: 'https://api.minimax.cn/v1',
    model: 'MiniMax-M3.1-Flash', apiKey: 'sk-cp-' + 'fixture' })).status, 200);
  assert.equal((await read(endpoint)).status.enabled, false);
  pipe = await openPen(solo, { ...options, workJournal: init => host.fetch(host.url + endpoint, init) });
  const cli = async (...args) => JSON.parse((await promisify(child.execFile)(process.execPath,
    [path.join(__dirname, 'cli/doubear.cjs'), '--target', 'solo', 'work', ...args],
    { cwd: root, env: { ...process.env, ...env }, windowsHide: true })).stdout);
  assert.deepEqual(await cli('status'), { ok: true, status: before.status, legacy });
  for (const args of [['day'], ['week'], ['status', '--date', '2026-01-02'], ['status', '--check'],
    ['status', '--target=solo'], ['start'], ['start', '--lark'], ['start', '--confirm', '--confirm'],
    ['start', '--confirm', '--lark', '--lark'], ['start', '--confirm', '--weeks', '1'],
    ['clear-reports', '--days', '1', '--weeks', '1'], ['clear-reports', '--confirm', '--days', '1'],
    ['clear-reports', '--confirm', '--days', '1', '--weeks', '1.5'],
    ['clear-reports', '--confirm', '--days', '2', '--days', '1', '--weeks', '1']])
    await assert.rejects(cli(...args), /单机版|授权|数量/);
  assert.deepEqual(await cli('status'), { ok: true, status: before.status, legacy });
  const started = await cli('start', '--confirm');
  assert.equal(started.status.enabled, true);
  assert.equal(started.status.lark, false);
  const saved = await ready();
  const seen = fs.readFileSync(path.join(root, 'seen'), 'utf8');
  for (const subject of ['树种', '树苗', '先试']) assert.ok(seen.includes(subject));
  const page = '/api/notes/day?date=2026-01-02';
  const papers = (await read(page)).notes;
  assert.equal(papers.length, saved.notes);
  assert.ok(papers.some(note => note.body.includes('想把阴凉留给小径')));
  assert.equal((await read('/api/admin/settings')).codexPhotos, false);
  await host.stop();
  host = await launch(true);
  assert.equal((await ready()).notes, saved.notes);
  assert.equal((await post(endpoint, { enabled: false, lark: false })).status, 200);
  await assert.rejects(cli('clear-reports', '--days', '2', '--weeks', '1', '--confirm'), /旧报告数量已变化/);
  assert.deepEqual((await cli('status')).legacy, legacy);
  const cleared = await cli('clear-reports', '--days', '1', '--weeks', '1', '--confirm');
  assert.equal(cleared.status.enabled, false);
  assert.deepEqual(cleared.legacy, empty);
  assert.deepEqual((await read(page)).notes.map(n => n.body), papers.map(n => n.body));
  await host.stop();
  const check = new DatabaseSync(dbFile, { readOnly: true });
  try {
    assert.equal(check.prepare('SELECT count(*) AS count FROM work_reports WHERE user_id=?').get('other').count, 2);
  } finally { check.close(); }
});
