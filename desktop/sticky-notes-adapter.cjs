// 正式记录 ↔ 小镇窗口里条目的形状。只管内容与摆放的存取，不管窗口、手势和回收。
// 与正式存储同一套纸色（见 note-kinds.cjs）；独立相纸条目需要一个基础色。
const { COLORS, NOTE_ID, BODY_MAX, DRINK_COLORS, SKETCH_COLOR } = require('./note-kinds.cjs');

function isSketchBody(body) {
  try {
    const data = JSON.parse(body);
    return data?.kind === 'sketch' && data.v === 1 && typeof data.title === 'string' &&
      Array.isArray(data.shapes) && Array.isArray(data.edges) && Array.isArray(data.strokes);
  } catch { return false; }
}

/**
 * 把正式记录映射成窗口里的条目：
 * { id, kind, day, color, x, y, width, height, body, formatVersion, status }
 */
function createStickyNotesAdapter({ notes }) {
  if (!notes) throw new Error('缺少正式便利贴存储');
  let latest = notes.snapshot();
  let lastError = '';
  const listeners = new Set();
  /** 存不下的正文（超长）：记下原因，flush 时报没存住，直到改短。 */
  const rejected = new Map();
  /** assetId -> 已取回的原图 data URL；取不到就不显示，避免假图。 */
  const assetSrc = new Map();
  const assetLoads = new Map();
  let assetOwnerEpoch = 0;
  let assetSyncToken = 0;

  function setLatest(state) {
    if (state.user?.id !== latest.user?.id) {
      assetOwnerEpoch++;
      assetSrc.clear();
      assetLoads.clear();
    }
    // 只留当前画板的原图。翻页、撕掉或彻底删除后，迟到的读取也不得重新挂回来。
    const live = new Set((state.assets || []).map(asset => asset.assetId));
    for (const id of assetSrc.keys()) if (!live.has(id)) assetSrc.delete(id);
    for (const id of assetLoads.keys()) if (!live.has(id)) assetLoads.delete(id);
    latest = state;
  }

  /** 补齐画板上相纸的图源，复用渲染器正在发起的读取。 */
  async function syncAssetSrc() {
    const token = ++assetSyncToken;
    const pending = new Set((latest.assets || []).map((asset) => asset.assetId));
    let changed = false;
    for (const assetId of pending) {
      if (assetSrc.has(assetId)) continue;
      const url = await assetUrl(assetId);
      if (token !== assetSyncToken) return;
      changed ||= Boolean(url);
    }
    if (changed) publish();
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
    // 图片只在画板上，不进便利贴：画板上画归画板（noteId 为空）的相纸。
    // 旧数据里贴内的图，主机启动时已挪到画板上那张贴的旁边。
    // 画板独立图片作为 kind=photo 条目，复用原相纸的移动、缩放与查看。
    const photos = (state.assets || [])
      .filter((asset) => asset.noteId == null && asset.workDate === state.viewDate && !asset.deleted)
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
        src: assetSrc.get(asset.assetId) || '',
        formal: true,
      }));
    return [...notes, ...photos];
  }

  function floating(id) {
    const note = notes.getNote?.(id);
    return note && note.workDate === latest.today ? noteItem(note) : null;
  }

  function publish() {
    const payload = snapshot();
    for (const listener of listeners) {
      try { listener(payload); } catch { /* 呈现层异常不阻断保存 */ }
    }
  }

  notes.subscribe((state) => {
    setLatest(state);
    publish();
    void syncAssetSrc();
  });

  async function start() {
    await notes.start();
    setLatest(notes.snapshot());
    publish();
  }

  function snapshot() {
    return {
      items: itemsOf(latest),
      detached: [],
      error: [...rejected.values()][0]?.error || latest.error || lastError,
      today: latest.today,
      timezone: latest.timezone,
      viewDate: latest.viewDate,
      historyDates: (latest.history || []).map((row) => row.date),
      storage: 'notes',
      needsLogin: latest.needsLogin,
      accountName: latest.user?.name || '',
      editable: latest.editable && latest.viewDate === latest.today,
      accountEditable: !!latest.user && !latest.needsLogin,
      // 知识库：已经寄到的星的编号，小镇在这些星上盖邮戳。
      kbSent: latest.kbSent || [],
    };
  }

  async function add(seed = {}) {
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
      if (sketch && seed.body && !isSketchBody(seed.body)) {
        lastError = '草图纸内容格式不对';
        publish();
        return null;
      }
      body = seed.body;
      formatVersion = sketch ? 1 : 2;
    }
    if (sketch && !body) {
      body = JSON.stringify({ kind: 'sketch', v: 1, title: '草图纸', shapes: [], edges: [], strokes: [] });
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

  /** 正文与摆放分开提交；正文先过「能否保存」检查，超长就不写、留在编辑现场。 */
  function patch(id, patch = {}, fromFloat = false) {
    if (!NOTE_ID.test(String(id))) return { ok: false, error: '便利贴标识无效' };
    // 独立相纸与贴共用 patch 入口：按条目类型分流，避免把图片写进正文。
    const isPhoto = (latest.assets || []).some((asset) => asset.assetId === id);
    if (isPhoto) return placePhoto(id, patch);
    if (fromFloat ? !latest.user || latest.needsLogin : !latest.editable || latest.viewDate !== latest.today) {
      lastError = '历史只读，回到今天再改';
      publish();
      return { ok: false, error: lastError };
    }
    const current = fromFloat ? notes.getNote?.(id) : latest.notes.find((note) => note.noteId === id);
    if (!current || current.workDate !== latest.today) return { ok: false, error: '没有这张便利贴' };
    lastError = '';

    // v2 结构正文：正文、格式原样交给正式存储，不再截断或转义。
    if (Object.hasOwn(patch, 'body')) {
      const body = String(patch.body ?? '');
      if (body.length > BODY_MAX) {
        const error = `正文超过 ${BODY_MAX} 字，请缩短后再保存`;
        rejected.set(id, { error });
        publish();
        return { ok: false, error };
      }
      const corrected = rejected.delete(id);
      // 喝水一排与草图纸均按 v1 存；普通便利贴走 v2 结构正文。
      const format = DRINK_COLORS.includes(current.placement?.color) || current.placement?.color === SKETCH_COLOR ? 1 : 2;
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
    const result = await notes.uploadImage(input);
    if (!result.ok) lastError = result.error;
    else { lastError = ''; publish(); }
    return result;
  }

  async function assetUrl(assetId) {
    if (assetSrc.has(assetId)) return assetSrc.get(assetId);
    if (assetLoads.has(assetId)) return assetLoads.get(assetId);
    const epoch = assetOwnerEpoch;
    const pending = Promise.resolve(notes.readAssetDataUrl?.(assetId)).then(url => {
      if (!url || epoch !== assetOwnerEpoch || assetLoads.get(assetId) !== pending) return '';
      assetSrc.set(assetId, url);
      return url;
    }).catch(() => '').finally(() => {
      if (assetLoads.get(assetId) === pending) assetLoads.delete(assetId);
    });
    assetLoads.set(assetId, pending);
    return pending;
  }

  /** 独立相纸移动/缩放：走正式 resource 摆放接口，与贴同一账号隔离。 */
  function placePhoto(id, patch = {}) {
    if (!latest.editable || latest.viewDate !== latest.today) return { ok: false, error: '历史只读' };
    if (!assetSrc.has(id) && !(latest.assets || []).some((a) => a.assetId === id)) return { ok: false };
    void notes.saveAssetPatch(id, patch);
    return { ok: true };
  }

  function remove(id) {
    if (!NOTE_ID.test(String(id))) return;
    if (latest.assets?.some(asset => asset.assetId === id && asset.noteId == null)) {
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
    floating,
    add,
    patch,
    placePhoto,
    uploadImage,
    assetUrl,
    photoOwner: () => notes.photoOwner(),
    photoWall: (action, data) => notes.photoWall(action, data),
    photoImage: (assetId, full = false) => notes.photoImage(assetId, full),
    remove,
    holdDay: (key, active) => notes.holdDay?.(key, active),
    readReview: (date, run) => notes.readReview(date, run),
    sketchAssist: input => notes.sketchAssist(input),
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
      return notes.editStars?.(id, body, 2) ?? { ok: false };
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
