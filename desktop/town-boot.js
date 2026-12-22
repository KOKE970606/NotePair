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
document.addEventListener('paste', event => {
  if (isHistory() || event.target.closest('.editor, input, textarea, dialog')) return;
  if (event.defaultPrevented || sketchEditors.get(floatId || selected)?.pastePart(event)) return;
  const files = [...(event.clipboardData?.files || [])].filter(file => file.type.startsWith('image/'));
  if (!files.length) return;
  event.preventDefault();
  const paper = sketchEditors.get(floatId || selected);
  if (paper) { paper.putImages(files); return; }
  if (!town || !state?.editable || floatId) return;
  stageImages('board', () => addIndependentPhoto(files, { x: viewport.scrollLeft + 40, y: viewport.scrollTop + 40 }));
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
api.onState(render);
api.onFocus(id => focusEditor(id));
api.onNotice(nativeNotice);
// 桌面贴正落回画板原位：先藏着画板上这张，纸落稳了再露出来。
api.onLanding?.((id, active) => nodes.get(id)?.classList.toggle('is-landing', active === true));
// 知识库收回、钻回小镇：知识库图标（或小抽屉）接住，弹一下。
api.onKbHome?.(() => { if (!floatId) catchKb(); });
// 知识库里点「原文」：小镇翻到那一天、选中原件；整理卡里「想记住」寄来的那条，翻开那天的整理卡。
api.onKbOriginal?.(async target => {
  if (floatId || !target?.date) return;
  await openOriginal({ date: target.date, noteId: target.noteId || undefined });
  if (!target.noteId && state?.viewDate === target.date) void openDailyReview();
});
api.onFlushRequest((token, editingId) => {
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
  api.flushReady(token, ready);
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
    const overTools = !torn.size && !!event.target.closest?.('.tools, .line-menu, dialog, #photoSettings, .sketch-text-card, .sketch-ctx-pop, .sketch-rclick-slip, #stickerPicker');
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
// 小镇窗口进出（主进程发 town:motion，只画板窗口有）：打开时从小熊这里长出来，收起时缩回小熊。
// 收起后整张保持全透明：下次窗口一摆上屏幕，先露出来的那一帧是透明的，不会闪出上次的旧画面、再卡一下换新。
if (town && api.onMotion) {
  const card = document.body;
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  let motionFeel = { openMs: 300, closeMs: 190, fromScale: 0.42 };
  api.feel?.().then(next => { if (next?.window) motionFeel = next.window; }, () => {});
  let cardMotion = null, openTimer = 0, rescue = 0, motionSeq = 0;
  const settle = visible => {
    cardMotion?.cancel(); cardMotion = null;
    card.style.opacity = visible ? '' : '0';
    card.style.transformOrigin = ''; card.style.willChange = '';
  };
  // 原点（小熊在窗口里的位置）离窗口太远时收一收，免得缩小时整张飞出窗口外看不见。
  const aim = origin => {
    if (!origin) return '50% 100%';
    const w = innerWidth, h = innerHeight;
    const x = Math.max(-0.3 * w, Math.min(1.3 * w, origin.x)), y = Math.max(-0.3 * h, Math.min(1.3 * h, origin.y));
    return `${Math.round(x)}px ${Math.round(y)}px`;
  };
  const play = (frames, ms, origin, after) => {
    cardMotion?.cancel();
    card.style.transformOrigin = aim(origin); card.style.willChange = 'transform, opacity';
    const run = card.animate(frames, { duration: ms, easing: 'linear', fill: 'forwards' }); // 每段的快慢写在关键帧上
    cardMotion = run;
    run.finished.then(() => { if (cardMotion === run) after(); }, () => {});
  };
  api.onMotion(({ kind, origin, delay = 0, interrupted = false } = {}) => {
    const seq = ++motionSeq;
    clearTimeout(openTimer); clearTimeout(rescue);
    const { openMs, closeMs, fromScale: s } = motionFeel;
    // 反向操作从屏幕上这一帧接着走，不能先闪回全尺寸或空白。
    const current = () => {
      const style = getComputedStyle(card);
      return { opacity: Number(style.opacity), transform: style.transform };
    };
    if (kind === 'close') {
      if (calm.matches) { settle(false); return; }
      if (!cardMotion && card.style.opacity === '0') return;
      if (cardMotion) {
        play([{ ...current(), easing: 'ease-in' }, { opacity: 0, transform: `scale(${s}) rotate(2deg)` }],
          closeMs, origin, () => settle(false));
        return;
      }
      play([
        { ...current(), easing: 'cubic-bezier(.45, 0, .85, .55)' },
        { opacity: 0.85, transform: `scale(${(1 + s) / 2}) rotate(1deg)`, offset: 0.55, easing: 'cubic-bezier(.4, 0, 1, 1)' },
        { opacity: 0, transform: `scale(${s}) rotate(2deg)` },
      ], closeMs, origin, () => settle(false));
      return;
    }
    if (calm.matches) { settle(true); return; }
    if (interrupted && cardMotion) {
      play([{ ...current(), easing: 'ease-out' }, { opacity: 1, transform: 'none' }],
        closeMs, origin, () => settle(true));
      return;
    }
    settle(false);
    // 首帧已就绪，只补小熊转身尚未走完的一拍。
    const start = () => {
      if (seq !== motionSeq) return;
      play([
      { opacity: 0, transform: `scale(${s}) rotate(-2deg)`, easing: 'ease-out' },
      { opacity: 1, transform: `scale(${s + (1 - s) * 0.45}) rotate(-1deg)`, offset: 0.2, easing: 'cubic-bezier(.2, .75, .35, 1)' },
      { opacity: 1, transform: 'scale(1.012) rotate(.2deg)', offset: 0.72, easing: 'ease-in-out' },
      { opacity: 1, transform: 'none' },
      ], openMs, origin, () => settle(true));
    };
    if (delay > 0) openTimer = setTimeout(start, delay);
    else start();
  });
  // 兜底：窗口露出来了却一直没等到「打开」，就直接显示，绝不留一个看不见的窗口。
  const watch = () => {
    clearTimeout(rescue);
    if (document.visibilityState === 'visible' && card.style.opacity === '0' && !cardMotion) rescue = setTimeout(() => { if (card.style.opacity === '0' && !cardMotion) settle(true); }, 1500);
  };
  document.addEventListener('visibilitychange', watch);
  settle(false); watch();
}
// 第一次取状态、画出来：必须放在最后加载的这个文件的最后。普通 <script> 之间会先处理别的事件，
// 放在前面的文件里，回复可能在后面的文件加载前就到，render 用到还没加载的函数就会报错（卡 5 踩过）。
api.get().then(next => { render(next); if (floatId) select(floatId); });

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
