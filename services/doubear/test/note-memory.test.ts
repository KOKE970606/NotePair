import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { normalizeStructure } from '../src/card.ts';
import { NoteMemory } from '../src/note-memory.ts';
import { NoteReview } from '../src/note-review.ts';
import { createNotesApi, NoteStore, parseNoteBody, type NoteImage } from '../src/notes.ts';
import { DouBearStore } from '../src/store.ts';
import { EventLog } from '../src/events.ts';

const today = '2026-11-12';
const yesterday = '2026-11-11';
const earlier = '2026-11-09';
const account = { id: 'alice', name: 'Alice' };

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'doubear-memory-'));
  const db = new DouBearStore(root);
  t.after(async () => { db.close(); await rm(root, { recursive: true, force: true }); });
  const notes = new NoteStore(db.db, db.noteAssetsDir);
  const review = new NoteReview(db.db, notes, async ({ draft }) => ({
    summary: draft, carry: '',
    structure: normalizeStructure({ overview: draft, tags: ['报表', '待排除'], points: [{ text: '报表已经交付', tags: ['报表'] }] }, [])!,
  }), () => true);
  const memory = new NoteMemory(notes, review);
  const api = createNotesApi({ store: notes, log: new EventLog(root), memory,
    now: () => new Date(today + 'T10:00:00Z'), readReview: (user, date) => review.read(user, date) });
  function add(noteId: string, workDate: string, body: string, user = account.id) {
    return notes.create(user, { opId: randomUUID(), noteId, workDate, body, formatVersion: 1, placement: {} });
  }
  function call(path: string, body?: unknown, user = account) {
    const url = new URL(path, 'http://localhost/api/notes/');
    return api.handle({ method: body ? 'POST' : 'GET', path: url.pathname, query: url.searchParams, body, user });
  }
  return { notes, review, db, add, call };
}

test('无标题原件可按关键词和日期找回，同名记录须经用户确认才串成同一事项', async t => {
  const { notes, add, call } = await fixture(t);
  add('first-report', earlier, '报表导出空白，排查问题');
  add('other-report', yesterday, '报表排版和配色调整');
  add('today-report', today, '报表导出问题已经修复');
  add('private-report', yesterday, '报表导出出现故障', 'bob');
  add('daily-plan-' + today, today, '今天规划');
  const search = async (query: Record<string, string>) =>
    (await call('memory/search?' + new URLSearchParams(query))).body as { entries: Array<{ noteId: string; date: string }> };
  assert.deepEqual((await search({ q: '报表导出', from: earlier, to: yesterday })).entries.map(row => row.noteId), ['first-report']);
  assert.deepEqual((await search({ q: '今天规划' })).entries, []);
  const anchor = 'today-report';
  assert.ok((await search({ mode: 'related', anchor })).entries.some(row => row.noteId === 'first-report'));
  assert.deepEqual((await search({ mode: 'linked', anchor })).entries, []);
  assert.equal((await call('memory/link', { from: anchor, to: 'private-report', linked: true })).status, 404);
  await call('memory/link', { from: anchor, to: 'first-report', linked: true });
  assert.deepEqual((await search({ mode: 'linked', anchor })).entries.map(row => row.noteId), ['first-report']);
  notes.setDeleted(account.id, { opId: randomUUID(), noteId: 'first-report', deleted: true });
  assert.deepEqual((await search({ mode: 'linked', anchor })).entries, []);
});

test('主题和结论的人工修正独立保存，旧整理随原文变更失效', async t => {
  const { notes, review, db, add, call } = await fixture(t);
  add('archive-report', yesterday, '报表还在测试');
  const topic = async (tag: string) =>
    (await call('memory/search?' + new URLSearchParams({ topic: tag }))).body as { days: Array<{ entries: Array<{ noteId: string }> }> };
  const correct = (kind: string, original: string, replacement: string) =>
    call('memory/correct', { date: yesterday, kind, original, replacement });
  await review.tick(() => today);
  assert.equal((await topic('报表')).days[0].entries[0].noteId, 'archive-report');
  assert.equal((await correct('tag', '报表', '导出验证')).status, 200);
  assert.equal((await correct('tag', '待排除', '')).status, 200);
  assert.equal((await correct('point', '报表已经交付', '报表还在测试')).status, 200);
  assert.equal((await topic('报表')).days.length, 0);
  assert.equal((await topic('待排除')).days.length, 0);
  assert.equal((await topic('导出验证')).days.length, 1);
  notes.saveBody(account.id, { opId: randomUUID(), noteId: 'archive-report', baseRev: 1, body: '报表仍待验收', formatVersion: 1 });
  assert.equal((await topic('导出验证')).days.length, 0);
  await review.tick(() => today);
  assert.equal((await topic('导出验证')).days.length, 1);
  assert.match(JSON.stringify((await call('review?date=' + yesterday)).body), /"memoryPoints":\[\{"original":"报表已经交付","label":"报表还在测试","corrected":true/);
  assert.equal(db.db.prepare('SELECT count(*) AS count FROM note_review_corrections').get()?.count, 3);
});

test('历史图文原件复制有新 ID 和图片资源，重试不重建，失败保留原件', async t => {
  const { notes, db, add, call } = await fixture(t);
  const sourceId = 'archived-photo-note';
  const assetId = 'original-photo-id';
  add(sourceId, yesterday, '保留原件');
  const image: NoteImage = { assetId, x: 4, y: 22, width: 110, height: 140, size: 100,
    rot: 15, frame: 'sage-tape', tapeLayout: 'top', tapeCount: 1, labelDate: yesterday, labelText: '旧相纸' };
  const data = Buffer.from('89504e470d0a1a0a', 'hex');
  await notes.createAsset(account.id, { opId: randomUUID(), assetId, noteId: sourceId,
    workDate: yesterday, name: 'test.png', mime: 'image/png', ext: 'png', data, image });
  const body = JSON.stringify({ version: 2, text: '保留原件', marks: { v: 1, hl: {} }, images: [image] });
  assert.equal('ok' in notes.saveBody(account.id, { opId: randomUUID(), noteId: sourceId,
    baseRev: 1, body, formatVersion: 2, imageAssetIds: [assetId] }), true);
  const request = { opId: randomUUID(), noteId: randomUUID(), sourceId, revision: 2, workDate: today };
  assert.equal((await call('reuse', { ...request, revision: 1 })).status, 409);
  assert.equal((await call('reuse', request, { id: 'bob', name: 'Bob' })).status, 409);
  const repeated = await Promise.all([call('reuse', request), call('reuse', request)]);
  assert.deepEqual(repeated.map(result => result.status), [200, 200]);
  const copy = notes.get(account.id, request.noteId)!;
  assert.equal(copy.source_id, sourceId);
  assert.equal(copy.source_revision, 2);
  assert.equal(copy.work_date, today);
  assert.equal(notes.get(account.id, sourceId)?.body, body);
  const copiedImage = parseNoteBody(copy.body, 2)?.images[0]!;
  assert.notEqual(copiedImage.assetId, assetId);
  assert.deepEqual({ ...copiedImage, assetId }, image);
  assert.deepEqual((await notes.readAsset(account.id, copiedImage.assetId))?.data, data);
  assert.equal(notes.getAsset(account.id, copiedImage.assetId)?.note_id, copy.note_id);
  assert.equal(notes.listByDate(account.id, today).length, 1);
  await rm(join(db.noteAssetsDir, account.id, assetId + '.png'));
  assert.equal((await call('reuse', { ...request, opId: randomUUID(), noteId: randomUUID() })).status, 500);
  assert.equal(notes.listByDate(account.id, today).length, 1);
});
