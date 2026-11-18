// 每张贴的格式化编辑：复用旧 write.js 的解析、序列化与按键规则。
// 撤销/重做按贴独立；正文、格式、贴内图片一起记一步。
import { createWrite } from './note-editor/write.js';
import { parseBody, serializeBody } from './note-body.js';

/**
 * @param {object} opts
 * @param {HTMLElement} opts.draft 该贴的可编辑区
 * @param {HTMLElement} opts.menu  行级右键菜单
 * @param {() => boolean} opts.editable
 * @param {(body: string) => void} opts.save 有变化时提交完整 v2 正文
 */
export function createNoteEditor({ draft, menu, initialBody, initialVersion, editable, save, onStatus, relayoutGaps }) {
  let images = [];
  let applying = false;
  let composing = false;
  const undo = [];
  const redo = [];
  let currentBody;
  let currentVersion;
  let awaitingEcho = false;
  let lastEditAt = -Infinity;
  const listeners = new AbortController();

  const app = {
    els: { draft, menu },
    state: {
      phase: () => (editable() ? 'working' : 'done'),
      schedule: () => commit(),
      // 记一个撤销的断点：先把眼前的改动记成一步，下一次改动单独成一步（行首写法、收起要点用）。
      boundary: () => { commit(); lastEditAt = -Infinity; },
    },
    photos: { relayoutGaps },
    setStatus: (text) => onStatus?.(text),
  };
  const write = createWrite(app, listeners.signal);

  /** 从当前 DOM 生成 v2 正文；图片引用保持原样。 */
  function capture(imageRefs = images) {
    const text = write.serialize();
    return serializeBody(text.text, text.marks, imageRefs);
  }

  function commit() {
    if (applying || composing || !editable()) return;
    const next = capture();
    if (next === currentBody) return;
    const now = performance.now();
    if (now - lastEditAt >= 260) {
      const previous = parseBody(currentBody, currentVersion);
      undo.push(serializeBody(previous.text, previous.marks, previous.images));
      if (undo.length > 100) undo.shift();
    }
    lastEditAt = now;
    redo.length = 0;
    currentBody = next;
    currentVersion = 2;
    send(next);
  }

  function apply(body, formatVersion = 2) {
    const doc = parseBody(body, formatVersion);
    applying = true;
    try {
      write.renderDraft(doc.text, doc.marks);
      images = doc.images;
      currentBody = body;
      currentVersion = doc.version;
      relayoutGaps();
    } finally {
      applying = false;
    }
  }

  function send(body) {
    awaitingEcho = true;
    save(body);
  }

  function undoOnce() {
    if (!editable() || composing || !undo.length) return false;
    redo.push(currentBody);
    const prev = undo.pop();
    apply(prev);
    lastEditAt = -Infinity;
    send(prev);
    return true;
  }

  function redoOnce() {
    if (!editable() || composing || !redo.length) return false;
    undo.push(currentBody);
    const next = redo.pop();
    apply(next);
    lastEditAt = -Infinity;
    send(next);
    return true;
  }

  draft.addEventListener('compositionstart', () => { composing = true; });
  draft.addEventListener('compositionend', () => { composing = false; commit(); });
  draft.addEventListener('blur', () => { lastEditAt = -Infinity; });
  apply(initialBody, initialVersion ?? 1);

  return {
    /** 外部状态变化时同步；正在输入且是自己刚提交的正文时不重建 DOM。 */
    sync(body, formatVersion = 1) {
      if (body === currentBody && formatVersion === currentVersion) { awaitingEcho = false; return; }
      if (composing || awaitingEcho || draft.contains(document.activeElement)) return;
      apply(body, formatVersion);
    },
    flush() {
      return !composing;
    },
    undo: undoOnce,
    redo: redoOnce,
    serialize: () => ({ body: capture(), text: write.serialize() }),
    setImages(next) {
      if (!editable() || composing || next.length > 100 || capture(next).length > 200_000) return false;
      lastEditAt = -Infinity;
      images = next;
      commit();
      return true;
    },
    dispose() { write.hideMenu(); listeners.abort(); },
    get images() { return images; },
    get body() { return currentBody; },
    hideMenu: () => write.hideMenu(),
    /** 勾选项的要点：有几行能收、几行收着。 */
    folds: () => write.foldInfo(),
    /** 整张一起收起（true）或摊开（false）；看过去的一天只改眼前的样子，不记。 */
    setAllFolds: (fold) => write.setAllFolds(fold),
    get canEdit() { return editable(); },
    get canUndo() { return undo.length > 0; },
    get canRedo() { return redo.length > 0; },
  };
}
