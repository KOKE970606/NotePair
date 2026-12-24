import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { FetchLike } from '../src/gateway.ts';
import { readModelCalls } from '../src/ledger.ts';
import { saveReviewLanguage } from '../src/review-language.ts';
import { loadSettings, savePersonalModel } from '../src/settings.ts';
import { DouBearStore } from '../src/store.ts';
import { createWorkReports } from '../src/work-reports.ts';
import { dayMaterial } from '../src/work-summary.ts';
import type { WorkEvent } from '../src/work-sources.ts';

const provider = { provider: 'compatible', apiKey: 'sk-cp-' + 'fixture', baseUrl: 'https://api.minimax.cn/v1', model: 'MiniMax-M3.1-Flash' };
const minute = 60_000;
const event = (day: string, project = '绘本'): WorkEvent => ({
  source: 'codex', project, user: '能用水彩画夜景吗', reply: '先做两版比较', time: Date.parse(day + 'T02:00:00Z'),
});

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'work-reports-'));
  const store = new DouBearStore(root);
  const { db } = store;
  t.after(async () => { store.close(); await rm(root, { recursive: true, force: true }); });
  const mock = {
    day: '2026-12-23', now: Date.parse('2026-12-23T10:00:00Z'), scans: 0, quota: 0,
    used: '5%', weekly: '1%', fail: '', requests: [] as any[], events: [event('2026-12-23')], commits: [] as WorkEvent[],
  };
  const request: FetchLike = async (url, init) => {
    assert.equal(init?.redirect, 'error');
    if (String(url).endsWith('/remains_percent')) {
      mock.quota++;
      if (mock.fail === 'quota') return Response.json({});
      return Response.json({ base_resp: { status_code: 0 }, model_remains: [{
        model_name: 'general', current_interval_total_percent: '100%', current_interval_used_percent: mock.used,
        current_weekly_total_percent: '100%', current_weekly_used_percent: mock.weekly,
      }] });
    }
    assert.equal(String(url), provider.baseUrl + '/chat/completions');
    const body = JSON.parse(String(init?.body));
    mock.requests.push(body);
    if (mock.fail === 'network') throw Error('private body in error');
    if (mock.fail === 'timeout') throw new DOMException('private timeout', 'AbortError');
    if (mock.fail === 'length') return Response.json({ choices: [{ finish_reason: 'length', message: {} }] });
    const groups = JSON.parse(body.messages[1].content);
    const week = body.messages[0].content.includes('写周报');
    const content = JSON.stringify({
      summary: week ? '这一周，你把画风定了下来。' : '你决定让夜色更柔和。',
      projects: groups.map((g: any) => ({
        n: mock.fail === 'order' ? 0 : g.n,
        story: mock.fail === 'injection' ? '<script>' : mock.fail === 'filtered' ? ' ' :
          week ? '这周先试水彩，随后选定深蓝。' : '试过两版后，你更喜欢深蓝的夜景。',
        result: '选定画风。', next: week ? '' : '等试印。',
      })),
    });
    const visible = mock.fail === 'wrapped' ? '<think>隐藏思考</think>\n\x60\x60\x60json\n' + content + '\n\x60\x60\x60' : content;
    return Response.json({ choices: [{ message: { content: visible } }], usage: { prompt_tokens: 20, completion_tokens: 10 } });
  };
  await savePersonalModel(root, provider);
  const create = (overrides = {}) => createWorkReports({
    db, user: 'test', timezone: 'Asia/Shanghai', root, today: () => mock.day, now: () => mock.now, request,
    scan: async () => { mock.scans++; return { roots: ['private-root'], events: mock.events }; },
    git: async roots => { assert.deepEqual(roots, ['private-root']); return mock.commits; },
    ...overrides,
  });
  const job = create();
  async function step(minutes = 1) {
    mock.now += minute * minutes;
    await job.tick();
  }
  return { mock, db, root, create, job, request, step };
}

test('授权单独保存，关闭、模拟、按量密钥、非官方网关均不读会话，照片授权不能代开', async t => {
  const { job, root, mock } = await fixture(t);
  await savePersonalModel(root, { ...provider, codexPhotos: true, antigravityPhotos: true, workReports: true });
  await job.tick();
  assert.equal(job.read('day').status.enabled, false);
  await job.setEnabled(true);
  assert.equal(loadSettings(root).codexPhotos, true);
  for (const change of [{ provider: 'mock' }, { apiKey: 'pay-as-you-go' }, { model: 'other' },
    { baseUrl: 'https://api.minimax.cn.other.invalid/v1' }, { baseUrl: 'http://api.minimax.cn/v1' }]) {
    await savePersonalModel(root, { ...provider, ...change });
    await job.tick();
    assert.equal(job.read('day').status.state, 'unavailable');
  }
  assert.equal(mock.scans + mock.quota + mock.requests.length, 0);
  await job.setEnabled(false);
  assert.equal(loadSettings(root).antigravityPhotos, true);
});

test('按工作日归并对话转折与提交，按周一聚合最新日报，历史补齐及重启可续跑，无新素材不查询额度', async t => {
  const { job, mock, create, db, step, root } = await fixture(t);
  const change = { ...event(mock.day), source: 'antigravity' as const, user: '改成深蓝，免得太刺眼', reply: '改过了' };
  mock.events.push(change, change, event('2026-12-20'), { ...event('2026-12-20'), time: Date.parse('2026-12-20T16:06:00Z') });
  mock.commits = [{ time: event(mock.day).time, source: 'git', project: '绘本', subject: '调整夜景配色' }];
  saveReviewLanguage(db, 'test', 'en');
  await job.setEnabled(true);
  await Promise.all([job.tick(), job.tick()]);
  assert.equal(mock.requests.length, 1);
  assert.equal(mock.scans, 1);
  const latest = job.read('day');
  assert.equal(latest.report!.date, mock.day);
  assert.deepEqual(latest.report!.sources, { codex: 1, antigravity: 1, git: 1 });
  assert.equal(latest.status.pending, 4);
  assert.equal(job.read('day', '2026-12-22').report, null);
  assert.match(mock.requests[0].messages[0].content, /natural English/);
  assert.match(mock.requests[0].messages[1].content, /水彩画.*改成深蓝.*调整夜景配色/);
  assert.doesNotMatch(JSON.stringify(mock.requests), /private-root|sk-cp-|session|chatgpt|2026-12/);
  await step(0);
  assert.equal(mock.requests.length, 1);
  await step();
  assert.equal(job.read('week').report, null);
  await step();
  const week = job.read('week', '2026-12-27').report!;
  assert.equal(week.date, '2026-12-21');
  assert.equal(week.end, '2026-12-27');
  assert.equal(week.projects[0].next, '');
  assert.deepEqual(week.sources, { codex: 2, antigravity: 1, git: 1 });
  const prompt = mock.requests[2].messages[1].content;
  assert.match(prompt, /试过两版/);
  assert.doesNotMatch(prompt, /水彩画|改成深蓝|调整夜景配色/);
  const restart = create();
  await restart.tick();
  mock.now += minute;
  await restart.tick();
  assert.deepEqual(restart.read('day').dates, ['2026-12-23','2026-12-21','2026-12-20']);
  assert.deepEqual(restart.read('week').dates, ['2026-12-21','2026-12-14']);
  assert.equal(restart.read('day').status.state, 'idle');
  await create().tick();
  assert.equal(mock.quota, 5);
  assert.equal(mock.requests.length, 5);
  assert.equal(db.prepare('SELECT count(*) n FROM notes').get()!.n, 0);
  const rows = db.prepare('SELECT * FROM work_reports').all();
  const logs = await readModelCalls(root);
  assert.equal(logs.length, 5);
  assert.doesNotMatch(JSON.stringify([logs, rows]), /水彩画|改成深蓝|调整夜景配色|private-root|sk-cp-/);
  await restart.setEnabled(false);
  assert.equal(restart.read('week').report!.date, '2026-12-21');
  await restart.tick();
  assert.equal(restart.read('day').status.state, 'off');
});

test('跨年周只有一份。当天有追问时按小时刷新，撤回授权后不写旧响应', async t => {
  const { job, create, mock, request, step } = await fixture(t);
  mock.day = '2027-01-02';
  mock.events = [event('2026-12-31'), event('2027-01-02')];
  await job.setEnabled(true);
  for (let i = 0; i < 3; i++) await step();
  assert.deepEqual(job.read('week').dates, ['2026-12-28']);
  assert.equal(job.read('week').report!.end, '2027-01-03');
  mock.events.push({ ...event(mock.day), user: '这一版不要边框' });
  await step(15);
  assert.equal(mock.requests.length, 3);
  await step(45);
  assert.equal(job.read('day').report!.sources.codex, 2);
  await step();
  assert.equal(mock.requests.length, 5);
  assert.equal(job.read('week').report!.sources.codex, 3);
  const prior = job.read('day').report!.updatedAt;
  mock.events.push({ ...event(mock.day), user: '你试试用暖色' });
  const stop = create({ request: async (url: URL, init: RequestInit) => {
    if (String(url).endsWith('/chat/completions')) await stop.setEnabled(false);
    return request(url, init);
  } });
  await stop.tick();
  assert.equal(stop.read('day').report!.updatedAt, prior);
  assert.equal(stop.read('day').status.state, 'off');
});

test('两种额度任一达到 85% 暂停一小时，离线或错位结果延后 15 分钟，记录中没有上游内容', async t => {
  const { job, mock, step, root } = await fixture(t);
  await job.setEnabled(true);
  mock.used = '85%';
  await job.tick();
  assert.equal(job.read('day').status.state, 'limited');
  await step(59);
  assert.equal(mock.quota, 1);
  mock.used = '1%'; mock.weekly = '90%';
  await step();
  assert.equal(job.read('day').status.state, 'limited');
  mock.weekly = '3%';
  for (const [fail, issue] of [['quota', 'quota'], ['network', 'request'], ['timeout', 'timeout'],
    ['injection', 'format'], ['filtered', 'filtered'], ['order', 'format']]) {
    mock.fail = fail;
    await step(fail === 'quota' ? 60 : 15);
    assert.equal(job.read('day').status.state, 'retry');
    assert.equal(job.read('day').status.issue, issue);
    assert.equal(job.read('day').report, null);
  }
  mock.fail = '';
  await step(14);
  assert.equal(job.read('day').report, null);
  await step();
  assert.equal(job.read('day').status.days, 1);
  assert.ok(!('issue' in job.read('day').status));
  assert.doesNotMatch(JSON.stringify(await readModelCalls(root)), /private body|<script>|水彩/);
});

test('连续四篇坏格式跨过整点也不挡后面的日期，周报等本周日报全部完成', async t => {
  const { mock, request, create } = await fixture(t);
  mock.events = Array.from({ length: 10 }, (_, i) => event('2026-12-' + (23 - i), '项目' + (23 - i)));
  const failed = new Set(['项目22', '项目21', '项目20', '项目19']);
  const retries: number[] = [];
  const start = mock.now;
  const job = create({ request: async (url: URL, init: RequestInit) => {
    if (String(url).endsWith('/chat/completions')) {
      const name = JSON.parse(JSON.parse(String(init.body)).messages[1].content)[0].name;
      mock.fail = failed.has(name) ? 'order' : '';
      if (name === '项目22') retries.push((mock.now - start) / minute);
    }
    return request(url, init);
  } });
  await job.setEnabled(true);
  for (let i = 0; i <= 78; i++) {
    mock.now = start + i * minute;
    await job.tick();
    if (i === 4) assert.deepEqual(job.read('day').status,
      { enabled: true, state: 'retry', pending: 11, days: 1, weeks: 0, issue: 'format' });
    if (i === 5) {
      assert.equal(job.read('day').status.days, 2);
      assert.ok(!('issue' in job.read('day').status));
    }
  }
  assert.equal(mock.scans, 2);
  assert.deepEqual(retries, [1, 16, 31, 46, 61, 76]);
  assert.deepEqual(job.read('day').dates, [23, 18, 17, 16, 15, 14].map(d => '2026-12-' + d));
  assert.equal(job.read('week').report, null);
  failed.clear();
  for (let i = 0; i < 20; i++) { mock.now += minute; await job.tick(); }
  assert.deepEqual(job.read('week').status, { enabled: true, state: 'idle', pending: 0, days: 10, weeks: 2 });
  assert.equal(job.read('week', '2026-12-20').report!.sources.codex, 7);
});

test('订阅查询、请求和超时让所有日期等 15 分钟，停用立即清除问题', async t => {
  const { job, mock, step } = await fixture(t);
  mock.events.push(event('2026-12-21'));
  await job.setEnabled(true);
  for (const [fail, issue] of [['quota', 'quota'], ['network', 'request'], ['timeout', 'timeout']]) {
    mock.fail = fail;
    await step();
    assert.equal(job.read('day').status.issue, issue);
    const calls = mock.quota;
    await step(14);
    assert.equal(mock.quota, calls);
    assert.equal(job.read('day').status.days, 0);
  }
  await job.setEnabled(false);
  assert.deepEqual(job.read('day').status, { enabled: false, state: 'off', pending: 0, days: 0, weeks: 0 });
});

test('同一日期反复超时时，恢复后优先补其他日期，大请求拆成小批重试', async t => {
  const { job, mock, step } = await fixture(t);
  mock.events = [event(mock.day, '绘本'), event(mock.day, '地图'), event('2026-12-21', '旧项目')];
  await job.setEnabled(true);
  mock.fail = 'timeout';
  await job.tick();
  mock.fail = '';
  await step(15);
  assert.deepEqual(job.read('day').dates, ['2026-12-21']);
  await step();
  assert.equal(job.read('day', mock.day).report, null);
  await step();
  assert.deepEqual(job.read('day').report!.projects.map(p => p.name), ['绘本', '地图']);
  assert.deepEqual(mock.requests.map(body => JSON.parse(body.messages[1].content).length), [2, 1, 1, 1]);
});

test('输出触顶或错位后按四、二、一缩小批次，整点重扫保留已完成的项目', async t => {
  const { job, mock, step } = await fixture(t);
  const names = Array.from({ length: 8 }, (_, n) => '画册' + n);
  mock.events = names.map(name => event(mock.day, name));
  await job.setEnabled(true);
  await job.tick();
  mock.fail = 'length';
  await step(58);
  assert.equal(job.read('day').status.issue, 'length');
  await step(2);
  assert.equal(mock.scans, 2);
  await step(12);
  assert.equal(mock.requests.length, 2);
  mock.fail = 'order';
  await step();
  assert.equal(job.read('day').status.issue, 'format');
  mock.fail = '';
  await step(15);
  await step();
  await step();
  assert.equal(job.read('day').report, null);
  await step();
  assert.deepEqual(job.read('day').report!.projects.map(p => p.name), names);
  assert.deepEqual(mock.requests.map(r => JSON.parse(r.messages[1].content).map((g: any) => g.name)),
    [names.slice(0, 4), names.slice(4), names.slice(4, 6), ...names.slice(4).map(name => [name])]);
});

test('一篇日报保存失败时先补其他周，保留片段只重试写库', async t => {
  const { db, job, mock, step } = await fixture(t);
  mock.events.push(event('2026-12-20'));
  db.exec("CREATE TEMP TRIGGER refuse BEFORE INSERT ON work_reports WHEN NEW.date='2026-12-23' " +
    "BEGIN SELECT RAISE(ABORT,'private failure'); END");
  await job.setEnabled(true);
  await job.tick();
  assert.deepEqual(job.read('day').status,
    { enabled: true, state: 'retry', pending: 4, days: 0, weeks: 0, issue: 'local' });
  await step();
  await step();
  assert.deepEqual(job.read('week').dates, ['2026-12-14']);
  assert.equal(mock.requests.length, 3);
  db.exec('DROP TRIGGER refuse');
  await step(12);
  assert.equal(job.read('day').status.days, 1);
  await step();
  assert.equal(job.read('day').status.days, 2);
  assert.equal(mock.requests.length, 3);
  await step();
  assert.equal(job.read('week').status.pending, 0);
  assert.equal(mock.requests.length, 4);
});

test('重试先补其他日期，周报等待所有日报，兼容接口的思考区不保存也不传给周报', async t => {
  const { job, mock, step } = await fixture(t);
  mock.events.push(event('2026-12-21'));
  mock.fail = 'order';
  await job.setEnabled(true);
  await step();
  mock.fail = 'wrapped';
  await step(15);
  assert.deepEqual(job.read('day').dates, ['2026-12-21']);
  assert.equal(job.read('week').report, null);
  await step();
  assert.equal(job.read('day').status.days, 2);
  assert.equal(job.read('week').report, null);
  await step();
  assert.equal(job.read('week').report!.sources.codex, 2);
  assert.doesNotMatch(JSON.stringify([job.read('day'), job.read('week'), mock.requests]), /隐藏思考/);
});

test('查额度时取消授权，不发任何素材。空目录不同步，也不产生空报告', async t => {
  const { create, request, mock } = await fixture(t);
  const job = create({ request: async (url: URL, init: RequestInit) => {
    await job.setEnabled(false);
    return request(url, init);
  } });
  await job.setEnabled(true);
  await job.tick();
  assert.equal(mock.quota, 1);
  assert.equal(mock.requests.length, 0);
  mock.events = [];
  await job.setEnabled(true);
  await job.tick();
  assert.equal(job.read('day').status.state, 'missing');
  assert.equal(mock.quota, 1);
});

test('多项目分批只在完整时展示，大量对话保留最初目标、中途改口和最新结论', async t => {
  const { job, mock, step } = await fixture(t);
  mock.events = Array.from({ length: 7 }, (_, n) => event(mock.day, '项目' + n));
  await job.setEnabled(true);
  await step();
  assert.equal(job.read('day').report, null);
  await step();
  assert.equal(job.read('day').report!.projects.length, 7);
  const turns = Array.from({ length: 40 }, (_, n) => ({
    ...event(mock.day), user: n === 15 ? '不对，改成深蓝' : '画册第' + n + '版',
  }));
  const { material } = dayMaterial(turns);
  assert.equal(material[0].turns.length, 12);
  assert.match(JSON.stringify(material), /画册第0版.*改成深蓝.*画册第39版/);
});
