// DouBear：小镇五态 + 纸页书写 + 摆图。
// 图在 #photos 里绝对定位，可以互相叠。后拖的盖住先拖的。
// 文字不环绕：图盖住的横线整行让开，只把字挤到上面和下面。左右移动不改行距。
const $ = (id) => document.getElementById(id);

const dateEl = $('date');
const sticker = $('startSticker');
const draft = $('draft');
const photos = $('photos');
const rest = $('rest');
const clockout = $('clockout');
const overtime = $('overtime');
const pendingNote = $('pendingNote');
const countdownEl = $('countdown');
const bear = $('bear');
const barn = $('barn');
const scene = $('scene');
const frames = $('frames');
const menu = $('lineMenu');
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

const FRAME_ASPECT = 1448 / 1086;
const SIZES = [70, 85, 100, 120, 140, 170];
const CHECK_OFF = '\u2610'; // ☐
const CHECK_ON = '\u2611'; // ☑
const HEAD = '\u2756'; // ❖ 标题用的小图标

const dateParam = new URLSearchParams(location.search).get('date');
const q = () => (dateParam ? `?date=${encodeURIComponent(dateParam)}` : '');

let state = null;
let dirty = false;
let saving = false;
let saveTimer = 0;
let tickTimer = 0;
let selectedPhoto = null;
let dragging = null;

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

function parsePos(pos) {
  const m = /p:(\d+);side:(left|right)/.exec(pos ?? '');
  return { para: m ? Number(m[1]) : 0, side: m && m[2] === 'left' ? 'left' : 'right' };
}

/* ---------------- 正文渲染 ---------------- */

function assetUrl(asset) {
  return `/asset/${encodeURIComponent(asset.replace(/^assets\//, ''))}`;
}

function makeMarker(kind) {
  const s = document.createElement('span');
  s.className = `marker marker--${kind}`;
  s.contentEditable = 'false';
  if (kind === 'check') {
    const stop = (e) => {
      e.preventDefault();
      e.stopPropagation();
    };
    s.addEventListener('mousedown', stop);
    s.addEventListener('pointerdown', stop);
    s.addEventListener('click', (e) => {
      stop(e);
      const p = s.closest('p');
      if (!p || p.dataset.check === undefined) return;
      p.dataset.check = p.dataset.check === '1' ? '0' : '1';
      schedule();
    });
  }
  return s;
}

/** 把一行原文拆成：勾选前缀 / 标题前缀 / 正文。 */
function parseLine(raw) {
  let text = raw;
  let check = null;
  let head = false;
  const cm = /^([\u2610\u2611])\s?/.exec(text);
  if (cm) {
    check = cm[1] === CHECK_ON;
    text = text.slice(cm[0].length);
  }
  if (text.startsWith(HEAD)) {
    head = true;
    text = text.slice(HEAD.length);
  }
  return { text, check, head };
}

function renderDraft(text, images, marks) {
  const lines = (text ?? '').split('\n');
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
  if (!lines.length) lines.push('');

  const hlByLine = (marks && marks.hl) || {};
  draft.textContent = '';

  lines.forEach((raw, i) => {
    const { text: body, check, head } = parseLine(raw);
    const p = document.createElement('p');
    p.dataset.line = String(i);
    if (check !== null) p.dataset.check = check ? '1' : '0';
    if (head) p.dataset.head = '1';
    if (check !== null) p.append(makeMarker('check'));
    if (head) p.append(makeMarker('head'));

    const ranges = Array.isArray(hlByLine[i]) ? hlByLine[i] : [];
    if (ranges.length && body) {
      let cursor = 0;
      ranges
        .filter((r) => Array.isArray(r) && r[1] > r[0])
        .sort((a, b) => a[0] - b[0])
        .forEach(([s, e]) => {
          if (s > cursor) p.append(document.createTextNode(body.slice(cursor, s)));
          const mark = document.createElement('mark');
          mark.className = 'hl';
          mark.textContent = body.slice(s, e);
          p.append(mark);
          cursor = e;
        });
      if (cursor < body.length) p.append(document.createTextNode(body.slice(cursor)));
    } else {
      p.append(document.createTextNode(body));
    }
    draft.append(p);
  });

  // 末尾留一行空白，方便在最后一行下面直接双击写
  const tail = document.createElement('p');
  tail.dataset.line = 'tail';
  tail.append(document.createElement('br'));
  draft.append(tail);

  // 图片在正文外面。正文里只留看不见的让位块。
  photos.textContent = '';
  for (const im of images ?? []) {
    const span = photoEl(im);
    photos.append(span);
    layoutPhoto(span);
  }
  syncPhotoLayer();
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

const LINE = 56;
let gapFrame = 0;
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

function afterGhosts(p) {
  return p.firstChild;
}

/** 有字、勾选或标题的行，图不能占。回车留的空行不算有文字。 */
function lineHasWriting(p) {
  if (!p || p.dataset.line === 'tail') return false;
  if (p.dataset.check !== undefined || p.dataset.head === '1') return true;
  if (p.querySelector('mark.hl')) return true;
  return lineText(p).trim().length > 0;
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
/* ---------------- 序列化 ---------------- */

function lineText(p) {
  let s = '';
  const walk = (node) => {
    node.childNodes.forEach((n) => {
      if (n.nodeType === Node.TEXT_NODE) s += n.textContent;
      else if (n.nodeName === 'MARK') walk(n);
    });
  };
  walk(p);
  return s.replace(/\u00a0/g, ' ').replace(/\n+$/, '');
}

function serialize() {
  const paras = [...draft.querySelectorAll('p[data-line]')];
  const lines = [];
  const hl = {};
  paras.forEach((p, i) => {
    let text = lineText(p);
    // 末行哨兵：完全空且没有标记就跳过（除非它是唯一一行）
    const hasCheck = p.dataset.check !== undefined;
    const hasHead = p.dataset.head === '1';
    if (!text && !hasCheck && !hasHead && i === paras.length - 1) return;

    // 高亮范围：按文本节点数格子
    const ranges = [];
    let cursor = 0;
    p.childNodes.forEach((n) => {
      if (n.nodeType === Node.TEXT_NODE) {
        cursor += n.textContent.length;
      } else if (n.nodeName === 'MARK') {
        const len = n.textContent.length;
        if (len) ranges.push([cursor, cursor + len]);
        cursor += len;
      } else if (n.nodeName === 'BR') {
        cursor += 0;
      }
    });
    if (ranges.length) hl[i] = ranges;

    let prefix = '';
    if (hasCheck) prefix += (p.dataset.check === '1' ? CHECK_ON : CHECK_OFF) + ' ';
    if (hasHead) prefix += HEAD;
    lines.push(prefix + text);
  });
  return { text: lines.join('\n'), marks: { v: 1, hl } };
}

/* ---------------- 状态 ---------------- */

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
  photos.hidden = !isWorking;
  rest.hidden = !isResting;
  clockout.hidden = !s.canClockout;
  overtime.hidden = !s.canOvertime;
  pendingNote.hidden = phase !== 'clockout_pending';
  bear.src = POSES[phase] ?? POSES.not_started;

  if (isWorking) {
    if (!dirty) renderDraft(s.draft, s.images, s.marks);
  }
  if (isResting) startCountdown();
  else stopCountdown();
  hideFrames();
  hideMenu();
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
    /* 忽略 */
  }
}

/* ---------------- 保存 ---------------- */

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
    const { text, marks } = serialize();
    const { ok, data } = await api('/api/day', { date: dateParam ?? undefined, text, marks });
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

/* ---------------- 动作 ---------------- */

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

/* ---------------- 纸页书写 ---------------- */

/** 光标所在的段落；不在段落里返回 null。 */
function caretPara(sel) {
  const range = sel.getRangeAt(0);
  let p = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentNode;
  while (p && p !== draft && p.nodeName !== 'P') p = p.parentNode;
  return p && p !== draft ? p : null;
}

function checkMarkerOf(p) {
  return p.querySelector('.marker--check');
}

/** 光标到这一行行首之间的字。方框和标题图标不算字。 */
function textBeforeCaret(p, range) {
  const r = document.createRange();
  r.selectNodeContents(p);
  r.setEnd(range.startContainer, range.startOffset);
  return r.toString().replace(/\u00a0/g, ' ');
}

/** 光标在方框之后（含紧贴方框右侧）。 */
function caretAfterCheck(p, range) {
  const m = checkMarkerOf(p);
  if (!m) return false;
  const at = document.createRange();
  at.setStartAfter(m);
  at.collapse(true);
  return range.compareBoundaryPoints(Range.START_TO_START, at) >= 0;
}

/** 光标在方框之前（含行首）。 */
function caretBeforeCheck(p, range) {
  const m = checkMarkerOf(p);
  if (!m) return false;
  const at = document.createRange();
  at.setStartBefore(m);
  at.collapse(true);
  return range.compareBoundaryPoints(Range.START_TO_START, at) <= 0;
}

/** 去掉一行的方框。行里没有字时补一个换行占位，行高不变。 */
function dropCheck(p) {
  delete p.dataset.check;
  checkMarkerOf(p)?.remove();
  if (!lineText(p) && !p.querySelector('br, mark')) p.append(document.createElement('br'));
}

function placeCaret(node, offset) {
  const sel = window.getSelection();
  const r = document.createRange();
  r.setStart(node, offset);
  r.collapse(true);
  sel.removeAllRanges();
  sel.addRange(r);
}

// 回车：从光标处拆开。勾选行按笔记本习惯：下一行带一个未勾的空方框；只有空方框时回车把方框去掉。
draft.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
  if (!state || state.phase !== 'working') return;
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return;
  if (!sel.isCollapsed) sel.getRangeAt(0).deleteContents();
  const live = sel.getRangeAt(0);
  const p = caretPara(sel);
  if (!p) return;
  e.preventDefault();

  const hasCheck = p.dataset.check !== undefined;

  // 只有空方框、没有字：回车去掉方框，变成普通空行，不再多出一行。
  if (hasCheck && !lineText(p).trim()) {
    dropCheck(p);
    placeCaret(p, 0);
    schedule();
    relayoutGaps();
    return;
  }

  // 有字的勾选行，光标在方框之后：新行带一个未勾的空方框（已勾、标题都不继承）。
  const carryCheck = hasCheck && caretAfterCheck(p, live);

  const after = document.createRange();
  after.selectNodeContents(p);
  after.setStart(live.startContainer, live.startOffset);
  const frag = after.extractContents();
  [...frag.querySelectorAll('.marker')].forEach((m) => p.insertBefore(m, p.firstChild));

  const np = document.createElement('p');
  np.dataset.line = String(Date.now());
  let newCheck = null;
  if (carryCheck) {
    np.dataset.check = '0';
    newCheck = makeMarker('check');
    np.append(newCheck);
  }
  if (!frag.textContent && !frag.querySelector('mark')) np.append(document.createElement('br'));
  else np.append(frag);
  if (!lineText(p) && !p.querySelector('br, mark')) p.append(document.createElement('br'));
  p.after(np);

  const caret = document.createRange();
  if (newCheck) caret.setStartAfter(newCheck);
  else caret.setStart(np, 0);
  caret.collapse(true);
  sel.removeAllRanges();
  sel.addRange(caret);
  schedule();
  relayoutGaps();
});

// 退格：光标在方框和第一个字之间，只去掉方框，字一个不动。
draft.addEventListener('keydown', (e) => {
  if (e.key !== 'Backspace' || e.isComposing) return;
  if (!state || state.phase !== 'working') return;
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || !sel.isCollapsed) return;
  const p = caretPara(sel);
  if (!p || p.dataset.check === undefined) return;
  const range = sel.getRangeAt(0);
  if (!caretAfterCheck(p, range) || textBeforeCaret(p, range).trim() !== '') return;
  e.preventDefault();
  dropCheck(p);
  placeCaret(p, 0);
  schedule();
  relayoutGaps();
});

// 删除：光标在方框前面，只去掉方框，字一个不动。
draft.addEventListener('keydown', (e) => {
  if (e.key !== 'Delete' || e.isComposing) return;
  if (!state || state.phase !== 'working') return;
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || !sel.isCollapsed) return;
  const p = caretPara(sel);
  if (!p || p.dataset.check === undefined) return;
  const range = sel.getRangeAt(0);
  if (!caretBeforeCheck(p, range) || textBeforeCaret(p, range).trim() !== '') return;
  e.preventDefault();
  dropCheck(p);
  placeCaret(p, 0);
  schedule();
  relayoutGaps();
});

// 双击空白也能落光标：整块纸面都可点
draft.addEventListener('dblclick', (e) => {
  if (e.target.closest('.photo')) return;
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return;
  const r = sel.getRangeAt(0);
  if (!draft.contains(r.startContainer)) {
    const p = draft.querySelector('p[data-line]');
    if (!p) return;
    const range = document.createRange();
    range.selectNodeContents(p);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
  }
});

// 右键：只有三项
draft.addEventListener('contextmenu', (e) => {
  if (!state || state.phase !== 'working') return;
  const p = e.target.closest('p[data-line]');
  if (!p) return;
  e.preventDefault();
  openMenuAt(p, e.clientX, e.clientY);
});

function openMenuAt(p, x, y) {
  menu.hidden = false;
  menu.dataset.line = p.dataset.line;
  menu.style.left = `${Math.min(window.innerWidth - 150, x)}px`;
  menu.style.top = `${Math.min(window.innerHeight - 130, y)}px`;
  menu.querySelector('[data-act="check"]').textContent = p.dataset.check === '1' ? '取消勾选' : '勾选';
  menu.querySelector('[data-act="head"]').textContent = p.dataset.head === '1' ? '取消标题' : '设为标题';
  menu.querySelector('[data-act="hl"]').textContent = '马克笔';
}

function hideMenu() {
  menu.hidden = true;
}

menu.addEventListener('mousedown', (e) => e.preventDefault()); // 别让选区丢掉

menu.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-act]');
  if (!btn) return;
  const p = draft.querySelector(`p[data-line="${menu.dataset.line}"]`);
  if (!p) return;
  const act = btn.dataset.act;

  // 勾选：菜单管“有没有方框”，方框自己管“勾不勾”。方框要排在让位块后面，不然字会钻回图下。
  if (act === 'check') {
    if (p.dataset.check === undefined) {
      p.dataset.check = '0';
      p.insertBefore(makeMarker('check'), afterGhosts(p));
    } else {
      delete p.dataset.check;
      p.querySelector('.marker--check')?.remove();
    }
    hideMenu();
    schedule();
    return;
  }

  // 标题：这一行变大加粗，行首加一个固定小图标
  if (act === 'head') {
    if (p.dataset.head === '1') {
      delete p.dataset.head;
      p.querySelector('.marker--head')?.remove();
    } else {
      p.dataset.head = '1';
      const anchor = afterGhosts(p);
      const first = anchor && anchor.classList?.contains('marker--check') ? anchor : null;
      if (first) first.after(makeMarker('head'));
      else p.insertBefore(makeMarker('head'), anchor);
    }
    hideMenu();
    schedule();
    return;
  }

  // 马克笔：只加；取消马克笔：只减
  if (act === 'hl') {
    applyHighlight(p);
    hideMenu();
    schedule();
    return;
  }
  if (act === 'unhl') {
    clearHighlight(p);
    hideMenu();
    schedule();
  }
});
/** 马克笔：只给选中的字加暖色；已经标过的不重复包。 */
function applyHighlight(p) {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return;
  const range = sel.getRangeAt(0);
  if (range.collapsed || !p.contains(range.commonAncestorContainer)) {
    setStatus('先选一段字', true);
    return;
  }
  if ([...p.querySelectorAll('mark.hl')].some((m) => m.contains(range.startContainer) && m.contains(range.endContainer))) {
    return; // 已标过，不叠加
  }
  const frag = range.extractContents();
  const mark = document.createElement('mark');
  mark.className = 'hl';
  mark.append(frag);
  range.insertNode(mark);
  p.normalize();
}

/** 取消马克笔：只去掉选区里的颜色；没选中就什么都不做。 */
function clearHighlight(p) {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return;
  const range = sel.getRangeAt(0);
  if (range.collapsed || !p.contains(range.commonAncestorContainer)) return;
  const frag = range.extractContents();
  frag.querySelectorAll('mark.hl').forEach((m) => {
    const parent = m.parentNode;
    while (m.firstChild) parent.insertBefore(m.firstChild, m);
    parent.removeChild(m);
  });
  range.insertNode(frag);
  p.normalize();
}
document.addEventListener('pointerdown', (e) => {
  if (!menu.hidden && !menu.contains(e.target)) hideMenu();
  if (!frames.hidden && !frames.contains(e.target) && !e.target.closest('.photo')) hideFrames();
});

/* ---------------- 图片：拖动 / 相框 / 大小 / 角度 ---------------- */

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
    const { ok, data } = await api('/api/image/place', { id: selectedPhoto.id, ...patch });
    if (!ok) throw new Error(data.error ?? 'update failed');
    const keepId = selectedPhoto.id;
    await refresh();
    setStatus(okText);
    const span = draft.querySelector(`.photo[data-id="${keepId}"]`);
    if (span) {
      selectedPhoto = (state?.images ?? []).find((x) => x.id === keepId) ?? null;
      if (selectedPhoto) openFrames(span, selectedPhoto);
    }
  } catch (err) {
    setStatus(`没改成：${err.message}`, true);
  }
}

function onPhotoDown(e) {
  const span = e.currentTarget;
  if (!state || state.phase !== 'working') return;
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
    const { ok, data } = await api('/api/image/move', {
      id: span.dataset.id,
      x: Number(span.dataset.lx),
      y: Number(span.dataset.ly),
      order: Number(span.dataset.z),
    });
    if (!ok) throw new Error(data.error ?? 'move failed');
    span.dataset.x = span.dataset.lx;
    span.dataset.y = span.dataset.ly;
    setStatus('摆好了');
  } catch (err) {
    setStatus(`没摆成：${err.message}`, true);
  }
}

/* ---------------- 仓库 ---------------- */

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

/* ---------------- 拖入图片 / 计时 ---------------- */

draft.addEventListener('dragover', (e) => {
  if (!state || state.phase !== 'working') return;
  e.preventDefault();
  dropHint.hidden = false;
});

draft.addEventListener('dragleave', () => {
  dropHint.hidden = true;
});

draft.addEventListener('drop', async (e) => {
  dropHint.hidden = true;
  if (!state || state.phase !== 'working') return;
  const file = [...(e.dataTransfer?.files ?? [])].find((f) => f.type.startsWith('image/'));
  if (!file) return;
  e.preventDefault();

  const rect = draft.getBoundingClientRect();
  const x = Math.max(0, e.clientX - rect.left - 60);
  const y = Math.max(0, e.clientY - rect.top - 40);
  const data = await fileToBase64(file);
  setStatus('上传中…', true);
  try {
    const r = await api('/api/image', {
      date: dateParam ?? undefined,
      name: file.name,
      data,
      x,
      y,
    });
    if (!r.ok) throw new Error(r.data.error ?? 'upload failed');
    await refresh();
    setStatus('图放好了');
  } catch (err) {
    setStatus(`没放进去：${err.message}`, true);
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

draft.addEventListener('input', () => {
  schedule();
  relayoutGaps();
});
draft.addEventListener('blur', () => void flush());

document.addEventListener('visibilitychange', () => {
  if (document.hidden) void flush();
  else void poll();
});
window.addEventListener('beforeunload', () => {
  if (!dirty || draft.hidden) return;
  const { text, marks } = serialize();
  navigator.sendBeacon?.(
    '/api/day',
    new Blob([JSON.stringify({ date: dateParam ?? undefined, text, marks })], { type: 'application/json' }),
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
    hideMenu();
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

let relayoutTimer = 0;
window.addEventListener('resize', () => {
  window.clearTimeout(relayoutTimer);
  relayoutTimer = window.setTimeout(layoutAllPhotos, 150);
});

// 调试：?debug=1 时把测量值画在页面上
function debugPanel() {
  if (new URLSearchParams(location.search).get('debug') !== '1') return;
  const dRect = draft.getBoundingClientRect();
  const rows = [...draft.querySelectorAll('p')].map(
    (p) => `${p.dataset.line}: L${p.offsetLeft} W${p.offsetWidth}`,
  );
  const photosDebug = [...photos.querySelectorAll('.photo')].map((s) => {
    const r = s.getBoundingClientRect();
    return `photo x=${s.dataset.lx} y=${s.dataset.ly} z=${s.dataset.z} top=${Math.round(r.top - dRect.top)}`;
  });
  const box = document.createElement('pre');
  box.style.cssText =
    'position:fixed;left:8px;bottom:8px;z-index:99;background:#fff;color:#000;font:11px/1.4 monospace;padding:6px;max-width:92vw;white-space:pre-wrap';
  box.textContent = [`draft.w=${draft.clientWidth} dLeft=${Math.round(dRect.left)}`, ...rows.slice(0, 4), ...photosDebug].join('\n');
  document.body.append(box);
}
setTimeout(debugPanel, 1200);

refresh().catch((e) => setStatus(`载入失败：${e.message}`, true));
