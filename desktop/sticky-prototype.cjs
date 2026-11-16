// 便利贴窗口与拖拽。样例独立落盘，正式记录由适配层提供。
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { readFeel } = require('./fx-layer.cjs');

const COLORS = ['#fff0ad', '#f8dce1', '#dfead6', '#e4dff3', '#dcecf4'];
// 画板胶带：仍是一条普通便利贴记录，只是颜色取自这组胶带色。画成固定大小的一条彩色胶带，
// 用来给画板上的一片区域写个标签；只属于小镇窗口，不能拖到桌面。不参与便利贴的随机取色。
const TAPE_COLORS = ['#f2a98f', '#9cc5a1', '#f3cf6b', '#9db9dc', '#d7a6c9'];
const TAPE_SIZE = { width: 240, height: 46 };
const isTape = item => !!item && TAPE_COLORS.includes(item.color);
/** 摆放时占的大小：胶带按画出来的那一条算，不按记录里的默认纸张大小。 */
const footprint = item => (isTape(item) ? TAPE_SIZE : item);
// 桌面贴窗口四周留给影子的边；纸在屏幕上的位置 = 窗口位置 + 这个边。
const FLOAT_PAD = 12;
const numeric = (n, fallback, min, max) => Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
const imageSource = value => typeof value === 'string' && value.length < 8_000_000 && /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(value);
function dayKey(now = new Date()) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function cleanItem(raw) {
  if (!raw || typeof raw.id !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(raw.id)) return null;
  const kind = raw.kind === 'photo' ? 'photo' : 'note';
  if (kind === 'photo' && !imageSource(raw.src)) return null;
  return {
    id: raw.id, kind,
    day: /^\d{4}-\d{2}-\d{2}$/.test(raw.day || '') ? raw.day : dayKey(),
    color: COLORS.includes(raw.color) || TAPE_COLORS.includes(raw.color) ? raw.color : COLORS[0],
    x: numeric(raw.x, 60, 0, 6000), y: numeric(raw.y, 60, 0, 6000),
    width: numeric(raw.width, 300, 220, 760), height: numeric(raw.height, 270, 180, 940),
    html: typeof raw.html === 'string' ? raw.html.slice(0, 12_000_000) : '',
    ...(kind === 'photo' ? { src: raw.src } : {}),
  };
}

function fitPosition(point, size, area) {
  return {
    x: Math.round(Math.max(area.x, Math.min(point.x, area.x + area.width - size.width))),
    y: Math.round(Math.max(area.y, Math.min(point.y, area.y + area.height - size.height))),
  };
}

function createStickyPrototype({ BrowserWindow, ipcMain, screen, root, onExit, onCalendar, onBoard, town = false, now = () => new Date(), backend = null, fx = null, pet = null }) {
  // pet：{ bounds(): 桌宠屏幕矩形 | null, react(kind, value) }，用于飞回小熊与小熊的形变反馈。
  // backend 存在时，内容与摆放走正式记录；窗口、手势和回收仍由这里负责。
  // 允许传函数，便于只换数据来源而不重建窗口。
  const backendAt = typeof backend === 'function' ? backend : () => backend;
  const storeNow = () => backendAt() || null;
  const file = path.join(root, 'sticky-m1.json');
  let items;
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    items = Array.isArray(raw.items) ? raw.items.slice(0, 200).map(cleanItem).filter(Boolean) : null;
  } catch { /* 首次体验 */ }
  if (!items) {
    const yesterday = now(); yesterday.setDate(yesterday.getDate() - 1);
    items = [cleanItem({ id: crypto.randomUUID(), day: dayKey(yesterday), x: 56, y: 52, width: 300, height: 260, color: COLORS[0], html: '昨天的样例碎片。<br><br>新的一天，从空白开始。<br>原来的想法仍留在这里。' })];
  }
  let board = null;
  let boardViewport = null;
  const floats = new Map();
  let saveTimer = null;
  let drag = null;
  let petCreation = null;
  // 有动画层时，桌宠拉贴先由假纸跟手，真实浮窗在落稳后接手。
  let pull = null;
  let lastError = '';
  let serial = items.length;
  let today = dayKey(now());
  let viewDate = today;
  const composing = new Set();
  const readyRenderers = new WeakSet();
  const flushRequests = new Map();
  let handoffError = '';
  // 正式后端自己会推状态；接到窗口的同一套广播上，页面才看得到建贴与保存结果。
  let subscribedStore = null;
  let unsubscribe = null;

  function subscribeTo(store) {
    if (subscribedStore === store) return;
    unsubscribe?.();
    subscribedStore = store;
    let previousDay = store?.snapshot().today;
    unsubscribe = store?.subscribe(state => {
      if (state.today !== previousDay) {
        previousDay = state.today;
        for (const win of [...floats.values()]) if (!win.isDestroyed()) win.destroy();
      }
      broadcast();
    });
  }

  function persist() {
    clearTimeout(saveTimer);
    saveTimer = null;
    try {
      fs.mkdirSync(root, { recursive: true });
      fs.writeFileSync(`${file}.tmp`, JSON.stringify({ version: 1, items }));
      fs.renameSync(`${file}.tmp`, file);
      lastError = '';
      return true;
    } catch {
      lastError = '样例暂未保存，请先保留窗口，稍后再试';
      broadcast();
      return false;
    }
  }

  function snapshot(win) {
    const store = storeNow();
    if (store) {
      const formal = store.snapshot();
      if (win && win !== board && store.floating) {
        const id = [...floats].find(([, candidate]) => candidate === win)?.[0];
        const item = id && store.floating(id);
        return { ...formal, items: item ? [item] : [], viewDate: formal.today, detached: [...floats.keys()], editable: formal.accountEditable, error: formal.error || handoffError };
      }
      return { ...formal, error: formal.error || handoffError, detached: [...floats.keys()] };
    }
    return { items, detached: [...floats.keys()], error: lastError, today, viewDate, historyDates: [...new Set(items.map(item => item.day))].filter(day => day < today).sort().reverse() };
  }
  function broadcast() {
    for (const win of [board, ...floats.values()]) {
      if (win && !win.isDestroyed()) win.webContents.send('sticky-m1:state', snapshot(win));
    }
  }
  function changed() {
    if (storeNow()) { broadcast(); return; }
    clearTimeout(saveTimer);
    saveTimer = setTimeout(persist, 180);
    broadcast();
  }
  /** 正式模式下条目来自记录本身；样例模式仍从 items 里取。 */
  function itemOf(id) {
    if (storeNow()) return snapshot().items.find(row => row.id === id) || storeNow().floating?.(id) || null;
    return items.find((row) => row.id === id) || null;
  }
  function ownWindow(event) {
    if (event.senderFrame !== event.sender.mainFrame) return null;
    return [board, ...floats.values()].find(win => win && !win.isDestroyed() && event.sender === win.webContents) || null;
  }
  function rendererReadyToClose(win) {
    if (!win || win.isDestroyed() || !readyRenderers.has(win)) return Promise.resolve(true);
    return new Promise(resolve => {
      const token = crypto.randomUUID();
      const finish = (ok) => {
        clearTimeout(timer);
        flushRequests.delete(token);
        resolve(ok);
      };
      const timer = setTimeout(() => finish(false), 1500);
      flushRequests.set(token, { win, finish });
      win.webContents.send('sticky-m1:flush-request', token);
    });
  }
  async function flush(windows = [board, ...floats.values()]) {
    const store = storeNow();
    if (!store) return { ok: persist(), pending: 0 };
    const ready = await Promise.all(windows.map(rendererReadyToClose));
    const previousError = handoffError;
    handoffError = ready.every(Boolean) ? '' : '编辑还没结束，请完成输入后再试';
    if (previousError !== handoffError) broadcast();
    if (handoffError) return { ok: false };
    return store.flush();
  }
  function itemForWindow(win, id) {
    if (storeNow()) {
      const state = snapshot(win);
      const item = state.items.find(row => row.id === id);
      if (!item || !state.editable) return null;
      return win === board ? (!floats.has(id) ? item : null) : (floats.get(id) === win ? item : null);
    }
    return win === board ? items.find(item => item.id === id && item.day === today && viewDate === today && !floats.has(id)) :
      (floats.get(id) === win ? items.find(item => item.id === id) : null);
  }
  function attachGuards(win) {
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', event => event.preventDefault());
  }
  function options() {
    return {
      frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false,
      autoHideMenuBar: true, show: false,
      webPreferences: { preload: path.join(__dirname, 'sticky-prototype-preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
    };
  }
  function show(visible = true) {
    checkDay();
    if (visible) subscribeTo(storeNow());
    if (!board || board.isDestroyed()) {
      if (!visible) return;
      const area = screen.getPrimaryDisplay().workArea;
      board = new BrowserWindow({ ...options(), width: Math.min(town ? 720 : 1000, area.width), height: Math.min(town ? 920 : 740, area.height), minWidth: Math.min(620, area.width), minHeight: Math.min(460, area.height), title: town ? '豆豆小镇' : storeNow() ? '豆豆熊 · 便利贴' : '豆豆熊 · 便利贴体验' });
      attachGuards(board);
      onBoard?.(board);
      board.loadFile(path.join(__dirname, 'sticky-prototype.html'), town ? { query: { town: '1' } } : undefined);
      board.once('ready-to-show', () => { if (board && !board.isDestroyed()) board.show(); });
      board.on('close', event => {
        event.preventDefault();
        show(false);
      });
      board.on('closed', () => { board = null; boardViewport = null; });
      board.webContents.on('did-finish-load', () => { void refreshFormal(); });
    } else if (visible) { board.show(); board.focus(); void refreshFormal(); }
    else {
      const store = storeNow();
      if (store) {
        const win = board;
        return flush([win]).then((result) => {
          if (win.isDestroyed() || storeNow() !== store) return result;
          if (!result.ok) { win.show(); broadcast(); return result; }
          finishDrag(); win.hide();
          return result;
        });
      }
      finishDrag(); persist(); board.hide();
    }
  }
  async function refreshFormal() {
    const store = storeNow();
    if (!store) return;
    await store.start();
    broadcast();
  }
  function add(data = {}) {
    if (storeNow()) {
      if (!town) return storeNow().add(data);
      const current = storeNow().snapshot();
      const width = numeric(data.width, 300, 220, 760);
      const height = numeric(data.height, 270, 180, 940);
      const x = numeric(data.x, 40, 0, 20_000);
      let y = numeric(data.y, 40, 0, 20_000);
      // 胶带是贴在别的东西旁边、上面的，落在哪就在哪，不自动让位。
      if (isTape(data)) return storeNow().add({ ...data, x, y, width, height });
      const inColumn = current.items
        .filter(item => item.day === current.today && item.x < x + width + 20 && item.x + footprint(item).width + 20 > x)
        .sort((a, b) => a.y - b.y);
      for (const item of inColumn) {
        if (item.y < y + height + 20 && item.y + footprint(item).height + 20 > y) y = item.y + footprint(item).height + 20;
      }
      return storeNow().add({ ...data, x, y, width, height });
    }
    checkDay();
    if (items.length >= 200) throw new Error('样例最多放 200 张，请先整理一些');
    const index = serial++;
    const item = cleanItem({ ...data, id: crypto.randomUUID(), day: today,
      x: data.x ?? 56 + (index % 3) * 70, y: data.y ?? 48 + (index % 4) * 55,
      color: COLORS.includes(data.color) || TAPE_COLORS.includes(data.color) ? data.color : COLORS[Math.floor(Math.random() * COLORS.length)],
    });
    if (!item) throw new Error('这张图片暂时无法加入');
    items.push(item);
    changed();
    return item;
  }
  function detach(item, point, { focus = true, held = null } = {}) {
    const id = item.id;
    if (floats.has(id)) return floats.get(id);
    const current = itemOf(id) || item;
    const area = screen.getDisplayNearestPoint(point).workArea;
    const size = { width: Math.min(Math.round(current.width), area.width), height: Math.min(Math.round(current.height), area.height) };
    const at = fitPosition(point, size, area);
    const win = new BrowserWindow({ ...options(), width: size.width + FLOAT_PAD * 2, height: size.height + FLOAT_PAD * 2, x: at.x - FLOAT_PAD, y: at.y - FLOAT_PAD, resizable: false, maximizable: false, minimizable: false, skipTaskbar: true, alwaysOnTop: true, title: '豆豆熊 · 桌面便利贴' });
    floats.set(id, win);
    attachGuards(win);
    win.loadFile(path.join(__dirname, 'sticky-prototype.html'), { query: { note: id } });
    win.once('ready-to-show', () => {
      if (win.isDestroyed()) return;
      if (held && pull === held) { held.ready = true; handoff(held); return; }
      if (!drag) { win.show(); win.focus(); win.webContents.send('sticky-m1:focus', id); }
      else win.showInactive();
    });
    // Alt+F4 也只回收，不提供整贴删除。
    win.on('close', event => { event.preventDefault(); recycle(id); });
    win.on('closed', () => { floats.delete(id); broadcast(); });
    broadcast();
    return win;
  }
  /** 桌面贴里那张纸的屏幕矩形（去掉窗口四周的影子边）。 */
  function paperRect(win) {
    const b = win.getBounds();
    return { x: b.x + FLOAT_PAD, y: b.y + FLOAT_PAD, width: b.width - FLOAT_PAD * 2, height: b.height - FLOAT_PAD * 2 };
  }
  /** 关掉一张桌面贴。fly 为真且有动画层和桌宠时，纸先飞回小熊。 */
  function closeFloat(win, id, fly) {
    const home = fly && fx ? pet?.bounds?.() : null;
    if (!home || win.isDestroyed() || !win.isVisible()) { if (!win.isDestroyed()) win.destroy(); return; }
    if (win.flyingHome) return;
    win.flyingHome = true;
    const rect = paperRect(win);
    const color = itemOf(id)?.color;
    const to = { x: home.x + home.width * 0.5, y: home.y + home.height * 0.56 };
    void win.webContents.capturePage({ x: FLOAT_PAD, y: FLOAT_PAD, width: rect.width, height: rect.height }).then(image => image.toDataURL(), () => '').then(image => {
      const flight = fx.fly({ rect, to, color, image });
      void flight.shown.then(() => { if (!win.isDestroyed()) win.destroy(); });
      void flight.arrived.then(() => pet?.react?.('gulp'));
    });
  }
  function overPet(point) {
    const b = pet?.bounds?.();
    return !!b && point.x >= b.x && point.y >= b.y && point.x < b.x + b.width && point.y < b.y + b.height;
  }
  function recycle(id, placement, { fly = false } = {}) {
    const win = floats.get(id);
    if (!win) return { ok: true };
    if (drag?.id === id) finishDrag();
    // 正式存储先确认本机稿可靠；失败时浮窗保持打开，不销毁唯一编辑现场。
    const store = storeNow();
    if (store) {
      return flush([win]).then(async (result) => {
        if (!win.isDestroyed()) {
          if (result.ok && placement && snapshot().editable) {
            const saved = store.patch(id, placement);
            if (saved.ok) result = await store.flush();
          }
          if (!win.isDestroyed()) {
            if (result.ok) closeFloat(win, id, fly);
            else { win.show(); broadcast(); }
          }
        }
        return result;
      });
    }
    composing.delete(id);
    if (fly && fx && pet?.bounds?.() && !win.isDestroyed() && win.isVisible()) closeFloat(win, id, true);
    else { floats.delete(id); if (!win.isDestroyed()) win.destroy(); }
    persist();
    broadcast();
    return { ok: true };
  }
  function boardPoint(cursor) {
    if (!boardViewport || !board || board.isDestroyed() || !board.isVisible() || !snapshot().editable) return null;
    const bounds = board.getContentBounds();
    const v = boardViewport;
    const x = cursor.x - bounds.x - v.x;
    const y = cursor.y - bounds.y - v.y;
    if (x < 0 || y < 0 || x >= v.width || y >= v.height) return null;
    return { x: x + v.scrollLeft, y: y + v.scrollTop };
  }
  function finishDrag(dropped = false) {
    if (pull && !pull.rect) releasePull(pull);
    if (petCreation) petCreation.release = screen.getCursorScreenPoint();
    if (!drag) return;
    const current = drag;
    drag = null;
    clearInterval(current.timer);
    clearTimeout(current.timeout);
    if (current.overPet) pet?.react?.('expect', false);
    const win = floats.get(current.id);
    if (win && !win.isDestroyed()) {
      // 把桌面贴拖到小熊身上松手：收回小熊。
      if (dropped && overPet(screen.getCursorScreenPoint())) {
        storeNow()?.holdDay?.('sticky-drag', false);
        void recycle(current.id, undefined, { fly: true });
        return;
      }
      const point = town && dropped ? boardPoint(screen.getCursorScreenPoint()) : null;
      if (point) {
        storeNow()?.holdDay?.('sticky-drag', false);
        void recycle(current.id, { x: Math.max(0, point.x - current.offset.x), y: Math.max(8, point.y - current.offset.y) });
        return;
      }
      const area = screen.getDisplayMatching(win.getBounds()).workArea;
      const paper = paperRect(win);
      const pos = fitPosition(paper, paper, area);
      win.setPosition(pos.x - FLOAT_PAD, pos.y - FLOAT_PAD);
      win.show(); win.focus();
      win.webContents.send('sticky-m1:focus', current.id);
    }
    if (storeNow()) storeNow().holdDay?.('sticky-drag', false); else persist();
    broadcast();
  }
  function startDrag(id, source, offset = { x: 20, y: 14 }) {
    finishDrag();
    const item = itemOf(id);
    if (!item || item.kind !== 'note') return;
    storeNow()?.holdDay?.('sticky-drag', true);
    const start = screen.getCursorScreenPoint();
    const original = { x: item.x, y: item.y };
    drag = { id, source, start, original, offset, timer: null };
    drag.timer = setInterval(() => {
      if (!drag) return;
      const cursor = screen.getCursorScreenPoint();
      // 胶带只属于小镇窗口，拖出窗口也不变成桌面贴。
      if (!floats.has(id) && !isTape(item) && board && !board.isDestroyed()) {
        const b = board.getBounds();
        if (cursor.x < b.x || cursor.y < b.y || cursor.x > b.x + b.width || cursor.y > b.y + b.height) {
          if (!storeNow()) { item.x = original.x; item.y = original.y; }
          detach(item, { x: cursor.x - offset.x, y: cursor.y - offset.y }, { focus: false });
        }
      }
      const win = floats.get(id);
      if (win && !win.isDestroyed()) win.setPosition(Math.round(cursor.x - offset.x) - FLOAT_PAD, Math.round(cursor.y - offset.y) - FLOAT_PAD);
      // 桌面贴拖到小熊上方时，小熊先做出要接的样子。
      const hovering = !!win && overPet(cursor);
      if (hovering !== !!drag.overPet) { drag.overPet = hovering; pet?.react?.('expect', hovering); }
    }, 16);
    // Lost pointer capture/renderer failure cannot leave a forever-moving window.
    drag.timeout = setTimeout(() => finishDrag(), 60_000);
  }
  const PULL_GRAB = { x: 20, y: 14 };
  const PULL_SIZE = { width: 300, height: 270 };
  function endPull(state) {
    if (pull !== state) return false;
    pull = null;
    clearTimeout(state.timeout);
    storeNow()?.holdDay?.('sticky-drag', false);
    return true;
  }
  function failPull(state) {
    if (!endPull(state)) return;
    fx.pullCancel();
    // 记录已经建成时照旧亮出浮窗，不让一张贴停在看不见的窗口里。
    if (state.win && !state.win.isDestroyed()) { state.win.show(); state.win.focus(); }
    broadcast();
  }
  /** 假纸落稳、真实浮窗也画好了，才在同一位置换手。 */
  function handoff(state) {
    if (pull !== state || !state.settled || !state.ready || !state.win || state.win.isDestroyed()) return;
    endPull(state);
    state.win.setPosition(state.rect.x - FLOAT_PAD, state.rect.y - FLOAT_PAD);
    state.win.show(); state.win.focus();
    state.win.webContents.send('sticky-m1:focus', state.item.id);
    setTimeout(() => fx.pullClear(), state.handoffMs);
    broadcast();
  }
  function releasePull(state) {
    const cursor = screen.getCursorScreenPoint();
    const area = screen.getDisplayNearestPoint(cursor).workArea;
    const size = { width: Math.min(PULL_SIZE.width, area.width), height: Math.min(PULL_SIZE.height, area.height) };
    state.rect = { ...fitPosition({ x: cursor.x - PULL_GRAB.x, y: cursor.y - PULL_GRAB.y }, size, area), ...size };
    clearTimeout(state.timeout);
    state.timeout = setTimeout(() => failPull(state), 8000);
    void fx.pullRelease(state.rect).then(() => { state.settled = true; handoff(state); });
  }
  function beginPull({ from, color } = {}) {
    const cursor = screen.getCursorScreenPoint();
    const state = { item: null, win: null, rect: null, ready: false, settled: false, handoffMs: 70, timeout: null };
    pull = state;
    const paper = COLORS.includes(color) ? color : COLORS[Math.floor(Math.random() * COLORS.length)];
    const start = from && ['x', 'y', 'width', 'height'].every(key => Number.isFinite(from[key])) && from.width > 0 && from.width < 200 && from.height > 0 && from.height < 200
      ? { x: from.x, y: from.y, width: from.width, height: from.height, tilt: Number.isFinite(from.tilt) ? Math.max(-45, Math.min(45, from.tilt)) : 0 }
      : { x: cursor.x - 21, y: cursor.y - 21, width: 43, height: 43, tilt: 0 };
    storeNow()?.holdDay?.('sticky-drag', true);
    state.handoffMs = fx.pullStart({ from: start, color: paper, size: PULL_SIZE, grab: PULL_GRAB })?.handoffMs ?? 70;
    // 松手事件丢失时不让假纸永远跟着光标。
    state.timeout = setTimeout(() => { if (pull === state && !state.rect) releasePull(state); }, 60_000);
    void (async () => {
      const store = storeNow();
      if (store) {
        subscribeTo(store);
        // 桌宠可以在主窗口从未打开时直接拉贴。
        if (!store.snapshot().editable) await store.start();
        if (pull !== state) return;
      }
      const item = await add({ color: paper, ...PULL_SIZE });
      if (pull !== state) return;
      if (!item) { failPull(state); return; }
      state.item = item;
      const at = state.rect || { x: cursor.x - PULL_GRAB.x, y: cursor.y - PULL_GRAB.y };
      state.win = detach(item, at, { focus: false, held: state });
    })().catch(error => { console.error('便利贴未能创建', error.message); failPull(state); });
  }
  function beginPetDrag(hint) {
    if (petCreation || pull) return;
    if (fx) { beginPull(hint); return; }
    const store = storeNow();
    if (store) {
      subscribeTo(store);
      const creation = { release: null };
      petCreation = creation;
      void (async () => {
        try {
          // 桌宠可以在主窗口从未打开时直接拉贴。
          if (!store.snapshot().editable) await store.start();
          if (petCreation !== creation) return;
          const item = await add();
          if (petCreation !== creation || !item) return;
          petCreation = null;
          const cursor = creation.release || screen.getCursorScreenPoint();
          if (!creation.release) startDrag(item.id, 'pet');
          detach(item, { x: cursor.x - 20, y: cursor.y - 14 }, { focus: false });
        } finally {
          if (petCreation === creation) petCreation = null;
        }
      })().catch(error => console.error('便利贴未能创建', error.message));
      return;
    }
    const cursor = screen.getCursorScreenPoint();
    const item = add();
    startDrag(item.id, 'pet');
    detach(item, { x: cursor.x - 20, y: cursor.y - 14 }, { focus: false });
  }
  function stop() {
    if (pull) failPull(pull);
    petCreation = null;
    subscribeTo(null);
    finishDrag();
    for (const win of floats.values()) if (!win.isDestroyed()) win.destroy();
    for (const id of composing) storeNow()?.holdDay?.(id, false);
    composing.clear();
    if (board && !board.isDestroyed()) board.hide();
    if (!storeNow()) persist();
  }
  function shutdown() {
    stop();
    clearInterval(dayTimer);
    if (board && !board.isDestroyed()) board.destroy();
  }
  function checkDay() {
    if (storeNow()) return;
    const next = dayKey(now());
    if (next === today || drag || composing.size) return;
    for (const id of [...floats.keys()]) recycle(id);
    today = next; viewDate = next;
    changed();
  }
  const dayTimer = setInterval(checkDay, 10_000);
  dayTimer.unref?.();

  ipcMain.handle('sticky-m1:get', event => {
    const win = ownWindow(event);
    if (!win) return null;
    readyRenderers.add(win);
    return snapshot(win);
  });
  ipcMain.on('sticky-m1:flush-ready', (event, token, ready) => {
    const request = flushRequests.get(token);
    if (request && ownWindow(event) === request.win) request.finish(ready === true);
  });
  ipcMain.handle('sticky-m1:add', (event, data) => {
    if (!board || ownWindow(event) !== board) return null;
    if (storeNow()) return add(data || {});
    if (viewDate !== today) return null;
    return add(data);
  });
  ipcMain.on('sticky-m1:patch', (event, patch) => {
    const win = ownWindow(event);
    const item = win && patch && itemForWindow(win, patch.id);
    if (!item) return;
    if (storeNow()) {
      // 正式正文用结构化的 body；窗口归属、历史只读与浮窗权限检查保留在原处。
      const allow = item.kind === 'photo'
        ? ['x', 'y', 'width', 'height', 'size', 'rot', 'frame', 'tapeLayout', 'tapeCount', 'labelDate', 'labelText']
        : win === board ? ['body', 'html', 'x', 'y', 'width', 'height', 'color'] : ['body', 'html'];
      const next = {};
      for (const key of allow) if (Object.hasOwn(patch, key)) next[key] = patch[key];
      storeNow().patch(item.id, next, win !== board);
      return;
    }
    const allow = win === board ? ['html', 'x', 'y', 'width', 'height', 'color'] : ['html'];
    const next = { ...item };
    for (const key of allow) if (Object.hasOwn(patch, key)) next[key] = patch[key];
    const clean = cleanItem(next);
    if (clean) { Object.assign(item, clean); changed(); }
  });
  ipcMain.on('sticky-m1:remove', (event, id) => {
    if (!board || ownWindow(event) !== board || !itemForWindow(board, id)) return;
    if (storeNow()) { storeNow().remove(id); broadcast(); return; }
    items = items.filter(item => item.id !== id); changed();
  });
  ipcMain.on('sticky-m1:restore-photo', (event, id) => {
    if (board && ownWindow(event) === board && snapshot().editable) storeNow()?.restorePhoto(id);
  });
  // 桌面贴四周留给影子的透明边不该挡住下面的窗口：光标在这圈上时让鼠标穿过去。
  ipcMain.on('sticky-m1:pass-through', (event, value) => {
    const win = ownWindow(event);
    if (!win || win === board || typeof win.setIgnoreMouseEvents !== 'function') return;
    win.setIgnoreMouseEvents(value === true, { forward: true });
  });
  ipcMain.on('sticky-m1:recycle', (event, id) => {
    if (floats.has(id) && ownWindow(event) === floats.get(id)) recycle(id, undefined, { fly: true });
  });
  ipcMain.handle('sticky-m1:feel', event => (ownWindow(event) ? readFeel() : null));
  ipcMain.on('sticky-m1:reveal', (event, id) => {
    if (!board || ownWindow(event) !== board) return;
    const win = floats.get(id);
    if (win && !win.isDestroyed()) { win.show(); win.focus(); }
  });
  ipcMain.on('sticky-m1:drag-start', (event, data) => {
    const win = ownWindow(event);
    if (!win || !data || !itemForWindow(win, data.id)) return;
    startDrag(data.id, win, { x: numeric(data.x, 20, 0, 760), y: numeric(data.y, 14, 0, 940) });
  });
  ipcMain.on('sticky-m1:drag-end', (event, dropped) => { if (ownWindow(event)) finishDrag(dropped === true); });
  ipcMain.on('sticky-m1:viewport', (event, v) => {
    if (town && board && ownWindow(event) === board && v &&
        ['x', 'y', 'width', 'height', 'scrollLeft', 'scrollTop'].every(key => Number.isFinite(v[key]))) boardViewport = v;
  });
  ipcMain.on('sticky-m1:hide', event => { if (board && ownWindow(event) === board) show(false); });
  ipcMain.on('sticky-m1:exit', event => { if (board && ownWindow(event) === board) onExit(); });
  ipcMain.on('sticky-m1:calendar', event => {
    if (town && board && ownWindow(event) === board) onCalendar?.();
  });
  ipcMain.on('sticky-m1:view', (event, date) => {
    if (!board || ownWindow(event) !== board || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    if (storeNow()) { storeNow().view(date); broadcast(); return; }
    if (date > today) return;
    viewDate = date; broadcast();
  });
  ipcMain.handle('sticky-m1:month', (event, month) => {
    if (!town || !board || ownWindow(event) !== board) return null;
    return storeNow()?.monthSummary?.(String(month)) ?? null;
  });
  ipcMain.handle('sticky-m1:day-meta', (event, date, patch) => {
    if (!town || !board || ownWindow(event) !== board || date !== snapshot().viewDate) return null;
    if (patch && (typeof patch !== 'object' || !snapshot().editable || date !== snapshot().today)) return null;
    return storeNow()?.dayMeta?.(date, patch || null) ?? null;
  });
  ipcMain.handle('sticky-m1:review', async (event, date, run) => {
    if (!town || !board || ownWindow(event) !== board || date !== snapshot().viewDate) return null;
    const store = storeNow();
    if (run === true && !(await flush()).ok) return { status: 'unsynced' };
    if (store !== storeNow() || date !== snapshot().viewDate) return null;
    return store?.readReview(date, run === true);
  });
  ipcMain.handle('sticky-m1:memory', (event, action, data) => {
    if (!town || !board || ownWindow(event) !== board || !data || typeof data !== 'object') return null;
    return storeNow()?.memory(action, data);
  });
  ipcMain.handle('sticky-m1:memory-open', async (event, data) => {
    if (!town || !board || ownWindow(event) !== board || !/^\d{4}-\d{2}-\d{2}$/.test(data?.date)) return null;
    const store = storeNow();
    if (!store || !(await flush()).ok || store !== storeNow()) return null;
    await store.view(data.date);
    return store === storeNow() && ownWindow(event) === board ? snapshot() : null;
  });
  ipcMain.handle('sticky-m1:reuse-history', async (event, data) => {
    if (!town || !board || ownWindow(event) !== board || typeof data?.id !== 'string') return null;
    const cursor = data.floating === true ? screen.getCursorScreenPoint() : null;
    const store = storeNow();
    if (!store || !(await flush()).ok || store !== storeNow()) return { error: '还有未保存的内容，请先重试保存' };
    const result = await store.reuseHistory(data.id);
    if (store !== storeNow() || ownWindow(event) !== board) return null;
    if (cursor && result.ok && result.show && result.note) detach(result.note, { x: cursor.x - 24, y: cursor.y - 12 });
    return result;
  });
  ipcMain.on('sticky-m1:composition', (event, data) => {
    const win = ownWindow(event);
    if (!win || !data) return;
    if (data.active) {
      if (!itemForWindow(win, data.id)) return;
      composing.add(data.id);
    } else if (!composing.delete(data.id)) return;
    storeNow()?.holdDay?.(data.id, !!data.active);
    checkDay();
  });
  // 登录或断线恢复后重新校验会话；失败仍保留本机稿与现场。
  ipcMain.on('sticky-m1:retry', (event) => {
    if (!ownWindow(event) || !storeNow()) return;
    void storeNow().start().then(() => broadcast());
  });
  // 只读诊断：确认主进程会话是否已带登录态，不返回凭据内容。
  ipcMain.handle('sticky-m1:diag', (event) => ownWindow(event) ? { storage: storeNow() ? 'notes' : 'm1', state: snapshot().error || '', today: snapshot().today } : null);
  // 图片上传与读取只走正式存储；样例模式明确不支持。
  ipcMain.handle('sticky-m1:upload-image', (event, data) => {
    const win = ownWindow(event);
    const store = storeNow();
    if (!win || !store || !data) return { ok: false, error: '当前窗口无法保存图片' };
    const item = data.noteId != null ? itemForWindow(win, data.noteId) : null;
    if (data.noteId != null ? item?.kind !== 'note' : win !== board || !snapshot().editable) {
      return { ok: false, error: '图片需要放在今天的可编辑便利贴或画板' };
    }
    return store.uploadImage({ ...data, workDate: item?.day ?? snapshot().today });
  });
  ipcMain.handle('sticky-m1:read-image', (event, id) => {
    if (!ownWindow(event) || !storeNow()) return '';
    return storeNow().assetUrl(String(id || ''));
  });
  ipcMain.handle('sticky-m1:release-photo', async (event, data) => {
    const win = ownWindow(event);
    const store = storeNow();
    const item = win && data && itemForWindow(win, data.noteId);
    if (!store || item?.kind !== 'note' || item.formatVersion !== 2) return { ok: false };
    let image;
    try { image = JSON.parse(item.body).images.find(row => row.assetId === data.assetId); }
    catch { return { ok: false }; }
    if (!image) return { ok: false };
    if (data.remove === true) {
      if (win === board) return { ok: false };
      return store.releasePhoto(item.id, image, null);
    }
    const point = boardPoint(screen.getCursorScreenPoint());
    if (!point) return { ok: false, confirm: win !== board };
    if (snapshot().items.some(row => point.x >= row.x && point.x < row.x + row.width && point.y >= row.y && point.y < row.y + row.height)) {
      return { ok: false, error: '请把相纸放在画板空白处' };
    }
    return store.releasePhoto(item.id, image, point);
  });

  return { show, stop, shutdown, beginPetDrag, finishDrag, persist, checkDay, isVisible: () => !!board?.isVisible(), getBoard: () => board, flush };
}

module.exports = { createStickyPrototype, cleanItem, fitPosition, COLORS, TAPE_COLORS, imageSource, dayKey, FLOAT_PAD };
