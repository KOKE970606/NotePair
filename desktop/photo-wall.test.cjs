const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { create } = require('../assets/looseleaf/language.js');

// 用页面真实的入口、元素编号和事件处理函数串起操作。只替代排版与 IPC，不启动窗口。
function setup(photos, options = {}) {
  const read = file => fs.readFileSync(path.join(__dirname, file), 'utf8');
  const html = read('photo-wall.html');
  const calls = [], requests = [], listeners = {};
  const ui = create(options.locale || 'zh-CN');
  vm.runInNewContext(read('photo-words.js'), { NotePair: ui });

  const element = (tag = 'div') => {
    const node = {
      tagName: String(tag).toUpperCase(),
      children: [],
      dataset: {},
      attrs: {},
      title: '',
      textContent: '',
      hidden: false,
      disabled: false,
      open: false,
      value: '',
      style: { setProperty(k, v) { this[k] = v; }, getPropertyValue(k) { return this[k]; } },
      contains(el) { return this.children.some(child => child === el || child.contains?.(el)); },
      classList: {
        _set: new Set(),
        add(...names) { for (const n of names) this._set.add(n); },
        remove(...names) { for (const n of names) this._set.delete(n); },
        toggle(n, force) { const next = force === undefined ? !this._set.has(n) : !!force; if (next) this._set.add(n); else this._set.delete(n); return next; },
        contains(n) { return this._set.has(n); },
      },
      get className() { return [...this.classList._set].join(' '); },
      set className(val) {
        this.classList._set = new Set(String(val || '').split(/\s+/).filter(Boolean));
      },
      clientWidth: 1140,
      offsetHeight: 202,
      scrollTop: 0,
      scrollLeft: 0,
      scrollHeight: 0,
      _innerHTML: '',
      get innerHTML() { return this._innerHTML; },
      set innerHTML(val) {
        this._innerHTML = String(val);
        this.children = [];
      },
      get lastChild() { return this.children.at(-1) || this._lastChild || (this._lastChild = element('span')); },
      get firstChild() { return this.children[0] || { after: el => this.children.push(el) }; },
      insertAdjacentHTML() {},
      setAttribute(name, value) {
        const s = String(value);
        this.attrs[name] = s;
        if (name === 'title') this.title = s;
        if (name.startsWith('data-')) {
          this.dataset[name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())] = s;
        }
      },
      getAttribute(name) { return Object.hasOwn(this.attrs, name) ? this.attrs[name] : null; },
      addEventListener() {},
      focus() { node._focused = true; document.activeElement = node; },
      click() { return this.onclick?.({}); },
      append(...items) { this.children.push(...items); },
      replaceChildren(...items) { this.children = [...items]; },
      querySelector(selector) {
        if (selector === '.missing') return this.querySelectorAll('.missing')[0] || null;
        if (selector === '.save') return this._save || (this._save = element('button'));
        if (selector === '.dismiss') return this._dismiss || (this._dismiss = element('button'));
        if (selector === 'figcaption') return this._figcaption || (this._figcaption = element('figcaption'));
        if (selector === 'figure') return this._figure || (this._figure = element('figure'));
        if (selector === '[aria-pressed=true]') return this.children.find(c => c.attrs?.['aria-pressed'] === 'true') || null;
        if (['small', 'b', 'i', 'span'].includes(selector)) return this.children.find(c => c.tagName === selector.toUpperCase()) || null;
        return null;
      },
      querySelectorAll(selector) {
        if (selector === 'time.ll-imprint') {
          const out = [];
          const walk = n => {
            if (n.tagName === 'TIME' && n.classList?.contains?.('ll-imprint')) out.push(n);
            for (const c of n.children || []) walk(c);
          };
          walk(this);
          return out;
        }
        if (selector === '.picture.missing') {
          const out = [];
          const walk = n => {
            if (n.classList?.contains?.('picture') && n.classList?.contains?.('missing')) out.push(n);
            for (const c of n.children || []) walk(c);
          };
          walk(this);
          return out;
        }
        if (selector === '.polaroid__date' || selector === '.polaroid__caption') return [];
        if (selector === 'button') return this.children.filter(c => c.tagName === 'BUTTON');
        if (selector === '.masonry') {
          const out = [];
          const walk = n => {
            if (n.classList?.contains?.('masonry')) out.push(n);
            for (const c of n.children || []) walk(c);
          };
          walk(this);
          return out;
        }
        return [];
      },
      scrollIntoView() {},
      scrollTo(x, y) { this.scrollTop = y ?? 0; this.scrollLeft = x ?? 0; },
      removeAttribute(name) { delete this.attrs[name]; if (name === 'src') delete this.src; },
      remove() { this.removed = true; },
      showModal() { this.open = true; },
      close() { this.open = false; },
    };
    return node;
  };

  const nodes = Object.fromEntries([...html.matchAll(/ id="([^"]+)"/g)].map(([, id]) => [id, element()]));
  nodes.tagFinder.hidden = nodes.tagIcons.hidden = true;
  const dialogs = [nodes.detail, nodes.guide];
  const units = ['day', 'month', 'year'].map(unit => {
    const btn = element('button');
    btn.dataset.unit = unit;
    return btn;
  });
  const staticBindings = [];
  for (const [, attrs] of html.matchAll(/<[a-z0-9-]+([^>]*data-msg="[^"]+"[^>]*)>/gi)) {
    const idMatch = attrs.match(/\bid="([^"]+)"/);
    const msgMatch = attrs.match(/\bdata-msg="([^"]+)"/);
    if (idMatch && msgMatch && nodes[idMatch[1]]) {
      staticBindings.push([nodes[idMatch[1]], msgMatch[1]]);
    }
  }
  const applyStatic = () => {
    for (const [node, list] of staticBindings) {
      for (const part of list.split(' ')) {
        const [id, attr] = part.split(':');
        if (attr) node.setAttribute(attr, ui.t(id));
        else node.textContent = ui.t(id);
      }
    }
  };
  ui.onChange(applyStatic);
  applyStatic();

  const bar = element('header');
  const document = {
    title: '',
    getElementById: id => nodes[id],
    createElement: tag => element(tag),
    fonts: { ready: Promise.resolve() },
    querySelector: s => s === 'dialog[open]' ? dialogs.find(el => el.open) : s === '.wall-bar' ? bar : element(),
    querySelectorAll: s => s === 'dialog' ? dialogs : s === '[data-unit]' ? units : [],
  };
  const pageSize = options.pageSize || 60;
  const doubearPhotos = {
    onChanged() {},
    async image(id, full) {
      calls.push(['image', id, full]);
      if (options.image) return options.image(id, full);
      return 'data:image/png;base64,AA==';
    },
    async saveImage(id) {
      calls.push(['save', id]);
      return { ok: true, canceled: true };
    },
    async list(request) {
      const { tag, cursor, date, topics = [] } = request;
      calls.push(['list', tag, cursor]);
      requests.push(structuredClone(request));
      if (options.list) return options.list(request);
      const filters = Array.isArray(tag) ? tag : tag ? [tag] : [];
      const scoped = photos.filter(item => !date || date === item.workDate);
      const filtered = scoped.filter(item => filters.every(t => item.tags.includes(t)) && topics.every(t => item.topics.includes(t)));
      const start = cursor ? Number(cursor) : 0;
      const slice = filtered.slice(start, start + pageSize);
      const nextCursor = start + pageSize < filtered.length ? String(start + pageSize) : null;
      const names = [...new Set(scoped.flatMap(item => item.tags))];
      const tags = names.map(name => ({ name, count: scoped.filter(p => p.tags.includes(name)).length }));
      return {
        status: 200,
        data: {
          ownerId: options.owner || 'demo',
          items: structuredClone(slice),
          total: filtered.length,
          count: scoped.length,
          bytes: options.bytes ?? 8192,
          nextCursor,
          tags,
          ...options.recommendations?.(filters, filtered, tags, scoped, topics),
        },
      };
    },
    async tag(id, name, action) {
      calls.push([action, id, name]);
      if (options.tag) return options.tag(id, name, action);
      const row = photos.find(item => item.assetId === id);
      if (action === 'add') row.tags.push(name);
      else row.tags = row.tags.filter(t => t !== name);
      return { status: 200 };
    },
    async purge(ids) {
      calls.push(['purge', ...ids]);
      if (options.purge) return options.purge(ids);
      return { status: 200, data: { canceled: true } };
    },
    async caption(id, baseRow, captionVersion, labelText) {
      calls.push(['caption', id, baseRow, captionVersion, labelText]);
      if (options.caption) return options.caption(id, baseRow, captionVersion, labelText);
      return { status: 501, data: {} };
    },
  };
  const observer = class { observe() {} disconnect() {} unobserve() {} };
  const card = read('photo-card.js').replace(/^export /gm, '');
  const page = read('photo-wall.js').replace(/^import .*$/m, '');
  const scrollMock = { mount() {}, update() {}, destroy() {} };
  const exported = vm.runInNewContext(read('paper-loading.js') + '\n' + card + '\n' + page + '\n({ cards, picked, tagStyle, addChoice, state: () => ({ tag, unit, cursors, anchor, pendingTag, preview }) })', {
    document,
    PaperScroll: scrollMock,
    window: { doubearPhotos, NotePair: ui, PaperScroll: scrollMock, localStorage: options.storage, addEventListener(type, handler) { listeners[type] = handler; } },
    globalThis: { NotePair: ui },
    Intl,
    Date,
    Math,
    Number,
    String,
    Array,
    Object,
    Map,
    Set,
    Error,
    Promise,
    JSON,
    RegExp,
    innerWidth: 1240,
    IntersectionObserver: observer,
    ResizeObserver: observer,
    requestAnimationFrame() {},
    setTimeout: options.setTimeout || (() => {}),
    clearTimeout: options.clearTimeout || (() => {}),
  });
  return { nodes, calls, requests, listeners, units, doubearPhotos, ui, document, ...exported };
}

const tick = () => new Promise(resolve => setImmediate(resolve));

test('按日找回同图，涂鸦板和重复原图都不能单删或混选删除', async () => {
  const day = '2026-01-02', dates = [];
  const { nodes, cards, calls } = setup([], { list({ date }) {
    dates.push(date);
    const items = (date && date !== day ? [] : [
      { assetId: 'p1' }, { assetId: 'p2', noteId: 'sketch' },
      { assetId: 'p3', copies: date ? 1 : 2, protected: true },
    ]).map(item => ({ ...item, workDate: date || day, tags: [], rowVersion: 1 }));
    return { status: 200, data: { scope: 'wall', today: day, items, total: items.length, count: items.length, bytes: 20, tags: [] } };
  } });
  await tick();
  assert.equal(nodes.dateFilter.hidden, false);
  assert.equal(nodes.wallDateInput.max, day);
  assert.match(cards.get('p3').title, /2/);
  assert.equal(cards.get('p1')._menuItems.trash.hidden, false);
  assert.equal(cards.get('p2')._menuItems.trash.hidden, true);
  cards.get('p1').onclick({});
  cards.get('p2').onclick({ shiftKey: true });
  assert.equal(nodes.trash.hidden, true);
  await nodes.trash.onclick();
  assert.ok(!calls.some(([op]) => op === 'purge'));
  nodes.wallDateInput.value = day;
  await nodes.wallDateInput.onchange();
  assert.equal(nodes.dateValue.textContent, day);
  assert.equal(cards.get('p3')._menuItems.trash.hidden, true);
  nodes.wallDateInput.value = '2026-01-01';
  await nodes.wallDateInput.onchange();
  assert.equal(nodes.empty.hidden, false);
  await nodes.clearDate.onclick();
  assert.deepEqual(dates, [undefined, day, '2026-01-01', undefined]);
  assert.equal(nodes.clearDate.hidden, true);
  assert.equal(cards.size, 3);
});

// 模拟新版主机的维度、交集计数和主题。没有这份数据的旧主机仍按原签筛选。
function facets(dimensions = {}) {
  return (filters, filtered, tags, scoped, topics) => {
    const ids = [...new Set(scoped.flatMap(photo => photo.topics || []))];
    const anySource = scoped.filter(photo => filters.every(t => dimensions[t] === 'source' || photo.tags.includes(t))
      && topics.every(id => photo.topics.includes(id)));
    return { scope: 'wall', suggested: ['Codex'], related: [], facets: {
      tags: tags.map(({ name }) => ({
        name, dimension: dimensions[name] || 'content',
        count: (dimensions[name] === 'source' ? anySource : filtered).filter(photo => photo.tags.includes(name)).length,
      })),
      topics: ids.map(id => ({
        id, count: filtered.filter(photo => photo.topics.includes(id)).length,
        total: scoped.filter(photo => photo.topics.includes(id)).length,
      })),
    } };
  };
}
function option(nodes, name, key = 'tag') {
  return nodes.tagResults.children.flatMap(row => row.children.flatMap(group => group.children))
    .find(btn => btn.dataset[key] === name);
}
const active = (nodes, name, key = 'tag') => nodes.activeFilters.children.find(btn => btn.dataset[key] === name);

test('常用签按频次固定，顶栏、相纸和面板平级开关，只有单签能快捷摘下', async () => {
  const photos = [['项目：海岛', 'Codex', '游戏', '场景', '插画', '卡通', '海报', '熊'], ['游戏', 'Codex', '项目：海岛'],
    ['场景'], ['游戏', '场景', '插画'], ['海报', '插画', '游戏']].map((tags, i) =>
    ({ assetId: 'p' + i, tags, workDate: '2026-01-01', rowVersion: 1 }));
  const { nodes, cards, calls, requests, ui, listeners } = setup(photos, {
    recommendations: facets({ '项目：海岛': 'project', Codex: 'source', '游戏': 'usage', '插画': 'style' }),
  });
  await tick();
  const rail = nodes.tags;
  const frequent = () => rail.children.map(btn => btn.dataset.tag);
  const names = ['', '游戏', '场景', '插画', '海报', '卡通'];
  assert.deepEqual(frequent(), names);
  await rail.children[1].onclick();
  assert.equal(nodes.tagFinder.hidden, true);
  assert.equal(cards.get('p3')._menuItems.untag.hidden, false);
  await rail.children[2].onclick();
  assert.equal(nodes.tagFinder.hidden, true);
  assert.equal(cards.get('p3')._menuItems.untag.hidden, true);
  assert.deepEqual([...cards.keys()], ['p0', 'p3']);
  assert.deepEqual(frequent(), names);
  assert.equal(rail.children[1].lastChild.textContent, 2);
  assert.equal(rail.children[1].getAttribute('aria-pressed'), 'true');
  assert.equal(rail.children[2].getAttribute('aria-pressed'), 'true');
  assert.equal(nodes.filterCount.textContent, '2 张');
  cards.get('p3')._tagsBox.children[0].click();
  await tick();
  assert.deepEqual([...cards.keys()], ['p0', 'p2', 'p3']);
  assert.equal(cards.get('p3')._tagsBox.children[1].getAttribute('aria-pressed'), 'true');
  nodes.findTags.onclick();
  assert.deepEqual(nodes.tagResults.children.map(r => r.dataset.dimension), ['usage', 'style', 'content', 'project', 'source']);
  assert.equal(option(nodes, '场景').getAttribute('aria-pressed'), 'true');
  await option(nodes, '插画').click();
  await option(nodes, '项目：海岛').click();
  assert.deepEqual(requests.at(-1), { tag: ['场景', '插画', '项目：海岛'], cursor: '' });
  assert.deepEqual([...cards.keys()], ['p0']);
  await option(nodes, '插画').click();
  assert.equal(nodes.tagFinder.hidden, false);
  assert.deepEqual(requests.at(-1).tag, ['场景', '项目：海岛']);
  await active(nodes, '项目：海岛').click();
  assert.equal(requests.at(-1).tag, '场景');
  ui.set('en');
  assert.equal(nodes.filterCount.textContent, '3 photos');
  assert.equal(nodes.clearFilters.textContent, 'Clear all');
  assert.equal(nodes.tagFinder.getAttribute('aria-label'), 'Filters');
  await nodes.clearFilters.onclick();
  assert.equal(nodes.activeFilters.children.length, 0);
  assert.equal(nodes.tagFinder.hidden, false);
  listeners.keydown({ key: 'Escape', preventDefault() {} });
  assert.equal(nodes.tagFinder.hidden, true);
  assert.equal(nodes.filterBar.hidden, true);
  assert.equal(nodes.findTags._focused, true);
  assert.equal(cards.size, 5);
  assert.ok(calls.every(([name]) => name === 'list'));
});

test('来源不占相纸的三个内容签和溢出计数，详情另列原名，切换语言或翻图不串来源', async () => {
  const photos = [['Codex', '海边', '插画', '配色', '日落', 'Antigravity'], ['codex'], ['Codex 示例']].map((tags, i) =>
    ({ assetId: 'p' + i, tags, workDate: '2026-12-20', rowVersion: 1 }));
  const { nodes, cards, calls, ui } = setup(photos);
  await tick();
  const card = cards.get('p0'), caption = nodes.detail.querySelector('figcaption');
  assert.deepEqual(card._tagsBox.children.map(t => t.textContent), ['海边', '插画', '配色', '+1']);
  assert.equal(card._tagsBox.lastChild.title, '日落');
  assert.equal(card.title, '海边 · 插画 · 配色 · 日落');
  assert.equal(cards.get('p1')._tagsBox.hidden, true);
  assert.equal(cards.get('p2')._tagsBox.children[0].textContent, 'Codex 示例');
  assert.deepEqual(nodes.tags.children.map(t => t.dataset.tag), ['', '海边', '插画', '配色', '日落', 'Codex 示例']);
  card.ondblclick({});
  await tick();
  assert.equal(caption.children[2].textContent, '海边 · 插画 · 配色 · 日落');
  assert.equal(caption.lastChild.textContent, '来源 · Codex · Antigravity');
  const before = calls.length;
  ui.set('en');
  assert.equal(calls.length, before);
  assert.equal(caption.lastChild.textContent, 'Source · Codex · Antigravity');
  await nodes.later.onclick();
  assert.equal(caption.children.length, 3);
  assert.equal(caption.lastChild.textContent, 'Source · codex');
  await nodes.later.onclick();
  assert.equal(caption.lastChild.textContent, 'Codex 示例');
});

test('主题筛选下改原图备注，切语言不丢草稿，翻图先保存且来源保持单列', async () => {
  const photos = ['Codex', 'Antigravity'].map((source, i) => ({
    assetId: 'p' + i, tags: ['海边', source], topics: ['scenes'], workDate: '2026-12-20',
    rowVersion: 3, captionVersion: 3, labelText: '清晨', protected: true,
  }));
  const { nodes, cards, calls, ui } = setup(photos, {
    recommendations: facets({ Codex: 'source', Antigravity: 'source' }),
    caption: (assetId, row, version, labelText) => ({ status: 200, data: {
      ok: true, ownerId: 'demo', assetId, workDate: photos[0].workDate, noteId: null,
      rowVersion: row + 1, captionVersion: version + 1, labelText,
    } }),
  });
  await tick();
  await nodes.findTags.onclick();
  await option(nodes, 'scenes', 'topic').click();
  nodes.closeFinder.onclick();
  const card = cards.get('p0'), caption = nodes.detail.querySelector('figcaption');
  card.ondblclick({});
  await tick();
  await nodes.detail._captionBox.onclick({});
  const draft = nodes.detail._captionBox.children[0];
  draft.value = '薄雾散了';
  ui.set('en');
  assert.equal(nodes.detail._captionBox.children[0], draft);
  assert.equal(caption.lastChild.textContent, 'Source · Codex');
  await nodes.later.onclick();
  assert.deepEqual(calls.slice(-2), [['caption', 'p0', 3, 3, '薄雾散了'], ['image', 'p1', true]]);
  assert.equal(caption.lastChild.textContent, 'Source · Antigravity');
  await nodes.earlier.onclick();
  assert.equal(nodes.detail._captionBox._face.textContent, '薄雾散了');
  assert.equal(card._captionBox._face.textContent, '薄雾散了');
  assert.equal(caption.children[2].textContent, '海边');
  assert.equal(caption.lastChild.textContent, 'Source · Codex');
  assert.equal(card._menuItems.trash.hidden, true);
  assert.ok(active(nodes, 'scenes', 'topic'));
});

test('来源与主题筛选等待备注保存，冲突留稿，改稿保存后仅取消所点的条件', async () => {
  const photo = { assetId: 'p', tags: ['Codex', '插画'], topics: ['characters'], workDate: '2026-12-20',
    rowVersion: 1, captionVersion: 1, labelText: '' };
  const pending = Promise.withResolvers();
  const { nodes, cards, calls, requests, listeners } = setup([photo], {
    recommendations: facets({ Codex: 'source' }),
    caption: (_id, _row, _version, labelText) => {
      if (labelText === '第一稿') return pending.promise;
      Object.assign(photo, { labelText, rowVersion: 2, captionVersion: 2 });
      return { status: 200, data: { ...photo, ownerId: 'demo', ok: true } };
    },
  });
  await tick();
  await nodes.findTags.onclick();
  await option(nodes, 'Codex').click();
  await option(nodes, 'characters', 'topic').click();
  nodes.closeFinder.onclick();
  const box = cards.get('p')._captionBox;
  await box.onclick({});
  const draft = box.children[0], before = requests.length;
  draft.value = '第一稿';
  const clear = active(nodes, 'Codex');
  listeners.pointerdown({ target: clear });
  const clearing = clear.click();
  assert.equal(requests.length, before);
  pending.resolve({ status: 409 });
  await clearing;
  await nodes.findTags.onclick();
  assert.equal(nodes.tagFinder.hidden, true);
  assert.equal(requests.length, before);
  assert.equal(box.children[0], draft);
  assert.equal(draft.value, '第一稿');
  assert.equal(calls.filter(([op]) => op === 'caption').length, 1);
  draft.value = '第二稿';
  await active(nodes, 'Codex').click();
  assert.deepEqual(requests.at(-1), { tag: '', topics: ['characters'], cursor: '' });
  assert.equal(cards.get('p')._captionBox._face.textContent, '第二稿');
});

test('来源独立选择、切换、取消，交集为空仍可撤销每一个条件', async () => {
  const photos = [['cOdEx', '插画', '海边'], ['cOdEx', '插画'], ['Antigravity', '插画'], ['海边'], ['cOdEx']].map((tags, i) =>
    ({ assetId: 'p' + i, tags, topics: [], workDate: '2026-12-20', rowVersion: 1 }));
  const { nodes, cards, calls, requests, ui } = setup(photos, {
    recommendations: facets({ cOdEx: 'source', Antigravity: 'source' }),
  });
  await tick();
  const counts = () => nodes.tags.children.slice(1).map(t => Number(t.lastChild.textContent));
  const choose = name => option(nodes, name).click();
  assert.deepEqual(counts(), [3, 2]);
  nodes.findTags.onclick();
  nodes.tagSearch.value = 'CODEX';
  nodes.tagSearch.oninput();
  assert.equal(nodes.tagResults.children.length, 1);
  assert.equal(nodes.tagResults.children[0].dataset.dimension, 'source');
  await choose('cOdEx');
  assert.equal(requests.at(-1).tag, 'cOdEx');
  assert.deepEqual(counts(), [2, 1]);
  assert.equal(option(nodes, 'cOdEx').getAttribute('aria-pressed'), 'true');
  assert.equal(cards.get('p0')._menuItems.untag.hidden, true);
  ui.set('en');
  assert.equal(active(nodes, 'cOdEx').title, 'Clear source filter for cOdEx');
  nodes.tagSearch.value = '';
  nodes.tagSearch.oninput();
  await choose('插画');
  assert.equal(option(nodes, 'Antigravity').lastChild.textContent, 1);
  await choose('海边');
  assert.deepEqual(requests.at(-1).tag, ['cOdEx', '插画', '海边']);
  assert.deepEqual([...cards.keys()], ['p0']);
  assert.equal(option(nodes, 'Antigravity').lastChild.textContent, 0);
  await choose('Antigravity');
  assert.deepEqual(requests.at(-1).tag, ['插画', '海边', 'Antigravity']);
  assert.deepEqual(counts(), [0, 0]);
  assert.equal(nodes.empty.hidden, false);
  assert.match(nodes.hint.textContent, /No photos match/);
  assert.equal(nodes.activeFilters.children.length, 3);
  await active(nodes, 'Antigravity').click();
  assert.deepEqual(requests.at(-1).tag, ['插画', '海边']);
  await choose('cOdEx');
  await choose('cOdEx');
  assert.deepEqual(requests.at(-1).tag, ['插画', '海边']);
  await choose('Antigravity');
  await nodes.tags.children[0].onclick();
  assert.equal(nodes.activeFilters.children.length, 0);
  assert.equal(cards.size, photos.length);
  assert.ok(calls.every(([op]) => op === 'list'));
});

test('只有来源时仍能按来源找图，贴签只提交手动修改的内容', async () => {
  const photos = [['Codex'], ['Antigravity']].map((tags, i) =>
    ({ assetId: 'p' + i, tags, workDate: '2026-12-20', rowVersion: 1 }));
  const { nodes, cards, calls } = setup(photos, { recommendations: () => ({ suggested: [], related: [] }) });
  await tick();
  assert.equal(nodes.tags.children.length, 1);
  assert.equal(nodes.findTags.hidden, false);
  nodes.findTags.onclick();
  assert.equal(nodes.noTags.hidden, true);
  await option(nodes, 'Codex').click();
  assert.deepEqual([...cards.keys()], ['p0']);
  nodes.closeFinder.onclick();
  cards.get('p0').oncontextmenu({ preventDefault() {} });
  assert.equal(nodes.choices.children[0].getAttribute('aria-pressed'), 'true');
  nodes.newName.value = '海报';
  nodes.tagForm.onsubmit({ preventDefault() {} });
  await tick();
  assert.deepEqual(photos[0].tags, ['Codex', '海报']);
  assert.deepEqual(calls.filter(([op]) => op !== 'list'), [['add', 'p0', '海报']]);
  assert.equal(cards.get('p0')._tagsBox.children[0].textContent, '海报');
  assert.ok(active(nodes, 'Codex'));
});

test('低频签展开或搜索可选，旧主机仍能组合来源，空集不重置，输入和键盘焦点不丢', async () => {
  const photos = Array.from({ length: 20 }, (_, i) => ({
    assetId: 'p' + i, tags: ['角色设计', 'Dawn' + i, i ? 'Codex' : 'Antigravity'], workDate: '2026-12-01', rowVersion: 1,
  }));
  const { nodes, cards, requests, document, ui } = setup(photos);
  await tick();
  assert.equal(nodes.tags.children.length, 6);
  nodes.findTags.onclick();
  assert.deepEqual(nodes.tagResults.children.map(r => r.dataset.dimension), ['content', 'source']);
  assert.equal(option(nodes, 'Dawn19'), undefined);
  const more = option(nodes, 'content', 'more');
  more.matches = selector => selector === ':focus-visible';
  more.focus();
  more.click();
  assert.equal(document.activeElement, option(nodes, 'Dawn4'));
  assert.ok(option(nodes, 'Dawn19'));
  option(nodes, 'content', 'more').click();
  assert.equal(option(nodes, 'Dawn19'), undefined);
  nodes.tagSearch.focus();
  nodes.tagSearch.value = 'DAwn19';
  nodes.tagSearch.oninput();
  ui.set('en');
  assert.equal(nodes.tagSearch.value, 'DAwn19');
  assert.equal(document.activeElement, nodes.tagSearch);
  nodes.tagSearch.onkeydown({ key: 'Enter', isComposing: true });
  assert.equal(requests.length, 1);
  nodes.tagSearch.onkeydown({ key: 'Enter', preventDefault() {} });
  await tick();
  assert.deepEqual([...cards.keys()], ['p19']);
  assert.equal(document.activeElement, nodes.tagSearch);
  nodes.tagSearch.value = '';
  nodes.tagSearch.oninput();
  assert.equal(option(nodes, 'Dawn19').getAttribute('aria-pressed'), 'true');
  option(nodes, 'Antigravity').focus();
  await option(nodes, 'Antigravity').click();
  assert.equal(document.activeElement, option(nodes, 'Antigravity'));
  assert.equal(nodes.empty.hidden, false);
  await nodes.refresh.onclick();
  assert.deepEqual(requests.at(-1), { tag: ['Dawn19', 'Antigravity'], cursor: '' });
  await option(nodes, 'Codex').click();
  assert.deepEqual([...cards.keys()], ['p19']);
  assert.equal(nodes.tagFinder.hidden, false);
});

test('主题与同名精确签各自筛选；换页、刷新、日期和空结果保留条件，清空时不传主题', async () => {
  const photos = Array.from({ length: 5 }, (_, i) => ({
    assetId: 'p' + i, tags: i === 4 ? ['人物与角色'] : ['插画', '人物与角色', 'Codex'],
    topics: i < 3 ? ['characters', 'animals'] : ['characters'], workDate: i ? '2026-12-02' : '2026-12-01', rowVersion: 1,
  }));
  const { nodes, cards, requests, calls, ui } = setup(photos, {
    recommendations: facets({ '插画': 'style', Codex: 'source' }), pageSize: 2,
  });
  await tick();
  assert.equal('topics' in requests[0], false);
  nodes.findTags.onclick();
  const project = () => nodes.tagResults.children.find(row => row.dataset.dimension === 'project');
  assert.match(project().lastChild.textContent, /项目：名称/);
  assert.equal(option(nodes, 'characters', 'topic').querySelector('span').textContent, '人物与角色');
  assert.ok(option(nodes, '人物与角色'));
  const choose = id => option(nodes, id, 'topic').click();
  await choose('characters');
  assert.deepEqual(requests.at(-1), { tag: '', topics: ['characters'], cursor: '' });
  assert.equal(cards.get('p0')._menuItems.untag.hidden, true);
  assert.equal(option(nodes, '人物与角色').getAttribute('aria-pressed'), 'false');
  await option(nodes, '人物与角色').click();
  await choose('animals');
  await option(nodes, 'Codex').click();
  const query = { tag: ['人物与角色', 'Codex'], topics: ['characters', 'animals'], cursor: '' };
  assert.deepEqual(requests.at(-1), query);
  assert.equal(nodes.filterCount.textContent, '3 张');
  assert.equal(cards.get('p0')._menuItems.untag.hidden, true);
  await nodes.next.onclick();
  assert.deepEqual(requests.at(-1), { ...query, cursor: '2' });
  assert.deepEqual([...cards.keys()], ['p2']);
  await nodes.refresh.onclick();
  assert.deepEqual(requests.at(-1), { ...query, cursor: '2' });
  await nodes.prev.onclick();
  assert.deepEqual(requests.at(-1), query);
  nodes.wallDateInput.value = '2026-12-01';
  await nodes.wallDateInput.onchange();
  assert.deepEqual(requests.at(-1), { ...query, date: '2026-12-01' });
  assert.deepEqual([...cards.keys()], ['p0']);
  nodes.wallDateInput.value = '2026-11-30';
  await nodes.wallDateInput.onchange();
  assert.equal(nodes.empty.hidden, false);
  assert.equal(nodes.activeFilters.children.length, 5);
  const before = requests.length;
  ui.set('en');
  assert.equal(requests.length, before);
  assert.match(project().lastChild.textContent, /Project: Name/);
  assert.equal(active(nodes, 'animals', 'topic').children[0].textContent, 'Topic · Animals');
  await active(nodes, 'animals', 'topic').click();
  assert.deepEqual(requests.at(-1).topics, ['characters']);
  await active(nodes, '2026-11-30', 'date').click();
  assert.deepEqual(requests.at(-1), { ...query, topics: ['characters'] });
  assert.equal(nodes.clearDate.hidden, true);
  await choose('characters');
  assert.equal('topics' in requests.at(-1), false);
  await nodes.clearFilters.onclick();
  assert.deepEqual(requests.at(-1), { tag: '', cursor: '' });
  assert.ok(calls.every(([op]) => op === 'list'));
});

test('有结果的签在面板里排到零张前，常用栏不变，零张可点，键盘焦点随选项', async () => {
  const photos = Array.from({ length: 8 }, (_, i) => ({
    assetId: 'p' + i, tags: ['图' + i, i === 7 ? '水彩' : '油画'], workDate: '2026-12-01', rowVersion: 1,
  }));
  const { nodes, document } = setup(photos, { recommendations: facets({ '水彩': 'style', '油画': 'style' }) });
  await tick();
  const rail = () => nodes.tags.children.map(btn => btn.dataset.tag);
  const order = rail();
  nodes.findTags.onclick();
  assert.equal(option(nodes, '图7'), undefined);
  await option(nodes, '水彩').click();
  assert.deepEqual(rail(), order);
  assert.equal(option(nodes, '图7').lastChild.textContent, 1);
  assert.equal(option(nodes, '图0').classList.contains('no-match'), true);
  option(nodes, '图0').focus();
  await option(nodes, '图0').click();
  assert.equal(document.activeElement, option(nodes, '图0'));
  assert.equal(nodes.empty.hidden, false);
  assert.equal(option(nodes, '图0').classList.contains('no-match'), false);
  assert.deepEqual(rail(), order);
});

test('来源、原始签和主题合计 30 项，满额仍可换来源或取消', async () => {
  const tags = Array.from({ length: 29 }, (_, i) => '签' + i);
  const photos = ['Codex', 'Antigravity'].map((source, i) => ({
    assetId: 'p' + i, tags: [...tags, source], topics: ['decor'], workDate: '2026-12-01', rowVersion: 1,
  }));
  const { nodes, requests } = setup(photos, { recommendations: facets({ Codex: 'source', Antigravity: 'source' }) });
  await tick();
  nodes.findTags.onclick();
  option(nodes, 'content', 'more').click();
  for (const name of tags) await option(nodes, name).click();
  await option(nodes, 'Codex').click();
  const before = requests.length;
  await option(nodes, 'decor', 'topic').click();
  assert.equal(requests.length, before);
  assert.match(nodes.notice.textContent, /30/);
  await option(nodes, 'Antigravity').click();
  assert.deepEqual(requests.at(-1).tag, [...tags, 'Antigravity']);
  await active(nodes, tags[0]).click();
  await option(nodes, 'decor', 'topic').click();
  assert.deepEqual(requests.at(-1).topics, ['decor']);
});

test('右键图标按本机账号记住，顶栏与筛选共用，自动恢复且不写照片', async () => {
  const data = new Map();
  const storage = { getItem: k => data.get(k), setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k) };
  const photos = [{ assetId: 'a', tags: ['角色设计', '熊'], workDate: '2026-01-01', rowVersion: 1 }];
  const start = (owner, store = storage) => setup(photos, { owner, storage: store,
    recommendations: () => ({ suggested: ['角色设计', '熊'], related: [] }) });
  const env = start('one');
  await tick();
  const { nodes, calls } = env;
  const evt = { preventDefault() {} };
  assert.equal(env.tagStyle('熊').art, 'bear');
  assert.equal(env.tagStyle('角色设计').art, 'cat');
  nodes.findTags.onclick();
  option(nodes, '角色设计').oncontextmenu(evt);
  nodes.iconChoices.children[0].onclick();
  assert.equal(env.tagStyle('角色设计').art, 'bear');
  assert.equal(nodes.tags.children[1].innerHTML, option(nodes, '角色设计').innerHTML);
  assert.equal(nodes.tagFinder.hidden, false);
  assert.equal(nodes.tagIcons.hidden, true);
  assert.deepEqual(calls.map(c => c[0]), ['list']);
  const reopened = start('one'), other = start('two');
  await tick();
  assert.equal(reopened.tagStyle('角色设计').art, 'bear');
  assert.equal(other.tagStyle('角色设计').art, 'cat');
  reopened.nodes.tags.children[1].oncontextmenu(evt);
  reopened.nodes.iconChoices.children.at(-1).onclick();
  assert.equal(reopened.tagStyle('角色设计').art, 'cat');
  assert.equal(data.size, 0);
  const failed = start('one', { getItem: () => 'bad', setItem() { throw Error(); } });
  await tick();
  failed.nodes.tags.children[1].oncontextmenu(evt);
  failed.nodes.iconChoices.children[0].onclick();
  assert.equal(failed.tagStyle('角色设计').art, 'cat');
  assert.match(failed.nodes.notice.textContent, /没能记住/);
});

test('照片墙字标可拖动和双击，窄窗胶带条、时间按钮与手绘叉不触发拖窗', async () => {
  const { nodes, document, doubearPhotos, ui } = setup([]);
  await tick();
  const bar = document.querySelector('.wall-bar'), events = [];
  bar.setPointerCapture = id => events.push(['capture', id]);
  doubearPhotos.drag = (x, y) => events.push(['drag', x, y]);
  doubearPhotos.toggleMaximize = () => events.push('maximize');
  doubearPhotos.close = () => events.push('close');
  function gesture(selector, y) {
    const target = { closest: s => s.split(/,\s*/).includes(selector) };
    bar.onpointerdown({ button: 0, pointerId: 1, screenX: 620, screenY: y, clientX: 620, clientY: y, target });
    bar.onpointermove({ pointerId: 1, screenX: 630, screenY: y });
    bar.onlostpointercapture();
    bar.ondblclick({ target });
  }
  for (const target of ['button', '.period', '#tags']) gesture(target, 65);
  assert.deepEqual(events, []);
  gesture('.brand-mark', 23);
  assert.deepEqual(events, [['capture', 1], ['drag', .5, 23], 'maximize']);
  ui.set('en');
  assert.equal(nodes.brandName.textContent, 'YouBear');
  assert.equal(nodes.close.attrs['aria-label'], 'Close Photo Wall');
  ui.set('zh-CN');
  assert.equal(nodes.brandName.textContent, '有熊');
  await nodes.close.onclick();
  assert.equal(events.at(-1), 'close');
});

test('照片墙原图显示保存中和结果，取消收起，翻页不串提示', async () => {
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
  const gate = Promise.withResolvers();
  let writes = 0;
  doubearPhotos.saveImage = () => { writes++; return gate.promise; };
  const pending = nodes.saveOriginal.onclick();
  assert.equal(nodes.saveError.hidden, false);
  assert.equal(nodes.saveError.textContent, '正在保存…');
  assert.ok(nodes.saveOriginal.disabled);
  await nodes.saveOriginal.onclick();
  assert.equal(writes, 1);
  gate.resolve({ ok: true });
  await pending;
  assert.equal(nodes.saveError.textContent, '已保存');
  assert.equal(nodes.saveOriginal.disabled, false);
  doubearPhotos.saveImage = async () => ({ ok: false });
  await nodes.saveOriginal.onclick();
  assert.equal(nodes.saveError.hidden, false);
  assert.equal(nodes.saveError.dataset.msg, 'photo.developFailed');
  const late = Promise.withResolvers();
  doubearPhotos.saveImage = () => late.promise;
  const last = nodes.saveOriginal.onclick();
  await nodes.earlier.onclick();
  late.resolve({ ok: true });
  await last;
  assert.ok(nodes.saveError.hidden);
  assert.equal(nodes.saveOriginal.disabled, false);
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

test('照片墙预加载仅暴露只读 notePairLocale 桥，不传事件对象', () => {
  const preload = fs.readFileSync(path.join(__dirname, 'photo-preload.cjs'), 'utf8');
  assert.match(preload, /contextBridge\.exposeInMainWorld\('notePairLocale',\s*\{/);
  assert.match(preload, /initial:\s*ipcRenderer\.sendSync\('language:get'\)/);
  assert.match(preload, /onChange:\s*update\s*=>\s*\{\s*ipcRenderer\.on\('language:changed',\s*\(_,\s*locale\)\s*=>\s*update\(locale\)\);\s*\}/);
  assert.match(preload, /contextBridge\.exposeInMainWorld\('doubearPhotos'/);
});

test('照片墙双语：空墙、单双张、超 60 张翻页、闰日跨年印章、保留字与分类正则', async () => {
  // 空墙
  const empty = setup([], { locale: 'en', bytes: 0 });
  await tick();
  assert.equal(empty.document.title, 'NotePair · Photo Wall');
  assert.equal(empty.nodes.hint.textContent, 'Images from your board and sketchboards appear here.');
  assert.equal(empty.nodes.space.children[0], '0 photos · 0 KB');

  // 65 张跨年与闰日照片，验证翻页、单复数、印章与 dateTime
  const photos = [
    { assetId: 'p-2026', workDate: '2026-01-01', tags: ['All', '配色'], rowVersion: 1, labelText: '雨后的花市' },
    { assetId: 'p-2025', workDate: '2025-12-31', tags: ['All photos'], rowVersion: 1, labelDate: '2025/12/31' },
    { assetId: 'p-leap', workDate: '2024-02-29', tags: ['海边超长标签测试名字一共二十'], rowVersion: 1 },
    ...Array.from({ length: 62 }, (_, i) => ({
      assetId: `p-${i}`,
      workDate: '2024-02-28',
      tags: [],
      rowVersion: 1,
    })),
  ];
  const env = setup(photos, { locale: 'en', bytes: 2 * 1024 * 1024 });
  await tick();
  assert.equal(env.nodes.space.children[0], '65 photos · 2.0 MB');
  assert.equal(env.nodes.number.textContent, '1 / 2');
  assert.equal(env.nodes.tags.children[0].children[0].textContent, 'All photos');
  assert.equal(env.nodes.tags.children[1].children[0].textContent, 'All', '真实标签 All 可独立显示');
  assert.equal(env.nodes.tags.children[2].children[0].textContent, '配色');
  assert.equal(env.nodes.tags.children[3].children[0].textContent, 'All photos', '真实标签 All photos 可独立显示');
  assert.equal(env.nodes.tags.children[0].title, 'All photos · 65 photos');
  assert.equal(env.nodes.tags.children[1].title, 'All · 1 photo');

  // 印章日期检查（闰日 + 跨年）
  const stamps = env.nodes.dates.querySelectorAll('time.ll-imprint');
  assert.equal(stamps[0].dateTime, '2026-01-01');
  assert.equal(stamps[0].children[1].textContent, 'Jan 1');
  assert.equal(stamps[0].children[2].textContent, 'Thu');
  assert.equal(stamps[1].dateTime, '2025-12-31');
  assert.equal(stamps[1].children[1].textContent, 'Dec 31');
  assert.equal(stamps[2].dateTime, '2024-02-29');
  assert.equal(stamps[2].children[1].textContent, 'Feb 29');
  assert.equal(stamps[2].children[2].textContent, 'Thu');

  // 切到年视图，再切中文，印章就地刷新且 dateTime 不变
  env.units[2].onclick();
  assert.equal(env.nodes.dates.querySelectorAll('time.ll-imprint')[0].children[0].textContent, 'Year');
  const all = env.nodes.tags.children[0], real = env.nodes.tags.children[3];
  real.focus();
  env.ui.set('zh-CN');
  assert.equal(env.nodes.tags.children[0], all);
  assert.equal(env.nodes.tags.children[3], real);
  assert.equal(real.lastChild.textContent, 'All photos');
  assert.equal(real.title, 'All photos · 1 张');
  assert.equal(all.lastChild.textContent, '全部');
  assert.equal(env.nodes.dates.querySelectorAll('time.ll-imprint')[0].children[0].textContent, '年');
  assert.equal(env.nodes.dates.querySelectorAll('time.ll-imprint')[0].dateTime, '2026');
  assert.equal(env.nodes.space.children[0], '65 张 · 2.0 MB');

  // 英文下保留字仍为「全部」，允许 All / All photos / 中文标签
  env.ui.set('en');
  assert.deepEqual({ ...env.tagStyle('配色') }, { art: 'palette', color: '#8dcbb1' });
  env.nodes.newName.value = '全部';
  assert.equal(env.addChoice(), false);
  env.nodes.newName.value = 'All';
  assert.equal(env.addChoice(), true);
  env.nodes.newName.value = 'All photos';
  assert.equal(env.addChoice(), true);
  env.nodes.newName.value = '海边';
  assert.equal(env.addChoice(), true);

  // 翻到第 2 页，检查切换语言不重置页码、筛选、滚动、选中、草稿、预览，且零 API 调用
  await env.nodes.next.onclick();
  assert.equal(env.nodes.number.textContent, '2 / 2');
  env.nodes.scroll.scrollTop = 320;
  env.cards.get('p-57').onclick({});
  env.nodes.label.onclick();
  env.nodes.newName.value = '雨后的花市';
  const callsBefore = env.calls.length;

  env.ui.set('zh-CN');
  assert.equal(env.nodes.number.textContent, '2 / 2');
  assert.equal(env.nodes.scroll.scrollTop, 320);
  assert.equal(env.picked.size, 1);
  assert.equal(env.nodes.newName.value, '雨后的花市');
  assert.equal(env.nodes.tagTitle.textContent, '给 1 张相纸贴签');
  assert.equal(env.calls.length, callsBefore, '切换语言零 API 调用');

  env.ui.set('en');
  assert.equal(env.nodes.tagTitle.textContent, 'Tag 1 photo');
  assert.equal(env.nodes.newName.value, '雨后的花市');
  assert.equal(env.calls.length, callsBefore);
});

test('同名 All photos 标签与总墙分开筛选，切换语言保留筛选和标签焦点', async () => {
  const env = setup([
    { assetId: 'a', workDate: '2024-02-29', tags: ['All photos'], rowVersion: 1 },
    { assetId: 'b', workDate: '2024-02-28', tags: ['All'], rowVersion: 1 },
  ], { locale: 'en' });
  await tick();
  const rail = env.nodes.tags;
  assert.equal(rail.children[0].getAttribute('aria-label'), 'All photos');
  assert.equal(rail.children[1].getAttribute('aria-label'), 'Filter by tag “All photos”');
  await rail.children[1].onclick();
  assert.deepEqual([...env.cards.keys()], ['a']);
  const selected = rail.children[1];
  selected.focus();
  const calls = env.calls.length;
  env.ui.set('zh-CN');
  assert.equal(rail.children[1], selected);
  assert.equal(selected.getAttribute('aria-pressed'), 'true');
  assert.equal(selected.getAttribute('aria-label'), '筛选标签「All photos」');
  assert.equal(env.calls.length, calls);
  await rail.children[0].onclick();
  assert.deepEqual([...env.cards.keys()], ['a', 'b']);
});

test('照片墙双语：原图 alt 状态、错误映射、贴签失败与删除取消/冲突/部分成功', async () => {
  const photos = [
    { assetId: 'p1', workDate: '2026-12-20', tags: ['海边'], rowVersion: 1, labelText: '雨后的花市' },
    { assetId: 'p2', workDate: '2026-12-20', tags: [], rowVersion: 1 },
  ];
  let failImage = false;
  const env = setup(photos, {
    locale: 'en',
    image: async () => (failImage ? '' : 'data:image/png;base64,AA=='),
    tag: async () => ({ status: 500 }),
    purge: async () => ({ status: 409, data: { removed: ['p1'] } }),
  });
  await tick();

  // 原图成功时不保留失败 alt
  env.cards.get('p1').ondblclick();
  await tick();
  assert.equal(env.nodes.original.alt, 'Original photo');
  env.ui.set('zh-CN');
  assert.equal(env.nodes.original.alt, '相纸原图');

  // 原图失败时显示失败 alt 并同步切换
  failImage = true;
  await env.nodes.later.onclick();
  assert.equal(env.nodes.original.alt, '原图暂时取不到');
  env.ui.set('en');
  assert.equal(env.nodes.original.alt, 'Original photo unavailable');
  assert.equal(env.nodes.saveOriginal.disabled, true);
  env.nodes.detail.close();

  // 贴签失败单数提示
  env.cards.get('p1').onclick({});
  env.nodes.label.onclick();
  env.nodes.choices.children[0].onclick();
  env.nodes.tagForm.onsubmit({ preventDefault() {} });
  await tick();
  assert.equal(env.nodes.notice.textContent, 'Couldn’t update all tags on 1 photo. Check and try again.');

  // 删除部分成功 + 409 冲突
  env.cards.get('p1').onclick({});
  env.cards.get('p2').onclick({ shiftKey: true });
  await env.nodes.trash.onclick();
  assert.equal(env.nodes.notice.textContent, 'Permanently deleted 1; kept 1 with unsynced changes or still in use.');
  env.ui.set('zh-CN');
  assert.equal(env.nodes.notice.textContent, '已撕掉 1 张；另有 1 张改动未同步或仍被引用，已保留。');

  // 列表错误映射不泄漏原始中文
  for (const [status, expected] of [
    [404, 'Photo Wall isn’t available on this host yet. Update the host and try again.'],
    [401, 'Sign in again to view Photo Wall.'],
    [500, 'Couldn’t reach the host. Try again later.'],
  ]) {
    const errEnv = setup([], {
      locale: 'en',
      list: async () => ({ status, data: { error: '这是主机返回的原始中文错误' } }),
    });
    await tick();
    assert.equal(errEnv.nodes.hint.textContent, expected);
    assert.doesNotMatch(errEnv.nodes.hint.textContent, /[\u4e00-\u9fff]/);
  }
});

test('照片墙单选不显批量条、多选切 is-multi 并收起更多菜单', async () => {
  const photos = [
    { assetId: 'p1', workDate: '2026-12-20', tags: ['配色'], rowVersion: 1 },
    { assetId: 'p2', workDate: '2026-12-20', tags: [], rowVersion: 1 },
  ];
  const { nodes, cards, picked } = setup(photos);
  await tick();
  const c1 = cards.get('p1');
  const c2 = cards.get('p2');

  // 单选 1 张：不进 is-multi，不显底部 #tools
  c1.onclick({});
  assert.equal(picked.size, 1);
  assert.equal(c1.getAttribute('aria-pressed'), 'true');
  assert.equal(nodes.wall.classList.contains('is-multi'), false);
  assert.equal(nodes.tools.hidden, true);

  // 打开单卡「⋯」菜单后，多选第 2 张会自动收起「⋯」并露出 #tools
  c1._moreBtn.onclick({ stopPropagation() {} });
  assert.equal(c1.classList.contains('menu-open'), true);
  c2.onclick({});
  assert.equal(picked.size, 2);
  assert.equal(nodes.wall.classList.contains('is-multi'), true);
  assert.equal(nodes.tools.hidden, false);
  assert.equal(c1.classList.contains('menu-open'), false);
  assert.equal(c1._moreBtn.getAttribute('aria-expanded'), 'false');
});

test('照片墙卡片迷你标签点击筛选不改变勾选，⋯ 看原图收回后保留展开（方案 B）', async () => {
  const photos = [
    { assetId: 'p1', workDate: '2026-12-20', tags: ['配色', '插画', '角色', '海边'], rowVersion: 1 },
    { assetId: 'p2', workDate: '2026-12-20', tags: [], rowVersion: 1 },
  ];
  const { nodes, cards, picked, ui } = setup(photos);
  await tick();
  const c1 = cards.get('p1');

  // 最多显示 3 个标签 + 1 个 +N 溢出角标
  assert.equal(c1._tagsBox.children.length, 4);
  assert.equal(c1._tagsBox.children[0].textContent, '配色');
  assert.equal(c1._tagsBox.children[3].textContent, '+1');

  // 从「⋯」打开原图并收回，「⋯」菜单保持展开
  c1._moreBtn.onclick({ stopPropagation() {} });
  assert.equal(c1.classList.contains('menu-open'), true);
  c1._menuItems.view.onclick({ stopPropagation() {} });
  await tick();
  assert.equal(nodes.detail.open, true);
  nodes.detail.close();
  nodes.detail.onclose?.();
  assert.equal(nodes.detail.open, false);
  assert.equal(c1.classList.contains('menu-open'), true);

  // 点击迷你标签筛选，不选中卡片
  c1._tagsBox.children[0].onclick({ stopPropagation() {} });
  await tick();
  assert.equal(picked.size, 0);
  assert.deepEqual([...cards.keys()], ['p1']);

  // 实时切语言刷新卡片菜单和迷你标签提示，零新增 API 错误
  ui.set('en');
  assert.equal(cards.get('p1')._menuItems.view.lastChild.textContent, 'View original');
  assert.equal(cards.get('p1')._menuItems.untag.hidden, false);
  assert.equal(cards.get('p1')._moreBtn.title, 'More actions');
});

test('照片墙单卡 ⋯ → 贴标签以非模态浮盘打开并就地更新卡片迷你标签', async () => {
  const photos = [
    { assetId: 'p1', workDate: '2026-12-20', tags: [], rowVersion: 1 },
    { assetId: 'p2', workDate: '2026-12-20', tags: ['配色'], rowVersion: 1 },
  ];
  const { nodes, cards, picked } = setup(photos);
  await tick();
  const c1 = cards.get('p1');
  assert.equal(c1._tagsBox.hidden, true);
  assert.equal(nodes.editor.hidden, true);

  // 未勾选状态直接从「⋯」点「贴标签」
  c1._moreBtn.onclick({ stopPropagation() {} });
  c1._menuItems.tag.onclick({ stopPropagation() {} });
  assert.equal(c1.classList.contains('menu-open'), false);
  assert.equal(nodes.editor.hidden, false);
  assert.equal(nodes.editor.open, true);
  assert.equal(nodes.tagTitle.textContent, '给 1 张相纸贴签');
  assert.equal(picked.size, 0);

  // 选上「配色」并提交（rowVersion 不变），卡片迷你标签就地显现
  nodes.choices.children[0].onclick();
  nodes.tagForm.onsubmit({ preventDefault() {} });
  await tick();
  assert.equal(nodes.editor.hidden, true);
  assert.equal(nodes.editor.open, false);
  assert.deepEqual(photos[0].tags, ['配色']);
  assert.equal(c1._tagsBox.hidden, false);
  assert.equal(c1._tagsBox.children[0].textContent, '配色');
});

test('照片墙首次等待、失败重试和单张缩图就绪互相独立，旧缩图不再显示', async () => {
  const requests = [];
  const { nodes, ui, cards } = setup([], { list: () => new Promise(resolve => requests.push(resolve)) });
  assert.equal(nodes.empty.hidden, true);
  assert.equal(nodes.wall.dataset.loaded, undefined);
  ui.set('en');
  assert.equal(requests.length, 1);
  requests.shift()({ status: 503 });
  await tick();
  assert.equal(nodes.retry.hidden, false);
  assert.equal(nodes.empty.hidden, false);
  nodes.retry.onclick();
  assert.equal(nodes.empty.hidden, true);
  const items = ['p1', 'p2'].map(assetId => ({ assetId, workDate: '2026-12-18', rowVersion: 1, tags: [] }));
  requests.shift()({ status: 200, data: { items, total: 2, count: 2, bytes: 100, tags: [] } });
  await tick();
  assert.equal(nodes.wall.dataset.loaded, 'true');
  const image = id => cards.get(id).children.find(node => node.classList?.contains('picture')).children[0];
  const a = image('p1'), b = image('p2');
  Object.assign(a, { naturalWidth: 100, naturalHeight: 80, near: true, isConnected: true });
  a.onload();
  assert.equal(a.classList.contains('ready'), true);
  assert.equal(b.classList.contains('ready'), false);
  Object.assign(b, { naturalWidth: 100, naturalHeight: 80, near: true, isConnected: false });
  b.onload();
  assert.equal(b.classList.contains('ready'), false);
  nodes.refresh.onclick();
  assert.equal(image('p1'), a);
  assert.equal(nodes.wallLoading.children.length, 0);
  requests.shift()({ status: 503 });
  await tick();
  assert.equal(image('p1'), a);
});

test('首批缩图慢时把提示留在第一张空相纸；较晚的旧页不抢先结束，任一张就绪就让开', async () => {
  const photos = ['p1', 'p2'].map(assetId => ({ assetId, workDate: '2026-12-18', rowVersion: 1, tags: [] }));
  const timers = new Set();
  const { nodes, cards, ui, units, calls } = setup(photos, {
    setTimeout(fn, delay) { const timer = { fn, delay }; timers.add(timer); return timer; },
    clearTimeout(timer) { timers.delete(timer); },
  });
  await tick();
  const picture = id => cards.get(id).children.find(node => node.classList?.contains('picture'));
  const first = picture('p1');
  assert.equal(first.children[1], nodes.wallLoading);
  const slow = [...timers].find(t => t.delay === 360);
  assert.ok(slow);
  slow.fn();
  assert.equal(nodes.wallLoading.children[0].textContent, '正在翻相纸…');
  ui.set('en');
  assert.equal(nodes.wallLoading.children[0].textContent, 'Loading photos…');
  units[1].onclick();
  assert.notEqual(picture('p1'), first);
  assert.equal(picture('p1').children[1], nodes.wallLoading);
  const ready = (node, isConnected) => {
    Object.assign(node, { naturalWidth: 100, naturalHeight: 80, near: true, isConnected });
    node.onload();
  };
  ready(first.children[0], false);
  assert.equal(nodes.wallLoading.children.length, 2);
  ready(picture('p2').children[0], true);
  assert.equal(nodes.wallLoading.children.length, 0);
  assert.equal(nodes.scroll.children.at(-1), nodes.wallLoading);
  assert.equal(calls.filter(([name]) => name === 'list').length, 1);
});

test('首张缩图失败时清理等待态，保留错误提示和已排好的相纸', async () => {
  const { cards, nodes } = setup([{ assetId: 'missing', workDate: '2026-12-20', rowVersion: 1, tags: [] }]);
  await tick();
  const picture = cards.get('missing').children.find(node => node.classList?.contains('picture'));
  const img = picture.children[0];
  Object.assign(img, { isConnected: true, near: true });
  img.onerror();
  assert.ok(picture.classList.contains('missing'));
  assert.equal(nodes.wallLoading.children.length, 0);
  assert.equal(nodes.scroll.children.at(-1), nodes.wallLoading);
  assert.equal(cards.size, 1);
});
