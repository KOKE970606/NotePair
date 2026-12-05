// 单击小熊，它肚子上的口袋里探出一张小纸，拖小纸拉出便利贴；拖熊本体是移动；双击打开小镇。
const pet = document.getElementById('pet');
const bear = pet.querySelector('img');
const cue = document.getElementById('noteCue');
const newNote = document.getElementById('newNote');
const portal = document.getElementById('bearPortal');
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
if (!reduced) document.body.classList.add('is-arriving');
let down = null;
let moved = false;
let selected = false;
let noteDown = null;
// 单击后先等一下再冒小纸（用户 11-27：第一下就冒出来的小纸正好盖在肚子上，双击的第二下常点到纸上，
// 窗口没开没关，手一抖还被当成拽便利贴）。等的这段里又按下去，就是双击，小纸不出来。
const SELECT_WAIT_MS = 320;
// 第一下松手后这么久之内按到小纸上，也算双击的第二下，不拽便利贴（Windows 默认双击间隔 500ms）。
const DOUBLE_MS = 500;
let selectTimer = 0;
let lastTapAt = 0;
function cancelPendingSelect() { clearTimeout(selectTimer); selectTimer = 0; }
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
  stopIdle(); endEgg();
  endFace(); endTurn(); endArrive();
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
  endFace(); endTurn(); endArrive();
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
let arriving = null; // 正在出场：{ cancelled, raf, portalAnim, timer }
function clearArriveVars() {
  bear.style.transformOrigin = '';
  pet.style.removeProperty('--shadow-sx');
  pet.style.removeProperty('--shadow-sy');
  pet.style.removeProperty('--shadow-op');
}
function endArrive() {
  if (!arriving) {
    document.body.classList.remove('is-arriving');
    pet.classList.remove('is-shaking');
    clearArriveVars();
    if (portal) portal.hidden = true;
    return;
  }
  arriving.cancelled = true;
  if (arriving.raf) cancelAnimationFrame(arriving.raf);
  clearTimeout(arriving.timer);
  arriving.portalAnim?.cancel();
  arriving = null;
  if (bearKind === 'arrive') bearMotion?.cancel();
  bear.style.opacity = '';
  bear.style.clipPath = '';
  bear.style.transform = '';
  clearArriveVars();
  bear.src = FRONT;
  document.body.classList.remove('is-arriving', 'is-turned');
  pet.classList.remove('is-shaking');
  if (portal) portal.hidden = true;
  clearMarks('sparkle', 'dust', 'ring');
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
async function bearArrive() {
  if (reduced) { endArrive(); return; }
  if (down || noteDown) return;
  stopIdle(); endFace(); endTurn(); endEgg(); endArrive();
  bearMotion?.cancel(); bear.style.transform = '';
  clearMarks();
  const a = { cancelled: false, raf: 0, portalAnim: null, timer: 0 };
  arriving = a;
  document.body.classList.add('is-arriving');
  pet.style.setProperty('--shadow-op', '0');
  // 预热背面图，最多等 120ms 不卡开场；没加载好就不换背面图照样转。
  const hasBack = await Promise.race([loadBack(), new Promise(r => setTimeout(() => r(false), 120))]);
  if (arriving !== a || a.cancelled) return;
  const { arriveAirMs = 380, arriveSpins = 2, arriveLandMs = 350, arriveSquash = 0.34 } = feel.bear;

  // 0. 脚底纸洞「啵」地猛撑开（90ms）
  if (portal) {
    portal.hidden = false;
    a.portalAnim = portal.animate([
      { transform: 'scale(.05, .08)', opacity: 0 },
      { transform: 'scale(1.16, 1.08)', opacity: 1, offset: .6 },
      { transform: 'scale(1)', opacity: 1 },
    ], { duration: 90, easing: 'cubic-bezier(.34, 1.56, .64, 1)' });
    await a.portalAnim.finished.catch(() => {});
    if (arriving !== a || a.cancelled) return;
  }

  // 1. 单 rAF 五拍体积守恒形变 + 地面影子联动 + 极速 2 圈 3D 旋转
  bear.style.opacity = '1';
  bear.style.transformOrigin = '50% 58%';
  const totalDeg = Math.max(1, Math.round(arriveSpins)) * 360;
  let portalClosed = false;
  await new Promise(resolve => {
    const start = performance.now();
    const lerp = (u, v, k) => u + (v - u) * k;
    const tick = now => {
      if (arriving !== a || a.cancelled) { resolve(); return; }
      const t = Math.min(1, (now - start) / arriveAirMs);

      let y = 0;
      let sx = 1;
      let sy = 1;
      let tilt = 0;
      let shScale = 0.42;
      let shOp = 0;

      if (t <= 0.12) {
        // 第1拍：出洞压扁蓄力（长宽反差积蓄弹射势能）
        const p = t / 0.12;
        y = lerp(16, 12.5, p);
        sx = lerp(0.55, 1.18, p);
        sy = lerp(0.55, 0.72, p);
        tilt = -3 * p;
        shOp = 0;
      } else if (t <= 0.44) {
        // 第2拍：剧烈竖向拉长弹射起跳（长软陶柱 + 前倾，影子升空变小淡）
        const p = (t - 0.12) / 0.32;
        const easeOut = 1 - Math.pow(1 - p, 2.8);
        y = lerp(12.5, -13, easeOut);
        const mid = Math.sin(p * Math.PI);
        sx = lerp(0.68, 0.94, easeOut) - mid * 0.04;
        sy = lerp(1.32, 1.04, easeOut) + mid * 0.06;
        tilt = -9 * (1 - p * 0.8);
        shScale = lerp(0.82, 0.42, easeOut);
        shOp = lerp(0.55, 0.26, easeOut);
      } else if (t <= 0.58) {
        // 第3拍：顶点滞空团身成圆球（横向鼓圆、俏皮偏角，影子最淡最小）
        const p = (t - 0.44) / 0.14;
        const bulge = Math.sin(p * Math.PI);
        y = -13 - bulge * 0.8;
        sx = 1 + bulge * 0.16;
        sy = 1 - bulge * 0.15;
        tilt = 6 * bulge;
        shScale = 0.4;
        shOp = 0.25;
      } else {
        // 第4拍：重力加速俯冲再拉长（越落越猛，影子迅速放大变黑提示撞击）
        const q = (t - 0.58) / 0.42;
        const fall = Math.pow(q, 2.5);
        y = -13 * (1 - fall);
        sx = lerp(1.04, 0.72, fall);
        sy = lerp(0.96, 1.34, fall);
        tilt = 5 * Math.sin(q * Math.PI * 0.8);
        shScale = lerp(0.42, 1.28, fall);
        shOp = lerp(0.26, 0.88, fall);
      }

      pet.style.setProperty('--shadow-sx', shScale.toFixed(2));
      pet.style.setProperty('--shadow-sy', shScale.toFixed(2));
      pet.style.setProperty('--shadow-op', shOp.toFixed(2));

      if (t < 0.24) {
        const clip = (1 - t / 0.24) * 24;
        bear.style.clipPath = `inset(0 0 ${clip.toFixed(1)}% 0)`;
      } else if (bear.style.clipPath) {
        bear.style.clipPath = '';
      }
      if (!portalClosed && t >= 0.18 && portal) {
        portalClosed = true;
        a.portalAnim = portal.animate([{ transform: 'scale(1)', opacity: 1 }, { transform: 'scale(.04, .08)', opacity: 0 }], { duration: 100, easing: 'ease-in' });
        a.portalAnim.finished.then(() => { if (arriving === a && !a.cancelled) portal.hidden = true; }, () => {});
      }

      // 极速 3D 转圈：爆发旋转（1 - (1-t)^2.2），落前刹正回 0°
      const spin = 1 - Math.pow(1 - t, 2.2);
      const deg = (totalDeg * spin) % 360;
      const isBack = hasBack && deg > 90 && deg < 270;
      const nextSrc = isBack ? BACK : FRONT;
      if (bear.getAttribute('src') !== nextSrc) {
        bear.src = nextSrc;
        document.body.classList.toggle('is-turned', isBack);
      }
      const ry = isBack ? deg - 180 : (deg >= 270 ? deg - 360 : deg);
      bear.style.transform = `translateY(${y.toFixed(2)}vw) perspective(460px) rotate(${tilt.toFixed(1)}deg) rotateY(${ry.toFixed(1)}deg) scale(${sx.toFixed(3)}, ${sy.toFixed(3)})`;

      if (t < 1) a.raf = requestAnimationFrame(tick);
      else { a.raf = 0; resolve(); }
    };
    a.raf = requestAnimationFrame(tick);
  });
  if (arriving !== a || a.cancelled) return;

  // 2. 第5拍：砸地顿帧 + 影子横压放大 + 灰尘冲击波震动 + PUNCH 亮姿定格
  document.body.classList.remove('is-arriving', 'is-turned');
  bear.src = FRONT;
  bear.style.opacity = '';
  bear.style.clipPath = '';
  bear.style.transformOrigin = '';
  if (portal) portal.hidden = true;

  pet.style.setProperty('--shadow-sx', '1.55');
  pet.style.setProperty('--shadow-sy', '1.25');
  pet.style.setProperty('--shadow-op', '0.95');
  setTimeout(() => {
    if (arriving === a && !a.cancelled) {
      pet.style.removeProperty('--shadow-sx');
      pet.style.removeProperty('--shadow-sy');
      pet.style.removeProperty('--shadow-op');
    }
  }, Math.round(arriveLandMs * 0.45));

  pet.classList.remove('is-shaking'); void pet.offsetWidth; pet.classList.add('is-shaking');
  a.timer = setTimeout(() => pet.classList.remove('is-shaking'), 130);
  if (!keyCount.hidden) {
    keyCount.classList.remove('is-pop'); void keyCount.offsetWidth; keyCount.classList.add('is-pop');
  }
  showMark('ring', { ms: 340 });
  showMark('dust', { cls: 'is-left', ms: 540 });
  showMark('dust', { cls: 'is-right', ms: 540 });
  showMark('sparkle', { ms: 460 });

  const squashX = (1 + arriveSquash * 1.06).toFixed(3);
  const squashY = (1 - arriveSquash).toFixed(3);
  bearKind = 'arrive';
  bearMotion = bear.animate([
    { transform: `scale(${squashX}, ${squashY})` },
    { transform: `scale(${squashX}, ${squashY})`, offset: 0.15, easing: 'cubic-bezier(.2, 1.45, .4, 1)' },
    { transform: 'translateY(-4.5vw) rotate(-5deg) scale(.88, 1.14)', offset: 0.38, easing: 'ease-in-out' },
    { transform: 'rotate(2.2deg) scale(1.06, .94)', offset: 0.68, easing: 'ease-in-out' },
    { transform: 'none' },
  ], { duration: arriveLandMs, easing: 'linear' });
  await bearMotion.finished.catch(() => {});
  if (arriving === a) { bear.style.transform = ''; clearArriveVars(); arriving = null; }
}
async function bearTurn() {
  if (reduced || !(await loadBack())) return;
  if (down || noteDown) return;
  stopIdle(); endFace(); endTurn(); endArrive(); endEgg(); bearMotion?.cancel(); bear.style.transform = '';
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
  stopIdle(); endFace(); endTurn(); endArrive(); bearMotion?.cancel();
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
  const dt = Math.min(0.05, (now - d.last) / 1000);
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
  d.av += ((targetAngle + ax * dragSwing - d.angle) * 170 - d.av * 10) * dt; d.angle = clamp(d.angle + d.av * dt, dragMaxTilt + 8);
  d.sv += ((targetSy - ay * dragSwing * 0.003 - d.sy) * 170 - d.sv * 10) * dt; d.sy = clamp(d.sy + d.sv * dt, 0.12);
  d.wxv += (-d.wx * 260 - d.wxv * 11) * dt; d.wx += d.wxv * dt;
  d.wyv += (-d.wy * 260 - d.wyv * 11) * dt; d.wy += d.wyv * dt;
  const sx = 1 - d.sy * 0.5 - d.wx + d.wy * 0.6, sy = 1 + d.sy + d.wx * 0.6 - d.wy;
  bear.style.transform = `rotate(${d.angle.toFixed(2)}deg) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
  marks.style.transform = bear.style.transform; // 汗滴、星星跟着头走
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
  if (bear.getAttribute('src') === FACES.blink && !face) bear.src = FRONT;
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
  const tilt = (-d.angle * 0.3).toFixed(2);
  if (d.dizzy) {
    // 晕了：落地后脚底不动、身子左右晃悠悠，越晃越小，头上星星转着；晃完摇摇头回神。
    const s = landSquash;
    bearPlay([
      { transform: from },
      { transform: `rotate(${tilt}deg) scale(${1 + s}, ${1 - s})`, offset: 0.08 },
      { transform: 'rotate(-6deg) scale(1.01, .99)', offset: 0.24, easing: 'ease-in-out' },
      { transform: 'rotate(5deg) scale(.99, 1.01)', offset: 0.42, easing: 'ease-in-out' },
      { transform: 'rotate(-4deg)', offset: 0.58, easing: 'ease-in-out' },
      { transform: 'rotate(3deg)', offset: 0.72, easing: 'ease-in-out' },
      { transform: 'rotate(-2deg)', offset: 0.82 },
      { transform: 'rotate(1.5deg)', offset: 0.88 }, // 摇摇头
      { transform: 'rotate(-1.5deg)', offset: 0.93 },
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
      { transform: `rotate(${tilt}deg) scale(${1 + s}, ${1 - s})`, offset: 0.16 },
      { transform: `scale(${1 - s * 0.4}, ${1 + s * 0.4})`, offset: 0.3 },
      { transform: 'none', offset: 0.4 },
      { transform: 'rotate(4deg)', offset: 0.5 },
      { transform: 'rotate(-4deg)', offset: 0.6 },
      { transform: 'rotate(3deg)', offset: 0.7 },
      { transform: 'rotate(-2deg)', offset: 0.8 },
      { transform: 'none' },
    ], landMs * 3, 'shake');
    const timers = [];
    timers.push(setTimeout(() => { showMark('sweat', { cls: 'is-off is-back-left' }); showMark('sweat', { cls: 'is-off is-back-right' }); }, landMs * 1.3));
    timers.push(setTimeout(() => { if (egg && !turn && !face) bear.src = FACES.blink; }, landMs * 2.3)); // 呼——
    timers.push(setTimeout(() => endEgg(), landMs * 3.4));
    egg = { timers };
    return;
  }
  bearPlay([
    { transform: from },
    { transform: `rotate(${tilt}deg) scale(${1 + landSquash}, ${1 - landSquash})`, offset: 0.35 },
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
  if (kind === 'arrive') { clearTimeout(arriveFallback); void bearArrive(); return; }
  if (kind === 'stretch') { playStretch(true); return; } // 检核菜单「播一遍」
  if (kind === 'face') { playFace(CHECK_FACES[checkFace++ % CHECK_FACES.length], true); return; } // 检核菜单「换个表情」：依次轮一遍
  idleReset();
  if (kind === 'fling') { leanFling(value); return; } // 甩出去：撞边、停下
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
  if (event.key === 'Escape') setSelected(false);
  if (selected && event.key === 'Enter' && !event.repeat) {
    pullStart(); pullEnd();
  }
});
window.addEventListener('blur', () => { cancelPendingSelect(); if (!down && !noteDown) setSelected(false); });

newNote.addEventListener('pointerdown', event => {
  idleReset();
  if (event.button !== 0) return;
  event.preventDefault(); event.stopPropagation();
  // 双击慢了一点、小纸已经冒出来时，第二下落在纸上：不拽，交给双击。
  if (performance.now() - lastTapAt < DOUBLE_MS) return;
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
// 兜底：若主进程未发 arrive（或非标准页面环境），最多等 650ms 就自动出场/显出熊，绝不让熊一直隐身。
const arriveFallback = setTimeout(() => {
  if (document.body.classList.contains('is-arriving') && !arriving) void bearArrive();
}, 650);
