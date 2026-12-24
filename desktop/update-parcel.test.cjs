// node desktop/update-parcel.test.cjs --browser 另跑两种官方版的真实页面。默认不启动浏览器。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');
const { petPx, petHeight } = require('./pet-size.cjs');
const version = '0.7.2', ready = { phase: 'ready', version };

function setup(install, query) {
  const NotePair = require('../assets/looseleaf/language.js').create('zh-CN');
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'board-words.js'), 'utf8'), { NotePair });
  const button = {
    hidden: true, dataset: {}, style: { setProperty() {} }, classList: { add() {}, remove() {} },
    addEventListener(key, handler) { this[key] = handler; },
    setAttribute(key, value) { this[key] = value; },
  };
  let send;
  NotePair.bindParcel(button, {
    onUpdate(fn) { send = fn; }, installUpdate: install, updateStatus: query,
  });
  send(ready);
  return { button, send };
}

test('点击被拒绝时读取实际状态，通信中断可重试，返回空闲清除正在安装的标记', async () => {
  let calls = 0, reads = 0;
  const { button, send } = setup(async () => {
    if (++calls === 1) throw Error('模拟通信中断');
    return false;
  }, async () => {
    if (++reads === 2) throw Error('模拟读取失败');
    return { phase: 'idle' };
  });
  await button.click();
  assert.equal(button.dataset.phase, 'ready');
  assert.match(button.title, /再试/);
  await button.click({ detail: 2, stopPropagation() {} });
  assert.equal(calls, 1);
  await button.click();
  assert.equal(button.hidden, true);
  assert.equal(button.dataset.phase, undefined);
  send(ready);
  assert.doesNotMatch(button.title, /再试/);
});

test('安装答复和失败复查均服从较新的推送，不能覆盖另一窗口的安装', async () => {
  const delayed = Promise.withResolvers(), started = Promise.withResolvers(), refresh = Promise.withResolvers();
  let calls = 0, reads = 0;
  const { button, send } = setup(() => ++calls === 1 ? delayed.promise : false, () => {
    if (++reads === 1) return Promise.resolve(ready);
    started.resolve();
    return refresh.promise;
  });
  const first = button.click();
  send({ phase: 'installing', version });
  delayed.resolve(false);
  await first;
  assert.equal(button.dataset.phase, 'installing');
  assert.equal(reads, 1);
  send(ready);
  const retry = button.click();
  await started.promise;
  send({ phase: 'downloading', version: '0.7.3', progress: 0.4 });
  refresh.resolve(ready);
  await retry;
  assert.equal(button.dataset.phase, 'downloading');
  assert.match(button.title, /0\.7\.3.*40%/);
});

async function openPage(browser, solo, pet, errors) {
  const viewport = pet ? { width: petPx, height: petHeight(petPx) } : { width: solo ? 748 : 1200, height: 720 };
  const page = await browser.newPage({ viewport, reducedMotion: 'reduce', deviceScaleFactor: solo ? 1 : 2 });
  page.on('pageerror', error => errors.push(error.message));
  await page.route(/^https?:/, request => request.abort());
  await page.addInitScript(({ solo, pet }) => {
    const sim = window.sim = { attempted: 0, reads: 0, unintended: [] };
    window.notePairLocale = { initial: 'zh-CN', onChange(fn) { sim.language = fn; } };
    const today = '2026-12-24';
    const sample = { accountName: 'Demo', today, viewDate: today, timezone: 'Asia/Shanghai',
      solo, aiReady: solo, accountEditable: true, editable: true, items: [], stickers: [], detached: [] };
    const handlers = {
      get: async () => sample, dayMeta: async () => ({}), onMotion: null, passThrough: null,
      onUpdate(fn) { sim.push = fn; },
      updateStatus() { sim.reads++; return new Promise(resolve => { sim.answer = resolve; }); },
      installUpdate() { sim.attempted++; return new Promise(resolve => { sim.finish = resolve; }); },
      onKeys(fn) { sim.keys = fn; },
      select(value) { if (value) sim.unintended.push('select'); },
    };
    for (const key of ['toggle', 'dragStart', 'noteStart', 'openHandbook', 'exit', 'hide', 'add']) {
      handlers[key] = () => sim.unintended.push(key);
    }
    window[pet ? 'doubear' : 'doubearTown'] = new Proxy(handlers, {
      get: (obj, key) => key in obj ? obj[key] : () => Promise.resolve(null),
    });
  }, { solo, pet });
  const name = pet ? 'pet' : 'town';
  await page.goto(pathToFileURL(path.join(__dirname, name + '.html')).href);
  if (pet) await page.evaluate(() => sim.keys({ running: true, total: 12345 }));
  else await page.waitForSelector('body.town:not([data-town-start]):not([data-town-wait]) #hide');
  const button = page.locator(pet ? '#parcel' : '#updateParcel');
  return {
    page, button,
    async doubleClick() {
      // 忙碌时 Playwright 会等待 aria-disabled 解除。这里要测的正是实体鼠标会不会穿透到有熊。
      const box = await button.boundingBox();
      await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
    },
    async capture(phase) {
      const dir = process.env.NP_PARCEL_CAPTURES;
      if (!dir) return;
      fs.mkdirSync(dir, { recursive: true });
      const file = (solo ? 'solo-' : 'client-') + name + '-' + phase + '.png';
      await page.screenshot({ path: path.join(dir, file), omitBackground: true,
        clip: { x: 0, y: 0, width: viewport.width, height: pet ? viewport.height : 85 } });
    },
    async inspect() {
      return button.evaluate(el => {
        const rect = el.getBoundingClientRect(), bar = el.querySelector('.parcel-line'), line = bar.firstElementChild;
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        const style = getComputedStyle(el), pencil = getComputedStyle(line);
        return { hit: el.contains(hit), title: el.title, phase: el.dataset.phase, disabled: el.ariaDisabled,
          animations: [style.animationName, pencil.animationName], times: [style.transitionDuration, pencil.transitionDuration],
          progress: line.offsetWidth / bar.offsetWidth, pencil: getComputedStyle(bar).visibility };
      });
    },
  };
}

async function exercise(t, browser, solo) {
  const errors = [];
  const pages = await Promise.all([true, false].map(pet => openPage(browser, solo, pet, errors)));
  const [pet, town] = pages;
  t.after(() => Promise.all(pages.map(item => item.page.close())));
  const both = fn => Promise.all(pages.map(fn));
  const push = (phase, progress) => both(item => item.page.evaluate(status => sim.push(status), { phase, progress, version }));
  const language = locale => both(item => item.page.evaluate(value => sim.language(value), locale));
  const motion = reducedMotion => both(item => item.page.emulateMedia({ reducedMotion }));
  const capture = phase => both(item => item.capture(phase));
  await push('downloading', 0.25);
  await language('en');
  await both(item => item.page.evaluate(() => sim.answer({ phase: 'idle' })));
  await push('downloading', 0.75);
  for (const item of pages) {
    const data = await item.inspect();
    assert.ok(data.hit && data.disabled === 'true');
    assert.ok(Math.abs(data.progress - 0.75) < 0.04);
    assert.match(data.title, /Downloading version 0\.7\.2.*75%/);
    assert.deepEqual(data.times, ['0s', '0s']);
    await item.doubleClick();
  }
  await capture('downloading-en');
  await language('zh-CN');
  await push('ready');
  for (const item of pages) {
    const data = await item.inspect();
    assert.ok(data.hit && data.disabled === 'false');
    assert.equal(data.pencil, 'hidden');
    assert.match(data.title, /新版 0\.7\.2，点开换上/);
  }
  await capture('ready-zh');
  const first = solo ? pet : town, second = solo ? town : pet;
  await first.doubleClick();
  assert.equal((await first.inspect()).phase, 'installing');
  await push('installing');
  await language('en');
  for (const item of pages) {
    const data = await item.inspect();
    assert.deepEqual(data.animations, ['none', 'none']);
    assert.ok(data.hit && data.disabled === 'true');
    assert.match(data.title, /Installing version 0\.7\.2/);
    await item.doubleClick();
  }
  await capture('installing-en');
  await motion('no-preference');
  for (const item of pages) assert.deepEqual((await item.inspect()).animations, ['parcel-sway', 'parcel-walk']);
  await motion('reduce');
  await push('ready');
  await first.page.evaluate(() => sim.finish(false));
  for (const item of pages) assert.match((await item.inspect()).title, /try again/);
  await second.button.click();
  await push('installing');
  await second.page.evaluate(() => sim.finish(true));
  await push('updated');
  for (const item of pages) {
    assert.equal(await item.button.isVisible(), false);
    const counts = await item.page.evaluate(() => [sim.attempted, sim.reads, ...sim.unintended]);
    assert.deepEqual(counts, [1, 1]);
  }
  const tag = pet.page.locator('#petTag');
  assert.equal(await tag.getAttribute('aria-label'), 'Updated to version 0.7.2');
  await language('zh-CN');
  assert.equal(await tag.getAttribute('aria-label'), '已换上新版 0.7.2');
  const size = await tag.boundingBox();
  assert.ok(size.x >= 0 && size.y >= 17 && size.x + size.width <= petPx, '版本标签要露出眼睛并留在窗口内');
  await pet.capture('updated-zh');
  await tag.waitFor({ state: 'hidden', timeout: 5200 });
  await push('updated');
  assert.ok(await tag.isHidden(), '同一版的标签不能重复播放');
  assert.deepEqual(errors, []);
}

if (process.argv.includes('--browser')) test('官方桌面更新包裹 · 无头浏览器', async t => {
  const browser = await require('playwright').chromium.launch({
    channel: 'chrome', headless: true, args: ['--allow-file-access-from-files', '--disable-background-networking'],
  });
  t.after(() => browser.close());
  for (const solo of [true, false]) await t.test(solo ? '单机，1×，最窄面板' : '自部署客户端，2×，常规面板',
    item => exercise(item, browser, solo));
});
