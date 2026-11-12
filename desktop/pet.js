// 单击选中后拖出贴；未选中拖动仍移动宠物；双击打开工作区。
const pet = document.getElementById('pet');
const hint = document.querySelector('.pet__hint');
const cue = document.getElementById('noteCue');
const newNote = document.getElementById('newNote');
const town = new URLSearchParams(location.search).get('town') === '1';
const cueOnly = new URLSearchParams(location.search).get('cue') === '1';
if (town) {
  document.body.classList.add('town-pet');
  pet.removeAttribute('title');
  newNote.removeAttribute('title');
}
if (cueOnly) {
  document.body.classList.add('town-cue');
  cue.hidden = false;
}
let down = null;
let moved = false;
let selected = false;
let mode = 'diary';
let noteDown = null;
const noteMode = () => mode === 'm1' || mode === 'notes';

function setSelected(value) {
  selected = value;
  pet.classList.toggle('is-selected', value);
  if (!town) cue.hidden = !value || !noteMode();
  hint.textContent = noteMode() ? '单击拿纸 · 双击打开' : '双击';
  if (!town) pet.title = noteMode() ? '单击出现小便利贴；拖动宠物移动位置；双击打开窗口' : '双击打开 / 收起工作区';
  window.doubear?.select(value);
}
function setMode(value) {
  mode = typeof value === 'string' ? value : value ? 'm1' : 'diary';
  setSelected(false);
}
function updateSize() { if (!selected) document.documentElement.style.setProperty('--pet-size', `${innerWidth}px`); }
updateSize();
window.addEventListener('resize', updateSize);
if (!cueOnly) {
  window.doubear?.mode().then(setMode);
  window.doubear?.onMode(setMode);
  window.doubear?.onClearSelection(() => setSelected(false));
}
window.doubear?.onCueSide(side => document.body.classList.toggle('cue-right', side === 'right'));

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
  if (event.key === 'Escape' && !cueOnly) setSelected(false);
  if (town && selected && event.key === 'Enter' && !event.repeat) {
    window.doubear?.noteStart(); window.doubear?.noteEnd();
  }
});
window.addEventListener('blur', () => { if (!cueOnly && !down && !noteDown) setSelected(false); });

newNote.addEventListener('pointerdown', event => {
  if (event.button !== 0) return;
  event.preventDefault(); event.stopPropagation();
  noteDown = { x: event.screenX, y: event.screenY, started: false };
  newNote.setPointerCapture(event.pointerId);
});
newNote.addEventListener('pointermove', event => {
  if (!noteDown || noteDown.started || Math.hypot(event.screenX - noteDown.x, event.screenY - noteDown.y) < 5) return;
  noteDown.started = true; window.doubear?.noteStart();
});
function finishNote() {
  if (!noteDown) return;
  const started = noteDown.started; noteDown = null;
  if (started) { window.doubear?.noteEnd(); setSelected(false); }
}
newNote.addEventListener('pointerup', finishNote);
newNote.addEventListener('pointercancel', finishNote);
newNote.addEventListener('lostpointercapture', finishNote);
newNote.addEventListener('keydown', event => {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault(); window.doubear?.noteStart(); window.doubear?.noteEnd(); setSelected(false);
  }
});
