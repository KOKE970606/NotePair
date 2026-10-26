// 摆图：图在 #photos 里绝对定位，不进可编辑正文。
// 不环绕：图只按外沿高度把字挤到上下，左右移动不改行距；图可以叠，后拖的在上。
// 选中相纸只露出四个控制点：右边缘拉宽、下边缘拉高、右下角同时拉、框外上方旋转。
// 换框、胶带和下载原图在右键菜单里；选中后再点本体看原图大图。
import { lineHasWriting } from './shared.js?v=28';
import { cardBox, makeCardContent } from './photo-card.js?v=30';

const MIN_W = 160;
const MIN_H = 200;

export function createPhotos(app) {
  const { draft, photos, dropHint, photoMenu, lightbox, lightboxImg } = app.els;
  const lineHeight = () => Number.parseFloat(getComputedStyle(draft).lineHeight) || 32;
  let selectedId = null;
  let selectedCopy = null;
  let dragging = null;
  let gapFrame = 0;
  const pending = new Map();
  let saveTimer = 0;
  let saving = null;
  let resizing = null;
  let rotating = null;

  function currentImage(id) {
    return app.state.current()?.images?.find((x) => x.id === id);
  }

  function selectedImage() {
    if (!selectedId) return null;
    return currentImage(selectedId) || selectedCopy;
  }

  function selectPhoto(span, image) {
    photos.querySelectorAll('.photo.is-selected').forEach((p) => p.classList.remove('is-selected'));
    selectedId = span.dataset.id;
    selectedCopy = image ? { ...image } : selectedCopy;
    span.classList.add('is-selected');
  }

  function clearSelection() {
    selectedId = null;
    selectedCopy = null;
    photos.querySelectorAll('.photo.is-selected').forEach((p) => p.classList.remove('is-selected'));
  }

  function remember(id, patch) {
    const image = currentImage(id);
    if (image) Object.assign(image, patch);
    pending.set(id, { ...pending.get(id), ...patch });
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => void flush().catch(() => {}), 500);
    app.setStatus('未保存', true);
  }

  // 串行合并同一张图的变更；失败保留待存字段，不能把 HTTP 错误当成功。
  async function flush() {
    clearTimeout(saveTimer);
    if (saving) { await saving; if (pending.size) return flush(); return; }
    saving = (async () => {
      try {
        while (pending.size) {
          const [id, patch] = pending.entries().next().value;
          const { ok, status, data } = await app.api('/api/image/place', { id, ...patch });
          if (status === 401) { pending.clear(); return; } // 已被别处登录顶掉
          if (!ok) throw new Error(data.error || '相纸保存失败');
          if (pending.get(id) === patch) pending.delete(id);
        }
        app.setStatus('相纸已保存');
      } catch (err) {
        app.setStatus(`相纸没保存上，会重试：${err.message}`, true);
        saveTimer = setTimeout(() => void flush().catch(() => {}), 2000);
        throw err;
      }
    })();
    try { await saving; } finally { saving = null; }
  }

  function saveOnLeave() {
    for (const [id, patch] of pending) {
      navigator.sendBeacon?.('/api/image/place', new Blob([JSON.stringify({ id, ...patch })], { type: 'application/json' }));
    }
  }

  function assetUrl(asset) {
    return `/asset/${encodeURIComponent(asset.replace(/^assets\//, ''))}`;
  }

  function contentWidth() {
    return draft.clientWidth || 480;
  }

  function photoBox(span) {
    const pic = span.querySelector('.photo__img');
    return cardBox(span.dataset, contentWidth(), pic?.naturalWidth ? pic.naturalWidth / pic.naturalHeight : 4 / 3);
  }

  function photoEl(img) {
    const span = document.createElement('span');
    span.className = `photo ${img.frame ? 'has-frame' : ''}`;
    span.dataset.id = img.id;
    span.dataset.frame = img.frame ?? '';
    span.dataset.size = String(img.size ?? 100);
    span.dataset.rot = String(img.rot ?? 0);
    span.dataset.width = img.width === null || img.width === undefined ? '' : String(img.width);
    span.dataset.height = img.height === null || img.height === undefined ? '' : String(img.height);
    span.dataset.tapeLayout = img.tapeLayout ?? '';
    span.dataset.tapeCount = String(img.tapeCount ?? 1);
    span.dataset.x = img.x === null || img.x === undefined ? '' : String(img.x);
    span.dataset.y = img.y === null || img.y === undefined ? '' : String(img.y);
    span.dataset.z = String(img.order ?? 0);
    span.style.zIndex = span.dataset.z;
    span.contentEditable = 'false';

    const rot = document.createElement('span');
    rot.className = 'photo__rot';

    const pic = makeCardContent(rot, img, assetUrl, (patch) => remember(img.id, patch), () => void flush().catch(() => {}));
    pic.addEventListener('load', () => layoutPhoto(span));
    for (const [axis, label] of [['x', '调整相纸宽度'], ['y', '调整相纸高度'], ['xy', '调整相纸宽高']]) {
      const handle = document.createElement('button');
      handle.type = 'button';
      handle.className = `photo__resize photo__resize--${axis}`;
      handle.setAttribute('aria-label', label);
      handle.addEventListener('pointerdown', (e) => resizeDown(e, span, axis));
      handle.addEventListener('click', (e) => { e.stopPropagation(); e.preventDefault(); });
      handle.addEventListener('keydown', (e) => {
        if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
        e.stopPropagation(); e.preventDefault();
        const { w, h } = photoBox(span);
        const storedW = Number(span.dataset.width) || w;
        const storedH = Number(span.dataset.height) || h;
        const step = e.shiftKey ? 24 : 8;
        app.undo?.record?.();
        resizeTo(span, storedW + (axis.includes('x') ? (e.key === 'ArrowRight' ? step : e.key === 'ArrowLeft' ? -step : 0) : 0), storedH + (axis.includes('y') ? (e.key === 'ArrowDown' ? step : e.key === 'ArrowUp' ? -step : 0) : 0));
        rememberSize(span);
        void flush().catch(() => {});
      });
      rot.append(handle);
    }

    const spin = document.createElement('button');
    spin.type = 'button';
    spin.className = 'photo__rotate';
    spin.setAttribute('aria-label', '旋转相纸');
    spin.addEventListener('pointerdown', (e) => rotateDown(e, span));
    spin.addEventListener('click', (e) => { e.stopPropagation(); e.preventDefault(); });
    rot.append(spin);

    span.append(rot);
    span.addEventListener('pointerdown', (e) => {
      if (e.target.closest('input, button')) return; // 改字、拉大小、旋转时不拖动
      onPhotoDown(e);
    });
    span.addEventListener('click', (e) => {
      if (e.target.closest('input, button')) return;
      e.preventDefault();
      e.stopPropagation();
      if (span.dataset.skipClick === '1') {
        span.dataset.skipClick = '';
        return;
      }
      const image = currentImage(span.dataset.id) || img;
      // 已经选中了，再点本体才看原图；第一次点只是选中、露出控制点。
      if (span.dataset.id === selectedId) {
        openLightbox(image);
        return;
      }
      selectPhoto(span, image);
    });
    span.addEventListener('contextmenu', (e) => {
      if (app.state.phase() !== 'working') return;
      e.preventDefault();
      e.stopPropagation();
      selectPhoto(span, currentImage(span.dataset.id) || img);
      openMenu(e.clientX, e.clientY);
    });
    return span;
  }

  function layoutPhoto(span) {
    const rotBox = span.querySelector('.photo__rot');
    if (!rotBox) return;
    const { w, h, aabbW, aabbH, deg } = photoBox(span);
    span.style.width = `${aabbW}px`;
    span.style.height = `${aabbH}px`;
    rotBox.style.width = `${w}px`;
    rotBox.style.height = `${h}px`;
    rotBox.style.transform = `translate(-50%, -50%) rotate(${deg}deg)`;
    rotBox.style.setProperty('--w', `${w}px`);
    const draggingThis = dragging && dragging.span === span;
    const rawX = draggingThis ? span.dataset.lx : span.dataset.x;
    const rawY = draggingThis ? span.dataset.ly : span.dataset.y;
    positionPhoto(
      span,
      rawX === '' || rawX === undefined ? NaN : Number(rawX),
      rawY === '' || rawY === undefined ? NaN : Number(rawY),
    );
  }

  /** 图跟着手指走，只限制在纸页里面。 */
  function positionPhoto(span, xIn, yIn) {
    const { aabbW } = photoBox(span);
    const cw = contentWidth();
    let x = Number.isFinite(xIn) ? xIn : Math.max(0, cw - aabbW - 16);
    let y = Number.isFinite(yIn) ? yIn : lineHeight();
    x = Math.max(0, Math.min(x, Math.max(0, cw - aabbW)));
    y = Math.max(0, y);
    span.style.left = `${x}px`;
    span.style.top = `${y}px`;
    span.dataset.lx = String(Math.round(x));
    span.dataset.ly = String(Math.round(y));
    queueGaps();
  }

  function raisePhoto(span) {
    let maxZ = 0;
    photos.querySelectorAll('.photo').forEach((p) => {
      maxZ = Math.max(maxZ, Number(p.dataset.z) || 0);
    });
    span.dataset.z = String(maxZ + 1);
    span.style.zIndex = span.dataset.z;
  }

  function syncPhotoLayer() {
    if (draft.hidden) return;
    photos.style.left = `${draft.offsetLeft}px`;
    photos.style.top = `${draft.offsetTop}px`;
    photos.style.width = `${draft.clientWidth}px`;
    photos.style.height = `${Math.max(draft.scrollHeight, draft.offsetHeight)}px`;
  }

  function queueGaps() {
    if (gapFrame) return;
    gapFrame = requestAnimationFrame(() => {
      gapFrame = 0;
      layoutGaps();
    });
  }

  function relayoutGaps() {
    syncPhotoLayer();
    queueGaps();
  }

  /** 图只占高度。几张图盖住的行合并，不按张数累加。左右不改行距。 */
  function layoutGaps() {
    const LINE = lineHeight();
    syncPhotoLayer();
    draft.querySelectorAll('.ghost').forEach((g) => g.remove());
    const occupied = new Set();
    photos.querySelectorAll('.photo').forEach((span) => {
      const y = Number(span.dataset.ly ?? 0);
      const { aabbH } = photoBox(span);
      const start = Math.max(0, Math.floor(y / LINE));
      const end = Math.max(start + 1, Math.ceil((y + aabbH) / LINE));
      for (let r = start; r < end; r++) occupied.add(r);
    });

    const paras = [...draft.querySelectorAll('p[data-line]')].filter((p) => p.dataset.line !== 'tail');
    paras.forEach((p) => {
      p.style.paddingTop = '';
    });
    const tail = draft.querySelector('p[data-line="tail"]');
    if (tail) tail.style.paddingTop = '';

    let visual = 0;
    for (const p of paras) {
      const rows = Math.max(1, Math.round(p.getBoundingClientRect().height / LINE));
      if (!lineHasWriting(p) && occupied.has(visual)) {
        visual += 1;
        continue;
      }
      let gap = 0;
      while (Array.from({ length: rows }, (_, i) => visual + i).some((r) => occupied.has(r))) {
        gap += 1;
        visual += 1;
      }
      // 用内边距。第一行的上边距会被折叠掉，图在首行时字就盖住了。
      if (gap) p.style.paddingTop = `${gap * LINE}px`;
      visual += rows;
    }
    let tailGap = 0;
    while (occupied.has(visual)) {
      tailGap += 1;
      visual += 1;
    }
    if (tail && tailGap) tail.style.paddingTop = `${tailGap * LINE}px`;
    syncPhotoLayer();
  }

  function layoutAllPhotos() {
    syncPhotoLayer();
    photos.querySelectorAll('.photo').forEach((s) => layoutPhoto(s));
  }

  function renderImages(images) {
    hideMenu();
    closeLightbox();
    photos.textContent = '';
    for (const im of images ?? []) {
      const span = photoEl({ ...im, ...pending.get(im.id) });
      photos.append(span);
      layoutPhoto(span);
    }
    syncPhotoLayer();
    if (selectedId) {
      const span = photos.querySelector(`.photo[data-id="${selectedId}"]`);
      if (span) {
        selectedCopy = currentImage(selectedId) || selectedCopy;
        span.classList.add('is-selected');
      } else {
        selectedId = null;
        selectedCopy = null;
      }
    }
  }

  /* ---------------- 控制点：宽 / 高 / 宽高 / 旋转 ---------------- */

  function resizeTo(span, w, h) {
    span.dataset.width = String(Math.round(Math.max(MIN_W, Math.min(1200, w))));
    span.dataset.height = String(Math.round(Math.max(MIN_H, Math.min(1600, h))));
    span.dataset.size = '100';
    layoutPhoto(span);
  }

  function rememberSize(span) {
    remember(span.dataset.id, { width: Number(span.dataset.width), height: Number(span.dataset.height), size: 100, x: Number(span.dataset.lx), y: Number(span.dataset.ly) });
  }

  function blurDraft() {
    if (document.activeElement === draft) draft.blur();
  }

  function resizeDown(e, span, axis) {
    if (app.state.phase() !== 'working' || e.button !== 0) return;
    e.stopPropagation(); e.preventDefault();
    blurDraft();
    hideMenu();
    app.undo?.record?.();
    const box = photoBox(span);
    // 记下库里存的原尺寸（没存过就按当前显示尺寸）；缩放夹紧时也不能把另一条边改掉。
    const storedW = Number(span.dataset.width) || box.w;
    const storedH = Number(span.dataset.height) || box.h;
    resizing = {
      span,
      axis,
      x: e.clientX,
      y: e.clientY,
      ...box,
      storedW,
      storedH,
      scaleW: storedW / box.w,
      scaleH: storedH / box.h,
    };
    e.currentTarget.setPointerCapture?.(e.pointerId);
    window.addEventListener('pointermove', resizeMove);
    window.addEventListener('pointerup', resizeUp);
    window.addEventListener('pointercancel', resizeUp);
  }

  function resizeMove(e) {
    if (!resizing) return;
    const r = resizing, rad = r.deg * Math.PI / 180;
    const dx = e.clientX - r.x, dy = e.clientY - r.y;
    // 在卡片自身坐标里拉边，旋转后的卡片也能调整。
    const localX = dx * Math.cos(rad) + dy * Math.sin(rad);
    const localY = -dx * Math.sin(rad) + dy * Math.cos(rad);
    const nextW = r.storedW + (r.axis.includes('x') ? localX * r.scaleW : 0);
    const nextH = r.storedH + (r.axis.includes('y') ? localY * r.scaleH : 0);
    resizeTo(r.span, nextW, nextH);
    e.preventDefault();
  }

  function resizeUp() {
    if (!resizing) return;
    rememberSize(resizing.span);
    resizing = null;
    window.removeEventListener('pointermove', resizeMove);
    window.removeEventListener('pointerup', resizeUp);
    window.removeEventListener('pointercancel', resizeUp);
    void flush().catch(() => {});
  }

  function rotateDown(e, span) {
    if (app.state.phase() !== 'working' || e.button !== 0) return;
    e.stopPropagation(); e.preventDefault();
    blurDraft();
    hideMenu();
    app.undo?.record?.();
    const rect = span.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    rotating = { span, cx, cy, start: Math.atan2(e.clientY - cy, e.clientX - cx), rot0: Number(span.dataset.rot ?? 0) };
    e.currentTarget.setPointerCapture?.(e.pointerId);
    window.addEventListener('pointermove', rotateMove);
    window.addEventListener('pointerup', rotateUp);
    window.addEventListener('pointercancel', rotateUp);
  }

  function rotateMove(e) {
    if (!rotating) return;
    const angle = Math.atan2(e.clientY - rotating.cy, e.clientX - rotating.cx);
    const deg = rotating.rot0 + (angle - rotating.start) * 180 / Math.PI;
    rotating.span.dataset.rot = String(Math.round(deg));
    layoutPhoto(rotating.span);
    e.preventDefault();
  }

  function rotateUp() {
    if (!rotating) return;
    const span = rotating.span;
    // 松手取整到 1 度，落在 0–359。
    span.dataset.rot = String(((Math.round(Number(span.dataset.rot ?? 0)) % 360) + 360) % 360);
    layoutPhoto(span);
    remember(span.dataset.id, { rot: Number(span.dataset.rot), x: Number(span.dataset.lx), y: Number(span.dataset.ly) });
    rotating = null;
    window.removeEventListener('pointermove', rotateMove);
    window.removeEventListener('pointerup', rotateUp);
    window.removeEventListener('pointercancel', rotateUp);
    void flush().catch(() => {});
  }

  /* ---------------- 右键菜单：换框 / 胶带 / 下载原图 ---------------- */

  function openMenu(x, y) {
    const img = selectedImage();
    if (!img) return;
    photoMenu.hidden = false;
    const frame = img.frame || '';
    const noTape = !frame || frame === 'daisy';
    photoMenu.querySelectorAll('[data-frame]').forEach((b) => {
      b.setAttribute('aria-pressed', String((b.dataset.frame || '') === frame));
    });
    photoMenu.querySelectorAll('[data-tape-layout]').forEach((b) => {
      b.disabled = noTape;
      b.setAttribute('aria-pressed', String(b.dataset.tapeLayout === (img.tapeLayout || (frame === 'terracotta-tape' ? 'top-right' : 'top'))));
    });
    const count = photoMenu.querySelector('[data-act="tape-count"]');
    count.disabled = noTape;
    count.textContent = Number(img.tapeCount) === 2 ? '双条胶带' : '单条胶带';
    const w = photoMenu.offsetWidth || 300;
    const h = photoMenu.offsetHeight || 150;
    photoMenu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - w - 8))}px`;
    photoMenu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - h - 8))}px`;
  }

  function hideMenu() {
    photoMenu.hidden = true;
  }

  photoMenu.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn || btn.disabled) return;
    e.preventDefault();
    e.stopPropagation();
    if (btn.dataset.act === 'download') {
      downloadSelected();
      hideMenu();
      return;
    }
    if (btn.dataset.act === 'tape-count') {
      const img = selectedImage();
      if (!img) return;
      const next = Number(img.tapeCount) === 2 ? 1 : 2;
      hideMenu();
      void patchPhoto({ tapeCount: next }, '胶带摆好了');
      return;
    }
    if (btn.dataset.tapeLayout) {
      const tapeLayout = btn.dataset.tapeLayout;
      hideMenu();
      void patchPhoto({ tapeLayout }, '胶带摆好了');
      return;
    }
    if (btn.dataset.frame !== undefined) {
      const frame = btn.dataset.frame;
      hideMenu();
      void patchPhoto({ frame }, frame ? '换好框了' : '去掉框了');
    }
  });

  async function patchPhoto(patch, okText) {
    const img = selectedImage();
    if (!img) return;
    const id = img.id;
    app.undo?.record?.();
    try {
      remember(id, patch);
      const image = currentImage(id) || { ...img, ...patch };
      const old = photos.querySelector(`.photo[data-id="${id}"]`);
      if (old) {
        const span = photoEl(image);
        old.replaceWith(span);
        layoutPhoto(span);
        selectPhoto(span, image);
      }
      await flush();
      app.setStatus(okText);
    } catch (err) {
      app.setStatus(`没改成：${err.message}`, true);
    }
  }

  /** 下载原文件，不是屏幕上的裁切图。 */
  function downloadSelected() {
    const img = selectedImage();
    if (!img) return;
    const a = document.createElement('a');
    a.href = assetUrl(img.asset);
    a.download = img.asset.split('/').pop() || 'photo';
    a.rel = 'noopener';
    document.body.append(a);
    a.click();
    a.remove();
  }

  /* ---------------- 原图大图 ---------------- */

  function openLightbox(img) {
    if (!img) return;
    lightboxImg.src = assetUrl(img.asset);
    lightbox.hidden = false;
  }

  function closeLightbox() {
    lightbox.hidden = true;
    lightboxImg.removeAttribute('src');
  }

  lightbox.addEventListener('pointerdown', (e) => e.stopPropagation());
  lightboxImg.addEventListener('click', (e) => e.stopPropagation());
  lightbox.addEventListener('click', (e) => {
    e.stopPropagation();
    closeLightbox();
  });

  /* ---------------- 删除选中这张（可撤销） ---------------- */

  async function deleteSelected() {
    const img = selectedImage();
    if (!img) return;
    const id = img.id;
    app.undo?.record?.();
    try {
      await app.state.flush();
      await flush();
      const { ok, data } = await app.api('/api/image/delete', { id });
      if (!ok) throw new Error(data.error ?? 'delete failed');
      hidePhotoUi();
      await app.state.refresh();
      app.setStatus('这张删掉了，Ctrl+Z 能放回来');
    } catch (err) {
      app.setStatus(`没删成：${err.message}`, true);
    }
  }

  function hidePhotoUi() {
    hideMenu();
    closeLightbox();
    clearSelection();
  }

  /* ---------------- 拖动 ---------------- */

  function onPhotoDown(e) {
    const span = e.currentTarget;
    if (app.state.phase() !== 'working') return;
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    blurDraft();
    hideMenu();
    app.undo?.record?.();
    dragging = {
      span,
      startX: e.clientX,
      startY: e.clientY,
      origX: Number(span.dataset.lx ?? 0),
      origY: Number(span.dataset.ly ?? 0),
      moved: false,
    };
    span.setPointerCapture?.(e.pointerId);
    window.addEventListener('pointermove', onPhotoMove);
    window.addEventListener('pointerup', onPhotoUp);
    window.addEventListener('pointercancel', onPhotoUp);
  }

  function onPhotoMove(e) {
    if (!dragging) return;
    const dx = e.clientX - dragging.startX;
    const dy = e.clientY - dragging.startY;
    // 移动超过 3px 就算拖动，不当点击，避免误开大图。
    if (!dragging.moved && Math.hypot(dx, dy) > 3) {
      dragging.moved = true;
      if (selectedId !== dragging.span.dataset.id) clearSelection();
      dragging.span.classList.add('is-dragging');
      raisePhoto(dragging.span);
    }
    if (!dragging.moved) return;
    e.preventDefault();
    positionPhoto(dragging.span, dragging.origX + dx, Math.max(0, dragging.origY + dy));
  }

  async function onPhotoUp() {
    if (!dragging) return;
    const { span, moved } = dragging;
    window.removeEventListener('pointermove', onPhotoMove);
    window.removeEventListener('pointerup', onPhotoUp);
    window.removeEventListener('pointercancel', onPhotoUp);
    span.classList.remove('is-dragging');
    dragging = null;
    if (!moved) return;
    span.dataset.skipClick = '1';
    try {
      remember(span.dataset.id, {
        x: Number(span.dataset.lx),
        y: Number(span.dataset.ly),
        order: Number(span.dataset.z),
      });
      await flush();
      span.dataset.x = span.dataset.lx;
      span.dataset.y = span.dataset.ly;
      Object.assign(currentImage(span.dataset.id) || {}, { x: Number(span.dataset.lx), y: Number(span.dataset.ly), order: Number(span.dataset.z) });
      app.setStatus('摆好了');
    } catch (err) {
      app.setStatus(`没摆成：${err.message}`, true);
    }
  }

  /* ---------------- 点空白 / 按键收起 ---------------- */

  /** 点纸页空白：收菜单、收控制点、关大图。 */
  document.addEventListener('pointerdown', (e) => {
    const target = e.target instanceof Element ? e.target : null;
    if (target && photoMenu.contains(target)) return;
    if (target && lightbox.contains(target)) return;
    hideMenu();
    if (target && target.closest('.photo')) return; // 相纸自己的 pointerdown 已经拦住
    clearSelection();
  });

  /** 选中时 Backspace / Delete 删掉这张；正在输入文字时不抢。 */
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Backspace' && e.key !== 'Delete') return;
    if (e.defaultPrevented || e.isComposing) return;
    if (app.state.phase() !== 'working' || !selectedId) return;
    if (!lightbox.hidden) return;
    const target = e.target instanceof Element ? e.target : null;
    if (target && target.closest('input, textarea, [contenteditable="true"], [contenteditable=""]')) return;
    e.preventDefault();
    void deleteSelected();
  });

  /* ---------------- 拖入图片 ---------------- */

  draft.addEventListener('dragover', (e) => {
    if (app.state.phase() !== 'working') return;
    e.preventDefault();
    dropHint.hidden = false;
  });

  draft.addEventListener('dragleave', () => {
    dropHint.hidden = true;
  });

  draft.addEventListener('drop', async (e) => {
    dropHint.hidden = true;
    if (app.state.phase() !== 'working') return;
    const file = [...(e.dataTransfer?.files ?? [])].find((f) => f.type.startsWith('image/'));
    if (!file) return;
    e.preventDefault();

    const rect = draft.getBoundingClientRect();
    const x = Math.max(0, e.clientX - rect.left - 60);
    const y = Math.max(0, e.clientY - rect.top - 40);
    const data = await fileToBase64(file);
    app.setStatus('上传中…', true);
    try {
      const r = await app.api('/api/image', {
        date: app.dateParam ?? undefined,
        name: file.name,
        data,
        x,
        y,
        width: MIN_W,
        height: MIN_H,
      });
      if (!r.ok) throw new Error(r.data.error ?? 'upload failed');
      await app.state.flush();
      await flush();
      await app.state.refresh();
      app.setStatus('图放好了');
    } catch (err) {
      app.setStatus(`没放进去：${err.message}`, true);
    }
  });

  function fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result));
      fr.onerror = () => reject(new Error('读文件失败'));
      fr.readAsDataURL(file);
    });
  }

  function hasPending() {
    return pending.size > 0;
  }

  /** 撤销用：把当前纸上的相纸连同摆放、大小、角度、相框、胶带、日期和标注一起拍下来。 */
  function snapshot() {
    const numOrNull = (v) => (v === undefined || v === null || v === '' ? null : Number(v));
    return [...photos.querySelectorAll('.photo')].map((s) => {
      const src = s.querySelector('.photo__img')?.getAttribute('src') ?? '';
      const asset = decodeURIComponent(src.split('/asset/')[1] ?? '');
      return {
        id: s.dataset.id,
        asset,
        x: numOrNull(s.dataset.lx) ?? numOrNull(s.dataset.x),
        y: numOrNull(s.dataset.ly) ?? numOrNull(s.dataset.y),
        size: Number(s.dataset.size ?? 100),
        rot: Number(s.dataset.rot ?? 0),
        frame: s.dataset.frame ?? '',
        tapeLayout: s.dataset.tapeLayout ?? '',
        tapeCount: Number(s.dataset.tapeCount ?? 1),
        order: Number(s.dataset.z ?? 0),
        width: numOrNull(s.dataset.width),
        height: numOrNull(s.dataset.height),
        labelDate: s.querySelector('.polaroid__date')?.value ?? null,
        labelText: s.querySelector('.polaroid__caption')?.value ?? null,
      };
    });
  }

  /** 撤销删除：先按快照画回纸上，再把每一行按原 id 插回服务端，刷新后还在。 */
  function restore(list) {
    const date = app.state.current()?.date;
    renderImages(list);
    for (const im of list ?? []) restoreRow(im, date);
  }

  function restoreRow(im, date) {
    if (!im || !im.id || !im.asset || !date) return;
    app.api('/api/image/restore', {
      date,
      id: im.id,
      asset: im.asset,
      x: im.x,
      y: im.y,
      size: im.size ?? 100,
      rot: im.rot ?? 0,
      frame: im.frame ?? '',
      labelDate: im.labelDate ?? null,
      labelText: im.labelText ?? null,
      width: im.width ?? null,
      height: im.height ?? null,
      tapeLayout: im.tapeLayout || null,
      tapeCount: im.tapeCount ?? 1,
      ord: im.order ?? 0,
    })
      .then(({ ok, data }) => {
        if (!ok) console.warn('相纸放回去失败', data?.error ?? '');
      })
      .catch((err) => console.warn('相纸放回去失败', err));
  }

  return { renderImages, layoutAllPhotos, relayoutGaps, hidePhotoUi, flush, saveOnLeave, hasPending, snapshot, restore };
}
