import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizeStructure } from '../src/card.ts';
import { NoteReview } from '../src/note-review.ts';
import { NoteStore } from '../src/notes.ts';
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

test('喝水一排：交给整理的是程序算好的一行事实，不是一串时间', async (t) => {
  const { db, notes } = await fixture(t);
  notes.create('alice', { opId: randomUUID(), noteId: 'plain-note', workDate: yesterday, formatVersion: 1, placement: {}, body: '写了一点' });
  notes.create('alice', { opId: randomUUID(), noteId: `water-${yesterday}`, workDate: yesterday, formatVersion: 1,
    placement: { color: '#cfe8f4' }, body: ['09:10', '10:32', '11:05', '13:40', '15:00', '16:20', '17:45', '18:30'].join('\n') });
  const drafts: string[] = [];
  const review = new NoteReview(db, notes, async ({ draft }) => { drafts.push(draft); return result(draft); }, () => true);
  await review.tick(todayKey);
  assert.ok(drafts[0].includes('喝水 1.6L（8 瓶）'), drafts[0]);
  assert.ok(!drafts[0].includes('10:32'), '时间不交给模型');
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
