const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const { create, reflow, height, favorite, lines } = require('./doodle-templates.js');

test('长板保留可见区、预留纸长和实际图层的最大高度，收藏不会缩放坐标', () => {
  const { canvasHeight, canvasBottom, canvasMaxHeight } = require('./doodle-templates.js');
  const sheet = { kind: 'sketch', v: 1, title: '分镜', shapes: [], edges: [], strokes: [] };
  assert.equal(canvasHeight(sheet, 680), 680);
  sheet.canvasHeight = 13000;
  assert.equal(canvasHeight(sheet, 680), 13000);
  sheet.shapes.push({ id: 'box', kind: 'rect', x: 72, y: 13420, w: 240, h: 110 });
  assert.equal(canvasHeight(sheet, 480), 13594);
  sheet.edges.push({ id: 'e', fromId: 'box', toPos: { x: 150, y: 13800 }, bendY: 100 });
  assert.equal(canvasBottom(sheet), 13850);
  sheet.strokes.push({ id: 'stroke', preset: 'pen-fine', points: [[34, 14000.5, 0.5]] });
  assert.equal(canvasHeight(JSON.stringify(sheet), 480), 14065);
  sheet.canvasHeight = 18000;
  const copy = JSON.parse(create(favorite(sheet, 640, 480), 640));
  assert.deepEqual(copy, sheet);
  sheet.canvasHeight = 30000;
  assert.equal(canvasHeight(sheet, 480), canvasMaxHeight);
  assert.equal(canvasMaxHeight, 20000);
});

test('有熊仅用于新模板插画，旧贴纸与收藏保留原外观，复用和改图不串图', () => {
  const { makeCard } = require('./doodle-cards.js');
  const { copyStickerId, validSticker } = require('./doodle-templates.js');
  const js = readFileSync(require.resolve('./town-stickers.js'), 'utf8');
  const load = runInNewContext('(' + js.match(/function load\(el, art,[\s\S]+?\n  \}/)[0] + ')', {
    HTMLImageElement: class {}, arrows: new Map(), librarySet: new Set(['bear-pencil', 'bear-sitting', 'sun-1']),
  });
  const url = s => {
    const el = { setAttribute(key, value) { this[key] = value; } };
    load(el, s.art, s.id);
    return el.href;
  };
  for (const kind of ['week', 'quadrant']) {
    const { body, width, height } = makeCard({ kind, day: '2026-12-21' });
    const findBear = sheet => sheet.shapes.find(s => s.art?.startsWith('bear-'));
    const bear = findBear(JSON.parse(body));
    assert.ok(validSticker(bear, []));
    assert.equal(url(bear), '../assets/looseleaf/board-bear-writing.png');
    const dup = findBear(JSON.parse(create(favorite(body, width, height), width)));
    assert.notEqual(dup.id, bear.id);
    assert.equal(url(dup), url(bear));
    assert.equal(url({ ...bear, id: copyStickerId(bear) }), url(bear));
    const old = { ...bear, id: crypto.randomUUID() };
    assert.equal(url(old), '../assets/looseleaf/doodle/' + bear.art + '.png');
    assert.equal(url({ ...old, id: copyStickerId(old) }), url(old));
    assert.equal(url({ ...bear, art: 'sun-1' }), '../assets/looseleaf/doodle/sun-1.png');
  }
});
const { applySketchPatch, buildSketch, validSticker, edgeAnchorOnShape, parseSketch, summarizeSketch } = require('./pen-sketch.cjs');

const widths = [460, 640, 820, 1080];
const day = '2026-06-20';

test('同板改图与排版保留原星，新建、收藏和套用副本都不带出原星', () => {
  const starNote = 'starboard01';
  const original = JSON.stringify({ ...JSON.parse(create({ kind: 'week', day }, 640)), starNote });
  const updated = buildSketch({ title: '新的标题', starNote: 'otherkey' }, { previous: original });
  const patched = applySketchPatch(updated.body, { title: '又改一次', starNote: false });
  for (const body of [original, updated.body, patched.body, reflow(patched.body, 720)]) {
    assert.equal(parseSketch(body).starNote, starNote);
  }
  const saved = favorite(patched.body, 640, 720);
  assert.equal(JSON.parse(saved.body).starNote, undefined);
  assert.equal(JSON.parse(create({ ...saved, body: original }, 640)).starNote, undefined);
  assert.equal(buildSketch({ starNote }).sheet.starNote, undefined);
  assert.equal(parseSketch('{"starNote":true}').starNote, undefined);
});

test('空板与模板使用同一可见范围，原尺寸不重排，小窗口纸和内容都留在一屏内', () => {
  const { paperSize, fitPaper } = require('./doodle-templates.js');
  const { catalog, makeCard } = require('./doodle-cards.js');
  for (const { kind } of catalog) {
    const card = makeCard({ kind, day });
    assert.equal(fitPaper(card, 1072, 762), card);
    for (const [room, visible] of [[1072, 642], [620, 342], [560, 712]]) {
      const out = fitPaper(card, room, visible);
      assert.deepEqual({ width: out.width, height: out.height }, paperSize(672, 716, room, visible));
      assert.ok(out.width <= room && out.height <= visible - 40);
      const sheet = JSON.parse(out.body);
      assert.ok(sheet.shapes.every(s => s.x >= 0 && s.y >= 0 && s.x + s.w <= out.width && s.y + s.h <= out.height), kind);
      assert.ok(favorite(out.body, out.width, out.height), kind);
    }
  }
});

test('熊 CLI 与模板册共用九套版式，窄板保留可编辑的标题、说明、贴纸和完整关系', () => {
  const { catalog, makeCard } = require('./doodle-cards.js');
  const { fitPaper } = require('./doodle-templates.js');
  for (const { kind } of catalog) {
    const subtitle = kind === 'week' ? 'range' : 'intro';
    const edits = { main: '周末计划', [subtitle]: '约小满去花市' };
    const card = makeCard({ kind, day, edits });
    for (const room of [460, 620, 1072]) {
      const built = buildSketch({ edits }, { template: kind, day, room, visibleHeight: 720 });
      const expected = JSON.parse(fitPaper(card, room, 720).body);
      const { shapes, edges } = built.sheet;
      const geometry = s => [s.kind, s.text, s.x, s.y, s.w, s.h];
      assert.deepEqual(shapes.map(geometry), expected.shapes.map(geometry), kind);
      assert.equal(shapes.find(s => s.id === 'main').text, edits.main);
      assert.equal(shapes.find(s => s.id === subtitle).text, edits[subtitle]);
      assert.equal(new Set(shapes.map(s => s.id)).size, shapes.length);
      assert.ok(shapes.some(s => s.kind === 'sticker' && validSticker(s, [])));
      assert.equal(edges.length, expected.edges.length);
      assert.equal(edges.length > 0, kind === 'map' || kind === 'flow');
      for (const e of edges) {
        assert.ok(shapes.some(s => s.id === e.fromId) && shapes.some(s => s.id === e.toId));
      }
    }
  }
});

test('普通框单行 Tab 分栏，右栏可留空，旧组和多行文字保留原来的排版', () => {
  const { columns, splitAtCaret } = require('./doodle-templates.js');
  const s = { kind: 'rect', text: '任务\t小满' };
  assert.deepEqual(columns(s), ['任务', '小满']);
  for (const props of [{ kind: 'ellipse' }, { accent: 'decision' }, { tplRole: 'entry' },
    { text: '多\t个\t值' }, { text: '上\t下\n两行' }, { text: '两处　空格' }]) {
    assert.equal(columns({ ...s, ...props }), null);
  }
  let handled = 0;
  const tab = { key: 'Tab', preventDefault() { handled++; }, stopPropagation() {} };
  const field = {
    value: '车票', selectionStart: 2, selectionEnd: 2,
    setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; },
    setRangeText(text, a, b) {
      this.value = this.value.slice(0, a) + text + this.value.slice(b);
      this.setSelectionRange(a + text.length, a + text.length);
    },
  };
  for (const props of [{ shiftKey: true }, { isComposing: true }, { keyCode: 229 }, { ctrlKey: true }])
    splitAtCaret({ ...tab, ...props }, field, s);
  assert.equal(handled, 0);
  splitAtCaret(tab, field, s);
  assert.deepEqual(columns(s, field.value), ['车票', '']);
  field.setSelectionRange(0, 0);
  splitAtCaret(tab, field, s);
  assert.equal(field.selectionStart, 3);
  splitAtCaret(tab, field, s);
  assert.equal(handled, 2);
});

test('模板账本与收藏保留分栏、高亮开关，九套模板的色彩都能从文具里取到', () => {
  const { palette, frameInk, columns, highlighted } = require('./doodle-templates.js');
  const { catalog, makeCard } = require('./doodle-cards.js');
  for (const { kind } of catalog) {
    const sheet = JSON.parse(makeCard({ kind, day }).body);
    for (const s of sheet.shapes.filter(s => s.kind !== 'sticker')) {
      assert.ok(palette.text.includes(s.textColor));
      assert.ok(palette.fill.includes(s.fill));
      if (s.kind !== 'text') assert.equal(s.stroke, frameInk(s.kind, s.fill));
    }
    for (const part of [...sheet.edges, ...sheet.strokes]) assert.ok(palette.ink.includes(part.color));
  }
  const { body, width, height: h } = makeCard({ kind: 'ledger', edits: { entry0: '压花书签\t8 元' } });
  const sheet = JSON.parse(body);
  const heading = sheet.shapes.find(s => s.id === 'main');
  assert.equal(highlighted(heading), true);
  heading.highlight = false;
  const copy = JSON.parse(create(favorite(sheet, width, h), width));
  assert.equal(highlighted(copy.shapes.find(s => s.id === 'main')), false);
  assert.equal(highlighted(copy.shapes.find(s => s.id === 'balance')), true);
  assert.deepEqual(columns(copy.shapes.find(s => s.id === 'entry0')), ['压花书签', '8 元']);
  heading.highlight = 'false';
  assert.ok(!favorite(sheet, width, h));
  for (const edits of [{ main: '甲\t乙' }, { entry0: '甲\t乙\t丙' }])
    assert.throws(() => makeCard({ kind: 'ledger', edits }), /简短/);
});

const pick = (sheet, role) => sheet.shapes.filter(s => s.tplRole === role);
const overlaps = (a, b) => a.x + a.w > b.x && b.x + b.w > a.x && a.y + a.h > b.y && b.y + b.h > a.y;

function check(sheet, width) {
  assert.equal(sheet.kind, 'sketch');
  assert.equal(sheet.v, 1);
  assert.equal(pick(sheet, 'heading')[0].accent, 'heading');
  assert.ok(validSticker(sheet.shapes.find(s => s.kind === 'sticker'), []));
  const bottom = height(sheet);
  const ids = new Set();
  for (const s of sheet.shapes) {
    assert.ok(!ids.has(s.id));
    ids.add(s.id);
    assert.ok(s.x >= 28 && s.x + s.w <= width - 28);
    assert.ok(s.y >= 48 && s.y + s.h <= bottom - 64);
    assert.ok(s.w > 0 && s.h > 0);
    assert.ok(!sheet.shapes.some(t => s !== t && overlaps(s, t)), s.text);
    if (s.text) assert.ok(s.h >= lines(s).length * Math.round(s.fontSize * (s.kind === 'text' ? 1.38 : 1.34)));
  }
  assert.deepEqual(reflow(sheet, width), sheet);
  assert.equal(height(JSON.stringify(sheet)), bottom);
}

function write(sheet, group, text, width) {
  const add = pick(sheet, 'add').find(s => s.tplGroup === group);
  assert.ok(add);
  add.tplRole = 'entry';
  add.text = text;
  return reflow(sheet, width);
}

test('浏览器和 Node 展开同样的可编辑板，日常版式、分区和四象限都不自动连线', () => {
  const window = {};
  runInNewContext(readFileSync(require.resolve('./doodle-templates.js'), 'utf8'), { window, crypto: globalThis.crypto });
  for (const kind of ['week', 'schedule', 'list', 'ledger', 'journal', 'cards', 'quadrant', 'grid']) {
    for (const w of widths) {
      const body = create({ kind, day }, w);
      const sheet = JSON.parse(body);
      check(sheet, w);
      assert.deepEqual(sheet.edges, []);
      assert.deepEqual(sheet.strokes, []);
      assert.ok(pick(sheet, 'label').length >= 2);
      assert.deepEqual(pick(sheet, 'label').map(s => s.tplGroup), pick(sheet, 'add').map(s => s.tplGroup));
      assert.ok(pick(sheet, 'add').every(s => s.kind === 'rect' && s.text === ''));
      assert.equal(pick(sheet, 'entry').length, 0);
      assert.equal(favorite(body).kind, 'favorite');
      assert.equal(window.DoodleTemplates.reflow(body, w), body);
      const rendered = JSON.parse(window.DoodleTemplates.create({ kind, day }, w));
      const view = s => s.shapes.map(({ id, seed, ...shape }) => shape);
      assert.deepEqual(view(rendered), view(sheet));
      assert.equal(window.DoodleTemplates.favorite(body).body, body);
    }
  }
});

test('周计划宽纸四列、窄纸两列，保留随手记，周日和跨年不算错起止日', () => {
  for (const w of widths) {
    const sheet = JSON.parse(create({ kind: 'week', day }, w));
    const labels = pick(sheet, 'label');
    assert.deepEqual(labels.map(s => s.text), ['周一', '周二', '周三', '周四', '周五', '周六', '周日', '随手记']);
    assert.equal(new Set(labels.map(s => s.x)).size, w > 640 ? 4 : 2);
    assert.equal(new Set(labels.map(s => s.y)).size, w > 640 ? 2 : 4);
    assert.equal(pick(sheet, 'hint')[0].text, '6 月 15 日 — 6 月 21 日');
  }
  const sunday = JSON.parse(create({ kind: 'week', day: '2027-01-03' }, 960));
  assert.equal(pick(sunday, 'hint')[0].text, '12 月 28 日 — 1 月 3 日');
});

test('不断添事让后排自动下移，换纸宽和删条目后收回空白，换行、表情和图形编号不丢', () => {
  const w = 960;
  let sheet = JSON.parse(create({ kind: 'week', day }, w));
  const first = pick(sheet, 'add')[0];
  const texts = Array.from({ length: 18 }, (_, i) => '第 ' + (i + 1) + ' 件事');
  texts[2] = '路过面包店，顺手带一袋新鲜奶酪🧑🏽‍🍳\n再去公园和朋友们吃早饭。';
  for (const text of texts) sheet = write(sheet, first.tplGroup, text, w);
  const filled = height(sheet);
  assert.ok(filled > 940);
  assert.equal(pick(sheet, 'entry')[0].id, first.id);
  assert.equal(pick(sheet, 'add').length, 8);
  const monday = pick(sheet, 'add').find(s => s.tplGroup === first.tplGroup);
  assert.ok(pick(sheet, 'label')[4].y > monday.y + monday.h);
  const narrow = reflow(sheet, 460);
  check(narrow, 460);
  assert.deepEqual(pick(narrow, 'entry').map(s => s.text), texts);
  const rows = lines(pick(narrow, 'entry')[2]);
  assert.equal(rows.join(''), texts[2].replace('\n', ''));
  assert.ok(rows.some(s => s.includes('🧑🏽‍🍳')));
  assert.deepEqual(reflow(narrow, w), sheet);
  const reduced = reflow({ ...sheet, shapes: sheet.shapes.filter(s => s.tplRole !== 'entry') }, w);
  assert.ok(height(reduced) < filled);
  check(reduced, w);
});

test('自选 2 到 9 格，长标题和分区名完整折行，用户另放的图片、笔迹、连线不随重排移动', () => {
  for (let n = 2; n <= 9; n++) {
    const labels = Array.from({ length: n }, (_, i) => '格'.repeat(i === 0 ? 24 : i + 1));
    const spec = { kind: 'grid', title: '题'.repeat(24), labels };
    for (const w of widths) {
      const sheet = JSON.parse(create(spec, w));
      check(sheet, w);
      assert.deepEqual(pick(sheet, 'label').map(s => s.text), labels);
    }
  }
  const sheet = JSON.parse(create({ kind: 'grid' }, 980));
  const image = { kind: 'image', id: 'img', x: 23, y: 1200, w: 240, h: 120, assetId: 'photo_123', seed: 4 };
  sheet.shapes.push(image);
  sheet.strokes.push({ points: [[80, 1250, .82]] });
  sheet.edges.push({ fromId: image.id, toId: pick(sheet, 'label')[0].id, label: '私有标注' });
  const shrunk = reflow(sheet, 460);
  assert.deepEqual(shrunk.shapes.at(-1), image);
  assert.deepEqual(shrunk.strokes, sheet.strokes);
  assert.deepEqual(shrunk.edges, sheet.edges);
  assert.ok(height(shrunk) > 1320);
});

test('收藏整张涂鸦板，保留条目、笔迹、贴纸及连线，排除照片和相连的线', () => {
  let sheet = JSON.parse(create({ kind: 'list', day }, 960));
  sheet.title = '野餐准备';
  pick(sheet, 'heading')[0].text = '野餐准备';
  pick(sheet, 'label')[0].text = '吃的';
  const bear = sheet.shapes.find(s => s.kind === 'sticker');
  bear.x += 156;
  bear.y += 32;
  sheet = write(sheet, 'list-1', '三明治', 960);
  assert.deepEqual(sheet.shapes.find(s => s.kind === 'sticker'), bear);
  sheet.shapes.push({ kind: 'text', id: 'memo', x: 360, y: 570, w: 150, h: 42, text: '随手写的字' },
    { kind: 'image', id: 'photo', assetId: 'photo_123', x: 60, y: 80, w: 130, h: 90 },
    { ...bear, id: 'mine', art: 'u-e45ffe58-ea18-42e6-aaa3-ecac5ae4eae6', x: 670, y: 250, rim: '#FFE176' });
  sheet.edges.push({ id: 'e1', fromId: 'mine', toId: bear.id, label: '手写标注', bendX: 3, bendY: -4 },
    { id: 'e2', fromId: 'memo', toId: 'photo', label: '照片日期' });
  sheet.strokes.push({ id: 'p', preset: 'pen-fine', color: '#3d3228', points: [[221, 312, .82], [241, 301, .67]] });
  const body = JSON.stringify(sheet);
  const spec = favorite(body, 960, 680);
  assert.equal(spec.kind, 'favorite');
  assert.equal(spec.title, '野餐准备');
  assert.equal(spec.width, 960);
  assert.equal(spec.height, 680);
  assert.doesNotMatch(spec.body, /photo_123|照片日期/);
  const copy = JSON.parse(create(spec, 460));
  const again = JSON.parse(create(spec, 1080));
  const stickers = copy.shapes.filter(s => s.kind === 'sticker');
  assert.equal(stickers.length, 2);
  assert.ok(stickers.every(s => !again.shapes.some(t => t.id === s.id) && !sheet.shapes.some(t => t.id === s.id)));
  assert.deepEqual(copy.shapes.map(({ id, ...rest }) => rest),
    sheet.shapes.filter(s => s.kind !== 'image').map(({ id, ...rest }) => rest));
  assert.deepEqual(copy.strokes, sheet.strokes);
  assert.deepEqual(copy.edges, [{ ...sheet.edges[0], fromId: stickers[1].id, toId: stickers[0].id }]);
  assert.equal(JSON.stringify(sheet), body);
});

test('任意手绘板可以收藏，纯照片、空白、畸形或越界的收藏不交给渲染器', () => {
  const sheet = { kind: 'sketch', v: 1, title: '日落', shapes: [], edges: [], strokes: [] };
  const pen = { id: 'p', preset: 'pen-crayon', color: '#e9b935', points: [[36.5, 83, .4], [62, 138, .9]] };
  const memo = { kind: 'text', id: 'caption', text: '手写', x: 64, y: 150, w: 180, h: 48 };
  const art = { ...sheet, strokes: [pen] };
  assert.deepEqual(JSON.parse(create(favorite(art), 460)), art);
  assert.deepEqual(JSON.parse(create(favorite({ ...sheet, shapes: [memo] }), 460)).shapes, [memo]);
  for (const bad of [sheet, { ...sheet, shapes: [{ kind: 'image', id: 'photo', assetId: 'photo_123' }] },
    { ...sheet, shapes: [memo, memo] }, { ...sheet, shapes: [{ ...memo, x: null }] },
    { ...sheet, shapes: [{ ...memo, text: {} }] }, { ...sheet, shapes: [{ ...memo, textColor: 'url(example)' }] },
    { ...sheet, shapes: [{ ...memo, text: '字'.repeat(190_000) }] }, { ...sheet, kind: 'other', strokes: [pen] },
    { ...sheet, edges: [{ id: 'e', fromId: 'gone', toPos: { x: 0, y: 0 } }] },
    { ...sheet, shapes: [{ ...memo, kind: 'sticker', art: 'file:///foo' }] },
    { ...sheet, strokes: [{ ...pen, points: [[2, 'x']] }] }, '坏掉的数据']) {
    assert.equal(favorite(bad), null);
    assert.throws(() => create({ kind: 'favorite', body: JSON.stringify(bad) }, 460), /收藏/);
  }
});

test('流程节点和连线可分别编辑，判断分两路再汇合，收藏保留每一步', () => {
  for (const w of widths) {
    const sheet = JSON.parse(create({ kind: 'flow' }, w));
    check(sheet, w);
    const nodes = pick(sheet, 'step');
    assert.equal(nodes[1].accent, 'decision');
    assert.deepEqual(sheet.edges.filter(e => e.fromId === nodes[1].id).map(e => e.label), ['是', '否']);
    assert.equal(sheet.edges.filter(e => e.toId === nodes[4].id).length, 2);
    for (const edge of sheet.edges) {
      const a = nodes.find(s => s.id === edge.fromId), b = nodes.find(s => s.id === edge.toId);
      const p = edgeAnchorOnShape(a, b.x + b.w / 2, b.y + b.h / 2);
      const q = edgeAnchorOnShape(b, a.x + a.w / 2, a.y + a.h / 2);
      for (let i = 0; i <= 50; i++) {
        const point = { x: p.x + (q.x - p.x) * i / 50, y: p.y + (q.y - p.y) * i / 50, w: 0, h: 0 };
        assert.ok(!nodes.some(s => s !== a && s !== b && overlaps(point, s)));
      }
    }
    nodes[2].text = '私有步骤'.repeat(12);
    check(reflow(sheet, w), w);
    assert.match(create(favorite(sheet), w), /私有步骤/);
  }
});

test('命令编辑和整图重排沿用分区与角色，旧板不自动变成模板', () => {
  const body = create({ kind: 'week', day }, 960);
  const sheet = JSON.parse(body);
  const first = pick(sheet, 'add')[0];
  const changed = applySketchPatch(body, { updateShapes: [{ id: first.id, text: '散步' }] });
  const updated = reflow(changed.sheet, 960);
  assert.equal(pick(updated, 'entry')[0].text, '散步');
  assert.equal(pick(updated, 'add').length, 8);
  const auto = buildSketch({}, { previous: JSON.stringify(updated), layout: 'auto' });
  assert.deepEqual(pick(auto.sheet, 'label').map(s => s.tplGroup), pick(sheet, 'label').map(s => s.tplGroup));
  assert.equal(pick(auto.sheet, 'entry')[0].tplGroup, first.tplGroup);
  const old = { kind: 'sketch', shapes: [{ kind: 'rect', id: '字', text: '两行\n字' }] };
  assert.deepEqual(lines(old.shapes[0]), ['两行', '字']);
  assert.equal(reflow(old, 460), old);
  assert.equal(parseSketch('').title, '涂鸦板');
  assert.equal(buildSketch({}).sheet.title, '涂鸦板');
  assert.equal(parseSketch(JSON.stringify({ title: '草图纸' })).title, '涂鸦板');
  assert.match(summarizeSketch(JSON.stringify({ title: '旧手账' })), /^涂鸦板「旧手账」/);
});

test('小熊模板双语与 Node/浏览器同源，修复周计划跨月日期错误并保护 sampleText/sampleLabel', () => {
  const { catalogFor, makeCard } = require('./doodle-cards.js');
  const { fitPaper, columns } = require('./doodle-templates.js');
  const wordsSrc = readFileSync(require.resolve('./doodle-words.js'), 'utf8');
  const templatesSrc = readFileSync(require.resolve('./doodle-templates.js'), 'utf8');
  const cardsSrc = readFileSync(require.resolve('./doodle-cards.js'), 'utf8');
  const sandbox = { window: {}, globalThis: null, crypto: globalThis.crypto, Intl };
  sandbox.globalThis = sandbox;
  runInNewContext(wordsSrc, sandbox);
  runInNewContext(templatesSrc, sandbox);
  runInNewContext(cardsSrc, sandbox);

  // 周计划跨月回归
  const ranges = [
    ['2026-01-01', '12月29日 — 1月4日', 'Dec 29 – Jan 4'],
    ['2024-03-01', '2月26日 — 3月3日', 'Feb 26 – Mar 3'],
    ['2026-12-21', '12月21日 — 12月27日', 'Dec 21 – Dec 27'],
  ];
  for (const [d, zhRange, enRange] of ranges) {
    const zh = JSON.parse(makeCard({ kind: 'week', day: d }).body);
    const en = JSON.parse(makeCard({ kind: 'week', day: d, locale: 'en' }).body);
    assert.equal(zh.shapes.find(s => s.id === 'range').text, zhRange);
    assert.equal(en.shapes.find(s => s.id === 'range').text, enRange);
  }
  for (const badDay of ['2026-02-30', '2026-13-01', 'not-a-date', '']) {
    assert.throws(() => makeCard({ kind: 'week', day: badDay, locale: 'en' }), /日期/);
  }
  for (const badLocale of ['fr', '', null, 'zh']) {
    assert.throws(() => makeCard({ kind: 'week', day, locale: badLocale }), /语言/);
    assert.throws(() => catalogFor(badLocale), /语言/);
  }

  // 九套模板 × 1-4 布局，中英文 Node/浏览器一致 + 标题 <= 24 字符 + fitPaper 稳定
  const stripStickers = sheet => {
    let idx = 0;
    return {
      ...sheet,
      shapes: sheet.shapes.map(s => (s.kind === 'sticker' ? { ...s, id: 'stk-' + idx++ } : s)),
    };
  };
  for (const locale of ['zh-CN', 'en']) {
    const list = catalogFor(locale);
    assert.equal(list.length, 9);
    for (const entry of list) {
      assert.ok([...entry.title].length <= 24, locale + ' ' + entry.kind + ' title > 24');
      for (const n of [undefined, 1, 2, 3, 4]) {
        const nodePaper = makeCard({ kind: entry.kind, n, day, locale });
        const browserPaper = sandbox.window.DoodleCards.makeCard({ kind: entry.kind, n, day, locale });
        assert.deepEqual(stripStickers(JSON.parse(browserPaper.body)), stripStickers(JSON.parse(nodePaper.body)));
        const parsed = JSON.parse(nodePaper.body);
        const main = parsed.shapes.find(s => s.id === 'main');
        assert.equal(parsed.title, main.sampleText);
        assert.ok(parsed.shapes.filter(s => s.text).every(s => s.text === s.sampleText));
        assert.ok(parsed.edges.filter(e => e.label).every(e => e.label === e.sampleLabel));
        assert.match(summarizeSketch(nodePaper.body), new RegExp('^涂鸦板「' + main.sampleText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '」'));
        const fitted = fitPaper(nodePaper, 460, 720);
        assert.ok(fitted.width <= 460);
      }
    }
  }

  // 英文改写、sampleText/sampleLabel 判等、账本 Tab 分栏、显式空串、改回原词
  const enWeekEdited = makeCard({ kind: 'week', n: 3, day: '2026-12-21', locale: 'en', edits: { job0a: '去看牙', memo: '' } });
  const weekSheet = JSON.parse(enWeekEdited.body);
  assert.equal(weekSheet.shapes.find(s => s.id === 'job0a').text, '去看牙');
  assert.equal(weekSheet.shapes.find(s => s.id === 'job0a').sampleText, 'Book spot');
  assert.equal(weekSheet.shapes.find(s => s.id === 'memo').text, '');
  assert.equal(weekSheet.shapes.find(s => s.id === 'memo').sampleText, 'Bring QR code!');
  assert.deepEqual(
    weekSheet.shapes.filter(s => s.sampleText !== undefined && s.text !== s.sampleText).map(s => s.id),
    ['job0a', 'memo'],
  );

  // 英文账本两列与算术
  const enLedger = JSON.parse(makeCard({ kind: 'ledger', locale: 'en' }).body);
  assert.deepEqual(columns(enLedger.shapes.find(s => s.id === 'entry0')), ['Daisy cards', '$60']);
  assert.equal(enLedger.shapes.find(s => s.id === 'balance').text, 'Left $90');
  const income = [0, 1, 2, 3].reduce((acc, i) => acc + Number(columns(enLedger.shapes.find(s => s.id === 'entry' + i))[1].slice(1)), 0);
  const expense = [4, 5, 6, 7].reduce((acc, i) => acc + Number(columns(enLedger.shapes.find(s => s.id === 'entry' + i))[1].slice(1)), 0);
  assert.equal(income - expense, 90);

  // 流程图 Yes/No 与改写端点
  const enFlow = JSON.parse(makeCard({
    kind: 'flow', locale: 'en',
    edits: { rain: 'Sunny?', toporch: 'Maybe', porch: 'Stay inside' },
  }).body);
  assert.equal(enFlow.edges.find(e => e.id === 'toporch').label, 'Maybe');
  assert.equal(enFlow.edges.find(e => e.id === 'toporch').sampleLabel, 'Yes');
  assert.equal(enFlow.edges.find(e => e.id === 'totree').label, 'No');
  assert.equal(enFlow.edges.find(e => e.id === 'totree').sampleLabel, 'No');
  assert.deepEqual(
    enFlow.edges.filter(e => e.sampleLabel !== undefined && e.label !== e.sampleLabel).map(e => e.id),
    ['toporch'],
  );
  assert.throws(() => makeCard({ kind: 'flow', locale: 'en', edits: { main: 'x'.repeat(501) } }), /简短/);

  // 改写 main 同步 sheet.title 及 24 字符上限截断、账本 Tab 改写、改回原词恢复判等
  const longMain = 'A Very Long English Heading For Testing';
  const renamed = JSON.parse(makeCard({ kind: 'week', day, locale: 'en', edits: { main: longMain } }).body);
  assert.equal(renamed.shapes.find(s => s.id === 'main').text, longMain);
  assert.equal(renamed.shapes.find(s => s.id === 'main').sampleText, 'Stall Week');
  assert.equal(renamed.title, longMain.slice(0, 24));

  const reverted = JSON.parse(makeCard({ kind: 'week', day, locale: 'en', edits: { job0a: 'Book spot' } }).body);
  assert.equal(reverted.shapes.find(s => s.id === 'job0a').text, reverted.shapes.find(s => s.id === 'job0a').sampleText);

  const customLedger = JSON.parse(makeCard({ kind: 'ledger', locale: 'en', edits: { entry0: 'Custom\t$99' } }).body);
  assert.deepEqual(columns(customLedger.shapes.find(s => s.id === 'entry0')), ['Custom', '$99']);
  assert.equal(customLedger.shapes.find(s => s.id === 'entry0').sampleText, 'Daisy cards\t$60');

  // 旧中文板、已有英文板、无 sampleText 旧板均保持原文不动
  const oldZh = JSON.stringify(JSON.parse(makeCard({ kind: 'week', day: '2026-12-21', locale: 'zh-CN' }).body));
  assert.equal(JSON.parse(oldZh).shapes.find(s => s.id === 'job0a').text, '确认摊位');
  const existingEn = JSON.stringify(JSON.parse(makeCard({ kind: 'week', day: '2026-12-21', locale: 'en' }).body));
  assert.equal(JSON.parse(existingEn).shapes.find(s => s.id === 'job0a').text, 'Book spot');
  const oldNoSample = JSON.stringify({ kind: 'sketch', v: 1, title: 'Market Week', shapes: [{ id: 'a', kind: 'rect', text: 'Book spot' }], edges: [], strokes: [] });
  assert.equal(JSON.parse(oldNoSample).shapes[0].sampleText, undefined);
  assert.match(summarizeSketch(oldNoSample), /^涂鸦板「Market Week」/);
});
