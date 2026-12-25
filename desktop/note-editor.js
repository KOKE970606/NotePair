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
 * @param {() => boolean} [opts.canStar] 字不能改的时候（过去的日子）还能不能打星
 * @param {(body: string) => void} [opts.saveStars] 只改了星的正文（过去的日子用这一条路记）
 */
export function createNoteEditor({ draft, menu, initialBody, initialVersion, editable, save, onStatus, relayoutGaps, canStar, allowStar, saveStars }) {
  let images = [];
  let applying = false;
  let wasEditable = editable();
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
      // 过去的日子：字不能改，只能打星 / 取消星。
      starOnly: () => !editable() && !!canStar?.(),
      allowStar: () => (allowStar ? !!allowStar() : true),
      starsChanged: () => commitStars(),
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

  /** 屏幕上哪几行打了星：{ 行号: 星的编号 }（行号和正文的行一一对应，末尾留的空白行不算）。 */
  function starLines() {
    const out = {};
    [...draft.querySelectorAll('p[data-line]:not([data-line="tail"])')].forEach((p, i) => {
      const star = p.querySelector(':scope > .marker--star');
      if (star) out[Number(p.dataset.line) || i] = star.dataset.key || (star.dataset.key = Math.random().toString(36).slice(2, 10).padEnd(6, '0'));
    });
    return out;
  }

  /** 过去的日子：只把星换进原来的正文，字、格式、图片一个都不动；不进撤销。 */
  function commitStars() {
    if (editable() || !canStar?.() || composing) return;
    const doc = parseBody(currentBody, currentVersion);
    const marks = { ...doc.marks };
    delete marks.star;
    delete marks.starNote;
    const star = starLines();
    if (Object.keys(star).length) marks.star = star;
    if (write.noteStarred()) marks.starNote = write.noteStarred();
    const next = serializeBody(doc.text, marks, doc.images);
    if (next === currentBody) return;
    currentBody = next;
    currentVersion = 2;
    awaitingEcho = true;
    saveStars?.(next);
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

  function restoreEdit(body) {
    const field = document.activeElement;
    const index = [...draft.querySelectorAll('textarea')].indexOf(field);
    apply(body);
    if (index >= 0) (draft.querySelectorAll('textarea')[index] || draft).focus({ preventScroll: true });
  }

  function undoOnce() {
    if (!editable() || composing || !undo.length) return false;
    redo.push(currentBody);
    const prev = undo.pop();
    restoreEdit(prev);
    lastEditAt = -Infinity;
    send(prev);
    return true;
  }

  function redoOnce() {
    if (!editable() || composing || !redo.length) return false;
    undo.push(currentBody);
    const next = redo.pop();
    restoreEdit(next);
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
      if (wasEditable !== editable()) {
        wasEditable = editable();
        for (const field of draft.querySelectorAll('[data-block] textarea')) field.readOnly = !wasEditable;
      }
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
    /** 整张复制出去的字（勾选框、要点、序号带上）。 */
    copyText: () => write.copyText(),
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
    /** 整张打了星没有。 */
    get starNote() { return !!write.noteStarred(); },
    /** 整张打星 / 取消星：今天照常记一步（能撤销）；过去的日子只记星。 */
    setStarNote(on) {
      if (composing || !!write.noteStarred() === !!on) return false;
      if (editable()) {
        write.setNoteStar(on);
        lastEditAt = -Infinity;
        commit();
        lastEditAt = -Infinity;
        return true;
      }
      if (!canStar?.()) return false;
      write.setNoteStar(on);
      commitStars();
      return true;
    },
    /** 自动带到今天：仅可编辑状态（今天或浮窗）可切换。 */
    get autoCarry() { return !!write.noteAutoCarry(); },
    setAutoCarry(on) {
      if (!editable() || composing || !!write.noteAutoCarry() === !!on) return false;
      write.setNoteAutoCarry(on);
      lastEditAt = -Infinity;
      commit();
      lastEditAt = -Infinity;
      return true;
    },
    /** 不加入每日整理：仅可编辑状态（今天或浮窗）可切换，与进入知识库不互斥。 */
    get skipReview() { return !!write.noteSkipReview(); },
    setSkipReview(on) {
      if (!editable() || composing || !!write.noteSkipReview() === !!on) return false;
      write.setNoteSkipReview(on);
      lastEditAt = -Infinity;
      commit();
      lastEditAt = -Infinity;
      return true;
    },
    // 只保存签面文字。点签时始终从当前正文取字，取下时不留空字段。
    get copySign() { return write.noteCopySign(); },
    setCopySign(name) {
      if (!editable() || composing || typeof name !== 'string' || name.length > 20 ||
          name !== name.trim() || /[\u0000-\u001f\u007f-\u009f\u2028\u2029\ud800-\udfff]/u.test(name)) return false;
      const before = write.noteCopySign();
      if (name === before) return false;
      write.setNoteCopySign(name);
      if (name && capture().length > 200_000) {
        write.setNoteCopySign(before);
        return false;
      }
      lastEditAt = -Infinity;
      commit();
      lastEditAt = -Infinity;
      return true;
    },
    /** 勾选项的要点：有几行能收、几行收着。 */
    folds: () => write.foldInfo(),
    /** 整张一起收起（true）或摊开（false）；看过去的一天只改眼前的样子，不记。 */
    setAllFolds: (fold) => write.setAllFolds(fold),
    get canEdit() { return editable(); },
    get canUndo() { return undo.length > 0; },
    get canRedo() { return redo.length > 0; },
  };
}
