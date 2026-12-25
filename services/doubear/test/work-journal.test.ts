import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFile, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { FetchLike } from '../src/gateway.ts';
import { createFolderSync } from '../src/folder-sync.ts';
import { createFolderWork } from '../src/folder-work.ts';
import { readModelCalls } from '../src/ledger.ts';
import { saveReviewLanguage } from '../src/review-language.ts';
import { loadSettings, savePersonalModel } from '../src/settings.ts';
import { DouBearStore } from '../src/store.ts';
import { createWorkJournal } from '../src/work-journal.ts';
import { createWorkPaper, type WorkTopic } from '../src/work-paper.ts';
import { localFingerprint } from '../src/work-privacy.ts';
import { NoteStore, noteView } from '../src/notes.ts';
import type { WorkEvent } from '../src/work-sources.ts';

const provider = { provider: 'compatible', apiKey: 'sk-cp-' + 'fixture', baseUrl: 'https://api.minimax.cn/v1', model: 'MiniMax-M3.1-Flash' };
const minute = 60_000;
const event = (day: string, project = '绘本'): WorkEvent => ({
  source: 'codex', project, user: '能用水彩画夜景吗', reply: '先做两版比较', time: Date.parse(day + 'T02:00:00Z'),
});

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'work-journal-'));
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
    if (mock.fail === 'rejected') return Response.json({ error: { code: 2013 } }, { status: 400 });
    if (mock.fail === 'network') throw Error('private body in error');
    if (mock.fail === 'timeout') throw new DOMException('private timeout', 'AbortError');
    if (mock.fail === 'length') return Response.json({ choices: [{ finish_reason: 'length', message: {} }] });
    const groups = JSON.parse(body.messages[1].content);
    const content = JSON.stringify({
      groups: groups.map((g: any) => ({
        n: mock.fail === 'order' ? 0 : g.n, topics: [{
          title: '画册印刷', refs: [1], text: mock.fail === 'injection' ? '<script>' : mock.fail === 'filtered' ? ' ' :
            g.items.some((item: any) => item.ask === '需要试印') ? '等待试印。' : '试过两版后，你更喜欢深蓝的夜景。',
          tasks: [],
        }],
      })),
    });
    const visible = mock.fail === 'wrapped' ? '<think>隐藏思考</think>\n\x60\x60\x60json\n' + content + '\n\x60\x60\x60' : content;
    return Response.json({ choices: [{ message: { content: visible } }], usage: { prompt_tokens: 20, completion_tokens: 10 } });
  };
  await savePersonalModel(root, provider);
  const notes = new NoteStore(db);
  const create = (overrides = {}) => createWorkJournal({
    notes, user: 'test', timezone: 'Asia/Shanghai', root, today: () => mock.day, now: () => mock.now, request,
    scan: async () => { mock.scans++; return { roots: ['private-root'], events: mock.events }; },
    git: async roots => { assert.deepEqual(roots, ['private-root']); return mock.commits; },
    lark: async () => ({ events: [], issue: 'unavailable' as const }), ...overrides,
  });
  const job = create();
  async function step(minutes = 1) {
    mock.now += minute * minutes;
    await job.tick();
  }
  return { mock, db, notes, root, create, job, request, step };
}

async function computer(t: TestContext, user: string) {
  const { mock, notes, root, create } = await fixture(t);
  const sync = createFolderSync({ root, notes, user, prepare: async () => { await journal.prepareFolder(); } });
  const folder = await mkdtemp(join(tmpdir(), 'np-work-drive-'));
  t.after(async () => { sync.stop(); await rm(folder, { recursive: true, force: true }); });
  const path = join(root, 'Private-' + user);
  const scope = localFingerprint(path);
  mock.events[0].scope = scope;
  const journal = create({
    user, folderSync: sync.enabled,
    scan: async () => { mock.scans++; return { roots: [path], events: mock.events }; },
    git: async (_roots: string[], projects?: Map<string, string>) => {
      if (sync.enabled()) projects!.set(scope, 'd'.repeat(64));
      else assert.equal(projects, undefined);
      return [];
    },
  });
  async function enable() {
    assert.equal(await sync.control({ action: 'enable', folder, confirm: true }), 200);
    await sync.tick();
  }
  async function mirror(to: string) {
    await sync.tick(true);
    assert.equal(sync.status().issue, null);
    for (const name of await readdir(folder)) {
      await copyFile(join(folder, name), join(to, name));
      if (name.endsWith('.json')) assert.doesNotMatch(await readFile(join(folder, name), 'utf8'),
        /Private-|first-owner|second-owner|sk-cp-|能用水彩|先做两版|[A-Z]:\\/);
    }
  }
  const list = () => notes.listByDate(user, mock.day);
  const old = createHash('sha256').update(JSON.stringify([false, scope])).digest('hex');
  function paper(state: WorkTopic['tasks'][number]['state'], text = '确定检票顺序。') {
    createWorkPaper(notes.db, notes, user).apply(mock.day, old, {
      title: '车站检票', text, tasks: [{ label: '核对进站和检票顺序', state }],
      diagram: ['到达车站', '核对车票', '进入站台'],
    });
  }
  return { journal, mock, notes, user, sync, scope, folder, enable, mirror, list, paper };
}

test('两库两目录接续旧工作贴，不同本机项目路径首次识别后复用已收原件，新材料才消耗订阅', async t => {
  const a = await computer(t, 'first-owner'), b = await computer(t, 'second-owner');
  await a.journal.setEnabled(true, false);
  await a.journal.tick();
  assert.equal(a.mock.requests.length, 1);
  const local = a.list()[0].note_id;
  await a.enable();
  await b.enable();
  await a.journal.tick();
  assert.equal(a.mock.requests.length, 1);
  assert.equal(a.list()[0].note_id, local);
  const meta = createFolderWork(a.notes, a.user).describe(local)!;
  assert.equal(meta.project, 'd'.repeat(64));
  assert.equal(meta.seen.length, 1);
  await a.mirror(b.folder);
  await b.sync.tick(true);
  assert.equal(b.sync.status().issue, null);
  assert.equal(b.list().length, 1);
  const imported = b.list()[0].note_id;
  assert.notEqual(imported, local);
  assert.deepEqual(createFolderWork(b.notes, b.user).describe(imported), meta);
  await b.journal.setEnabled(true, false);
  await b.journal.tick();
  assert.equal(b.mock.quota + b.mock.requests.length, 0);
  b.mock.events.push({ ...b.mock.events[0], time: b.mock.events[0].time + 5000, user: '需要试印' });
  b.mock.now += 60 * minute;
  await b.journal.tick();
  assert.equal(b.mock.requests.length, 1);
  assert.equal(b.list().length, 1);
  assert.equal(b.list()[0].note_id, imported);
  assert.match(b.list()[0].body, /更喜欢深蓝.*等待试印/);
  await b.mirror(a.folder);
  await a.sync.tick(true);
  assert.equal(a.sync.status().issue, null);
  assert.equal(a.list().length, 1);
  assert.equal(a.list()[0].body, b.list()[0].body);
  assert.equal(createFolderWork(a.notes, a.user).describe(local)?.manual, false);
  assert.equal(await b.sync.control({ action: 'disable', confirm: true }), 200);
  await b.journal.tick();
  assert.equal(b.mock.requests.length, 1);
});

test('首次开启恰逢旧扫描在途，等旧队列退出后再核对项目，不能跳过预扫', async t => {
  const { create, mock, notes, root } = await fixture(t);
  let enabled = false;
  const scope = localFingerprint(root);
  const local = createHash('sha256').update(JSON.stringify([false, scope])).digest('hex');
  createWorkPaper(notes.db, notes, 'test').apply(mock.day, local, { title: '装订', text: '先打孔。', tasks: [] });
  const journal = create({
    folderSync: () => enabled,
    scan: async () => { mock.scans++; return { roots: [root], events: mock.events }; },
    git: async (_roots: string[], projects?: Map<string, string>) => {
      projects!.set(scope, 'd'.repeat(64));
      return [];
    },
  });
  await journal.setEnabled(true, false);
  const first = journal.tick();
  assert.equal(mock.scans, 1);
  enabled = true;
  await Promise.all([first, journal.prepareFolder()]);
  assert.equal(mock.scans, 2);
  assert.equal(mock.requests.length + mock.quota, 0);
  const note = notes.listByDate('test', mock.day)[0];
  assert.equal(createFolderWork(notes, 'test').describe(note.note_id)?.project, 'd'.repeat(64));
});

test('两库都已有同项目工作贴和流程板，首次启用前预扫、同日任务接续，无额外订阅或幽灵待办', async t => {
  const a = await computer(t, 'first-owner'), b = await computer(t, 'second-owner');
  for (const pc of [a, b]) {
    pc.mock.events.length = 0;
    pc.paper('doing');
    await pc.journal.setEnabled(true, false);
    await pc.enable();
    assert.equal(pc.mock.scans, 1);
    assert.equal(pc.sync.status().published, 2);
    assert.equal(pc.journal.read().status.open, 1);
  }
  await a.mirror(b.folder);
  await b.sync.tick(true);
  assert.equal(b.list().length, 2);
  b.paper('done');
  await b.mirror(a.folder);
  await a.sync.tick(true);
  for (const pc of [a, b]) {
    await pc.journal.tick();
    assert.equal(pc.mock.scans, 1);
    assert.equal(pc.mock.requests.length + pc.mock.quota, 0);
    assert.equal(pc.sync.status().issue, null);
    assert.equal(pc.sync.status().conflicts, 0);
    assert.equal(pc.list().length, 2);
    assert.equal(pc.journal.read().status.open, 0);
  }
});

test('两机同一任务正文相同、各自有不同的处理回执，接续时不产生冲突，异文仍分开', async t => {
  const a = await computer(t, 'first-owner'), b = await computer(t, 'second-owner');
  for (const pc of [a, b]) {
    pc.mock.events.length = 0;
    pc.paper('doing');
    const original = pc.list().find(n => n.format_version === 2)!;
    createFolderWork(pc.notes, pc.user).remember(original.note_id, [(pc === a ? 'a' : 'b').repeat(64)]);
    await pc.journal.setEnabled(true, false);
    await pc.enable();
  }
  async function round() {
    await a.mirror(b.folder);
    await b.mirror(a.folder);
    await a.sync.tick(true);
  }
  await round();
  await round();
  b.paper('done', '完成进站演练。');
  await round();
  await round();
  await round();
  for (const pc of [a, b]) {
    assert.equal(pc.sync.status().conflictTotal, 0);
    assert.equal(pc.journal.read().status.open, 0);
    assert.equal(pc.list().length, 2);
    assert.ok(pc.list().some(n => n.body.includes('完成进站演练')));
  }
  const paper = a.list().find(n => n.format_version === 2)!;
  assert.match(paper.body, /☑/);
  assert.equal(createFolderWork(a.notes, a.user).describe(paper.note_id)?.seen.length, 2);
  for (const pc of [a, b]) {
    const n = pc.list().find(r => r.format_version === 2)!;
    const body = n.body.replace('确定检票顺序', pc === a ? '保留第一台改动' : '保留第二台改动');
    assert.ok('ok' in pc.notes.saveBody(pc.user, { noteId: n.note_id, baseRev: n.content_rev, body,
      formatVersion: 2, opId: 'edit-each' }));
  }
  await b.mirror(a.folder);
  await a.sync.tick(true);
  assert.equal(a.sync.status().conflicts, 1);
  assert.match(a.notes.get(a.user, paper.note_id)!.body, /第一台改动/);
  assert.ok(a.list().some(n => /第二台改动/.test(n.body)));
});

test('对端未授权扫描不读本机对话，后续才识别项目时保留异文、停止重复原件的旧待办', async t => {
  const a = await computer(t, 'first-owner'), b = await computer(t, 'second-owner');
  a.mock.events.length = b.mock.events.length = 0;
  a.paper('doing');
  b.paper('done');
  await b.journal.setEnabled(true, false);
  await a.enable();
  await b.enable();
  await a.mirror(b.folder);
  await b.sync.tick(true);
  assert.equal(a.mock.scans, 0);
  assert.equal(b.list().length, 4);
  const originals = b.list();
  await a.journal.setEnabled(true, false);
  await a.mirror(b.folder);
  await b.sync.tick(true);
  assert.equal(a.mock.scans, 1);
  assert.equal(b.sync.status().issue, null);
  assert.deepEqual(b.list(), originals);
  assert.equal(b.journal.read().status.open, 0);
});

test('授权单独保存，关闭、模拟、按量密钥、非官方网关均不读会话，照片授权不能代开', async t => {
  const { job, root, mock } = await fixture(t);
  await savePersonalModel(root, { ...provider, codexPhotos: true, antigravityPhotos: true, workReports: true });
  await job.tick();
  assert.equal(job.read().status.enabled, false);
  await job.setEnabled(true, false);
  assert.equal(loadSettings(root).codexPhotos, true);
  for (const change of [{ provider: 'mock' }, { apiKey: 'pay-as-you-go' }, { model: 'other' },
    { baseUrl: 'https://api.minimax.cn.other.invalid/v1' }, { baseUrl: 'http://api.minimax.cn/v1' }]) {
    await savePersonalModel(root, { ...provider, ...change });
    await job.tick();
    assert.equal(job.read().status.state, 'unavailable');
  }
  assert.equal(mock.scans + mock.quota + mock.requests.length, 0);
  await job.setEnabled(false, false);
  assert.equal(loadSettings(root).antigravityPhotos, true);
});

test('按本地日期补记、跨来源去重、同日增量、重启后不重发，手写内容不进入请求', async t => {
  const { mock, job, notes, create, step, db } = await fixture(t);
  const change = { ...event(mock.day), source: 'antigravity' as const, user: '改成深蓝，免得太刺眼', reply: '改过了' };
  mock.events.push(change, change, event('2026-12-20'), { ...event('2026-12-20'), time: Date.parse('2026-12-20T16:06:00Z') });
  mock.commits = [{ time: event(mock.day).time, source: 'git', project: '绘本', subject: '调整夜景配色' }];
  saveReviewLanguage(db, 'test', 'en');
  await job.setEnabled(true, false);
  await Promise.all([job.tick(), job.tick()]);
  assert.equal(mock.requests.length, 1);
  assert.equal(mock.scans, 1);
  assert.equal(job.read().status.pending, 2);
  assert.equal(notes.listByDate('test', '2026-12-20').length, 1);
  await step(0);
  assert.equal(mock.requests.length, 1);
  await step();
  assert.equal(notes.listByDate('test', '2026-12-21').length, 1);
  await step();
  const recent = notes.listByDate('test', mock.day);
  assert.equal(recent.length, 1);
  assert.equal(job.read().status.notes, 3);
  const last = mock.requests.at(-1).messages;
  assert.match(last[0].content, /natural English/);
  assert.match(last[1].content, /水彩画.*改成深蓝.*调整夜景配色/);
  assert.equal(JSON.parse(last[1].content)[0].items.length, 3);
  assert.doesNotMatch(JSON.stringify(mock.requests), /private-root|sk-cp-|session|2026-12|\.sqlite|\.png|画册印刷/);
  assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name='work_reports'").get(), undefined);
  job.stop();
  const restart = create();
  await restart.tick();
  assert.equal(mock.quota, 3);
  mock.events.push({ ...event(mock.day), user: '需要试印' });
  mock.now += minute * 59;
  await restart.tick();
  assert.equal(mock.quota, 3);
  mock.now += minute;
  await restart.tick();
  assert.equal(mock.quota, 4);
  assert.equal(notes.listByDate('test', mock.day).length, 1);
  assert.match(noteView(notes.get('test', recent[0].note_id)!).plainText, /深蓝.*\n.*等待试印/);
  assert.doesNotMatch(mock.requests.at(-1).messages[1].content, /改成深蓝|夜景配色/);
});

test('清理必须严格核对当前账号旧报告篇数，不触碰日历和其他账号', async t => {
  const { job, db } = await fixture(t);
  db.exec("CREATE TABLE work_reports(user_id,kind,date,input_hash,report_json);" +
    "INSERT INTO work_reports VALUES('test','day','a','b','旧日报'),('test','week','a','b','旧周报')," +
    "('other','day','a','b','他人'),('test','other','a','b','保留');");
  assert.deepEqual(job.read().legacy, { days: 1, weeks: 1 });
  assert.doesNotMatch(JSON.stringify(job.read()), /旧日报|旧周报/);
  assert.equal(job.clearReports(1, 0), false);
  await job.setEnabled(true, false);
  await job.tick();
  assert.equal(job.clearReports(1, 1), true);
  assert.deepEqual(job.read().legacy, { days: 0, weeks: 0 });
  assert.equal(job.read().status.notes, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM work_reports').get()!.n, 2);
});

test('查额度时取消不发片段，请求期间撤销或改语言都不写回', async t => {
  const { db, create, request, mock } = await fixture(t);
  for (const point of ['quota', 'model', 'language']) {
    const app = create({ request: async (url: string, init: RequestInit) => {
      const response = await request(url, init);
      if (url.toString().endsWith('/remains_percent') === (point === 'quota')) {
        if (point === 'language') saveReviewLanguage(db, 'test', 'en');
        else await app.setEnabled(false, false);
      }
      return response;
    } });
    await app.setEnabled(true, false);
    await app.tick();
    assert.equal(app.read().status.notes, 0);
    assert.equal(app.read().status.enabled, point === 'language');
  }
  assert.equal(mock.requests.length, 2);
});

test('两种额度用到 85% 暂停一小时，网络和额度查询失败等 15 分钟，停用清空在途状态', async t => {
  const { mock, job, root, step } = await fixture(t);
  await job.setEnabled(true, false);
  mock.weekly = '85%';
  await step();
  assert.equal(job.read().status.state, 'limited');
  mock.weekly = '0%';
  mock.used = '90%';
  await step(59);
  assert.equal(mock.quota, 1);
  await step();
  assert.equal(job.read().status.state, 'limited');
  mock.used = '0%';
  for (const problem of ['quota', 'network', 'timeout']) {
    mock.fail = problem;
    await step(problem === 'quota' ? 60 : 1);
    assert.equal(job.read().status.issue, problem === 'network' ? 'request' : problem);
    const n = mock.quota;
    await step(14);
    assert.equal(mock.quota, n);
  }
  assert.doesNotMatch(JSON.stringify(await readModelCalls(root)), /private|sk-cp|水彩/);
  await job.setEnabled(false, false);
  assert.deepEqual([job.read().status.state, job.read().status.issue, job.read().status.pending], ['off', undefined, 0]);
});

test('格式异常不挡其他日期，四组合批失败后分组重试，跨整点不重复已完成工作', async t => {
  const { mock, job, step } = await fixture(t);
  mock.events = Array.from({ length: 4 }, (_, i) => event('2026-12-20', '项目' + i)).concat(event(mock.day));
  mock.fail = 'length';
  await job.setEnabled(true, false);
  await job.tick();
  assert.equal(job.read().status.issue, 'length');
  assert.equal(job.read().status.notes, 0);
  mock.fail = 'wrapped';
  await step();
  assert.equal(job.read().status.notes, 1);
  await step(13);
  assert.equal(mock.requests.length, 2);
  await step(46);
  assert.equal(JSON.parse(mock.requests.at(-1).messages[1].content).length, 1);
  await step(); await step(); await step();
  assert.equal(job.read().status.notes, 5);
  assert.equal(job.read().status.pending, 0);
});

test('多组请求失败后轮流单独重试，第一组连续失败不会堵住其他项目或错误地标为完成', async t => {
  const { mock, job, step } = await fixture(t);
  mock.events = ['甲组','乙组','丙组'].map(project => event(mock.day, project));
  await job.setEnabled(true, false);
  mock.fail = 'network';
  await job.tick();
  assert.equal(job.read().status.pending, 3);
  await step(15);
  await step(15);
  mock.fail = 'rejected';
  await step(15);
  const groups = mock.requests.map(r => JSON.parse(r.messages[1].content).map((g: any) => g.name));
  assert.deepEqual(groups, [['甲组','乙组','丙组'], ['甲组'], ['乙组'], ['丙组']]);
  assert.equal(job.read().status.pending, 3);
  mock.fail = '';
  await step();
  await step();
  assert.equal(job.read().status.pending, 1);
  await step(13);
  assert.equal(job.read().status.pending, 0);
  assert.equal(job.read().status.notes, 3);
});

test('存储出错只重试写入，不再请求；空材料不查询订阅', async t => {
  const { mock, db, job, step } = await fixture(t);
  mock.events = [];
  await job.setEnabled(true, false);
  await job.tick();
  assert.equal(job.read().status.state, 'missing');
  assert.equal(mock.quota, 0);
  mock.events = [event(mock.day)];
  db.exec("CREATE TEMP TRIGGER fail_write BEFORE INSERT ON work_seen BEGIN SELECT RAISE(ABORT,'模拟写入失败'); END");
  await step(60);
  assert.equal(job.read().status.issue, 'local');
  db.exec('DROP TRIGGER fail_write');
  await step(15);
  assert.equal(job.read().status.notes, 1);
  assert.equal(job.read().status.pending, 0);
  assert.equal(mock.requests.length, 1);
});

test('大项目精选开端、重要纠正、收尾，重扫无新增不重复发送', async t => {
  const { mock, job, step } = await fixture(t);
  mock.events = Array.from({ length: 40 }, (_, i) => ({ ...event(mock.day), user: i === 15 ? '不对，改成深蓝' : '画册第' + i + '版' }));
  await job.setEnabled(true, false);
  await job.tick();
  const content = mock.requests[0].messages[1].content;
  assert.equal(JSON.parse(content)[0].items.length, 12);
  assert.match(content, /画册第0版.*改成深蓝.*画册第39版/);
  await step(60);
  assert.equal(mock.requests.length, 1);
});

test('飞书分开授权，查询失败不耽误本地来源；只送脱敏材料，不发聊天标识、人员或图片', async t => {
  const { mock, create } = await fixture(t);
  let calls = 0;
  const app = create({ lark: async () => {
    calls++;
    if (calls === 1) return { events: [], issue: 'unavailable' };
    return { events: [{ source: 'lark', project: '私聊名字', scope: '内部标识', time: mock.now - 3000,
      user: '请核对植物清单\n密码：例子', reply: '隐藏回复', selfSent: true },
      { source: 'lark', project: '飞书', time: mock.now - 1000, user: '旧版他人提及' }], account: 'd'.repeat(64) };
  } });
  await app.setEnabled(true, false);
  await app.tick();
  assert.equal(calls, 0);
  await app.setEnabled(true, true);
  await app.tick();
  assert.equal(app.read().status.larkIssue, 'unavailable');
  assert.equal(app.read().status.notes, 1);
  mock.now += minute;
  await app.tick();
  assert.equal(calls, 2);
  assert.equal(app.read().status.notes, 2);
  assert.equal(app.read().status.larkIssue, undefined);
  const sent = mock.requests.at(-1).messages[1].content;
  assert.match(sent, /Feishu.*植物清单/);
  assert.doesNotMatch(sent, /隐藏回复|私聊名字|内部标识|例子|旧版他人提及|selfSent|direct/);
});

test('明确对应的已归档副本只补一次空批注，不取原图、不看像素、不覆盖、不碰已删除项', async t => {
  const { db, root } = await fixture(t);
  const { createWorkCaptions } = await import('../src/work-captions.ts');
  const { createHash } = await import('node:crypto');
  const notes = new NoteStore(db, join(root, 'tmp-images'));
  const captions = createWorkCaptions(db, notes, 'test');
  const day = '2026-12-20';
  const list = { codex: async () => Array.from({ length: 6 }, (_, i) => ({
    key: 'key' + i, link: 'ref' + i, day, read: async () => { throw Error('不应读图'); },
  })), antigravity: async () => [] };
  const pictures = (await list.codex()).map(item => ({ link: item.link, caption: '晨雾中的列车' }));
  const events = [{ ...event(day), pictures: [...pictures, { link: 'ref3', caption: '另一说明' }] }];
  db.exec('CREATE TABLE codex_photo_results (user_id,source,digest,kept)');
  const ids: string[] = [];
  for (let i = 0; i < 6; i++) {
    const data = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('fixture-image-' + i)]);
    const digest = createHash('sha256').update(data).digest('hex');
    ids.push('ai-' + digest);
    await notes.createWallPhoto('test', { assetId: ids[i], data, tags: ['Codex'], workDate: day,
      caption: i === 1 ? '本人原批注' : '', name: 'picture.png', mime: 'image/png', ext: 'png' });
    db.prepare("INSERT INTO codex_photo_results VALUES('test',?,?,?)").run('key' + i, digest, i === 2 ? 0 : 1);
  }
  db.prepare('UPDATE note_assets SET row_version=2 WHERE asset_id=?').run(ids[4]);
  db.prepare('UPDATE note_assets SET deleted=1 WHERE asset_id=?').run(ids[5]);
  await captions.fill(events, day, () => false, list);
  assert.equal(captions.count(), 0);
  await captions.fill(events, day, () => true, list);
  await captions.fill(events, day, () => true, list);
  assert.equal(captions.count(), 1);
  assert.deepEqual(ids.map(id => notes.getAsset('test', id)!.label_text), ['晨雾中的列车', '本人原批注', '', '', '', '']);
});

test('首次等待扫码时按分钟重查，十次后恢复普通重试间隔，不把未授权窗口记为已完成', async t => {
  const { createWorkLarkSync } = await import('../src/work-lark-sync.ts');
  const { db, mock } = await fixture(t);
  const sync = createWorkLarkSync(db, 'test', async () => ({ events: [], issue: 'unavailable' }));
  for (let i = 0; i <= 10; i++) {
    const at = mock.now + i * minute;
    await sync.collect(at, () => true);
    sync.complete();
    assert.equal(sync.due(), at + (i < 10 ? 1 : 15) * minute);
  }
  assert.equal(db.prepare('SELECT * FROM work_lark_cursor').get(), undefined);
});

test('旧飞书进度保留账号，重扫中断后从原窗口恢复，已写片段不重发，升级只生效一次', async t => {
  const { db, mock, create, notes } = await fixture(t);
  mock.events = [];
  const account = 'a'.repeat(64), first = Date.UTC(2016, 0, 1), day = 1440 * minute;
  const windows: { start: number; end: number; account?: string }[] = [];
  const old = { source: 'lark' as const, time: mock.now - 5000, selfSent: true, project: '飞书', user: '已核对画册尺寸' };
  const hits = [old];
  const open = () => create({ lark: async ({ start, end, account: bound }: typeof windows[number]) => {
    windows.push({ start, end, account: bound });
    return { account, events: hits };
  } });
  const existing = open();
  await existing.setEnabled(true, true);
  await existing.tick();
  existing.stop();
  assert.equal(mock.requests.length, 1);
  const before = db.prepare("SELECT digest FROM work_seen WHERE user_id='test'").get()!;
  const note = notes.listByDate('test', mock.day)[0].note_id;
  // 复现旧版已扫到历史起点、实际漏掉本人 TEXT 的状态。保留已有手账和去重记录。
  db.prepare('INSERT OR REPLACE INTO work_lark_cursor VALUES(?,?,?,?,?)').run('test', account, first, mock.now, day);
  db.prepare('INSERT INTO work_lark_cursor VALUES(?,?,?,?,?)').run('other', 'other-account', first, mock.now, day);
  const saved = (id = 'test') => db.prepare('SELECT * FROM work_lark_cursor WHERE user_id=?').get(id)!;
  const legacy = saved(), other = saved('other');
  hits.push({ ...old, time: mock.now - 2000, user: '需要试印' });
  // 模拟手账已写、提交游标时崩溃。下一次仍须重新核对旧窗口。
  db.exec("CREATE TEMP TRIGGER fail_cursor BEFORE INSERT ON work_lark_cursor BEGIN SELECT RAISE(ABORT,'模拟中断'); END");
  const interrupted = open();
  await interrupted.tick();
  interrupted.stop();
  db.exec('DROP TRIGGER fail_cursor');
  assert.deepEqual(saved(), legacy);
  assert.deepEqual(windows[1], { start: mock.now - day, end: mock.now, account });
  assert.equal(mock.requests.length, 2);
  const sent = mock.requests[1].messages[1].content;
  assert.match(sent, /需要试印/);
  assert.doesNotMatch(sent, /已核对画册尺寸/);
  assert.match(noteView(notes.get('test', note)!).plainText, /深蓝.*\n.*等待试印/);
  const restored = open();
  await restored.tick();
  restored.stop();
  assert.deepEqual(windows[2], windows[1]);
  assert.equal(saved().account, 'search-v2:' + account);
  assert.equal(saved().oldest, mock.now - day);
  assert.deepEqual(saved('other'), other);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM work_seen WHERE user_id='test'").get()!.n, 2);
  assert.ok(db.prepare("SELECT 1 FROM work_seen WHERE user_id='test' AND digest=?").get(before.digest));
  assert.equal(notes.listByDate('test', mock.day).length, 1);
  const resumed = open();
  await resumed.tick();
  assert.deepEqual(windows[3], { start: mock.now - 3 * day, end: mock.now - day, account });
  assert.equal(mock.requests.length, 2);
});

test('飞书重扫前拒绝切换旧账号，不因登录失败、网络失败或停用覆盖旧进度', async t => {
  const { createWorkLarkSync } = await import('../src/work-lark-sync.ts');
  const { db, mock } = await fixture(t);
  const original = 'a'.repeat(64);
  createWorkLarkSync(db, 'test', async () => ({ events: [] }));
  db.prepare('INSERT INTO work_lark_cursor VALUES(?,?,?,?,?)').run('test', original, mock.now - minute, mock.now, minute);
  const previous = db.prepare('SELECT * FROM work_lark_cursor').get();
  let active = true;
  const sync = createWorkLarkSync(db, 'test', async p => {
    assert.equal(p.account, original);
    return { events: [event(mock.day)], account: 'b'.repeat(64) };
  });
  assert.deepEqual(await sync.collect(mock.now, () => active), []);
  sync.complete();
  assert.equal(sync.issue(), 'unavailable');
  assert.equal(sync.due(), mock.now + 15 * minute);
  const interrupted = createWorkLarkSync(db, 'test', async () => {
    active = false;
    return { events: [], account: original };
  });
  await interrupted.collect(mock.now, () => active);
  interrupted.complete();
  const failed = createWorkLarkSync(db, 'test', async () => { throw Error('断网'); });
  await failed.collect(mock.now, () => true);
  failed.complete();
  assert.equal(failed.issue(), 'retry');
  assert.deepEqual(db.prepare('SELECT * FROM work_lark_cursor').get(), previous);
});

test('飞书断网按分钟重试三次，持续失败等十五分钟；成功重置，历史扫完每小时检查', async t => {
  const { createWorkLarkSync } = await import('../src/work-lark-sync.ts');
  const { db } = await fixture(t);
  let time = Date.UTC(2016, 0, 2, 12), calls = 0, offline = true;
  const sync = createWorkLarkSync(db, 'test', async () => {
    calls++;
    if (offline) return { events: [], issue: 'retry' };
    return { events: [], account: 'a'.repeat(64) };
  });
  for (const wait of [1, 1, 1, 15, 15]) {
    await sync.collect(time, () => true);
    sync.complete();
    assert.equal(sync.due(), time + wait * minute);
    const before = calls;
    time = sync.due();
    await sync.collect(time - 1, () => true);
    assert.equal(calls, before);
  }
  assert.equal(db.prepare('SELECT * FROM work_lark_cursor').get(), undefined);
  offline = false;
  await sync.collect(time, () => true);
  sync.complete();
  assert.equal(sync.pending(), true);
  assert.equal(sync.due(), time + minute);
  await sync.collect(time + minute, () => true);
  sync.complete();
  assert.equal(sync.pending(), false);
  assert.equal(sync.issue(), undefined);
  assert.equal(sync.due(), time + 60 * minute);
  await sync.collect(sync.due() - 1, () => true);
  assert.equal(calls, 7);
  time = sync.due();
  offline = true;
  await sync.collect(time, () => true);
  assert.equal(sync.due(), time + minute);
  offline = false;
  await sync.collect(time + minute, () => true);
  sync.complete();
  assert.equal(sync.due(), time + 61 * minute);
  assert.equal(calls, 9);
});

test('飞书旧组一直被模型拒绝时仍按小时收新消息，旧组恢复后从原窗口补扫且不重发', async t => {
  const { db, mock, create } = await fixture(t);
  const start = mock.now, account = 'a'.repeat(64);
  mock.events = [];
  const old = { source: 'lark' as const, time: start - minute, selfSent: true, project: '飞书', user: '已核对画册尺寸' };
  const hits = [old, { ...old, time: start + 30 * minute, user: '需要试印' }];
  const windows: Array<{ start: number; end: number; account?: string }> = [];
  const app = create({ lark: async ({ start, end, account: bound }: typeof windows[number]) => {
    windows.push({ start, end, account: bound });
    return { account, events: hits };
  } });
  const saved = () => db.prepare("SELECT newest FROM work_lark_cursor WHERE user_id='test'").get()?.newest;
  const tick = async (minutes: number) => { mock.now = start + minutes * minute; await app.tick(); };
  await app.setEnabled(true, true);
  mock.fail = 'rejected';
  await tick(0);
  await tick(59);
  assert.equal(app.read().status.issue, 'rejected');
  assert.equal(windows.length, 1);
  assert.equal(saved(), undefined);
  mock.fail = '';
  mock.events = [event(mock.day)];
  await tick(60);
  assert.deepEqual(windows[1], { start: start - 10 * minute, end: mock.now, account });
  const fresh = mock.requests.at(-1).messages[1].content;
  assert.match(fresh, /需要试印/);
  assert.match(fresh, /水彩画/);
  assert.doesNotMatch(fresh, /画册尺寸/);
  assert.equal(app.read().status.notes, 2);
  assert.equal(saved(), undefined);
  await tick(74);
  assert.match(mock.requests.at(-1).messages[1].content, /画册尺寸/);
  assert.equal(saved(), start);
  const count = mock.requests.length;
  await tick(75);
  assert.deepEqual(windows[2], { start: start - 10 * minute, end: mock.now, account });
  assert.equal(saved(), mock.now);
  assert.equal(mock.requests.length, count);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM work_seen WHERE user_id='test'").get()!.n, 3);
});

test('飞书等待写入时，近期补查遇断网、换号、缺页或停用都不收片段，不缩短间隔或推进旧进度', async t => {
  const { createWorkLarkSync } = await import('../src/work-lark-sync.ts');
  const { db, mock } = await fixture(t);
  const account = 'a'.repeat(64), hour = 60 * minute;
  let calls = 0, active = true;
  const sync = createWorkLarkSync(db, 'test', async p => {
    calls++;
    if (calls === 1) return { events: [], account };
    assert.equal(p.account, account);
    assert.equal(p.end - p.start, 70 * minute);
    const msg = { source: 'lark' as const, time: p.end - minute, selfSent: true, project: '飞书', user: '准备试印' };
    if (calls === 2) throw Error('模拟断线');
    if (calls === 3) return { events: [msg], account: 'b'.repeat(64) };
    if (calls === 4) return { events: [msg], account, issue: 'partial' };
    if (calls === 5) active = false;
    return { events: [msg, { ...msg, time: p.end }, { ...msg, time: p.start - 1 }], account };
  });
  await sync.collect(mock.now, () => true);
  for (const [i, expected] of ['retry', 'unavailable', 'partial', 'partial', undefined].entries()) {
    active = true;
    const due = mock.now + (i + 1) * hour;
    assert.equal(sync.due(), due);
    await sync.collect(due - 1, () => active);
    assert.equal(calls, i + 1);
    const events = await sync.collect(due, () => active);
    assert.equal(events.length, expected ? 0 : 1);
    assert.equal(sync.issue(), expected);
    assert.equal(db.prepare('SELECT * FROM work_lark_cursor').get(), undefined);
  }
  sync.complete();
  assert.equal(db.prepare('SELECT newest FROM work_lark_cursor').get()!.newest, mock.now);
});

test('飞书窗口按完整进度入库，超限切半，重启续读，不切换账号，不永久跳过旧记录', async t => {
  const { createWorkLarkSync } = await import('../src/work-lark-sync.ts');
  const { db, mock } = await fixture(t);
  const account = 'a'.repeat(64);
  const intervals: number[][] = [];
  const open = () => createWorkLarkSync(db, 'test', async p => {
    assert.equal(p.account, intervals.length ? account : undefined);
    intervals.push([p.start, p.end]);
    if (intervals.length === 1) return { events: [], account, issue: 'partial' };
    return { events: [], account };
  });
  const sync = open();
  await sync.collect(mock.now, () => true);
  assert.equal(sync.issue(), 'partial');
  await sync.collect(mock.now + minute, () => true);
  assert.equal(intervals[1][1] - intervals[1][0], 12 * 3600000);
  assert.equal(db.prepare('SELECT * FROM work_lark_cursor').get(), undefined);
  sync.complete();
  const restart = open();
  await restart.collect(mock.now + 2 * minute, () => true);
  restart.complete();
  assert.ok(intervals[2][0] <= intervals[1][1]);
  await restart.collect(mock.now + 3 * minute, () => true);
  restart.complete();
  assert.equal(intervals[3][1], intervals[1][0]);
  const previous = db.prepare('SELECT * FROM work_lark_cursor').get();
  const other = createWorkLarkSync(db, 'test', async p => ({ account: 'b'.repeat(64), events: [event(mock.day)] }));
  assert.deepEqual(await other.collect(mock.now + 4 * minute, () => true), []);
  other.complete();
  assert.deepEqual(db.prepare('SELECT * FROM work_lark_cursor').get(), previous);
  assert.equal(other.issue(), 'unavailable');
  assert.equal(other.due(), mock.now + 19 * minute);
});

test('含自动贴的日历整理也不转发给后来更换的网关，原有普通整理保留', async t => {
  const { createModelRuntime } = await import('../src/model.ts');
  const { root } = await fixture(t);
  let calls = 0;
  const model = createModelRuntime({ root, fetchImpl: async () => { calls++; throw Error('仅统计'); } });
  await savePersonalModel(root, { ...provider, baseUrl: 'https://example.invalid/v1', apiKey: 'test-other' });
  const input = { draft: '模拟测试手账', date: '2026-12-05' };
  assert.equal(await model.summarize({ ...input, journal: true }), null);
  assert.equal(calls, 0);
  await model.summarize(input);
  assert.equal(calls, 1);
});
