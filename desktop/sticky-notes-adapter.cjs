// 正式记录 ↔ 小镇窗口里条目的形状。只管内容与摆放的存取，不管窗口、手势和回收。
// 与正式存储同一套纸色（见 note-kinds.cjs）；独立相纸条目需要一个基础色。
const { COLORS, NOTE_ID, BODY_MAX, DRINK_COLORS, SKETCH_COLOR, CLIP_COLOR, STAR_KEY } = require('./note-kinds.cjs');
const { validSticker } = require('./pen-sketch.cjs');

const imageFields = new Set(['kind', 'id', 'assetId', 'x', 'y', 'w', 'h', 'seed']);
function isSketchBody(body, belongs = () => false, library = []) {
  try {
    const data = JSON.parse(body);
    if (data?.kind !== 'sketch' || data.v !== 1 || typeof data.title !== 'string' ||
        !Array.isArray(data.shapes) || !Array.isArray(data.edges) || !Array.isArray(data.strokes)) return false;
    if (data.starNote !== undefined && (typeof data.starNote !== 'string' || !STAR_KEY.test(data.starNote))) return false;
    const ids = new Set(), stickerIds = new Set();
    for (const s of data.shapes) {
      // 互拖按贴纸实例编号交接，同一张纸里不能再有别的形状占用该编号。
      if (stickerIds.has(s?.id)) return false;
      if (s?.kind === 'sticker') {
        if (ids.has(s.id) || !validSticker(s, library)) return false;
        stickerIds.add(s.id);
      }
      ids.add(s?.id);
      if (s?.kind === 'image' && !(
        Object.keys(s).every(key => imageFields.has(key)) && typeof s.id === 'string' && s.id.length > 0 && s.id.length <= 80 &&
        [s.x, s.y, s.w, s.h].every(Number.isFinite) && s.w > 0 && s.h > 0 &&
        (s.seed === undefined || Number.isFinite(s.seed)) &&
        typeof s.assetId === 'string' && NOTE_ID.test(s.assetId) && belongs(s.assetId)
      )) return false;
    }
    return true;
  } catch { return false; }
}

const DEFAULT_ASSET_CACHE_BYTES = 24 * 1024 * 1024;
const DEFAULT_ASSET_CONCURRENCY = 4;

/**
 * 把正式记录映射成窗口里的条目：
 * { id, kind, day, color, x, y, width, height, body, formatVersion, status }
 */
function createStickyNotesAdapter({
  notes,
  maxCacheBytes = DEFAULT_ASSET_CACHE_BYTES,
  assetConcurrency = DEFAULT_ASSET_CONCURRENCY,
}) {
  if (!notes) throw new Error('缺少正式便利贴存储');
  const cacheBudget = Number.isFinite(maxCacheBytes) && maxCacheBytes >= 0 ? Math.floor(maxCacheBytes) : DEFAULT_ASSET_CACHE_BYTES;
  const maxParallel = Number.isFinite(assetConcurrency) && assetConcurrency >= 1 ? Math.floor(assetConcurrency) : DEFAULT_ASSET_CONCURRENCY;
  let latest = notes.snapshot();
  let lastError = '';
  const listeners = new Set();
  /** 存不下的正文（超长）：记下原因，flush 时报没存住，直到改短。 */
  const rejected = new Map();
  /** 当前页面展示集合：保证当页图片完整显示、不因历史预算抖动缺失；离页即迁出。 */
  const activePageSrc = new Map();
  // 只标记本次读到的原图。改备注、移动和同步行版本不换号，淘汰后重读才换。
  let nextSrcRev = 0;
  /** 按主机、账号隔离。日期随缓存项一起淘汰，不为翻过的每一天永久保留一份图片编号。 */
  const historyCache = new Map();
  const assetLoads = new Map();
  const readQueue = new Map();
  let inFlightReads = 0;
  let historyBytes = 0;
  const scopeOf = state => (state?.user?.id && !state.needsLogin ? `${state.templateScope || ''}#${state.user.id}` : '');
  const pagePhotos = state => state.needsLogin ? [] : (state.assets || []).filter(asset =>
    asset.noteId == null && asset.workDate === state.viewDate && !asset.deleted && !asset.purged);
  const photoIds = state => new Set(pagePhotos(state).map(asset => asset.assetId));
  let cacheScope = scopeOf(latest);
  let assetOwnerEpoch = 0;
  let livePhotos = photoIds(latest);
  let imageNotice = null;

  function cancelRead(assetId) {
    const job = readQueue.get(assetId);
    readQueue.delete(assetId);
    assetLoads.delete(assetId);
    if (job) job.resolve('');
  }

  function clearAssetCaches() {
    for (const id of assetLoads.keys()) cancelRead(id);
    activePageSrc.clear();
    historyCache.clear();
    historyBytes = 0;
  }

  function evictAsset(assetId) {
    cancelRead(assetId);
    activePageSrc.delete(assetId);
    const entry = historyCache.get(assetId);
    if (entry) {
      historyCache.delete(assetId);
      historyBytes -= entry.bytes;
    }
  }

  function getCachedAsset(assetId) {
    const active = activePageSrc.get(assetId);
    if (active) return active;
    const entry = historyCache.get(assetId);
    if (entry) {
      historyCache.delete(assetId);
      historyCache.set(assetId, entry);
      if (livePhotos.has(assetId)) activePageSrc.set(assetId, entry);
      return entry;
    }
    return null;
  }

  function hasCachedAsset(assetId) {
    return activePageSrc.has(assetId) || historyCache.has(assetId);
  }

  function storeAsset(assetId, url) {
    const bytes = Buffer.byteLength(url, 'utf8');
    const entry = { url, bytes, day: latest.viewDate, rev: ++nextSrcRev };
    if (livePhotos.has(assetId)) activePageSrc.set(assetId, entry);
    const prev = historyCache.get(assetId);
    if (prev) {
      historyCache.delete(assetId);
      historyBytes -= prev.bytes;
    }
    if (bytes > cacheBudget) return;
    while (historyBytes + bytes > cacheBudget && historyCache.size > 0) {
      const victim = historyCache.keys().next().value;
      const removed = historyCache.get(victim);
      historyCache.delete(victim);
      historyBytes -= removed.bytes;
    }
    historyCache.set(assetId, entry);
    historyBytes += bytes;
  }

  // 窗口按快照里的编号取当页已就绪的图。旧请求不触发下载，也不能把历史缓存带回当前页。
  function displayedPhoto(assetId, rev) {
    if (!cacheScope || !livePhotos.has(assetId)) return '';
    const entry = activePageSrc.get(assetId);
    return entry && entry.day === latest.viewDate && entry.rev === rev ? entry.url : '';
  }

  function drainReadQueue() {
    while (inFlightReads < maxParallel && readQueue.size) {
      const [id, job] = readQueue.entries().next().value;
      readQueue.delete(id);
      // 切号、翻页、删图都会注销旧任务。即使图片编号相同，也只允许原任务读图和回填。
      const current = () => assetLoads.get(id) === job.pending && livePhotos.has(id);
      inFlightReads++;
      Promise.resolve()
        .then(() => current() ? notes.readAssetDataUrl(id) : '')
        .then(url => {
          if (!url || !current()) return '';
          storeAsset(id, url);
          // 不等最慢的一张。相邻读完的照片共用一次通知，期间有常规更新就一并带上。
          imageNotice ??= setTimeout(publish, 40);
          return url;
        })
        .catch(() => '')
        .then(result => {
          inFlightReads--;
          job.resolve(current() ? result : '');
          drainReadQueue();
          if (!inFlightReads && imageNotice) publish();
        });
    }
  }

  function setLatest(state) {
    const nextScope = scopeOf(state);
    if (nextScope !== cacheScope || state.user?.id !== latest.user?.id) {
      assetOwnerEpoch++;
      cacheScope = nextScope;
      clearAssetCaches();
      rejected.clear();
      lastError = '';
    }
    const nextLive = photoIds(state);
    // 已删/永久删条目立即逐出；曾经在当前页但现已消失的相纸也立即逐出。
    for (const asset of state.assets || []) {
      if (asset?.deleted || asset?.purged) evictAsset(asset.assetId);
    }
    if (state.viewDate === latest.viewDate) {
      for (const id of livePhotos) if (!nextLive.has(id)) evictAsset(id);
    } else {
      // 回访时移除当日消失的照片；新页出现同编号时也不能借用其他日期的图。
      for (const [id, entry] of historyCache) {
        if ((entry.day === state.viewDate) !== nextLive.has(id)) evictAsset(id);
      }
      activePageSrc.clear();
      for (const id of assetLoads.keys()) cancelRead(id);
    }
    livePhotos = nextLive;
    latest = state;
  }

  function noteItem(note) {
    return {
        id: note.noteId,
        kind: 'note',
        day: note.workDate,
        color: note.placement.color,
        x: note.placement.x,
        y: note.placement.y,
        width: note.placement.width,
        height: note.placement.height,
        formal: true,
        body: note.body,
        formatVersion: note.formatVersion,
        revision: note.contentRev,
        source: note.source,
        // 每贴保存状态：本机暂存失败时必须明确可见，不能伪装成已保存。
        status: note.status,
    };
  }

  function itemsOf(state) {
    const notes = state.notes.filter(note => note.workDate === state.viewDate).map(noteItem);
    // 仅画板独立图片作为相纸。草图插图由所属纸按需读取。
    const photos = pagePhotos(state)
      .map((asset) => ({
        id: asset.assetId,
        kind: 'photo',
        assetId: asset.assetId,
        name: asset.name || '',
        day: asset.workDate,
        color: COLORS[0],
        x: asset.placement.x,
        y: asset.placement.y,
        width: asset.placement.width,
        height: asset.placement.height,
        rowVersion: asset.rowVersion,
        dirty: asset.status !== 'saved',
        placement: asset.placement,
        srcRev: getCachedAsset(asset.assetId)?.rev || 0,
        formal: true,
      }));
    return [...notes, ...photos];
  }

  function floating(id) {
    const note = notes.getNote?.(id);
    return note && note.placement.color !== CLIP_COLOR && note.workDate === latest.today ? noteItem(note) : null;
  }

  function publish() {
    clearTimeout(imageNotice);
    imageNotice = null;
    const payload = snapshot();
    for (const listener of listeners) {
      try { listener(payload); } catch { /* 呈现层异常不阻断保存 */ }
    }
  }

  notes.subscribe((state) => {
    setLatest(state);
    publish();
    for (const id of livePhotos) if (!hasCachedAsset(id) && !assetLoads.has(id)) void assetUrl(id);
  });

  async function start() {
    await notes.start();
    setLatest(notes.snapshot());
    publish();
  }

  function snapshot() {
    return {
      items: itemsOf(latest),
      stickers: latest.stickers || [],
      stickerLibrary: latest.stickerLibrary || [],
      sketchPhotoKey: latest.sketchPhotoKey || '',
      detached: [],
      error: [...rejected.values()][0]?.error || latest.error || lastError,
      today: latest.today,
      timezone: latest.timezone,
      viewDate: latest.viewDate,
      historyDates: (latest.history || []).map((row) => row.date),
      storage: 'notes',
      needsLogin: latest.needsLogin,
      accountName: latest.user?.name || '',
      paperExtras: latest.paperExtras,
      stickerSheets: latest.stickerSheets === true,
      paperClips: latest.paperClips === true,
      firstPagePending: latest.firstPagePending === true,
      templateScope: latest.templateScope || '',
      editable: latest.editable && latest.viewDate === latest.today,
      accountEditable: !!latest.user && !latest.needsLogin,
      // 知识库：已经寄到的星的编号，小镇在这些星上盖邮戳。
      kbSent: latest.kbSent || [],
    };
  }

  async function add(seed = {}) {
    if (seed.color === CLIP_COLOR) return null;
    // 图片不走这里：放到画板上的图走 uploadImage。
    if (seed.kind === 'photo') throw new Error('图片走 uploadImage，不建便利贴');
    const toToday = seed.toToday === true;
    const sketch = seed.color === SKETCH_COLOR;
    let body = '';
    let formatVersion;
    if ((toToday || sketch) && typeof seed.body === 'string') {
      if (seed.body.length > BODY_MAX) {
        lastError = `正文超过 ${BODY_MAX} 字，请缩短后再保存`;
        publish();
        return null;
      }
      if (sketch && seed.body && !isSketchBody(seed.body, undefined, latest.stickerLibrary)) {
        lastError = '涂鸦板内容格式不对';
        publish();
        return null;
      }
      body = seed.body;
      formatVersion = sketch ? 1 : 2;
    }
    if (sketch && !body) {
      body = JSON.stringify({ kind: 'sketch', v: 1, title: '涂鸦板', shapes: [], edges: [], strokes: [] });
      formatVersion = 1;
    }
    const note = await notes.add({
      x: seed.x,
      y: seed.y,
      width: seed.width,
      height: seed.height,
      color: seed.color,
      body,
      formatVersion,
      toToday,
    });
    if (!note) {
      lastError = notes.snapshot().error || '现在还不能新建便利贴';
      publish();
      return null;
    }
    lastError = '';
    if (toToday) {
      setLatest(notes.snapshot());
      publish();
    }
    return {
      id: note.noteId,
      kind: 'note',
      day: note.workDate,
      color: note.placement.color,
      x: note.placement.x,
      y: note.placement.y,
      width: note.placement.width,
      height: note.placement.height,
      formal: true,
      body: note.body,
      formatVersion: note.formatVersion,
      status: note.status,
    };
  }

  async function duplicatePaper(id, point, valid) {
    const epoch = assetOwnerEpoch;
    const current = () => epoch === assetOwnerEpoch && latest.editable && latest.viewDate === latest.today &&
      !rejected.has(id) && valid();
    const source = latest.notes.find(note => note.noteId === id);
    if ((!source && !livePhotos.has(id)) || !current()) return { ok: false, error: '原件或当前页已变化，请重新复制' };
    if (source?.placement.color === SKETCH_COLOR &&
        !isSketchBody(source.body, assetId => notes.hasSketchImage(id, assetId), latest.stickerLibrary)) {
      return { ok: false, error: '涂鸦板内容或图片归属不对' };
    }
    // 换电脑后看过的独立相纸可能只在当前页内存里。复用这份完整原图，离线也可以粘贴。
    return notes.duplicatePaper(id, point, current, source ? undefined : getCachedAsset(id)?.url);
  }

  /** 正文与摆放分开提交；正文先过「能否保存」检查，超长就不写、留在编辑现场。 */
  function patch(id, patch = {}, fromFloat = false) {
    if (!NOTE_ID.test(String(id))) return { ok: false, error: '便利贴标识无效' };
    // 独立相纸与贴共用 patch 入口：按条目类型分流，避免把图片写进正文。
    if (livePhotos.has(id)) return placePhoto(id, patch);
    if (fromFloat ? !latest.user || latest.needsLogin : !latest.editable || latest.viewDate !== latest.today) {
      lastError = '历史只读，回到今天再改';
      publish();
      return { ok: false, error: lastError };
    }
    const current = fromFloat ? notes.getNote?.(id) : latest.notes.find((note) => note.noteId === id);
    if (!current || current.placement.color === CLIP_COLOR || patch.color === CLIP_COLOR || current.workDate !== latest.today)
      return { ok: false, error: '没有这张便利贴' };
    lastError = '';

    // v2 结构正文：正文、格式原样交给正式存储，不再截断或转义。
    if (Object.hasOwn(patch, 'body')) {
      const body = String(patch.body ?? '');
      const sketch = current.placement?.color === SKETCH_COLOR;
      if (body.length > BODY_MAX || (sketch && !isSketchBody(body, assetId => notes.hasSketchImage(id, assetId), latest.stickerLibrary))) {
        const error = body.length > BODY_MAX ? `正文超过 ${BODY_MAX} 字，请缩短后再保存` : '涂鸦板内容或图片归属不对';
        rejected.set(id, { error });
        publish();
        return { ok: false, error };
      }
      const corrected = rejected.delete(id);
      // 喝水一排与涂鸦板均按 v1 存；普通便利贴走 v2 结构正文。
      const format = DRINK_COLORS.includes(current.placement?.color) || sketch ? 1 : 2;
      if (body !== current.body || current.formatVersion !== format) notes.edit(id, body, format);
      else if (corrected) publish();
    }
    const placement = {};
    for (const key of ['x', 'y', 'width', 'height', 'color']) {
      if (Object.hasOwn(patch, key)) placement[key] = patch[key];
    }
    if (Object.keys(placement).length) notes.place(id, placement);
    return { ok: true };
  }

  /** 图片先落本机；返回回执后界面即可显示本机原图，上传在后台继续。 */
  async function uploadImage(input) {
    const epoch = assetOwnerEpoch;
    const result = await notes.uploadImage(input);
    if (epoch !== assetOwnerEpoch) return { ok: false, error: '登录账号已变化' };
    if (!result.ok) lastError = result.error;
    else { lastError = ''; publish(); }
    return result;
  }

  async function moveSketchImage(input) {
    if (rejected.size) return { ok: false, error: '还有未保存的内容，请先保存再移动图片' };
    if (!input || typeof input.body !== 'string' || input.body.length > BODY_MAX ||
        !isSketchBody(input.body, id => id === input.assetId ? input.toBoard === false : notes.hasSketchImage(input.noteId, id), latest.stickerLibrary)) {
      return { ok: false, error: '涂鸦板内容或图片归属不对' };
    }
    const res = await notes.moveSketchImage(input);
    if (res?.ok && input.toBoard === false && input.assetId) evictAsset(input.assetId);
    return res;
  }

  async function sticker(input) {
    if (input?.action === 'move') {
      if (rejected.size) return { ok: false, error: '还有未保存的内容，请先保存再移动贴纸' };
      if (typeof input.body !== 'string' || input.body.length > BODY_MAX ||
          !isSketchBody(input.body, id => notes.hasSketchImage(input.noteId, id), latest.stickerLibrary)) {
        return { ok: false, error: '涂鸦板内容或图片归属不对' };
      }
    }
    return notes.sticker(input);
  }

  async function assetUrl(assetId) {
    if (!livePhotos.has(assetId)) return '';
    const hit = getCachedAsset(assetId);
    if (hit) return hit.url;
    if (assetLoads.has(assetId)) return assetLoads.get(assetId);
    let resolveJob;
    const pending = new Promise(resolve => { resolveJob = resolve; }).finally(() => {
      if (assetLoads.get(assetId) === pending) assetLoads.delete(assetId);
    });
    assetLoads.set(assetId, pending);
    readQueue.set(assetId, { pending, resolve: resolveJob });
    drainReadQueue();
    return pending;
  }

  /** 独立相纸移动/缩放：走正式 resource 摆放接口，与贴同一账号隔离。 */
  function placePhoto(id, patch = {}) {
    if (!latest.editable || latest.viewDate !== latest.today) return { ok: false, error: '历史只读' };
    if (!livePhotos.has(id)) return { ok: false };
    void notes.saveAssetPatch(id, patch);
    return { ok: true };
  }

  function remove(id) {
    if (!NOTE_ID.test(String(id))) return;
    if (livePhotos.has(id)) {
      evictAsset(id);
      void notes.saveAssetPatch(id, { deleted: true });
      return;
    }
    rejected.delete(id);
    notes.setDeleted(id, true);
  }

  async function flush() {
    const result = await notes.flush();
    if (!rejected.size) return result;
    return { ...result, ok: false, unsaved: [...new Set([...result.unsaved, ...rejected.keys()])] };
  }

  async function view(date) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) return;
    if (rejected.size) { publish(); return; }
    await notes.switchDate(date);
    setLatest(notes.snapshot());
    publish();
  }

  return {
    start,
    snapshot,
    openFirstPage: input => notes.openFirstPage(input),
    clip: input => notes.clip(input),
    floating,
    add,
    duplicatePaper,
    patch,
    placePhoto,
    uploadImage,
    moveSketchImage,
    sticker,
    assetUrl,
    displayedPhoto,
    sketchImageUrl: (noteId, assetId) => notes.sketchImageUrl(noteId, assetId),
    photoOwner: () => notes.photoOwner(),
    photoWall: async (action, data) => {
      const res = await notes.photoWall(action, data);
      if (action === 'purge' && res?.status === 200) {
        if (data?.assetId) evictAsset(data.assetId);
        if (Array.isArray(data?.assetIds)) for (const id of data.assetIds) evictAsset(id);
      }
      return res;
    },
    photoImage: (assetId, full = false) => notes.photoImage(assetId, full),
    cacheStats: () => ({ entries: historyCache.size, bytes: historyBytes, maxBytes: cacheBudget, activeEntries: activePageSrc.size }),
    remove,
    holdDay: (key, active) => notes.holdDay?.(key, active),
    setBeforeDayRollover: fn => notes.setBeforeDayRollover?.(async (info) => {
      if (typeof fn !== 'function') return { ok: true };
      const raw = notes.snapshot();
      if (!raw.user || raw.user.id !== info.owner || raw.today !== info.fromDate) return { ok: false };
      return fn({ ...info, accountName: raw.user.name });
    }),
    readReview: (date, run) => notes.readReview(date, run),
    letters: () => notes.letters?.() ?? null,
    dayMeta: (date, patch) => notes.dayMeta(date, patch),
    monthSummary: month => notes.monthSummary(month),
    drinkYear: year => notes.drinkYear?.(year) ?? null,
    hiddenDrinks: next => notes.hiddenDrinks?.(next) ?? [],
    kbMemo: (date, text) => notes.kbMemo?.(date, text) ?? { ok: false },
    // 知识库窗口：翻看、改、撕、标签、汇总、「现在就理」都走这一条，路径由存储层再查一遍。
    kb: (method, urlPath, body) => notes.kb?.(method, urlPath, body) ?? { status: 0, data: {} },
    // 过去的日子补星：只认「除了星什么都没变」的正文，存储层再查一遍。
    stars: (id, body) => {
      if (!NOTE_ID.test(String(id)) || typeof body !== 'string' || !latest.user || latest.needsLogin) return { ok: false };
      const note = latest.notes.find(row => row.noteId === id);
      if (!note) return { ok: false };
      return notes.editStars?.(id, body, note.placement.color === SKETCH_COLOR ? 1 : 2) ?? { ok: false };
    },
    // 过去的日子挪位置：只认 x、y，存储层再查一遍是不是过去的日子。
    moveHistory: (id, place, kind) => {
      if (!NOTE_ID.test(String(id)) || !latest.user || latest.needsLogin || latest.viewDate === latest.today) return { ok: false };
      if (kind === 'photo') return notes.saveAssetPatch(id, place);
      return notes.placeHistory?.(id, place) ?? { ok: false };
    },
    keyYear: year => notes.keyYear?.(year) ?? null,
    async reuseHistory(id) {
      if (rejected.size) return { error: '还有未保存的内容，请先重试保存' };
      const result = await notes.reuseHistory(id);
      setLatest(notes.snapshot());
      publish();
      return result.note ? { ...result, note: noteItem(result.note) } : result;
    },
    flush,
    view,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
}

module.exports = { createStickyNotesAdapter };
