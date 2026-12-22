// 本机 AI 只拿到可见名称、类型和编号。桌面路径、图标与收纳配置都留在主进程。
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { TRAY_ICONS, TRAY_COLORS, sanitizeTitle, sanitizeItem, planCapacity } = require('./tray-store.cjs');
const { windowSize } = require('./tray-box-physics.cjs');

function displayName(item) {
  return path.win32.basename(item.name || item.parsePath).replace(/[\x00-\x1f]/g, ' ');
}

async function itemInfo(item, missing = false) {
  const filename = path.win32.basename(item.parsePath);
  const name = displayName(item);
  let type = 'unknown', ext = '';
  if (item.isVirtual) type = 'system';
  else if (!missing) {
    ext = path.win32.extname(filename).toLowerCase();
    if (['.lnk', '.url'].includes(ext)) type = 'shortcut';
    else if (/^[a-z]:[\\/]/i.test(item.parsePath)) {
      try {
        const stat = await fs.promises.lstat(item.parsePath);
        type = stat.isDirectory() ? 'folder' : stat.isFile() ? 'file' : 'unknown';
        if (type === 'folder') ext = '';
      } catch { /* 刚下载或已移走，不能确定类型 */ }
    }
  }
  return { key: item.key, name, type, ext, ...(missing ? { missing: true } : {}) };
}

function fields(obj, allow) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj) || Object.keys(obj).some(k => !allow.includes(k)))
    throw Error('收纳方案字段有误，只能指定盒子和桌面项目编号');
}

// 新盒按实际容量找空位。已有盒子的位置、配色与内部顺序由用户决定。
function place(box, areas, others, loose) {
  const rects = others.map(b => ({ x: b.x, y: b.y, ...windowSize(b) })).concat(loose);
  const { width, height } = windowSize(box);
  for (const area of areas) {
    const xs = [...new Set([area.x + 12, ...rects.map(r => r.x + r.width + 12)])].sort((a, b) => a - b);
    const ys = [...new Set([area.y + 28, ...rects.map(r => r.y + r.height + 36)])].sort((a, b) => a - b);
    for (const y of ys) for (const x of xs) {
      if (x < area.x || y < area.y + 24 || x + width > area.x + area.width || y + height > area.y + area.height) continue;
      if (rects.every(r => r.x >= x + width + 12 || x >= r.x + r.width + 12 ||
          r.y >= y + height + 36 || y >= r.y + r.height + 36)) return { x, y };
    }
  }
  throw Error('新盒找不到足够的空位，请减少本次收纳的数量或先挪开一些盒子');
}

function planChanges(raw, boxes, entries, areas, icons) {
  let plan;
  try { plan = JSON.parse(raw); } catch { throw Error('请提供 JSON 收纳方案'); }
  fields(plan, ['create', 'move', 'dissolve']);
  const { create = [], move = [], dissolve = [] } = plan;
  if (![create, move, dissolve].every(Array.isArray) || create.length > 32) throw Error('方案请用数组，一次最多新建 32 个盒子');
  const byId = new Map(boxes.map(b => [b.id, b]));
  const owners = new Map(boxes.flatMap(b => b.items.map(item => [item.key, b.id])));
  const removed = new Set(dissolve);
  if (removed.size !== dissolve.length || dissolve.some(id => !byId.has(id))) throw Error('解散的盒子不存在或重复');
  const next = boxes.filter(b => !removed.has(b.id));
  const fresh = [], moved = new Set(), changes = [];
  const titles = new Set(next.map(b => b.title));
  for (const spec of create) {
    fields(spec, ['ref', 'title', 'icon', 'color']);
    const { ref, icon = 'work', color = 'butter' } = spec;
    const title = sanitizeTitle(spec.title);
    if (typeof ref !== 'string' || !/^@[a-zA-Z0-9_-]{1,32}$/.test(ref) || byId.has(ref)) throw Error('新盒请用不同的临时编号，例如 @work');
    if (!title || /[\x00-\x1f]/.test(title) || titles.has(title)) throw Error('新盒名字请用 1 到 10 个字，不和其他盒子重名');
    if (!TRAY_ICONS.includes(icon) || !TRAY_COLORS.includes(color)) throw Error('请使用已有的盒子图标和颜色');
    const box = { id: crypto.randomBytes(6).toString('hex'), title, icon, color, cols: 3, rows: 2, items: [] };
    titles.add(title);
    byId.set(ref, box);
    fresh.push(box);
  }
  for (const group of move) {
    fields(group, ['keys', 'to']);
    const { keys, to } = group;
    if (!Array.isArray(keys) || !keys.length || (to !== null && (!byId.has(to) || removed.has(to))))
      throw Error('请指定项目编号与有效目标盒，移出用 null');
    for (const key of keys) {
      const item = entries.get(key), from = owners.get(key) || null;
      if (!item || moved.has(key) || from === to) throw Error('项目不存在、重复或已经在该位置，请重新核对清单');
      moved.add(key);
      const dest = byId.get(to);
      changes.push({ key, from, to: dest?.id ?? null, name: displayName(item) });
      if (dest) dest.items.push(item);
    }
  }
  if (!fresh.length && !changes.length && !removed.size) throw Error('没有要调整的项目');
  for (const id of removed) {
    for (const item of byId.get(id).items) {
      if (!moved.has(item.key)) changes.push({ key: item.key, name: displayName(item), from: id, to: null });
    }
  }
  for (const box of [...next, ...fresh]) {
    box.items = box.items.filter(item => owners.get(item.key) !== box.id || !moved.has(item.key));
    Object.assign(box, planCapacity(box, {}, box.items.length));
  }
  const taken = new Set([...next, ...fresh].flatMap(b => b.items.map(i => i.key)));
  const loose = icons.filter(i => !taken.has(i.key));
  for (const box of fresh) {
    Object.assign(box, place(box, areas, next, loose));
    next.push(box);
  }
  return { next, changes, created: fresh.map(({ id, title, icon, color }) => ({ id, title, icon, color })), dissolved: dissolve };
}

function trayPlanner({ store, enumerate, areas, point, updateStage }) {
  let pending;
  return async function organize(input, owner, check) {
    if (!store.readable) throw Error('收纳配置无法读取，请先检查桌面收纳盒');
    const apply = input.command === 'tray apply';
    if (apply && (!pending || pending.id !== input.id || pending.owner !== owner || Date.now() >= pending.expires))
      throw Error('方案不存在、已过期或已执行，请重新预览');
    const entries = new Map();
    let all;
    try { all = await enumerate(); } catch { throw Error('无法读取桌面清单，请稍后重试'); }
    check();
    for (const row of all) {
      const { item } = sanitizeItem(row);
      if (!item || entries.has(item.key)) throw Error('桌面项目编号无效或重复，暂不整理');
      entries.set(item.key, item);
    }
    const boxes = store.listBoxes(), screens = areas();
    const icons = all.map(i => ({ key: i.key, ...point(i), width: 78, height: 92 }));
    const ordered = icons.sort((a, b) => a.key.localeCompare(b.key)).map(icon => [icon, entries.get(icon.key)]);
    const version = crypto.createHash('sha256').update(JSON.stringify([owner, boxes, screens, ordered])).digest('hex').slice(0, 24);
    if (input.command === 'tray list') {
      const loose = store.looseDesktopItems([...entries.values()]);
      const listed = await Promise.all(boxes.map(async ({ id, title, icon, color, items }) => ({ id, title, icon, color,
        items: await Promise.all(items.map(i => itemInfo(entries.get(i.key) || i, !entries.has(i.key)))) })));
      const free = await Promise.all(loose.map(i => itemInfo(i)));
      check();
      return { version, icons: TRAY_ICONS, colors: TRAY_COLORS, boxes: listed, loose: free };
    }
    if (version !== (apply ? pending.version : input.version)) throw Error('桌面或盒子有变化，请重新运行 tray list 和 tray plan');
    if (!apply) {
      const { next, ...summary } = planChanges(input.data, boxes, entries, screens, icons);
      const id = crypto.randomBytes(16).toString('hex');
      pending = { id, owner, version, next, summary, expires: Date.now() + 600000 };
      return { preview: true, id, ...summary, boxCount: next.length };
    }
    const { next, summary } = pending;
    pending = null;
    store.saveArrangement(next);
    let refreshed = false;
    try { refreshed = await updateStage(all, summary.changes, next.length); } catch { /* 收纳已保存，不能让调用方误以为需要重放 */ }
    return { applied: true, ...summary, boxCount: next.length, refreshed,
      ...(!refreshed ? { warning: '收纳已保存，桌面显示未能刷新，请检查桌面或重启 NotePair，不要重复执行' } : {}) };
  };
}

module.exports = { trayPlanner };
