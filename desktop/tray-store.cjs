// 桌面收纳盒只存在这台电脑上：按本机指纹隔开，不上主机、不跨设备、不进整理。
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { writeTextSync } = require('./atomic-file.cjs');

/** 跟样子稿里的玻璃色、主题大图同一套名字。 */
const TRAY_COLORS = [
  'butter', 'mint', 'sky', 'apricot', 'lilac',
  'obsidian', 'midnight', 'rose', 'crimson', 'frost',
];
const TRAY_ICONS = ['game', 'work', 'draw', 'web', 'code', 'music', 'galaxy', 'ai', 'blackhole'];
const TRAY_ICON_NAMES = {
  game: '游戏',
  work: '办公',
  draw: '画图',
  web: '网页',
  code: '代码',
  music: '音乐',
  galaxy: '日常',
  ai: '灵感',
  blackhole: '杂物',
};

const FINGERPRINT = /^[a-z0-9-]{8,64}$/;
const DEFAULT_ICON = 'work';
const DEFAULT_COLOR = 'butter';

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function readMachineGuid() {
  if (process.platform !== 'win32') return '';
  try {
    const out = execFileSync('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'], {
      encoding: 'utf8',
      windowsHide: true,
    });
    const match = /MachineGuid\s+REG_SZ\s+(\S+)/i.exec(out);
    return match ? match[1].trim() : '';
  } catch {
    return '';
  }
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function defaultTitle(icon) {
  return `${TRAY_ICON_NAMES[icon] || TRAY_ICON_NAMES[DEFAULT_ICON]}盒子`;
}

/** 标题 1～10 个字。空的或太长都不收，交给调用方决定用默认名还是拒绝。 */
function sanitizeTitle(title) {
  if (typeof title !== 'string') return null;
  const text = title.trim();
  const length = [...text].length;
  if (length < 1 || length > 10) return null;
  return text;
}

function pickIcon(icon, fallback) {
  return TRAY_ICONS.indexOf(icon) >= 0 ? icon : fallback;
}

function pickColor(color, fallback) {
  return TRAY_COLORS.indexOf(color) >= 0 ? color : fallback;
}

/**
 * 新的列和行。没写的那一边保持原样。
 * 只把盒子改窄（或只改矮）时装不下，就顺着另一边加格；
 * 列和行都写死了还是装不下，拒绝缩小。
 * 成功返回 { cols, rows }，失败返回 { ok:false, reason:'capacity', minSlots }。
 */
function planCapacity(current, patch, itemCount) {
  const given = (key) => {
    if (!patch || !Object.prototype.hasOwnProperty.call(patch, key)) return null;
    const value = patch[key];
    if (typeof value !== 'number' || !Number.isFinite(value)) return null;
    return Math.max(2, Math.floor(value));
  };
  const colsGiven = given('cols');
  const rowsGiven = given('rows');
  let cols = colsGiven == null ? Math.max(2, Math.floor(current.cols) || 2) : colsGiven;
  let rows = rowsGiven == null ? Math.max(2, Math.floor(current.rows) || 2) : rowsGiven;
  const need = itemCount > 0 ? itemCount : 0;
  if (cols * rows >= need) return { cols, rows };
  if (colsGiven != null && rowsGiven == null) {
    rows = Math.max(rows, Math.ceil(need / cols));
    return { cols, rows };
  }
  if (rowsGiven != null && colsGiven == null) {
    cols = Math.max(cols, Math.ceil(need / rows));
    return { cols, rows };
  }
  if (colsGiven == null && rowsGiven == null) {
    while (cols * rows < need) rows += 1;
    return { cols, rows };
  }
  return { ok: false, reason: 'capacity', minSlots: need };
}

/** 图标是平的一条记录。带着 items 说明想把盒子套进盒子，直接拒绝。 */
function sanitizeItem(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, reason: 'item' };
  if (Object.prototype.hasOwnProperty.call(raw, 'items')) return { ok: false, reason: 'nested' };
  const key = typeof raw.key === 'string' ? raw.key.trim() : '';
  const parsePath = typeof raw.parsePath === 'string' ? raw.parsePath : '';
  if (!key || key.length > 128 || /[\r\n]/.test(key)) return { ok: false, reason: 'item' };
  if (!parsePath || parsePath.length > 1024) return { ok: false, reason: 'item' };
  let name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name) name = parsePath;
  if ([...name].length > 200) name = [...name].slice(0, 200).join('');
  return {
    ok: true,
    item: { key, parsePath, name, isVirtual: raw.isVirtual === true },
  };
}

function repairBox(raw, seenIds) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id) return null;
  if (seenIds.has(raw.id)) return null;
  const icon = pickIcon(raw.icon, DEFAULT_ICON);
  const color = pickColor(raw.color, DEFAULT_COLOR);
  const title = sanitizeTitle(raw.title) || defaultTitle(icon);
  const items = [];
  const seenKeys = new Set();
  if (Array.isArray(raw.items)) {
    for (const entry of raw.items) {
      const cleaned = sanitizeItem(entry);
      if (!cleaned.ok || seenKeys.has(cleaned.item.key)) continue;
      seenKeys.add(cleaned.item.key);
      items.push(cleaned.item);
    }
  }
  const size = planCapacity(
    { cols: raw.cols, rows: raw.rows },
    {},
    items.length,
  );
  return {
    id: raw.id,
    title,
    icon,
    color,
    x: typeof raw.x === 'number' && Number.isFinite(raw.x) ? raw.x : 80,
    y: typeof raw.y === 'number' && Number.isFinite(raw.y) ? raw.y : 80,
    cols: size.cols,
    rows: size.rows,
    items,
  };
}

/**
 * 本机指纹。已经写在 tray-device.json 里的直接用；
 * 否则沿用旁边 keycount.json 的 device；再没有就用机器号加计算机名做出一串，并加一点随机。
 */
function resolveDeviceFingerprint(userDataDir, opts) {
  const options = opts || {};
  const file = path.join(userDataDir, 'tray-device.json');
  const saved = readJson(file);
  const current = saved && typeof saved.fingerprint === 'string' ? saved.fingerprint : '';
  if (FINGERPRINT.test(current)) return current;

  const keycount = readJson(path.join(userDataDir, 'keycount.json'));
  const device = keycount && typeof keycount.device === 'string' ? keycount.device : '';
  let fingerprint = FINGERPRINT.test(device) ? device : '';
  if (!fingerprint) {
    const machineId = options.machineId || readMachineGuid();
    const material = `${machineId}\n${os.hostname()}`;
    const head = crypto.createHash('sha256').update(material).digest('hex').slice(0, 16);
    const salt = crypto.randomBytes(4).toString('hex');
    fingerprint = `${head}${salt}`;
  }
  writeTextSync(file, JSON.stringify({ fingerprint }));
  return fingerprint;
}

function createTrayStore(opts) {
  const userDataDir = opts.userDataDir;
  const fingerprint = opts.fingerprint && FINGERPRINT.test(opts.fingerprint)
    ? opts.fingerprint
    : resolveDeviceFingerprint(userDataDir, opts);
  const file = path.join(userDataDir, 'desktop-tray', `${fingerprint}.json`);

  function load() {
    const raw = readJson(file);
    const boxes = [];
    const seenIds = new Set();
    if (raw && Array.isArray(raw.boxes)) {
      for (const entry of raw.boxes) {
        const box = repairBox(entry, seenIds);
        if (!box) continue;
        seenIds.add(box.id);
        boxes.push(box);
      }
    }
    const seenKeys = new Set();
    for (const box of boxes) {
      box.items = box.items.filter((item) => {
        if (seenKeys.has(item.key)) return false;
        seenKeys.add(item.key);
        return true;
      });
    }
    return boxes;
  }

  const boxes = load();

  function save() {
    writeTextSync(file, JSON.stringify({ fingerprint, boxes }));
  }

  function find(id) {
    return boxes.find((box) => box.id === id) || null;
  }

  function listBoxes() {
    return boxes.map(clone);
  }

  function getBox(id) {
    const box = find(id);
    return box ? clone(box) : null;
  }

  function createBox(input) {
    const spec = input || {};
    const icon = pickIcon(spec.icon, DEFAULT_ICON);
    const color = pickColor(spec.color, DEFAULT_COLOR);
    const title = sanitizeTitle(spec.title) || defaultTitle(icon);
    const size = planCapacity({ cols: 3, rows: 2 }, {
      ...(Object.prototype.hasOwnProperty.call(spec, 'cols') ? { cols: spec.cols } : {}),
      ...(Object.prototype.hasOwnProperty.call(spec, 'rows') ? { rows: spec.rows } : {}),
    }, 0);
    const ids = new Set(boxes.map((box) => box.id));
    let id = '';
    do { id = crypto.randomBytes(6).toString('hex'); } while (ids.has(id));
    const box = {
      id,
      title,
      icon,
      color,
      x: typeof spec.x === 'number' && Number.isFinite(spec.x) ? spec.x : 80,
      y: typeof spec.y === 'number' && Number.isFinite(spec.y) ? spec.y : 80,
      cols: size.cols,
      rows: size.rows,
      items: [],
    };
    boxes.push(box);
    save();
    return { ok: true, box: clone(box) };
  }

  function updateBox(id, patch) {
    const box = find(id);
    if (!box) return { ok: false, reason: 'missing' };
    const next = patch || {};
    let title = box.title;
    if (Object.prototype.hasOwnProperty.call(next, 'title')) {
      const cleaned = sanitizeTitle(next.title);
      if (!cleaned) return { ok: false, reason: 'title' };
      title = cleaned;
    }
    const size = planCapacity(box, next, box.items.length);
    if (size.ok === false) return { ok: false, reason: 'capacity', minSlots: size.minSlots };
    box.title = title;
    if (Object.prototype.hasOwnProperty.call(next, 'icon')) box.icon = pickIcon(next.icon, box.icon);
    if (Object.prototype.hasOwnProperty.call(next, 'color')) box.color = pickColor(next.color, box.color);
    if (typeof next.x === 'number' && Number.isFinite(next.x)) box.x = next.x;
    if (typeof next.y === 'number' && Number.isFinite(next.y)) box.y = next.y;
    box.cols = size.cols;
    box.rows = size.rows;
    save();
    return { ok: true, box: clone(box) };
  }

  function putItem(boxId, raw, slotIdx) {
    const box = find(boxId);
    if (!box) return { ok: false, reason: 'missing' };
    const cleaned = sanitizeItem(raw);
    if (!cleaned.ok) return { ok: false, reason: cleaned.reason };
    const item = cleaned.item;
    for (const other of boxes) other.items = other.items.filter((entry) => entry.key !== item.key);
    const dest = find(boxId);
    let index = dest.items.length;
    if (slotIdx != null && Number.isInteger(slotIdx)) index = Math.max(0, Math.min(dest.items.length, slotIdx));
    dest.items.splice(index, 0, item);
    while (dest.items.length > dest.cols * dest.rows) dest.rows += 1;
    save();
    return { ok: true, box: clone(dest) };
  }

  function removeItem(boxId, itemKey) {
    const box = find(boxId);
    if (!box) return { removed: null, box: null };
    const index = box.items.findIndex((item) => item.key === itemKey);
    if (index < 0) return { removed: null, box: clone(box) };
    const removed = box.items[index];
    box.items.splice(index, 1);
    save();
    return { removed: clone(removed), box: clone(box) };
  }

  function dissolveBox(boxId) {
    const index = boxes.findIndex((box) => box.id === boxId);
    if (index < 0) return { ok: false, releasedItems: [], remainingCount: boxes.length };
    const releasedItems = boxes[index].items.map(clone);
    boxes.splice(index, 1);
    save();
    return { ok: true, releasedItems, remainingCount: boxes.length };
  }

  /** 已经被任意盒子收走的图标不再铺回桌面。同一把钥匙只留第一次出现的那条。 */
  function looseDesktopItems(allDesktopItems) {
    if (!Array.isArray(allDesktopItems)) return [];
    const taken = new Set();
    for (const box of boxes) for (const item of box.items) taken.add(item.key);
    const seen = new Set();
    const loose = [];
    for (const item of allDesktopItems) {
      if (!item || typeof item.key !== 'string' || !item.key) continue;
      if (taken.has(item.key) || seen.has(item.key)) continue;
      seen.add(item.key);
      loose.push(item);
    }
    return loose;
  }

  return {
    fingerprint,
    file,
    listBoxes,
    getBox,
    createBox,
    updateBox,
    putItem,
    removeItem,
    dissolveBox,
    looseDesktopItems,
  };
}

module.exports = {
  TRAY_COLORS,
  TRAY_ICONS,
  TRAY_ICON_NAMES,
  resolveDeviceFingerprint,
  planCapacity,
  sanitizeItem,
  sanitizeTitle,
  createTrayStore,
};
