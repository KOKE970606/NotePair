// 单击小熊，它侧面的口袋里探出一张小纸，拖小纸拉出便利贴；拖熊本体是移动；双击打开小镇。
const pet = document.getElementById('pet');
const bear = document.getElementById('bear');
const cue = document.getElementById('noteCue');
const newNote = document.getElementById('newNote');
const portal = document.getElementById('bearPortal');
const motionPreference = matchMedia('(prefers-reduced-motion: reduce)');
let reduced = motionPreference.matches;
if (!reduced) document.body.classList.add('is-arriving');
let down = null;
let moved = false;
let selected = false;
let noteDown = null;
// 单击后先等一下再冒小纸（用户 11-27：第一下就冒出来的小纸正好盖在肚子上，双击的第二下常点到纸上，
// 窗口没开没关，手一抖还被当成拽便利贴）。等的这段里又按下去，就是双击，小纸不出来。
const SELECT_WAIT_MS = 320;
// 小纸刚探出来时也可以抓。双击间隔内多留一点手抖余量，按移动距离区分两种手势。
const DOUBLE_MS = 500;
let selectTimer = 0;
let lastTapAt = 0;
function cancelPendingSelect() { clearTimeout(selectTimer); selectTimer = 0; }
// 手感参数来自 feel.json；每次选中时重新取，改完不用重启。
let feel = { pull: { popDistance: 72 }, bear: { lean: 7, stretch: 0.07, popMs: 520, gulpMs: 460, gulpSquash: 0.14 } };

function setSelected(value) {
  if (value) {
    endFace(); endTurn(); endArrive(); endEgg(); stopMotion();
  }
  selected = value;
  if (!turn && !face && !egg) restPose();
  pet.classList.toggle('is-selected', value);
  cue.hidden = !value;
  if (value) window.doubear?.feel?.().then(next => { if (next?.pull && next?.bear) feel = next; }, () => {});
  window.doubear?.select(value);
}
window.doubear?.onClearSelection(() => setSelected(false));
// 小纸预告下一张贴的颜色；拉出时把它在屏幕上的位置交给动画层。
window.doubear?.onCueColor(color => { if (/^#[0-9a-f]{6}$/i.test(color)) newNote.style.setProperty('--cue-paper', color); });

// 原画的细线直接缩到实寸会小于一像素。启动时在四倍画布上向四邻各补 1 点墨，
// 再缩成两倍缓存。动作只变换缓存，不逐帧重采整张原画，也不读取像素。
function prepareBearArt() {
  const stand = document.getElementById('standArt');
  const journal = document.getElementById('journalArt');
  if (!stand.naturalWidth || !journal.naturalWidth) return;
  const canvas = size => {
    const c = document.createElement('canvas');
    c.width = c.height = size;
    return c;
  };
  const sample = canvas(360);
  const ink = sample.getContext('2d');
  ink.imageSmoothingQuality = 'high';
  ink.globalCompositeOperation = 'darken';
  ink.beginPath();
  ink.rect(40, 5, 280, 327);
  ink.clip();
  // 原画脚底中心、原高、显示高度。五种姿态都以 (45, 81) 为支点。
  function pose(name, sheet, x, y, h, height) {
    const k = 4 * height / h;
    ink.clearRect(0, 0, 360, 360);
    for (const [dx, dy] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
      ink.drawImage(sheet, 180 - x * k + dx, 324 - y * k + dy, sheet.naturalWidth * k, sheet.naturalHeight * k);
    }
    const layer = canvas(180);
    layer.className = 'pose-' + name;
    const ctx = layer.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(sample, 0, 0, 180, 180);
    return layer;
  }
  bear.append(
    pose('stand', stand, 748, 711, 598, 75),
    pose('cue', journal, 910, 605, 565, 75),
    pose('read', journal, 345, 1210, 484, 67),
    pose('back', journal, 920, 1229, 575, 75),
    pose('peek', journal, 335, 605, 570, 75),
  );
}
window.addEventListener('load', prepareBearArt, { once: true });

/* 侧站为常驻姿态。抽纸时纸由动画层接管，不能留下画在袋里的第二张。 */
function restPose() {
  bear.className = selected && !noteDown?.started ? 'bear cue' : 'bear stand';
}

// 侧站轮廓相对脚底中心向两边最多 23px，向上 76px。快速甩动和撞边会叠加倾角与拉伸。
// 先收住横向倾角，再按剩余高度限制拉伸。这里的限制只影响形变，不改变拖动速度或计数位置。
function sway(degrees, width = 1, height = 1) {
  const angle = Math.max(-14, Math.min(14, degrees));
  const sx = Math.max(.7, Math.min(1.2, width));
  const radians = Math.abs(angle) * Math.PI / 180;
  // 两只脚离锚点最远约 18px。倾斜时让低侧脚踩在原地，不钻到计数牌后面。
  const lift = 18 * sx * Math.sin(radians);
  const maxY = (78 - lift - 23 * sx * Math.sin(radians)) / (76 * Math.cos(radians));
  const sy = Math.max(.68, Math.min(maxY, height));
  return `translateY(${(-lift).toFixed(2)}px) rotate(${angle.toFixed(2)}deg) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
}

/* ---- 小熊的形变反馈 ---- */
let bearMotion = null;
let bearKind = '';
function stopMotion() {
  bearMotion?.cancel();
  bearMotion = null;
  bear.style.transform = '';
  pet.classList.remove('is-acting');
}
// 每一拍独立缓入缓出，避免整段统一减速导致第一拍几乎看不清、末尾拖住不动。
function smoothBeats(frames) {
  return frames.map(frame => ({ easing: 'ease-in-out', ...frame }));
}
function bearPlay(frames, duration, kind = '') {
  endEgg(); endFace(); endTurn(); endArrive(); stopMotion();
  if (reduced) return;
  bearKind = kind;
  pet.classList.add('is-acting');
  const motion = bearMotion = bear.animate(smoothBeats(frames), { duration });
  motion.onfinish = () => { if (motion === bearMotion) stopMotion(); };
}
/** 别的形变（扯、弹、吞、点头）还在做时，键盘的轻颤让路。 */
function bearBusy() {
  return !!(arriving || turn || lean || down || noteDown || selected) || !!bear.style.transform || (bearMotion?.playState === 'running' && bearKind !== 'tick');
}
/** 纸还卡在手里：身体朝拖动方向被扯歪、略拉长。t 为 0–1 的绷紧程度。 */
function bearTug(dx, dy, t) {
  if (reduced) return;
  const dist = Math.hypot(dx, dy) || 1;
  const { lean, stretch } = feel.bear;
  const ux = dx / dist, uy = dy / dist;
  endFace(); endTurn(); endArrive();
  stopMotion(); pet.classList.add('is-acting');
  bear.style.transform = sway(lean * t * ux, 1 + stretch * t * Math.abs(ux), 1 + stretch * t * (uy < 0 ? -uy : uy * -0.5));
}
/** 啵：纸脱手，身体向反方向弹回，晃两下。 */
function bearPop(dx) {
  const { lean, stretch, popMs } = feel.bear;
  const side = dx >= 0 ? 1 : -1;
  const from = bear.style.transform || 'none';
  bearPlay([
    { transform: from },
    { transform: sway(-lean * .7 * side, 1 - stretch, 1 + stretch * .8), offset: 0.22 },
    { transform: sway(lean * .35 * side, 1 + stretch * .5, 1 - stretch * .4), offset: .48 },
    { transform: sway(-lean * .12 * side, 1 - stretch * .2, 1 + stretch * .2), offset: .74 },
    { transform: 'none' },
  ], popMs);
}
/** 纸钻回来：被压扁一下再弹起。 */
function bearGulp() {
  const { gulpSquash: g, gulpMs } = feel.bear;
  bearPlay([
    { transform: 'none' },
    { transform: `scale(${1 + g}, ${1 - g})`, offset: 0.2 },
    { transform: sway(0, 1 - g * .55, 1 + g * .6), offset: 0.48 },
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
  // 幅度在 feel.json 的 bear.tickTilt（歪几度）、tickSquash（压扁多少）。
  const { tickTilt = 1.6, tickSquash = 0.028 } = feel.bear;
  bearPlay([
    { transform: 'none' },
    { transform: sway(tickTilt * tickSide, 1 + tickSquash * .8, 1 - tickSquash), offset: 0.35 },
    { transform: 'none' },
  ], 180, 'tick');
}
function bearNod() {
  if (bearBusy()) return;
  bearPlay([
    { transform: 'none' },
    { transform: sway(-2.5, 1.02, .94), offset: 0.3 },
    { transform: sway(1, .99, 1.025), offset: 0.62 },
    { transform: 'none' },
  ], 420, 'nod');
}

/* ---- 出场只在 90 × 90 的熊区内运动，牌子另占底部。按试样在腾空时收身。 ---- */
let turn = null;
let arriving = null;
function endArrive() {
  if (arriving) {
    arriving.landing.cancel();
    arriving.body.cancel();
    arriving.hole.cancel();
    arriving.shadow.cancel();
    arriving = null;
    clearMarks('sparkle', 'dust', 'ring');
    keyCount.classList.remove('is-pop');
  }
  document.body.classList.remove('is-arriving', 'is-landing');
  if (portal) portal.hidden = true;
}
function endTurn() {
  if (!turn) return;
  turn = null;
  stopMotion();
  restPose();
}

// 时间按纸洞 90、空中 380、落地 350 毫秒的原节奏分段。位置以脚底 (45,81) 为锚点。
function arrivalBeats({ arriveAirMs = 380, arriveLandMs = 350, arriveSquash = .29 }) {
  const air = Math.max(1, arriveAirMs);
  const airAt = ms => 90 + air * (ms - 90) / 380;
  const after = ms => 90 + air + Math.max(1, arriveLandMs) * ms / 350;
  const g = Math.min(.32, Math.max(0, arriveSquash));
  // 毫秒、离地高度、横比、纵比、倾角。
  return [
    [0, 0, 0, 0, 0], [78, 0, 0, 0, 0],
    [airAt(160), 0, .84, .30, -3], [airAt(202), 0, 1.01, .54, -4],
    [airAt(263), 6, .92, .77, -3], [airAt(353), 15, .91, .81, 2],
    [airAt(398), 13, .95, .84, 3], [after(16), 0, 1, .97, 0],
    [after(88), 0, 1 + .6 * g, 1 - .7 * g, 0], [after(190), 1, .97, .99, -2],
    [after(263), 0, 1.03, .972, 1], [after(350), 0, 1, 1, 0],
  ];
}
function arrivalFrame(beats, t) {
  const j = beats.findIndex(([ms], i) => i > 0 && t <= ms);
  const a = beats[j - 1], b = beats[j];
  // 同向速度取调和平均，只有折返时停下来。相邻两段共用切线，且不会冲过安全边界。
  const dt = b[0] - a[0], p = (t - a[0]) / dt;
  const slope = (a, b, i) => (b[i] - a[i]) / (b[0] - a[0]);
  const tangent = (left, right) => left * right > 0 ? 2 * left * right / (left + right) : 0;
  const mix = i => {
    const v = slope(a, b, i);
    const start = j > 1 ? tangent(slope(beats[j - 2], a, i), v) : 0;
    const end = beats[j + 1] ? tangent(v, slope(b, beats[j + 1], i)) : 0;
    return a[i] + (b[i] - a[i]) * p * p * (3 - 2 * p)
      + dt * p * (1 - p) * ((1 - p) * start - p * end);
  };
  return { lift: mix(1), sx: mix(2), sy: mix(3), angle: mix(4) };
}
function bearArrive() {
  clearTimeout(arriveFallback);
  endArrive();
  if (reduced || down || noteDown || lean || selected) return;
  endFace(); endTurn(); endEgg(); stopMotion(); clearMarks();
  cancelPendingSelect();
  document.body.classList.add('is-arriving');
  const beats = arrivalBeats(feel.bear);
  const duration = beats.at(-1)[0];
  // 每拍预采样，身体、纸洞和接触影由浏览器同帧播放，不在每帧重算样式。
  const body = [], shadow = [];
  function sample(ms) {
    const { lift, sx, sy, angle } = arrivalFrame(beats, ms);
    const offset = ms / duration;
    body.push({ offset, transform: `translateY(${-lift}px) rotate(${angle}deg) scale(${sx}, ${sy})`,
      opacity: Math.max(0, Math.min(1, (ms - 78) / 37)) });
    shadow.push({ offset, transform: `scaleX(${1 - lift / 30})`,
      opacity: Math.max(0, Math.min(1, (ms - 195) / 60)) * (1 - lift / 22) });
  }
  sample(0);
  for (let j = 1; j < beats.length; j++) {
    const from = beats[j - 1][0], to = beats[j][0];
    for (let i = 1; i < 10; i++) sample(from + (to - from) * i / 10);
    sample(to);
  }
  portal.hidden = false;
  const timing = { duration, fill: 'both' };
  const a = arriving = {
    // 首次绘制可能要等图形资源就绪。用同一动画时间线触发落地，避免计数牌提前弹出。
    landing: pet.animate([], { duration: beats[7][0] }),
    body: bear.animate(body, timing),
    shadow: pet.animate(shadow, { ...timing, pseudoElement: '::before' }),
    hole: portal.animate([{ transform: 'scale(0)' }, { transform: 'scale(1)', offset: .36 },
      { transform: 'scale(1)', offset: .62 }, { transform: 'scale(0)' }], { ...timing, duration: beats[4][0] }),
  };
  a.landing.onfinish = () => {
    if (arriving !== a) return;
    document.body.classList.add('is-landing');
    if (!keyCount.hidden) keyCount.classList.add('is-pop');
    showMark('ring', { ms: 180 });
    showMark('dust', { cls: 'is-left', ms: 265 });
    showMark('dust', { cls: 'is-right', ms: 265 });
    showMark('sparkle', { ms: 310 });
  };
  a.body.onfinish = () => { if (arriving === a) endArrive(); };
}

/* 开面板时用二维侧身、背身和回看换姿。每次打断都撤掉旧段，不能在稍后换回旧图。 */
async function bearTurn() {
  if (reduced || down || noteDown || lean) return;
  cancelPendingSelect();
  if (selected) setSelected(false);
  endFace(); endTurn(); endArrive(); endEgg(); stopMotion(); clearMarks();
  const t = turn = {};
  pet.classList.add('is-acting');
  const { turnMs = 170, turnHoldMs = 900, wiggleDeg = 6, peekMs = 900 } = feel.bear;
  const k = (angle = 0, x = 1, y = 1) => ({ transform: sway(angle, x, y) });
  const bend = k(-3, .76, .92);
  const step = (pose, frames, ms) => {
    bear.className = 'bear ' + pose;
    bearKind = 'turn';
    bearMotion = bear.animate(smoothBeats(frames), { duration: ms, fill: 'forwards' });
    const active = bearMotion;
    return active.finished.then(() => {
      active.cancel();
      return turn === t;
    }, () => false);
  };
  if (!await step('stand', [k(), k(3, 1.04, .94), bend], turnMs * 1.4)) return;
  if (!await step('back', [bend, k(3, 1.04, .97), k()], turnMs)) return;
  const w = angle => k(Math.max(-6, Math.min(6, angle)), 1 + Math.abs(angle) * .004, 1);
  if (!await step('back', [w(0), w(-wiggleDeg), w(wiggleDeg), w(-wiggleDeg * .8), w(wiggleDeg * .6), w(0)], turnHoldMs)) return;
  if (peekMs > 0 && !await step('peek', [k(), { ...k(-2, 1.03, .96), offset: .18 },
    { ...k(), offset: .48 }, { ...k(), offset: .77 }, bend], peekMs)) return;
  if (!await step('stand', [peekMs > 0 ? bend : k(), k(3, 1.05, .96), k(-2, .99, 1.01), k()], turnMs * 1.8)) return;
  endTurn();
}

/* ---- 漫画符号（样子在 pet.css 的 .mark）：只在少数时刻冒一下，一两秒就消失；只表达熊自己的状态 ---- */
const marks = document.getElementById('bearMarks');
const MARK_SVG = {
  dots: '<svg class="mark mark--dots" viewBox="0 0 44 16"><circle cx="7" cy="10" r="2.9"/><circle cx="21" cy="8.6" r="2.9"/><circle cx="35" cy="10.4" r="2.9"/></svg>',
  zz: '<svg class="mark mark--zz" viewBox="0 0 40 34"><path d="M4.5 17.2c4.2-.5 8.6-.2 12.8-.7L5.2 30c4.4-.3 8.9 0 13.4-.6"/><path d="M23.2 4.3c3-.4 6-.2 9-.5l-8.3 8.8c3.1-.2 6.1 0 9.2-.4" style="stroke-width:2.1"/></svg>',
  sweat: '<svg class="mark mark--sweat" viewBox="0 0 20 28"><path d="M10 2.6C8.1 7.2 3.3 12.4 3.3 17.6c0 4.4 3 7.7 6.9 7.7 3.8 0 6.7-3.3 6.6-7.6C16.7 12.7 12 7.3 10 2.6Z" fill="#9fd3ec"/><path class="hl" d="M6.9 16.3c-.4 1.9.2 3.8 1.6 5"/></svg>',
  // 晕：头上三颗小星星绕着转（一个扁椭圆，转到后面的小一点、淡一点）。
  stars: '<svg class="mark mark--stars" viewBox="0 0 60 26"><g class="star"><path d="M0-5.4C.7-1.8 1.7-.9 5.2-.2 1.8.5.8 1.4.2 5.3-.6 1.6-1.6.7-5.3.2-1.7-.6-.8-1.6 0-5.4Z"/></g><g class="star"><path d="M0-5.4C.7-1.8 1.7-.9 5.2-.2 1.8.5.8 1.4.2 5.3-.6 1.6-1.6.7-5.3.2-1.7-.6-.8-1.6 0-5.4Z"/></g><g class="star"><path d="M0-5.4C.7-1.8 1.7-.9 5.2-.2 1.8.5.8 1.4.2 5.3-.6 1.6-1.6.7-5.3.2-1.7-.6-.8-1.6 0-5.4Z"/></g></svg>',
  // 吓一跳：三道亮黄的惊吓线，外面一圈深棕边（先画粗的深棕，再在上面画细的黄）。
  shock: '<svg class="mark mark--shock" viewBox="-2 -2 28 28"><path class="edge" d="M15.5 19.5 6.2 14.6"/><path class="edge" d="M17.4 13 10.6 4.7"/><path class="edge" d="M21.8 11.2 21 2.4"/><path class="core" d="M15.5 19.5 6.2 14.6"/><path class="core" d="M17.4 13 10.6 4.7"/><path class="core" d="M21.8 11.2 21 2.4"/></svg>',
  sparkle: '<svg class="mark mark--sparkle" viewBox="-2 -2 30 30"><path class="edge" d="M4 19 11 12M6 10 17 2M14 21 24 14"/><path class="core" d="M4 19 11 12M6 10 17 2M14 21 24 14"/><path class="star" d="M22.5 4.5Q23 7.5 26 8 23 8.5 22.5 11.5 22 8.5 19 8 22 7.5 22.5 4.5Z"/></svg>',
  dust: '<svg class="mark mark--dust" viewBox="0 0 46 28"><path class="cloud" d="M8 22.5c-4.2.2-5.4-5.4-1.6-6.8-.4-4.8 5.2-7.6 9-4.4 2.4-5.4 10.6-5 12 1.2 4.6-1.4 8.6 2.8 6.4 7 3.2 1.2 2.4 5.2-1.8 5.2H9.6c-2.6 0-3.4-1.4-1.6-2.2Z"/><path class="shade" d="M9 21.8c3.6-1.2 18.8-1.4 24.4-.2"/><circle class="bit" cx="4" cy="11" r="1.7"/><circle class="bit" cx="12" cy="5.5" r="1.4"/><circle class="bit" cx="37" cy="9.5" r="1.5"/></svg>',
  ring: '<svg class="mark mark--ring" viewBox="0 0 88 26"><ellipse class="outer" cx="44" cy="13" rx="38" ry="8.5"/><ellipse class="inner" cx="44" cy="13" rx="38" ry="8.5"/></svg>',
  puff: '<svg class="mark mark--puff" viewBox="0 0 32 20"><path d="M6 16.4c-3 .1-3.6-4.3-.6-5 .1-3.9 5-5.4 7.4-2.4 1.6-4 7.4-3.8 8.3.6 3.4-1 6.3 2.1 4.9 5 2.5 1 2 4.1-1 4.1H7c-1.8 0-2.4-1.5-1-2.3Z"/></svg>',
};
/** 冒一个符号。stay：开头的淡入播完也不收（星星要一直转到松手、停稳），到 ms 或 clearMarks 才收。 */
function showMark(name, { ms, cls = '', stay = false } = {}) {
  if (reduced || !MARK_SVG[name]) return null;
  marks.insertAdjacentHTML('beforeend', MARK_SVG[name]);
  const el = marks.lastElementChild;
  if (cls) el.classList.add(...cls.split(' ').filter(Boolean)); // 可以给好几个类，空格隔开
  if (ms) el.style.setProperty('--mark-ms', `${ms}ms`);
  if (!stay) el.addEventListener('animationend', event => { if (event.target === el) el.remove(); });
  setTimeout(() => el.remove(), (ms ?? 1800) + 300); // 兜底：动画没跑完（窗口藏起）也收掉
  return el;
}
function clearMarks(...names) {
  for (const el of [...marks.children]) {
    if (!names.length || names.some(name => el.classList.contains(`mark--${name}`))) el.remove();
  }
}

/* 保留原空闲门槛。每段安静时间先坐读一次，后续穿插短表情。 */
const FACE_WEIGHTS = [['blink', 5], ['pocket', 2], ['side', 2], ['yawn', 1], ['read', 2]];
const CHECK_FACES = ['read', 'blink', 'pocket', 'side', 'yawn'];
let checkFace = 0;
let faceTimer = 0;
let face = null;
let readSinceInput = false;
function endFace() {
  if (!face) return;
  clearTimeout(face.timer);
  face.motion?.cancel();
  face = null;
  restPose();
  clearMarks('dots', 'zz');
}
function pickFace() {
  if (!readSinceInput) return 'read';
  let r = Math.random() * FACE_WEIGHTS.reduce((sum, [, w]) => sum + w, 0);
  for (const [name, w] of FACE_WEIGHTS) { r -= w; if (r < 0) return name; }
  return 'blink';
}
function playFace(name, force = false) {
  if (reduced || bearBusy() || selected || (!force && (face || !idleOk()))) return;
  endFace();
  const { blinkMs = 160, lookMs = 1800, yawnMs = 1500 } = idleFeel;
  const duration = { blink: blinkMs, pocket: lookMs, side: lookMs, yawn: yawnMs, read: 12000 }[name];
  face = { timer: setTimeout(endFace, duration) };
  if (name === 'read') {
    readSinceInput = true;
    bear.className = 'bear read';
  } else if (name === 'side') {
    bear.className = 'bear peek';
    showMark('dots', { ms: lookMs });
  } else if (name === 'pocket') {
    // 身体稍向前倾，看一眼袋口，只有单击才露出可抽的小纸。
    face.motion = bear.animate([{ transform: 'none' }, { transform: sway(-6, 1.06, .9), offset: .2 },
      { transform: sway(-6, 1.06, .9), offset: .8 }, { transform: 'none' }], { duration, easing: 'ease-in-out' });
  } else {
    bear.className = 'bear stand blink';
    if (name === 'yawn') {
      showMark('zz', { ms: yawnMs });
      face.motion = bear.animate([{ transform: 'none' }, { transform: sway(4, .94, .99) },
        { transform: 'none' }], { duration, easing: 'ease-in-out' });
    }
  }
}
function scheduleFace(ms) {
  clearTimeout(faceTimer);
  if (reduced) return;
  const { faceMinMs = 45000, faceMaxMs = 150000 } = idleFeel;
  faceTimer = setTimeout(() => {
    playFace(pickFace());
    scheduleFace();
  }, ms ?? faceMinMs + Math.random() * Math.max(0, faceMaxMs - faceMinMs));
}

/* ---- 拖着熊走：身子顺着拖的方向斜过去（被提着走，脚落在后面），往上拖拉长一点、往下拖压一点；松手落地压扁一下 ----
   左右只用形变，不出侧身图（用户 11-25 定，见《柒豆熊IP-设计记录》第 10 节）。
   彩蛋（用户 11-26，见《设计记录》第 13 节）：
   - 甩出去：松手时还在快速移动，主进程顺着速度把窗口滑出去、慢慢减速（不定死时长）；身子照样顺着滑的方向斜。
   - 甩得快就慌：汗从一滴变成好几滴往后飞，头边冒惊吓线；停下后落地重一点，再甩甩身子把汗甩掉、闭眼松口气。
   - 撞到屏幕边：往墙上一扁、弹回来，撞的那边冒一团烟；撞得重就晕。
   - 拖着来回快速晃：头上转起小星星；松手（或甩出去停下）后晃悠悠站一会儿才回神。 */
let lean = null; // { x, y, at, vx, vy, angle, av, sy, sv, wx, wxv, wy, wyv, last, raf, turns, dir, dizzy, fling, panic, wx0, wy0 }
function leanStart(event) {
  if (reduced) return;
  if (lean) cancelAnimationFrame(lean.raf); // 甩出去还在滑，又被抓住
  endEgg();
  endFace(); endTurn(); endArrive(); stopMotion();
  pet.classList.add('is-acting');
  clearMarks();
  const now = performance.now();
  lean = { x: event.screenX, y: event.screenY, at: now, vx: 0, vy: 0, angle: 0, av: 0, sy: 0, sv: 0, wx: 0, wxv: 0, wy: 0, wyv: 0, pvx: 0, pvy: 0, last: now, raf: 0, turns: [], dir: 0, dizzy: false, fling: false, panic: false, wx0: 0, wy0: 0 };
  lean.raf = requestAnimationFrame(leanStep);
  showMark('sweat'); // 被拎起来，有点慌
}
function leanMove(event) {
  const d = lean;
  if (!d || d.fling) return;
  const now = performance.now(), dt = Math.max(8, now - d.at);
  const k = Math.min(1, dt / 70); // 速度平滑一下，手抖不晃
  d.vx += ((event.screenX - d.x) / dt - d.vx) * k;
  d.vy += ((event.screenY - d.y) / dt - d.vy) * k;
  d.x = event.screenX; d.y = event.screenY; d.at = now;
  // 来回晃：左右（或上下）方向快速掉头，一小段时间里掉头够多次就晕。
  const { shakeSpeed = 0.6, shakeTurns = 3, shakeWindowMs = 1300 } = feel.bear;
  const fast = Math.abs(d.vx) >= Math.abs(d.vy) ? d.vx : d.vy;
  if (Math.abs(fast) > shakeSpeed) {
    const dir = Math.sign(fast);
    if (d.dir && dir !== d.dir) d.turns.push(now);
    d.dir = dir;
  }
  d.turns = d.turns.filter(at => now - at < shakeWindowMs);
  if (!d.dizzy && d.turns.length >= shakeTurns) { d.dizzy = true; showMark('stars', { ms: 60000, stay: true }); } // 转到松手、停稳为止
}
function leanStep(now) {
  const d = lean;
  if (!d) return;
  const dt = Math.max(0, Math.min(0.05, (now - d.last) / 1000));
  d.last = now;
  if (d.fling) {
    // 甩出去以后：手不在了，速度看窗口自己怎么动（主进程在挪）。
    const x = window.screenX, y = window.screenY, ms = Math.max(1, dt * 1000);
    d.vx += ((x - d.wx0) / ms - d.vx) * 0.5; d.vy += ((y - d.wy0) / ms - d.vy) * 0.5;
    d.wx0 = x; d.wy0 = y;
  } else if (now - d.at > 40) { const fall = Math.exp(-dt * 16); d.vx *= fall; d.vy *= fall; } // 手停下，速度很快归零（急停才甩得出去）
  const { dragTilt = 5, dragMaxTilt = 14, dragStretch = 0.045, dragSwing = 0.6 } = feel.bear;
  const clamp = (v, m) => Math.max(-m, Math.min(m, v));
  // 斜多少跟着速度走：越快越斜，快到头慢慢顶住（不是一下卡死）。
  const targetAngle = dragMaxTilt * Math.tanh(d.vx * dragTilt / dragMaxTilt);
  const targetSy = dragStretch * Math.tanh(-d.vy);
  // 有分量（用户 11-26）：速度变得越猛，身子被多甩一把——起步时脚被甩在后面更多，急停时往前冲过头再荡回来，
  // 左右快晃时来回荡得更大。ax 是每秒速度变了多少；dragSwing 是每单位变化多斜几度。
  const step = Math.max(dt, 0.001);
  const ax = clamp((d.vx - d.pvx) / step, 60), ay = clamp((d.vy - d.pvy) / step, 60);
  d.pvx = d.vx; d.pvy = d.vy;
  // 欠阻尼的弹簧：跟上去时带一点晃（阻尼小一点，荡得起来）。撞墙扁下去的 wx / wy 也是弹簧，弹回来带一点过头。
  // 遇到长帧，分小步积分，避免一帧内直接甩到极限。
  const steps = Math.max(1, Math.ceil(dt * 120)), h = dt / steps;
  for (let i = 0; i < steps; i++) {
    d.av += ((targetAngle + ax * dragSwing - d.angle) * 170 - d.av * 10) * h; d.angle = clamp(d.angle + d.av * h, dragMaxTilt + 8);
    d.sv += ((targetSy - ay * dragSwing * 0.003 - d.sy) * 170 - d.sv * 10) * h; d.sy = clamp(d.sy + d.sv * h, 0.12);
    d.wxv += (-d.wx * 260 - d.wxv * 11) * h; d.wx += d.wxv * h;
    d.wyv += (-d.wy * 260 - d.wyv * 11) * h; d.wy += d.wyv * h;
  }
  const sx = 1 - d.sy * 0.5 - d.wx + d.wy * 0.6, sy = 1 + d.sy + d.wx * 0.6 - d.wy;
  bear.style.transform = sway(d.angle, sx, sy);
  // 汗滴跟随少许，惊吓线、星星、撞墙烟留在各自的安全区内。
  marks.style.transform = `translateX(${clamp(d.angle * .24, 4)}px)`;
  d.raf = requestAnimationFrame(leanStep);
}
/** 松手：快就甩出去（交给主进程滑），慢就原地落地。返回给主进程的速度（像素 / 毫秒），不甩就是 null。 */
function leanRelease() {
  const d = lean;
  if (!d) return null;
  const { flingMin = 0.5, panicSpeed = 1.8 } = feel.bear;
  const recent = performance.now() - d.at < 80; // 松手前停住了就不算甩
  const speed = Math.hypot(d.vx, d.vy);
  if (!recent || speed < flingMin) { leanEnd(); return null; }
  d.fling = true; d.wx0 = window.screenX; d.wy0 = window.screenY;
  if (speed >= panicSpeed) { // 甩太快：慌了
    d.panic = true;
    clearMarks('sweat');
    const back = d.vx >= 0 ? 'is-back-left' : 'is-back-right'; // 汗往后飞（和滑的方向相反）
    showMark('sweat', { cls: `is-panic ${back}`, ms: 60000 });
    showMark('sweat', { cls: `is-panic is-two ${back}`, ms: 60000 });
    showMark('sweat', { cls: `is-panic is-three ${back}`, ms: 60000 });
    showMark('shock', { ms: 60000, stay: true, cls: d.vx >= 0 ? 'is-front-right' : 'is-front-left' }); // 惊吓线在前面那侧，汗往后飞，两边不挤
  }
  return { vx: d.vx, vy: d.vy };
}
/** 主进程说：撞边了 / 停下了。 */
function leanFling(info) {
  const d = lean;
  if (!d || !d.fling || !info) return;
  if (info.kind === 'hit') {
    const { hardHit = 1.6 } = feel.bear;
    const speed = Number(info.speed) || 0;
    const hit = Math.min(0.2, 0.05 + speed * 0.06); // 撞得越快扁得越多
    if (info.side === 'left' || info.side === 'right') { d.wx = hit; d.wxv = 0; d.av += (info.side === 'left' ? 1 : -1) * 120 * hit; }
    else { d.wy = hit; d.wyv = 0; }
    showMark('puff', { cls: `is-wall is-wall-${info.side}` });
    if (speed >= hardHit && !d.dizzy) { d.dizzy = true; showMark('stars', { ms: 60000, stay: true }); }
  } else if (info.kind === 'stop') leanEnd();
}
let egg = null; // 落地后的小尾巴（甩汗、晕乎乎）还在演：{ timers }
function endEgg() {
  if (!egg) return;
  egg.timers.forEach(clearTimeout);
  egg = null;
  if (!face && !turn) restPose();
  clearMarks('stars', 'shock');
}
function leanEnd() {
  const d = lean;
  if (!d) return;
  cancelAnimationFrame(d.raf);
  lean = null;
  const { landSquash = 0.06, landMs = 380, dizzyMs = 1800 } = feel.bear;
  const from = bear.style.transform || 'none';
  bear.style.transform = '';
  marks.style.transform = '';
  clearMarks('sweat', 'shock');
  // 落地：两只脚边各冒一小团烟。
  showMark('puff', { cls: 'is-left' }); showMark('puff', { cls: 'is-right' });
  const tilt = -d.angle * .3;
  if (d.dizzy) {
    // 晕了：落地后脚底不动、身子左右晃悠悠，越晃越小，头上星星转着；晃完摇摇头回神。
    const s = landSquash;
    bearPlay([
      { transform: from },
      { transform: sway(tilt, 1 + s, 1 - s), offset: 0.08 },
      { transform: sway(-6, 1.01, .99), offset: 0.24, easing: 'ease-in-out' },
      { transform: sway(5, .99, 1.01), offset: 0.42, easing: 'ease-in-out' },
      { transform: sway(-4), offset: 0.58, easing: 'ease-in-out' },
      { transform: sway(3), offset: 0.72, easing: 'ease-in-out' },
      { transform: sway(-2), offset: 0.82 },
      { transform: sway(1.5), offset: 0.88 }, // 摇摇头
      { transform: sway(-1.5), offset: 0.93 },
      { transform: 'none' },
    ], dizzyMs, 'dizzy');
    egg = { timers: [setTimeout(() => clearMarks('stars'), dizzyMs * 0.8)] };
    return;
  }
  if (d.panic) {
    // 慌过了：落地重一点，再甩甩身子（汗往两边飞掉），闭眼松一口气。
    const s = landSquash * 1.8;
    bearPlay([
      { transform: from },
      { transform: sway(tilt, 1 + s, 1 - s), offset: 0.16 },
      { transform: sway(0, 1 - s * .4, 1 + s * .4), offset: 0.3 },
      { transform: 'none', offset: 0.4 },
      { transform: sway(4), offset: 0.5 },
      { transform: sway(-4), offset: 0.6 },
      { transform: sway(3), offset: 0.7 },
      { transform: sway(-2), offset: 0.8 },
      { transform: 'none' },
    ], landMs * 3, 'shake');
    const timers = [];
    timers.push(setTimeout(() => { showMark('sweat', { cls: 'is-off is-back-left' }); showMark('sweat', { cls: 'is-off is-back-right' }); }, landMs * 1.3));
    timers.push(setTimeout(() => { if (egg && !turn && !face && !selected) bear.className = 'bear stand blink'; }, landMs * 2.3)); // 呼——
    timers.push(setTimeout(() => endEgg(), landMs * 3.4));
    egg = { timers };
    return;
  }
  bearPlay([
    { transform: from },
    { transform: sway(tilt, 1 + landSquash, 1 - landSquash), offset: 0.35 },
    { transform: `scale(${1 - landSquash * 0.3}, ${1 + landSquash * 0.3})`, offset: 0.7 },
    { transform: 'none' },
  ], landMs, 'land');
}

// 键盘或鼠标刚用过时，先不换表情。
let idleFeel = { quietMs: 8000 };
let lastInputAt = 0;
function idleOk() {
  return !reduced && !document.hidden && !selected && !down && !noteDown && !bearBusy()
    && !pet.classList.contains('is-expecting') && parcel.dataset.phase !== 'installing'
    && Date.now() - lastInputAt >= idleFeel.quietMs;
}

function showKeys(press) {
  if (!press || typeof press !== 'object') return;
  if (press.motion) {
    lastInputAt = Date.now();
    readSinceInput = false;
    endFace();
  }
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
  if (kind === 'arrive') { bearArrive(); return; }
  if (kind === 'face') { playFace(CHECK_FACES[checkFace++ % CHECK_FACES.length], true); return; } // 检核菜单「换个表情」：依次轮一遍
  if (kind === 'fling') { leanFling(value); return; } // 甩出去：撞边、停下
  if (kind === 'gulp') { pet.classList.remove('is-expecting'); bearGulp(); }
  else if (kind === 'board') { if (value === 'open') bearTurn(); else bearGulp(); } // 小镇窗口从熊这里长出来 / 收回熊这里
  else if (kind === 'expect') {
    if (value) { endFace(); endTurn(); endArrive(); }
    pet.classList.toggle('is-expecting', value === true);
  }
});

/* ---- 新版的包裹：下载进度、下好了点开才换、刚换上新版的标签 ---- */
const parcel = document.getElementById('parcel');
const petTag = document.getElementById('petTag');
let tagShown = '';
function labelParcel() {
  if (parcel.hidden) return;
  const phase = parcel.dataset.phase;
  const id = phase === 'ready' ? 'slip.ready' : phase === 'installing' ? 'slip.installing' : 'slip.downloading';
  parcel.setAttribute('aria-label', NotePair.t(id, { version: parcel.dataset.version || '' }));
}
NotePair.onChange(labelParcel);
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
  parcel.dataset.version = status.version || '';
  labelParcel();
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
  labelParcel();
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
function pullStart() {
  const rect = paperOnScreen();
  document.body.classList.add('is-pulling');
  bear.className = 'bear stand';
  window.doubear?.noteStart(rect);
}
function pullEnd() {
  window.doubear?.noteEnd();
  document.body.classList.remove('is-pulling');
  if (bear.style.transform) { bear.style.transform = ''; }
}

pet.addEventListener('pointerdown', event => {
  if (event.button !== 0) return;
  endFace(); endTurn(); endArrive();
  lastInputAt = Date.now(); readSinceInput = false;
  // 等着冒小纸时又按下去：这是双击的第二下，不选中、不冒纸。
  const second = !!selectTimer;
  cancelPendingSelect();
  down = { x: event.screenX, y: event.screenY, second };
  moved = false;
  try { pet.setPointerCapture(event.pointerId); } catch { /* 已捕获 */ }
});
pet.addEventListener('pointermove', event => {
  if (!down) return;
  if (moved) { leanMove(event); return; }
  if (Math.hypot(event.screenX - down.x, event.screenY - down.y) < 6) return;
  moved = true;
  setSelected(false);
  // 拖着走：鼠标换成攥紧的手，松手换回来。
  document.body.classList.add('is-moving');
  window.doubear?.dragStart();
  leanStart(event);
});
function finish(cancelled = false) {
  if (!down) return;
  const { second } = down;
  down = null;
  document.body.classList.remove('is-moving');
  if (moved) {
    // 拖得飞快时松手就甩出去（cancelled 是被系统打断的，不甩）。
    const fling = cancelled ? (leanEnd(), null) : leanRelease();
    window.doubear?.dragEnd(fling);
    setSelected(false);
  } else if (!cancelled && !second) {
    lastTapAt = performance.now();
    selectTimer = setTimeout(() => { selectTimer = 0; setSelected(!selected); }, SELECT_WAIT_MS);
  }
}
window.addEventListener('pointerup', () => finish());
window.addEventListener('pointercancel', () => finish(true));
pet.addEventListener('lostpointercapture', () => finish(true));
// 双击听在整页上：第二下落在小纸上也算（小纸和小熊是兄弟节点，冒不到小熊身上）。包裹自己管自己。
document.addEventListener('dblclick', event => {
  if (event.target.closest?.('.parcel')) return;
  event.preventDefault();
  cancelPendingSelect();
  if (moved) { moved = false; return; }
  // 转身还是接住，看主进程是开窗还是关窗（pet:react 'board'）。
  setSelected(false); window.doubear?.toggle();
});
pet.addEventListener('contextmenu', event => { event.preventDefault(); cancelPendingSelect(); setSelected(false); window.doubear?.menu(); });
window.addEventListener('keydown', event => {
  if (event.key === 'Escape') { cancelPendingSelect(); setSelected(false); }
  if (selected && event.key === 'Enter' && !event.repeat && !event.defaultPrevented) {
    pullStart(); pullEnd(); setSelected(false);
  }
});
window.addEventListener('blur', () => { cancelPendingSelect(); if (!down && !noteDown) setSelected(false); });

newNote.addEventListener('pointerdown', event => {
  if (event.button !== 0 || noteDown) return;
  event.preventDefault(); event.stopPropagation();
  const threshold = performance.now() - lastTapAt < DOUBLE_MS ? 8 : 5;
  noteDown = { id: event.pointerId, x: event.screenX, y: event.screenY, threshold, started: false, popped: false };
  newNote.setPointerCapture(event.pointerId);
});
newNote.addEventListener('pointermove', event => {
  if (!noteDown || noteDown.id !== event.pointerId) return;
  const dx = event.screenX - noteDown.x, dy = event.screenY - noteDown.y;
  const dist = Math.hypot(dx, dy);
  if (!noteDown.started) {
    if (dist < noteDown.threshold) return;
    moved = true; // 这次已经在拉贴，松手后补发的 dblclick 也不能再开关小镇。
    noteDown.started = true; pullStart();
  }
  if (noteDown.popped) return;
  const limit = feel.pull.popDistance;
  if (dist >= limit) { noteDown.popped = true; bearPop(dx); }
  else bearTug(dx, dy, dist / limit);
});
function finishNote(event) {
  if (!noteDown || noteDown.id !== event.pointerId) return;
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
    event.preventDefault();
    if (selected && !event.repeat) { pullStart(); pullEnd(); setSelected(false); }
  }
});

// 读取待机呼吸和表情的手感参数。
window.doubear?.feel?.().then(next => {
  if (next?.idle) idleFeel = next.idle;
  if (next?.pull && next?.bear) feel = next;
  // 待机呼吸的快慢、幅度交给 CSS（pet.css 的 bear-breath）；幅度 0 就是不呼吸。
  if (Number.isFinite(next?.bear?.breathMs)) document.body.style.setProperty('--breath-ms', `${next.bear.breathMs}ms`);
  if (Number.isFinite(next?.bear?.breathAmp)) document.body.style.setProperty('--breath-amp', String(Math.min(.035, Math.max(0, next.bear.breathAmp))));
}, () => {}).finally(() => scheduleFace());
// 运行中切换系统减少动画，立即回到可操作的静止姿态。
motionPreference.addEventListener?.('change', event => {
  reduced = event.matches;
  if (!reduced) { scheduleFace(); return; }
  clearTimeout(faceTimer);
  if (lean) { cancelAnimationFrame(lean.raf); lean = null; }
  endFace(); endTurn(); endArrive(); endEgg(); stopMotion(); clearMarks();
  marks.style.transform = '';
  restPose();
});
// 兜底：若主进程未发 arrive（或非标准页面环境），最多等 650ms 就自动出场/显出熊，绝不让熊一直隐身。
const arriveFallback = setTimeout(() => {
  if (document.body.classList.contains('is-arriving') && !arriving) bearArrive();
}, 650);
