import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { createFolderWork, folderWorkKey, validFolderWork, validFolderWorkBody } from '../src/folder-work.ts';
import { NoteStore, SKETCH_COLOR, type NoteRow } from '../src/notes.ts';
import { DouBearStore } from '../src/store.ts';
import { createWorkPaper, workKey, type WorkTopic } from '../src/work-paper.ts';

const day = '2026-12-15';
const project = 'e'.repeat(64);
const next = '2026-12-16';
const label = '核对站台进站和检票顺序';
const topic = (title = '车站流程', task = label): WorkTopic => ({
  title, text: '车站布局已定。', tasks: [{ label: task, state: 'doing' }],
});

function fixture(t: TestContext, user: string) {
  const root = mkdtempSync(join(tmpdir(), 'np-work-folder-'));
  const store = new DouBearStore(root);
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const notes = new NoteStore(store.db);
  const folder = createFolderWork(notes, user);
  const paper = createWorkPaper(store.db, notes, user);
  const list = () => notes.listByDate(user, day);
  function create(row: NoteRow) {
    const noteId = 'wj-' + randomUUID();
    const result = notes.create(user, { opId: noteId, noteId, formatVersion: row.format_version,
      placement: { color: row.color }, workDate: day, body: row.body });
    assert(!('error' in result) && result.created);
    return noteId;
  }
  return { user, notes, folder, paper, list, create };
}

test('独立工作原件按项目、日期、类型和唯一具体事项辨认，绝不由同名目录或短任务猜测', t => {
  const a = fixture(t, 'A'), b = fixture(t, 'B');
  a.paper.apply(day, 'private-a', topic());
  b.paper.apply(day, 'private-b', topic('站台检票'));
  const id = a.list()[0].note_id, other = b.list()[0].note_id;
  assert.notEqual(a.folder.describe(id)?.project, b.folder.describe(other)?.project);
  a.folder.link('private-a', project);
  b.folder.link('private-b', project);
  const meta = a.folder.describe(id)!;
  assert.equal(b.folder.find(day, meta), other);
  assert.equal(b.folder.find(next, meta), undefined);
  assert.equal(b.folder.find(day, { ...meta, project: 'c'.repeat(64) }), undefined);
  assert.notEqual(folderWorkKey(day, meta), folderWorkKey(next, meta));
  assert.notEqual(folderWorkKey(day, meta), folderWorkKey(day, { ...meta, kind: 'board' }));
  assert.doesNotMatch(JSON.stringify(meta), /private-a|车站流程|站台|进站/);
  b.paper.apply(day, 'private-b', topic('其他工作', '自测'));
  assert.equal(b.folder.find(day, { ...meta, tasks: [[workKey('自测'), 1]] }), undefined);
  b.folder.record(other, { ...meta, manual: true, seen: ['a'.repeat(64)] }, b.folder.describe(other));
  const updated = b.folder.describe(other)!;
  assert.equal(updated.topic, workKey('站台检票'));
  assert.equal(updated.manual, true);
  assert.equal(updated.seen.length, 1);
});

test('原生任务和流程板可接着记，人工改过的贴及手移的板停写，重放不解除保护', t => {
  const a = fixture(t, 'A'), b = fixture(t, 'B');
  const source = a.folder.link('a-local', project).scope;
  const input = { ...topic(), diagram: ['到达车站', '核对车票', '进入站台'] };
  a.paper.apply(day, source, input);
  for (const row of a.list()) {
    const meta = a.folder.describe(row.note_id)!;
    assert(validFolderWorkBody(meta, row.body, row.format_version));
    const id = b.create(row);
    b.folder.record(id, meta);
    assert.deepEqual(b.folder.describe(id), meta);
  }
  const { scope } = b.folder.link('b-local', project);
  b.paper.apply(day, scope, { ...input, text: '核验通过。', tasks: [{ label, state: 'done' }] });
  assert.equal(b.list().length, 2);
  const board = b.list().find(n => n.color === SKETCH_COLOR)!;
  const paper = b.list().find(n => n.color !== SKETCH_COLOR)!;
  assert.match(paper.body, /核验通过。.*☑/);
  assert.equal(b.folder.describe(paper.note_id)!.manual, false);
  const edited = paper.body.replace('核验通过。', '我决定重新评估。');
  b.notes.saveBody(b.user, { noteId: paper.note_id, baseRev: paper.content_rev, opId: randomUUID(), body: edited, formatVersion: 2 });
  b.notes.savePlacement(b.user, { noteId: board.note_id, baseRow: board.row_version, opId: randomUUID(),
    placement: { x: 120, y: 0, width: board.width, height: board.height } });
  for (const row of b.list()) {
    const meta = b.folder.describe(row.note_id)!;
    assert.equal(meta.manual, true);
    const old = a.folder.find(day, meta)!;
    const before = a.folder.describe(old);
    if (row.note_id === paper.note_id)
      a.notes.saveBody(a.user, { noteId: old, baseRev: 1, opId: randomUUID(), body: edited, formatVersion: 2 });
    a.folder.record(old, meta, before);
    a.folder.record(old, { ...meta, manual: false }, a.folder.describe(old));
    assert.equal(a.folder.describe(old)?.manual, true);
  }
  const original = a.list();
  a.paper.apply(day, source, { ...input, text: '忘了核验。', diagram: ['步骤一', '步骤二', '步骤三'] });
  assert.deepEqual(a.list(), original);
});

test('校验工作索引与任务正文，拒绝额外字段和跨项目劫持，限制处理摘要数量', t => {
  const a = fixture(t, 'A');
  a.folder.link('a', project);
  a.paper.apply(day, 'a', topic());
  const row = a.list()[0], meta = a.folder.describe(row.note_id)!;
  assert.equal(validFolderWork({ ...meta, path: 'a' }), false);
  assert.equal(validFolderWork({ ...meta, tasks: [...meta.tasks, ...meta.tasks] }), false);
  assert.equal(validFolderWork({ ...meta, seen: Array(129).fill('d'.repeat(64)) }), false);
  assert.equal(validFolderWorkBody({ ...meta, tasks: [] }, row.body, 2), false);
  assert.equal(validFolderWorkBody(meta, row.body.replace('◐ ', '☑ '), 2), false);
  assert.equal(validFolderWorkBody(meta, row.body, 1), false);
  assert.throws(() => a.folder.record(row.note_id, { ...meta, project: 'a'.repeat(64) }), /重指/);
  const digests = Array.from({ length: 145 }, (_, i) => workKey('receipt' + i));
  a.folder.remember(row.note_id, digests);
  assert.deepEqual(a.folder.describe(row.note_id)!.seen, digests.slice(-128).sort());
});
