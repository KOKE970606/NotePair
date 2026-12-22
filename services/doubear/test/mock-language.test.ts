import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DouBearStore } from '../src/store.ts';
import { NoteStore } from '../src/notes.ts';
import { KnowledgeBase } from '../src/kb.ts';
import { NoteReview } from '../src/note-review.ts';
import { createModelRuntime, parseCard } from '../src/model.ts';
import { savePersonalModel } from '../src/settings.ts';
import { saveReviewLanguage } from '../src/review-language.ts';

const user = 'test-mock-language';
const day = '2026-12-22';

async function setup(t: test.TestContext, content?: string) {
  const root = await mkdtemp(join(tmpdir(), 'doubear-mock-language-'));
  const store = new DouBearStore(root);
  t.after(async () => { store.close(); await rm(root, { recursive: true, force: true }); });
  await savePersonalModel(root, content
    ? { provider: 'compatible', baseUrl: 'https://test.invalid/v1', apiKey: 'test', model: 'test' }
    : { provider: 'mock' });
  const model = createModelRuntime({ root, fetchImpl: async () => {
    assert.ok(content, '模拟整理不应请求网络');
    return Response.json({ choices: [{ message: { content } }] });
  } });
  const db = store.db;
  const notes = new NoteStore(db);
  const kb = new KnowledgeBase(db, notes, model.complete, model.isConfigured);
  const review = new NoteReview(db, notes, model.summarize, model.isConfigured);
  let count = 0;
  function add(text: string) {
    const n = ++count;
    const body = JSON.stringify({ version: 2, text, marks: { v: 1, hl: {}, starNote: 'star' + n }, images: [] });
    assert.ok('note' in notes.create(user, { opId: 'op-' + n, noteId: 'note-' + n, workDate: day, formatVersion: 2, body, placement: {} }));
  }
  return { db, kb, review, add };
}

test('模拟入库只翻译默认标签，保留显式标签、原文摘句和既有条目', async t => {
  const { db, kb, add } = await setup(t);
  add('Walk by the lake');
  assert.equal((await kb.run(user, day, true)).sent, 1);
  const [old] = kb.overview(user, day).tags;
  assert.equal(old.name, '随手记');
  saveReviewLanguage(db, user, 'en');
  add('Watch the sunset');
  add('Cycling #周末');
  assert.equal((await kb.run(user, day, true)).sent, 2);
  const tags = kb.overview(user, day).tags;
  assert.deepEqual(tags.map(tag => tag.name).sort(), ['Quick notes', '周末', '随手记']);
  assert.equal(kb.tagPage(user, old.id)!.items[0].text, 'Walk by the lake');
  const quick = tags.find(tag => tag.name === 'Quick notes')!;
  assert.equal(kb.tagPage(user, quick.id)!.items[0].text, 'Watch the sunset');
  saveReviewLanguage(db, user, 'zh-CN');
  assert.equal((await kb.run(user, day, true)).sent, 0);
  assert.deepEqual(kb.overview(user, day).tags, tags);
});

test('模拟纪要按界面语言补缺省段名，摘句和已保存的预览不随切换改写', async t => {
  const { db, review, add } = await setup(t);
  add('湖边散步\n今天');
  saveReviewLanguage(db, user, 'en');
  const en = await review.preview(user, day, () => day);
  assert.equal(en.status, 'ready');
  assert.deepEqual(en.result.structure?.sections, [
    { title: '湖边散步', text: '湖边散步' }, { title: 'Section 2', text: '今天' },
  ]);
  saveReviewLanguage(db, user, 'zh-CN');
  assert.deepEqual(review.readPreview(user, day), en);
  const zh = await review.preview(user, day, () => day);
  assert.equal(zh.status, 'ready');
  assert.deepEqual(zh.result.structure?.sections[1], { title: '第 2 段', text: '今天' });
});

test('纪要解析按请求语言补流程与表格的兼容标题，切语言读历史保留已存结果', async t => {
  const flow = ['Pack', 'Leave'];
  const table = { columns: ['A', 'B'], rows: [['1', '2']] };
  const content = JSON.stringify({ topics: [{ flow, table }, { title: '周末', flow, table }] });
  const legacy = parseCard(content);
  assert.equal(legacy?.flows?.[0].title, '步骤');
  assert.equal(legacy?.comparisons?.[0].title, '对比');

  const { db, review, add } = await setup(t, content);
  add('Weekend plans');
  saveReviewLanguage(db, user, 'en');
  assert.equal(await review.rerun(user, day), 'ready');
  const saved = review.read(user, day);
  const card = saved.result?.structure;
  assert.deepEqual(card?.flows?.map(item => item.title), ['Steps', '周末']);
  assert.deepEqual(card?.comparisons?.map(item => item.title), ['Comparison', '周末']);
  assert.deepEqual(card?.topics?.map(item => item.title), ['', '周末']);
  saveReviewLanguage(db, user, 'zh-CN');
  assert.deepEqual(review.read(user, day), saved);
});
