// 单击小熊，它肚子上的口袋里探出一张小纸，拖小纸拉出便利贴；拖熊本体是移动；双击打开小镇。
const pet = document.getElementById('pet');
const bear = pet.querySelector('img');
const cue = document.getElementById('noteCue');
const newNote = document.getElementById('newNote');
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
let down = null;
let moved = false;
let selected = false;
let noteDown = null;
// 手感参数来自 feel.json；每次选中时重新取，改完不用重启。
let feel = { pull: { popDistance: 72 }, bear: { lean: 7, stretch: 0.07, popMs: 520, gulpMs: 460, gulpSquash: 0.14 } };

function setSelected(value) {
  selected = value;
  pet.classList.toggle('is-selected', value);
  cue.hidden = !value;
  if (value) window.doubear?.feel?.().then(next => { if (next?.pull && next?.bear) feel = next; }, () => {});
  window.doubear?.select(value);
}
window.doubear?.onClearSelection(() => setSelected(false));
// 小纸预告下一张贴的颜色；拉出时把它在屏幕上的位置交给动画层。
window.doubear?.onCueColor(color => { if (/^#[0-9a-f]{6}$/i.test(color)) newNote.style.setProperty('--cue-paper', color); });

/* ---- 小熊的形变反馈：只对现有这张图做拉扯、回弹、压扁 ---- */
let bearMotion = null;
let bearKind = '';
function bearPlay(frames, duration, kind = '') {
  stopIdle();
  endTurn();
  bearMotion?.cancel();
  bear.style.transform = '';
  if (reduced) return;
  bearKind = kind;
  bearMotion = bear.animate(frames, { duration, easing: 'ease-out' });
}
/** 别的形变（扯、弹、吞、点头）还在做时，键盘的轻颤让路。 */
function bearBusy() {
  return !!bear.style.transform || (bearMotion?.playState === 'running' && bearKind !== 'tick');
}
/** 纸还卡在手里：身体朝拖动方向被扯歪、略拉长。t 为 0–1 的绷紧程度。 */
function bearTug(dx, dy, t) {
  if (reduced) return;
  const dist = Math.hypot(dx, dy) || 1;
  const { lean, stretch } = feel.bear;
  const ux = dx / dist, uy = dy / dist;
  stopIdle();
  endTurn();
  bearMotion?.cancel();
  bear.style.transform = `rotate(${lean * t * ux}deg) scale(${1 + stretch * t * Math.abs(ux)}, ${1 + stretch * t * (uy < 0 ? -uy : uy * -0.5)})`;
}
/** 啵：纸脱手，身体向反方向弹回，晃两下。 */
function bearPop(dx) {
  const { lean, stretch, popMs } = feel.bear;
  const side = dx >= 0 ? 1 : -1;
  const from = bear.style.transform || 'none';
  bearPlay([
    { transform: from },
    { transform: `rotate(${-lean * 0.7 * side}deg) scale(${1 - stretch}, ${1 + stretch * 0.8})`, offset: 0.22 },
    { transform: `rotate(${lean * 0.35 * side}deg) scale(${1 + stretch * 0.5}, ${1 - stretch * 0.4})`, offset: 0.48 },
    { transform: `rotate(${-lean * 0.12 * side}deg) scale(${1 - stretch * 0.2}, ${1 + stretch * 0.2})`, offset: 0.74 },
    { transform: 'none' },
  ], popMs);
}
/** 纸钻回来：被压扁一下再弹起。 */
function bearGulp() {
  const { gulpSquash: g, gulpMs } = feel.bear;
  bearPlay([
    { transform: 'none' },
    { transform: `scale(${1 + g}, ${1 - g})`, offset: 0.2 },
    { transform: `scale(${1 - g * 0.55}, ${1 + g * 0.6})`, offset: 0.48 },
    { transform: `scale(${1 + g * 0.2}, ${1 - g * 0.2})`, offset: 0.74 },
    { transform: 'none' },
  ], gulpMs);
}
/* ---- 键盘和鼠标：每按一下轻轻一颤（最快 0.2 秒一次），停够 8 秒再打字点一下头 ---- */
const keyCount = document.getElementById('keyCount');
const keyNum = document.getElementById('keyNum');
let tickSide = 1;
function bearTick() {
  if (bearBusy() || idleRun) return; // 逐帧在播或正淡回：这一下不颤，免得把淡回打断成硬切
  tickSide = -tickSide;
  // 幅度在 feel.json 的 bear.tickTilt（歪几度）、tickSquash（压扁多少）；用户 11-25 要再大一点更可爱。
  const { tickTilt = 1.6, tickSquash = 0.028 } = feel.bear;
  bearPlay([
    { transform: 'none' },
    { transform: `rotate(${tickTilt * tickSide}deg) scale(${1 + tickSquash * 0.8}, ${1 - tickSquash})`, offset: 0.35 },
    { transform: 'none' },
  ], 180, 'tick');
}
function bearNod() {
  if (bearBusy() || idleRun) return;
  bearPlay([
    { transform: 'none' },
    { transform: 'rotate(-2.5deg) scale(1.02, .94)', offset: 0.3 },
    { transform: 'rotate(1deg) scale(.99, 1.025)', offset: 0.62 },
    { transform: 'none' },
  ], 420, 'nod');
}

/* ---- 双击（开关小镇窗口）：熊按 3D 方式转到背面，停一下，再转回来 ----
   用一张背面图（assets/bear/pose/back.png，背上露出粉色 7 字尾巴）：静止图转到侧面看不见时换成背面图，再转出来；回来同理。
   背面图还没有时不转（用户 11-25：转身要用背面图）。 */
const FRONT = bear.getAttribute('src');
const BACK = 'assets/bear/pose/back.png';
let backReady = null; // Promise<boolean>：背面图读得出来没有
let turn = null; // 正在转：{ cancelled }
function loadBack() {
  backReady ??= new Promise(resolve => {
    const img = new Image();
    img.onload = () => img.decode().then(() => resolve(true), () => resolve(true));
    img.onerror = () => resolve(false);
    img.src = BACK;
  });
  return backReady;
}
/** 别的形变要来、被拖走：立刻转回正面。 */
function endTurn() {
  if (!turn) return;
  turn.cancelled = true;
  turn = null;
  if (bearKind === 'turn') bearMotion?.cancel();
  bear.src = FRONT;
  document.body.classList.remove('is-turned');
}
async function bearTurn() {
  if (reduced || !(await loadBack())) return;
  if (down || noteDown) return;
  stopIdle(); endTurn(); bearMotion?.cancel(); bear.style.transform = '';
  const t = { cancelled: false };
  turn = t;
  const { turnMs = 170, turnHoldMs = 900 } = feel.bear;
  const step = (frames, ms, easing) => {
    bearKind = 'turn';
    bearMotion = bear.animate(frames, { duration: ms, easing });
    return bearMotion.finished.then(() => !t.cancelled, () => false);
  };
  const spin = (from, to, easing) => step([{ transform: `perspective(700px) rotateY(${from}deg)` }, { transform: `perspective(700px) rotateY(${to}deg)` }], turnMs, easing);
  if (!await spin(0, 90, 'ease-in')) return;
  bear.src = BACK; document.body.classList.add('is-turned');
  if (!await spin(-90, 0, 'ease-out')) return;
  if (!await step([{ transform: 'none' }, { transform: 'none' }], turnHoldMs, 'linear')) return;
  if (!await spin(0, 90, 'ease-in')) return;
  bear.src = FRONT; document.body.classList.remove('is-turned');
  if (!await spin(-90, 0, 'ease-out')) return;
  turn = null;
}

/* ---- 拖着熊走：身子顺着拖的方向斜过去（被提着走，脚落在后面），往上拖拉长一点、往下拖压一点；松手落地压扁一下 ----
   只用形变；之后有了侧身、背面的图再换图（见《柒豆熊IP-设计记录》第 10 节）。 */
let lean = null; // { x, y, at, vx, vy, angle, av, sy, sv, last, raf }
function leanStart(event) {
  if (reduced) return;
  stopIdle(); endTurn(); bearMotion?.cancel();
  const now = performance.now();
  lean = { x: event.screenX, y: event.screenY, at: now, vx: 0, vy: 0, angle: 0, av: 0, sy: 0, sv: 0, last: now, raf: 0 };
  lean.raf = requestAnimationFrame(leanStep);
}
function leanMove(event) {
  const d = lean;
  if (!d) return;
  const now = performance.now(), dt = Math.max(8, now - d.at);
  const k = Math.min(1, dt / 70); // 速度平滑一下，手抖不晃
  d.vx += ((event.screenX - d.x) / dt - d.vx) * k;
  d.vy += ((event.screenY - d.y) / dt - d.vy) * k;
  d.x = event.screenX; d.y = event.screenY; d.at = now;
}
function leanStep(now) {
  const d = lean;
  if (!d) return;
  const dt = Math.min(0.05, (now - d.last) / 1000);
  d.last = now;
  if (now - d.at > 40) { const fall = Math.exp(-dt * 9); d.vx *= fall; d.vy *= fall; } // 手停下，速度慢慢归零
  const { dragTilt = 5, dragMaxTilt = 9, dragStretch = 0.045 } = feel.bear;
  const clamp = (v, m) => Math.max(-m, Math.min(m, v));
  const targetAngle = clamp(d.vx * dragTilt, dragMaxTilt);
  const targetSy = clamp(-d.vy * dragStretch, dragStretch);
  // 欠阻尼的弹簧：跟上去时带一点晃。
  d.av += ((targetAngle - d.angle) * 170 - d.av * 13) * dt; d.angle += d.av * dt;
  d.sv += ((targetSy - d.sy) * 170 - d.sv * 13) * dt; d.sy += d.sv * dt;
  bear.style.transform = `rotate(${d.angle.toFixed(2)}deg) scale(${(1 - d.sy * 0.5).toFixed(4)}, ${(1 + d.sy).toFixed(4)})`;
  d.raf = requestAnimationFrame(leanStep);
}
function leanEnd() {
  const d = lean;
  if (!d) return;
  cancelAnimationFrame(d.raf);
  lean = null;
  const { landSquash = 0.06, landMs = 380 } = feel.bear;
  const from = bear.style.transform || 'none';
  bear.style.transform = '';
  bearPlay([
    { transform: from },
    { transform: `rotate(${(-d.angle * 0.3).toFixed(2)}deg) scale(${1 + landSquash}, ${1 - landSquash})`, offset: 0.35 },
    { transform: `scale(${1 - landSquash * 0.3}, ${1 + landSquash * 0.3})`, offset: 0.7 },
    { transform: 'none' },
  ], landMs, 'land');
}

/* ---- 没人碰时偶尔伸个懒腰：逐帧画在静止图上面一层，进出分两步换层（见 fadeTo 上面的说明） ----
   帧由 scripts/bear-frames.py 按静止图校准过（同大小、脚底对齐、同色），见《柒豆熊IP-设计记录》第 8、9 节。
   「没人碰」只算熊本身：碰熊、拉纸、接纸才从头等；用电脑（键盘、鼠标）不重新计时，只要求开始那一刻
   已经停手 quietMs（不在打字中间冒出来）；播的时候一按键、一点鼠标就淡回。 */
const frameLayer = document.getElementById('bearFrames');
const STRETCH = Array.from({ length: 16 }, (_, i) => `assets/bear/stretch/f${String(i + 1).padStart(2, '0')}.png`);
let idleFeel = { firstMs: 60000, minMs: 240000, maxMs: 480000, quietMs: 8000, frameMs: 125, fadeMs: 120 };
let lastInputAt = 0; // 最近一次按键或点鼠标（键盘计数送来的）
let idleTimer = 0;
let idleRun = null; // 正在播或正在淡回：{ timer, fades, ending }
let stretchLoaded = null;

/* 换层不能两层对半交叉淡化：两张都是透明底的熊，中间两层都半透明，叠起来只有约 75% 不透明，
   会透出桌面，熊暗一下（用户 11-25 看出的「开始、结束闪一下」）。所以逐帧层始终在上面，分两步换：
   进——逐帧层先淡进来盖住静止图，再撤掉底下的静止图；出——先把静止图在底下摆回来，再淡走逐帧层。 */
function fadeTo(el, to, ms) {
  const from = Number(getComputedStyle(el).opacity);
  return el.animate([{ opacity: from }, { opacity: to }], { duration: Math.max(1, ms * Math.abs(to - from)), easing: 'linear', fill: 'forwards' });
}
/** 依次做几段淡化（[元素, 目标不透明度]），做完调 done；run 被换掉就不再往下走。 */
function fadeSteps(run, steps, done) {
  const next = () => {
    if (idleRun !== run) return;
    const s = steps.shift();
    if (!s) { done?.(); return; }
    const a = fadeTo(s[0], s[1], idleFeel.fadeMs);
    run.fades.push(a);
    a.onfinish = next;
  };
  next();
}
/** 半路停下的淡化：把当前的不透明度留住，再撤掉动画，下一段从这里接着淡。 */
function freezeFades(run) {
  for (const a of run.fades) { try { a.commitStyles(); } catch { /* 元素已藏起 */ } a.cancel(); }
  run.fades = [];
}
/** 停下逐帧。soft：从当前帧淡回静止图（已经在淡回就让它淡完）；否则立刻换回（马上要做形变时）。 */
function stopIdle(soft = false) {
  const run = idleRun;
  if (!run) return;
  if (soft && run.ending) return;
  clearTimeout(run.timer);
  freezeFades(run);
  if (soft) {
    const end = { timer: 0, fades: [], ending: true, force: run.force };
    idleRun = end;
    fadeSteps(end, [[bear, 1], [frameLayer, 0]], () => stopIdle());
    return;
  }
  idleRun = null;
  frameLayer.hidden = true;
  frameLayer.style.opacity = '';
  bear.style.opacity = '';
}
function idleOk() {
  return !reduced && !document.hidden && !selected && !down && !noteDown && !bearBusy()
    && !pet.classList.contains('is-expecting') && parcel.dataset.phase !== 'installing'
    && Date.now() - lastInputAt >= idleFeel.quietMs;
}
/** force：检核菜单里点的，不看时机（「减少动画」仍然不播）。 */
async function playStretch(force = false) {
  stretchLoaded ??= Promise.all(STRETCH.map(src => { const img = new Image(); img.src = src; return img.decode(); }));
  try { await stretchLoaded; } catch { stretchLoaded = null; return; } // 帧读不出来就不播，静止图照常
  if (reduced) return;
  if (force) { stopIdle(); endTurn(); clearTimeout(idleTimer); bearMotion?.cancel(); bear.style.transform = ''; }
  else if (idleRun || !idleOk()) { scheduleIdle(3000); return; }
  const run = { timer: 0, fades: [], ending: false, force };
  idleRun = run;
  let i = 0;
  frameLayer.src = STRETCH[0];
  frameLayer.style.opacity = '0';
  frameLayer.hidden = false;
  fadeSteps(run, [[frameLayer, 1], [bear, 0]]);
  const step = () => {
    if (idleRun !== run) return;
    i += 1;
    if (i < STRETCH.length) { frameLayer.src = STRETCH[i]; run.timer = setTimeout(step, idleFeel.frameMs); return; }
    stopIdle(true);
    scheduleIdle();
  };
  // 第 1 帧停到两步换层都做完再往下走，免得静止图还没撤完、底下露出它的边。
  run.timer = setTimeout(step, Math.max(idleFeel.frameMs, idleFeel.fadeMs * 2));
}
function scheduleIdle(ms) {
  clearTimeout(idleTimer);
  if (reduced) return;
  const { minMs, maxMs } = idleFeel;
  idleTimer = setTimeout(async () => {
    // 手感参数每次重新取：改 feel.json 保存后，下一次就按新的来。
    const next = await window.doubear?.feel?.().catch(() => null);
    if (next?.idle) idleFeel = next.idle;
    if (idleRun) return;
    if (!idleOk()) { scheduleIdle(3000); return; } // 正在打字、正被碰着：过一会儿再看
    playStretch();
  }, ms ?? minMs + Math.random() * Math.max(0, maxMs - minMs));
}
/** 碰熊、拉纸、接纸：懒腰停下（淡回），从头再等。 */
function idleReset() {
  stopIdle(true);
  scheduleIdle(idleFeel.firstMs);
}

function showKeys(press) {
  if (!press || typeof press !== 'object') return;
  // 用电脑不重新计时；正在伸懒腰时一按就淡回。
  if (press.motion) { lastInputAt = Date.now(); if (idleRun && !idleRun.ending && !idleRun.force) stopIdle(true); } // 检核菜单点的那一下鼠标也会被数进来，不让它打断
  keyCount.hidden = press.running !== true;
  // 如实写全，三位一空（69 423），一眼认得出。
  if (press.running === true && Number.isFinite(press.total)) keyNum.textContent = String(Math.max(0, Math.floor(press.total))).replace(/\B(?=(\d{3})+(?!\d))/g, '\u202f');
  fitKeyCount();
  if (press.motion === 'nod') bearNod();
  else if (press.motion === 'tick') bearTick();
}
/** 数字长了（上百万）牌子装不下：字一点点缩小，直到放得进熊的宽度。 */
let keyDigits = 0;
function fitKeyCount() {
  if (keyCount.hidden || keyCount.textContent.length === keyDigits) return;
  keyDigits = keyCount.textContent.length;
  keyCount.style.fontSize = '';
  for (let i = 0; i < 12 && keyCount.scrollWidth > keyCount.clientWidth + 1; i++) {
    keyCount.style.fontSize = (parseFloat(getComputedStyle(keyCount).fontSize) * 0.92).toFixed(1) + 'px';
  }
}
window.doubear?.onKeys?.(showKeys);
window.doubear?.keysStatus?.().then(showKeys, () => {});

window.doubear?.onReact?.((kind, value) => {
  if (kind === 'stretch') { playStretch(true); return; } // 检核菜单「播一遍」
  idleReset();
  if (kind === 'gulp') { pet.classList.remove('is-expecting'); bearGulp(); }
  else if (kind === 'expect') pet.classList.toggle('is-expecting', value === true);
});

/* ---- 新版的包裹：下载进度、下好了点开才换、刚换上新版的标签 ---- */
const parcel = document.getElementById('parcel');
const petTag = document.getElementById('petTag');
let tagShown = '';
function showUpdate(status) {
  const phase = status?.phase;
  if (phase === 'updated') {
    parcel.hidden = true;
    if (!status.version || tagShown === status.version) return;
    tagShown = status.version;
    petTag.textContent = status.version;
    petTag.classList.remove('is-torn');
    petTag.hidden = false;
    setTimeout(() => petTag.classList.add('is-torn'), 3000);
    setTimeout(() => { petTag.hidden = true; petTag.classList.remove('is-torn'); }, 3800);
    return;
  }
  if (phase !== 'downloading' && phase !== 'ready' && phase !== 'installing') { parcel.hidden = true; return; }
  const wasReady = parcel.dataset.phase === 'ready';
  // 装不了（还有字没保存好）就退回包裹：摇一摇，告诉你这次没换。
  if (phase === 'ready' && parcel.dataset.phase === 'installing') {
    parcel.classList.remove('is-nope'); void parcel.offsetWidth; parcel.classList.add('is-nope');
  }
  parcel.hidden = false;
  if (!(phase === 'ready' && wasReady)) parcel.dataset.phase = phase;
  parcel.style.setProperty('--p', String(Math.max(0, Math.min(1, Number(status.progress) || 0))));
  parcel.setAttribute('aria-label', phase === 'ready' ? `新版 ${status.version}，点开换上` : `新版 ${status.version || ''} 正在下载`);
  parcel.title = phase === 'ready' ? status.version : '';
}
window.doubear?.onUpdate?.(showUpdate);
window.doubear?.updateStatus?.().then(showUpdate, () => {});
parcel.addEventListener('animationend', () => parcel.classList.remove('is-nope'));
parcel.addEventListener('pointerdown', event => event.stopPropagation());
parcel.addEventListener('click', event => {
  event.stopPropagation();
  if (parcel.dataset.phase !== 'ready') return;
  setSelected(false);
  parcel.dataset.phase = 'installing';
  bearGulp();
  window.doubear?.installUpdate?.();
});

function paperOnScreen() {
  const rect = newNote.getBoundingClientRect();
  const width = newNote.offsetWidth, height = newNote.offsetHeight;
  const tilt = Number.parseFloat(getComputedStyle(newNote).getPropertyValue('--cue-tilt')) || 0;
  return {
    x: window.screenX + rect.left + rect.width / 2 - width / 2,
    y: window.screenY + rect.top + rect.height / 2 - height / 2,
    width, height, tilt,
  };
}
function pullStart() { document.body.classList.add('is-pulling'); window.doubear?.noteStart(paperOnScreen()); }
function pullEnd() {
  window.doubear?.noteEnd();
  document.body.classList.remove('is-pulling');
  if (bear.style.transform) { bear.style.transform = ''; }
}

pet.addEventListener('pointerdown', event => {
  idleReset();
  if (event.button !== 0) return;
  down = { x: event.screenX, y: event.screenY };
  moved = false;
  try { pet.setPointerCapture(event.pointerId); } catch { /* 已捕获 */ }
});
pet.addEventListener('pointermove', event => {
  if (!down) return;
  if (moved) { leanMove(event); return; }
  if (Math.hypot(event.screenX - down.x, event.screenY - down.y) < 6) return;
  moved = true;
  setSelected(false);
  window.doubear?.dragStart();
  leanStart(event);
});
function finish(cancelled = false) {
  if (!down) return;
  down = null;
  if (moved) {
    leanEnd();
    window.doubear?.dragEnd();
    setSelected(false);
  } else if (!cancelled) setSelected(!selected);
}
window.addEventListener('pointerup', () => finish());
window.addEventListener('pointercancel', () => finish(true));
pet.addEventListener('lostpointercapture', () => finish(true));
pet.addEventListener('dblclick', event => {
  event.preventDefault();
  if (moved) { moved = false; return; }
  setSelected(false); window.doubear?.toggle();
  bearTurn();
});
pet.addEventListener('contextmenu', event => { event.preventDefault(); setSelected(false); window.doubear?.menu(); });
window.addEventListener('keydown', event => {
  if (event.key === 'Escape') setSelected(false);
  if (selected && event.key === 'Enter' && !event.repeat) {
    pullStart(); pullEnd();
  }
});
window.addEventListener('blur', () => { if (!down && !noteDown) setSelected(false); });

newNote.addEventListener('pointerdown', event => {
  idleReset();
  if (event.button !== 0) return;
  event.preventDefault(); event.stopPropagation();
  noteDown = { x: event.screenX, y: event.screenY, started: false, popped: false };
  newNote.setPointerCapture(event.pointerId);
});
newNote.addEventListener('pointermove', event => {
  if (!noteDown) return;
  const dx = event.screenX - noteDown.x, dy = event.screenY - noteDown.y;
  const dist = Math.hypot(dx, dy);
  if (!noteDown.started) {
    if (dist < 5) return;
    noteDown.started = true; pullStart();
  }
  if (noteDown.popped) return;
  const limit = feel.pull.popDistance;
  if (dist >= limit) { noteDown.popped = true; bearPop(dx); }
  else bearTug(dx, dy, dist / limit);
});
function finishNote() {
  if (!noteDown) return;
  const { started, popped } = noteDown; noteDown = null;
  if (started) {
    // 没扯到「啵」就松手：身体直接弹回。
    if (!popped) bearPop(0);
    pullEnd(); setSelected(false);
  }
}
newNote.addEventListener('pointerup', finishNote);
newNote.addEventListener('pointercancel', finishNote);
newNote.addEventListener('lostpointercapture', finishNote);
newNote.addEventListener('keydown', event => {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault(); pullStart(); pullEnd(); setSelected(false);
  }
});

// 开机后先等 firstMs 再第一次伸懒腰；手感参数从 feel.json 取。
window.doubear?.feel?.().then(next => {
  if (next?.idle) idleFeel = next.idle;
  if (next?.pull && next?.bear) feel = next;
  // 待机呼吸的快慢、幅度交给 CSS（pet.css 的 bear-breath）；幅度 0 就是不呼吸。
  if (Number.isFinite(next?.bear?.breathMs)) document.body.style.setProperty('--breath-ms', `${next.bear.breathMs}ms`);
  if (Number.isFinite(next?.bear?.breathAmp)) document.body.style.setProperty('--breath-amp', String(next.bear.breathAmp));
}, () => {}).finally(() => scheduleIdle(idleFeel.firstMs));
