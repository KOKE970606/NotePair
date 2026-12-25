import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { KnowledgeBase } from '../src/kb.ts';
import { createModelRuntime } from '../src/model.ts';
import { NoteReview } from '../src/note-review.ts';
import { NoteStore } from '../src/notes.ts';
import { saveCallModel, savePersonalModel } from '../src/settings.ts';
import { DouBearStore } from '../src/store.ts';

const user = 'fixture';
const subscription = {
  provider: 'compatible', baseUrl: 'https://api.minimax.cn/v1', apiKey: 'sk-cp-fixture', model: 'MiniMax-M3.1-Flash',
};
const other = { ...subscription, baseUrl: 'https://example.invalid/v1', apiKey: 'other-fixture' };
const day = (n: number) => '2026-12-' + String(n).padStart(2, '0');
const body = (text: string, marks = {}) => JSON.stringify({ version: 2, text, marks: { v: 1, hl: {}, ...marks }, images: [] });

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'work-origin-'));
  const db = new DouBearStore(root);
  t.after(async () => { db.close(); await rm(root, { recursive: true, force: true }); });
  const notes = new NoteStore(db.db);
  await savePersonalModel(root, subscription);
  const calls: { prompt: string; redirect?: string }[] = [];
  const model = createModelRuntime({ root, fetchImpl: async (_url, init) => {
    const prompt: string = JSON.parse(String(init?.body)).messages[0].content;
    calls.push({ prompt, redirect: init?.redirect });
    const items = [...prompt.matchAll(/^编号：(\w+)\n种类：/gm)].map(([, key]) => ({
      key, tag: key, text: key === 'starwork' ? '对话摘录' : '普通摘录',
    }));
    const content = JSON.stringify({ items, points: ['已归纳'], topics: [{ title: '绘本', items: [{ kind: 'todo', text: '试印' }] }] });
    return Response.json({ choices: [{ message: { content } }] });
  } });
  const review = new NoteReview(db.db, notes, model.summarize, model.isConfigured);
  const kb = new KnowledgeBase(db.db, notes, model.complete, model.isConfigured);
  const add = (noteId: string, date: number, text: string, marks = {}) => {
    assert.ok('note' in notes.create(user, { opId: noteId, noteId, workDate: day(date), body: body(text, marks), formatVersion: 2, placement: {} }));
  };
  const copy = async (sourceId: string, noteId: string, date: number) => {
    assert.ok('note' in await notes.reuse(user, { opId: noteId, noteId, sourceId, revision: 1, workDate: day(date), today: () => day(date) }));
  };
  return { root, notes, calls, model, review, kb, add, copy };
}

test('带到今天后连续自动接力，换网关时只拦对话来源，撕掉原贴不影响判断', async t => {
  const { root, notes, calls, review, add, copy } = await fixture(t);
  add('wj-source', 1, '来自对话的原文');
  await copy('wj-source', 'manual-copy', 2);
  assert.ok('ok' in notes.saveBody(user, { opId: 'enable-carry', noteId: 'manual-copy', baseRev: 1,
    body: body('来自对话的原文\n补写', { autoCarry: true }), formatVersion: 2 }));
  await notes.ensureAutoCarried(user, day(3));
  await notes.ensureAutoCarried(user, day(4));
  const last = notes.listByDate(user, day(4))[0];
  assert.match(last.note_id, /^ac-/);
  assert.match(last.source_id!, /^ac-/);
  notes.setDeleted(user, { opId: 'tear', noteId: 'wj-source', deleted: true });
  assert.equal(notes.isWorkNote(user, last.note_id), true);
  assert.equal(notes.isWorkNote('other', last.note_id), false);
  assert.equal(notes.isWorkNote(user, 'fs-unknown'), false);
  assert.equal(await review.rerun(user, day(2)), 'ready');
  assert.equal(calls.length, 1);
  await savePersonalModel(root, other);
  assert.equal(await review.rerun(user, day(2)), 'failed');
  assert.equal((await review.preview(user, day(4), () => day(4))).status, 'failed');
  await review.tick(() => day(4));
  assert.equal(review.read(user, day(3)).issue, 'unavailable');
  assert.equal(calls.length, 1);
  add('ordinary', 5, '普通手写内容');
  await copy('ordinary', 'ordinary-copy', 6);
  assert.equal(await review.rerun(user, day(6)), 'ready');
  assert.equal(calls.length, 2);
  assert.match(calls[1].prompt, /普通手写内容/);
});

test('一周前的对话副本不当作用户原话写进今天的起始贴', async t => {
  const { review, notes, add, copy } = await fixture(t);
  add('wj-source', 1, '对话里的内容');
  await copy('wj-source', 'aaa-copy', 2);
  add('zzz-hand', 2, '自己的句子');
  add('yesterday', 8, '昨天的记录');
  const noteId = 'daily-plan-' + day(9);
  notes.create(user, { opId: noteId, noteId, workDate: day(9), body: '', formatVersion: 1, placement: {} });
  await review.tick(() => day(9));
  const plan = notes.get(user, noteId)!.body;
  assert.match(plan, /自己的句子/);
  assert.doesNotMatch(plan, /对话里的内容/);
});

test('换网关后混合星标只寄普通贴，恢复订阅可补寄，标签汇总按所用条目保护', async t => {
  const { root, notes, calls, kb, add, copy } = await fixture(t);
  add('wj-source', 1, '对话独有上下文\n一条记录');
  await copy('wj-source', 'a-copy', 2);
  await copy('a-copy', 'b-copy', 3);
  assert.ok('ok' in notes.saveBody(user, { opId: 'star', noteId: 'b-copy', baseRev: 1,
    body: body('对话独有上下文\n一条记录', { star: { 1: 'starwork' } }), formatVersion: 2 }));
  add('ordinary', 3, '普通星标内容', { starNote: 'starhand' });
  await savePersonalModel(root, other);
  assert.deepEqual(await kb.run(user, day(4), false), { status: 'ready', sent: 1, left: 1 });
  assert.equal(calls.length, 1);
  assert.match(calls[0].prompt, /普通星标内容/);
  assert.doesNotMatch(calls[0].prompt, /对话独有上下文|starwork/);
  assert.equal((await kb.run(user, day(4), true)).status, 'unconfigured');
  assert.equal(kb.autoRetry(user).attempts, 0);
  assert.equal(calls.length, 1);
  await savePersonalModel(root, subscription);
  assert.deepEqual(await kb.run(user, day(4), false), { status: 'ready', sent: 1, left: 0 });
  assert.match(calls[1].prompt, /对话独有上下文/);
  assert.equal(calls[1].redirect, 'error');
  const tags = kb.overview(user, day(4)).tags;
  const tag = (name: string) => tags.find(t => t.name === name)!.id;
  await savePersonalModel(root, other);
  assert.deepEqual(await kb.summarize(user, tag('starwork')), { status: 'unconfigured' });
  assert.equal(calls.length, 2);
  await kb.summarize(user, tag('starhand'));
  assert.equal(calls.length, 3);
  assert.doesNotMatch(calls[2].prompt, /对话摘录/);
});

test('每次送出前复核网关和该业务实际模型，离线模拟仍可用', async t => {
  const { root, calls, model } = await fixture(t);
  const input = { business: 'kb-ingest', journal: true, prompt: '对话贴', mock: () => '模拟结果' };
  assert.equal(model.isConfigured(input.business, true), true);
  await saveCallModel(root, input.business, { model: 'other-model' });
  assert.equal(await model.complete(input), null);
  await savePersonalModel(root, other);
  assert.equal(await model.complete(input), null);
  await savePersonalModel(root, { provider: 'mock' });
  assert.equal(await model.complete(input), '模拟结果');
  assert.equal(calls.length, 0);
});
