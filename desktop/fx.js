// 动画层页面：画跟手的纸（拉出）和飞回小熊的纸（回收）。坐标都是本窗口内的像素。
const paper = document.getElementById('paper');
const calmQuery = matchMedia('(prefers-reduced-motion: reduce)');
let run = null;            // 拉出
const flights = new Map(); // 回收：id -> 状态
const sheets = new Map(); // 拖出独立窗口：id -> 覆在真实首帧上的纸
let frame = 0;

window.fx.onParcelTip(({ data, anchor, area }) => NotePair.parcelPaper(data, anchor, area));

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
  // 抽屉窗在图片解码后先原位铺一帧，下一帧才通知实窗退出并开始计时。
  if (s.start === null) {
    if (!s.ready) return;
    if (!s.placed) {
      s.node.style.transform = `translate(${s.c.x - s.w / 2}px, ${s.c.y - s.h / 2}px)`;
      if (!s.node.isConnected) document.body.append(s.node);
      s.placed = true;
      return;
    }
    s.start = now;
  }
  const f = s.feel;
  const age = now - s.start;
  if (!s.shown) {
    s.shown = true;
    window.fx.flight(s.id, 'shown');
    if (s.placed) return;
  }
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
  if (calmQuery.matches) Object.assign(run.feel, { maxTilt: 0, tensionStretch: 0, popKick: 0, followStiffness: 4000, followDamping: 130 });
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
    if (flight.start === null) flight.placed = false;
  }
  for (const sheet of sheets.values()) {
    sheet.x += dx; sheet.y += dy;
    sheet.node.style.left = sheet.x + 'px';
    sheet.node.style.top = sheet.y + 'px';
  }
  if (trayPullState) {
    trayPullState.anchor.x += dx;
    trayPullState.anchor.y += dy;
    trayPullState.cursor.x += dx;
    trayPullState.cursor.y += dy;
    paintTrayPull();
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

async function prepareDrawerReturn(state, image) {
  if (image) {
    const snapshot = new Image();
    let timer;
    try {
      snapshot.src = image;
      const decoded = await Promise.race([
        snapshot.decode().then(() => true),
        new Promise(resolve => { timer = setTimeout(() => resolve(false), 400); }),
      ]);
      if (decoded) {
        Object.assign(snapshot.style, { display: 'block', width: '100%', height: '100%', borderRadius: 'inherit' });
        state.node.append(snapshot);
      }
    } catch { /* 截图不可用就用纸色接住实窗。 */ }
    finally { clearTimeout(timer); }
  }
  state.ready = true;
  wake();
}

window.fx.onFly(data => {
  const node = document.createElement('div');
  node.className = 'flyer';
  node.style.width = `${data.rect.width}px`;
  node.style.height = `${data.rect.height}px`;
  node.style.setProperty('--paper', data.color || '#fff0ad');
  const image = typeof data.image === 'string' && data.image.startsWith('data:image/') ? data.image : '';
  const c = { x: data.rect.x + data.rect.width / 2, y: data.rect.y + data.rect.height / 2 };
  const dist = Math.hypot(data.to.x - c.x, data.to.y - c.y);
  const f = data.feel;
  // 弧线的顶点：两点中间再往上抬一段。
  const mid = { x: (c.x + data.to.x) / 2, y: Math.min(c.y, data.to.y) - clamp(dist * f.arc, 30, 240) };
  const duration = calmQuery.matches ? 160 : clamp(f.flyMinMs + dist * f.flyMsPerPx, f.flyMinMs, f.flyMaxMs);
  const state = { land: data.land === true, id: data.id, feel: calmQuery.matches ? { ...f, liftMs: 0 } : f, node, c, mid, to: data.to, w: data.rect.width, h: data.rect.height, duration, start: performance.now(), shown: false, arrived: false };
  flights.set(data.id, state);
  if (data.drawerReturn === true) {
    state.start = null;
    void prepareDrawerReturn(state, image);
    return;
  }
  if (image) node.style.backgroundImage = `url("${image}")`;
  node.style.transform = `translate(${data.rect.x}px, ${data.rect.y}px)`;
  document.body.append(node);
  wake();
});

const trayFxLayer = document.getElementById('trayFxLayer');

let trayPullState = null;

// 拉出时已定下盒名，切换语言只更新周围的操作提示。
function refreshPullText() {
  if (!trayPullState) return;
  const { phase, kind, label, txt } = trayPullState;
  if (phase === 'tension') txt.textContent = NotePair.t('drawerPull.tension');
  else if (kind === 'photos') txt.textContent = NotePair.t('drawerPull.photos');
  else if (kind === 'kb') txt.textContent = NotePair.t('drawerPull.kb');
  else txt.textContent = NotePair.t('drawerPull.box', { name: label || NotePair.t('tray.blank') });
}
NotePair.onChange(refreshPullText);

function makePullIcon(kind, iconUrl) {
  if (kind === 'kb') iconUrl = 'kb-lens.svg';
  if (kind === 'photos') iconUrl = 'photo-camera.svg';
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
  el.style.transform = calmQuery.matches
    ? 'translate(-50%, -50%)'
    : `translate(-50%, -50%) scale(${(0.86 + ratio * 0.26).toFixed(2)}, ${(0.95 - ratio * 0.1).toFixed(2)}) rotate(${ang.toFixed(1)}deg)`;
}

NotePair.onChange(() => {
  for (const sheet of sheets.values()) sheet.loading.localize();
});

function unfoldSheet({ id, kind, rect, cursor, startedAt }) {
  trayPullState?.el.remove();
  trayPullState = null;
  const node = document.getElementById('openingPaper').content.firstElementChild.cloneNode(true);
  const title = node.querySelector('h1');
  title.dataset.msg = kind === 'kb' ? 'kb.title' : 'photoWall.title';
  for (const el of node.querySelectorAll('[data-msg]')) el.textContent = NotePair.t(el.dataset.msg);
  node.classList.toggle('is-kb', kind === 'kb');
  const { x, y, width, height } = rect;
  Object.assign(node.style, { left: x + 'px', top: y + 'px', width: width + 'px', height: height + 'px' });
  trayFxLayer.append(node);
  const root = node.querySelector('.paper-loading');
  const loading = paperLoading(root, startedAt);
  const sheet = { node, x, y, root, loading };
  sheets.set(id, sheet);
  loading.wait(() => NotePair.t(kind === 'kb' ? 'kb.openingIndex' : 'photoWall.loading'));
  const expanded = () => {
    if (sheet.leaving) return;
    window.fx.flight(id, 'expanded');
  };
  if (calmQuery.matches) { expanded(); return; }
  // 以松手处 176×124 的跟手预览为起点，目标矩形由主进程按工作区夹好。
  const dx = cursor.x - x - width / 2, dy = cursor.y - y - height / 2;
  const move = node.animate([
    { transform: `translate(${dx}px, ${dy}px) scale(${176 / width}, ${124 / height})`, easing: 'cubic-bezier(.22,.8,.28,1)' },
    { transform: 'scale(1.006)', offset: .83, easing: 'ease-out' },
    { transform: 'none' },
  ], { duration: 360 });
  move.finished.then(expanded, () => {});
}

function handoffSheet({ id, shown }) {
  const sheet = sheets.get(id);
  if (!sheet) return;
  sheet.leaving = true;
  const remove = () => {
    sheet.loading.finish();
    sheet.node.remove();
    sheets.delete(id);
  };
  if (!shown || calmQuery.matches) return remove();
  // 未出字先停表，避免交接途中突然闪字。已出字保留到淡出结束。
  if (!sheet.root.hasChildNodes()) sheet.loading.finish();
  // 实窗已接手绘制。只淡出上层，实窗自身不再做第二次开场。
  const fade = sheet.node.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 140, fill: 'forwards' });
  fade.finished.then(remove, remove);
}

window.fx.onTrayPull((data) => {
  if (!data || !trayFxLayer) return;
  if (data.phase === 'unfold') return unfoldSheet(data);
  if (data.phase === 'handoff') return handoffSheet(data);
  if (data.phase === 'tension') {
    if (trayPullState?.el) trayPullState.el.remove();
    const el = document.createElement('div');
    el.className = `pull-sticky-ghost${data.kind !== 'tray-box' ? ' is-kb' : ''}`;
    const ico = makePullIcon(data.kind, data.iconUrl);
    if (ico) el.appendChild(ico);
    const txt = document.createElement('span');
    el.appendChild(txt);
    trayFxLayer.appendChild(el);
    trayPullState = { ...data, el, txt, phase: 'tension' };
    refreshPullText();
    paintTrayPull();
    return;
  }
  if (!trayPullState) return;
  if (data.phase === 'pop') {
    if (trayPullState.el) trayPullState.el.remove();
    const el = document.createElement('div');
    el.className = `pull-glass-ghost${trayPullState.kind !== 'tray-box' ? ' is-kb' : ''}`;
    if (trayPullState.kind === 'tray-box' && trayPullState.colorRgb) {
      el.style.backgroundColor = `rgba(${trayPullState.colorRgb}, .36)`;
      el.style.backgroundImage = `linear-gradient(158deg, rgb(255 255 255 / .68) 0%, rgba(${trayPullState.colorRgb}, .56) 52%, rgb(255 255 255 / .42) 100%)`;
    }
    const ico = makePullIcon(trayPullState.kind, trayPullState.iconUrl);
    if (ico) el.appendChild(ico);
    const txt = document.createElement('span');
    el.appendChild(txt);
    trayFxLayer.appendChild(el);
    trayPullState.el = el;
    trayPullState.txt = txt;
    trayPullState.phase = 'pop';
    refreshPullText();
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

window.fx.onBurst(data => {
  if (!data || !trayFxLayer || calmQuery.matches) return;
  const { FX, artHref } = window.trayBoxPhysics;
  const { kind, x, y, artBaseUrl } = data;
  const effects = window.trayStageFx.create({
    stage: trayFxLayer, calmQuery, FX,
    art: artBaseUrl ? file => artHref(artBaseUrl, file) : null,
  });
  if (kind === 'pop-ring') effects.spawnPopRing(x, y);
  else if (kind === 'sparks') effects.spawnDropSparks(x, y);
});
