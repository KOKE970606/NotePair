// M2 正式文字便利贴：桌面窗口 + 本机可靠暂存 + 按贴串行的服务提交队列。
// 正式内容的权威是主机 SQLite；本机只保留可恢复的未提交稿与操作队列，不写 M1 的 sticky-m1.json。
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const COLORS = ['#fff0ad', '#f8dce1', '#dfead6', '#e4dff3', '#dcecf4'];
const NOTE_ID = /^[A-Za-z0-9_-]{8,80}$/;
const USER_ID = /^[A-Za-z0-9_-]{1,120}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const FORMAT_VERSION = 1;
const BODY_MAX = 200_000;
const LIMITS = { x: [0, 20_000], y: [0, 20_000], width: [220, 760], height: [180, 940], z: [0, 100_000] };
const DEFAULT_ZONE = 'Asia/Singapore';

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

function cleanPlacement(raw = {}) {
  const p = raw && typeof raw === 'object' ? raw : {};
  return {
    x: clampInt(p.x, LIMITS.x, 60),
    y: clampInt(p.y, LIMITS.y, 60),
    width: clampInt(p.width, LIMITS.width, 300),
    height: clampInt(p.height, LIMITS.height, 270),
    color: COLORS.includes(p.color) ? p.color : COLORS[0],
    z: clampInt(p.z, LIMITS.z, 0),
  };
}

function cleanBody(value) {
  return typeof value === 'string' ? value.slice(0, BODY_MAX) : '';
}

/** 本机恢复分区按「主机地址 + 用户 ID」分开；主机地址只取哈希。 */
function hostKeyOf(serverUrl) {
  return crypto.createHash('sha1').update(String(serverUrl || '')).digest('hex').slice(0, 12);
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

/** 每张贴一个文件，先写临时文件并刷盘再改名，避免半截稿。 */
class LocalNoteStore {
  constructor(root, serverUrl) {
    this.base = path.join(root, 'sticky-m2', hostKeyOf(serverUrl));
  }

  userDir(userId) {
    if (!USER_ID.test(userId)) throw new Error('用户标识无效');
    return path.join(this.base, userId, 'notes');
  }

  async list(userId) {
    const dir = this.userDir(userId);
    let names = [];
    try {
      names = await fsp.readdir(dir);
    } catch {
      return [];
    }
    const out = [];
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      try {
        out.push(JSON.parse(await fsp.readFile(path.join(dir, name), 'utf8')));
      } catch {
        /* 坏文件跳过，不阻塞其余贴 */
      }
    }
    return out;
  }

  async write(userId, record) {
    const dir = this.userDir(userId);
    await fsp.mkdir(dir, { recursive: true });
    const target = path.join(dir, `${record.noteId}.json`);
    const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
    const handle = await fsp.open(tmp, 'w');
    try {
      await handle.writeFile(`${JSON.stringify(serialize(record))}\n`, 'utf8');
      // 内容先刷到磁盘再改名：拿到这条回执才算“已暂存到本机”。
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fsp.rename(tmp, target);
  }

  async remove(userId, noteId) {
    try {
      await fsp.unlink(path.join(this.userDir(userId), `${noteId}.json`));
    } catch {
      /* 已经不在了 */
    }
  }

  async count() {
    try {
      return (await fsp.readdir(this.base, { withFileTypes: true })).filter((d) => d.isDirectory()).length;
    } catch {
      return 0;
    }
  }

  /** 上次由服务确认过的账号：断线重开时用来找回本机稿，不靠猜。 */
  async lastIdentity() {
    try {
      const raw = JSON.parse(await fsp.readFile(path.join(this.base, 'last-identity.json'), 'utf8'));
      if (raw && typeof raw.id === 'string' && USER_ID.test(raw.id) && typeof raw.name === 'string') {
        return { id: raw.id, name: raw.name };
      }
    } catch {
      /* 还没有确认过身份 */
    }
    return null;
  }

  async rememberIdentity(user) {
    if (!user || !USER_ID.test(user.id)) return;
    try {
      await fsp.mkdir(this.base, { recursive: true });
      await fsp.writeFile(
        path.join(this.base, 'last-identity.json'),
        `${JSON.stringify({ id: user.id, name: user.name, at: new Date().toISOString() })}\n`,
        'utf8',
      );
    } catch {
      /* 记不住身份不影响正文 */
    }
  }
}

function serialize(record) {
  return {
    v: 1,
    noteId: record.noteId,
    ownerId: record.ownerId,
    workDate: record.workDate,
    created: record.created,
    synced: record.synced,
    desired: record.desired,
    op: record.op,
    updatedAt: record.updatedAt,
  };
}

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
    created: raw.created === true,
    synced: {
      body: cleanBody(synced.body),
      placement: cleanPlacement(synced.placement),
      deleted: synced.deleted === true,
      contentRev: Number(synced.contentRev) || 0,
      rowVersion: Number(synced.rowVersion) || 0,
    },
    desired: {
      body: cleanBody(desired.body ?? synced.body),
      placement: cleanPlacement(desired.placement ?? synced.placement),
      deleted: (desired.deleted ?? synced.deleted) === true,
    },
    op: op
      ? {
          kind: String(op.kind || ''),
          opId: op.opId,
          body: typeof op.body === 'string' ? cleanBody(op.body) : undefined,
          placement: op.placement ? cleanPlacement(op.placement) : undefined,
          baseRev: Number(op.baseRev) || 0,
          baseRow: Number(op.baseRow) || 0,
        }
      : null,
    conflict: null,
    persistFailed: false,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
  };
}

function recordFromServer(note, ownerId) {
  const placement = cleanPlacement(note.placement);
  return {
    v: 1,
    noteId: note.noteId,
    ownerId,
    workDate: note.workDate,
    created: true,
    synced: {
      body: cleanBody(note.body),
      placement: { ...placement },
      deleted: note.deleted === true,
      contentRev: Number(note.contentRev) || 0,
      rowVersion: Number(note.rowVersion) || 0,
    },
    desired: { body: cleanBody(note.body), placement: { ...placement }, deleted: note.deleted === true },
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
  BrowserWindow,
  ipcMain,
  screen,
  root,
  serverUrl,
  fetchImpl,
  openDiary,
  now = () => new Date(),
  timezone = DEFAULT_ZONE,
  pageDir = __dirname,
}) {
  const local = new LocalNoteStore(root, serverUrl);
  const base = String(serverUrl || '').replace(/\/+$/, '');
  const call = fetchImpl || ((url, init) => fetch(url, init));

  let board = null;
  let user = null;
  let today = dayKeyInZone(now(), timezone);
  let viewDate = today;
  let needsLogin = false;
  let lastError = '';
  let lastSyncAt = '';
  let stopped = false;
  /** 每次显示/收起递增；晚到的收起不能把之后重新打开的窗口再藏一次。 */
  let visibilityToken = 0;
  /** 上一次服务交互是否已确认过“会话身份没变”。断线/失败后先复核再补传，避免把 A 的稿发进 B 的会话。 */
  let identityChecked = false;
  const records = new Map();
  const writes = new Set();
  const timers = new Map();
  const composing = new Set();

  const zoneToday = () => dayKeyInZone(now(), timezone);

  /**
   * 日界只换当前呈现：旧记录保留，正在组词时不打断。
   * 跨日不影响旧日队列继续补传（它们各自带着 work_date）。
   */
  function refreshToday({ respectComposing = false } = {}) {
    const next = zoneToday();
    if (next === today) return false;
    if (respectComposing && composing.size) return false;
    today = next;
    if (viewDate < next) viewDate = next;
    lastError = '新的一天，昨天的便利贴已经收进历史';
    return true;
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
        await local.write(user.id, record);
        if (record.persistFailed) {
          record.persistFailed = false;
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
      // 展示始终用本机想达到的内容：服务旧稿覆盖不了本机新稿。
      body: record.desired.body,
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

  function snapshot() {
    // 读状态时也按当前时钟校准“今天”：离线跨日同样要先切到新的一天。
    refreshToday({ respectComposing: true });
    const live = [...records.values()].filter((r) => r.workDate === viewDate && !r.desired.deleted);
    const sorted = live.sort(
      (a, b) => a.desired.placement.z - b.desired.placement.z || a.noteId.localeCompare(b.noteId),
    );
    const history = [...new Set([...records.values()].filter((r) => !r.desired.deleted).map((r) => r.workDate))]
      .filter((d) => d < today)
      .sort()
      .reverse()
      .map((date) => ({
        date,
        count: [...records.values()].filter((r) => r.workDate === date && !r.desired.deleted).length,
      }));
    const pending = [...records.values()].filter((r) => statusOf(r) !== 'saved').length;
    return {
      user: user ? { id: user.id, name: user.name } : null,
      needsLogin,
      today,
      viewDate,
      editable: !!user && viewDate === today && !needsLogin,
      readOnly: viewDate !== today,
      timezone,
      notes: sorted.map(view),
      history,
      error: persistError || lastError,
      pending,
      lastSyncAt,
    };
  }

  function broadcast() {
    if (!board || board.isDestroyed()) return;
    board.webContents.send('notes-m2:state', snapshot());
  }

  /**
   * 确认会话仍是同一账号。切账号或 401 后不能继续用旧身份发送待提交稿。
   * 返回 true 表示发送安全；false 表示这里不该再发（已自行处理状态）。
   */
  async function verifyIdentity() {
    if (!user) return false;
    let status;
    try {
      status = await request('GET', '/api/notes/status');
    } catch {
      // 断线：不发送，等下次重试；本机稿照旧保留。
      return false;
    }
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
    if (DATE.test(String(status.data.today))) {
      today = status.data.today;
      if (viewDate < today) viewDate = today;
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
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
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
  }

  /** 这一步要提交什么；没有差异就返回 null。 */
  function nextOp(record) {
    if (!record.created) {
      return {
        kind: 'create',
        opId: record.op?.kind === 'create' ? record.op.opId : null,
        body: record.desired.body,
        placement: record.desired.placement,
        baseRev: 0,
        baseRow: 0,
      };
    }
    if (record.desired.deleted !== record.synced.deleted) {
      const kind = record.desired.deleted ? 'delete' : 'restore';
      return { kind, opId: record.op?.kind === kind ? record.op.opId : null, baseRev: 0, baseRow: 0 };
    }
    if (record.desired.body !== record.synced.body) {
      return {
        kind: 'save',
        opId: record.op?.kind === 'save' ? record.op.opId : null,
        body: record.desired.body,
        baseRev: record.synced.contentRev,
        baseRow: 0,
      };
    }
    if (!samePlacement(record.desired.placement, record.synced.placement)) {
      return {
        kind: 'placement',
        opId: record.op?.kind === 'placement' ? record.op.opId : null,
        placement: record.desired.placement,
        baseRev: 0,
        baseRow: record.synced.rowVersion,
      };
    }
    return null;
  }

  /** 一张贴一个通道。opId 在发送前落盘，回执丢失后重试仍是同一次操作。 */
  async function pump(noteId) {
    if (!user || needsLogin || stopped) return;
    const record = records.get(noteId);
    if (!record || record.conflict) return;
    // 分区归属必须和当前登录账号一致，否则就可能是切账号后的旧队列。
    if (record.ownerId !== user.id) return;
    // 断线或未确认身份后，先复核会话再发送：不能把上一个账号的稿发进新会话。
    if (!identityChecked) {
      const same = await verifyIdentity();
      if (!same) return;
    }
    const op = nextOp(record);
    if (!op) {
      if (record.op) {
        record.op = null;
        await persist(record);
        broadcast();
      }
      return;
    }
    if (!op.opId) op.opId = crypto.randomUUID();
    record.op = { ...op };

    // 先落盘再发送：进程被杀后重开，还能用同一个 opId 重试。
    await persist(record);
    broadcast();

    const payload = { opId: op.opId, noteId };
    if (op.kind === 'create' || op.kind === 'save') {
      payload.body = op.body;
      payload.formatVersion = FORMAT_VERSION;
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

    if (result.status === 401) {
      detachUser('登录已失效，内容只在本机；重新登录同一账号后补传');
      return;
    }

    if (result.status === 200 && result.data && result.data.note) {
      const note = result.data.note;
      record.synced = {
        body: cleanBody(note.body),
        placement: cleanPlacement(note.placement),
        deleted: note.deleted === true,
        contentRev: Number(note.contentRev) || 0,
        rowVersion: Number(note.rowVersion) || 0,
      };
      if (op.kind === 'create') record.created = true;
      // 回执只确认它自己那一版：synced 更新到服务结果后，如果 desired 在途中又被改过，
      // nextOp 仍会给出新的差异，继续提交——旧回执不会清掉之后的新输入。
      record.op = null;
      lastError = '';
      lastSyncAt = new Date().toISOString();
      persistError = '';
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
      record.synced = { body: '', placement: cleanPlacement(record.synced.placement), deleted: false, contentRev: 0, rowVersion: 0 };
      await persist(record);
      schedule(noteId, 0);
      return;
    }

    lastError = (result.data && result.data.error) || '保存失败，稍后自动重试';
    broadcast();
    schedule(noteId, 6000);
  }

  async function ensureUser() {
    try {
      const status = await request('GET', '/api/notes/status');
      if (status.status === 401) {
        // 从未确认过身份时是“未登录”；确认过才按“同一账号断线”处理。
        if (user) detachUser('登录已失效，内容只在本机；重新登录同一账号后补传');
        else {
          needsLogin = true;
          lastError = '请先在日记工作区登录';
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
      const servedToday = DATE.test(String(status.data.today)) ? status.data.today : zoneToday();
      const wasToday = viewDate === today;
      today = servedToday;
      if (!user || user.id !== next.id) {
        // 换账号：只换分区，旧账号的本机稿留在原目录，不显示也不发送。
        user = { id: next.id, name: next.name };
        records.clear();
        viewDate = today;
        await loadLocal();
      } else {
        user = { id: next.id, name: next.name };
        // 停过几天再打开：之前停在“今天”就跟着走到新今天；正在看历史则保持不回跳。
        if (wasToday) viewDate = today;
      }
      if (viewDate > today) viewDate = today;
      track(local.rememberIdentity(user).catch(() => {}));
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
    user = last;
    today = zoneToday();
    viewDate = today;
    await loadLocal();
    if (message) lastError = message;
  }

  async function loadLocal() {
    if (!user) return;
    for (const raw of await local.list(user.id)) {
      const record = hydrate(raw);
      if (!record) continue;
      // 只接回属于当前账号的记录；分区目录之外的一律不认。
      if (record.ownerId !== user.id) continue;
      records.set(record.noteId, record);
    }
  }

  async function loadRemote(date) {
    if (!user) return;
    let res;
    try {
      res = await request('GET', `/api/notes/day?date=${date}`);
    } catch {
      return; // 离线：只用本机稿
    }
    if (res.status === 401) {
      detachUser('登录已失效，内容只在本机；重新登录同一账号后补传');
      return;
    }
    if (res.status !== 200 || !res.data || !Array.isArray(res.data.notes)) return;
    for (const note of res.data.notes) {
      if (!NOTE_ID.test(String(note.noteId))) continue;
      const existing = records.get(note.noteId);
      // 本机有未提交差异或冲突时不覆盖；否则以服务为准并同步本机缓存。
      if (existing && (isDirty(existing) || existing.conflict || existing.op)) continue;
      const record = recordFromServer(note, user.id);
      records.set(record.noteId, record);
      track(persist(record).catch(() => {}));
    }
  }

  async function switchDate(date) {
    if (!DATE.test(date) || date > today || !user) return;
    viewDate = date;
    await loadRemote(date);
    broadcast();
  }

  async function add(seed = {}) {
    if (!user) {
      needsLogin = true;
      lastError = '请先登录再新建便利贴';
      broadcast();
      return null;
    }
    if (viewDate !== today) {
      lastError = '历史只读，回到今天再新建';
      broadcast();
      return null;
    }
    const count = [...records.values()].filter((r) => r.workDate === today && !r.desired.deleted).length;
    const noteId = crypto.randomUUID();
    const placement = cleanPlacement({
      x: seed.x ?? 56 + (count % 4) * 46,
      y: seed.y ?? 52 + (count % 4) * 42,
      width: seed.width,
      height: seed.height,
      color: seed.color ?? COLORS[Math.floor(Math.random() * COLORS.length)],
      z: count + 1,
    });
    const record = {
      v: 1,
      noteId,
      ownerId: user.id,
      workDate: today,
      created: false,
      synced: { body: '', placement: { ...placement }, deleted: false, contentRev: 0, rowVersion: 0 },
      desired: { body: cleanBody(seed.body || ''), placement, deleted: false },
      op: null,
      conflict: null,
      persistFailed: false,
      updatedAt: new Date().toISOString(),
    };
    records.set(noteId, record);
    // 新建也必须先本机落盘，再谈服务。
    const ok = await persist(record);
    broadcast();
    if (!ok) return view(record);
    await pump(noteId);
    return view(record);
  }

  function edit(noteId, body) {
    if (!user || viewDate !== today) return;
    const record = records.get(noteId);
    if (!record || record.desired.deleted) return;
    const text = cleanBody(body);
    if (text === record.desired.body) return;
    record.desired.body = text;
    record.conflict = null;
    record.updatedAt = new Date().toISOString();
    broadcast();
    void persist(record);
    schedule(noteId, 320);
  }

  function place(noteId, patch) {
    if (!user || viewDate !== today) return;
    const record = records.get(noteId);
    if (!record) return;
    record.desired.placement = cleanPlacement({ ...record.desired.placement, ...(patch || {}) });
    record.updatedAt = new Date().toISOString();
    broadcast();
    void persist(record);
    schedule(noteId, 500);
  }

  function setDeleted(noteId, deleted) {
    if (!user) return null;
    const record = records.get(noteId);
    if (!record) return null;
    record.desired.deleted = !!deleted;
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
      }
      lastError = '会用本机稿重新提交';
    }
    record.conflict = null;
    record.updatedAt = new Date().toISOString();
    await persist(record);
    broadcast();
    schedule(noteId, 0);
  }

  async function retryAll() {
    needsLogin = false;
    const ok = await ensureUser();
    if (!ok) return snapshot();
    await loadRemote(viewDate);
    broadcast();
    scheduleAll(0);
    return snapshot();
  }

  function attachGuards(win) {
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event) => event.preventDefault());
  }

  function windowOptions() {
    return {
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      autoHideMenuBar: true,
      show: false,
      webPreferences: {
        preload: path.join(__dirname, 'notes-m2-preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    };
  }

  /** 收起/退出/更新前等待可靠落盘：异步写没完成就等它完成，再判定能不能退出。 */
  /**
   * 2026-11 会话被换掉的判断：待提交稿只能发给自己那次会话确认过的账号。
   * 切账号后 identityChecked 置 false，第一次发送前会复核，不一致就不再发。
   */
  async function flush() {
    for (let i = 0; i < 60 && writes.size; i++) await Promise.allSettled([...writes]);
    const unsaved = [...records.values()].filter((r) => r.persistFailed).map((r) => r.noteId);
    const pending = [...records.values()].filter((r) => statusOf(r) !== 'saved').length;
    return { ok: unsaved.length === 0, unsaved, pending };
  }

  function show(visible = true) {
    const token = ++visibilityToken;
    // 从别的模式切回来时恢复队列（stop() 只是暂停，不丢本机稿）。
    stopped = false;
    if (!visible) {
      const win = board;
      if (!win || win.isDestroyed()) return Promise.resolve({ ok: true, pending: 0 });
      return flush().then((result) => {
        if (!result.ok) {
          persistError = '有内容没能可靠写到本机，窗口先留着';
          broadcast();
          return result;
        }
        // 落盘期间用户又打开了窗口：这次收起作废，不能把新窗口藏掉。
        if (token !== visibilityToken) return result;
        if (win && !win.isDestroyed()) win.hide();
        return result;
      });
    }
    viewDate = today;
    if (!board || board.isDestroyed()) {      const area = screen.getPrimaryDisplay().workArea;
      board = new BrowserWindow({
        ...windowOptions(),
        width: Math.min(1020, area.width),
        height: Math.min(760, area.height),
        minWidth: Math.min(640, area.width),
        minHeight: Math.min(480, area.height),
        title: '豆豆熊 · 便利贴',
      });
      attachGuards(board);
      board.loadFile(path.join(pageDir, 'notes-m2.html'));
      board.once('ready-to-show', () => {
        if (board && !board.isDestroyed()) {
          board.show();
          board.focus();
        }
      });
      board.on('close', (event) => {
        event.preventDefault();
        void show(false);
      });
      board.on('closed', () => {
        board = null;
      });
      board.webContents.on('did-finish-load', () => broadcast());
    } else {
      board.show();
      board.focus();
    }
    void ensureUser().then(async () => {
      // 打开时按当前时钟重算今天：程序停机数日后重开，应显示今天。
      if (refreshToday()) viewDate = today;
      await loadRemote(today);
      if (viewDate !== today) await loadRemote(viewDate);
      broadcast();
      scheduleAll(0);
    });
    return Promise.resolve({ ok: true, pending: 0 });
  }

  function stop() {
    stopped = true;
    stopTimers();
    if (board && !board.isDestroyed()) board.hide();
  }

  async function shutdown() {
    stopped = true;
    stopTimers();
    const result = await flush();
    if (board && !board.isDestroyed()) board.destroy();
    board = null;
    return result;
  }

  /**
   * 401 或会话被替换：停止补传，但保留原账号的稿在本机（也保留在界面可见）。
   * 只有重新认证为同一账号才继续补传；换成别人则换分区。
   */
  function detachUser(message) {
    stopTimers();
    identityChecked = false;
    needsLogin = true;
    if (message) lastError = message;
    broadcast();
  }

  function ownWindow(event) {
    return !!(
      board &&
      !board.isDestroyed() &&
      event.sender === board.webContents &&
      event.senderFrame === board.webContents.mainFrame
    );
  }

  function isVisible() {
    return !!board && !board.isDestroyed() && board.isVisible();
  }

  ipcMain.handle('notes-m2:state', (event) => (ownWindow(event) ? snapshot() : null));
  // 只读诊断：给桌面自测核对窗口是否真的可见，不暴露路径、凭据或任意调用。
  ipcMain.handle('notes-m2:diag', (event) =>
    ownWindow(event)
      ? { visible: isVisible(), today, viewDate, editable: !!user && !needsLogin, pending: snapshot().pending }
      : null,
  );
  ipcMain.handle('notes-m2:add', async (event, data) => (ownWindow(event) ? add(data || {}) : null));
  ipcMain.handle('notes-m2:close', (event) => (ownWindow(event) ? show(false) : { ok: false }));
  ipcMain.on('notes-m2:edit', (event, data) => {
    if (!ownWindow(event) || !data || !NOTE_ID.test(String(data.noteId))) return;
    edit(data.noteId, data.body);
  });
  ipcMain.on('notes-m2:place', (event, data) => {
    if (!ownWindow(event) || !data || !NOTE_ID.test(String(data.noteId))) return;
    place(data.noteId, data.patch);
  });
  ipcMain.on('notes-m2:delete', (event, noteId) => {
    if (ownWindow(event) && NOTE_ID.test(String(noteId))) setDeleted(noteId, true);
  });
  ipcMain.on('notes-m2:restore', (event, noteId) => {
    if (ownWindow(event) && NOTE_ID.test(String(noteId))) setDeleted(noteId, false);
  });
  ipcMain.on('notes-m2:view', (event, date) => {
    if (ownWindow(event) && DATE.test(String(date))) void switchDate(date);
  });
  ipcMain.on('notes-m2:compose', (event, data) => {
    if (!ownWindow(event) || !data || !NOTE_ID.test(String(data.noteId))) return;
    if (data.active) composing.add(data.noteId);
    else composing.delete(data.noteId);
  });
  ipcMain.on('notes-m2:retry', (event) => {
    if (ownWindow(event)) void retryAll();
  });
  ipcMain.on('notes-m2:conflict', (event, data) => {
    if (!ownWindow(event) || !data || !NOTE_ID.test(String(data.noteId))) return;
    void resolveConflict(data.noteId, data.choice === 'server' ? 'server' : 'local');
  });
  ipcMain.on('notes-m2:hide', (event) => {
    if (ownWindow(event)) void show(false);
  });
  ipcMain.on('notes-m2:diary', (event) => {
    if (ownWindow(event) && typeof openDiary === 'function') openDiary();
  });

  // 日界：切日只换当前呈现，不删旧记录；正在组词时不打断。
  const dayTimer = setInterval(() => {
    if (stopped) return;
    if (!refreshToday({ respectComposing: true })) return;
    broadcast();
    scheduleAll(0);
  }, 20_000);
  dayTimer.unref?.();

  return {
    show,
    stop,
    shutdown,
    flush,
    add,
    edit,
    place,
    setDeleted,
    resolveConflict,
    ensureUser,
    retryAll,
    detachUser,
    switchDate,
    refreshToday,
    snapshot,
    isVisible,
    localStore: local,
    _internals: {
      records,
      today: () => today,
      viewDate: () => viewDate,
      composing,
      /** 测试用：把队列跑到没有待提交差异为止。 */
      settle: async (rounds = 20) => {
        for (let i = 0; i < rounds; i++) {
          await Promise.allSettled([...writes]);
          for (const timer of timers.values()) clearTimeout(timer);
          timers.clear();
          const dirty = [...records.entries()].filter(([, r]) => r.op || (isDirty(r) && !r.conflict));
          if (!dirty.length) return true;
          for (const [id] of dirty) await pump(id);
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
  cleanBody,
  dayKeyInZone,
  hostKeyOf,
  samePlacement,
  COLORS,
  FORMAT_VERSION,
};
