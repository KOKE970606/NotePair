// 画板和文档上的事件接线、主进程推来的状态、相纸设置，以及桌面贴的点击穿透。
// 胶带只有一行：回车就是写完了。
document.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || event.isComposing) return;
  const tape = event.target.closest?.('.note.is-tape');
  if (!tape) return;
  event.preventDefault(); event.stopPropagation();
  document.activeElement?.blur(); select(null);
}, true);

if (!floatId) document.getElementById('openHandbook')?.addEventListener('click', () => api.openHandbook());
if (!floatId) {
  const sizeButton = document.getElementById('boardSize');
  const bar = document.getElementById('bar');
  sizeButton.onclick = () => api.toggleMaximize();
  // Windows 的原生拖动区自行处理双击。仅在页面实际收到顶栏空白双击时接手。
  bar.addEventListener('dblclick', event => {
    if (event.target === bar && event.button === 0) api.toggleMaximize();
  });
  api.onMaximized?.(maximized => {
    document.body.classList.toggle('is-maximized', maximized);
    // 小屏上最大化前后外框可能一样大，仍需重算留给拉角的滑动范围。
    fitBoardHeight();
    const key = maximized ? 'restoreWindow' : 'maximize';
    sizeButton.dataset.msg = 'board.' + key + ':title board.' + key + ':aria-label';
    labelControl(sizeButton, boardWord(key));
  });
  for (const edge of ['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se']) {
    const handle = document.createElement('div');
    handle.className = 'board-window-edge';
    handle.dataset.edge = edge;
    if (edge === 'se') {
      handle.classList.add('ink-button');
      handle.innerHTML = icon('resize');
    }
    handle.onpointerdown = e => {
      if (e.button !== 0 || !e.isPrimary) return;
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      api.resizeBoard('start', edge);
    };
    handle.onpointermove = e => {
      if (handle.hasPointerCapture(e.pointerId)) api.resizeBoard('move');
    };
    handle.onlostpointercapture = () => api.resizeBoard('end');
    document.body.append(handle);
  }
}
// 只让模板册临时借用桌面贴的窗口。监听 open 属性，覆盖 Esc、应用、切号和跨日关闭。
if (floatId) {
  const book = document.getElementById('sketchAssist');
  new MutationObserver(() => api.templateView(floatId, book.open))
    .observe(book, { attributes: true, attributeFilter: ['open'] });
}
board.addEventListener('pointerdown', () => select(null));
board.addEventListener('dblclick', event => {
  if (!town || event.target !== board || !state?.editable) return;
  const rect = board.getBoundingClientRect();
  void addNote({ x: Math.max(0, event.clientX - rect.left), y: Math.max(0, event.clientY - rect.top) });
});
board.addEventListener('dragover', event => { if (!isHistory()) event.preventDefault(); });
board.addEventListener('drop', event => {
  event.preventDefault(); if (isHistory() || floatId) return;
  const rect = board.getBoundingClientRect();
  const files = [...event.dataTransfer.files];
  const point = { x: Math.max(0, event.clientX - rect.x), y: Math.max(8, event.clientY - rect.y) };
  stageImages('board', () => addIndependentPhoto(files, point));
});
document.addEventListener('copy', event => {
  if (event.defaultPrevented || isHistory() || event.target.closest('.editor, input, textarea, dialog, [contenteditable=true]')) return;
  sketchEditors.get(floatId || selected)?.copyPart(event);
});
// paste 本身没有坐标。滚动后鼠标即使没动，下面的纸也可能换了，要到按下粘贴时再命中。
let pastePointer = null;
function rememberPointer(event) { pastePointer = { x: event.clientX, y: event.clientY }; }
document.addEventListener('pointerenter', rememberPointer);
document.addEventListener('pointermove', rememberPointer, true);
document.addEventListener('pointerdown', rememberPointer, true);
document.addEventListener('pointerleave', () => { pastePointer = null; });
document.addEventListener('paste', event => {
  if (event.defaultPrevented || isHistory() || event.target.closest('input, textarea, dialog')) return;
  const token = isSketchImagePaste(event);
  const files = [...(event.clipboardData?.files || [])].filter(file => file.type.startsWith('image/'));
  if (!token && !files.length) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  const point = pastePointer;
  const hit = point && document.elementFromPoint(point.x, point.y);
  const paper = hit?.closest('.note.is-sketch:not(.is-detached)');
  const target = floatId || (point ? paper?.dataset.id : selected);
  const sketch = sketchEditors.get(target);
  if (sketch) {
    if (!token) sketch.pasteImages(files, point?.x, point?.y);
    else if (!sketch.pastePart(event, point?.x, point?.y)) announce(sketchWord('waitSaveBeforeAdd'));
    return;
  }
  if (floatId) { announce(() => photoWord('boardOnly')); return; }
  if (!state?.editable) return;
  // 像点到板外一样立即退出旧板。读图期间若用户转去编辑其他纸，回执不再改变键盘目标。
  sketchEditors.get(selected)?.deactivateBoard();
  stageImages('board', () => addIndependentPhoto(files, point, { paste: true, token }));
}, true);
document.addEventListener('paste', event => {
  if (event.defaultPrevented || isHistory() || event.target.closest('.editor, input, textarea, dialog')) return;
  sketchEditors.get(floatId || selected)?.pastePart(event);
});
document.addEventListener('keydown', event => {
  // 浮窗只放这一张纸。撕开后先拼回整张，不能把 Ctrl+Z 送给纸下的涂鸦板撤销笔迹。
  if (floatId && torn.has(floatId) && (event.ctrlKey || event.metaKey) && !event.shiftKey
      && event.key.toLowerCase() === 'z') {
    event.preventDefault(); mendTorn(floatId); return;
  }
  const activeSketchId = floatId || selected;
  if (activeSketchId && typeof sketchEditors !== 'undefined' && sketchEditors.get(activeSketchId)?.handleKey(event)) return;
  // 不在输入时，Ctrl+Z 把最近撕掉的那张拼回来。
  if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === 'z' && torn.size
      && !event.target.closest?.('.editor, input, textarea, dialog')) {
    event.preventDefault(); mendTorn([...torn.keys()].at(-1)); return;
  }
  if (event.key === 'Escape') {
    if (document.getElementById('originalPhoto')?.open) { event.preventDefault(); closeOriginal(); return; }
    if (!document.getElementById('photoSettings')?.hidden) { event.preventDefault(); closePhotoSettings(); return; }
    endGesture(); select(null); document.activeElement?.blur();
  }
  // 整贴删除仅在框内按钮发生；Delete/Backspace 始终留给正文编辑。
});
api.onSketchPhoto?.(({ id, assetId, token, url, x, y, owner, workDate }) => {
  if (floatId !== id || owner !== state?.accountName || workDate !== state.today) return;
  sketchEditors.get(id)?.acceptPhoto({ assetId, token, url }, { x, y });
});
function receiveTownState(next) {
  if (townOpening?.session === null) return;
  if (!next) { townOpening?.failed(); return; }
  render(next);
  townOpening?.painted(next);
  window.firstMeeting?.receive(next);
}
api.onState(receiveTownState);
api.onFocus(id => focusEditor(id));
api.onNotice(nativeNotice);
// 桌面贴正落回画板原位：先藏着画板上这张，纸落稳了再露出来。
api.onLanding?.((id, active) => nodes.get(id)?.classList.toggle('is-landing', active === true));
// 知识库或照片墙钻回小镇，相应图标（或小抽屉）接住，弹一下。
api.onKbHome?.(kind => { if (!floatId) catchKb(kind); });
// 知识库里点「原文」：小镇翻到那一天、选中原件；整理卡里「想记住」寄来的那条，翻开那天的整理卡。
api.onKbOriginal?.(async target => {
  if (floatId || !target?.date) return;
  await openOriginal({ date: target.date, noteId: target.noteId || undefined });
  if (!target.noteId && state?.viewDate === target.date) void openDailyReview();
});
api.onFlushRequest((token, editingId, forUpgrade) => {
  // 只在静默更新时等待弹层与编辑结束，不能替用户提交还敞开的涂鸦板文字框。
  if (forUpgrade && (gesture || clipBoard.busy() || document.querySelector('dialog[open], [role="dialog"]:not([hidden])')
      || (document.hasFocus() && (document.activeElement?.isContentEditable || document.activeElement?.matches('textarea, input')))
      || (typeof sketchEditors !== 'undefined' && [...sketchEditors.values()].some(entry => entry.isBusy())))) {
    api.flushReady(token, false);
    return;
  }
  // 外部改贴只问这一张是否空闲，不触发收起窗口时的收尾动作。
  if (editingId) {
    const sketchEntry = typeof sketchEditors !== 'undefined' ? sketchEditors.get(editingId) : null;
    if (sketchEntry) {
      const busy = gesture || sketchEntry.isBusy() || !sketchEntry.flush();
      api.flushReady(token, !busy);
      return;
    }
    const entry = formalEditors.get(editingId);
    const busy = gesture || (entry && (entry.editor.contains(document.activeElement) || !entry.instance.flush()));
    api.flushReady(token, !busy);
    return;
  }
  commitAllTorn();
  const ready = !pendingImages.size && ![...composingPhotoInputs].some(input => input.isConnected)
    && [...formalEditors.values()].every(({ instance }) => instance.flush())
    && (typeof sketchEditors === 'undefined' || [...sketchEditors.values()].every(entry => entry.flush()));
  if (!ready || !clipBoard.busy()) api.flushReady(token, ready);
  else void clipBoard.flush().then(ok => api.flushReady(token, ok), () => api.flushReady(token, false));
});
{
  const photoPop = document.getElementById('photoSettings');
  photoPop.querySelector('.pop-close').addEventListener('click', () => closePhotoSettings());
  photoPop.addEventListener('click', event => {
    if (!photoSettingsId || !state?.editable) return;
    const dot = event.target.closest('[data-frame]');
    if (dot) { api.patch({ id: photoSettingsId, frame: dot.dataset.frame }); return; }
    const layout = event.target.closest('[data-tape-layout]');
    if (layout && !layout.disabled) { api.patch({ id: photoSettingsId, tapeLayout: layout.dataset.tapeLayout }); return; }
    const count = event.target.closest('[data-tape-count]');
    if (count && !count.disabled) { api.patch({ id: photoSettingsId, tapeCount: Number(count.dataset.tapeCount) }); }
  });
  document.addEventListener('pointerdown', event => {
    if (photoPop.hidden) return;
    if (event.target.closest?.('#photoSettings, .more-menu, .more')) return;
    closePhotoSettings();
  });
  viewport.addEventListener('scroll', () => { if (!photoPop.hidden) positionPhotoSettings(); }, { passive: true });
  window.addEventListener('resize', () => { if (!photoPop.hidden) positionPhotoSettings(); });
}
document.querySelector('#originalPhoto .develop-tape').addEventListener('click', () => void developOriginal());
{
  const origDialog = document.getElementById('originalPhoto');
  origDialog.querySelector('form button')?.addEventListener('click', event => {
    event.preventDefault();
    closeOriginal();
  });
  origDialog.addEventListener('cancel', event => {
    event.preventDefault();
    closeOriginal();
  });
  origDialog.addEventListener('click', event => {
    if (event.target !== origDialog) return;
    const r = origDialog.getBoundingClientRect();
    if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) closeOriginal();
  });
  origDialog.addEventListener('close', event => {
    if (event.target.open) return;
    originalAnim?.cancel();
    originalAnim = null;
    originalClosing = false;
    originalId = null;
    event.target.classList.remove('is-open');
    event.target.querySelector('img').removeAttribute('src');
    event.target.querySelector('.original-caption').textContent = '';
  });
}
if (floatId && api.passThrough) {
  let through = false;
  // 鼠标在不在纸上：折起的那一条平时半透明，鼠标在纸上才清楚。移出纸面、移出窗口一定变回半透明。
  // 透明窗口在鼠标快速移出、直接移到别的窗口上时，有时收不到「离开」（用户 11-25：移出后还亮着）：
  // 亮着的时候隔 0.3 秒问主进程一次鼠标在哪，不在纸上就变回半透明。不亮的时候不问。
  let watch = 0;
  const offPaper = (x, y, target) => {
    const inside = box => !!box && x >= box.left && x < box.right && y >= box.top && y < box.bottom;
    // 撕开留纸屑的 6 秒里，只有纸屑堆接收点击，其余透明区域透传到底下桌面。
    if (torn.size) {
      const pile = document.querySelector('.tear-pile')?.getBoundingClientRect();
      return !(target?.closest?.('.tear-pile') || inside(pile));
    }
    const paper = document.querySelector('.note')?.getBoundingClientRect();
    // 饮品一排的「喝」压住右边框伸出纸外，那一截也算在纸上，免得点下去穿透到桌面。
    const sip = document.querySelector('.sip')?.getBoundingClientRect();
    return !inside(paper) && !(target ? target.closest?.('.sip') : inside(sip));
  };
  const near = value => {
    document.body.classList.toggle('is-near', value);
    if (value && !watch && api.cursor) {
      watch = setInterval(async () => {
        const point = await api.cursor().catch(() => null);
        if (point && offPaper(point.x, point.y, null)) near(false);
      }, 300);
    } else if (!value && watch) { clearInterval(watch); watch = 0; }
  };
  const sync = event => {
    const outside = offPaper(event.clientX, event.clientY, event.target);
    near(!outside);
    // 按着鼠标（正在拖动、选字）时不切换穿透，免得拖到一半失手。
    if (event.buttons) return;
    const overTools = !torn.size && !!event.target.closest?.('.tools, .line-menu, dialog, #photoSettings, .sketch-zoom-bar, .sketch-text-card, .sketch-ctx-pop, .sketch-rclick-slip, #stickerPicker');
    const next = outside && !overTools;
    if (next !== through) { through = next; api.passThrough(next); }
  };
  window.syncFloatPass = next => {
    through = !!next;
    api.passThrough(through);
  };
  window.addEventListener('mousemove', sync);
  window.addEventListener('mouseleave', () => { near(false); if (!torn.size && through) { through = false; api.passThrough(false); } });
  document.addEventListener('mouseleave', () => near(false));
  // 主进程在拖动、缩放前后把开关关掉了，这边的记录也跟着归零，下一次移动再按光标位置重新判断。
  api.onPassReset?.(() => { through = false; });
  // 窗口重新拿到焦点时一律先关掉，别让开关停在旧状态。
  window.addEventListener('focus', () => { if (!torn.size && through) { through = false; api.passThrough(false); } });
}
// 第一次取状态、画出来：必须放在最后加载的这个文件的最后。普通 <script> 之间会先处理别的事件，
// 放在前面的文件里，回复可能在后面的文件加载前就到，render 用到还没加载的函数就会报错（卡 5 踩过）。
const initialSession = townOpening?.session;
const initialStillCurrent = () => !state && initialSession !== null && initialSession === townOpening?.session;
api.get().then(next => {
  // 更晚的广播可能已先送到；初读回执不能覆盖它，也不能重新显示等待提示。
  if (initialStillCurrent()) receiveTownState(next);
  if (floatId) select(floatId);
}, () => { if (initialStillCurrent()) townOpening?.failed(); });

// 切换语言不重载窗口，不动编辑器正文、选区或正在输入的组合文字。
function labelControl(el, text) {
  el.title = text;
  el.setAttribute('aria-label', text);
}
function localizeBoard() {
  const floating = floatId && state?.items.find(item => item.id === floatId);
  document.title = floating && isSketch(floating) ? noticeWord('sketchWindow') : boardWord(floatId ? 'note' : 'board');
  document.documentElement.style.setProperty('--writing-hint', JSON.stringify(boardWord('prompt')));
  if (!state) return;
  // 只改控件和属性。即使焦点在编辑器里也能切换，不重放快照或重读主机。
  showStatus();
  if (!floatId) {
    localizeBoardBar(state);
    clipBoard.relabel();
    drawStamps();
    if (bookMonth && !book.hidden) {
      const focused = bookGrid.contains(document.activeElement) ? document.activeElement.dataset.date : null;
      const tabs = document.getElementById('bookTabs');
      const tab = Array.prototype.indexOf.call(tabs.children, document.activeElement);
      fillBook(bookMonth);
      if (tab >= 0) tabs.children[tab]?.focus({ preventScroll: true });
      if (focused) bookGrid.querySelector('[data-date="' + focused + '"]')?.focus({ preventScroll: true });
    }
    const dialog = document.getElementById('dailyReview');
    if (dialog.open) localizeReviewDate(dialog);
  } else if (folded && floating && !isSketch(floating) && !isDrink(floating)) {
    const paper = nodes.get(floatId);
    if (paper) fillStrip(paper);
  }
  for (const item of state.items) {
    const node = nodes.get(item.id);
    if (!node) continue;
    if (isDrink(item)) renderDrink(item, node);
    if (item.kind === 'note') {
      if (!isDrink(item) && !isSketch(item)) {
        const grip = node.querySelector('.grip');
        grip.setAttribute('aria-label', isHistory() ? noticeWord('copyLabel') : NotePair.t('slip.move'));
        if (!floatId) grip.title = isHistory() ? NotePair.t('sketchTools.copyHistory') : actionWord('move');
        node.querySelector('.editor').setAttribute('aria-label', noticeWord('noteText'));
      }
      for (const el of node.querySelectorAll(':scope > .resize')) labelControl(el, actionWord('resize'));
    }
    const menu = node.querySelector(':scope > .tools > .more-menu');
    if (menu) {
      menu.setAttribute('aria-label', noticeWord('editorMenu'));
      const labels = new Map(menuEntries(item).map(([name, label]) => [name, label]));
      for (const entry of menu.querySelectorAll('[data-menu-icon]')) {
        const label = labels.get(entry.dataset.menuIcon);
        if (!label) continue;
        labelControl(entry, label);
        entry.querySelector('span').textContent = label;
      }
      for (const dot of menu.querySelectorAll('.swatch')) {
        dot.title = actionWord('color' + dot.dataset.shade);
        dot.setAttribute('aria-label', actionWord('color', { color: dot.title }));
      }
    }
  }
  for (const [selector, key] of [['.note > .tools .more', 'action.options'], ['.tools .fold', 'slip.fold'], ['.tools .unfold', 'slip.expand'], ['.tools .recycle', 'slip.recall'], ['.note > .recall', 'notice.recallNote']]) {
    for (const el of document.querySelectorAll(selector)) labelControl(el, NotePair.t(key));
  }
  const menu = document.getElementById('lineMenu');
  if (menu && !menu.hidden) {
    const box = menu.getBoundingClientRect();
    if (box.right > innerWidth - 4) menu.style.left = Math.max(4, innerWidth - box.width - 4) + 'px';
    if (box.bottom > innerHeight - 4) menu.style.top = Math.max(4, innerHeight - box.height - 4) + 'px';
  }
  const hint = document.querySelector('.kit-hint');
  if (hint) hint.style.left = Math.max(8, Math.min(innerWidth - hint.offsetWidth - 8, hint.offsetLeft)) + 'px';
  if (photoSettingsId) requestAnimationFrame(positionPhotoSettings);
}
NotePair.onChange(localizeBoard);
document.addEventListener('DOMContentLoaded', localizeBoard, { once: true });
