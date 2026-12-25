import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { NoteReview } from '../src/note-review.ts';
import { COFFEE_COLOR, decodeNoteAsset, drinkLine, MILK_COLOR, NoteStore, parseNoteBody, PLAIN_TEA_COLOR, SKETCH_COLOR, TEA_COLOR, validNoteImage, WATER_COLOR } from '../src/notes.ts';
import { DouBearStore } from '../src/store.ts';

const SERVICE = resolve(import.meta.dirname, '..');
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');

function image(assetId: string, x = 60) {
  return { assetId, x, y: 70, width: 300, height: 240, size: 100, rot: 0, frame: 'sage-tape', tapeLayout: 'top', tapeCount: 1, labelDate: '11/10/2026', labelText: '测试图片' };
}

function body(text: string, images: unknown[] = [], marks: unknown = { v: 1, hl: {} }) {
  return JSON.stringify({ version: 2, text, marks, images });
}

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r));
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>((r) => probe.close(() => r()));
  return port;
}

async function register(base: string, name: string): Promise<string> {
  const res = await fetch(`${base}/api/auth/register`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, password: 'test-1234' }),
  });
  assert.equal(res.status, 200);
  const token = (res.headers.get('set-cookie') ?? '').match(/doubear_user=[^;]+/)?.[0];
  assert.ok(token);
  return token;
}

async function call(base: string, cookie: string | null, method: string, path: string, payload?: unknown) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { ...(cookie ? { Cookie: cookie } : {}), ...(payload === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
  });
  return { status: res.status, data: await res.json().catch(() => null) };
}

test('v2：完整保存两张图片和后续文字，修订原件不截断，超限保留原稿', async () => {
  const root = await mkdtemp(join(tmpdir(), 'doubear-town-v2-'));
  const db = new DouBearStore(root);
  try {
    const dbUser = { id: 'u-test' };
    for (const assetId of ['asset-aaaaaaaa', 'asset-bbbbbbbb']) {
      db.db.prepare(`INSERT INTO note_assets (user_id, asset_id, note_id, work_date, name, mime, ext, byte_size, created_at, updated_at)
        VALUES (?, ?, ?, '2026-11-10', 'test.png', 'image/png', 'png', 1, 'now', 'now')`).run(dbUser.id, assetId, 'note-v2-aaaaaaaa');
    }
    const notes = new NoteStore(db.db, db.noteAssetsDir);
    const parsed = parseNoteBody(body('<img src=x>仍只是文字', [image('asset-aaaaaaaa'), image('asset-bbbbbbbb')], { v: 1, hl: { 0: [[0, 3]] } }), 2)!;
    assert.ok(parsed);
    const created = notes.create('u-test', {
      opId: 'op-v2-create-0001', noteId: 'note-v2-aaaaaaaa', workDate: '2026-11-10', formatVersion: 2,
      body: parsed.body, placement: {},
    });
    assert.ok('note' in created);
    const next = body('后续文字完整保留，<script>不执行</script>', [image('asset-aaaaaaaa'), image('asset-bbbbbbbb', 140)], { v: 1, hl: { 0: [[0, 4]] } });
    const saved = notes.saveBody('u-test', {
      opId: 'op-v2-save-0001', noteId: 'note-v2-aaaaaaaa', baseRev: 1, formatVersion: 2, body: next,
      imageAssetIds: JSON.parse(next).images.map((i: { assetId: string }) => i.assetId),
    });
    assert.equal(saved.ok, true);
    assert.equal(saved.note.body, next);
    assert.equal(saved.note.plainText, '后续文字完整保留，<script>不执行</script>');
    assert.equal(saved.note.contentRev, 2);
    assert.equal(notes.revision('u-test', 'note-v2-aaaaaaaa', 2)?.body, next);
    assert.equal(JSON.parse(notes.revision('u-test', 'note-v2-aaaaaaaa', 1)!.body).images.length, 2);
    assert.equal(notes.historyDates('u-test').length, 1);

    for (const invalid of [
      body('x'.repeat(100_001)),
      body('x', Array.from({ length: 101 }, (_, i) => image(`asset-${String(i).padStart(8, '0')}`))),
      '{bad json', '<b>不是 JSON</b>',
    ]) {
      const rejected = await createNotesHandlerForValidation(invalid);
      assert.equal(rejected, 400);
    }
    assert.equal(notes.get('u-test', 'note-v2-aaaaaaaa')!.body, next);
    assert.equal(notes.get('u-test', 'note-v2-aaaaaaaa')!.content_rev, 2);
    assert.equal(notes.recentRevisions('u-test', 'note-v2-aaaaaaaa').length, 2);
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('草图纸重开后不拆图、不送每日整理，带到今天中途跨日或满页不留半份副本', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'doubear-sketch-reopen-'));
  const db = new DouBearStore(root);
  t.after(async () => { db.close(); await rm(root, { recursive: true, force: true }); });
  const notes = new NoteStore(db.db, db.noteAssetsDir);
  const user = 'u-sketch', noteId = 'paper-sketch', assetId = 'picture-sketch', workDate = '2026-11-10';
  const sheet = { kind: 'sketch', v: 1, title: '流程', shapes: [], edges: [], strokes: [] };
  const oldBody = JSON.stringify(sheet, null, 2);
  notes.create(user, { noteId, workDate, opId: 'op-sketch', formatVersion: 1, body: oldBody, placement: { color: SKETCH_COLOR } });
  const copy = { sourceId: noteId, noteId: 'copy-blank', opId: 'op-copy-blank', revision: 1,
    workDate: '2026-11-11', today: () => '2026-11-11' };
  const blank = await notes.reuse(user, copy);
  assert.ok('note' in blank);
  assert.equal(blank.note.body, oldBody);
  await notes.createAsset(user, {
    noteId, assetId, workDate, opId: 'op-picture', name: '图.png', mime: 'image/png', ext: 'png', data: PNG,
    image: { ...image(assetId), frame: '', labelText: '不进入每日整理' },
  });
  const body = JSON.stringify({ ...sheet, shapes: [{ kind: 'image', id: 'picture', assetId, x: 0, y: 0, w: 100, h: 60 }] });
  const saved = notes.saveBody(user, { noteId, body, opId: 'op-save-picture', formatVersion: 1, baseRev: 1 });
  assert.ok('ok' in saved);
  const reopened = new NoteStore(db.db, db.noteAssetsDir);
  assert.equal(reopened.get(user, noteId)?.body, body);
  assert.equal(reopened.getAsset(user, assetId)?.note_id, noteId);
  assert.deepEqual(reopened.listAssetsByDate(user, workDate), []);
  const review = new NoteReview(db.db, reopened, async () => assert.fail('不调用模型'), () => true);
  assert.equal(await review.rerun(user, workDate), 'empty');
  const late = { ...copy, noteId: 'copy-too-late', opId: 'op-copy-late', revision: 2, today: () => '2026-11-12' };
  assert.deepEqual(await reopened.reuse(user, late), { error: 'day' });
  // 等待原图复制期间，今天的最后一块空位被占用。写入前须重查空位，临时副本也要一起撤掉。
  const blocked = reopened.reuse(user, { ...late, today: copy.today });
  reopened.create(user, { noteId: 'block-today', workDate: copy.workDate, opId: 'op-block-today', formatVersion: 1,
    body: oldBody, placement: { color: SKETCH_COLOR, y: 38, height: 20_000 } });
  assert.deepEqual(await blocked, { error: 'space' });
  assert.deepEqual(await readdir(join(db.noteAssetsDir, user)), [assetId + '.png']);
  assert.equal(reopened.get(user, late.noteId), null);
  assert.equal(reopened.getOp(user, late.opId), null);
  assert.deepEqual(reopened.listAssetsByDate(user, copy.workDate, true), []);
});

test('贴纸移动失败时画板、草图与修订一起回滚，重开数据库仍能读取原图且不送每日整理', async t => {
  const root = await mkdtemp(join(tmpdir(), 'doubear-sticker-rollback-'));
  let db = new DouBearStore(root);
  t.after(async () => { db.close(); await rm(root, { recursive: true, force: true }); });
  const notes = new NoteStore(db.db, db.noteAssetsDir);
  const user = 'u-original', noteId = 'paper-stickers', workDate = '2026-11-10';
  const sheet = { kind: 'sketch', v: 1, title: '贴纸', shapes: [], edges: [], strokes: [] };
  notes.create(user, { noteId, workDate, opId: 'op-paper-create', formatVersion: 1,
    body: JSON.stringify(sheet), placement: { color: SKETCH_COLOR } });
  const file = { mime: 'image/png', data: PNG };
  const { art } = notes.uploadSticker(user, 'op-upload', '小花.png', file)!;
  const sticker = { kind: 'sticker', id: 'flower', art, x: 23, y: 45, w: 51, h: 52, rim: '#ffffff', weight: 0, seed: 3 } as const;
  const place = { workDate, id: sticker.id, sticker, opId: 'op-place', baseVersion: 0 };
  notes.changeSticker(user, workDate, place);
  db.close();
  db = new DouBearStore(root);
  const reopened = new NoteStore(db.db, db.noteAssetsDir);
  assert.deepEqual(reopened.stickers.read(user, art), file);
  assert.deepEqual(await readdir(db.noteAssetsDir), []);
  const input = { ...place, opId: 'op-move-sticker', baseVersion: 1, move: { noteId, baseRev: 1, toBoard: false,
    body: JSON.stringify({ ...sheet, shapes: [{ ...sticker, x: 88, y: 21 }] }) } };
  db.db.exec(`CREATE TEMP TRIGGER fail_receipt BEFORE INSERT ON note_ops
    WHEN NEW.op_id = 'op-move-sticker' BEGIN SELECT RAISE(ABORT, '模拟回执失败'); END`);
  assert.throws(() => reopened.changeSticker(user, workDate, input), /模拟回执失败/);
  assert.equal(reopened.getOp(user, input.opId), null);
  assert.equal(reopened.get(user, noteId)?.body, JSON.stringify(sheet));
  assert.equal(reopened.revision(user, noteId, 2), null);
  assert.deepEqual(reopened.stickers.get(user, workDate, sticker.id), { ...sticker, version: 1 });
  db.db.exec('DROP TRIGGER fail_receipt');
  const result = reopened.changeSticker(user, workDate, input);
  assert.ok('ok' in result);
  assert.equal(reopened.stickers.get(user, workDate, sticker.id), null);
  assert.equal(reopened.get(user, noteId)?.body, input.move.body);
  assert.deepEqual(reopened.changeSticker(user, '2026-11-11', input), result);
  const review = new NoteReview(db.db, reopened, async () => assert.fail('不调用模型'), () => true);
  assert.equal(await review.rerun(user, workDate), 'empty');
});

test('草图原生图片首次拖出套上拍立得，若回执未写入则原图、纸和修订同时留在原处', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'doubear-move-rollback-'));
  const db = new DouBearStore(root);
  t.after(async () => { db.close(); await rm(root, { recursive: true, force: true }); });
  const notes = new NoteStore(db.db, db.noteAssetsDir);
  const user = 'u-paper', noteId = 'paper-original', assetId = 'asset-original', workDate = '2026-11-10';
  const sheet = { kind: 'sketch', v: 1, title: '图解', shapes: [], edges: [], strokes: [] };
  const empty = JSON.stringify(sheet);
  notes.create(user, { noteId, workDate, opId: 'op-make-sketch', formatVersion: 1, body: empty, placement: { color: SKETCH_COLOR } });
  await notes.createAsset(user, {
    noteId, assetId, workDate, opId: 'op-make-image', name: '图.png', mime: 'image/png', ext: 'png', data: PNG,
    image: { ...image(assetId), frame: '', labelDate: '', labelText: '' },
  });
  const body = JSON.stringify({ ...sheet, shapes: [{ id: 'photo', kind: 'image', assetId, x: 31, y: 12, w: 94, h: 80 }] });
  notes.saveBody(user, { opId: 'op-paper-save', noteId, body, formatVersion: 1, baseRev: 1 });
  const original = notes.getAsset(user, assetId);
  const opId = 'op-paper-out';
  const move = (today = workDate) => notes.moveSketchImage(user, today, { opId, noteId, assetId, baseRow: 1, baseRev: 2,
    body: empty, toBoard: true, image: { ...image(assetId, 89), frame: 'blue-tape', labelDate: workDate } });
  db.db.exec(`CREATE TEMP TRIGGER fail_receipt BEFORE INSERT ON note_ops
    WHEN NEW.op_id = 'op-paper-out' BEGIN SELECT RAISE(ABORT, '模拟回执失败'); END`);
  assert.throws(move, /模拟回执失败/);
  assert.equal(notes.getOp(user, opId), null);
  assert.equal(notes.get(user, noteId)?.body, body);
  assert.equal(notes.revision(user, noteId, 3), null);
  assert.deepEqual(notes.getAsset(user, assetId), original);
  db.db.exec('DROP TRIGGER fail_receipt');
  const result = move();
  assert.ok('ok' in result);
  assert.deepEqual(move('2026-11-11'), result, '跨日后只重取已成功的回执，不再次变更');
  assert.deepEqual([result.asset.assetId, result.asset.noteId, result.asset.frame, result.asset.x, result.asset.labelDate,
    result.asset.labelText], [assetId, null, 'blue-tape', 89, workDate, '']);
  assert.deepEqual(await readdir(join(db.noteAssetsDir, user)), [assetId + '.png']);
});

test('普通便利贴启动时把没撕掉的贴里的图挪到画板上那张贴的右边，正文去掉图、记一次修订；撕掉的贴不动', async () => {
  const root = await mkdtemp(join(tmpdir(), 'doubear-town-move-'));
  const db = new DouBearStore(root);
  try {
    const insert = db.db.prepare(`INSERT INTO note_assets (user_id, asset_id, note_id, work_date, name, mime, ext, byte_size, created_at, updated_at)
      VALUES ('u-m', ?, ?, '2026-11-10', 'test.png', 'image/png', 'png', 1, 'now', 'now')`);
    insert.run('asset-move-owned1', 'note-move-keep0001');
    insert.run('asset-move-board1', null);
    insert.run('asset-move-torn01', 'note-move-torn0001');
    const first = new NoteStore(db.db, db.noteAssetsDir);
    const keep = body('留着的字', [{ ...image('asset-move-owned1'), width: 180, height: 215, labelText: '贴里写的' }, image('asset-move-board1')]);
    for (const [noteId, text] of [['note-move-keep0001', keep], ['note-move-torn0001', body('', [image('asset-move-torn01')])]] as const) {
      const created = first.create('u-m', {
        opId: `op-${noteId}`, noteId, workDate: '2026-11-10', formatVersion: 2, body: text,
        placement: { x: 60, y: 100, width: 300, height: 280, color: '#f8dce1', z: 1 },
      });
      assert.ok('note' in created);
    }
    first.setDeleted('u-m', { opId: 'op-move-torn-del1', noteId: 'note-move-torn0001', deleted: true });

    // 主机重启：两张图都挪到画板上贴的右边，从上往下排，贴里写的备注和大小带过去。
    const notes = new NoteStore(db.db, db.noteAssetsDir);
    const owned = notes.getAsset('u-m', 'asset-move-owned1')!;
    assert.deepEqual([owned.note_id, owned.x, owned.y, owned.width, owned.height, owned.label_text], [null, 376, 100, 180, 215, '贴里写的']);
    const board = notes.getAsset('u-m', 'asset-move-board1')!;
    assert.deepEqual([board.note_id, board.x, board.y], [null, 376, 331]);
    assert.deepEqual(notes.listAssetsByDate('u-m', '2026-11-10').map((row) => row.asset_id).sort(), ['asset-move-board1', 'asset-move-owned1']);
    const kept = notes.get('u-m', 'note-move-keep0001')!;
    assert.deepEqual(JSON.parse(kept.body).images, []);
    assert.equal(JSON.parse(kept.body).text, '留着的字');
    assert.equal(kept.content_rev, 2);
    assert.equal(JSON.parse(notes.revision('u-m', 'note-move-keep0001', 1)!.body).images.length, 2, '原来的修订还在');
    // 撕掉的贴不动。
    assert.equal(notes.getAsset('u-m', 'asset-move-torn01')!.note_id, 'note-move-torn0001');
    assert.equal(JSON.parse(notes.get('u-m', 'note-move-torn0001')!.body).images.length, 1);
    // 再跑一次没有影响。
    new NoteStore(db.db, db.noteAssetsDir);
    assert.equal(notes.get('u-m', 'note-move-keep0001')!.content_rev, 2);
    assert.equal(notes.getAsset('u-m', 'asset-move-owned1')!.row_version, owned.row_version);
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('相纸胶带五种颜色（11-26）：绿、橙之外黄、蓝、粉也收；认不出的边框照旧拒绝', () => {
  for (const frame of ['', 'daisy', 'sage-tape', 'terracotta-tape', 'yellow-tape', 'blue-tape', 'pink-tape']) {
    assert.equal(validNoteImage({ ...image('a1b2c3d4'), frame })?.frame, frame, frame || '无边框');
  }
  assert.equal(validNoteImage({ ...image('a1b2c3d4'), frame: 'gold-tape' }), null);
});

test('收起要点：marks.fold 是可选的行号列表，越界、重复、不是整数都拒绝', () => {
  const text = '☐ 第一件\n　　○ 要点\n☑ 第二件\n　　○ 要点';
  assert.ok(parseNoteBody(body(text, [], { v: 1, hl: {}, fold: [0, 2] }), 2));
  assert.ok(parseNoteBody(body(text, [], { v: 1, hl: {} }), 2), '没收的贴照旧');
  for (const fold of [[4], [-1], [0, 0], [1.5], '0', { 0: true }]) {
    assert.equal(parseNoteBody(body(text, [], { v: 1, hl: {}, fold }), 2), null, JSON.stringify(fold));
  }
  assert.equal(parseNoteBody(body(text, [], { v: 1, hl: {}, other: [] }), 2), null, '别的字段仍不收');
});

test('勾选三态与急急急（11-25）：◐ 进行中是正文里的行首；marks.pri 是可选的行号列表，越界、重复、不是整数都拒绝', () => {
  const text = '☐ 第一件\n◐ 做到一半\n☑ 做完了';
  assert.ok(parseNoteBody(body(text, [], { v: 1, hl: {}, pri: [0, 1] }), 2));
  assert.ok(parseNoteBody(body(text, [], { v: 1, hl: {}, fold: [0], pri: [1], star: { 2: 'abcd12' } }), 2), '和收起要点、打星一起');
  for (const pri of [[3], [-1], [1, 1], [0.5], '0', { 0: true }]) {
    assert.equal(parseNoteBody(body(text, [], { v: 1, hl: {}, pri }), 2), null, JSON.stringify(pri));
  }
});

test('打星：每颗星一个短编号；marks.star 是 { 行号: 编号 }，marks.starNote 是一个编号', () => {
  const text = '☐ 第一件\n　　○ 要点\n普通一行';
  assert.ok(parseNoteBody(body(text, [], { v: 1, hl: {}, star: { 0: 'a1b2c3', 2: 'zz9900' } }), 2), '一行的星');
  assert.ok(parseNoteBody(body(text, [], { v: 1, hl: {}, starNote: 'k3k3k3' }), 2), '整张的星');
  assert.ok(parseNoteBody(body(text, [], { v: 1, hl: {}, fold: [0], star: { 2: 'abcd12' }, starNote: 'efgh34' }), 2), '和收起要点一起');
  for (const star of [{ 3: 'abcd12' }, { '-1': 'abcd12' }, { 0.5: 'abcd12' }, { 0: 'AB' }, { 0: 'has space' }, { 0: true }, [0, 2], '0']) {
    assert.equal(parseNoteBody(body(text, [], { v: 1, hl: {}, star }), 2), null, JSON.stringify(star));
  }
  for (const starNote of [true, false, 1, 'TRUE', 'ab', {}]) {
    assert.equal(parseNoteBody(body(text, [], { v: 1, hl: {}, starNote }), 2), null, JSON.stringify(starNote));
  }
});

test('喝水一排：专门的颜色存得住，总结按 200ml 一瓶算', async () => {
  assert.equal(drinkLine(WATER_COLOR, ''), '');
  assert.equal(drinkLine(WATER_COLOR, '09:10\n10:32\n11:05'), '喝水 0.6L（3 瓶）');
  assert.equal(drinkLine(WATER_COLOR, Array.from({ length: 10 }, () => '10:00').join('\n')), '喝水 2L（10 瓶）');
  assert.equal(drinkLine(WATER_COLOR, '乱写的\n10:00'), '喝水 0.2L（1 瓶）', '不是时间的行不算');
  const root = await mkdtemp(join(tmpdir(), 'doubear-town-water-'));
  const db = new DouBearStore(root);
  try {
    const notes = new NoteStore(db.db, db.noteAssetsDir);
    const created = notes.create('u-test', { opId: 'op-water-create-01', noteId: 'water-2026-11-19', workDate: '2026-11-19', formatVersion: 1, body: '09:10', placement: { color: WATER_COLOR } });
    assert.ok('note' in created);
    assert.equal(created.note.placement.color, WATER_COLOR);
    for (const [index, color] of [COFFEE_COLOR, MILK_COLOR, TEA_COLOR, PLAIN_TEA_COLOR].entries()) {
      const drink = notes.create('u-test', { opId: `op-drink-create-0${index}`, noteId: `drink-0${index}`, workDate: '2026-11-19', formatVersion: 1, body: '09:10', placement: { color } });
      assert.ok('note' in drink);
      assert.equal(drink.note.placement.color, color, '咖啡、牛奶、奶茶、茶的颜色也存得住');
    }
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('喝茶按每杯 300mL 单独统计，空行和非时间行不计', () => {
  assert.equal(drinkLine(PLAIN_TEA_COLOR, ''), '');
  assert.equal(drinkLine(PLAIN_TEA_COLOR, '\n \r\n'), '');
  assert.equal(drinkLine(PLAIN_TEA_COLOR, '09:10'), '喝茶 0.3L（1 杯）');
  assert.equal(drinkLine(PLAIN_TEA_COLOR, '09:10\r\n\r\n10:32\n文字\n11:05'), '喝茶 0.9L（3 杯）');
  assert.equal(drinkLine(PLAIN_TEA_COLOR, Array.from({ length: 10 }, () => '10:00').join('\n')), '喝茶 3L（10 杯）');
});

test('咖啡、牛奶、奶茶：总结按固定估计值算（咖啡一杯约 100mg、奶茶一杯约 30g 糖）', () => {
  assert.equal(drinkLine(COFFEE_COLOR, '08:30\n14:00'), '咖啡 2 杯（约 200mg 咖啡因）');
  assert.equal(drinkLine(MILK_COLOR, '07:40'), '喝茶 1 杯');
  assert.equal(drinkLine('#f4efe4', '07:40\n10:20'), '喝茶 2 杯');
  assert.equal(drinkLine(TEA_COLOR, '15:20'), '奶茶 1 杯（约 30g 糖）');
  assert.equal(drinkLine(COFFEE_COLOR, ''), '');
  assert.equal(drinkLine('#fff0ad', '10:00'), '', '普通便利贴不算饮品');
});

// 直接走与 HTTP 相同的 body 解析边界：错误必须发生在存储前。
async function createNotesHandlerForValidation(raw: string): Promise<number> {
  return parseNoteBody(raw, 2) === null ? 400 : 200;
}

test('图片上传：四种 MIME 只接受对应签名，坏 base64 和越界 body 明确拒绝', () => {
  assert.ok(decodeNoteAsset(PNG.toString('base64'), 'image/png'));
  assert.equal(decodeNoteAsset(`data:image/png;base64,${PNG.toString('base64')}`, 'image/jpeg'), null);
  assert.equal(decodeNoteAsset(PNG.toString('base64'), 'image/svg+xml'), null);
  assert.equal(decodeNoteAsset('not base64!', 'image/png'), null);
  assert.equal(decodeNoteAsset(Buffer.from('fake').toString('base64'), 'image/png'), null);
  assert.ok(decodeNoteAsset(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]).toString('base64'), 'image/jpeg'));
  assert.ok(decodeNoteAsset(Buffer.from('GIF89a-test').toString('base64'), 'image/gif'));
  assert.ok(decodeNoteAsset(Buffer.from('RIFF1234WEBP-test').toString('base64'), 'image/webp'));
  assert.equal(parseNoteBody(body('x', [{ ...image('asset-aaaaaaaa'), html: '<img>' }]), 2), null);
  assert.equal(parseNoteBody(body('x', [image('../evil')]), 2), null);
});

test('town notes HTTP：资源鉴权、独立图片幂等摆放/软删恢复、只有图片的历史、文件错误', async () => {
  const root = await mkdtemp(join(tmpdir(), 'doubear-town-http-'));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['src/server.ts'], {
    cwd: SERVICE,
    env: { ...process.env, DOUBEAR_ROOT: root, DOUBEAR_WEB_PORT: String(port), DOUBEAR_HOST: '127.0.0.1', DOUBEAR_TICK_MS: '600000' },
    stdio: 'ignore', windowsHide: true,
  });
  try {
    const started = Date.now();
    while (true) {
      try { if ((await fetch(`${base}/api/auth/status`)).ok) break; } catch { /* 等待启动 */ }
      if (Date.now() - started > 20_000) throw new Error('测试服务没有按时启动');
      await new Promise((r) => setTimeout(r, 100));
    }
    const alice = await register(base, 'town-alice');
    const bob = await register(base, 'town-bob');
    const today = (await call(base, alice, 'GET', '/api/notes/status')).data.today;
    assert.equal((await call(base, alice, 'GET', '/api/notes/status')).data.formatVersion, 2);
    // 天气与心情：默认都空；只收认识的图章；各人各存；未来的日子不能记。
    assert.deepEqual((await call(base, alice, 'GET', `/api/notes/day-meta?date=${today}`)).data, { date: today, weather: '', mood: '' });
    assert.deepEqual((await call(base, alice, 'POST', '/api/notes/day-meta', { date: today, weather: 'rain', mood: 'good' })).data, { date: today, weather: 'rain', mood: 'good' });
    assert.deepEqual((await call(base, alice, 'POST', '/api/notes/day-meta', { date: today, weather: 'rain', mood: '' })).data, { date: today, weather: 'rain', mood: '' });
    assert.equal((await call(base, alice, 'POST', '/api/notes/day-meta', { date: today, weather: 'meteor', mood: '' })).status, 400);
    assert.equal((await call(base, alice, 'POST', '/api/notes/day-meta', { date: '2999-01-01', weather: 'sun', mood: '' })).status, 400);
    assert.deepEqual((await call(base, bob, 'GET', `/api/notes/day-meta?date=${today}`)).data, { date: today, weather: '', mood: '' });
    assert.equal((await call(base, null, 'GET', `/api/notes/day-meta?date=${today}`)).status, 401);
    // 月度概览：图章算进当天；别人的不混进来；月份格式不对拒绝。
    const month = (await call(base, alice, 'GET', `/api/notes/month?month=${today.slice(0, 7)}`)).data;
    assert.equal(month.today, today);
    assert.deepEqual(month.days.find((row: { date: string }) => row.date === today), { date: today, colors: [], notes: 0, photos: 0, weather: 'rain', mood: '' });
    assert.deepEqual((await call(base, bob, 'GET', `/api/notes/month?month=${today.slice(0, 7)}`)).data.days, []);
    assert.equal((await call(base, alice, 'GET', '/api/notes/month?month=2026-13')).status, 400);
    assert.equal((await call(base, null, 'GET', '/api/notes/asset?id=asset-window-01')).status, 401);

    const create = {
      opId: 'op-asset-create-01', assetId: 'asset-window-01', noteId: null, workDate: today,
      name: 'town.png', mime: 'image/png', data: PNG.toString('base64'), ...image('asset-window-01'),
    };
    const first = await call(base, alice, 'POST', '/api/notes/asset/create', create);
    assert.equal(first.status, 200);
    assert.equal(first.data.created, true);
    assert.equal(first.data.asset.noteId, null);
    assert.equal(first.data.asset.rowVersion, 1);
    const replay = await call(base, alice, 'POST', '/api/notes/asset/create', { ...create, name: 'replay.png' });
    assert.equal(replay.status, 200);
    assert.equal(replay.data.asset.name, 'town.png');
    const otherOp = await call(base, alice, 'POST', '/api/notes/asset/create', { ...create, opId: 'op-asset-create-02' });
    assert.equal(otherOp.status, 200, '同 assetId 的不同 op 重试不应重写已有资源');
    assert.equal(otherOp.data.created, false);

    assert.equal((await call(base, alice, 'POST', '/api/notes/asset/create', { ...create, opId: 'op-asset-invalid-1', assetId: '../evil' })).status, 400);
    assert.equal((await call(base, alice, 'POST', '/api/notes/asset/create', { ...create, opId: 'op-asset-invalid-2', assetId: 'asset-invalid-01', mime: 'image/svg+xml' })).status, 400);
    assert.equal((await call(base, alice, 'POST', '/api/notes/asset/create', { ...create, opId: 'op-asset-invalid-3', assetId: 'asset-invalid-02', data: 'ZmFrZQ==' })).status, 400);
    assert.equal((await call(base, bob, 'POST', '/api/notes/asset/create', {
      ...create, opId: 'op-asset-bob-0001', name: 'bob.gif', mime: 'image/gif', data: Buffer.from('GIF89a-bob').toString('base64'),
    })).status, 200, '相同客户端 ID 在不同用户命名空间独立');
    assert.equal((await call(base, bob, 'POST', '/api/notes/asset/delete', { opId: 'op-bob-delete-own', assetId: 'asset-window-01', noteId: null })).status, 200, '隔离 Bob 的独立图片，后续只看 Alice');

    const own = await fetch(`${base}/api/notes/asset?id=asset-window-01`, { headers: { Cookie: alice } });
    assert.equal(own.status, 200);
    assert.equal(own.headers.get('content-type'), 'image/png');
    assert.ok(Buffer.from(await own.arrayBuffer()).equals(PNG));
    assert.equal((await call(base, bob, 'GET', '/api/notes/asset?id=asset-window-01%2F..%2Fevil')).status, 400);
    assert.equal((await call(base, bob, 'GET', '/api/notes/asset?id=asset-alice-only')).status, 404);

    const placed = { ...image('asset-window-01', 420), width: 380, height: 260, size: 120, rot: 12, tapeLayout: 'sides', tapeCount: 2 };
    const move = await call(base, alice, 'POST', '/api/notes/asset/place', { opId: 'op-asset-place-001', assetId: 'asset-window-01', noteId: null, baseRow: 1, ...placed });
    assert.equal(move.status, 200);
    assert.equal(move.data.asset.rowVersion, 2);
    assert.equal(move.data.asset.tapeCount, 2);
    assert.equal(move.data.asset.placement.x, 420);
    assert.equal(move.data.asset.placement.tapeLayout, 'sides');
    const wrappedPlace = await call(base, alice, 'POST', '/api/notes/asset/place', {
      opId: 'op-asset-place-wrap', assetId: 'asset-window-01', baseRow: 2, placement: { ...placed, x: 440, labelText: null },
    });
    assert.equal(wrappedPlace.status, 200);
    assert.equal(wrappedPlace.data.asset.placement.x, 440);
    assert.equal(wrappedPlace.data.asset.placement.labelText, '');
    assert.equal((await call(base, alice, 'POST', '/api/notes/asset/place', {
      opId: 'op-asset-place-bad', assetId: 'asset-window-01', noteId: 'note-v2-http-001', baseRow: 3, placement: placed,
    })).status, 400);
    assert.deepEqual(await call(base, alice, 'POST', '/api/notes/asset/place', { opId: 'op-asset-place-001', assetId: 'asset-window-01', noteId: null, baseRow: 1, ...placed }), move);
    assert.equal((await call(base, alice, 'POST', '/api/notes/asset/place', { opId: 'op-asset-place-002', assetId: 'asset-window-01', noteId: null, baseRow: 1, ...placed })).status, 409);

    const day = await call(base, alice, 'GET', `/api/notes/day?date=${today}`);
    assert.equal(day.data.notes.length, 0);
    assert.equal(day.data.assets.length, 1);
    assert.equal(day.data.assets[0].x, 440);
    assert.equal((await call(base, bob, 'GET', `/api/notes/day?date=${today}`)).data.assets.length, 0);
    const history = await call(base, alice, 'GET', '/api/notes/history');
    assert.deepEqual(history.data.dates, [{ date: today, count: 1 }]);

    const del = { opId: 'op-asset-delete-001', assetId: 'asset-window-01', noteId: null };
    assert.equal((await call(base, alice, 'POST', '/api/notes/asset/delete', del)).status, 200);
    assert.equal((await call(base, alice, 'POST', '/api/notes/asset/delete', del)).data.asset.rowVersion, 4);
    assert.equal((await call(base, alice, 'GET', `/api/notes/day?date=${today}`)).data.assets.length, 0);
    assert.equal((await call(base, alice, 'GET', '/api/notes/history')).data.dates.length, 0);
    assert.equal((await fetch(`${base}/api/notes/asset?id=asset-window-01`, { headers: { Cookie: alice } })).status, 200, '软删仅移除摆放，不销毁原件');
    assert.equal((await call(base, alice, 'POST', '/api/notes/asset/restore', { opId: 'op-asset-restore-01', assetId: 'asset-window-01', noteId: null })).status, 200);
    assert.equal((await call(base, alice, 'GET', `/api/notes/day?date=${today}`)).data.assets[0].rowVersion, 5);

    // 旧桌面挪动相纸时可能回传截短的备注，只有支持多行的桌面可以主动缩短原文。
    const caption = '雨后的公园，叶片上还留着水珠。\n'.repeat(12);
    const placeCaption = (baseRow: number, labelText: string, multilineCaption?: boolean) =>
      call(base, alice, 'POST', '/api/notes/asset/place', {
        opId: `op-photo-caption-${baseRow}`, assetId: 'asset-window-01', baseRow, multilineCaption,
        placement: { ...placed, x: 440 + baseRow, labelText },
      });
    assert.equal((await placeCaption(5, caption, true)).data.asset.labelText, caption);
    const legacyMove = await placeCaption(6, caption.replace(/\n/g, '').slice(0, 160));
    assert.equal(legacyMove.data.asset.x, 446);
    assert.equal(legacyMove.data.asset.labelText, caption);
    assert.equal((await placeCaption(7, '雨后', true)).data.asset.labelText, '雨后');

    // 贴内资源不会混入窗口独立 assets；贴内删除/恢复沿用 note body 修订。
    assert.equal((await call(base, alice, 'POST', '/api/notes/create', {
      opId: 'op-note-v2-create1', noteId: 'note-v2-http-001', workDate: today, formatVersion: 2, body: body('贴内图片'),
    })).status, 200);
    const attached = await call(base, alice, 'POST', '/api/notes/asset/create', {
      ...create, opId: 'op-asset-create-in1', assetId: 'asset-inline-001', noteId: 'note-v2-http-001',
    });
    assert.equal(attached.status, 200);
    assert.equal(attached.data.asset.noteId, 'note-v2-http-001');
    assert.equal((await call(base, alice, 'POST', '/api/notes/asset/place', { opId: 'op-inline-place-01', assetId: 'asset-inline-001', noteId: null, baseRow: 1, ...image('asset-inline-001') })).status, 404);
    assert.equal((await call(base, alice, 'POST', '/api/notes/asset/delete', { opId: 'op-inline-delete-01', assetId: 'asset-inline-001', noteId: null })).status, 404);
    const inlineBody = body('文字和图片一起存', [image('asset-inline-001')]);
    assert.equal((await call(base, alice, 'POST', '/api/notes/save', { opId: 'op-note-v2-save-01', noteId: 'note-v2-http-001', baseRev: 1, formatVersion: 2, body: inlineBody })).status, 200);
    const downgrade = await call(base, alice, 'POST', '/api/notes/save', {
      opId: 'op-note-v1-downgrade', noteId: 'note-v2-http-001', baseRev: 2, formatVersion: 1, body: '旧客户端覆盖',
    });
    assert.equal(downgrade.status, 400);
    assert.equal(downgrade.data.code, 'format_downgrade');
    assert.equal((await call(base, bob, 'POST', '/api/notes/save', { opId: 'op-bob-steal-img1', noteId: 'note-bob-own-001', baseRev: 1, formatVersion: 2, body: inlineBody })).status, 404);
    const dayWithInline = await call(base, alice, 'GET', `/api/notes/day?date=${today}`);
    assert.equal(dayWithInline.data.assets.length, 1);
    assert.equal(dayWithInline.data.notes[0].plainText, '文字和图片一起存');
    assert.equal((await call(base, alice, 'GET', '/api/notes/revision?noteId=note-v2-http-001&rev=2')).data.body, inlineBody);
    const tooLong = body('x'.repeat(100_001), [image('asset-inline-001')]);
    const rejected = await call(base, alice, 'POST', '/api/notes/save', {
      opId: 'op-note-v2-toolong', noteId: 'note-v2-http-001', baseRev: 2, formatVersion: 2, body: tooLong,
    });
    assert.equal(rejected.status, 400);
    const unchanged = await call(base, alice, 'GET', `/api/notes/day?date=${today}`);
    assert.equal(unchanged.data.notes[0].body, inlineBody);
    assert.equal(unchanged.data.notes[0].contentRev, 2);
    assert.equal((await call(base, alice, 'POST', '/api/notes/save', {
      opId: 'op-note-v2-100imgs', noteId: 'note-v2-http-001', baseRev: 2, formatVersion: 2,
      body: body('追加文字', Array.from({ length: 101 }, (_, i) => image(`asset-${String(i).padStart(8, '0')}`))),
    })).status, 400);

    // 路径始终由服务端资源元数据决定；原图缺失时明确失败，不造空图。
    await writeFile(join(root, 'data', 'note-assets', 'missing-check'), 'unrelated');
    const missing = await call(base, alice, 'POST', '/api/notes/asset/create', { ...create, opId: 'op-asset-missing-1', assetId: 'asset-missing-01' });
    assert.equal(missing.status, 200);
    const db = new DouBearStore(root);
    const user = db.getUserByName('town-alice')!;
    await rm(join(root, 'data', 'note-assets', user.id, 'asset-missing-01.png'));
    assert.equal((await call(base, alice, 'GET', '/api/notes/asset?id=asset-missing-01')).status, 500);
    assert.equal((await call(base, alice, 'GET', '/api/notes/asset?id=asset-missing-01')).data.code, 'asset_io');
    db.db.prepare('DELETE FROM note_assets WHERE user_id = ? AND asset_id = ?').run(user.id, 'asset-missing-01');
    db.close();
    assert.equal((await call(base, alice, 'GET', '/api/notes/asset?id=asset-missing-01')).status, 404);
    // 已在上文删除隔离夹具文件，不重复删除。
    assert.equal((await call(base, bob, 'GET', '/api/notes/asset?id=asset-window-01')).status, 200, 'Bob 自己的同 ID 资源可读取');
    assert.ok(!Buffer.from(await (await fetch(`${base}/api/notes/asset?id=asset-window-01`, { headers: { Cookie: bob } })).arrayBuffer()).equals(PNG), 'Bob 的同 ID 资源不应读到 Alice 文件');
    // Bob 恶意引用 Alice 的贴内资源，保存被拒且自己的原文不变。
    assert.equal((await call(base, bob, 'POST', '/api/notes/create', {
      opId: 'op-bob-own-note-1', noteId: 'note-bob-own-001', workDate: today, formatVersion: 2, body: body('Bob 原稿'),
    })).status, 200);
    const stolen = await call(base, bob, 'POST', '/api/notes/save', {
      opId: 'op-bob-steal-img2', noteId: 'note-bob-own-001', baseRev: 1, formatVersion: 2, body: inlineBody,
    });
    assert.equal(stolen.status, 400);
    assert.equal(stolen.data.code, 'image_reference');
    const bobDay = await call(base, bob, 'GET', `/api/notes/day?date=${today}`);
    assert.equal(bobDay.data.notes[0].plainText, 'Bob 原稿');
    assert.equal(bobDay.data.notes[0].contentRev, 1);
    assert.equal((await call(base, bob, 'POST', '/api/notes/asset/delete', { opId: 'op-bob-delete-001', assetId: 'asset-inline-001', noteId: null })).status, 404);
    assert.equal((await call(base, bob, 'POST', '/api/notes/asset/place', { opId: 'op-bob-place-0001', assetId: 'asset-inline-001', noteId: null, baseRow: 1, ...image('asset-inline-001') })).status, 404);
    const release = {
      opId: 'op-inline-release-001', assetId: 'asset-inline-001', baseRow: 1,
      placement: image('asset-inline-001'), association: { noteId: 'note-v2-http-001', toBoard: true },
    };
    assert.equal((await call(base, bob, 'POST', '/api/notes/asset/place', release)).status, 404);
    const moved = await call(base, alice, 'POST', '/api/notes/asset/place', release);
    assert.equal(moved.status, 200);
    assert.equal(moved.data.asset.noteId, null);
    assert.equal(moved.data.asset.assetId, 'asset-inline-001');
    assert.deepEqual(await call(base, alice, 'POST', '/api/notes/asset/place', release), moved);
    assert.equal((await call(base, alice, 'GET', '/api/notes/revision?noteId=note-v2-http-001&rev=2')).data.body, inlineBody);
    const plan = { noteId: `daily-plan-${today}`, workDate: today, formatVersion: 1, body: '' };
    const firstPlan = await call(base, alice, 'POST', '/api/notes/create', { ...plan, opId: 'op-plan-create-alice' });
    assert.equal(firstPlan.data.created, true);
    const againPlan = await call(base, alice, 'POST', '/api/notes/create', { ...plan, opId: 'op-plan-create-again' });
    assert.equal(againPlan.data.created, false);
    assert.equal((await call(base, alice, 'POST', '/api/notes/create', { ...plan, noteId: 'daily-plan-2001-01-01', opId: 'op-plan-wrong-date' })).status, 400);
    assert.equal((await call(base, alice, 'POST', '/api/notes/delete', { noteId: plan.noteId, opId: 'op-plan-delete-alice' })).status, 200);
    assert.equal((await call(base, alice, 'GET', `/api/notes/day?date=${today}`)).data.deletedDailyPlan.noteId, plan.noteId);
    assert.equal((await call(base, bob, 'GET', `/api/notes/day?date=${today}`)).data.deletedDailyPlan, undefined);
    // 饮品统计：一年里每天每种几杯；别人的不混进来；饮品不算进月历的贴；年份不对拒绝。
    for (const [noteId, color, drinks] of [
      ['water-http', WATER_COLOR, '09:00\n10:00\n11:00'], ['coffee-http', COFFEE_COLOR, '08:30\n14:00'],
      ['tea-http', TEA_COLOR, '15:20'], ['plaintea-http', PLAIN_TEA_COLOR, '09:10\n\n11:30'],
      ['plaintea-empty', PLAIN_TEA_COLOR, ''],
    ]) {
      assert.equal((await call(base, alice, 'POST', '/api/notes/create', { opId: `op-${noteId}`, noteId, workDate: today, formatVersion: 1, body: drinks, placement: { color } })).status, 200);
    }
    const drinkYear = (await call(base, alice, 'GET', `/api/notes/drinks?year=${today.slice(0, 4)}`)).data;
    assert.equal(drinkYear.today, today);
    assert.deepEqual(drinkYear.days, [{ date: today, water: 3, coffee: 2, milk: 0, tea: 1, plaintea: 2 }]);
    assert.deepEqual(drinkYear.years, [today.slice(0, 4)], '有记录的年份，统计纸靠它翻往年');
    assert.deepEqual((await call(base, alice, 'GET', '/api/notes/drinks?year=2001')).data.days, []);
    const bobYear = (await call(base, bob, 'GET', `/api/notes/drinks?year=${today.slice(0, 4)}`)).data;
    assert.deepEqual([bobYear.days, bobYear.years], [[], []]);
    assert.equal((await call(base, alice, 'GET', '/api/notes/drinks?year=26')).status, 400);
    assert.equal((await call(base, null, 'GET', `/api/notes/drinks?year=${today.slice(0, 4)}`)).status, 401);
    const colors = (await call(base, alice, 'GET', `/api/notes/month?month=${today.slice(0, 7)}`)).data.days.find((row: { date: string }) => row.date === today).colors;
    assert.ok(![WATER_COLOR, COFFEE_COLOR, TEA_COLOR, PLAIN_TEA_COLOR].some(color => colors.includes(color)), '饮品不算进月历的贴');
    // 键盘和鼠标：按小时补交总数；补交几次都一样，只增不减；两台电脑加在一起；别人的不混进来。
    const keys = (device: string, rows: unknown[]) => call(base, alice, 'POST', '/api/notes/keys', { device, rows });
    assert.equal((await keys('pc-aaaaaaaa', [{ date: today, hour: 9, keys: 120, clicks: 30 }, { date: today, hour: 14, keys: 50, clicks: 4 }])).data.saved, 2);
    assert.equal((await keys('pc-aaaaaaaa', [{ date: today, hour: 9, keys: 120, clicks: 30 }])).status, 200);
    await keys('pc-aaaaaaaa', [{ date: today, hour: 14, keys: 20, clicks: 1 }]);
    await keys('pc-bbbbbbbb', [{ date: today, hour: 9, keys: 5, clicks: 0 }]);
    assert.deepEqual((await call(base, alice, 'GET', `/api/notes/keys?date=${today}`)).data.hours,
      [{ hour: 9, keys: 125, clicks: 30 }, { hour: 14, keys: 50, clicks: 4 }]);
    assert.deepEqual((await call(base, bob, 'GET', `/api/notes/keys?date=${today}`)).data.hours, []);
    // 统计纸的一年：每天一个总数，几台电脑、几个小时加在一起。
    const keyYear = (await call(base, alice, 'GET', `/api/notes/keys?year=${today.slice(0, 4)}`)).data;
    assert.deepEqual(keyYear.days, [{ date: today, keys: 175, clicks: 34 }]);
    assert.deepEqual(keyYear.years, [today.slice(0, 4)]);
    assert.deepEqual((await call(base, alice, 'GET', '/api/notes/keys?year=2001')).data.days, []);
    assert.deepEqual((await call(base, bob, 'GET', `/api/notes/keys?year=${today.slice(0, 4)}`)).data, { year: today.slice(0, 4), today, years: [], days: [] });
    assert.equal((await call(base, alice, 'GET', '/api/notes/keys?year=26')).status, 400);
    assert.equal((await call(base, null, 'GET', `/api/notes/keys?year=${today.slice(0, 4)}`)).status, 401);
    for (const row of [{ date: today, hour: 24, keys: 1, clicks: 0 }, { date: today, hour: 1, keys: -1, clicks: 0 }, { date: today, hour: 1, keys: 1.5, clicks: 0 }, { date: '2999-01-01', hour: 1, keys: 1, clicks: 0 }]) {
      assert.equal((await keys('pc-aaaaaaaa', [row])).status, 400);
    }
    assert.equal((await keys('PC 坏标识', [])).status, 400);
    assert.equal((await call(base, null, 'POST', '/api/notes/keys', { device: 'pc-aaaaaaaa', rows: [] })).status, 401);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) return resolve();
      const timer = setTimeout(resolve, 3_000);
      timer.unref();
      child.once('exit', () => { clearTimeout(timer); resolve(); });
    });
    await rm(root, { recursive: true, force: true });
  }
});

test('文件系统失败：写文件失败时无数据库行和成功回执，读文件失败返回 500', async () => {
  const root = await mkdtemp(join(tmpdir(), 'doubear-town-io-'));
  const db = new DouBearStore(root);
  try {
    const store = new NoteStore(db.db, db.noteAssetsDir);
    await writeFile(join(db.noteAssetsDir, 'u-io'), 'not a directory');
    await assert.rejects(store.createAsset('u-io', {
      opId: 'op-io-create-0001', assetId: 'asset-io-000001', noteId: null, workDate: '2026-11-10', name: 'io.png',
      mime: 'image/png', ext: 'png', data: PNG, image: image('asset-io-000001'),
    }), /图片文件保存失败/);
    assert.equal(store.getAsset('u-io', 'asset-io-000001'), null);
    assert.equal(store.getOp('u-io', 'op-io-create-0001'), null);

    await rm(join(db.noteAssetsDir, 'u-io'));
    await store.createAsset('u-io', {
      opId: 'op-io-create-0002', assetId: 'asset-io-000002', noteId: null, workDate: '2026-11-10', name: 'io.png',
      mime: 'image/png', ext: 'png', data: PNG, image: image('asset-io-000002'),
    });
    await rm(join(db.noteAssetsDir, 'u-io', 'asset-io-000002.png'));
    await assert.rejects(store.readAsset('u-io', 'asset-io-000002'), /图片文件读取失败/);
    const disk = await readFile(join(root, 'data', 'doubear.sqlite'));
    assert.ok(disk.length > 0, '测试只使用临时隔离数据库');
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});
