import { languageRule, saveReviewLanguage } from '../src/review-language.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { normalizeStructure } from '../src/card.ts';
import type { ReviewFailure } from '../src/model.ts';
import { NoteReview } from '../src/note-review.ts';
import { NoteStore, PLAIN_TEA_COLOR, SKETCH_COLOR, TEA_COLOR } from '../src/notes.ts';
import { DouBearStore } from '../src/store.ts';

const yesterday = '2026-11-11';
const today = '2026-11-12';
const todayKey = () => today;
const planId = `daily-plan-${today}`;
const rawId = 'yesterday-original';
const result = (text: string) => ({ summary: text, carry: '', structure: normalizeStructure({ overview: text, todos: [text] }, [])! });

test('纪要只保留形状合法的流程和表格，缺失的单元格保持空白', () => {
  const card = normalizeStructure({
    flows: [{ title: '流程', steps: ['导出', '检查'] }, { title: '缺步骤', steps: ['检查'] }],
    comparisons: [{ title: '方案对比', columns: ['项目', '方案 A', '方案 B'],
      rows: [['导出', '手动', ''], ['长度不符', '跳过']] }],
  }, []);
  assert.deepEqual(card?.flows, [{ title: '流程', steps: ['导出', '检查'] }]);
  assert.deepEqual(card?.comparisons?.[0].rows, [['导出', '手动', '']]);
});

async function fixture(t: Parameters<Parameters<typeof test>[1]>[0]) {
  const root = await mkdtemp(join(tmpdir(), 'doubear-review-'));
  const db = new DouBearStore(root);
  t.after(async () => { db.close(); await rm(root, { recursive: true, force: true }); });
  const notes = new NoteStore(db.db);
  for (const [noteId, workDate, body] of [[rawId, yesterday, '第一版原稿'], [planId, today, '']]) {
    notes.create('alice', { opId: randomUUID(), noteId, workDate, body, formatVersion: 1, placement: {} });
  }
  const edit = (noteId: string, body: string) => notes.saveBody('alice', {
    opId: randomUUID(), noteId, baseRev: 1, body, formatVersion: 1,
  });
  return { db: db.db, notes, edit };
}

test('整理过程中补传改变原稿，丢弃旧输出并保留用户已写的规划', async (t) => {
  const { db, notes, edit } = await fixture(t);
  const { promise, resolve } = Promise.withResolvers<void>();
  let calls = 0;
  const review = new NoteReview(db, notes, async ({ draft }) => {
    if (++calls === 1) await promise;
    return result(draft);
  }, () => true);
  const running = review.tick(todayKey);
  assert.equal(review.read('alice', yesterday).status, 'running');
  edit(rawId, '晚到的原稿');
  edit(planId, '我自己先写了今天的规划');
  resolve();
  await running;
  assert.equal(review.read('alice', yesterday).status, 'pending');
  await review.tick(todayKey);
  const finished = review.read('alice', yesterday);
  assert.equal(finished.result?.summary, '晚到的原稿');
  assert.deepEqual(finished.sources?.notes, [{ noteId: rawId, revision: 2, text: '晚到的原稿' }]);
  assert.equal(notes.get('alice', planId)?.body, '我自己先写了今天的规划');
  assert.equal(review.read('bob', yesterday).status, 'pending');
  assert.equal(calls, 2);
});

test('模型失败保留快照，重启后按原日期补做，规划只填一次', async (t) => {
  const { db, notes } = await fixture(t);
  let time = 100_000;
  let calls = 0;
  const unavailable = new NoteReview(db, notes, async () => { calls++; return null; }, () => true, () => time);
  await unavailable.tick(todayKey);
  assert.equal(unavailable.read('alice', yesterday).status, 'pending');
  const restarted = new NoteReview(db, notes, async () => { calls++; return result('继续跟进'); }, () => true, () => time);
  await restarted.tick(todayKey);
  assert.equal(calls, 1);
  time += 61_000;
  await restarted.tick(todayKey);
  await restarted.tick(todayKey);
  assert.equal(calls, 2);
  assert.equal(restarted.read('alice', yesterday).status, 'ready');
  assert.equal(notes.get('alice', planId)?.body, '昨天留下的：\n继续跟进');
  assert.equal(notes.get('alice', planId)?.content_rev, 2);
  assert.equal(notes.get('alice', rawId)?.body, '第一版原稿');
});

test('今天的阶段整理等待同一份结果，复用快照，不写正式整理或规划', async (t) => {
  const { db, notes, edit } = await fixture(t);
  const dayNote = 'today-manual-note';
  notes.create('alice', { opId: randomUUID(), noteId: dayNote, workDate: today, body: '先排查问题，再记录结论', formatVersion: 1, placement: {} });
  let calls = 0;
  const review = new NoteReview(db, notes, async ({ draft, date }) => {
    assert.equal(date, today);
    calls++;
    return result(draft);
  }, () => true);
  const [first, concurrent] = await Promise.all([review.preview('alice', today, todayKey), review.preview('alice', today, todayKey)]);
  assert.deepEqual(first, concurrent);
  assert.equal(first.status, 'ready');
  assert.equal(calls, 1);
  assert.deepEqual(await review.preview('alice', today, todayKey), first);
  assert.equal(review.readPreview('bob', today).status, 'pending');
  assert.equal(review.read('alice', today).status, 'pending');
  assert.equal(notes.get('alice', planId)?.body, '');
  edit(dayNote, '问题已修复，等待验收');
  await review.preview('alice', today, todayKey);
  assert.equal(calls, 2);
});

test('起始贴的记忆唤起：没有线头时只引一句以前同一天写过的原话', async (t) => {
  const { db, notes } = await fixture(t);
  const weekAgo = '2026-11-05';
  notes.create('alice', { opId: randomUUID(), noteId: 'week-ago-note', workDate: weekAgo, body: '海边的风很大\n这一行太长了'.padEnd(80, '啊'), formatVersion: 1, placement: {} });
  const review = new NoteReview(db, notes, async () => {
    return { summary: '记了一点', carry: '', structure: normalizeStructure({ overview: '记了一点' }, [])! };
  }, () => true);
  await review.tick(todayKey);
  assert.equal(notes.get('alice', planId)?.body, '一周前的今天，你写过：「海边的风很大」');
});

test('起始贴的记忆唤起：以前没有可引的话、也没有线头时，起始贴保持空白', async (t) => {
  const { db, notes } = await fixture(t);
  const review = new NoteReview(db, notes, async () => ({ summary: '记了一点', carry: '', structure: normalizeStructure({ overview: '记了一点' }, [])! }), () => true);
  await review.tick(todayKey);
  assert.equal(notes.get('alice', planId)?.body, '');
});

test('纪要式整理：按主题分点，旧字段由主题推出来，同一条不在几处各写一遍', () => {
  const card = normalizeStructure({
    topics: [
      { title: '笔记项目', items: [{ kind: 'done', text: '桌面贴能调大小' }, { kind: 'decision', text: '设置收进「⋯」' }, { kind: 'odd', text: '没认出的类别当事实' }],
        flow: ['电脑端', '手机端'], table: { columns: ['方案', '代价'], rows: [['甲', '慢'], ['缺一格']] } },
      { title: '练习输入', items: [{ kind: 'todo', text: '个人画像总结（上周 7 延期）' }, { kind: 'memo', text: '二阶效应' }], flow: ['只有一步'] },
      { title: '空主题', items: [] },
    ],
    tags: ['学习', '笔记项目'],
  }, []);
  assert.equal(card?.topics?.length, 2, '空主题丢掉');
  assert.equal(card?.topics?.[0].items[2].kind, 'fact');
  assert.equal(card?.topics?.[1].flow, undefined, '只有一步不算流程');
  assert.deepEqual(card?.todos, ['个人画像总结（上周 7 延期）']);
  assert.deepEqual(card?.points, [{ text: '设置收进「⋯」', tags: ['笔记项目'] }]);
  assert.deepEqual(card?.memories, ['二阶效应']);
  assert.deepEqual(card?.tags, ['笔记项目', '练习输入', '学习']);
  assert.deepEqual(card?.flows, [{ title: '笔记项目', steps: ['电脑端', '手机端'] }]);
  assert.deepEqual(card?.comparisons, [{ title: '笔记项目', columns: ['方案', '代价'], rows: [['甲', '慢']] }]);
  assert.equal(card?.overview, '', '不额外总结');
});

test('纪要式整理：起始贴线头取还要做的和想记住的；马克笔重点用【】交给模型', async (t) => {
  const { db, notes } = await fixture(t);
  notes.create('alice', { opId: randomUUID(), noteId: 'marked-note', workDate: yesterday, formatVersion: 2, placement: {},
    body: JSON.stringify({ version: 2, text: '先写纪要\n重点在这里', marks: { v: 1, hl: { 1: [[0, 2]] } }, images: [] }) });
  const drafts: string[] = [];
  const review = new NoteReview(db, notes, async ({ draft }) => {
    drafts.push(draft);
    return { summary: '', carry: '', structure: normalizeStructure({ topics: [{ title: '纪要', items: [
      { kind: 'done', text: '写完了' }, { kind: 'todo', text: '接着验证' }, { kind: 'memo', text: '记住这个' }, { kind: 'fact', text: '一件事实' },
    ] }] }, [])! };
  }, () => true);
  await review.tick(todayKey);
  assert.ok(drafts[0].includes('先写纪要\n【重点】在这里'), drafts[0]);
  assert.equal(notes.get('alice', planId)?.body, '昨天留下的：\n接着验证\n记住这个');
});

test('分区回形针不触发整理，也不向模型提供标题或原始 JSON', async t => {
  const { db, notes } = await fixture(t);
  notes.setDeleted('alice', { opId: randomUUID(), noteId: rawId, deleted: true });
  const created = notes.create('alice', { opId: randomUUID(), noteId: 'section-clip', workDate: yesterday, formatVersion: 1,
    placement: { color: '#fff4ca' }, body: JSON.stringify({ v: 1, kind: 'clip', title: '随手一夹', color: 0 }) });
  assert.ok('created' in created && created.created);
  const drafts: string[] = [];
  const review = new NoteReview(db, notes, async ({ draft }) => { drafts.push(draft); return result(draft); }, () => true);
  await review.tick(todayKey);
  assert.deepEqual(drafts, []);
  notes.create('alice', { opId: randomUUID(), noteId: 'plain-note', workDate: yesterday, formatVersion: 1, placement: {}, body: '写了一点' });
  await review.tick(todayKey);
  assert.match(drafts[0], /写了一点/);
  assert.doesNotMatch(drafts[0], /随手一夹|clip/);
});

test('每日整理分开汇总喝水、喝茶和奶茶，保留各自的计量单位', async (t) => {
  const { db, notes } = await fixture(t);
  notes.create('alice', { opId: randomUUID(), noteId: 'plain-note', workDate: yesterday, formatVersion: 1, placement: {}, body: '写了一点' });
  notes.create('alice', { opId: randomUUID(), noteId: `water-${yesterday}`, workDate: yesterday, formatVersion: 1,
    placement: { color: '#cfe8f4' }, body: ['09:10', '10:32', '11:05', '13:40', '15:00', '16:20', '17:45', '18:30'].join('\n') });
  notes.create('alice', { opId: randomUUID(), noteId: `plaintea-${yesterday}`, workDate: yesterday, formatVersion: 1,
    placement: { color: PLAIN_TEA_COLOR }, body: '09:20\n\n14:25\n16:10' });
  notes.create('alice', { opId: randomUUID(), noteId: `tea-${yesterday}`, workDate: yesterday, formatVersion: 1,
    placement: { color: TEA_COLOR }, body: '16:50' });
  const drafts: string[] = [];
  const review = new NoteReview(db, notes, async ({ draft }) => { drafts.push(draft); return result(draft); }, () => true);
  await review.tick(todayKey);
  assert.ok(drafts[0].includes('喝水 1.6L（8 瓶）'), drafts[0]);
  assert.ok(drafts[0].includes('喝茶 0.9L（3 杯）'), drafts[0]);
  assert.ok(drafts[0].includes('奶茶 1 杯（约 30g 糖）'), drafts[0]);
  assert.doesNotMatch(drafts[0], /10:32|14:25|16:50/, '时间不交给模型');
});

test('过去的日子手动再理一次：没理出来旧的留着，理出来才换；不回填已写过的起始贴，后台不再重理', async (t) => {
  const { db, notes, edit } = await fixture(t);
  let answer: string | null = '第一份';
  let calls = 0;
  const review = new NoteReview(db, notes, async () => { calls++; return answer ? result(answer) : null; }, () => true);
  edit(planId, '我已经在今天写字了');
  await review.tick(todayKey);
  assert.equal(review.read('alice', yesterday).result?.summary, '第一份');
  answer = null;
  assert.equal(await review.rerun('alice', yesterday), 'failed');
  assert.equal(review.read('alice', yesterday).result?.summary, '第一份', '没理出来，原来那份还在');
  answer = '第二份';
  const [first, concurrent] = await Promise.all([review.rerun('alice', yesterday), review.rerun('alice', yesterday)]);
  assert.deepEqual([first, concurrent], ['ready', 'ready']);
  assert.equal(calls, 3, '同时点两次只理一遍');
  assert.equal(review.read('alice', yesterday).result?.summary, '第二份');
  await review.tick(todayKey);
  assert.equal(calls, 3, '原稿没变，后台不再重理');
  assert.equal(notes.get('alice', planId)?.body, '我已经在今天写字了');
  assert.equal(await review.rerun('alice', '2026-11-01'), 'empty');
  const unconfigured = new NoteReview(db, notes, async () => result('不该调用'), () => false);
  assert.equal(await unconfigured.rerun('alice', yesterday), 'unconfigured');
});

test('整理写法换代后，今天的整理即使原稿没变也重新整理一次', async (t) => {
  const { db, notes } = await fixture(t);
  notes.create('alice', { opId: randomUUID(), noteId: 'today-note', workDate: today, body: '今天写了一点', formatVersion: 1, placement: {} });
  // 旧写法存下的今天整理：键只按原稿算。
  const source = JSON.stringify({ notes: [{ noteId: 'today-note', revision: 1, text: '今天写了一点' }], photos: [] });
  const { createHash } = await import('node:crypto');
  db.prepare('INSERT INTO note_review_previews VALUES (?, ?, ?, ?, ?)').run('alice', today,
    createHash('sha256').update(source).digest('hex'), JSON.stringify(result('旧写法')), new Date().toISOString());
  let calls = 0;
  const review = new NoteReview(db, notes, async ({ draft }) => { calls++; return result(draft); }, () => true);
  const fresh = await review.preview('alice', today, todayKey);
  assert.equal(calls, 1);
  assert.equal(fresh.status === 'ready' && fresh.result.summary, '今天写了一点');
});

const reviewRow = (db: DouBearStore['db'], user: string, date: string) => db.prepare(
  'SELECT attempts, retry_at, result_json FROM note_daily_reviews WHERE user_id = ? AND work_date = ?',
).get(user, date) as { attempts: number; retry_at: number; result_json: string | null };

test('一直失败正好调 5 次，间隔 1、5、15、60 分钟，第 6 次不调；空的一天和没配好都不计', async (t) => {
  const { db, notes } = await fixture(t);
  notes.create('bob', { opId: randomUUID(), noteId: 'empty-bob', workDate: yesterday, body: '', formatVersion: 1, placement: {} });
  let time = 1_000_000;
  let calls = 0;
  const review = new NoteReview(db, notes, async () => { calls++; return null; }, () => true, () => time);
  const waits = [1, 5, 15, 60].map((minutes) => minutes * 60_000);
  for (let i = 0; i < 4; i++) {
    await review.tick(todayKey);
    assert.equal(calls, i + 1, `第 ${i + 1} 次应该调`);
    const row = reviewRow(db, 'alice', yesterday);
    assert.equal(row.attempts, i + 1);
    assert.equal(row.retry_at, time + waits[i]);
    await review.tick(todayKey);
    assert.equal(calls, i + 1, '没到点不再调');
    time = row.retry_at;
  }
  await review.tick(todayKey);
  assert.equal(calls, 5);
  const stopped = reviewRow(db, 'alice', yesterday);
  assert.equal(stopped.attempts, 5);
  assert.equal(stopped.retry_at, 0);
  time += 24 * 60 * 60_000;
  await review.tick(todayKey);
  assert.equal(calls, 5, '第 6 次不调');
  await review.tick(todayKey, { ignoreWait: true });
  assert.equal(calls, 5, '检核按钮到了上限也不再调');
  assert.equal(reviewRow(db, 'bob', yesterday).attempts, 0, '空的一天不计次数');
  assert.equal(calls, 5, '空的一天不调模型');

  let skipped = 0;
  const off = new NoteReview(db, notes, async () => { skipped++; return null; }, () => false, () => time);
  await off.tick(todayKey);
  assert.equal(skipped, 0, '没配好不调、不计次数');
});

test('启用订阅恢复后接着补旧版已停日期，每轮最多四天，跳过成功、空白、今天和其他账号', async t => {
  const { db, notes } = await fixture(t);
  const add = (user: string, workDate: string, body: string) =>
    notes.create(user, { opId: randomUUID(), noteId: 'paper-' + workDate, workDate, body, formatVersion: 1, placement: {} });
  for (const d of ['10', '09', '08', '07', '06']) add('alice', '2026-11-' + d, '手账记录');
  add('alice', '2026-11-05', '');
  add('alice', today, '今天先不整理');
  add('bob', yesterday, '别的账号');
  const old = new NoteReview(db, notes, async ({ draft }) => draft === '第一版原稿' ? result('已经理过') : null, () => true);
  await old.tick(todayKey);
  await old.tick(todayKey);
  db.prepare('UPDATE note_daily_reviews SET attempts=5, retry_at=0 WHERE attempts>0').run();
  let enabled = false;
  const calls: string[] = [];
  const review = new NoteReview(db, notes, async ({ date }) => {
    calls.push(date);
    return result(date);
  }, () => true, Date.now, () => enabled ? 'alice' : undefined);
  await review.tick(todayKey);
  await review.tick(todayKey);
  assert.deepEqual(review.read('alice', '2026-11-10'), { status: 'pending', stopped: true, attempts: 5 });
  assert.deepEqual(review.read('alice', '2026-11-05'), { status: 'pending', empty: true });
  assert.deepEqual(review.read('alice', '2026-11-04'), { status: 'pending' });
  assert.deepEqual(calls, []);
  enabled = true; // 模型在库外变动，无新记录也必须使快路径缓存失效。
  assert.deepEqual(review.read('alice', '2026-11-10'), { status: 'pending' });
  await review.tick(todayKey);
  assert.deepEqual(calls, ['2026-11-10', '2026-11-09', '2026-11-08', '2026-11-07']);
  await review.tick(todayKey);
  await review.tick(todayKey);
  assert.deepEqual(calls, ['2026-11-10', '2026-11-09', '2026-11-08', '2026-11-07', '2026-11-06']);
  assert.equal(review.read('alice', yesterday).result?.summary, '已经理过');
  assert.equal(review.read('bob', yesterday).stopped, true);
});

test('订阅失败第 5 次起每 24 小时只自动再试一次，重启和空闲缓存不提前或漏掉到期日', async t => {
  const { db, notes } = await fixture(t);
  let time = 1_000_000, calls = 0, succeed = false;
  const start = () => new NoteReview(db, notes, async ({ onFailure }) => {
    calls++;
    if (succeed) return result('已补上');
    onFailure?.('timeout');
    return null;
  }, () => true, () => time, () => 'alice');
  let review = start();
  for (const [i, minutes] of [1, 5, 15, 60, 1440, 1440].entries()) {
    await review.tick(todayKey);
    assert.equal(calls, i + 1);
    const retryAt = time + minutes * 60_000;
    const waiting = { status: 'pending', attempts: i + 1, retryAt };
    assert.deepEqual(review.read('alice', yesterday), { ...waiting, issue: 'timeout' });
    if (i === 4) {
      review = start();
      assert.deepEqual(review.read('alice', yesterday), waiting, '重启保留时间和次数，原因不落盘');
    }
    await review.tick(todayKey);
    time = retryAt - 1;
    await review.tick(todayKey);
    assert.equal(calls, i + 1);
    time++;
  }
  succeed = true;
  await review.tick(todayKey);
  await review.tick(todayKey);
  assert.equal(calls, 7);
  assert.equal(review.read('alice', yesterday).status, 'ready');
  assert.equal(review.read('alice', yesterday).issue, undefined);
});

test('额度查询失败等 15 分钟，用量受限等 60 分钟，两者不计失败，修改来源和重置时清掉原因', async t => {
  const { db, notes, edit } = await fixture(t);
  let time = 1_000_000, calls = 0;
  let issue: ReviewFailure = 'quota';
  const review = new NoteReview(db, notes, async ({ onFailure }) => {
    calls++;
    onFailure?.(issue);
    return null;
  }, () => true, () => time, () => 'alice');
  for (const [reason, wait, attempts] of [['quota', 15, 0], ['request', 1, 1], ['limited', 60, 1], ['format', 5, 2]] as const) {
    issue = reason;
    await review.tick(todayKey);
    const retryAt = time + wait * 60_000;
    assert.deepEqual(review.read('alice', yesterday), { status: 'pending', issue, attempts, retryAt });
    const before = calls;
    time = retryAt - 1;
    await review.tick(todayKey);
    assert.equal(calls, before);
    time++;
  }
  edit(rawId, '补写了进展');
  assert.deepEqual(review.read('alice', yesterday), { status: 'pending' });
  await review.tick(todayKey);
  assert.equal(review.read('alice', yesterday).attempts, 1);
  review.clearAutoRetry('alice');
  assert.deepEqual(review.read('alice', yesterday), { status: 'pending' });
  assert.equal(calls, 5);
});

test('同一账号批量补算遇额度暂停只查一次，其他账号和手动整理独立，到点后自动恢复', async t => {
  const { db, notes } = await fixture(t);
  let time = 1_000_000;
  const older = '2026-11-10';
  for (const user of ['alice', 'bob']) notes.create(user, {
    opId: randomUUID(), noteId: 'older', workDate: older, body: user, formatVersion: 1, placement: {},
  });
  const calls: string[] = [];
  const review = new NoteReview(db, notes, async ({ draft, onFailure }) => {
    calls.push(draft);
    if (calls.length !== 1) return result('完成');
    onFailure?.('limited');
    return null;
  }, () => true, () => time, () => 'alice');
  await review.tick(todayKey);
  await review.tick(todayKey);
  assert.deepEqual(calls, ['第一版原稿', 'bob']);
  assert.equal(await review.rerun('alice', older), 'ready');
  time += 60 * 60_000 - 1;
  await review.tick(todayKey);
  assert.deepEqual(calls, ['第一版原稿', 'bob', 'alice']);
  time++;
  await review.tick(todayKey);
  assert.deepEqual(calls, ['第一版原稿', 'bob', 'alice', '第一版原稿']);
  assert.equal(review.read('alice', yesterday).status, 'ready');
});

test('手动和后台同时要理同一天，谁先开始都只发一次，手动失败仍能由后台接手', async t => {
  const { db, notes, edit } = await fixture(t);
  let calls = 0;
  const pending = Promise.withResolvers<void>();
  const review = new NoteReview(db, notes, async () => {
    if (++calls === 1) { await pending.promise; return null; }
    return result('完成');
  }, () => true);
  const manual = review.rerun('alice', yesterday);
  await review.tick(todayKey);
  assert.equal(calls, 1);
  pending.resolve();
  assert.equal(await manual, 'failed');
  await review.tick(todayKey);
  assert.equal(calls, 2);
  edit(rawId, '有新内容');
  const automatic = review.tick(todayKey);
  assert.equal(await review.rerun('alice', yesterday), 'running');
  await automatic;
  assert.equal(calls, 3);
  assert.equal(review.read('alice', yesterday).status, 'ready');
});

test('修改模型不释放在途租约，成功结果沿用，旧配置的失败不阻塞新配置', async t => {
  const { db, notes, edit } = await fixture(t);
  let calls = 0;
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  const review = new NoteReview(db, notes, async ({ onFailure }) => {
    if (++calls === 1) { await first.promise; return result('首次已完成'); }
    if (calls === 2) { await second.promise; onFailure?.('request'); return null; }
    return result('已重试');
  }, () => true, Date.now, () => 'alice');
  const running = review.tick(todayKey);
  review.clearAutoRetry('alice');
  const other = new NoteReview(db, notes, async () => { calls++; return null; }, () => true);
  await other.tick(todayKey);
  assert.equal(calls, 1);
  assert.deepEqual(review.read('alice', yesterday), { status: 'running' });
  first.resolve();
  await running;
  await review.tick(todayKey);
  assert.equal(calls, 1);
  assert.equal(review.read('alice', yesterday).result?.summary, '首次已完成');
  edit(rawId, '需要重新整理');
  const changed = review.tick(todayKey);
  review.clearAutoRetry('alice');
  second.resolve();
  await changed;
  assert.deepEqual(review.read('alice', yesterday), { status: 'pending' });
  await review.tick(todayKey);
  assert.equal(calls, 3);
  assert.equal(review.read('alice', yesterday).result?.summary, '已重试');
});

test('原稿变了，失败次数归零；次数清掉之后不用再等就能试', async (t) => {
  const { db, notes, edit } = await fixture(t);
  let time = 5_000_000;
  let calls = 0;
  const review = new NoteReview(db, notes, async () => { calls++; return null; }, () => true, () => time);
  await review.tick(todayKey);
  time += 60_000;
  await review.tick(todayKey);
  assert.equal(calls, 2);
  assert.equal(reviewRow(db, 'alice', yesterday).attempts, 2);
  edit(rawId, '原稿变了');
  await review.tick(todayKey);
  assert.equal(calls, 3, '还在 5 分钟的等待里，但原稿变了，马上按新的再试');
  assert.equal(reviewRow(db, 'alice', yesterday).attempts, 1, '新原稿从 0 开始，这一次失败记成 1');

  review.clearAutoRetry();
  await review.tick(todayKey);
  assert.equal(calls, 4, '清掉等待之后马上再试');
  assert.equal(reviewRow(db, 'alice', yesterday).attempts, 1);
});

test('手动再理一次不算次数，也不受上限；理好了后台不再调', async (t) => {
  const { db, notes } = await fixture(t);
  let time = 8_000_000;
  let answer: string | null = null;
  let calls = 0;
  const review = new NoteReview(db, notes, async () => { calls++; return answer ? result(answer) : null; }, () => true, () => time);
  await review.tick(todayKey);
  assert.equal(await review.rerun('alice', yesterday), 'failed');
  assert.equal(calls, 2);
  assert.equal(reviewRow(db, 'alice', yesterday).attempts, 1, '手动失败不记次数');
  assert.equal(reviewRow(db, 'alice', yesterday).result_json, null);
  answer = '手动这份';
  assert.equal(await review.rerun('alice', yesterday), 'ready');
  await review.tick(todayKey);
  assert.equal(calls, 3, '手动理好了，后台不再调');
});

test('旧库没有 attempts 列也能起来，已有的行默认 0', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'doubear-review-old-'));
  mkdirSync(join(root, 'data'), { recursive: true });
  const raw = new DatabaseSync(join(root, 'data', 'doubear.sqlite'));
  raw.exec(`CREATE TABLE note_daily_reviews (
    user_id TEXT NOT NULL,
    work_date TEXT NOT NULL,
    source_key TEXT NOT NULL,
    source_json TEXT NOT NULL,
    result_json TEXT,
    claim TEXT,
    retry_at INTEGER NOT NULL DEFAULT 0,
    filled_body TEXT,
    PRIMARY KEY (user_id, work_date)
  )`);
  raw.prepare('INSERT INTO note_daily_reviews (user_id, work_date, source_key, source_json) VALUES (?, ?, ?, ?)').run('alice', yesterday, 'old', '{}');
  raw.close();
  const store = new DouBearStore(root);
  t.after(async () => { store.close(); await rm(root, { recursive: true, force: true }); });
  const cols = store.db.prepare('PRAGMA table_info(note_daily_reviews)').all() as Array<{ name: string }>;
  assert.ok(cols.some((col) => col.name === 'attempts'));
  assert.equal(reviewRow(store.db, 'alice', yesterday).attempts, 0);
  const notes = new NoteStore(store.db);
  notes.create('alice', { opId: randomUUID(), noteId: rawId, workDate: yesterday, body: '旧库里的原稿', formatVersion: 1, placement: {} });
  notes.create('alice', { opId: randomUUID(), noteId: planId, workDate: today, body: '', formatVersion: 1, placement: {} });
  let calls = 0;
  const review = new NoteReview(store.db, notes, async () => { calls++; return result('补上了'); }, () => true);
  await review.tick(todayKey);
  assert.equal(calls, 1);
  assert.equal(review.read('alice', yesterday).status, 'ready');
});

test('只有标题的旧草图纸和空模板不进每日整理也不进记忆唤起', async (t) => {
  const { db, notes } = await fixture(t);
  notes.setDeleted('alice', { opId: randomUUID(), noteId: rawId, deleted: true });
  notes.create('alice', {
    opId: randomUUID(),
    noteId: 'sketch-yesterday-1',
    workDate: yesterday,
    body: JSON.stringify({ kind: 'sketch', v: 1, title: '手画流程', shapes: [], edges: [], strokes: [] }),
    formatVersion: 1,
    placement: { x: 60, y: 60, width: 640, height: 420, color: SKETCH_COLOR, z: 1 },
  });
  notes.create('alice', {
    opId: randomUUID(), noteId: 'empty-template', workDate: yesterday, formatVersion: 1, placement: { color: SKETCH_COLOR },
    body: JSON.stringify({ kind: 'sketch', v: 1, title: '本周计划', shapes: [
      { kind: 'text', tplRole: 'heading', text: '本周' }, { kind: 'rect', tplRole: 'label', tplGroup: 'g', text: '星期二' },
      { kind: 'text', tplRole: 'entry', tplGroup: 'g', text: '   ' }, { kind: 'text', tplRole: 'add', text: '添加一条' },
      { kind: 'text', tplRole: 'hint', text: '示例是去公园' }, { kind: 'text', text: '☐' },
    ], edges: [], strokes: [] }),
  });
  notes.create('alice', {
    opId: randomUUID(), noteId: 'empty-flow-template', workDate: yesterday, formatVersion: 1, placement: { color: SKETCH_COLOR },
    body: JSON.stringify({ kind: 'sketch', v: 1, title: '流程图',
      shapes: ['开始', '满足条件吗？', '处理方式一', '处理方式二', '结束', '第 6 步']
        .map((text, i) => ({ id: 'n' + i, kind: 'rect', tplGroup: 'flow-' + (i + 1), tplRole: 'step', text })),
      edges: [{ fromId: 'n1', toId: 'n2', label: '是' }], strokes: [] }),
  });
  let calls = 0;
  const review = new NoteReview(db, notes, async () => { calls++; return result('不该叫模型'); }, () => true);
  await review.tick(todayKey);
  assert.equal(calls, 0);
  assert.equal(await review.rerun('alice', yesterday), 'empty');
  assert.equal(notes.get('alice', planId)?.body, '');
});

test('卡片只改标题不算记录，改过的事项参与整理，保留的场景示例不入稿', async t => {
  const { db, notes, edit } = await fixture(t);
  const noteId = 'card-example';
  const card = (work: string) => JSON.stringify({ kind: 'sketch', v: 1, title: '我的摆摊周', shapes: [
    { kind: 'text', id: 'main', text: '自己的安排', sampleText: '我的摆摊周' },
    { kind: 'rect', id: 'a', text: work, sampleText: '交摊位定金' },
    { kind: 'rect', id: 'b', text: '印明信片', sampleText: '印明信片' },
  ], edges: [{ fromId: 'a', toId: 'b', label: '样例指向', sampleLabel: '样例指向' }], strokes: [] });
  notes.create('alice', { opId: randomUUID(), noteId, workDate: yesterday, formatVersion: 1,
    placement: { color: SKETCH_COLOR }, body: card('交摊位定金') });
  const drafts: string[] = [];
  const review = new NoteReview(db, notes, async input => { drafts.push(input.draft); return result(input.draft); }, () => true);
  await review.tick(todayKey);
  assert.deepEqual(review.read('alice', yesterday).sketchIds, []);
  edit(noteId, card('带小狗去洗澡'));
  await review.tick(todayKey);
  assert.deepEqual(review.read('alice', yesterday).sketchIds, [noteId]);
  assert.match(drafts.at(-1)!, /带小狗去洗澡/);
  assert.doesNotMatch(drafts.join(''), /摆摊周|交摊位定金|印明信片|样例指向/);
});

test('涂鸦板按分组和连线整理，忽略外观、素材和模板示例，视觉改动不会重理', async t => {
  const { db, notes, edit } = await fixture(t);
  const noteId = 'private-sketch-id';
  const body = (x: number, label: string) => JSON.stringify({ kind: 'sketch', v: 1, title: '涂鸦板', shapes: [
    { id: 'hd', kind: 'text', tplRole: 'heading', text: '春游' },
    { id: 'hd1', kind: 'rect', tplRole: 'label', tplGroup: 'private-group', text: '下午' },
    { id: 'hd2', kind: 'rect', tplRole: 'label', tplGroup: 'private-other', text: '空白栏目' },
    { id: 'private-a', kind: 'rect', tplRole: 'entry', tplGroup: 'private-group', text: '河边', x, y: 12345, color: '#abcdef' },
    { id: 'b', kind: 'ellipse', text: '公园' },
    { id: 'c', kind: 'text', text: '记得带午餐', tplGroup: 'private-group' },
    { id: 'd', kind: 'dashed', text: '游玩' },
    { id: 'e', kind: 'text', tplRole: 'hint', text: '示例文本' },
    { id: 'f', kind: 'text', tplRole: 'add', text: '添加一条' },
    { id: 'g', kind: 'text', text: 'data:image/png;base64,private' },
    { id: 'h', kind: 'sticker', art: 'bird-1', x, y: 130, w: 70, h: 58, seed: 12345, weight: 3, rim: '#abcdef' },
  ], edges: [
    { fromId: 'private-a', toId: 'b', label, bendX: 12345 },
    { fromId: 'private-a', toId: 'h', label: '素材连线' },
    { fromId: 'e', toId: 'c', label: '示例连线' },
    { fromId: null, toId: null, label: '向北步行', fromPos: { x: 12345, y: 0 } },
  ], strokes: [{ points: [[12345, 45678]], text: '笔迹' }] });
  notes.create('alice', { opId: randomUUID(), noteId, workDate: yesterday, formatVersion: 1,
    placement: { color: SKETCH_COLOR }, body: body(87, '步行') });
  const drafts: string[] = [];
  const review = new NoteReview(db, notes, async input => { drafts.push(JSON.stringify(input)); return result(input.draft); }, () => true);
  await review.tick(todayKey);
  const first = review.read('alice', yesterday);
  assert.deepEqual(first.sketchIds, [noteId]);
  assert.deepEqual(JSON.parse(drafts[0]).images, []);
  assert.match(first.result!.summary, /分组「下午」\n　• 河边\n　• 记得带午餐/);
  for (const word of ['第一版原稿', '涂鸦板「春游」', '游玩', '河边 → 公园（步行）', '向北步行']) {
    assert.ok(drafts[0].includes(word), drafts[0]);
  }
  assert.doesNotMatch(drafts[0], /private|12345|45678|abcdef|bird-1|示例|笔迹|素材|添加一条|空白栏目|data:image|base64/i);
  assert.equal(review.read('bob', yesterday).status, 'pending');
  edit(noteId, body(101, '步行'));
  await review.tick(todayKey);
  assert.equal(drafts.length, 1);
  notes.saveBody('alice', { opId: randomUUID(), noteId, baseRev: 2, body: body(101, '坐车'), formatVersion: 1 });
  assert.equal(review.read('alice', yesterday).status, 'pending');
  await review.tick(todayKey);
  assert.equal(drafts.length, 2);
  assert.match(drafts[1], /河边 → 公园（坐车）/);
  notes.setDeleted('alice', { opId: randomUUID(), noteId, deleted: true });
  await review.tick(todayKey);
  assert.deepEqual(review.read('alice', yesterday).sketchIds, []);
  assert.doesNotMatch(drafts[2], /涂鸦板|河边/);
});

test('升级只登记旧白纸当前版，后台不自动回溯，改文字或手动再理后才纳入，重启不重置', async t => {
  const root = await mkdtemp(join(tmpdir(), 'doubear-old-board-'));
  let store = new DouBearStore(root);
  t.after(async () => { store.close(); await rm(root, { recursive: true, force: true }); });
  let notes = new NoteStore(store.db);
  const body = (text: string, x = 1) => JSON.stringify({ kind: 'sketch', v: 1, shapes: [{ kind: 'text', id: 'n', text, x }] });
  const create = (user: string, noteId: string, text: string) => notes.create(user, {
    opId: randomUUID(), noteId, workDate: yesterday, body: text, formatVersion: 1,
    placement: noteId === rawId ? {} : { color: SKETCH_COLOR },
  });
  const calls: string[] = [];
  const makeReview = () => new NoteReview(store.db, notes, async ({ draft }) => {
    calls.push(draft); return result(draft);
  }, () => true);
  create('alice', rawId, '已整理的记录');
  await makeReview().tick(todayKey);
  create('alice', 'alice-sketch', body('旧板甲'));
  create('bob', 'bob-sketch', body('旧板乙'));
  store.db.exec('ALTER TABLE notes DROP COLUMN sketch_before_review');
  const reopen = () => {
    store.close();
    store = new DouBearStore(root);
    notes = new NoteStore(store.db);
    return makeReview();
  };
  const upgraded = reopen();
  assert.equal(notes.get('alice', rawId)?.sketch_before_review, null);
  assert.equal(notes.get('alice', 'alice-sketch')?.sketch_before_review, 1);
  assert.equal(notes.get('alice', 'alice-sketch')?.body, body('旧板甲'));
  notes.saveBody('bob', { opId: randomUUID(), noteId: 'bob-sketch', baseRev: 1, formatVersion: 1, body: body('旧板乙', 17) });
  await upgraded.tick(todayKey);
  assert.deepEqual(calls, ['已整理的记录']);
  assert.deepEqual(upgraded.read('alice', yesterday).sketchIds, []);
  assert.equal(await upgraded.rerun('alice', yesterday), 'ready');
  assert.match(calls[1], /旧板甲/);
  notes.saveBody('bob', { opId: randomUUID(), noteId: 'bob-sketch', baseRev: 2, formatVersion: 1, body: body('修改了记录', 17) });
  const restarted = reopen();
  assert.equal(notes.get('bob', 'bob-sketch')?.sketch_before_review, 1);
  await restarted.tick(todayKey);
  assert.equal(calls.length, 3);
  assert.match(calls[2], /修改了记录/);
  assert.deepEqual(restarted.read('alice', yesterday).sketchIds, ['alice-sketch']);
  assert.deepEqual(restarted.read('bob', yesterday).sketchIds, ['bob-sketch']);
});

test('skipReview 排除普通贴（含贴内图）与涂鸦板于每日整理和记忆唤起之外，但不影响整贴星知识库扫描', async t => {
  const { db, notes } = await fixture(t);
  notes.setDeleted('alice', { opId: randomUUID(), noteId: rawId, deleted: true });
  // 贴内图（挂在 skipReview 贴上）也不应出现在 review source.photos
  const imgPlace = { assetId: 'asset-skip-img-01', x: 0, y: 0, width: 100, height: 80, size: 100, rot: 0, frame: '', tapeLayout: 'top', tapeCount: 1, labelDate: '', labelText: '' };
  notes.create('alice', {
    opId: randomUUID(), noteId: 'note-skip-with-star', workDate: yesterday, formatVersion: 2, placement: {},
    body: JSON.stringify({
      version: 2,
      text: '私密灵感但想搬进知识库',
      marks: { v: 1, hl: {}, skipReview: true, starNote: 'abcd1234' },
      images: [imgPlace],
    }),
  });
  db.prepare(`INSERT INTO note_assets (user_id, asset_id, note_id, work_date, name, mime, ext, byte_size, row_version, x, y, width, height, size, rot, frame, tape_layout, tape_count, label_date, label_text, deleted, created_at, updated_at)
    VALUES ('alice', 'asset-skip-img-01', 'note-skip-with-star', ?, 'skip.png', 'image/png', 'png', 10, 1, 0, 0, 100, 80, 100, 0, '', 'top', 1, '', '', 0, '2026-11-11T00:00:00Z', '2026-11-11T00:00:00Z')`).run(yesterday);

  // 涂鸦板同样标 skipReview
  notes.create('alice', {
    opId: randomUUID(), noteId: 'sketch-skip-0001', workDate: yesterday, formatVersion: 1, placement: { color: SKETCH_COLOR },
    body: JSON.stringify({ kind: 'sketch', v: 1, title: '不整理的图', skipReview: true, shapes: [{ id: 'a', kind: 'rect', text: '不要整理我' }], edges: [], strokes: [] }),
  });

  // 记忆唤起（7 天前）同样跳过 skipReview 贴
  const weekAgo = '2026-11-05';
  notes.create('alice', {
    opId: randomUUID(), noteId: 'note-skip-week-ago', workDate: weekAgo, formatVersion: 2, placement: {},
    body: JSON.stringify({ version: 2, text: '一周前的私密句子', marks: { v: 1, hl: {}, skipReview: true }, images: [] }),
  });

  const drafts: string[] = [];
  const review = new NoteReview(db, notes, async input => { drafts.push(JSON.stringify(input)); return result('ok'); }, () => true);
  await review.tick(todayKey);
  assert.equal(drafts.length, 0, '只有 skipReview 记录时每日整理应直接视为 empty');
  assert.equal(await review.rerun('alice', yesterday), 'empty');

  // 加入一条普通贴触发整理，确保记忆唤起也不引用一周前的 skipReview 贴
  notes.create('alice', {
    opId: randomUUID(), noteId: 'note-normal-0001', workDate: yesterday, formatVersion: 2, placement: {},
    body: JSON.stringify({ version: 2, text: '今天正常记录的一句话', marks: { v: 1, hl: {} }, images: [] }),
  });
  await review.tick(todayKey);
  assert.equal(drafts.length, 1);
  assert.doesNotMatch(drafts[0], /私密灵感|不要整理我|asset-skip-img-01|一周前的私密句子/);
  assert.match(drafts[0], /今天正常记录的一句话/);

  // 整贴星与 skipReview 不互斥：知识库仍能读到 marks.starNote
  const starredRow = notes.get('alice', 'note-skip-with-star')!;
  const parsedStar = JSON.parse(starredRow.body);
  assert.equal(parsedStar.marks.skipReview, true);
  assert.equal(parsedStar.marks.starNote, 'abcd1234');
});

test('R4：单条损坏的整理记录不阻断其余用户与日期', async (t) => {
  const { db, notes } = await fixture(t);
  notes.create('bob', { opId: randomUUID(), noteId: 'bob-good-0001', workDate: yesterday, body: '正常的记录', formatVersion: 1, placement: {} });
  // 插入一条损坏 result_json 的旧记录（alice）
  db.prepare('INSERT INTO note_daily_reviews (user_id, work_date, source_key, source_json, result_json) VALUES (?, ?, ?, ?, ?)')
    .run('alice', yesterday, 'fake-key', '{corrupt', '{corrupt');
  const seen: string[] = [];
  const review = new NoteReview(db, notes, async ({ draft }) => { seen.push(draft); return result('ok'); }, () => true);
  await review.tick(todayKey);
  assert.ok(seen.some((s) => s.includes('正常的记录')), '坏记录不应阻断 bob 的正常整理');
});

test('P1：低版本历史贴修改必检出（打破 MAX(row_version)+COUNT 盲区）且覆盖删贴/恢复/相纸/涂鸦/退避/冷启动', async (t) => {
  const { db, notes } = await fixture(t);
  const lowId = 'note-low-ver-0001';
  const highId = 'note-high-ver-0002';
  notes.create('alice', { opId: randomUUID(), noteId: lowId, workDate: yesterday, body: '低版本原稿', formatVersion: 1, placement: {} });
  notes.create('alice', { opId: randomUUID(), noteId: highId, workDate: yesterday, body: '高版本原稿', formatVersion: 1, placement: {} });
  // 将高版本贴推进到 row_version = 5，远高于低版本贴
  for (let i = 1; i <= 4; i++) {
    notes.savePlacement('alice', { opId: randomUUID(), noteId: highId, baseRow: i, placement: { x: 10 + i } });
  }
  assert.equal(notes.get('alice', highId)?.row_version, 5);
  assert.equal(notes.get('alice', lowId)?.row_version, 1);

  let clock = Date.parse('2026-11-12T10:00:00Z');
  let failMode = false;
  const calls: string[] = [];
  const review = new NoteReview(
    db, notes,
    async ({ draft }) => {
      calls.push(draft);
      if (failMode) return null;
      return result(`整理:${draft.slice(0, 40)}`);
    },
    () => true,
    () => clock,
  );

  // 首拍整理完成
  await review.tick(todayKey);
  assert.equal(calls.length, 1);
  // 无变化连跑两拍：不重复调用模型
  await review.tick(todayKey);
  await review.tick(todayKey);
  assert.equal(calls.length, 1);

  // CTO 反例：仅改低版本贴正文（row_version 1 -> 2，MAX 仍为 5 且 COUNT 不变）
  const savedLow = notes.saveBody('alice', { opId: randomUUID(), noteId: lowId, baseRev: 1, formatVersion: 1, body: '低版本已修改' });
  assert.equal('ok' in savedLow && savedLow.ok, true);
  assert.equal(notes.get('alice', lowId)?.row_version, 2);
  await review.tick(todayKey);
  assert.equal(calls.length, 2, '低版本历史贴被修改必须触发重算');
  assert.match(calls[1], /低版本已修改/);

  // 软删与恢复
  notes.setDeleted('alice', { opId: randomUUID(), noteId: lowId, deleted: true });
  await review.tick(todayKey);
  assert.equal(calls.length, 3);
  assert.doesNotMatch(calls[2], /低版本已修改/);
  notes.setDeleted('alice', { opId: randomUUID(), noteId: lowId, deleted: false });
  await review.tick(todayKey);
  assert.equal(calls.length, 4);
  assert.match(calls[3], /低版本已修改/);

  // 独立相纸批注变更
  db.prepare(`INSERT INTO note_assets (user_id, asset_id, note_id, work_date, name, mime, ext, byte_size, row_version, x, y, width, height, size, rot, frame, tape_layout, tape_count, label_date, label_text, deleted, created_at, updated_at)
    VALUES ('alice', 'p1-photo-0001', NULL, ?, 'a.png', 'image/png', 'png', 10, 1, 0, 0, 100, 80, 100, 0, '', 'top', 1, '2026-11-11', '初版批注', 0, '2026-11-11T00:00:00Z', '2026-11-11T00:00:00Z')`).run(yesterday);
  await review.tick(todayKey);
  assert.equal(calls.length, 5);
  db.prepare(`UPDATE note_assets SET label_text = '改后批注更长一些', row_version = row_version + 1, updated_at = '2026-11-11T01:00:00Z' WHERE asset_id = 'p1-photo-0001'`).run();
  await review.tick(todayKey);
  assert.equal(calls.length, 6);

  // 失败退避与 clearAutoRetry
  failMode = true;
  notes.saveBody('alice', { opId: randomUUID(), noteId: lowId, baseRev: 2, formatVersion: 1, body: '触发失败退避' });
  await review.tick(todayKey);
  assert.equal(calls.length, 7);
  await review.tick(todayKey);
  assert.equal(calls.length, 7, '退避期内应跳过');
  review.clearAutoRetry();
  failMode = false;
  await review.tick(todayKey);
  assert.equal(calls.length, 8, 'clearAutoRetry 后必须立刻重试');

  // 冷启动新建实例：稳态不重复调用
  const cold = new NoteReview(db, notes, async ({ draft }) => { calls.push(draft); return result('cold'); }, () => true, () => clock);
  await cold.tick(todayKey);
  assert.equal(calls.length, 8, '冷启动读到库内已完成的 source_key 不得重复调用');
});

test('P1返工：整理期间写入其他日期/其他用户及外部连接写入均不得被 cleanTick 吞掉', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'doubear-review-rework-'));
  const store = new DouBearStore(root);
  const extDb = new DatabaseSync(join(root, 'data', 'doubear.sqlite'));
  t.after(async () => { extDb.close(); store.close(); await rm(root, { recursive: true, force: true }); });
  const db = store.db;
  const notes = new NoteStore(db);

  const d1 = '2026-11-11';
  const d2 = '2026-11-10';
  const d3 = '2026-11-09';
  const d4 = '2026-11-08';
  notes.create('alice', { opId: randomUUID(), noteId: 'p1r-d1-note', workDate: d1, body: '第一天记录', formatVersion: 1, placement: {} });

  const seen: Array<{ user: string; date: string; draft: string }> = [];
  let inFlightHook: (() => void) | null = null;
  const review = new NoteReview(db, notes, async ({ draft, date }) => {
    seen.push({ user: draft.includes('bob') ? 'bob' : 'alice', date, draft });
    if (inFlightHook) {
      const fn = inFlightHook;
      inFlightHook = null;
      fn();
    }
    return result(`总结:${date}`);
  }, () => true);

  // 1) 整理 d1 过程中写入另一历史日 d2
  inFlightHook = () => {
    notes.create('alice', { opId: randomUUID(), noteId: 'p1r-d2-note', workDate: d2, body: '生成期间新增的其他日期', formatVersion: 1, placement: {} });
  };
  await review.tick(todayKey);
  assert.equal(seen.length, 1);
  // 连续 4 轮普通 tick（无 ignoreWait）必须在第一轮就捕获 d2
  await review.tick(todayKey);
  assert.equal(seen.some((s) => s.date === d2 && s.draft.includes('生成期间新增的其他日期')), true, '生成期间新增的其他历史日必须被下一轮普通 tick 捕获');

  // 2) 整理 d3（alice）过程中写入另一用户 bob 的历史记录
  notes.create('alice', { opId: randomUUID(), noteId: 'p1r-d3-alice', workDate: d3, body: 'alice第三天', formatVersion: 1, placement: {} });
  inFlightHook = () => {
    notes.create('bob', { opId: randomUUID(), noteId: 'p1r-d3-bob', workDate: d3, body: 'bob生成期间新增', formatVersion: 1, placement: {} });
  };
  await review.tick(todayKey);
  await review.tick(todayKey);
  assert.equal(seen.some((s) => s.draft.includes('bob生成期间新增')), true, '生成期间跨用户写入必须被下一轮普通 tick 捕获');

  // 3) 稳态缓存 cleanTick 后，通过另一个 SQLite 连接写入 d4
  await review.tick(todayKey);
  const countBeforeExt = seen.length;
  extDb.prepare(`INSERT INTO notes (user_id, note_id, work_date, body, format_version, content_rev, row_version, x, y, width, height, color, z, deleted, created_at, updated_at)
    VALUES ('alice', 'p1r-d4-ext', ?, '外部连接写入', 1, 1, 1, 0, 0, 300, 270, 'yellow', 0, 0, '2026-11-08T10:00:00Z', '2026-11-08T10:00:00Z')`).run(d4);
  await review.tick(todayKey);
  assert.equal(seen.length, countBeforeExt + 1, '外部数据库连接写入必须打破 cleanTick 并触发整理');
  assert.equal(seen.some((s) => s.date === d4 && s.draft.includes('外部连接写入')), true);
});

test('切换界面语言保留原文与历史，只在主动重理时换语言，迟到的结果不覆盖', async t => {
  const { db, notes } = await fixture(t);
  const requests: string[] = [];
  const gate = Promise.withResolvers<void>();
  const review = new NoteReview(db, notes, async ({ draft, language }) => {
    requests.push(language + '/' + draft);
    if (requests.length === 3) await gate.promise;
    return result(language === 'en' ? 'Original' : '原稿');
  }, () => true);
  await review.tick(todayKey);
  const original = review.read('alice', yesterday);
  assert.equal(original.status, 'ready');
  saveReviewLanguage(db, 'alice', 'en');
  await review.tick(todayKey);
  assert.deepEqual(review.read('alice', yesterday), original);
  assert.deepEqual(requests, ['zh-CN/第一版原稿']);
  assert.equal(await review.rerun('alice', yesterday), 'ready');
  assert.equal(review.read('alice', yesterday).result?.summary, 'Original');
  saveReviewLanguage(db, 'alice', 'zh-CN');
  const pending = review.rerun('alice', yesterday);
  saveReviewLanguage(db, 'alice', 'en');
  gate.resolve();
  assert.equal(await pending, 'failed');
  assert.equal(review.read('alice', yesterday).result?.summary, 'Original');
  assert.equal(notes.get('alice', rawId)?.body, '第一版原稿');
});

test('当日预览只读不重算，主动请求按语言复用，混写及指定语言规则覆盖全部整理入口', async t => {
  const { db, notes } = await fixture(t);
  notes.create('alice', { opId: randomUUID(), noteId: 'today-language', workDate: today, body: '週末は公園へ', formatVersion: 1, placement: {} });
  const calls: string[] = [];
  const review = new NoteReview(db, notes, async ({ language, draft }) => {
    calls.push(language + '/' + draft);
    return result(draft);
  }, () => true);
  const saved = await review.preview('alice', today, todayKey);
  saveReviewLanguage(db, 'alice', 'en');
  assert.deepEqual(review.readPreview('alice', today), saved);
  await review.preview('alice', today, todayKey);
  await review.preview('alice', today, todayKey);
  assert.deepEqual(calls, ['zh-CN/週末は公園へ', 'en/週末は公園へ']);
  for (const type of ['daily', 'ingest', 'summary'] as const) {
    assert.match(languageRule('en', type), /使用英文输出/);
    assert.match(languageRule('zh-CN', type), /简体中文输出/);
  }
});

test('指定英文只在首次填规划贴时写英文引导，回忆保留原句', async t => {
  const { db, notes } = await fixture(t);
  notes.create('alice', { opId: randomUUID(), noteId: 'last-week', workDate: '2026-11-05', body: '一起去公园', formatVersion: 1, placement: {} });
  saveReviewLanguage(db, 'alice', 'en');
  const review = new NoteReview(db, notes, async () => result('Bring a kite'), () => true);
  await review.tick(todayKey);
  const body = 'From yesterday:\nBring a kite\n\nA week ago, you wrote “一起去公园”';
  assert.equal(notes.get('alice', planId)?.body, body);
  saveReviewLanguage(db, 'alice', 'zh-CN');
  await review.tick(todayKey);
  assert.equal(notes.get('alice', planId)?.body, body);
});
