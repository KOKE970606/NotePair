// 小镇窗口、桌面贴窗口与拖拽。内容与摆放都走正式记录（backend）；这里负责窗口、手势和回收。
const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs/promises');
const { readFeel } = require('./fx-layer.cjs');
const { createPhotoWall } = require('./photo-window.cjs');
const { cleanLetters, hasUnread } = require('./letter-reads.cjs');
const { sketchOutline, frameOnPaper } = require('./sketch-assist.cjs');

// 纸色、胶带色、饮品色：见 note-kinds.cjs。
const { COLORS, TAPE_COLORS, WATER_COLOR, DRINK_COLORS, SKETCH_COLOR } = require('./note-kinds.cjs');

// 画板胶带画成固定大小的一条，只属于小镇窗口，不能拖到桌面。
const TAPE_SIZE = { width: 240, height: 46 };
const isTape = item => !!item && TAPE_COLORS.includes(item.color);
// 饮品纸上只画杯子，可以拖到桌面。
const isDrink = item => !!item && DRINK_COLORS.includes(item.color);
const isSketch = item => !!item && item.color === SKETCH_COLOR;
const DRINK_SIZE = { width: 380, height: 96 };
/** 摆放时占的大小：胶带、饮品按画出来的那一条算，不按记录里的默认纸张大小。 */
const footprint = item => (isTape(item) ? TAPE_SIZE : isDrink(item) ? DRINK_SIZE : item);
// 桌面贴窗口四周留给影子的边；纸在屏幕上的位置 = 窗口位置 + 这个边。
const FLOAT_PAD = 12;
const numeric = (n, fallback, min, max) => Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;

function fitPosition(point, size, area) {
  return {
    x: Math.round(Math.max(area.x, Math.min(point.x, area.x + area.width - size.width))),
    y: Math.round(Math.max(area.y, Math.min(point.y, area.y + area.height - size.height))),
  };
}

// 宽度含画板左右各 64 的留白（--town-side），默认可摆放 1072。
const BOARD_DEFAULT = { width: 1200, height: 760 };

function boardSize(size, area) {
  const minWidth = Math.min(748, area.width);
  const minHeight = Math.min(460, area.height);
  return {
    width: Math.max(minWidth, Math.min(area.width, size.width)),
    height: Math.max(minHeight, Math.min(area.height, size.height)),
    minWidth, minHeight,
  };
}

function fitBoardBounds(saved, screen) {
  const primary = screen.getPrimaryDisplay().workArea;
  const hasValid = saved
    && Number.isFinite(saved.x) && Number.isFinite(saved.y)
    && Number.isFinite(saved.width) && Number.isFinite(saved.height)
    && saved.width >= 200 && saved.height >= 200;
  if (!hasValid) return boardSize(BOARD_DEFAULT, primary);
  const rect = {
    x: Math.round(saved.x),
    y: Math.round(saved.y),
    width: Math.round(saved.width),
    height: Math.round(saved.height),
  };
  const displays = typeof screen.getAllDisplays === 'function' ? screen.getAllDisplays() : [];
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  let hit = displays.find((d) => {
    const a = d && d.workArea;
    return a && cx >= a.x && cx <= a.x + a.width && cy >= a.y && cy <= a.y + a.height;
  });
  if (!hit) {
    hit = displays.find((d) => {
      const a = d && d.workArea;
      return a && rect.x < a.x + a.width && rect.x + rect.width > a.x && rect.y < a.y + a.height && rect.y + rect.height > a.y;
    });
  }
  const area = hit?.workArea || screen.getDisplayMatching?.(rect)?.workArea || primary;
  // 仅把旧版默认尺寸换成宽版，尽量在原屏幕上保持窗口中心。之后手动调回旧尺寸也照常记住。
  const upgrade = saved.layoutVersion == null && rect.width === 848 && rect.height === 920;
  const size = boardSize(upgrade ? BOARD_DEFAULT : rect, area);
  const origin = upgrade ? { x: cx - size.width / 2, y: cy - size.height / 2 } : rect;
  return { ...fitPosition(origin, size, area), ...size };
}

/**
 * 「洗一张出来」存下的原图叫什么：用当初放进来时的名字；粘贴进来的没有名字（浏览器给的是 image.png），
 * 就叫「手账熊-那天日期」。扩展名跟着图的真实格式；去掉 Windows 文件名里不许有的字。
 */
function originalFileName(name, day, mime) {
  const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' }[mime] || 'png';
  const clean = String(name || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').trim();
  const stem = clean && clean.toLowerCase() !== 'image.png' ? clean.replace(/\.[^.]*$/, '').trim() : '';
  return `${stem || `手账熊-${day || '相纸'}`}.${ext}`;
}

function createTown({ BrowserWindow, ipcMain, screen, onExit, backend, fx, solo = false, hasModel = () => false, pet = null, letterReads = null, clipboard = null, dialog = null, downloads = '', writeFile = fs.writeFile, readBounds = null, saveBounds = null }) {
  // pet：{ bounds(): 桌宠屏幕矩形 | null, react(kind, value) }，用于飞回小熊与小熊的形变反馈。
  // backend：正式记录（sticky-notes-adapter）。fx：跨窗口的纸张动画层。
  const store = backend;
  const photoWall = createPhotoWall({ BrowserWindow, ipcMain, screen, store, dialog, options, attachGuards, watchFront, dragWindow, saveOriginal });
  let board = null;
  let boardViewport = null;
  // 知识库窗口（0.3 主线）：从抽屉里拖出知识库图标打开；普通窗口，不置顶，能和小镇、桌面贴同时开着；小熊头收回。
  let kbWin = null;
  const floats = new Map();
  let drag = null;
  // 有动画层时，桌宠拉贴先由假纸跟手，真实浮窗在落稳后接手。
  let pull = null;
  const composing = new Set();
  const readyRenderers = new WeakSet();
  const flushRequests = new Map();
  let handoffError = '';
  // 正式后端自己会推状态；接到窗口的同一套广播上，页面才看得到建贴与保存结果。
  let subscribedStore = null;
  let unsubscribe = null;
  let boundsTimer = null;

  function clearBoundsTimer() {
    if (boundsTimer) { clearTimeout(boundsTimer); boundsTimer = null; }
  }
  function persistBoardBounds() {
    clearBoundsTimer();
    if (!saveBounds || !board || board.isDestroyed()) return;
    if (board.isMinimized?.()) return;
    const b = typeof board.getNormalBounds === 'function' ? board.getNormalBounds() : board.getBounds();
    if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y) || b.width < 200 || b.height < 200) return;
    saveBounds({ x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) });
  }
  function scheduleSaveBounds() {
    if (!saveBounds) return;
    clearBoundsTimer();
    boundsTimer = setTimeout(() => {
      boundsTimer = null;
      persistBoardBounds();
    }, 250);
    boundsTimer.unref?.();
  }

  function subscribeTo(target) {
    if (subscribedStore === target) return;
    unsubscribe?.();
    subscribedStore = target;
    let previousDay = target?.snapshot().today;
    unsubscribe = target?.subscribe(state => {
      photoWall.sync(state);
      if (state.today !== previousDay) {
        previousDay = state.today;
        for (const win of [...floats.values()]) if (!win.isDestroyed()) win.destroy();
      }
      broadcast();
    });
  }

  function snapshot(win) {
    const formal = store.snapshot();
    if (win && win !== board && store.floating) {
      const id = [...floats].find(([, candidate]) => candidate === win)?.[0];
      const item = id && store.floating(id);
      return { ...formal, items: item ? [item] : [], viewDate: formal.today, detached: [...floats.keys()], editable: formal.accountEditable, error: formal.error || handoffError };
    }
    return { ...formal, solo, aiReady: solo && hasModel(), error: formal.error || handoffError, detached: [...floats.keys()] };
  }
  function broadcast() {
    for (const win of [board, ...floats.values()]) {
      if (win && !win.isDestroyed()) win.webContents.send('town:state', snapshot(win));
    }
    // 退出登录了：知识库窗口跟着收起，不留别人的东西。
    if (kbWin && !kbWin.isDestroyed() && !snapshot().accountEditable) kbWin.close();
  }
  function itemOf(id) {
    return snapshot().items.find(row => row.id === id) || store.floating?.(id) || null;
  }
  function ownWindow(event) {
    if (event.senderFrame !== event.sender.mainFrame) return null;
    return [board, ...floats.values()].find(win => win && !win.isDestroyed() && event.sender === win.webContents) || null;
  }
  function rendererReadyToClose(win, editingId) {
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
      win.webContents.send('town:flush-request', token, editingId);
    });
  }
  async function flush(windows = [board, ...floats.values()]) {
    // 完整保存不带贴纸编号，避免把 map 的窗口序号当作单贴编辑检查。
    const ready = await Promise.all(windows.map(win => rendererReadyToClose(win)));
    const previousError = handoffError;
    handoffError = ready.every(Boolean) ? '' : '编辑还没结束，请完成输入后再试';
    if (previousError !== handoffError) broadcast();
    if (handoffError) return { ok: false };
    return store.flush();
  }
  function itemForWindow(win, id) {
    const state = snapshot(win);
    const item = state.items.find(row => row.id === id);
    if (!item || !state.editable) return null;
    return win === board ? (!floats.has(id) ? item : null) : (floats.get(id) === win ? item : null);
  }
  function attachGuards(win) {
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', event => event.preventDefault());
  }
  function options() {
    return {
      frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false,
      autoHideMenuBar: true, show: false,
      webPreferences: { preload: path.join(__dirname, 'town-preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
    };
  }
  // 小镇窗口进出（页面那边在 town-motion.js）：打开时从小熊这里长出来，收起时缩回小熊。
  // 窗口先全透明地摆上屏幕，等小熊转身「往身后掏」的那一下再长出来：藏着的这一会儿正好把画面画好，不卡。
  let closing = null; // 正在缩回小熊：{ timer, done }
  function motionOrigin() {
    const bear = pet?.bounds?.();
    if (!bear || !board || board.isDestroyed()) return null;
    const b = board.getContentBounds();
    return { x: Math.round(bear.x + bear.width / 2 - b.x), y: Math.round(bear.y + bear.height * 0.55 - b.y) };
  }
  function playOpen() {
    if (!board || board.isDestroyed()) return;
    const origin = motionOrigin();
    board.webContents.send('town:motion', { kind: 'open', origin, delay: origin ? readFeel().window.openDelayMs : 0 });
    if (origin) pet?.react?.('board', 'open');
  }
  function cancelClosing() {
    if (!closing) return false;
    clearTimeout(closing.timer);
    closing.done();
    closing = null;
    return true;
  }
  function show(visible = true) {
    if (visible) subscribeTo(store);
    if (!board || board.isDestroyed()) {
      if (!visible) return;
      const initBounds = fitBoardBounds(typeof readBounds === 'function' ? readBounds() : null, screen);
      board = new BrowserWindow({ ...options(), ...initBounds, title: '手账熊' });
      attachGuards(board);
      watchFront(board);
      board.on('move', scheduleSaveBounds);
      board.on('resize', scheduleSaveBounds);
      board.on('moved', persistBoardBounds);
      board.on('resized', persistBoardBounds);
      board.loadFile(path.join(__dirname, 'town.html'), { query: { town: '1' } });
      board.once('ready-to-show', () => { if (board && !board.isDestroyed()) { board.show(); playOpen(); } });
      board.on('close', event => {
        event.preventDefault();
        show(false);
      });
      board.on('closed', () => { clearBoundsTimer(); board = null; boardViewport = null; closing = null; });
      board.webContents.on('did-finish-load', () => { void refreshFormal(); });
    } else if (visible) {
      const away = cancelClosing() || !board.isVisible();
      board.show(); board.focus();
      if (away) playOpen();
      void refreshFormal();
    } else {
      if (closing || !board.isVisible()) return Promise.resolve({ ok: true });
      persistBoardBounds();
      const win = board;
      return flush([win]).then((result) => {
        if (win.isDestroyed()) return result;
        if (!result.ok) { win.show(); broadcast(); return result; }
        finishDrag();
        const origin = motionOrigin();
        const { closeMs } = readFeel().window;
        win.webContents.send('town:motion', { kind: 'close', origin });
        return new Promise(resolve => {
          const timer = setTimeout(() => {
            closing = null;
            if (!win.isDestroyed()) win.hide();
            if (origin) pet?.react?.('board', 'close');
            resolve(result);
          }, closeMs + 30);
          closing = { timer, done: () => resolve(result) };
        });
      });
    }
  }
  async function refreshFormal() {
    await store.start();
    broadcast();
  }
  function add(data = {}) {
    const current = store.snapshot();
    const sketch = isSketch(data);
    const width = numeric(data.width, sketch ? 640 : 300, sketch ? 460 : 220, sketch ? 1080 : 760);
    const height = numeric(data.height, sketch ? 420 : 270, sketch ? 280 : 180, 940);
    const x = numeric(data.x, 40, 0, 20_000);
    let y = numeric(data.y, 40, 0, 20_000);
    // 从文具角、抽屉拖出来的（带着松手的落点）落在哪就在哪，可以和别的贴叠在一起；胶带也一样。
    // 只有没有落点的（从桌宠小熊身上拉到桌面的那张）才在小镇里排到这一列最下面，免得盖住别的贴。
    const placed = Number.isFinite(data.x) && Number.isFinite(data.y);
    if (data.toToday === true) return store.add({ width, height, color: data.color, body: data.body, toToday: true });
    if (placed || isTape(data)) return store.add({ ...data, x, y, width, height });
    const inColumn = current.items
      .filter(item => item.day === current.today && item.x < x + width + 20 && item.x + footprint(item).width + 20 > x)
      .sort((a, b) => a.y - b.y);
    for (const item of inColumn) {
      if (item.y < y + height + 20 && item.y + footprint(item).height + 20 > y) y = item.y + footprint(item).height + 20;
    }
    return store.add({ ...data, x, y, width, height });
  }
  function detach(item, point, held = null) {
    const id = item.id;
    if (floats.has(id)) return floats.get(id);
    const current = itemOf(id) || item;
    const area = screen.getDisplayNearestPoint(point).workArea;
    const size = { width: Math.min(Math.round(current.width), area.width), height: Math.min(Math.round(current.height), area.height) };
    const at = fitPosition(point, size, area);
    const win = new BrowserWindow({ ...options(), width: size.width + FLOAT_PAD * 2, height: size.height + FLOAT_PAD * 2, x: at.x - FLOAT_PAD, y: at.y - FLOAT_PAD, resizable: false, maximizable: false, minimizable: false, skipTaskbar: true, alwaysOnTop: true, title: isSketch(current) ? '手账熊 · 草图纸' : '手账熊 · 桌面便利贴' });
    floats.set(id, win);
    attachGuards(win);
    win.loadFile(path.join(__dirname, 'town.html'), { query: { note: id } });
    win.once('ready-to-show', () => {
      if (win.isDestroyed()) return;
      if (held && pull === held) { held.ready = true; handoff(held); return; }
      if (!drag) { win.show(); win.focus(); win.webContents.send('town:focus', id); }
      else win.showInactive();
    });
    // Alt+F4 也只回收，不提供整贴删除。
    win.on('close', event => { event.preventDefault(); recycle(id); });
    win.on('closed', () => { floats.delete(id); broadcast(); });
    broadcast();
    return win;
  }
  /**
   * 小镇、知识库在前面时，桌面贴和饮品一排让一让（用户 11-26：被桌面贴挡住的小镇点了也上不来，只能先挪开贴）。
   * 两扇窗口有一扇拿着焦点：桌面贴都不再置顶，点到的窗口就能盖在它们上面；焦点一离开（点了贴、别的程序、桌面），
   * 桌面贴回到置顶。不挪、不折、不藏，只换上下。失焦后等一拍再看，免得从小镇点到知识库时贴闪一下。
   */
  function frontFocused() {
    return [board, kbWin, photoWall.window()].some(w => w && !w.isDestroyed() && w.isVisible() && w.isFocused?.());
  }
  function layerFloats() {
    const front = frontFocused();
    for (const win of floats.values()) if (!win.isDestroyed()) win.setAlwaysOnTop?.(!front);
  }
  function watchFront(win) {
    win.on('focus', layerFloats);
    for (const name of ['blur', 'hide', 'closed']) win.on(name, () => setTimeout(layerFloats, 0));
  }
  /** 桌面贴里那张纸的屏幕矩形（去掉窗口四周的影子边）。 */
  function paperRect(win) {
    const b = win.getBounds();
    return { x: b.x + FLOAT_PAD, y: b.y + FLOAT_PAD, width: b.width - FLOAT_PAD * 2, height: b.height - FLOAT_PAD * 2 };
  }
  /** 这张贴在小镇画板里原位的屏幕中心；小镇没开或原位不在视野里时为 null。 */
  function boardSpot(id) {
    const item = itemOf(id);
    if (!item || !boardViewport || !board || board.isDestroyed() || !board.isVisible()) return null;
    const bounds = board.getContentBounds();
    const v = boardViewport;
    const x = item.x - v.scrollLeft + item.width / 2, y = item.y - v.scrollTop + item.height / 2;
    if (x < 0 || y < 0 || x > v.width || y > v.height) return null;
    return { x: bounds.x + v.x + x, y: bounds.y + v.y + y };
  }
  /**
   * 关掉一张桌面贴。fly 为 'pet' 时纸飞回小熊，小熊被压一下；
   * 为 'board' 时纸落回小镇画板里的原位（从小镇这边拉回）。没有动画层时直接关。
   */
  function closeFloat(win, id, fly) {
    const home = fly && fx ? pet?.bounds?.() : null;
    const spot = fly === 'board' && fx ? boardSpot(id) : null;
    if ((!home && !spot) || win.isDestroyed() || !win.isVisible()) { if (!win.isDestroyed()) win.destroy(); return; }
    if (win.flyingHome) return;
    win.flyingHome = true;
    const rect = paperRect(win);
    const color = itemOf(id)?.color;
    const to = spot || { x: home.x + home.width * 0.5, y: home.y + home.height * 0.56 };
    // 落回原位时，画板上那张先藏着，纸落稳了再露出来，免得同一张贴出现两次。
    if (spot) board.webContents.send('town:landing', id, true);
    void win.webContents.capturePage({ x: FLOAT_PAD, y: FLOAT_PAD, width: rect.width, height: rect.height }).then(image => image.toDataURL(), () => '').then(image => {
      const flight = fx.fly({ rect, to, color, image, land: !!spot });
      void flight.shown.then(() => { if (!win.isDestroyed()) win.destroy(); });
      void flight.arrived.then(() => {
        if (spot) { if (board && !board.isDestroyed()) board.webContents.send('town:landing', id, false); }
        else pet?.react?.('gulp');
      });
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
    // 先确认本机稿可靠；失败时浮窗保持打开，不销毁唯一编辑现场。
    return flush([win]).then(async (result) => {
      if (!win.isDestroyed()) {
        if (result.ok && placement && snapshot().editable) {
          const saved = store.patch(id, placement);
          if (saved.ok) result = await store.flush();
        }
        if (!win.isDestroyed()) {
          if (result.ok) closeFloat(win, id, fly === true ? 'pet' : fly);
          else { win.show(); broadcast(); }
        }
      }
      return result;
    });
  }
  function boardPoint(cursor) {
    if (!boardViewport || !board || board.isDestroyed() || !board.isVisible() || !snapshot().editable) return null;
    const bounds = board.getContentBounds();
    const v = boardViewport;
    // v.x、v.width 是画板本身（不含两边空白）；落在空白里的算落在画板最边上。
    const side = Number.isFinite(v.side) ? v.side : 0;
    const raw = cursor.x - bounds.x - v.x;
    const y = cursor.y - bounds.y - v.y;
    if (raw < -side || y < 0 || raw >= v.width + side || y >= v.height) return null;
    const x = Math.max(0, Math.min(Math.max(0, v.width - 1), raw));
    return { x: x + v.scrollLeft, y: y + v.scrollTop };
  }
  /**
   * 桌面贴四周透明边的「点击穿过去」开关，拖动、缩放时一律关掉。
   * 拖动途中这个开关可能卡在打开：之后所有点击都落到贴后面的窗口，缩放角和右键菜单都没反应，只剩打字还能用。
   */
  function solid(win) {
    if (!win || win.isDestroyed()) return;
    if (typeof win.setIgnoreMouseEvents === 'function') win.setIgnoreMouseEvents(false);
    win.webContents.send('town:pass-reset');
  }
  function finishDrag(dropped = false) {
    if (pull && !pull.rect) releasePull(pull);
    if (!drag) return;
    const current = drag;
    drag = null;
    clearInterval(current.timer);
    clearTimeout(current.timeout);
    if (current.overPet) pet?.react?.('expect', false);
    const win = floats.get(current.id);
    solid(win);
    if (win && !win.isDestroyed()) {
      // 把桌面贴拖到小熊身上松手：收回小熊。
      if (dropped && overPet(screen.getCursorScreenPoint())) {
        store.holdDay?.('sticky-drag', false);
        void recycle(current.id, undefined, { fly: true });
        return;
      }
      const point = dropped ? boardPoint(screen.getCursorScreenPoint()) : null;
      if (point) {
        store.holdDay?.('sticky-drag', false);
        // 右沿也收在画板里：小镇右边的留白和左边一样空着。
        const width = itemOf(current.id)?.width ?? 0;
        const right = Math.max(0, (boardViewport?.width ?? Infinity) - width);
        void recycle(current.id, { x: Math.max(0, Math.min(right, point.x - current.offset.x)), y: Math.max(8, point.y - current.offset.y) });
        return;
      }
      const area = screen.getDisplayMatching(win.getBounds()).workArea;
      const paper = paperRect(win);
      const pos = fitPosition(paper, paper, area);
      win.setPosition(pos.x - FLOAT_PAD, pos.y - FLOAT_PAD);
      win.show(); win.focus();
      win.webContents.send('town:focus', current.id);
    }
    store.holdDay?.('sticky-drag', false);
    broadcast();
  }
  function startDrag(id, source, offset = { x: 20, y: 14 }) {
    finishDrag();
    const item = itemOf(id);
    if (!item || item.kind !== 'note') return;
    store.holdDay?.('sticky-drag', true);
    solid(floats.get(id));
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
          detach(item, { x: cursor.x - offset.x, y: cursor.y - offset.y });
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
    store.holdDay?.('sticky-drag', false);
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
    state.win.webContents.send('town:focus', state.item.id);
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
    store.holdDay?.('sticky-drag', true);
    state.handoffMs = fx.pullStart({ from: start, color: paper, size: PULL_SIZE, grab: PULL_GRAB })?.handoffMs ?? 70;
    // 松手事件丢失时不让假纸永远跟着光标。
    state.timeout = setTimeout(() => { if (pull === state && !state.rect) releasePull(state); }, 60_000);
    void (async () => {
      subscribeTo(store);
      // 小镇可能还没打开，也可能正看历史。拉桌面贴只需当前账号能写，始终记在今天。
      if (!store.snapshot().accountEditable) await store.start();
      if (pull !== state) return;
      const current = store.snapshot();
      if (!current.accountEditable) { failPull(state); return; }
      const item = await add({ color: paper, ...PULL_SIZE, toToday: current.viewDate !== current.today });
      if (pull !== state) return;
      if (!item) { failPull(state); return; }
      state.item = item;
      const at = state.rect || { x: cursor.x - PULL_GRAB.x, y: cursor.y - PULL_GRAB.y };
      state.win = detach(item, at, state);
    })().catch(error => { console.error('便利贴未能创建', error.message); failPull(state); });
  }
  function beginPetDrag(hint) {
    if (!pull) beginPull(hint);
  }
  function stop() {
    photoWall.close();
    if (kbWin && !kbWin.isDestroyed()) kbWin.destroy();
    if (pull) failPull(pull);
    subscribeTo(null);
    finishDrag();
    for (const win of floats.values()) if (!win.isDestroyed()) win.destroy();
    for (const id of composing) store.holdDay?.(id, false);
    composing.clear();
    if (board && !board.isDestroyed()) board.hide();
  }
  function shutdown() {
    persistBoardBounds();
    stop();
    if (board && !board.isDestroyed()) board.destroy();
  }
  /** 打开知识库窗口：已经开着就拿到前面来；新开的落在知识库图标松手的地方附近，整个留在屏幕里。 */
  function openKb(at) {
    if (kbWin && !kbWin.isDestroyed()) { kbWin.show(); kbWin.focus(); return; }
    const point = at ?? screen.getCursorScreenPoint();
    const area = screen.getDisplayNearestPoint(point).workArea;
    const width = Math.min(820, area.width);
    const height = Math.min(600, area.height);
    const x = Math.round(Math.max(area.x, Math.min(area.x + area.width - width, point.x - 80)));
    const y = Math.round(Math.max(area.y, Math.min(area.y + area.height - height, point.y - 40)));
    const base = options();
    kbWin = new BrowserWindow({
      ...base, width, height, x, y, minWidth: Math.min(560, area.width), minHeight: Math.min(380, area.height), title: '手账熊 · 知识库',
      webPreferences: { ...base.webPreferences, preload: path.join(__dirname, 'kb-preload.cjs') },
    });
    attachGuards(kbWin);
    watchFront(kbWin);
    kbWin.loadFile(path.join(__dirname, 'kb.html'));
    kbWin.once('ready-to-show', () => { if (kbWin && !kbWin.isDestroyed()) { kbWin.show(); kbWin.focus(); } });
    kbWin.on('closed', () => { kbWin = null; });
  }
  const fromKb = event => !!kbWin && !kbWin.isDestroyed() && event.sender === kbWin.webContents && event.senderFrame === event.sender.mainFrame;
  function openPhotos(at) {
    if (store.photoOwner?.()) photoWall.open(at);
    else if (board && !board.isDestroyed()) board.webContents.send('town:notice', '连上主机并登录后，再拉出照片墙。');
  }
  // 抽屉拖出窗口时，把页面位置换成屏幕位置。
  for (const [channel, open] of [['town:open-kb', openKb], ['town:open-photos', openPhotos]]) {
    ipcMain.on(channel, (event, at) => {
      if (!board || ownWindow(event) !== board || !snapshot().accountEditable) return;
      const b = board.getContentBounds();
      const ok = at && Number.isFinite(at.x) && Number.isFinite(at.y);
      open(ok ? { x: b.x + at.x, y: b.y + at.y } : null);
    });
  }
  // 知识库窗口只认这几条：问主机（/api/notes/kb/ 一组）、回原文、复制汇总、顶栏拖动与双击、收回。
  ipcMain.on('kb:drag', (event, x, y) => {
    if (fromKb(event) && !kbWin.flyingHome) dragWindow(kbWin, x, y);
  });
  function dragWindow(win, x, y) {
    if (!Number.isFinite(x) || x < 0 || x > 1
        || !Number.isFinite(y) || y < 0 || y > 80) return;
    // 用实际鼠标位置跨屏，横向按抓点比例保持最大化还原后仍抓在原处。
    const cursor = screen.getCursorScreenPoint();
    const area = screen.getDisplayNearestPoint(cursor).workArea;
    if (win.isMaximized()) win.unmaximize();
    const { width } = win.getBounds();
    const top = Math.max(area.y - 10, Math.min(cursor.y - y, area.y + area.height - 60));
    win.setPosition(Math.round(cursor.x - width * x), Math.round(top));
  }
  ipcMain.on('kb:toggle-maximize', event => {
    if (!fromKb(event) || kbWin.flyingHome) return;
    if (kbWin.isMaximized()) kbWin.unmaximize();
    else kbWin.maximize();
  });
  ipcMain.handle('kb:call', async (event, req) => {
    if (!fromKb(event) || !req || typeof req.path !== 'string' || typeof req.method !== 'string') return { status: 400, data: {} };
    return await store.kb?.(req.method, req.path, req.body) ?? { status: 0, data: {} };
  });
  ipcMain.on('kb:original', (event, data) => {
    if (!fromKb(event) || !data || !/^\d{4}-\d{2}-\d{2}$/.test(String(data.date))) return;
    const target = { date: String(data.date), noteId: typeof data.noteId === 'string' && /^[\w-]{1,80}$/.test(data.noteId) ? data.noteId : null };
    show(true);
    const send = () => { if (board && !board.isDestroyed()) { board.show(); board.focus(); board.webContents.send('town:kb-original', target); } };
    if (board?.webContents.isLoading?.()) board.webContents.once('did-finish-load', send);
    else send();
  });
  ipcMain.on('kb:copy', (event, text) => { if (fromKb(event) && typeof text === 'string') clipboard?.writeText(text.slice(0, 20_000)); });
  ipcMain.on('kb:close', event => { if (fromKb(event)) closeKb(); });
  /**
   * 小熊头收回知识库（用户 12-01：原来一下就没了，没意思）：整张拍成一张纸飞回去，和桌面贴收回同一套动画。
   * 小镇开着：飞回知识库图标或收起的小抽屉，落点弹一下。
   * 小镇收着：飞回小熊，小熊被压一下。没有动画层、窗口没露出来时直接关。
   */
  function closeKb() {
    const win = kbWin;
    if (!win || win.isDestroyed() || win.flyingHome) return;
    const target = kbHome();
    if (!fx?.fly || !target || !win.isVisible() || win.isMinimized?.()) { win.close(); return; }
    win.flyingHome = true;
    const rect = win.getContentBounds();
    void win.webContents.capturePage().then(image => image.toDataURL(), () => '').then(image => {
      const flight = fx.fly({ rect, to: target.to, color: '#fffdf8', image });
      void flight.shown.then(() => { if (!win.isDestroyed()) win.close(); });
      void flight.arrived.then(() => {
        if (!target.board) pet?.react?.('gulp');
        else if (board && !board.isDestroyed()) board.webContents.send('town:kb-home');
      });
    });
  }
  /** 知识库飞回哪里：小镇露着就回小镇（知识库图标的位置，没报上来就回画板上沿中间），否则回小熊。 */
  function kbHome() {
    if (board && !board.isDestroyed() && board.isVisible() && !board.isMinimized?.()) {
      const b = board.getContentBounds();
      const home = boardViewport?.kbHome;
      return { board: true, to: home ? { x: b.x + home.x, y: b.y + home.y } : { x: b.x + b.width / 2, y: b.y + 80 } };
    }
    const bear = pet?.bounds?.();
    return bear ? { board: false, to: { x: bear.x + bear.width * 0.5, y: bear.y + bear.height * 0.56 } } : null;
  }

  ipcMain.handle('town:get', event => {
    const win = ownWindow(event);
    if (!win) return null;
    readyRenderers.add(win);
    return snapshot(win);
  });
  ipcMain.on('town:flush-ready', (event, token, ready) => {
    const request = flushRequests.get(token);
    if (request && ownWindow(event) === request.win) request.finish(ready === true);
  });
  ipcMain.handle('town:add', (event, data) => {
    if (!board || ownWindow(event) !== board) return null;
    return add(data || {});
  });
  // 每个窗口只认自己最后一次预览。确认前不建贴，不让模型决定写入对象、纸色或摆放。
  const sketchDrafts = new WeakMap();
  const expiredSketch = { error: '原图或日期变了，请重新打开草图再试' };
  function sketchSource(win, id) {
    const current = snapshot(win);
    if (!current.accountEditable || (win === board && floats.has(id)) || composing.has(id)) return null;
    const item = current.items.find(row => row.id === id && row.kind === 'note' && isSketch(row));
    if (!item || ['conflict', 'unsaved'].includes(item.status)) return null;
    return { item, today: current.today, owner: current.accountName };
  }
  function draftValid(event, win, draft) {
    if (ownWindow(event) !== win || sketchDrafts.get(win) !== draft) return false;
    const now = sketchSource(win, draft.id);
    return now && now.today === draft.today && now.owner === draft.owner && now.item.body === draft.body;
  }
  ipcMain.handle('town:sketch-assist', async (event, data) => {
    const win = ownWindow(event);
    if (!data || Object.keys(data).some(key => !['id', 'body', 'prompt'].includes(key))
      || typeof data.prompt !== 'string' || data.prompt.length > 800) return { error: '请检查接笔请求的内容' };
    const source = win && sketchSource(win, data.id);
    if (!source || source.item.body !== data.body) return expiredSketch;
    const { item, today, owner } = source;
    const draft = { id: item.id, body: item.body, owner, today };
    sketchDrafts.set(win, draft);
    try {
      const paper = JSON.parse(item.body);
      const result = await store.sketchAssist({ mode: 'frame', prompt: data.prompt, sketch: sketchOutline(paper) });
      if (!result?.ok) return { error: result?.error || '没能整理出来，请稍后再试' };
      if (!draftValid(event, win, draft)) return expiredSketch;
      const room = boardViewport?.width || fitBoardBounds(readBounds?.(), screen).width - 128;
      draft.frame = frameOnPaper(result.frame, room);
      if (!draft.frame) return { error: '这张图有点挤，试试让小熊少画几个框' };
      draft.inPlace = win === board && item.day === today && !paper.shapes.length && !paper.edges.length
        && !paper.strokes.length && draft.frame.width <= item.width && draft.frame.height <= item.height;
      draft.token = crypto.randomUUID();
      return { ok: true, token: draft.token, frame: draft.frame, inPlace: draft.inPlace };
    } catch { return { error: '没能读懂这张草图，请稍后再试' }; }
  });
  ipcMain.handle('town:sketch-place', async (event, data) => {
    const win = ownWindow(event);
    const draft = win && sketchDrafts.get(win);
    if (!draft?.token || draft.token !== data?.token || Object.keys(data).length !== 1 || !draftValid(event, win, draft)) return expiredSketch;
    sketchDrafts.delete(win);
    // 空纸交给原编辑器落笔，保留一次撤销。已有内容的草图和历史纸始终保留原件。
    if (draft.inPlace) return { ok: true, inPlace: true };
    try {
      const item = await add({ ...draft.frame, color: SKETCH_COLOR, toToday: true });
      if (item) return { ok: true, id: item.id, status: item.status };
    } catch { /* 保留预览，允许重试 */ }
    if (!sketchDrafts.has(win)) sketchDrafts.set(win, draft);
    return { error: '还没能放到今天，稍后再试' };
  });
  ipcMain.on('town:patch', (event, patch) => {
    const win = ownWindow(event);
    // 过去的日子只收当前画板上贴、饮品和相纸的坐标。类型取自画板，不信任窗口传来的类型。
    if (win && win === board && patch) {
      const state = snapshot(win);
      if (state.viewDate !== state.today) {
        const item = state.items.find(row => row.id === patch.id);
        if (!state.accountEditable || !item || !['note', 'photo'].includes(item.kind)) return;
        store.moveHistory?.(item.id, { x: patch.x, y: patch.y }, item.kind);
        return;
      }
    }
    const item = win && patch && itemForWindow(win, patch.id);
    if (!item) return;
    // 窗口归属、历史只读与浮窗权限在这里检查；桌面贴能改正文和颜色，大小走缩放角，不能删除。
    const allow = item.kind === 'photo'
      ? ['x', 'y', 'width', 'height', 'size', 'rot', 'frame', 'tapeLayout', 'tapeCount', 'labelDate', 'labelText']
      : win === board ? ['body', 'x', 'y', 'width', 'height', 'color'] : ['body', 'color'];
    const next = {};
    for (const key of allow) if (Object.hasOwn(patch, key)) next[key] = patch[key];
    // 颜色只认那几种纸色、胶带色、饮品色与草图纸色；不认识的值直接不改，不要被清洗成默认黄。
    if (Object.hasOwn(next, 'color') && !COLORS.includes(next.color) && !TAPE_COLORS.includes(next.color) && !DRINK_COLORS.includes(next.color) && next.color !== SKETCH_COLOR) delete next.color;
    if (!Object.keys(next).length) return;
    store.patch(item.id, next, win !== board);
  });
  // 整理卡里「想记住」那一条后面的淡星：点一下交给主机排队，寄进知识库。只给小镇窗口。
  ipcMain.handle('town:kb-memo', async (event, data) => {
    if (!board || ownWindow(event) !== board || !data || typeof data.text !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(String(data.date))) return { ok: false };
    return await store.kbMemo?.(String(data.date), data.text.slice(0, 500)) ?? { ok: false };
  });
  // 过去的日子补星：小镇在看哪天，那天的贴就能补星（字不能改，存储层会查）。桌面贴是今天的，走 patch。
  ipcMain.on('town:stars', (event, data) => {
    const win = ownWindow(event);
    if (win !== board || !data || typeof data.body !== 'string') return;
    const state = snapshot(win);
    const item = state.items.find(row => row.id === data.id && row.kind === 'note');
    if (!item || !state.accountEditable || (item.formatVersion === 1 && (DRINK_COLORS.includes(item.color) || isSketch(item)))) return;
    store.stars?.(item.id, data.body);
  });
  // 一键复制：页面把整张贴的纯文本交过来，主进程写进系统剪贴板。
  ipcMain.on('town:copy-text', (event, text) => {
    if (!ownWindow(event) || typeof text !== 'string' || text.length > 200_000) return;
    clipboard?.writeText(text);
  });
  ipcMain.on('town:remove', (event, id) => {
    if (!board || ownWindow(event) !== board || !itemForWindow(board, id)) return;
    store.remove(id); broadcast();
  });
  // 桌面贴四周留给影子的透明边不该挡住下面的窗口：光标在这圈上时让鼠标穿过去。
  ipcMain.on('town:pass-through', (event, value) => {
    const win = ownWindow(event);
    if (!win || win === board || typeof win.setIgnoreMouseEvents !== 'function') return;
    win.setIgnoreMouseEvents(value === true, { forward: true });
  });
  // 鼠标现在在哪（用户 11-25：折起的贴、饮品一排移出后还亮着）：透明窗口在鼠标快速移出时收不到「离开」，
  // 页面亮着的时候隔一会儿问一次，按窗口里的坐标回；不在这扇桌面贴窗口里也照样回，页面自己判断。只给桌面贴。
  ipcMain.handle('town:cursor', event => {
    const win = ownWindow(event);
    if (!win || win === board || typeof win.getContentBounds !== 'function') return null;
    const point = screen.getCursorScreenPoint();
    const box = win.getContentBounds();
    return { x: point.x - box.x, y: point.y - box.y };
  });
  ipcMain.on('town:recycle', (event, id) => {
    if (floats.has(id) && ownWindow(event) === floats.get(id)) recycle(id, undefined, { fly: true });
  });
  ipcMain.handle('town:feel', event => (ownWindow(event) || fromKb(event) ? readFeel() : null));
  /** 只认这张桌面贴自己的窗口发来的、关于它自己的请求。 */
  function ownFloat(event, id) {
    const win = typeof id === 'string' && floats.get(id);
    return win && !win.isDestroyed() && ownWindow(event) === win ? win : null;
  }
  /** 桌面贴换大小：窗口始终比纸大一圈影子边，并且整张纸留在当前屏幕的工作区里。 */
  function setPaperSize(win, size) {
    const paper = paperRect(win);
    const area = screen.getDisplayMatching(win.getBounds()).workArea;
    const width = Math.min(Math.round(size.width), area.width);
    const height = Math.min(Math.round(size.height), area.height);
    const at = fitPosition(paper, { width, height }, area);
    win.setBounds({ x: at.x - FLOAT_PAD, y: at.y - FLOAT_PAD, width: width + FLOAT_PAD * 2, height: height + FLOAT_PAD * 2 });
  }
  // 折起来只是这张桌面贴窗口当下的样子，不写进记录；展开回到记录里的大小。
  ipcMain.on('town:fold', (event, data) => {
    const win = ownFloat(event, data?.id);
    if (!win) return;
    const paper = paperRect(win);
    if (data.folded === true) {
      win.folded = true;
      const item = itemOf(data.id);
      if (isDrink(item)) {
        // 饮品一排：按内容开多大（不受原来那张纸的宽度限制，咖啡喝多了也放得下「喝」和小熊头）；
        // 豆子往上多冒出一层时，窗口往上挪同样多，纸本身不动。
        const lift = numeric(data.lift, 0, -400, 400);
        if (lift) { const b = win.getBounds(); win.setPosition(b.x, Math.round(b.y - lift)); }
        setPaperSize(win, { width: numeric(data.width, 220, 60, 1600), height: numeric(data.height, 34, 24, 600) });
        return;
      }
      if (isSketch(item)) {
        // 草图纸折起成小矩形缩略卡，明显区别于便利贴细长窄条。
        setPaperSize(win, { width: numeric(data.width, 232, 160, 420), height: numeric(data.height, 164, 110, 320) });
        return;
      }
      // 折成一条：宽不超过原来的纸，高只够一行；左上角不动。
      setPaperSize(win, { width: Math.min(paper.width, numeric(data.width, 220, 120, 400)), height: numeric(data.height, 34, 24, 80) });
    } else if (win.folded) {
      win.folded = false;
      const item = itemOf(data.id);
      const sketch = isSketch(item);
      setPaperSize(win, { width: item?.width ?? (sketch ? 640 : 300), height: item?.height ?? (sketch ? 420 : 270) });
    }
  });
  ipcMain.on('town:float-size', (event, data) => {
    const win = ownFloat(event, data?.id);
    if (!win || win.folded) return;
    const sketch = isSketch(itemOf(data.id));
    const size = { width: numeric(data.width, sketch ? 640 : 300, sketch ? 460 : 220, sketch ? 1080 : 760), height: numeric(data.height, sketch ? 420 : 270, sketch ? 280 : 180, 940) };
    setPaperSize(win, size);
    if (data.done === true) { solid(win); store.patch(data.id, size, true); }
  });
  // 从小镇这边把桌面贴拉回来：点占位上的小熊头，纸落回画板里的原位。
  ipcMain.on('town:recall', (event, id) => {
    if (board && ownWindow(event) === board && floats.has(id)) recycle(id, undefined, { fly: 'board' });
  });
  ipcMain.on('town:reveal', (event, id) => {
    if (!board || ownWindow(event) !== board) return;
    const win = floats.get(id);
    if (win && !win.isDestroyed()) { win.show(); win.focus(); }
  });
  ipcMain.on('town:drag-start', (event, data) => {
    const win = ownWindow(event);
    const item = win && data && itemForWindow(win, data.id);
    if (!item) return;
    startDrag(item.id, win, { x: numeric(data.x, 20, 0, isSketch(item) ? item.width : 760), y: numeric(data.y, 14, 0, 940) });
  });
  ipcMain.on('town:drag-end', (event, dropped) => { if (ownWindow(event)) finishDrag(dropped === true); });
  ipcMain.on('town:viewport', (event, v) => {
    if (board && ownWindow(event) === board && v &&
        ['x', 'y', 'width', 'height', 'scrollLeft', 'scrollTop'].every(key => Number.isFinite(v[key]))) {
      // kbHome：知识库图标（或收着的小抽屉）在小镇窗口里的中心，知识库收回时飞回这里；没有或不对就不要。
      const home = v.kbHome && Number.isFinite(v.kbHome.x) && Number.isFinite(v.kbHome.y) ? { x: v.kbHome.x, y: v.kbHome.y } : null;
      boardViewport = { ...v, kbHome: home };
    }
  });
  ipcMain.on('town:hide', event => { if (board && ownWindow(event) === board) show(false); });
  ipcMain.on('town:exit', event => { if (board && ownWindow(event) === board) onExit(); });
  ipcMain.on('town:view', async (event, date) => {
    if (!board || ownWindow(event) !== board || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    // 翻页会移除当前画板的编辑器，先收下尚在延迟保存的笔迹和正在改的字。
    const win = board;
    if (!(await flush([win])).ok || win !== board || win.isDestroyed()) return;
    await store.view(date);
    broadcast();
  });
  ipcMain.handle('town:month', (event, month) => {
    if (!board || ownWindow(event) !== board) return null;
    return store.monthSummary?.(String(month)) ?? null;
  });
  // 饮品统计纸：一年里每天每种饮品喝了几杯。
  ipcMain.handle('town:drinks', (event, year) => {
    if (!board || ownWindow(event) !== board || !/^\d{4}$/.test(String(year))) return null;
    return store.drinkYear?.(String(year)) ?? null;
  });
  // 统计纸「今年」藏起来的饮品：读（null）或整份换掉；只给小镇窗口。
  ipcMain.handle('town:hidden-drinks', async (event, next) => {
    if (!board || ownWindow(event) !== board) return [];
    if (next != null && !Array.isArray(next)) return [];
    return await store.hiddenDrinks?.(next == null ? null : next.slice(0, 8).map(String)) ?? [];
  });
  // 键鼠统计纸：一年里每天一共按了几下。
  ipcMain.handle('town:keys', (event, year) => {
    if (!board || ownWindow(event) !== board || !/^\d{4}$/.test(String(year))) return null;
    return store.keyYear?.(String(year)) ?? null;
  });
  ipcMain.handle('town:day-meta', (event, date, patch) => {
    if (!board || ownWindow(event) !== board || date !== snapshot().viewDate) return null;
    // 过去的日子也能补、能改天气心情（用户 11-25）：图章不是记录正文，每日整理不用它。只认正在看的那一天。
    if (patch && (typeof patch !== 'object' || !snapshot().accountEditable)) return null;
    return store.dayMeta?.(date, patch || null) ?? null;
  });
  ipcMain.handle('town:review', async (event, date, run) => {
    if (!board || ownWindow(event) !== board || date !== snapshot().viewDate) return null;
    if (run === true && !(await flush()).ok) return { status: 'unsynced' };
    if (date !== snapshot().viewDate) return null;
    return store.readReview(date, run === true);
  });
  // 来信：只给小镇窗口。主机读不到时返回 null，页面留着上次的那一摞。读过只记在本机。
  let lastLetters = [];
  ipcMain.handle('town:letters', async event => {
    if (!board || ownWindow(event) !== board) return null;
    const raw = await store.letters?.();
    if (!raw) return null;
    lastLetters = cleanLetters(raw);
    const read = letterReads?.list() ?? [];
    return { letters: lastLetters, read, unread: hasUnread(lastLetters, read) };
  });
  ipcMain.handle('town:letter-read', (event, key) => {
    if (!board || ownWindow(event) !== board || typeof key !== 'string') return null;
    const read = letterReads?.mark(key, lastLetters) ?? [];
    return { read, unread: hasUnread(lastLetters, read) };
  });
  // 小镇翻到原件那一天（先把手上的存掉）。给主线知识库的「原文」用；「⋯」里的「来源」已去掉。
  ipcMain.handle('town:open-original', async (event, data) => {
    if (!board || ownWindow(event) !== board || !/^\d{4}-\d{2}-\d{2}$/.test(data?.date)) return null;
    if (!(await flush()).ok) return null;
    await store.view(data.date);
    return ownWindow(event) === board ? snapshot() : null;
  });
  ipcMain.handle('town:reuse-history', async (event, data) => {
    if (!board || ownWindow(event) !== board || typeof data?.id !== 'string') return null;
    const cursor = data.floating === true ? screen.getCursorScreenPoint() : null;
    if (!(await flush()).ok) return { error: '还有未保存的内容，请先重试保存' };
    const result = await store.reuseHistory(data.id);
    if (ownWindow(event) !== board) return null;
    if (cursor && result.ok && result.note) detach(result.note, { x: cursor.x - 24, y: cursor.y - 12 });
    return result;
  });
  ipcMain.on('town:composition', (event, data) => {
    const win = ownWindow(event);
    if (!win || !data) return;
    if (data.active) {
      if (!itemForWindow(win, data.id)) return;
      composing.add(data.id);
    } else if (!composing.delete(data.id)) return;
    store.holdDay?.(data.id, !!data.active);
  });
  // 图片只在画板上，不进便利贴：只收小镇窗口、今天可编辑时放到画板上的图。
  ipcMain.handle('town:upload-image', (event, data) => {
    const win = ownWindow(event);
    if (!win || !data) return { ok: false, error: '当前窗口无法保存图片' };
    if (win !== board || data.noteId != null || !snapshot().editable) return { ok: false, error: '图片放在今天的手账上' };
    return store.uploadImage({ ...data, noteId: null, workDate: snapshot().today });
  });
  ipcMain.handle('town:read-image', (event, id) => {
    if (!ownWindow(event)) return '';
    return store.assetUrl(String(id || ''));
  });
  // 原图框里的「洗一张出来」：系统另存为，存的是原文件的字节，不压缩、不转格式。
  // 默认放「下载」，存过一次后记住那个文件夹（只记在这次运行里，不加存储）。取消返回 canceled。
  let developDir = '';
  async function saveOriginal(win, item, read, valid) {
    if (!dialog || !valid()) return { ok: false };
    try {
      const url = await read();
      const head = /^data:(image\/(?:png|jpeg|webp|gif));base64,/.exec(url || '');
      if (!head || url.length === head[0].length || !valid()) return { ok: false };
      const name = originalFileName(item.name, item.day, head[1]);
      const choice = await dialog.showSaveDialog(win, { title: '洗一张出来', defaultPath: path.join(developDir || downloads || '', name) });
      if (choice.canceled || !choice.filePath) return { ok: true, canceled: true };
      if (!valid()) return { ok: false };
      await writeFile(choice.filePath, Buffer.from(url.slice(head[0].length), 'base64'));
      developDir = path.dirname(choice.filePath);
      return { ok: true };
    } catch { return { ok: false }; }
  }
  ipcMain.handle('town:save-image', async (event, id) => {
    const win = ownWindow(event);
    if (!win || win !== board) return { ok: false };
    const item = snapshot().items.find(row => row.kind === 'photo' && row.id === String(id || ''));
    if (!item) return { ok: false };
    const owner = store.photoOwner?.();
    return saveOriginal(win, item, () => store.assetUrl(item.id),
      () => win === board && !win.isDestroyed() && store.photoOwner?.() === owner);
  });

  // isFront：小镇或知识库拿着焦点（更新器据此多等一会儿再自动装）。
  return {
    show, stop, shutdown, beginPetDrag, finishDrag,
    isVisible: () => !!board?.isVisible() && !closing,
    isFront: frontFocused,
    getBoard: () => board,
    paperWidth: () => Math.floor(boardViewport?.width || fitBoardBounds(readBounds?.(), screen).width - 128),
    // 用小镇已有的滚动位置，不唤起窗口，也不主动翻页。
    paperViewport: () => boardViewport && board?.isVisible() && !closing
      ? { top: Math.ceil(boardViewport.scrollTop), height: Math.floor(boardViewport.height) } : null,
    footprint,
    canEditPaper: id => !floats.has(id) && !composing.has(id) && !drag && rendererReadyToClose(board, id),
    refreshBoard: broadcast,
    openKb,
    openPhotos,
    canOpenKb: () => !!snapshot().accountEditable,
    flush,
  };
}

module.exports = { createTown, fitPosition, fitBoardBounds, originalFileName, COLORS, TAPE_COLORS, DRINK_COLORS, WATER_COLOR, SKETCH_COLOR, FLOAT_PAD };
