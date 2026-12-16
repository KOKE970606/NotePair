const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// 用页面真实的入口、元素编号和事件处理函数串起操作。只替代排版与 IPC，不启动窗口。
function setup(photos) {
  const read = file => fs.readFileSync(path.join(__dirname, file), 'utf8');
  const html = read('photo-wall.html');
  const painted = new Map(), calls = [];
  const element = () => ({
    children: [], dataset: {}, style: { setProperty() {} }, classList: { remove() {}, add() {} },
    clientWidth: 1140, offsetHeight: 202, scrollTop: 0, lastChild: {},
    firstChild: { after() {} }, insertAdjacentHTML() {}, setAttribute() {}, addEventListener() {}, focus() {},
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    querySelector(selector) {
      if (selector === '.missing') return null;
      if (!painted.has(selector)) painted.set(selector, element());
      return painted.get(selector);
    },
    querySelectorAll() { return []; },
    scrollIntoView() {}, scrollTo() {}, removeAttribute() {}, showModal() { this.open = true; }, close() { this.open = false; },
  });
  const nodes = Object.fromEntries([...html.matchAll(/ id="([^"]+)"/g)].map(([, id]) => [id, element()]));
  const dialogs = [nodes.editor, nodes.detail, nodes.guide];
  const units = ['day', 'month', 'year'].map(unit => ({ ...element(), dataset: { unit } }));
  const document = {
    getElementById: id => nodes[id], createElement: element, fonts: { ready: Promise.resolve() },
    querySelector: s => s === 'dialog[open]' ? dialogs.find(el => el.open) : element(),
    querySelectorAll: s => s === 'dialog' ? dialogs : units,
  };
  const doubearPhotos = {
    onChanged() {},
    async image(id, full) { calls.push(['image', id, full]); return 'data:image/png;base64,AA=='; },
    async saveImage(id) { calls.push(['save', id]); return { ok: true, canceled: true }; },
    async list({ tag, cursor }) {
      calls.push(['list', tag, cursor]);
      const all = photos.filter(item => !tag || item.tags.includes(tag));
      const names = [...new Set(photos.flatMap(item => item.tags))];
      return { status: 200, data: {
        items: structuredClone(all), total: all.length, count: photos.length, bytes: 8192,
        nextCursor: null, tags: names.map(name => ({ name, count: photos.filter(p => p.tags.includes(name)).length })),
      } };
    },
    async tag(id, name, action) {
      calls.push([action, id, name]);
      const row = photos.find(item => item.assetId === id);
      if (action === 'add') row.tags.push(name);
      else row.tags = row.tags.filter(tag => tag !== name);
      return { status: 200 };
    },
    async purge(ids) { calls.push(['purge', ...ids]); return { status: 200, data: { canceled: true } }; },
  };
  const observer = class { observe() {} disconnect() {} };
  const card = read('photo-card.js').replace(/^export /gm, '');
  const page = read('photo-wall.js').replace(/^import .*$/m, '');
  const ui = vm.runInNewContext(card + '\n' + page + '\n({ cards, picked })', {
    document, window: { doubearPhotos, addEventListener() {} }, innerWidth: 1240,
    IntersectionObserver: observer, ResizeObserver: observer, requestAnimationFrame() {}, setTimeout() {}, clearTimeout() {},
  });
  return { nodes, calls, units, doubearPhotos, ...ui };
}

const tick = () => new Promise(resolve => setImmediate(resolve));

test('照片墙翻图后只下载当前这张，取消时安静，失败才露出纸条', async () => {
  const { nodes, cards, calls, doubearPhotos } = setup(['旧图一', '旧图二'].map(assetId => ({
    assetId, workDate: '2026-11-01', tags: [], rowVersion: 1,
  })));
  await tick();
  cards.get('旧图一').ondblclick();
  await tick();
  await nodes.later.onclick();
  await nodes.saveOriginal.onclick();
  assert.deepEqual(calls.slice(-2), [['image', '旧图二', true], ['save', '旧图二']]);
  assert.ok(nodes.saveError.hidden);
  doubearPhotos.saveImage = async () => ({ ok: false });
  await nodes.saveOriginal.onclick();
  assert.equal(nodes.saveError.hidden, false);
  await nodes.earlier.onclick();
  assert.ok(nodes.saveError.hidden);
});

test('照片墙页面接入历史相纸，切换年月日、多选贴签、摘签和取消删除', async () => {
  const photos = ['2026-12-15', '2026-12-14', '2026-11-15'].map((workDate, i) => ({
    assetId: 'photo-0' + i, workDate, frame: 'yellow-tape', rowVersion: 2,
    tags: i ? [] : ['配色'], labelText: '手写第一行\n第二行',
  }));
  const { nodes, calls, units, cards, picked } = setup(photos);
  await tick();
  assert.equal(nodes.dates.children.length, 3, nodes.hint.textContent);
  units[1].onclick();
  assert.equal(nodes.dates.children.length, 2);
  units[2].onclick();
  assert.equal(nodes.dates.children.length, 1);
  cards.get('photo-00').onclick({});
  cards.get('photo-01').onclick({ shiftKey: true });
  assert.equal(picked.size, 2);
  nodes.label.onclick();
  nodes.choices.children[0].onclick();
  nodes.newName.value = '插画';
  nodes.tagForm.onsubmit({ preventDefault() {} });
  await tick();
  assert.deepEqual(photos.map(p => p.tags), [['配色', '插画'], ['配色', '插画'], []]);
  assert.equal(calls.filter(row => row[0] === 'add').length, 3);
  assert.equal(picked.size, 0);
  await nodes.tags.children[2].onclick();
  assert.equal(cards.size, 2);
  cards.get('photo-00').onclick({});
  await nodes.trash.onclick();
  assert.deepEqual(calls.at(-1), ['purge', 'photo-00']);
  assert.equal(picked.size, 1);
  await nodes.untag.onclick();
  assert.equal(cards.size, 1);
  await nodes.tags.children[0].onclick();
  assert.equal(cards.size, 3);
  assert.deepEqual(photos[0].tags, ['配色']);
});
