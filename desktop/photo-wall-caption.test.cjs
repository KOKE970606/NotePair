const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { create } = require('../assets/looseleaf/language.js');

const tick = () => new Promise(resolve => setImmediate(resolve));
const monday = '2026-01-05', friday = '2026-01-09';
const longText = ('雨后花市 Rain ' + '墙'.repeat(40) + '\n').repeat(12) + '  末尾空白  ';

function photo(extra = {}) {
  return {
    assetId: 'photo-friday', workDate: friday, noteId: null, rowVersion: 7, captionVersion: 7,
    labelText: '桥边', tags: [], copies: 1, ...extra,
  };
}

function setup(photos, options = {}) {
  const read = file => fs.readFileSync(path.join(__dirname, file), 'utf8');
  const html = read('photo-wall.html');
  const calls = [];
  const listeners = { window: {}, document: {} };
  const ui = create(options.locale || 'zh-CN');
  vm.runInNewContext(read('photo-words.js'), { NotePair: ui });
  let active = null;

  const matchSel = (node, selector) => selector.split(',').map(s => s.trim()).some(part => {
    if (part.startsWith('#')) return node.id === part.slice(1) || node.attrs?.id === part.slice(1);
    if (part.startsWith('.')) return node.classList?.contains(part.slice(1));
    return node.tagName === part.toUpperCase();
  });

  const element = (tag = 'div') => {
    const node = {
      tagName: String(tag).toUpperCase(),
      id: '',
      children: [],
      parent: null,
      dataset: {},
      attrs: {},
      title: '',
      hidden: false,
      disabled: false,
      readOnly: false,
      open: false,
      value: '',
      spellcheck: true,
      autocomplete: '',
      tabIndex: -1,
      selectionStart: 0,
      selectionEnd: 0,
      scrollHeight: 36,
      scrollTop: 0,
      scrollLeft: 0,
      scrollWidth: 0,
      clientWidth: 1140,
      offsetHeight: 202,
      offsetWidth: 180,
      style: { setProperty(k, v) { this[k] = v; }, getPropertyValue(k) { return this[k]; } },
      _listeners: {},
      contains(el) {
        if (el === this) return true;
        return this.children.some(child => child === el || child.contains?.(el));
      },
      classList: {
        _set: new Set(),
        add(...names) { for (const n of names) this._set.add(n); },
        remove(...names) { for (const n of names) this._set.delete(n); },
        toggle(n, force) { const next = force === undefined ? !this._set.has(n) : !!force; if (next) this._set.add(n); else this._set.delete(n); return next; },
        contains(n) { return this._set.has(n); },
      },
      get className() { return [...this.classList._set].join(' '); },
      set className(val) { this.classList._set = new Set(String(val || '').split(/\s+/).filter(Boolean)); },
      get textContent() { return this._text ?? this.children.map(c => c.textContent || '').join(''); },
      set textContent(val) { this._text = String(val ?? ''); this.children = []; },
      get lastChild() { return this.children.at(-1) || this._lastChild || (this._lastChild = element('span')); },
      get firstChild() { return this.children[0] || { after: el => this.append(el) }; },
      insertAdjacentHTML() {},
      setAttribute(name, value) {
        const s = String(value);
        this.attrs[name] = s;
        if (name === 'id') this.id = s;
        if (name === 'title') this.title = s;
        if (name.startsWith('data-')) this.dataset[name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())] = s;
      },
      getAttribute(name) { return Object.hasOwn(this.attrs, name) ? this.attrs[name] : null; },
      removeAttribute(name) { delete this.attrs[name]; if (name === 'src') delete this.src; },
      addEventListener(type, fn) { (this._listeners[type] ||= []).push(fn); },
      dispatch(type, event = {}) {
        const e = { type, target: this, currentTarget: this, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.cancelBubble = true; }, ...event };
        for (const fn of this._listeners[type] || []) fn(e);
        return e;
      },
      focus() { active = node; node._focused = true; },
      blur() { if (active === node) active = null; node.dispatch('blur'); },
      setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; },
      append(...items) {
        this._text = undefined;
        for (const item of items) {
          if (item && typeof item === 'object') item.parent = this;
          this.children.push(item);
        }
      },
      replaceChildren(...items) {
        this._text = undefined;
        this.children = [];
        this.append(...items);
      },
      closest(selector) {
        let cur = this;
        while (cur) {
          if (matchSel(cur, selector)) return cur;
          cur = cur.parent;
        }
        return null;
      },
      querySelector(selector) { return this.querySelectorAll(selector)[0] || null; },
      querySelectorAll(selector) {
        const out = [];
        const walk = n => {
          if (n !== this && matchSel(n, selector)) out.push(n);
          for (const c of n.children || []) walk(c);
        };
        walk(this);
        if (selector === 'figcaption') return this._figcaption ? [this._figcaption] : out;
        if (selector === 'figure') return this._figure ? [this._figure] : out;
        if (selector === '.save') return [this._save || (this._save = element('button'))];
        if (selector === '.dismiss') return [this._dismiss || (this._dismiss = element('button'))];
        return out;
      },
      scrollIntoView() {},
      scrollTo(x, y) { this.scrollTop = y ?? 0; this.scrollLeft = x ?? 0; },
      remove() { this.removed = true; },
      showModal() { this.open = true; },
      close() { this.open = false; this.onclose?.(); },
      getBoundingClientRect() { return { left: 0, top: 0, right: 180, bottom: 80, width: 180, height: 80 }; },
    };
    if (String(tag).toLowerCase() === 'textarea') node.scrollHeight = 48;
    return node;
  };

  const nodes = Object.fromEntries([...html.matchAll(/ id="([^"]+)"/g)].map(([, id]) => {
    const node = element();
    node.id = id;
    return [id, node];
  }));
  nodes.tagFinder.hidden = nodes.tagIcons.hidden = true;
  nodes.detail.querySelector = selector => {
    if (selector === 'figcaption') return nodes.detail._figcaption || (nodes.detail._figcaption = element('figcaption'));
    if (selector === 'figure') return nodes.detail._figure || (nodes.detail._figure = element('figure'));
    if (selector === '.dismiss') return nodes.detail._dismiss || (nodes.detail._dismiss = element('button'));
    return element().querySelector(selector);
  };
  const dialogs = [nodes.detail, nodes.guide];
  const units = ['day', 'month', 'year'].map(unit => {
    const btn = element('button');
    btn.dataset.unit = unit;
    return btn;
  });
  const bar = element('header');
  const document = {
    title: '',
    get activeElement() { return active; },
    getElementById: id => nodes[id],
    createElement: tag => element(tag),
    fonts: { ready: Promise.resolve() },
    querySelector: s => s === 'dialog[open]' ? dialogs.find(el => el.open) : s === '.wall-bar' ? bar : element(),
    querySelectorAll: s => s === 'dialog' ? dialogs : s === '[data-unit]' ? units : [],
    body: element('body'),
  };

  const store = photos.map(item => ({ ...item }));
  let firstCaption = options.firstCaption;
  const doubearPhotos = {
    onChanged(fn) { doubearPhotos._changed = fn; },
    async image(id, full) {
      calls.push(['image', id, full]);
      if (options.image) return options.image(id, full);
      return 'data:image/png;base64,AA==';
    },
    async saveImage(id) { calls.push(['save', id]); return { ok: true, canceled: true }; },
    async list({ tag, cursor, date }) {
      calls.push(['list', tag, cursor, date]);
      if (options.list) return options.list({ tag, cursor, date, store });
      const filters = Array.isArray(tag) ? tag : tag ? [tag] : [];
      const filtered = store.filter(item => (!date || item.workDate === date) && filters.every(t => item.tags.includes(t)));
      return {
        status: 200,
        data: {
          ownerId: options.owner || 'demo', scope: 'wall', today: friday, date,
          items: structuredClone(filtered), total: filtered.length, count: store.length,
          bytes: 8192, nextCursor: null, tags: [],
        },
      };
    },
    async tag() { return { status: 200 }; },
    async purge() { return { status: 200, data: { canceled: true } }; },
    async caption(id, baseRow, captionVersion, labelText) {
      calls.push(['caption', id, baseRow, captionVersion, labelText]);
      // 只挂起第一次请求。放行后未指定错误就走下方真实的双版本检查。
      if (firstCaption) {
        const pending = firstCaption;
        firstCaption = null;
        const failure = await pending;
        if (failure) return failure;
      }
      if (options.caption) return options.caption(id, baseRow, captionVersion, labelText, store);
      const row = store.find(item => item.assetId === id && item.rowVersion === baseRow && item.captionVersion === captionVersion)
        || store.find(item => item.assetId === id);
      if (!row || !Number.isSafeInteger(row.captionVersion)) return { status: 501, data: {} };
      if (row.rowVersion !== baseRow || row.captionVersion !== captionVersion) return { status: 409, data: {} };
      const changed = labelText !== (row.labelText || '');
      if (changed) {
        row.labelText = labelText;
        row.captionVersion += 1;
        if (row.noteId == null) row.rowVersion += 1;
      }
      return {
        status: 200,
        data: {
          ok: true, ownerId: options.owner || 'demo', assetId: row.assetId, workDate: row.workDate,
          noteId: row.noteId ?? null, rowVersion: row.rowVersion, captionVersion: row.captionVersion, labelText,
        },
      };
    },
    close() { calls.push(['close']); },
    drag() {},
    toggleMaximize() {},
  };

  const observer = class { observe() {} disconnect() {} unobserve() {} };
  const card = read('photo-card.js').replace(/^export /gm, '');
  const page = read('photo-wall.js').replace(/^import .*$/m, '');
  const scrollMock = { mounts: 0, updates: 0, mount() { this.mounts++; }, update() { this.updates++; }, destroy() {} };
  const windowObj = {
    doubearPhotos, NotePair: ui, PaperScroll: scrollMock, localStorage: { getItem() { return '[]'; }, setItem() {}, removeItem() {} },
    addEventListener(type, fn) { (listeners.window[type] ||= []).push(fn); },
    matchMedia: () => ({ matches: true }),
  };
  const exported = vm.runInNewContext(read('paper-loading.js') + '\n' + card + '\n' + page +
    '\n({ cards, picked, startCaptionEdit, finishCaption, cancelCaption, state: () => ({ captionEdit, page, busy }) })', {
    document, PaperScroll: scrollMock, window: windowObj, globalThis: { NotePair: ui },
    Intl, Date, Math, Number, String, Array, Object, Map, Set, Error, Promise, JSON, RegExp,
    innerWidth: 1240, IntersectionObserver: observer, ResizeObserver: observer,
    requestAnimationFrame() {}, setTimeout: (fn, delay) => { if (!delay) queueMicrotask(fn); return 1; }, clearTimeout() {},
  });

  const fire = (type, event) => { for (const fn of listeners.window[type] || []) fn(event); };
  return { nodes, calls, units, doubearPhotos, ui, document, store, scrollMock, fire, windowObj, ...exported };
}

async function openCaption(env, id) {
  const card = env.cards.get(id);
  await card._captionBox.onclick({ detail: 1, stopPropagation() {} });
  await tick();
  return card._captionBox;
}

async function delayedDraft(item = photo(), ...others) {
  const pending = Promise.withResolvers();
  const env = setup([item, ...others], { firstCaption: pending.promise });
  await tick();
  const box = await openCaption(env, item.assetId);
  const input = box.children[0];
  input.value = '第一稿';
  input.dispatch('input');
  const actions = () => env.calls.filter(([name]) => name === 'caption' || name === 'close');
  const submit = () => input.dispatch('keydown', { key: 'Enter', ctrlKey: true });
  return { env, box, input, actions, submit, release: pending.resolve };
}

function beforeUnload(env) {
  const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
  env.fire('beforeunload', event);
  return event.defaultPrevented;
}

test('两类来源、0 版可写、缺版只读，预览截字不回写', async () => {
  const standalone = photo({ labelText: longText });
  const board = photo({ assetId: 'board', noteId: 'sketch', captionVersion: 0, protected: true, labelText: '板图' });
  const legacy = photo({ assetId: 'legacy', labelText: '旧主机' });
  delete legacy.captionVersion;
  const env = setup([standalone, board, legacy]);
  await tick();
  const card = env.cards.get('photo-friday');
  assert.equal(card._captionBox._face.textContent, longText.slice(0, 400));
  assert.equal(card._item.labelText, longText);
  await openCaption(env, 'photo-friday');
  assert.equal(card._captionBox.children[0].value, longText);
  card._captionBox.children[0].value = longText + '改';
  await env.finishCaption();
  await tick();
  assert.deepEqual(env.calls.filter(c => c[0] === 'caption').at(-1), ['caption', 'photo-friday', 7, 7, longText + '改']);
  assert.equal(env.store[0].captionVersion, 8);
  assert.equal(env.store[0].rowVersion, 8);

  await openCaption(env, 'board');
  assert.equal(env.cards.get('board')._captionBox.children[1].textContent, '仅在照片墙显示');
  env.cards.get('board')._captionBox.children[0].value = '墙上新字';
  await env.finishCaption();
  await tick();
  assert.equal(env.store[1].captionVersion, 1);
  assert.equal(env.store[1].rowVersion, 7);
  assert.equal(env.calls.filter(c => c[0] === 'caption').length, 2);

  await env.cards.get('legacy')._captionBox.onclick({ detail: 1, stopPropagation() {} });
  await tick();
  assert.equal(env.cards.get('legacy')._captionBox._face.textContent, '旧主机');
  assert.equal(env.calls.filter(c => c[0] === 'caption').length, 2);
  assert.ok(env.scrollMock.mounts >= 1);
});

test('分日同图只改当前代表项，空串和多行按原文提交', async () => {
  const env = setup([
    photo({ assetId: 'same', workDate: friday, labelText: '周五原文', rowVersion: 4, captionVersion: 4 }),
    photo({ assetId: 'same-mon', workDate: monday, labelText: '周一原文', rowVersion: 2, captionVersion: 2 }),
  ], {
    list({ date, store }) {
      const items = date === monday ? store.filter(i => i.workDate === monday)
        : date === friday ? store.filter(i => i.workDate === friday)
        : store.filter(i => i.workDate === friday);
      return { status: 200, data: { ownerId: 'demo', scope: 'wall', today: friday, items: structuredClone(items),
        total: items.length, count: 2, bytes: 10, tags: [], nextCursor: null } };
    },
  });
  await tick();
  await openCaption(env, 'same');
  env.cards.get('same')._captionBox.children[0].value = '下雨前';
  await env.finishCaption();
  await tick();
  assert.equal(env.store.find(i => i.assetId === 'same').labelText, '下雨前');
  assert.equal(env.store.find(i => i.assetId === 'same-mon').labelText, '周一原文');

  env.nodes.wallDateInput.value = monday;
  await env.nodes.wallDateInput.onchange();
  await tick();
  await openCaption(env, 'same-mon');
  env.cards.get('same-mon')._captionBox.children[0].value = '  周一\n第二行  ';
  await env.finishCaption();
  await tick();
  assert.equal(env.store.find(i => i.assetId === 'same-mon').labelText, '  周一\n第二行  ');
  await openCaption(env, 'same-mon');
  env.cards.get('same-mon')._captionBox.children[0].value = '';
  await env.finishCaption();
  await tick();
  assert.equal(env.calls.filter(c => c[0] === 'caption').at(-1)[4], '');
  assert.equal(env.store.find(i => i.assetId === 'same').labelText, '下雨前');
});

test('候选、快捷键、失焦去重，未改和取消都不写', async () => {
  const env = setup([photo()]);
  await tick();
  const box = await openCaption(env, 'photo-friday');
  const input = box.children[0];
  input.dispatch('compositionstart');
  input.value = '桥边雨';
  env.fire('keydown', { key: 'Enter', ctrlKey: true, isComposing: true, preventDefault() {} });
  await env.finishCaption();
  assert.equal(env.calls.filter(c => c[0] === 'caption').length, 0);
  input.dispatch('compositionend');
  input.value = '桥边';
  await env.finishCaption();
  await tick();
  assert.equal(env.calls.filter(c => c[0] === 'caption').length, 0);

  await openCaption(env, 'photo-friday');
  env.cards.get('photo-friday')._captionBox.children[0].value = '新稿';
  env.fire('keydown', { key: 'Escape', preventDefault() {} });
  await tick();
  assert.equal(env.cards.get('photo-friday')._captionBox._face.textContent, '桥边');
  assert.equal(env.calls.filter(c => c[0] === 'caption').length, 0);

  await openCaption(env, 'photo-friday');
  const again = env.cards.get('photo-friday')._captionBox.children[0];
  again.value = '一次提交';
  const first = env.finishCaption();
  const second = env.finishCaption();
  await Promise.all([first, second]);
  await tick();
  assert.equal(env.calls.filter(c => c[0] === 'caption').length, 1);
});

test('切语言保留输入节点，409/410/断网留稿，刷新不改投', async () => {
  let mode = 'ok';
  const env = setup([photo({ labelText: '原稿' })], {
    caption(id, baseRow, captionVersion, labelText) {
      if (mode === 'conflict') return { status: 409, data: { error: '主机原文' } };
      if (mode === 'gone') return { status: 410, data: {} };
      if (mode === 'offline') return { status: 0, data: {} };
      return {
        status: 200,
        data: { ok: true, ownerId: 'demo', assetId: id, workDate: friday, noteId: null,
          rowVersion: baseRow + 1, captionVersion: captionVersion + 1, labelText },
      };
    },
  });
  await tick();
  await openCaption(env, 'photo-friday');
  const input = env.cards.get('photo-friday')._captionBox.children[0];
  input.value = '草稿还在';
  input.setSelectionRange(1, 3);
  const callsBefore = env.calls.length;
  env.ui.set('en');
  assert.equal(env.cards.get('photo-friday')._captionBox.children[0], input);
  assert.equal(input.value, '草稿还在');
  assert.equal(input.getAttribute('aria-label'), 'Photo caption');
  assert.equal(env.calls.length, callsBefore);
  env.ui.set('zh-CN');
  assert.equal(env.cards.get('photo-friday')._captionBox.children[0], input);

  mode = 'conflict';
  await env.finishCaption();
  await tick();
  assert.equal(input.value, '草稿还在');
  assert.match(env.cards.get('photo-friday')._captionBox.children.at(-1).children[0].textContent, /核对原文/);
  assert.equal(env.store[0].labelText, '原稿');

  mode = 'gone';
  await env.cards.get('photo-friday')._captionBox.children.at(-1).children[1].onclick({ stopPropagation() {} });
  await tick();
  assert.match(env.cards.get('photo-friday')._captionBox.children.at(-1).children[0].textContent, /不在了/);

  mode = 'offline';
  await env.cards.get('photo-friday')._captionBox.children.at(-1).children[1].onclick({ stopPropagation() {} });
  await tick();
  assert.match(env.cards.get('photo-friday')._captionBox.children.at(-1).children[0].textContent, /还没保存/);
  env.cards.get('photo-friday')._captionBox.children.at(-1).children[2].onclick({ stopPropagation() {} });
  await tick();
  assert.equal(env.cards.get('photo-friday')._captionBox._face.textContent, '原稿');
});

test('原图与卡片一致，保存不重下原图，迟到回执不写另一代表项', async () => {
  let release;
  const env = setup([photo({ labelText: '墙上' })], {
    caption(id, baseRow, captionVersion, labelText) {
      return new Promise(resolve => {
        release = () => resolve({
          status: 200,
          data: { ok: true, ownerId: 'demo', assetId: id, workDate: friday, noteId: null,
            rowVersion: baseRow + 1, captionVersion: captionVersion + 1, labelText },
        });
      });
    },
  });
  await tick();
  env.cards.get('photo-friday').ondblclick({});
  await tick();
  const imagesBefore = env.calls.filter(c => c[0] === 'image' && c[2] === true).length;
  await env.nodes.detail._captionBox.onclick({ detail: 1, stopPropagation() {} });
  await tick();
  env.nodes.detail._captionBox.children[0].value = '原图改过';
  const saving = env.finishCaption();
  await tick();
  env.doubearPhotos._changed?.();
  release();
  assert.equal(await saving, true);
  await tick();
  assert.equal(env.cards.get('photo-friday')._item.labelText, '原图改过');
  assert.equal(env.nodes.detail._captionBox._face.textContent, '原图改过');
  assert.equal(env.calls.filter(c => c[0] === 'image' && c[2] === true).length, imagesBefore);
  assert.equal(env.calls.filter(c => c[0] === 'caption').length, 1);
});

test('尖括号转全角，超限不截断，关闭前先保存', async () => {
  const env = setup([photo({ labelText: '' })]);
  await tick();
  await openCaption(env, 'photo-friday');
  const input = env.cards.get('photo-friday')._captionBox.children[0];
  input.value = 'a<b>c';
  input.dispatch('input');
  assert.equal(input.value, 'a＜b＞c');
  input.value = '字'.repeat(200_001);
  assert.equal(await env.finishCaption(), false);
  assert.equal(env.calls.filter(c => c[0] === 'caption').length, 0);
  assert.equal(input.value.length, 200_001);
  input.value = '可保存';
  await env.nodes.close.onclick();
  await tick();
  assert.equal(env.calls.filter(c => c[0] === 'caption').length, 1);
  assert.equal(env.calls.at(-1)[0], 'close');
});

test('Ctrl+Enter 保存时临时只读，迟到回执后保留新稿并按两类来源的最新版本续写', async () => {
  for (const item of [photo(), photo({ assetId: 'board', noteId: 'sketch', captionVersion: 0 })]) {
    const { env, box, input, actions, submit, release } = await delayedDraft(item);
    const first = ['caption', item.assetId, item.rowVersion, item.captionVersion, '第一稿'];
    assert.equal(submit().defaultPrevented, true);
    await tick();
    assert.equal(input.readOnly, true);
    assert.equal(input.disabled, false);
    // 只读拦截键盘输入，但脚本仍能直接写入 value，不一定有 input 事件。
    input.value = '下一稿\n保留空白  ';
    submit();
    assert.deepEqual(actions(), [first]);
    release();
    await tick();
    assert.equal(box.children[0], input);
    assert.equal(input.value, '下一稿\n保留空白  ');
    assert.equal(input.readOnly, false);
    assert.equal(env.cards.get(item.assetId)._item.labelText, '第一稿');
    assert.deepEqual(actions(), [first]);
    submit();
    await tick();
    assert.deepEqual(actions(), [first, ['caption', item.assetId, item.noteId ? 7 : 8, item.captionVersion + 1, '下一稿\n保留空白  ']]);
    assert.equal(box._face.textContent, '下一稿\n保留空白  ');
    assert.equal(env.store[0].captionVersion, item.captionVersion + 2);
    assert.equal(env.store[0].rowVersion, item.noteId ? 7 : 9);
  }
});

test('墙上关闭按钮等待正在保存的备注，失败中止关闭，明确重试才再次提交', async () => {
  const { env, box, input, actions, submit, release } = await delayedDraft();
  const first = ['caption', 'photo-friday', 7, 7, '第一稿'];
  submit();
  const closing = env.nodes.close.onclick();
  await tick();
  assert.deepEqual(actions(), [first]);
  release({ status: 0, data: {} });
  await closing;
  await tick();
  assert.deepEqual(actions(), [first]);
  assert.equal(box.children[0], input);
  assert.equal(input.value, '第一稿');
  assert.equal(input.readOnly, false);
  assert.equal(env.store[0].labelText, '桥边');
  const failure = box.querySelector('.caption-fail');
  assert.match(failure.textContent, /还没保存/);
  failure.querySelector('button').onclick({ stopPropagation() {} });
  await tick();
  assert.deepEqual(actions(), [first, first]);
  assert.equal(box._face.textContent, '第一稿');
  await env.nodes.close.onclick();
  assert.deepEqual(actions(), [first, first, ['close']]);
});

test('系统关闭在保存中和失败后都拦住原生关窗，保留草稿且不自动重试', async () => {
  const { env, input, box, actions, submit, release } = await delayedDraft();
  submit();
  await tick();
  assert.equal(beforeUnload(env), true);
  release({ status: 409, data: {} });
  await tick();
  assert.equal(beforeUnload(env), true);
  await tick();
  assert.deepEqual(actions(), [['caption', 'photo-friday', 7, 7, '第一稿']]);
  assert.equal(box.children[0], input);
  assert.equal(input.value, '第一稿');
  assert.equal(input.readOnly, false);
  assert.match(box.querySelector('.caption-fail').textContent, /核对原文/);
});

test('系统关闭触发保存，多次关窗只提交一次，成功后只通知主进程关闭一次', async () => {
  for (const alsoClickClose of [false, true]) {
    const { env, box, actions, release } = await delayedDraft();
    const first = ['caption', 'photo-friday', 7, 7, '第一稿'];
    assert.equal(beforeUnload(env), true);
    await tick();
    assert.equal(beforeUnload(env), true);
    if (alsoClickClose) env.nodes.close.onclick();
    await tick();
    assert.deepEqual(actions(), [first]);
    release();
    await tick();
    assert.equal(box._face.textContent, '第一稿');
    assert.deepEqual(actions(), [first, ['close']]);
    assert.equal(beforeUnload(env), false);
    await tick();
    assert.deepEqual(actions(), [first, ['close']]);
  }
});

test('冲突后失焦、点击空白和换图不重交同一稿，改字后可按原版本再次提交', async () => {
  const { env, box, input, actions, submit, release } = await delayedDraft(photo(), photo({ assetId: 'other' }));
  const first = ['caption', 'photo-friday', 7, 7, '第一稿'];
  submit();
  release({ status: 409, data: {} });
  await tick();
  input.blur();
  await tick();
  env.fire('pointerdown', { target: env.document.body });
  await tick();
  const other = await openCaption(env, 'other');
  assert.deepEqual(actions(), [first]);
  assert.equal(other.querySelector('textarea'), null);
  assert.equal(box.children[0], input);
  assert.equal(input.value, '第一稿');
  assert.match(box.querySelector('.caption-fail').textContent, /核对原文/);
  input.focus();
  input.value = '核对后的新稿';
  input.dispatch('input');
  input.blur();
  await tick();
  assert.deepEqual(actions(), [first, ['caption', 'photo-friday', 7, 7, '核对后的新稿']]);
  assert.equal(box._face.textContent, '核对后的新稿');
});
