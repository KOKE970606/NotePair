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
  if (bearBusy()) return;
  tickSide = -tickSide;
  bearPlay([
    { transform: 'none' },
    { transform: `rotate(${0.9 * tickSide}deg) scale(1.012, .985)`, offset: 0.35 },
    { transform: 'none' },
  ], 180, 'tick');
}
function bearNod() {
  if (bearBusy()) return;
  bearPlay([
    { transform: 'none' },
    { transform: 'rotate(-2.5deg) scale(1.02, .94)', offset: 0.3 },
    { transform: 'rotate(1deg) scale(.99, 1.025)', offset: 0.62 },
    { transform: 'none' },
  ], 420, 'nod');
}
function showKeys(press) {
  if (!press || typeof press !== 'object') return;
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
  if (event.button !== 0) return;
  down = { x: event.screenX, y: event.screenY };
  moved = false;
  try { pet.setPointerCapture(event.pointerId); } catch { /* 已捕获 */ }
});
pet.addEventListener('pointermove', event => {
  if (!down || moved || Math.hypot(event.screenX - down.x, event.screenY - down.y) < 6) return;
  moved = true;
  setSelected(false);
  window.doubear?.dragStart();
});
function finish(cancelled = false) {
  if (!down) return;
  down = null;
  if (moved) {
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
