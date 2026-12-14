// 动画层页面：画跟手的纸（拉出）和飞回小熊的纸（回收）。坐标都是本窗口内的像素。
const paper = document.getElementById('paper');
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
let run = null;            // 拉出
const flights = new Map(); // 回收：id -> 状态
let frame = 0;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

/** 半隐式欧拉弹簧：返回新的 [位置, 速度]。 */
function spring(x, v, target, stiffness, damping, dt) {
  const a = stiffness * (target - x) - damping * v;
  v += a * dt;
  return [x + v * dt, v];
}

function drawPull(s) {
  const w = lerp(s.from.width, s.size.width, s.grow);
  const h = lerp(s.from.height, s.size.height, s.grow);
  // 抓点随纸一起长大：小纸时抓在中心，长成后抓在左上角附近。
  const gx = lerp(s.from.width / 2, s.grab.x, s.grow);
  const gy = lerp(s.from.height / 2, s.grab.y, s.grow);
  paper.style.width = `${w}px`;
  paper.style.height = `${h}px`;
  paper.style.transformOrigin = `${gx}px ${gy}px`;
  // 先沿拖动方向拉长，再整体倾斜；pulse 是「啵」那一下的放大回落。
  paper.style.transform = `translate(${s.x - gx}px, ${s.y - gy}px) rotate(${s.dir}rad) scale(${s.sx * s.pulse}, ${s.sy * s.pulse}) rotate(${-s.dir}rad) rotate(${s.tilt}deg)`;
  paper.style.setProperty('--small', String(1 - clamp(s.grow * 2.2, 0, 1)));
  paper.style.setProperty('--lift', String(s.lift));
  paper.style.setProperty('--shadow', String(s.shadow));
  paper.style.setProperty('--alpha', String(s.alpha));
}

function stepPull(s, now, dt) {
  const f = s.feel;
  if (s.phase === 'tension') {
    // 第一拍：纸卡在熊手里，只跟一部分，被朝光标方向拉长；纸不长大。
    const dx = s.cursor.x - s.origin.x;
    const dy = s.cursor.y - s.origin.y;
    const dist = Math.hypot(dx, dy);
    const t = clamp(dist / f.popDistance, 0, 1);
    if (dist > 2) s.dir = Math.atan2(dy, dx);
    [s.x, s.vx] = spring(s.x, s.vx, s.origin.x + dx * f.tensionFollow, 600, 40, dt);
    [s.y, s.vy] = spring(s.y, s.vy, s.origin.y + dy * f.tensionFollow, 600, 40, dt);
    s.sx = 1 + f.tensionStretch * t;
    s.sy = 1 - 0.3 * f.tensionStretch * t;
    if (dist >= f.popDistance) {
      // 第二拍：啵。脱手，给一个放大的冲量。
      s.phase = 'follow';
      s.vp = f.popKick * 34;
    }
  } else if (s.phase === 'follow') {
    // 第三拍：脱手后按时间展开，同时完全跟手。
    [s.x, s.vx] = spring(s.x, s.vx, s.cursor.x, f.followStiffness, f.followDamping, dt);
    [s.y, s.vy] = spring(s.y, s.vy, s.cursor.y, f.followStiffness, f.followDamping, dt);
    [s.grow, s.vg] = spring(s.grow, s.vg, 1, f.unfoldStiffness, f.unfoldDamping, dt);
    s.grow = clamp(s.grow, 0, 1);
    const want = clamp(s.vx * f.tiltPerSpeed, -f.maxTilt, f.maxTilt);
    [s.tilt, s.vt] = spring(s.tilt, s.vt, want, f.tiltStiffness, f.tiltDamping, dt);
    s.lift = f.liftShadow * s.grow;
  } else if (s.phase === 'settle') {
    const tx = s.rect.x + s.grab.x;
    const ty = s.rect.y + s.grab.y;
    [s.x, s.vx] = spring(s.x, s.vx, tx, f.settleStiffness, f.settleDamping * 1.6, dt);
    [s.y, s.vy] = spring(s.y, s.vy, ty, f.settleStiffness, f.settleDamping * 1.6, dt);
    [s.tilt, s.vt] = spring(s.tilt, s.vt, 0, f.settleStiffness, f.settleDamping, dt);
    [s.grow, s.vg] = spring(s.grow, s.vg, 1, f.settleStiffness, f.settleDamping * 1.8, dt);
    s.grow = clamp(s.grow, 0, 1);
    // 纸落到桌面：抬起的影子收掉，留下和真实桌面贴一样的浅影。
    s.lift = Math.max(0, s.lift - dt * 5 * f.liftShadow);
    const still = Math.abs(tx - s.x) < 0.4 && Math.abs(ty - s.y) < 0.4 && Math.abs(s.tilt) < 0.15 &&
      Math.abs(s.vt) < 2 && s.grow > 0.995 && s.lift === 0 && Math.abs(s.pulse - 1) < 0.004 && Math.abs(s.sx - 1) < 0.004;
    if (still || now - s.settleStart > f.settleMaxMs) {
      Object.assign(s, { x: tx, y: ty, tilt: 0, grow: 1, lift: 0, pulse: 1, sx: 1, sy: 1, phase: 'held' });
      drawPull(s);
      window.fx.settled();
      return false;
    }
  } else if (s.phase === 'cancel') {
    const t = clamp((now - s.cancelStart) / f.cancelMs, 0, 1);
    s.alpha = 1 - t;
    s.pulse = lerp(1, 0.6, t);
    if (t >= 1) { run = null; paper.hidden = true; return false; }
  } else return false;

  if (s.phase !== 'tension' && s.phase !== 'cancel') {
    // 拉长与放大都弹回 1；阻尼偏小，所以会有一下压扁再回正。
    [s.sx, s.vsx] = spring(s.sx, s.vsx, 1, 520, 20, dt);
    [s.sy, s.vsy] = spring(s.sy, s.vsy, 1, 520, 20, dt);
    [s.pulse, s.vp] = spring(s.pulse, s.vp, 1, 330, 15, dt);
  }
  drawPull(s);
  return true;
}

function stepFlight(s, now) {
  const f = s.feel;
  const age = now - s.start;
  if (!s.shown) { s.shown = true; window.fx.flight(s.id, 'shown'); }
  let x = s.c.x, y = s.c.y, scale = 1, squeeze = 1, turn = 0, alpha = 1, lift = 0;
  if (age < f.liftMs) {
    // 先抬起一点。
    const t = smooth(0, 1, age / f.liftMs);
    scale = 1 + 0.04 * t; lift = t; turn = f.spin * 0.12 * t;
  } else {
    const u = clamp((age - f.liftMs) / s.duration, 0, 1);
    const e = u ** 2.3; // 起步慢，越靠近小熊越快
    const a = (1 - e) * (1 - e), b = 2 * (1 - e) * e, c = e * e;
    x = a * s.c.x + b * s.mid.x + c * s.to.x;
    y = a * s.c.y + b * s.mid.y + c * s.to.y;
    if (s.land) {
      // 落回小镇画板里的原位：大小不变、摆正，落到占位上。
      scale = lerp(1.04, 1, e); turn = lerp(f.spin * 0.12, 0, e); alpha = 1 - smooth(0.96, 1, u);
    } else {
      scale = lerp(1.04, f.endScale, e ** 0.8);
      squeeze = 1 - 0.45 * smooth(0.72, 1, u); // 快到时变窄，钻进去
      turn = lerp(f.spin * 0.12, f.spin, e);
      alpha = 1 - smooth(0.9, 1, u);
    }
    lift = 1 - e;
    if (!s.arrived && u >= 0.86) { s.arrived = true; window.fx.flight(s.id, 'arrived'); }
    if (u >= 1) {
      s.node.remove(); flights.delete(s.id);
      window.fx.flight(s.id, 'done');
      return;
    }
  }
  s.node.style.transform = `translate(${x - s.w / 2}px, ${y - s.h / 2}px) rotate(${turn}deg) scale(${scale * squeeze}, ${scale})`;
  s.node.style.setProperty('--lift', String(lift));
  s.node.style.setProperty('--alpha', String(alpha));
}

function tick(now) {
  frame = 0;
  let busy = false;
  if (run) {
    const dt = Math.min(0.032, (now - run.last) / 1000 || 0.016);
    run.last = now;
    busy = stepPull(run, now, dt) || busy;
  }
  for (const flight of [...flights.values()]) stepFlight(flight, now);
  if (busy || flights.size) frame = requestAnimationFrame(tick);
}
function wake() { if (!frame) frame = requestAnimationFrame(tick); }

window.fx.onPullStart(data => {
  const cx = data.from.x + data.from.width / 2;
  const cy = data.from.y + data.from.height / 2;
  const tilt = Number.isFinite(data.from.tilt) ? data.from.tilt : 0;
  run = {
    phase: 'tension', feel: data.feel, from: data.from, size: data.size, grab: data.grab,
    origin: { x: cx, y: cy }, cursor: data.cursor,
    x: cx, y: cy, vx: 0, vy: 0, tilt, vt: 0, grow: 0, vg: 0,
    dir: 0, sx: 1, sy: 1, vsx: 0, vsy: 0, pulse: 1, vp: 0,
    lift: 0, shadow: 1, alpha: 1, last: performance.now(),
  };
  if (reduced) Object.assign(run.feel, { maxTilt: 0, tensionStretch: 0, popKick: 0, followStiffness: 4000, followDamping: 130 });
  paper.style.setProperty('--paper', data.color);
  paper.hidden = false;
  drawPull(run);
  wake();
});
window.fx.onCursor(point => { if (run && (run.phase === 'tension' || run.phase === 'follow')) run.cursor = point; });
// 动画层换了范围：把已有坐标一起平移，纸在屏幕上的位置不变。
window.fx.onShift(({ dx, dy }) => {
  if (run) {
    for (const point of [run.origin, run.cursor, run]) { point.x += dx; point.y += dy; }
    if (run.rect) { run.rect.x += dx; run.rect.y += dy; }
  }
  for (const flight of flights.values()) {
    for (const point of [flight.c, flight.mid, flight.to]) { point.x += dx; point.y += dy; }
  }
  if (trayPullState) {
    trayPullState.anchor.x += dx;
    trayPullState.anchor.y += dy;
    trayPullState.cursor.x += dx;
    trayPullState.cursor.y += dy;
    paintTrayPull();
  }
  if (itemGhostEl) {
    itemGhostPos.x += dx;
    itemGhostPos.y += dy;
    itemGhostEl.style.left = `${itemGhostPos.x}px`;
    itemGhostEl.style.top = `${itemGhostPos.y}px`;
  }
});
window.fx.onPullRelease(rect => {
  if (!run) { window.fx.settled(); return; }
  Object.assign(run, { phase: 'settle', rect, settleStart: performance.now(), last: performance.now() });
  wake();
});
window.fx.onPullClear(() => { run = null; paper.hidden = true; });
window.fx.onPullCancel(() => {
  if (!run) return;
  Object.assign(run, { phase: 'cancel', cancelStart: performance.now(), last: performance.now() });
  wake();
});

window.fx.onFly(data => {
  const node = document.createElement('div');
  node.className = 'flyer';
  node.style.width = `${data.rect.width}px`;
  node.style.height = `${data.rect.height}px`;
  node.style.setProperty('--paper', data.color || '#fff0ad');
  if (typeof data.image === 'string' && data.image.startsWith('data:image/')) node.style.backgroundImage = `url("${data.image}")`;
  const c = { x: data.rect.x + data.rect.width / 2, y: data.rect.y + data.rect.height / 2 };
  const dist = Math.hypot(data.to.x - c.x, data.to.y - c.y);
  const f = data.feel;
  // 弧线的顶点：两点中间再往上抬一段。
  const mid = { x: (c.x + data.to.x) / 2, y: Math.min(c.y, data.to.y) - clamp(dist * f.arc, 30, 240) };
  const duration = reduced ? 160 : clamp(f.flyMinMs + dist * f.flyMsPerPx, f.flyMinMs, f.flyMaxMs);
  const state = { land: data.land === true, id: data.id, feel: reduced ? { ...f, liftMs: 0 } : f, node, c, mid, to: data.to, w: data.rect.width, h: data.rect.height, duration, start: performance.now(), shown: false, arrived: false };
  node.style.transform = `translate(${data.rect.x}px, ${data.rect.y}px)`;
  document.body.append(node);
  flights.set(data.id, state);
  wake();
});

const trayFxLayer = document.getElementById('trayFxLayer');
const FX_SPARKS = ['fx-spark-1.png', 'fx-spark-2.png', 'fx-spark-3.png', 'fx-spark-4.png'];
const FX_BUBBLES = ['fx-bubble-1.png', 'fx-bubble-2.png', 'fx-bubble-3.png'];
const FX_DROPS = ['fx-drop-1.png', 'fx-drop-2.png', 'fx-drop-3.png'];
const KB_LENS_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><g fill="none" stroke="#6f5a43" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="10" cy="9.8" r="6.3" fill="#e4f1f6"/><path d="M6.8 7.6q1.4-2 3.6-2.3" stroke="#fff" stroke-width="1.3"/><path d="m14.6 14.4 5.6 5.8" stroke-width="3.2"/><path d="m14.6 14.4 5.6 5.8" stroke="#f6e7cf" stroke-width="1.2"/></g><path transform="translate(10 9.8) scale(.34) translate(-12 -12.4)" d="M12 2.4 14.7 8.5 21.2 9.1 16.2 13.5 17.8 20.1 12 16.6 6.2 20 7.8 13.6 2.8 9.2 9.3 8.4Z" fill="#f6cf5a" stroke="#6f5a43" stroke-width="1.8" stroke-linejoin="round"/></svg>';

let trayPullState = null;
let itemGhostEl = null;
let itemGhostPos = { x: 0, y: 0 };

function artUrl(base, file) {
  if (!base) return '';
  return `${base.endsWith('/') ? base : `${base}/`}${file}`;
}

function makePullIcon(kind, iconUrl) {
  if (kind === 'kb') {
    const wrap = document.createElement('div');
    wrap.innerHTML = KB_LENS_SVG;
    return wrap.firstElementChild;
  }
  if (iconUrl) {
    const img = document.createElement('img');
    img.src = iconUrl;
    img.alt = '';
    return img;
  }
  return null;
}

function paintTrayPull() {
  if (!trayPullState || !trayPullState.el) return;
  const { el, phase, anchor, cursor, popDistance } = trayPullState;
  if (phase === 'pop') {
    el.style.left = `${cursor.x}px`;
    el.style.top = `${cursor.y}px`;
    el.style.transform = '';
    return;
  }
  const dx = cursor.x - anchor.x;
  const dy = cursor.y - anchor.y;
  const dist = Math.hypot(dx, dy);
  const ratio = clamp(dist / (popDistance || 64), 0, 1);
  const ang = clamp(dx * 0.22, -18, 18);
  el.style.left = `${anchor.x + dx * 0.62}px`;
  el.style.top = `${anchor.y + dy * 0.62}px`;
  el.style.transform = reduced
    ? 'translate(-50%, -50%)'
    : `translate(-50%, -50%) scale(${(0.86 + ratio * 0.26).toFixed(2)}, ${(0.95 - ratio * 0.1).toFixed(2)}) rotate(${ang.toFixed(1)}deg)`;
}

window.fx.onTrayPull((data) => {
  if (!data || !trayFxLayer) return;
  if (data.phase === 'tension') {
    if (trayPullState?.el) trayPullState.el.remove();
    const el = document.createElement('div');
    el.className = `pull-sticky-ghost${data.kind === 'kb' ? ' is-kb' : ''}`;
    const ico = makePullIcon(data.kind, data.iconUrl);
    if (ico) el.appendChild(ico);
    const txt = document.createElement('span');
    txt.textContent = '拉出来…';
    el.appendChild(txt);
    trayFxLayer.appendChild(el);
    trayPullState = { ...data, el, phase: 'tension' };
    paintTrayPull();
    return;
  }
  if (!trayPullState) return;
  if (data.phase === 'pop') {
    if (trayPullState.el) trayPullState.el.remove();
    const el = document.createElement('div');
    el.className = `pull-glass-ghost${trayPullState.kind === 'kb' ? ' is-kb' : ''}`;
    if (trayPullState.kind !== 'kb' && trayPullState.colorRgb) {
      el.style.backgroundColor = `rgba(${trayPullState.colorRgb}, .36)`;
      el.style.backgroundImage = `linear-gradient(158deg, rgb(255 255 255 / .68) 0%, rgba(${trayPullState.colorRgb}, .56) 52%, rgb(255 255 255 / .42) 100%)`;
    }
    const ico = makePullIcon(trayPullState.kind, trayPullState.iconUrl);
    if (ico) el.appendChild(ico);
    const txt = document.createElement('span');
    txt.textContent = trayPullState.kind === 'kb' ? '松手打开知识库' : `松手展开「${trayPullState.label || '收纳盒'}」`;
    el.appendChild(txt);
    trayFxLayer.appendChild(el);
    trayPullState.el = el;
    trayPullState.phase = 'pop';
    trayPullState.cursor = data.cursor || trayPullState.cursor;
    paintTrayPull();
    return;
  }
  if (data.phase === 'move') {
    if (data.cursor) trayPullState.cursor = data.cursor;
    paintTrayPull();
    return;
  }
  if (data.phase === 'end') {
    if (trayPullState.el) trayPullState.el.remove();
    trayPullState = null;
  }
});

window.fx.onItemGhost((data) => {
  if (!data || !trayFxLayer) return;
  if (!data.active) {
    if (itemGhostEl) { itemGhostEl.remove(); itemGhostEl = null; }
    return;
  }
  if (!itemGhostEl) {
    itemGhostEl = document.createElement('div');
    itemGhostEl.className = 'drag-ghost';
    if (data.iconUrl) {
      const img = document.createElement('img');
      img.src = data.iconUrl;
      img.alt = '';
      itemGhostEl.appendChild(img);
    } else {
      const blank = document.createElement('div');
      blank.className = 'fallback';
      itemGhostEl.appendChild(blank);
    }
    const label = document.createElement('span');
    label.textContent = data.name || '';
    itemGhostEl.appendChild(label);
    trayFxLayer.appendChild(itemGhostEl);
  }
  if (data.cursor) {
    itemGhostPos = { ...data.cursor };
    itemGhostEl.style.left = `${data.cursor.x}px`;
    itemGhostEl.style.top = `${data.cursor.y}px`;
  }
});

function spawnPopRingFx(cx, cy, base) {
  const ring = document.createElement('div');
  ring.className = 'pop-ring';
  ring.style.left = `${cx}px`;
  ring.style.top = `${cy}px`;
  trayFxLayer.appendChild(ring);
  setTimeout(() => ring.remove(), 460);
  if (!base) return;
  for (let i = 0; i < 3; i++) {
    const ang = (Math.PI * 2 * i) / 3 + Math.random() * 0.6;
    const dist = 24 + Math.random() * 14;
    const b = document.createElement('img');
    b.className = 'bubble-drop';
    b.src = artUrl(base, i === 0 ? FX_BUBBLES[0] : FX_DROPS[i % FX_DROPS.length]);
    b.alt = '';
    b.style.width = '16px';
    b.style.height = '16px';
    b.style.left = `${cx - 8}px`;
    b.style.top = `${cy - 8}px`;
    b.style.setProperty('--dx', `${(Math.cos(ang) * dist).toFixed(0)}px`);
    b.style.setProperty('--dy', `${(Math.sin(ang) * dist).toFixed(0)}px`);
    b.style.setProperty('--rot', `${((Math.random() - 0.5) * 40).toFixed(0)}deg`);
    trayFxLayer.appendChild(b);
    setTimeout(() => b.remove(), 580);
  }
}

function spawnSparksFx(cx, cy, base) {
  if (!base) return;
  const offsets = [
    { sx: '-26px', sy: '-24px' },
    { sx: '28px', sy: '-20px' },
    { sx: '-22px', sy: '24px' },
    { sx: '26px', sy: '22px' },
  ];
  offsets.forEach((o, i) => {
    const sp = document.createElement('div');
    sp.className = 'drop-spark';
    sp.style.left = `${cx - 10}px`;
    sp.style.top = `${cy - 10}px`;
    sp.style.setProperty('--sx', o.sx);
    sp.style.setProperty('--sy', o.sy);
    const img = document.createElement('img');
    img.src = artUrl(base, FX_SPARKS[i % FX_SPARKS.length]);
    img.alt = '';
    sp.appendChild(img);
    trayFxLayer.appendChild(sp);
    setTimeout(() => sp.remove(), 500);
  });
}

function spawnBubblePopFx(cx, cy, base, bw, bh) {
  spawnPopRingFx(cx, cy, base);
  if (!base) return;
  for (let k = 0; k < 12; k++) {
    const ang = (Math.PI * 2 * k) / 12 + (Math.random() - 0.5) * 0.25;
    const dist = 56 + Math.random() * 62;
    const sz = k % 2 === 0 ? (18 + Math.random() * 10) : (14 + Math.random() * 8);
    const imgName = k % 2 === 0 ? FX_BUBBLES[k % FX_BUBBLES.length] : FX_DROPS[k % FX_DROPS.length];
    const b = document.createElement('img');
    b.className = 'bubble-drop';
    b.src = artUrl(base, imgName);
    b.alt = '';
    b.style.width = `${sz}px`;
    b.style.height = `${sz}px`;
    b.style.left = `${cx + Math.cos(ang) * (bw * 0.36) - sz / 2}px`;
    b.style.top = `${cy + Math.sin(ang) * (bh * 0.32) - sz / 2}px`;
    b.style.setProperty('--dx', `${(Math.cos(ang) * dist).toFixed(0)}px`);
    b.style.setProperty('--dy', `${(Math.sin(ang) * dist).toFixed(0)}px`);
    b.style.setProperty('--rot', `${((Math.random() - 0.5) * 60).toFixed(0)}deg`);
    trayFxLayer.appendChild(b);
    setTimeout(() => b.remove(), 600);
  }
}

window.fx.onBurst((data) => {
  if (!data || !trayFxLayer || reduced) return;
  if (data.kind === 'pop-ring') spawnPopRingFx(data.x, data.y, data.artBaseUrl);
  else if (data.kind === 'sparks') spawnSparksFx(data.x, data.y, data.artBaseUrl);
  else if (data.kind === 'bubble-pop') spawnBubblePopFx(data.x, data.y, data.artBaseUrl, data.boxWidth || 250, data.boxHeight || 204);
});
