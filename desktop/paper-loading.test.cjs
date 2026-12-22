const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { create } = require('../assets/looseleaf/language.js');
const read = file => fs.readFileSync(path.join(__dirname, file), 'utf8');

function mount() {
  function el() {
    return {
      dataset: {}, children: [], style: {}, classList: { toggle() {} },
      setAttribute(name, value) { this[name] = value; },
      addEventListener(name, fn) { this[name] = fn; },
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = children; },
      querySelectorAll() { return []; },
    };
  }
  const nodes = Object.fromEntries([...read('kb.html').matchAll(/ id="(\w+)"/g)].map(([, id]) => [id, el()]));
  nodes.kbCount.parentElement = el();
  const events = {}, jobs = [], timers = new Set(), ui = create('zh-CN');
  const context = vm.createContext({
    window: { doubearKb: { call: (_, url) => new Promise(resolve => jobs.push({ url, resolve })) } },
    document: { createElement: el, getElementById: id => nodes[id], querySelector: s => s === '.kb-bar' ? el() : null },
    NotePair: ui, matchMedia: () => ({ matches: true }),
    addEventListener(name, fn) { events[name] = fn; },
    setTimeout(fn, delay) { const timer = { fn, delay }; timers.add(timer); return timer; },
    clearTimeout(timer) { timers.delete(timer); },
  });
  for (const file of ['paper-loading.js', 'kb-words.js', 'kb.js']) vm.runInContext(read(file), context);
  const respond = async (suffix, data = {}, status = 200) => {
    const i = jobs.findIndex(job => job.url.endsWith(suffix));
    assert.notEqual(i, -1, suffix);
    jobs.splice(i, 1)[0].resolve({ status, data });
    await new Promise(resolve => setImmediate(resolve));
  };
  return { nodes, jobs, timers, events, ui, respond, run: s => vm.runInContext(s, context) };
}

const topics = { tags: [{ id: 'a', name: '花市', count: 2 }], pending: 3 };
const topic = (id, text) => ({
  tag: { id, name: '花市' }, summary: { text, fresh: true, sourceCount: 1 },
  items: [{ id: 1, date: '2026-12-18', text: '花', title: '日记' }],
});

test('两窗同一份加载脚本与样式都在打包清单内，减少动画不影响提示内容', () => {
  const files = require('./package.json').build.files;
  for (const name of ['paper-loading.js', 'paper-loading.css']) {
    assert.ok(files.includes(name));
    for (const file of ['kb', 'photo-wall']) {
      const html = read(file + '.html');
      assert.ok(html.includes(name) && html.indexOf(name) < html.indexOf('src="' + file + '.js"'));
      assert.match(html, /class="paper-loading" role="status" aria-atomic="true"/);
    }
  }
  assert.match(read('paper-loading.css'), /prefers-reduced-motion: no-preference/);
});

test('假纸展开时已出现有熊，不等展开回执；快开与减少动画不留下迟到的提示', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100_000 });
  const ui = create('zh-CN'), events = [], calm = { matches: false };
  let pull, root, node;
  const element = () => ({
    style: {}, children: [], dataset: {}, setAttribute() {},
    append(n) { this.children.push(n); },
    replaceChildren(...nodes) { this.children = nodes; },
    hasChildNodes() { return this.children.length > 0; },
  });
  const layer = { append(next) { node = next; } };
  const template = { content: { firstElementChild: { cloneNode() {
    root = element();
    return {
      style: {}, classList: { toggle() {} }, remove() { this.removed = true; },
      querySelector(s) { return s === 'h1' ? element() : root; }, querySelectorAll() { return []; },
      animate(_, { duration }) { return { finished: new Promise(resolve => setTimeout(resolve, duration)) }; },
    };
  } } } };
  const fx = new Proxy({
    onTrayPull(fn) { pull = fn; }, flight(id, stage) { events.push([id, stage]); },
  }, { get: (obj, name) => obj[name] || (() => {}) });
  const context = vm.createContext({
    window: { fx }, NotePair: ui, matchMedia: () => calm, Date, setTimeout, clearTimeout,
    document: { createElement: element, getElementById: id => id === 'openingPaper' ? template : layer },
  });
  for (const file of ['paper-loading.js', 'kb-words.js', 'photo-words.js', 'fx.js']) vm.runInContext(read(file), context);
  const open = (id, kind) => pull({ phase: 'unfold', kind, id, startedAt: Date.now(),
    cursor: { x: 120, y: 85 }, rect: { x: 10, y: 20, width: 800, height: 600 } });
  open(1, 'kb');
  t.mock.timers.tick(109);
  assert.equal(root.hasChildNodes(), false);
  t.mock.timers.tick(1);
  assert.equal(root.children[0].textContent, '正在翻目录…');
  assert.deepEqual(events, []);
  ui.set('en');
  assert.equal(root.children[0].textContent, 'Loading topics…');
  t.mock.timers.tick(250);
  await Promise.resolve();
  assert.deepEqual(events, [[1, 'expanded']]);
  pull({ phase: 'handoff', id: 1, shown: true });
  assert.ok(root.hasChildNodes());
  t.mock.timers.tick(140);
  await Promise.resolve();
  assert.ok(node.removed);
  assert.equal(root.hasChildNodes(), false);
  calm.matches = true;
  open(2, 'photos');
  assert.deepEqual(events.at(-1), [2, 'expanded']);
  pull({ phase: 'handoff', id: 2, shown: true });
  assert.ok(node.removed);
  t.mock.timers.tick(500);
  assert.equal(root.hasChildNodes(), false);
  open(3, 'photos');
  t.mock.timers.tick(110);
  assert.equal(root.children[0].textContent, 'Loading photos…');
  pull({ phase: 'handoff', id: 3, shown: false });
  assert.ok(node.removed);
});

test('知识库初次聚焦不重复读，快回不闪，慢回先目录再正文，等待时切语言不重拉', async () => {
  const { jobs, nodes, timers, events, ui, respond } = mount();
  events.focus();
  assert.equal(jobs.length, 1);
  await respond('overview', topics);
  await respond('id=a', topic('a', '正文'));
  assert.equal(timers.size, 0);
  assert.equal(nodes.kbLoading.children.length, 0);
  const slow = mount();
  const label = () => slow.nodes.kbLoading.children[0].textContent;
  const [timer] = slow.timers;
  timer.fn();
  assert.equal(label(), '正在翻目录…');
  slow.ui.set('en');
  assert.equal(label(), 'Loading topics…');
  assert.equal(slow.jobs.length, 1);
  await slow.respond('overview', { tags: [], untagged: 1 });
  assert.equal(label(), 'Opening this page…');
  assert.equal(slow.nodes.kbTags.children.length, 1);
  await slow.respond('id=untagged', topic('untagged', '原文'));
  assert.equal(slow.nodes.kbLoading.children.length, 0);
  assert.equal(slow.jobs.length, 0);
  events.blur();
  ui.set('en');
  events.focus();
  await respond('overview', {}, 503);
  assert.equal(nodes.kbTags.children.length, 1);
  assert.equal(nodes.kbNow.hidden, false);
});

test('401 与 403 清除目录和正文，重试同编号也不接收旧账号的页面或汇总', async () => {
  const { jobs, nodes, run, respond } = mount();
  await respond('overview', topics);
  await respond('id=a', topic('a', '旧正文'));
  run("void summarize('a', true); void openTag('a'); void refresh()");
  await respond('overview', {}, 401);
  const check = () => {
    assert.equal(nodes.kbTags.children.length, 0);
    assert.equal(nodes.kbNow.hidden, true);
    assert.equal(run('page === null && current === null'), true);
    assert.equal(nodes.kbPage.children.at(-1).textContent, '再试一次');
  };
  check();
  nodes.kbPage.children.at(-1).click();
  await respond('overview', topics);
  await respond('id=a', topic('a', '旧回复'));
  assert.equal(run('page'), null);
  await respond('id=a', topic('a', '新的正文'));
  await respond('summary', { status: 'ready', summary: { text: '旧的汇总' } });
  assert.equal(run('page.summary.text'), '新的正文');
  run("void openTag('a')");
  await respond('id=a', {}, 403);
  check();
  assert.equal(jobs.length, 0);
});

test('FX 与迟到首帧共用松手时钟，图、逐字和墨点延续进度，只有首次有效', () => {
  let now = 100_000;
  const timers = new Set();
  function createLoader(search, start) {
    const root = { style: {}, dataset: {}, children: [], replaceChildren(...nodes) { this.children = nodes; } };
    const context = {
      document: { createElement: () => ({ children: [], style: {}, setAttribute() {}, append(n) { this.children.push(n); } }) },
      setTimeout(fn, delay) { const t = { fn, delay }; timers.add(t); return t; },
      clearTimeout(timer) { timers.delete(timer); }, Date: { now: () => now }, URLSearchParams,
    };
    if (search) context.location = { search };
    const loader = vm.runInNewContext(read('paper-loading.js') + '\npaperLoading', context)(root, start);
    loader.wait(() => '正在翻目录…');
    return { root, loader };
  }
  const fx = createLoader(null, now);
  const [pending] = timers;
  assert.equal(pending.delay, 110);
  now += 75;
  const early = createLoader('?paperStart=100000');
  assert.equal([...timers].at(-1).delay, 35);
  assert.equal(early.root.children.length, 0);
  early.loader.finish();
  now += 35;
  timers.delete(pending);
  pending.fn();
  assert.equal(fx.root.style.animationDelay, '0ms');
  now += 800;
  const { root, loader } = createLoader('?paperStart=100000');
  assert.equal(root.style.animationDelay, '-800ms');
  const delays = node => node.children[1].children.map(child => parseFloat(child.style.animationDelay));
  assert.deepEqual(delays(root), delays(fx.root).map(delay => delay - 800));
  now += 100;
  loader.localize();
  assert.equal(delays(root)[0], -900);
  loader.wait(() => '正在打开这一页…', true);
  assert.equal(delays(root)[0], 0);
  assert.equal(root.style.animationDelay, '-800ms');
  loader.finish();
  loader.wait(() => '再次打开…');
  assert.equal(root.children.length, 0);
  assert.equal([...timers][0].delay, 360);
  loader.finish();
  for (const value of ['', 'abc', '1e5', now + 1, now - 10001]) {
    const invalid = createLoader('?paperStart=' + value);
    assert.equal([...timers][0].delay, 360);
    invalid.loader.finish();
  }
  assert.equal(createLoader('?paperStart=' + (now - 10000)).root.style.animationDelay, '-9890ms');
  assert.equal(timers.size, 0);
});
