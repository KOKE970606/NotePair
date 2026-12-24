const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = file => fs.readFileSync(path.join(__dirname, file), 'utf8');
const settle = () => new Promise(resolve => setImmediate(resolve));
const sent = Object.freeze({
  key: '999.999.999@2024-02-29', number: '999.999.999', major: '999.999', date: '2024-02-29',
  series: '原系列 & {date}', title: '<b>" & {label} 中文信 WXYZ',
  opening: '原文 —— 手账熊 <img> ' + 'W'.repeat(60),
  changes: Object.freeze(['🌱'.repeat(40), '<script> & $&', '—— NotePair']),
});
const draft = { key: '0.6.0@draft', number: '0.6.0', title: '', draft: true };
const old = { ...sent, key: '0.5.1@old', major: '0.5', number: '0.5.1', title: '旧信', date: '2023-12-31' };
const label = node => node.getAttribute('aria-label');
const text = (node, selector) => node.querySelector(selector).textContent;

// 只替换宿主、节点和动画时钟。实际页面里的语言入口、信纸、信堆和预览逻辑都用源码。
function page({ locale = 'en', calm = true, admin = false, state = null } = {}) {
  const animations = [], requests = [], receipts = [];
  class Element {
    children = [];
    attrs = {};
    style = { setProperty(k, v) { this[k] = v; } };
    dataset = {};
    value = '';
    hidden = false;
    events = {};
    classes = new Set();
    classList = {
      add: name => this.classes.add(name),
      remove: name => this.classes.delete(name),
      contains: name => this.classes.has(name),
      toggle: (name, on) => on ? this.classes.add(name) : this.classes.delete(name),
    };
    constructor(tag) { this.tag = tag; }
    set className(value) { this.classes = new Set(value.split(' ')); }
    set textContent(value) { this.content = value; this.children = []; }
    get textContent() { return this.content || ''; }
    setAttribute(key, val) {
      this.attrs[key] = String(val);
      if (key === 'class') this.className = val;
    }
    removeAttribute(key) { delete this.attrs[key]; }
    getAttribute(key) { return this.attrs[key]; }
    get firstChild() { return this.children[0]; }
    get childElementCount() { return this.children.length; }
    append(...nodes) { this.children.push(...nodes); }
    querySelectorAll(selector) {
      const match = node => selector.split(', ').some(part => part === node.tag ||
        (part === '[data-msg]' && node.dataset.msg) || (part === '[data-local]' && 'local' in node.dataset) ||
        (part.startsWith('.') && node.classes.has(part.slice(1))));
      return this.children.flatMap(child => [...(match(child) ? [child] : []), ...child.querySelectorAll(selector)]);
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0]; }
    addEventListener(name, fn) { (this.events[name] ??= []).push(fn); }
    emit(name, event = {}) {
      for (const fn of this.events[name] || []) fn({ preventDefault() {}, stopImmediatePropagation() {}, ...event });
    }
    focus() { document.activeElement = this; }
    getBoundingClientRect() { return { left: 10, top: 10, width: 250, height: 180 }; }
    get offsetHeight() { return 300; }
    animate() {
      const { promise, resolve } = Promise.withResolvers();
      const animation = { node: this, finished: promise, cancel() { this.done = true; resolve(); } };
      animations.push(animation);
      return animation;
    }
    getAnimations() { return animations.filter(anim => !anim.done && anim.node === this); }
  }
  const document = new Element('document');
  document.documentElement = new Element('html');
  document.createElement = tag => new Element(tag);
  document.createElementNS = (_, tag) => new Element(tag);
  const html = read(admin ? '../services/doubear/web/admin.html' : 'town.html');
  const nodes = {};
  for (const [, tag, id, rest] of html.matchAll(/<(\w+)[^>]*\bid="([^"]+)"([^>]*)>/g)) {
    if (!admin && !id.startsWith('letter')) continue;
    const node = nodes[id] = new Element(tag);
    node.hidden = /\bhidden\b/.test(rest);
    const msg = /data-msg="([^"]+)"/.exec(rest);
    if (msg) node.dataset.msg = msg[1];
    document.append(node);
  }
  document.getElementById = id => nodes[id];
  const events = new Element('window');
  const enqueue = (list, key) => {
    const request = Promise.withResolvers();
    list.push({ ...request, key });
    return request.promise;
  };
  const win = {
    document, state, town: true, floatId: null, navigator: { language: admin ? locale : 'zh-CN' },
    innerWidth: 760, innerHeight: 510, setTimeout, matchMedia: () => ({ matches: calm }),
    addEventListener: events.addEventListener.bind(events),
    doubearTown: { letters: () => enqueue(requests), letterRead: key => enqueue(receipts, key), feel: async () => ({}) },
  };
  if (!admin) win.notePairLocale = { initial: locale, onChange(fn) { win.language = fn; } };
  win.window = win;
  const ctx = vm.createContext(win);
  const run = (code, filename) => vm.runInContext(code, ctx, { filename });
  const scripts = [...html.matchAll(/<script[^>]* src="([^"?]+)/g)].map(m => m[1].replace(/^\/assets\//, '../assets/'));
  const shared = ['language', 'letter-words', 'letter'].map(name => '../assets/looseleaf/' + name + '.js');
  const expected = shared.concat(admin ? ['../assets/looseleaf/admin-words.js', '/web/admin.js'] : ['board-words.js', 'town-boot.js', 'letter-stack.js']);
  assert.deepEqual(scripts.filter(name => expected.includes(name)), expected);
  for (const file of scripts) {
    if (shared.includes(file) || file === '../assets/looseleaf/admin-words.js' || file === 'board-words.js' || file === 'letter-stack.js') run(read(file), file);
  }
  if (admin) {
    // 取正式表单代码，不引入登录、管理请求和启动。
    const source = read('../services/doubear/web/admin.js');
    const counts = new Map();
    document.querySelector = name => {
      if (!counts.has(name)) counts.set(name, new Element('small'));
      return counts.get(name);
    };
    document.body = new Element('body');
    run(source.slice(0, source.indexOf('async function api')) + 'let personal = false;', 'admin-bindings.js');
    run(source.slice(source.indexOf('const letterBox ='), source.indexOf('boot().catch(')), 'admin.js');
  }
  document.emit('DOMContentLoaded');
  const key = (key, isComposing = false) => document.emit('keydown', { key, isComposing });
  const login = (accountName = 'A', templateScope = accountName) => win.syncLetters({ accountName, templateScope });
  const finish = async () => {
    for (let i = 0; i < 10; i++) {
      await settle();
      const active = animations.filter(a => !a.done);
      if (!active.length) return;
      active.forEach(a => a.cancel());
    }
    assert.fail('动画没有结束');
  };
  return { ...nodes, document, win, run, requests, receipts, animations, login, key, finish,
    focus: () => events.emit('focus'), change: admin ? win.NotePair.set : win.language };
}

for (const locale of ['zh-CN', 'en']) {
  test('页眉显示运行版本，随包来信原位换稿，翻到管理员信仍保留原文 ' + locale, async () => {
    const p = page({ locale });
    const theme = { zh: '寄到你手边', en: 'Delivered to You' };
    const release = {
      key: 'release:0.7.2', date: '2026-12-24', number: '0.7.2',
      series: theme.zh, title: '小包裹', opening: '给你。', changes: ['拆开看看。'],
      en: { series: theme.en, title: 'A parcel', opening: 'For you.', changes: ['Open it.'] },
    };
    p.login();
    p.letters.emit('click');
    p.requests[0].resolve({ version: '0.7.4', theme, letters: [old, release] });
    await settle();
    const first = p.letterPile.firstChild;
    assert.equal(p.letterEdition.hidden, false);
    assert.equal(p.letterTheme.textContent, locale === 'en' ? theme.en : theme.zh);
    assert.equal(p.letterVersion.textContent, '0.7.4');
    assert.equal(text(first, '.letter-row-title'), locale === 'en' ? release.en.title : release.title);
    p.change('en');
    assert.equal(text(p.letterCover, '.letter-subject'), release.en.title);
    assert.equal(label(first), 'Open unread letter, 0.7.2 · A parcel');
    assert.equal(p.receipts.length, 0);
    p.key('Enter');
    await settle();
    const paper = p.letterSheet.firstChild;
    paper.scrollTop = 30;
    for (const language of ['en', 'zh-CN', 'en']) {
      p.change(language);
      const copy = language === 'en' ? release.en : release;
      assert.equal(p.letterTheme.textContent, copy.series);
      assert.equal(p.letterSheet.firstChild, paper);
      assert.equal(paper.scrollTop, 30);
      assert.equal(text(paper, '.letter-series'), 'v0.7.2 · ' + copy.series);
      assert.equal(text(paper, '.letter-title'), copy.title);
      assert.equal(text(paper, '.letter-opening'), copy.opening);
      assert.equal(text(paper, 'li'), copy.changes[0]);
      assert.equal(label(paper), copy.title);
    }
    assert.deepEqual(p.receipts.map(r => r.key), [release.key]);
    p.letterPile.children[1].emit('click');
    await settle();
    assert.equal(text(p.letterSheet, '.letter-title'), old.title);
    assert.equal(p.letterVersion.textContent, '0.7.4');
    assert.equal(p.requests.length, 1);
    p.login('B');
    assert.equal(p.letterEdition.hidden, true);
    p.requests[1].resolve({ version: '0.8.0', letters: [] });
    await settle();
    assert.equal(p.letterTheme.textContent, '');
    assert.equal(p.letterVersion.textContent, '0.8.0');
  });

  test('来信冷启动、空堆、离线与重寄 ' + locale, async () => {
    const p = page({ locale });
    const { letters, letterStack, letterPile, letterEmpty, requests, change } = p;
    assert.equal(requests.length, 0);
    assert.equal(p.document.documentElement.lang, locale);
    p.login();
    letters.emit('click');
    assert.equal(requests.length, 1);
    assert.equal(p.document.activeElement, letterStack);
    assert.equal(letterEmpty.hidden, false);
    assert.equal(letterEmpty.textContent, locale === 'en' ? 'No letters yet.' : '熊还没写信。');
    change(locale === 'en' ? 'zh-CN' : 'en');
    change(locale);
    requests[0].resolve({ letters: [old, draft], read: [old.key] });
    await settle();
    const [card, second] = letterPile.children;
    assert.equal(label(letters), locale === 'en' ? 'Letters' : '来信');
    assert.equal(p.document.activeElement, card);
    assert.equal(letterEmpty.hidden, true);
    change('en');
    assert.equal(label(card), 'Open 0.5.1 · 旧信');
    assert.equal(label(second), 'Open Draft, 0.6.0 · Untitled');
    assert.equal(text(second, '.letter-draft'), 'Draft');
    assert.equal(text(card, '.letter-row-title'), old.title);
    assert.equal(text(card, '.letter-row-number'), 'v' + old.number);
    assert.equal(text(p.letterCover, '.letter-subject'), old.title);
    assert.equal(p.receipts.length, 0);
    p.focus();
    requests[1].resolve(null);
    await settle();
    p.focus();
    requests[2].reject(Error('离线'));
    await settle();
    assert.equal(letterPile.firstChild, card);
    const resent = { ...old, key: '0.5.1@new', date: '2025-01-01' };
    p.focus();
    change('zh-CN');
    requests[3].resolve({ letters: [resent, draft], read: [old.key] });
    await settle();
    assert.equal(label(letters), '来信（有没读过的）');
    assert.equal(label(letterPile.firstChild), '拆开未读来信 0.5.1 · 旧信');
    assert.equal(text(letterPile.children[1], '.letter-draft'), '草稿');
    change('en');
    assert.equal(label(letters), 'Letters, unread mail');
    assert.equal(text(p.letterCover, 'small'), 'NotePair');
    p.key('Enter', true);
    assert.equal(p.letterSheet.hidden, true);
    p.key(' ');
    await settle();
    assert.equal(p.letterSheet.querySelector('time').dateTime, resent.date);
    assert.deepEqual(p.receipts.map(r => r.key), [resent.key]);
    p.key('ArrowRight');
    p.key('Enter');
    await settle();
    const paper = p.letterSheet.firstChild;
    assert.equal(text(paper, '.letter-title'), 'Untitled');
    assert.equal(paper.querySelector('time'), undefined);
    change('zh-CN');
    assert.equal(text(paper, '.letter-draft'), '草稿');
    assert.equal(text(paper, '.letter-title'), '还没写标题');
    p.receipts[0].resolve({ read: [resent.key] });
    await settle();
    assert.equal(label(letters), '来信');
    assert.equal(p.receipts.length, 1);
    assert.equal(requests.length, 4);
    assert.equal(p.animations.length, 0);
  });
}

test('选信、拆封、滚动和收回中切换不换节点，旧取信不抵消已读', async () => {
  const p = page({ calm: false });
  const { requests, receipts, key, letterPile, letterSheet, change, document, letters } = p;
  const box = { letters: [old, sent], read: [old.key] };
  p.login();
  requests[0].resolve(box);
  await settle();
  letters.emit('click');
  await p.finish();
  const [card, back] = letterPile.children;
  assert.equal(label(p.letterClose), 'Close letters');
  assert.equal(card.getAttribute('aria-current'), 'true');
  key('ArrowDown');
  assert.equal(document.activeElement, back);
  assert.equal(back.getAttribute('aria-current'), 'true');
  assert.equal(text(p.letterCover, '.letter-subject'), old.title);
  assert.equal(receipts.length, 0);
  change('zh-CN');
  assert.equal(label(p.letterClose), '收起来信');
  key('ArrowLeft');
  change('en');
  assert.equal(document.activeElement, card);
  assert.equal(label(card), 'Open unread letter, ' + sent.number + ' · ' + sent.title);
  p.letterCover.emit('click');
  await settle();
  const paper = letterSheet.firstChild;
  const opening = p.letterCover.getAnimations()[0];
  assert.ok(opening);
  assert.equal(letterSheet.dataset.state, 'opening');
  assert.equal(card.classList.contains('is-unread'), true);
  change('zh-CN');
  assert.equal(p.letterCover.getAnimations()[0], opening);
  assert.equal(text(paper, '.letter-sign'), '有熊');
  assert.equal(label(paper.querySelector('time')), '2024-02-29 寄出');
  receipts[0].resolve({ read: [sent.key, old.key] });
  await settle();
  assert.equal(label(letters), '来信');
  assert.equal(card.classList.contains('is-unread'), false);
  requests[1].resolve(box);
  await p.finish();
  assert.equal(document.activeElement, paper);
  paper.scrollTop = 106;
  const original = paper.querySelector('.letter-opening');
  change('en');
  assert.equal(paper.querySelector('.letter-opening'), original);
  assert.equal(original.textContent, sent.opening);
  assert.equal(text(paper, '.letter-title'), sent.title);
  assert.equal(text(paper, '.letter-series'), 'v' + sent.number + ' · ' + sent.series);
  assert.deepEqual(paper.querySelectorAll('li').map(li => li.textContent), sent.changes);
  assert.equal(label(letters), 'Letters');
  assert.equal(paper.scrollTop, 106);
  assert.equal(label(paper.querySelector('time')), 'Sent on 2024-02-29');
  assert.equal(text(paper, 'b'), '2024.02.29');
  assert.equal(text(paper, '.letter-sign'), 'YouBear');
  assert.equal(document.activeElement, paper);
  assert.equal(card.classList.contains('is-unread'), false);
  assert.equal(requests.length, 2);
  p.focus();
  requests[2].resolve({ letters: [draft, old, sent], read: [sent.key, old.key] });
  await settle();
  assert.equal(letterSheet.firstChild, paper);
  letterSheet.emit('click');
  assert.equal(letterSheet.dataset.state, 'open');
  key('Escape');
  const fold = paper.getAnimations()[0];
  assert.ok(fold);
  change('zh-CN');
  assert.equal(paper.getAnimations()[0], fold);
  assert.equal(letterSheet.firstChild, paper);
  assert.equal(paper.scrollTop, 106);
  await p.finish();
  assert.equal(document.activeElement, letters);
  assert.equal(p.letterStack.hidden, true);
  letters.emit('click');
  letterPile.children[1].emit('click');
  await p.finish();
  assert.equal(text(letterSheet, 'b'), '2023.12.31');
  p.letterClose.emit('click');
  change('en');
  await p.finish();
  assert.equal(letterSheet.hidden, true);
  assert.equal(p.letterStack.hidden, true);
  assert.deepEqual(receipts.map(r => r.key), [sent.key]);
  assert.equal(requests.length, 4);
});

test('取信后再完成首屏绑定，收回再摊开后才收到已读回执', async () => {
  const p = page();
  p.login();
  p.requests[0].resolve({ letters: [sent] });
  await settle();
  p.document.emit('DOMContentLoaded');
  assert.equal(label(p.letters), 'Letters, unread mail');
  p.letters.emit('click');
  p.key('Enter');
  await settle();
  p.key('Escape');
  p.key('Escape');
  p.letters.emit('click');
  p.change('zh-CN');
  const card = p.letterPile.firstChild;
  assert.ok(card.classList.contains('is-unread'));
  p.receipts[0].resolve({ read: [sent.key] });
  await settle();
  assert.equal(label(p.letters), '来信');
  assert.equal(card.classList.contains('is-unread'), false);
  assert.equal(label(card), '拆开 ' + sent.number + ' · ' + sent.title);
  assert.equal(p.receipts.length, 1);
});

test('首个快照先到也能收信，同日按寄出时刻排序，未拆封关闭和滚动不记已读', async () => {
  const p = page({ state: { accountName: 'A', templateScope: 'A' } });
  assert.equal(p.letters.hidden, false);
  p.login();
  assert.equal(p.requests.length, 1);
  const first = { ...sent, title: '早', key: sent.number + '@2024-02-29T00:00:03.000Z' };
  const last = { ...sent, number: '0.1.0', title: '晚', key: '0.1.0@2024-02-29T10:00:05.000Z' };
  p.requests[0].resolve({ letters: [first, old, last] });
  await settle();
  p.letters.emit('click');
  assert.deepEqual(p.letterPile.children.map(el => text(el, '.letter-row-title')), ['晚', '早', '旧信']);
  assert.equal(p.letterPile.children.every(el => el.classList.contains('is-unread')), true);
  assert.equal(text(p.letterCover, '.letter-subject'), '晚');
  p.letterPile.emit('wheel');
  p.key('ArrowRight');
  assert.equal(text(p.letterCover, '.letter-subject'), '早');
  p.letterVeil.emit('pointerdown');
  assert.equal(p.letterStack.hidden, true);
  assert.equal(p.document.activeElement, p.letters);
  assert.equal(p.receipts.length, 0);
});

test('拆封中快速换信或收起，前封异步回执和动画不覆盖新页，撤信只退回信封', async () => {
  const p = page({ calm: false });
  p.login();
  p.requests[0].resolve({ letters: [old, sent, draft] });
  await settle();
  p.letters.emit('click');
  p.letterCover.emit('click');
  assert.equal(p.letterSheet.dataset.state, 'opening');
  p.letterPile.children[1].emit('click');
  assert.equal(p.letterSheet.dataset.state, 'open');
  assert.equal(text(p.letterSheet, '.letter-title'), old.title);
  p.receipts[0].resolve({ read: [sent.key] });
  await p.finish();
  assert.equal(p.document.activeElement, p.letterSheet.firstChild);
  assert.equal(text(p.letterSheet, '.letter-title'), old.title);
  p.requests[1].resolve({ letters: [sent, draft] });
  await settle();
  assert.equal(p.letterSheet.hidden, true);
  assert.equal(p.letterCover.hidden, false);
  assert.deepEqual(p.receipts.map(r => r.key), [sent.key, old.key]);
  p.letterPile.children[1].emit('click');
  p.key('Escape');
  await p.finish();
  assert.equal(p.letterStack.hidden, true);
  assert.equal(p.document.activeElement, p.letters);
  assert.equal(p.receipts.length, 2);
});

test('切号、退出再登录后旧信、旧动画和回执均不能写回', async () => {
  const p = page({ calm: false });
  p.login();
  p.login('B');
  p.requests[0].resolve({ letters: [old] });
  await settle();
  p.letters.emit('click');
  assert.equal(p.letterPile.children.length, 0);
  assert.equal(p.requests.length, 2);
  p.requests[1].resolve({ letters: [sent] });
  await p.finish();
  p.key('Enter');
  await settle();
  assert.equal(p.letterSheet.dataset.state, 'opening');
  p.login('');
  assert.equal(p.letters.hidden, true);
  assert.equal(p.letterSheet.children.length, 0);
  assert.equal(p.letterPile.children.length, 0);
  p.login('B');
  p.change('zh-CN');
  p.login('B');
  p.requests[2].resolve({ letters: [sent] });
  p.receipts[0].resolve({ read: [sent.key] });
  await p.finish();
  assert.equal(label(p.letters), '来信（有没读过的）');
  assert.equal(p.letterSheet.hidden, true);
  assert.equal(p.letterSheet.dataset.state, undefined);
  p.login('B', '另一主机');
  assert.equal(p.requests.length, 4);
  assert.equal(label(p.letters), '来信');
});

for (const locale of ['en-US', 'zh-Hans']) {
  test('浏览器预览与信架跟随语言，保留未存原稿和输入选区 ' + locale, () => {
    const p = page({ admin: true, locale });
    const { run, letterShelf, letterPreview, lTitle, lOpening, lChanges, change } = p;
    assert.equal(p.win.NotePair.locale, locale === 'en-US' ? 'en' : 'zh-CN');
    p.win.items = [{ ...sent, id: 1, status: 'sent' }, { ...draft, id: 2, status: 'draft' }];
    run("takeList({ items }); letterBox.today = '2025-01-01'; refreshLetter()");
    assert.equal(text(letterPreview, '.letter-title'), locale === 'en-US' ? 'Untitled' : '还没写标题');
    p.lNumber.value = sent.number;
    lTitle.value = sent.title;
    lOpening.value = sent.opening;
    lChanges.querySelector('input').value = sent.changes[1];
    p.letterForm.emit('input', { target: lTitle });
    lTitle.focus();
    lTitle.selectionStart = 2;
    lTitle.selectionEnd = 9;
    const form = run('formKey()');
    const saved = run('letterBox.saved');
    assert.notEqual(form, saved);
    const preview = letterPreview.firstChild;
    const envelope = letterShelf.children[1].firstChild;
    change('zh-CN');
    assert.equal(p.letterHeading.textContent, '写一封信');
    assert.equal(label(lChanges.querySelector('input')), '第 1 条变化');
    assert.equal(label(envelope), '草稿 0.6.0 · 还没写标题');
    assert.equal(text(preview, '.letter-draft'), '草稿');
    change('en');
    assert.equal(p.letterHeading.textContent, 'Write a letter');
    assert.equal(label(lChanges.querySelector('input')), 'Change 1');
    assert.equal(label(envelope), 'Draft, 0.6.0 · Untitled');
    assert.equal(text(preview, '.letter-draft'), 'Draft');
    assert.equal(text(preview, '.letter-opening'), sent.opening);
    assert.equal(text(preview, 'li'), sent.changes[1]);
    assert.equal(label(preview.querySelector('time')), 'Sent on 2025-01-01');
    assert.equal(preview, letterPreview.firstChild);
    assert.equal(p.document.activeElement, lTitle);
    assert.deepEqual([lTitle.selectionStart, lTitle.selectionEnd], [2, 9]);
    assert.equal(run('formKey()'), form);
    assert.equal(run('letterBox.saved'), saved);
    assert.equal(lTitle.value, sent.title);
    assert.equal(p.requests.length, 0);
    assert.equal(p.receipts.length, 0);
  });
}
