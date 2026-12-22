const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createPen } = require('./pen.cjs');
const { buildSketch } = require('./pen-sketch.cjs');

// 只给板内图片和自定义贴纸提供替身，不访问用户文件和会话。
function canvasPen() {
  const date = '2026-12-22';
  const notes = [], uploads = [];
  const art = 'u-57bffd04-a220-4b20-a688-81d786b601c1';
  const getNote = id => notes.find(n => n.noteId === id);
  const pen = createPen({
    notes: {
      snapshot: () => ({ user: { id: 'a' }, today: date, viewDate: date }),
      penDay: () => ({ date, notes, assets: [], stickerLibrary: [{ name: '雨伞', art }] }),
      getNote,
      add({ body, formatVersion, ...placement }) {
        const note = { noteId: 'paper-' + notes.length, body, formatVersion, placement, status: 'saved' };
        notes.push(note);
        return note;
      },
      edit(id, body) { getNote(id).body = body; },
      place(id, placement) { Object.assign(getNote(id).placement, placement); },
      flush: () => ({ unsaved: [] }),
      uploadImage({ assetId }) { uploads.push(assetId); return { ok: true, assetId }; },
    },
    available: () => true,
    town: { paperWidth: () => 800, paperViewport: () => ({ top: 0, height: 600 }), footprint: p => p, canEditPaper: () => true },
  });
  const read = async id => (await pen({ command: 'sketch read', id })).sketch;
  return { pen, read, art, uploads };
}

test('长板按面板宽度限宽，调整内部高度不改外框、文字、笔迹或坐标，缩短不可裁图', async () => {
  const { pen, read } = canvasPen();
  const data = JSON.stringify({
    shapes: [{ id: 'one', text: '第一格', x: 80, y: 64 }, { id: 'two', text: '第二格', x: 80, y: 5900 }],
    edges: [{ fromId: 'one', toId: 'two', label: '次日' }],
    strokes: [{ points: [[90, 160], [100, 182]] }],
  });
  const created = await pen({ command: 'sketch create', width: 1080, height: 10_000, data });
  const { id } = created;
  assert.equal(created.width, 800);
  assert.ok(created.height <= 600 && created.height >= 280);
  assert.equal(created.canvasHeight, 10_000);
  const original = await read(id);
  assert.equal(original.shapes[1].y, 5900);
  const resize = height => pen({ command: 'sketch update', id, version: original.version, height });
  await assert.rejects(resize(20_001), /20000/);
  await assert.rejects(resize(4000), /裁掉/);
  await assert.rejects(pen({ command: 'note create', height: 1000, text: '普通贴' }), /height/);
  assert.deepEqual(await read(id), original);
  const expanded = await resize(20_000);
  assert.equal(expanded.canvasHeight, 20_000);
  assert.deepEqual(await read(id), { ...original, version: expanded.version, canvasHeight: 20_000 });
  assert.equal((await pen({ command: 'sketch list' })).sketches[0].canvasHeight, 20_000);
  const titled = await pen({ command: 'sketch update', id, version: expanded.version, title: '手绘' });
  assert.equal(titled.canvasHeight, 20_000);
  const shorter = await pen({ command: 'sketch update', id, version: titled.version, height: 7000 });
  assert.equal(shorter.canvasHeight, 7000);
  assert.equal(shorter.height, original.height);
  const after = await pen({ command: 'sketch update', id, version: shorter.version, data: '{"title":"分镜"}' });
  assert.equal(after.canvasHeight, 7000);
  assert.deepEqual((await read(id)).shapes, original.shapes);
});

test('图片、贴纸、补框和移动续纸，超限不传图、不写板', async () => {
  const { pen, read, art, uploads } = canvasPen();
  const { id, version } = await pen({ command: 'sketch create', width: 640, height: 420 });
  const image = { command: 'sketch image add', id, version, width: 120, x: 52, name: '参考.gif',
    data: 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==' };
  await assert.rejects(pen({ ...image, y: 19_980 }), /20000/);
  assert.equal(uploads.length, 0);
  const picture = await pen({ ...image, y: 5000 });
  assert.ok(picture.canvasHeight >= 5120);
  const placed = await pen({ command: 'sticker add', sketch: id, version: picture.version, art, x: 400, y: 9000 });
  assert.ok(placed.canvasHeight >= 9096);
  const moved = await pen({ command: 'sticker update', sketch: id, version: placed.version, id: placed.id, x: 88, y: 12_000 });
  assert.ok(moved.canvasHeight >= 12_096);
  const patch = (version, spec) => pen({ command: 'sketch patch', id, version, data: JSON.stringify(spec) });
  const result = await patch(moved.version, { updateShapes: [{ id: picture.shape.id, y: 17_000 }],
    addShapes: [{ id: 'end', text: '完', x: 80, y: 19_940, h: 60 }] });
  assert.equal(result.canvasHeight, 20_000);
  const original = await read(id);
  assert.equal(original.height, 420);
  assert.deepEqual(original.shapes.map(s => s.y), [17_000, 12_000, 19_940]);
  await assert.rejects(patch(result.version, { updateShapes: [{ id: 'end', y: 19_941 }] }), /20000/);
  await assert.rejects(patch(result.version, { addStrokes: [{ points: [[100, 100], [100, 21_000]] }] }), /20000/);
  await assert.rejects(pen({ command: 'sticker add', sketch: id, version: result.version, art, x: 60, y: 19_980 }), /范围/);
  assert.deepEqual(await read(id), original);
});

test('自动纵向排版和远处手工坐标均可越过第一屏，无需先设置高度', () => {
  const shapes = Array.from({ length: 20 }, (_, i) => ({ id: 's' + i, text: '镜头 ' + i }));
  const edges = shapes.slice(1).map((s, i) => ({ fromId: shapes[i].id, toId: s.id }));
  const auto = buildSketch({ shapes, edges }, { room: 640 });
  assert.ok(auto.sheet.canvasHeight > 940 && auto.height <= 940);
  assert.ok(auto.sheet.shapes[0].y < auto.height);
  assert.ok(auto.sheet.shapes.at(-1).y > 1000);
  const manual = buildSketch({ shapes: [{ x: 44, y: 12_000, text: '分镜' }] }, { room: 640 });
  assert.equal(manual.sheet.shapes[0].y, 12_000);
  assert.ok(manual.sheet.canvasHeight > 12_000);
  const short = buildSketch({ shapes: [{ x: 44, y: 500, text: '第一屏下方' }] }, { room: 640, height: 420 });
  assert.ok(short.sheet.canvasHeight > 420 && short.sheet.canvasHeight < 940);
  const update = { previous: short.body, previousHeight: short.height, room: 640 };
  assert.equal(buildSketch({ title: '仍在原处' }, update).height, 420);
  const reflow = buildSketch({ shapes, edges }, update);
  assert.equal(reflow.height, 420);
  assert.ok(reflow.sheet.canvasHeight > 940);
});
