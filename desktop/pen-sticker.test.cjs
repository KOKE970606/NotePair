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

function desk(interfaceLanguage) {
  const account = { user: { id: 'alice', name: '甲' }, today: date, paperExtras: true, stickerSheets: true };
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
  const run = createStickerCommands({ notes, town, version: n => n.body, interfaceLanguage });
  const call = (action, args = {}) => run({ command: 'sticker ' + action, ...args }, { ...board, page: structuredClone(page) });
  return { board, town, page, note, call, history, notes };
}

test('贴纸库拒绝无效图片，预览过期、账号切换或板仍在编辑时不发送删除', async t => {
  const { call, town, board, notes } = desk();
  await assert.rejects(call('import', { name: '坏图', data: 'YWJj' }), /只支持/);
  await assert.rejects(call('import', { name: '   ', data: 'YWJj' }), /名称/);
  let now = Date.now(), prompts = 0;
  t.mock.method(Date, 'now', () => now);
  notes.deleteStickerArt = async (id, plan) => {
    assert.equal(id, art);
    assert.equal(plan, undefined);
    return { art, name: '花', dates: [date], boardCount: 0, sketchCount: 1, sketches: [{ id: sketch, day: date }] };
  };
  town.confirmStickerDelete = async () => { prompts++; return true; };
  const preview = () => call('delete', { art });
  const apply = p => call('delete', { art, version: p.version });
  const old = await preview();
  now += 120000;
  await assert.rejects(apply(old), /重新/);
  const switched = await preview();
  board.account.user.id = 'bob';
  await assert.rejects(apply(switched), /重新/);
  assert.equal(prompts, 0);
  board.account.user.id = 'alice';
  town.canEditPaper = async () => false;
  await assert.rejects(apply(await preview()), /正在编辑/);
  assert.equal(prompts, 1);
});

test('贴纸清单和小镇面板四页逐项一致，双语名称与个人图库均可用', async () => {
  const vm = require('node:vm');
  const { create } = require('../assets/looseleaf/language.js');
  const { call, page, board } = desk(() => ui.locale);

  // 用真实 language.js + doodle-words.js + town-stickers.js 渲染面板按钮并提取实际显示清单
  function fakeEl(tag = 'div') {
    const children = [];
    const attrs = {};
    const dataset = {};
    const el = {
      tagName: tag.toUpperCase(),
      hidden: false,
      disabled: false,
      title: '',
      alt: '',
      textContent: '',
      style: { setProperty() {}, backgroundColor: '' },
      className: '',
      dataset,
      children,
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      setAttribute(k, v) {
        attrs[k] = String(v);
        if (k === 'title') el.title = String(v);
        if (k.startsWith('data-')) dataset[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = String(v);
      },
      getAttribute: k => (Object.hasOwn(attrs, k) ? attrs[k] : null),
      append(...els) { for (const c of els) if (c && typeof c === 'object') { c.parentNode = el; children.push(c); } },
      replaceChildren(...els) { children.length = 0; el.append(...els); },
      addEventListener() {},
      remove() {},
      set innerHTML(html) {
        children.length = 0;
        const pageBtns = [...String(html).matchAll(/data-page="(\w+)"/g)].map(([, p]) => {
          const b = fakeEl('button'); b.dataset.page = p; return b;
        });
        const gridEls = [...String(html).matchAll(/data-grid="(\w+)"/g)].map(([, g]) => {
          const d = fakeEl('div'); d.dataset.grid = g; return d;
        });
        const weightBtns = [...String(html).matchAll(/data-weight="(\d+)"/g)].map(([, w]) => {
          const b = fakeEl('button'); b.dataset.weight = w; return b;
        });
        el._refs = {
          '[data-page]': pageBtns,
          '[data-grid]': gridEls,
          ...Object.fromEntries(gridEls.map(d => ['[data-grid=' + d.dataset.grid + ']', d])),
          '.sticker-more': fakeEl('button'),
          '#stickerMenu': fakeEl('div'),
          '.sticker-tear span': fakeEl('span'),
          '.sticker-add': fakeEl('button'),
          '.sticker-outline-label': fakeEl('span'),
          '[data-weight]': weightBtns,
          '.sticker-colors': fakeEl('div'),
          '.sticker-colors-label': fakeEl('span'),
          '.sticker-tear': fakeEl('button'),
          'input': fakeEl('input'),
        };
      },
      querySelector(sel) { return el._refs?.[sel] || null; },
      querySelectorAll(sel) {
        if (el._refs?.[sel] && Array.isArray(el._refs[sel])) return el._refs[sel];
        if (sel === '[data-grid]:not([data-grid=mine]) [data-art]') {
          return el._refs['[data-grid]'].filter(g => g.dataset.grid !== 'mine').flatMap(g => g.children);
        }
        if (sel === '[data-rim]') return el._refs['.sticker-colors'].children;
        return [];
      },
      getBoundingClientRect: () => ({ left: 0, right: 40, top: 0, bottom: 40 }),
    };
    return el;
  }
  const ui = create('zh-CN');
  const { library } = await call('list');
  const ctx = {
    NotePair: ui,
    DoodleTemplates: require('./doodle-templates.js'),
    document: {
      body: fakeEl('body'),
      createElement: t => fakeEl(t),
      createElementNS: (_ns, t) => fakeEl(t),
      getElementById: id => (id === 'kitSticker' ? fakeEl('button') : null),
      addEventListener() {},
      querySelector: () => null,
      querySelectorAll: () => [],
    },
    window: { addEventListener() {} },
    addEventListener() {},
    Image: class { constructor() { return fakeEl('img'); } },
    matchMedia: () => ({ matches: true }),
    IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
    HTMLImageElement: class {},
    api: { sticker: async () => ({ ok: false }), onSketchSticker() {} },
    viewport: fakeEl('div'),
    board: fakeEl('div'),
    state: { editable: true, accountName: '甲', viewDate: date, paperExtras: true, stickerSheets: true, stickerLibrary: page.stickerLibrary },
    sketchEditors: new Map(),
    floatId: null,
    isHistory: () => false,
    select() {},
    announce() {},
    stageImages: (_k, fn) => fn(),
    readFileBase64: async () => '',
    boardWidth: () => 800,
    innerWidth: 1280, innerHeight: 800,
    crypto: globalThis.crypto,
    Uint8Array, Blob, URL, atob,
  };
  ctx.window = ctx;
  vm.runInNewContext(readFileSync(path.join(__dirname, 'sticker-sheets.js'), 'utf8'), ctx);
  vm.runInNewContext(readFileSync(path.join(__dirname, 'doodle-words.js'), 'utf8'), ctx);
  const stickers = vm.runInNewContext(readFileSync(path.join(__dirname, 'town-stickers.js'), 'utf8') + '\ntownStickers', ctx);
  stickers.open(fakeEl('button'), () => ({ art, weight: 3, rim: '#ffffff' }), () => assert.fail('翻译不得修改贴纸'));
  const refs = ctx.document.body.children.at(-1)._refs;
  const groups = ['daily', 'you', 'dou', 'ai'].map(id => refs['[data-grid=' + id + ']']);
  const panel = () => groups.flatMap(g => g.children).map(btn => ({ art: btn.dataset.art, name: btn.getAttribute('aria-label') }));
  const panelZh = panel();
  const mine = () => refs['[data-grid=mine]'].children.map(btn => ({ art: btn.dataset.art, name: btn.title }));
  assert.deepEqual(groups.map(g => g.children.length), [45, 24, 25, 25]);
  assert.ok(panelZh.every(row => row.name && !row.name.startsWith('stickers.')));
  assert.deepEqual(mine(), page.stickerLibrary);
  assert.deepEqual(library, [...panelZh, ...mine()]);

  // 英文界面：顺序和编号不变，英文名非空，用户图库原名保留
  ui.set('en');
  const panelEn = panel();
  assert.deepEqual(panelEn.map(r => r.art), panelZh.map(r => r.art));
  assert.deepEqual((await call('list')).library, [...panelEn, ...mine()]);
  assert.ok(panelEn.every(r => r.name && !/[\u4e00-\u9fff]/.test(r.name)));
  assert.ok(panelEn.every(row => !row.name.startsWith('stickers.')));
  assert.deepEqual(mine(), [{ art, name: '花' }]);

  for (const row of library) {
    const { sticker } = await call('add', { art: row.art });
    assert.equal(sticker.art, row.art);
    assert.ok(sticker.x >= 640 || sticker.y >= 420);
  }
  assert.equal((await call('list')).stickers.length, library.length);
  assert.deepEqual(page.assets, []);

  // 连接只声明 paperExtras 的主机时，旧面板与 CLI 仍按同一顺序列出 21 枚内置和 18 枚箭头。
  delete board.account.stickerSheets;
  delete ctx.state.stickerSheets;
  stickers.sync(ctx.state);
  assert.deepEqual(panel(), []);
  const old = ['builtin', 'arrows'].map(id => refs['[data-grid=' + id + ']'].children);
  assert.deepEqual(old.map(rows => rows.length), [21, 18]);
  assert.deepEqual((await call('list')).library, [
    ...old.flat().map(btn => ({ art: btn.dataset.art, name: btn.getAttribute('aria-label') })),
    ...page.stickerLibrary,
  ]);
  assert.deepEqual(old[1].slice(-8).map(btn => btn.getAttribute('aria-label')), [
    'Left arrow', 'Up arrow', 'Right arrow', 'Down arrow', 'Up-left arrow', 'Up-right arrow', 'Down-left arrow', 'Down-right arrow',
  ]);
});

test('新图案尺寸与所有内置原图一致，CLI 可在板内外按长边缩放、重试；旧主机不提供新增图案', async () => {
  const { stickerChoices, newStickerArt, stickerSize } = require('./doodle-templates.js');
  const { call, board, note } = desk();
  for (const art of [...stickerChoices(true, false), ...stickerChoices(true, true)].filter(newStickerArt)) {
    const path = art === 'you-write' ? 'board-bear-writing.png' : 'stickers/' + art + '.png';
    const png = readFileSync(require.resolve('../assets/looseleaf/' + path));
    const w = png.readUInt32BE(16), h = png.readUInt32BE(20);
    assert.deepEqual(stickerSize(art, Math.max(w, h)), { w, h });
  }
  for (const where of [{}, { sketch, version: note.body }]) {
    const input = { ...where, key: 'logo-' + (where.sketch || 'day'), art: 'notepair', size: 282 };
    const { id, version, sticker } = await call('add', input);
    assert.deepEqual([sticker.w, sticker.h], [282, 86]);
    assert.equal((await call('add', input)).changed, false);
    const { sticker: small } = await call('update', { ...where, id, version, size: 184 });
    assert.deepEqual([small.w, small.h], [184, 56]);
  }
  // 已有复制签但未声明支持新版贴纸的主机，只提供原来 39 枚。
  delete board.account.stickerSheets;
  assert.deepEqual((await call('list')).library.map(s => s.art), [...stickerChoices(true, false), art]);
  assert.equal((await call('add', { art: 'notepair' })).changed, true);
  await assert.rejects(call('add', { art: 'np-ai-01' }), /sticker list/);
  await assert.rejects(call('add', { art: 'np-daily-45', sketch, version: note.body }), /sticker list/);
  board.account.paperExtras = false;
  const { library } = await call('list');
  assert.equal(library.length, 15 + 1);
  assert.ok(!library.some(row => newStickerArt(row.art)));
  await assert.rejects(call('add', { art: 'notepair' }), /sticker list/);
  assert.equal((await call('add', { art: 'arrow-right' })).changed, true);
});

test('新版 CLI 新增、移动板内贴纸并保留原有脚本使用的箭头，不能新增绝版图案', async () => {
  const { call, note } = desk();
  const { id, version } = await call('add', { sketch, version: note.body, art: 'np-you-24' });
  const moved = await call('update', { sketch, version, id, x: 18, y: 42, size: 120 });
  assert.equal(moved.sticker.art, 'np-you-24');
  assert.equal(Math.max(moved.sticker.w, moved.sticker.h), 120);
  assert.equal((await call('add', { art: 'arrow-down' })).changed, true);
  for (const bad of ['bear-pencil', 'np-you-25', 'np-daily-2']) await assert.rejects(call('add', { art: bad }), /sticker list/);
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
