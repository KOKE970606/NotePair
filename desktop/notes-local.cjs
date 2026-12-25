// 正式便利贴存储：本机可靠暂存 + 按贴串行的服务提交队列；不建窗口，由小镇窗口呈现。
// 正式内容的权威是主机 SQLite；本机只保留可恢复的未提交稿与操作队列，不写 M1 的 sticky-m1.json。
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
// 纸色、胶带色、饮品色、编号和星的格式、正文上限：见 note-kinds.cjs。
const { COLORS, TAPE_COLORS, WATER_COLOR, PLAIN_TEA_COLOR, DRINK_COLORS, DRINK_KEYS, SKETCH_COLOR, CLIP_COLOR, NOTE_ID, STAR_KEY, BODY_MAX } = require('./note-kinds.cjs');
const { LocalNoteStore, hostKeyOf, USER_ID } = require('./local-note-store.cjs');
const { PhotoCache } = require('./photo-cache.cjs');
const { validCaption, matchesCaption } = require('./photo-caption.cjs');
const { validSticker, USER_ART } = require('./pen-sketch.cjs');
const { copyStickerId } = require('./doodle-templates.js');
const { writeDurable } = require('./atomic-file.cjs');
const { IMAGE_MAX_BYTES, IMAGE_EXT, detectImageMime } = require('./image-format.cjs');

const dailyPlanId = date => `daily-plan-${date}`;
// 用过的水、茶每天各自在老位置摆回一排。按种类和日期固定编号，两台电脑不会各摆一排。
const DAILY_WATER = { key: 'water', color: WATER_COLOR, width: 380 };
const DAILY_DRINKS = [
  DAILY_WATER,
  { key: 'plaintea', color: PLAIN_TEA_COLOR, width: 240 },
];
const dailyDrinkId = (key, date) => `${key}-${date}`;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const LIMITS = { x: [0, 20_000], y: [0, 20_000], width: [220, 760], height: [180, 940], z: [0, 100_000] };
const SKETCH_LIMITS = { width: [460, 1080], height: [280, 20_000] };
const DEFAULT_ZONE = 'Asia/Singapore';
// 没登录时的提示；登录成功后要清掉，不能留到登录以后。
const LOGIN_HINT = '请先登录';
const isLoginHint = message => message === LOGIN_HINT || String(message || '').startsWith('登录已失效');

const clampInt = (value, [min, max], fallback) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(Math.min(max, Math.max(min, n))) : fallback;
};

function dayKeyInZone(date, timeZone) {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const get = (t) => parts.find((p) => p.type === t)?.value ?? '';
    return `${get('year')}-${get('month')}-${get('day')}`;
  } catch {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }
}

function validTimeZone(value, fallback) {
  if (typeof value !== 'string' || !value) return fallback;
  try { return new Intl.DateTimeFormat('en', { timeZone: value }).resolvedOptions().timeZone; }
  catch { return fallback; }
}

function cleanPlacement(raw = {}) {
  const p = raw && typeof raw === 'object' ? raw : {};
  if (p.color === CLIP_COLOR) return {
    x: 0, y: clampInt(p.y, LIMITS.y, 0), width: 220, height: 180, color: CLIP_COLOR, z: clampInt(p.z, LIMITS.z, 0),
  };
  const sketch = p.color === SKETCH_COLOR;
  const color = COLORS.includes(p.color) || TAPE_COLORS.includes(p.color) || DRINK_COLORS.includes(p.color) || sketch ? p.color : COLORS[0];
  return {
    x: clampInt(p.x, LIMITS.x, 60),
    y: clampInt(p.y, LIMITS.y, 60),
    width: clampInt(p.width, sketch ? SKETCH_LIMITS.width : LIMITS.width, sketch ? 640 : 300),
    height: clampInt(p.height, sketch ? SKETCH_LIMITS.height : LIMITS.height, sketch ? 420 : 270),
    color,
    z: clampInt(p.z, LIMITS.z, 0),
  };
}

function cleanAssetPlacement(raw = {}) {
  const p = raw || {};
  const label = (value, max) => typeof value === 'string' ? value.replace(/[\r\n<>]/g, '').slice(0, max) : '';
  return {
    x: clampInt(p.x, LIMITS.x, 60), y: clampInt(p.y, LIMITS.y, 60),
    width: clampInt(p.width, [20, 2000], 240), height: clampInt(p.height, [20, 2000], 260),
    size: clampInt(p.size, [10, 500], 100), rot: clampInt(p.rot, [-360, 360], 0),
    frame: ['sage-tape', 'daisy', 'terracotta-tape', 'yellow-tape', 'blue-tape', 'pink-tape'].includes(p.frame) ? p.frame : '',
    tapeLayout: ['top-left', 'top-right', 'sides'].includes(p.tapeLayout) ? p.tapeLayout : 'top',
    tapeCount: p.tapeCount === 2 ? 2 : 1,
    labelDate: label(p.labelDate, 40),
    labelText: cleanBody(p.labelText).replace(/\r\n?/g, '\n').replace(/</g, '＜').replace(/>/g, '＞'),
  };
}

// 初次从涂鸦板取出时套上拍立得。原本就是相纸的图记得自己的大小、角度、胶带和批注。
function photoAtDrop(asset, drop) {
  const old = asset.placement;
  const first = asset.rowVersion === 1 && !old.frame && !old.labelDate && !old.labelText;
  const next = first ? cleanAssetPlacement(drop) : { ...old };
  if (!old.frame) {
    next.frame = drop.frame;
    next.tapeLayout = drop.tapeLayout;
    next.tapeCount = drop.tapeCount;
    next.labelDate = old.labelDate || asset.workDate;
  }
  next.labelText = old.labelText;
  next.x = Math.max(0, drop.x + (drop.width - next.width) / 2);
  next.y = Math.max(8, drop.y + (drop.height - next.height) / 2);
  return cleanAssetPlacement(next);
}

function assetDirty(record) {
  if (record.purged) return false;
  return !record.uploaded || !!record.change || record.noteId !== record.syncedNoteId || (record.noteId == null && (
    record.deleted !== record.syncedDeleted || JSON.stringify(record.placement) !== JSON.stringify(record.syncedPlacement)
  ));
}

function cleanBody(value) { return typeof value === 'string' ? value.slice(0, BODY_MAX) : ''; }

function sketchSheet(body) {
  try {
    const sheet = JSON.parse(body);
    if (sheet?.kind === 'sketch' && sheet.v === 1 && Array.isArray(sheet.shapes) && Array.isArray(sheet.edges)) return sheet;
  } catch { /* 旧稿照原样交给主机判断。 */ }
  return null;
}

const sketchImages = sheet => sheet ? sheet.shapes.filter(shape => shape?.kind === 'image') : [];

// 保留排版和「不加入整理」，星和自动接力只跟着原件。贴纸拖出时按实例认领，连线一起换号。
function copyPaperBody({ body, formatVersion, placement }, images) {
  const sketch = placement.color === SKETCH_COLOR;
  if (!sketch && formatVersion === 1) return body;
  const data = sketch ? sketchSheet(body) : JSON.parse(body);
  if (!data || (!sketch && (data.version !== 2 || data.images?.length))) return null;
  const marks = sketch ? data : data.marks;
  if (marks) {
    delete marks.star;
    delete marks.starNote;
    delete marks.autoCarry;
  }
  if (sketch) {
    const stickers = new Map();
    for (const shape of data.shapes) {
      if (shape.kind === 'image') {
        if (!images.has(shape.assetId)) images.set(shape.assetId, crypto.randomUUID());
        shape.assetId = images.get(shape.assetId);
      } else if (shape.kind === 'sticker') {
        const next = copyStickerId(shape);
        stickers.set(shape.id, next);
        shape.id = next;
      }
    }
    for (const edge of data.edges) {
      if (stickers.has(edge.fromId)) edge.fromId = stickers.get(edge.fromId);
      if (stickers.has(edge.toId)) edge.toId = stickers.get(edge.toId);
    }
  }
  return JSON.stringify(data);
}

const STICKER_MAX = IMAGE_MAX_BYTES;

function stickerMime(bytes) {
  return detectImageMime(bytes, STICKER_MAX);
}

const stickerArt = row => typeof row?.art === 'string' && USER_ART.test(row.art) &&
  typeof row.name === 'string' && row.name.length <= 160 && !!row.name.trim();
const boardStickers = (rows, library) => Array.isArray(rows) && rows.every(row => validSticker(row, library, true));

// 离线新纸可能在第一次提交时已有插图。先建纸，保留其余图形与笔迹，原稿仍在 desired。
function createBody({ body, placement }) {
  if (placement.color !== SKETCH_COLOR) return body;
  const sheet = sketchSheet(body);
  const images = sketchImages(sheet);
  if (!images.length) return body;
  const ids = new Set(images.map(shape => shape.id));
  sheet.shapes = sheet.shapes.filter(shape => shape?.kind !== 'image');
  sheet.edges = sheet.edges.filter(edge => !ids.has(edge?.fromId) && !ids.has(edge?.toId));
  return JSON.stringify(sheet);
}

/** 缺版本的本机旧稿可读；有版本的记录以版本字段为准。 */
function bodyFormatVersion(body, version) {
  if (version === 1 || version === 2) return version;
  if (typeof body !== 'string' || !body.trimStart().startsWith('{')) return 1;
  try { return JSON.parse(body)?.version === 2 ? 2 : 1; } catch { return 1; }
}

/** 把正文拆成「字 + 除星以外的格式 + 图片」，用来比两份正文是不是只差星。 */
function withoutStars(body, version) {
  const format = bodyFormatVersion(body, version);
  if (format === 1) return { text: String(body ?? ''), marks: { hl: {}, fold: [], pri: [], autoCarry: false, skipReview: false, copySign: '' }, images: [] };
  try {
    const raw = JSON.parse(body);
    return {
      text: String(raw.text ?? ''),
      marks: {
        hl: raw.marks?.hl ?? {},
        fold: raw.marks?.fold ?? [],
        pri: raw.marks?.pri ?? [],
        autoCarry: !!raw.marks?.autoCarry,
        skipReview: !!raw.marks?.skipReview,
        copySign: raw.marks?.copySign ?? '',
      },
      images: Array.isArray(raw.images) ? raw.images : [],
    };
  } catch { return null; }
}
function onlyStarsDiffer(before, beforeVersion, after, afterVersion) {
  const a = withoutStars(before, beforeVersion);
  const b = withoutStars(after, afterVersion);
  return !!a && !!b && JSON.stringify(a) === JSON.stringify(b);
}
// 旧板只允许改顶层的一颗星，不能借补星改模板、笔迹、图片或切换正文格式。
function onlySketchStarDiffers(before, after) {
  if (typeof after !== 'string' || after.length > BODY_MAX) return false;
  const a = sketchSheet(before), b = sketchSheet(after);
  if (!a || !b || (b.starNote !== undefined && (typeof b.starNote !== 'string' || !STAR_KEY.test(b.starNote)))) return false;
  delete a.starNote;
  delete b.starNote;
  return JSON.stringify(a) === JSON.stringify(b);
}

const samePlacement = (a, b) =>
  !!a &&
  !!b &&
  a.x === b.x &&
  a.y === b.y &&
  a.width === b.width &&
  a.height === b.height &&
  a.color === b.color &&
  a.z === b.z;

function hydrate(raw) {
  if (!raw || !NOTE_ID.test(String(raw.noteId)) || !DATE.test(String(raw.workDate))) return null;
  if (typeof raw.ownerId !== 'string' || !USER_ID.test(raw.ownerId)) return null;
  const synced = raw.synced || {};
  const desired = raw.desired || {};
  const op = raw.op && typeof raw.op === 'object' && typeof raw.op.opId === 'string' ? raw.op : null;
  return {
    v: 1,
    noteId: raw.noteId,
    ownerId: raw.ownerId,
    workDate: raw.workDate,
    source: raw.source,
    created: raw.created === true,
    synced: {
      body: cleanBody(synced.body),
      formatVersion: bodyFormatVersion(synced.body, synced.formatVersion),
      placement: cleanPlacement(synced.placement),
      deleted: synced.deleted === true,
      contentRev: Number(synced.contentRev) || 0,
      rowVersion: Number(synced.rowVersion) || 0,
    },
    desired: {
      body: cleanBody(desired.body ?? synced.body),
      formatVersion: bodyFormatVersion(desired.body ?? synced.body, desired.formatVersion ?? (desired.body === undefined ? synced.formatVersion : undefined)),
      placement: cleanPlacement(desired.placement ?? synced.placement),
      deleted: (desired.deleted ?? synced.deleted) === true,
    },
    op: op
      ? {
          kind: String(op.kind || ''),
          opId: op.opId,
          body: typeof op.body === 'string' ? cleanBody(op.body) : undefined,
          formatVersion: typeof op.body === 'string' ? bodyFormatVersion(op.body, op.formatVersion) : undefined,
          placement: op.placement ? cleanPlacement(op.placement) : undefined,
          baseRev: Number(op.baseRev) || 0,
          baseRow: Number(op.baseRow) || 0,
        }
      : null,
    rejected: raw.rejected && typeof raw.rejected.sig === 'string' ? raw.rejected : null,
    conflict: raw.conflict && typeof raw.conflict === 'object' ? raw.conflict : null,
    persistFailed: false,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
  };
}

function recordFromServer(note, ownerId) {
  const placement = cleanPlacement(note.placement);
  const formatVersion = bodyFormatVersion(note.body, note.formatVersion);
  return {
    v: 1,
    noteId: note.noteId,
    ownerId,
    workDate: note.workDate,
    source: note.source,
    created: true,
    synced: {
      body: cleanBody(note.body),
      formatVersion,
      placement: { ...placement },
      deleted: note.deleted === true,
      contentRev: Number(note.contentRev) || 0,
      rowVersion: Number(note.rowVersion) || 0,
    },
    desired: { body: cleanBody(note.body), formatVersion, placement: { ...placement }, deleted: note.deleted === true },
    op: null,
    rejected: null,
    conflict: null,
    persistFailed: false,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * 正式便利贴主进程。
 * - 用户输入先落本机，拿到落盘回执后才显示“已暂存到本机”。
 * - 每张贴独立串行提交；同一次操作重试用同一 opId，不重复建贴或重复加修订。
 * - 401 停止补传并保留原账号分区；本机稿不会被旧服务响应覆盖。
 */
function createNotesDesktop({
  root,
  serverUrl,
  storeKey = serverUrl,
  interfaceLanguage,
  fetchImpl,
  nativeImage,
  now = () => new Date(),
  timezone = DEFAULT_ZONE,
  timeouts: userTimeouts = {},
}) {
  const local = new LocalNoteStore(root, storeKey);
  /** 知识库：主机说已经寄到的星的编号（看过的日子攒起来）。 */
  const kbSent = new Set();
  // 每个账号分开记水和茶的位置。撕掉今天哪一排，就只忘掉这一排。
  // 历史目录名，存着用户的本机稿，不改。
  const toolsFile = path.join(root, 'sticky-m2', 'tools.json');
  // 同一次命令可以同时记水和茶。共享首次读取，写入按顺序完成，避免只留下其中一排。
  let toolsRead, toolsCache;
  let toolsWrite = Promise.resolve();
  function readTools() {
    return toolsRead ??= fsp.readFile(toolsFile, 'utf8').then(raw => {
      const tools = JSON.parse(raw);
      return tools && typeof tools === 'object' && !Array.isArray(tools) ? tools : {};
    }).catch(() => ({})).then(tools => toolsCache = tools);
  }
  function rememberDailyDrink(record, keepHome = false) {
    const { ownerId, desired } = record;
    const { color, x, y } = desired.placement;
    const drink = DAILY_DRINKS.find(d => d.color === color);
    if (!drink || record.workDate !== today || !USER_ID.test(ownerId)) return;
    const deleted = desired.deleted;
    track(readTools().then(tools => {
      const mine = { ...tools[ownerId] };
      const home = mine[drink.key];
      if (deleted ? !home : (keepHome && home) || (home?.x === x && home?.y === y)) return;
      if (deleted) delete mine[drink.key];
      else mine[drink.key] = { x, y };
      tools[ownerId] = mine;
      return writeTools(tools);
    }));
  }
  function writeTools(tools) {
    toolsWrite = toolsWrite.then(async () => {
      await fsp.mkdir(path.dirname(toolsFile), { recursive: true });
      await writeDurable(toolsFile, JSON.stringify(tools));
    }).catch(() => { /* 记不下就算了：最多第二天不自动摆回、统计纸藏的饮品重开后又出来 */ });
    return toolsWrite;
  }
  /** 统计纸「今年」里藏起来的饮品：每个账号记一份，重开、翻往年都还藏着。next 为空时只读。 */
  async function hiddenDrinks(next) {
    const owner = user?.id;
    if (!owner || !USER_ID.test(owner)) return [];
    const tools = await readTools();
    if (next != null) {
      const list = Array.isArray(next) ? [...new Set(next.filter(key => DRINK_KEYS.includes(key)))] : [];
      const mine = { ...(tools[owner] || {}) };
      if (list.length) mine.hiddenDrinks = list; else delete mine.hiddenDrinks;
      tools[owner] = mine;
      await writeTools(tools);
    }
    const saved = tools[owner]?.hiddenDrinks;
    return Array.isArray(saved) ? saved.filter(key => DRINK_KEYS.includes(key)) : [];
  }
  function drinkHome(date, owner, { key, color }) {
    const home = toolsCache?.[owner]?.[key];
    if (stopped || user?.id !== owner || needsLogin || today !== date) return;
    if (!home || records.has(dailyDrinkId(key, date))) return;
    for (const r of records.values()) if (r.workDate === date && r.desired.placement.color === color) return;
    return home;
  }
  async function ensureDailyDrink(date, owner, drink) {
    const home = drinkHome(date, owner, drink);
    if (!home) return;
    const place = cleanPlacement({ ...home, width: drink.width, height: 180, color: drink.color, z: 0 });
    // 旧主机或其他设备可能已把副本摆在饮品原位。与熊 CLI 一样给水条右侧按钮留空。
    const drinkWidth = color => color === WATER_COLOR ? 440 : 380;
    const width = drinkWidth(drink.color), height = 96, gap = 22;
    const crosses = p => place.x < p.x + p.width && p.x < place.x + width;
    const live = r => r.workDate === date && !r.desired.deleted;
    const hits = p => crosses(p) && place.y < p.y + p.height && p.y < place.y + height;
    const obstacle = p => p.color === CLIP_COLOR ? { ...p, width: Infinity, height: 84 } : p;
    if ([...records.values()].some(r => live(r) && (r.source || r.desired.placement.color === CLIP_COLOR) &&
        hits(obstacle(r.desired.placement)))) {
      const { bounds } = await import('./pen-paper.mjs');
      if (drinkHome(date, owner, drink) !== home) return;
      const occupied = [...records.values()].filter(live).map(r => {
        const p = r.desired.placement;
        if (TAPE_COLORS.includes(p.color)) return { ...p, width: 240, height: 46 };
        if (DRINK_COLORS.includes(p.color)) return { ...p, width: drinkWidth(p.color), height };
        return obstacle(p);
      });
      // 先摆回的水条避让副本时，也要给随后摆回的茶留出原位。
      for (const other of DAILY_DRINKS) {
        if (other === drink) continue;
        const next = drinkHome(date, owner, other);
        if (next) occupied.push({ ...next, width: drinkWidth(other.color), height });
      }
      for (const a of visibleAssets(date)) occupied.push(bounds(a.placement, Infinity));
      for (const s of stickerShelf?.days.get(date) || []) occupied.push({ x: s.x, y: s.y, width: s.w, height: s.h });
      // 没有实时窗宽，只沿原列找离老位置最近的空档。整列满时等下次打开再补。
      let start = 0, best;
      const consider = y => {
        if (y <= LIMITS.y[1] && (best === undefined || Math.abs(y - place.y) < Math.abs(best - place.y))) best = y;
      };
      for (const p of occupied.filter(crosses).sort((a, b) => a.y - b.y)) {
        const end = Math.floor(p.y - gap - height);
        if (start <= end) consider(Math.max(start, Math.min(place.y, end)));
        start = Math.max(start, Math.ceil(p.y + p.height + gap));
      }
      consider(start);
      if (best === undefined) return;
      place.y = best;
    }
    await createLocalNote(dailyDrinkId(drink.key, date), date, place, { body: '', formatVersion: 1 });
  }
  const base = String(serverUrl || '').replace(/\/+$/, '');
  const call = fetchImpl || ((url, init) => fetch(url, init));
  const timeouts = {
    defaultMs: 15_000,
    uploadMs: 45_000,
    // 给订阅模型的 180 秒生成、用量核对和落盘留出时间。
    reviewMs: 210_000,
    ...userTimeouts,
  };
  const PERMANENT_4XX = new Set([400, 403, 413, 422]);
  const backoffDelay = (attempts) => Math.min(60_000, 6000 * (2 ** Math.min(4, Math.max(0, attempts - 1))));
  const desiredSig = (record) => crypto.createHash('sha1').update(JSON.stringify({
    b: record.desired.body,
    v: record.desired.formatVersion,
    p: record.desired.placement,
    // 创建请求没有删除字段。单独撕掉或撤销撕掉不应让已拒收的同一份内容重发。
    d: record.created && record.desired.deleted,
  })).digest('hex');
  const assetSig = (record) => crypto.createHash('sha1').update(JSON.stringify({
    n: record.noteId ?? null,
    p: record.placement,
    d: record.uploaded && record.deleted === true,
    u: record.uploaded === true,
  })).digest('hex');
  // 和发送队列共用同一套排序。撕掉尚未建好的纸仍须先建纸，删除标记不会改变创建请求。
  const opMatchesDesired = (op, record) => {
    const next = desiredOp(record);
    if (!next || next.kind !== op.kind) return false;
    if (next.placement && !samePlacement(op.placement, next.placement)) return false;
    if (next.kind === 'save' && next.baseRev !== op.baseRev) return false;
    if (next.kind === 'placement' && next.baseRow !== op.baseRow) return false;
    return next.body === op.body && next.formatVersion === op.formatVersion;
  };
  // 仅在主机明确拒收后重建上传快照。断线、超时仍复用原请求及其编号。
  function renewAssetCreate(record) {
    record.createPlacement = cleanAssetPlacement(record.placement);
    record.createNoteId = record.noteId ?? null;
    record.opId = crypto.randomUUID();
  }
  const assetOpMatchesCurrent = (record, sentCreating, sentOp, sentCreatePlacement, sentCreateNoteId) => {
    if (sentCreating) {
      return !record.uploaded
        && (record.noteId ?? null) === (sentCreateNoteId ?? null)
        && JSON.stringify(record.placement) === JSON.stringify(sentCreatePlacement);
    }
    if (!sentOp) return false;
    if (sentOp.kind === 'delete') return record.deleted === true && (record.noteId ?? null) === (record.syncedNoteId ?? null);
    if (sentOp.kind === 'restore') return record.deleted === false && (record.noteId ?? null) === (record.syncedNoteId ?? null);
    if (sentOp.kind === 'place') {
      const assocMatch = sentOp.association
        ? (sentOp.association.toBoard ? record.noteId == null : record.noteId === sentOp.association.noteId)
        : ((record.noteId ?? null) === (record.syncedNoteId ?? null) && record.deleted === record.syncedDeleted);
      return assocMatch && JSON.stringify(record.placement) === JSON.stringify(sentOp.placement);
    }
    return false;
  };

  let user = null;
  let templateScope = '';
  let firstPageDate = '', paperExtras, stickerSheets = false;
  let paperClips = false;
  let today = dayKeyInZone(now(), timezone);
  let viewDate = today;
  let needsLogin = false;
  let lastError = '';
  let lastSyncAt = '';
  let stopped = false;
  /** 每次显示/收起递增；晚到的收起不能把之后重新打开的窗口再藏一次。 */
  /** 上一次服务交互是否已确认过“会话身份没变”。断线/失败后先复核再补传，避免把 A 的稿发进 B 的会话。 */
  let identityChecked = false;
  let identityFlight = null;
  let identityEpoch = 0;
  const records = new Map();
  const historyDays = new Map();
  const writes = new Set();
  let dayQueue = null;
  let dayWrite = Promise.resolve();
  let dayRetry;
  const timers = new Map();
  const inFlight = new Map();
  const composing = new Set();
  /** 同一天的请求只采纳最后一轮；切账号、退出时使旧响应失效。 */
  const remoteReads = new Map();
  /** 本机图片记录：原图、opId 与上传状态都在这里，断线重开靠它恢复。 */
  const assetRecords = new Map();
  const assetTimers = new Map();
  const assetFlights = new Map();
  // 只约束原图上传。先写本机，等轮到它后再读取文件、构造请求。
  const uploadQueue = [];
  const uploadBudget = 2 * IMAGE_MAX_BYTES;
  let uploadBytes = 0;
  let uploading = 0;
  // 正在提交归属变化的涂鸦板和图片。两边一起确认之前，普通队列和刷新都不接管。
  const movingPictures = new Set();
  let stickerShelf = null;
  let stickerWrites = Promise.resolve();
  const photoCache = new PhotoCache({ root, host: hostKeyOf(storeKey), nativeImage });
  const photoKey = (owner, assetId) => `${owner}:${assetId}`;
  const purging = new Set();
  const captioning = new Set();
  const purged = new Map();
  // 主机确认身份后建立，退出或切号就作废。照片墙和涂鸦板请求都用它识别迟到的回执。
  let photoSession = null;
  let photoHistoryTimer;
  const listeners = new Set();
  let beforeDayRollover = null;
  let rolloverFlight = null;

  function setBeforeDayRollover(fn) {
    beforeDayRollover = typeof fn === 'function' ? fn : null;
  }

  const zoneToday = () => dayKeyInZone(now(), timezone);

  /**
   * 日界只换当前呈现：旧记录保留，正在组词时不打断。
   * 跨日不影响旧日队列继续补传（它们各自带着 work_date）。
   */
  function refreshToday({ respectComposing = false, next = zoneToday(), approved = false } = {}) {
    if (next === today) return false;
    if (respectComposing && (composing.size || writes.size
      || [...records.values()].some(record => record.persistFailed)
      || [...assetRecords.values()].some(record => record.persistFailed))) return false;
    if (respectComposing && !approved && beforeDayRollover && user && !needsLogin && !stopped) {
      queueMicrotask(() => { if (!stopped) void runDayCheck(); });
      return false;
    }
    today = next;
    if (viewDate < next) viewDate = next;
    lastError = '新的一天，昨天的便利贴已经收进历史';
    if (user && !stopped) {
      const owner = user.id;
      queueMicrotask(async () => {
        if (owner !== user?.id || today !== next || stopped) return;
        await loadToday(next);
        // 切日时先显示本机稿，主机带来的涂鸦板等副本到达后再刷新一次。
        if (owner === user?.id && today === next && viewDate === next && !needsLogin && !stopped) broadcast();
      });
    }
    return true;
  }

  function holdDay(key, active) {
    if (active) composing.add(key);
    else {
      composing.delete(key);
      if (refreshToday({ respectComposing: true })) broadcast();
    }
  }

  function track(promise) {
    writes.add(promise);
    void promise.finally(() => writes.delete(promise));
    return promise;
  }

  /**
   * 本机落盘：同一张贴的写入串行化，避免并发改名互相覆盖；
   * 每条写都已登记进 writes，收起/退出时能等它们完成。
   */
  function persist(record) {
    if (!user || record.ownerId !== user.id) return Promise.resolve(false);
    const run = async () => {
      try {
        await local.write(record.ownerId, record);
        if (record.persistFailed) {
          record.persistFailed = false;
          if (![...records.values()].some((row) => row.persistFailed)) persistError = '';
          broadcast();
        }
        return true;
      } catch {
        record.persistFailed = true;
        persistError = '本机暂存失败，这段字还没有可靠保存';
        broadcast();
        return false;
      }
    };
    const chained = (record.pendingWrite || Promise.resolve()).then(run, run);
    record.pendingWrite = chained;
    return track(chained);
  }
  let persistError = '';

  function isDirty(record) {
    if (clipRemoved(record)) return false;
    return (
      !record.created ||
      record.desired.body !== record.synced.body ||
      record.desired.formatVersion !== record.synced.formatVersion ||
      record.desired.deleted !== record.synced.deleted ||
      !samePlacement(record.desired.placement, record.synced.placement)
    );
  }

  // 快速撕掉、撤销、移动后再撕掉时，首次删除的回执可能最后才到。再次恢复后再提交中间的变化。
  function clipRemoved(record) {
    return record.created && record.desired.placement.color === CLIP_COLOR && record.synced.deleted && record.desired.deleted;
  }

  function statusOf(record) {
    if (!record) return 'saved';
    if (record.persistFailed) return 'unsaved';
    if (record.conflict) return 'conflict';
    return isDirty(record) ? 'local' : 'saved';
  }

  function view(record) {
    return {
      noteId: record.noteId,
      workDate: record.workDate,
      source: record.source,
      // 展示始终用本机想达到的内容：服务旧稿覆盖不了本机新稿。
      body: record.desired.body,
      formatVersion: record.desired.formatVersion,
      placement: record.desired.placement,
      deleted: record.desired.deleted,
      status: statusOf(record),
      syncing: !!record.op && !record.conflict && !record.persistFailed,
      contentRev: record.synced.contentRev,
      rowVersion: record.synced.rowVersion,
      conflict: record.conflict
        ? {
            latest: record.conflict.latest || null,
            revisions: record.conflict.revisions || [],
            at: record.conflict.at,
            deletedRemote: record.conflict.deletedRemote === true,
          }
        : null,
    };
  }

  /**
   * 收下图片：原图与操作信息先落本机，拿到本机回执后才回报“已暂存”。
   * 主机上传走同一 opId 的后台队列，断线、回执丢失或重启都能补传。
   */
  async function uploadImage(input = {}) {
    if (!user || needsLogin || stopped) return { ok: false, error: '请先登录同一账号后保存图片' };
    const assetId = String(input.assetId || '');
    if (!NOTE_ID.test(assetId)) return { ok: false, error: '图片标识无效' };
    if (purged.has(photoKey(user.id, assetId)) || purging.has(photoKey(user.id, assetId))) {
      return { ok: false, error: '这张相纸已移除' };
    }
    if (assetRecords.has(assetId) || records.has(assetId)) return { ok: false, error: '图片标识已使用' };
    if (input.noteId != null) {
      // 小镇可以停在历史页，今天的桌面涂鸦板仍可编辑。以所属纸的日期为准。
      const paper = records.get(input.noteId);
      if (!paper || paper.ownerId !== user.id || paper.desired.deleted || paper.desired.placement.color !== SKETCH_COLOR ||
          paper.workDate !== today || input.workDate !== paper.workDate) return { ok: false, error: '请在今天的涂鸦板上插入图片' };
    }
    const mime = String(input.mime || '');
    const ext = IMAGE_EXT[mime];
    if (!ext) return { ok: false, error: '只支持 PNG、JPEG、WebP 或 GIF' };
    const raw = String(input.data || '');
    let bytes;
    try {
      bytes = Buffer.from(raw, 'base64');
    } catch {
      return { ok: false, error: '图片数据读不出来' };
    }
    if (!bytes.length) return { ok: false, error: '图片数据是空的' };

    if (bytes.length > IMAGE_MAX_BYTES) return { ok: false, error: '图片超过 8 MB' };
    const record = newAssetRecord({ ...input, assetId, mime }, bytes);
    assetRecords.set(assetId, record);

    try {
      await persistAsset(record, bytes);
    } catch {
      if (assetRecords.get(assetId) === record) assetRecords.delete(assetId);
      return { ok: false, error: '本机暂存失败，图片没有收下；原文件仍在原处' };
    }
    if (assetRecords.get(assetId) !== record || needsLogin || stopped) return { ok: false, error: '登录账号已变化' };
    broadcast();
    // 先回本机回执，再尝试上传；失败也保留待传状态，由重试补上。
    void Promise.resolve(pumpAsset(assetId)).catch(() => {
      if (assetRecords.get(assetId) !== record) return;
      lastError = '图片已暂存在本机，稍后自动补传';
      broadcast();
      scheduleAsset(assetId, 4000);
    });
    return { ok: true, staged: true, assetId, url: `asset://${assetId}` };
  }

  function newAssetRecord(input, bytes) {
    const { assetId, mime } = input;
    const ext = IMAGE_EXT[mime];
    const placement = cleanAssetPlacement(input.placement);
    return {
      assetId,
      // 同一张图重试都用这个 opId，回执丢失不会产生重复资源。
      opId: crypto.randomUUID(),
      ownerId: user.id,
      noteId: input.noteId ?? null,
      createNoteId: input.noteId ?? null,
      syncedNoteId: input.noteId ?? null,
      workDate: DATE.test(String(input.workDate || '')) ? input.workDate : today,
      name: input.noteId == null ? String(input.name || 'image.png').slice(0, 158)
        : String(input.name || '').replace(/[<>\\/?%]|\.{2,}/g, '_').trim().slice(0, 158) || `image.${ext}`,
      mime,
      ext,
      placement,
      createPlacement: placement,
      syncedPlacement: placement,
      _uploadBytes: bytes.length,
      uploaded: false,
      deleted: false,
      syncedDeleted: false,
    };
  }

  /** 原图与元数据都写成功才算“已暂存到本机”。 */
  function persistAsset(record, bytes) {
    if (!user || record.ownerId !== user.id) return Promise.reject(new Error('身份不符'));
    const run = async () => {
      if (bytes) await local.writeAssetBytes(record.ownerId, record.assetId, bytes);
      await local.writeAssetRecord(record.ownerId, record);
      if (record.persistFailed) {
        record.persistFailed = false;
        broadcast();
      }
    };
    const chained = (record.pendingWrite || Promise.resolve()).then(run, run).catch(error => {
      record.persistFailed = true;
      broadcast();
      throw error;
    });
    record.pendingWrite = chained;
    writes.add(chained);
    void chained.catch(() => {}).finally(() => writes.delete(chained));
    return chained;
  }

  /** 补传一张图；同一 opId 重试，主机按回执幂等。 */
  function pumpAsset(assetId) {
    if (!user || needsLogin || stopped) return;
    const record = assetRecords.get(assetId);
    if (!record || record.ownerId !== user.id || record.conflict || movingPictures.has(record) || !assetDirty(record)) return;
    if (record.rejected) {
      if (record.rejected.sig === assetSig(record)) return;
      if (!record.uploaded) renewAssetCreate(record);
      record.rejected = null;
    }
    const pending = assetFlights.get(record);
    if (pending) return pending;
    const task = (record.uploaded ? sendAsset(record) : queueOriginal(record))
      .finally(() => assetFlights.delete(record));
    assetFlights.set(record, task);
    return task;
  }

  function admitOriginals() {
    while (uploadQueue.length && uploading < 4) {
      const next = uploadQueue[0];
      if (uploadBytes + next.size > uploadBudget) return;
      uploadQueue.shift();
      uploading++;
      uploadBytes += next.size;
      next.resolve(true);
    }
  }

  async function queueOriginal(record) {
    // 重开时不依赖额外元数据。未知大小的待传原图按桌面上限预留。
    const size = record._uploadBytes || IMAGE_MAX_BYTES;
    const admitted = await new Promise(resolve => {
      uploadQueue.push({ size, resolve });
      admitOriginals();
    });
    if (!admitted) return;
    try {
      if (stopped || needsLogin || user?.id !== record.ownerId || assetRecords.get(record.assetId) !== record) return;
      await sendAsset(record);
    } finally {
      uploading--;
      uploadBytes -= size;
      admitOriginals();
    }
  }

  async function sendAsset(record) {
    const { assetId } = record;
    if (!identityChecked && !(await verifyIdentity())) {
      scheduleAsset(assetId, 4000);
      return;
    }
    const current = () => user?.id === record.ownerId && !needsLogin && assetRecords.get(assetId) === record && !record.purged;
    if (!current() || stopped) return;
    const creating = !record.uploaded;
    if (creating && record.createNoteId != null) {
      const paper = records.get(record.createNoteId);
      if (!paper || paper.ownerId !== record.ownerId || paper.workDate !== record.workDate) return;
      // 主机只接收已有纸的附件。建纸回执丢失时，两条队列分别沿用自己的 opId。
      if (!paper.created) await pump(paper.noteId);
      if (!current() || stopped) return;
      if (!paper.created) {
        scheduleAsset(assetId, 4000);
        return;
      }
    }
    let operation = record.change;
    if (!creating && !operation) {
      const changedAssociation = record.noteId !== record.syncedNoteId;
      const kind = !changedAssociation && record.deleted !== record.syncedDeleted ? (record.deleted ? 'delete' : 'restore') : 'place';
      const association = changedAssociation ? { noteId: record.noteId ?? record.syncedNoteId, toBoard: record.noteId == null } : undefined;
      operation = { kind, opId: crypto.randomUUID(), baseRow: record.rowVersion, placement: record.placement, association };
      record.change = operation;
    }
    if (!(await persistAsset(record).then(() => true, () => false))) {
      scheduleAsset(assetId, 4000);
      return;
    }
    if (!current() || stopped) return;
    const sentCreating = creating;
    const sentOp = operation ? {
      ...operation,
      placement: operation.placement ? cleanAssetPlacement(operation.placement) : undefined,
      association: operation.association ? { ...operation.association } : undefined,
    } : null;
    const sentCreatePlacement = creating ? cleanAssetPlacement(record.createPlacement) : null;
    const sentCreateNoteId = creating ? (record.createNoteId ?? null) : null;
    const sentCreateOpId = creating ? record.opId : null;
    let result;
    let binarySession;
    try {
      if (creating) {
        const bytes = await local.readAssetBytes(record.ownerId, assetId);
        if (!bytes || !current() || stopped) return;
        const meta = {
          expectedOwnerId: record.ownerId,
          opId: sentCreateOpId, assetId, noteId: sentCreateNoteId, workDate: record.workDate,
          name: record.name, mime: record.mime, placement: sentCreatePlacement,
        };
        // 只在发送时选择传法。断线重开或主机换版后，仍用本机原件与同一份创建回执编号。
        let body;
        if (photoSession?.multipartAsset && !photoSession.binaryBlocked) {
          binarySession = photoSession;
          body = new FormData();
          body.set('meta', JSON.stringify(meta));
          body.set('file', new Blob([bytes], { type: record.mime }), 'asset');
        } else {
          body = { ...meta, data: bytes.toString('base64') };
        }
        result = await request('POST', '/api/notes/asset/create', body);
      } else {
        result = await request('POST', `/api/notes/asset/${sentOp.kind}`, {
          expectedOwnerId: record.ownerId,
          assetId, noteId: null, opId: sentOp.opId, baseRow: sentOp.baseRow, placement: sentOp.placement, association: sentOp.association,
          multilineCaption: sentOp.kind === 'place' ? true : undefined,
        });
      }
    } catch {
      if (!current()) return;
      identityChecked = false;
      lastError = '图片已暂存在本机，连上主机后自动上传';
      broadcast();
      scheduleAsset(assetId, 4000);
      return;
    }
    if (!current()) return;
    if (result.status === 410 && result.data?.assetId === assetId && result.data?.workDate === record.workDate) {
      if (await purgeLocal(record.ownerId, record.workDate, result.data)) return;
    }
    if (result.status === 401) {
      detachUser('登录已失效，图片留在本机');
      return;
    }
    if (result.status === 200 && result.data && result.data.asset) {
      const asset = result.data.asset;
      if (creating && (asset.assetId !== assetId || asset.workDate !== record.workDate ||
          (asset.noteId ?? null) !== record.createNoteId || asset.deleted)) {
        record.conflict = true;
        await persistAsset(record).catch(() => {});
        lastError = '图片归属不一致，本机原图已保留';
        broadcast();
        return;
      }
      record.uploaded = true;
      record.rowVersion = Number(asset.rowVersion) || 1;
      record.syncedNoteId = asset.noteId ?? null;
      record.syncedPlacement = cleanAssetPlacement(asset.placement);
      record.syncedDeleted = asset.deleted === true;
      record.change = null;
      record.rejected = null;
      record._retryCount = 0;
      await persistAsset(record).catch(() => {});
      lastError = '';
      broadcast();
      if (assetDirty(record)) scheduleAsset(assetId, 0);
      return;
    }
    if (result.status === 409 && result.data?.asset && !creating) {
      const asset = result.data.asset;
      record.rowVersion = Number(asset.rowVersion) || record.rowVersion;
      record.syncedNoteId = asset.noteId ?? null;
      record.syncedPlacement = cleanAssetPlacement(asset.placement);
      record.syncedDeleted = asset.deleted === true;
      record.change = null;
      record.conflict = true;
      await persistAsset(record).catch(() => {});
      lastError = '相纸已在别处修改，本机摆放已保留。重新调整这张相纸可继续同步';
      broadcast();
      return;
    }
    if (PERMANENT_4XX.has(result.status)) {
      record.change = null;
      record._retryCount = 0;
      const errMsg = (result.data && result.data.error) || '图片请求被拒收';
      if (!assetOpMatchesCurrent(record, sentCreating, sentOp, sentCreatePlacement, sentCreateNoteId)) {
        if (sentCreating) renewAssetCreate(record);
        record.rejected = null;
        await persistAsset(record).catch(() => {});
        if (assetDirty(record)) scheduleAsset(assetId, 0);
        return;
      }
      record.rejected = { sig: assetSig(record), status: result.status, error: errMsg, at: new Date().toISOString() };
      await persistAsset(record).catch(() => {});
      lastError = errMsg;
      broadcast();
      return;
    }
    if (binarySession && binarySession === photoSession) {
      // 主机可能在查状态后回退。按原队列退避并重新核对账号，只有明确拒绝媒体类型才停用本次会话的表单。
      identityChecked = false;
      if (result.status === 415) binarySession.binaryBlocked = true;
    }
    record._retryCount = (record._retryCount || 0) + 1;
    lastError = (result.data && result.data.error) || '图片上传失败，稍后自动重试';
    broadcast();
    scheduleAsset(assetId, backoffDelay(record._retryCount));
  }

  function scheduleAsset(assetId, delay) {
    if (!user || needsLogin || stopped || assetRecords.get(assetId)?.ownerId !== user.id) return;
    if (assetTimers.has(assetId)) return;
    const timer = setTimeout(() => { assetTimers.delete(assetId); void pumpAsset(assetId); }, delay);
    timer.unref?.();
    assetTimers.set(assetId, timer);
  }

  /** 正式资源只经主进程取回，页面拿不到主机地址与凭据。 */
  async function readAsset(assetId, sketchId) {
    if (!user || typeof assetId !== 'string' || !NOTE_ID.test(assetId)) return null;
    const ownerId = user.id;
    const session = photoSession;
    const current = () => user?.id === ownerId && session === photoSession && !purged.has(photoKey(ownerId, assetId)) &&
      (sketchId === undefined || hasSketchImage(sketchId, assetId));
    if (!current()) return null;
    const mime = assetRecords.get(assetId)?.mime || photoSession?.listed.get(assetId)?.mime || 'image/png';
    const localBytes = await local.readAssetBytes(ownerId, assetId).catch(() => null);
    if (!current()) return null;
    if (localBytes) return { mime, data: localBytes };
    try {
      const res = await call(`${base}/api/notes/asset?id=${encodeURIComponent(assetId)}&expectedOwnerId=${encodeURIComponent(ownerId)}`);
      if (res.status === 401 && current()) detachUser('登录已失效，内容只在本机；重新登录同一账号后补传');
      if (res.status === 200) {
        const data = Buffer.from(await res.arrayBuffer());
        if (!current()) return null;
        // 换电脑或带到今天的涂鸦板，在实际打开原图时才补齐本机文件，断线重开仍能画出来。
        if (sketchId !== undefined && data.length && res.headers.get('content-type') === mime) {
          track(local.writeAssetBytes(ownerId, assetId, data).catch(() => {}));
        }
        return {
          mime: res.headers.get('content-type') || 'image/png',
          data,
        };
      }
    } catch {
      /* 主机不可用且本机没有原图。 */
    }
    return null;
  }

  /** 页面显示用：取回正式原图并转成 data URL；失败返回空。 */
  async function readAssetDataUrl(assetId) {
    const file = await readAsset(assetId);
    if (!file) return '';
    return `data:${file.mime};base64,${file.data.toString('base64')}`;
  }

  // 认纸和原图的归属，不能只凭窗口传来的 assetId 读其他纸、独立相纸或别人的图。
  function hasSketchImage(noteId, assetId) {
    const paper = records.get(noteId);
    const asset = assetRecords.get(assetId);
    return !!user && !needsLogin && !stopped && paper?.ownerId === user.id && !paper.desired.deleted &&
      paper.desired.placement.color === SKETCH_COLOR && asset?.ownerId === user.id && asset.noteId === noteId &&
      asset.workDate === paper.workDate && !asset.deleted && !asset.purged;
  }

  async function sketchImageUrl(noteId, assetId) {
    if (!hasSketchImage(noteId, assetId)) return '';
    const asset = assetRecords.get(assetId);
    const file = await readAsset(assetId, noteId);
    if (!file || assetRecords.get(assetId) !== asset || !hasSketchImage(noteId, assetId) ||
        !/^image\/(png|jpeg|webp|gif)$/.test(file.mime) || file.mime !== asset.mime) return '';
    return `data:${file.mime};base64,${file.data.toString('base64')}`;
  }

  // 互拖前等目标纸（和独立相纸）先提交本机稿，普通贴纸没有单独的上传队列。
  async function prepareMove(paper, image, ready, stale, offline) {
    if (!(await flush()).ok) return { ok: false, error: '本机还有内容没存好，请稍后再试' };
    if (!ready()) return stale;
    if (!(await verifyIdentity())) return offline;
    const pending = () => paper.op || isDirty(paper) || inFlight.has(paper) ||
      (image && (assetDirty(image) || assetFlights.has(image)));
    for (let step = 0; step < 5 && ready() && pending(); step++) {
      await Promise.all([pump(paper.noteId), image && pumpAsset(image.assetId)]);
      if (!identityChecked) return offline;
      if (paper.op || paper.persistFailed || (image && (!image.uploaded || image.change || image.persistFailed))) break;
    }
    if (!ready()) return stale;
    if (pending() || paper.persistFailed || image?.persistFailed) return { ok: false, error: '纸张或图片还没同步好，请稍后再试' };
    if (!Number.isSafeInteger(paper.synced.contentRev) || paper.synced.contentRev < 1) return stale;
    return null;
  }

  async function postImmediate(route, payload, same) {
    try {
      return await request('POST', route, payload);
    } catch {
      // 可能只是回执丢失。仅在同账号仍在线时用原编号核对一次，不能留给以后自动补交。
      if (stopped || !same() || !(await verifyIdentity()) || !same()) return null;
      return request('POST', route, payload).catch(() => null);
    }
  }

  function acceptMovedPaper(paper, original, note) {
    // 等待回执期间若另有编辑，保留本机稿并交由原有冲突流程处理。
    const remote = recordFromServer(note, paper.ownerId);
    if (paper.desired.body === original) paper.desired.body = note.body;
    else if (paper.desired.body !== note.body) {
      paper.conflict = { latest: note, revisions: [], at: new Date().toISOString() };
    }
    if (samePlacement(paper.desired.placement, paper.synced.placement)) paper.desired.placement = remote.desired.placement;
    paper.synced = remote.synced;
    lastError = paper.conflict ? '移动期间涂鸦板有改动，本机稿已保留' : '';
  }

  // 大画板和涂鸦板互拖必须同时改正文和图片归属。不离线排两道操作，也不再上传原文件。
  async function moveSketchImage({ noteId, assetId, owner, workDate, original, body, toBoard, placement }) {
    const paper = records.get(noteId);
    const image = assetRecords.get(assetId);
    const expectedOwnerId = user?.id;
    const stale = { ok: false, error: '纸张或图片已变化，请重新拖动' };
    const offline = { ok: false, error: '请先连上主机，再移动图片' };
    const same = () => expectedOwnerId && !needsLogin && user?.id === expectedOwnerId &&
      records.get(noteId) === paper && assetRecords.get(assetId) === image;
    const ready = () => !stopped && same() && owner === user.name && workDate === today && viewDate === today &&
      paper?.ownerId === expectedOwnerId && paper.workDate === workDate && !paper.conflict && !paper.desired.deleted &&
      paper.desired.placement.color === SKETCH_COLOR && paper.desired.formatVersion === 1 && paper.desired.body === original &&
      image?.ownerId === expectedOwnerId && image.workDate === workDate && !image.conflict && !image.deleted &&
      !image.purged && !purging.has(photoKey(expectedOwnerId, assetId)) && !captioning.has(photoKey(expectedOwnerId, assetId)) &&
      image.noteId === (toBoard ? noteId : null) &&
      !movingPictures.has(paper) && !movingPictures.has(image);
    if (typeof toBoard !== 'boolean' || !ready() || typeof body !== 'string' || body.length > BODY_MAX) return stale;
    const references = value => sketchImages(sketchSheet(value)).filter(shape => shape.assetId === assetId).length;
    if ((references(original) > 0) !== toBoard || references(body) !== (toBoard ? 0 : 1)) return stale;
    if (toBoard && (!placement || ![placement.x, placement.y, placement.width, placement.height].every(Number.isFinite))) return stale;
    const error = await prepareMove(paper, image, ready, stale, offline);
    if (error || !ready()) return error || stale;
    const baseRev = paper.synced.contentRev, baseRow = image.rowVersion;
    if (!Number.isSafeInteger(baseRow) || baseRow < 1) return stale;
    const payload = { opId: crypto.randomUUID(), expectedOwnerId, noteId, assetId, baseRev, baseRow, toBoard, body };
    if (toBoard) {
      payload.placement = photoAtDrop(image, placement);
      if (!payload.placement.frame) return stale;
    }
    movingPictures.add(paper);
    movingPictures.add(image);
    const submit = async () => {
      const result = await postImmediate('/api/notes/sketch-move', payload, same);
      if (!same()) return stale;
      if (!result || result.status >= 500) return offline;
      if (result.status === 401) {
        detachUser('登录已失效，请重新登录后再移动图片');
        return stale;
      }
      if (result.status === 404) return { ok: false, error: '请确认主机已更新，纸和图片仍在原处' };
      const { note, asset, opId, ok } = result.data || {};
      if (result.status !== 200 || !ok || opId !== payload.opId || note?.noteId !== noteId || note.workDate !== workDate ||
          note.deleted || note.body !== body || note.contentRev !== baseRev + 1 || note.placement?.color !== SKETCH_COLOR ||
          asset?.assetId !== assetId || asset.workDate !== workDate || asset.deleted || asset.rowVersion !== baseRow + 1 ||
          asset.noteId !== (toBoard ? null : noteId)) return stale;
      acceptMovedPaper(paper, original, note);
      rememberRemoteAsset(expectedOwnerId, workDate, asset, () => true);
      photoSession.listed.delete(assetId);
      lastSyncAt = new Date().toISOString();
      await Promise.allSettled([persist(paper), assetRecords.get(assetId).pendingWrite]);
      if (user?.id !== expectedOwnerId || needsLogin) return stale;
      broadcast();
      return { ok: true };
    };
    return track(submit().finally(() => {
      movingPictures.delete(paper);
      movingPictures.delete(image);
      if (records.get(noteId) === paper && isDirty(paper)) schedule(noteId);
    }));
  }

  async function readSticker(shelf, art, same) {
    const missing = { ok: false, error: '暂时读不到这张贴纸' };
    const allowed = () => same() && typeof art === 'string' && USER_ART.test(art) && shelf.library.some(row => row.art === art);
    if (!allowed()) return missing;
    let bytes = await fsp.readFile(path.join(shelf.dir, art)).catch(() => null);
    let mime = stickerMime(bytes);
    if (!mime && allowed()) {
      try {
        const url = `${base}/api/notes/sticker/read?art=${art}&expectedOwnerId=${encodeURIComponent(shelf.owner)}`;
        const response = await call(url);
        if (!allowed()) return missing;
        if (response.status === 401) detachUser('登录已失效，请重新登录');
        if (response.status !== 200 || Number(response.headers.get('content-length')) > STICKER_MAX) return missing;
        bytes = Buffer.from(await response.arrayBuffer());
        mime = stickerMime(bytes);
        if (!allowed() || !mime || response.headers.get('content-type')?.split(';')[0] !== mime) return missing;
        await cacheStickers(shelf, art, bytes, false);
      } catch { return missing; }
    }
    return allowed() && mime ? { ok: true, url: `data:${mime};base64,${bytes.toString('base64')}` } : missing;
  }

  async function sticker(input) {
    const { action, owner, workDate, noteId, original, body, toBoard } = input || {};
    const shelf = stickerShelf, session = shelf?.session;
    const stale = { ok: false, error: '贴纸或纸张已变化，请刷新后再试' };
    const offline = { ok: false, error: '请先连上主机，再试一次' };
    const same = () => shelf && shelf === stickerShelf && shelf.session === session && !needsLogin &&
      user?.id === shelf.owner && user.name === owner;
    if (stopped || !same() || (workDate !== today && workDate !== viewDate)) return stale;
    // 画板翻到历史时，今天的浮窗仍能读图和上传，画板摆放与互拖必须在今天进行。
    if (action === 'read') return readSticker(shelf, input.art, same);
    const upload = action === 'upload', move = action === 'move';
    if (!upload && !move && action !== 'place') return stale;
    if (workDate !== today || (!upload && viewDate !== today)) return { ok: false, error: '历史只读' };
    const payload = { opId: crypto.randomUUID(), expectedOwnerId: shelf.owner, workDate };
    const { version: baseVersion, ...shape } = input.sticker || {};
    const key = upload ? Symbol() : shape.id;
    const remove = move ? !toBoard : input.remove === true;
    const paper = move ? records.get(noteId) : null;
    const ready = () => {
      if (stopped || !same() || workDate !== today || shelf.busy.has(key) || shelf.deleting) return false;
      if (upload) return true;
      const source = shelf.days.get(workDate)?.find(row => row.id === key);
      if (viewDate !== today || (source?.version ?? 0) !== baseVersion) return false;
      if (!move) return true;
      if (!toBoard && (!source || Object.keys(shape).some(field => shape[field] !== source[field]))) return false;
      return paper && records.get(noteId) === paper && paper.ownerId === shelf.owner && paper.workDate === workDate &&
        !movingPictures.has(paper) && !paper.conflict && !paper.desired.deleted && paper.desired.placement.color === SKETCH_COLOR &&
        paper.desired.formatVersion === 1 && paper.desired.body === original;
    };
    if (!ready()) return stale;
    let bytes;
    if (upload) {
      const { name, data, mime } = input;
      if (typeof name !== 'string' || !name.trim() || /[\x00-\x1f]/.test(name)) return { ok: false, error: '贴纸名称无效' };
      if (typeof data === 'string' && data.length <= Math.ceil(STICKER_MAX / 3) * 4) bytes = Buffer.from(data, 'base64');
      if (!bytes || !mime || stickerMime(bytes) !== mime || bytes.toString('base64') !== data) {
        return { ok: false, error: '请选一张 8 MB 以内的 PNG、JPEG、WebP 或 GIF 图片' };
      }
      Object.assign(payload, { name: name.trim().slice(0, 120), mime, data });
    } else {
      if (!validSticker(shape, shelf.library) || (remove && !baseVersion)) return stale;
      Object.assign(payload, { id: shape.id, baseVersion, sticker: !move && remove ? null : shape });
    }
    if (move) {
      if (typeof toBoard !== 'boolean' || toBoard !== (baseVersion === 0) || typeof body !== 'string' || body.length > BODY_MAX) return stale;
      const matches = value => sketchSheet(value)?.shapes.filter(s => s?.kind === 'sticker' && s.id === shape.id && s.art === shape.art).length;
      if (matches(original) !== (toBoard ? 1 : 0) || matches(body) !== (toBoard ? 0 : 1)) return stale;
      const error = await prepareMove(paper, null, ready, stale, offline);
      if (error) return error;
      Object.assign(payload, { noteId, toBoard, baseRev: paper.synced.contentRev, body });
    } else if (!photoSession?.stickers && !(await verifyIdentity())) return offline;
    if (!ready()) return stale;
    if (!photoSession?.stickers) return { ok: false, error: '请先更新主机，再使用贴纸' };
    if (paper) movingPictures.add(paper);
    shelf.busy.add(key);
    const submit = async () => {
      const result = await postImmediate('/api/notes/sticker/' + action, payload, same);
      if (!same()) return stale;
      if (!result || result.status >= 500) return offline;
      if (result.status === 401) {
        const error = '登录已失效，请重新登录';
        detachUser(error);
        return { ok: false, error };
      }
      const data = result.data;
      if (result.status !== 200 || !data?.ok || data.opId !== payload.opId) return stale;
      let reply;
      if (upload) {
        if (!stickerArt(data) || data.mime !== payload.mime) return stale;
        if (!shelf.library.some(row => row.art === data.art)) shelf.library.push({ art: data.art, name: data.name });
        reply = { ok: true, art: data.art };
      } else {
        const { note, sticker: row } = data;
        if (remove ? row !== null : !validSticker(row, shelf.library, true) || row.id !== key ||
            row.art !== shape.art || row.version <= baseVersion) return stale;
        if (paper) {
          if (records.get(noteId) !== paper || note?.noteId !== noteId || note.workDate !== workDate || note.deleted ||
              note.body !== body || note.contentRev !== payload.baseRev + 1 || note.placement?.color !== SKETCH_COLOR) return stale;
          acceptMovedPaper(paper, original, note);
        }
        const rows = shelf.days.get(workDate) || [];
        const index = rows.findIndex(item => item.id === key);
        if (remove) rows.splice(index, 1);
        else if (index < 0) rows.push(row);
        else rows[index] = row;
        shelf.days.set(workDate, rows);
        reply = { ok: true, sticker: row && { ...row } };
      }
      shelf.revision++;
      lastSyncAt = new Date().toISOString();
      await Promise.all([cacheStickers(shelf, upload ? data.art : null, bytes), paper && persist(paper)]);
      if (!same()) return stale;
      broadcast();
      return reply;
    };
    return track(submit().finally(() => {
      shelf.busy.delete(key);
      if (paper) {
        movingPictures.delete(paper);
        if (records.get(noteId) === paper && isDirty(paper)) schedule(noteId);
      }
    }));
  }

  // 仅供熊 CLI，网页的 town:sticker 不接收图库删除动作。这里的计划和回执不携带原图。
  async function deleteStickerArt(art, plan) {
    const shelf = stickerShelf, session = shelf?.session, owner = shelf?.owner;
    const same = () => shelf && shelf === stickerShelf && shelf.session === session && !stopped && !needsLogin && user?.id === owner;
    const stale = () => Error('贴纸库或引用已变化，请重新预览');
    if (!same() || typeof art !== 'string' || !USER_ART.test(art) || !shelf.library.some(s => s.art === art)) throw stale();
    if (!photoSession?.stickerDelete) throw Error('请更新主机后再删除贴纸库素材');
    const affected = new Map();
    const guard = targets => {
      const ids = new Set(targets.map(s => s.id));
      for (const paper of records.values()) {
        if (paper.ownerId !== owner || paper.desired.placement.color !== SKETCH_COLOR) continue;
        const uses = body => sketchSheet(body)?.shapes.some(s => s?.kind === 'sticker' && s.art === art);
        if (!ids.has(paper.noteId) && !uses(paper.desired.body) && !uses(paper.synced.body)) continue;
        if (statusOf(paper) !== 'saved' || paper.op || movingPictures.has(paper) || inFlight.has(paper) ||
            composing.has(paper.noteId) || composing.has('sticky-drag'))
          throw Error('有引用该图案的涂鸦板正在编辑或尚未同步，请先保存再预览');
        affected.set(paper.noteId, paper);
      }
    };
    if (shelf.busy.size) throw Error('贴纸正在保存，请稍后重试');
    if (plan) {
      if (plan.art !== art || plan.ownerId !== owner || plan.deleted !== false) throw stale();
      guard(plan.sketches);
      for (const paper of affected.values()) movingPictures.add(paper);
      shelf.deleting = art;
      shelf.busy.add(art);
    }
    try {
      const payload = { expectedOwnerId: owner, opId: crypto.randomUUID(), art, ...(plan && { version: plan.version }) };
      const res = await postImmediate('/api/notes/sticker/' + (plan ? 'delete' : 'delete-plan'), payload, same);
      if (!same()) throw stale();
      if (res?.status === 409) throw stale();
      if (res?.status === 401) { detachUser('登录已失效，请重新登录'); throw stale(); }
      const data = res?.data;
      if (res?.status !== 200 || data?.ok !== true || data.opId !== payload.opId || data.ownerId !== owner ||
          data.art !== art || !stickerArt(data) || !Array.isArray(data.sketches) || !Array.isArray(data.dates) ||
          !data.dates.every(day => DATE.test(day)) || !Number.isSafeInteger(data.boardCount) || !Number.isSafeInteger(data.sketchCount) ||
          !/^[a-f0-9]{64}$/.test(data.version) || data.deleted !== !!plan)
        throw Error(plan ? '未确认图案是否已删除，请刷新贴纸库核对，不要重发' : '无法核对图案，请确认主机已更新并在线');
      if (!plan) {
        guard(data.sketches);
        return data;
      }
      if (plan.version !== data.version || !Array.isArray(data.notes) || data.notes.length !== plan.sketches.length ||
          !data.notes.every((note, i) => note?.noteId === plan.sketches[i].id && note.workDate === plan.sketches[i].day &&
            note.contentRev > plan.sketches[i].rev && note.placement?.color === SKETCH_COLOR && typeof note.body === 'string'))
        throw Error('删除回执不完整，请刷新贴纸库和涂鸦板核对');
      shelf.revision++;
      shelf.library = shelf.library.filter(row => row.art !== art);
      for (const [day, rows] of shelf.days) shelf.days.set(day, rows.filter(s => s.art !== art));
      const writes = [cacheStickers(shelf, null, null, true, [art])];
      for (const note of data.notes) {
        const paper = affected.get(note.noteId);
        if (!paper || records.get(note.noteId) !== paper || paper.synced.rowVersion >= note.rowVersion) continue;
        if (isDirty(paper)) {
          paper.conflict = { latest: note, revisions: [], at: new Date().toISOString() };
          writes.push(persist(paper));
        } else {
          const updated = recordFromServer(note, owner);
          updated.pendingWrite = paper.pendingWrite;
          records.set(note.noteId, updated);
          writes.push(persist(updated));
        }
      }
      await Promise.all(writes);
      if (!same()) throw stale();
      broadcast();
      return { deleted: true };
    } finally {
      if (plan) {
        shelf.busy.delete(art);
        delete shelf.deleting;
        for (const paper of affected.values()) {
          movingPictures.delete(paper);
          if (records.get(paper.noteId) === paper && isDirty(paper)) schedule(paper.noteId);
        }
      }
    }
  }

  function photoOwner() {
    return !stopped && !needsLogin && user && user.id === photoSession?.owner ? user.id : null;
  }

  // 只在稿件正文变化时重建引用，不能为每张缩略图或每次广播重复解析长画布。
  const photoRefs = new WeakMap();
  function referencesPhoto(draft, id) {
    if (!draft || draft.deleted || draft.placement.color !== SKETCH_COLOR) return false;
    let refs = photoRefs.get(draft);
    if (!refs || refs.body !== draft.body) {
      refs = { body: draft.body, ids: new Set(sketchImages(sketchSheet(draft.body)).map(shape => shape.assetId)) };
      photoRefs.set(draft, refs);
    }
    return refs.ids.has(id);
  }

  // 历史页未必在本机打开过，归属由主机核对。已有的本机稿不能因迟到的列表回执重新露出已移走的图。
  function visiblePhotoSource(owner, id, noteId, date) {
    const asset = assetRecords.get(id);
    if (purged.has(photoKey(owner, id)) || (asset && (asset.ownerId !== owner || asset.workDate !== date ||
        asset.deleted || asset.purged || (asset.noteId ?? null) !== (noteId ?? null)))) return false;
    if (noteId == null) return true;
    if (typeof noteId !== 'string' || !NOTE_ID.test(noteId) || (asset && !asset.uploaded)) return false;
    const paper = records.get(noteId);
    return !paper || (paper.ownerId === owner && paper.workDate === date && referencesPhoto(paper.desired, id));
  }

  /** 墙上仅能读取这个登录会话列出的图，预览原图不驻留在缩图缓存。 */
  async function photoImage(assetId, full = false) {
    const owner = photoOwner();
    const session = photoSession;
    const item = session?.listed.get(assetId);
    // 同一页刷新标签时可以复用取图中的任务，只有来源变化才撤回原图权限。
    const active = () => {
      const current = session?.listed.get(assetId);
      return owner && session === photoSession && owner === photoOwner() && item && current &&
        current.noteId === item.noteId && current.workDate === item.workDate &&
        visiblePhotoSource(owner, assetId, item.noteId, item.workDate);
    };
    if (!active()) return '';
    const read = async () => {
      if (item.noteId != null) {
        const data = await penPhotoFile({ id: assetId, date: item.workDate, sketchId: item.noteId,
          rowVersion: item.rowVersion, bytes: item.bytes, mime: item.mime }, false).catch(() => null);
        return data && active() ? { mime: item.mime, data } : null;
      }
      const file = await readAsset(assetId);
      if (!file || !active() || !/^image\/(png|jpeg|gif|webp)$/i.test(file.mime)) return null;
      return file;
    };
    if (full === true) {
      const file = await read();
      return file && active() ? `data:${file.mime};base64,${file.data.toString('base64')}` : '';
    }
    const url = await photoCache.get(owner, assetId, read, active);
    return active() ? url : '';
  }

  function cleanupPhoto(owner, assetId, clear) {
    const key = photoKey(owner, assetId);
    const cleanup = Promise.allSettled([clear(), photoCache.remove(owner, assetId)]).then(results => {
      if (results.some(result => result.status === 'rejected') && user?.id === owner) {
        lastError = '主机已移除相纸，本机暂存未能清理干净';
        broadcast();
      }
      purged.set(key, true);
      return true;
    });
    purged.set(key, cleanup);
    return track(cleanup);
  }

  // 永久删除以主机的同账号、同日、较新行号为准。普通撕掉走原先的可撤销分支。
  async function purgeLocal(owner, date, marker, previous) {
    const { assetId, rowVersion } = marker;
    if (marker.purged !== true || !DATE.test(date) || (marker.workDate != null && marker.workDate !== date) ||
        typeof assetId !== 'string' || !NOTE_ID.test(assetId) ||
        !Number.isSafeInteger(rowVersion) || rowVersion < 1) return false;
    const key = photoKey(owner, assetId);
    const mine = user?.id === owner;
    const record = (mine && assetRecords.get(assetId)) || previous;
    if (record && (record.ownerId !== owner || record.workDate !== date || rowVersion <= record.rowVersion)) return false;
    if (purged.has(key)) return purged.get(key);
    purged.set(key, true);
    const keepDraft = record && (assetDirty(record) || record.persistFailed || record.conflict);
    if (mine) {
      const listed = photoSession?.listed.delete(assetId);
      if (date !== today) {
        clearTimeout(photoHistoryTimer);
        photoHistoryTimer = setTimeout(() => void loadHistory(), 400);
        photoHistoryTimer.unref?.();
      }
      clearTimeout(assetTimers.get(assetId));
      assetTimers.delete(assetId);
      if (keepDraft) {
        // 另一台机器已彻底删除。保住本地未传的稿，但不再展示、上传或用旧回执复活。
        record.purged = record.conflict = true;
        lastError = '相纸已在别处彻底删除，本机未同步的修改仍保留在暂存目录';
      } else {
        assetRecords.delete(assetId);
      }
      if (record || listed) broadcast();
    }
    const clear = async () => {
      if (keepDraft) {
        if (mine) await persistAsset(record);
        return;
      }
      // 等待先前的落盘结束，防止目录清完后迟到的改名又写回旧文件。
      await record?.pendingWrite?.catch(() => {});
      await local.removeAsset(owner, assetId);
    };
    return cleanupPhoto(owner, assetId, clear);
  }

  function photoPurgeBlock(owner, assetId) {
    const record = assetRecords.get(assetId);
    if (purging.has(photoKey(owner, assetId)) || captioning.has(photoKey(owner, assetId)) || (record && (record.persistFailed || record.conflict ||
        assetDirty(record) || assetFlights.has(record) || movingPictures.has(record)))) {
      return '这张相纸有修改还没有同步，请稍后再试';
    }
    // 主机查不到尚未送达的引用。包括已撕掉、仍可能拼回的旧便利贴和涂鸦板。
    for (const note of records.values()) {
      if (note.ownerId !== owner || (!note.op && statusOf(note) === 'saved')) continue;
      for (const draft of [note.desired, note.op]) {
        if (!draft?.body) continue;
        const images = (draft.placement || note.desired.placement).color === SKETCH_COLOR ? sketchImages(sketchSheet(draft.body))
          : draft.formatVersion === 2 ? withoutStars(draft.body, draft.formatVersion)?.images : [];
        if (images?.some(image => image?.assetId === assetId)) return '本机还有记录在用这张相纸';
      }
    }
    return '';
  }

  // CLI 和照片墙板图共用。账号、日期、行版本和实际板内引用交主机再验，原图不经命名管道。
  async function penPhotoFile(photo, digest) {
    const owner = photoOwner(), session = photoSession;
    const active = () => owner && session === photoSession && owner === photoOwner() &&
      visiblePhotoSource(owner, photo.id, photo.sketchId, photo.date);
    if (!active()) throw Error('照片墙会话已变化');
    const query = new URLSearchParams({ expectedOwnerId: owner, id: photo.id, date: photo.date,
      rowVersion: String(photo.rowVersion), digest: digest ? '1' : '0' });
    if (photo.sketchId) {
      query.set('scope', 'all');
      query.set('noteId', photo.sketchId);
    }
    const response = await call(base + '/api/notes/photos/image?' + query, { signal: AbortSignal.timeout(timeouts.defaultMs) });
    if (response.status === 401 && active()) detachUser('登录已失效，请重新登录');
    if (response.status === 404) throw Error('请先更新主机再查看缩略图或查重');
    if (active() && response.status === 409) throw Object.assign(Error('相纸已变化或原图不可读'), { code: 'PHOTO_UNAVAILABLE' });
    if (!active() || response.status !== 200) throw Error('无法核对相纸，请重新查询');
    if (digest) {
      const data = await response.json();
      if (!active() || data?.ownerId !== owner || data.id !== photo.id || data.date !== photo.date ||
          (data.noteId ?? null) !== (photo.sketchId ?? null) ||
          data.rowVersion !== photo.rowVersion || !/^[a-f0-9]{64}$/.test(data.digest)) throw Error('原图比对回执无效');
      return data.digest;
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!active()) throw Error('照片墙会话已变化');
    if (bytes.length !== photo.bytes || detectImageMime(bytes, 12 * 1024 * 1024) !== photo.mime)
      throw Object.assign(Error('无法核对相纸原图'), { code: 'PHOTO_UNAVAILABLE' });
    return bytes;
  }

  async function photoWall(action, input = {}) {
    const owner = photoOwner();
    const session = photoSession;
    const error = (status, message) => ({ status, data: { error: message } });
    if (!owner) return error(401, '请先登录');
    if (!input || typeof input !== 'object') return error(400, '照片墙请求无效');
    const { assetId, baseRow, tag, inspection, scope, topics } = input;
    if (scope != null && !(scope === 'wall' && ['list', 'tag', 'purge', 'caption'].includes(action)) &&
        !(scope === 'all' && action === 'list')) return error(400, '照片范围无效');
    if (topics !== undefined && (action !== 'list' || scope !== 'wall' || !Array.isArray(topics)))
      return error(400, '照片主题无效');
    const selected = topics ? [...new Set(topics)] : [];
    let route = '/api/notes/photos';
    let body, record, lock, captionLock;
    const wallSerial = session.wallSerial;
    const captions = [];
    if (action === 'list') {
      const query = new URLSearchParams({ expectedOwnerId: owner });
      const tags = Array.isArray(tag) ? tag : (tag == null || tag === '' ? [] : [tag]);
      const filters = scope === 'wall' ? [...new Set(tags)] : tags;
      if (selected.some(id => typeof id !== 'string' || !/^[a-z]{1,32}$/.test(id))) return error(400, '照片主题无效');
      if (filters.length + selected.length > 30 || filters.some(name => typeof name !== 'string' || !name.trim() || name.length > 48))
        return error(400, '照片标签无效');
      for (const name of filters) query.append('tag', name);
      for (const id of selected) query.append('topic', id);
      for (const name of ['cursor', 'limit', 'date', 'assetId', 'metadata', 'from', 'to', 'lookup', 'scope']) {
        if (input[name] != null && input[name] !== '') query.set(name, String(input[name]));
      }
      route += '?' + query;
    } else if (action === 'tags' || action === 'organize') {
      if (!Array.isArray(input.items) || input.items.some(item => !item ||
          !visiblePhotoSource(owner, item.id, item.noteId, item.date))) return error(409, '相纸已变化，请重新预览');
      for (const [index, item] of input.items.entries()) {
        if (item.caption === undefined) continue;
        const cached = assetRecords.get(item.id);
        const blocked = photoPurgeBlock(owner, item.id);
        if (blocked) return error(409, blocked);
        if (action !== 'organize' || (cached && (cached.deleted || cached.workDate !== item.date ||
            cached.rowVersion > item.rowVersion || cached.placement.labelText?.trim())))
          return error(409, '相纸或批注已变化，请重新预览');
        captions.push({ item, index, key: photoKey(owner, item.id) });
      }
      for (const { key } of captions) captioning.add(key);
      body = { expectedOwnerId: owner, items: input.items };
      route += '/' + action;
    } else {
      if (!['tag', 'purge', 'caption'].includes(action) || !session.listed.has(assetId)) return error(400, '请重新打开照片墙');
      const listed = session.listed.get(assetId);
      if (!visiblePhotoSource(owner, assetId, listed.noteId, listed.workDate))
        return error(409, '图片来源已变化，请刷新照片墙');
      if (action === 'caption') {
        const { workDate, noteId, captionVersion, labelText } = input;
        if (scope !== 'wall' || !Number.isSafeInteger(baseRow) || baseRow < 1 ||
            !Number.isSafeInteger(captionVersion) || captionVersion < 0 || !validCaption(labelText))
          return error(400, '请核对相纸和备注');
        if (!Number.isSafeInteger(listed.captionVersion)) return error(501, '请先更新主机');
        record = assetRecords.get(assetId);
        if (composing.has(assetId) || composing.has('sticky-drag') || (noteId && composing.has(noteId)))
          return error(409, '请先结束面板上的编辑');
        if (workDate !== listed.workDate || noteId !== listed.noteId || baseRow !== listed.rowVersion ||
            captionVersion !== listed.captionVersion || (record && record.rowVersion > baseRow))
          return error(409, '相纸或备注已变化，请刷新照片墙');
        const blocked = photoPurgeBlock(owner, assetId);
        if (blocked) return error(409, blocked);
        captionLock = photoKey(owner, assetId);
        captioning.add(captionLock);
        session.wallSerial = (session.wallSerial || 0) + 1;
        body = { expectedOwnerId: owner, assetId, workDate, noteId, baseRow, captionVersion, labelText };
      } else if (action === 'tag') {
        if (typeof tag !== 'string' || !['add', 'remove'].includes(input.action)) return error(400, '标签操作无效');
        body = { expectedOwnerId: owner, assetId, tag, action: input.action };
        if (scope === 'wall' && input.date !== undefined) {
          if (input.date !== listed.workDate) return error(409, '照片日期已变化，请刷新照片墙');
          body.date = input.date;
        }
      } else {
        if (listed.noteId != null || (inspection === undefined && listed.protected))
          return error(409, '涂鸦板图片或有多个来源的图片不能从照片墙永久删除');
        if (!Number.isSafeInteger(baseRow) || baseRow < 1) return error(400, '相纸版本无效');
        record = assetRecords.get(assetId);
        const key = photoKey(owner, assetId);
        const blocked = photoPurgeBlock(owner, assetId);
        if (blocked) return error(409, blocked);
        body = { expectedOwnerId: owner, assetId, baseRow };
        if (inspection !== undefined || input.workDate !== undefined) {
          if (!DATE.test(input.workDate) || typeof inspection !== 'string' || !/^[a-f0-9]{64}$/.test(inspection) ||
              (record && (record.workDate !== input.workDate || record.noteId != null || record.deleted ||
                record.rowVersion > baseRow))) return error(409, '相纸已变动，请重新预览');
          Object.assign(body, { workDate: input.workDate, inspection });
          if (input.keep) {
            const keep = assetRecords.get(input.keep.id);
            if (purged.has(photoKey(owner, input.keep.id)) || (keep && (keep.deleted || keep.noteId != null ||
                keep.workDate !== input.keep.date || keep.rowVersion !== input.keep.rowVersion || assetDirty(keep))))
              return error(409, '保留的相纸已变化，请重新预览');
            body.keep = input.keep;
          }
        }
        lock = key;
        purging.add(lock);
      }
      if (scope === 'wall') body.scope = scope;
      route += body.keep ? '/purge-duplicate' : action === 'purge' && inspection !== undefined ? '/purge-confirmed' : '/' + action;
    }
    try {
      const { status, data } = await request(body ? 'POST' : 'GET', route, body);
      // 已确认的清理仍落回原账号，即使等待时用户已切换到另一账号。
      if (lock && inspection !== undefined && (status === 200 || status === 410) &&
          (data?.workDate !== input.workDate || (status === 200 && data.rowVersion !== baseRow + 1))) {
        return error(502, '删除回执与预览不符，请刷新照片墙');
      }
      if (body && status === 410 && data?.assetId === assetId && session === photoSession) {
        await purgeLocal(owner, data.workDate, data, record);
      }
      if (lock && status === 200 && !(data?.ok === true && data.assetId === assetId && data.rowVersion > baseRow &&
          await purgeLocal(owner, data.workDate, data, record))) return error(502, '删除回执不完整，请刷新照片墙');
      if (photoSession !== session || photoOwner() !== owner) return error(401, '登录账号已变化');
      if (status === 401 || (status === 200 && action === 'list' && data?.ownerId !== owner)) {
        detachUser('请重新登录后打开照片墙');
        return error(401, '请重新登录后打开照片墙');
      }
      if (status === 200 && captionLock) {
        if (!matchesCaption(data, owner, body)) return error(502, '备注回执不完整，请刷新照片墙');
        const listed = session.listed.get(assetId);
        if (listed?.rowVersion === baseRow && listed.captionVersion === body.captionVersion &&
            listed.noteId === body.noteId && listed.workDate === body.workDate) {
          listed.rowVersion = data.rowVersion;
          listed.captionVersion = data.captionVersion;
        }
        if (body.noteId === null) {
          const cached = assetRecords.get(assetId);
          if (cached && cached.rowVersion < data.rowVersion && !assetDirty(cached) &&
              !cached.persistFailed && !cached.conflict && visiblePhotoSource(owner, assetId, null, body.workDate)) {
            if (cached.rowVersion === baseRow) {
              cached.placement = cached.syncedPlacement = { ...cached.placement, labelText: data.labelText };
              cached.rowVersion = data.rowVersion;
              // 主机已成功。缓存失败由 persistFailed 表达，不能让用户向旧版本再次提交。
              await persistAsset(cached).catch(() => {});
            } else {
              // 本机摆放比墙上的版本更旧，不能只改版本号掩盖位置和样式的差异。
              await loadRemote(body.workDate);
            }
            if (photoSession !== session || photoOwner() !== owner) return error(401, '登录账号已变化');
            broadcast();
          }
        }
      }
      if (status === 200 && captions.length) {
        if (data?.ownerId !== owner || data.ok !== true || !Array.isArray(data.photos) ||
            captions.some(({ item, index }) => data.photos[index]?.id !== item.id ||
              data.photos[index].caption !== item.caption || data.photos[index].rowVersion !== item.rowVersion + 1))
          return error(502, '批注回执不完整，请重新查询照片墙');
        // 只更新预览对应的干净缓存，旧版摆放不能冒充主机的新版本。
        const reload = new Set();
        for (const { item } of captions) {
          const cached = assetRecords.get(item.id);
          if (!cached || cached.rowVersion > item.rowVersion || assetDirty(cached)) continue;
          if (cached.rowVersion < item.rowVersion) { reload.add(item.date); continue; }
          cached.placement = cached.syncedPlacement = { ...cached.placement, labelText: item.caption };
          cached.rowVersion = item.rowVersion + 1;
          void persistAsset(cached).catch(() => {});
        }
        for (const date of reload) {
          if (photoSession !== session || photoOwner() !== owner) return error(401, '登录账号已变化');
          await loadRemote(date);
        }
        broadcast();
      }
      if (status === 200 && action === 'list') {
        if (scope === 'wall' && wallSerial !== session.wallSerial) return error(409, '请刷新照片墙');
        if (!Array.isArray(data.items) || (data.scope != null && data.scope !== scope))
          return error(502, '照片墙暂时不可读');
        // 旧主机可能直接忽略 topic。先核对交集计数，再允许本机按本次列表读取图片。
        if (selected.length && (data.scope !== 'wall' || !Array.isArray(data.facets?.topics) || !Array.isArray(data.facets?.tags) ||
            !Number.isSafeInteger(data.total) || data.total < data.items.length ||
            (data.total && selected.some(id => !data.facets.topics.some(item => item?.id === id && item.count === data.total)))))
          return error(502, '无法确认照片主题，请更新主机后再试');
        // 旧主机不回显范围，只接受原有的独立相纸。
        data.items = data.items.filter(item => typeof item?.assetId === 'string' && NOTE_ID.test(item.assetId) &&
          (item.noteId == null || (data.scope && (!assetId || input.lookup))) &&
          visiblePhotoSource(owner, item.assetId, item.noteId, item.workDate));
        if (assetId && !input.lookup) {
          const blocked = photoPurgeBlock(owner, assetId);
          if (blocked) return error(409, blocked);
        }
        if (input.metadata !== 1 || (assetId && !input.lookup)) {
          for (const item of data.items) {
            // CLI 核对单张相纸时不覆盖墙上已经拿到的组保护。
            const listed = session.listed.get(item.assetId);
            if (input.metadata === 1 && listed && listed.noteId == null && listed.rowVersion === item.rowVersion) continue;
            session.listed.set(item.assetId, { mime: item.mime, bytes: item.bytes, noteId: item.noteId,
              captionVersion: scope === 'wall' ? item.captionVersion : listed?.captionVersion,
              workDate: item.workDate, rowVersion: item.rowVersion, protected: item.protected === true || item.copies > 1 });
          }
        }
      }
      return { status, data: data || {} };
    } catch {
      return error(0, '暂时连不上主机，过一会儿再试');
    } finally {
      if (lock) purging.delete(lock);
      if (captionLock) captioning.delete(captionLock);
      for (const { key } of captions) captioning.delete(key);
    }
  }

  /**
   * 独立相纸摆放：只推进该资源的行版本，不动正文与其他贴。
   * 本地先记意图，服务端用 baseRow 做乐观锁；失败保留现有摆放并提示。
   */
  async function saveAssetPatch(assetId, patch = {}, association) {
    if (!user || needsLogin || stopped) return { ok: false, error: '这张相纸当前只读' };
    if (captioning.has(photoKey(user.id, assetId))) return { ok: false, error: '正在补批注，请稍后再试' };
    if (purging.has(photoKey(user.id, assetId)) || purged.has(photoKey(user.id, assetId))) return { ok: false, error: '这张相纸已移除' };
    const record = assetRecords.get(assetId);
    if (movingPictures.has(record)) return { ok: false, error: '图片正在移动，请稍后再试' };
    const todayOnly = association === 'today';
    const noteAssoc = association && !todayOnly ? association : null;
    if (!record || record.ownerId !== user.id || record.workDate !== (association ? today : viewDate) ||
        (record.noteId !== null && (!noteAssoc || record.noteId !== noteAssoc.noteId))) {
      return { ok: false, error: '没有这张独立图片' };
    }
    let base = record.placement;
    if (record.workDate !== today) {
      // 历史只挪眼前的相纸。即使传入整份摆放，也不能改批注、样式或删除状态。
      if (record.workDate > today || record.deleted || record.purged || record.syncedDeleted)
        return { ok: false, error: '这张相纸当前只读' };
      const point = {};
      for (const key of ['x', 'y']) if (Number.isFinite(patch?.[key])) point[key] = patch[key];
      if (!Object.keys(point).length) return { ok: false, error: '过去的相纸只能挪位置' };
      patch = point;
      // 另一台电脑改过相纸时，再拖一次沿用主机的新批注和样式。
      if (record.conflict) base = record.syncedPlacement;
    }
    const previous = { noteId: record.noteId, placement: record.placement, deleted: record.deleted };
    if (noteAssoc) record.noteId = noteAssoc.toBoard ? null : noteAssoc.noteId;
    record.placement = cleanAssetPlacement({ ...base, ...patch });
    if (typeof patch.deleted === 'boolean') record.deleted = patch.deleted;
    record.conflict = false;
    broadcast();
    try {
      await persistAsset(record);
    } catch {
      if (noteAssoc) { Object.assign(record, previous); broadcast(); }
      return { ok: false, error: '相纸摆放未能写入本机，编辑现场已保留' };
    }
    scheduleAsset(assetId, 220);
    return { ok: true };
  }

  /** 主机相纸与离线稿共用一份本机记录，避免旧摆放在删除后重新出现。 */
  function visibleAssets(date = viewDate) {
    const out = [];
    for (const record of assetRecords.values()) {
      if (record.workDate !== date || record.noteId != null || record.deleted || record.purged) continue;
      out.push({
        assetId: record.assetId,
        noteId: record.noteId,
        workDate: record.workDate,
        name: record.name,
        mime: record.mime,
        rowVersion: record.rowVersion || 1,
        placement: record.placement,
        status: record.persistFailed ? 'unsaved' : record.conflict ? 'conflict' : assetDirty(record) ? 'local' : 'saved',
      });
    }
    return out;
  }

  function snapshot() {
    // 读状态时也按当前时钟校准“今天”：离线跨日同样要先切到新的一天。
    refreshToday({ respectComposing: true });
    const live = [...records.values()].filter((r) => r.workDate === viewDate && !r.desired.deleted);
    const sorted = live.sort(
      (a, b) => a.desired.placement.z - b.desired.placement.z || a.noteId.localeCompare(b.noteId),
    );
    const localDays = [...records.values()].filter(r => !r.desired.deleted).map(r => r.workDate);
    const shelf = !needsLogin && user?.id === stickerShelf?.owner ? stickerShelf : null;
    if (shelf) for (const [date, rows] of shelf.days) if (rows.length) localDays.push(date);
    const sketchPhotos = [];
    for (const asset of assetRecords.values()) {
      if (asset.noteId == null && !asset.deleted && !asset.purged) localDays.push(asset.workDate);
      // 板内移除最后一张图也要在主机收稿后再次刷新；移动文字不改变引用。
      if (asset.noteId != null) {
        const paper = records.get(asset.noteId);
        if (paper && paper.desired.placement.color !== SKETCH_COLOR && paper.synced.placement.color !== SKETCH_COLOR) continue;
        sketchPhotos.push([asset.assetId, asset.noteId, asset.syncedNoteId, asset.rowVersion,
          asset.uploaded, asset.deleted, asset.purged, referencesPhoto(paper?.desired, asset.assetId),
          referencesPhoto(paper?.synced, asset.assetId)].join(':'));
      }
    }
    const history = [...new Set([...historyDays.keys(), ...localDays])]
      .filter((d) => d < today)
      .sort()
      .reverse()
      .map((date) => ({
        date,
        count: historyDays.get(date) ?? localDays.filter(day => day === date).length,
      }));
    const pending = [...records.values()].filter((r) => statusOf(r) !== 'saved').length + (dayQueue?.entries?.size || 0);
    return {
      user: user ? { id: user.id, name: user.name } : null,
      templateScope: user && !needsLogin ? templateScope : '',
      paperExtras,
      stickerSheets,
      paperClips: !!user && !needsLogin && paperClips,
      firstPagePending: canOpenFirstPage(),
      needsLogin,
      today,
      viewDate,
      editable: !!user && viewDate === today && !needsLogin,
      readOnly: viewDate !== today,
      timezone,
      kbSent: [...kbSent],
      notes: sorted.map(view),
      // 画板图片：主机摆放 + 本机已暂存未上传的，断网时也要能画回来。
      assets: visibleAssets(),
      sketchPhotoKey: sketchPhotos.length ? crypto.createHash('sha256').update(sketchPhotos.join('|')).digest('hex') : '',
      stickers: (shelf?.days.get(viewDate) || []).map(row => ({ ...row })),
      stickerLibrary: (shelf?.library || []).map(({ art, name }) => ({ art, name })),
      history,
      error: persistError || ([...assetRecords.values()].some(record => record.persistFailed) ? '相纸暂存失败，编辑现场已保留' : lastError),
      pending,
      lastSyncAt,
    };
  }

  function broadcast() {
    const state = snapshot();
    for (const listener of listeners) {
      try { listener(state); } catch { /* 呈现层的异常不能中断保存队列 */ }
    }
  }

  /**
   * 确认会话仍是同一账号。切账号或 401 后不能继续用旧身份发送待提交稿。
   * 返回 true 表示发送安全；false 表示这里不该再发（已自行处理状态）。
   */
  async function verifyIdentity() {
    return (await identityProblem()) === null;
  }

  // 只报告这次核对的结果。后台补传仍按布尔值判断，CLI 能区分断线与登录失效。
  async function identityProblem() {
    const owner = user?.id;
    if (!owner) return '桌面端还没有登录';
    let status;
    try {
      status = await request('GET', '/api/notes/status');
    } catch {
      // 断线：不发送，等下次重试；本机稿照旧保留。
      return '已连接桌面端，但联系不上主机。检查主机是否运行及网络连接，恢复后用 status 核对';
    }
    if (user?.id !== owner || needsLogin || stopped) return '桌面会话已变化，用 status 重新核对账号';
    if (status.status === 401) {
      detachUser('登录已失效，内容只在本机；重新登录同一账号后补传');
      return '主机已响应，登录已失效。在桌面端重新登录同一账号后用 status 核对';
    }
    if (status.status !== 200 || !status.data?.user?.id)
      return '主机已响应，但无法核对账号（HTTP ' + status.status + '）。检查主机状态后用 status 核对';
    if (status.data.user.id !== user.id) {
      // 会话已经换成别人：停掉当前队列，旧账号的本机稿留在原分区。
      detachUser('账号已经切换，这份稿留在原账号里');
      return '主机登录账号已切换，在桌面端确认账号后用 status 核对';
    }
    identityChecked = true;
    updatePhotoSession(owner, status.data);
    timezone = validTimeZone(status.data.timezone, timezone);
    if (DATE.test(String(status.data.today))) {
      refreshToday({ respectComposing: true, next: status.data.today });
    }
    return null;
  }

  // 能力跟主机和账号一起离线恢复。遇到旧主机时保留本机稿，不能让旧版把保留色清成黄纸。
  function updateClipSupport(enabled, remember = true) {
    if (paperClips === enabled) return;
    paperClips = enabled;
    if (remember && user && !needsLogin) track(local.rememberIdentity(user, timezone, paperClips).catch(() => {}));
    if (paperClips) for (const record of records.values()) {
      if (record.desired.placement.color === CLIP_COLOR && isDirty(record)) schedule(record.noteId);
    }
  }

  function updatePhotoSession(owner, status, remember = true) {
    updateClipSupport(status.paperClips === true, remember);
    photoSession ??= { owner, listed: new Map() };
    photoSession.sketchImages = status.sketchImages === true;
    photoSession.stickers = status.stickers === true;
    photoSession.stickerDelete = status.stickerDelete === true;
    photoSession.multipartAsset = status.multipartAsset === true;
  }

  // 后台任务可能在电脑关机后执行。仅在登录和语言变化时同步，普通轮询不争抢其他设备的选择。
  let languageFlight = null, languagePending = false;
  function syncInterfaceLanguage() {
    if (!interfaceLanguage || !user || needsLogin || stopped) return;
    languagePending = true;
    if (languageFlight) return languageFlight;
    languageFlight = (async () => {
      while (languagePending && user && !needsLogin && !stopped) {
        languagePending = false;
        const owner = user.id, epoch = identityEpoch, language = interfaceLanguage();
        const result = await request('POST', '/api/notes/interface-language',
          { expectedOwnerId: owner, language }, { timeoutMs: 6000 }).catch(() => null);
        if (epoch !== identityEpoch || owner !== user?.id || language !== interfaceLanguage()) continue;
        // 旧主机没有此接口。断线时借用现有轮询重试，界面切换和本机存稿不等网络。
        if (!result || result.status >= 500) { languagePending = true; break; }
      }
    })().finally(() => { languageFlight = null; });
    return languageFlight;
  }

  async function request(method, urlPath, body, reqOpts = {}) {
    if (interfaceLanguage && method === 'POST' &&
        ['/api/notes/review', '/api/notes/kb/run', '/api/notes/kb/summary'].includes(urlPath)) {
      body = { ...body, expectedOwnerId: user?.id, interfaceLanguage: interfaceLanguage() };
    }
    const isReview = urlPath.startsWith('/api/notes/review');
    const isUpload = urlPath === '/api/notes/asset/create' || urlPath === '/api/notes/sticker/upload';
    const timeoutMs = Number.isFinite(reqOpts.timeoutMs)
      ? Math.max(10, reqOpts.timeoutMs)
      : (isReview ? timeouts.reviewMs : (isUpload ? timeouts.uploadMs : timeouts.defaultMs));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('request timeout')), timeoutMs);
    timer.unref?.();
    try {
      // 表单的分隔符与请求头必须由同一次 fetch 生成。
      const json = body !== undefined && !(body instanceof FormData);
      const res = await call(`${base}${urlPath}`, {
        method,
        headers: json ? { 'Content-Type': 'application/json' } : {},
        body: json ? JSON.stringify(body) : body,
        signal: controller.signal,
      });
      let data = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }
      return { status: res.status, data };
    } finally {
      clearTimeout(timer);
    }
  }

  function stopTimers() {
    languagePending = false;
    for (const waiting of uploadQueue.splice(0)) waiting.resolve(false);
    clearTimeout(dayRetry);
    clearTimeout(photoHistoryTimer);
    remoteReads.clear();
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    for (const timer of assetTimers.values()) clearTimeout(timer);
    assetTimers.clear();
  }

  function schedule(noteId, delay = 0) {
    if (!user || needsLogin || stopped) return;
    if (timers.has(noteId)) return;
    const timer = setTimeout(() => {
      timers.delete(noteId);
      void pump(noteId);
    }, delay);
    timer.unref?.();
    timers.set(noteId, timer);
  }

  function scheduleAll(delay = 0) {
    for (const noteId of records.keys()) schedule(noteId, delay);
    void flushDayMeta();
  }

  /** 这一步要提交什么；没有差异就返回 null。 */
  function nextOp(record) {
    // 饮品一排的正文是纯文本时间，只能按 v1 存。0.2.2 检核时曾误按 v2 交给主机被拒，这里改回 v1 重发
    //（被拒的那一次主机没有收下，丢掉重来不会重复）。
    if ((DRINK_COLORS.includes(record.desired.placement.color) && record.desired.formatVersion !== 1 && !String(record.desired.body).trimStart().startsWith('{'))
        || (record.desired.placement.color === SKETCH_COLOR && record.desired.formatVersion !== 1)) {
      record.desired.formatVersion = 1;
      if (record.op && record.op.formatVersion !== 1) record.op = null;
    }
    if (record.rejected) {
      if (record.rejected.sig === desiredSig(record)) {
        if (record.op) record.op = null;
        return null;
      }
      record.rejected = null;
    }
    return record.op ?? desiredOp(record);
  }

  /** 只计算当前稿与主机的第一项差异，不修改队列或分配请求编号。 */
  function desiredOp(record) {
    if (!record.created) {
      return {
        kind: 'create',
        opId: null,
        body: createBody(record.desired),
        formatVersion: record.desired.formatVersion,
        placement: record.desired.placement,
        baseRev: 0,
        baseRow: 0,
      };
    }
    // 主机拒绝给已撕掉的纸补图、补正文。即使离线插图后马上撕掉，也先存好可撤回的原稿。
    if (clipRemoved(record)) return null;
    const saveBeforeDelete = record.desired.deleted && (
      (record.desired.placement.color === SKETCH_COLOR && record.desired.body !== record.synced.body) ||
      (record.desired.placement.color === CLIP_COLOR && (record.desired.body !== record.synced.body ||
        !samePlacement(record.desired.placement, record.synced.placement))));
    if (record.desired.deleted !== record.synced.deleted && !saveBeforeDelete) {
      const kind = record.desired.deleted ? 'delete' : 'restore';
      return { kind, opId: null, baseRev: 0, baseRow: 0 };
    }
    if (record.desired.body !== record.synced.body || record.desired.formatVersion !== record.synced.formatVersion) {
      return {
        kind: 'save',
        opId: null,
        body: record.desired.body,
        formatVersion: record.desired.formatVersion,
        baseRev: record.synced.contentRev,
        baseRow: 0,
      };
    }
    if (!samePlacement(record.desired.placement, record.synced.placement)) {
      return {
        kind: 'placement',
        opId: null,
        placement: record.desired.placement,
        baseRev: 0,
        baseRow: record.synced.rowVersion,
      };
    }
    return null;
  }

  /** 一张贴一个通道。opId 在发送前落盘，回执丢失后重试仍是同一次操作。 */
  function pump(noteId) {
    const record = records.get(noteId);
    if (!record || !user || needsLogin || stopped || record.conflict || movingPictures.has(record)) return;
    const pending = inFlight.get(record);
    if (pending) return pending;
    const task = sendNext(noteId, record).finally(() => inFlight.delete(record));
    inFlight.set(record, task);
    return task;
  }

  async function sendNext(noteId, record) {
    // 分区归属必须和当前登录账号一致，否则就可能是切账号后的旧队列。
    if (record.ownerId !== user.id) return;
    // 断线或未确认身份后，先复核会话再发送：不能把上一个账号的稿发进新会话。
    if (!identityChecked) {
      const same = await verifyIdentity();
      if (!same) {
        schedule(noteId, 4000);
        return;
      }
    }
    if (!paperClips && record.desired.placement.color === CLIP_COLOR) return;
    const next = nextOp(record);
    if (!next) return;
    if (!record.op && record.desired.placement.color === SKETCH_COLOR && (next.kind === 'save' || next.kind === 'delete')) {
      // 平时只等本次引用的图。撕纸前一并等完刚刚撤销的插图，保留重做的原件。
      const images = next.kind === 'delete' ? [...assetRecords.values()] :
        sketchImages(sketchSheet(next.body)).map(shape => assetRecords.get(shape.assetId));
      const pending = images.filter(asset => asset?.noteId === noteId && !asset.uploaded);
      if (pending.length) {
        await Promise.all(pending.map(asset => pumpAsset(asset.assetId)));
        if (stopped || needsLogin || records.get(noteId) !== record) return;
        if (next.kind === 'delete' ? !record.desired.deleted : record.desired.body !== next.body) return schedule(noteId);
        if (pending.some(asset => !asset.uploaded)) return schedule(noteId, 4000);
      }
    }
    const op = record.op ?? { ...next, opId: crypto.randomUUID() };
    record.op = op;

    // 先落盘再发送：进程被杀后重开，还能用同一个 opId 重试。
    if (!(await persist(record))) {
      schedule(noteId, 4000);
      return;
    }
    if (stopped || user?.id !== record.ownerId || records.get(noteId) !== record) return;
    broadcast();

    const payload = { opId: op.opId, noteId, expectedOwnerId: record.ownerId };
    if (op.kind === 'create' || op.kind === 'save') {
      payload.body = op.body;
      payload.formatVersion = op.formatVersion;
    }
    if (op.kind === 'create') {
      payload.workDate = record.workDate;
      payload.placement = op.placement;
    }
    if (op.kind === 'save') payload.baseRev = op.baseRev;
    if (op.kind === 'placement') {
      payload.placement = op.placement;
      payload.baseRow = op.baseRow;
    }

    const sentOp = {
      ...op,
      placement: op.placement ? cleanPlacement(op.placement) : undefined,
    };
    let result;
    try {
      result = await request('POST', `/api/notes/${sentOp.kind}`, payload);
    } catch {
      identityChecked = false;
      record._retryCount = (record._retryCount || 0) + 1;
      lastError = '暂时连不上主机，已暂存在本机，恢复后自动补传';
      broadcast();
      schedule(noteId, backoffDelay(record._retryCount));
      return;
    }

    if (user?.id !== record.ownerId || records.get(noteId) !== record) return;
    if (result.status === 401) {
      detachUser('登录已失效，内容只在本机；重新登录同一账号后补传');
      return;
    }

    if (result.status === 200 && result.data && result.data.note) {
      const note = result.data.note;
      // 自动摆回的饮品和旧版规划贴都有固定编号。离线补传的空白不能覆盖另一台已经记下的内容。
      const racedDaily = op.kind === 'create' && result.data.created === false &&
        (noteId === dailyPlanId(record.workDate) || DAILY_DRINKS.some(d => noteId === dailyDrinkId(d.key, record.workDate)));
      const untouchedDaily = racedDaily && record.desired.body === '' && record.desired.formatVersion === 1
        && !record.desired.deleted && samePlacement(record.desired.placement, record.synced.placement);
      record.synced = {
        body: cleanBody(note.body),
        formatVersion: bodyFormatVersion(note.body, note.formatVersion ?? op.formatVersion),
        placement: cleanPlacement(note.placement),
        deleted: note.deleted === true,
        contentRev: Number(note.contentRev) || 0,
        rowVersion: Number(note.rowVersion) || 0,
      };
      if (op.kind === 'create') record.created = true;
      if (untouchedDaily) {
        const { body, formatVersion, placement, deleted } = record.synced;
        record.desired = { body, formatVersion, placement, deleted };
      }
      // 回执只确认它自己那一版：synced 更新到服务结果后，如果 desired 在途中又被改过，
      // nextOp 仍会给出新的差异，继续提交——旧回执不会清掉之后的新输入。
      record.op = null;
      record.rejected = null;
      record._retryCount = 0;
      lastError = '';
      if (racedDaily && !untouchedDaily && isDirty(record) &&
          (record.synced.contentRev > 1 || record.synced.rowVersion > 1 || record.synced.deleted ||
            record.synced.body !== '' || record.synced.formatVersion !== 1)) {
        record.conflict = { latest: note, revisions: [], at: new Date().toISOString(), deletedRemote: record.synced.deleted };
        lastError = '今天的起始贴已在别处修改，本机稿已保留';
      }
      lastSyncAt = new Date().toISOString();
      await persist(record);
      broadcast();
      if (nextOp(record)) schedule(noteId, 0);
      return;
    }

    if (result.status === 409 && result.data && result.data.code === 'conflict') {
      record.conflict = {
        latest: result.data.latest || null,
        revisions: Array.isArray(result.data.revisions) ? result.data.revisions : [],
        at: new Date().toISOString(),
      };
      record.op = null;
      lastError = '这张贴已在别处改过，本机稿还在，请选择处理方式';
      await persist(record);
      broadcast();
      return;
    }

    if (result.status === 409 && result.data && result.data.code === 'deleted') {
      record.conflict = { latest: { deleted: true }, revisions: [], at: new Date().toISOString(), deletedRemote: true };
      record.op = null;
      lastError = '这张便利贴已在别处删除，本机还有一份稿';
      await persist(record);
      broadcast();
      return;
    }

    if (result.status === 404 && result.data && /没有这张便利贴/.test(String(result.data.error))) {
      // 服务端没有这张贴（例如数据被清过）：重新走创建，内容以本机稿为准。
      record.created = false;
      record.op = null;
      record.synced = { body: '', formatVersion: 1, placement: cleanPlacement(record.synced.placement), deleted: false, contentRev: 0, rowVersion: 0 };
      await persist(record);
      schedule(noteId, 0);
      return;
    }

    if (PERMANENT_4XX.has(result.status)) {
      // 确定无效的这一版停止自动重放；仅当实际发送的 op 快照仍与当前 desired 一致时才写入 rejected。
      record.op = null;
      record._retryCount = 0;
      const msg = (result.data && result.data.error) || '内容格式或大小未被主机接收，本机稿已保留';
      if (!opMatchesDesired(sentOp, record)) {
        record.rejected = null;
        await persist(record);
        broadcast();
        schedule(noteId, 0);
        return;
      }
      record.rejected = { sig: desiredSig(record), status: result.status, error: msg, at: new Date().toISOString() };
      lastError = msg;
      await persist(record);
      broadcast();
      return;
    }

    record._retryCount = (record._retryCount || 0) + 1;
    lastError = (result.data && result.data.error) || '保存失败，稍后自动重试';
    broadcast();
    schedule(noteId, backoffDelay(record._retryCount));
  }

  function ensureUser() {
    if (!identityFlight) {
      const epoch = identityEpoch;
      identityFlight = readIdentity(epoch).finally(() => {
        if (epoch === identityEpoch) identityFlight = null;
      });
    }
    return identityFlight;
  }

  async function readIdentity(epoch) {
    try {
      const status = await request('GET', '/api/notes/status');
      if (epoch !== identityEpoch) return false;
      if (status.status === 401) {
        // 从未确认过身份时是“未登录”；确认过才按“同一账号断线”处理。
        if (user) detachUser('登录已失效，内容只在本机；重新登录同一账号后补传');
        else {
          needsLogin = true;
          lastError = LOGIN_HINT;
          broadcast();
        }
        return false;
      }
      if (status.status === 404) {
        return recoverOffline(epoch, '主机还是旧版本，没有便利贴接口；请在主机更新服务后再用');
      }
      if (status.status !== 200 || !status.data || !status.data.user) {
        return recoverOffline(epoch, '主机暂时不可用，本机稿会继续补传', '主机暂时不可用');
      }
      const next = status.data.user;
      needsLogin = false;
      identityChecked = true;
      if (isLoginHint(lastError)) lastError = '';
      timezone = validTimeZone(status.data.timezone, timezone);
      const servedToday = DATE.test(String(status.data.today)) ? status.data.today : zoneToday();
      if (!user || user.id !== next.id) {
        // 换账号：只换分区，旧账号的本机稿留在原目录，不显示也不发送。
        photoSession = null;
        user = { id: next.id, name: next.name };
        today = servedToday;
        records.clear();
        historyDays.clear();
        kbSent.clear();
        composing.clear();
        stopTimers();
        // 换账号：本机图片记录按分区重载，绝不跨账号显示或补传。
        assetRecords.clear();
        stickerShelf = null;
        viewDate = today;
        await loadLocal();
      } else {
        user = { id: next.id, name: next.name };
        if (!dayQueue?.entries) await loadDayQueue(next.id);
        if (epoch !== identityEpoch) return false;
        refreshToday({ respectComposing: true, next: servedToday });
      }
      if (epoch !== identityEpoch) return false;
      if (user?.id === next.id && !needsLogin) updatePhotoSession(next.id, status.data, false);
      if (viewDate > today) viewDate = today;
      track(local.rememberIdentity(user, timezone, paperClips).catch(() => {}));
      broadcast();
      return true;
    } catch {
      return recoverOffline(epoch, '连不上主机，已暂存在本机的内容会补传', '连不上主机');
    }
  }

  /** 仅在主机不可用时接回已确认过的本机稿。明确的 401 不走离线恢复。 */
  async function recoverOffline(epoch, message, noUserMessage = message) {
    if (epoch !== identityEpoch) return false;
    identityChecked = false;
    needsLogin = false;
    if (!user) {
      const last = await local.lastIdentity();
      if (epoch !== identityEpoch) return false;
      if (last) {
        timezone = validTimeZone(last.timezone, timezone);
        user = { id: last.id, name: last.name };
        today = zoneToday();
        viewDate = today;
        await loadLocal();
        if (epoch !== identityEpoch) return false;
        paperClips = last.paperClips === true;
      }
    }
    lastError = user ? message : noUserMessage;
    broadcast();
    return !!user;
  }

  async function loadLocal() {
    const owner = user?.id;
    if (!owner) return;
    firstPageDate = '';
    paperExtras = undefined;
    stickerSheets = false;
    paperClips = false;
    // 「我的模板」留在本机。只交给窗口当前主机和账号分区的摘要，离线重开仍落在同一本。
    templateScope = crypto.createHash('sha256').update(local.userDir(owner)).digest('hex');
    await loadDayQueue(owner);
    if (user?.id !== owner) return;
    const localRecords = await local.list(owner);
    if (user?.id !== owner) return;
    for (const raw of localRecords) {
      const record = hydrate(raw);
      if (!record) continue;
      // 只接回属于当前账号的记录；分区目录之外的一律不认。
      if (record.ownerId !== owner || records.has(record.noteId)) continue;
      records.set(record.noteId, record);
    }
    await Promise.all([loadLocalAssets(), loadStickerShelf(owner), readTools()]);
  }

  // 贴纸只缓存已获主机确认的图案和摆放，按主机、账号分开。原图不写入索引或涂鸦板正文。
  async function loadStickerShelf(owner) {
    const dir = path.join(path.dirname(local.userDir(owner)), 'stickers');
    const shelf = { owner, dir, days: new Map(), library: [], busy: new Set(), revision: 0, session: 0 };
    await stickerWrites;
    try {
      const index = JSON.parse(await fsp.readFile(path.join(dir, 'index.json'), 'utf8'));
      if (index?.v === 1 && index.ownerId === owner && Array.isArray(index.stickerLibrary) && index.stickerLibrary.every(stickerArt)) {
        shelf.library = index.stickerLibrary;
        for (const [date, rows] of Object.entries(index.days || {})) {
          if (DATE.test(date) && boardStickers(rows, shelf.library)) shelf.days.set(date, rows);
        }
      }
    } catch { /* 没有缓存或索引损坏时从主机重新取。 */ }
    if (user?.id === owner) stickerShelf = shelf;
  }

  function cacheStickers(shelf, art, bytes, saveIndex = true, removed = []) {
    stickerWrites = track(stickerWrites.then(async () => {
      await fsp.mkdir(shelf.dir, { recursive: true });
      if (art && shelf.library.some(row => row.art === art)) await writeDurable(path.join(shelf.dir, art), bytes);
      if (saveIndex) await writeDurable(path.join(shelf.dir, 'index.json'), JSON.stringify({
        v: 1, ownerId: shelf.owner, stickerLibrary: shelf.library, days: Object.fromEntries(shelf.days),
      }));
      for (const id of removed) if (USER_ART.test(id)) await fsp.rm(path.join(shelf.dir, id), { force: true });
    }).catch(() => {
      if (shelf === stickerShelf) lastError = '贴纸已存到主机，本机缓存暂存失败';
    }));
    return stickerWrites;
  }

  /** 断线重开：本机图片记录复原，未上传的继续排队补传。 */
  async function loadLocalAssets() {
    const owner = user?.id;
    if (!owner) return;
    for (const raw of await local.listAssetRecords(owner)) {
      if (user?.id !== owner) return;
      if (!raw || !NOTE_ID.test(String(raw.assetId)) || raw.ownerId !== owner) continue;
      const key = photoKey(owner, raw.assetId);
      if (raw.purged === true) {
        if (raw.conflict) purged.set(key, true);
        else await cleanupPhoto(owner, raw.assetId, () => local.removeAsset(owner, raw.assetId));
        continue;
      }
      if (purged.has(key)) continue;
      const record = {
        assetId: raw.assetId,
        opId: String(raw.opId || crypto.randomUUID()),
        ownerId: raw.ownerId,
        noteId: raw.noteId ?? null,
        createNoteId: Object.hasOwn(raw, 'createNoteId') ? raw.createNoteId : raw.noteId ?? null,
        syncedNoteId: Object.hasOwn(raw, 'syncedNoteId') ? raw.syncedNoteId : raw.noteId ?? null,
        workDate: DATE.test(String(raw.workDate || '')) ? raw.workDate : today,
        name: String(raw.name || 'image.png'),
        mime: String(raw.mime || 'image/png'),
        ext: String(raw.ext || 'png'),
        placement: cleanAssetPlacement(raw.placement),
        createPlacement: cleanAssetPlacement(raw.createPlacement ?? raw.placement),
        syncedPlacement: cleanAssetPlacement(raw.syncedPlacement ?? raw.placement),
        rowVersion: Number(raw.rowVersion) || 1,
        syncedDeleted: raw.syncedDeleted ?? raw.deleted === true,
        change: ['place', 'delete', 'restore'].includes(raw.change?.kind) ? raw.change : null,
        rejected: raw.rejected && typeof raw.rejected.sig === 'string' ? raw.rejected : null,
        conflict: raw.conflict === true,
        uploaded: raw.uploaded === true,
        deleted: raw.deleted === true,
        persistFailed: false,
      };
      // opId 必须沿用本机记录：重开后补传仍是同一次操作。
      assetRecords.set(record.assetId, record);
      if (assetDirty(record) && !record.conflict && (!record.rejected || record.rejected.sig !== assetSig(record))) scheduleAsset(record.assetId, 800);
    }
  }

  // 日数据与「带到今天」共用同一份原图记录。旧记录能否替换由请求发起方核对。
  function rememberRemoteAsset(owner, date, asset, newer) {
    if (typeof asset?.assetId !== 'string' || !NOTE_ID.test(asset.assetId) || (asset.workDate && asset.workDate !== date) || asset.deleted) return;
    if (purged.has(photoKey(owner, asset.assetId))) return;
    const existing = assetRecords.get(asset.assetId);
    if (existing && !newer(existing, asset.rowVersion)) return;
    const placement = cleanAssetPlacement(asset.placement);
    const noteId = asset.noteId ?? null;
    const record = {
      ...asset, noteId, ownerId: owner, workDate: date, uploaded: true, pendingWrite: existing?.pendingWrite,
      syncedNoteId: noteId, createNoteId: noteId, placement, syncedPlacement: placement, createPlacement: placement,
      syncedDeleted: false, deleted: false,
    };
    assetRecords.set(asset.assetId, record);
    void persistAsset(record).catch(() => {});
  }

  async function loadRemote(date) {
    const owner = user?.id;
    if (!owner || needsLogin || stopped) return;
    // 查今天会触发主机接力。昨天关掉钉子后立即退出，或离线跨日，先交完分区和其中接力纸的位置。
    if (date === today && paperClips && identityChecked) {
      const rows = [...records.values()].filter(r => r.ownerId === owner && r.workDate < date);
      const days = new Set(rows.filter(r => r.desired.placement.color === CLIP_COLOR).map(r => r.workDate));
      const pending = rows.filter(r => days.has(r.workDate) && (r.op || isDirty(r)) &&
        (r.desired.placement.color === CLIP_COLOR || [r.desired.body, r.synced.body].some(text => text.includes('"autoCarry"'))));
      for (let round = 0; round < 4; round++) {
        const ready = pending.filter(r => records.get(r.noteId) === r && !r.conflict && !r.rejected && !r.persistFailed &&
          !movingPictures.has(r) && (r.op || isDirty(r)));
        if (!ready.length) break;
        await Promise.all(ready.map(r => pump(r.noteId)));
        if (owner !== user?.id || stopped || needsLogin || today !== date || !identityChecked) return;
      }
    }
    const shelf = stickerShelf;
    const revision = shelf?.revision;
    // 只接管请求前后都干净的缓存。期间新建、编辑再撤销或刚提交的稿也留到下次核对。
    const clean = record => record.ownerId === owner && record.workDate === date && !record.persistFailed && !record.conflict &&
      !movingPictures.has(record) && !composing.has('sticky-drag') &&
      (record.assetId ? !assetDirty(record) && !assetFlights.has(record)
        : !record.op && !isDirty(record) && !inFlight.has(record) && !composing.has(record.noteId));
    const before = new Map();
    for (const rows of [records, assetRecords]) {
      for (const record of rows.values()) if (clean(record)) before.set(record, record.pendingWrite);
    }
    const newer = (record, version) => before.has(record) && before.get(record) === record.pendingWrite &&
      clean(record) && Number.isSafeInteger(version) && version > (record.synced?.rowVersion ?? record.rowVersion);
    remoteReads.set(date, before);
    let res;
    try {
      const y = drinkHome(date, owner, DAILY_WATER)?.y;
      const reserve = Number.isInteger(y) && y >= 0 && y <= 96 ? `&waterY=${y}` : '';
      res = await request('GET', `/api/notes/day?date=${date}${reserve}&paperClips=1`);
      if (remoteReads.get(date) !== before || user?.id !== owner || needsLogin || stopped) return;
    } catch {
      return; // 离线：只用本机稿
    } finally {
      if (remoteReads.get(date) === before) remoteReads.delete(date);
    }
    if (res.status === 401) {
      detachUser('登录已失效，内容只在本机；重新登录同一账号后补传');
      return;
    }
    if (res.status !== 200 || res.data?.date !== date || !Array.isArray(res.data.notes)) return;
    if (res.data.ownerId !== undefined && res.data.ownerId !== owner) return;
    if (date === today && res.data.ownerId === owner) {
      paperExtras = res.data.paperExtras === true;
      // 旧主机可能已有复制签，但不认识新版贴纸编号。只有当日同账号的回执可开启。
      stickerSheets = paperExtras && res.data.stickerSheets === true;
      updateClipSupport(res.data.paperClips === true);
      firstPageDate = res.data.firstPagePending === true ? date : '';
    }
    // 当天拉取的旧快照不能覆盖刚刚提交的贴纸或自定义图案。
    const { stickers, stickerLibrary } = res.data;
    if (shelf && shelf === stickerShelf && shelf.owner === res.data.ownerId && shelf.revision === revision &&
        !shelf.busy.size && Array.isArray(stickerLibrary) && stickerLibrary.every(stickerArt) && boardStickers(stickers, stickerLibrary) &&
        (JSON.stringify(shelf.library) !== JSON.stringify(stickerLibrary) || JSON.stringify(shelf.days.get(date) || []) !== JSON.stringify(stickers))) {
      const available = new Set(stickerLibrary.map(row => row.art));
      const removed = shelf.library.map(row => row.art).filter(art => !available.has(art));
      if (removed.length) for (const [day, rows] of shelf.days) shelf.days.set(day, rows.filter(row => !removed.includes(row.art)));
      shelf.library = stickerLibrary;
      shelf.days.set(date, stickers);
      void cacheStickers(shelf, null, null, true, removed);
    }
    // 知识库：这一天里已经寄到的星（编号）。小镇在这些星上盖「寄到了」的邮戳。
    if (Array.isArray(res.data.kbSent)) for (const key of res.data.kbSent) if (STAR_KEY.test(String(key))) kbSent.add(String(key));
    // 画板独立图片与贴内图片都缓存元数据，原图仍单独存放。
    if (Array.isArray(res.data.assets)) {
      for (const asset of res.data.assets) rememberRemoteAsset(owner, date, asset, newer);
    }
    if (Array.isArray(res.data.attachedAssets)) {
      for (const asset of res.data.attachedAssets) {
        if (typeof asset?.noteId === 'string' && NOTE_ID.test(asset.noteId)) rememberRemoteAsset(owner, date, asset, newer);
      }
    }
    const remoteNotes = res.data.notes.filter(note => note && !note.deleted);
    if (res.data.deletedDailyPlan?.noteId === dailyPlanId(date)) remoteNotes.push(res.data.deletedDailyPlan);
    for (const note of remoteNotes) {
      if (typeof note.noteId !== 'string' || !NOTE_ID.test(note.noteId) || note.workDate !== date) continue;
      const existing = records.get(note.noteId);
      // 本机有未提交差异或冲突时不覆盖；否则以服务为准并同步本机缓存。
      if (existing && !newer(existing, note.rowVersion)) continue;
      const record = recordFromServer(note, owner);
      record.pendingWrite = existing?.pendingWrite;
      records.set(record.noteId, record);
      void persist(record);
    }
    // 空列表不是删除证据。旧主机无标记时照旧保留；仅明确的永久删除标记会清理原图。
    const deleted = res.data.deletions;
    if (res.data.ownerId !== owner || !Array.isArray(deleted?.notes) || !Array.isArray(deleted.assets)) return;
    for (const marker of deleted.notes) {
      const record = records.get(marker?.noteId);
      if (!record || !newer(record, marker.rowVersion)) continue;
      record.synced.rowVersion = marker.rowVersion;
      record.synced.deleted = record.desired.deleted = true;
      void persist(record);
    }
    const cleanups = [];
    for (const marker of deleted.assets) {
      if (marker?.purged === true) {
        cleanups.push(purgeLocal(owner, date, marker));
        continue;
      }
      const record = assetRecords.get(marker?.assetId);
      if (!record || !newer(record, marker.rowVersion)) continue;
      record.rowVersion = marker.rowVersion;
      record.syncedDeleted = record.deleted = true;
      void persistAsset(record).catch(() => {});
    }
    if (cleanups.length) await Promise.all(cleanups);
  }

  async function loadHistory() {
    const owner = user?.id;
    if (!owner || needsLogin) return;
    try {
      const result = await request('GET', '/api/notes/history');
      if (user?.id !== owner || result.status !== 200 || !Array.isArray(result.data?.dates)) return;
      historyDays.clear();
      for (const row of result.data.dates) {
        if (DATE.test(String(row?.date))) historyDays.set(row.date, Number(row.count) || 0);
      }
      broadcast();
    } catch { /* 离线时从本机记录推导日期 */ }
  }

  async function switchDate(date) {
    if (!DATE.test(date) || date > today || !user) return;
    viewDate = date;
    broadcast();
    if (date === today) await loadToday(date);
    else await loadRemote(date);
    broadcast();
  }

  /** 月历用的一个月概览。只在联网时可用；失败返回 null。 */
  async function monthSummary(month) {
    const owner = user?.id;
    if (!owner || needsLogin || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return null;
    try {
      const result = await request('GET', `/api/notes/month?month=${encodeURIComponent(month)}`);
      return user?.id === owner && result.status === 200 ? result.data : null;
    } catch { return null; }
  }

  /** 饮品统计纸用的一年：每天每种饮品几杯。只在联网时可用；失败返回 null。 */
  async function drinkYear(year) {
    const owner = user?.id;
    if (!owner || needsLogin || !/^\d{4}$/.test(year)) return null;
    try {
      const result = await request('GET', `/api/notes/drinks?year=${encodeURIComponent(year)}`);
      return user?.id === owner && result.status === 200 ? result.data : null;
    } catch { return null; }
  }

  /** 键鼠统计纸用的一年：每天一共按了几下。只在联网时可用；失败返回 null。 */
  async function keyYear(year) {
    const owner = user?.id;
    if (!owner || needsLogin || !/^\d{4}$/.test(year)) return null;
    try {
      const result = await request('GET', `/api/notes/keys?year=${encodeURIComponent(year)}`);
      return user?.id === owner && result.status === 200 ? result.data : null;
    } catch { return null; }
  }

  async function loadDayQueue(owner) {
    const queue = dayQueue = { owner, entries: null, flight: null };
    await dayWrite;
    try { queue.entries = await local.readDayMeta(owner); }
    catch { lastError = '图章暂存不可读，已保留原文件'; }
  }

  function dayQueueActive(queue) {
    return queue?.entries && dayQueue === queue && user?.id === queue.owner && !stopped && !needsLogin;
  }

  // 同一文件的改章和确认串行落盘。仅在写入成功后替换内存，写失败时界面能回滚到上一次选择。
  function saveDayEntry(queue, entry, confirmed = false) {
    dayWrite = track(dayWrite.then(async () => {
      if (confirmed && queue.entries.get(entry.date) !== entry) return true;
      const next = new Map(queue.entries);
      if (confirmed) next.delete(entry.date);
      else next.set(entry.date, entry);
      await local.writeDayMeta(queue.owner, next);
      queue.entries = next;
      return true;
    }).catch(() => false));
    return dayWrite;
  }

  async function sendDayMeta(queue) {
    if (!(await verifyIdentity())) return;
    for (const entry of queue.entries.values()) {
      if (!dayQueueActive(queue)) return;
      if (queue.entries.get(entry.date) !== entry) continue;
      const result = await request('POST', '/api/notes/day-meta', { ...entry, expectedOwnerId: queue.owner });
      if (!dayQueueActive(queue)) return;
      if (result.status === 401) return detachUser('登录已失效，内容只在本机；重新登录同一账号后补传');
      if (PERMANENT_4XX.has(result.status)) {
        entry.rejected = true;
        continue;
      }
      const ack = result.data;
      if (result.status !== 200 || ack?.date !== entry.date || ack.weather !== entry.weather || ack.mood !== entry.mood) continue;
      if (await saveDayEntry(queue, entry, true) && dayQueueActive(queue)) broadcast();
    }
  }

  function flushDayMeta() {
    const queue = dayQueue;
    if (!dayQueueActive(queue) || !queue.entries.size) return;
    if (queue.flight) return queue.flight;
    clearTimeout(dayRetry);
    const sent = queue.entries;
    queue.flight = sendDayMeta(queue).catch(() => { /* 断线后按原操作编号重试 */ }).finally(() => {
      queue.flight = null;
      if (!dayQueueActive(queue) || !queue.entries.size) return;
      const pending = [...queue.entries.values()].filter(entry => !entry.rejected);
      if (!pending.length) return;
      // 等回执时又改了图章，立即接着发。普通断线稍后重试。
      const changed = [...queue.entries].some(([date, entry]) => sent.get(date) !== entry);
      dayRetry = setTimeout(flushDayMeta, changed ? 0 : 4000);
      dayRetry.unref?.();
    });
    return queue.flight;
  }

  async function dayMeta(date, patch) {
    const queue = dayQueue;
    if (!dayQueueActive(queue) || !DATE.test(date) || date > today) return null;
    if (patch) {
      if (patch.accountName !== undefined && patch.accountName !== user.name) return null;
      const entry = { date, weather: String(patch.weather ?? ''), mood: String(patch.mood ?? ''), opId: crypto.randomUUID() };
      if (!(await saveDayEntry(queue, entry)) || dayQueue !== queue) return null;
      void flushDayMeta();
      return { date, weather: entry.weather, mood: entry.mood, pending: true };
    }
    await dayWrite;
    if (!dayQueueActive(queue)) return null;
    const waiting = queue.entries.get(date);
    if (waiting) { void flushDayMeta(); return { date, weather: waiting.weather, mood: waiting.mood, pending: true }; }
    try {
      const result = await request('GET', `/api/notes/day-meta?date=${encodeURIComponent(date)}&expectedOwnerId=${encodeURIComponent(queue.owner)}`);
      if (!dayQueueActive(queue)) return null;
      if (result.status === 401) detachUser('登录已失效，内容只在本机；重新登录同一账号后补传');
      return result.status === 200 && result.data?.date === date ? result.data : null;
    } catch { return null; }
  }

  /** 来信：所有人共用的一组，只读已寄出的（检核主机还带草稿）。没登录或没连上时给 null。 */
  async function letters() {
    const owner = user?.id;
    if (!owner || needsLogin) return null;
    try {
      const result = await request('GET', '/api/letters');
      return user?.id === owner && result.status === 200 && Array.isArray(result.data?.letters) ? result.data.letters : null;
    } catch { return null; }
  }

  /**
   * 知识库窗口的翻看和整理：只走主机 /api/notes/kb/ 这一组。
   * 「现在就理」寄到了东西：把小镇在看的日子和今天重新读一遍，寄到的星跟着盖上邮戳。
   */
  async function kb(method, urlPath, body) {
    const owner = user?.id;
    if (!owner || needsLogin) return { status: 401, data: { error: '请先登录' } };
    if (!['GET', 'POST'].includes(method) || !/^\/api\/notes\/kb\/[a-z/]+(\?id=[\w-]{1,80})?$/.test(String(urlPath))) {
      return { status: 400, data: { error: '不认识的请求' } };
    }
    try {
      // 刚给涂鸦板加星或扣星就打开知识库时，先交完这一批，避免漏掉新星或寄出已摘掉的星。
      if (urlPath === '/api/notes/kb/overview' || urlPath === '/api/notes/kb/run') {
        const pending = () => [...records.values()].filter(({ desired, synced, created, op }) =>
          desired.placement.color === SKETCH_COLOR &&
          (!created || desired.body !== synced.body || desired.deleted !== synced.deleted || (op && op.kind !== 'placement')) &&
          [desired.body, synced.body, op?.body].some(raw => raw?.includes('"starNote"')));
        let waiting = pending();
        for (let attempt = 0; attempt < 3 && waiting.length; attempt++) {
          await Promise.all(waiting.map(record => pump(record.noteId)));
          if (user?.id !== owner || needsLogin) return { status: 401, data: { error: '登录账号已变化' } };
          waiting = pending();
        }
        if (urlPath === '/api/notes/kb/run' && waiting.length) {
          return { status: 409, data: { error: '涂鸦板还没同步好，请稍后再理' } };
        }
      }
      const result = await request(method, urlPath, method === 'POST' ? (body && typeof body === 'object' ? body : {}) : undefined);
      if (user?.id !== owner) return { status: 401, data: { error: '登录账号已变化' } };
      if (urlPath === '/api/notes/kb/run' && result.status === 200) {
        await loadRemote(viewDate);
        if (viewDate !== today) await loadRemote(today);
        broadcast();
      }
      return { status: result.status, data: result.data };
    } catch { return { status: 0, data: { error: '暂时连不上主机，过一会儿再试' } }; }
  }

  /** 纪要「想记住」那一条点了淡星：交给主机排队，跨日或「现在就理」时寄进知识库。 */
  async function kbMemo(date, text) {
    const owner = user?.id;
    if (!owner || needsLogin || !DATE.test(String(date)) || date > today || typeof text !== 'string' || !text.trim()) return { ok: false };
    try {
      const result = await request('POST', '/api/notes/kb/memo', { date, text: text.slice(0, 500) });
      return user?.id === owner && result.status === 200 ? { ok: true } : { ok: false, error: result.data?.error };
    } catch { return { ok: false, error: '暂时连不上主机，过一会儿再点' }; }
  }

  async function readReview(date, run = false) {
    const owner = user?.id;
    // 只有他自己点了才整理：今天整理到现在，过去的日子再理一次。
    if (!owner || needsLogin || !DATE.test(date) || date > today) return null;
    try {
      if (run) {
        const dirtyNotes = () => [...records.values()].filter(record => record.workDate === date && isDirty(record));
        const dirtyAssets = () => [...assetRecords.values()].filter(record => record.workDate === date && assetDirty(record));
        await Promise.all(dirtyAssets().map(record => pumpAsset(record.assetId)));
        for (let attempt = 0; attempt < 3 && dirtyNotes().length; attempt++) {
          await Promise.all(dirtyNotes().map(record => pump(record.noteId)));
        }
        if (user?.id !== owner || needsLogin) return null;
        if (dirtyNotes().length || dirtyAssets().length) return { status: 'unsynced' };
      }
      const result = run ? await request('POST', '/api/notes/review', { date })
        : await request('GET', `/api/notes/review?date=${encodeURIComponent(date)}`);
      return user?.id === owner && result.status === 200 ? result.data : null;
    } catch { return null; }
  }

  // 主机为副本的图片重编编号。本机有原图时沿用这份字节，避免带过来后立刻断线看不到。
  async function cacheCopiedImages(owner, source, note, images) {
    const originals = sketchImages(sketchSheet(source.synced.body));
    // 先核实整批归属，再按顺序复制。即使马上退出，flush 也会等这一批全部写完。
    const copies = new Map();
    for (const [index, { id, assetId }] of images.entries()) {
      const original = originals[index];
      if (!original || original.id !== id || original.assetId === assetId || !hasSketchImage(source.noteId, original.assetId) ||
          !hasSketchImage(note.noteId, assetId)) continue;
      copies.set(assetId, original.assetId);
    }
    for (const [assetId, originalId] of copies) {
      const bytes = await local.readAssetBytes(owner, originalId);
      if (bytes) await local.writeAssetBytes(owner, assetId, bytes);
    }
  }

  const reuseRequests = new Map();
  async function reuseHistory(sourceId) {
    const owner = user?.id;
    const source = records.get(sourceId);
    if (!owner || needsLogin || !source || source.workDate !== viewDate || viewDate >= today || source.desired.deleted ||
        source.desired.placement.color === CLIP_COLOR ||
        isDirty(source) || !source.synced.contentRev) return { error: '请在历史画板选一张已同步的便利贴' };
    // 旧主机会原样抄正文，副本却拿不到原纸的图。只对带图的涂鸦板检查能否连图复制。
    if (source.desired.placement.color === SKETCH_COLOR && sketchImages(sketchSheet(source.desired.body)).length &&
        !photoSession?.sketchImages) {
      if (!(await verifyIdentity()) || user?.id !== owner || records.get(sourceId) !== source) return { error: '请先连上主机再复制涂鸦板' };
      if (!photoSession.sketchImages) return { error: '请先更新主机，才能把带图的涂鸦板带到今天' };
    }
    const revision = source.synced.contentRev;
    const workDate = today;
    const key = `${owner}:${sourceId}:${revision}:${workDate}`;
    let attempt = reuseRequests.get(key);
    if (attempt?.pending) return { error: '正在复制这张便利贴' };
    if (!attempt) {
      attempt = { opId: crypto.randomUUID(), noteId: crypto.randomUUID() };
      reuseRequests.set(key, attempt);
    }
    attempt.pending = true;
    try {
      const result = await request('POST', '/api/notes/reuse', {
        expectedOwnerId: owner, opId: attempt.opId, noteId: attempt.noteId, sourceId, revision, workDate,
      });
      if (result.status < 500) reuseRequests.delete(key);
      if (user?.id !== owner || needsLogin) return { error: '登录账号已变化' };
      if (result.status !== 200 || result.data?.note?.noteId !== attempt.noteId) {
        return { error: result.data?.error || '暂时无法复制原件' };
      }
      const note = result.data.note;
      const images = note.placement?.color === SKETCH_COLOR ? sketchImages(sketchSheet(note.body)) : [];
      if (images.length && Array.isArray(result.data.attachedAssets)) {
        const ids = new Set(images.map(shape => shape.assetId));
        for (const asset of result.data.attachedAssets) {
          if (asset?.noteId === note.noteId && ids.has(asset.assetId)) rememberRemoteAsset(owner, workDate, asset, () => false);
        }
      }
      if (!records.has(note.noteId)) {
        const record = recordFromServer(note, owner);
        records.set(note.noteId, record);
        track(persist(record).catch(() => {}));
      }
      if (images.some(shape => !hasSketchImage(note.noteId, shape.assetId))) await loadRemote(workDate);
      if (user?.id !== owner || needsLogin) return { error: '登录账号已变化' };
      if (images.length) track(cacheCopiedImages(owner, source, note, images).catch(() => {}));
      // 带到今天后留在当前过去这一天，不强切回今天，方便连续挑多张（用户 12-05）。
      return { ok: true, note: getRecordView(note.noteId), show: viewDate === workDate && today === workDate };
    } catch { return { error: '未收到主机确认，请重试这张原件' }; }
    finally { attempt.pending = false; }
  }

  function getRecordView(noteId) {
    const record = records.get(noteId);
    return record && !record.desired.deleted ? view(record) : null;
  }

  // 给本机命令行取一页，不替用户翻页。今天包含仍在补交的本机稿，历史直接读主机。
  async function penDay(date) {
    if (stopped) throw Error('桌面端已停止，重新打开后用 status 核对');
    if (!user || needsLogin) throw Error('在桌面端登录后用 status 核对账号');
    const problem = await identityProblem();
    if (problem) throw Error(problem);
    const owner = user.id;
    if (date === undefined) date = today;
    if (!DATE.test(date) || date > today) throw Error('请给出今天或过去的日期');
    if (date !== today) {
      const result = await request('GET', '/api/notes/day?date=' + date);
      if (needsLogin || stopped || user?.id !== owner || result.status !== 200 ||
          result.data?.ownerId !== owner || result.data.date !== date) throw Error('没有读到这一天，请核对日期和账号');
      const { notes, assets, stickers = [], stickerLibrary = [] } = result.data;
      return { date, notes: notes.filter(n => n.placement.color !== CLIP_COLOR), assets, stickers, stickerLibrary, kbSent: result.data.kbSent };
    }
    if (today !== zoneToday()) throw Error('正在换日，稍后再试');
    const live = [...records.values()].filter(r => r.ownerId === owner && r.workDate === date && !r.desired.deleted);
    // 命令行读今天时，小镇可能正在看历史，不能借用当前视图里的贴纸。
    const shelf = stickerShelf?.owner === owner ? stickerShelf : null;
    return { date, notes: live.filter(r => r.desired.placement.color !== CLIP_COLOR).map(view), assets: visibleAssets(date),
      clipBands: live.filter(r => r.desired.placement.color === CLIP_COLOR).map(r => r.desired.placement.y),
      stickers: (shelf?.days.get(date) || []).map(row => ({ ...row })),
      stickerLibrary: (shelf?.library || []).map(({ art, name }) => ({ art, name })) };
  }

  // 只在主机确认新账号、今天和本机稿都干净时，由主画板实际打开触发。历史、浮窗、CLI 不触发。
  function canOpenFirstPage() {
    return firstPageDate === today && !!user && identityChecked && !needsLogin && !stopped && viewDate === today &&
      records.size === 0 && assetRecords.size === 0 && !stickerShelf?.busy.size && !stickerShelf?.days.get(today)?.length;
  }
  async function openFirstPage({ width, height, planeX, workDate, scope }) {
    if (!canOpenFirstPage() || workDate !== today || scope !== templateScope) return false;
    const owner = user.id, epoch = identityEpoch;
    const current = () => !stopped && epoch === identityEpoch && user?.id === owner && !needsLogin && today === workDate;
    firstPageDate = '';
    const result = await request('POST', '/api/notes/first-page', {
      expectedOwnerId: owner, workDate, width, height, planeX, language: interfaceLanguage?.() === 'en' ? 'en' : 'zh-CN',
    }).catch(() => null);
    if (!current() || result?.status !== 200) return false;
    await loadRemote(workDate);
    if (!current()) return false;
    const water = records.get(dailyWaterId(workDate));
    if (result.data?.created && water) await rememberWater(water);
    if (!current()) return false;
    broadcast();
    return result.data?.created === true && viewDate === workDate;
  }

  // 空白日不再生成规划贴，只恢复用户曾经放过的喝水一排。
  async function loadToday(date) {
    const owner = user?.id;
    if (!owner) return;
    await loadRemote(date);
    // 启动与跨日可能同时拉今天。较早的请求被替代时，不能抢在新副本到达前摆饮品。
    if (stopped || user?.id !== owner || needsLogin || today !== date || remoteReads.has(date)) return;
    for (const drink of DAILY_DRINKS) await ensureDailyDrink(date, owner, drink);
  }

  async function add(seed = {}) {
    if (seed.color === CLIP_COLOR) return null;
    if (!user) {
      needsLogin = true;
      lastError = '请先登录再新建便利贴';
      broadcast();
      return null;
    }
    const toToday = seed.toToday === true;
    if (viewDate !== today && !toToday) {
      lastError = '历史只读，回到今天再新建';
      broadcast();
      return null;
    }
    const count = [...records.values()].filter((r) => r.workDate === today && !r.desired.deleted).length;
    const noteId = crypto.randomUUID();
    let x = seed.x ?? 56 + (count % 4) * 46;
    let y = seed.y ?? 52 + (count % 4) * 42;
    const width = cleanPlacement({ width: seed.width, color: seed.color }).width;
    const height = cleanPlacement({ height: seed.height, color: seed.color }).height;
    if (toToday && seed.x === undefined && seed.y === undefined) {
      // 从过去那天的整理卡「带到今天」时，在今天已有贴下方顺排落点，免得叠住。
      const todayNotes = [...records.values()].filter((r) => r.workDate === today && !r.desired.deleted).map((r) => r.desired.placement).sort((a, b) => a.y - b.y);
      x = 40; y = 40;
      for (const other of todayNotes) {
        if (other.x < x + width + 20 && other.x + other.width + 20 > x && other.y < y + height + 20 && other.y + other.height + 20 > y) {
          y = other.y + other.height + 20;
        }
      }
    }
    const placement = cleanPlacement({
      x,
      y,
      width: seed.width,
      height: seed.height,
      color: seed.color ?? COLORS[Math.floor(Math.random() * COLORS.length)],
      z: count + 1,
    });
    return createLocalNote(noteId, today, placement, seed);
  }

  // 复制与普通新建共用落盘格式和补交队列。整张纸和原图都写好，才对窗口和队列同时可见。
  function duplicatePaper(id, point, valid, cachedPhoto) {
    return track(stagePaper(id, point, valid, cachedPhoto).catch(() => ({ ok: false, error: '本机暂存失败，原件仍在原处' })));
  }

  async function stagePaper(id, point, valid, cachedPhoto) {
    const owner = user?.id, workDate = today, source = records.get(id);
    const stale = { ok: false, error: '原件或当前页已变化，请重新复制' };
    const current = () => owner && !stopped && !needsLogin && owner === user?.id && today === workDate &&
      viewDate === workDate && (!source || (source === records.get(id) && source.ownerId === owner &&
        source.workDate === workDate && !source.desired.deleted && !source.conflict && !movingPictures.has(source))) && valid();
    if (!current() || !Number.isFinite(point?.x) || !Number.isFinite(point?.y)) return stale;
    const { x, y } = point;
    const next = crypto.randomUUID(), images = new Map();
    let paper;
    if (source) {
      const { placement, formatVersion } = source.desired;
      if (placement.color !== SKETCH_COLOR && !COLORS.includes(placement.color)) return stale;
      const body = copyPaperBody(source.desired, images);
      if (body === null || body.length > BODY_MAX) return { ok: false, error: '这张纸暂时无法完整复制' };
      paper = newLocalNote(next, workDate, cleanPlacement({ ...placement, x, y }), { body, formatVersion });
    } else {
      images.set(id, next);
    }

    const staged = [];
    let writingPaper = false, published = false;
    try {
      for (const [before, assetId] of images) {
        const original = assetRecords.get(before);
        const key = photoKey(owner, before);
        const readable = () => current() && original?.ownerId === owner && original.workDate === workDate &&
          assetRecords.get(before) === original && (original.noteId ?? null) === (source?.noteId ?? null) &&
          !original.deleted && !original.purged && !original.conflict && !movingPictures.has(original) &&
          !purged.has(key) && !purging.has(key) && !captioning.has(key);
        if (!readable()) return stale;
        const prefix = `data:${original.mime};base64,`;
        const bytes = !paper && cachedPhoto?.startsWith(prefix) ? Buffer.from(cachedPhoto.slice(prefix.length), 'base64')
          : (await readAsset(before, source?.noteId))?.data;
        if (!readable()) return stale;
        if (!bytes || !IMAGE_EXT[original.mime] || detectImageMime(bytes) !== original.mime) {
          return { ok: false, error: '原图暂时读不到，请联网后再试' };
        }
        const copy = newAssetRecord({ assetId, noteId: paper?.noteId, workDate, name: original.name, mime: original.mime,
          placement: paper ? original.placement : { ...original.placement, x, y } }, bytes);
        staged.push(copy);
        await local.writeAssetBytes(owner, assetId, bytes);
        if (!readable()) return stale;
        await local.writeAssetRecord(owner, copy);
        if (!readable()) return stale;
      }
      if (paper) {
        writingPaper = true;
        await local.write(owner, paper);
        if (!current()) return stale;
        records.set(next, paper);
      }
      for (const copy of staged) assetRecords.set(copy.assetId, copy);
      published = true;
      broadcast();
      if (paper) schedule(next);
      for (const copy of staged) scheduleAsset(copy.assetId, 0);
      return { ok: true, id: next };
    } finally {
      if (!published) {
        if (writingPaper) await local.remove(owner, next);
        await Promise.allSettled(staged.map(copy => local.removeAsset(owner, copy.assetId)));
      }
    }
  }

  function newLocalNote(noteId, workDate, placement, seed) {
    return {
      v: 1,
      noteId,
      ownerId: user.id,
      workDate,
      created: false,
      synced: { body: '', formatVersion: 1, placement: { ...placement }, deleted: false, contentRev: 0, rowVersion: 0 },
      desired: { body: cleanBody(seed.body || ''), formatVersion: bodyFormatVersion(seed.body, seed.formatVersion), placement, deleted: false },
      op: null,
      conflict: null,
      persistFailed: false,
      updatedAt: new Date().toISOString(),
    };
  }

  async function createLocalNote(noteId, workDate, placement, seed) {
    const record = newLocalNote(noteId, workDate, placement, seed);
    records.set(noteId, record);
    // 自动摆回的临时位置只用一天，手动挪动再改以后的位置。
    if (!DAILY_DRINKS.some(d => noteId === dailyDrinkId(d.key, workDate))) rememberDailyDrink(record);
    // 新建也必须先本机落盘，再谈服务。
    const ok = await persist(record);
    broadcast();
    if (!ok) return view(record);
    schedule(noteId, 0);
    return view(record);
  }

  // 先按当前账号、页面和真实纸种校验整批。只替换变化的字段，防止移动时覆盖刚输入的文字、批注和笔迹。
  // 本机一次呈现所有落点，持久化和补传复用每张纸原有的串行队列。
  async function clip(input) {
    const { owner, scope, workDate, action, moves = [] } = input || {};
    const stale = { ok: false, error: '这页已变化，请重新操作' };
    const ownerId = user?.id;
    const same = () => !!ownerId && !stopped && !needsLogin && user?.id === ownerId && user.name === owner &&
      scope === templateScope && workDate === viewDate && workDate <= today;
    if (!same() || !Array.isArray(moves) || !['create', 'edit', 'move', 'remove', 'restore'].includes(action)) return stale;
    if (!paperClips) return { ok: false, error: '请先更新主机，再使用回形针' };
    const history = workDate < today;
    if (history && action !== 'move') return { ok: false, error: '历史只读' };
    const id = action === 'create' ? crypto.randomUUID() : input.id;
    let target = null;
    const batch = new Map(), decals = new Map();
    const localRow = row => row && row.ownerId === ownerId && row.workDate === workDate && !row.conflict && !movingPictures.has(row);
    const validY = y => Number.isFinite(y) && y >= 0 && y <= LIMITS.y[1];
    if (action !== 'create' && action !== 'move') {
      target = records.get(id);
      if (!localRow(target) || target.desired.placement.color !== CLIP_COLOR ||
          target.desired.deleted !== (action === 'restore')) return stale;
      batch.set(target, { ...target.desired, deleted: action === 'remove' });
    }
    if (action === 'create' || action === 'edit') {
      let previous = { title: '', color: 0 };
      if (target) {
        try { previous = JSON.parse(target.desired.body); } catch { return stale; }
        if (previous?.kind !== 'clip' || previous.v !== 1) return stale;
      }
      const { title = previous.title, color = previous.color, autoCarry = previous.autoCarry } = input;
      if (typeof title !== 'string' || title.length > 48 || /[\u0000-\u001f\u007f-\u009f\u2028\u2029\ud800-\udfff]/u.test(title) || [...title].length > 24 ||
          !Number.isInteger(color) || color < 0 || color > 7 || (autoCarry !== undefined && typeof autoCarry !== 'boolean'))
        return { ok: false, error: '请用一行写下标题，最多 24 个字' };
      const body = JSON.stringify({ v: 1, kind: 'clip', title, color, autoCarry });
      if (!target) {
        if (!validY(input.y)) return stale;
        target = newLocalNote(id, workDate, cleanPlacement({ color: CLIP_COLOR, y: input.y }), { body, formatVersion: 1 });
      }
      batch.set(target, { ...target.desired, body });
    }
    const seen = new Set();
    for (const move of moves) {
      if (!move || typeof move.id !== 'string' || (move.y !== undefined && !validY(move.y))) return stale;
      if (move.sticker === true) {
        const shelf = stickerShelf;
        const row = shelf?.days.get(workDate)?.find(s => s.id === move.id);
        if (!row || history || shelf.busy.has(row.id) || decals.has(row.id) ||
            (move.version !== undefined && move.version !== row.version)) return stale;
        const next = { ...row };
        for (const key of ['x', 'y', 'w', 'h']) if (Object.hasOwn(move, key)) next[key] = move[key];
        if (!validSticker(next, shelf.library, true)) return stale;
        decals.set(row.id, next);
        continue;
      }
      if (seen.has(move.id)) return stale;
      seen.add(move.id);
      const paper = records.get(move.id), photo = assetRecords.get(move.id);
      const row = paper || photo;
      if (!localRow(row) || (paper && photo)) return stale;
      const draft = paper ? batch.get(paper) || paper.desired : photo;
      if (draft.deleted || (photo && (photo.noteId !== null || photo.purged || photo.syncedDeleted ||
          purging.has(photoKey(ownerId, move.id)) || captioning.has(photoKey(ownerId, move.id))))) return stale;
      const place = { ...draft.placement };
      const fields = place.color === CLIP_COLOR ? ['y'] : history ? ['x', 'y'] :
        photo ? ['x', 'y', 'width', 'height', 'rot', 'size'] : ['x', 'y', 'width', 'height'];
      for (const key of fields) if (Object.hasOwn(move, key)) {
        if (!Number.isFinite(move[key])) return stale;
        place[key] = move[key];
      }
      const placement = photo ? cleanAssetPlacement(place) : cleanPlacement(place);
      if (fields.some(key => placement[key] !== draft.placement[key])) batch.set(row, { ...draft, placement });
    }

    // 不按逐条提交的中间态判重叠。允许撕掉一枚来解除其他设备并发插入的拥挤。
    if (action === 'create' || action === 'restore' || (action !== 'remove' &&
        [...batch].some(([row, next]) => next.placement.color === CLIP_COLOR && next.placement.y !== row.desired.placement.y))) {
      const ys = [];
      if (action === 'create') ys.push(target.desired.placement.y);
      for (const row of records.values()) {
        const draft = batch.get(row) || row.desired;
        if (row.workDate === workDate && !draft.deleted && draft.placement.color === CLIP_COLOR) ys.push(draft.placement.y);
      }
      ys.sort((a, b) => a - b);
      if (ys.some((y, i) => i && y - ys[i - 1] < 84 + 144)) return { ok: false, error: '两枚回形针之间需要多留一点空白' };
    }
    if (action === 'create') records.set(id, target);
    const pending = [];
    for (const [row, next] of batch) {
      if (row.assetId) {
        row.placement = next.placement;
        pending.push(persistAsset(row).then(() => true, () => false));
        scheduleAsset(row.assetId, 220);
      } else {
        row.desired = next;
        row.updatedAt = new Date().toISOString();
        if (!history && next.placement.color === WATER_COLOR) void rememberWater(row);
        pending.push(persist(row));
        schedule(row.noteId, action === 'edit' ? 320 : 0);
      }
    }
    if (batch.size) broadcast();
    // 独立贴纸有自己的在线版本锁。断网不能冒充已写入，也不能撤销已保存的整批纸张。
    const savedDecals = [...decals.values()].map(row => sticker({ action: 'place', owner, workDate, sticker: row }));
    const results = await Promise.all(pending);
    const failed = (await Promise.allSettled(savedDecals)).some(r => r.status !== 'fulfilled' || !r.value?.ok);
    if (!same()) return stale;
    const result = { ok: true, ...(target ? { id } : {}) };
    if (results.includes(false)) return { ...result, ok: false, error: '本机暂存失败，编辑现场已保留' };
    if (failed) return { ...result, ok: !!batch.size, stickerFailed: true, error: '贴纸位置未能保存，请连上主机后再试' };
    return result;
  }

  function edit(noteId, body, version) {
    if (!user) return;
    const record = records.get(noteId);
    if (!record || record.workDate !== today || record.desired.deleted || record.desired.placement.color === CLIP_COLOR) return;
    const text = cleanBody(body);
    const formatVersion = bodyFormatVersion(body, version);
    if (text === record.desired.body && formatVersion === record.desired.formatVersion) return;
    record.desired.body = text;
    record.desired.formatVersion = formatVersion;
    // 新设备首次记杯时可以记下位置，已有原位时不要把临时避让存成明天的位置。
    rememberDailyDrink(record, true);
    record.conflict = null;
    record.updatedAt = new Date().toISOString();
    broadcast();
    void persist(record);
    schedule(noteId, 320);
  }

  /**
   * 过去的日子补星（月历本里翻到的旧日子）：只认「除了星，什么都没变」的正文。
   * 字、格式、图片有一点不同就不收，过去的日子照旧只读。今天的贴打星走 edit，能撤销。
   */
  function editStars(noteId, body, version) {
    if (!user) return { ok: false };
    const record = records.get(noteId);
    if (!record || record.desired.deleted || record.desired.placement.color === CLIP_COLOR) return { ok: false };
    const current = record.desired;
    const allowed = current.placement.color === SKETCH_COLOR
      ? current.formatVersion === 1 && version === 1 && onlySketchStarDiffers(current.body, body)
      : onlyStarsDiffer(current.body, current.formatVersion, body, version);
    if (!allowed) return { ok: false, error: '过去的日子只能打星' };
    const text = cleanBody(body);
    const formatVersion = bodyFormatVersion(body, version);
    if (text === record.desired.body && formatVersion === record.desired.formatVersion) return { ok: true };
    record.desired.body = text;
    record.desired.formatVersion = formatVersion;
    record.conflict = null;
    record.updatedAt = new Date().toISOString();
    broadcast();
    void persist(record);
    schedule(noteId, 320);
    return { ok: true };
  }

  function place(noteId, patch) {
    if (!user) return;
    const record = records.get(noteId);
    // 只改今天的贴；小镇正在看过去某一天时，桌面上的今天的贴照样能换色、改大小。
    if (!record || record.workDate !== today || patch?.color === CLIP_COLOR || record.desired.placement.color === CLIP_COLOR) return;
    record.desired.placement = cleanPlacement({ ...record.desired.placement, ...(patch || {}) });
    record.updatedAt = new Date().toISOString();
    rememberDailyDrink(record);
    broadcast();
    void persist(record);
    schedule(noteId, 500);
  }

  /**
   * 过去的日子挪一挪位置（用户 11-25：归档后贴叠住了也能挪开；饮品一排也能挪）。只认 x、y，字、颜色、大小都不动。
   * 和今天的摆放走同一条排队，主机按行版本收。
   */
  function placeHistory(noteId, patch) {
    if (!user) return { ok: false };
    const record = records.get(noteId);
    if (!record || record.desired.deleted || record.workDate >= today || record.desired.placement.color === CLIP_COLOR) return { ok: false };
    const next = {};
    for (const key of ['x', 'y']) if (Number.isFinite(Number(patch?.[key]))) next[key] = Number(patch[key]);
    if (!Object.keys(next).length) return { ok: false };
    record.desired.placement = cleanPlacement({ ...record.desired.placement, ...next });
    record.updatedAt = new Date().toISOString();
    broadcast();
    void persist(record);
    schedule(noteId, 500);
    return { ok: true };
  }

  function setDeleted(noteId, deleted) {
    if (!user) return null;
    const record = records.get(noteId);
    if (!record || record.desired.placement.color === CLIP_COLOR) return null;
    record.desired.deleted = !!deleted;
    rememberDailyDrink(record);
    // 恢复时如果冲突来自“服务端已删除”，这条冲突已经由显式恢复解决。
    if (!deleted && record.conflict && record.conflict.deletedRemote) {
      record.conflict = null;
      record.synced.deleted = true;
    }
    record.updatedAt = new Date().toISOString();
    broadcast();
    void persist(record);
    schedule(noteId, 0);
    return view(record);
  }

  /**
   * 冲突处理，只有两个明确选项，不自动合并：
   * - local：把本机稿按当前主机版本号重新提交（用户确认用本机覆盖）。
   * - server：放弃本机修改，改用主机版本。
   */
  async function resolveConflict(noteId, choice) {
    const record = records.get(noteId);
    if (!record || !record.conflict) return;
    const latest = record.conflict.latest || {};
    if (choice === 'server') {
      if (typeof latest.body === 'string') {
        record.synced.body = cleanBody(latest.body);
        record.desired.body = cleanBody(latest.body);
        record.synced.formatVersion = record.desired.formatVersion = bodyFormatVersion(latest.body, latest.formatVersion);
      }
      if (Number.isFinite(Number(latest.contentRev))) record.synced.contentRev = Number(latest.contentRev);
      if (Number.isFinite(Number(latest.rowVersion))) record.synced.rowVersion = Number(latest.rowVersion);
      if (record.conflict.deletedRemote) {
        record.synced.deleted = true;
        record.desired.deleted = true;
      }
      lastError = '已改用主机上的版本';
    } else {
      // 本机稿重新以主机最新版本为基准，用户的这次覆盖是显式选择。
      if (Number.isFinite(Number(latest.contentRev))) record.synced.contentRev = Number(latest.contentRev);
      if (Number.isFinite(Number(latest.rowVersion))) record.synced.rowVersion = Number(latest.rowVersion);
      if (record.conflict.deletedRemote) record.synced.deleted = true;
      if (Number.isFinite(Number(latest.contentRev)) && typeof latest.body === 'string') {
        record.synced.body = cleanBody(latest.body);
        record.synced.formatVersion = bodyFormatVersion(latest.body, latest.formatVersion);
      }
      lastError = '会用本机稿重新提交';
    }
    record.conflict = null;
    record.updatedAt = new Date().toISOString();
    await persist(record);
    broadcast();
    schedule(noteId, 0);
  }

  /** 收起/退出/更新前等待可靠落盘：异步写没完成就等它完成，再判定能不能退出。 */
  async function flush() {
    // 磁盘/权限恢复后先重试没落盘的稿；仍失败才判定不能收起或退出。
    const failed = [...records.values()].filter((r) => r.persistFailed);
    if (failed.length) await Promise.all(failed.map((r) => persist(r)));
    // 图片原图、元数据与摆放同样必须落盘，回收/退出/更新才能进行。
    const failedAssets = [...assetRecords.values()].filter((r) => r.persistFailed);
    if (failedAssets.length) {
      await Promise.all(failedAssets.map(async (record) => {
        try { await persistAsset(record); scheduleAsset(record.assetId, 0); } catch { /* 保持写失败状态 */ }
      }));
    }
    for (let i = 0; i < 60 && writes.size; i++) await Promise.allSettled([...writes]);
    const unsaved = [...records.values()].filter((r) => r.persistFailed).map((r) => r.noteId);
    const unsavedAssets = [...assetRecords.values()].filter((r) => r.persistFailed).map((r) => r.assetId);
    const pending = [...records.values()].filter((r) => statusOf(r) !== 'saved').length
      + [...assetRecords.values()].filter(assetDirty).length + (dayQueue?.entries?.size || 0);
    return { ok: unsaved.length === 0 && unsavedAssets.length === 0, unsaved: [...unsaved, ...unsavedAssets], pending };
  }

  // 撤销后本地内容可能与原稿一致，但先前的请求仍在途中。等它返回并补交后才能换版。
  function readyForUpgrade() {
    return !writes.size && !composing.size && !movingPictures.size && !rolloverFlight && !identityFlight
      && !inFlight.size && !assetFlights.size && !uploadQueue.length && !uploading
      && !dayQueue?.flight && !dayQueue?.entries?.size
      && ![...records.values()].some(record => record.op || statusOf(record) !== 'saved')
      && ![...assetRecords.values()].some(assetDirty);
  }

  async function shutdown({ requireSynced = false } = {}) {
    stopped = true;
    stopTimers();
    const result = await flush();
    // 自动更新在退出前最后复核一次。若这期间又有改动，留在原版继续同步。
    if (result.ok && requireSynced && (result.pending || !readyForUpgrade())) {
      stopped = false;
      scheduleAll();
      for (const record of assetRecords.values()) {
        if (assetDirty(record) && !record.conflict) scheduleAsset(record.assetId, 0);
      }
      return { ...result, ok: false };
    }
    // 本机稿仍不可靠时保留现场，交给退出协调层中止；不能销毁唯一可恢复的编辑窗口。
    if (!result.ok) {
      stopped = false;
      lastError = '还有内容没能可靠暂存，窗口保持打开';
      broadcast();
      scheduleAll();
      return result;
    }
    return result;
  }

  /**
   * 401 或会话被替换：停止补传，但保留原账号的稿在本机（也保留在界面可见）。
   * 只有重新认证为同一账号才继续补传；换成别人则换分区。
   */
  function detachUser(message) {
    stopTimers();
    photoSession = null;
    if (stickerShelf) stickerShelf.session++;
    identityChecked = false;
    needsLogin = true;
    if (message) lastError = message;
    broadcast();
  }

  function clearIdentity() {
    // 主机已确认登出。旧请求可能还在等状态或读盘，不能把旧身份写回离线入口。
    identityEpoch++;
    identityFlight = null;
    stopTimers();
    photoSession = null;
    identityChecked = false;
    needsLogin = true;
    user = null;
    dayQueue = null;
    records.clear();
    assetRecords.clear();
    stickerShelf = null;
    historyDays.clear();
    kbSent.clear();
    composing.clear();
    viewDate = today;
    persistError = '';
    lastError = LOGIN_HINT;
    broadcast();
  }

  // 日界：切日只换当前呈现，不删旧记录；正在组词时不打断。
  async function runDayCheck() {
    if (stopped) return;
    if (languagePending && !languageFlight) void syncInterfaceLanguage();
    const next = zoneToday();
    if (next !== today) {
      if (composing.size || writes.size
        || [...records.values()].some(record => record.persistFailed)
        || [...assetRecords.values()].some(record => record.persistFailed)) return;
      if (beforeDayRollover && user && !needsLogin) {
        if (rolloverFlight) return rolloverFlight;
        const owner = user.id;
        const fromDate = today;
        rolloverFlight = (async () => {
          let gate;
          try {
            gate = await beforeDayRollover({ owner, fromDate, toDate: next });
          } catch {
            return;
          }
          if (!gate?.ok || stopped || user?.id !== owner || today !== fromDate) return;
          if (refreshToday({ respectComposing: true, next, approved: true })) {
            broadcast();
            scheduleAll(0);
          }
        })().finally(() => { rolloverFlight = null; });
        return rolloverFlight;
      }
      if (refreshToday({ respectComposing: true, next })) {
        broadcast();
        scheduleAll(0);
      }
      return;
    }
    if (user && !needsLogin) {
      const owner = user.id;
      // 离线重开且没有待传草稿时也要重新核对账号，允许客户端在连回原主机后补更。
      if (!identityChecked && !await verifyIdentity()) return;
      void loadRemote(today).then(() => { if (user?.id === owner && !stopped) broadcast(); });
    }
  }
  const dayTimer = setInterval(() => { void runDayCheck(); }, 20_000);
  dayTimer.unref?.();

  /** 呈现层订阅正式状态：由小镇窗口接住，本模块不开窗口。 */
  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  /** 启动、唤醒和开窗共用同一条恢复路径，先校验账号，再恢复本机队列。 */
  async function start() {
    const ok = await ensureUser();
    if (ok) {
      void syncInterfaceLanguage();
      await loadToday(today);
      if (viewDate !== today) await loadRemote(viewDate);
      void loadHistory();
    }
    broadcast();
    if (ok) {
      scheduleAll(0);
      for (const record of assetRecords.values()) {
        if (assetDirty(record) && !record.conflict) scheduleAsset(record.assetId, 0);
      }
    }
    return ok;
  }

  return {
    subscribe,
    openFirstPage,
    syncInterfaceLanguage,
    hasVerifiedUser: () => !!user && identityChecked && !needsLogin,
    getVerifiedUserId: () => !stopped && identityChecked && !needsLogin ? user?.id : null,
    readyForUpgrade,
    start,
    shutdown,
    flush,
    add,
    clip,
    edit,
    place,
    setDeleted,
    resolveConflict,
    clearIdentity,
    switchDate,
    readReview,
    letters,
    dayMeta,
    monthSummary,
    drinkYear,
    hiddenDrinks,
    keyYear,
    reuseHistory,
    duplicatePaper,
    editStars,
    placeHistory,
    kbMemo,
    kb,
    holdDay,
    setBeforeDayRollover,
    snapshot,
    getNote: getRecordView,
    penDay,
    localStore: local,
    uploadImage,
    readAsset,
    readAssetDataUrl,
    hasSketchImage,
    sketchImageUrl,
    moveSketchImage,
    sticker,
    deleteStickerArt,
    photoOwner,
    penPhotoFile,
    photoWall,
    photoImage,
    saveAssetPatch,
    _internals: {
      records,
      runDayCheck,
      /** 测试用：把队列跑到没有待提交差异为止。 */
      settle: async (rounds = 20) => {
        for (let i = 0; i < rounds; i++) {
          await Promise.allSettled([...writes]);
          for (const timer of timers.values()) clearTimeout(timer);
          timers.clear();
          for (const timer of assetTimers.values()) clearTimeout(timer);
          assetTimers.clear();
          const dirty = [...records.entries()].filter(([, r]) => r.op || (isDirty(r) && !r.conflict));
          const dirtyAssets = [...assetRecords.values()].filter(r => assetDirty(r) && !r.conflict);
          if (!dirty.length && !dirtyAssets.length && !dayQueue?.entries?.size) return true;
          await flushDayMeta();
          for (const [id] of dirty) await pump(id);
          for (const record of dirtyAssets) await pumpAsset(record.assetId);
        }
        await Promise.allSettled([...writes]);
        return false;
      },
    },
  };
}

module.exports = {
  createNotesDesktop,
  LocalNoteStore,
  cleanPlacement,
  dayKeyInZone,
  hostKeyOf,
  COLORS,
  DRINK_COLORS,
  WATER_COLOR,
  PLAIN_TEA_COLOR,
  BODY_MAX,
};
