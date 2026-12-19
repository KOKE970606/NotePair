// 正式便利贴存储：本机可靠暂存 + 按贴串行的服务提交队列；不建窗口，由小镇窗口呈现。
// 正式内容的权威是主机 SQLite；本机只保留可恢复的未提交稿与操作队列，不写 M1 的 sticky-m1.json。
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
// 纸色、胶带色、饮品色、编号和星的格式、正文上限：见 note-kinds.cjs。
const { COLORS, TAPE_COLORS, WATER_COLOR, DRINK_COLORS, DRINK_KEYS, SKETCH_COLOR, NOTE_ID, STAR_KEY, BODY_MAX } = require('./note-kinds.cjs');
const { LocalNoteStore, hostKeyOf, USER_ID } = require('./local-note-store.cjs');
const { PhotoCache } = require('./photo-cache.cjs');
const { sketchOutline } = require('./sketch-assist.cjs');

const dailyPlanId = date => `daily-plan-${date}`;
// 用过喝水一排的人，新的一天在老位置摆回一排；编号按日期定死，两台电脑不会各摆一排。
const dailyWaterId = date => `water-${date}`;
// 只用于识别旧版尚未补传的空白规划贴，避免它覆盖另一台设备已写的正文。
const DAILY_PLAN_BODY = '';
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const LIMITS = { x: [0, 20_000], y: [0, 20_000], width: [220, 760], height: [180, 940], z: [0, 100_000] };
const SKETCH_LIMITS = { width: [460, 1080], height: [280, 940] };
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

function assetDirty(record) {
  if (record.purged) return false;
  return !record.uploaded || !!record.change || record.noteId !== record.syncedNoteId || (record.noteId == null && (
    record.deleted !== record.syncedDeleted || JSON.stringify(record.placement) !== JSON.stringify(record.syncedPlacement)
  ));
}

function cleanBody(value) { return typeof value === 'string' ? value.slice(0, BODY_MAX) : ''; }

/** 缺版本的本机旧稿可读；有版本的记录以版本字段为准。 */
function bodyFormatVersion(body, version) {
  if (version === 1 || version === 2) return version;
  if (typeof body !== 'string' || !body.trimStart().startsWith('{')) return 1;
  try { return JSON.parse(body)?.version === 2 ? 2 : 1; } catch { return 1; }
}

/** 把正文拆成「字 + 除星以外的格式 + 图片」，用来比两份正文是不是只差星。 */
function withoutStars(body, version) {
  const format = bodyFormatVersion(body, version);
  if (format === 1) return { text: String(body ?? ''), marks: { hl: {}, fold: [], pri: [] }, images: [] };
  try {
    const raw = JSON.parse(body);
    return {
      text: String(raw.text ?? ''),
      marks: { hl: raw.marks?.hl ?? {}, fold: raw.marks?.fold ?? [], pri: raw.marks?.pri ?? [] },
      images: Array.isArray(raw.images) ? raw.images : [],
    };
  } catch { return null; }
}
function onlyStarsDiffer(before, beforeVersion, after, afterVersion) {
  const a = withoutStars(before, beforeVersion);
  const b = withoutStars(after, afterVersion);
  return !!a && !!b && JSON.stringify(a) === JSON.stringify(b);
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
  fetchImpl,
  nativeImage,
  now = () => new Date(),
  timezone = DEFAULT_ZONE,
}) {
  const local = new LocalNoteStore(root, storeKey);
  /** 知识库：主机说已经寄到的星的编号（看过的日子攒起来）。 */
  const kbSent = new Set();
  // 本机记一笔：每个账号的喝水一排上次摆在哪。撕掉今天那一排就忘掉，第二天不再摆回。
  // 历史目录名，存着用户的本机稿，不改。
  const toolsFile = path.join(root, 'sticky-m2', 'tools.json');
  let toolsCache = null;
  async function readTools() {
    if (toolsCache) return toolsCache;
    try { toolsCache = JSON.parse(await fsp.readFile(toolsFile, 'utf8')) || {}; } catch { toolsCache = {}; }
    if (typeof toolsCache !== 'object' || Array.isArray(toolsCache)) toolsCache = {};
    return toolsCache;
  }
  async function rememberWater(record) {
    if (!record || record.desired.placement.color !== WATER_COLOR || record.workDate !== today || !USER_ID.test(record.ownerId)) return;
    const tools = await readTools();
    const mine = { ...(tools[record.ownerId] || {}) };
    if (record.desired.deleted) delete mine.water;
    else mine.water = { x: record.desired.placement.x, y: record.desired.placement.y };
    tools[record.ownerId] = mine;
    await writeTools(tools);
  }
  async function writeTools(tools) {
    try {
      await fsp.mkdir(path.dirname(toolsFile), { recursive: true });
      await fsp.writeFile(toolsFile, JSON.stringify(tools));
    } catch { /* 记不下就算了：最多第二天不自动摆回、统计纸藏的饮品重开后又出来 */ }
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
  async function ensureWater(date, owner) {
    const home = (await readTools())[owner]?.water;
    if (stopped || user?.id !== owner || needsLogin || today !== date) return;
    if (!home || records.has(dailyWaterId(date))) return;
    const already = [...records.values()].some(r => r.workDate === date && r.desired.placement.color === WATER_COLOR);
    if (already) return;
    await createLocalNote(dailyWaterId(date), date, cleanPlacement({ x: home.x, y: home.y, width: 380, height: 180, color: WATER_COLOR, z: 0 }), { body: '', formatVersion: 1 });
  }
  const base = String(serverUrl || '').replace(/\/+$/, '');
  const call = fetchImpl || ((url, init) => fetch(url, init));

  let user = null;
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
  const assetOpIds = new Map();
  const assetTimers = new Map();
  const assetFlights = new Map();
  const photoCache = new PhotoCache({ root, host: hostKeyOf(storeKey), nativeImage });
  const photoKey = (owner, assetId) => `${owner}:${assetId}`;
  const purging = new Set();
  const purged = new Map();
  // 主机确认身份后建立，退出或切号就作废。照片墙和草图请求都用它识别迟到的回执。
  let photoSession = null;
  let photoHistoryTimer;
  const listeners = new Set();

  const zoneToday = () => dayKeyInZone(now(), timezone);

  /**
   * 日界只换当前呈现：旧记录保留，正在组词时不打断。
   * 跨日不影响旧日队列继续补传（它们各自带着 work_date）。
   */
  function refreshToday({ respectComposing = false, next = zoneToday() } = {}) {
    if (next === today) return false;
    if (respectComposing && (composing.size || writes.size
      || [...records.values()].some(record => record.persistFailed)
      || [...assetRecords.values()].some(record => record.persistFailed))) return false;
    today = next;
    if (viewDate < next) viewDate = next;
    lastError = '新的一天，昨天的便利贴已经收进历史';
    if (user && !stopped) {
      const owner = user.id;
      queueMicrotask(() => {
        if (owner === user?.id && today === next && !stopped) void loadToday(next);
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
    return (
      !record.created ||
      record.desired.body !== record.synced.body ||
      record.desired.formatVersion !== record.synced.formatVersion ||
      record.desired.deleted !== record.synced.deleted ||
      !samePlacement(record.desired.placement, record.synced.placement)
    );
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
    if (!user || needsLogin) return { ok: false, error: '请先登录同一账号后保存图片' };
    const assetId = String(input.assetId || '');
    if (!NOTE_ID.test(assetId)) return { ok: false, error: '图片标识无效' };
    if (purged.has(photoKey(user.id, assetId)) || purging.has(photoKey(user.id, assetId))) {
      return { ok: false, error: '这张相纸已移除' };
    }
    const mime = String(input.mime || '');
    const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' }[mime];
    if (!ext) return { ok: false, error: '只支持 PNG、JPEG、WebP 或 GIF' };
    const raw = String(input.data || '');
    let bytes;
    try {
      bytes = Buffer.from(raw, 'base64');
    } catch {
      return { ok: false, error: '图片数据读不出来' };
    }
    if (!bytes.length) return { ok: false, error: '图片数据是空的' };

    if (bytes.length > 8 * 1024 * 1024) return { ok: false, error: '图片超过 8 MB' };
    const placement = cleanAssetPlacement(input.placement);
    const record = {
      assetId,
      // 同一张图重试都用这个 opId，回执丢失不会产生重复资源。
      opId: assetOpIds.get(assetId) || crypto.randomUUID(),
      ownerId: user.id,
      noteId: input.noteId ?? null,
      createNoteId: input.noteId ?? null,
      syncedNoteId: input.noteId ?? null,
      workDate: DATE.test(String(input.workDate || '')) ? input.workDate : today,
      name: String(input.name || 'image.png').slice(0, 158),
      mime,
      ext,
      placement,
      createPlacement: placement,
      syncedPlacement: placement,
      uploaded: false,
      deleted: false,
      syncedDeleted: false,
    };
    assetOpIds.set(assetId, record.opId);
    assetRecords.set(assetId, record);

    try {
      await persistAsset(record, bytes);
    } catch {
      assetRecords.delete(assetId);
      assetOpIds.delete(assetId);
      return { ok: false, error: '本机暂存失败，图片没有收下；原文件仍在原处' };
    }
    broadcast();
    // 先回本机回执，再尝试上传；失败也保留待传状态，由重试补上。
    void Promise.resolve(pumpAsset(assetId)).catch(() => {
      lastError = '图片已暂存在本机，稍后自动补传';
      broadcast();
      scheduleAsset(assetId, 4000);
    });
    return { ok: true, staged: true, assetId, url: `asset://${assetId}` };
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
    if (!record || record.ownerId !== user.id || record.conflict || !assetDirty(record)) return;
    const pending = assetFlights.get(record);
    if (pending) return pending;
    const task = sendAsset(record).finally(() => assetFlights.delete(record));
    assetFlights.set(record, task);
    return task;
  }

  async function sendAsset(record) {
    const { assetId } = record;
    if (!identityChecked && !(await verifyIdentity())) {
      scheduleAsset(assetId, 4000);
      return;
    }
    const current = () => user?.id === record.ownerId && assetRecords.get(assetId) === record && !record.purged;
    if (!current() || stopped) return;
    const creating = !record.uploaded;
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
    let result;
    try {
      if (creating) {
        const bytes = await local.readAssetBytes(record.ownerId, assetId);
        if (!bytes || !current() || stopped) return;
        result = await request('POST', '/api/notes/asset/create', {
          expectedOwnerId: record.ownerId,
          opId: record.opId, assetId, noteId: record.createNoteId, workDate: record.workDate,
          name: record.name, mime: record.mime, data: bytes.toString('base64'), placement: record.createPlacement,
        });
      } else {
        result = await request('POST', `/api/notes/asset/${operation.kind}`, {
          expectedOwnerId: record.ownerId,
          assetId, noteId: null, opId: operation.opId, baseRow: operation.baseRow, placement: operation.placement, association: operation.association,
          multilineCaption: operation.kind === 'place' ? true : undefined,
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
      record.uploaded = true;
      record.rowVersion = Number(asset.rowVersion) || 1;
      record.syncedNoteId = asset.noteId ?? null;
      record.syncedPlacement = cleanAssetPlacement(asset.placement);
      record.syncedDeleted = asset.deleted === true;
      record.change = null;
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
    lastError = (result.data && result.data.error) || '图片上传失败，稍后自动重试';
    broadcast();
    scheduleAsset(assetId, 6000);
  }

  function scheduleAsset(assetId, delay) {
    if (!user || needsLogin || stopped || assetRecords.get(assetId)?.ownerId !== user.id) return;
    if (assetTimers.has(assetId)) return;
    const timer = setTimeout(() => { assetTimers.delete(assetId); void pumpAsset(assetId); }, delay);
    timer.unref?.();
    assetTimers.set(assetId, timer);
  }

  /** 正式资源只经主进程取回，页面拿不到主机地址与凭据。 */
  async function readAsset(assetId) {
    if (!user || typeof assetId !== 'string' || !NOTE_ID.test(assetId)) return null;
    const ownerId = user.id;
    const session = photoSession;
    const current = () => user?.id === ownerId && session === photoSession && !purged.has(photoKey(ownerId, assetId));
    if (!current()) return null;
    const mime = assetRecords.get(assetId)?.mime || photoSession?.listed.get(assetId) || 'image/png';
    const localBytes = await local.readAssetBytes(ownerId, assetId).catch(() => null);
    if (!current()) return null;
    if (localBytes) return { mime, data: localBytes };
    try {
      const res = await call(`${base}/api/notes/asset?id=${encodeURIComponent(assetId)}&expectedOwnerId=${encodeURIComponent(ownerId)}`);
      if (res.status === 401 && current()) detachUser('登录已失效，内容只在本机；重新登录同一账号后补传');
      if (res.status === 200) {
        const data = Buffer.from(await res.arrayBuffer());
        if (!current()) return null;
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
    return `data:${file.mime};base64,${Buffer.from(file.data).toString('base64')}`;
  }

  function photoOwner() {
    return !stopped && !needsLogin && user && user.id === photoSession?.owner ? user.id : null;
  }

  /** 墙上仅能读取这个登录会话列出的图，预览原图不驻留在缩图缓存。 */
  async function photoImage(assetId, full = false) {
    const owner = photoOwner();
    const session = photoSession;
    const active = () => owner && session === photoSession && owner === photoOwner() &&
      session.listed.has(assetId) && !purged.has(photoKey(owner, assetId));
    if (!active()) return '';
    const read = async () => {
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
      assetOpIds.delete(assetId);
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

  async function photoWall(action, input = {}) {
    const owner = photoOwner();
    const session = photoSession;
    const error = (status, message) => ({ status, data: { error: message } });
    if (!owner) return error(401, '请先登录');
    if (!input || typeof input !== 'object') return error(400, '照片墙请求无效');
    const { assetId, baseRow, tag } = input;
    let route = '/api/notes/photos';
    let body, record, lock;
    if (action === 'list') {
      const query = new URLSearchParams({ expectedOwnerId: owner });
      for (const name of ['tag', 'cursor', 'limit']) {
        if (input[name] != null && input[name] !== '') query.set(name, String(input[name]));
      }
      route += '?' + query;
    } else {
      if (!['tag', 'purge'].includes(action) || !session.listed.has(assetId)) return error(400, '请重新打开照片墙');
      if (action === 'tag') {
        if (typeof tag !== 'string' || !['add', 'remove'].includes(input.action)) return error(400, '标签操作无效');
        body = { expectedOwnerId: owner, assetId, tag, action: input.action };
      } else {
        if (!Number.isSafeInteger(baseRow) || baseRow < 1) return error(400, '相纸版本无效');
        record = assetRecords.get(assetId);
        const key = photoKey(owner, assetId);
        if (purging.has(key) || (record && (record.persistFailed || record.conflict || assetDirty(record) || assetFlights.has(record)))) {
          return error(409, '这张相纸有修改还没有同步，请稍后再试');
        }
        lock = key;
        purging.add(lock);
        body = { expectedOwnerId: owner, assetId, baseRow };
      }
      route += '/' + action;
    }
    try {
      const { status, data } = await request(body ? 'POST' : 'GET', route, body);
      // 已确认的清理仍落回原账号，即使等待时用户已切换到另一账号。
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
      if (status === 200 && action === 'list') {
        if (!Array.isArray(data.items)) return error(502, '照片墙暂时不可读');
        data.items = data.items.filter(item => typeof item?.assetId === 'string' && NOTE_ID.test(item.assetId) &&
          !purged.has(photoKey(owner, item.assetId)));
        for (const item of data.items) session.listed.set(item.assetId, item.mime);
      }
      return { status, data: data || {} };
    } catch {
      return error(0, '暂时连不上主机，过一会儿再试');
    } finally {
      if (lock) purging.delete(lock);
    }
  }

  /**
   * 独立相纸摆放：只推进该资源的行版本，不动正文与其他贴。
   * 本地先记意图，服务端用 baseRow 做乐观锁；失败保留现有摆放并提示。
   */
  async function saveAssetPatch(assetId, patch = {}, association) {
    if (!user || needsLogin || stopped) return { ok: false, error: '这张相纸当前只读' };
    if (purging.has(photoKey(user.id, assetId)) || purged.has(photoKey(user.id, assetId))) return { ok: false, error: '这张相纸已移除' };
    const record = assetRecords.get(assetId);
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
      if (record.workDate !== date || record.deleted || record.purged) continue;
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
    for (const asset of assetRecords.values()) {
      if (asset.noteId == null && !asset.deleted && !asset.purged) localDays.push(asset.workDate);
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
    const owner = user?.id;
    if (!owner) return false;
    let status;
    try {
      status = await request('GET', '/api/notes/status');
    } catch {
      // 断线：不发送，等下次重试；本机稿照旧保留。
      return false;
    }
    if (user?.id !== owner || needsLogin || stopped) return false;
    if (status.status === 401) {
      detachUser('登录已失效，内容只在本机；重新登录同一账号后补传');
      return false;
    }
    if (status.status !== 200 || !status.data || !status.data.user) return false;
    if (status.data.user.id !== user.id) {
      // 会话已经换成别人：停掉当前队列，旧账号的本机稿留在原分区。
      detachUser('账号已经切换，这份稿留在原账号里');
      return false;
    }
    identityChecked = true;
    photoSession ??= { owner, listed: new Map() };
    timezone = validTimeZone(status.data.timezone, timezone);
    if (DATE.test(String(status.data.today))) {
      refreshToday({ respectComposing: true, next: status.data.today });
    }
    return true;
  }

  async function request(method, urlPath, body) {
    const res = await call(`${base}${urlPath}`, {
      method,
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    return { status: res.status, data };
  }

  function stopTimers() {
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
    // 喝水一排的正文是纯文本时间，只能按 v1 存。0.2.2 检核时曾误按 v2 交给主机被拒，这里改回 v1 重发
    //（被拒的那一次主机没有收下，丢掉重来不会重复）。
    if ((DRINK_COLORS.includes(record.desired.placement.color) && record.desired.formatVersion !== 1 && !String(record.desired.body).trimStart().startsWith('{'))
        || (record.desired.placement.color === SKETCH_COLOR && record.desired.formatVersion !== 1)) {
      record.desired.formatVersion = 1;
      if (record.op && record.op.formatVersion !== 1) record.op = null;
    }
    if (record.op) return record.op;
    if (!record.created) {
      return {
        kind: 'create',
        opId: null,
        body: record.desired.body,
        formatVersion: record.desired.formatVersion,
        placement: record.desired.placement,
        baseRev: 0,
        baseRow: 0,
      };
    }
    if (record.desired.deleted !== record.synced.deleted) {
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
    if (!record || !user || needsLogin || stopped || record.conflict) return;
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
    const next = nextOp(record);
    if (!next) return;
    const op = record.op ?? { ...next, opId: crypto.randomUUID() };
    record.op = op;

    // 先落盘再发送：进程被杀后重开，还能用同一个 opId 重试。
    if (!(await persist(record))) {
      schedule(noteId, 4000);
      return;
    }
    if (stopped || user?.id !== record.ownerId || records.get(noteId) !== record) return;
    broadcast();

    const payload = { opId: op.opId, noteId };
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

    let result;
    try {
      result = await request('POST', `/api/notes/${op.kind}`, payload);
    } catch {
      identityChecked = false;
      lastError = '暂时连不上主机，已暂存在本机，恢复后自动补传';
      broadcast();
      schedule(noteId, 4000);
      return;
    }

    if (user?.id !== record.ownerId || records.get(noteId) !== record) return;
    if (result.status === 401) {
      detachUser('登录已失效，内容只在本机；重新登录同一账号后补传');
      return;
    }

    if (result.status === 200 && result.data && result.data.note) {
      const note = result.data.note;
      const racedPlan = noteId === dailyPlanId(record.workDate)
        && op.kind === 'create' && result.data.created === false;
      const untouchedPlan = racedPlan && record.desired.body === DAILY_PLAN_BODY && record.desired.formatVersion === 1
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
      if (untouchedPlan) {
        const { body, formatVersion, placement, deleted } = record.synced;
        record.desired = { body, formatVersion, placement, deleted };
      }
      // 回执只确认它自己那一版：synced 更新到服务结果后，如果 desired 在途中又被改过，
      // nextOp 仍会给出新的差异，继续提交——旧回执不会清掉之后的新输入。
      record.op = null;
      lastError = '';
      if (racedPlan && !untouchedPlan && isDirty(record) &&
          (record.synced.contentRev > 1 || record.synced.rowVersion > 1 || record.synced.deleted ||
            record.synced.body !== DAILY_PLAN_BODY || record.synced.formatVersion !== 1)) {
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

    lastError = (result.data && result.data.error) || '保存失败，稍后自动重试';
    broadcast();
    schedule(noteId, 6000);
  }

  function ensureUser() {
    if (!identityFlight) identityFlight = readIdentity().finally(() => { identityFlight = null; });
    return identityFlight;
  }

  async function readIdentity() {
    try {
      const status = await request('GET', '/api/notes/status');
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
        // 旧主机没有便利贴接口：明确说清楚，不静默退回样例，也不假装已保存。
        identityChecked = false;
        needsLogin = false;
        await adoptLastIdentity();
        lastError = '主机还是旧版本，没有便利贴接口；请在主机更新服务后再用';
        broadcast();
        return !!user;
      }
      if (status.status !== 200 || !status.data || !status.data.user) {
        // 主机暂时不可用：保留已登录账号的本机稿，不静默降级成样例。
        identityChecked = false;
        needsLogin = false;
        await adoptLastIdentity();
        lastError = user ? '主机暂时不可用，本机稿会继续补传' : '主机暂时不可用';
        broadcast();
        return !!user;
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
        assetOpIds.clear();
        viewDate = today;
        await loadLocal();
      } else {
        user = { id: next.id, name: next.name };
        if (!dayQueue?.entries) await loadDayQueue(next.id);
        refreshToday({ respectComposing: true, next: servedToday });
      }
      if (!photoSession && user?.id === next.id && !needsLogin) photoSession = { owner: next.id, listed: new Map() };
      if (viewDate > today) viewDate = today;
      track(local.rememberIdentity(user, timezone).catch(() => {}));
      broadcast();
      return true;
    } catch {
      // 断线：保留当前账号与本机稿，不清空、不改成别人。
      identityChecked = false;
      needsLogin = false;
      await adoptLastIdentity();
      lastError = user ? '连不上主机，已暂存在本机的内容会补传' : '连不上主机';
      broadcast();
      return !!user;
    }
  }

  /**
   * 断线或会话失效时，用服务上次确认过的账号接回本机稿。
   * 只读本机记录，不发送，也不把稿归给别的账号。
   */
  async function adoptLastIdentity(message) {
    if (user) return;
    const last = await local.lastIdentity();
    if (!last) return;
    timezone = validTimeZone(last.timezone, timezone);
    user = { id: last.id, name: last.name };
    today = zoneToday();
    viewDate = today;
    await loadLocal();
    if (message) lastError = message;
  }

  async function loadLocal() {
    const owner = user?.id;
    if (!owner) return;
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
    await loadLocalAssets();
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
        conflict: raw.conflict === true,
        uploaded: raw.uploaded === true,
        deleted: raw.deleted === true,
        persistFailed: false,
      };
      // opId 必须沿用本机记录：重开后补传仍是同一次操作。
      assetOpIds.set(record.assetId, record.opId);
      assetRecords.set(record.assetId, record);
      if (assetDirty(record) && !record.conflict) scheduleAsset(record.assetId, 800);
    }
  }

  async function loadRemote(date) {
    const owner = user?.id;
    if (!owner || needsLogin || stopped) return;
    // 只接管请求前后都干净的缓存。期间新建、编辑再撤销或刚提交的稿也留到下次核对。
    const clean = record => record.ownerId === owner && record.workDate === date && !record.persistFailed && !record.conflict &&
      !composing.has('sticky-drag') &&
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
      res = await request('GET', `/api/notes/day?date=${date}`);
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
    // 知识库：这一天里已经寄到的星（编号）。小镇在这些星上盖「寄到了」的邮戳。
    if (Array.isArray(res.data.kbSent)) for (const key of res.data.kbSent) if (STAR_KEY.test(String(key))) kbSent.add(String(key));
    // 画板独立图片与贴内图片都缓存元数据，原图仍单独存放。
    if (Array.isArray(res.data.assets)) {
      const attached = Array.isArray(res.data.attachedAssets) ? res.data.attachedAssets : [];
      for (const asset of [...res.data.assets, ...attached]) {
        if (typeof asset?.assetId !== 'string' || !NOTE_ID.test(asset.assetId) || (asset.workDate && asset.workDate !== date) || asset.deleted) continue;
        if (purged.has(photoKey(owner, asset.assetId))) continue;
        const existing = assetRecords.get(asset.assetId);
        if (existing && !newer(existing, asset.rowVersion)) continue;
        const placement = cleanAssetPlacement(asset.placement);
        const record = {
          ...asset, ownerId: owner, workDate: date, uploaded: true, pendingWrite: existing?.pendingWrite,
          syncedNoteId: asset.noteId ?? null, createNoteId: asset.noteId ?? null,
          placement, syncedPlacement: placement, createPlacement: placement,
          syncedDeleted: asset.deleted === true, deleted: asset.deleted === true,
        };
        assetRecords.set(asset.assetId, record);
        void persistAsset(record).catch(() => {});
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
      const result = await request(method, urlPath, method === 'POST' ? (body && typeof body === 'object' ? body : {}) : undefined);
      if (user?.id !== owner) return { status: 401, data: { error: '登录账号已变化' } };
      if (urlPath === '/api/notes/kb/run' && result.status === 200 && result.data?.sent) {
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

  /** 只取本次预览，不写入本机稿，也不进断线补传队列。 */
  async function sketchAssist(input) {
    if (stopped || needsLogin || !user) return { error: LOGIN_HINT };
    const session = photoSession;
    const expectedOwnerId = user.id;
    if (!session || session.owner !== expectedOwnerId) return { error: '请先连上主机，确认登录账号' };
    const { mode, prompt, sketch } = input || {};
    if (mode !== 'frame' || Object.hasOwn(input, 'image') || typeof prompt !== 'string' || typeof sketch?.title !== 'string'
      || !Array.isArray(sketch.shapes) || !sketch.shapes.every(shape => typeof shape?.id === 'string' && typeof shape.text === 'string')
      || !Array.isArray(sketch.edges) || !sketch.edges.every(edge => typeof edge?.label === 'string'
        && (edge.fromId === null || typeof edge.fromId === 'string') && (edge.toId === null || typeof edge.toId === 'string'))) {
      return { error: '草图请求格式不对' };
    }
    const body = { expectedOwnerId, mode, prompt, sketch: sketchOutline(sketch) };
    const result = await request('POST', '/api/notes/sketch-assist', body).catch(() => null);
    if (stopped || needsLogin || user?.id !== expectedOwnerId || session !== photoSession) return { error: '登录账号已变化' };
    if (!result) return { error: '暂时连不上主机，过一会儿再试' };
    const { status, data } = result;
    if (status === 401) {
      const error = '登录已失效，请重新登录';
      detachUser(error);
      return { error: !data?.needLogin && typeof data?.error === 'string' && data.error.trim() ? data.error : error };
    }
    if (status === 404) return { error: '主机还不支持整理草图，请先更新主机' };
    // 主机最外层的 500 会带上内部异常，只透传草图接口约定的提示。
    if ([200, 400, 413, 429, 502, 503].includes(status) && typeof data?.error === 'string' && data.error.trim()) {
      return { error: data.error };
    }
    if (status === 200 && data?.ok === true && typeof data.frame?.title === 'string'
      && Array.isArray(data.frame.nodes) && Array.isArray(data.frame.edges)) return { ok: true, frame: data.frame };
    return { error: '暂时没能整理这张草图，过一会儿再试' };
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

  const reuseRequests = new Map();
  async function reuseHistory(sourceId) {
    const owner = user?.id;
    const source = records.get(sourceId);
    if (!owner || needsLogin || !source || source.workDate !== viewDate || viewDate >= today || source.desired.deleted ||
        isDirty(source) || !source.synced.contentRev) return { error: '请在历史画板选一张已同步的便利贴' };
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
        opId: attempt.opId, noteId: attempt.noteId, sourceId, revision, workDate,
      });
      if (result.status < 500) reuseRequests.delete(key);
      if (user?.id !== owner || needsLogin) return { error: '登录账号已变化' };
      if (result.status !== 200 || result.data?.note?.noteId !== attempt.noteId) {
        return { error: result.data?.error || '暂时无法复制原件' };
      }
      const note = result.data.note;
      if (!records.has(note.noteId)) {
        const record = recordFromServer(note, owner);
        records.set(note.noteId, record);
        track(persist(record).catch(() => {}));
      }
      // 带到今天后留在当前过去这一天，不强切回今天，方便连续挑多张（用户 12-05）。
      if (user?.id !== owner || needsLogin) return { error: '登录账号已变化' };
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
    if (!user || needsLogin || stopped || !(await verifyIdentity())) throw Error('请确认桌面端已登录且能连接主机');
    const owner = user.id;
    if (date === undefined) date = today;
    if (!DATE.test(date) || date > today) throw Error('请给出今天或过去的日期');
    if (date !== today) {
      const result = await request('GET', '/api/notes/day?date=' + date);
      if (needsLogin || stopped || user?.id !== owner || result.status !== 200 ||
          result.data?.ownerId !== owner || result.data.date !== date) throw Error('没有读到这一天，请核对日期和账号');
      return { date, notes: result.data.notes, assets: result.data.assets };
    }
    if (today !== zoneToday()) throw Error('正在换日，稍后再试');
    const live = [...records.values()].filter(r => r.ownerId === owner && r.workDate === date && !r.desired.deleted);
    return { date, notes: live.map(view), assets: visibleAssets(date) };
  }

  // 空白日不再生成规划贴，只恢复用户曾经放过的喝水一排。
  async function loadToday(date) {
    const owner = user?.id;
    if (!owner) return;
    await loadRemote(date);
    if (stopped || user?.id !== owner || needsLogin || today !== date) return;
    await ensureWater(date, owner);
  }

  async function add(seed = {}) {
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

  async function createLocalNote(noteId, workDate, placement, seed) {
    const record = {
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
    records.set(noteId, record);
    void rememberWater(record);
    // 新建也必须先本机落盘，再谈服务。
    const ok = await persist(record);
    broadcast();
    if (!ok) return view(record);
    schedule(noteId, 0);
    return view(record);
  }

  function edit(noteId, body, version) {
    if (!user) return;
    const record = records.get(noteId);
    if (!record || record.workDate !== today || record.desired.deleted) return;
    const text = cleanBody(body);
    const formatVersion = bodyFormatVersion(body, version);
    if (text === record.desired.body && formatVersion === record.desired.formatVersion) return;
    record.desired.body = text;
    record.desired.formatVersion = formatVersion;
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
    if (!record || record.desired.deleted) return { ok: false };
    if (!onlyStarsDiffer(record.desired.body, record.desired.formatVersion, body, version)) return { ok: false, error: '过去的日子只能打星' };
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
    if (!record || record.workDate !== today) return;
    record.desired.placement = cleanPlacement({ ...record.desired.placement, ...(patch || {}) });
    record.updatedAt = new Date().toISOString();
    void rememberWater(record);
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
    if (!record || record.desired.deleted || record.workDate >= today) return { ok: false };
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
    if (!record) return null;
    record.desired.deleted = !!deleted;
    void rememberWater(record);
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

  async function shutdown() {
    stopped = true;
    stopTimers();
    const result = await flush();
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
    identityChecked = false;
    needsLogin = true;
    if (message) lastError = message;
    broadcast();
  }

  function clearIdentity() {
    stopTimers();
    photoSession = null;
    identityChecked = false;
    needsLogin = true;
    user = null;
    dayQueue = null;
    records.clear();
    assetRecords.clear();
    assetOpIds.clear();
    historyDays.clear();
    kbSent.clear();
    composing.clear();
    viewDate = today;
    persistError = '';
    lastError = LOGIN_HINT;
    broadcast();
  }

  // 日界：切日只换当前呈现，不删旧记录；正在组词时不打断。
  const dayTimer = setInterval(() => {
    if (stopped) return;
    if (refreshToday({ respectComposing: true })) {
      broadcast();
      scheduleAll(0);
    } else if (user && !needsLogin) {
      const owner = user.id;
      void loadRemote(today).then(() => { if (user?.id === owner && !stopped) broadcast(); });
    }
  }, 20_000);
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
    start,
    shutdown,
    flush,
    add,
    edit,
    place,
    setDeleted,
    resolveConflict,
    clearIdentity,
    switchDate,
    readReview,
    sketchAssist,
    letters,
    dayMeta,
    monthSummary,
    drinkYear,
    hiddenDrinks,
    keyYear,
    reuseHistory,
    editStars,
    placeHistory,
    kbMemo,
    kb,
    holdDay,
    snapshot,
    getNote: getRecordView,
    penDay,
    localStore: local,
    uploadImage,
    readAsset,
    readAssetDataUrl,
    photoOwner,
    photoWall,
    photoImage,
    saveAssetPatch,
    _internals: {
      records,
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
  BODY_MAX,
};
