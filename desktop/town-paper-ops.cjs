// 整张纸的剪贴标记与撤销栈只属于今天的面板。正文和图片不经过系统剪贴板。
const { DRINK_COLORS, TAPE_COLORS, CLIP_COLOR } = require('./note-kinds.cjs');

function paperIn(state, id) {
  const paper = state?.items.find(row => row.id === id);
  if (!paper || paper.day !== state.today || state.detached?.includes(id) || paper.status === 'conflict') return;
  if (paper.kind === 'photo' || (paper.kind === 'note' && !DRINK_COLORS.includes(paper.color) &&
      !TAPE_COLORS.includes(paper.color) && paper.color !== CLIP_COLOR)) return paper;
}

// 保存用户可修改的内容，不比较后台上传状态、原图缓存号或服务端修订号。
function fingerprint(paper) {
  if (!paper) return null;
  const { id, kind, x, y, width, height, color, body, formatVersion, placement } = paper;
  return JSON.stringify([id, kind, x, y, width, height, color, body, formatVersion, placement]);
}

function installPaperOps(ipc, store, readBoard, sameDay) {
  let clip = null, session = null, busy = false;
  const undo = [];
  function reset() {
    session = clip = null;
    undo.length = 0;
  }
  function sync(state) {
    if (session && (!sameDay(state, session) || session.scope !== state.templateScope)) reset();
  }
  function current(event, data) {
    const state = readBoard(event);
    if (!state?.templateScope || !sameDay(state, data)) return null;
    sync(state);
    return state;
  }
  ipc.on('town:paper-copy', (event, data) => {
    const state = current(event, data);
    if (!state || busy || typeof data.cut !== 'boolean' || typeof data.token !== 'string' ||
        !/^[a-f0-9-]{36}$/.test(data.token)) return;
    const paper = paperIn(state, data.id);
    if (!paper) return;
    session = { owner: state.accountName, workDate: state.today, scope: state.templateScope };
    clip = { token: data.token, id: paper.id, cut: data.cut, signature: fingerprint(paper) };
  });
  ipc.on('town:paper-cancel', (event, token) => {
    if (clip && clip.token === token && readBoard(event)) clip = null;
  });
  const rejected = { ok: false, error: 'changed' };
  ipc.handle('town:paper-paste', async (event, data) => {
    const state = current(event, data);
    const source = clip;
    if (!state || busy || !source || source.token !== data.token ||
        ![data.x, data.y].every(n => Number.isInteger(n) && n >= 0 && n <= 20000)) return rejected;
    const paper = paperIn(state, source.id);
    if (fingerprint(paper) !== source.signature) return rejected;
    const point = { x: data.x, y: data.y };
    const previous = { x: paper.x, y: paper.y };
    const valid = () => {
      const live = current(event, data);
      return clip === source && fingerprint(paperIn(live, source.id)) === source.signature;
    };
    busy = true;
    try {
      let id = source.id;
      if (source.cut) {
        if (!store.patch(id, point)?.ok) return rejected;
      } else {
        const result = await store.duplicatePaper(source.id, point, valid);
        if (!result?.ok || !result.id || result.id === source.id) return { ok: false, error: 'copy' };
        id = result.id;
      }
      const updated = paperIn(current(event, data), id);
      if (!updated || clip !== source || updated.x !== point.x || updated.y !== point.y) return rejected;
      if (source.cut) clip = null;
      undo.push({ id, cut: source.cut, ...previous, signature: fingerprint(updated) });
      if (undo.length > 30) undo.shift();
      return { ok: true, id, cut: source.cut };
    } finally { busy = false; }
  });
  ipc.handle('town:paper-undo', (event, data) => {
    const state = current(event, data);
    const last = undo.at(-1);
    if (!state || busy || !last || data.id !== last.id) return rejected;
    // 新纸已经编辑、抽出或被别端改动时，不允许旧的撤销记录删除它。
    if (fingerprint(paperIn(state, last.id)) !== last.signature) return rejected;
    const { id, cut, x, y } = last;
    if (cut) {
      if (!store.patch(id, { x, y })?.ok) return rejected;
    } else store.remove(id);
    const after = current(event, data);
    const moved = paperIn(after, id);
    if (!after || (cut ? moved?.x !== x || moved?.y !== y : after.items.some(row => row.id === id))) return rejected;
    undo.pop();
    return { ok: true, id, cut };
  });
  return { sync, reset };
}

module.exports = { installPaperOps };
