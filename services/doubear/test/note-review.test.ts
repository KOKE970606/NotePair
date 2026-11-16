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
  const review = new NoteReview(db, notes, async ({ draft, layout }) => {
    assert.equal(layout, 'note-review');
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

test('起始贴的记忆唤起：没有线头时只引一句以前同一天写过的原话；天气心情作为背景交给模型', async (t) => {
  const { db, notes } = await fixture(t);
  const weekAgo = '2026-11-05';
  notes.create('alice', { opId: randomUUID(), noteId: 'week-ago-note', workDate: weekAgo, body: '海边的风很大\n这一行太长了'.padEnd(80, '啊'), formatVersion: 1, placement: {} });
  db.prepare('INSERT INTO note_day_meta (user_id, work_date, weather, mood, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run('alice', yesterday, 'rain', 'good', new Date().toISOString());
  const seen: Array<string | undefined> = [];
  const review = new NoteReview(db, notes, async ({ date, day }) => {
    if (date === yesterday) seen.push(day);
    return { summary: '记了一点', carry: '', structure: normalizeStructure({ overview: '记了一点' }, [])! };
  }, () => true);
  await review.tick(todayKey);
  assert.deepEqual(seen, ['天气：雨；心情：不错']);
  assert.equal(notes.get('alice', planId)?.body, '一周前的今天，你写过：「海边的风很大」');
});

test('起始贴的记忆唤起：以前没有可引的话、也没有线头时，起始贴保持空白', async (t) => {
  const { db, notes } = await fixture(t);
  const review = new NoteReview(db, notes, async () => ({ summary: '记了一点', carry: '', structure: normalizeStructure({ overview: '记了一点' }, [])! }), () => true);
  await review.tick(todayKey);
  assert.equal(notes.get('alice', planId)?.body, '');
});
