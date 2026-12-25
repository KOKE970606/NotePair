// node desktop/update-parcel.test.cjs --browser 另跑两种官方版的真实页面。默认不启动浏览器。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');
const { petPx, petHeight } = require('./pet-size.cjs');
const version = '0.7.3', ready = { phase: 'ready', version };

test('两张纸保留整次更新百分比，每个文件单独标来源、体量和速度，双语说明备份、恢复与重试', () => {
  const NotePair = require('../assets/looseleaf/language.js').create('zh-CN');
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'board-words.js'), 'utf8'), { NotePair });
  const detail = { source: 'cnb', stage: 'download', bytes: 86e6, total: 138e6, speed: 3.8e6, eta: 13.7 };
  const describe = (phase, changes) => NotePair.parcelText({ phase, version, progress: 0.81, detail: { ...detail, ...changes } });
  const data = describe('downloading');
  assert.equal(data.progress, 0.81);
  assert.equal(data.lines.join(' · '), '当前包 86 MB / 138 MB · 腾讯 CNB · 3.8 MB/s · 约 14 秒');
  const rollback = describe('downloading', { source: 'github', stage: 'probing', rollback: true });
  assert.match(rollback.title, /恢复包/);
  assert.match(rollback.lines.join(' '), /GitHub.*另一条/);
  assert.doesNotMatch(rollback.lines.join(' '), /14 秒/);
  for (const [source, label] of Object.entries({ host: '自部署主机', private: '自用主机', local: '本机构建' })) {
    assert.match(describe('downloading', { source }).lines[1], new RegExp(label));
  }
  assert.match(describe('installing', { stage: 'saving' }).title, /保存/);
  assert.match(describe('installing', { stage: 'backup' }).title, /备份/);
  assert.equal(describe('downloading', { stage: 'verifying' }).progress, undefined);
  for (const [reason, message] of Object.entries({ disk: '磁盘', verify: '校验', network: '自动再试', failed: '原版' })) {
    assert.match(describe('retry', { reason }).lines[0], new RegExp(message));
  }
  NotePair.set('en');
  assert.match(describe('downloading', { speed: 2500, eta: 118 }).lines[1], /2.5 KB\/s.*2 min/);
  assert.match(describe('ready', { reason: 'editing' }).lines[0], /edits/);
  assert.match(describe('ready', { reason: 'sync' }).lines[0], /sync/);
});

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
  send({ phase: 'downloading', version: '0.7.4', progress: 0.4 });
  refresh.resolve(ready);
  await retry;
  assert.equal(button.dataset.phase, 'downloading');
  assert.match(button.title, /0\.7\.4.*40%/);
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
      parcelTip(data) { sim.tip = data; },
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
        clip: { x: 0, y: 0, width: viewport.width, height: pet ? viewport.height : 250 } });
    },
    async inspect() {
      return button.evaluate(el => {
        const rect = el.getBoundingClientRect(), bar = el.querySelector('.parcel-line'), line = bar.firstElementChild;
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        const style = getComputedStyle(el), pencil = getComputedStyle(line);
        return { hit: el.contains(hit), title: [el.ariaLabel, el.ariaDescription].join(' '), phase: el.dataset.phase, disabled: el.ariaDisabled,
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
  const push = (phase, progress, detail) => both(item => item.page.evaluate(status => sim.push(status), { phase, progress, version, detail }));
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
    assert.match(data.title, /Downloading version 0\.7\.3.*75%/);
    assert.deepEqual(data.times, ['0s', '0s']);
    await item.doubleClick();
  }
  await capture('downloading-en');
  await language('zh-CN');
  const detail = { stage: 'download', source: solo ? 'cnb' : 'host', bytes: 86e6, total: 138e6, speed: 3.8e6, eta: 14 };
  await push('downloading', 0.62, detail);
  await both(item => item.button.hover());
  const sheet = town.page.locator('.parcel-tip');
  const tipsMatch = async pattern => {
    const tip = await pet.page.evaluate(() => sim.tip);
    assert.ok(tip);
    const copy = await sheet.innerText();
    assert.match(copy, pattern);
    for (const line of [tip.title, ...tip.lines]) assert.ok(copy.includes(line), line);
    if (Number.isFinite(tip.progress)) assert.ok(copy.includes(Math.floor(tip.progress * 100) + '%'));
    assert.equal(await sheet.evaluate(el => getComputedStyle(el).pointerEvents), 'none');
  };
  await tipsMatch(solo ? /腾讯 CNB/ : /自部署主机/);
  assert.equal(await sheet.evaluate(el => {
    const r = el.getBoundingClientRect(), button = document.querySelector('#updateParcel').getBoundingClientRect();
    return r.left > 0 && r.right < innerWidth && r.top > button.bottom && r.bottom < innerHeight;
  }), true);
  await capture('progress-zh');
  if (solo) {
    // 焦点留在正文时也能按 Esc 收起悬停纸条，不能同时触发手账的取消选择。
    await town.page.mouse.move(1, 1);
    await town.button.evaluate(el => {
      el.blur();
      document.addEventListener('keydown', e => { if (e.key === 'Escape') sim.escaped = true; });
    });
    await town.button.hover();
    assert.equal(await sheet.isVisible(), true);
    assert.equal(await town.button.evaluate(el => el === document.activeElement), false);
    await town.page.keyboard.press('Escape');
    assert.equal(await sheet.isHidden(), true);
    assert.equal(await town.page.evaluate(() => !!sim.escaped), false);
    await town.page.mouse.move(1, 1);
    await town.button.hover();
    await push('downloading', 0.62, detail);
    await tipsMatch(/3\.8 MB\/s/);
    await Promise.all([sheet.filter({ hasNotText: 'MB/s' }).waitFor({ timeout: 7000 }),
      pet.page.waitForFunction(() => sim.tip.lines.every(s => !s.includes('MB/s')), null, { timeout: 7000 })]);
    await tipsMatch(/腾讯 CNB/);
    assert.doesNotMatch(await sheet.innerText(), /约 14 秒/);
    await push('downloading', 0.63, { ...detail, stage: 'probing' });
    await tipsMatch(/正在试另一条/);
    await push('downloading', 0.5, { stage: 'switched', source: 'github', bytes: 0, total: 138e6 });
    await tipsMatch(/重新下载/);
    await push('downloading', 0.51, { ...detail, source: 'github', bytes: 1e6 });
    await tipsMatch(/重新下载/);
    await capture('switched-zh');
    await push('downloading', 0.52, { ...detail, source: 'github', rollback: true });
    await tipsMatch(/恢复包/);
    assert.doesNotMatch(await sheet.innerText(), /重新下载/);
  }
  await language('en');
  await push('downloading', 0.99, { stage: 'verifying' });
  await tipsMatch(/Checking version/);
  await push('retry', 0, { reason: 'network' });
  await tipsMatch(/retry automatically/);
  await both(item => item.doubleClick());
  await push('ready', 1, { reason: 'editing', stage: 'waiting' });
  await tipsMatch(/edits/);
  await both(item => item.page.mouse.move(1, 1));
  assert.equal(await sheet.isHidden(), true);
  assert.equal(await pet.page.evaluate(() => sim.tip), null);
  await both(item => item.button.evaluate(el => { el.blur(); el.focus(); }));
  await tipsMatch(/edits/);
  await language('zh-CN');
  await push('ready', 1, { reason: 'sync', stage: 'waiting' });
  await tipsMatch(/同步/);
  await both(item => item.page.evaluate(() => window.dispatchEvent(new Event('blur'))));
  assert.equal(await sheet.isHidden(), true);
  assert.equal(await pet.page.evaluate(() => sim.tip), null);
  await push('ready', 1, { stage: 'waiting', reason: 'idle' });
  await both(item => item.button.hover());
  await tipsMatch(/点包裹立即更新/);
  for (const item of pages) {
    const data = await item.inspect();
    assert.ok(data.hit && data.disabled === 'false');
    assert.equal(data.pencil, 'hidden');
    assert.match(data.title, /新版 0\.7\.3，点开换上/);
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
    assert.match(data.title, /Installing version 0\.7\.3/);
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
  assert.equal(await tag.getAttribute('aria-label'), 'Updated to version 0.7.3');
  await language('zh-CN');
  assert.equal(await tag.getAttribute('aria-label'), '已换上新版 0.7.3');
  const size = await tag.boundingBox();
  assert.ok(size.x >= 0 && size.y >= 17 && size.x + size.width <= petPx, '版本标签要露出眼睛并留在窗口内');
  await pet.capture('updated-zh');
  await tag.waitFor({ state: 'hidden', timeout: 5200 });
  await push('updated');
  assert.ok(await tag.isHidden(), '同一版的标签不能重复播放');
  assert.deepEqual(errors, []);
}

async function exerciseFx(t, browser) {
  const errors = [];
  const page = await browser.newPage({ viewport: { width: 610, height: 360 }, deviceScaleFactor: 1.5, reducedMotion: 'reduce' });
  t.after(() => page.close());
  page.on('pageerror', error => errors.push(error.message));
  await page.route(/^https?:/, request => request.abort());
  await page.addInitScript(() => {
    window.fx = new Proxy({}, { get: (_, key) => fn => { window[key] = fn; } });
  });
  await page.goto(pathToFileURL(path.join(__dirname, 'fx.html')).href);
  const sheet = page.locator('.parcel-tip');
  const area = { x: 30, y: 20, width: 555, height: 300 };
  for (const right of [true, false]) {
    const anchor = { x: right ? 495 : 30, y: right ? 210 : 20, width: 90, height: 110 };
    const data = { title: 'Downloading version 0.7.3', progress: 0.62,
      lines: ['86 MB / 138 MB', 'CNB · 3.8 MB/s · ~14 sec'] };
    await page.evaluate(args => onParcelTip(args), { data, anchor, area });
    await page.evaluate(() => document.fonts.ready);
    const rect = await sheet.boundingBox();
    assert.ok(rect.x > area.x && rect.y > area.y && rect.x + rect.width < area.x + area.width
      && rect.y + rect.height < area.y + area.height, '不越过工作区边缘');
    assert.ok(right ? rect.x + rect.width < anchor.x : rect.x > anchor.x + anchor.width, '不遮住有熊');
    assert.equal(await sheet.evaluate(el => getComputedStyle(el).pointerEvents), 'none');
    const dir = process.env.NP_PARCEL_CAPTURES;
    if (dir) {
      fs.mkdirSync(dir, { recursive: true });
      await page.screenshot({ path: path.join(dir, 'fx-progress-' + (right ? 'right' : 'left') + '.png'), omitBackground: true });
    }
    await page.evaluate(() => onParcelTip({ data: null }));
    assert.ok(await sheet.isHidden());
  }
  assert.deepEqual(errors, []);
}

if (process.argv.includes('--browser')) test('官方桌面更新包裹 · 无头浏览器', async t => {
  const browser = await require('playwright').chromium.launch({
    channel: 'chrome', headless: true, args: ['--allow-file-access-from-files', '--disable-background-networking'],
  });
  t.after(() => browser.close());
  await t.test('有熊身旁，1.5×，左上和右下贴边', item => exerciseFx(item, browser));
  for (const solo of [true, false]) await t.test(solo ? '单机，1×，最窄面板' : '自部署客户端，2×，常规面板',
    item => exercise(item, browser, solo));
});
