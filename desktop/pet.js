// 单击选中后熊举起一张小纸，拖小纸拉出便利贴；未选中拖动仍移动宠物；双击打开工作区。
const pet = document.getElementById('pet');
const bear = pet.querySelector('img');
const hint = document.querySelector('.pet__hint');
const cue = document.getElementById('noteCue');
const newNote = document.getElementById('newNote');
const town = new URLSearchParams(location.search).get('town') === '1';
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
if (town) {
  document.body.classList.add('town-pet');
  pet.removeAttribute('title');
  newNote.removeAttribute('title');
}
let down = null;
let moved = false;
let selected = false;
let mode = 'diary';
let noteDown = null;
// 手感参数来自 feel.json；每次选中时重新取，改完不用重启。
let feel = { pull: { popDistance: 72 }, bear: { lean: 7, stretch: 0.07, popMs: 520, gulpMs: 460, gulpSquash: 0.14 } };
const noteMode = () => mode === 'm1' || mode === 'notes';

function setSelected(value) {
  selected = value;
  pet.classList.toggle('is-selected', value);
  cue.hidden = !value || !noteMode();
  hint.textContent = noteMode() ? '单击拿纸 · 双击打开' : '双击';
  if (!town) pet.title = noteMode() ? '单击出现小便利贴；拖动宠物移动位置；双击打开窗口' : '双击打开 / 收起工作区';
  if (value) window.doubear?.feel?.().then(next => { if (next?.pull && next?.bear) feel = next; }, () => {});
  window.doubear?.select(value);
}
function setMode(value) {
  mode = typeof value === 'string' ? value : value ? 'm1' : 'diary';
  setSelected(false);
}
function updateSize() { if (!selected || town) document.documentElement.style.setProperty('--pet-size', `${innerWidth}px`); }
updateSize();
window.addEventListener('resize', updateSize);
window.doubear?.mode().then(setMode);
window.doubear?.onMode(setMode);
window.doubear?.onClearSelection(() => setSelected(false));
window.doubear?.onCueSide(side => document.body.classList.toggle('cue-right', side === 'right'));
// 小纸预告下一张贴的颜色；拉出时把它在屏幕上的位置交给动画层。
window.doubear?.onCueColor(color => { if (/^#[0-9a-f]{6}$/i.test(color)) newNote.style.setProperty('--cue-paper', color); });

/* ---- 小熊的形变反馈：只对现有这张图做拉扯、回弹、压扁 ---- */
let bearMotion = null;
function bearPlay(frames, duration) {
  bearMotion?.cancel();
  bear.style.transform = '';
  if (reduced) return;
  bearMotion = bear.animate(frames, { duration, easing: 'ease-out' });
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
window.doubear?.onReact?.((kind, value) => {
  if (kind === 'gulp') { pet.classList.remove('is-expecting'); bearGulp(); }
  else if (kind === 'expect') pet.classList.toggle('is-expecting', value === true);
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
  } else if (!cancelled && noteMode()) setSelected(town ? !selected : true);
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
  if (town && selected && event.key === 'Enter' && !event.repeat) {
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
