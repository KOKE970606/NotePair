// 摆图：图在 #photos 里绝对定位，不进可编辑正文。
// 不环绕：图只按外沿高度把字挤到上下，左右移动不改行距；图可以叠，后拖的在上。
import { lineHasWriting } from './shared.js?v=27';

const FRAME_ASPECT = 1448 / 1086;
const SIZES = [70, 85, 100, 120, 140, 170];
const LINE = 56;

export function createPhotos(app) {
  const { draft, photos, frames, dropHint } = app.els;
  let selectedPhoto = null;
  let dragging = null;
  let gapFrame = 0;

  function assetUrl(asset) {
    return `/asset/${encodeURIComponent(asset.replace(/^assets\//, ''))}`;
  }

  function contentWidth() {
    return draft.clientWidth || 480;
  }

  function photoBox(span) {
    const framed = Boolean(span.dataset.frame);
    const size = Number(span.dataset.size ?? 100);
    const deg = Number(span.dataset.rot ?? 0);
    const base = Math.min(240, contentWidth() * 0.34);
    const w = base * (size / 100);
    let h;
    if (framed) h = w / FRAME_ASPECT;
    else {
      const pic = span.querySelector('.photo__img');
      const nat = pic && pic.naturalWidth ? pic.naturalWidth / pic.naturalHeight : 4 / 3;
      h = w / (nat || 4 / 3);
    }
    const rad = (deg * Math.PI) / 180;
    const aabbW = Math.abs(w * Math.cos(rad)) + Math.abs(h * Math.sin(rad));
    const aabbH = Math.abs(w * Math.sin(rad)) + Math.abs(h * Math.cos(rad));
    return { w, h, aabbW, aabbH, deg };
  }

  function photoEl(img) {
    const span = document.createElement('span');
    span.className = `photo ${img.frame ? 'has-frame' : ''}`;
    span.dataset.id = img.id;
    span.dataset.frame = img.frame ?? '';
    span.dataset.size = String(img.size ?? 100);
    span.dataset.rot = String(img.rot ?? 0);
    span.dataset.x = img.x === null || img.x === undefined ? '' : String(img.x);
    span.dataset.y = img.y === null || img.y === undefined ? '' : String(img.y);
    span.dataset.z = String(img.order ?? 0);
    span.style.zIndex = span.dataset.z;
    span.contentEditable = 'false';

    const rot = document.createElement('span');
    rot.className = 'photo__rot';

    const pic = document.createElement('img');
    pic.className = 'photo__img';
    pic.src = assetUrl(img.asset);
    pic.alt = '';
    pic.draggable = false;
    pic.addEventListener('load', () => layoutPhoto(span));
    rot.append(pic);

    if (img.frame) {
      const fr = document.createElement('img');
      fr.className = 'photo__frame';
      fr.src = `/assets/art/town-v1/frame-${img.frame}.png`;
      fr.alt = '';
      fr.draggable = false;
      rot.append(fr);
    }

    span.append(rot);
    span.addEventListener('pointerdown', onPhotoDown);
    span.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (span.dataset.skipClick === '1') {
        span.dataset.skipClick = '';
        return;
      }
      openFrames(span, img);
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
    let y = Number.isFinite(yIn) ? yIn : 56;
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
      if (!lineHasWriting(p) && occupied.has(visual)) {
        visual += 1;
        continue;
      }
      let gap = 0;
      while (occupied.has(visual)) {
        gap += 1;
        visual += 1;
      }
      // 用内边距。第一行的上边距会被折叠掉，图在首行时字就盖住了。
      if (gap) p.style.paddingTop = `${gap * LINE}px`;
      visual += 1;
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
    photos.textContent = '';
    for (const im of images ?? []) {
      const span = photoEl(im);
      photos.append(span);
      layoutPhoto(span);
    }
    syncPhotoLayer();
  }

  /* ---------------- 相框 / 大小 / 角度 ---------------- */

  function openFrames(span, img) {
    selectedPhoto = img;
    const r = span.getBoundingClientRect();
    frames.hidden = false;
    const w = frames.offsetWidth || 300;
    frames.style.left = `${Math.min(window.innerWidth - w - 12, Math.max(12, r.left))}px`;
    frames.style.top = `${Math.min(window.innerHeight - 90, r.bottom + 8)}px`;
  }

  function hideFrames() {
    frames.hidden = true;
    selectedPhoto = null;
  }

  frames.addEventListener('click', async (e) => {
    if (!selectedPhoto) return;

    if (e.target.closest('button[data-act="delete"]')) {
      try {
        const { ok, data } = await app.api('/api/image/delete', { id: selectedPhoto.id });
        if (!ok) throw new Error(data.error ?? 'delete failed');
        hideFrames();
        await app.state.refresh();
        app.setStatus('这张删掉了');
      } catch (err) {
        app.setStatus(`没删成：${err.message}`, true);
      }
      return;
    }

    const zoom = e.target.closest('button[data-act="zoom-in"], button[data-act="zoom-out"]');
    if (zoom) {
      const cur = Number(selectedPhoto.size ?? 100);
      let i = SIZES.indexOf(cur);
      if (i < 0) i = SIZES.indexOf(100);
      i = Math.min(SIZES.length - 1, Math.max(0, i + (zoom.dataset.act === 'zoom-in' ? 1 : -1)));
      await patchPhoto({ size: SIZES[i] }, `大小 ${SIZES[i]}%`);
      return;
    }

    if (e.target.closest('button[data-act="rotate"]')) {
      const next = (((Number(selectedPhoto.rot ?? 0) + 15) % 360) + 360) % 360;
      await patchPhoto({ rot: next }, `转了 ${next}°`);
      return;
    }

    const btn = e.target.closest('button[data-frame]');
    if (!btn) return;
    const frame = btn.dataset.frame;
    await patchPhoto({ frame }, frame ? '换好框了' : '去掉框了');
  });

  async function patchPhoto(patch, okText) {
    try {
      const { ok, data } = await app.api('/api/image/place', { id: selectedPhoto.id, ...patch });
      if (!ok) throw new Error(data.error ?? 'update failed');
      const keepId = selectedPhoto.id;
      await app.state.refresh();
      app.setStatus(okText);
      const span = draft.querySelector(`.photo[data-id="${keepId}"]`);
      if (span) {
        selectedPhoto = (app.state.current()?.images ?? []).find((x) => x.id === keepId) ?? null;
        if (selectedPhoto) openFrames(span, selectedPhoto);
      }
    } catch (err) {
      app.setStatus(`没改成：${err.message}`, true);
    }
  }

  /* ---------------- 拖动 ---------------- */

  function onPhotoDown(e) {
    const span = e.currentTarget;
    if (app.state.phase() !== 'working') return;
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    hideFrames();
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
    if (!dragging.moved && Math.hypot(dx, dy) > 4) {
      dragging.moved = true;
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
      const { ok, data } = await app.api('/api/image/move', {
        id: span.dataset.id,
        x: Number(span.dataset.lx),
        y: Number(span.dataset.ly),
        order: Number(span.dataset.z),
      });
      if (!ok) throw new Error(data.error ?? 'move failed');
      span.dataset.x = span.dataset.lx;
      span.dataset.y = span.dataset.ly;
      app.setStatus('摆好了');
    } catch (err) {
      app.setStatus(`没摆成：${err.message}`, true);
    }
  }

  /** 点空白处收起相框面板。 */
  document.addEventListener('pointerdown', (e) => {
    if (!frames.hidden && !frames.contains(e.target) && !e.target.closest('.photo')) hideFrames();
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
      });
      if (!r.ok) throw new Error(r.data.error ?? 'upload failed');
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

  return { renderImages, layoutAllPhotos, relayoutGaps, hideFrames };
}
