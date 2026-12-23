// 桌面贴：「⋯」菜单收起，折起来、展开，拖缩放角改大小。
/* ---- 「⋯」菜单：点别处、按 Esc 就收起 ---- */
document.addEventListener('pointerdown', event => { if (!event.target.closest?.('.tools')) closeMenus(); }, true);
document.addEventListener('keydown', event => { if (event.key === 'Escape') closeMenus(); });

/* ---- 桌面贴：折起来 / 展开、拖缩放角改大小 ---- */
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
let folded = false;
let foldFeel = { ms: 220 };
let foldSeq = 0;
let foldAnim = null;
// 折起后的那一条：一排「一行 + 口 + 小熊头」，存在感低，整条都能拖，不能选字。
// 露哪一行（用户 11-25）：有急急急就露最上面那条急急急，没有就露最上面那条进行中，都没有才露第一行。
// 都是他自己标的，只是挑哪一行露在外面，不加字、不加颜色、不动；勾完了、不急了，下次折起就换回去。
const FOLDED = { width: 220, height: 34 };
const SKETCH_FOLDED = { width: 232, height: 164 };
/** 折起时露在外面的那一行：急急急 > 进行中 > 第一行。 */
function stripLine(note) {
  return note.querySelector('.editor p[data-pri="1"]:is([data-check="0"], [data-check="2"])')
    || note.querySelector('.editor p[data-check="2"]')
    || note.querySelector('.editor p');
}
/** 把挑出的那一行原样（方框、标题的蜡笔底、要点符号等）复制进那一条；是空行就是一条空白纸。 */
function fillStrip(note) {
  let strip = note.querySelector('.fold-strip');
  if (!strip) {
    strip = document.createElement('div'); strip.className = 'fold-strip'; strip.setAttribute('aria-hidden', 'true');
    note.append(strip);
  }
  const line = document.createElement('div'); line.className = 'draft fold-line';
  const first = stripLine(note);
  if (first) {
    const copy = first.cloneNode(!first.dataset.block);
    if (first.dataset.block) {
      copy.removeAttribute('data-block');
      const words = [...first.querySelectorAll('textarea:not(.paper-condition)')].map(f => f.value).filter(Boolean);
      copy.textContent = words.slice(0, 4).join(first.dataset.block === 'flow' ? ' → ' : '　') || noticeWord(first.dataset.block === 'flow' ? 'flowBlock' : 'tableBlock');
    }
    copy.removeAttribute('contenteditable');
    copy.style.paddingLeft = '';
    line.append(copy);
  }
  strip.replaceChildren(line);
}
async function setFolded(value) {
  const note = document.querySelector('.note');
  if (!floatId || !note || folded === value) return;
  closeMenus();
  townStickers.close();
  api.feel?.().then(next => { if (next?.fold) foldFeel = next.fold; }, () => {});
  const ms = reducedMotion ? 0 : foldFeel.ms;
  const sketch = note.classList.contains('is-sketch');
  const foldBox = sketch ? SKETCH_FOLDED : FOLDED;
  const box = note.getBoundingClientRect();
  const clip = (width, height) => `inset(0 ${Math.max(0, width - foldBox.width)}px ${Math.max(0, height - foldBox.height)}px 0)`;
  if (value) {
    if (sketch && !sketchEditors.get(floatId)?.flush()) return;
    const seq = ++foldSeq;
    foldAnim?.cancel(); foldAnim = null;
    folded = true;
    document.activeElement?.blur();
    getSelection()?.removeAllRanges();
    if (sketch) {
      fillSketchFoldCard(note, state?.items.find(row => row.id === floatId) || { id: floatId });
    } else {
      fillStrip(note);
    }
    // 纸从右下往左上折小：先在窗口里折好，再把窗口收成一条/一张小缩略卡。
    if (ms) {
      const anim = note.animate([{ clipPath: 'inset(0 0 0 0)' }, { clipPath: clip(box.width, box.height) }], { duration: ms, easing: 'cubic-bezier(.4, 0, .2, 1)' });
      foldAnim = anim;
      await anim.finished.catch(() => {});
      if (foldAnim === anim) foldAnim = null;
    }
    if (seq !== foldSeq || (typeof torn !== 'undefined' && torn.size)) return;
    document.body.classList.add('is-folded');
    api.fold({ id: floatId, folded: true, width: foldBox.width, height: foldBox.height });
  } else {
    const seq = ++foldSeq;
    foldAnim?.cancel(); foldAnim = null;
    folded = false;
    document.body.classList.remove('is-folded');
    // 先把窗口放回原来的大小，再把纸展开。
    api.fold({ id: floatId, folded: false });
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    if (seq !== foldSeq) return;
    const now = note.getBoundingClientRect();
    if (ms) foldAnim = note.animate([{ clipPath: clip(now.width, now.height) }, { clipPath: 'inset(0 0 0 0)' }], { duration: ms, easing: 'cubic-bezier(.4, 0, .2, 1)' });
    if (sketch) sketchEditors.get(floatId)?.onResize?.();
    else focusEditor(floatId);
  }
}
if (floatId) {
  // 折着的时候双击那一条也能展开（按钮之外的快捷方式）。
  document.addEventListener('dblclick', event => {
    if (folded && event.target.closest?.('.note') && !event.target.closest('.tools')) setFolded(false);
  });
  document.addEventListener('scroll', event => {
    const target = event.target === document ? document.scrollingElement : event.target;
    // 小浮窗里接笔预览可能高过窗口，允许滚到确认按钮。
    if (target?.closest?.('#sketchAssist, #stickerPicker, .sketch-stage')) return;
    // 折着的时候只露第一行：内容不跟着光标滚下去。
    if (folded && target?.classList?.contains('note-scroll')) target.scrollTop = 0;
    // 桌面贴的外框不滚：长贴里换行、聚焦时浏览器会连外层一起滚，纸的上沿（拖动条和按钮）就被推出窗口。
    // 只有贴自己的内容区可以滚。
    if (target && !target.classList?.contains('note-scroll') && !target.classList?.contains('sketch-card-textarea') && (target.scrollTop || target.scrollLeft)) {
      target.scrollTop = 0; target.scrollLeft = 0;
    }
  }, true);
}
let floatResize = null;
function beginFloatResize(event, id, handle) {
  if (event.button !== 0 || folded) return;
  event.preventDefault(); event.stopPropagation();
  const note = document.querySelector('.note');
  const rect = note.getBoundingClientRect();
  // 浮窗内的纸只能缩到窗口以内。拖角写回原纸尺寸，不能把当前查看比例写进手账。
  const scale = Math.min(1, sketchEditors.get(id)?.zoom || 1);
  floatResize = { id, handle, pointerId: event.pointerId, startX: event.screenX, startY: event.screenY, width: rect.width, height: rect.height, scale };
  handle.setPointerCapture(event.pointerId);
}
document.addEventListener('pointermove', event => {
  if (!floatResize || event.pointerId !== floatResize.pointerId) return;
  const sketch = document.body.classList.contains('sketch-float');
  const width = Math.round(Math.max(sketch ? 460 : 220, Math.min(sketch ? 1080 : 760, (floatResize.width + event.screenX - floatResize.startX) / floatResize.scale)));
  const height = Math.round(Math.max(sketch ? 280 : 180, Math.min(940, (floatResize.height + event.screenY - floatResize.startY) / floatResize.scale)));
  if (width === floatResize.lastWidth && height === floatResize.lastHeight) return;
  floatResize.lastWidth = width; floatResize.lastHeight = height;
  api.floatSize({ id: floatResize.id, width, height, done: false });
});
function endFloatResize(event) {
  if (!floatResize || (event?.pointerId != null && event.pointerId !== floatResize.pointerId)) return;
  const current = floatResize; floatResize = null;
  if (current.lastWidth) api.floatSize({ id: current.id, width: current.lastWidth, height: current.lastHeight, done: true });
  try { current.handle.releasePointerCapture(current.pointerId); } catch { /* 已释放 */ }
}
document.addEventListener('pointerup', endFloatResize);
document.addEventListener('pointercancel', endFloatResize);
document.addEventListener('lostpointercapture', endFloatResize);
window.addEventListener('blur', endFloatResize);

