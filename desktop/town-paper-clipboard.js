// 面板的整张纸。系统剪贴板上只有随机标记，翻日、切号、退出或重新复制后旧标记作废。
const paperClipboard = (() => {
  if (floatId) return null;
  const type = 'application/x-doubear-paper';
  const undo = [];
  let clip = null, busy = false, cutting = false, epoch = 0;
  const scope = () => ({ owner: state.accountName, workDate: state.today });
  const notice = key => announce(() => boardWord(key));
  function editing(event) {
    return event.target.closest?.('.editor, input, textarea, [contenteditable=true], dialog') ||
      document.querySelector('dialog[open], #letterStack:not([hidden])');
  }
  function available(event) {
    return state?.editable && !isHistory() && !gesture && !event.defaultPrevented && !editing(event);
  }
  function source() {
    const row = state?.items.find(item => item.id === selected);
    const sketch = sketchEditors.get(selected);
    if (!row || row.day !== state.today || state.detached.includes(row.id) || isTape(row) || isDrink(row) ||
        torn.has(row.id) || sketch?.hasActiveOverlay() || sketch?.isBusy()) return null;
    return row;
  }
  function release(cancel = true) {
    if (!clip) return;
    nodes.get(clip.id)?.classList.remove('is-cut');
    if (cancel) api.paperCancel(clip.token);
    clip = null;
  }
  function sync(next) {
    if (!next.editable || next.today !== state?.today || next.viewDate !== state?.viewDate ||
        next.templateScope !== state?.templateScope || next.accountName !== state?.accountName) {
      epoch++;
      undo.length = 0;
      release();
    } else if (clip && (next.detached.includes(clip.id) || !next.items.some(row => row.id === clip.id))) release();
  }
  function copy(event) {
    if (busy) return;
    release();
    if (!available(event) || !event.clipboardData) return;
    const item = source();
    if (!item) return;
    const id = item.id;
    if (item.status === 'conflict' || pendingImages.has(id) ||
        formalEditors.get(id)?.instance.flush() === false || sketchEditors.get(id)?.flush() === false) {
      notice('paperWait');
      return;
    }
    const token = crypto.randomUUID();
    const cut = cutting || event.type === 'cut';
    event.clipboardData.setData(type, token);
    event.preventDefault();
    event.stopImmediatePropagation();
    clip = { id, token, cut, width: item.width, height: item.height };
    api.paperCopy({ id, token, cut, ...scope() });
    if (cut) nodes.get(id)?.classList.add('is-cut');
    notice(cut ? 'paperCut' : 'paperCopied');
  }
  function run(job) {
    const started = epoch;
    busy = true;
    stageImages('board', async () => {
      try { await job(() => started === epoch); }
      catch { if (started === epoch) notice('paperFailed'); }
    }, () => { busy = false; });
  }
  function paste(event) {
    const token = event.clipboardData?.getData(type);
    if (!token) { if (!busy) release(); return; }
    if (!available(event) || clip?.token !== token) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (busy) { notice('paperWait'); return; }
    const from = clip;
    const place = paperPastePlacement(pastePointer, from);
    const at = place(0);
    // 连续按粘贴时让副本露出一角，移动指针后重新从指针中心放下。
    const pointer = pastePointer;
    const repeat = from.x === at.x && from.y === at.y && from.pointer?.x === pointer?.x &&
      from.pointer?.y === pointer?.y ? from.repeat + 1 : 0;
    const point = place(repeat);
    const grabY = pointer ? clipBoard.at(pointer.y) : point.y;
    const previous = selected;
    run(async current => {
      if (clipBoard.active() && (!await clipBoard.room(point, from.height, grabY, from.cut ? from.id : null) || !current())) return;
      const result = await api.paperPaste({ token, ...point, ...scope() });
      if (!current()) return;
      if (!result?.ok) { notice(result?.error === 'changed' ? 'paperChanged' : 'paperFailed'); return; }
      if (from.cut) release(false);
      else Object.assign(from, at, { repeat, pointer });
      undo.push(result.id);
      if (undo.length > 30) undo.shift();
      const next = await api.get();
      if (next && current()) render(next);
      if (!current()) return;
      if (selected === previous && !gesture && !document.activeElement?.closest('.editor, input, textarea, dialog')) {
        if (previous !== result.id) sketchEditors.get(previous)?.deactivateBoard();
        select(result.id);
      }
      announce('');
    });
  }
  function keydown(event) {
    if (event.isComposing || !available(event)) return;
    if (event.key === 'Escape' && clip?.cut && !busy) {
      release();
      announce('');
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return;
    const key = event.key.toLowerCase();
    // 非输入区的 Ctrl+X 未必派发 cut。借原生 copy 写同一个标记，不执行浏览器的删除动作。
    if (key === 'x' && source()) {
      event.preventDefault();
      if (busy || event.repeat) return;
      cutting = true;
      try { document.execCommand('copy'); } finally { cutting = false; }
      return;
    }
    if (key !== 'z' || !undo.length || sketchEditors.get(selected)?.hasActiveOverlay()) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (busy || event.repeat) return;
    const id = undo.at(-1);
    run(async current => {
      const result = await api.paperUndo({ id, ...scope() });
      if (!current()) return;
      if (!result?.ok) { undo.length = 0; notice('paperChanged'); return; }
      undo.pop();
      const next = await api.get();
      if (current() && next) render(next);
      if (current() && !result.cut && selected === id) select(null);
    });
  }
  document.addEventListener('copy', copy, true);
  document.addEventListener('cut', copy, true);
  document.addEventListener('paste', paste, true);
  document.addEventListener('keydown', keydown, true);
  // 新一轮手动编辑以后，撤销交还给正文、板内编辑或刚撕掉的纸。
  board.addEventListener('pointerdown', event => {
    if (event.target.closest('.note, .board-sticker')) undo.length = 0;
  }, true);
  return { sync };
})();
