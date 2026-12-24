const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createTrayStore } = require('./tray-store.cjs');
const { createDesktopTray } = require('./desktop-tray.cjs');
const physics = require('./tray-box-physics.cjs');

const WORK = { x: 0, y: 0, width: 1200, height: 800 };

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'doubear-desktop-tray-'));
}

function desktopItem(key, name, x, y) {
  return { key, name, parsePath: `C:\\Desktop\\${name}.lnk`, x, y, isVirtual: false, iconPath: '' };
}

function fakeIpc() {
  const handleMap = new Map();
  const onMap = new Map();
  return {
    handle: (name, fn) => handleMap.set(name, fn),
    on: (name, fn) => onMap.set(name, fn),
    handleMap,
    onMap,
  };
}

function installWindows(ipc) {
  const created = [];
  class FakeBrowserWindow extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.destroyed = false;
      this.focusable = options.focusable !== false;
      this.bounds = { x: options.x || 0, y: options.y || 0, width: options.width, height: options.height };
      this.sent = [];
      this.shapeLog = [];
      this.focusLog = [];
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: {},
        send: (channel, payload) => { this.sent.push({ channel, payload }); },
        setWindowOpenHandler() {},
      });
      created.push(this);
    }
    isDestroyed() { return this.destroyed; }
    loadFile(file, options) {
      this.loaded = { file, options };
      this.emit('ready-to-show');
      ipc.onMap.get('tray:stage-shape')(ev(this), [{ x: 10, y: 10, width: 200, height: 150 }]);
      ipc.onMap.get('tray:stage-ready')(ev(this));
    }
    show() { this.shown = true; }
    destroy() { this.destroyed = true; }
    getNativeWindowHandle() { return Buffer.alloc(8, 1); }
    getBounds() { return { ...this.bounds }; }
    setPosition(x, y) { this.bounds.x = x; this.bounds.y = y; }
    setBounds(next) { Object.assign(this.bounds, next); }
    setOpacity(value) { this.opacity = value; }
    setShape(rects) { this.shapeLog.push(rects); }
    setFocusable(flag) {
      this.focusable = flag;
      this.focusLog.push(flag);
    }
    focus() { this.focused = true; }
  }
  return { FakeBrowserWindow, created };
}

function townWindow() {
  const webContents = { mainFrame: {} };
  return { isDestroyed: () => false, webContents };
}

function ev(win) {
  return { sender: win.webContents, senderFrame: win.webContents.mainFrame };
}

function harness(preset, extra) {
  const dir = tempDir();
  const store = createTrayStore({ userDataDir: dir, fingerprint: 'desktop-tray-test', machineId: 'machine-a' });
  const made = [];
  for (const spec of preset || []) {
    const created = store.createBox(spec.box || {});
    for (const entry of spec.items || []) store.putItem(created.box.id, entry);
    made.push(created.box.id);
  }
  const calls = [];
  const items = [
    desktopItem('k1', '记事本', 20, 20),
    desktopItem('k2', '回收站', 20, 120),
  ];
  let helperStarted = false;
  const helper = {
    async start() {
      if (helperStarted) return;
      helperStarted = true;
      calls.push('start');
    },
    async stop() { helperStarted = false; calls.push('stop'); },
    async setDesktopVisible(visible) { calls.push(visible ? 'show' : 'hide'); return { found: true, visible }; },
    async listDesktopItems() {
      calls.push('list');
      if (!helperStarted) throw Error('stopped');
      return items.map((item) => ({ ...item }));
    },
    async attachDesktopLayer(_hwnd, bounds) { calls.push(bounds ? `attach:${bounds.x},${bounds.y},${bounds.width}x${bounds.height}` : 'attach'); return { mode: 'setparent' }; },
    async detachDesktopLayer() { calls.push('detach'); return { ok: true }; },
    async ensureStageVisible() { calls.push('ensure'); return { legacyRestored: false, zRestored: false }; },
    async launchItem(parsePath) { calls.push(`launch:${parsePath}`); return { ok: true }; },
    async openContextMenu(_parsePath, x, y) { calls.push(`menu:${x},${y}`); return { invoked: false }; },
    async resolvePaths(paths) {
      calls.push('resolve');
      return paths.map((file, idx) => ({ key: `k_ext_${idx}`, name: path.basename(file, path.extname(file)), parsePath: file, isVirtual: false, iconPath: '' }));
    },
    async createShortcut(targetPath, desktopDir) {
      calls.push(`shortcut:${targetPath}->${desktopDir}`);
      const name = path.basename(targetPath, path.extname(targetPath)) || path.basename(targetPath);
      const shortcutPath = path.join(desktopDir, `${name}.lnk`);
      return { ok: true, shortcutPath };
    },
    async recycleItem(parsePath) {
      calls.push(`recycle:${parsePath}`);
      return { ok: true };
    },
    async renameItem(parsePath, newName) {
      calls.push(`rename:${parsePath}->${newName}`);
      const dest = path.join(path.dirname(parsePath), newName);
      fs.renameSync(parsePath, dest);
      return { ok: true, item: { key: 'renamed-' + newName, name: path.parse(newName).name, parsePath: dest, isVirtual: false, iconPath: '' } };
    },
    onShellChange(listener) {
      helper.shell = listener;
      return () => { helper.shell = null; };
    },
    systemDoubleClickMs() { return 500; },
  };
  const ipc = fakeIpc();
  const windows = installWindows(ipc);
  const town = townWindow();
  const tray = createDesktopTray({
    trayStore: store,
    trayHelper: helper,
    BrowserWindow: windows.FakeBrowserWindow,
    ipcMain: ipc,
    getTownWin: () => town,
    assetsDir: path.join(__dirname, '..', 'assets', 'art', 'desktop-tray'),
    workArea: () => WORK,
    watchDesktop: [],
    rescueDesktopIcons: async () => { calls.push('rescue'); return true; },
    ...(extra || {}),
  });
  return { dir, store, calls, helper, ipc, windows, town, tray, ids: made, items };
}

function dragItem(key, name) {
  return { key, parsePath: `C:\\Desktop\\${name}.lnk`, name, isVirtual: false };
}

function loadStage(ctx) {
  ctx.NotePair = require('../assets/looseleaf/language.js').create('zh-CN');
  for (const name of ['tray-words.js', 'tray-stage-fx.js', 'tray-stage-panel.js', 'tray-stage.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, name), 'utf8'), ctx);
  }
}

// 可选整页回归：有 Playwright 与 Chrome 时运行 node desktop-tray.test.cjs --browser。
// 鼠标实际走页面捕获，主进程使用上方隔离桌面，既不挂接 Explorer，也不向别的应用投递。
if (process.argv.includes('--browser')) test('无头舞台拖动后，图标、命中区域和主进程位置相符', async t => {
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(() => browser.close());
  for (const scale of [1, 1.5]) {
    const h = harness([{ box: { x: 735, y: 128, title: '办公' }, items: [dragItem('box-file', '示例')] }]);
    const page = await browser.newPage({ viewport: WORK, deviceScaleFactor: scale,
      reducedMotion: scale === 1 ? 'no-preference' : 'reduce' });
    try {
      const errors = [];
      page.on('pageerror', err => errors.push(err.message));
      h.items.push(desktopItem('new', '很长的图片文件名与数字 2026', 20, 20));
      h.helper.dragTarget = async () => {
        await new Promise(resolve => setTimeout(resolve, 30));
        return 'desktop';
      };
      await h.tray.start();
      const win = h.windows.created[0];
      win.webContents.send = (channel, data) => {
        if (channel === 'tray:state') void page.evaluate(value => window.pushStateToStage(value), data);
      };
      await page.exposeFunction('invokeStage', (key, payload) => {
        const handler = h.ipc.handleMap.get(key) || h.ipc.onMap.get(key);
        return handler(ev(win), payload);
      });
      await page.addInitScript(() => {
        const send = window.invokeStage;
        window.notePairLocale = { initial: 'zh-CN', onChange() {} };
        window.trayStageApi = {
          getState: () => send('tray:stage-state'), onState(fn) { window.pushStateToStage = fn; },
          stageReady() {}, onBlur() {}, getFeel: async () => null, focusWindow() {},
          setStageShape: rects => send('tray:stage-shape', rects),
          dragTarget: p => send('tray:drag-target', p),
          moveLoose: (key, x, y) => send('tray:move-loose', { key, x, y }),
          putItem: (boxId, item, slot) => send('tray:put-item', { boxId, item, slot }),
          removeItem: (boxId, key, pos) => send('tray:remove-item', { boxId, key, pos }),
        };
      });
      await page.goto(require('node:url').pathToFileURL(path.join(__dirname, 'tray-stage.html')).href);
      const icon = page.locator('[data-key="new"]');
      await icon.waitFor({ timeout: 4000 });
      async function drag(x, y) {
        const rect = await icon.boundingBox();
        await page.mouse.move(rect.x + rect.width / 2, rect.y + 26);
        await page.mouse.down();
        await page.mouse.move(x, y, { steps: 8 });
        await page.mouse.up();
      }
      async function verify() {
        await page.waitForFunction(() => !document.querySelector('.drag-ghost') &&
          document.querySelectorAll('.desk-icon').length === 3, null, { timeout: 2000 });
        await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
        const icons = await page.locator('.desk-icon').evaluateAll(nodes => nodes.map(n => {
          const x = n.offsetLeft + 39, y = n.offsetTop + 25;
          return { key: n.dataset.key, x, y, hit: n.contains(document.elementFromPoint(x, y)) };
        }));
        const state = h.ipc.handleMap.get('tray:stage-state')(ev(win));
        const shape = win.shapeLog.at(-1);
        for (const { key, x, y, hit } of icons) {
          assert.ok(hit, key + ' 应能点击');
          assert.ok(shape.some(r => x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height), key + ' 被原生区域裁掉');
          const item = state.loose.find(it => it.key === key);
          assert.deepEqual([item.x, item.y], [x - 39, y - 25]);
        }
      }
      await verify();
      await drag(420, 370);
      await page.waitForFunction(() => document.querySelector('[data-key="new"]').offsetLeft === 381, null, { timeout: 2000 });
      await verify();
      await drag(835, 224);
      await page.locator('.phys-item[data-key="new"]').waitFor({ timeout: 2000 });
      await page.waitForTimeout(450);
      await drag(580, 520);
      await verify();
      assert.deepEqual(errors, []);
    } finally {
      await h.tray.stop();
      await page.close();
    }
  }
});

if (process.argv.includes('--browser')) test('无头舞台窄盒与散放区：双击、慢点、F2、组合输入、换图和改名', async t => {
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(() => browser.close());
  for (const scale of [1, 1.5]) {
    const page = await browser.newPage({ viewport: { width: 500, height: 460 }, deviceScaleFactor: scale,
      reducedMotion: scale === 1 ? 'no-preference' : 'reduce' });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(3000);
    await page.addInitScript(() => {
      const stem = '周五记录.临时草稿.' + 'LongName'.repeat(16);
      const file = { key: 'file', name: stem + '.txt', parsePath: 'Q:/test/' + stem + '.txt' };
      const shortcut = { key: 'link', name: stem, parsePath: 'Q:/test/' + stem + '.lnk', x: 30, y: 60 };
      const bin = { key: 'bin', name: '回收站', parsePath: '::{test}', isVirtual: true };
      const state = window.testStage = {
        ok: true, origin: { x: 0, y: 0 }, workArea: { x: 0, y: 0, width: 500, height: 460 }, doubleClickMs: 120,
        boxes: [{ id: 'one', x: 230, y: 80, cols: 2, rows: 2, color: 'mint', icon: 'code', title: '办公', items: [file, bin] }],
        loose: [shortcut],
      };
      window.notePairLocale = { initial: 'zh-CN', onChange(fn) { window.changeLocale = fn; } };
      window.actions = [];
      window.trayStageApi = {
        getState: async () => structuredClone(state), getFeel: async () => null, onState(fn) { window.pushStage = fn; },
        stageReady() {}, onBlur() {}, setStageShape() {}, focusWindow() {},
        launchItem() { window.actions.push('open'); },
        beginRename: async () => ({ ok: true, stem, token: 'source', directory: false }),
        async renameItem(key, boxId, next, parsePath, token) {
          window.actions.push([key, boxId, next, token]);
          return { ok: true, key };
        },
      };
    });
    await page.goto(require('node:url').pathToFileURL(path.join(__dirname, 'tray-stage.html')).href);
    const cdp = await page.context().newCDPSession(page);
    const editor = page.locator('.desk-rename');
    for (const [key, label, boxId] of [['file', '.ico-label', 'one'], ['link', '.desk-name', null]]) {
      const name = page.locator('[data-key="' + key + '"] ' + label);
      await page.evaluate(() => { window.actions.length = 0; });
      await name.dblclick();
      await page.waitForTimeout(180);
      assert.equal(await editor.count(), 0);
      assert.deepEqual(await page.evaluate(() => window.actions), ['open']);
      await name.click();
      await editor.waitFor();
      const size = await editor.evaluate(input => {
        const bounds = input.closest('.glass-box, .desk-icon').getBoundingClientRect();
        const r = input.parentElement.getBoundingClientRect();
        return [bounds.width, r.width, r.height, r.left >= bounds.left && r.right <= bounds.right &&
          r.top >= bounds.top && r.bottom <= bounds.bottom, input.selectionStart, input.selectionEnd,
          input.value.length, input.nextElementSibling?.textContent || ''];
      });
      t.diagnostic('DPR ' + scale + ' ' + key + ' ' + JSON.stringify(size));
      assert.ok(Math.abs(size[0] - (boxId ? 200 : 78)) < 1);
      assert.ok(size[1] <= 75 && size[2] >= 14 && size[3]);
      assert.deepEqual(size.slice(4), [0, size[6], size[6], boxId ? '.txt' : '']);
      await editor.dblclick();
      await page.keyboard.press('Escape');
      assert.equal(await editor.count(), 0);
      await page.keyboard.press('F2');
      await editor.waitFor();
      await page.keyboard.press('Delete');
      await page.keyboard.insertText('周五');
      await cdp.send('Input.imeSetComposition', { text: '带雨伞', selectionStart: 0, selectionEnd: 2 });
      assert.deepEqual(await editor.evaluate(input => {
        window.changeLocale('en');
        window.testStage.boxes[0].items[1].iconUrl = 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>';
        window.pushStage(structuredClone(window.testStage));
        window.changeLocale('zh-CN');
        return [document.activeElement === input, input.value, input.selectionStart, input.selectionEnd];
      }), [true, '周五带雨伞', 2, 4]);
      await page.keyboard.press('Enter');
      assert.equal(await editor.count(), 1);
      await cdp.send('Input.insertText', { text: '带雨伞' });
      if (boxId) await page.keyboard.press('Enter');
      else await page.mouse.click(15, 420);
      await editor.waitFor({ state: 'detached' });
      assert.deepEqual(await page.evaluate(() => window.actions), ['open', [key, boxId, '周五带雨伞', 'source']]);
    }
    assert.deepEqual(errors, []);
    await page.close();
  }
});

test('熊 CLI 经独立管道盘点、预览、确认，首次建盒到最后解散只改变归属', async t => {
  const h = harness();
  await h.tray.start();
  assert.deepEqual(h.calls, []);
  const { openPen } = require('./pen.cjs');
  const pipe = await openPen(h.dir, {
    desktopTray: h.tray, available: () => true,
    notes: { snapshot: () => ({ user: { id: '小熊' }, today: '2026-12-20' }), penDay: async () => ({}) },
  });
  t.after(async () => { pipe.close(); await h.tray.stop(); });
  const run = require('node:util').promisify(require('node:child_process').execFile);
  const cli = async (...args) => {
    const { stdout } = await run(process.execPath,
      [path.join(__dirname, 'cli', 'doubear.cjs'), '--profile', h.dir, 'tray', ...args], { windowsHide: true });
    return JSON.parse(stdout);
  };
  const first = await cli('list');
  assert.equal(first.loose.length, 2);
  assert.equal(first.loose[0].type, 'shortcut');
  assert.equal(first.boxes.length, 0);
  assert.doesNotMatch(JSON.stringify(first), /Desktop|parsePath|iconPath|fingerprint/);
  const preview = await cli('plan', '--version', first.version, '--json', JSON.stringify({
    create: [{ ref: '@memo', title: '写作', icon: 'work', color: 'sky' }],
    move: [{ keys: ['k1'], to: '@memo' }],
  }));
  assert.equal(preview.preview, true);
  assert.deepEqual(h.store.listBoxes(), []);
  assert.deepEqual(h.calls, ['start', 'list', 'list']);
  assert.equal(h.windows.created.length, 0);
  const result = await cli('apply', '--id', preview.id);
  assert.equal(result.refreshed, true);
  assert.deepEqual(result.changes, preview.changes);
  assert.equal(h.windows.created.length, 1);
  assert.equal(h.calls.includes('hide'), true);
  const after = await cli('list');
  assert.equal(after.boxes[0].items[0].key, 'k1');
  assert.equal(after.loose.length, 1);
  assert.equal(after.boxes[0].id, preview.created[0].id);
  await assert.rejects(cli('apply', '--id', preview.id), /已执行/);
  const last = await cli('plan', '--version', after.version, '--json', JSON.stringify({ dissolve: [after.boxes[0].id] }));
  assert.equal(last.changes[0].to, null);
  assert.equal((await cli('apply', '--id', last.id)).boxCount, 0);
  assert.ok(h.calls.includes('show'));
  assert.equal((await cli('list')).loose.length, 2);
  assert.equal(h.calls.some(v => /recycle|launch|shortcut/.test(v)), false);
});

test('熊 CLI 首次盘点等助手启动时退出，不再请求桌面清单', async () => {
  const h = harness();
  await h.tray.start();
  const ready = Promise.withResolvers();
  const start = h.helper.start;
  h.helper.start = async () => { await start(); await ready.promise; };
  const listing = h.tray.organize({ command: 'tray list' }, '小熊', () => {});
  await h.tray.stop();
  ready.resolve();
  await assert.rejects(listing, /无法读取桌面清单/);
  assert.deepEqual(h.calls, ['start', 'stop']);
  assert.equal(h.windows.created.length, 0);
});

test('熊 CLI 一次跨盒、移出、新建、解散，刷新同一舞台，重开归属唯一', async t => {
  const h = harness([{ box: { title: '原盒', x: 10, y: 44 }, items: [dragItem('k1', '记事本'), dragItem('k2', '回收站')] },
    { box: { title: '办公', x: 410, y: 50 } }]);
  await h.tray.start();
  t.after(() => h.tray.stop());
  const call = (command, args = {}) => h.tray.organize({ command: 'tray ' + command, ...args }, '小熊', () => {});
  h.items.push(desktopItem('k3', '记事本', 20, 50));
  const before = await call('list');
  const p = await call('plan', { version: before.version, data: JSON.stringify({
    create: [{ ref: '@a', title: '开发' }], dissolve: [h.ids[0]],
    move: [{ keys: ['k1'], to: h.ids[1] }, { keys: ['k2'], to: null }, { keys: ['k3'], to: '@a' }],
  }) });
  assert.equal(p.changes.length, 3);
  assert.equal((await call('apply', { id: p.id })).refreshed, true);
  assert.equal(h.windows.created.length, 1);
  const saved = createTrayStore({ userDataDir: h.dir, fingerprint: 'desktop-tray-test' }).listBoxes();
  assert.deepEqual(saved.map(b => [b.title, ...b.items.map(e => e.key)]), [['办公', 'k1'], ['开发', 'k3']]);
  assert.equal(saved[0].x, 410);
  assert.deepEqual((await call('list')).loose.map(i => i.key), ['k2']);
  const stage = h.windows.created[0].sent.filter(s => s.channel === 'tray:state').at(-1);
  assert.deepEqual(stage.payload.loose.map(i => i.key), ['k2']);
  assert.deepEqual([stage.payload.loose[0].x, stage.payload.loose[0].y], [112, 92], 'CLI 解散同样按原盒槽位放回');
});

test('熊 CLI 拒绝路径、删除、重复、旧计划、跨账号及清单变化，失败时不落一半', async t => {
  const h = harness([{ box: { title: '甲' } }]);
  t.after(() => h.tray.stop());
  const before = fs.readFileSync(h.store.file);
  const call = (op, args = {}, who = 1) => h.tray.organize({ command: 'tray ' + op, ...args }, who, () => {});
  const { version } = await call('list');
  const good = { keys: ['k1'], to: h.ids[0] };
  const plan = data => call('plan', { version, data: JSON.stringify(data) });
  for (const bad of [
    { delete: ['k2'] }, { move: [good, good] }, { move: [good, { ...good, keys: ['missing'] }] },
    { move: [{ ...good, parsePath: 'D:/other' }] }, { move: [good], dissolve: h.ids },
    { create: [{ ref: '@x', title: '甲' }] }, { move: [{ keys: ['k2'] }] },
  ]) await assert.rejects(plan(bad));
  const p = await plan({ move: [good] });
  await assert.rejects(call('apply', { id: p.id }, 2), /方案/);
  h.items.push(desktopItem('k3', '新下载', 41, 57));
  await assert.rejects(call('apply', { id: p.id }), /变化/);
  await assert.rejects(plan({ move: [good] }), /变化/);
  assert.deepEqual(fs.readFileSync(h.store.file), before);
  assert.equal(h.windows.created.length, 0);
});

test('盘点只给文件类型，保留离线项，新建避开散落图标，用户改动使旧方案过期', async t => {
  const h = harness([{ box: { x: 500, y: 40 }, items: [dragItem('old', '早前下载')] }]);
  t.after(() => h.tray.stop());
  const call = (command, data) => h.tray.organize({ command: 'tray ' + command, ...data }, '小熊', () => {});
  h.items.push({ ...desktopItem('dir', '资料', 50, 170), parsePath: h.dir });
  h.items.push({ ...desktopItem('file', '说明', 50, 270), parsePath: h.store.file });
  const { version, loose, boxes } = await call('list');
  if (process.platform === 'win32') {
    assert.equal(loose[2].type, 'folder');
    assert.equal(loose[3].type, 'file');
    assert.equal(loose[3].ext, '.json');
  }
  assert.equal(boxes[0].items[0].missing, true);
  const data = JSON.stringify({ create: [{ ref: '@new', title: '归档' }] });
  const plan = await call('plan', { version, data });
  h.store.updateBox(h.ids[0], { title: '刚改过' });
  await assert.rejects(call('apply', { id: plan.id }), /变化/);
  const second = await call('plan', { version: (await call('list')).version, data });
  await call('apply', { id: second.id });
  const created = h.store.listBoxes()[1];
  assert.ok(created.x >= 128 || created.y >= 362);
  assert.equal(h.store.listBoxes()[0].title, '刚改过');
});

test('没有盒子时不藏桌面，也不开舞台窗口', async () => {
  const h = harness();
  const started = await h.tray.start();
  assert.deepEqual(started, { active: false });
  assert.deepEqual(h.calls, []);
  assert.equal(h.windows.created.length, 0);
  await h.tray.stop();
  assert.deepEqual(h.calls, ['stop']);
});

test('已有盒子只开一扇全屏透明桌面舞台窗，默认不抢焦点且穿透空白', async () => {
  const h = harness([
    { box: { x: 10, y: 10, title: '甲盒' }, items: [dragItem('k1', '记事本')] },
    { box: { x: 500, y: 10, title: '乙盒' } },
  ]);
  const started = await h.tray.start();
  assert.deepEqual(started, { active: true });
  assert.equal(h.calls.filter((call) => call === 'hide').length, 1);
  assert.equal(h.windows.created.length, 1);
  assert.equal(h.calls.filter((call) => call === 'attach' || call.startsWith('attach:')).length, 1);
  const stage = h.windows.created[0];
  assert.ok(stage.loaded.file.endsWith('tray-stage.html'));
  assert.equal(stage.options.transparent, true);
  assert.equal(stage.options.frame, false);
  assert.equal(stage.options.focusable, false);
  assert.equal(stage.options.webPreferences.sandbox, true);
  assert.equal(stage.options.webPreferences.contextIsolation, true);
  assert.equal(stage.opacity, 254 / 255);
  assert.equal(stage.shapeLog[0].length, 1);
  const pushed = stage.sent.find((row) => row.channel === 'tray:state');
  assert.equal(pushed.payload.boxes.length, 2);
  assert.deepEqual(pushed.payload.loose.map((item) => item.key), ['k2']);
});

test('散放自由拖动即时回推最新坐标，重排不回跳，移动盒体或扩容时重新避让', async t => {
  const h = harness([{ box: { x: 400, y: 40 } }]);
  t.after(() => h.tray.stop());
  await h.tray.start();
  const stage = h.windows.created[0], event = ev(stage);
  const move = (key, x, y) => h.ipc.onMap.get('tray:move-loose')(event, { key, x, y });
  const point = key => {
    const { x, y } = h.ipc.handleMap.get('tray:stage-state')(event).loose.find(i => i.key === key);
    return [x, y];
  };
  const box = patch => h.ipc.handleMap.get('tray:update-box')(event, { id: h.ids[0], patch });
  move('k1', 823, 396);
  assert.deepEqual(point('k1'), [823, 396]);
  assert.equal(stage.sent.at(-1).payload.loose[0].x, 823);
  move('k2', 823, 396);
  assert.deepEqual(point('k1'), [823, 396]);
  assert.notDeepEqual(point('k2'), [823, 396]);
  move('k2', 623, 659);
  await box({ x: 700, y: 370 });
  assert.notDeepEqual(point('k1'), [823, 396]);
  assert.deepEqual(point('k2'), [623, 659]);
  await box({ x: 580, y: 370, rows: 4 });
  assert.notDeepEqual(point('k2'), [623, 659]);
  move('k2', 9999, -999);
  assert.deepEqual(point('k2'), [1122, 0]);
  const before = point('k1');
  await h.tray.spawnBox({ screenX: 210, screenY: 170 });
  assert.deepEqual(point('k1'), before);
});

test('入盒忘记旧位置，解散时按最后盒位就近排开，离线项目不凭空变成文件', async t => {
  const h = harness([{ box: { x: 400, y: 40 } }, { box: { x: 820, y: 50 } }]);
  t.after(() => h.tray.stop());
  await h.tray.start();
  const stage = h.windows.created[0], event = ev(stage), id = h.ids[0];
  const call = (name, data) => h.ipc.handleMap.get('tray:' + name)(event, data);
  const move = () => h.ipc.onMap.get('tray:move-loose')(event, { key: 'k1', x: 48, y: 627 });
  move();
  for (const item of [...h.items, dragItem('missing', '离线')]) await call('put-item', { boxId: id, item });
  move();
  assert.equal(call('stage-state').loose.length, 0);
  await call('update-box', { id, patch: { x: 451, y: 324 } });
  const { state } = await call('dissolve-box', { id });
  assert.deepEqual(state.loose.map(i => [i.key, i.x, i.y]), [['k1', 469, 372], ['k2', 553, 372]]);
  assert.ok(!h.calls.includes('show'));
  await call('dissolve-box', { id: h.ids[1] });
  assert.ok(h.calls.includes('show'));
});

test('屏幕移除后散放和盒体落回真实工作区，恢复不改存档，DIP 不能重复换算', async t => {
  const screen = new EventEmitter();
  const side = { x: -900, y: 0, width: 900, height: 700 };
  let areas = [WORK, side];
  screen.getAllDisplays = () => areas.map(workArea => ({ workArea }));
  screen.screenToDipPoint = p => ({ x: p.x / 2, y: p.y / 2 });
  const h = harness([{ box: { x: -500, y: 300 } }], { screen,
    desktopArea: () => areas.length > 1 ? { ...WORK, x: -900, width: 2100 } : WORK });
  h.items[0].x = -1500;
  t.after(() => h.tray.stop());
  await h.tray.start();
  const stage = h.windows.created[0];
  const state = () => stage.sent.filter(s => s.channel === 'tray:state').at(-1).payload;
  assert.equal(state().loose[0].x, -750);
  h.ipc.onMap.get('tray:move-loose')(ev(stage), { key: 'k1', x: -821, y: 183 });
  assert.equal(state().loose[0].x, -821);
  areas = [WORK];
  screen.emit('display-removed');
  await new Promise(r => setTimeout(r, 550));
  assert.equal(state().origin.x, 0);
  assert.equal(state().boxes[0].x, 0);
  assert.equal(h.store.getBox(h.ids[0]).x, -500);
  assert.ok(state().loose.every(i => i.x >= 0 && i.x + 78 <= WORK.width));
});

test('盒体完全占满屏幕时不隐藏原生桌面，接管后被占满也能退出', async t => {
  const area = { x: 0, y: 0, width: 284, height: 230 };
  const blocked = harness([{ box: { x: 0, y: 0 } }], { workArea: area });
  t.after(() => blocked.tray.stop());
  assert.deepEqual(await blocked.tray.start(), { active: false });
  assert.ok(!blocked.calls.includes('hide'));
  const h = harness([{ box: { x: 0, y: 0, cols: 2 } }], { workArea: area });
  t.after(() => h.tray.stop());
  assert.deepEqual(await h.tray.start(), { active: true });
  const stage = h.windows.created[0];
  h.ipc.handleMap.get('tray:update-box')(ev(stage), { id: h.ids[0], patch: { cols: 3 } });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(h.calls.includes('show'));
  assert.equal(stage.isDestroyed(), true);
  assert.equal(h.store.listBoxes().length, 1);
});

test('跨盒移动、盒内调序、放回桌面并记忆本次散落位置', async () => {
  const h = harness([
    { box: { x: 10, y: 10, title: '甲盒' }, items: [dragItem('k1', '记事本'), dragItem('k2', '回收站')] },
    { box: { x: 500, y: 10, title: '乙盒' } },
  ]);
  await h.tray.start();
  const stage = h.windows.created[0];
  const putItem = h.ipc.handleMap.get('tray:put-item');
  const removeItem = h.ipc.handleMap.get('tray:remove-item');

  const reordered = await putItem(ev(stage), { boxId: h.ids[0], item: dragItem('k1', '记事本'), slot: 1 });
  assert.equal(reordered.ok, true);
  assert.deepEqual(h.store.getBox(h.ids[0]).items.map((i) => i.key), ['k2', 'k1']);

  const moved = await putItem(ev(stage), { boxId: h.ids[1], item: dragItem('k1', '记事本'), slot: 0 });
  assert.equal(moved.ok, true);
  assert.equal(h.store.getBox(h.ids[0]).items.length, 1);
  assert.equal(h.store.getBox(h.ids[1]).items[0].key, 'k1');
  assert.equal(moved.state.loose.some((i) => i.key === 'k1'), false);

  const listCallsBefore = h.calls.filter((c) => c === 'list').length;
  const removed = await removeItem(ev(stage), { boxId: h.ids[1], key: 'k1', pos: { x: 140, y: 420 } });
  assert.equal(removed.ok, true);
  const returned = removed.state.loose.find((i) => i.key === 'k1');
  assert.equal(returned.x, 140);
  assert.equal(returned.y, 420);
  assert.equal(h.calls.filter((c) => c === 'list').length, listCallsBefore, '拖入拖出直接内存更新，不重扫 COM');
});

test('外部文件夹或网页拖进盒子会先在桌面建快捷方式再放进去，已在桌面不重复创建', async () => {
  const desk = tempDir();
  const h = harness([{ box: { x: 10, y: 10, title: '甲盒' } }], { watchDesktop: [desk] });
  try {
    await h.tray.start();
    const stage = h.windows.created[0];
    const onDesktop = path.join(desk, '已在桌面.lnk');
    const saved = await h.ipc.handleMap.get('tray:drop-external')(ev(stage), {
      boxId: h.ids[0],
      paths: ['D:\\MusicGame', onDesktop],
      urls: ['https://example.com/tool'],
    });
    assert.equal(saved.ok, true);
    assert.equal(saved.added, 3);
    assert.equal(h.calls.some((c) => c === `shortcut:D:\\MusicGame->${desk}`), true, '非桌面目录文件夹应创建桌面 .lnk');
    assert.equal(h.calls.some((c) => c.startsWith(`shortcut:${onDesktop}`)), false, '已经在桌面的不重复建 .lnk');
    assert.equal(saved.state.boxes[0].items[0].parsePath, path.join(desk, 'MusicGame.lnk'));
    assert.equal(saved.state.boxes[0].items[1].parsePath, onDesktop);
    assert.ok(saved.state.boxes[0].items[2].parsePath.endsWith('.url'));
    assert.equal(fs.existsSync(saved.state.boxes[0].items[2].parsePath), true);
    assert.equal(h.calls.includes('resolve'), true);
  } finally {
    await h.tray.stop();
  }
});

test('外拖只认舞台和当前归属，真实路径从列表反查，拒绝重入、伪路径、虚拟项目和过期请求', async () => {
  const desk = tempDir();
  const first = path.join(desk, '今日图.png'), second = path.join(desk, '这是快捷方式.lnk');
  fs.writeFileSync(first, '原文');
  fs.writeFileSync(second, '快捷方式替身');
  const h = harness([{ items: [{ key: 'file', parsePath: first },
    { key: 'virtual', parsePath: second, isVirtual: true }, { key: 'out', parsePath: path.join(desk, 'sub', 'x') }] }],
  { watchDesktop: [desk], screen: { dipToScreenPoint: ({ x, y }) => ({ x: x * 2, y: y * 2 }) } });
  h.items.push({ key: 'link', name: '这是快捷方式', parsePath: second, x: 101, y: 105 });
  const sent = [], pending = Promise.withResolvers();
  h.helper.dragFile = async (_, file) => { sent.push(file); return pending.promise; };
  h.helper.dragTarget = async (_, point) => point ? point : 'external';
  try {
    await h.tray.start();
    const stage = h.windows.created[0];
    const drag = h.ipc.handleMap.get('tray:drag-file');
    const target = h.ipc.handleMap.get('tray:drag-target');
    assert.equal(await target(ev(h.town)), null);
    assert.equal(await target(ev(stage)), 'external');
    assert.deepEqual(await target(ev(stage), { x: -73, y: 55 }), { x: -146, y: 110 });
    const boxId = h.ids[0];
    const row = { key: 'file', boxId, parsePath: second, at: Date.now() };
    assert.equal((await drag(ev(h.town), row)).ok, false);
    for (const patch of [{ key: 'virtual' }, { key: 'out' }, { key: 'missing' }, { boxId: null }, { at: row.at - 500 }]) {
      assert.equal((await drag(ev(stage), { ...row, ...patch })).ok, false);
    }
    const task = drag(ev(stage), row);
    assert.equal((await drag(ev(stage), row)).ok, false);
    assert.deepEqual(await target(ev(stage), { x: 10, y: 20 }), { x: 20, y: 40 }, '回执未到也能核对下一次桌面落点');
    const drop = await h.ipc.handleMap.get('tray:drop-external')(ev(stage), { boxId, paths: [first] });
    assert.equal(drop.reason, 'busy');
    pending.resolve({ ok: true, copied: true });
    assert.equal((await task).copied, true);
    assert.equal((await drag(ev(stage), { key: 'link', boxId: null, at: Date.now() })).copied, true);
    assert.deepEqual(sent, [first, second]);
    assert.equal(h.store.getBox(boxId).items[0].key, 'file');
    assert.equal(fs.readFileSync(first, 'utf8'), '原文');
  } finally { await h.tray.stop(); }
});

test('舞台复制按键查真实路径，粘贴独立文件、文件夹和快捷方式，同名不覆盖', async () => {
  const dir = tempDir();
  const desk = path.join(dir, '桌面');
  fs.mkdirSync(desk);
  const first = path.join(desk, '今日.txt');
  const second = path.join(desk, '手账.lnk');
  const folder = path.join(dir, '照片');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, '图.txt'), '图');
  fs.writeFileSync(first, '原文');
  fs.writeFileSync(second, '快捷方式替身');
  fs.writeFileSync(path.join(desk, '今日 - 副本.txt'), '上次复制');
  const h = harness([{ items: [
    { key: 'a', parsePath: first }, { key: 'b', parsePath: second },
    { key: 'virtual', parsePath: '::{test}', isVirtual: true }, { key: 'outside', parsePath: folder },
  ] }, {}], { watchDesktop: [desk] });
  let clipboard = [];
  h.helper.copyFiles = async (files) => { clipboard = files; return { ok: true }; };
  h.helper.clipboardFiles = async () => clipboard;
  try {
    await h.tray.start();
    const stage = h.windows.created[0];
    const copy = h.ipc.handleMap.get('tray:copy-items');
    const paste = h.ipc.handleMap.get('tray:paste-items');
    const target = { boxId: h.ids[1], paths: [first] };
    assert.equal((await copy(ev(h.town), { keys: ['a'] })).ok, false);
    assert.equal((await paste(ev(h.town), target)).ok, false);
    assert.equal((await paste(ev(stage), target)).reason, 'empty');
    for (const key of ['outside', 'virtual', 'stale']) {
      assert.equal((await copy(ev(stage), { keys: ['a', key] })).ok, false);
    }
    assert.deepEqual(clipboard, []);
    assert.ok((await copy(ev(stage), { keys: ['a', 'b', 'a'], paths: [folder] })).ok);
    assert.deepEqual(clipboard, [first, second]);
    clipboard.push(folder, path.join(desk, '没找到.txt'), dir);
    const pending = paste(ev(stage), target);
    assert.equal((await paste(ev(stage), target)).reason, 'busy');
    const result = await pending;
    assert.equal(result.ok, true);
    assert.equal(result.failed, 2);
    assert.equal(h.store.getBox(h.ids[0]).items.length, 4);
    const out = h.store.getBox(h.ids[1]).items.map(it => it.parsePath);
    assert.deepEqual(out, ['今日 - 副本 (2).txt', '手账 - 副本.lnk', '照片'].map(name => path.join(desk, name)));
    assert.equal(fs.readFileSync(out[1], 'utf8'), '快捷方式替身');
    assert.equal(fs.readFileSync(path.join(out[2], '图.txt'), 'utf8'), '图');
    assert.equal(fs.readFileSync(out[0], 'utf8'), '原文');
    fs.writeFileSync(out[0], '新文');
    assert.equal(fs.readFileSync(first, 'utf8'), '原文');
    assert.equal(fs.readFileSync(path.join(desk, '今日 - 副本.txt'), 'utf8'), '上次复制');
    assert.equal(h.calls.some(v => v.startsWith('shortcut:')), false);
    assert.equal((await paste(ev(stage), { boxId: '已解除' })).reason, 'missing');
  } finally {
    await h.tray.stop();
  }
});

test('Delete 走系统删除桌面快捷方式，不碰目标文件、虚拟项或目录以外的项目', async () => {
  const desk = tempDir();
  const shortcut = path.join(desk, 'MusicGame.lnk');
  fs.writeFileSync(shortcut, '');
  const h = harness([
    { box: { x: 10, y: 10, title: '甲盒' }, items: [{ key: 'k_lnk', parsePath: shortcut, name: 'MusicGame', isVirtual: false }] },
  ], { watchDesktop: [desk] });
  try {
    await h.tray.start();
    const stage = h.windows.created[0];
    const del = h.ipc.handleMap.get('tray:delete-item');

    assert.equal((await del(ev(stage), { parsePath: 'D:\\MusicGame\\important.txt', key: 'x' })).reason, 'not-desktop');
    assert.equal((await del(ev(stage), { parsePath: '::{645FF040-5081-101B-9F08-00AA002F954E}', key: 'k_bin' })).reason, 'virtual');
    assert.equal(h.calls.some((c) => c.startsWith('recycle:')), false);

    const ok = await del(ev(stage), { parsePath: shortcut, key: 'k_lnk', boxId: h.ids[0] });
    assert.equal(ok.ok, true);
    assert.equal(h.calls.includes(`recycle:${shortcut}`), true);
    assert.equal(h.store.getBox(h.ids[0]).items.length, 0);
  } finally {
    await h.tray.stop();
  }
});

test('盒内文件和文件夹、散落网址和公共桌面遵循系统删除，取消或重复按不改变归属', async (t) => {
  const desk = tempDir();
  const pub = tempDir();
  const entries = ['日记.txt', '图集', '入口.url'].map((name, i) => ({
    key: 'item' + i, name, parsePath: path.join(i === 1 ? pub : desk, name), isVirtual: false, x: 0, y: 0,
  }));
  const h = harness([{ items: entries.slice(0, 2) }], { watchDesktop: [desk, pub] });
  t.after(() => h.tray.stop());
  h.items.splice(0, 2, ...entries);
  await h.tray.start();
  const stage = h.windows.created[0];
  const del = (data) => h.ipc.handleMap.get('tray:delete-item')(ev(stage), data);
  const target = { ...entries[0], boxId: h.ids[0] };
  assert.equal((await del({ ...target, key: entries[1].key })).ok, false);
  assert.equal((await del({ ...target, boxId: null })).ok, false);
  assert.equal(h.calls.some((c) => c.startsWith('recycle:')), false);
  const recycle = h.helper.recycleItem;
  let resolve;
  h.helper.recycleItem = () => new Promise((done) => { resolve = done; });
  const first = del(target);
  assert.equal((await del(target)).reason, 'busy');
  resolve({ ok: false, error: 'cancelled' });
  assert.equal((await first).ok, false);
  assert.equal(h.store.getBox(h.ids[0]).items.length, 2);
  h.helper.recycleItem = async (file) => {
    h.items.splice(h.items.findIndex((entry) => entry.parsePath === file), 1);
    return recycle(file);
  };
  for (const entry of entries) {
    const res = await del({ ...entry, boxId: entry === entries[2] ? null : h.ids[0] });
    assert.ok(res.ok);
    assert.equal(res.state.loose.some((item) => item.key === entry.key), false);
  }
  assert.deepEqual(h.calls.filter((c) => c.startsWith('recycle:')), entries.map((e) => 'recycle:' + e.parsePath));
  assert.equal(h.store.getBox(h.ids[0]).items.length, 0);
});

test('舞台没报出有效输入区域时保留原生图标，运行中设置失败也能退回桌面', async () => {
  const h = harness([{}]);
  const ready = h.windows.FakeBrowserWindow.prototype.loadFile;
  try {
    h.windows.FakeBrowserWindow.prototype.loadFile = function () {
      this.emit('ready-to-show');
      h.ipc.onMap.get('tray:stage-ready')(ev(this));
    };
    await assert.rejects(h.tray.start(), /缺少输入区域/);
    assert.ok(!h.calls.includes('hide'));
    h.windows.FakeBrowserWindow.prototype.loadFile = ready;
    assert.ok((await h.tray.start()).active);
    const win = h.windows.created.at(-1);
    win.setShape = () => { throw new Error('模拟原生区域设置失败'); };
    h.ipc.onMap.get('tray:stage-shape')(ev(win), null);
    await new Promise(setImmediate);
    assert.ok(h.calls.includes('show'));
    assert.ok(win.destroyed);
  } finally {
    await h.tray.stop();
  }
});

test('等舞台首帧和本窗状态就绪后才隐藏，恢复能取消加载，迟到信号无效', async () => {
  const h = harness([{}]);
  h.windows.FakeBrowserWindow.prototype.loadFile = function () { this.emit('ready-to-show'); };
  const starting = h.tray.start();
  const another = h.tray.spawnAtDefault();
  await new Promise(setImmediate);
  const ready = h.ipc.onMap.get('tray:stage-ready');
  ready(ev(h.town));
  await new Promise(setImmediate);
  assert.equal(h.windows.created.length, 1);
  assert.ok(!h.calls.includes('hide'));
  const old = h.windows.created[0];
  await h.tray.restoreNativeDesktop();
  ready(ev(old));
  assert.equal((await starting).active, false);
  await another;
  assert.equal(old.destroyed, true);
  assert.ok(!h.calls.includes('hide'));
  await h.tray.stop();
});

test('退出遇到未完成的隐藏，等它返回再恢复，不留下舞台和监听', async () => {
  const screen = new EventEmitter();
  const h = harness([{}], { screen });
  let hidden;
  h.helper.setDesktopVisible = async (visible) => {
    h.calls.push(visible ? 'show' : 'hide');
    if (!visible) await new Promise((resolve) => { hidden = resolve; });
    return { found: true, visible, wasVisible: !visible };
  };
  const boot = h.tray.start();
  await new Promise(setImmediate);
  assert.equal(h.calls.at(-1), 'hide');
  const closing = h.tray.stop();
  hidden();
  assert.equal((await boot).active, false);
  await closing;
  assert.deepEqual(h.calls.slice(-4), ['hide', 'show', 'detach', 'stop']);
  assert.equal(screen.listenerCount('display-added'), 0);
  assert.equal(h.windows.created[0].destroyed, true);
});

test('显示器变化后挂接失败，恢复原生桌面并保留原布局', async () => {
  const screen = new EventEmitter();
  const h = harness([{ box: { x: 2000, y: 20 } }], { screen });
  await h.tray.start();
  h.helper.attachDesktopLayer = async () => { throw new Error('模拟挂接失败'); };
  screen.emit('display-removed');
  await new Promise((resolve) => setTimeout(resolve, 550));
  assert.equal(screen.listenerCount('display-added'), 0);
  assert.equal(h.windows.created[0].destroyed, true);
  assert.equal(h.store.getBox(h.ids[0]).x, 2000);
  assert.ok(h.calls.includes('show'));
  await h.tray.stop();
});

test('舞台文件加载失败能重试，渲染进程退出后恢复且只恢复一次', async () => {
  const h = harness([{}]);
  const proto = h.windows.FakeBrowserWindow.prototype;
  const load = proto.loadFile;
  proto.loadFile = async () => { throw new Error('模拟加载失败'); };
  await assert.rejects(h.tray.start(), /模拟加载失败/);
  assert.ok(!h.calls.includes('hide'));
  proto.loadFile = load;
  await Promise.all([h.tray.start(), h.tray.start()]);
  assert.equal(h.calls.filter((v) => v === 'hide').length, 1);
  const stage = h.windows.created.at(-1);
  stage.webContents.emit('render-process-gone');
  await new Promise(setImmediate);
  assert.equal(stage.destroyed, true);
  await h.tray.stop();
  assert.equal(h.calls.filter((v) => v === 'show').length, 1);
});

test('不打开原先隐藏的图标，恢复找不到图标层或抛错时可以再试', async () => {
  const original = harness([{}]);
  original.helper.setDesktopVisible = async (visible) => {
    assert.equal(visible, false);
    return { found: true, visible, wasVisible: false };
  };
  assert.ok((await original.tray.start()).active);
  await original.tray.stop();
  const h = harness([{}]);
  let times = 0;
  h.helper.setDesktopVisible = async (visible) => {
    if (visible && ++times === 1) return { found: false, visible: false };
    if (visible && times === 2) throw new Error('模拟恢复失败');
    return { found: true, visible, wasVisible: !visible };
  };
  await h.tray.start();
  await h.tray.restoreNativeDesktop();
  await h.tray.restoreNativeDesktop();
  assert.equal(h.windows.created[0].destroyed, false);
  await h.tray.restoreNativeDesktop();
  assert.equal(h.windows.created[0].destroyed, true);
  await h.tray.stop();
  assert.equal(times, 3);
});

test('创建和拖出保存失败不发成功信号，舞台使用上一次落盘的布局', async () => {
  const h = harness([{ items: [dragItem('k1', '记事本')] }]);
  h.store.createBox = h.store.removeItem = h.store.updateBox = () => ({ ok: false, reason: 'storage' });
  assert.equal((await h.tray.spawnAtDefault()).reason, 'storage');
  assert.equal(h.windows.created.length, 0);
  await h.tray.start();
  const stage = h.windows.created[0];
  const remove = h.ipc.handleMap.get('tray:remove-item');
  assert.equal((await remove(ev(stage), { boxId: h.ids[0], key: 'k1' })).reason, 'storage');
  const update = h.ipc.handleMap.get('tray:update-box');
  assert.equal((await update(ev(stage), { id: h.ids[0], patch: { title: '没保存' } })).reason, 'storage');
  assert.notEqual(stage.sent.at(-1).payload.boxes[0].title, '没保存');
  assert.match(stage.sent.at(-1).payload.notice, /没能记下/);
  await h.tray.stop();
});

test('双屏开启大窗标志、传入双屏物理边界并附带多屏工作区', async () => {
  const h = harness([{ box: { x: 2000, y: 20, title: '副屏盒' } }], {
    screen: {
      screenToDipPoint: (pt) => pt,
      dipToScreenPoint: (pt) => pt,
      getAllDisplays: () => [
        { workArea: { x: 0, y: 0, width: 1920, height: 1040 } },
        { workArea: { x: 1920, y: 0, width: 1920, height: 1040 } },
      ],
    },
    desktopArea: () => ({ x: 0, y: 0, width: 3840, height: 1040 }),
  });
  // 模拟 Windows 把初建的透明窗口限制在主屏。只检查构造参数会漏掉这个问题。
  const proto = h.windows.FakeBrowserWindow.prototype;
  const load = proto.loadFile;
  proto.loadFile = function (...args) {
    this.bounds.width = 1920;
    load.apply(this, args);
  };
  await h.tray.start();
  const stage = h.windows.created[0];
  assert.equal(stage.options.enableLargerThanScreen, true);
  assert.equal(stage.getBounds().width, 3840, '初建被截短时也要让实际窗口覆盖两屏');
  assert.equal(h.calls.includes('attach:0,0,3840x1040'), true);
  const pushed = stage.sent.find((r) => r.channel === 'tray:state');
  assert.equal(pushed.payload.workAreas.length, 2);
});

test('双屏舞台显示后若仍只有一屏宽，不隐藏系统图标，保留副屏盒子位置', async () => {
  const h = harness([{ box: { x: 2130, y: 80, title: '副屏' } }], {
    workArea: () => ({ x: 0, y: 0, width: 1920, height: 1040 }),
    desktopArea: () => ({ x: 0, y: 0, width: 3840, height: 1040 }),
    screen: { getAllDisplays: () => [0, 1920].map(x => ({ workArea: { x, y: 0, width: 1920, height: 1040 } })) },
  });
  // 即使挂接报告成功，也要检查显示后实际能画到哪里。
  const proto = h.windows.FakeBrowserWindow.prototype;
  proto.getBounds = function () {
    return this.shown ? { ...this.bounds, width: 1920 } : { ...this.bounds };
  };
  await assert.rejects(h.tray.start(), /桌面舞台.*1920.*3840/);
  assert.equal(h.calls.includes('hide'), false);
  assert.equal(h.windows.created[0].destroyed, true);
  assert.equal(h.store.getBox(h.ids[0]).x, 2130);
  await h.tray.stop();
});

test('解除到最后一个盒子才恢复原生桌面并关闭舞台窗', async () => {
  const h = harness([
    { box: { x: 10, y: 10, title: '甲盒' }, items: [dragItem('k1', '记事本')] },
    { box: { x: 500, y: 10, title: '乙盒' } },
  ]);
  await h.tray.start();
  const stage = h.windows.created[0];
  const dissolve = h.ipc.handleMap.get('tray:dissolve-box');
  const first = await dissolve(ev(stage), { id: h.ids[1] });
  assert.equal(first.remainingCount, 1);
  assert.equal(h.calls.includes('show'), false);
  assert.equal(stage.destroyed, false);
  const second = await dissolve(ev(stage), { id: h.ids[0] });
  assert.equal(second.remainingCount, 0);
  assert.equal(h.calls.includes('detach'), true, '销毁舞台窗前先从桌面层解绑');
  assert.equal(h.calls.includes('show'), true);
  assert.equal(h.calls.includes('stop'), false);
  assert.equal(stage.destroyed, true);
  assert.equal(h.store.listBoxes().length, 0);

  // 重新拉出一个新盒时，不保留上一次已解除前的临时散落位置。
  h.calls.length = 0;
  await h.tray.spawnBox({ screenX: 300, screenY: 300 });
  const stage2 = h.windows.created[1];
  const pushed2 = stage2.sent.find((row) => row.channel === 'tray:state');
  const k1 = pushed2.payload.loose.find((i) => i.key === 'k1');
  assert.equal(k1.x, 20);
  assert.equal(k1.y, 20);
});

test('下载写入和改名合并刷新，目录重扫前后都能找回输入，区域变化后再隐藏仍会恢复', async t => {
  const desk = tempDir();
  const h = harness([{ box: {} }], { watchDesktop: [desk], inputCheckMs: 60000 });
  let hidden = false, release, checks = 0, reads = 0, checksAtQuick;
  const log = [];
  t.after(async () => {
    release?.();
    await h.tray.stop();
    fs.rmSync(desk, { recursive: true, force: true });
  });
  await h.tray.start();
  const stage = h.windows.created[0];
  const until = async (ok, message) => {
    for (let i = 0; i < 140; ++i) {
      if (ok()) return;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.fail(message);
  };
  h.helper.recordInput = value => log.push(value);
  h.helper.ensureStageVisible = async () => {
    ++checks;
    const legacyRestored = hidden;
    hidden = false;
    return { legacyRestored, inputVisible: !legacyRestored };
  };
  h.helper.listDesktopItems = async () => {
    reads++;
    if (reads === 1) await new Promise(resolve => { release = resolve; });
    if (reads === 2) hidden = true;
    if (reads === 3) checksAtQuick = checks;
    return h.items.slice();
  };
  const part = path.join(desk, '下载.mp4.crdownload');
  hidden = true;
  fs.writeFileSync(part, '单元测试替身');
  await until(() => release, '没有开始读目录');
  assert.equal(hidden, false, '读取图标前先修复');
  assert.equal(log[0], 'desktop-hidden');
  fs.appendFileSync(part, '第二段');
  fs.renameSync(part, path.join(desk, '下载.mp4'));
  await new Promise(resolve => setTimeout(resolve, 520));
  assert.equal(reads, 1, '慢枚举期间不能并发重扫');
  release();
  await until(() => log.filter(s => s === 'confirmed').length === 2, '改名后再次隐藏未复查');
  assert.deepEqual(log, ['desktop-hidden', 'confirmed', 'desktop-hidden', 'confirmed']);
  // 等补扫及其输入复核完成，再独立验证区域变化不会漏查或反复触发。
  await until(() => reads === 3, '改名后没有短补扫');
  await until(() => checks > checksAtQuick, '补扫后没有复查输入');
  hidden = true;
  const shape = h.ipc.onMap.get('tray:stage-shape');
  const previous = checks;
  for (let i = 0; i < 20; ++i) shape(ev(stage), [{ x: i, y: 10, width: 96, height: 96 }]);
  await until(() => log.length === 6, '区域变化没有复查');
  assert.equal(checks - previous, 2);
  assert.deepEqual(log.slice(-2), ['shape-hidden', 'confirmed']);
  shape(ev(stage), null);
  await h.tray.restoreNativeDesktop();
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(checks - previous, 2, '解绑时必须取消仍在等待的复查');
});

// 用时钟和目录通知替身控制事件顺序，不在真实桌面创建或改变任何条目。
async function watchedStage(t) {
  const desk = tempDir();
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  const watcher = new EventEmitter();
  watcher.close = () => watcher.removeAllListeners();
  t.mock.method(fs, 'watch', (dir, notify) => {
    assert.equal(dir, desk);
    return watcher.on('change', notify);
  });
  const h = harness([{ box: { x: 450, y: 400 } }], { watchDesktop: [desk] });
  t.after(async () => {
    await h.tray.stop();
    fs.rmSync(desk, { recursive: true, force: true });
  });
  await h.tray.start();
  h.notify = name => watcher.emit('change', 'rename', name);
  h.tick = async ms => {
    t.mock.timers.tick(ms);
    await new Promise(resolve => setImmediate(resolve));
  };
  h.current = () => h.windows.created[0].sent.filter(row => row.channel === 'tray:state').at(-1).payload.loose;
  return h;
}

test('下载完成从首次正式通知起合并 100ms，后续写入不延迟，Shell 漏图 320ms 后再扫', async t => {
  const h = await watchedStage(t);
  for (const ms of [100, 320, 900, 2400, 320]) await h.tick(ms);
  const reads = () => h.calls.filter(call => call === 'list').length;
  const baseline = reads();
  h.notify('甲.png.crdownload');
  await h.tick(50);
  h.notify('甲.png');
  h.items.push(desktopItem('one', '甲.png', 20, 220));
  await h.tick(70);
  h.notify('乙.png');
  h.notify('丙.tmp');
  await h.tick(29);
  assert.equal(reads(), baseline);
  assert.equal(h.current().length, 2);
  await h.tick(1);
  assert.equal(h.current().length, 3);
  h.items.push(desktopItem('two', '乙.png', 20, 320));
  h.notify('丙.tmp');
  await h.tick(319);
  assert.equal(h.current().length, 3);
  await h.tick(1);
  assert.equal(h.current().length, 4);
  assert.equal(reads(), baseline + 2);
});

test('连续下载的临时文件最迟 1800ms 核对，正式文件成批落地每 320ms 至多扫一次', async t => {
  const h = await watchedStage(t);
  for (const ms of [100, 320, 900, 2400]) await h.tick(ms);
  const scans = [];
  h.helper.listDesktopItems = async () => {
    scans.push(Date.now());
    return h.items.slice();
  };
  const start = Date.now();
  for (let i = 0; i < 18; ++i) {
    h.notify(['甲.crdownload', '乙.PART', '丙.tmp'][i % 3]);
    await h.tick(100);
  }
  assert.deepEqual(scans, [start + 1800]);
  for (let i = 0; i < 33; ++i) {
    h.notify('文件' + i + '.png');
    await h.tick(30);
  }
  assert.equal(scans.length, 4);
  assert.ok(scans.slice(1).every((at, i) => at - scans[i] >= 320));
  h.items.push(desktopItem('last', '最后一张', 20, 320));
  await h.tick(320);
  assert.ok(h.current().some(item => item.key === 'last'));
});

test('回收站空满只换图标，Shell 通知后合并刷新，状态不变不重推舞台', async t => {
  const h = await watchedStage(t);
  const bin = {
    key: 'bin', name: '回收站', parsePath: '::{645FF040-5081-101B-9F08-00AA002F954E}',
    x: 20, y: 420, isVirtual: true, iconPath: 'Q:\\cache\\bin-v2-empty.png',
  };
  const named = desktopItem('named', '回收站', 20, 520);
  h.items.push(bin, named);
  const listVersion = async () => (await h.tray.organize({ command: 'tray list' }, 'owner', () => {})).version;
  const originalVersion = await listVersion();
  for (const ms of [100, 320, 900, 2400]) await h.tick(ms);
  const reads = () => h.calls.filter(call => call === 'list').length;
  const pushes = () => h.windows.created[0].sent.filter(row => row.channel === 'tray:state').length;
  const baseline = reads();
  const before = pushes();
  h.helper.shell();
  h.helper.shell();
  await h.tick(99);
  assert.equal(reads(), baseline);
  bin.iconPath = 'Q:\\cache\\bin-v2-full.png';
  await h.tick(1);
  await h.tick(320);
  const loose = h.current();
  assert.equal(loose.find(item => item.key === 'bin').iconUrl.includes('bin-v2-full.png'), true);
  assert.equal(loose.find(item => item.key === 'named').iconUrl, '');
  assert.equal(await listVersion(), originalVersion, '只换空满图标不作废现有整理预览');
  assert.ok(reads() > baseline);
  const listed = reads();
  const shown = pushes();
  h.helper.shell();
  await h.tick(100);
  await h.tick(320);
  assert.equal(reads() > listed, true);
  assert.equal(pushes(), shown, '图标未变时不重推整舞台');
  assert.ok(shown > before);
  bin.iconPath = 'Q:\\cache\\bin-v2-empty.png';
  h.helper.shell();
  await h.tick(100);
  await h.tick(320);
  assert.equal(h.current().find(item => item.key === 'bin').iconUrl.includes('bin-v2-empty.png'), true);
  const held = h.current().find(item => item.key === 'bin').iconUrl;
  h.helper.shell();
  await h.tick(100);
  await h.tick(320);
  assert.equal(h.current().find(item => item.key === 'bin').iconUrl, held, '查询失败时沿用最后可信图标');
});

test('盒内回收站只换图，隐藏回收站不额外创建', async t => {
  const desk = tempDir();
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  const watcher = new EventEmitter();
  watcher.close = () => watcher.removeAllListeners();
  t.mock.method(fs, 'watch', () => watcher);
  const bin = {
    key: 'bin', name: 'Recycle Bin', parsePath: '::{645FF040-5081-101B-9F08-00AA002F954E}',
    x: 20, y: 420, isVirtual: true, iconPath: 'Q:\\cache\\bin-v2-empty.png',
  };
  const boxed = harness([{ box: { title: '系统' }, items: [bin] }], { watchDesktop: [desk] });
  t.after(async () => {
    await boxed.tray.stop();
    fs.rmSync(desk, { recursive: true, force: true });
  });
  boxed.items.splice(0, boxed.items.length, bin);
  await boxed.tray.start();
  const tick = async ms => {
    t.mock.timers.tick(ms);
    await new Promise(resolve => setImmediate(resolve));
  };
  for (const ms of [100, 320, 900, 2400]) await tick(ms);
  const first = boxed.windows.created[0].sent.filter(row => row.channel === 'tray:state').at(-1).payload;
  assert.equal(first.boxes[0].items[0].iconUrl.includes('bin-v2-empty.png'), true);
  bin.iconPath = 'Q:\\cache\\bin-v2-full.png';
  boxed.helper.shell();
  await tick(100);
  await tick(320);
  const next = boxed.windows.created[0].sent.filter(row => row.channel === 'tray:state').at(-1).payload;
  assert.equal(next.boxes[0].items[0].iconUrl.includes('bin-v2-full.png'), true);
  assert.equal(next.boxes[0].items[0].key, 'bin');

  const hidden = harness([{ box: { title: '空' } }]);
  t.after(() => hidden.tray.stop());
  await hidden.tray.start();
  const state = hidden.ipc.handleMap.get('tray:stage-state')(ev(hidden.windows.created[0]));
  assert.equal(state.loose.some(item => /645FF040-5081-101B-9F08-00AA002F954E/i.test(item.parsePath)), false);
  assert.equal(state.boxes[0].items.length, 0);
});

test('首帧与监听间落地，第一次 Shell 仍漏图，补扫找齐；瞬时空清单不清屏，确定删除后才收回', async t => {
  const h = await watchedStage(t);
  const stage = h.windows.created[0];
  const first = desktopItem('one', '第一张', 20, 220);
  const second = desktopItem('two', '第二张', 20, 320);
  h.items.push(first);
  await h.tick(100);
  assert.equal(h.current().length, 3);
  h.items.push(second);
  await h.tick(320);
  assert.equal(h.current().length, 4, '没有下一次目录事件也找齐文件');
  await h.tick(900);
  const snapshot = h.items.splice(0);
  await h.tick(2400);
  assert.equal(h.current().length, 4);
  h.items.push(...snapshot);
  await h.tick(900);
  assert.equal(h.current().length, 4);
  h.items.pop();
  await h.tick(45000);
  assert.equal(h.current().length, 4, '漏通知时也给 Shell 一次复核机会');
  await h.tick(900);
  assert.equal(h.current().length, 3);
  h.items.length = 0;
  await h.tick(45000);
  await h.tick(900);
  assert.equal(h.current().length, 0, '连续确认的空目录可正常清空');
  assert.equal(stage.isDestroyed(), false);
  await h.tray.restoreNativeDesktop();
  const reads = h.calls.filter(call => call === 'list').length;
  await h.tick(90000);
  assert.equal(h.calls.filter(call => call === 'list').length, reads);
});

test('清单连续失败先留住可用画面，再退出接管，盒内归属仍在', async t => {
  const h = await watchedStage(t);
  h.helper.listDesktopItems = async () => { throw new Error('模拟 Shell 不可用'); };
  await h.tick(400);
  await h.tick(900);
  assert.equal(h.current().length, 2);
  assert.equal(h.windows.created[0].isDestroyed(), false);
  await h.tick(2400);
  assert.equal(h.windows.created[0].isDestroyed(), true);
  assert.equal(h.calls.filter(call => call === 'show').length, 1);
  assert.equal(h.store.listBoxes().length, 1);
});

test('新建快捷方式立即从盒内拖出，Shell 尚未列出时也能显示和移动', async t => {
  const h = await watchedStage(t);
  const stage = h.windows.created[0], boxId = h.ids[0];
  const drop = await h.ipc.handleMap.get('tray:drop-external')(ev(stage), { boxId, paths: ['D:\\示例目录'] });
  assert.equal(drop.ok, true);
  const key = drop.state.boxes[0].items[0].key;
  const result = await h.ipc.handleMap.get('tray:remove-item')(ev(stage), { boxId, key, pos: { x: 205, y: 54 } });
  assert.equal(result.state.loose.find(item => item.key === key).x, 205);
  h.ipc.onMap.get('tray:move-loose')(ev(stage), { key, x: 316, y: 54 });
  await h.tick(400);
  assert.equal(h.current().find(item => item.key === key).x, 316);
  h.items.push({ ...drop.state.boxes[0].items[0], x: 20, y: 20 });
  await h.tick(900);
  assert.equal(h.current().find(item => item.key === key).x, 316);
});

test('原生通知失效时主进程复核当前句柄，不堆积请求，解除后停止', async (t) => {
  const h = harness([{ box: {} }], { inputCheckMs: 10 });
  t.after(() => h.tray.stop());
  const log = [];
  const handles = [];
  let done;
  h.helper.recordInput = (state) => log.push(state);
  h.helper.ensureStageVisible = (hwnd) => {
    handles.push(hwnd);
    return new Promise(resolve => { done = resolve; });
  };
  await h.tray.start();
  const stage = h.windows.created[0];
  stage.getNativeWindowHandle = () => 43;
  await new Promise(resolve => setTimeout(resolve, 55));
  assert.deepEqual(handles, [43]);
  stage.getNativeWindowHandle = () => 51;
  done({ legacyRestored: true });
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.deepEqual(handles, [43, 51]);
  assert.deepEqual(log, ['recovered']);
  await h.tray.restoreNativeDesktop();
  done({ legacyRestored: true });
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.deepEqual(handles, [43, 51]);
  assert.deepEqual(log, ['recovered']);
});

test('退出先恢复原生桌面再停下小助手；窗口焦点仅按面板需要切换', async () => {
  const h = harness([{ box: { x: 10, y: 10, title: '甲盒' } }]);
  await h.tray.start();
  const stage = h.windows.created[0];
  h.ipc.onMap.get('tray:stage-focus')(ev(stage), true);
  assert.equal(stage.focusable, true);
  h.ipc.onMap.get('tray:stage-focus')(ev(stage), false);
  assert.equal(stage.focusable, false);
  await h.tray.stop();
  const hideAt = h.calls.indexOf('hide');
  const showAt = h.calls.indexOf('show');
  const stopAt = h.calls.indexOf('stop');
  assert.ok(hideAt >= 0 && hideAt < showAt && showAt < stopAt);
  assert.equal(stage.destroyed, true);
});

test('只认小镇窗口与舞台主框架；多屏和高 DPI 坐标正确换算', async () => {
  const menuCalls = [];
  const h = harness([{ box: { x: 20, y: 20, title: '副屏盒' } }], {
    screen: {
      screenToDipPoint: (pt) => ({ x: Math.round(pt.x / 1.5), y: Math.round(pt.y / 1.5) }),
      dipToScreenPoint: (pt) => ({ x: Math.round(pt.x * 1.5), y: Math.round(pt.y * 1.5) }),
    },
    desktopArea: () => ({ x: -1280, y: 0, width: 2560, height: 720 }),
  });
  h.helper.openContextMenu = async (parsePath, x, y) => { menuCalls.push({ parsePath, x, y }); return { invoked: false }; };
  await h.tray.start();
  const stage = h.windows.created[0];
  assert.deepEqual(stage.bounds, { x: -1280, y: 0, width: 2560, height: 720 });
  const stranger = townWindow();
  assert.equal((await h.ipc.handleMap.get('town:spawn-tray-box')(ev(stranger), { screenX: 400, screenY: 300 })).reason, 'window');
  assert.equal((await h.ipc.handleMap.get('tray:launch-item')(ev(stranger), { parsePath: 'C:\\a.lnk' })).reason, 'window');
  const feel = h.ipc.handleMap.get('tray:feel');
  assert.equal(feel(ev(stranger)), null);
  assert.equal(feel({ ...ev(stage), senderFrame: {} }), null);
  assert.deepEqual(feel(ev(stage)), require('./feel.json').tray);
  await h.ipc.handleMap.get('tray:context-menu')(ev(stage), { parsePath: 'C:\\a.lnk', x: 200, y: 100 });
  assert.deepEqual(menuCalls, [{ parsePath: 'C:\\a.lnk', x: 300, y: 150 }]);
});

test('新建按本机语言取名，十二个预览跨语言松手仍与落地相同，旧名不改写', async t => {
  let locale = 'en', preview;
  const h = harness(['办公盒子', '收纳盒', 'Box'].map(title => ({ box: { title } })), {
    interfaceLanguage: () => locale,
    fxLayer: {
      trayPullStart(data) { preview = data; },
      trayPullEnd: () => ({ popped: true, screenX: 480, screenY: 350 }),
      burst() {},
    },
  });
  t.after(() => h.tray.stop());
  await h.tray.start();
  assert.equal(h.windows.created[0].options.title, 'NotePair · Desktop boxes');
  assert.equal((await h.tray.spawnAtDefault()).box.title, 'Work Box');
  const pull = h.ipc.handleMap.get('town:drawer-pull');
  const { groups } = require('./tray-words.js');
  for (const language of ['en', 'zh-CN']) {
    locale = language;
    const seen = new Set();
    for (let i = 0; i < physics.THEME_ICONS.length; i++) {
      await pull(ev(h.town), { phase: 'start', kind: 'tray-box', anchor: { x: 50, y: 50 } });
      locale = language === 'en' ? 'zh-CN' : 'en';
      const { box } = await pull(ev(h.town), { phase: 'end', kind: 'tray-box' });
      seen.add(box.icon);
      const icon = physics.THEME_ICONS.find(item => item.id === box.icon);
      assert.equal(preview.label, language === 'en' ? groups.trayDefault[icon.id][1] : icon.name + '盒子');
      assert.equal(box.title, preview.label);
      assert.equal(h.store.getBox(box.id).title, preview.label);
      locale = language;
    }
    assert.equal(seen.size, 12);
  }
  assert.equal((await h.tray.spawnAtDefault()).box.title, '办公盒子');
  locale = 'en';
  for (const title of ['办公盒子', '收纳盒', 'Box']) {
    const created = await h.tray.spawnBox({ title, icon: 'game', screenX: 250, screenY: 260 });
    assert.equal(created.box.title, title);
  }
  assert.deepEqual(h.ids.map(id => h.store.getBox(id).title), ['办公盒子', '收纳盒', 'Box']);
  assert.equal(h.windows.created.length, 1);
});

test('舞台通知按回执时语言区分写盘、已删未保存、已建快捷方式与恢复图标未完成', async t => {
  const desk = tempDir();
  let locale = 'zh-CN';
  const item = { key: 'k1', name: '办公盒子', parsePath: path.join(desk, '办公盒子.lnk') };
  const h = harness([{ items: [item] }], { watchDesktop: [desk], interfaceLanguage: () => locale });
  t.after(async () => {
    await h.tray.stop();
    fs.rmSync(desk, { recursive: true, force: true });
  });
  h.helper.listDesktopItems = async () => [item];
  await h.tray.start();
  const win = h.windows.created[0];
  assert.equal(win.options.title, 'NotePair · 桌面收纳盒');
  const last = () => win.sent.at(-1).payload.notice;
  const invoke = (name, payload) => h.ipc.handleMap.get('tray:' + name)(ev(win), payload);
  const id = h.ids[0];
  h.store.updateBox = h.store.removeItem = h.store.putItems = () => ({ ok: false, reason: 'storage' });
  await invoke('update-box', { id, patch: { title: '新标题' } });
  assert.match(last(), /没能记下/);
  h.helper.recycleItem = async () => { locale = 'en'; return { ok: true }; };
  const result = await invoke('delete-item', { ...item, boxId: id });
  assert.equal(result.recycled, true);
  assert.match(last(), /Item deleted.*wasn’t saved/);
  await invoke('drop-external', { boxId: id, paths: ['Q:\\mock\\example.txt'] });
  assert.match(last(), /shortcuts created.*wasn’t saved/);
  await invoke('update-box', { id, patch: { title: 'Box' } });
  assert.match(last(), /Couldn’t save the box change/);
  const original = h.helper.setDesktopVisible;
  h.helper.setDesktopVisible = async () => ({ found: false, visible: false });
  await invoke('dissolve-box', { id });
  assert.match(last(), /restore desktop icons.*system tray/);
  assert.equal(win.destroyed, false);
  h.helper.setDesktopVisible = original;
});

test('缺少动画层仍能拖出独立窗口，点按、取消和权限失效不打开', async t => {
  let cursor = { x: 64, y: 52 }, allowed = true;
  const opened = [];
  const h = harness([], {
    screen: { getCursorScreenPoint: () => cursor },
    canOpenKb: () => allowed,
    onOpenKb: p => opened.push(p),
  });
  t.after(() => h.tray.stop());
  await h.tray.start();
  const call = h.ipc.handleMap.get('town:drawer-pull');
  const pull = phase => call(ev(h.town), { phase, kind: 'kb', anchor: { x: 60, y: 50 } });
  await pull('start');
  assert.equal((await pull('end')).popped, false);
  cursor = { x: -900, y: -80 };
  await pull('start');
  await pull('cancel');
  await pull('end');
  assert.equal(opened.length, 0);
  await pull('start');
  await pull('end');
  assert.deepEqual(opened, [cursor]);
  await pull('start');
  allowed = false;
  await pull('end');
  assert.equal(opened.length, 1);
});

test('抽屉第 3 排与全桌面拉出可跨屏落地收纳盒、知识库或照片墙', async () => {
  const fxCalls = [];
  let kbAllowed = true;
  const kbOpened = [], photosOpened = [];
  const h = harness([], {
    fxLayer: {
      trayPullStart: (data) => fxCalls.push(['pullStart', data]),
      trayPullEnd: () => ({ popped: true, screenX: 900, screenY: 420 }),
      trayPullCancel: () => fxCalls.push(['pullCancel']),
      burst: (data) => fxCalls.push(['burst', data.kind]),
    },
    canOpenKb: () => kbAllowed,
    onOpenKb: (pt) => kbOpened.push(pt),
    onOpenPhotos: (pt) => photosOpened.push(pt),
  });
  await h.tray.start();
  const pull = h.ipc.handleMap.get('town:drawer-pull');
  await pull(ev(h.town), { phase: 'start', kind: 'tray-box', anchor: { x: 100, y: 100 } });
  const spawned = await pull(ev(h.town), { phase: 'end', kind: 'tray-box' });
  assert.equal(spawned.popped, true);
  assert.equal(h.store.listBoxes().length, 1);
  assert.ok(fxCalls.some(([kind]) => kind === 'pullStart'));
  assert.ok(fxCalls.some(([kind, arg]) => kind === 'burst' && arg === 'sparks'));
  await pull(ev(h.town), { phase: 'start', kind: 'kb', anchor: { x: 100, y: 100 } });
  await pull(ev(h.town), { phase: 'end', kind: 'kb' });
  assert.deepEqual(kbOpened, [{ x: 900, y: 420 }]);
  const photos = { phase: 'start', kind: 'photos', anchor: { x: 70, y: 120 } };
  await pull(ev(h.town), photos);
  assert.equal(fxCalls.at(-1)[1].kind, 'photos');
  await pull(ev(h.town), { phase: 'end', kind: 'photos' });
  assert.deepEqual(photosOpened, [{ x: 900, y: 420 }]);
  assert.equal(h.store.listBoxes().length, 1);
  await pull(ev(h.town), photos);
  kbAllowed = false;
  await pull(ev(h.town), { phase: 'end', kind: 'photos' });
  assert.equal(photosOpened.length, 1);
  assert.equal((await pull(ev(h.town), photos)).ok, false);
  assert.equal((await pull(ev(h.town), { phase: 'start', kind: 'kb', anchor: { x: 100, y: 100 } })).ok, false);
});

test('舞台渲染散落图标不用灰白按钮框，美化面板打开时点击空白桌面关闭并恢复穿透', async () => {
  const shapeCalls = [];
  const focusCalls = [];
  let onStateCb = null;
  function makeEl(tag) {
    const classes = new Set();
    const attrs = new Map();
    const listeners = new Map();
    const children = [];
    const el = {
      tagName: tag.toUpperCase(),
      style: { setProperty() {} },
      dataset: {},
      children,
      clientWidth: 1200,
      clientHeight: 800,
      isConnected: true,
      classList: {
        add: (...names) => names.forEach((n) => classes.add(n)),
        remove: (...names) => names.forEach((n) => classes.delete(n)),
        toggle: (n, force) => (force === undefined ? (classes.has(n) ? classes.delete(n) : classes.add(n)) : (force ? classes.add(n) : classes.delete(n))),
        contains: (n) => classes.has(n),
      },
      append: (...args) => args.forEach((a) => {
        if (a && typeof a === 'object') {
          if (a.parentElement && a.parentElement !== el) {
            const old = a.parentElement.children.indexOf(a);
            if (old >= 0) a.parentElement.children.splice(old, 1);
          }
          a.parentElement = el;
          if (!children.includes(a)) children.push(a);
        }
      }),
      appendChild: (a) => {
        if (a && typeof a === 'object') {
          if (a.parentElement && a.parentElement !== el) {
            const old = a.parentElement.children.indexOf(a);
            if (old >= 0) a.parentElement.children.splice(old, 1);
          }
          a.parentElement = el;
          if (!children.includes(a)) children.push(a);
        }
        return a;
      },
      remove: () => {
        el.removed = true;
        if (el.parentElement) {
          const idx = el.parentElement.children.indexOf(el);
          if (idx >= 0) el.parentElement.children.splice(idx, 1);
          el.parentElement = null;
        }
      },
      setAttribute: (k, v) => attrs.set(k, v),
      setPointerCapture() {},
      releasePointerCapture() {},
      getBoundingClientRect: () => ({ left: 10, top: 10, width: 280, height: 220, right: 290, bottom: 230 }),
      closest: (sel) => {
        let cur = el;
        const wanted = sel.split(',').map((s) => s.trim().replace(/^\./, ''));
        while (cur) {
          if (wanted.some((cls) => cur.classList && cur.classList.contains(cls))) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      querySelector: (sel) => el.querySelectorAll(sel)[0] || null,
      querySelectorAll: (sel) => {
        const res = [];
        const wanted = sel.split(',').map((s) => s.trim().replace(/^\./, ''));
        const walk = (node) => {
          for (const ch of node.children || []) {
            if (wanted.some((cls) => ch.classList && ch.classList.contains(cls))) res.push(ch);
            walk(ch);
          }
        };
        walk(el);
        return res;
      },
      addEventListener: (type, fn) => {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      emit: (type, evObj) => {
        for (const fn of listeners.get(type) || []) fn(evObj);
      },
    };
    Object.defineProperty(el, 'className', {
      get: () => Array.from(classes).join(' '),
      set: (val) => {
        classes.clear();
        String(val).split(/\s+/).filter(Boolean).forEach((p) => classes.add(p));
      },
    });
    Object.defineProperty(el, 'textContent', {
      get: () => el._text || '',
      set: (val) => {
        el._text = val;
        if (val === '') children.length = 0;
      },
    });
    Object.defineProperty(el, 'innerHTML', {
      get: () => el._html || '',
      set: (val) => {
        el._html = val;
        if (String(val).includes('js-edit')) {
          const crest = makeEl('div'); crest.className = 'box-crest';
          const ico = makeEl('span'); ico.className = 'box-big-ico';
          const tw = makeEl('span'); tw.className = 'box-title-wrap';
          crest.append(ico, tw);
          const editBtn = makeEl('button'); editBtn.className = 'ink-button js-edit';
          const tearBtn = makeEl('button'); tearBtn.className = 'ink-button js-tear';
          el.append(crest, editBtn, tearBtn);
        }
      },
    });
    return el;
  }
  const stageEl = makeEl('div'); stageEl.id = 'stage';
  const deskIcons = makeEl('div'); deskIcons.id = 'deskIcons';
  const boxesLayer = makeEl('div'); boxesLayer.id = 'boxesLayer';
  stageEl.append(deskIcons, boxesLayer);
  const winListeners = new Map();
  const docListeners = new Map();
  const winObj = {
    trayBoxPhysics: physics,
    trayStageApi: {
      stageReady() {},
      getState: () => Promise.resolve({
        ok: true,
        origin: { x: 0, y: 0 },
        workArea: WORK,
        artBaseUrl: '',
        boxes: [{ id: 'b1', title: '办公盒子', icon: 'work', color: 'butter', x: 50, y: 50, cols: 3, rows: 2, items: [] }],
        loose: [desktopItem('k1', '记事本', 20, 20)],
      }),
      updateBox: () => Promise.resolve({ ok: true }),
      putItem: () => Promise.resolve({ ok: true }),
      removeItem: () => Promise.resolve({ ok: true }),
      moveLoose() {},
      dissolveBox: () => Promise.resolve({ ok: true }),
      launchItem: () => Promise.resolve({ ok: true }),
      contextMenu: () => Promise.resolve({ ok: true }),
      dropExternal: () => Promise.resolve({ ok: true }),
      setStageShape: (rects) => shapeCalls.push(rects),
      focusWindow: (f) => focusCalls.push(f),
      filePath: () => '',
      onState: (fn) => { onStateCb = fn; },
      onBlur() {},
    },
    matchMedia: () => ({ matches: true }),
    requestAnimationFrame() {},
    setTimeout: (fn) => { fn(); return 1; },
    clearTimeout() {},
    addEventListener: (t, fn) => {
      if (!winListeners.has(t)) winListeners.set(t, []);
      winListeners.get(t).push(fn);
    },
  };
  const docObj = {
    getElementById: (id) => ({ stage: stageEl, deskIcons, boxesLayer }[id] || null),
    createElement: (tag) => makeEl(tag),
    elementFromPoint: () => null,
    addEventListener: (t, fn) => {
      if (!docListeners.has(t)) docListeners.set(t, []);
      docListeners.get(t).push(fn);
    },
  };
  const ctx = vm.createContext({ window: winObj, document: docObj, Math, performance, Number, Array, Object, Map, Set, Promise, String });
  loadStage(ctx);
  onStateCb({
    origin: { x: 0, y: 0 },
    workArea: WORK,
    artBaseUrl: 'file:///D:/doubear/assets/art/desktop-tray/',
    boxes: [{ id: 'b1', title: '办公盒子', icon: 'work', color: 'butter', x: 50, y: 50, cols: 3, rows: 2, items: [] }],
    loose: [desktopItem('k1', '记事本', 20, 20)],
  });
  // 散落桌面图标必须是纯透明 div，不用 button 默认灰框。
  assert.equal(deskIcons.children[0].tagName, 'DIV');
  assert.equal(deskIcons.children[0].className, 'desk-icon');
  const editBtn = stageEl.querySelector('.js-edit');
  editBtn.emit('click', { stopPropagation() {} });
  assert.ok(stageEl.querySelector('.customize-panel'), '点编辑打开美化面板');
  assert.equal(shapeCalls.at(-1), null, '面板开着时接住点击空白');
  assert.equal(focusCalls.at(-1), true);
  const input = stageEl.querySelector('.slip-input');
  input.value = '新名字';
  input.emit('input', {});
  const titleWrap = stageEl.querySelector('.box-title-wrap');
  assert.equal(titleWrap.children.map((node) => node.textContent).join(''), '新名字');
  const mint = stageEl.querySelectorAll('.color-dot').find((dot) => dot.dataset.c === 'mint');
  mint.emit('click', {});
  assert.equal(stageEl.querySelector('.glass-box').dataset.color, 'mint');
  const picks = stageEl.querySelectorAll('.icon-pick-btn');
  assert.equal(picks.length, 12);
  assert.equal(stageEl.querySelector('.customize-panel').style.height, '448px');
  for (const [id, cell] of [['finance', 'left'], ['education', 'center'], ['fitness', 'right']]) {
    const pick = picks.find(btn => btn.dataset.ic === id);
    pick.emit('click', {});
    assert.equal(pick.classList.contains('is-picked'), true);
    assert.ok(pick.innerHTML.includes('tray-topics.webp#tray-' + cell));
    assert.equal(stageEl.querySelector('.box-big-ico').innerHTML, pick.innerHTML);
  }
  const game = picks.find((btn) => btn.dataset.ic === 'game');
  game.emit('click', {});
  assert.ok(stageEl.querySelector('.box-big-ico').innerHTML.includes('tray-game.png'));
  assert.equal(game.classList.contains('is-picked'), true);
  // 点击桌面空白处，面板关掉且恢复穿透。
  for (const fn of docListeners.get('pointerdown') || []) fn({ target: stageEl, clientX: 500, clientY: 500 });
  assert.equal(focusCalls.at(-1), false);
  assert.equal(shapeCalls.at(-1).length, 2, '面板关闭后只留下盒子和散落图标');
  assert.deepEqual(shapeCalls[0], shapeCalls.at(-1));
});

test('抽屉第 3 排并排、托盘和单窗舞台打包清单齐全', () => {
  const html = fs.readFileSync(path.join(__dirname, 'town.html'), 'utf8');
  const rows = html.slice(html.indexOf('id="toolShelf"')).split('class="shelf-row"');
  assert.equal(rows.length, 4, '收纳盒与知识库并到第 3 排');
  const trayRow = rows[3].slice(0, rows[3].indexOf('</div>'));
  assert.match(trayRow, /id="shelfKb"/);
  assert.match(trayRow, /id="shelfPhotos"[^>]*><img src="photo-camera\.svg"/);
  assert.match(trayRow, /id="shelfTrayBox"/);
  assert.doesNotMatch(trayRow, /id="shelfTrayBox"[^>]*\shidden/);
  const preload = fs.readFileSync(path.join(__dirname, 'tray-stage-preload.cjs'), 'utf8');
  assert.match(preload, /exposeInMainWorld\('trayStageApi'/);
  assert.ok(!/ipcRenderer\.(send|invoke)\(\s*[a-zA-Z]/.test(preload), '通道名必须写死');
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
  for (const name of ['desktop-tray.cjs', 'tray-box-physics.cjs', 'tray-stage.html', 'tray-stage.css', 'tray-stage.js', 'tray-stage-fx.js', 'tray-stage-panel.js', 'tray-stage-preload.cjs']) {
    assert.ok(pkg.build.files.includes(name), name);
    assert.ok(fs.existsSync(path.join(__dirname, name)));
  }
});

test('拖入图标带 key 参与物理弹簧排序，增量同步保留未动节点且解除不乱飞', async (t) => {
  let rafFn = null;
  let rafCalls = 0;
  let onStateCb = null;
  function makeStageEl(tag) {
    const classes = new Set();
    const listeners = new Map();
    const children = [];
    const el = {
      tagName: tag.toUpperCase(),
      style: { setProperty() {} },
      dataset: {},
      setAttribute(k, v) { this[k] = v; },
      children,
      clientWidth: 1200,
      clientHeight: 800,
      isConnected: true,
      classList: {
        add: (...names) => names.forEach((n) => classes.add(n)),
        remove: (...names) => names.forEach((n) => classes.delete(n)),
        toggle: (n, force) => (force === undefined ? (classes.has(n) ? classes.delete(n) : classes.add(n)) : (force ? classes.add(n) : classes.delete(n))),
        contains: (n) => classes.has(n),
      },
      append: (...args) => args.forEach((a) => {
        if (a && typeof a === 'object') {
          if (a.parentElement && a.parentElement !== el) {
            const old = a.parentElement.children.indexOf(a);
            if (old >= 0) a.parentElement.children.splice(old, 1);
          }
          a.parentElement = el;
          if (!children.includes(a)) children.push(a);
        }
      }),
      appendChild: (a) => {
        if (a && typeof a === 'object') {
          if (a.parentElement && a.parentElement !== el) {
            const old = a.parentElement.children.indexOf(a);
            if (old >= 0) a.parentElement.children.splice(old, 1);
          }
          a.parentElement = el;
          if (!children.includes(a)) children.push(a);
        }
        return a;
      },
      remove: () => {
        el.removed = true;
        if (el.parentElement) {
          const idx = el.parentElement.children.indexOf(el);
          if (idx >= 0) el.parentElement.children.splice(idx, 1);
          el.parentElement = null;
        }
      },
      setPointerCapture() {},
      releasePointerCapture() {},
      getBoundingClientRect: () => (classes.has('box-physics-area')
        ? { left: 50, top: 90, width: 284, height: 190, right: 334, bottom: 280 }
        : { left: 50, top: 50, width: 284, height: 230, right: 334, bottom: 280 }),
      closest: (sel) => {
        let cur = el;
        const wanted = sel.split(',').map((s) => s.trim().replace(/^\./, ''));
        while (cur) {
          if (wanted.some((cls) => cur.classList && cur.classList.contains(cls))) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      querySelector: (sel) => el.querySelectorAll(sel)[0] || null,
      querySelectorAll: (sel) => {
        const res = [];
        const wanted = sel.split(',').map((s) => s.trim().replace(/^\./, ''));
        const walk = (node) => {
          for (const ch of node.children || []) {
            if (wanted.some((cls) => ch.classList && ch.classList.contains(cls))) res.push(ch);
            walk(ch);
          }
        };
        walk(el);
        return res;
      },
      addEventListener: (type, fn) => {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener: (type, fn) => {
        listeners.set(type, (listeners.get(type) || []).filter((f) => f !== fn));
      },
      emit: (type, evObj) => {
        for (const fn of listeners.get(type) || []) fn({ type, target: el, ...evObj });
      },
    };
    Object.defineProperty(el, 'className', {
      get: () => Array.from(classes).join(' '),
      set: (val) => {
        classes.clear();
        String(val).split(/\s+/).filter(Boolean).forEach((p) => classes.add(p));
      },
    });
    Object.defineProperty(el, 'textContent', {
      get: () => el._text || '',
      set: (val) => {
        el._text = val;
        if (val === '') {
          children.forEach((ch) => { ch.parentElement = null; });
          children.length = 0;
        }
      },
    });
    Object.defineProperty(el, 'innerHTML', {
      get: () => el._html || '',
      set: (val) => {
        el._html = val;
        if (String(val).includes('js-edit')) {
          const crest = makeStageEl('div'); crest.className = 'box-crest';
          const ico = makeStageEl('span'); ico.className = 'box-big-ico';
          const tw = makeStageEl('span'); tw.className = 'box-title-wrap';
          crest.append(ico, tw);
          const editBtn = makeStageEl('button'); editBtn.className = 'ink-button js-edit';
          const tearBtn = makeStageEl('button'); tearBtn.className = 'ink-button js-tear';
          el.append(crest, editBtn, tearBtn);
        }
      },
    });
    return el;
  }

  const stageEl = makeStageEl('div'); stageEl.id = 'stage';
  const deskIcons = makeStageEl('div'); deskIcons.id = 'deskIcons';
  const boxesLayer = makeStageEl('div'); boxesLayer.id = 'boxesLayer';
  stageEl.append(deskIcons, boxesLayer);
  const winListeners = new Map();
  let curState = {
    origin: { x: 0, y: 0 },
    workArea: WORK,
    artBaseUrl: '',
    boxes: [{ id: 'b1', title: '办公盒子', icon: 'work', color: 'butter', x: 50, y: 50, cols: 3, rows: 2, items: [dragItem('k0', '原有')] }],
    loose: [desktopItem('k1', '记事本', 420, 120), desktopItem('k2', '回收站', 420, 240)],
  };
  const launchCalls = [];
  const shapes = [];
  let blur;
  const deleteCalls = [];
  const focusCalls = [];
  const winObj = {
    trayBoxPhysics: physics,
    trayStageApi: {
      stageReady() {},
      getState: () => Promise.resolve({ ok: true, ...curState }),
      dragTarget: async () => 'desktop',
      updateBox: () => Promise.resolve({ ok: true }),
      putItem: async (boxId, item, slot) => {
        curState = {
          ...curState,
          boxes: curState.boxes.map((b) => (b.id === boxId ? {
            ...b,
            items: [...b.items.slice(0, slot), item, ...b.items.slice(slot)],
          } : b)),
          loose: curState.loose.filter((it) => it.key !== item.key),
        };
        return { ok: true, expanded: false, state: curState };
      },
      removeItem: () => Promise.resolve({ ok: true }),
      moveLoose() {},
      dissolveBox: async (id) => {
        curState = { ...curState, boxes: curState.boxes.filter((b) => b.id !== id) };
        return { ok: true, state: curState };
      },
      launchItem: (parsePath) => { launchCalls.push(parsePath); return Promise.resolve({ ok: true }); },
      contextMenu: () => Promise.resolve({ ok: true }),
      deleteItem: async (parsePath, key, boxId) => {
        deleteCalls.push({ parsePath, key, boxId });
        curState = {
          ...curState,
          boxes: curState.boxes.map((b) => (b.id === boxId ? { ...b, items: b.items.filter((i) => i.key !== key) } : b)),
          loose: curState.loose.filter((i) => i.key !== key),
        };
        return { ok: true, state: curState };
      },
      dropExternal: () => Promise.resolve({ ok: true }),
      setStageShape(rects) { shapes.push(rects); },
      focusWindow: (f) => focusCalls.push(f),
      filePath: () => '',
      onState: (fn) => { onStateCb = fn; },
      onBlur(fn) { blur = fn; },
    },
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: (fn) => { rafFn = fn; rafCalls += 1; return rafCalls; },
    setTimeout: (fn) => { fn(); return 1; },
    clearTimeout() {},
    addEventListener: (t, fn) => {
      if (!winListeners.has(t)) winListeners.set(t, []);
      winListeners.get(t).push(fn);
    },
    removeEventListener: (t, fn) => {
      const list = winListeners.get(t);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
  };
  const docObj = {
    activeElement: null,
    getElementById: (id) => ({ stage: stageEl, deskIcons, boxesLayer }[id] || null),
    createElement: (tag) => makeStageEl(tag),
    elementFromPoint: () => null,
    addEventListener() {},
  };
  const ctx = vm.createContext({ window: winObj, document: docObj, Math, performance, Number, Array, Object, Map, Set, Promise, String });
  loadStage(ctx);
  onStateCb(curState);

  const deskK1 = deskIcons.children.find((n) => n.dataset.key === 'k1');
  const deskK2Before = deskIcons.children.find((n) => n.dataset.key === 'k2');
  // 从桌面把 k1 拖进 b1，并松手在盒内
  deskK1.emit('pointerdown', { button: 0, pointerId: 1, clientX: 450, clientY: 140, stopPropagation() {} });
  for (const fn of [...(winListeners.get('pointermove') || [])]) fn({ pointerId: 1, clientX: 200, clientY: 160 });
  for (const fn of [...(winListeners.get('pointerup') || [])]) fn({ type: 'pointerup', pointerId: 1, clientX: 200, clientY: 160 });
  await new Promise((r) => setImmediate(r));

  const deskK2After = deskIcons.children.find((n) => n.dataset.key === 'k2');
  assert.equal(deskK2After, deskK2Before, '增量同步应保留未变动的桌面图标 DOM 节点，不整屏重画');

  // 步进物理，确保新拖入的 k1 带合法 key 收敛到第 2 格（而不是卡在 -10deg）
  for (let i = 1; i <= 40; i += 1) rafFn(i * 16);
  const k1Cell = stageEl.querySelectorAll('.phys-item').find((n) => n.dataset.key === 'k1');
  assert.ok(k1Cell, '盒内应出现 k1');
  const m = /translate3d\(([-\d.]+)px,\s*([-\d.]+)px,\s*0\)\s*rotate\(([-\d.]+)deg\)/.exec(k1Cell.style.transform || '');
  assert.ok(m, `应写入物理变换，实际：${k1Cell.style.transform}`);
  const slot1 = physics.slotCoords(1, 3);
  assert.ok(Math.abs(Number(m[1]) - slot1.x) < 12, `k1 X 应收敛到第 2 格(${slot1.x})，实际 ${m[1]}`);
  assert.ok(Math.abs(Number(m[2]) - slot1.y) < 12, `k1 Y 应收敛到第 2 格(${slot1.y})，实际 ${m[2]}`);
  assert.ok(Math.abs(Number(m[3])) < 4, `旋转应回正，实际 ${m[3]}deg`);

  let idleAt = rafCalls;
  let guard = 0;
  while (guard < 400) {
    const before = rafCalls;
    rafFn((guard + 80) * 16);
    guard += 1;
    if (rafCalls === before) {
      idleAt = before;
      break;
    }
  }
  assert.ok(guard < 400, '静止后应停止申请下一帧');
  assert.equal(rafCalls, idleAt);
  const area = stageEl.querySelector('.box-physics-area');
  area.emit('pointermove', { clientX: 80, clientY: 140 });
  area.emit('pointermove', { clientX: 160, clientY: 140 });
  assert.ok(rafCalls > idleAt, '划过盒子应重新唤醒物理循环');
  guard = 0;
  while (guard < 400) {
    const before = rafCalls;
    rafFn((guard + 500) * 16);
    guard += 1;
    if (rafCalls === before) break;
  }
  assert.ok(guard < 400, '划过之后应再次静止');
  const stateCalls = rafCalls;
  onStateCb(curState);
  assert.ok(rafCalls > stateCalls, '状态更新应重新唤醒物理循环');
  guard = 0;
  while (guard < 400) {
    const before = rafCalls;
    rafFn((guard + 900) * 16);
    guard += 1;
    if (rafCalls === before) break;
  }
  const dragBase = rafCalls;
  const deskK2 = deskIcons.children.find((node) => node.dataset.key === 'k2');
  deskK2.emit('pointerdown', { button: 0, pointerId: 9, clientX: 40, clientY: 140, stopPropagation() {} });
  for (const fn of [...(winListeners.get('pointermove') || [])]) fn({ pointerId: 9, clientX: 80, clientY: 180 });
  assert.ok(rafCalls > dragBase, '拖动图标应重新唤醒物理循环');
  for (const fn of [...(winListeners.get('pointercancel') || [])]) fn({ type: 'pointercancel', pointerId: 9, clientX: 80, clientY: 180 });

  assert.ok(shapes.at(-1).length, '取消拖动后立即恢复空白穿透');
  deskK2.emit('pointerdown', { button: 0, pointerId: 10, clientX: 40, clientY: 140, stopPropagation() {} });
  for (const fn of [...winListeners.get('pointermove')]) fn({ pointerId: 10, clientX: 80, clientY: 180 });
  assert.equal(shapes.at(-1), null);
  blur();
  assert.ok(shapes.at(-1).length, '失焦清理拖动与指针监听');
  assert.equal(winListeners.get('pointerup').length, 0);
  assert.equal(stageEl.querySelector('.drag-ghost'), null);

  // 捕获仍归按下时的目标，父级拖动条不会抢走双击。
  const topBar = stageEl.querySelector('.box-top-bar');
  const beforeClick = shapes.length;
  let capturedOnClick = 0;
  topBar.setPointerCapture = () => { capturedOnClick += 1; };
  topBar.emit('pointerdown', { button: 0, pointerId: 11, clientX: 80, clientY: 65, target: stageEl.querySelector('.box-crest'), stopPropagation() {} });
  for (const fn of [...(winListeners.get('pointerup') || [])]) fn({ type: 'pointerup', pointerId: 11, clientX: 80, clientY: 65 });
  assert.equal(capturedOnClick, 0, '盒顶不接管子元素的双击');
  assert.equal(shapes.length, beforeClick, '单击不扩大或重设舞台区域');

  // 整盒来回跨过屏幕接缝，检查页面和交给存储的坐标。左副屏的坐标允许为负。
  const moves = [];
  const updateBox = winObj.trayStageApi.updateBox;
  winObj.trayStageApi.updateBox = (id, patch) => { moves.push([id, patch.x, patch.y]); return updateBox(id, patch); };
  const dragBox = (from, to) => {
    topBar.emit('pointerdown', { button: 0, pointerId: 15, clientX: from, clientY: 65, target: topBar, stopPropagation() {} });
    for (const name of ['pointermove', 'pointerup']) {
      for (const fn of [...winListeners.get(name)]) fn({ type: name, pointerId: 15, clientX: to, clientY: 65 });
    }
    assert.equal(stageEl.querySelector('.glass-box').style.left, (to - 30) + 'px');
  };
  stageEl.clientWidth = 3840;
  dragBox(80, 2000);
  dragBox(2000, 80);
  onStateCb({ ...curState, origin: { x: -1920, y: 0 } });
  dragBox(2000, 80);
  dragBox(80, 2000);
  assert.deepEqual(moves, [['b1', 1970, 50], ['b1', 50, 50], ['b1', -1870, 50], ['b1', 50, 50]]);
  winObj.trayStageApi.updateBox = updateBox;
  stageEl.clientWidth = 1200;
  onStateCb(curState);

  const crestEl = stageEl.querySelector('.box-crest');
  crestEl.emit('dblclick', { stopPropagation() {} });
  const panel = stageEl.querySelector('.customize-panel');
  assert.ok(panel, '双击大图标与盒名应唤出修改弹窗');
  const roseDot = panel.querySelectorAll('.color-dot').find((d) => d.dataset.c === 'rose');
  assert.ok(roseDot, '面板应包含第二排活泼粉红颜色豆');
  const darkDot = panel.querySelectorAll('.color-dot').find((d) => d.dataset.c === 'obsidian');
  assert.ok(darkDot, '面板应包含第二排极客曜黑颜色豆');
  darkDot.emit('click', {});
  assert.equal(stageEl.querySelector('.glass-box').dataset.tone, 'dark');
  for (const fn of [...(winListeners.get('keydown') || [])]) fn({ key: 'Escape' });

  // 从盒内空白处反向框选，Ctrl 既能补选也能减选。窗口失焦后不能继续往旧盒粘贴。
  const cells = stageEl.querySelectorAll('.phys-item');
  const selected = () => cells.filter(el => el.classList.contains('is-selected')).map(el => el.dataset.key).sort();
  const act = (name, x, y) => {
    for (const fn of [...(winListeners.get(name) || [])]) fn({ type: name, pointerId: 16, clientX: x, clientY: y });
  };
  const down = (el, ctrlKey = false) => el.emit('pointerdown', {
    button: 0, pointerId: 16, clientX: 311, clientY: 206, ctrlKey, stopPropagation() {},
  });
  const combo = async (key, repeat = false) => {
    for (const fn of winListeners.get('keydown')) await fn({ key, ctrlKey: true, repeat, preventDefault() {} });
  };
  const copied = [], pasted = [];
  winObj.trayStageApi.copyItems = async keys => { copied.push(Array.from(keys).sort()); return { ok: true }; };
  winObj.trayStageApi.pasteItems = async id => { pasted.push(id); return { ok: true, keys: ['k0'], state: curState }; };
  down(area);
  act('pointermove', 53, 92);
  assert.ok(area.querySelector('.tray-marquee'));
  act('pointerup', 53, 92);
  assert.equal(area.querySelector('.tray-marquee'), null);
  assert.deepEqual(selected(), ['k0', 'k1']);
  down(k1Cell, true);
  act('pointerup', 311, 206);
  assert.deepEqual(selected(), ['k0']);
  down(k1Cell, true);
  act('pointerup', 311, 206);
  onStateCb(curState);
  await combo('c');
  assert.deepEqual(copied, [['k0', 'k1']]);
  down(area);
  act('pointerup', 311, 206);
  assert.deepEqual(selected(), []);
  await combo('a');
  assert.deepEqual(selected(), ['k0', 'k1']);
  docObj.activeElement = { tagName: 'INPUT' };
  await combo('v');
  docObj.activeElement = null;
  await combo('v', true);
  await combo('v');
  assert.deepEqual(selected(), ['k0']);
  down(area, true);
  act('pointermove', 53, 92);
  act('pointercancel', 53, 92);
  assert.deepEqual(selected(), ['k0']);
  blur();
  await combo('v');
  assert.deepEqual(pasted, ['b1']);
  assert.deepEqual(selected(), []);

  // 盒内图标：单击仅选中不启动，双击启动；选中后按 Delete 走 deleteItem 并播啵开特效
  const boxCell = stageEl.querySelectorAll('.phys-item').find((n) => n.dataset.key === 'k1');
  boxCell.emit('pointerdown', { button: 0, pointerId: 12, clientX: 180, clientY: 160, stopPropagation() {} });
  for (const fn of [...(winListeners.get('pointerup') || [])]) fn({ type: 'pointerup', pointerId: 12, clientX: 180, clientY: 160 });
  assert.equal(launchCalls.length, 0, '盒内单击只选中不直接启动');
  assert.equal(boxCell.classList.contains('is-selected'), true);
  assert.equal(focusCalls.at(-1), true);
  const fxClasses = [];
  const rawAppend = stageEl.appendChild;
  stageEl.appendChild = (node) => {
    if (node && node.className) fxClasses.push(node.className);
    return rawAppend(node);
  };
  for (const fn of [...(winListeners.get('keydown') || [])]) {
    await fn({ key: 'Delete', repeat: true });
    docObj.activeElement = { tagName: 'INPUT' };
    await fn({ key: 'Delete' });
    docObj.activeElement = { isContentEditable: true };
    await fn({ key: 'Delete' });
    docObj.activeElement = null;
    assert.equal(deleteCalls.length, 0, '改字或按住 Delete 不删除项目');
    await fn({ key: 'Delete' });
  }
  await new Promise((r) => setImmediate(r));
  stageEl.appendChild = rawAppend;
  assert.equal(deleteCalls.length, 1);
  assert.equal(deleteCalls[0].key, 'k1');
  assert.ok(fxClasses.some((cls) => cls.includes('pop-ring')), '删除后应播放啵环特效');
  assert.ok(fxClasses.filter((cls) => cls.includes('drop-spark')).length >= 4, '删除后应播放星芒特效');

  const k0Cell = stageEl.querySelectorAll('.phys-item').find((n) => n.dataset.key === 'k0');
  k0Cell.emit('dblclick', { preventDefault() {}, stopPropagation() {} });
  assert.equal(launchCalls.length, 1, '盒内双击才启动');

  const api = winObj.trayStageApi;
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const looseMoves = [];
  api.moveLoose = (...args) => looseMoves.push(args);
  await t.test('松手先恢复源图，异步落点确认后用最新对象同步移动可见区域与命中区域', async () => {
    const release = Promise.withResolvers();
    api.dragTarget = async point => point ? release.promise : 'desktop';
    down(deskK2);
    act('pointermove', 800, 400);
    act('pointerup', 800, 400);
    assert.equal(deskK2.style.opacity, '');
    assert.ok(shapes.at(-1).some(r => r.x === 420 && r.y === 237));
    assert.equal(looseMoves.length, 0);
    curState = structuredClone(curState);
    onStateCb(curState);
    release.resolve('desktop');
    await flush();
    assert.deepEqual(looseMoves, [['k2', 761, 362]]);
    assert.equal(deskK2.style.left, '761px');
    assert.equal(deskK2.style.top, '362px');
    assert.ok(shapes.at(-1).some(r => r.x === 761 && r.y === 359));
    assert.ok(!shapes.at(-1).some(r => r.x === 420 && r.y === 237));
  });
  await t.test('松手后换路径、未知窗口和迟到的桌面判定都不能覆盖新手势', async () => {
    const release = Promise.withResolvers();
    api.dragTarget = async point => point ? release.promise : 'desktop';
    down(deskK2);
    act('pointermove', 600, 400);
    act('pointerup', 600, 400);
    onStateCb({ ...curState, loose: [desktopItem('k2', '另一份文件', 761, 362)] });
    release.resolve('desktop');
    await flush();
    onStateCb(curState);
    api.dragTarget = async () => 'unknown';
    down(deskK2);
    act('pointermove', 600, 400);
    act('pointerup', 600, 400);
    await flush();
    api.dragTarget = async () => 'desktop';
    down(deskK2);
    act('pointermove', 600, 400);
    act('pointerup', 600, 400);
    down(deskK2);
    act('pointermove', 601, 410);
    const opacity = deskK2.style.opacity;
    await flush();
    assert.equal(deskK2.style.opacity, opacity);
    assert.equal(looseMoves.length, 1);
    await combo('Escape');
    assert.equal(deskK2.style.opacity, '');
    assert.ok(shapes.at(-1).length);
  });
  await t.test('快速跨窗松手只提醒重试，迟到的探测不可重新发起外拖', async () => {
    const probe = Promise.withResolvers();
    const timer = winObj.setTimeout;
    winObj.setTimeout = () => 1;
    api.dragTarget = async point => point ? 'external' : probe.promise;
    let handedOff = false;
    api.dragFile = async () => { handedOff = true; };
    down(deskK2);
    act('pointermove', 600, 400);
    act('pointerup', 600, 400);
    probe.resolve('external');
    await flush();
    const notice = stageEl.querySelector('.storage-slip');
    assert.equal(notice.dataset.notice, 'tray.dragTooQuick');
    assert.equal(handedOff, false);
    assert.equal(looseMoves.length, 1);
    assert.equal(deskK2.style.opacity, '');
    notice.remove();
    winObj.setTimeout = timer;
  });
  await t.test('跨窗探测移动后只补查一次，外拖挂起仍能从盒内与散放源继续拖动', async () => {
    for (const el of [deskK2, k0Cell]) {
      const pending = Promise.withResolvers(), first = Promise.withResolvers(), second = Promise.withResolvers();
      let probes = 0, exports = 0;
      api.dragTarget = async () => (++probes === 1 ? first : second).promise;
      api.dragFile = async () => { exports++; return pending.promise; };
      down(el);
      act('pointermove', 500, 400);
      act('pointermove', 550, 400);
      assert.ok(Number(el.style.opacity) > 0);
      first.resolve('external');
      await flush();
      assert.equal(exports, 0);
      assert.equal(probes, 2);
      act('pointermove', 600, 400);
      second.resolve('external');
      await flush();
      assert.equal(probes, 2);
      assert.equal(exports, 1);
      assert.equal(el.style.opacity, '');
      assert.equal(stageEl.querySelector('.drag-ghost'), null);
      assert.ok(shapes.at(-1).length);
      api.dragTarget = async () => 'desktop';
      down(el);
      act('pointermove', 620, 400);
      pending.resolve({ ok: false });
      await flush();
      assert.ok(stageEl.querySelector('.drag-ghost'));
      assert.equal(shapes.at(-1), null);
      if (el === deskK2) act('pointerup', 620, 400);
      else await combo('Escape');
      await flush();
      assert.equal(el.style.opacity, '');
      assert.ok(shapes.at(-1).length);
    }
    assert.deepEqual(looseMoves.at(-1), ['k2', 581, 362]);
  });

  // 解除盒子时不产生任何 .fly-back 乱飞图标
  const tearBtn = stageEl.querySelector('.js-tear');
  tearBtn.emit('click', { stopPropagation() {} });
  tearBtn.emit('click', { stopPropagation() {} });
  await new Promise((r) => setImmediate(r));
  assert.equal(stageEl.querySelectorAll('.fly-back').length, 0, '解除盒子不再让图标乱飞');
});

test('桌面目录变更和屏幕变化会刷新舞台，收起后监听都卸掉', async () => {
  const desk = fs.mkdtempSync(path.join(os.tmpdir(), 'doubear-desk-watch-'));
  const area = { x: 0, y: 0, width: 1000, height: 700 };
  const listeners = new Map();
  const screen = {
    on(name, fn) {
      if (!listeners.has(name)) listeners.set(name, []);
      listeners.get(name).push(fn);
    },
    removeListener(name, fn) {
      const list = listeners.get(name) || [];
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    emit(name) {
      for (const fn of [...(listeners.get(name) || [])]) fn();
    },
    count(name) { return (listeners.get(name) || []).length; },
  };
  const h = harness([{ box: { x: 10, y: 10, title: '甲盒' } }], {
    watchDesktop: [desk, path.join(os.tmpdir(), 'doubear-missing-desk-never')],
    screen,
    workArea: () => area,
    desktopArea: () => area,
  });
  try {
    const started = await h.tray.start();
    assert.deepEqual(started, { active: true });
    assert.equal(screen.count('display-metrics-changed'), 1);
    assert.equal(screen.count('display-added'), 1);
    assert.equal(screen.count('display-removed'), 1);
    await new Promise((resolve) => setTimeout(resolve, 600));
    const listed = h.calls.filter((call) => call === 'list').length;
    const stage = h.windows.created[0];
    const sent = stage.sent.length;
    fs.writeFileSync(path.join(desk, 'note.txt'), 'hi');
    await new Promise((resolve) => setTimeout(resolve, 700));
    assert.ok(h.calls.filter((call) => call === 'list').length > listed, '桌面目录变更应重新列出图标');
    assert.ok(stage.sent.length > sent, '桌面目录变更应再推一次舞台状态');
    area.width = 1440;
    area.height = 900;
    screen.emit('display-metrics-changed');
    await new Promise((resolve) => setTimeout(resolve, 700));
    assert.equal(stage.bounds.width, 1440);
    assert.equal(stage.bounds.height, 900);
    await h.tray.restoreNativeDesktop();
    assert.equal(screen.count('display-metrics-changed'), 0);
    assert.equal(screen.count('display-added'), 0);
    assert.equal(screen.count('display-removed'), 0);
    const after = h.calls.filter((call) => call === 'list').length;
    fs.writeFileSync(path.join(desk, 'later.txt'), 'x');
    await new Promise((resolve) => setTimeout(resolve, 700));
    assert.equal(h.calls.filter((call) => call === 'list').length, after, '收起后不再盯着桌面目录');
  } finally {
    await h.tray.restoreNativeDesktop();
    await h.tray.stop();
  }
});

test('动画层共用收纳盒特效，缺素材只画圈，系统减少动画时停用', () => {
  const calm = { matches: false };
  const nodes = [];
  const layer = { appendChild: node => nodes.push(node) };
  const document = {
    getElementById: () => layer,
    createElement: () => ({ style: { setProperty() {} }, appendChild(img) { this.img = img; } }),
  };
  const events = {};
  const fx = new Proxy({}, { get: (_, key) => fn => { events[key] = fn; } });
  document.addEventListener = () => {};
  const ctx = vm.createContext({ document, fx, setTimeout() {}, navigator: { language: 'zh-CN' }, URL, matchMedia: () => calm });
  ctx.window = ctx;
  const html = fs.readFileSync(path.join(__dirname, 'fx.html'), 'utf8');
  const { build } = require('./package.json');
  for (const [, name] of html.matchAll(/<script src="([^"]+)"/g)) {
    if (['../assets/looseleaf/language.js', '../assets/looseleaf/parcel-tip.js'].includes(name)) {
      assert.ok(build.extraResources.some(rule => rule.from === '../assets/looseleaf' && rule.to === 'assets/looseleaf'));
    } else assert.ok(build.files.includes(name), name);
    vm.runInContext(fs.readFileSync(path.join(__dirname, name), 'utf8'), ctx);
  }
  const burst = (kind, artBaseUrl) => events.onBurst({ kind, x: 15, y: 28, artBaseUrl });
  burst('pop-ring');
  burst('sparks');
  assert.deepEqual(nodes.map(n => n.className), ['pop-ring']);
  nodes.length = 0;
  burst('pop-ring', 'file:///art/');
  burst('sparks', 'file:///art');
  assert.equal(nodes.filter(n => n.className === 'bubble-drop').length, 3);
  assert.deepEqual(nodes.filter(n => n.className === 'drop-spark').map(n => n.img.src),
    physics.FX.spark.map(name => 'file:///art/' + name));
  calm.matches = true;
  nodes.length = 0;
  burst('pop-ring', 'file:///art/');
  burst('sparks', 'file:///art/');
  assert.equal(nodes.length, 0);
});

test('同盒按碰撞间隔连续弹开，每朵独立扩散淡出，减少动画立即收起', async () => {
  const calmQuery = new EventTarget();
  const live = new Set();
  const area = { append(...nodes) { nodes.forEach(node => live.add(node)); } };
  const animations = [];
  const document = {
    createElement: () => ({
      style: { setProperty() {} }, isConnected: true, decode: async () => {},
      animate(frames, timing) {
        if (this.className === 'fx-bonk-dust') {
          assert.ok(Number(frames.at(-1).scale) > Number(frames[0].scale));
          assert.equal(frames.at(-1).opacity, 0);
          return;
        }
        const { promise, resolve } = Promise.withResolvers();
        animations.push({ frames, timing, finish: resolve });
        return { finished: promise, cancel: resolve };
      },
      remove() { live.delete(this); },
    }),
  };
  const window = {};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'tray-stage-fx.js'), 'utf8'), { document, window });
  const feel = { bonkMs: 760, bonkIntervalMs: 120 };
  let reads = 0;
  const { spawnBonk } = window.trayStageFx.create({
    calmQuery, FX: physics.FX, art: file => file, getFeel: async () => { reads++; return feel; },
  });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const first = spawnBonk(area, 60, 40, 0);
  await flush();
  await spawnBonk(area, 100, 90, 119);
  assert.equal(live.size, 2);
  const second = spawnBonk(area, 100, 90, 120);
  await flush();
  assert.equal(live.size, 4);
  const { frames, timing, finish } = animations[0];
  assert.equal(timing.duration, feel.bonkMs);
  assert.ok(frames.every(frame => !frame.transform.includes('translate')));
  assert.equal(frames[0].opacity, 0);
  assert.equal(frames.at(-1).opacity, 0);
  const visible = frames.filter(frame => frame.opacity > 0.8);
  assert.ok(visible.at(-1).offset - visible[0].offset >= 0.3);
  const scale = frame => parseFloat(frame.transform.match(/scale\(([.\d]+)/)[1]);
  assert.ok(scale(visible[0]) > scale(visible[1]));
  assert.ok(scale(frames.at(-1)) > scale(visible.at(-1)));
  finish();
  await first;
  assert.equal(live.size, 2);
  const third = spawnBonk(area, 80, 50, 770);
  await flush();
  assert.equal(live.size, 4);
  assert.equal(reads, 1);
  calmQuery.matches = true;
  calmQuery.dispatchEvent(new Event('change'));
  await Promise.all([second, third]);
  await spawnBonk(area, 80, 50, 900);
  assert.equal(live.size, 0);
  assert.equal(animations.length, 3);
  calmQuery.matches = false;
  const next = spawnBonk(area, 80, 50, 1800);
  await flush();
  assert.equal(reads, 2);
  animations.at(-1).finish();
  await next;
  assert.equal(live.size, 0);
});

test('浮卡通道已撤，旧图标缓存只删非 v2', () => {
  for (const name of ['fx-layer.cjs', 'fx-preload.cjs', 'fx.js']) {
    const text = fs.readFileSync(path.join(__dirname, name), 'utf8');
    assert.equal(text.includes('itemGhost'), false, name);
    assert.equal(text.includes('fx:item-ghost'), false, name);
    assert.equal(text.includes('spawnBubblePopFx'), false, name);
  }
  const { sweepLegacyIconCache } = require('./tray-helper.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doubear-icon-cache-'));
  fs.writeFileSync(path.join(dir, 'old.png'), 'a');
  fs.writeFileSync(path.join(dir, 'keep-v2.png'), 'b');
  fs.writeFileSync(path.join(dir, 'bin-v2-empty.png'), 'e');
  fs.writeFileSync(path.join(dir, 'bin-v2-full.png'), 'f');
  fs.writeFileSync(path.join(dir, 'note.txt'), 'c');
  fs.mkdirSync(path.join(dir, 'sub'));
  fs.writeFileSync(path.join(dir, 'sub', 'nested.png'), 'd');
  sweepLegacyIconCache(dir);
  assert.equal(fs.existsSync(path.join(dir, 'old.png')), false);
  assert.equal(fs.existsSync(path.join(dir, 'keep-v2.png')), true);
  assert.equal(fs.existsSync(path.join(dir, 'bin-v2-empty.png')), true);
  assert.equal(fs.existsSync(path.join(dir, 'bin-v2-full.png')), true);
  assert.equal(fs.existsSync(path.join(dir, 'note.txt')), true);
  assert.equal(fs.existsSync(path.join(dir, 'sub', 'nested.png')), true);
  sweepLegacyIconCache(path.join(dir, 'missing'));
});

test('recoverAfterWake 无盒子时不碰桌面；有盒子时重对齐舞台、复核隐藏并恢复输入区域', async () => {
  const empty = harness([], { wakeDelayMs: 5 });
  try {
    await empty.tray.start();
    empty.tray.recoverAfterWake();
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.deepEqual(empty.calls, []);
  } finally {
    await empty.tray.stop();
  }

  const h = harness([{ box: { x: 100, y: 100, cols: 3, rows: 2 } }], {
    wakeDelayMs: 5,
  });
  try {
    await h.tray.start();
    const win = h.windows.created[0];
    const original = win.shapeLog.at(-1);
    win.shapeLog.length = 0;
    win.sent.length = 0;
    h.calls.length = 0;

    h.tray.recoverAfterWake();
    await new Promise((resolve) => setTimeout(resolve, 30));

    assert.ok(h.calls.some((c) => c.startsWith('attach:')), '唤醒后应重对齐桌面舞台');
    assert.ok(h.calls.includes('hide'), '唤醒后应复核隐藏原生图标层');
    assert.ok(win.sent.some((m) => m.channel === 'tray:blur'), '唤醒后应通知渲染层清理残留拖拽');
    assert.deepEqual(win.shapeLog, [original]);
  } finally {
    await h.tray.stop();
  }
});

test('桌面区域只接受本窗布局，重复状态不重绘，空列表不占整屏，拖完恢复原区域', async () => {
  const h = harness([{ box: { x: 200, y: 200, cols: 3, rows: 2 } }]);
  try {
    await h.tray.start();
    const win = h.windows.created[0];
    const stageEv = ev(win);
    const shape = h.ipc.onMap.get('tray:stage-shape');
    const rects = [{ x: -4, y: 12, width: 104, height: 50 }];
    shape(ev(h.town), null);
    shape(stageEv, [{ x: 1, y: NaN, width: 4, height: 3 }]);
    assert.equal(win.shapeLog.length, 1);
    shape(stageEv, rects);
    shape(stageEv, rects);
    assert.equal(win.shapeLog.length, 2);
    assert.deepEqual(win.shapeLog.at(-1), [{ x: 0, y: 12, width: 100, height: 50 }]);
    shape(stageEv, []);
    assert.ok(win.shapeLog.at(-1).length);
    shape(stageEv, null);
    assert.deepEqual(win.shapeLog.at(-1), []);
    shape(stageEv, rects);
    assert.deepEqual(win.shapeLog.at(-1), win.shapeLog[1]);

    h.calls.length = 0;
    win.focusLog.length = 0;
    h.ipc.onMap.get('tray:stage-focus')(stageEv, false);
    h.ipc.onMap.get('tray:stage-focus')(stageEv, false);
    assert.deepEqual(win.focusLog, []);
    assert.equal(h.calls.includes('ensure'), false);

    h.ipc.onMap.get('tray:stage-focus')(stageEv, true);
    h.ipc.onMap.get('tray:stage-focus')(stageEv, true);
    assert.deepEqual(win.focusLog, [true]);
    assert.equal(h.calls.filter((c) => c === 'ensure').length, 1);
  } finally {
    await h.tray.stop();
  }
});

test('R1：小助手意外退出有限次重挂并封顶回退；宿主失配重挂；stop 失败仅在确由本实例隐藏图标时走独立补救', async () => {
  // 1) 意外退出：前 2 次重挂，第 3 次超限安全回退原生桌面
  const h = harness([{ box: { x: 100, y: 100, cols: 3, rows: 2 } }]);
  const exitHandlers = [];
  h.helper.onExit = (cb) => { exitHandlers.push(cb); return () => {}; };
  // 重新创建带 onExit 的 tray
  let nowMs = 1_000_000;
  const { createDesktopTray } = require('./desktop-tray.cjs');
  const tray = createDesktopTray({
    trayStore: h.store,
    trayHelper: h.helper,
    BrowserWindow: h.windows.FakeBrowserWindow,
    ipcMain: h.ipc,
    workArea: () => ({ x: 0, y: 0, width: 1920, height: 1040 }),
    getTownWin: () => h.town,
    now: () => nowMs,
    inputCheckMs: 60_000,
    watchDesktop: [],
  });
  await tray.start();
  assert.equal(exitHandlers.length, 1);
  h.calls.length = 0;
  exitHandlers[0]({ code: 1 });
  await new Promise((r) => setTimeout(r, 25));
  assert.ok(h.calls.some((c) => c.startsWith('attach:')), '第 1 次意外退出应重挂');
  assert.ok(h.calls.includes('hide'), '第 1 次重挂应复核隐藏原生图标');

  h.calls.length = 0;
  exitHandlers[0]({ code: 1 });
  await new Promise((r) => setTimeout(r, 25));
  assert.ok(h.calls.some((c) => c.startsWith('attach:')), '第 2 次意外退出应重挂');

  h.calls.length = 0;
  exitHandlers[0]({ code: 1 });
  await new Promise((r) => setTimeout(r, 25));
  assert.ok(h.calls.includes('show'), '30s 内第 3 次崩溃应超限安全退回原生桌面');
  await tray.stop();

  // 2) 宿主失配重挂
  const hm = harness([{ box: { x: 100, y: 100, cols: 3, rows: 2 } }], { inputCheckMs: 60_000 });
  const recorded = [];
  hm.helper.recordInput = (s) => recorded.push(s);
  let mismatchOnce = true;
  const origEnsure = hm.helper.ensureStageVisible;
  hm.helper.ensureStageVisible = async (hwnd) => {
    const base = await origEnsure(hwnd);
    if (mismatchOnce) {
      mismatchOnce = false;
      return { ...base, hostMismatch: true };
    }
    return base;
  };
  await hm.tray.start();
  hm.calls.length = 0;
  hm.ipc.onMap.get('tray:stage-focus')(ev(hm.windows.created[0]), true);
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(recorded.includes('host-mismatch'));
  assert.ok(hm.calls.some((c) => c.startsWith('attach:')), '宿主失配应重新挂接舞台');
  await hm.tray.stop();

  // 3) 常规恢复失败且 restoreDue===true 时，stop() 调独立补救；若用户原本隐藏图标则不调
  let rescues = 0;
  const rescueTest = harness([{ box: { x: 100, y: 100, cols: 3, rows: 2 } }], {
    inputCheckMs: 60_000,
    rescueDesktopIcons: async () => { rescues += 1; return true; },
  });
  await rescueTest.tray.start();
  const origVis = rescueTest.helper.setDesktopVisible;
  rescueTest.helper.setDesktopVisible = async (visible) => {
    if (visible) throw new Error('helper dead');
    return origVis(visible);
  };
  await rescueTest.tray.stop();
  assert.equal(rescues, 1, '本实例隐藏过图标且常规恢复失败时应走独立补救');

  let userHiddenRescues = 0;
  const userHidden = harness([{ box: { x: 100, y: 100, cols: 3, rows: 2 } }], {
    inputCheckMs: 60_000,
    rescueDesktopIcons: async () => { userHiddenRescues += 1; return true; },
  });
  userHidden.helper.setDesktopVisible = async () => ({ found: true, visible: false, wasVisible: false });
  await userHidden.tray.start();
  await userHidden.tray.stop();
  assert.equal(userHiddenRescues, 0, '用户原本隐藏桌面图标时不得误调恢复补救');
});

test('R5：首盒起层失败回滚空盒；外部拖入单次 putItems 落盘并区分已建快捷方式；stageSeq 递增', async () => {
  const desk = tempDir();
  const h = harness([], { watchDesktop: [desk] });
  try {
    await h.tray.start();
    const origAttach = h.helper.attachDesktopLayer;
    h.helper.attachDesktopLayer = async () => { throw new Error('attach failed'); };
    await assert.rejects(() => h.tray.spawnBox({ screenX: 200, screenY: 200, title: '临时盒' }), /attach failed/);
    assert.equal(h.store.listBoxes().length, 0, '首盒起层失败应回滚刚创建的空盒');
    h.helper.attachDesktopLayer = origAttach;

    const created = await h.tray.spawnBox({ screenX: 200, screenY: 200, title: '正式盒' });
    assert.equal(created.ok, true);
    const win = h.windows.created.at(-1);
    const drop = h.ipc.handleMap.get('tray:drop-external');
    const origPutItems = h.store.putItems.bind(h.store);
    h.store.putItems = () => ({ ok: false, reason: 'storage' });
    const res = await drop(ev(win), { boxId: created.box.id, paths: ['D:\\other\\a.txt', 'D:\\other\\b.txt'] });
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'storage');
    assert.equal(res.createdShortcuts.length, 2, '应如实报告已创建的快捷方式，不宣称文件操作回滚');
    assert.equal(h.store.getBox(created.box.id).items.length, 0, '盒子关系落盘失败不留部分入盒');
    h.store.putItems = origPutItems;

    const okDrop = await drop(ev(win), { boxId: created.box.id, paths: ['D:\\other\\c.txt'] });
    assert.equal(okDrop.ok, true);
    assert.equal(okDrop.added, 1);
    assert.ok(Number.isFinite(okDrop.state.stateSeq) && okDrop.state.stateSeq > 0);
    await h.tray.stop();
  } finally {
    fs.rmSync(desk, { recursive: true, force: true });
  }
});

test('P4：下载临时文件合并抖动后仍保证最终扫描与输入层健康检查；rAF 合帧在拖动与整屏切换时保持同步', async () => {
  const desk = tempDir();
  const h = harness([{ box: { title: '甲盒', x: 10, y: 10 } }], { watchDesktop: [desk] });
  try {
    await h.tray.start();
    const stage = h.windows.created[0];
    const sentBefore = stage.sent.filter((m) => m.channel === 'tray:state').length;
    const ensureBefore = h.calls.filter((c) => c === 'ensure').length;
    const listBefore = h.calls.filter((c) => c === 'list').length;

    // 连续写临时下载文件，随后改名落地，再同名覆盖一次
    const tmpFile = path.join(desk, 'dl.crdownload');
    const finalFile = path.join(desk, 'dl.txt');
    fs.writeFileSync(tmpFile, '1', 'utf8');
    await new Promise((r) => setTimeout(r, 40));
    fs.writeFileSync(tmpFile, '12', 'utf8');
    await new Promise((r) => setTimeout(r, 40));
    fs.renameSync(tmpFile, finalFile);
    await new Promise((r) => setTimeout(r, 700));
    fs.writeFileSync(finalFile, '123-overwrite', 'utf8');
    await new Promise((r) => setTimeout(r, 700));

    assert.ok(h.calls.filter((c) => c === 'list').length > listBefore, '临时文件改名落地与覆盖后必须完成最终扫描');
    assert.ok(h.calls.filter((c) => c === 'ensure').length > ensureBefore, '不得跳过 inputWatch 输入层健康检查');
    assert.ok(stage.sent.filter((m) => m.channel === 'tray:state').length > sentBefore, '落地后必须正常推送最新舞台状态');

    // 验证源码具备 rAF 合帧（syncStageShape）且在拖动/编辑/整屏切回/无 rAF 时保持同步直调
    const stageJs = fs.readFileSync(path.join(__dirname, 'tray-stage.js'), 'utf8');
    assert.match(stageJs, /function syncStageShapeNow\(\)/);
    assert.match(stageJs, /shapeWasFull/);
    assert.match(stageJs, /typeof window\.requestAnimationFrame !== 'function'/);

    await h.tray.stop();
  } finally {
    fs.rmSync(desk, { recursive: true, force: true });
  }
});

test('R5：6 盒 43 项虚构样例 CLI 收纳回归锁（preview 零写入、调 6 项变 7 盒 43 项 37 原位、过期/变动/重放/写失败均零部分调整）', async () => {
  const { createTrayStore } = require('./tray-store.cjs');
  const { trayPlanner } = require('./pen-tray.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doubear-r5-6x43-'));
  try {
    const store = createTrayStore({ userDataDir: dir, fingerprint: 'fp-6x43-test' });
    const allItems = Array.from({ length: 43 }, (_, i) => ({
      key: `k_virt_${String(i + 1).padStart(2, '0')}`,
      name: `项目${i + 1}.lnk`,
      parsePath: `C:\\FakeDesktop\\项目${i + 1}.lnk`,
      isVirtual: false,
      x: 40 + (i % 8) * 90,
      y: 40 + Math.floor(i / 8) * 100,
    }));
    const boxIds = [];
    for (let b = 0; b < 6; b += 1) {
      const created = store.createBox({ title: `盒${b + 1}`, icon: 'work', color: 'butter', x: 40 + (b % 3) * 320, y: 40 + Math.floor(b / 3) * 320, cols: 3, rows: 3 });
      boxIds.push(created.box.id);
    }
    let idx = 0;
    for (let b = 0; b < 6; b += 1) {
      const count = b === 5 ? 8 : 7;
      store.putItems(boxIds[b], allItems.slice(idx, idx + count));
      idx += count;
    }
    let desktopList = allItems;
    const beforeSnapshot = JSON.stringify(store.listBoxes());
    const organize = trayPlanner({
      store,
      enumerate: async () => desktopList,
      areas: () => [{ x: 0, y: 0, width: 1920, height: 1040 }],
      point: (i) => ({ x: i.x, y: i.y }),
      updateStage: async () => true,
    });

    const listed = await organize({ command: 'tray list' }, 'owner-a', () => {});
    assert.equal(listed.boxes.length, 6);
    assert.equal(listed.boxes.reduce((s, b) => s + b.items.length, 0), 43);

    const moveKeys = allItems.slice(0, 6).map((i) => i.key);
    const planData = JSON.stringify({ create: [{ ref: '@new', title: '新盒', icon: 'code', color: 'mint' }], move: [{ keys: moveKeys, to: '@new' }] });
    const preview = await organize({ command: 'tray plan', version: listed.version, data: planData }, 'owner-a', () => {});
    assert.equal(preview.preview, true);
    assert.equal(JSON.stringify(store.listBoxes()), beforeSnapshot, 'preview 不得写入');

    // 清单变化拒绝 apply
    desktopList = allItems.concat([{ key: 'k_extra', name: '新增.txt', parsePath: 'C:\\FakeDesktop\\新增.txt', isVirtual: false, x: 10, y: 10 }]);
    await assert.rejects(() => organize({ command: 'tray apply', id: preview.id }, 'owner-a', () => {}), /变化/);
    assert.equal(JSON.stringify(store.listBoxes()), beforeSnapshot);

    // 恢复清单重新预览 + 写盘失败无部分调整
    desktopList = allItems;
    const p2 = await organize({ command: 'tray plan', version: listed.version, data: planData }, 'owner-a', () => {});
    const origSave = store.saveArrangement;
    store.saveArrangement = () => { throw new Error('disk full'); };
    await assert.rejects(() => organize({ command: 'tray apply', id: p2.id }, 'owner-a', () => {}), /disk full/);
    assert.equal(JSON.stringify(store.listBoxes()), beforeSnapshot, '写入失败不得产生部分调整');
    store.saveArrangement = origSave;

    // 正式执行：7 盒 43 项，6 项移动，37 项留在原盒
    const p3 = await organize({ command: 'tray plan', version: listed.version, data: planData }, 'owner-a', () => {});
    const applied = await organize({ command: 'tray apply', id: p3.id }, 'owner-a', () => {});
    assert.equal(applied.applied, true);
    assert.equal(applied.boxCount, 7);
    assert.equal(applied.changes.length, 6);
    const finalBoxes = store.listBoxes();
    assert.equal(finalBoxes.length, 7);
    assert.equal(finalBoxes.reduce((s, b) => s + b.items.length, 0), 43);
    const movedSet = new Set(moveKeys);
    const origOwner = new Map();
    JSON.parse(beforeSnapshot).forEach((b) => b.items.forEach((it) => origOwner.set(it.key, b.id)));
    let kept = 0;
    finalBoxes.forEach((b) => b.items.forEach((it) => { if (!movedSet.has(it.key) && origOwner.get(it.key) === b.id) kept += 1; }));
    assert.equal(kept, 37);

    // 重复 apply 被拒
    await assert.rejects(() => organize({ command: 'tray apply', id: p3.id }, 'owner-a', () => {}), /已执行|过期|不存在/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function editDesktopItem(h, event, payload) {
  const started = h.ipc.handleMap.get('tray:begin-rename')(event, payload);
  if (!started.ok) return started;
  return h.ipc.handleMap.get('tray:rename-item')(event, { ...payload, token: started.token });
}

test('桌面项目改名只接受当前舞台单项，成功后换键并让旧 CLI 预览失效', async t => {
  const desk = tempDir();
  t.after(() => fs.rmSync(desk, { recursive: true, force: true }));
  const file = path.join(desk, '海边.txt');
  fs.writeFileSync(file, '原文');
  const entry = { key: 'sea', name: '海边', parsePath: file, isVirtual: false, iconPath: '', x: 40, y: 80 };
  const h = harness([{ box: { title: '文盒' }, items: [entry] }], { watchDesktop: [desk] });
  t.after(() => h.tray.stop());
  const listDesk = async () => {
    h.calls.push('list');
    return fs.readdirSync(desk).map((name) => {
      const parsePath = path.join(desk, name);
      const hidden = path.parse(name).name;
      return { key: name === '海边.txt' ? 'sea' : 'renamed-' + name, name: hidden, parsePath, isVirtual: false, iconPath: '', x: 40, y: 80 };
    });
  };
  h.items.splice(0, h.items.length, entry);
  h.helper.listDesktopItems = listDesk;
  await h.tray.start();
  const win = h.windows.created[0];
  const event = ev(win);
  const rename = payload => editDesktopItem(h, event, payload);
  const listed = await h.tray.organize({ command: 'tray list' }, 'owner-a', () => {});
  const preview = await h.tray.organize({
    command: 'tray plan', version: listed.version,
    data: JSON.stringify({ create: [{ ref: '@new', title: '归档' }] }),
  }, 'owner-a', () => {});
  const edit = { key: 'sea', boxId: h.ids[0], name: '湖边', parsePath: file };
  const begin = h.ipc.handleMap.get('tray:begin-rename');
  const commit = h.ipc.handleMap.get('tray:rename-item');
  assert.equal(begin({ ...event, senderFrame: {} }, edit).reason, 'window');
  assert.equal((await commit(event, edit)).reason, 'stale');
  const ticket = begin(event, edit);
  assert.equal(ticket.stem, '海边');
  const backup = path.join(desk, '备份.txt');
  fs.renameSync(file, backup);
  fs.writeFileSync(file, '别的文件');
  assert.equal((await commit(event, { ...edit, token: ticket.token })).reason, 'stale');
  assert.equal(fs.readFileSync(file, 'utf8'), '别的文件');
  fs.unlinkSync(file);
  fs.renameSync(backup, file);
  for (const name of ['尾点.', '尾空格 ', '..', '../越界', '重复.txt']) {
    assert.equal((await rename({ ...edit, name })).reason, 'invalid');
  }
  const state = h.ipc.handleMap.get('tray:stage-state')(event);
  const done = await rename({ key: 'sea', boxId: h.ids[0], name: '湖边', parsePath: file, stateSeq: state.stateSeq });
  assert.equal(done.ok, true);
  assert.equal(fs.readFileSync(path.join(desk, '湖边.txt'), 'utf8'), '原文');
  assert.equal(fs.existsSync(file), false);
  assert.equal(h.store.getBox(h.ids[0]).items[0].key, 'renamed-湖边.txt');
  const after = await h.tray.organize({ command: 'tray list' }, 'owner-a', () => {});
  assert.notEqual(after.version, listed.version);
  await assert.rejects(() => h.tray.organize({ command: 'tray apply', id: preview.id }, 'owner-a', () => {}), /变化|过期|不存在/);
  const again = await rename({ key: 'renamed-湖边.txt', boxId: h.ids[0], name: '湖边', parsePath: path.join(desk, '湖边.txt') });
  assert.equal(again.unchanged, true);
  fs.writeFileSync(file, '新建的同名文件');
  h.helper.shell();
  for (let i = 0; i < 25; i++) {
    if (h.ipc.handleMap.get('tray:stage-state')(event).loose.some(it => it.key === 'sea')) break;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.ok(h.ipc.handleMap.get('tray:stage-state')(event).loose.some(it => it.key === 'sea'));
  assert.deepEqual(h.store.getBox(h.ids[0]).items.map(it => it.key), ['renamed-湖边.txt']);
  const original = h.ipc.handleMap.get('tray:stage-state')(event).loose.find(it => it.key === 'sea');
  const looseEdit = { key: 'sea', boxId: null, name: '岸边', parsePath: file };
  const oldVersion = (await h.tray.organize({ command: 'tray list' }, 'owner-a', () => {})).version;
  const oldPlan = await h.tray.organize({
    command: 'tray plan', version: oldVersion,
    data: JSON.stringify({ create: [{ ref: '@lag', title: '延迟' }] }),
  }, 'owner-a', () => {});
  const lagging = await listDesk();
  const prepared = begin(event, looseEdit);
  h.ipc.handleMap.get('tray:stage-state')(event);
  const moved = await commit(event, { ...looseEdit, token: prepared.token });
  assert.ok(moved.ok, '无关刷新不作废改名凭据');
  const renamed = moved.state.loose.find(it => it.key === moved.key);
  assert.deepEqual([renamed.x, renamed.y], [original.x, original.y]);
  assert.equal(fs.readFileSync(renamed.parsePath, 'utf8'), '新建的同名文件');
  h.helper.listDesktopItems = async () => lagging;
  await assert.rejects(() => h.tray.organize({ command: 'tray apply', id: oldPlan.id }, 'owner-a', () => {}), /已过期/);
  assert.equal((await rename({
    key: 'bin', boxId: null, name: '别的', parsePath: '::{645FF040-5081-101B-9F08-00AA002F954E}',
  })).reason, 'selection');
});

test('改名覆盖隐藏后缀、文件夹、大小写、冲突、回执丢失和配置失败', async t => {
  const desk = tempDir();
  t.after(() => fs.rmSync(desk, { recursive: true, force: true }));
  const hidden = path.join(desk, '海边.txt');
  const dotted = path.join(desk, '归档.2026.草稿.txt');
  const plain = path.join(desk, '无后缀');
  const folder = path.join(desk, '旧夹.点');
  const clash = path.join(desk, '冲突.txt');
  const caseKeep = path.join(desk, 'CaseKeep.txt');
  fs.writeFileSync(hidden, '隐');
  fs.writeFileSync(dotted, '多点');
  fs.writeFileSync(plain, '无');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, '内.txt'), '夹内');
  fs.writeFileSync(clash, '乙');
  fs.writeFileSync(caseKeep, '大小写');
  const itemsOf = () => fs.readdirSync(desk).map((name) => {
    const parsePath = path.join(desk, name);
    const stat = fs.lstatSync(parsePath);
    return {
      key: name.toLowerCase(), name: stat.isDirectory() ? name : path.parse(name).name,
      parsePath, isVirtual: false, iconPath: '', x: 40, y: 80,
    };
  });
  const startItems = itemsOf();
  const h = harness([{ box: { title: '文盒' }, items: startItems.filter(item => item.key !== '冲突.txt') }], { watchDesktop: [desk] });
  t.after(() => h.tray.stop());
  h.helper.listDesktopItems = async () => { h.calls.push('list'); return itemsOf(); };
  h.helper.renameItem = async (parsePath, newName) => {
    h.calls.push(`rename:${parsePath}->${newName}`);
    const dest = path.join(path.dirname(parsePath), newName);
    if (fs.existsSync(dest) && dest.toLowerCase() !== parsePath.toLowerCase()) {
      const error = new Error('exists');
      error.code = 'EEXIST';
      throw error;
    }
    fs.renameSync(parsePath, dest);
    const stat = fs.lstatSync(dest);
    return {
      ok: true,
      item: {
        key: path.basename(dest).toLowerCase(),
        name: stat.isDirectory() ? path.basename(dest) : path.parse(dest).name,
        parsePath: dest, isVirtual: false, iconPath: '',
      },
    };
  };
  h.items.splice(0, h.items.length, ...startItems);
  await h.tray.start();
  const event = ev(h.windows.created[0]);
  const rename = payload => editDesktopItem(h, event, payload);
  const seq = () => h.ipc.handleMap.get('tray:stage-state')(event).stateSeq;
  const boxId = h.ids[0];

  assert.equal((await rename({ key: '海边.txt', boxId, name: '湖边.txt', parsePath: hidden, stateSeq: seq() })).reason, 'invalid');
  assert.equal(fs.readFileSync(hidden, 'utf8'), '隐');
  const hiddenDone = await rename({ key: '海边.txt', boxId, name: '湖边', parsePath: hidden, stateSeq: seq() });
  assert.equal(hiddenDone.ok, true);
  assert.equal(fs.readFileSync(path.join(desk, '湖边.txt'), 'utf8'), '隐');

  const dottedDone = await rename({
    key: '归档.2026.草稿.txt', boxId, name: '归档.2026.定稿', parsePath: dotted, stateSeq: seq(),
  });
  assert.equal(dottedDone.ok, true);
  assert.equal(fs.readFileSync(path.join(desk, '归档.2026.定稿.txt'), 'utf8'), '多点');

  const plainDone = await rename({ key: '无后缀', boxId, name: '仍无后缀', parsePath: plain, stateSeq: seq() });
  assert.equal(plainDone.ok, true);
  assert.equal(fs.readFileSync(path.join(desk, '仍无后缀'), 'utf8'), '无');

  const folderDone = await rename({ key: '旧夹.点', boxId, name: '新夹.点', parsePath: folder, stateSeq: seq() });
  assert.equal(folderDone.ok, true);
  assert.equal(fs.readFileSync(path.join(desk, '新夹.点', '内.txt'), 'utf8'), '夹内');

  const beforeCase = await h.tray.organize({ command: 'tray list' }, 'owner-a', () => {});
  const casePreview = await h.tray.organize({
    command: 'tray plan', version: beforeCase.version,
    data: JSON.stringify({ create: [{ ref: '@case', title: '大小写' }] }),
  }, 'owner-a', () => {});
  const caseDone = await rename({ key: 'casekeep.txt', boxId, name: 'casekeep', parsePath: caseKeep, stateSeq: seq() });
  assert.equal(caseDone.ok, true);
  assert.equal(h.store.getBox(boxId).items.some(item => item.key === 'casekeep.txt'), true);
  const afterCase = await h.tray.organize({ command: 'tray list' }, 'owner-a', () => {});
  assert.notEqual(afterCase.version, beforeCase.version);
  await assert.rejects(() => h.tray.organize({ command: 'tray apply', id: casePreview.id }, 'owner-a', () => {}), /变化|过期|不存在/);

  const clashTry = await rename({
    key: '仍无后缀', boxId, name: '冲突.txt', parsePath: path.join(desk, '仍无后缀'), stateSeq: seq(),
  });
  assert.equal(clashTry.ok, false);
  assert.equal(fs.readFileSync(clash, 'utf8'), '乙');
  assert.equal(fs.readFileSync(path.join(desk, '仍无后缀'), 'utf8'), '无');

  const lost = path.join(desk, '仍无后缀');
  h.helper.resolvePaths = async paths => itemsOf().filter(item => paths.includes(item.parsePath));
  h.helper.renameItem = async (parsePath, newName) => {
    h.calls.push(`rename:${parsePath}->${newName}`);
    fs.renameSync(parsePath, path.join(path.dirname(parsePath), newName));
    throw new Error('lost');
  };
  const lostResult = await rename({ key: '仍无后缀', boxId, name: '回执丢', parsePath: lost, stateSeq: seq() });
  assert.equal(lostResult.reason, 'check');
  assert.equal(fs.readFileSync(path.join(desk, '回执丢'), 'utf8'), '无');
  assert.equal(fs.existsSync(lost), false);
  assert.ok(h.store.getBox(boxId).items.some(item => item.key === '回执丢'));

  h.helper.renameItem = async (parsePath, newName) => {
    h.calls.push(`rename:${parsePath}->${newName}`);
    const dest = path.join(path.dirname(parsePath), newName);
    fs.renameSync(parsePath, dest);
    return { ok: true, item: { key: path.basename(dest).toLowerCase(), name: path.parse(newName).name, parsePath: dest, isVirtual: false, iconPath: '' } };
  };
  const keep = h.store.getBox(boxId).items.find(item => item.parsePath.endsWith('归档.2026.定稿.txt'));
  h.store.renameItem = () => ({ ok: false, reason: 'storage' });
  const stored = await rename({
    key: keep.key, boxId, name: '归档.2026.终稿', parsePath: keep.parsePath, stateSeq: seq(),
  });
  assert.equal(stored.reason, 'storage');
  assert.equal(fs.readFileSync(path.join(desk, '归档.2026.终稿.txt'), 'utf8'), '多点');
  assert.equal(h.store.getBox(boxId).items.some(item => item.key === keep.key), true);
});
