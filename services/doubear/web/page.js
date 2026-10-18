// DouBear M5：小镇贴图、五姿态、图片拖入/绕排/相框、搬运过渡。
const $ = (id) => document.getElementById(id);

const dateEl = $('date');
const sticker = $('startSticker');
const draft = $('draft');
const rest = $('rest');
const clockout = $('clockout');
const overtime = $('overtime');
const pendingNote = $('pendingNote');
const countdownEl = $('countdown');
const bear = $('bear');
const barn = $('barn');
const scene = $('scene');
const frames = $('frames');
const history = $('history');
const historyBody = $('historyBody');
const statusEl = $('status');
const dropHint = $('dropHint');

const POSES = {
  not_started: '/assets/art/town-v1/bear-start.png',
  working: '/assets/art/town-v1/bear-pencil.png',
  clockout_pending: '/assets/art/town-v1/bear-rest.png',
  done: '/assets/art/town-v1/bear-rest.png',
};

const dateParam = new URLSearchParams(location.search).get('date');
const q = () => (dateParam ? `?date=${encodeURIComponent(dateParam)}` : '');

let state = null;
let dirty = false;
let saving = false;
let saveTimer = 0;
let tickTimer = 0;
let selectedPhoto = null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function setStatus(text, keep = false) {
  statusEl.textContent = text;
  statusEl.classList.add('on');
  window.clearTimeout(setStatus._t);
  if (!keep) setStatus._t = window.setTimeout(() => statusEl.classList.remove('on'), 1600);
}

async function api(path, body) {
  const r = await fetch(path, body ? {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  } : undefined);
  const data = await r.json().catch(() => ({}));
  return { ok: r.ok, data };
}

/* ---------- 正文渲染：段落 + 浮动图片 ---------- */

function parsePos(pos) {
  const m = /p:(\d+);side:(left|right)/.exec(pos ?? '');
  return { para: m ? Number(m[1]) : 0, side: m && m[2] === 'left' ? 'left' : 'right' };
}

const FRAME_ASPECT = 1448 / 1086; // 三张框同一张画布
const SIZES = [70, 85, 100, 120, 140, 170];

function photoEl(img) {
  const { side } = parsePos(img.pos);
  const span = document.createElement('span');
  span.className = `photo ${side === 'left' ? 'photo--left' : ''} ${img.frame ? 'has-frame' : ''}`;
  span.dataset.id = img.id;
  span.dataset.frame = img.frame ?? '';
  span.dataset.size = String(img.size ?? 100);
  span.dataset.rot = String(img.rot ?? 0);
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
    openFrames(span, img);
  });
  requestAnimationFrame(() => layoutPhoto(span));
  return span;
}

/**
 * 浮动盒 = 旋转后的外接矩形，所以文字让开的是“转完之后框的外沿”。
 * 大小按档（SIZES），角度按 15° 递增；两者都存在块的属性上。
 */
function layoutPhoto(span) {
  const rotBox = span.querySelector('.photo__rot');
  if (!rotBox) return;
  const framed = Boolean(span.dataset.frame);
  const size = Number(span.dataset.size ?? 100);
  const deg = Number(span.dataset.rot ?? 0);

  const contentW = draft.clientWidth || 480;
  const base = Math.min(240, contentW * 0.34);
  const w = base * (size / 100);

  let h;
  if (framed) {
    h = w / FRAME_ASPECT;
  } else {
    const pic = rotBox.querySelector('.photo__img');
    const nat = pic && pic.naturalWidth ? pic.naturalWidth / pic.naturalHeight : 4 / 3;
    h = w / (nat || 4 / 3);
  }

  const rad = (deg * Math.PI) / 180;
  const aabbW = Math.abs(w * Math.cos(rad)) + Math.abs(h * Math.sin(rad));
  const aabbH = Math.abs(w * Math.sin(rad)) + Math.abs(h * Math.cos(rad));

  span.style.width = `${aabbW}px`;
  span.style.height = `${aabbH}px`;
  rotBox.style.width = `${w}px`;
  rotBox.style.height = `${h}px`;
  rotBox.style.transform = `translate(-50%, -50%) rotate(${deg}deg)`;
}

function layoutAllPhotos() {
  draft.querySelectorAll('.photo').forEach(layoutPhoto);
}


/** 思源里的资源路径是 assets/xxx.png，实际文件在 data/assets/ 下；页面服务直接代理。 */
function assetUrl(asset) {
  return `/asset/${encodeURIComponent(asset.replace(/^assets\//, ''))}`;
}

function renderDraft(text, images) {
  const paras = (text ?? '').split(/\n{2,}/);
  if (paras.length === 1 && paras[0].trim() === '') paras.length = 0;
  if (paras.length === 0) paras.push('');

  const byPara = new Map();
  for (const im of images ?? []) {
    const { para } = parsePos(im.pos);
    const i = Math.min(para, paras.length - 1);
    if (!byPara.has(i)) byPara.set(i, []);
    byPara.get(i).push(im);
  }

  draft.textContent = '';
  paras.forEach((t, i) => {
    const p = document.createElement('p');
    // 段内的单换行要保留成换行，不能被 HTML 折叠
    t.split('\n').forEach((line, j) => {
      if (j > 0) p.append(document.createElement('br'));
      p.append(document.createTextNode(line));
    });
    for (const im of byPara.get(i) ?? []) p.insertBefore(photoEl(im), p.firstChild);
    draft.append(p);
  });
}

function serialize() {
  const ps = [...draft.querySelectorAll('p')];
  return ps.map((p) => p.innerText.replace(/\u200b/g, '').replace(/\n+$/, '')).join('\n\n');
}

/* ---------- 状态 ---------- */

function applyState(s) {
  state = s;
  const phase = s.phase ?? 'not_started';
  document.body.dataset.state = phase;
  dateEl.textContent = s.label ?? '';
  document.title = `${s.label} · DouBear`;

  const isNotStarted = phase === 'not_started';
  const isWorking = phase === 'working';
  const isResting = phase === 'done' || phase === 'clockout_pending';

  sticker.hidden = !isNotStarted;
  draft.hidden = !isWorking;
  rest.hidden = !isResting;
  clockout.hidden = !s.canClockout;
  overtime.hidden = !s.canOvertime;
  pendingNote.hidden = phase !== 'clockout_pending';
  bear.src = POSES[phase] ?? POSES.not_started;

  if (isWorking) {
    if (!dirty) renderDraft(s.draft, s.images);
  }
  if (isResting) startCountdown();
  else stopCountdown();
  hideFrames();
}

async function refresh() {
  const { ok, data } = await api(`/api/day${q()}`);
  if (!ok) throw new Error(data.error ?? 'load failed');
  dirty = false;
  applyState(data);
}

async function poll() {
  try {
    const { ok, data } = await api(`/api/day${q()}`);
    if (!ok || !state) return;
    if (data.phase === state.phase && data.date === state.date) return;
    dirty = false;
    applyState(data);
    setStatus('状态更新了');
  } catch {
    /* 忽略抖动 */
  }
}

/* ---------- 保存 ---------- */

function schedule() {
  dirty = true;
  setStatus('未保存', true);
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(flush, 700);
}

async function flush() {
  if (!dirty || saving || draft.hidden) return;
  saving = true;
  dirty = false;
  setStatus('保存中…', true);
  try {
    const text = serialize();
    const { ok, data } = await api('/api/day', { date: dateParam ?? undefined, text });
    if (!ok) throw new Error(data.error ?? 'save failed');
    setStatus('已保存');
  } catch (e) {
    dirty = true;
    setStatus('没保存上，会重试');
    window.setTimeout(flush, 2000);
  } finally {
    saving = false;
  }
}

/* ---------- 动作 ---------- */

sticker.addEventListener('click', async () => {
  sticker.disabled = true;
  try {
    const { ok, data } = await api('/api/action', { action: 'start', date: dateParam ?? undefined });
    if (!ok) throw new Error(data.error ?? 'start failed');
    applyState(data.state);
  } catch (e) {
    setStatus(`没进得去：${e.message}`, true);
  } finally {
    sticker.disabled = false;
  }
});

clockout.addEventListener('click', async (e) => {
  e.stopPropagation();
  clockout.disabled = true;
  try {
    await flush();
    const { ok, data } = await api('/api/action', { action: 'clockout', date: dateParam ?? undefined });
    if (!ok) throw new Error(data.error ?? 'clockout failed');
    scene.hidden = false;
    await sleep(1180);
    scene.hidden = true;
    applyState(data.state);
  } catch (err) {
    scene.hidden = true;
    setStatus(`没下成班：${err.message}`, true);
  } finally {
    clockout.disabled = false;
  }
});

overtime.addEventListener('click', async () => {
  overtime.disabled = true;
  try {
    const { ok, data } = await api('/api/action', { action: 'overtime', date: dateParam ?? undefined });
    if (!ok) throw new Error(data.error ?? 'overtime failed');
    applyState(data.state);
  } catch (e) {
    setStatus(`加不了班：${e.message}`, true);
  } finally {
    overtime.disabled = false;
  }
});

/* ---------- 图片：拖入 / 挪位置 / 相框 ---------- */

$('paper').addEventListener('dragover', (e) => {
  if (!state || state.phase !== 'working') return;
  e.preventDefault();
  dropHint.hidden = false;
});

$('paper').addEventListener('dragleave', () => {
  dropHint.hidden = true;
});

$('paper').addEventListener('drop', async (e) => {
  dropHint.hidden = true;
  if (!state || state.phase !== 'working') return;
  const file = [...(e.dataTransfer?.files ?? [])].find((f) => f.type.startsWith('image/'));
  if (!file) return;
  e.preventDefault();

  const sheetRect = $('sheet').getBoundingClientRect();
  const para = paraAt(e.clientY);
  const side = e.clientX < sheetRect.left + sheetRect.width / 2 ? 'left' : 'right';
  const data = await fileToBase64(file);
  setStatus('上传中…', true);
  try {
    const r = await api('/api/image', { date: dateParam ?? undefined, name: file.name, data, para, side });
    if (!r.ok) throw new Error(r.data.error ?? 'upload failed');
    await refresh();
    setStatus('图放好了');
  } catch (err) {
    setStatus(`没放进去：${err.message}`, true);
  }
});

function paraAt(y) {
  const ps = [...draft.querySelectorAll('p')];
  for (let i = 0; i < ps.length; i++) {
    const r = ps[i].getBoundingClientRect();
    if (y < r.bottom) return i;
  }
  return Math.max(0, ps.length - 1);
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result));
    fr.onerror = () => reject(new Error('读文件失败'));
    fr.readAsDataURL(file);
  });
}

let dragInfo = null;

function onPhotoDown(e) {
  const span = e.currentTarget;
  if (!state || state.phase !== 'working') return;
  e.preventDefault();
  e.stopPropagation();
  span.setPointerCapture?.(e.pointerId);
  dragInfo = {
    span,
    startX: e.clientX,
    startY: e.clientY,
    moved: false,
    base: span.getBoundingClientRect(),
  };
  span.addEventListener('pointermove', onPhotoMove);
  span.addEventListener('pointerup', onPhotoUp, { once: true });
}

function onPhotoMove(e) {
  if (!dragInfo) return;
  const dx = e.clientX - dragInfo.startX;
  const dy = e.clientY - dragInfo.startY;
  if (!dragInfo.moved && Math.hypot(dx, dy) > 6) {
    dragInfo.moved = true;
    dragInfo.span.classList.add('is-dragging');
  }
  if (dragInfo.moved) {
    dragInfo.span.style.transform = `translate(${dx}px, ${dy}px)`;
  }
}

async function onPhotoUp(e) {
  if (!dragInfo) return;
  const { span, moved } = dragInfo;
  span.removeEventListener('pointermove', onPhotoMove);
  span.style.transform = '';
  span.classList.remove('is-dragging');
  dragInfo = null;
  if (!moved) return;

  const para = paraAt(e.clientY);
  const sheetRect = $('sheet').getBoundingClientRect();
  const side = e.clientX < sheetRect.left + sheetRect.width / 2 ? 'left' : 'right';
  try {
    const { ok, data } = await api('/api/image/place', {
      id: span.dataset.id,
      pos: `p:${para};side:${side}`,
    });
    if (!ok) throw new Error(data.error ?? 'move failed');
    await refresh();
    setStatus('挪好了');
  } catch (err) {
    setStatus(`没挪成：${err.message}`, true);
  }
}

function openFrames(span, img) {
  selectedPhoto = img;
  const r = span.getBoundingClientRect();
  frames.hidden = false;
  const w = frames.offsetWidth || 260;
  frames.style.left = `${Math.min(window.innerWidth - w - 12, Math.max(12, r.left))}px`;
  frames.style.top = `${Math.min(window.innerHeight - 90, r.bottom + 8)}px`;
}

function hideFrames() {
  frames.hidden = true;
  selectedPhoto = null;
}

frames.addEventListener('click', async (e) => {
  if (!selectedPhoto) return;

  // 删掉这一张：删的是文档里的图片块
  if (e.target.closest('button[data-act="delete"]')) {
    try {
      const { ok, data } = await api('/api/image/delete', { id: selectedPhoto.id });
      if (!ok) throw new Error(data.error ?? 'delete failed');
      hideFrames();
      await refresh();
      setStatus('这张删掉了');
    } catch (err) {
      setStatus(`没删成：${err.message}`, true);
    }
    return;
  }

  // 大小：每次一档
  const zoom = e.target.closest('button[data-act="zoom-in"], button[data-act="zoom-out"]');
  if (zoom) {
    const cur = Number(selectedPhoto.size ?? 100);
    let i = SIZES.indexOf(cur);
    if (i < 0) i = SIZES.indexOf(100);
    i = Math.min(SIZES.length - 1, Math.max(0, i + (zoom.dataset.act === 'zoom-in' ? 1 : -1)));
    await patchPhoto({ size: SIZES[i] }, `大小 ${SIZES[i]}%`);
    return;
  }

  // 角度：每次 15°
  if (e.target.closest('button[data-act="rotate"]')) {
    const next = ((Number(selectedPhoto.rot ?? 0) + 15) % 360 + 360) % 360;
    await patchPhoto({ rot: next }, `转了 ${next}°`);
    return;
  }

  const btn = e.target.closest('button[data-frame]');
  if (!btn) return;
  const frame = btn.dataset.frame;
  const { para, side } = parsePos(selectedPhoto.pos);
  await patchPhoto({ pos: `p:${para};side:${side}`, frame }, frame ? '换好框了' : '去掉框了');
});

/** 只改属性（大小/角度/框/位置），不用 updateBlock 改这张图。 */
async function patchPhoto(patch, okText) {
  try {
    const { ok, data } = await api('/api/image/place', { id: selectedPhoto.id, ...patch });
    if (!ok) throw new Error(data.error ?? 'update failed');
    const keepId = selectedPhoto.id;
    await refresh();
    hideFrames();
    setStatus(okText);
    // 面板关掉后停在原处，方便连着点
    const span = draft.querySelector(`.photo[data-id="${keepId}"]`);
    if (span) {
      selectedPhoto = (state?.images ?? []).find((x) => x.id === keepId) ?? null;
      if (selectedPhoto) openFrames(span, selectedPhoto);
    }
  } catch (err) {
    setStatus(`没改成：${err.message}`, true);
  }
}

document.addEventListener('pointerdown', (e) => {
  if (!frames.hidden && !frames.contains(e.target) && !e.target.closest('.photo')) hideFrames();
});

/* ---------- 仓库 ---------- */

async function openHistory() {
  history.hidden = false;
  historyBody.innerHTML = '<div class="history__empty">翻一翻…</div>';
  const { ok, data } = await api('/api/history');
  if (!ok) {
    historyBody.innerHTML = `<div class="history__empty">打不开：${data.error ?? ''}</div>`;
    return;
  }
  if (!data.items.length) {
    historyBody.innerHTML = '<div class="history__empty">仓库还是空的。下班后会有一张卡。</div>';
    return;
  }
  historyBody.innerHTML = '';
  for (const it of data.items) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'history__item';
    b.innerHTML = `<span>${it.label}</span><span>第 ${it.version} 版</span>`;
    b.addEventListener('click', () => void openCard(it.date));
    historyBody.append(b);
  }
}

async function openCard(date) {
  const { ok, data } = await api(`/api/history/card?date=${encodeURIComponent(date)}`);
  if (!ok) {
    historyBody.innerHTML = '<div class="history__empty">没有这一天的卡片</div>';
    return;
  }
  historyBody.innerHTML = `
    <article class="history__card">
      <h3>${data.label} · ${data.title}</h3>
      <p>${escapeHtml(data.summary)}</p>
      <p>${escapeHtml(data.carry)}</p>
      <button class="history__back" type="button">← 回列表</button>
    </article>`;
  historyBody.querySelector('.history__back').addEventListener('click', () => void openHistory());
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

barn.addEventListener('click', () => void openHistory());
$('historyClose').addEventListener('click', () => {
  history.hidden = true;
});
history.addEventListener('click', (e) => {
  if (e.target === history) history.hidden = true;
});

/* ---------- 输入 / 计时 ---------- */

draft.addEventListener('input', () => {
  schedule();
});
draft.addEventListener('blur', flush);

document.addEventListener('visibilitychange', () => {
  if (document.hidden) void flush();
  else void poll();
});
window.addEventListener('beforeunload', () => {
  if (!dirty || draft.hidden) return;
  navigator.sendBeacon?.(
    '/api/day',
    new Blob([JSON.stringify({ date: dateParam ?? undefined, text: serialize() })], { type: 'application/json' }),
  );
});
window.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    void flush();
  }
  if (e.key === 'Escape') {
    history.hidden = true;
    hideFrames();
  }
});

function fmt(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const p = (n) => String(n).padStart(2, '0');
  return `${p(Math.floor(s / 3600))}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`;
}

function msToMidnight() {
  const n = new Date();
  const next = new Date(n.getFullYear(), n.getMonth(), n.getDate() + 1, 0, 0, 0, 0);
  return next.getTime() - n.getTime();
}

function startCountdown() {
  stopCountdown();
  const paint = () => {
    countdownEl.textContent = `距离明天 ${fmt(msToMidnight())}`;
  };
  paint();
  tickTimer = window.setInterval(paint, 1000);
}

function stopCountdown() {
  if (tickTimer) window.clearInterval(tickTimer);
  tickTimer = 0;
}

window.setInterval(poll, 15000);

// 窗口变宽变窄，图片的外接矩形要重算（文字让位的范围跟着变）
let relayoutTimer = 0;
window.addEventListener('resize', () => {
  window.clearTimeout(relayoutTimer);
  relayoutTimer = window.setTimeout(layoutAllPhotos, 150);
});

refresh().catch((e) => setStatus(`载入失败：${e.message}`, true));
