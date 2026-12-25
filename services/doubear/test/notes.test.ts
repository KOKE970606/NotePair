import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { DouBearStore } from '../src/store.ts';
import { EventLog } from '../src/events.ts';
import { NoteStore, SKETCH_COLOR, WATER_COLOR, DRINK_COLORS, TAPE_COLORS, CLIP_COLOR, createNotesApi, dayKeyInZone,
  isValidDateKey, noteFlags, noteView, parseNoteBody } from '../src/notes.ts';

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

test('便利贴复制签只接受非空单行短签名，不接受另存的复制内容', () => {
  const body = (copySign: unknown) => JSON.stringify({
    version: 2, text: '第一天', marks: { v: 1, hl: {}, copySign }, images: [],
  });
  for (const name of [undefined, '给我的 AI', '📝 My note', 'a'.repeat(20)]) {
    assert.equal(parseNoteBody(body(name), 2)?.body, body(name));
  }
  for (const bad of [null, '', ' ', 'a ', '\n', 'a\u0000b', 'a\nb', 'a\ud800', 'x'.repeat(21), { label: '复制', content: '隐藏正文' }]) {
    assert.equal(parseNoteBody(body(bad), 2), null);
  }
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

test('草图纸：v1 正文、最大 1080×20000 摆放、省略颜色改尺寸不回退并取标题为 plainText', async () => {
  const { root, db, notes } = await fresh();
  try {
    const sketchBody = JSON.stringify({ kind: 'sketch', v: 1, title: '选题拆解', shapes: [], edges: [], strokes: [] });
    const created = notes.create('u1', base({
      noteId: 'sketch-0001',
      body: sketchBody,
      formatVersion: 1,
      placement: { x: 40, y: 50, width: 1080, height: 20_001, color: SKETCH_COLOR, z: 1 },
    }));
    assert.equal('created' in created && created.created, true);
    if (!('created' in created)) return;
    assert.equal(created.note.plainText, '选题拆解');
    assert.equal(created.note.placement.width, 1080);
    assert.equal(created.note.placement.height, 20_000);
    assert.equal(created.note.placement.color, SKETCH_COLOR);

    const moved = notes.savePlacement('u1', {
      opId: 'op-place-sketch-1',
      noteId: 'sketch-0001',
      baseRow: 1,
      placement: { x: 100, y: 120, width: 1020, height: 18_500, z: 2 },
    });
    assert.equal('ok' in moved && moved.ok, true);
    if (!('ok' in moved)) return;
    assert.equal(moved.note.placement.color, SKETCH_COLOR);
    assert.equal(moved.note.placement.width, 1020);
    assert.equal(notes.get('u1', 'sketch-0001')?.height, 18_500);
    assert.equal(moved.note.body, sketchBody);
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('纸面标记：validMarks 仅放行 true；ensureAutoCarried 支持接力、靠上避障、跳日、并发幂等与手动剥离', async () => {
  const root = await mkdtemp(join(tmpdir(), 'doubear-flags-'));
  const assetsRoot = join(root, 'assets');
  const db = new DouBearStore(root);
  const notes = new NoteStore(db.db, assetsRoot);
  try {
    // 校验 marks 白名单
    const okBody = JSON.stringify({ version: 2, text: '待办', marks: { v: 1, hl: {}, autoCarry: true, skipReview: true }, images: [] });
    assert.ok(parseNoteBody(okBody, 2));
    assert.equal(parseNoteBody(JSON.stringify({ version: 2, text: '待办', marks: { v: 1, hl: {}, autoCarry: false }, images: [] }), 2), null);
    assert.equal(parseNoteBody(JSON.stringify({ version: 2, text: '待办', marks: { v: 1, hl: {}, skipReview: 'yes' }, images: [] }), 2), null);
    assert.equal(parseNoteBody(JSON.stringify({ version: 2, text: '待办', marks: { v: 1, hl: {}, unknownFlag: true }, images: [] }), 2), null);

    // Day 1 建一张带图普通贴（autoCarry + skipReview）与一张带图涂鸦板（autoCarry）
    const noteId1 = 'note-carry-d1-0001';
    const noteImgId = 'asset-note-img-01';
    const sketchId1 = 'sketch-carry-d1-01';
    const sketchImgId = 'asset-skch-img-01';
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

    const imgPlace = { assetId: noteImgId, x: 10, y: 10, width: 100, height: 80, size: 100, rot: 0, frame: '', tapeLayout: 'top', tapeCount: 1, labelDate: '', labelText: '' };
    notes.create('u1', base({
      opId: 'op-d1-n1', noteId: noteId1, workDate: '2026-12-01', formatVersion: 2,
      body: JSON.stringify({ version: 2, text: '每天看一眼', marks: { v: 1, hl: {}, autoCarry: true, skipReview: true }, images: [imgPlace] }),
      placement: { x: 120, y: 90, width: 280, height: 220, color: '#fff0ad', z: 3 },
    }));
    await notes.createAsset('u1', {
      opId: 'op-d1-a1', assetId: noteImgId, noteId: noteId1, workDate: '2026-12-01',
      name: 'a.png', mime: 'image/png', ext: 'png', data: png, image: imgPlace,
    });

    const skImgPlace = { assetId: sketchImgId, x: 20, y: 20, width: 120, height: 90, size: 100, rot: 0, frame: '', tapeLayout: 'top', tapeCount: 1, labelDate: '', labelText: '' };
    const sketchBody = JSON.stringify({
      kind: 'sketch', v: 1, title: '常驻白板', autoCarry: true, starNote: 'origstar1',
      shapes: [{ kind: 'image', id: 'im1', assetId: sketchImgId, x: 20, y: 20, w: 120, h: 90, seed: 1 }],
      edges: [], strokes: [],
    });
    notes.create('u1', base({
      opId: 'op-d1-s1', noteId: sketchId1, workDate: '2026-12-01', formatVersion: 1,
      body: JSON.stringify({ kind: 'sketch', v: 1, title: '常驻白板', autoCarry: true, shapes: [], edges: [], strokes: [] }),
      placement: { x: 460, y: 90, width: 520, height: 320, color: SKETCH_COLOR, z: 2 },
    }));
    await notes.createAsset('u1', {
      opId: 'op-d1-a2', assetId: sketchImgId, noteId: sketchId1, workDate: '2026-12-01',
      name: 'b.png', mime: 'image/png', ext: 'png', data: png, image: skImgPlace,
    });
    const skSaved = notes.saveBody('u1', { opId: 'op-d1-s1-img', noteId: sketchId1, baseRev: 1, formatVersion: 1, body: sketchBody });
    assert.ok('ok' in skSaved && skSaved.ok);

    // 正文包含 autoCarry 字样但未打标记的贴不应被带走
    notes.create('u1', base({
      opId: 'op-d1-plain', noteId: 'note-plain-word-01', workDate: '2026-12-01', formatVersion: 1,
      body: '这里写了 autoCarry 但不是标记',
      placement: { x: 10, y: 10, width: 240, height: 180, color: '#dfead6', z: 1 },
    }));

    // Day 2 已有占位贴挡住 (120, 90)，验证避障顺移与并发幂等
    notes.create('u1', base({
      opId: 'op-d2-block', noteId: 'note-d2-blocker-1', workDate: '2026-12-02', formatVersion: 1,
      body: '挡路贴',
      placement: { x: 100, y: 80, width: 240, height: 180, color: '#dcecf4', z: 1 },
    }));
    await Promise.all([notes.ensureAutoCarried('u1', '2026-12-02'), notes.ensureAutoCarried('u1', '2026-12-02')]);
    const day2 = notes.listByDate('u1', '2026-12-02');
    assert.equal(day2.length, 3, '挡路贴 + 1张普通贴 + 1张涂鸦板');
    const n2 = day2.find(r => r.source_id === noteId1)!;
    const s2 = day2.find(r => r.source_id === sketchId1)!;
    assert.ok(n2 && n2.note_id.startsWith('ac-'));
    assert.equal(n2.x, 40);
    assert.equal(n2.y, 80 + 180 + 22, '整排避开今天已有的纸');
    assert.deepEqual(noteFlags(n2), { autoCarry: true, skipReview: true });
    assert.notEqual(parseNoteBody(n2.body, 2)!.images[0].assetId, noteImgId, '复制出新图片编号');
    assert.equal(s2.x, 40 + 280 + 22);
    assert.equal(s2.y, n2.y, '按昨天的左右次序紧凑并排');
    assert.deepEqual(noteFlags(s2), { autoCarry: true, skipReview: false });
    const s2Parsed = JSON.parse(s2.body);
    assert.equal(s2Parsed.starNote, undefined, '自动接力不继承原星');
    assert.equal(JSON.parse(notes.get('u1', sketchId1)!.body).starNote, 'origstar1');
    assert.notEqual(s2Parsed.shapes[0].assetId, sketchImgId, '涂鸦板图片也生成新编号');

    // Day 2 取消普通贴的 autoCarry，并删除涂鸦板副本 → Day 3 不应再带入或复活
    const n2Parsed = JSON.parse(n2.body);
    delete n2Parsed.marks.autoCarry;
    notes.saveBody('u1', { opId: 'op-d2-unflag', noteId: n2.note_id, baseRev: n2.content_rev, formatVersion: 2, body: JSON.stringify(n2Parsed) });
    notes.setDeleted('u1', { opId: 'op-d2-del-s2', noteId: s2.note_id, deleted: true });
    await notes.ensureAutoCarried('u1', '2026-12-03');
    assert.equal(notes.listByDate('u1', '2026-12-03').length, 0);

    // 跳过空白日接力：Day 3 新建带 autoCarry 贴，跳过 Day 4/5，Day 6 打开时带到 Day 6，Day 4/5 仍为空
    notes.create('u1', base({
      opId: 'op-d3-new', noteId: 'note-carry-d3-0001', workDate: '2026-12-03', formatVersion: 2,
      body: JSON.stringify({ version: 2, text: '跨空白日', marks: { v: 1, hl: {}, autoCarry: true, skipReview: true, copySign: '复制清单' }, images: [] }),
      placement: { x: 88, y: 77, width: 260, height: 200, color: '#e4dff3', z: 1 },
    }));
    await notes.ensureAutoCarried('u1', '2026-12-06');
    assert.equal(notes.listByDate('u1', '2026-12-04').length, 0);
    assert.equal(notes.listByDate('u1', '2026-12-05').length, 0);
    const day6 = notes.listByDate('u1', '2026-12-06');
    assert.equal(day6.length, 1);
    assert.equal(day6[0].x, 40);
    assert.equal(day6[0].y, 38);
    assert.deepEqual(noteFlags(day6[0]), { autoCarry: true, skipReview: true });
    assert.equal(JSON.parse(day6[0].body).marks.copySign, '复制清单');

    // 手动「带到今天」剥离 autoCarry 但保留 skipReview
    const manual = await notes.reuse('u1', {
      opId: 'op-manual-reuse-1', noteId: 'note-manual-d7-01', sourceId: day6[0].note_id,
      revision: day6[0].content_rev, workDate: '2026-12-07', today: () => '2026-12-07',
    });
    assert.ok('created' in manual && manual.created);
    const manualRow = notes.get('u1', 'note-manual-d7-01')!;
    assert.deepEqual(noteFlags(manualRow), { autoCarry: false, skipReview: true });
    assert.equal(JSON.parse(manualRow.body).marks.copySign, '复制清单');
    assert.equal(manualRow.x, 40);

    // 手动「带到今天」无图涂鸦板也应剥离 autoCarry
    const skNoImg = 'sketch-noimg-d6-01';
    notes.create('u1', base({
      opId: 'op-sk-noimg-d6', noteId: skNoImg, workDate: '2026-12-06', formatVersion: 1,
      body: JSON.stringify({ kind: 'sketch', v: 1, title: '无图白板', autoCarry: true, skipReview: true, starNote: 'origstar2', shapes: [], edges: [], strokes: [] }),
      placement: { x: 200, y: 120, width: 480, height: 300, color: SKETCH_COLOR, z: 1 },
    }));
    const skManual = await notes.reuse('u1', {
      opId: 'op-manual-sk-reuse', noteId: 'sketch-manual-d7-1', sourceId: skNoImg,
      revision: 1, workDate: '2026-12-07', today: () => '2026-12-07',
    });
    assert.ok('created' in skManual && skManual.created);
    assert.equal(JSON.parse(skManual.note.body).starNote, undefined, '手动带到今天不继承原星');
    assert.equal(JSON.parse(notes.get('u1', skNoImg)!.body).starNote, 'origstar2');
    assert.deepEqual(noteFlags(notes.get('u1', 'sketch-manual-d7-1')!), { autoCarry: false, skipReview: true });
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

const carryDay = '2026-12-23';
function carryPaper(notes: NoteStore, id: string, x: number, y: number, width: number, height: number, day = '2026-12-22') {
  const sketch = height >= 280;
  const result = notes.create('u1', {
    noteId: id, opId: 'op-' + id, workDate: day, formatVersion: sketch ? 1 : 2,
    placement: { x, y, width, height, color: sketch ? SKETCH_COLOR : '#fff0ad' },
    body: JSON.stringify(sketch
      ? { kind: 'sketch', v: 1, title: id, autoCarry: true, shapes: [], edges: [], strokes: [] }
      : { version: 2, text: id, marks: { v: 1, hl: {}, autoCarry: true }, images: [] }),
  });
  assert.ok('created' in result && result.created);
}

function carryClip(notes: NoteStore, id: string, y: number, autoCarry = true, day = '2026-12-22') {
  const result = notes.create('u1', { opId: 'op-' + id, noteId: id, workDate: day, formatVersion: 1,
    placement: { color: CLIP_COLOR, y }, body: JSON.stringify({ v: 1, kind: 'clip', title: id, color: 3, autoCarry }) });
  assert.ok('created' in result && result.created);
}

test('回形针接力：自由区先排，分区和纸分别看钉子，空区留位，原有纸张不跟着重排', async t => {
  const { root, db, notes } = await fresh();
  t.after(async () => { db.close(); await rm(root, { recursive: true, force: true }); });
  carryPaper(notes, 'free-first', 60, 100, 220, 180);
  carryClip(notes, 'pin-one', 420);
  carryPaper(notes, 'in-section-note', 630, 600, 220, 180);
  carryPaper(notes, 'in-section-board', 50, 606, 520, 280);
  carryClip(notes, 'pin-disabled', 980, false);
  carryPaper(notes, 'orphan-board', 80, 1200, 520, 280);
  carryClip(notes, 'pin-empty', 1680);
  notes.create('u1', base({ noteId: 'stay-behind', workDate: '2026-12-22', placement: { y: 1900 } }));
  carryClip(notes, 'pin-last', 7000);
  const original = notes.listByDate('u1', '2026-12-22');
  await Promise.all([notes.ensureAutoCarried('u1', carryDay), notes.ensureAutoCarried('u1', carryDay)]);
  const placed = notes.listByDate('u1', carryDay);
  assert.deepEqual(placed.map(r => [r.source_id, r.x, r.y]).sort(), [
    ['free-first', 40, 38], ['orphan-board', 40, 240], ['pin-one', 0, 542],
    ['in-section-note', 582, 648], ['in-section-board', 40, 648], ['pin-empty', 0, 950], ['pin-last', 0, 1178],
  ].sort());
  assert.deepEqual(notes.listByDate('u1', '2026-12-22'), original);
  const first = placed.find(r => r.source_id === 'pin-one')!;
  assert.equal(first.body, notes.get('u1', 'pin-one')!.body);
  assert.deepEqual(noteFlags(first), { autoCarry: true, skipReview: true });
  notes.setDeleted('u1', { opId: 'op-merge', noteId: first.note_id, deleted: true });
  await notes.ensureAutoCarried('u1', carryDay);
  assert.deepEqual(notes.listByDate('u1', carryDay), placed.filter(r => r !== first));
  await notes.ensureAutoCarried('u1', '2026-12-27');
  const next = notes.listByDate('u1', '2026-12-27');
  assert.equal(next.length, 6);
  assert.equal(next.filter(r => r.color === CLIP_COLOR).length, 2);
  assert.deepEqual(next.filter(r => r.color === CLIP_COLOR).map(r => r.y).sort((a, b) => a - b), [844, 1072]);
});

test('手动带入避开分隔带，自动接力不切开已摆区域，满页留待下次', async t => {
  const { root, db, notes } = await fresh();
  t.after(async () => { db.close(); await rm(root, { recursive: true, force: true }); });
  carryClip(notes, 'pin-today', 180, false, carryDay);
  notes.create('u1', base({ noteId: 'manual-original' }));
  const copy = await notes.reuse('u1', { opId: 'op-manual', noteId: 'manual-now', sourceId: 'manual-original',
    revision: 1, workDate: carryDay, today: () => carryDay });
  assert.ok('created' in copy && copy.created);
  assert.equal(copy.note.placement.y, 286);
  carryClip(notes, 'pin-block', 19700, false, carryDay);
  carryClip(notes, 'pin-new', 540);
  carryPaper(notes, 'pinned-board', 60, 720, 520, 20_000);
  // 剩下的空间只够夹子，不够板的上沿。反复打开不能把板挤到自由区。
  await notes.ensureAutoCarried('u1', carryDay);
  await notes.ensureAutoCarried('u1', carryDay);
  assert.equal(notes.listByDate('u1', carryDay).length, 3);
  notes.setDeleted('u1', { opId: 'op-clear', noteId: 'pin-block', deleted: true });
  await notes.ensureAutoCarried('u1', carryDay);
  assert.equal(notes.listByDate('u1', carryDay).find(r => r.source_id === 'pin-new')!.y, 588);
  assert.equal(notes.listByDate('u1', carryDay).find(r => r.source_id === 'pinned-board')!.y, 694);
});

test('自动带入按日期、上下与左右顺序靠上，同行可左移，原本遮挡或间隔放不下则换行，重开不重排', async t => {
  const root = await mkdtemp(join(tmpdir(), 'doubear-carry-order-'));
  let db = new DouBearStore(root);
  t.after(async () => { db.close(); await rm(root, { recursive: true, force: true }); });
  const notes = new NoteStore(db.db, db.noteAssetsDir);
  carryPaper(notes, 'order-right', 580, 128, 454, 180);
  carryPaper(notes, 'order-left', 7, 129, 520, 280);
  carryPaper(notes, 'order-before', 123, 7850, 520, 280, '2026-12-21');
  carryPaper(notes, 'order-compact-1', 1, 401, 360, 180);
  carryPaper(notes, 'order-compact-2', 361, 423, 380, 180);
  carryPaper(notes, 'order-overlap-1', 80, 680, 300, 180);
  carryPaper(notes, 'order-overlap-2', 300, 680, 250, 180);
  const original = notes.listByDate('u1', '2026-12-22');
  await notes.ensureAutoCarried('u1', carryDay);
  const placed = notes.listByDate('u1', carryDay);
  assert.deepEqual(placed.map(r => [r.source_id, r.x, r.y]).sort(), [
    ['order-before', 40, 38],
    ['order-left', 38, 340], ['order-right', 580, 340],
    ['order-compact-1', 40, 642], ['order-compact-2', 40, 844],
    ['order-overlap-1', 40, 1046], ['order-overlap-2', 40, 1248],
  ].sort());
  assert.deepEqual(notes.listByDate('u1', '2026-12-22'), original);
  db.close();
  db = new DouBearStore(root);
  const reopened = new NoteStore(db.db, db.noteAssetsDir);
  await reopened.ensureAutoCarried('u1', carryDay);
  assert.deepEqual(reopened.listByDate('u1', carryDay), placed);
});

test('整排避开已有涂鸦板、独立相纸和贴纸，板内图不占位，自动不插队，手动可补最上方空位', async t => {
  const root = await mkdtemp(join(tmpdir(), 'doubear-carry-gap-'));
  const db = new DouBearStore(root);
  t.after(async () => { db.close(); await rm(root, { recursive: true, force: true }); });
  const notes = new NoteStore(db.db, db.noteAssetsDir);
  carryPaper(notes, 'today-board', 700, 628, 480, 280, carryDay);
  carryPaper(notes, 'older-board', 10, 7200, 520, 280);
  carryPaper(notes, 'older-note', 400, 8000, 260, 180);
  for (const [assetId, noteId, y] of [['today-photo', null, 38], ['board-photo', 'today-board', 426]] as const) {
    await notes.createAsset('u1', {
      opId: 'op-' + assetId, assetId, noteId, workDate: carryDay,
      name: 'file.png', mime: 'image/png', ext: 'png',
      data: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'),
      image: { assetId, x: 700, y, width: 200, height: 100, size: 100, rot: 0, frame: noteId ? '' : 'daisy',
        tapeLayout: 'top', tapeCount: 1, labelDate: '', labelText: noteId ? '' : '第一行\n第二行' },
    });
  }
  const sticker = { kind: 'sticker', id: 'flower', art: 'daisy', x: 23, y: 365, w: 51, h: 38.5, rim: '#ffffff', weight: 0, seed: 3 } as const;
  notes.changeSticker('u1', carryDay, { workDate: carryDay, id: sticker.id, sticker, opId: 'op-today-sticker', baseVersion: 0 });
  const board = notes.get('u1', 'today-board');
  await notes.ensureAutoCarried('u1', carryDay);
  const today = notes.listByDate('u1', carryDay);
  assert.equal(today.find(r => r.source_id === 'older-board')!.y, 930);
  assert.equal(today.find(r => r.source_id === 'older-note')!.y, 1232);
  const copy = await notes.reuse('u1', { opId: 'op-manual', noteId: 'manual-gap', sourceId: 'older-note',
    revision: 1, workDate: carryDay, today: () => carryDay });
  assert.ok('created' in copy && copy.created);
  assert.equal(copy.note.placement.y, 426, '避开相纸的第二行备注，贴纸下沿向上取整后，恰好留出 22 像素间隔');
  assert.deepEqual(notes.get('u1', 'today-board'), board);
});

test('两万像素长板可落在起点，满页手动明示失败且自动不留回执，腾出位置可再带入', async t => {
  const { root, db, notes } = await fresh();
  t.after(async () => { db.close(); await rm(root, { recursive: true, force: true }); });
  carryPaper(notes, 'tall-today', 40, 38, 520, 20_000, carryDay);
  carryPaper(notes, 'tall-source', 60, 130, 520, 20_000);
  const api = createNotesApi({ store: notes, log: new EventLog(root), now: () => new Date(carryDay + 'T06:00:00Z'),
    previewSketch: async () => assert.fail('不调用模型') });
  const request = { noteId: 'manual-full', opId: 'op-manual-full', sourceId: 'tall-source', revision: 1, workDate: carryDay };
  const manual = () => api.handle({ method: 'POST', path: '/api/notes/reuse', user: { id: 'u1', name: '测试' },
    query: new URLSearchParams(), body: request });
  assert.deepEqual(await manual(), { status: 409, body: { error: '今天的画板没有空位，请先腾出位置再试' } });
  await notes.ensureAutoCarried('u1', carryDay);
  assert.deepEqual(notes.listByDate('u1', carryDay).map(r => r.note_id), ['tall-today']);
  assert.equal(notes.getOp('u1', request.opId), null);
  notes.setDeleted('u1', { opId: 'op-clear-today', noteId: 'tall-today', deleted: true });
  await notes.ensureAutoCarried('u1', carryDay);
  const [copy] = notes.listByDate('u1', carryDay);
  assert.equal(copy.source_id, 'tall-source');
  assert.deepEqual([copy.x, copy.y, copy.height], [40, 38, 20_000]);
  notes.setDeleted('u1', { opId: 'op-clear-auto', noteId: copy.note_id, deleted: true });
  assert.equal((await manual()).status, 200);
  assert.equal(notes.get('u1', request.noteId)!.y, 38);
});

test('自动带入仅给本机待摆的顶部水条留位，已摆或撕掉不预留，已有饮品与胶带按画面高度避让', async t => {
  const { root, db, notes } = await fresh();
  t.after(async () => { db.close(); await rm(root, { recursive: true, force: true }); });
  const api = createNotesApi({ store: notes, log: new EventLog(root), now: () => new Date(carryDay + 'T06:00:00Z'),
    previewSketch: async () => assert.fail('不调用模型') });
  const user = { id: '', name: '测试' };
  function add(id: string, y: number, color: string, height = 180) {
    const source = color === SKETCH_COLOR;
    const body = source ? JSON.stringify({ kind: 'sketch', v: 1, title: id, autoCarry: true, shapes: [], edges: [], strokes: [] }) : '';
    const result = notes.create(user.id, { noteId: id, opId: 'op-' + id, workDate: source ? '2026-12-22' : carryDay,
      formatVersion: 1, body, placement: { color, y, height } });
    assert.ok('created' in result && result.created);
  }
  async function read(waterY?: string) {
    const query = new URLSearchParams({ date: carryDay });
    if (waterY !== undefined) query.set('waterY', waterY);
    const result = await api.handle({ method: 'GET', path: '/api/notes/day', user, query, body: null });
    assert.equal(result.status, 200);
    return notes.listByDate(user.id, carryDay).filter(r => r.source_id).map(r => r.y).sort((a, b) => a - b);
  }
  for (const [hint, expected] of [[undefined, 38], ['', 38], ['0', 118], ['96', 214], ['97', 38], ['20000', 38],
    ['-1', 38], ['12.5', 38], ['10x', 38], ['1e1', 38]] as const) {
    user.id = 'hint-' + hint;
    add('carry-source', 7000, SKETCH_COLOR, 420);
    assert.deepEqual(await read(hint), [expected], 'waterY=' + hint);
    assert.deepEqual(await read('20'), [expected], '重复读取不重新排版');
  }
  for (const deleted of [false, true]) {
    user.id = deleted ? 'torn' : 'active';
    add('carry-source', 7000, SKETCH_COLOR, 420);
    add('water-today', 29, WATER_COLOR);
    if (deleted) notes.setDeleted(user.id, { opId: 'op-torn-water', noteId: 'water-today', deleted });
    assert.deepEqual(await read('96'), [deleted ? 38 : 147]);
  }
  user.id = 'other-drinks';
  add('carry-source', 7000, SKETCH_COLOR, 420);
  DRINK_COLORS.slice(1).forEach((color, i) => add('drink-today-' + i, 30 + i * 20, color));
  add('tape-today', 188, TAPE_COLORS[0]);
  assert.deepEqual(await read(), [188 + 46 + 22]);

  user.id = 'tight-page';
  add('carry-long', 150, SKETCH_COLOR, 19_800);
  add('carry-last', 20_000, SKETCH_COLOR, 420);
  assert.deepEqual(await read('96'), [38, 19_860], '预留会挤掉后面的接力时，整批优先排纸');
});
