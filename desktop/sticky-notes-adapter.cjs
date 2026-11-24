// M1 已验窗口的正式数据适配。只替换内容与摆放的存取，不动窗口、手势和回收。
const NOTE_ID = /^[A-Za-z0-9_-]{8,80}$/;
// 与正式存储同一套纸色；独立相纸条目需要一个基础色。
const COLORS = ['#fff0ad', '#f8dce1', '#dfead6', '#e4dff3', '#dcecf4'];
const { BODY_MAX, DRINK_COLORS } = require('./notes-m2.cjs');

function decodeEntities(value) {
  return value
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

/** M1 编辑区的受限 HTML 转正式纯文本；只认它自己产出的换行和文本。 */
function htmlToText(html) {
  if (String(html).toLowerCase() === '<br>') return '';
  return decodeEntities(
    String(html ?? '')
      .replace(/<(div|p)>\s*<br\s*\/?>\s*<\/\1>/gi, '<$1></$1>')
      .replace(/<\/(p|div)>(?=<(p|div)>)/gi, '')
      .replace(/^<(p|div)>|<\/(p|div)>$/gi, '')
      .replace(/<(p|div)>|<\/(p|div)>/gi, '\n')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]*>/g, ''),
  );
}

/** 正式纯文本还原成 M1 编辑区能继续编辑的受限 HTML。 */
function textToHtml(text) {
  return String(text ?? '')
    .replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))
    .replace(/\n/g, '<br>');
}

/** 这一段还没有正式附件容器：出现图片就保留现场并拒绝写入。 */
function hasUnsupportedContent(html) {
  return /<img\b/i.test(String(html ?? ''));
}

/**
 * 把正式记录映射成 M1 窗口已在用的条目形状：
 * { id, kind, day, color, x, y, width, height, html }
 */
function createStickyNotesAdapter({ notes }) {
  if (!notes) throw new Error('缺少正式便利贴存储');
  let latest = notes.snapshot();
  let lastError = '';
  const listeners = new Set();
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
    latest = state;
  }

  /** 补齐当前画板和贴内图源，复用渲染器正在发起的读取。 */
  async function syncAssetSrc() {
    const token = ++assetSyncToken;
    const pending = new Set([
      ...(latest.assets || []).map((asset) => asset.assetId),
      ...(latest.notes || []).flatMap((note) => note.formatVersion === 1 ? [] : noteImages(note.body)),
    ]);
    let changed = false;
    for (const assetId of pending) {
      if (assetSrc.has(assetId)) continue;
      const url = await assetUrl(assetId);
      if (token !== assetSyncToken) return;
      changed ||= Boolean(url);
    }
    if (changed) publish();
  }

  /** 从 v2 正文取出贴内图片引用；v1 没有图片。 */
  function noteImages(body) {
    try {
      const parsed = JSON.parse(body);
      return parsed?.version === 2 && Array.isArray(parsed.images)
        ? parsed.images.map((image) => image.assetId).filter(Boolean)
        : [];
    } catch {
      return [];
    }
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
        html: rejected.get(note.noteId)?.html ?? textToHtml(note.body),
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
        day: asset.workDate,
        color: COLORS[0],
        x: asset.placement.x,
        y: asset.placement.y,
        width: asset.placement.width,
        height: asset.placement.height,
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
    if (seed.kind === 'photo') throw new Error('正式图片将在下一段接入');
    const note = await notes.add({
      x: seed.x,
      y: seed.y,
      width: seed.width,
      height: seed.height,
      color: seed.color,
      body: '',
    });
    if (!note) {
      lastError = notes.snapshot().error || '现在还不能新建便利贴';
      publish();
      return null;
    }
    lastError = '';
    return {
      id: note.noteId,
      kind: 'note',
      day: note.workDate,
      color: note.placement.color,
      x: note.placement.x,
      y: note.placement.y,
      width: note.placement.width,
      height: note.placement.height,
      html: textToHtml(note.body),
      formal: true,
      body: note.body,
      formatVersion: note.formatVersion,
      status: note.status,
    };
  }

  /** 正文与摆放分开提交；正文先过“能否保存”检查，超限或含图片就保留原现场。 */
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

    // v2 结构正文：正文、格式和贴内图片引用原样交给正式存储，不再截断或转义。
    if (Object.hasOwn(patch, 'body')) {
      const body = String(patch.body ?? '');
      if (body.length > BODY_MAX) {
        const error = `正文超过 ${BODY_MAX} 字，请缩短后再保存`;
        rejected.set(id, { html: textToHtml(current.body), error });
        publish();
        return { ok: false, error };
      }
      const corrected = rejected.delete(id);
      // 喝水一排的正文是一行一个时间的纯文本，按 v1 存；别的贴都是 v2 结构正文。
      const format = DRINK_COLORS.includes(current.placement?.color) ? 1 : 2;
      if (body !== current.body || current.formatVersion !== format) notes.edit(id, body, format);
      else if (corrected) publish();
    }
    if (Object.hasOwn(patch, 'html')) {
      const html = String(patch.html ?? '');
      const text = htmlToText(html);
      const error = hasUnsupportedContent(html)
        ? '这张贴包含尚无法保存的图片，请移除图片后再保存'
        : text.length > BODY_MAX ? `正文超过 ${BODY_MAX} 字，请缩短后再保存` : '';
      if (error) {
        rejected.set(id, { html, error });
        publish();
        return { ok: false, error };
      }
      const corrected = rejected.delete(id);
      if (text !== current.body) notes.edit(id, text, 1);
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
      if (!url || epoch !== assetOwnerEpoch) return '';
      assetSrc.set(assetId, url);
      return url;
    }).catch(() => '').finally(() => {
      if (assetLoads.get(assetId) === pending) assetLoads.delete(assetId);
    });
    assetLoads.set(assetId, pending);
    return pending;
  }

  /** 独立相纸移动/缩放：走正式 resource 摆放接口，与贴内图片同一账号隔离。 */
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

  function restore(id) {
    if (!NOTE_ID.test(String(id))) return;
    notes.setDeleted(id, false);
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
    remove,
    holdDay: (key, active) => notes.holdDay?.(key, active),
    restore,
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
      return notes.editStars?.(id, body, 2) ?? { ok: false };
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

module.exports = { createStickyNotesAdapter, htmlToText, textToHtml, hasUnsupportedContent };
