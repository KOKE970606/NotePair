// 小镇窗口、桌面贴窗口与拖拽。内容与摆放都走正式记录（backend）；这里负责窗口、手势和回收。
const crypto = require('node:crypto');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { writeDurable } = require('./atomic-file.cjs');
const { readFeel } = require('./fx-layer.cjs');
const { createPhotoWall } = require('./photo-window.cjs');
const { defaultPhotoText } = require('./photo-words.js');
const { createKbWindow } = require('./kb-window.cjs');
const { createHandbookWindow } = require('./handbook-window.cjs');
const { IMAGE_EXT, validBase64Image } = require('./image-format.cjs');
const { createLetterInbox } = require('./letter-reads.cjs');
const { validSticker, USER_ART } = require('./pen-sketch.cjs');
const DoodleTemplates = require('./doodle-templates.js');
const DoodleCards = require('./doodle-cards.js');
const { renderSketch } = require('./sketch-export.cjs');
const { text: doodleText } = require('./doodle-words.js');

// 纸色、胶带色、饮品色：见 note-kinds.cjs。
const { COLORS, TAPE_COLORS, WATER_COLOR, DRINK_COLORS, SKETCH_COLOR, CLIP_COLOR, NOTE_ID } = require('./note-kinds.cjs');

// 画板胶带画成固定大小的一条，只属于小镇窗口，不能拖到桌面。
const TAPE_SIZE = { width: 240, height: 46 };
const isTape = item => !!item && TAPE_COLORS.includes(item.color);
// 饮品纸上只画杯子，可以拖到桌面。
const isDrink = item => !!item && DRINK_COLORS.includes(item.color);
const isSketch = item => !!item && item.color === SKETCH_COLOR;
const isClip = item => item?.color === CLIP_COLOR;
const DRINK_SIZE = { width: 380, height: 96 };
/** 摆放时占的大小：胶带、饮品按画出来的那一条算，不按记录里的默认纸张大小。 */
const footprint = item => (isClip(item) ? { width: 20_000, height: 84 } : isTape(item) ? TAPE_SIZE : isDrink(item) ? DRINK_SIZE : item);
// 桌面贴窗口四周留给影子的边；纸在屏幕上的位置 = 窗口位置 + 这个边。
const FLOAT_PAD = 12;
const numeric = (n, fallback, min, max) => Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
const IMAGE_HEADER = /^data:(image\/(?:png|jpeg|webp|gif));base64,(?=.)/;

// 先核对体积、编码和文件头，避免把不能上传的图片留在离线队列里。
function validImageData(mime, data) {
  return validBase64Image(mime, data);
}

function sketchPicture(item, assetId) {
  if (!item || typeof assetId !== 'string' || !NOTE_ID.test(assetId)) return null;
  try {
    const sheet = JSON.parse(item.body);
    if (sheet?.kind === 'sketch' && sheet.v === 1 && Array.isArray(sheet.shapes)) {
      return sheet.shapes.find(s => s?.kind === 'image' && s.assetId === assetId);
    }
  } catch { /* 没有可读正文时不按窗口传来的编号取图。 */ }
  return null;
}

function fitPosition(point, size, area) {
  return {
    x: Math.round(Math.max(area.x, Math.min(point.x, area.x + area.width - size.width))),
    y: Math.round(Math.max(area.y, Math.min(point.y, area.y + area.height - size.height))),
  };
}

// 宽度含画板左右各 64 的留白（--town-side），默认可摆放 1072。
const BOARD_DEFAULT = { width: 1200, height: 880 };

function boardSize(size, area) {
  const minWidth = Math.min(BOARD_DEFAULT.width, area.width);
  const minHeight = Math.min(BOARD_DEFAULT.height, area.height);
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
  // 旧默认尺寸首次换版时保留窗口中心，其他尺寸沿用原位置并按当前屏幕收边。
  const upgrade = (saved.layoutVersion == null && rect.width === 848 && rect.height === 920) ||
    ((saved.layoutVersion ?? 0) < 3 && rect.width === 1200 && rect.height === 760);
  const size = boardSize(upgrade ? BOARD_DEFAULT : rect, area);
  const origin = upgrade ? { x: cx - size.width / 2, y: cy - size.height / 2 } : rect;
  return { ...fitPosition(origin, size, area), ...size };
}

// 保存日跟本机日历，和拍摄日、手账所在日无关。
function photoDay(date) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(n => String(n).padStart(2, '0')).join('-');
}

function originalFileName(name, day, mime, number = 1, photoText = defaultPhotoText) {
  const ext = IMAGE_EXT[mime] || 'png';
  const clean = String(name || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').trim();
  const stem = clean && clean.toLowerCase() !== 'image.png' ? clean.replace(/\.[^.]*$/, '').trim() : '';
  const prefix = Array.from(stem).slice(0, 90).join('').replace(/[. ]+$/, '');
  const base = prefix ? `${prefix}-${day}` : (day ? photoText('photoNative.suggestedName', { day }) : photoText('photoNative.undatedName'));
  return `${base}-${String(number).padStart(3, '0')}.${ext}`;
}

async function photoExists(file) {
  try { await fsp.lstat(file); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

function createTown({ BrowserWindow, ipcMain, screen, onExit, backend, fx, solo = false, hasModel = () => false, pet = null, letterReads = null, clipboard = null, dialog = null, downloads = '', writeFile = writeDurable, drawSketch = renderSketch, readBounds = null, saveBounds = null, photoText = defaultPhotoText, photoCopies = {} }) {
  // pet：{ bounds(): 桌宠屏幕矩形 | null, react(kind, value) }，用于飞回小熊与小熊的形变反馈。
  // backend：正式记录（sticky-notes-adapter）。fx：跨窗口的纸张动画层。
  const store = backend;
  const handbook = createHandbookWindow({ BrowserWindow, ipcMain, screen, options, attachGuards, watchFront });
  let board = null;
  let boardViewport = null;
  let boardDirty = false;
  // 两扇抽屉窗共用落点：面板显示时回各自图标或小抽屉，没报位置时回上沿。面板收起时回有熊。
  function drawerHome(kind) {
    const panel = board;
    if (panel && !panel.isDestroyed() && panel.isVisible() && !panel.isMinimized?.()) {
      const b = panel.getContentBounds();
      const home = kind === 'photos' ? boardViewport?.photoHome : boardViewport?.kbHome;
      const to = home ? { x: b.x + home.x, y: b.y + home.y } : { x: b.x + b.width / 2, y: b.y + 80 };
      return { to, arrived() {
        if (panel !== board || panel.isDestroyed()) return;
        if (kind === 'photos') panel.webContents.send('town:kb-home', kind);
        else panel.webContents.send('town:kb-home');
      } };
    }
    const bear = pet?.bounds?.();
    return bear ? { to: { x: bear.x + bear.width * 0.5, y: bear.y + bear.height * 0.56 }, arrived: () => pet?.react?.('gulp') } : null;
  }
  const photoWall = createPhotoWall({
    BrowserWindow, ipcMain, screen, store, fx, dialog, options, attachGuards, watchFront, dragWindow, saveOriginal, photoText,
    getHome: () => drawerHome('photos'),
  });
  // 知识库窗口（0.3 主线）：从抽屉里拖出知识库图标打开；普通窗口，不置顶，能和小镇、桌面贴同时开着；小熊头收回。
  const kbWindow = createKbWindow({
    BrowserWindow, ipcMain, screen, store, clipboard, fx, options, attachGuards, watchFront, dragWindow,
    getBoard: () => board, getHome: () => drawerHome('kb'), showBoard: show, kbAllowed: () => kbAllowed(),
  });
  const floats = new Map();
  let floatOrder = 0;
  let drag = null;
  // 有动画层时，桌宠拉贴先由假纸跟手，真实浮窗在落稳后接手。
  let pull = null;
  const composing = new Set();
  const readyRenderers = new WeakSet();
  const crashedWindows = new WeakSet();
  const flushRequests = new Map();
  let handoffError = '';
  let rolloverPending = false;
  // 正式后端自己会推状态；接到窗口的同一套广播上，页面才看得到建贴与保存结果。
  let subscribedStore = null;
  let unsubscribe = null;
  let boundsTimer = null;
  let restoreMaximized = false;
  let resizing = null;

  function clearBoundsTimer() {
    if (boundsTimer) { clearTimeout(boundsTimer); boundsTimer = null; }
  }
  function persistBoardBounds() {
    clearBoundsTimer();
    if (!saveBounds || !board || board.isDestroyed()) return;
    if (board.isMinimized?.()) return;
    const b = typeof board.getNormalBounds === 'function' ? board.getNormalBounds() : board.getBounds();
    if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y) || b.width < 200 || b.height < 200) return;
    saveBounds({ x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height),
      ...((restoreMaximized || board.isMaximized?.()) && { maximized: true }) });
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

  // 最大化只能在实际打开时恢复。首帧前被收起的面板仍要等待下一次主动打开。
  function showBoard(win) {
    win.show();
    if (restoreMaximized) {
      restoreMaximized = false;
      win.maximize();
    }
  }
  // 换屏或工作区变小时重算下限。普通拖动只在尺寸不合适时收边，允许窗口跨屏。
  function fitCurrentScreen(force = false) {
    if (!board || board.isDestroyed() || board.isMinimized?.()) return;
    const b = board.getBounds();
    const { minWidth, minHeight, ...fit } = fitBoardBounds({ ...b, layoutVersion: 3 }, screen);
    const minimum = board.getMinimumSize?.();
    if (minimum?.[0] !== minWidth || minimum?.[1] !== minHeight) board.setMinimumSize?.(minWidth, minHeight);
    if (!board.isMaximized?.() && (b.width !== fit.width || b.height !== fit.height ||
        (force && (b.x !== fit.x || b.y !== fit.y)))) board.setBounds(fit);
  }
  ipcMain.on('town:toggle-maximize', event => {
    if (!board || ownWindow(event) !== board || !board.isVisible()) return;
    resizing = null;
    if (board.isMaximized()) board.unmaximize();
    else board.maximize();
  });
  // 透明无框窗的外沿在部分显示缩放下没有原生拉伸区。页面只报方向，坐标由主进程读取。
  ipcMain.on('town:board-resize', (event, action, edge) => {
    if (!board || ownWindow(event) !== board || !board.isVisible() || board.isMaximized?.()) return;
    if (action === 'start') {
      if (!['e', 'w', 's', 'n', 'se', 'sw', 'ne', 'nw'].includes(edge)) return;
      const bounds = board.getBounds();
      const area = screen.getDisplayMatching(bounds).workArea;
      resizing = { edge, bounds, area, start: screen.getCursorScreenPoint() };
      return;
    }
    if (!resizing || (action !== 'move' && action !== 'end')) return;
    const { edge: side, bounds: b, area, start } = resizing;
    const cursor = screen.getCursorScreenPoint();
    const dx = cursor.x - start.x, dy = cursor.y - start.y;
    const { minWidth, minHeight } = boardSize(b, area);
    let left = b.x, right = b.x + b.width, top = b.y, bottom = b.y + b.height;
    if (side.includes('w')) left = Math.min(right - minWidth, Math.max(area.x, left + dx));
    if (side.includes('e')) right = Math.max(left + minWidth, Math.min(area.x + area.width, right + dx));
    if (side.includes('n')) top = Math.min(bottom - minHeight, Math.max(area.y, top + dy));
    if (side.includes('s')) bottom = Math.max(top + minHeight, Math.min(area.y + area.height, bottom + dy));
    board.setBounds({ x: left, y: top, width: right - left, height: bottom - top });
    if (action === 'end') { resizing = null; persistBoardBounds(); }
  });

  let doodleClip = null;
  const paperOps = require('./town-paper-ops.cjs').installPaperOps(ipcMain, store,
    event => board && ownWindow(event) === board && !closing && !rolloverPending ? snapshot(board) : null, sameImageDay);
  function releaseWindowFlush(win, result) {
    for (const request of [...flushRequests.values()]) {
      if (request.win === win) request.finish(result);
    }
  }
  function watchCrash(win, label) {
    win.webContents.on('render-process-gone', (_event, details) => {
      readyRenderers.delete(win);
      crashedWindows.add(win);
      console.error(`${label}渲染进程异常退出`, details?.reason || 'unknown');
      releaseWindowFlush(win, 'crashed');
    });
    win.webContents.on('did-finish-load', () => {
      if (!win.isDestroyed() && !win.webContents?.isCrashed?.()) crashedWindows.delete(win);
    });
    win.on('closed', () => {
      readyRenderers.delete(win);
      crashedWindows.delete(win);
      releaseWindowFlush(win, 'closed');
    });
  }
  function subscribeTo(target) {
    if (subscribedStore === target) return;
    unsubscribe?.();
    subscribedStore = target;
    let previousDay = target?.snapshot().today;
    target?.setBeforeDayRollover?.(async ({ owner, fromDate, accountName }) => {
      if (subscribedStore !== target) return { ok: false };
      const cur = target.snapshot();
      if (!cur.accountEditable || cur.today !== fromDate) return { ok: false };
      if (cur.user ? cur.user.id !== owner : (accountName && cur.accountName !== accountName)) return { ok: false };
      if (rolloverPending) return { ok: false };
      rolloverPending = true;
      try {
        const wins = [board, ...floats.values()].filter(w => w && !w.isDestroyed());
        const res = await flush(wins);
        return res.ok ? { ok: true, crashed: !!res.crashed } : { ok: false };
      } finally {
        rolloverPending = false;
      }
    });
    unsubscribe = target?.subscribe(state => {
      paperOps.sync(state);
      if (doodleClip && (!state.accountEditable || state.templateScope !== doodleClip.scope)) doodleClip = null;
      photoWall.sync(state);
      if (state.today !== previousDay) {
        previousDay = state.today;
        for (const win of [...floats.values()]) if (!win.isDestroyed()) win.destroy();
      }
      broadcast();
    });
  }

  const kbAllowed = () => !solo || hasModel();
  function snapshot(win) {
    const formal = store.snapshot();
    if (win && win !== board && store.floating) {
      const id = [...floats].find(([, candidate]) => candidate === win)?.[0];
      const item = id && store.floating(id);
      return { ...formal, items: item ? [item] : [], viewDate: formal.today, detached: [...floats.keys()], editable: formal.accountEditable, solo, aiReady: solo && hasModel(), error: formal.error || handoffError };
    }
    return { ...formal, solo, aiReady: solo && hasModel(), error: formal.error || handoffError, detached: [...floats.keys()] };
  }
  function pushBoardState() {
    if (!board || board.isDestroyed()) return;
    boardDirty = false;
    board.webContents.send('town:state', snapshot(board));
  }
  function broadcast() {
    if (board && !board.isDestroyed()) {
      if (board.isVisible?.() === false) boardDirty = true;
      else pushBoardState();
    }
    for (const win of floats.values()) {
      if (win && !win.isDestroyed()) win.webContents.send('town:state', snapshot(win));
    }
    // 退出登录或单机版清空 AI 后：知识库窗口跟着收起，不留无效入口。
    if (!snapshot().accountEditable || !kbAllowed()) kbWindow.closeIfOpen();
  }
  function itemOf(id) {
    return snapshot().items.find(row => row.id === id) || store.floating?.(id) || null;
  }
  function ownWindow(event) {
    if (event.senderFrame !== event.sender.mainFrame) return null;
    return [board, ...floats.values()].find(win => win && !win.isDestroyed() && event.sender === win.webContents) || null;
  }
  function rendererReadyToClose(win, editingId, forUpgrade = false) {
    if (!win || win.isDestroyed()) return Promise.resolve(true);
    if (crashedWindows.has(win) || win.webContents?.isCrashed?.()) return Promise.resolve('crashed');
    if (!readyRenderers.has(win)) return Promise.resolve(true);
    return new Promise(resolve => {
      const token = crypto.randomUUID();
      const finish = (ok) => {
        clearTimeout(timer);
        flushRequests.delete(token);
        resolve(ok);
      };
      const timer = setTimeout(() => finish(false), 1500);
      flushRequests.set(token, { win, finish });
      try {
        win.webContents.send('town:flush-request', token, editingId, forUpgrade);
      } catch {
        finish('crashed');
      }
    });
  }
  async function flush(windows = [board, ...floats.values()], forUpgrade = false) {
    // 完整保存不带贴纸编号，避免把 map 的窗口序号当作单贴编辑检查。
    const results = await Promise.all(windows.map(win => rendererReadyToClose(win, undefined, forUpgrade)));
    const blocked = results.some(result => result === false);
    const crashed = results.some(result => result === 'crashed');
    if (forUpgrade && blocked) return { ok: false };
    const previousError = handoffError;
    handoffError = blocked ? '编辑还没结束，请完成输入后再试' : '';
    if (previousError !== handoffError) broadcast();
    if (blocked) return { ok: false };
    const stored = await store.flush();
    return crashed ? { ...stored, crashed: true } : stored;
  }
  function itemForWindow(win, id) {
    const state = snapshot(win);
    const item = state.items.find(row => row.id === id);
    if (!item || isClip(item) || !state.editable) return null;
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
  // 面板进出（页面在 town-opening.js）。新窗和小熊转身并行，首帧到了只等转身剩下的时间。
  let opening = null;
  let hiding = null; // 同一次收起从请求保存到实际 hide，共用一个结果。
  let closing = null; // 正在缩回小熊：{ timer, done }
  let visibilityEpoch = 0;
  let viewSeq = 0;
  function motionOrigin() {
    const bear = pet?.bounds?.();
    if (!bear || !board || board.isDestroyed()) return null;
    const b = board.getContentBounds();
    return { x: Math.round(bear.x + bear.width / 2 - b.x), y: Math.round(bear.y + bear.height * 0.55 - b.y) };
  }
  function turnBear() {
    if (!pet?.bounds?.()) return null;
    const start = performance.now();
    pet.react?.('board', 'open');
    return start;
  }
  function playOpen(start, interrupted = false) {
    if (!board || board.isDestroyed()) return;
    const origin = motionOrigin();
    const elapsed = start === null ? 0 : performance.now() - start;
    const delay = !interrupted && origin && start !== null
      ? Math.max(0, readFeel().window.openDelayMs - elapsed) : 0;
    const sentAt = Date.now();
    board.webContents.send('town:motion', { kind: 'open', origin, delay, interrupted,
      sentAt, startedAt: sentAt - Math.round(elapsed) });
  }
  function cancelClosing() {
    if (!closing) return false;
    clearTimeout(closing.timer);
    closing.done();
    closing = null;
    return true;
  }
  function show(visible = true) {
    // 重复收起不能作废自己的保存回执或 hide 定时器。中途重开才切断这一轮。
    if (!visible && hiding) return hiding;
    const resumingEdit = !!hiding && !closing;
    hiding = null;
    const epoch = ++visibilityEpoch;
    if (visible) subscribeTo(store);
    if (!board || board.isDestroyed()) {
      if (!visible) return;
      const start = turnBear();
      const saved = readBounds?.();
      const initBounds = fitBoardBounds(saved, screen);
      restoreMaximized = saved?.maximized === true;
      const win = board = new BrowserWindow({ ...options(), ...initBounds, resizable: true, maximizable: true, title: 'NotePair' });
      const first = opening = { start, wanted: true };
      attachGuards(board);
      watchCrash(board, '小镇');
      watchFront(board);
      board.on('move', scheduleSaveBounds);
      board.on('resize', scheduleSaveBounds);
      board.on('moved', () => {
        if (resizing || win !== board) return;
        fitCurrentScreen();
        persistBoardBounds();
      });
      // 外沿拖动会连续调用 setBounds，松手时再落盘一次。
      board.on('resized', () => { if (!resizing) persistBoardBounds(); });
      const reportMaximized = () => win.webContents.send('town:maximized', !!win.isMaximized?.());
      const changed = () => {
        resizing = null;
        if (!win.isMaximized()) fitCurrentScreen(true);
        reportMaximized();
        persistBoardBounds();
      };
      win.on('maximize', changed);
      win.on('unmaximize', changed);
      win.on('hide', () => { resizing = null; });
      const refit = () => { resizing = null; fitCurrentScreen(true); };
      const displayEvents = ['display-removed', 'display-added', 'display-metrics-changed'];
      for (const name of displayEvents) screen.on?.(name, refit);
      const failed = () => {
        if (opening === first && !win.isDestroyed()) win.destroy();
      };
      const timeout = setTimeout(failed, 10000);
      timeout.unref?.();
      win.webContents.once('render-process-gone', failed);
      win.once('ready-to-show', () => {
        if (opening !== first || win.isDestroyed()) return;
        clearTimeout(timeout);
        win.webContents.removeListener('render-process-gone', failed);
        opening = null;
        if (!first.wanted) return;
        showBoard(win);
        if (boardDirty) pushBoardState();
        playOpen(first.start);
      });
      board.on('close', event => {
        event.preventDefault();
        show(false);
      });
      win.on('closed', () => {
        clearTimeout(timeout);
        for (const name of displayEvents) screen.removeListener?.(name, refit);
        if (win !== board) return;
        paperOps.reset();
        resizing = null;
        clearBoundsTimer(); cancelClosing();
        board = null; boardViewport = null; boardDirty = false; opening = null; hiding = null;
      });
      let loaded = false;
      win.webContents.on('did-finish-load', () => {
        if (win !== board || win.isDestroyed()) return;
        reportMaximized();
        const reload = loaded;
        loaded = true;
        if (subscribedStore !== store) return;
        // 同一窗口刷新没有第二次 ready-to-show。仅在仍可见时接续，不重播开窗或拉回焦点。
        if (reload && !opening && !hiding && win.isVisible()) win.webContents.send('town:motion', { kind: 'resume' });
        void refreshFormal();
      });
      win.loadFile(path.join(__dirname, 'town.html'), { query: { town: '1' } })?.catch(failed);
    } else if (opening) {
      // 重复打开只更新意图；首帧前收起，迟到的 ready-to-show 不能再把窗口弹出来。
      if (visible && !opening.wanted) opening.start = turnBear();
      opening.wanted = visible;
      if (!visible) return Promise.resolve({ ok: true });
    } else if (visible) {
      const interrupted = cancelClosing();
      const away = interrupted || !board.isVisible();
      const start = away ? turnBear() : null;
      showBoard(board); board.focus();
      if (away) playOpen(start, interrupted);
      if (!resumingEdit && (away || boardDirty)) pushBoardState();
      if (!resumingEdit) void refreshFormal();
    } else {
      if (closing || !board.isVisible()) return Promise.resolve({ ok: true });
      resizing = null;
      persistBoardBounds();
      const win = board;
      const task = flush([win]).then((result) => {
        if (epoch !== visibilityEpoch || win.isDestroyed()) return result;
        if (!result.ok) { win.show(); pushBoardState(); return result; }
        finishDrag();
        const origin = motionOrigin();
        const { closeMs } = readFeel().window;
        win.webContents.send('town:motion', { kind: 'close', origin });
        return new Promise(resolve => {
          const timer = setTimeout(() => {
            closing = null;
            if (epoch === visibilityEpoch && !win.isDestroyed()) win.hide();
            if (epoch === visibilityEpoch && origin) pet?.react?.('board', 'close');
            resolve(result);
          }, closeMs + 30);
          closing = { timer, done: () => resolve(result) };
        });
      }).finally(() => { if (hiding === task) hiding = null; });
      hiding = task;
      return task;
    }
  }
  async function refreshFormal() {
    await store.start();
    broadcast();
  }
  function add(data = {}) {
    if (isClip(data)) return null;
    const current = store.snapshot();
    const sketch = isSketch(data);
    const blank = sketch && DoodleTemplates.blankSize(boardViewport?.width, boardViewport?.height);
    const width = numeric(data.width, sketch ? blank.width : 300, sketch ? 460 : 220, sketch ? 1080 : 760);
    const height = numeric(data.height, sketch ? blank.height : 270, sketch ? 280 : 180, sketch ? DoodleTemplates.canvasMaxHeight : 940);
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
  function floatBounds(id) {
    const win = floats.get(id);
    if (!win || win.isDestroyed() || win.flyingHome) return null;
    const { x, y, width, height } = win.beforeTemplate || win.getBounds();
    return { x: x + FLOAT_PAD, y: y + FLOAT_PAD, width: width - 2 * FLOAT_PAD, height: height - 2 * FLOAT_PAD };
  }

  async function floatPaper(id, side, verify) {
    const win = floats.get(id);
    if (drag || pull || composing.has(id) || win?.beforeTemplate || win?.flyingHome || await rendererReadyToClose(win || board, id) !== true)
      throw Error('这张纸正在编辑或移动，请稍后再试');
    verify();
    const item = store.floating(id);
    if (!item || ![...COLORS, SKETCH_COLOR].includes(item.color) || win !== floats.get(id) ||
        win?.flyingHome || win?.beforeTemplate || drag || pull || composing.has(id) || rolloverPending || closing)
      throw Error('这张纸已变化，请重新核对');
    // 以主屏工作区为准，避开任务栏。重复调用只挪已有浮窗，不修改小镇上的占位。
    const area = screen.getPrimaryDisplay().workArea;
    const size = floatBounds(id) || floatSize(item);
    const at = fitPosition({ x: side === 'left' ? area.x + 24 : area.x + area.width - size.width - 24,
      y: area.y + (area.height - size.height) / 2 }, size, area);
    const target = win || detach(item, at);
    target.setPosition(at.x - FLOAT_PAD, at.y - FLOAT_PAD);
    if (win) win.showInactive();
    return floatBounds(id);
  }

  // 超长外框只在面板上展开。浮到桌面仍用原来的可视高度，窗口再按工作区收窄。
  function floatSize(item) {
    return { width: item.width, height: isSketch(item) ? Math.min(940, item.height) : item.height };
  }

  function detach(item, point, held = null) {
    if (isClip(item)) return null;
    const id = item.id;
    if (floats.has(id)) return floats.get(id);
    const current = floatSize(itemOf(id) || item);
    const area = screen.getDisplayNearestPoint(point).workArea;
    const size = { width: Math.min(Math.round(current.width), area.width), height: Math.min(Math.round(current.height), area.height) };
    const at = fitPosition(point, size, area);
    const win = new BrowserWindow({ ...options(), width: size.width + FLOAT_PAD * 2, height: size.height + FLOAT_PAD * 2, x: at.x - FLOAT_PAD, y: at.y - FLOAT_PAD, resizable: false, maximizable: false, minimizable: false, skipTaskbar: true, alwaysOnTop: true, title: 'NotePair' });
    floats.set(id, win);
    // 多张浮窗重叠时，把图送给最后拿到焦点的那一张。
    win.paperOrder = ++floatOrder;
    win.on('focus', () => { win.paperOrder = ++floatOrder; });
    attachGuards(win);
    watchCrash(win, '桌面贴');
    win.webContents.on('did-start-loading', () => restoreTemplateBounds(win));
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
    return [board, kbWindow.window(), photoWall.window(), handbook.window()].some(w => w && !w.isDestroyed() && w.isVisible() && w.isFocused?.());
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
    if (win.beforeTemplate) fly = false;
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
      if (!win.isDestroyed() && itemOf(id)) {
        if (result.ok && placement && snapshot().editable) {
          const saved = store.patch(id, placement);
          if (saved.ok) result = await store.flush();
        }
        if (!win.isDestroyed() && itemOf(id)) {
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
    ++visibilityEpoch;
    hiding = null;
    cancelClosing();
    if (opening) opening.wanted = false;
    doodleClip = null;
    paperOps.reset();
    photoWall.close();
    kbWindow.destroy();
    handbook.destroy();
    if (pull) failPull(pull);
    subscribeTo(null);
    finishDrag();
    for (const win of floats.values()) if (!win.isDestroyed()) win.destroy();
    for (const id of composing) store.holdDay?.(id, false);
    composing.clear();
    if (board && !board.isDestroyed()) {
      board.hide();
      // 退出账号没有缩回过程。复用窗口前先收住旧画面，等下一份快照再亮出内容。
      board.webContents.send('town:motion', { kind: 'reset' });
    }
  }
  function shutdown() {
    persistBoardBounds();
    stop();
    if (board && !board.isDestroyed()) board.destroy();
  }
  const openKb = kbWindow.open;
  ipcMain.on('town:open-handbook', event => {
    if (board && ownWindow(event) === board) handbook.open();
  });
  function openPhotos(at) {
    if (store.photoOwner?.()) {
      photoWall.open(at);
      return !!photoWall.window();
    }
    if (board && !board.isDestroyed()) board.webContents.send('town:notice', photoText('photoNative.offline'));
    return false;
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

  ipcMain.handle('town:first-page', (event, data) => {
    // 既有自动回归要在空画板上逐项创建记录。独立新用户验收不传这个参数。
    if (process.argv.includes('--town-test')) return false;
    if (!board || ownWindow(event) !== board || closing || rolloverPending || !data ||
        ![data.width, data.height, data.planeX].every(Number.isSafeInteger)) return false;
    const page = snapshot(board);
    if (!page.editable || !page.firstPagePending || page.templateScope !== data.scope || page.today !== data.workDate) return false;
    return store.openFirstPage(data);
  });
  ipcMain.handle('town:get', event => {
    const win = ownWindow(event);
    if (!win) return null;
    if (!win.webContents?.isCrashed?.()) crashedWindows.delete(win);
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
  // 分区只归画板。历史权限、账号、整批位置和正文格式由离线存储一起核对。
  ipcMain.handle('town:clip', (event, data) => {
    if (!board || ownWindow(event) !== board || !data || !store.clip ||
        (Array.isArray(data.moves) && data.moves.some(row => !row?.sticker && floats.has(row?.id)))) return { ok: false };
    return store.clip(data);
  });
  // 只校验当前窗口有权使用的原板。模板只用本地排版函数，不调用模型。
  ipcMain.handle('town:doodle-template', async (event, data) => {
    const win = ownWindow(event);
    const expired = { error: '原板或日期变了，请重新打开模板册' };
    if (!win || !data) return expired;
    const current = snapshot(win);
    const source = current.items.find(row => row.id === data.id && row.kind === 'note' && isSketch(row));
    if (!source || !current.accountEditable || current.today !== data.today || current.viewDate !== data.date ||
        current.accountName !== data.owner || source.body !== data.original || composing.has(source.id) ||
        (win === board && floats.has(source.id)) || ['conflict', 'unsaved'].includes(source.status)) return expired;
    try {
      const paper = JSON.parse(source.body);
      const inPlace = current.editable && current.viewDate === current.today &&
        [paper.shapes, paper.edges, paper.strokes].every(rows => Array.isArray(rows) && !rows.length);
      const room = numeric(data.width, 840, 460, 1080);
      let card = null;
      if (data.spec?.kind === 'card') {
        const { template, n, edits, locale = 'zh-CN' } = data.spec;
        if (locale !== 'zh-CN' && locale !== 'en') return { error: '请重新选一个模板' };
        card = DoodleCards.makeCard({ kind: template, n, edits, day: current.today, locale });
      }
      const favorite = data.spec?.kind === 'favorite';
      const width = card?.width ?? (favorite ? numeric(data.spec.width, room, 460, 1080) : inPlace ? source.width : room);
      const body = card?.body ?? DoodleTemplates.create({ ...data.spec, day: current.today }, width);
      if (!body) return { error: '请重新选一个模板' };
      const height = card?.height ?? (favorite ? numeric(data.spec.height, 716, 280, 940)
        : Math.min(860, Math.max(460, DoodleTemplates.height(body))));
      const fitted = card || favorite
        ? DoodleTemplates.fitPaper({ width, height, body }, boardViewport?.width, boardViewport?.height)
        : { width, height, body };
      if (inPlace) return { ok: true, inPlace, ...fitted };
      const item = await add({ ...fitted, color: SKETCH_COLOR, toToday: true });
      if (item) return { ok: true, id: item.id };
    } catch { /* 保留原板和模板选择，允许重试。 */ }
    return { error: '暂时铺不开，请稍后再试' };
  });
  ipcMain.on('town:patch', (event, patch) => {
    const win = ownWindow(event);
    // 过去的日子只收当前画板上贴、饮品和相纸的坐标。类型取自画板，不信任窗口传来的类型。
    if (win && win === board && patch) {
      const state = snapshot(win);
      if (state.viewDate !== state.today) {
        const item = state.items.find(row => row.id === patch.id);
        if (!state.accountEditable || !item || isClip(item) || !['note', 'photo'].includes(item.kind)) return;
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
    // 颜色只认那几种纸色、胶带色、饮品色与涂鸦板色；不认识的值直接不改，不要被清洗成默认黄。
    if (Object.hasOwn(next, 'color') && (isSketch(item) ||
        !COLORS.includes(next.color) && !TAPE_COLORS.includes(next.color) && !DRINK_COLORS.includes(next.color))) delete next.color;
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
    if (!item || isClip(item) || !state.accountEditable || (item.formatVersion === 1 && DRINK_COLORS.includes(item.color))) return;
    if (isSketch(item) && (state.viewDate === state.today || item.formatVersion !== 1 || !kbAllowed())) return;
    store.stars?.(item.id, data.body);
  });
  // 一键复制：页面把整张贴的纯文本交过来，主进程写进系统剪贴板。
  ipcMain.handle('town:copy-text', (event, text) => {
    if (!ownWindow(event) || typeof text !== 'string' || !text || text.length > 200_000 || !clipboard) return false;
    try { clipboard.writeText(text); return true; } catch { return false; }
  });
  ipcMain.on('town:remove', (event, id) => {
    const win = ownWindow(event);
    if (!win || typeof id !== 'string') return;
    if (board && win === board) {
      if (!itemForWindow(board, id)) return;
      store.remove(id); broadcast();
      return;
    }
    // 桌面浮窗只允许撕掉自己那张普通便利贴或涂鸦板，饮品一排在桌面上仍不可撕。
    const floatWin = ownFloat(event, id);
    // 浮窗始终属于今天，小镇另一边翻到历史页不改变它的权限。
    const item = floatWin && itemForWindow(floatWin, id);
    if (!item || item.kind !== 'note' || isDrink(item) || isTape(item)) return;
    store.remove(id);
    // 收回或退出发出的保存请求可能触发本次撕掉。窗口销毁后不能再等它回执。
    for (const request of flushRequests.values()) {
      if (request.win === floatWin) request.finish(true);
    }
    if (!floatWin.isDestroyed()) floatWin.destroy();
    broadcast();
  });
  // 桌面贴四周留给影子的透明边不该挡住下面的窗口：光标在这圈上时让鼠标穿过去。
  ipcMain.on('town:pass-through', (event, value) => {
    const win = ownWindow(event);
    if (!win || win === board || win.beforeTemplate || typeof win.setIgnoreMouseEvents !== 'function') return;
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
  ipcMain.handle('town:feel', event => (ownWindow(event) || kbWindow.fromKb(event) ? readFeel() : null));
  /** 只认这张桌面贴自己的窗口发来的、关于它自己的请求。 */
  function ownFloat(event, id) {
    const win = typeof id === 'string' && floats.get(id);
    return win && !win.isDestroyed() && ownWindow(event) === win ? win : null;
  }
  // 模板册仍由原涂鸦板渲染。临时窗口大小由主进程决定，不写进浮贴或手账。
  function restoreTemplateBounds(win) {
    if (!win.beforeTemplate || win.isDestroyed()) return;
    win.setBounds(win.beforeTemplate);
    delete win.beforeTemplate;
  }
  ipcMain.on('town:template-view', (event, id, open) => {
    const win = ownFloat(event, id);
    if (!win) return;
    if (open === false) return restoreTemplateBounds(win);
    if (open !== true || win.beforeTemplate || win.folded || win.flyingHome || drag?.id === id || !isSketch(itemOf(id))) return;
    const bounds = win.getBounds();
    const area = screen.getDisplayMatching(bounds).workArea;
    const width = Math.min(952, area.width), height = Math.min(678, area.height);
    const center = { x: bounds.x + (bounds.width - width) / 2, y: bounds.y + (bounds.height - height) / 2 };
    win.beforeTemplate = { ...bounds };
    solid(win);
    win.setBounds({ ...fitPosition(center, { width, height }, area), width, height });
  });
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
    if (!win || win.beforeTemplate) return;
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
        // 涂鸦板折起成小矩形缩略卡，明显区别于便利贴细长窄条。
        setPaperSize(win, { width: numeric(data.width, 232, 160, 420), height: numeric(data.height, 164, 110, 320) });
        return;
      }
      // 折成一条：宽不超过原来的纸，高只够一行；左上角不动。
      setPaperSize(win, { width: Math.min(paper.width, numeric(data.width, 220, 120, 400)), height: numeric(data.height, 34, 24, 80) });
    } else if (win.folded) {
      win.folded = false;
      const item = itemOf(data.id);
      const size = item ? floatSize(item) : { width: 300, height: 270 };
      if (isSketch(item) && item.height > 940 && win.sketchFloatHeight) size.height = win.sketchFloatHeight;
      setPaperSize(win, size);
    }
  });
  ipcMain.on('town:float-size', (event, data) => {
    const win = ownFloat(event, data?.id);
    if (!win || win.folded || win.beforeTemplate) return;
    const item = itemOf(data.id);
    const sketch = isSketch(item);
    const size = { width: numeric(data.width, sketch ? 640 : 300, sketch ? 460 : 220, sketch ? 1080 : 760), height: numeric(data.height, sketch ? 420 : 270, sketch ? 280 : 180, 940) };
    setPaperSize(win, size);
    if (data.done === true) {
      solid(win);
      if (sketch && item.height > 940) {
        // 缩放浮窗不能把面板保存的长外框截短。折起再展开时沿用本次浮窗的高度。
        win.sketchFloatHeight = size.height;
        store.patch(data.id, { width: size.width }, true);
      } else store.patch(data.id, size, true);
    }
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
    if (win?.beforeTemplate) return;
    const item = win && data && itemForWindow(win, data.id);
    if (!item) return;
    startDrag(item.id, win, { x: numeric(data.x, 20, 0, isSketch(item) ? item.width : 760), y: numeric(data.y, 14, 0, 940) });
  });
  ipcMain.on('town:drag-end', (event, dropped) => { if (ownWindow(event)) finishDrag(dropped === true); });
  ipcMain.on('town:viewport', (event, v) => {
    if (board && ownWindow(event) === board && v &&
        ['x', 'y', 'width', 'height', 'scrollLeft', 'scrollTop'].every(key => Number.isFinite(v[key]))) {
      // 知识库图标、叠放相纸（或收着的小抽屉）在小镇窗口里的中心，未上报或无效时用面板上沿。
      const home = p => p && Number.isFinite(p.x) && Number.isFinite(p.y) ? { x: p.x, y: p.y } : null;
      boardViewport = { ...v, kbHome: home(v.kbHome), photoHome: home(v.photoHome) };
    }
  });
  ipcMain.on('town:hide', event => { if (board && ownWindow(event) === board) show(false); });
  ipcMain.on('town:exit', event => { if (board && ownWindow(event) === board) onExit(); });
  ipcMain.on('town:view', async (event, date) => {
    if (!board || ownWindow(event) !== board || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    // 翻页会移除当前画板的编辑器，先收下尚在延迟保存的笔迹和正在改的字。
    const win = board;
    const seq = ++viewSeq;
    if (!(await flush([win])).ok || seq !== viewSeq || win !== board || win.isDestroyed()) return;
    await store.view(date);
    if (seq !== viewSeq || win !== board || win.isDestroyed()) return;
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
  // 随包来信和主机来信共用小镇信箱。读过只记在本机。
  const inbox = createLetterInbox(store, letterReads);
  ipcMain.handle('town:letters', event => {
    if (!board || ownWindow(event) !== board) return null;
    return inbox.list();
  });
  ipcMain.handle('town:letter-read', (event, key) => {
    if (!board || ownWindow(event) !== board || typeof key !== 'string') return null;
    return inbox.mark(key);
  });
  // 小镇翻到原件那一天（先把手上的存掉）。给主线知识库的「原文」用；「⋯」里的「来源」已去掉。
  ipcMain.handle('town:open-original', async (event, data) => {
    if (!board || ownWindow(event) !== board || !/^\d{4}-\d{2}-\d{2}$/.test(data?.date)) return null;
    const seq = ++viewSeq;
    if (!(await flush()).ok || seq !== viewSeq) return null;
    await store.view(data.date);
    if (seq !== viewSeq) return null;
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
  function sameImageDay(state, data) {
    return state.accountEditable && state.accountName && state.accountName === data?.owner
      && state.editable && state.today === data.workDate && state.viewDate === state.today;
  }
  // 浮窗只认自己那张纸。画板可以读历史，抽走后原位的占位卡没有读写权限。
  function imagePaper(win, id, write, state = null) {
    if (!win || win.isDestroyed() || win.flyingHome || (win === board ? floats.has(id) : floats.get(id) !== win)) return null;
    state ??= snapshot(win);
    if (!state.accountEditable || (write && (win.folded || win.beforeTemplate || !sameImageDay(state, write)))) return null;
    const item = state.items.find(row => row.id === id && row.kind === 'note' && row.day === state.viewDate && isSketch(row));
    return write && item?.status === 'conflict' ? null : item;
  }
  // 系统剪贴板只放本次复制的随机标记和可读文字。组件快照只留在当前客户端内存。
  ipcMain.on('town:doodle-copy', (event, data) => {
    const win = ownWindow(event);
    if (!win || !data || !/^[a-f0-9-]{36}$/.test(data.token)) return;
    const current = snapshot(win);
    const paper = imagePaper(win, data.id, data, current);
    if (!paper || !current.templateScope) return;
    let sheet;
    try { sheet = JSON.parse(paper.body); } catch { return; }
    const edge = data.type === 'edge';
    const rows = edge ? sheet?.edges : sheet?.shapes;
    const part = Array.isArray(rows) && rows.find(s => s?.id === data.partId);
    if (!part || part.tplRole === 'add') return;
    if (edge) {
      if (![data.start, data.end].every(p => Number.isFinite(p?.x) && Number.isFinite(p?.y))) return;
      part.fromId = part.toId = null;
      part.fromPos = { x: data.start.x, y: data.start.y };
      part.toPos = { x: data.end.x, y: data.end.y };
    }
    const image = part.kind === 'image' ? Promise.resolve(store.sketchImageUrl(paper.id, part.assetId)).catch(() => '') : null;
    doodleClip = { token: data.token, scope: current.templateScope, source: paper.id, edge, part, image };
  });
  ipcMain.handle('town:doodle-paste', async (event, data) => {
    const win = ownWindow(event);
    const clip = doodleClip;
    const allowed = () => {
      if (!win || !clip || clip !== doodleClip || clip.token !== data?.token || ownWindow(event) !== win) return false;
      const current = snapshot(win);
      if (current.templateScope !== clip.scope) return false;
      // 面板只能把复制的板内图片另放为相纸，不能借空目标取出文字或其他组件。
      if (data.id === null) return win === board && !!clip.image && clip.part.kind === 'image' && sameImageDay(current, data);
      return imagePaper(win, data.id, data, current);
    };
    if (!allowed()) return null;
    const url = clip.image ? await clip.image : '';
    if (!allowed() || (clip.image && !url)) return null;
    return { edge: clip.edge, part: clip.part, same: clip.source === data.id, url };
  });
  const imageChanged = { ok: false, error: '纸张或账号已变化，请重新放图' };
  ipcMain.handle('town:upload-image', async (event, data) => {
    const win = ownWindow(event);
    if (!win || !data) return { ok: false, error: '当前窗口无法保存图片' };
    if (data.noteId == null) {
      const state = snapshot();
      if (data.owner != null && !sameImageDay(state, data)) return imageChanged;
      if (win !== board || !state.editable || (data.workDate != null && data.workDate !== state.today)) {
        return { ok: false, error: '图片放在今天的手账上' };
      }
      return store.uploadImage({ ...data, noteId: null, workDate: state.today });
    }
    if (Object.keys(data).some(key => !['noteId', 'owner', 'workDate', 'name', 'mime', 'data'].includes(key))
        || !imagePaper(win, data.noteId, data)) return imageChanged;
    if (typeof data.name !== 'string' || !validImageData(data.mime, data.data)) {
      return { ok: false, error: '请使用 8 MB 以内的 PNG、JPEG、WebP 或 GIF 图片' };
    }
    const assetId = crypto.randomUUID();
    const result = await store.uploadImage({ assetId, noteId: data.noteId, workDate: data.workDate,
      name: data.name, mime: data.mime, data: data.data, placement: { frame: '' } });
    if (!result.ok) return result;
    if (!imagePaper(win, data.noteId, data) || ownWindow(event) !== win) return imageChanged;
    return { ok: true, assetId };
  });
  ipcMain.handle('town:read-image', async (event, assetId, noteId, srcRev) => {
    const win = ownWindow(event);
    if (!win || typeof assetId !== 'string') return '';
    // 独立相纸只给小镇主框架。适配器同步检查账号、当页归属和原图编号，无需为每张图重建整页。
    if (srcRev !== undefined) {
      if (win !== board || noteId != null || !Number.isSafeInteger(srcRev) || srcRev <= 0) return '';
      const url = store.displayedPhoto(assetId, srcRev);
      return IMAGE_HEADER.test(url) ? url : '';
    }
    const { accountName, viewDate, templateScope } = snapshot(win);
    const allowed = () => {
      if (win.isDestroyed() || ownWindow(event) !== win) return false;
      const state = snapshot(win);
      if (!state.accountEditable || state.accountName !== accountName || state.viewDate !== viewDate || state.templateScope !== templateScope) return false;
      if (noteId == null) return win === board && state.items.some(row => row.kind === 'photo' && row.id === assetId);
      return !!sketchPicture(imagePaper(win, noteId, null, state), assetId);
    };
    if (!allowed()) return '';
    const url = await (noteId == null ? store.assetUrl(assetId) : store.sketchImageUrl(noteId, assetId));
    return IMAGE_HEADER.test(url) && allowed() ? url : '';
  });

  // 只在落点、原纸和图片都还有效时改归属。浮窗只能接收画板刚送到手的那一张。
  const stickerOffers = new WeakMap();
  ipcMain.handle('town:sticker', async (event, data) => {
    const win = ownWindow(event);
    if (!win || !data || typeof store.sticker !== 'function') return imageChanged;
    const { action, owner, workDate, sticker, noteId } = data;
    const current = () => {
      if (win.isDestroyed() || ownWindow(event) !== win) return false;
      const view = snapshot(win);
      return !!owner && view.accountEditable && owner === view.accountName && workDate === view.viewDate &&
        (action === 'read' || (!closing && !win.folded && !win.flyingHome && sameImageDay(view, data)));
    };
    if (!current()) return imageChanged;
    const input = { action, owner, workDate };
    if (action === 'read') {
      if (typeof data.art !== 'string' || !USER_ART.test(data.art)) return imageChanged;
      input.art = data.art;
    } else if (action === 'upload') {
      if (!validImageData(data.mime, data.data) || typeof data.name !== 'string') {
        return { ok: false, error: '请选一张 8 MB 以内的 PNG、JPEG、WebP 或 GIF 图片' };
      }
      Object.assign(input, { mime: data.mime, name: data.name.slice(0, 120), data: data.data });
    } else {
      if (!sticker || !board || board.isDestroyed() || !sameImageDay(snapshot(), data)) return imageChanged;
      const { version, ...shape } = sticker;
      if (!Number.isSafeInteger(version) || version < 0 || !validSticker(shape)) return imageChanged;
      const source = snapshot().stickers?.find(s => s.id === sticker.id && s.version === sticker.version);
      if (action === 'place') {
        if (win !== board || ((sticker.version || data.remove) && !source)) return imageChanged;
        Object.assign(input, { sticker, remove: data.remove === true });
      } else if (action === 'offer') {
        if (win !== board || !source || !board.isVisible()) return imageChanged;
        const cursor = screen.getCursorScreenPoint();
        for (const [id, target] of [...floats].sort((a, b) => b[1].paperOrder - a[1].paperOrder)) {
          if (target.isDestroyed() || !target.isVisible() || target.isMinimized?.()) continue;
          const paper = paperRect(target);
          const x = cursor.x - paper.x, y = cursor.y - paper.y;
          if (x < 0 || y < 0 || x >= paper.width || y >= paper.height) continue;
          if (!imagePaper(target, id, data)) break;
          const token = crypto.randomUUID();
          stickerOffers.set(target, { token, id: source.id, expires: Date.now() + 30000 });
          target.webContents.send('town:sketch-sticker', { id, token, sticker: source, x, y, owner, workDate });
          return { ok: true };
        }
        return { ok: false, error: '请把贴纸放到展开的涂鸦板上' };
      } else if (action === 'move') {
        const paper = imagePaper(win, noteId, data);
        if (!paper || paper.body !== data.original || typeof data.body !== 'string' || data.body.length > 190000 ||
            typeof data.toBoard !== 'boolean') return imageChanged;
        Object.assign(input, { noteId, original: paper.body, body: data.body, toBoard: data.toBoard, sticker });
        if (data.toBoard) {
          const point = boardPoint(screen.getCursorScreenPoint());
          if (!point || board.isMinimized?.()) return { ok: false, error: '请把贴纸放到今天的大画板上' };
          // 同窗已按松手瞬间的抓点换算过，跨窗才需要按桌面指针换成画板坐标。
          const x = win === board ? sticker.x : point.x - sticker.w / 2;
          const y = win === board ? sticker.y : point.y - sticker.h / 2;
          input.sticker = { ...sticker, x: Math.max(0, Math.min(boardViewport.width - sticker.w, Math.round(x))),
            y: Math.max(8, Math.min(20000, Math.round(y))) };
        } else {
          if (!source || !board.isVisible() || board.isMinimized?.()) return imageChanged;
          if (win !== board) {
            const offer = stickerOffers.get(win);
            if (!offer || offer.token !== data.token || offer.id !== source.id || offer.expires < Date.now()) return imageChanged;
            stickerOffers.delete(win);
          }
        }
      } else return imageChanged;
    }
    const result = await store.sticker(input);
    return current() ? result : imageChanged;
  });

  const photoOffers = new WeakMap();
  async function movePicture(event, data, toBoard) {
    const win = ownWindow(event);
    if (!data || !board || board.isDestroyed() || !board.isVisible() || board.isMinimized?.() ||
        closing || !sameImageDay(snapshot(), data) || typeof data.assetId !== 'string' || !NOTE_ID.test(data.assetId) ||
        typeof data.body !== 'string' || data.body.length > 190000) return imageChanged;
    const paper = imagePaper(win, data.id, data);
    if (!paper || paper.body !== data.original) return imageChanged;
    const move = { noteId: data.id, assetId: data.assetId, owner: data.owner, workDate: data.workDate,
      original: paper.body, body: data.body, toBoard };
    if (toBoard) {
      const point = boardPoint(screen.getCursorScreenPoint());
      if (!point || !sketchPicture(paper, data.assetId) || sketchPicture(data, data.assetId)) return { ok: false };
      // 第一次从纸内取出时，与直接放进画板的相纸一样。已有的样式、批注在本地存储层恢复。
      const width = 240, height = 260;
      const x = Math.max(0, Math.min(boardViewport.width - width, Math.round(point.x - width / 2)));
      const y = Math.max(8, Math.round(point.y - height / 2));
      const look = data.look || {};
      move.placement = { x, y, width, height, size: 100, rot: 0, labelDate: data.workDate,
        frame: ['sage-tape', 'terracotta-tape', 'yellow-tape', 'blue-tape', 'pink-tape'].includes(look.frame) ? look.frame : 'sage-tape',
        tapeLayout: ['top-left', 'top-right', 'sides'].includes(look.tapeLayout) ? look.tapeLayout : 'top',
        tapeCount: look.tapeCount === 2 ? 2 : 1 };
    } else {
      if (!sketchPicture(data, data.assetId) || !snapshot().items.some(row => row.kind === 'photo' &&
          row.id === data.assetId && row.day === data.workDate)) return imageChanged;
      if (win !== board) {
        const offer = photoOffers.get(win);
        if (!offer || offer.token !== data.token || offer.assetId !== data.assetId || offer.expires < Date.now()) return imageChanged;
        photoOffers.delete(win);
      }
    }
    const target = board;
    const result = await store.moveSketchImage(move);
    if (result?.ok && toBoard && win !== target && target === board && !target.isDestroyed() && sameImageDay(snapshot(), data)) {
      target.webContents.send('town:focus', data.assetId);
    }
    return result;
  }
  ipcMain.handle('town:sketch-image-in', (event, data) => movePicture(event, data, false));
  ipcMain.handle('town:sketch-image-out', (event, data) => movePicture(event, data, true));

  // 大画板向抽出的草图送原图。目标窗口和坐标都由主进程按松手位置判断。
  ipcMain.handle('town:offer-photo', async (event, data) => {
    const sender = board;
    const valid = () => {
      if (!sender || sender.isDestroyed() || sender !== board || !sender.isVisible() || sender.isMinimized?.()
          || ownWindow(event) !== sender || closing) return false;
      const state = snapshot();
      return sameImageDay(state, data) && state.items.some(row => row.kind === 'photo' && row.id === data.assetId && row.day === data.workDate);
    };
    if (!valid()) return { ok: false };
    const cursor = screen.getCursorScreenPoint();
    for (const [id, win] of [...floats].sort((a, b) => b[1].paperOrder - a[1].paperOrder)) {
      if (win.isDestroyed() || !win.isVisible() || win.isMinimized?.()) continue;
      const paper = paperRect(win);
      const x = cursor.x - paper.x, y = cursor.y - paper.y;
      if (x < 0 || y < 0 || x >= paper.width || y >= paper.height) continue;
      if (!imagePaper(win, id, data)) return { ok: false };
      const url = await store.assetUrl(data.assetId);
      if (!IMAGE_HEADER.test(url) || !valid() || !imagePaper(win, id, data)
          || !win.isVisible() || win.isMinimized?.()) return { ok: false };
      const token = crypto.randomUUID();
      photoOffers.set(win, { token, assetId: data.assetId, expires: Date.now() + 30000 });
      win.webContents.send('town:sketch-photo', { id, token, assetId: data.assetId, url, x, y, owner: data.owner, workDate: data.workDate });
      return { ok: true };
    }
    return { ok: false };
  });
  // 原图框里的「洗一张出来」：系统另存为，存的是原文件的字节，不压缩、不转格式。
  // 两个窗口共用一条保存队列。只在本次运行记住文件夹，跨目录、账号和重启共用本机日序号。
  let developDir = '';
  let photoSequence = photoCopies.initial;
  let photoQueue = Promise.resolve();
  function saveOriginal(win, item, read, valid) {
    photoQueue = photoQueue.then(() => saveCopy(win, item, read, valid)).catch(() => ({ ok: false }));
    return photoQueue;
  }
  async function saveCopy(win, item, read, valid) {
    if (!dialog || !valid()) return { ok: false };
    const url = await read();
    const head = IMAGE_HEADER.exec(url);
    if (!head || !valid()) return { ok: false };
    const mime = head[1], ext = IMAGE_EXT[mime];
    const today = () => photoDay(photoCopies.now?.() ?? new Date());
    let day = today();
    let number = photoSequence?.day === day && Number.isSafeInteger(photoSequence.number) && photoSequence.number > 0
      ? photoSequence.number : 0;
    const nextName = () => originalFileName(item.name, day, mime, ++number, photoText);
    const dir = developDir || downloads || '';
    let name = nextName();
    while (await (photoCopies.exists || photoExists)(path.join(dir, name))) name = nextName();
    if (!valid()) return { ok: false };
    const choice = await dialog.showSaveDialog(win, {
      title: photoText('photo.develop'), defaultPath: path.join(dir, name),
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
    });
    if (choice.canceled || !choice.filePath) return { ok: true, canceled: true };
    const destination = path.dirname(choice.filePath);
    const custom = path.basename(choice.filePath) !== name;
    const saveDay = today();
    if (day !== saveDay) { day = saveDay; number = 0; name = nextName(); }
    const bytes = Buffer.from(url.slice(head[0].length), 'base64');
    while (valid()) {
      // 确认后先留号再落盘。即便断电也不复用已发序号，取消和换号则完全不写。
      if (!Number.isSafeInteger(number)) return { ok: false };
      photoSequence = { day, number };
      photoCopies.save?.(photoSequence);
      const file = custom ? choice.filePath : path.join(destination, name);
      const suffix = path.extname(file).toLowerCase();
      const target = suffix === '.' + ext || (ext === 'jpg' && suffix === '.jpeg') ? file : file + '.' + ext;
      try {
        // 不能用允许替换目标的 writeDurable。换目录或确认期间被占位时只顺延默认名，手填名冲突则报错。
        await (photoCopies.write || fsp.writeFile)(target, bytes, { flag: 'wx', flush: true });
        developDir = destination;
        return { ok: true };
      } catch (error) {
        if (custom || error.code !== 'EEXIST') throw error;
        name = nextName();
      }
    }
    return { ok: false };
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

  // 从选路径开始独占，避免连点打开两个另存为对话框。CLI 和桌面共用离屏绘制额度。
  let exporting = false;
  async function exportSketch(options) {
    if (exporting) throw Error('已有涂鸦板正在导出，请稍后再试');
    exporting = true;
    try { return await drawSketch({ BrowserWindow, store, ...options }); }
    finally { exporting = false; }
  }
  const failed = errorCode => ({ ok: false, errorCode });
  ipcMain.handle('town:export-sketch', async (event, id, body, language) => {
    const win = ownWindow(event);
    if (!win || !dialog || typeof id !== 'string' || typeof body !== 'string') return failed('changed');
    if (exporting || composing.has(id)) return { ok: false, busy: true };
    const state = snapshot(win);
    const item = imagePaper(win, id, null, state);
    if (!item || item.body !== body) return failed('changed');
    const locale = language === 'en' ? 'en' : 'zh-CN';
    const ownerId = store.photoOwner?.();
    const check = () => {
      const next = snapshot(win);
      const live = imagePaper(win, id, null, next);
      if (ownWindow(event) !== win || next.templateScope !== state.templateScope ||
          next.accountName !== state.accountName || ownerId !== store.photoOwner?.() || !live || live.day !== item.day ||
          live.body !== body || live.width !== item.width || live.height !== item.height ||
          ['unsaved', 'conflict'].includes(live.status) || composing.has(id)) throw Error('涂鸦板已变化');
    };
    const progress = (phase, done = 0, total = 0) => {
      check();
      win.webContents.send('town:sketch-progress', { id, phase, done, total });
    };
    exporting = true;
    try {
      check();
      const sheet = JSON.parse(body);
      const title = String(sheet.title || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '').trim().slice(0, 48);
      const stem = item.day + (title ? '-' + title : '');
      const { canceled, filePath } = await dialog.showSaveDialog(win, {
        title: doodleText(locale, 'sketchTools.exportImage'),
        defaultPath: path.join(developDir || downloads || '', stem + '.png'),
        filters: [{ name: 'PNG', extensions: ['png'] }],
      });
      if (canceled || !filePath) return { ok: false, canceled: true };
      if (!/\.png$/i.test(filePath)) return failed('failed');
      check();
      const height = DoodleTemplates.canvasHeight(sheet, item.height);
      const scale = 2;
      const onRows = (done, total) => progress('render', done, total);
      onRows(0, height * scale);
      const { png } = await drawSketch({ BrowserWindow, store, item, owner: state.accountName, scale, locale, check, onRows });
      progress('write');
      await writeFile(filePath, png);
      developDir = path.dirname(filePath);
      return { ok: true, name: path.basename(filePath) };
    } catch {
      try { check(); } catch { return failed('changed'); }
      return failed('failed');
    } finally { exporting = false; }
  });

  // isFront：小镇或知识库拿着焦点（更新器据此多等一会儿再自动装）。
  return {
    show, stop, shutdown, beginPetDrag, finishDrag,
    isVisible: () => opening ? opening.wanted : !!board?.isVisible() && !hiding,
    isFront: frontFocused,
    // 照片墙和知识库有各自的编辑窗口，不能只凭面板已保存就关掉它们。
    readyForUpgrade: () => !opening && !closing && !drag && !pull && !exporting && !rolloverPending &&
      !composing.size && ![photoWall.window(), kbWindow.window()].some(w => w && !w.isDestroyed() && w.isVisible()) &&
      [board, ...floats.values()].every(w => !w || w.isDestroyed() || (readyRenderers.has(w) && !crashedWindows.has(w))),
    boardLoaded: () => !!board && !board.isDestroyed() && readyRenderers.has(board) && !crashedWindows.has(board),
    getBoard: () => board,
    paperWidth: () => Math.floor(boardViewport?.width || fitBoardBounds(readBounds?.(), screen).width - 128),
    // 用小镇已有的滚动位置，不唤起窗口，也不主动翻页。
    paperViewport: () => boardViewport && board?.isVisible() && !closing
      ? { top: Math.ceil(boardViewport.scrollTop), height: Math.floor(boardViewport.height) } : null,
    footprint,
    floatBounds,
    floatPaper,
    canEditPaper: id => !floats.has(id) && !composing.has(id) && !drag && rendererReadyToClose(board, id).then(r => r === true),
    refreshBoard: broadcast,
    openKb,
    openPhotos,
    confirmPhotoPurge: photoWall.confirmPurge,
    confirmPhotoCleanup: photoWall.confirmCleanup,
    confirmStickerDelete: photoWall.confirmStickerDelete,
    exportSketch,
    refreshPhotos: photoWall.refresh,
    canOpenKb: () => !!snapshot().accountEditable,
    flushForUpgrade: () => flush(undefined, true),
    flush,
  };
}

module.exports = { createTown, fitPosition, fitBoardBounds, originalFileName, COLORS, TAPE_COLORS, DRINK_COLORS, WATER_COLOR, SKETCH_COLOR, FLOAT_PAD };
