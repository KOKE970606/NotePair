const test = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { mkdir, mkdtemp, rm } = require('node:fs/promises');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { createNotesDesktop } = require('./notes-local.cjs');
const { startSolo } = require('./public-edition.cjs');
const { createPen, openPen } = require('./pen.cjs');
const { fittedSketchHeight } = require('./pen-sketch.cjs');
const { SKETCH_COLOR, COLORS } = require('./note-kinds.cjs');

const sheet = extra => JSON.stringify({ kind: 'sketch', v: 1, title: '周末', shapes: [], edges: [], strokes: [], ...extra });
const town = { paperWidth: () => 780, paperViewport: () => null, footprint: p => p, canEditPaper: () => true };
const available = () => true;
const run = promisify(execFile);

test('外框只量内容，保留笔迹、弯线、模板留白和两万上限', () => {
  const fit = extra => fittedSketchHeight(sheet({ canvasHeight: 20000, ...extra }));
  assert.equal(fit({}), 280);
  assert.equal(fit({ shapes: [{ y: 1500, h: 80, tplRole: 'head' }] }), 1668);
  assert.equal(fit({ edges: [{ fromPos: { y: 1700 }, toPos: { y: 1100 }, bendY: 200 }] }), 1864);
  assert.equal(fit({ strokes: [{ points: [[0, 1742.1], [0, 1300]] }] }), 1807);
  assert.equal(fit({ shapes: [{ y: 19940, h: 58 }] }), 20000);
});

test('排版先量每张板，旧版本、无空间和非涂鸦板参数错误都不移动，回执核对高度', async () => {
  const date = '2026-12-22';
  const rows = ['a', 'b', 'c'].map((noteId, i) => ({
    noteId, status: 'saved', formatVersion: 1,
    placement: { color: i === 2 ? COLORS[0] : SKETCH_COLOR, x: 20, y: 440 * i, width: 500, height: 400 },
    body: i === 2 ? '纸条' : sheet({ shapes: [{ id: 'x', y: 2200, h: 48 }], canvasHeight: 9000 }),
  }));
  const getNote = id => rows.find(n => n.noteId === id);
  let discardHeight = false;
  const pen = createPen({ notes: {
    snapshot: () => ({ user: { id: 'a' }, today: date, viewDate: date }),
    penDay: () => ({ date, notes: rows, assets: [] }),
    getNote,
    place(id, patch) {
      const { x, y } = patch;
      Object.assign(getNote(id).placement, discardHeight ? { x, y } : patch);
    },
    flush: () => ({ unsaved: [] }),
  }, town, available });
  const arrange = items => pen({ command: 'board arrange', data: JSON.stringify({ items }) });
  const ids = async () => (await pen({ command: 'note list' })).notes.map(({ id, version }) => ({ id, version }));
  const [a, b, c] = await ids();
  const before = structuredClone(rows);
  const narrow = createPen({ notes: {
    snapshot: () => ({ user: { id: 'a' }, today: date, viewDate: date }),
    penDay: () => ({ date, notes: rows, assets: [] }), getNote,
  }, town: { ...town, paperWidth: () => 460 }, available });
  await assert.rejects(narrow({ command: 'sketch update', ...a, fitHeight: true }), /调宽画板/);
  await assert.rejects(arrange([{ ...a, fitHeight: true }, { ...b, version: 'old' }]), /重新核对/);
  await assert.rejects(arrange([a, { ...c, fitHeight: true }]), /fitHeight/);
  await assert.rejects(arrange([a, { ...b, fitHeight: 'true' }]), /fitHeight/);
  assert.deepEqual(rows, before);
  const first = await arrange([{ ...a, fitHeight: true }, { ...b, fitHeight: false }, c]);
  const [one, two, three] = first.items;
  assert.equal(one.height, 2312);
  assert.ok(two.y >= one.y + one.height);
  assert.equal(rows[1].placement.height, 400);
  assert.ok(three.y >= two.y + 400);
  assert.deepEqual(rows.map(n => n.body), before.map(n => n.body));
  rows[0].body = sheet({ shapes: [{ y: 19980, h: 20 }] });
  const [next, second, last] = await ids();
  const saved = structuredClone(rows);
  await assert.rejects(arrange([{ ...next, fitHeight: true }, second, last]), /空间/);
  assert.deepEqual(rows, saved);
  discardHeight = true;
  await assert.rejects(arrange([next, { ...second, fitHeight: true }, last]), /未能确认/);
});

test('真实单机临时库和 CLI：默认独立滚动，单板主动适配并避让，不改原文，重连后保留高度', async t => {
  const root = await mkdtemp(join(tmpdir(), 'doubear-fit-'));
  // 和桌面入口一样先建好会话目录，避免依赖后台缓存写入的时机。
  const profile = join(root, 'profile');
  await mkdir(profile);
  const host = await startSolo({ runtime: process.execPath, base: join(__dirname, '..'), root });
  const client = () => createNotesDesktop({ root: profile, serverUrl: host.url, fetchImpl: host.fetch });
  let notes = client(), pipe;
  t.after(async () => {
    pipe?.close();
    await notes.shutdown();
    await host.stop();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  assert.ok(await notes.start());
  pipe = await openPen(profile, { notes, town, available });
  const cli = async (...args) => JSON.parse((await run(process.execPath,
    [join(__dirname, 'cli/doubear.cjs'), '--profile', profile, ...args], { cwd: root, windowsHide: true })).stdout);
  const created = await cli('sketch', 'create', '--height', '9000', '--width', '600', '--x', '10', '--y', '0',
    '--json', JSON.stringify({ shapes: [{ id: 'one', text: '下雨', x: 80, y: 2400 }] }));
  assert.ok(created.height <= 940);
  const id = created.id;
  const other = await cli('note', 'create', '--text', '纸条', '--x', '10', '--y', '1100');
  const update = (version, ...args) => cli('sketch', 'update', '--id', id, '--version', version, ...args);
  const read = async () => (await cli('sketch', 'read', '--id', id)).sketch;
  const old = await read();
  const body = notes.getNote(id).body;
  await assert.rejects(update(old.version, '--height', '3000', '--fit-height'), /--fit-height/);
  await assert.rejects(cli('sketch', 'create', '--fit-height'), /--fit-height/);
  const fitted = await update(old.version, '--fit-height');
  assert.equal(fitted.height, Math.ceil(old.shapes[0].y + old.shapes[0].h) + 64);
  assert.ok(fitted.y >= other.y + other.height);
  assert.equal(fitted.canvasHeight, 9000);
  assert.equal(notes.getNote(id).body, body);
  await assert.rejects(update(old.version, '--fit-height'), /version/);
  const titled = await update(fitted.version, '--title', '周六');
  assert.equal(titled.height, fitted.height);
  const changed = await update(titled.version, '--json', JSON.stringify({ title: '周日' }));
  assert.equal(changed.height, fitted.height);
  assert.ok(await notes._internals.settle());
  pipe.close();
  await notes.shutdown();
  notes = client();
  assert.ok(await notes.start());
  pipe = await openPen(profile, { notes, town, available });
  const restored = await read();
  assert.equal(restored.height, fitted.height);
  assert.equal(restored.canvasHeight, 9000);
  assert.deepEqual(restored.shapes, old.shapes);

  // 适配是一次性的。新内容写到更远处时先保留原外框，直到再次指定。
  const patched = await cli('sketch', 'patch', '--id', id, '--version', restored.version,
    '--json', JSON.stringify({ updateShapes: [{ id: 'one', y: 5200 }] }));
  assert.equal(patched.height, restored.height);
  const raw = notes.getNote(id).body;
  const plan = { items: [{ id, version: patched.version, fitHeight: true }, { id: other.id, version: other.version }] };
  const [board, note] = (await cli('board', 'arrange', '--json', JSON.stringify(plan))).items;
  assert.equal(board.height, fittedSketchHeight(raw));
  assert.ok(note.y >= board.y + board.height);
  assert.equal(notes.getNote(id).body, raw);
  assert.ok(await notes._internals.settle());
  const result = await read();
  assert.equal(result.height, board.height);
  assert.equal(result.canvasHeight, 9000);
  assert.equal(result.version, board.version);
});
