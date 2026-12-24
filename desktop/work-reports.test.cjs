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
const endpoint = '/api/admin/work-reports';

test('每日成果只读回执过滤字段，拒绝不完整结果、非正式单机版和多余参数', async () => {
  const status = { enabled: false, state: 'off', pending: 0, days: 1, weeks: 0 };
  const receipt = { status: { ...status, extra: '内部' }, report: { kind: 'day', date: '2026-01-02',
    end: '2026-01-02', updatedAt: '2026-01-02T03:00:00Z', summary: '进展', extra: '内部',
    projects: [{ name: '项目', story: '讨论', result: '', next: '', turns: '内部' }],
    sources: { codex: 1, antigravity: 0, git: 0, path: '内部' } } };
  const input = { command: 'work day' };
  const pen = createPen({ ...options, workReports: async () => Response.json(receipt) });
  assert.deepEqual(await pen({ command: 'work status' }), { status });
  const retry = { ...status, enabled: true, state: 'retry' };
  for (const issue of ['quota', 'request', 'timeout', 'length', 'format', 'filtered', 'local']) {
    const response = { status: { ...retry, issue, raw: '不要转发的内容' } };
    const probe = createPen({ ...options, workReports: async () => Response.json(response) });
    assert.deepEqual(await probe({ command: 'work status' }), { status: { ...retry, issue } });
  }
  assert.deepEqual(workReceipt({ status: { ...retry, issue: '服务器回传的内容' } }, 'work status'), { status: retry });
  assert.doesNotMatch(JSON.stringify(await pen(input)), /内部/);
  assert.throws(() => workReceipt(receipt, 'work week'), /不完整/);
  await assert.rejects(createPen(options)(input), /单机版/);
  await assert.rejects(pen({ ...input, enabled: true }), /不接受参数/);
  await assert.rejects(pen({ ...input, date: '非日期' }), /日期/);
});

test('每日成果经过真实单机主机和 CLI，独立授权，跨年周报重启续跑，停用后回顾还在', async t => {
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
  // 仅子进程使用临时用户目录，并在主机启动前替换全部外部请求。重启前后各生成一份回顾。
  const mock = async () => {
    const fs = await import('node:fs');
    if ((await import('node:os')).homedir() !== process.env.HOME) throw Error('未隔离');
    globalThis.fetch = async (url, init) => {
      if (String(url).endsWith('/remains_percent')) return Response.json({
        base_resp: { status_code: 0 }, model_remains: [{ model_name: 'general',
          current_interval_used_percent: '1%', current_interval_total_percent: '100%',
          current_weekly_used_percent: '1%', current_weekly_total_percent: '100%' }] });
      const body = JSON.parse(init.body), prompt = body.messages[1].content, groups = JSON.parse(prompt);
      const week = groups[0].days.length > 0;
      if (!String(url).endsWith('/chat/completions') || init.redirect !== 'error' ||
          /测试机密|work-solo-/.test(prompt) || (week ? /树种|树苗|先试/.test(prompt)
            : !['树种', '树苗', '先试'].every(s => prompt.includes(s)))) throw Error('材料不符');
      const content = JSON.stringify({ summary: week ? '从选址走到选树。' : '想把阴凉留给小径。',
        projects: groups.map(({ n }) => ({ n, story: '你想给花园添一处树荫。', result: '', next: '再看看光照。' })) });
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
  async function waitFor(kind) {
    for (let i = 0; i < 80; i++) {
      const r = await read(endpoint + '?kind=' + kind);
      if (r.report) return r.report;
      if (r.status.state === 'retry') assert.fail(JSON.stringify(r.status));
      await new Promise(done => setTimeout(done, 100));
    }
    assert.fail(JSON.stringify((await read(endpoint)).status));
  }
  host = await launch(false);
  assert.equal((await read('/api/admin/status')).workReports, undefined);
  assert.equal((await get(endpoint)).status, 404);
  await host.stop();
  host = await launch(true);
  assert.equal(fs.readFileSync(path.join(root, 'isolated'), 'utf8'), 'yes');
  assert.equal((await read('/api/admin/status')).workReports, true);
  assert.equal((await read(endpoint)).status.enabled, false);
  assert.notEqual((await fetch(host.url + endpoint)).status, 200);
  for (const query of ['?date=2026-02-31', '?kind=day&kind=week', '?kind=raw', '?path=local'])
    assert.equal((await get(endpoint + query)).status, 400);
  for (const data of [{ enabled: 1 }, { enabled: true, codexPhotos: true }])
    assert.equal((await post(endpoint, data)).status, 400);
  assert.equal((await post('/api/admin/personal-model', { provider: 'compatible', baseUrl: 'https://api.minimax.cn/v1',
    model: 'MiniMax-M3.1-Flash', apiKey: 'sk-cp-' + 'fixture' })).status, 200);
  assert.equal((await read(endpoint)).status.enabled, false);
  assert.equal((await post(endpoint, { enabled: true })).status, 200);
  const day = await waitFor('day');
  assert.equal(day.date, '2026-01-02');
  assert.deepEqual(day.sources, { codex: 1, antigravity: 2, git: 0 });
  assert.equal((await read('/api/admin/settings')).codexPhotos, false);
  await host.stop();
  host = await launch(true);
  const week = await waitFor('week');
  assert.equal(week.date, '2025-12-29');
  assert.equal(week.end, '2026-01-04');
  assert.equal((await post(endpoint, { enabled: false })).status, 200);
  pipe = await openPen(solo, { ...options, workReports: query => get(endpoint + '?' + query) });
  const cli = async (...args) => JSON.parse((await promisify(child.execFile)(process.execPath,
    [path.join(__dirname, 'cli/doubear.cjs'), '--target', 'solo', 'work', ...args],
    { cwd: root, env: { ...process.env, ...env }, windowsHide: true })).stdout);
  assert.deepEqual(await cli('status'), { ok: true, status: { enabled: false, state: 'off', days: 1, weeks: 1, pending: 0 } });
  assert.deepEqual((await cli('day')).report, day);
  assert.deepEqual((await cli('week', '--date', '2026-01-02')).report, week);
  assert.equal((await cli('day', '--date', '2026-01-01')).report, null);
  await assert.rejects(cli('status', '--date', '2026-01-02'), /单机版/);
  await assert.rejects(cli('day', '--json', '{}'), /单机版/);
});
