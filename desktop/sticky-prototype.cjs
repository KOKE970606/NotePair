// M1 隔离交互样例：只写 userData/sticky-m1.json，不连接日记服务。
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const COLORS = ['#fff0ad', '#f8dce1', '#dfead6', '#e4dff3', '#dcecf4'];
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
    color: COLORS.includes(raw.color) ? raw.color : COLORS[0],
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

function createStickyPrototype({ BrowserWindow, ipcMain, screen, root, onExit, now = () => new Date() }) {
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
  const floats = new Map();
  let saveTimer = null;
  let drag = null;
  let lastError = '';
  let serial = items.length;
  let today = dayKey(now());
  let viewDate = today;
  const composing = new Set();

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

  function snapshot() {
    return { items, detached: [...floats.keys()], error: lastError, today, viewDate, historyDates: [...new Set(items.map(item => item.day))].filter(day => day < today).sort().reverse() };
  }
  function broadcast() {
    for (const win of [board, ...floats.values()]) {
      if (win && !win.isDestroyed()) win.webContents.send('sticky-m1:state', snapshot());
    }
  }
  function changed() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(persist, 180);
    broadcast();
  }
  function ownWindow(event) {
    if (event.senderFrame !== event.sender.mainFrame) return null;
    return [board, ...floats.values()].find(win => win && !win.isDestroyed() && event.sender === win.webContents) || null;
  }
  function itemForWindow(win, id) {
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
    if (!board || board.isDestroyed()) {
      if (!visible) return;
      const area = screen.getPrimaryDisplay().workArea;
      board = new BrowserWindow({ ...options(), width: Math.min(1000, area.width), height: Math.min(740, area.height), minWidth: Math.min(620, area.width), minHeight: Math.min(460, area.height), title: '豆豆熊 · 便利贴体验' });
      attachGuards(board);
      board.loadFile(path.join(__dirname, 'sticky-prototype.html'));
      board.once('ready-to-show', () => { if (board && !board.isDestroyed()) board.show(); });
      board.on('close', event => { event.preventDefault(); finishDrag(); persist(); board.hide(); });
      board.on('closed', () => { board = null; });
    } else if (visible) { board.show(); board.focus(); }
    else { finishDrag(); persist(); board.hide(); }
  }
  function add(data = {}) {
    checkDay();
    if (items.length >= 200) throw new Error('样例最多放 200 张，请先整理一些');
    const index = serial++;
    const item = cleanItem({ ...data, id: crypto.randomUUID(), day: today,
      x: data.x ?? 56 + (index % 3) * 70, y: data.y ?? 48 + (index % 4) * 55,
      color: COLORS[Math.floor(Math.random() * COLORS.length)],
    });
    if (!item) throw new Error('这张图片暂时无法加入');
    items.push(item);
    changed();
    return item;
  }
  function detach(item, point, { focus = true } = {}) {
    if (floats.has(item.id)) return floats.get(item.id);
    const area = screen.getDisplayNearestPoint(point).workArea;
    const size = { width: Math.min(Math.round(item.width), area.width), height: Math.min(Math.round(item.height), area.height) };
    const win = new BrowserWindow({ ...options(), ...size, ...fitPosition(point, size, area), resizable: false, maximizable: false, minimizable: false, skipTaskbar: true, alwaysOnTop: true, title: '豆豆熊 · 桌面便利贴' });
    floats.set(item.id, win);
    attachGuards(win);
    win.loadFile(path.join(__dirname, 'sticky-prototype.html'), { query: { note: item.id } });
    win.once('ready-to-show', () => {
      if (win.isDestroyed()) return;
      if (!drag) { win.show(); win.focus(); win.webContents.send('sticky-m1:focus', item.id); }
      else win.showInactive();
    });
    // Alt+F4 也只回收，不提供整贴删除。
    win.on('close', event => { event.preventDefault(); recycle(item.id); });
    win.on('closed', () => { floats.delete(item.id); broadcast(); });
    broadcast();
    return win;
  }
  function recycle(id) {
    const win = floats.get(id);
    if (!win) return;
    if (drag?.id === id) finishDrag();
    floats.delete(id);
    composing.delete(id);
    if (!win.isDestroyed()) win.destroy();
    persist();
    broadcast();
  }
  function finishDrag() {
    if (!drag) return;
    const current = drag;
    drag = null;
    clearInterval(current.timer);
    clearTimeout(current.timeout);
    const win = floats.get(current.id);
    if (win && !win.isDestroyed()) {
      const area = screen.getDisplayMatching(win.getBounds()).workArea;
      const pos = fitPosition(win.getBounds(), win.getBounds(), area);
      win.setPosition(pos.x, pos.y);
      win.show(); win.focus();
      win.webContents.send('sticky-m1:focus', current.id);
    }
    persist();
    broadcast();
  }
  function startDrag(id, source, offset = { x: 20, y: 14 }) {
    finishDrag();
    const item = items.find(row => row.id === id);
    if (!item || item.kind !== 'note') return;
    const start = screen.getCursorScreenPoint();
    const original = { x: item.x, y: item.y };
    drag = { id, source, start, original, offset, timer: null };
    drag.timer = setInterval(() => {
      if (!drag) return;
      const cursor = screen.getCursorScreenPoint();
      if (!floats.has(id) && board && !board.isDestroyed()) {
        const b = board.getBounds();
        if (cursor.x < b.x || cursor.y < b.y || cursor.x > b.x + b.width || cursor.y > b.y + b.height) {
          item.x = original.x; item.y = original.y;
          detach(item, { x: cursor.x - offset.x, y: cursor.y - offset.y }, { focus: false });
        }
      }
      const win = floats.get(id);
      if (win && !win.isDestroyed()) win.setPosition(Math.round(cursor.x - offset.x), Math.round(cursor.y - offset.y));
    }, 16);
    // Lost pointer capture/renderer failure cannot leave a forever-moving window.
    drag.timeout = setTimeout(() => finishDrag(), 60_000);
  }
  function beginPetDrag() {
    const cursor = screen.getCursorScreenPoint();
    const item = add();
    startDrag(item.id, 'pet');
    detach(item, { x: cursor.x - 20, y: cursor.y - 14 }, { focus: false });
  }
  function stop() {
    finishDrag();
    for (const id of [...floats.keys()]) recycle(id);
    if (board && !board.isDestroyed()) board.hide();
    persist();
  }
  function shutdown() {
    stop();
    clearInterval(dayTimer);
    if (board && !board.isDestroyed()) board.destroy();
  }
  function checkDay() {
    const next = dayKey(now());
    if (next === today || drag || composing.size) return;
    for (const id of [...floats.keys()]) recycle(id);
    today = next; viewDate = next;
    changed();
  }
  const dayTimer = setInterval(checkDay, 10_000);
  dayTimer.unref?.();

  ipcMain.handle('sticky-m1:get', event => ownWindow(event) ? snapshot() : null);
  ipcMain.handle('sticky-m1:add', (event, data) => {
    if (!board || ownWindow(event) !== board || viewDate !== today) return null;
    return add(data);
  });
  ipcMain.on('sticky-m1:patch', (event, patch) => {
    const win = ownWindow(event);
    const item = win && patch && itemForWindow(win, patch.id);
    if (!item) return;
    const allow = win === board ? ['html', 'x', 'y', 'width', 'height', 'color'] : ['html'];
    const next = { ...item };
    for (const key of allow) if (Object.hasOwn(patch, key)) next[key] = patch[key];
    const clean = cleanItem(next);
    if (clean) { Object.assign(item, clean); changed(); }
  });
  ipcMain.on('sticky-m1:remove', (event, id) => {
    if (!board || ownWindow(event) !== board || !itemForWindow(board, id)) return;
    items = items.filter(item => item.id !== id); changed();
  });
  ipcMain.on('sticky-m1:recycle', (event, id) => {
    if (floats.has(id) && ownWindow(event) === floats.get(id)) recycle(id);
  });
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
  ipcMain.on('sticky-m1:drag-end', event => { if (ownWindow(event)) finishDrag(); });
  ipcMain.on('sticky-m1:hide', event => { if (board && ownWindow(event) === board) show(false); });
  ipcMain.on('sticky-m1:exit', event => { if (board && ownWindow(event) === board) { stop(); onExit(); } });
  ipcMain.on('sticky-m1:view', (event, date) => {
    if (!board || ownWindow(event) !== board || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date > today) return;
    viewDate = date; broadcast();
  });
  ipcMain.on('sticky-m1:composition', (event, data) => {
    const win = ownWindow(event);
    if (!win || !data || !itemForWindow(win, data.id)) return;
    if (data.active) composing.add(data.id); else { composing.delete(data.id); checkDay(); }
  });

  return { show, stop, shutdown, beginPetDrag, finishDrag, persist, checkDay, isVisible: () => !!board?.isVisible() };
}

module.exports = { createStickyPrototype, cleanItem, fitPosition, COLORS, imageSource, dayKey };
