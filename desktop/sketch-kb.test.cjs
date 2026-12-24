// 用真实小镇菜单与涂鸦板编辑器，只替换窗口、绘制和主进程，不打开桌面。
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const { SKETCH_COLOR, STAR_KEY } = require('./note-kinds.cjs');

function element() {
  const names = new Set();
  return {
    hidden: true, dataset: {}, style: { setProperty() {}, removeProperty() {} },
    addEventListener() {}, removeEventListener() {}, setAttribute() {}, append() {},
    querySelector: element, querySelectorAll: () => [], cloneNode: element,
    classList: {
      add: name => names.add(name), remove: name => names.delete(name), contains: name => names.has(name),
      toggle: (name, on) => on ? names.add(name) : names.delete(name),
    },
    scrollIntoView() { this.scrolled = true; },
  };
}

function mount(floating = false) {
  const sheet = { kind: 'sketch', v: 1, title: '出游', shapes: [], edges: [], strokes: [] };
  const item = { id: 'sketch-today', kind: 'note', formatVersion: 1, color: SKETCH_COLOR, body: JSON.stringify(sheet) };
  const view = { today: '2026-12-21', viewDate: '2026-12-21', editable: true, accountEditable: true,
    items: [item], detached: [], kbSent: [] };
  const node = element(), patches = [], stars = [], revealed = [];
  const api = {
    composition() {}, patch: data => patches.push(data.body), stars: data => stars.push(data.body),
    openOriginal: async ({ date }) => ({ ...view, viewDate: date }), reveal: id => revealed.push(id),
  };
  const source = ['board-words.js', 'doodle-words.js', 'town.js', 'town-sketch.js'].map(file => readFileSync(require.resolve('./' + file), 'utf8')).join('\n');
  const scrollMock = { mount() {}, update() {}, destroy() {} };
  const ui = runInNewContext(source + `
    state = view;
    nodes.set(item.id, node);
    mountSketchEditor(node, item);
    render = next => { state = next; };
    ({ editor: sketchEditors.get(item.id), menu: () => menuEntries(item),
       stickers: () => syncNoteStickers(node, item), paintSent, sentStyle, openOriginal });
  `, {
    document: { ...element(), createElement: element, getElementById: element, head: element(), body: element() },
    NotePair: require('../assets/looseleaf/language.js').create('zh-CN'),
    PaperScroll: scrollMock,
    window: { ...element(), doubearTown: api, PaperScroll: scrollMock }, ResizeObserver: class { observe() {} disconnect() {} },
    location: { search: floating ? '?note=' + item.id : '', href: 'file:///town.html' }, URLSearchParams, URL,
    crypto: globalThis.crypto, matchMedia: () => ({ matches: true }), requestAnimationFrame() {},
    setTimeout() {}, clearTimeout() {}, townStickers: { bind() {} }, DoodleTemplates: require('./doodle-templates.js'),
    view, item, node,
  });
  return { ...ui, view, sheet, item, node, patches, stars, revealed };
}

test('小镇与桌面浮窗的涂鸦板加扣星，原位套模板、撤销重做、切换整理开关和远程换稿后仍认对星', () => {
  for (const floating of [false, true]) {
    const { view, sheet, item, menu, editor, node, stickers, patches, paintSent, sentStyle } = mount(floating);
    const action = name => menu().find(entry => entry[0] === name);
    view.solo = true;
    assert.equal(action('star'), undefined);
    view.aiReady = true;
    action('star')[2]();
    const key = JSON.parse(patches.at(-1)).starNote;
    assert.match(key, STAR_KEY);
    assert.equal(editor.starNote, key);
    assert.match(action('unstar')[1], /待整理/);
    const frame = { ...sheet, starNote: 'otherkey', shapes: [{ id: 'a', kind: 'text', text: '去公园' }] };
    assert.equal(editor.takeFrame(editor.assistBody(), JSON.stringify(frame)), true);
    assert.equal(editor.setSkipReview(true), true);
    assert.equal(editor.setAutoCarry(true), true);
    item.body = patches.at(-1);
    stickers();
    assert.equal(node.dataset.starNote, key);
    assert.equal(node.dataset.stickerCount, '3');
    view.kbSent.push(key);
    paintSent(view.kbSent);
    assert.ok(sentStyle.textContent.includes('data-star-note="' + key + '"'));
    assert.match(action('unstar')[1], /已入库/);
    action('unstar')[2]();
    assert.equal(JSON.parse(patches.at(-1)).starNote, undefined);
    const press = key => editor.handleKey({ key, ctrlKey: true, stopPropagation() {}, preventDefault() {} });
    assert.ok(press('z') && editor.flush());
    assert.equal(JSON.parse(patches.at(-1)).starNote, key);
    assert.ok(press('y') && editor.flush());
    assert.equal(JSON.parse(patches.at(-1)).starNote, undefined);
    editor.sync({ ...item, body: JSON.stringify(frame) });
    assert.equal(editor.starNote, 'otherkey');
    assert.equal(press('z'), false);
  }
});

test('今日与历史涂鸦板加星保留原始笔迹与旧字段，知识库出处定位原板，已抽到桌面的纸直接唤起', async () => {
  const { view, sheet, item, menu, editor, stars, patches, openOriginal, node, revealed } = mount();
  const date = '2026-12-20';
  const original = { ...sheet, extra: '旧字段', strokes: [{ points: [[0.31234, 5.98765]] }] };
  item.body = JSON.stringify(original);
  editor.sync(item);
  assert.equal(editor.setStarNote(true), true);
  assert.equal(editor.setStarNote(false), true);
  assert.equal(patches[1], item.body);
  view.viewDate = date;
  view.editable = false;
  menu().find(entry => entry[0] === 'star')[2]();
  const { starNote, ...rest } = JSON.parse(stars[0]);
  assert.match(starNote, STAR_KEY);
  assert.deepEqual(rest, original);
  editor.sync({ ...item, body: stars[0] });
  menu().find(entry => entry[0] === 'unstar')[2]();
  assert.equal(stars[1], item.body);
  assert.equal(patches.length, 2);
  view.viewDate = view.today;
  await openOriginal({ noteId: item.id, date });
  assert.ok(node.scrolled && node.classList.contains('is-selected'));
  view.detached.push(item.id);
  await openOriginal({ noteId: item.id, date: view.today });
  assert.deepEqual(revealed, [item.id]);
});
