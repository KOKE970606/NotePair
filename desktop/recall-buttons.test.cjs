const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { create } = require('../assets/looseleaf/language.js');

const read = file => fs.readFileSync(path.join(__dirname, file), 'utf8');
const source = read('town.js');
const art = '../assets/looseleaf/you-bear-recall.svg';

test('抽屉和顶栏在 desktop 样式表内解析抓手光标路径', () => {
  for (const shared of ['theme', 'brand']) {
    assert.doesNotMatch(read('../assets/looseleaf/' + shared + '.css'), /var\(--cur-pinch-/);
  }
  for (const [file, selector, active] of [
    ['town.css', '#kit button', ':active'],
    ['kb.css', '.kb-bar', '.is-grabbing'],
    ['photo-wall.css', '.wall-bar', '.moving'],
  ]) {
    const css = read(file);
    for (const [suffix, state] of [['', 'open'], [active, 'closed']]) {
      const rule = css.split(selector + suffix + ' {')[1].split('}')[0];
      assert.ok(rule.includes('cursor: var(--cur-pinch-' + state), file);
      assert.ok(fs.existsSync(path.join(__dirname, 'assets/cursor-pinch-' + state + '.png')));
    }
  }
});

test('照片墙和面板的更多按钮沿用同一组三点', () => {
  const dots = /^\s*more:\s*'(<circle[^']+)'/m;
  const board = source.match(dots);
  assert.ok(board);
  assert.equal(read('photo-wall.js').match(dots)?.[1], board[1]);
});

test('有熊收回图独立打包，手账里的熊头贴纸仍用原编号', () => {
  const svg = read(art);
  assert.ok(svg.includes('width="24" height="24" viewBox="1 1 29.6 29.6"'));
  assert.doesNotMatch(svg, /<(?:image|text|script|rect)\b/);
  const entry = require('./package.json').build.extraResources.find(row => row.to === 'assets/looseleaf');
  assert.equal(entry.from, path.dirname(art).replaceAll('\\', '/'));
  assert.equal(entry.filter, undefined);
  const { stickerChoices, validSticker } = require('./doodle-templates.js');
  assert.equal(stickerChoices().includes('stamp-bear'), false);
  assert.ok(validSticker({ id: 'old-stamp', kind: 'sticker', art: 'stamp-bear',
    x: 4, y: 5, w: 40, h: 40, weight: 0, rim: '#ffffff', seed: 1 }));
  const css = read('town.css');
  assert.match(css, /\.ink-button \{ width: 26px; height: 24px;/);
  assert.match(css, /\.ink\.ink-recall \{ width: 24px; height: 24px;/);
  assert.match(css, /\.is-history \.recall \{ display: none !important;/);
  assert.match(css, /prefers-reduced-motion: reduce\) \{ \.ink \{ transition: none;/);
});

// 只替代 DOM、编辑器与主进程，按钮的创建、顺序和点击绑定运行正式代码。
function fixture(locale, floating) {
  const NotePair = create(locale);
  vm.runInNewContext(read('board-words.js'), { NotePair });
  const events = [];
  function element() {
    const classes = new Set();
    return {
      children: [], dataset: {}, style: { setProperty() {} }, attributes: {},
      classList: {
        add: name => classes.add(name),
        contains: name => classes.has(name),
        toggle(name, on) { if (on) classes.add(name); else classes.delete(name); },
      },
      get childElementCount() { return this.children.length; },
      closest() { return this.parent; },
      setAttribute(k, v) { this.attributes[k] = v; },
      addEventListener() {}, insertAdjacentHTML() {},
      append(...items) { for (const item of items) item.parent = this; this.children.push(...items); },
      prepend(...items) { for (const item of items) item.parent = this; this.children.unshift(...items); },
      replaceChildren() { this.children = []; },
      find(name) { return this.children.find(e => e.className.split(' ').includes(name)); },
      click() { this.onclick({ stopPropagation() {} }); },
    };
  }
  const fn = name => source.match(new RegExp('function ' + name + '\\([^]*?\\n}'))[0];
  const icons = source.slice(source.indexOf('const ICONS ='), source.indexOf('function closeMenus('));
  const createNode = vm.runInNewContext([icons, fn('toolsFor'), fn('createNode'), 'createNode'].join('\n'), {
    document: { createElement: element }, NotePair,
    actionWord: key => NotePair.t('action.' + key), noticeWord: key => NotePair.t('notice.' + key),
    api: { recycle: id => events.push(['recycle', id]), recall: id => events.push(['recall', id]) },
    floatId: floating ? 'sample' : null, town: !floating,
    setFolded: value => events.push(['fold', value]),
    isSketch: () => false, isDrink: () => false, isTape: () => false, isHistory: () => false,
    menuEntries: () => [['tear', 'test', () => {}]], COLORS: [],
    mountFormalEditor() {}, closeMenus() {},
  });
  return { createNode, events };
}

for (const locale of ['zh-CN', 'en']) {
  test(locale + ' 桌面贴可折展和收回，面板占位只召回，独立相纸保留更多', () => {
    const desktop = fixture(locale, true);
    const item = { id: 'sample', kind: 'note' };
    const node = desktop.createNode(item);
    const tools = node.find('tools');
    assert.deepEqual(tools.children.map(el => el.className), ['ink-button fold', 'ink-button unfold', 'ink-button more', 'ink-button recycle', 'more-menu']);
    const bear = tools.find('recycle');
    assert.ok(bear.innerHTML.includes(art));
    assert.match(bear.innerHTML, /alt="" draggable="false" aria-hidden="true"/);
    assert.equal(bear.attributes['aria-label'], bear.title);
    assert.equal(bear.title, locale === 'en' ? 'Put away and keep the note' : '收回到有熊身边，内容继续保留');
    assert.match(tools.find('fold').innerHTML, /stroke-dasharray/);
    assert.doesNotMatch(tools.find('unfold').innerHTML, /stroke-dasharray/);
    assert.equal(tools.find('more').innerHTML.match(/<circle/g).length, 3);
    tools.find('more').click();
    assert.ok(node.classList.contains('menu-open'));
    tools.find('more').click();
    assert.ok(!node.classList.contains('menu-open'));
    tools.find('fold').click();
    tools.find('unfold').click();
    bear.click();
    assert.deepEqual(desktop.events, [['fold', true], ['fold', false], ['recycle', 'sample']]);

    const board = fixture(locale, false);
    const recall = board.createNode(item).find('recall');
    assert.equal(recall.innerHTML, bear.innerHTML);
    assert.notEqual(recall.title, bear.title);
    recall.click();
    assert.deepEqual(board.events, [['recall', 'sample']]);
    const photo = board.createNode({ id: 'picture', kind: 'photo' });
    assert.ok(photo.find('tools').find('more'));
    assert.equal(photo.find('recall'), undefined);
  });
}
