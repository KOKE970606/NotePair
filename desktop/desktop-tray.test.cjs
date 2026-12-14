const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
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

function installWindows() {
  const created = [];
  class FakeBrowserWindow {
    constructor(options) {
      this.options = options;
      this.destroyed = false;
      this.focusable = options.focusable !== false;
      this.bounds = { x: options.x || 0, y: options.y || 0, width: options.width, height: options.height };
      this.sent = [];
      this.events = new Map();
      this.webContents = {
        mainFrame: {},
        send: (channel, payload) => { this.sent.push({ channel, payload }); },
        setWindowOpenHandler() {},
        on() {},
        once() {},
      };
      created.push(this);
    }
    isDestroyed() { return this.destroyed; }
    loadFile(file, options) { this.loaded = { file, options }; }
    show() { this.shown = true; }
    destroy() { this.destroyed = true; }
    getNativeWindowHandle() { return Buffer.alloc(8, 1); }
    getBounds() { return { ...this.bounds }; }
    setPosition(x, y) { this.bounds.x = x; this.bounds.y = y; }
    setBounds(next) { Object.assign(this.bounds, next); }
    setIgnoreMouseEvents(ignore) { this.ignore = ignore; }
    setFocusable(flag) { this.focusable = flag; }
    focus() { this.focused = true; }
    once() {}
    on(name, fn) { this.events.set(name, fn); }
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
  const helper = {
    async start() { calls.push('start'); },
    async stop() { calls.push('stop'); },
    async setDesktopVisible(visible) { calls.push(visible ? 'show' : 'hide'); return { found: true, visible }; },
    async listDesktopItems() { calls.push('list'); return items.map((item) => ({ ...item })); },
    async attachDesktopLayer(_hwnd, bounds) { calls.push(bounds ? `attach:${bounds.x},${bounds.y},${bounds.width}x${bounds.height}` : 'attach'); return { mode: 'setparent' }; },
    async detachDesktopLayer() { calls.push('detach'); return { ok: true }; },
    async launchItem(parsePath) { calls.push(`launch:${parsePath}`); return { ok: true }; },
    async openContextMenu(parsePath, x, y) { calls.push(`menu:${x},${y}`); return { invoked: false }; },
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
  };
  const ipc = fakeIpc();
  const windows = installWindows();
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
    ...(extra || {}),
  });
  return { dir, store, calls, helper, ipc, windows, town, tray, ids: made, items };
}

function dragItem(key, name) {
  return { key, parsePath: `C:\\Desktop\\${name}.lnk`, name, isVirtual: false };
}

function loadStage(ctx) {
  for (const name of ['tray-stage-fx.js', 'tray-stage-panel.js', 'tray-stage.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, name), 'utf8'), ctx);
  }
}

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
  assert.equal(stage.ignore, true);
  const pushed = stage.sent.find((row) => row.channel === 'tray:state');
  assert.equal(pushed.payload.boxes.length, 2);
  assert.deepEqual(pushed.payload.loose.map((item) => item.key), ['k2']);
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

test('Delete 删除只走回收站并只限桌面目录，绝不碰原文件或虚拟项', async () => {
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
  await h.tray.start();
  const stage = h.windows.created[0];
  assert.equal(stage.options.enableLargerThanScreen, true);
  assert.equal(h.calls.includes('attach:0,0,3840x1040'), true);
  const pushed = stage.sent.find((r) => r.channel === 'tray:state');
  assert.equal(pushed.payload.workAreas.length, 2);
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
  await h.ipc.handleMap.get('tray:context-menu')(ev(stage), { parsePath: 'C:\\a.lnk', x: 200, y: 100 });
  assert.deepEqual(menuCalls, [{ parsePath: 'C:\\a.lnk', x: 300, y: 150 }]);
});

test('抽屉第 3 排与全桌面拉出可跨屏落地收纳盒或知识库', async () => {
  const fxCalls = [];
  let kbAllowed = true;
  const kbOpened = [];
  const h = harness([], {
    fxLayer: {
      trayPullStart: (data) => fxCalls.push(['pullStart', data]),
      trayPullEnd: () => ({ popped: true, screenX: 900, screenY: 420 }),
      trayPullCancel: () => fxCalls.push(['pullCancel']),
      burst: (data) => fxCalls.push(['burst', data.kind]),
    },
    canOpenKb: () => kbAllowed,
    onOpenKb: (pt) => kbOpened.push(pt),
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
  kbAllowed = false;
  assert.equal((await pull(ev(h.town), { phase: 'start', kind: 'kb', anchor: { x: 100, y: 100 } })).ok, false);
});

test('舞台渲染散落图标不用灰白按钮框，美化面板打开时点击空白桌面关闭并恢复穿透', async () => {
  const passCalls = [];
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
      setMousePass: (ignore) => passCalls.push(ignore),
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
    artBaseUrl: '',
    boxes: [{ id: 'b1', title: '办公盒子', icon: 'work', color: 'butter', x: 50, y: 50, cols: 3, rows: 2, items: [] }],
    loose: [desktopItem('k1', '记事本', 20, 20)],
  });
  // 散落桌面图标必须是纯透明 div，不用 button 默认灰框。
  assert.equal(deskIcons.children[0].tagName, 'DIV');
  assert.equal(deskIcons.children[0].className, 'desk-icon');
  const editBtn = stageEl.querySelector('.js-edit');
  editBtn.emit('click', { stopPropagation() {} });
  assert.ok(stageEl.querySelector('.customize-panel'), '点编辑打开美化面板');
  assert.equal(passCalls.at(-1), false, '面板开着时接住点击空白');
  assert.equal(focusCalls.at(-1), true);
  const input = stageEl.querySelector('.slip-input');
  input.value = '新名字';
  input.emit('input', {});
  const titleWrap = stageEl.querySelector('.box-title-wrap');
  assert.equal(titleWrap.children.map((node) => node.textContent).join(''), '新名字');
  const mint = stageEl.querySelectorAll('.color-dot').find((dot) => dot.dataset.c === 'mint');
  mint.emit('click', {});
  assert.equal(stageEl.querySelector('.glass-box').dataset.color, 'mint');
  const game = stageEl.querySelectorAll('.icon-pick-btn').find((btn) => btn.dataset.ic === 'game');
  game.emit('click', {});
  assert.equal(game.classList.contains('is-picked'), true);
  // 点击桌面空白处，面板关掉且恢复穿透。
  for (const fn of docListeners.get('pointerdown') || []) fn({ target: stageEl, clientX: 500, clientY: 500 });
  assert.equal(focusCalls.at(-1), false);
  assert.equal(passCalls.at(-1), true);
});

test('抽屉第 3 排并排、托盘和单窗舞台打包清单齐全', () => {
  const html = fs.readFileSync(path.join(__dirname, 'town.html'), 'utf8');
  const rows = html.slice(html.indexOf('id="toolShelf"')).split('class="shelf-row"');
  assert.equal(rows.length, 4, '收纳盒与知识库并到第 3 排');
  const trayRow = rows[3].slice(0, rows[3].indexOf('</div>'));
  assert.match(trayRow, /id="shelfKb"/);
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

test('拖入图标带 key 参与物理弹簧排序，增量同步保留未动节点且解除不乱飞', async () => {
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
  const deleteCalls = [];
  const focusCalls = [];
  const winObj = {
    trayBoxPhysics: physics,
    trayStageApi: {
      getState: () => Promise.resolve({ ok: true, ...curState }),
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
      setMousePass() {},
      focusWindow: (f) => focusCalls.push(f),
      filePath: () => '',
      onState: (fn) => { onStateCb = fn; },
      onBlur() {},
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
  for (const fn of [...(winListeners.get('pointerup') || [])]) fn({ pointerId: 1, clientX: 200, clientY: 160 });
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
  for (const fn of [...(winListeners.get('pointercancel') || [])]) fn({ pointerId: 9, clientX: 80, clientY: 180 });

  // 点击盒顶未移动时不捕获指针，确保双击大图标与盒名稳稳唤出美化面板
  const topBar = stageEl.querySelector('.box-top-bar');
  let capturedOnClick = 0;
  topBar.setPointerCapture = () => { capturedOnClick += 1; };
  topBar.emit('pointerdown', { button: 0, pointerId: 11, clientX: 80, clientY: 65, target: stageEl.querySelector('.box-crest'), stopPropagation() {} });
  for (const fn of [...(winListeners.get('pointerup') || [])]) fn({ pointerId: 11, clientX: 80, clientY: 65 });
  assert.equal(capturedOnClick, 0, '未拖出阈值前不抢 setPointerCapture，免得吞掉 dblclick');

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

  // 盒内图标：单击仅选中不启动，双击启动；选中后按 Delete 走 deleteItem 并播啵开特效
  const boxCell = stageEl.querySelectorAll('.phys-item').find((n) => n.dataset.key === 'k1');
  boxCell.emit('pointerdown', { button: 0, pointerId: 12, clientX: 180, clientY: 160, stopPropagation() {} });
  for (const fn of [...(winListeners.get('pointerup') || [])]) fn({ pointerId: 12, clientX: 180, clientY: 160 });
  assert.equal(launchCalls.length, 0, '盒内单击只选中不直接启动');
  assert.equal(boxCell.classList.contains('is-selected'), true);
  assert.equal(focusCalls.at(-1), true);
  const fxClasses = [];
  const rawAppend = stageEl.appendChild;
  stageEl.appendChild = (node) => {
    if (node && node.className) fxClasses.push(node.className);
    return rawAppend(node);
  };
  for (const fn of [...(winListeners.get('keydown') || [])]) fn({ key: 'Delete' });
  await new Promise((r) => setImmediate(r));
  stageEl.appendChild = rawAppend;
  assert.equal(deleteCalls.length, 1);
  assert.equal(deleteCalls[0].key, 'k1');
  assert.ok(fxClasses.some((cls) => cls.includes('pop-ring')), '删除后应播放啵环特效');
  assert.ok(fxClasses.filter((cls) => cls.includes('drop-spark')).length >= 4, '删除后应播放星芒特效');

  const k0Cell = stageEl.querySelectorAll('.phys-item').find((n) => n.dataset.key === 'k0');
  k0Cell.emit('dblclick', { preventDefault() {}, stopPropagation() {} });
  assert.equal(launchCalls.length, 1, '盒内双击才启动');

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
  fs.writeFileSync(path.join(dir, 'note.txt'), 'c');
  fs.mkdirSync(path.join(dir, 'sub'));
  fs.writeFileSync(path.join(dir, 'sub', 'nested.png'), 'd');
  sweepLegacyIconCache(dir);
  assert.equal(fs.existsSync(path.join(dir, 'old.png')), false);
  assert.equal(fs.existsSync(path.join(dir, 'keep-v2.png')), true);
  assert.equal(fs.existsSync(path.join(dir, 'note.txt')), true);
  assert.equal(fs.existsSync(path.join(dir, 'sub', 'nested.png')), true);
  sweepLegacyIconCache(path.join(dir, 'missing'));
});
