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
  endFace(); endTurn();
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
  endFace(); endTurn();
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

/* ---- 小镇窗口打开时（双击、托盘）：熊按 3D 方式转到背面，扭两下屁股、回头偷瞄一眼，再转回来 ----
   主进程开窗时发 pet:react 'board' 'open'；关窗时发 'close'，熊压扁一下把窗口「接回来」。
   用一张背面图（assets/bear/pose/back.png，背上露出粉色 7 字尾巴）：静止图转到侧面看不见时换成背面图，再转出来；回来同理。
   背面图还没有时不转（用户 11-25：转身要用背面图）。回头偷瞄图（back-peek.png）没有时只扭屁股。见《设计记录》10.2、11。 */
const FRONT = bear.getAttribute('src');
const BACK = 'assets/bear/pose/back.png';
const PEEK = 'assets/bear/pose/back-peek.png';
const imageReady = new Map(); // 图 → Promise<boolean>：读得出来没有
function loadImage(src) {
  if (!imageReady.has(src)) imageReady.set(src, new Promise(resolve => {
    const img = new Image();
    img.onload = () => img.decode().then(() => resolve(true), () => resolve(true));
    img.onerror = () => resolve(false);
    img.src = src;
  }));
  return imageReady.get(src);
}
const loadBack = () => loadImage(BACK);
let turn = null; // 正在转：{ cancelled }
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
  stopIdle(); endFace(); endTurn(); bearMotion?.cancel(); bear.style.transform = '';
  clearMarks();
  const t = { cancelled: false };
  turn = t;
  const { turnMs = 170, turnHoldMs = 900 } = feel.bear;
  const step = (frames, ms) => {
    bearKind = 'turn';
    bearMotion = bear.animate(frames, { duration: ms, easing: 'linear' }); // 每段的快慢写在关键帧自己的 easing 上
    return bearMotion.finished.then(() => !t.cancelled, () => false);
  };
  // 一个姿态：绕竖轴转 ry 度，再横竖各缩放一点（压低蓄力、转的时候身子拔高、落定时压扁）。
  const k = (ry, sx = 1, sy = 1, more = {}) => ({ transform: `perspective(700px) rotateY(${ry}deg) scale(${sx}, ${sy})`, ...more });
  // 转过去（懒懒的）：先往反方向拧一下、身子压低蓄力，再越转越快转到侧面看不见。
  if (!await step([k(0, 1, 1, { easing: 'ease-out' }), k(-14, 1.03, 0.96, { offset: 0.4, easing: 'cubic-bezier(.55, 0, .9, .45)' }), k(90, 0.98, 1.03)], turnMs * 1.9)) return;
  bear.src = BACK; document.body.classList.add('is-turned');
  // 转到背面：冲过头一点，晃一下停住（软陶的重量）。
  if (!await step([k(-90, 0.98, 1.03, { easing: 'cubic-bezier(.2, .7, .4, 1)' }), k(9, 1.02, 0.98, { offset: 0.5, easing: 'ease-in-out' }), k(-3, 1, 1, { offset: 0.78, easing: 'ease-in-out' }), k(0)], turnMs * 2.2)) return;
  // 背对着：先扭两下屁股。一张图没法弯腰，就绕胸口转：头几乎不动，屁股连着背上的 7 左右甩。
  const { wiggleDeg = 6, peekMs = 900 } = feel.bear;
  const w = (deg, more = {}) => ({ transform: `rotate(${deg}deg) scale(${1 + Math.abs(deg) * 0.004}, ${1 - Math.abs(deg) * 0.003})`, transformOrigin: '50% 38%', easing: 'ease-in-out', ...more });
  if (!await step([w(0), w(0, { offset: 0.16 }), w(-wiggleDeg, { offset: 0.3 }), w(wiggleDeg, { offset: 0.48 }), w(-wiggleDeg * 0.8, { offset: 0.64 }), w(wiggleDeg * 0.6, { offset: 0.8 }), w(0)], turnHoldMs)) return;
  // 再回头偷瞄一眼、坏笑一下（只换头，直接换图）；没有这张图就跳过。
  if (await loadImage(PEEK) && !t.cancelled) {
    bear.src = PEEK; // 回头是一下扭过来的（直接换图），配一下压扁当「猛一回头」
    const ok = await step([
      { transform: 'scale(1.035, .965)', easing: 'ease-out' },
      { transform: 'rotate(-3deg) scale(1.01, .99)', offset: 0.18, easing: 'ease-in-out' },
      { transform: 'rotate(-2deg)', offset: 0.75, easing: 'ease-in' },
      { transform: 'none' },
    ], peekMs);
    if (!ok) return;
    bear.src = BACK;
  }
  // 转回来（干脆）：不蓄力，一下转到侧面。
  if (!await step([k(0, 1, 1, { easing: 'cubic-bezier(.5, 0, .9, .5)' }), k(90, 0.98, 1.03)], turnMs * 0.85)) return;
  bear.src = FRONT; document.body.classList.remove('is-turned');
  // 回正：冲过头更多、来回弹两下，落定时压扁一下——「好啦，转回来了」。
  if (!await step([
    k(-90, 0.98, 1.03, { easing: 'cubic-bezier(.15, .8, .35, 1)' }),
    k(16, 1.03, 0.96, { offset: 0.42, easing: 'ease-in-out' }),
    k(-7, 0.99, 1.02, { offset: 0.66, easing: 'ease-in-out' }),
    k(3, 1.01, 0.99, { offset: 0.85, easing: 'ease-in-out' }),
    k(0),
  ], turnMs * 2.8)) return;
  turn = null;
}

/* ---- 漫画符号（样子在 pet.css 的 .mark）：只在少数时刻冒一下，一两秒就消失；只表达熊自己的状态 ---- */
const marks = document.getElementById('bearMarks');
const MARK_SVG = {
  dots: '<svg class="mark mark--dots" viewBox="0 0 44 16"><circle cx="7" cy="10" r="2.9"/><circle cx="21" cy="8.6" r="2.9"/><circle cx="35" cy="10.4" r="2.9"/></svg>',
  zz: '<svg class="mark mark--zz" viewBox="0 0 40 34"><path d="M4.5 17.2c4.2-.5 8.6-.2 12.8-.7L5.2 30c4.4-.3 8.9 0 13.4-.6"/><path d="M23.2 4.3c3-.4 6-.2 9-.5l-8.3 8.8c3.1-.2 6.1 0 9.2-.4" style="stroke-width:2.1"/></svg>',
  sweat: '<svg class="mark mark--sweat" viewBox="0 0 20 28"><path d="M10 2.6C8.1 7.2 3.3 12.4 3.3 17.6c0 4.4 3 7.7 6.9 7.7 3.8 0 6.7-3.3 6.6-7.6C16.7 12.7 12 7.3 10 2.6Z" fill="#9fd3ec"/><path class="hl" d="M6.9 16.3c-.4 1.9.2 3.8 1.6 5"/></svg>',
  puff: '<svg class="mark mark--puff" viewBox="0 0 32 20"><path d="M6 16.4c-3 .1-3.6-4.3-.6-5 .1-3.9 5-5.4 7.4-2.4 1.6-4 7.4-3.8 8.3.6 3.4-1 6.3 2.1 4.9 5 2.5 1 2 4.1-1 4.1H7c-1.8 0-2.4-1.5-1-2.3Z"/></svg>',
};
function showMark(name, { ms, cls = '' } = {}) {
  if (reduced || !MARK_SVG[name]) return null;
  marks.insertAdjacentHTML('beforeend', MARK_SVG[name]);
  const el = marks.lastElementChild;
  if (cls) el.classList.add(cls);
  if (ms) el.style.setProperty('--mark-ms', `${ms}ms`);
  el.addEventListener('animationend', event => { if (event.target === el) el.remove(); });
  setTimeout(() => el.remove(), (ms ?? 1800) + 300); // 兜底：动画没跑完（窗口藏起）也收掉
  return el;
}
function clearMarks(...names) {
  for (const el of [...marks.children]) {
    if (!names.length || names.some(name => el.classList.contains(`mark--${name}`))) el.remove();
  }
}

/* ---- 偶尔的表情：没人碰、也没在用电脑时，隔一阵换一下脸（闭眼眨一下、低头瞄口袋、瞟旁边、打个小哈欠），停一会儿换回 ----
   图是局部改过的静止图（只有脸不同，见《设计记录》10.2），所以直接换图，不淡入淡出——眨眼、转眼珠本来就是一下子的事；
   呼吸、形变照常叠在上面。一按键、一碰熊、一拖、一转身、伸懒腰，立刻换回正脸。 */
const FACES = {
  blink: 'assets/bear/face/blink.png',
  pocket: 'assets/bear/face/look-pocket.png',
  side: 'assets/bear/face/look-side.png',
  yawn: 'assets/bear/face/yawn.png',
};
// 眨眼最常见，打哈欠最少。
const FACE_WEIGHTS = [['blink', 5], ['pocket', 2], ['side', 2], ['yawn', 1]];
const CHECK_FACES = ['blink', 'pocket', 'side', 'yawn'];
let checkFace = 0;
let facesLoaded = null;
let faceTimer = 0;
let face = null; // 正在换脸：{ timers }
function loadFaces() {
  facesLoaded ??= Promise.all(Object.values(FACES).map(src => { const img = new Image(); img.src = src; return img.decode(); }))
    .then(() => true, () => { facesLoaded = null; return false; });
  return facesLoaded;
}
function endFace() {
  if (!face) return;
  face.timers.forEach(clearTimeout);
  face = null;
  bear.src = FRONT;
  clearMarks('dots', 'zz');
}
function pickFace() {
  let r = Math.random() * FACE_WEIGHTS.reduce((sum, [, w]) => sum + w, 0);
  for (const [name, w] of FACE_WEIGHTS) { r -= w; if (r < 0) return name; }
  return 'blink';
}
/** 一段换脸：[[图, 停多久], …] 依次换，最后回正脸。force：检核菜单点的，不看时机。 */
async function playFace(name, force = false) {
  if (reduced || !(await loadFaces())) return;
  if (!force && (face || turn || idleRun || lean || !idleOk())) return;
  if (turn || idleRun || lean) return; // 检核时也不和转身、伸懒腰、拖动抢
  endFace();
  const { blinkMs = 160, lookMs = 1800, yawnMs = 1500 } = idleFeel;
  const steps = {
    blink: Math.random() < 0.3 ? [[FACES.blink, blinkMs], [FRONT, blinkMs * 1.4], [FACES.blink, blinkMs]] : [[FACES.blink, blinkMs]],
    pocket: [[FACES.pocket, lookMs]],
    side: [[FACES.side, lookMs]],
    yawn: [[FACES.yawn, yawnMs], [FACES.blink, blinkMs * 2]],
  }[name] ?? [];
  const f = { timers: [] };
  face = f;
  let at = 0;
  for (const [src, ms] of steps) {
    f.timers.push(setTimeout(() => { if (face === f) bear.src = src; }, at));
    at += ms;
  }
  f.timers.push(setTimeout(() => { if (face === f) endFace(); }, at));
  // 瞟旁边时头边冒「…」（发呆）；打哈欠时飘起 z（犯困）。眨眼、看口袋太常见或太轻，不配符号。
  if (name === 'side') f.timers.push(setTimeout(() => { if (face === f) showMark('dots', { ms: lookMs - 250 }); }, 250));
  if (name === 'yawn') f.timers.push(setTimeout(() => { if (face === f) showMark('zz', { ms: yawnMs + blinkMs * 2 }); }, 150));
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
   左右只用形变，不出侧身图（用户 11-25 定，见《柒豆熊IP-设计记录》第 10 节）。 */
let lean = null; // { x, y, at, vx, vy, angle, av, sy, sv, last, raf }
function leanStart(event) {
  if (reduced) return;
  stopIdle(); endFace(); endTurn(); bearMotion?.cancel();
  const now = performance.now();
  lean = { x: event.screenX, y: event.screenY, at: now, vx: 0, vy: 0, angle: 0, av: 0, sy: 0, sv: 0, last: now, raf: 0 };
  lean.raf = requestAnimationFrame(leanStep);
  showMark('sweat'); // 被拎起来，有点慌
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
  marks.style.transform = bear.style.transform; // 汗滴跟着头走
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
  marks.style.transform = '';
  clearMarks('sweat');
  // 落地：两只脚边各冒一小团烟。
  showMark('puff', { cls: 'is-left' }); showMark('puff', { cls: 'is-right' });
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
let idleFeel = { firstMs: 60000, minMs: 240000, maxMs: 480000, quietMs: 8000, frameMs: 125, fadeMs: 120, faceMinMs: 45000, faceMaxMs: 150000, blinkMs: 160, lookMs: 1800, yawnMs: 1500 };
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
  if (force) { stopIdle(); endFace(); endTurn(); clearTimeout(idleTimer); bearMotion?.cancel(); bear.style.transform = ''; }
  else if (idleRun || !idleOk()) { scheduleIdle(3000); return; }
  const run = { timer: 0, fades: [], ending: false, force };
  idleRun = run;
  let i = 0;
  endFace();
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
  if (kind === 'face') { playFace(CHECK_FACES[checkFace++ % CHECK_FACES.length], true); return; } // 检核菜单「换个表情」：依次轮一遍
  idleReset();
  if (kind === 'gulp') { pet.classList.remove('is-expecting'); bearGulp(); }
  else if (kind === 'board') { if (value === 'open') bearTurn(); else bearGulp(); } // 小镇窗口从熊这里长出来 / 收回熊这里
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
  // 转身还是接住，看主进程是开窗还是关窗（pet:react 'board'）。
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
}, () => {}).finally(() => { scheduleIdle(idleFeel.firstMs); scheduleFace(); });
// 背面图、表情图启动时就读好：第一次双击、第一次换脸不用等图。
loadBack(); loadImage(PEEK); loadFaces();
