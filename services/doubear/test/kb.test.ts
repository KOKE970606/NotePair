import { saveReviewLanguage } from '../src/review-language.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DouBearStore } from '../src/store.ts';
import { NoteStore, SKETCH_COLOR } from '../src/notes.ts';
import { KnowledgeBase, PACK_LIMITS, UNTAGGED, packUnits, summaryText, tagForm } from '../src/kb.ts';

const TODAY = '2026-11-23';
const YESTERDAY = '2026-11-22';
const body = (text: string, marks: Record<string, unknown> = {}) => JSON.stringify({ version: 2, text, marks: { v: 1, hl: {}, ...marks }, images: [] });

/** 假的熊：照着提示词里的编号和段号一段一条地回，字前面加「理：」，标签由测试给（给几个只算第一个）。 */
function fakeBear(tagsFor: (text: string) => string[] = () => ['随手记']) {
  const prompts: string[] = [];
  let answer: 'ok' | 'fail' | 'garbage' = 'ok';
  const complete = async ({ prompt, business }: { prompt: string; business: string }) => {
    prompts.push(prompt);
    if (answer === 'fail') return null;
    if (answer === 'garbage') return '理不出来';
    if (business === 'kb-summary') return JSON.stringify({ points: [{ text: '第一点', sub: ['细节'] }, '· 第二点'] });
    const items = [...prompt.matchAll(/编号：(\S+)\n种类：(\S+)\n段数：(\d+)\n原文：\n<<<\n([\s\S]*?)\n>>>/g)].map((m) => {
      const pieces = m[4].split(/【(\d+)】/).slice(1);
      const parts = [];
      for (let i = 0; i < pieces.length; i += 2) {
        const text = pieces[i + 1].replace(/\n$/, '');
        parts.push({ from: Number(pieces[i]), to: Number(pieces[i]), text: `理：${text}`, tags: tagsFor(text) });
      }
      return { key: m[1], parts };
    });
    return JSON.stringify({ items });
  };
  return { complete, prompts, set: (next: typeof answer) => { answer = next; } };
}

async function fresh(t: test.TestContext, bear = fakeBear(), configured: (callId: string) => boolean = () => true) {
  const root = await mkdtemp(join(tmpdir(), 'doubear-kb-'));
  const db = new DouBearStore(root);
  t.after(async () => { db.close(); await rm(root, { recursive: true, force: true }); });
  const notes = new NoteStore(db.db);
  let now = Date.parse('2026-11-23T08:00:00Z');
  const kb = new KnowledgeBase(db.db, notes, bear.complete as never, configured, () => now);
  let op = 0;
  const create = (noteId: string, date: string, text: string, marks: Record<string, unknown> = {}) => {
    const r = notes.create('u-kb', { opId: `op-${++op}`, noteId, workDate: date, formatVersion: 2, body: body(text, marks), placement: {} });
    assert.ok('note' in r);
  };
  const save = (noteId: string, text: string, marks: Record<string, unknown> = {}) => {
    const row = notes.get('u-kb', noteId)!;
    const r = notes.saveBody('u-kb', { opId: `op-${++op}`, noteId, baseRev: row.content_rev, formatVersion: 2, body: body(text, marks) });
    assert.ok('ok' in r);
  };
  const items = () => db.db.prepare('SELECT * FROM kb_items WHERE user_id = ? ORDER BY created_at, rowid').all('u-kb') as Array<Record<string, unknown>>;
  const tags = () => (db.db.prepare('SELECT name FROM kb_tags WHERE user_id = ? ORDER BY name').all('u-kb') as Array<{ name: string }>).map((r) => r.name);
  return { db, notes, kb, bear, create, save, items, tags, later: (ms: number) => { now += ms; } };
}

test('整库重排校验完整覆盖、跨主题引用、预览过期、并发变化与事务回滚', async t => {
  const h = await fresh(t);
  const user = 'u-kb';
  h.create('n1', YESTERDAY, '一', { star: { 0: 'plan001' } });
  h.create('n2', YESTERDAY, '二', { star: { 0: 'plan002' } });
  await h.kb.run(user, TODAY, false);
  const oldTag = h.kb.overview(user, TODAY).tags[0].id;
  const [a, b] = h.kb.tagPage(user, oldTag)!.items.map(i => i.id);
  const call = async (action: string, body = {}) => (await h.kb.handle(user, TODAY,
    action === 'overview' ? 'GET' : 'POST', '/api/notes/kb/' + action, { expectedOwnerId: user, ...body }))!;
  const version = async () => ((await call('overview')).body as { version: string }).version;
  const topic = { name: '设计', itemIds: [a, b], summary: '· 两件事' };
  const topics = [topic, { name: '作品', itemIds: [a], summary: '· 第一件事' }];
  const plan = async (rows = topics) => call('plan', { version: await version(), plan: { topics: rows } });
  const preview = async () => {
    const result = await plan();
    assert.equal(result.status, 200);
    return (result.body as { id: string }).id;
  };
  for (const rows of [[], [topics[1]], [topic, { ...topic, name: '设 计' }], [{ ...topic, itemIds: [a, b, a] }],
    [{ ...topic, itemIds: [a, b, 'other'] }], [{ ...topic, summary: ' ' }], [{ ...topic, summary: '字'.repeat(4001) }]]) {
    assert.equal((await plan(rows)).status, 400);
  }
  const first = await preview();
  h.later(900001);
  assert.equal((await call('apply', { id: first })).status, 409);
  const stale = await preview();
  h.kb.editItemTitle(user, b, '我改过');
  assert.equal((await call('apply', { id: stale })).status, 409);
  const next = await preview();
  await h.kb.summarize(user, oldTag);
  assert.equal((await call('apply', { id: next })).status, 409);
  const before = await version();
  h.db.db.exec(`CREATE TEMP TRIGGER fail_topic BEFORE INSERT ON kb_tags WHEN NEW.name = '作品'
    BEGIN SELECT RAISE(ABORT, '写入故障'); END`);
  await assert.rejects(call('apply', { id: await preview() }), /写入故障/);
  assert.equal(await version(), before);
  h.db.db.exec('DROP TRIGGER fail_topic');
  const saved = h.items();
  const prior = await preview(), id = await preview();
  assert.equal((await call('apply', { id: prior })).status, 409);
  assert.equal((await call('apply', { id })).status, 200);
  assert.deepEqual(h.items(), saved);
  const after = h.kb.overview(user, TODAY);
  assert.deepEqual(after.tags.map(tag => tag.count), [2, 1]);
  assert.equal(h.kb.tagPage(user, after.tags[0].id)?.summary?.sourceCount, 2);
  assert.equal(h.kb.tagPage(user, after.tags[1].id)?.summary?.text, topics[1].summary);
});

function knowledgeClient(kb: KnowledgeBase, user = 'u-kb') {
  const call = async (action: string, args = {}, status = 200) => {
    const result = await kb.handle(user, TODAY, action === 'overview' ? 'GET' : 'POST',
      '/api/notes/kb/' + action, { expectedOwnerId: user, ...args });
    assert.equal(result?.status, status, JSON.stringify(result?.body));
    return result!.body as Record<string, any>;
  };
  const remove = async (itemId: string, summaries: unknown[] = [], status = 200) => call('remove',
    { itemId, version: (await call('overview')).version, plan: { summaries } }, status);
  return { call, remove };
}

test('移除同贴的一条同时替换共享汇总、清空独占页，原贴、其他条目和寄送历史保持不变', async t => {
  const h = await fresh(t);
  const user = 'u-kb', { call, remove } = knowledgeClient(h.kb);
  h.create('n1', YESTERDAY, '寄信\n画画\n散步', { star: { 0: 'send001', 1: 'send002', 2: 'send003' } });
  await h.kb.run(user, TODAY, false);
  const original = h.notes.get(user, 'n1'), sent = h.kb.sentKeys(user, YESTERDAY);
  const [a, b, c] = h.items().map(row => String(row.item_id));
  const topics = [
    { name: '一', itemIds: [a, b], summary: '· 寄信\n· 画画' },
    { name: '二', itemIds: [a, c], summary: '· 散步' },
    { name: '三', itemIds: [a], summary: '· 寄信' },
    { name: '四', itemIds: [b], summary: '· 画画' },
  ];
  const reorder = () => call('overview').then(({ version }) => call('plan', { version, plan: { topics } }));
  await call('apply', { id: (await reorder()).id });
  const before = await call('overview'), saved = h.items();
  const [one, two, three, four] = topics.map(topic => h.kb.overview(user, TODAY).tags.find(tag => tag.name === topic.name)!.id);
  const other = h.kb.tagPage(user, four);
  const links = () => h.db.db.prepare('SELECT * FROM kb_item_tags ORDER BY rowid').all();
  const oldLinks = links();
  const prompts = h.bear.prompts.length;
  const stale = await reorder();
  const missing = await remove(a);
  assert.equal(missing.kind, 'remove');
  assert.equal(missing.item.id, a);
  assert.equal(missing.item.noteId, 'n1');
  assert.equal(missing.id, null);
  assert.equal(missing.expiresAt, null);
  assert.deepEqual(new Set(missing.needsSummaries), new Set([one, two]));
  await call('apply', { id: stale.id }, 409);
  const change = { tagId: one, summary: '· 画画' }, retain = { tagId: two, summary: '· 散步' };
  for (const invalid of [{ tagId: three, summary: '清空' }, { tagId: four, summary: '无关' },
    { ...retain, summary: '　' }, { ...retain, summary: 'x'.repeat(4001) }, { ...retain, summary: 'a\0b' },
    { ...retain, extra: true }, change, null]) await remove(a, [change, invalid], 400);
  assert.deepEqual((await remove(a, [change])).needsSummaries, [two]);
  const ready = await remove(a, [change, retain]);
  assert.deepEqual(ready.needsSummaries, []);
  assert.equal(ready.affected.length, 3);
  assert.deepEqual(ready.affected.find((r: any) => r.tagId === one), { tagId: one, name: '一',
    beforeCount: 2, afterCount: 1, beforeSummary: topics[0].summary, afterSummary: change.summary });
  assert.deepEqual(await call('overview'), before);
  h.db.db.exec(`CREATE TEMP TRIGGER reject_removal BEFORE DELETE ON kb_summaries
    BEGIN SELECT RAISE(ABORT, '清理故障'); END`);
  await assert.rejects(call('apply', { id: ready.id }), /清理故障/);
  assert.deepEqual(await call('overview'), before);
  h.db.db.exec('DROP TRIGGER reject_removal');
  const { id } = await remove(a, [change, retain]);
  const otherUser = knowledgeClient(h.kb, 'someone');
  await otherUser.remove(a, [], 409);
  await otherUser.call('apply', { id }, 409);
  const result = await call('apply', { id });
  assert.equal(result.removedItemId, a);
  assert.equal(result.version, (await call('overview')).version);
  assert.deepEqual(h.kb.tagPage(user, one)?.items.map(i => i.id), [b]);
  assert.deepEqual(h.kb.tagPage(user, two)?.items.map(i => i.id), [c]);
  for (const { tagId, summary } of [change, retain]) {
    const fresh = h.kb.tagPage(user, tagId)?.summary;
    assert.deepEqual([fresh?.text, fresh?.fresh, fresh?.sourceCount], [summary, true, 1]);
  }
  assert.equal(h.db.db.prepare('SELECT 1 FROM kb_summaries WHERE tag_id = ?').get(three), undefined);
  assert.deepEqual(h.kb.tagPage(user, four), other);
  assert.deepEqual(h.items().slice(1), saved.slice(1));
  assert.deepEqual(links(), oldLinks);
  assert.deepEqual(h.notes.get(user, 'n1'), original);
  assert.deepEqual(h.kb.sentKeys(user, YESTERDAY), sent);
  assert.equal((await h.kb.run(user, TODAY, true)).sent, 0);
  assert.equal(h.bear.prompts.length, prompts);
  await call('apply', { id }, 409);
  await remove(a, [], 409);
});

test('移除预览拒绝过期、并发和变动，未贴标签与无汇总的条目都能移除', async t => {
  const h = await fresh(t), user = 'u-kb';
  const { call, remove } = knowledgeClient(h.kb);
  h.create('n1', YESTERDAY, '甲\n乙\n丙', { star: { 0: 'remove01', 1: 'remove02', 2: 'remove03' } });
  await h.kb.run(user, TODAY, false);
  const tag = h.kb.overview(user, TODAY).tags[0].id;
  const [a, b, c] = h.items().map(row => String(row.item_id));
  const expired = await remove(a);
  h.later(900001);
  await call('apply', { id: expired.id }, 409);
  const changed = await remove(a);
  h.kb.editItemTitle(user, b, '新标题');
  await call('apply', { id: changed.id }, 409);
  await call('remove', { itemId: a, version: changed.version, plan: { summaries: [] } }, 409);
  const preview = await remove(a);
  assert.equal(preview.affected[0].beforeSummary, null);
  await call('apply', { id: preview.id });
  assert.equal(h.kb.tagPage(user, tag)?.summary, null);
  const busy = await remove(b);
  const running = h.kb.summarize(user, tag);
  await call('apply', { id: busy.id }, 409);
  await running;
  assert.equal(h.kb.tagPage(user, tag)?.items.length, 2);
  h.kb.removeTag(user, tag);
  const untagged = await remove(c);
  assert.equal(untagged.affected[0].tagId, UNTAGGED);
  assert.equal((await call('apply', { id: untagged.id })).untagged, 1);
  assert.deepEqual(h.kb.tagPage(user, UNTAGGED)?.items.map(i => i.id), [b]);
});

test('55 条模拟知识从 32 个标签整理到 12 个主题，原件、共享来源和未贴标签的条目都能找回', async t => {
  let n = 0;
  const h = await fresh(t, fakeBear(() => ['题目' + n++ % 32]));
  const user = 'u-kb';
  for (let i = 0; i < 55; i++) h.create('note-' + i, YESTERDAY, '素材' + i, { star: { 0: 'sample' + i } });
  await h.kb.run(user, TODAY, false);
  const tags = h.kb.overview(user, TODAY).tags;
  assert.equal(tags.length, 32);
  const saved = h.items();
  assert.equal(saved.length, 55);
  const ids = saved.map(item => String(item.item_id));
  h.kb.removeTag(user, tags.at(-1)!.id);
  const before = (await h.kb.handle(user, TODAY, 'GET', '/api/notes/kb/overview', {}))!.body as { version: string; untagged: number };
  assert.ok(before.untagged > 0);
  const topics = Array.from({ length: 12 }, (_, i) => ({
    name: i ? '主题 ' + i : tags[0].name,
    itemIds: ids.filter((_, j) => j % 12 === i || j === 0 && i === 1),
    summary: '· 概括 ' + i + '\n　· 细节',
  }));
  const request = (action: string, args: object) => h.kb.handle(user, TODAY, 'POST', '/api/notes/kb/' + action,
    { expectedOwnerId: user, ...args });
  const preview = await request('plan', { version: before.version, plan: { topics } });
  assert.equal(preview?.status, 200);
  assert.equal((await request('apply', { id: (preview!.body as { id: string }).id }))?.status, 200);
  const after = h.kb.overview(user, TODAY);
  assert.equal(after.untagged, 0);
  assert.equal(after.tags.length, 12);
  assert.ok(after.tags.some(tag => tag.id === tags[0].id));
  for (const tag of after.tags) {
    const expected = topics.find(topic => topic.name === tag.name)!;
    const page = h.kb.tagPage(user, tag.id)!;
    assert.deepEqual(page.items.map(item => item.id).sort(), [...expected.itemIds].sort());
    assert.equal(page.summary?.text, expected.summary);
    assert.equal(page.summary?.fresh, true);
  }
  assert.deepEqual(h.items(), saved);
});

test('只有涂鸦板的账号也跨日寄星，同一颗星只寄一次，原板变化、扣星、重新加星按编号处理', async t => {
  const { kb, notes, bear, items } = await fresh(t);
  const noteId = 'sketch-old';
  const paper = (starNote?: string, text = '坐船过河') => JSON.stringify({
    kind: 'sketch', v: 1, title: '路线', starNote, skipReview: true,
    shapes: [{ id: 'boat', kind: 'rect', text }], edges: [], strokes: [],
  });
  const start = { noteId, workDate: YESTERDAY, formatVersion: 1, placement: { color: SKETCH_COLOR } };
  assert.ok('note' in notes.create('u-kb', { ...start, opId: 'create', body: paper('sketch01') }));
  const save = (baseRev: number, key?: string) => {
    const saved = notes.saveBody('u-kb', { opId: 'save-' + baseRev, noteId, baseRev, formatVersion: 1, body: paper(key, '步行过桥') });
    assert.ok('ok' in saved);
  };
  assert.equal(kb.overview('u-kb', TODAY).pending, 1);
  await Promise.all([kb.tick(() => TODAY), kb.run('u-kb', TODAY, true)]);
  assert.equal(bear.prompts.length, 1);
  assert.deepEqual(kb.sentKeys('u-kb', YESTERDAY), ['sketch01']);
  assert.deepEqual(kb.sentKeys('u-other', YESTERDAY), []);
  assert.equal(items().length, 1);
  assert.equal(items()[0].kind, 'sketch');
  assert.equal(items()[0].source_lines, '[]');
  assert.equal(items()[0].source_rev, 1);
  assert.match(String(items()[0].text), /坐船过河/);
  save(1, 'sketch01');
  await kb.tick(() => TODAY);
  save(2);
  assert.equal(kb.overview('u-kb', TODAY).pending, 0);
  assert.equal(items().length, 1);
  save(3, 'sketch02');
  assert.equal((await kb.run('u-kb', TODAY, true)).sent, 1);
  assert.equal(items().length, 2);
  assert.match(String(items()[1].text), /步行过桥/);
});

test('空板和样稿不发给模型、不耗退避，填写后可寄，拒绝坏星键和无关纸色', async t => {
  const { kb, notes, bear } = await fresh(t);
  const noteId = 'sketch-blank';
  const sheet = {
    kind: 'sketch', v: 1, title: '样稿', starNote: 'blank001',
    shapes: [{ id: 'main', kind: 'text', text: '样稿', sampleText: '样稿' },
      { id: 'a', kind: 'rect', text: '未改的示例', sampleText: '未改的示例' }],
    edges: [{ label: '样稿连线', sampleLabel: '样稿连线' }], strokes: [{ points: [[12345, 9]] }],
  };
  const input = { workDate: YESTERDAY, formatVersion: 1, placement: { color: SKETCH_COLOR }, body: JSON.stringify(sheet) };
  assert.ok('note' in notes.create('u-kb', { ...input, opId: 'make', noteId }));
  assert.ok('note' in notes.create('u-kb', { ...input, opId: 'plain', noteId: 'note-plain', placement: {},
    body: JSON.stringify({ ...sheet, starNote: 'legacy01', shapes: [{ text: '旧贴原文' }] }) }));
  for (const starNote of ['坏星键', true, 123456, '']) {
    assert.ok('error' in notes.saveBody('u-kb', { opId: 'invalid-' + starNote, noteId, baseRev: 1, formatVersion: 1,
      body: JSON.stringify({ ...sheet, starNote }) }));
  }
  await kb.tick(() => TODAY);
  assert.equal((await kb.run('u-kb', TODAY, true)).status, 'empty');
  assert.equal(kb.autoRetry('u-kb').attempts, 0);
  assert.equal(bear.prompts.length, 0);
  assert.deepEqual(kb.sentKeys('u-kb', YESTERDAY), []);
  sheet.shapes[1].text = '写了自己的计划';
  notes.saveBody('u-kb', { opId: 'fill', noteId, baseRev: 1, body: JSON.stringify(sheet), formatVersion: 1 });
  await kb.tick(() => TODAY);
  assert.equal(bear.prompts.length, 1);
  assert.match(bear.prompts[0], /写了自己的计划/);
  assert.doesNotMatch(bear.prompts[0], /样稿|未改的示例|12345|旧贴原文/);
});

test('标签写法归一：全半角、大小写、空格标点、「的」算同一个；只差一个字的不算', () => {
  assert.equal(tagForm('ＡＩ 整理'), tagForm('ai整理'));
  assert.equal(tagForm('日记的项目'), tagForm('日记项目'));
  assert.equal(tagForm('读书·笔记'), tagForm('读书笔记'));
  assert.notEqual(tagForm('前端'), tagForm('后端'));
});

test('跨日寄：过去日子的星寄进来，今天的先不寄；行星连着要点一条，整张一篇、里面的行星算重点不另寄', async (t) => {
  const h = await fresh(t, fakeBear((text) => (text.includes('报表') ? ['内部报表'] : ['日记项目'])));
  h.create('n-line', YESTERDAY, '今天试内部报表\n　　旧流程下载 CSV\n　　新流程直接导出\n别的一行', { star: { 0: 'line01' } });
  h.create('n-whole', YESTERDAY, '日记项目\n只做打星一件事\n熊来清理', { starNote: 'whole1', star: { 1: 'empha1' } });
  h.create('n-today', TODAY, '今天的星', { star: { 0: 'today1' } });
  h.create('n-plain', YESTERDAY, '没打星的贴');

  const r = await h.kb.run('u-kb', TODAY, false);
  assert.deepEqual([r.status, r.sent, r.left], ['ready', 2, 0]);
  const items = h.items();
  assert.deepEqual(items.map((i) => [i.kind, i.source_note_id, i.source_date]), [['line', 'n-line', YESTERDAY], ['note', 'n-whole', YESTERDAY]]);
  assert.equal(items[0].text, '理：今天试内部报表\n　　旧流程下载 CSV\n　　新流程直接导出', '行星带着下面缩进的要点，不带别的行');
  assert.deepEqual(JSON.parse(String(items[0].source_lines)), [0, 1, 2]);
  assert.match(String(items[1].text), /只做打星一件事　（重点）/, '整张里打了星的行标成重点交给熊');
  assert.equal(items[1].text, '理：日记项目\n理：只做打星一件事　（重点）\n理：熊来清理', '连着同一个标签的几段合成一条');
  assert.deepEqual(JSON.parse(String(items[1].source_lines)), [0, 1, 2]);
  assert.deepEqual(h.kb.sentKeys('u-kb', YESTERDAY).sort(), ['empha1', 'line01', 'whole1'], '整张里的行星一起算寄过');
  assert.deepEqual(h.kb.sentKeys('u-kb', TODAY), [], '今天的星跨日才寄');
  assert.deepEqual(h.tags(), ['内部报表', '日记项目']);

  // 再跑一遍：寄过的不再寄。
  assert.equal((await h.kb.run('u-kb', TODAY, false)).status, 'empty');
  // 「现在就理」连今天的一起寄。
  assert.equal((await h.kb.run('u-kb', TODAY, true)).sent, 1);
  assert.deepEqual(h.kb.sentKeys('u-kb', TODAY), ['today1']);
});

test('改了字星还是那颗，不再寄；取消再打上是新编号，再寄一份，旧的那份还在', async (t) => {
  const h = await fresh(t);
  h.create('n1', YESTERDAY, '想法一', { star: { 0: 'first1' } });
  await h.kb.run('u-kb', TODAY, false);
  h.save('n1', '想法一改了', { star: { 0: 'first1' } });
  assert.equal((await h.kb.run('u-kb', TODAY, false)).status, 'empty', '改字不再寄');
  h.save('n1', '想法一改了', { star: { 0: 'again1' } });
  assert.equal((await h.kb.run('u-kb', TODAY, false)).sent, 1, '取消再打上：新的一颗');
  assert.deepEqual(h.items().map((i) => i.text), ['理：想法一', '理：想法一改了']);
});

test('标签：写法不同的并进已有的（含别名）；只差一个字的照熊说的新建；一条只挂一个', async (t) => {
  const answers = [['日记 项目'], ['ＡＩ整理', '前端'], ['后端', '读书', '饮食', '多出来的']];
  let n = 0;
  const h = await fresh(t, fakeBear(() => answers[n++] ?? ['随手记']));
  h.db.db.prepare("INSERT INTO kb_tags VALUES ('u-kb', 't-diary', '日记项目', 'now')").run();
  h.db.db.prepare("INSERT INTO kb_tags VALUES ('u-kb', 't-ai', 'AI 整理', 'now')").run();
  h.db.db.prepare("INSERT INTO kb_aliases VALUES ('u-kb', '前端开发', 't-ai')").run();
  h.create('n1', YESTERDAY, '第一\n第二\n第三', { star: { 0: 'aaaa01', 1: 'aaaa02', 2: 'aaaa03' } });
  await h.kb.run('u-kb', TODAY, false);
  assert.deepEqual(h.tags(), ['AI 整理', '后端', '日记项目'].sort());
  const count = h.db.db.prepare('SELECT COUNT(*) AS c FROM kb_item_tags').get() as { c: number };
  assert.equal(Number(count.c), 3, '熊给了几个也只挂第一个');
  // 提示词里带着已有标签和别名，让熊先挑已有的。
  assert.match(h.bear.prompts[0], /- AI 整理（也叫：前端开发）/);
});

test('模型没配、失败、回来的不成样子：星留着，不丢不报错，下一次再寄', async (t) => {
  let configured = false;
  const bear = fakeBear();
  const h = await fresh(t, bear, () => configured);
  h.create('n1', YESTERDAY, '想留下的', { star: { 0: 'keep01' } });
  assert.deepEqual(await h.kb.run('u-kb', TODAY, false), { status: 'unconfigured', sent: 0, left: 1 });
  configured = true;
  bear.set('fail');
  assert.deepEqual(await h.kb.run('u-kb', TODAY, false), { status: 'ready', sent: 0, left: 1 });
  bear.set('garbage');
  assert.equal((await h.kb.run('u-kb', TODAY, true)).left, 1);
  bear.set('ok');
  assert.equal((await h.kb.run('u-kb', TODAY, false)).left, 1, '后台失败后隔一阵才重试');
  h.later(11 * 60_000);
  assert.equal((await h.kb.run('u-kb', TODAY, false)).sent, 1);
});

test('寄的时候原件又改了：这次不收，下次按新的寄', async (t) => {
  const bear = fakeBear();
  const h = await fresh(t, bear);
  h.create('n1', YESTERDAY, '原来的', { star: { 0: 'race01' } });
  const original = bear.complete;
  (h.kb as unknown as { complete: typeof original }).complete = async (input) => {
    const out = await original(input);
    h.save('n1', '寄的时候改了', { star: { 0: 'race01' } });
    return out;
  };
  assert.equal((await h.kb.run('u-kb', TODAY, true)).sent, 0);
  (h.kb as unknown as { complete: typeof original }).complete = original;
  assert.equal((await h.kb.run('u-kb', TODAY, true)).sent, 1);
  assert.deepEqual(h.items().map((i) => i.text), ['理：寄的时候改了']);
});

test('模拟档：不走网络，原文去掉行首符号当清理结果，取 #词或字面词当标签', async (t) => {
  const mockBear = { complete: async ({ mock }: { mock: () => string }) => mock(), prompts: [], set: () => {} };
  const h = await fresh(t, mockBear as never);
  h.create('n1', YESTERDAY, '☐ 打星就是寄出去 #知识库\n　　不另设按钮', { star: { 0: 'mock01' } });
  assert.equal((await h.kb.run('u-kb', TODAY, false)).sent, 1);
  assert.equal(h.items()[0].text, '打星就是寄出去 #知识库\n不另设按钮');
  assert.ok(h.tags().includes('知识库'));
});

test('合成一次调：几张贴的星和「想记住」一起交给熊，一张贴的全文只写一次', async (t) => {
  const h = await fresh(t);
  h.create('n-a', YESTERDAY, '整张 A', { starNote: 'whola1' });
  h.create('n-b', YESTERDAY, '整张 B', { starNote: 'wholb1' });
  h.create('n-c', YESTERDAY, '第一行\n第二行\n第三行', { star: { 0: 'linec1', 2: 'linec2' } });
  h.kb.addMemo('u-kb', YESTERDAY, '想记住的一条');
  const r = await h.kb.run('u-kb', TODAY, false);
  assert.deepEqual([r.sent, r.left], [5, 0]);
  assert.equal(h.bear.prompts.length, 1, '一次调用');
  assert.equal(h.bear.prompts[0].split('第一行\n第二行\n第三行').length - 1, 1, '同一张贴的上下文只写一次');
  assert.deepEqual(h.items().map((i) => i.source_note_id).sort(), ['n-a', 'n-b', 'n-c', 'n-c', null].sort());
});

test('太大才拆：超过 20 条另开一批；一张贴的星总在同一批；按字数也拆', async (t) => {
  const h = await fresh(t);
  for (let i = 0; i < 25; i++) h.create(`n-${String(i).padStart(2, '0')}`, YESTERDAY, `第 ${i} 条`, { star: { 0: `many${String(i).padStart(2, '0')}` } });
  const r = await h.kb.run('u-kb', TODAY, false);
  assert.deepEqual([r.sent, r.left], [25, 0]);
  assert.equal(h.bear.prompts.length, 2, '20 + 5');
  // 装批本身：不拆开一个单位，超大的自己一批，按字数也拆。
  const weigh = (u: { chars: number; items: number }) => u;
  assert.deepEqual(packUnits([{ chars: 10, items: 19 }, { chars: 10, items: 3 }], weigh).map((p) => p.length), [1, 1], '19 + 3 超过 20 条');
  assert.deepEqual(packUnits([{ chars: 5000, items: 1 }, { chars: 4000, items: 1 }, { chars: 100, items: 1 }], weigh).map((p) => p.length), [1, 2], '按字数');
  assert.deepEqual(packUnits([{ chars: 9000, items: 1 }], weigh).map((p) => p.length), [1], '一个就超的自己一批');
  assert.deepEqual(PACK_LIMITS, { maxChars: 8000, maxItems: 20 });
});

test('一批里一张贴在寄的时候被改了：只有它等下次，同批别的照收', async (t) => {
  const bear = fakeBear();
  const h = await fresh(t, bear);
  h.create('n1', YESTERDAY, '会被改的', { star: { 0: 'race11' } });
  h.create('n2', YESTERDAY, '不会被改的', { star: { 0: 'calm11' } });
  const original = bear.complete;
  (h.kb as unknown as { complete: typeof original }).complete = async (input) => {
    const out = await original(input);
    h.save('n1', '寄的时候改了', { star: { 0: 'race11' } });
    return out;
  };
  const r = await h.kb.run('u-kb', TODAY, true);
  assert.deepEqual([r.sent, r.left], [1, 1]);
  assert.deepEqual(h.items().map((i) => i.source_note_id), ['n2']);
});

test('纪要里「想记住」点淡星：同一条只排一次队；寄到后标成寄到了', async (t) => {
  const h = await fresh(t);
  const key = h.kb.addMemo('u-kb', YESTERDAY, '报表要验证空数据');
  assert.equal(h.kb.addMemo('u-kb', YESTERDAY, '报表要验证空数据'), key);
  assert.deepEqual(h.kb.memos('u-kb', YESTERDAY), { 报表要验证空数据: 'queued' });
  const r = await h.kb.run('u-kb', TODAY, false);
  assert.equal(r.sent, 1);
  assert.deepEqual(h.kb.memos('u-kb', YESTERDAY), { 报表要验证空数据: 'sent' });
  assert.equal(h.items()[0].kind, 'memo');
  assert.equal(h.items()[0].source_note_id, null);
  // 接口：日期、字不对不收。
  assert.equal((await h.kb.handle('u-kb', TODAY, 'POST', '/api/notes/kb/memo', { date: '2026-12-01', text: '未来' }))?.status, 400);
  assert.equal((await h.kb.handle('u-kb', TODAY, 'POST', '/api/notes/kb/memo', { date: YESTERDAY, text: '' }))?.status, 400);
});

test('知识库窗口：标签按条目多少排、待寄几条、一页条目；改一条记成人改过；撕掉和拼回', async (t) => {
  const h = await fresh(t, fakeBear((text) => (text.includes('报表') ? ['内部报表'] : ['工作'])));
  h.create('n1', YESTERDAY, '报表一\n报表二\n报表三\n别的', { star: { 0: 'ovw001', 1: 'ovw002', 2: 'ovw003', 3: 'ovw005' } });
  h.create('n2', TODAY, '今天的', { star: { 0: 'ovw004' } });
  assert.equal(h.kb.overview('u-kb', TODAY).pending, 5, '还没寄的五颗星');
  await h.kb.run('u-kb', TODAY, false);
  const view = h.kb.overview('u-kb', TODAY);
  assert.deepEqual(view.tags.map((x) => [x.name, x.count]), [['内部报表', 3], ['工作', 1]]);
  assert.deepEqual([view.untagged, view.pending], [0, 1]);
  const work = view.tags[0].id;
  const page = h.kb.tagPage('u-kb', work)!;
  assert.equal(page.items.length, 3);
  assert.equal(page.summary, null);
  assert.ok(h.kb.editItem('u-kb', page.items[0].id, '  人改过的字  '));
  assert.deepEqual([h.kb.tagPage('u-kb', work)!.items.find((i) => i.id === page.items[0].id)!.text, h.kb.tagPage('u-kb', work)!.items[0].edited], ['人改过的字', true]);
  assert.equal(h.kb.editItem('u-kb', page.items[0].id, '   '), false, '空的不收');
  assert.ok(h.kb.setItemDeleted('u-kb', page.items[1].id, true));
  assert.equal(h.kb.tagPage('u-kb', work)!.items.length, 2);
  assert.ok(h.kb.setItemDeleted('u-kb', page.items[1].id, false), '拼回来');
  assert.equal(h.kb.tagPage('u-kb', work)!.items.length, 3);
  assert.equal(h.kb.tagPage('u-kb', 'no-such-tag'), null);
});

test('标签：改名记下旧名当别名，改成别的标签的写法就并过去；拖到另一个上合并，以后不再长出来；撕掉标签条目留着进「没贴标签」', async (t) => {
  let answer = ['日记项目'];
  const h = await fresh(t, fakeBear(() => answer));
  h.create('n1', YESTERDAY, '一', { star: { 0: 'tag001' } });
  await h.kb.run('u-kb', TODAY, false);
  const diary = h.kb.overview('u-kb', TODAY).tags[0].id;
  assert.deepEqual(h.kb.renameTag('u-kb', diary, '日记'), { ok: true });
  assert.equal(h.kb.overview('u-kb', TODAY).tags[0].name, '日记');
  // 熊又写了旧名：并进改过名的那一个，不再长出「日记项目」。
  h.create('n2', YESTERDAY, '二', { star: { 0: 'tag002' } });
  await h.kb.run('u-kb', TODAY, false);
  assert.deepEqual(h.kb.overview('u-kb', TODAY).tags.map((x) => [x.name, x.count]), [['日记', 2]]);
  // 合并：「随笔」拖到「日记」上。
  answer = ['随笔'];
  h.create('n3', YESTERDAY, '三', { star: { 0: 'tag003' } });
  await h.kb.run('u-kb', TODAY, false);
  const essay = h.kb.overview('u-kb', TODAY).tags.find((x) => x.name === '随笔')!.id;
  assert.ok(h.kb.mergeTags('u-kb', essay, diary));
  assert.deepEqual(h.kb.overview('u-kb', TODAY).tags.map((x) => [x.name, x.count]), [['日记', 3]]);
  h.create('n4', YESTERDAY, '四', { star: { 0: 'tag004' } });
  await h.kb.run('u-kb', TODAY, false);
  assert.deepEqual(h.kb.overview('u-kb', TODAY).tags.map((x) => [x.name, x.count]), [['日记', 4]], '「随笔」不再长出来');
  // 改名改成已有标签的写法：并过去。
  answer = ['读书'];
  h.create('n5', YESTERDAY, '五', { star: { 0: 'tag005' } });
  await h.kb.run('u-kb', TODAY, false);
  const book = h.kb.overview('u-kb', TODAY).tags.find((x) => x.name === '读书')!.id;
  assert.deepEqual(h.kb.renameTag('u-kb', book, ' 日 记 '), { ok: true, into: diary });
  // 撕掉标签：条目留着，收进「没贴标签」。
  assert.ok(h.kb.removeTag('u-kb', diary));
  const view = h.kb.overview('u-kb', TODAY);
  assert.deepEqual([view.tags.length, view.untagged], [0, 5]);
  assert.equal(h.kb.tagPage('u-kb', UNTAGGED)!.items.length, 5);
});

test('同标签 121 条仍只理最近 120 条，提示词、覆盖数和重理条件一致', async (t) => {
  const h = await fresh(t);
  for (let i = 0; i < 121; i++) h.create(`n-${i}`, YESTERDAY, `【记录${i}】`, { starNote: `record${i}` });
  await h.kb.run('u-kb', TODAY, false);
  const tag = h.kb.overview('u-kb', TODAY).tags[0].id;
  const page = () => h.kb.tagPage('u-kb', tag)!;
  const items = page().items;
  assert.equal(items.length, 121);
  h.bear.prompts.length = 0;
  await h.kb.summarize('u-kb', tag);
  assert.equal(h.bear.prompts.length, 1);
  const [prompt] = h.bear.prompts;
  for (const item of items.slice(0, 120)) assert.ok(prompt.includes(item.text));
  assert.ok(!prompt.includes(items[120].text));
  assert.equal(page().summary!.sourceCount, 120);
  h.kb.editItem('u-kb', items[120].id, '改了范围以外的一条');
  assert.equal(page().summary!.fresh, true);
  h.kb.editItem('u-kb', items[119].id, '改了范围以内的最后一条');
  assert.equal(page().summary!.fresh, false);
  assert.equal(page().summary!.sourceCount, null);
  // 移除后，原来第 121 条补进前 120 条，新的汇总指纹应当覆盖它。
  const { call, remove } = knowledgeClient(h.kb);
  const plan = await remove(items[0].id, [{ tagId: tag, summary: '· 剩余记录' }]);
  await call('apply', { id: plan.id });
  assert.equal(page().summary?.sourceCount, 120);
  h.kb.editItem('u-kb', items[120].id, '现在已在范围内');
  assert.equal(page().summary?.fresh, false);
});

test('汇总：熊理一页，记下用了哪些条目；条目变了标成要重理；没配不理；模拟档不走网络', async (t) => {
  const h = await fresh(t);
  h.create('n1', YESTERDAY, '一\n二', { star: { 0: 'sum001', 1: 'sum002' } });
  await h.kb.run('u-kb', TODAY, false);
  const tag = h.kb.overview('u-kb', TODAY).tags[0].id;
  const bear = h.bear;
  bear.prompts.length = 0;
  const r = await h.kb.summarize('u-kb', tag) as { status: string; summary: { text: string; fresh: boolean } };
  assert.equal(r.status, 'ready');
  assert.equal(r.summary.fresh, true);
  assert.equal(r.summary.text, '· 第一点\n　· 细节\n· 第二点');
  assert.match(bear.prompts[0], /「随手记」这个标签下/);
  const page = h.kb.tagPage('u-kb', tag)!;
  h.kb.editItem('u-kb', page.items[0].id, '改了一条');
  assert.equal(h.kb.tagPage('u-kb', tag)!.summary!.fresh, false, '条目变了要重理');
  assert.equal(((await h.kb.summarize('u-kb', UNTAGGED)) as { status: string }).status, 'missing');
});

test('汇总：熊回的 JSON 收成一点一行、次点缩进；不是 JSON 按行收；空的、别的 JSON 算没理出来', () => {
  assert.equal(summaryText('{"points":[{"text":"甲","sub":["细节一"," "]},"乙",{"text":" ","sub":["没主点的不要"]}]}'), '· 甲\n　· 细节一\n· 乙');
  assert.equal(summaryText('· 甲\n  - 细节\n· 乙'), '· 甲\n　· 细节\n· 乙');
  assert.equal(summaryText('{"points":["甲","  乙  "]}'), '· 甲\n· 乙');
  assert.equal(summaryText('```json\n{"points":["甲"]}\n```'), '· 甲');
  assert.equal(summaryText('· 甲\n- 乙\n1. 丙'), '· 甲\n· 乙\n· 丙');
  assert.equal(summaryText(''), '');
  assert.equal(summaryText(null), '');
  assert.equal(summaryText('{"items":[]}'), '');
  assert.equal(summaryText('{"points":[]}'), '');
});

test('汇总和入库各看各的模型配没配好', async (t) => {
  const h = await fresh(t, fakeBear(), (callId) => callId === 'kb-ingest');
  h.create('n1', YESTERDAY, '一\n二', { star: { 0: 'cfg001', 1: 'cfg002' } });
  const r = await h.kb.run('u-kb', TODAY, false);
  assert.equal(r.sent, 2);
  const tag = h.kb.overview('u-kb', TODAY).tags[0].id;
  assert.equal(((await h.kb.summarize('u-kb', tag)) as { status: string }).status, 'unconfigured');
});

test('整张星按行归类：连着同一个标签的几段合成一条，标签变了另起一条；子项跟着上一行；一颗星算寄过一次', async (t) => {
  const h = await fresh(t, fakeBear((text) => (text.includes('飞镖') ? ['创新灵感'] : ['问题定义'])));
  h.create('n1', YESTERDAY, '好的想法要弄清为什么\n　　背后的驱动\n多数人还是少数人的问题\n\n往墙上乱飞飞镖不行', { starNote: 'split1' });
  const r = await h.kb.run('u-kb', TODAY, false);
  assert.deepEqual([r.sent, r.left], [1, 0]);
  assert.match(h.bear.prompts[0], /段数：3\n原文：\n<<<\n【1】好的想法要弄清为什么\n　　背后的驱动\n【2】多数人还是少数人的问题\n【3】往墙上乱飞飞镖不行\n>>>/);
  const items = h.items();
  assert.deepEqual(items.map((i) => [i.text, JSON.parse(String(i.source_lines))]), [
    ['理：好的想法要弄清为什么\n　　背后的驱动\n理：多数人还是少数人的问题', [0, 1, 2]],
    ['理：往墙上乱飞飞镖不行', [4]],
  ]);
  assert.deepEqual(h.kb.overview('u-kb', TODAY).tags.map((x) => [x.name, x.count]), [['创新灵感', 1], ['问题定义', 1]], '一条一个标签，两页内容不重');
  assert.deepEqual(h.kb.sentKeys('u-kb', YESTERDAY), ['split1']);
});

test('熊回的不按段：只回 text 的当整段一条；段号不对的按顺序接着算', async (t) => {
  const answers = [
    (key: string) => ({ key, text: '整段一条', tags: ['甲', '乙'] }),
    (key: string) => ({ key, parts: [{ from: 9, to: 0, tag: '丙', text: '头一段' }, { tag: '丁', text: '下一段' }, { tag: '丁', text: '【3】再下一段' }] }),
  ];
  let n = 0;
  const bear = {
    prompts: [] as string[],
    complete: async ({ prompt }: { prompt: string }) => JSON.stringify({ items: [answers[n++](/编号：(\S+)/.exec(prompt)![1])] }),
  };
  const h = await fresh(t, bear as never);
  h.create('n1', YESTERDAY, '一\n二', { starNote: 'loose1' });
  await h.kb.run('u-kb', TODAY, false);
  h.create('n2', YESTERDAY, '一\n二\n三', { starNote: 'loose2' });
  await h.kb.run('u-kb', TODAY, false);
  assert.deepEqual(h.items().map((i) => [i.text, JSON.parse(String(i.source_lines))]), [
    ['整段一条', [0, 1]],
    ['头一段', [0]],
    ['下一段\n再下一段', [1, 2]],
  ]);
  assert.deepEqual(h.tags(), ['丁', '丙', '甲'].sort());
});

test('一条也理汇总（用户 11-24）：只有一条的标签调一次熊、出得来汇总；「没贴标签」那页照旧不理', async (t) => {
  const h = await fresh(t);
  h.create('n1', YESTERDAY, '一\n二', { star: { 0: 'one001', 1: 'one002' } });
  await h.kb.run('u-kb', TODAY, false);
  const tag = h.kb.overview('u-kb', TODAY).tags[0].id;
  h.kb.setItemDeleted('u-kb', h.kb.tagPage('u-kb', tag)!.items[0].id, true);
  assert.equal(h.kb.tagPage('u-kb', tag)!.items.length, 1);
  h.bear.prompts.length = 0;
  const r = await h.kb.summarize('u-kb', tag) as { status: string; summary: { text: string } };
  assert.equal(r.status, 'ready');
  assert.equal(h.bear.prompts.length, 1, '调了一次熊');
  assert.equal(h.kb.tagPage('u-kb', tag)!.summary!.text, '· 第一点\n　· 细节\n· 第二点');
  // 模拟档：只有一条也出得来汇总，不走网络。
  const mockBear = { complete: async ({ mock }: { mock: () => string }) => mock(), prompts: [], set: () => {} };
  const m = await fresh(t, mockBear as never);
  m.create('n1', YESTERDAY, '只有这一条 #独苗', { star: { 0: 'one003' } });
  await m.kb.run('u-kb', TODAY, false);
  const solo = m.kb.overview('u-kb', TODAY).tags.find((x) => x.name === '独苗')!;
  assert.equal(solo.count, 1);
  assert.equal(((await m.kb.summarize('u-kb', solo.id)) as { status: string }).status, 'ready');
  assert.ok(m.kb.tagPage('u-kb', solo.id)!.summary!.text.startsWith('· '));
  // 撕掉唯一的标签：条目进「没贴标签」，那一页不理汇总。
  m.kb.removeTag('u-kb', solo.id);
  assert.equal(m.kb.tagPage('u-kb', UNTAGGED)!.summary, null);
  assert.equal(((await m.kb.summarize('u-kb', UNTAGGED)) as { status: string }).status, 'missing');
});

test('条目标题（用户 11-24）：熊起的标题存下来，合成一条时留前一条的；没给的用正文第一行兜底、不写回；改标题不动正文、汇总不用重理', async (t) => {
  const answers = [
    (key: string) => ({ key, parts: [
      { from: 1, to: 1, tag: '饮品统计', title: '拖拽误计数', text: '1. 松手时会误计数\n2. 想要撤回计数' },
      { from: 2, to: 2, tag: '饮品统计', title: '撤回交互', text: '点瓶子出一个短暂的撤销' },
      { from: 3, to: 3, tag: '别的', text: '☐ 3. 没有标题的这一条写得很长很长很长' },
    ] }),
  ];
  const bear = {
    prompts: [] as string[],
    complete: async ({ prompt, business }: { prompt: string; business: string }) => (business === 'kb-summary'
      ? JSON.stringify({ points: ['一点'] })
      : JSON.stringify({ items: [answers[0](/编号：(\S+)/.exec(prompt)![1])] })),
  };
  const h = await fresh(t, bear as never);
  h.create('n1', YESTERDAY, '甲\n乙\n丙', { starNote: 'title1' });
  await h.kb.run('u-kb', TODAY, false);
  assert.deepEqual(h.items().map((i) => [i.title, i.text]), [
    ['拖拽误计数', '1. 松手时会误计数\n2. 想要撤回计数\n点瓶子出一个短暂的撤销'],
    ['', '☐ 3. 没有标题的这一条写得很长很长很长'],
  ], '同一个标签连着的合成一条，标题留前一条的；没给标题的存空');
  const view = h.kb.overview('u-kb', TODAY);
  const other = h.kb.tagPage('u-kb', view.tags.find((x) => x.name === '别的')!.id)!;
  assert.equal(other.items[0].title, '没有标题的这一条写得很长…', '兜底：去掉行首符号和序号，压到 12 个字');
  assert.equal(h.items()[1].title, '', '兜底只用来显示，不写回');
  const drink = view.tags.find((x) => x.name === '饮品统计')!.id;
  await h.kb.summarize('u-kb', drink);
  const id = h.kb.tagPage('u-kb', drink)!.items[0].id;
  assert.equal((await h.kb.handle('u-kb', TODAY, 'POST', '/api/notes/kb/item', { id, title: '  饮品\n误计数  ' }))?.status, 200);
  const after = h.kb.tagPage('u-kb', drink)!;
  assert.deepEqual([after.items[0].title, after.items[0].text, after.items[0].edited], ['饮品 误计数', '1. 松手时会误计数\n2. 想要撤回计数\n点瓶子出一个短暂的撤销', true]);
  assert.equal(after.summary!.fresh, true, '改标题不用重理汇总');
  assert.equal((await h.kb.handle('u-kb', TODAY, 'POST', '/api/notes/kb/item', { id, title: '   ' }))?.status, 404, '空标题不收');
  assert.equal([...h.kb.tagPage('u-kb', drink)!.items[0].title].length <= 20, true);
  assert.equal(h.kb.listItems()[0].title !== undefined, true, '管理页的只读列表也带标题');
});

test('老库里条目没有标题这一列：起来时补上，老条目留空、显示用正文第一行', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'doubear-kb-old-'));
  const db = new DouBearStore(root);
  t.after(async () => { db.close(); await rm(root, { recursive: true, force: true }); });
  db.db.exec(`CREATE TABLE kb_items (
    user_id TEXT NOT NULL, item_id TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL,
    source_date TEXT NOT NULL, source_note_id TEXT, source_lines TEXT NOT NULL DEFAULT '[]', source_rev INTEGER NOT NULL DEFAULT 0,
    edited INTEGER NOT NULL DEFAULT 0, deleted INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, item_id))`);
  db.db.prepare(`INSERT INTO kb_items (user_id, item_id, kind, text, source_date, created_at, updated_at) VALUES ('u-kb', 'old1', 'line', '• 老条目第一行\n第二行', ?, 'x', 'x')`).run(YESTERDAY);
  const notes = new NoteStore(db.db);
  const kb = new KnowledgeBase(db.db, notes, (async () => null) as never, () => true);
  new KnowledgeBase(db.db, notes, (async () => null) as never, () => true);
  const cols = (db.db.prepare('PRAGMA table_info(kb_items)').all() as Array<{ name: string }>).map((c) => c.name);
  assert.ok(cols.includes('title'));
  assert.equal(kb.tagPage('u-kb', UNTAGGED)!.items[0].title, '老条目第一行');
});

test('提示词里的规矩在：入库分行、起标题；汇总一条也理成主次两层', async () => {
  const { readFile } = await import('node:fs/promises');
  const ingest = await readFile(new URL('../prompts/kb-ingest.md', import.meta.url), 'utf8');
  const summary = await readFile(new URL('../prompts/kb-summary.md', import.meta.url), 'utf8');
  assert.match(ingest, /一件事另起一行/);
  assert.match(ingest, /原文有序号就保留序号，没有就不加/);
  assert.match(ingest, /不自己加小标题，不拆成字段/);
  assert.match(ingest, /不超过 12 个字/);
  assert.match(ingest, /"title": /);
  assert.match(ingest, /优先复用.*已有标签.*别名.*正式名称/);
  assert.match(ingest, /不能凭同贴.*推断项目归属/);
  assert.match(ingest, /不漏段、不重叠/);
  assert.match(summary, /只有一条时也理成主次两层/);
  assert.match(summary, /跨条合并重复观点/);
  assert.match(summary, /只有一句话.*sub 留空/);
  assert.doesNotMatch(summary, /主点不超过条目数/);
});

test('后台寄送一直失败正好 5 次后停，间隔 1、5、15、60 分钟；没配好和手动都不计；清掉之后马上能再试', async (t) => {
  let configured = false;
  const bear = fakeBear();
  const h = await fresh(t, bear, () => configured);
  h.create('n1', YESTERDAY, '想留下的', { star: { 0: 'keep01' } });
  assert.equal((await h.kb.run('u-kb', TODAY, false)).status, 'unconfigured');
  assert.equal(bear.prompts.length, 0);
  assert.equal(h.kb.autoRetry('u-kb').attempts, 0, '没配好不计次数');
  configured = true;
  bear.set('fail');
  const origin = Date.parse('2026-11-23T08:00:00Z');
  const waits = [1, 5, 15, 60].map((minutes) => minutes * 60_000);
  for (let i = 0; i < 4; i++) {
    const before = bear.prompts.length;
    assert.equal((await h.kb.run('u-kb', TODAY, false)).left, 1);
    assert.equal(bear.prompts.length, before + 1, `第 ${i + 1} 次应该调`);
    const state = h.kb.autoRetry('u-kb');
    assert.equal(state.attempts, i + 1);
    assert.equal(state.stopped, false);
    assert.equal(Date.parse(state.nextAt ?? ''), origin + waits.slice(0, i + 1).reduce((sum, wait) => sum + wait, 0));
    await h.kb.run('u-kb', TODAY, false);
    assert.equal(bear.prompts.length, before + 1, '没到点不再调');
    await h.kb.run('u-kb', TODAY, true);
    assert.equal(bear.prompts.length, before + 2, '手动不等、不受上限');
    assert.equal(h.kb.autoRetry('u-kb').attempts, i + 1, '手动失败不记次数');
    h.later(waits[i]);
  }
  const beforeFifth = bear.prompts.length;
  assert.equal((await h.kb.run('u-kb', TODAY, false)).left, 1);
  assert.equal(bear.prompts.length, beforeFifth + 1);
  assert.equal(h.kb.autoRetry('u-kb').attempts, 5);
  assert.equal(h.kb.autoRetry('u-kb').stopped, true);
  assert.equal(h.kb.autoRetry('u-kb').nextAt, null);
  const stoppedCalls = bear.prompts.length;
  h.later(24 * 60 * 60_000);
  await h.kb.run('u-kb', TODAY, false);
  await h.kb.run('u-kb', TODAY, false, { ignoreWait: true });
  assert.equal(bear.prompts.length, stoppedCalls, '第 6 次不调，不等间隔也不调');
  await h.kb.run('u-kb', TODAY, true);
  assert.equal(bear.prompts.length, stoppedCalls + 1, '停了以后手动还能点一次');
  assert.equal(h.kb.autoRetry('u-kb').attempts, 5);
  h.kb.clearAutoRetry();
  await h.kb.run('u-kb', TODAY, false);
  assert.equal(bear.prompts.length, stoppedCalls + 2, '清掉之后马上再试');
  assert.equal(h.kb.autoRetry('u-kb').attempts, 1);
});

test('全部寄完，失败次数清零；今天的星失败后，按真正的今天跑不会把次数清掉', async (t) => {
  const bear = fakeBear();
  const h = await fresh(t, bear);
  h.create('n1', YESTERDAY, '第一颗', { star: { 0: 'one001' } });
  bear.set('fail');
  await h.kb.run('u-kb', TODAY, false);
  assert.equal(h.kb.autoRetry('u-kb').attempts, 1);
  bear.set('ok');
  h.later(60_000);
  assert.equal((await h.kb.run('u-kb', TODAY, false)).sent, 1);
  assert.deepEqual(h.kb.autoRetry('u-kb'), { attempts: 0, nextAt: null, stopped: false });
  h.create('n2', YESTERDAY, '第二颗', { star: { 0: 'two002' } });
  assert.equal((await h.kb.run('u-kb', TODAY, false)).sent, 1, '清掉之后不用再等');

  h.create('n-today', TODAY, '今天的星', { star: { 0: 'today1' } });
  bear.set('fail');
  const before = bear.prompts.length;
  assert.equal((await h.kb.run('u-kb', '2026-11-24', false)).left, 1);
  assert.equal(h.kb.autoRetry('u-kb').attempts, 1);
  assert.equal((await h.kb.run('u-kb', TODAY, false)).status, 'empty');
  assert.equal(h.kb.autoRetry('u-kb').attempts, 1, '今天的星还没寄完，按今天跑不能把次数清掉');
  assert.equal(bear.prompts.length, before + 1);
});

test('R4：模型/账本抛错仍计入退避与 5 次封顶，坏用户不阻断后续用户', async (t) => {
  let calls = 0;
  const throwingBear = {
    prompts: [] as string[],
    async complete() {
      calls += 1;
      throw new Error('simulated ENOSPC in ledger');
    },
  };
  const h = await fresh(t, throwingBear as any);
  h.create('n-fail', YESTERDAY, '会抛错的星', { star: { 0: 'err001' } });
  // 连续 6 轮 tick（不推进时间）：第 1 轮调用后进入退避，后续不重复调用
  for (let i = 0; i < 6; i += 1) await h.kb.tick(() => TODAY);
  assert.equal(calls, 1, '单次抛错后必须计入退避，不得每轮重复扣费');
  assert.equal(h.kb.autoRetry('u-kb').attempts, 1);

  // 推进时间直达 5 次上限
  for (let i = 0; i < 6; i += 1) {
    h.later(61 * 60_000);
    await h.kb.tick(() => TODAY);
  }
  assert.equal(calls, 5, '失败 5 次必须封顶');
  assert.equal(h.kb.autoRetry('u-kb').stopped, true);
});

test('知识库排队时切语：在途结果丢弃，旧「现在就理」不借另一台设备的语言发出', async t => {
  const h = await fresh(t);
  const user = 'u-kb';
  h.create('n-queued', YESTERDAY, '仍要寄的原文', { starNote: 'queued01' });
  saveReviewLanguage(h.db.db, user, 'en');
  const active = h.kb.run(user, TODAY, false);
  const queued = h.kb.run(user, TODAY, true);
  assert.equal(h.bear.prompts.length, 1);
  saveReviewLanguage(h.db.db, user, 'zh-CN');
  for (const result of await Promise.all([active, queued])) {
    assert.deepEqual(result, { status: 'ready', sent: 0, left: 1 });
  }
  assert.equal(h.bear.prompts.length, 1);
  assert.match(h.bear.prompts[0], /使用英文输出/);
  assert.deepEqual(h.items(), []);
  assert.deepEqual(h.kb.sentKeys(user, YESTERDAY), []);
  assert.equal(h.kb.autoRetry(user).attempts, 0);
  assert.equal((await h.kb.run(user, TODAY, true)).sent, 1);
  assert.match(h.bear.prompts[1], /使用简体中文输出[\s\S]*仍要寄的原文/);
  assert.deepEqual(h.kb.sentKeys(user, YESTERDAY), ['queued01']);
});

test('知识库同语言排队：手动只补今天的星，跨日后台出队时读账号最新语言', async t => {
  const h = await fresh(t);
  const user = 'u-kb';
  h.create('n-before', YESTERDAY, '昨天的星', { starNote: 'before01' });
  h.create('n-today', TODAY, '今天的星', { starNote: 'today001' });
  saveReviewLanguage(h.db.db, user, 'en');
  const background = h.kb.run(user, TODAY, false);
  const manual = h.kb.run(user, TODAY, true);
  assert.equal((await background).sent, 1);
  assert.equal((await manual).sent, 1);
  assert.match(h.bear.prompts[1], /使用英文输出[\s\S]*今天的星/);
  assert.doesNotMatch(h.bear.prompts[1], /昨天的星/);
  h.create('n-next', YESTERDAY, '新加的星', { starNote: 'added001' });
  const old = h.kb.run(user, TODAY, true);
  const later = h.kb.run(user, TODAY, false);
  saveReviewLanguage(h.db.db, user, 'zh-CN');
  assert.equal((await old).left, 1);
  assert.equal((await later).sent, 1);
  assert.match(h.bear.prompts[3], /使用简体中文输出[\s\S]*新加的星/);
  assert.equal(h.items().length, 3);
});

test('知识库分包：切语后旧请求抛错不扣重试次数，不续寄剩余包，已寄部分不重发', async t => {
  const bear = fakeBear();
  const complete = bear.complete;
  bear.complete = async input => {
    const out = await complete(input);
    if (bear.prompts.length === 2) {
      saveReviewLanguage(h.db.db, 'u-kb', 'en');
      throw new Error('旧语言请求迟到');
    }
    return out;
  };
  const h = await fresh(t, bear);
  const count = 2 * PACK_LIMITS.maxItems + 1;
  for (let i = 0; i < count; i++) h.create('n-pack-' + i, YESTERDAY, '原文' + i, { starNote: 'letter' + i });
  const first = await h.kb.run('u-kb', TODAY, false);
  assert.equal(bear.prompts.length, 2);
  assert.equal(first.sent, PACK_LIMITS.maxItems);
  assert.equal(first.left, count - first.sent);
  assert.equal(h.kb.autoRetry('u-kb').attempts, 0);
  const second = await h.kb.run('u-kb', TODAY, false);
  assert.equal(second.sent, first.left);
  assert.equal(second.left, 0);
  assert.equal(bear.prompts.length, 4);
  for (const prompt of bear.prompts.slice(2)) assert.match(prompt, /使用英文输出/);
  assert.equal(h.items().length, count);
});

test('知识库跟随同步的界面语言，英文长标签不截断，切换不重寄或重算旧汇总', async t => {
  const h = await fresh(t, fakeBear(() => ['Project Management']));
  h.create('n-language', YESTERDAY, '原文不改', { starNote: 'whole1' });
  saveReviewLanguage(h.db.db, 'u-kb', 'en');
  assert.equal((await h.kb.run('u-kb', TODAY, false)).sent, 1);
  assert.deepEqual(h.tags(), ['Project Management']);
  assert.match(h.bear.prompts[0], /使用英文输出[\s\S]*原文不改/);
  const id = h.kb.overview('u-kb', TODAY).tags[0].id;
  await h.kb.summarize('u-kb', id);
  assert.match(h.bear.prompts[1], /使用英文输出/);
  saveReviewLanguage(h.db.db, 'u-kb', 'zh-CN');
  assert.equal(h.kb.tagPage('u-kb', id)?.summary?.fresh, true);
  assert.equal(h.kb.overview('u-kb', TODAY).pending, 0);
  assert.equal(h.bear.prompts.length, 2);
  assert.equal(h.kb.renameTag('u-kb', id, 'Project Management Notes').ok, true);
  assert.equal(h.kb.renameTag('u-kb', id, 'x'.repeat(49)).ok, false);
  assert.deepEqual(h.tags(), ['Project Management Notes']);
});
