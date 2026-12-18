import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { DouBearStore } from '../src/store.ts';
import { NoteStore, SKETCH_COLOR, dayKeyInZone, isValidDateKey, noteView } from '../src/notes.ts';

async function fresh() {
  const root = await mkdtemp(join(tmpdir(), 'doubear-notes-'));
  const db = new DouBearStore(root);
  return { root, db, notes: new NoteStore(db.db) };
}

const base = (over: Record<string, unknown> = {}) => ({
  opId: 'op-create-0001',
  noteId: 'note-aaaaaaaa-0001',
  workDate: '2026-11-09',
  body: '第一张',
  formatVersion: 1,
  placement: { x: 60, y: 70, width: 320, height: 280, color: '#f8dce1', z: 1 },
  ...over,
});

test('便利贴：稳定标识创建一次，重试不新建也不覆盖正文', async () => {
  const { root, db, notes } = await fresh();
  try {
    const first = notes.create('u1', base());
    assert.equal(first.created, true);
    assert.equal(first.note.contentRev, 1);
    assert.equal(first.note.rowVersion, 1);

    // 同一 opId 由 API 层幂等回放；这里验证同一 noteId + 新 opId 也不会建第二张。
    const again = notes.create('u1', base({ opId: 'op-create-0002', body: '不该覆盖' }));
    assert.equal(again.created, false);
    assert.equal(again.note.body, '第一张');
    assert.equal(notes.listByDate('u1', '2026-11-09').length, 1);
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('便利贴：正文修订递增，同文重复提交不制造修订，过期基准被拒', async () => {
  const { root, db, notes } = await fresh();
  try {
    notes.create('u1', base());
    const first = notes.saveBody('u1', { opId: 'op-save-0001', noteId: 'note-aaaaaaaa-0001', baseRev: 1, body: '第二版', formatVersion: 1 });
    assert.equal(first.ok, true);
    assert.equal(first.note.contentRev, 2);

    // 相同正文：确认成功但不加修订。
    const same = notes.saveBody('u1', { opId: 'op-save-0002', noteId: 'note-aaaaaaaa-0001', baseRev: 2, body: '第二版', formatVersion: 1 });
    assert.equal(same.ok, true);
    assert.equal(same.changed, false);
    assert.equal(same.note.contentRev, 2);
    assert.equal(notes.recentRevisions('u1', 'note-aaaaaaaa-0001').length, 2);

    // 过期基准：拒绝，并保留较新正文。
    const stale = notes.saveBody('u1', { opId: 'op-save-0003', noteId: 'note-aaaaaaaa-0001', baseRev: 1, body: '旧稿覆盖', formatVersion: 1 });
    assert.equal(stale.error, 'conflict');
    assert.equal(stale.note!.body, '第二版');
    assert.equal(notes.get('u1', 'note-aaaaaaaa-0001')!.body, '第二版');
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('便利贴：单纯摆放只加行版本，不加内容修订；旧原文可取回', async () => {
  const { root, db, notes } = await fresh();
  try {
    notes.create('u1', base());
    const moved = notes.savePlacement('u1', {
      opId: 'op-place-0001',
      noteId: 'note-aaaaaaaa-0001',
      baseRow: 1,
      placement: { x: 200, y: 210, width: 400, height: 320, color: '#dcecf4', z: 5 },
    });
    assert.equal(moved.ok, true);
    assert.equal(moved.note.contentRev, 1);
    assert.equal(moved.note.rowVersion, 2);
    assert.equal(moved.note.placement.x, 200);
    assert.equal(moved.note.placement.color, '#dcecf4');

    const rev1 = notes.revision('u1', 'note-aaaaaaaa-0001', 1);
    assert.equal(rev1?.body, '第一张');
    assert.equal(notes.revision('u1', 'note-aaaaaaaa-0001', 9), null);

    // 过期行版本同样拒绝，且不动数据。
    const stale = notes.savePlacement('u1', {
      opId: 'op-place-0002',
      noteId: 'note-aaaaaaaa-0001',
      baseRow: 1,
      placement: { x: 1, y: 1, width: 300, height: 270, color: '#fff0ad', z: 0 },
    });
    assert.equal(stale.error, 'conflict');
    assert.equal(notes.get('u1', 'note-aaaaaaaa-0001')!.x, 200);
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('便利贴：软删除后旧保存不能复活，显式恢复保留正文', async () => {
  const { root, db, notes } = await fresh();
  try {
    notes.create('u1', base({ body: '要删掉的正文' }));
    const gone = notes.setDeleted('u1', { opId: 'op-delete-0001', noteId: 'note-aaaaaaaa-0001', deleted: true });
    assert.equal(gone.ok, true);
    assert.equal(gone.note.deleted, true);
    assert.equal(notes.listByDate('u1', '2026-11-09').length, 0);

    const late = notes.saveBody('u1', { opId: 'op-save-0004', noteId: 'note-aaaaaaaa-0001', baseRev: 1, body: '迟到的旧写', formatVersion: 1 });
    assert.equal(late.ok, undefined);
    assert.equal(late.error, 'deleted');
    assert.equal(notes.get('u1', 'note-aaaaaaaa-0001')!.body, '要删掉的正文');
    assert.equal(notes.get('u1', 'note-aaaaaaaa-0001')!.deleted, 1);

    const back = notes.setDeleted('u1', { opId: 'op-restore-0001', noteId: 'note-aaaaaaaa-0001', deleted: false });
    assert.equal(back.ok, true);
    assert.equal(back.note.deleted, false);
    assert.equal(back.note.body, '要删掉的正文');
    assert.equal(notes.listByDate('u1', '2026-11-09').length, 1);
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('便利贴：按用户隔离，历史只列有内容的日子', async () => {
  const { root, db, notes } = await fresh();
  try {
    notes.create('u1', base({ noteId: 'note-aaaaaaaa-0001', workDate: '2026-11-08', body: 'A 昨天' }));
    notes.create('u1', base({ noteId: 'note-aaaaaaaa-0002', opId: 'op-create-0003', workDate: '2026-11-09', body: 'A 今天' }));
    notes.create('u2', base({ noteId: 'note-bbbbbbbb-0001', opId: 'op-create-0004', body: 'B 今天' }));
    // 空正文不算“有内容的日子”。
    notes.create('u1', base({ noteId: 'note-aaaaaaaa-0003', opId: 'op-create-0005', workDate: '2026-11-07', body: '   ' }));

    assert.deepEqual(notes.historyDates('u1'), [
      { date: '2026-11-09', count: 1 },
      { date: '2026-11-08', count: 1 },
    ]);
    assert.equal(notes.listByDate('u2', '2026-11-09').length, 1);
    assert.equal(notes.listByDate('u1', '2026-11-09')[0].body, 'A 今天');
    // 跨用户读同一 noteId 读不到。
    assert.equal(notes.get('u2', 'note-aaaaaaaa-0001'), null);
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('便利贴：旧库增量补表，旧日记与图片数据不受影响', async () => {
  const root = await mkdtemp(join(tmpdir(), 'doubear-notes-legacy-'));
  try {
    const data = join(root, 'data');
    await mkdir(join(data, 'assets'), { recursive: true });
    const image = join(data, 'assets', 'legacy.png');
    await writeFile(image, '原有图片文件');
    const file = join(data, 'doubear.sqlite');
    const legacy = new DatabaseSync(file);
    try {
      legacy.exec(`
        CREATE TABLE days (user_id TEXT, date TEXT, draft TEXT);
        CREATE TABLE images (user_id TEXT, date TEXT, asset TEXT);
        INSERT INTO days VALUES ('u-old', '2026-10-20', '旧日记正文');
        INSERT INTO images VALUES ('u-old', '2026-10-20', 'legacy.png');
      `);
    } finally {
      legacy.close();
    }

    const current = new DouBearStore(root);
    try {
      const notes = new NoteStore(current.db);
      notes.create('u-old', base());
      assert.equal(current.db.prepare('SELECT draft FROM days').get()?.draft, '旧日记正文');
      assert.equal(current.db.prepare('SELECT asset FROM images').get()?.asset, 'legacy.png');
      assert.equal(await readFile(image, 'utf8'), '原有图片文件');
      assert.equal(notes.listByDate('u-old', '2026-11-09').length, 1);
      // 旧日记不因新建表被拆成贴。
      assert.equal(notes.listByDate('u-old', '2026-10-20').length, 0);
    } finally {
      current.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('日界：按 IANA 时区取自然日，非法日期明确拒绝', () => {
  // 2026-11-09T16:30Z 在 Asia/Singapore 是 11-10 00:30。
  assert.equal(dayKeyInZone(new Date('2026-11-09T16:30:00Z'), 'Asia/Singapore'), '2026-11-10');
  assert.equal(dayKeyInZone(new Date('2026-11-09T15:59:00Z'), 'Asia/Singapore'), '2026-11-09');
  assert.equal(dayKeyInZone(new Date('2026-11-09T16:30:00Z'), 'UTC'), '2026-11-09');

  assert.equal(isValidDateKey('2026-11-09'), true);
  assert.equal(isValidDateKey('2026-02-30'), false);
  assert.equal(isValidDateKey('2026-13-01'), false);
  assert.equal(isValidDateKey('2026-11-9'), false);
  assert.equal(isValidDateKey('今天'), false);

  // 纯文本格式版本固定，摆放越界被夹到允许范围。
  const view = noteView({
    user_id: 'u',
    note_id: 'n',
    work_date: '2026-11-09',
    body: 'x',
    format_version: 1,
    content_rev: 1,
    row_version: 1,
    x: -50,
    y: 99_999,
    width: 10,
    height: 5_000,
    color: '#not-a-color',
    z: 0,
    deleted: 0,
    created_at: '',
    updated_at: '',
  });
  assert.equal(view.placement.x, 0);
  assert.equal(view.placement.y, 20_000);
  assert.equal(view.placement.width, 220);
  assert.equal(view.placement.height, 940);
  assert.equal(view.placement.color, '#fff0ad');
  assert.equal('src' in view, false);
});

test('草图纸：v1 正文、最大 1080×940 摆放、省略颜色改尺寸不回退并取标题为 plainText', async () => {
  const { root, db, notes } = await fresh();
  try {
    const sketchBody = JSON.stringify({ kind: 'sketch', v: 1, title: '选题拆解', shapes: [], edges: [], strokes: [] });
    const created = notes.create('u1', base({
      noteId: 'sketch-0001',
      body: sketchBody,
      formatVersion: 1,
      placement: { x: 40, y: 50, width: 1080, height: 940, color: SKETCH_COLOR, z: 1 },
    }));
    assert.equal('created' in created && created.created, true);
    if (!('created' in created)) return;
    assert.equal(created.note.plainText, '选题拆解');
    assert.equal(created.note.placement.width, 1080);
    assert.equal(created.note.placement.color, SKETCH_COLOR);

    const moved = notes.savePlacement('u1', {
      opId: 'op-place-sketch-1',
      noteId: 'sketch-0001',
      baseRow: 1,
      placement: { x: 100, y: 120, width: 1020, height: 600, z: 2 },
    });
    assert.equal('ok' in moved && moved.ok, true);
    if (!('ok' in moved)) return;
    assert.equal(moved.note.placement.color, SKETCH_COLOR);
    assert.equal(moved.note.placement.width, 1020);
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});
