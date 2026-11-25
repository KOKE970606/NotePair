// 画板和文档上的事件接线、主进程推来的状态、相纸设置，以及桌面贴的点击穿透。
// 胶带只有一行：回车就是写完了。
document.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || event.isComposing) return;
  const tape = event.target.closest?.('.note.is-tape');
  if (!tape) return;
  event.preventDefault(); event.stopPropagation();
  document.activeElement?.blur(); select(null);
}, true);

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
document.addEventListener('paste', event => {
  if (!town || !state?.editable || event.target.closest('.editor, input, dialog')) return;
  const files = [...(event.clipboardData?.files || [])].filter(file => file.type.startsWith('image/'));
  if (!files.length) return;
  event.preventDefault();
  stageImages('board', () => addIndependentPhoto(files, { x: viewport.scrollLeft + 40, y: viewport.scrollTop + 40 }));
});
document.addEventListener('keydown', event => {
  // 不在输入时，Ctrl+Z 把最近撕掉的那张拼回来。
  if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === 'z' && torn.size
      && !event.target.closest?.('.editor, input, textarea, dialog')) {
    event.preventDefault(); mendTorn([...torn.keys()].at(-1)); return;
  }
  if (event.key === 'Escape') { endGesture(); select(null); document.activeElement?.blur(); }
  // 整贴删除仅在框内按钮发生；Delete/Backspace 始终留给正文编辑。
});
api.onState(render);
api.onFocus(id => focusEditor(id));
api.onNotice(announce);
// 桌面贴正落回画板原位：先藏着画板上这张，纸落稳了再露出来。
api.onLanding?.((id, active) => nodes.get(id)?.classList.toggle('is-landing', active === true));
// 知识库里点「原文」：小镇翻到那一天、选中原件；整理卡里「想记住」寄来的那条，翻开那天的整理卡。
api.onKbOriginal?.(async target => {
  if (floatId || !target?.date) return;
  await openOriginal({ date: target.date, noteId: target.noteId || undefined });
  if (!target.noteId && state?.viewDate === target.date) void openDailyReview();
});
api.onFlushRequest(token => {
  commitAllTorn();
  const ready = !pendingImages.size && ![...composingPhotoInputs].some(input => input.isConnected)
    && [...formalEditors.values()].every(({ instance }) => instance.flush());
  api.flushReady(token, ready);
});
document.getElementById('photoSettings').addEventListener('change', event => {
  const control = event.target;
  if (!photoSettingsId || !state?.editable || !['frame', 'tapeLayout', 'tapeCount', 'rot'].includes(control.name)) return;
  const value = ['tapeCount', 'rot'].includes(control.name) ? Number(control.value) : control.value;
  api.patch({ id: photoSettingsId, [control.name]: value });
});
document.getElementById('photoSettings').addEventListener('close', () => { photoSettingsId = null; });
if (floatId && api.passThrough) {
  let through = false;
  // 鼠标在不在纸上：折起的那一条平时半透明，鼠标在纸上才清楚。移出纸面、移出窗口一定变回半透明。
  // 透明窗口在鼠标快速移出、直接移到别的窗口上时，有时收不到「离开」（用户 11-25：移出后还亮着）：
  // 亮着的时候隔 0.3 秒问主进程一次鼠标在哪，不在纸上就变回半透明。不亮的时候不问。
  let watch = 0;
  const offPaper = (x, y, target) => {
    const paper = document.querySelector('.note')?.getBoundingClientRect();
    // 饮品一排的「喝」压住右边框伸出纸外，那一截也算在纸上，免得点下去穿透到桌面。
    const sip = document.querySelector('.sip')?.getBoundingClientRect();
    const inside = box => !!box && x >= box.left && x < box.right && y >= box.top && y < box.bottom;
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
    const overTools = !!event.target.closest?.('.tools, .line-menu, dialog, .tear-pile');
    const next = outside && !overTools;
    if (next !== through) { through = next; api.passThrough(next); }
  };
  window.addEventListener('mousemove', sync);
  window.addEventListener('mouseleave', () => { near(false); if (through) { through = false; api.passThrough(false); } });
  document.addEventListener('mouseleave', () => near(false));
  // 主进程在拖动、缩放前后把开关关掉了，这边的记录也跟着归零，下一次移动再按光标位置重新判断。
  api.onPassReset?.(() => { through = false; });
  // 窗口重新拿到焦点时一律先关掉，别让开关停在旧状态。
  window.addEventListener('focus', () => { if (through) { through = false; api.passThrough(false); } });
}
// 第一次取状态、画出来：必须放在最后加载的这个文件的最后。普通 <script> 之间会先处理别的事件，
// 放在前面的文件里，回复可能在后面的文件加载前就到，render 用到还没加载的函数就会报错（卡 5 踩过）。
api.get().then(next => { render(next); if (floatId) select(floatId); });
