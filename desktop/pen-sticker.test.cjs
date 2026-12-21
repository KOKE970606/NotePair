const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { createStickerCommands, deriveStickerId } = require('./pen-sticker.cjs');
const { validSticker, applySketchPatch } = require('./pen-sketch.cjs');

const date = '2026-12-21', sketch = 'sketch-1', art = 'u-57bffd04-a220-4b20-a688-81d786b601c1';
const initial = { kind: 'sketch', v: 1, title: '一块板', starNote: 'mark1234', autoCarry: true, skipReview: true,
  shapes: [{ kind: 'image', id: 'photo', assetId: 'picture-1', x: 24, y: 50, w: 130, h: 110 }],
  edges: [{ id: 'line', fromPos: { x: 12, y: 17 }, toPos: { x: 235, y: 40 }, label: '原字' }],
  strokes: [{ points: [[1, 2], [3, 4]], layer: 'front' }] };

function desk() {
  const account = { user: { id: 'alice', name: '甲' }, today: date };
  const note = { noteId: sketch, body: JSON.stringify(initial), placement: { width: 640, height: 420, color: '#ffffff' } };
  const page = { date, notes: [note], assets: [], stickers: [], stickerLibrary: [{ art, name: '花' }] };
  const history = [];
  const notes = {
    getNote: () => note,
    edit: (id, body, format) => {
      assert.equal(id, sketch);
      assert.equal(format, 1);
      history.push('edit');
      note.body = body;
    },
    flush: async () => ({ unsaved: [] }),
    sticker: async ({ action, owner, workDate, sticker, remove }) => {
      assert.equal(owner, '甲');
      assert.equal(action, 'place');
      assert.equal(workDate, date);
      const existing = page.stickers.find(s => s.id === sticker.id);
      assert.equal(sticker.version, existing?.version ?? 0);
      const row = remove ? null : { ...sticker, version: sticker.version + 1 };
      page.stickers = page.stickers.filter(s => s !== existing);
      if (row) {
        assert.ok(validSticker(row, page.stickerLibrary, true));
        page.stickers.push(row);
      }
      history.push('place');
      return { ok: true, sticker: row };
    },
  };
  const town = { canEditPaper: async () => true };
  const board = { account, page, room: 1000, check() {}, areas: new Map([[sketch, { x: 0, y: 0, ...note.placement }]]) };
  const run = createStickerCommands({ notes, town, version: n => n.body });
  const call = (action, args = {}) => run({ command: 'sticker ' + action, ...args }, { ...board, page: structuredClone(page) });
  return { board, town, page, note, call, history, notes };
}

test('贴纸清单和小镇面板逐项一致，图案和八个方向都沿用原生贴纸', async () => {
  const { call, page } = desk();
  const { library } = await call('list');
  const source = readFileSync(path.join(__dirname, 'town-stickers.js'), 'utf8');
  const panel = [...source.slice(0, source.indexOf('function arrowUrl')).matchAll(/\['([\w-]+)',\s*\[?'([^']+)'/g)]
    .map(([, art, name]) => ({ art, name }));
  assert.equal(panel.filter(row => row.art.startsWith('arrow-')).length, 8);
  assert.deepEqual(library, [...panel, ...page.stickerLibrary]);
  for (const row of library) {
    const { sticker } = await call('add', { art: row.art });
    assert.equal(sticker.art, row.art);
    assert.ok(sticker.x >= 640 || sticker.y >= 420);
  }
  assert.equal((await call('list')).stickers.length, library.length);
  assert.deepEqual(page.assets, []);
});

test('小镇贴纸按账号、日期和重试键防重复，移动、缩放和移除只认最新版本，保留素材', async () => {
  const { board, call, history, page } = desk();
  const input = { art, key: 'pair-1', x: 80, y: 50, size: 72 };
  const { id, version, sticker } = await call('add', input);
  assert.equal(id, deriveStickerId(board.account, date, input.key));
  assert.notEqual(id, deriveStickerId(board.account, '2026-12-20', input.key));
  assert.notEqual(id, deriveStickerId({ user: { id: 'bob' } }, date, input.key));
  assert.equal((await call('add', input)).changed, false);
  await assert.rejects(call('add', { ...input, art: 'tulip' }), /key/);
  await assert.rejects(call('add', { ...input, x: undefined }), /坐标/);
  const updated = await call('update', { id, version, x: 100, y: 120, size: 96 });
  assert.deepEqual(updated.sticker, { ...sticker, x: 100, y: 120, w: 96, h: 96, size: 96, version: updated.version });
  await assert.rejects(call('remove', { id, version }), /version/);
  assert.equal((await call('remove', { id, version: updated.version })).sticker, null);
  assert.deepEqual(page.stickerLibrary, [{ art, name: '花' }]);
  assert.deepEqual(history, ['place', 'place', 'place']);
  assert.deepEqual(page.stickers, []);
});

test('板内操作保留顶层星标、图片和笔迹，移除时松开连线，补丁不能伪造贴纸', async () => {
  const { call, note, history } = desk();
  const input = { sketch, art: 'arrow-up-right', key: 'step', version: note.body };
  const { id, sticker, version } = await call('add', input);
  assert.ok(sticker.x >= 154 || sticker.y >= 160);
  assert.equal((await call('add', input)).changed, false);
  const shape = JSON.parse(note.body).shapes.at(-1);
  assert.ok(validSticker(shape));
  assert.throws(() => applySketchPatch(note.body, { addShapes: [{ ...shape, id: 'copy' }] }), /贴纸/);
  assert.throws(() => applySketchPatch(note.body, { updateShapes: [{ id, art: 'cloud' }] }), /贴纸/);
  await assert.rejects(call('update', { id, sketch, version: input.version, size: 112 }), /version/);
  await call('update', { id, sketch, version, x: 300, y: 100, size: 80 });
  const sheet = JSON.parse(note.body);
  assert.deepEqual(sheet, { ...initial, shapes: [...initial.shapes, { ...shape, x: 300, y: 100, w: 80, h: 80 }] });
  sheet.edges.push({ id: 'link', fromId: id, toPos: { x: 520, y: 140 }, label: '说明' });
  note.body = JSON.stringify(sheet);
  const latest = await call('list', { sketch });
  assert.equal(latest.stickers[0].version, latest.version);
  await call('remove', { sketch, id, version: latest.version });
  assert.deepEqual(JSON.parse(note.body), { ...initial, edges: [...initial.edges,
    { id: 'link', fromId: null, fromPos: { x: 384, y: 140 }, toPos: { x: 520, y: 140 }, label: '说明' }] });
  assert.deepEqual(history, ['edit', 'edit', 'edit']);
});

test('历史只读，拒绝陌生素材、失效编号、越界、切换账号、编辑中的板和并发改动', async () => {
  const { call, board, note, town, history, page } = desk();
  const input = { sketch, art: 'cloud', version: note.body };
  for (const invalid of ['https://example.org/a.png', '../tulip', 'u-57bffd04-a220-4b20-a688-81d786b601c2']) {
    await assert.rejects(call('add', { art: invalid }), /图案/);
    await assert.rejects(call('add', { ...input, art: invalid }), /图案/);
  }
  await assert.rejects(call('add', { ...input, key: '../' }), /key/);
  await assert.rejects(call('add', { ...input, size: 301 }), /size/);
  await assert.rejects(call('add', { ...input, x: 600, y: 22 }), /范围/);
  await assert.rejects(call('add', { ...input, sketch: '' }), /涂鸦板/);
  await assert.rejects(call('remove', { ...input, id: 'photo' }), /贴纸/);
  page.date = '2026-12-20';
  assert.equal((await call('list')).date, page.date);
  await assert.rejects(call('add', input), /今天/);
  page.date = date;
  town.canEditPaper = async () => false;
  await assert.rejects(call('add', input), /正在编辑/);
  town.canEditPaper = async () => { note.body = JSON.stringify({ ...initial, title: '同步进来的改动' }); return true; };
  await assert.rejects(call('add', input), /version/);
  town.canEditPaper = async () => { board.account.user.id = 'bob'; return true; };
  board.check = () => { if (board.account.user.id !== 'alice') throw Error('已切换账号'); };
  await assert.rejects(call('add', { ...input, version: note.body }), /已切换账号/);
  assert.deepEqual(history, []);
});

test('贴纸已经被手动拖入涂鸦板时，重试不会再放一张', async () => {
  const { call, page, note, history } = desk();
  const input = { art: 'daisy', key: 'garden' };
  await call('add', input);
  const { version, ...sticker } = page.stickers.pop();
  note.body = JSON.stringify({ ...initial, shapes: [...initial.shapes, sticker] });
  await assert.rejects(call('add', input), /移到别处/);
  assert.deepEqual(history, ['place']);
});
