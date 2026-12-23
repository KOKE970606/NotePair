// 桌面收纳盒只存在这台电脑上：按本机指纹隔开，不上主机、不跨设备、不进整理。
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { writeTextSync } = require('./atomic-file.cjs');
const { COLORS, THEME_ICONS } = require('./tray-box-physics.cjs');

const TRAY_COLORS = COLORS.map(({ id }) => id);
const TRAY_ICONS = THEME_ICONS.map(({ id }) => id);
const TRAY_ICON_NAMES = Object.fromEntries(THEME_ICONS.map(({ id, name }) => [id, name]));

const FINGERPRINT = /^[a-z0-9-]{8,64}$/;
const DEFAULT_ICON = 'work';
const DEFAULT_COLOR = 'butter';

function readJson(file) {
  try {
    // 坏字节若被静默换成替代字符，图标路径也会随下一次保存被改写。
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(file)));
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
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

/** 整份校验，避免下次保存时把没能读出的盒子或图标永久抹掉。 */
function loadBoxes(file, fingerprint) {
  const raw = readJson(file);
  if (raw === undefined) return [];
  if (!raw || raw.fingerprint !== fingerprint || !Array.isArray(raw.boxes)) {
    throw new Error('收纳盒配置或本机指纹不符');
  }
  return checkedBoxes(raw.boxes);
}

function checkedBoxes(boxes) {
  const seenIds = new Set();
  const seenKeys = new Set();
  for (const box of boxes) {
    if (!box || typeof box.id !== 'string' || !box.id.trim() || seenIds.has(box.id)
      || !sanitizeTitle(box.title) || !TRAY_ICONS.includes(box.icon) || !TRAY_COLORS.includes(box.color)
      || !Number.isFinite(box.x) || !Number.isFinite(box.y)
      || !Number.isInteger(box.cols) || box.cols < 2 || !Number.isInteger(box.rows) || box.rows < 2
      || !Array.isArray(box.items) || box.cols * box.rows < box.items.length) {
      throw new Error('收纳盒记录无效或重复');
    }
    seenIds.add(box.id);
    for (const entry of box.items) {
      const cleaned = sanitizeItem(entry);
      if (!cleaned.ok || entry.key !== cleaned.item.key || seenKeys.has(entry.key)
        || typeof entry.name !== 'string' || typeof entry.isVirtual !== 'boolean') {
        throw new Error('收纳盒图标记录无效或重复');
      }
      seenKeys.add(entry.key);
    }
  }
  return boxes;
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

  let keycount = null;
  try { keycount = readJson(path.join(userDataDir, 'keycount.json')); } catch { /* 计数器配置损坏不影响收纳盒 */ }
  const device = keycount && typeof keycount.device === 'string' ? keycount.device : '';
  let fingerprint = FINGERPRINT.test(device) ? device : '';
  if (saved !== undefined) {
    // 沿用已有计数器标识时也不覆盖损坏的指纹文件。
    if (fingerprint) return fingerprint;
    throw new Error('收纳盒本机指纹无效');
  }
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
  const onError = opts.onError || ((error) => console.error('收纳盒配置读写失败', error.code || error.name));
  let fingerprint = null;
  let file = null;
  let boxes = [];
  let loadFailed = false;
  try {
    fingerprint = opts.fingerprint && FINGERPRINT.test(opts.fingerprint)
      ? opts.fingerprint
      : resolveDeviceFingerprint(userDataDir, opts);
    file = path.join(userDataDir, 'desktop-tray', `${fingerprint}.json`);
    boxes = loadBoxes(file, fingerprint);
  } catch (error) {
    // 配置读取失败时暂停收纳，保留原桌面和原件，其他窗口照常启动。
    loadFailed = true;
    onError(error);
  }

  function storageFailure(extra) {
    return { ok: false, reason: 'storage', ...extra };
  }

  function save(next) {
    if (loadFailed) return false;
    try {
      writeTextSync(file, JSON.stringify({ fingerprint, boxes: next }));
      boxes = next;
      return true;
    } catch (error) {
      onError(error);
      return false;
    }
  }

  function replaceBox(next) {
    return save(boxes.map((box) => box.id === next.id ? next : box));
  }

  function find(id) {
    return boxes.find((box) => box.id === id) || null;
  }

  function listBoxes() {
    return boxes.map(clone);
  }

  // 批量整理在副本上完成。整份通过与启动时相同的校验后，只写一次。
  function saveArrangement(next) {
    if (loadFailed || !save(checkedBoxes(clone(next)))) throw Error('收纳配置无法保存，未调整盒子');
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
    if (!save([...boxes, box])) return storageFailure();
    return { ok: true, box: clone(box) };
  }

  function updateBox(id, patch) {
    if (loadFailed) return storageFailure();
    const current = find(id);
    if (!current) return { ok: false, reason: 'missing' };
    const next = patch || {};
    const box = { ...current };
    if (Object.prototype.hasOwnProperty.call(next, 'title')) {
      const cleaned = sanitizeTitle(next.title);
      if (!cleaned) return { ok: false, reason: 'title' };
      box.title = cleaned;
    }
    const size = planCapacity(box, next, box.items.length);
    if (size.ok === false) return { ok: false, reason: 'capacity', minSlots: size.minSlots };
    if (Object.prototype.hasOwnProperty.call(next, 'icon')) box.icon = pickIcon(next.icon, box.icon);
    if (Object.prototype.hasOwnProperty.call(next, 'color')) box.color = pickColor(next.color, box.color);
    if (typeof next.x === 'number' && Number.isFinite(next.x)) box.x = next.x;
    if (typeof next.y === 'number' && Number.isFinite(next.y)) box.y = next.y;
    box.cols = size.cols;
    box.rows = size.rows;
    if (!replaceBox(box)) return storageFailure();
    return { ok: true, box: clone(box) };
  }

  function putItem(boxId, raw, slotIdx) {
    return putItems(boxId, [raw], slotIdx);
  }

  // 一次粘贴只写一次布局，按剪贴板顺序一起入盒。
  function putItems(boxId, entries, slotIdx) {
    if (loadFailed) return storageFailure();
    const target = boxes.findIndex((box) => box.id === boxId);
    if (target < 0) return { ok: false, reason: 'missing' };
    if (!Array.isArray(entries) || !entries.length) return { ok: false, reason: 'item' };
    const incoming = new Map();
    for (const entry of entries) {
      const cleaned = sanitizeItem(entry);
      if (!cleaned.ok) return { ok: false, reason: cleaned.reason };
      incoming.set(cleaned.item.key, cleaned.item);
    }
    const next = boxes.map((box) => ({ ...box, items: box.items.filter((entry) => !incoming.has(entry.key)) }));
    const dest = next[target];
    let index = dest.items.length;
    if (slotIdx != null && Number.isInteger(slotIdx)) index = Math.max(0, Math.min(dest.items.length, slotIdx));
    dest.items = dest.items.slice(0, index).concat([...incoming.values()], dest.items.slice(index));
    while (dest.items.length > dest.cols * dest.rows) dest.rows += 1;
    if (!save(next)) return storageFailure();
    return { ok: true, box: clone(dest) };
  }

  function renameItem(boxId, itemKey, raw) {
    if (loadFailed) return storageFailure();
    const box = find(boxId);
    if (!box) return { ok: false, reason: 'missing' };
    const index = box.items.findIndex((item) => item.key === itemKey);
    if (index < 0) return { ok: false, reason: 'item' };
    const cleaned = sanitizeItem(raw);
    if (!cleaned.ok) return { ok: false, reason: cleaned.reason };
    if (boxes.some(other => other.items.some((item, at) =>
      (other !== box || at !== index) && item.key === cleaned.item.key))) return { ok: false, reason: 'item' };
    const next = { ...box, items: box.items.slice() };
    next.items[index] = cleaned.item;
    // 调用前原件已经改名。即使配置盘暂时不可写，本次会话也不能把新建的旧名文件收入盒内。
    if (!replaceBox(next)) {
      boxes = boxes.map(current => current === box ? next : current);
      return storageFailure({ updated: true });
    }
    return { ok: true, box: clone(next) };
  }

  function removeItem(boxId, itemKey) {
    if (loadFailed) return storageFailure({ removed: null, box: null });
    const box = find(boxId);
    if (!box) return { removed: null, box: null };
    const index = box.items.findIndex((item) => item.key === itemKey);
    if (index < 0) return { removed: null, box: clone(box) };
    const removed = box.items[index];
    const next = { ...box, items: box.items.slice() };
    next.items.splice(index, 1);
    if (!replaceBox(next)) return storageFailure({ removed: null, box: clone(box) });
    return { removed: clone(removed), box: clone(next) };
  }

  function dissolveBox(boxId) {
    const unchanged = { releasedItems: [], remainingCount: boxes.length };
    if (loadFailed) return storageFailure(unchanged);
    const current = find(boxId);
    if (!current) return { ok: false, ...unchanged };
    if (!save(boxes.filter((box) => box.id !== boxId))) {
      return storageFailure(unchanged);
    }
    return { ok: true, releasedItems: current.items.map(clone), remainingCount: boxes.length };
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
    saveArrangement,
    readable: !loadFailed,
    getBox,
    createBox,
    updateBox,
    putItem,
    putItems,
    renameItem,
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
