// 动画层：一个全屏透明、鼠标穿透的窗口，专门承接跨窗口的纸张动画。
// 手感参数每次开始时从 feel.json 重新读取，改完不必重启。
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_FEEL = {
  pull: {
    popDistance: 72, tensionFollow: 0.38, tensionStretch: 0.55, popKick: 0.16,
    unfoldStiffness: 150, unfoldDamping: 21, followStiffness: 420, followDamping: 30,
    tiltPerSpeed: 0.012, maxTilt: 7, tiltStiffness: 180, tiltDamping: 15,
    liftShadow: 1, settleStiffness: 300, settleDamping: 17, settleMaxMs: 520,
    handoffMs: 70, cancelMs: 180,
  },
  // 小熊形变。tickTilt / tickSquash：按键时轻颤歪几度、压扁多少；turnMs：面板打开时二维转身的时长基准；
  // turnHoldMs / wiggleDeg：背过去扭屁股多久、甩几度；peekMs：回头偷瞄停多久（0 时跳过）；
  // dragTilt / dragMaxTilt / dragStretch：拖熊时每 1px/ms 斜几度、最多斜几度（快到头慢慢顶住）、上下拖拉长压扁多少；
  // dragSwing：分量感，速度变化每 1px/ms/s 多甩几度（起步脚甩在后面、急停往前冲过头再荡回）；landSquash / landMs：松手落地压扁；
  // breathMs / breathAmp：待机呼吸一口气多长、从脚底鼓起多少（0 就不呼吸）。
  // 甩出去（彩蛋）：松手时速度到 flingMin（像素 / 毫秒）就滑出去，每秒按 flingFriction 指数减速（越大停得越快），撞边留下 flingBounce 的速度弹回；
  // 松手速度到 panicSpeed 就慌（好几滴汗、惊吓线）；撞边速度到 hardHit 就晕。拖着来回晃：速度过 shakeSpeed 的掉头，shakeWindowMs 里有 shakeTurns 次就晕；晕 dizzyMs。
  bear: {
    lean: 7, stretch: 0.07, popMs: 520, gulpMs: 460, gulpSquash: 0.14,
    tickTilt: 1.6, tickSquash: 0.028, turnMs: 170, turnHoldMs: 900, wiggleDeg: 6, peekMs: 900,
    dragTilt: 5, dragMaxTilt: 14, dragStretch: 0.045, dragSwing: 0.6, landSquash: 0.06, landMs: 380,
    breathMs: 3800, breathAmp: 0.014,
    flingMin: 0.5, flingFriction: 6.5, flingBounce: 0.35, panicSpeed: 1.8, hardHit: 1.6,
    shakeSpeed: 0.6, shakeTurns: 3, shakeWindowMs: 1300, dizzyMs: 1800,
    arriveAirMs: 380, arriveLandMs: 350, arriveSquash: 0.29,
  },
  // 单朵碰撞图案从弹开到扩散淡出的时长，以及同盒两次起拍之间的最短间隔。
  tray: { bonkMs: 800, bonkIntervalMs: 110 },
  // 小镇窗口进出：从小熊这里长出来（openMs，开始时从 fromScale 那么小），收回小熊（closeMs）；
  // openDelayMs：从小熊开始转身起算，建窗和首帧时间已在这一拍里。
  window: { openMs: 300, closeMs: 190, openDelayMs: 220, fromScale: 0.42 },
  recycle: { liftMs: 90, flyMinMs: 340, flyMaxMs: 620, flyMsPerPx: 0.28, arc: 0.28, endScale: 0.1, spin: -16 },
  tear: { ms: 460, undoMs: 6000, scraps: 7 },
  // 桌面贴折起 / 展开的时长（毫秒）；系统「减少动画」打开时不做动画。
  fold: { ms: 220 },
  // 来信：点一封，它飞到前面（flyMs），封口绷紧（tenseMs、tension 是挤扁的比例），啵地打开（popMs），
  // 信纸滑出（slideMs）再展开（unfoldMs）；看完折回去塞回那一摞（foldMs）。左右翻一封用 flipMs。
  letter: { flyMs: 240, tenseMs: 150, tension: 0.05, popMs: 200, slideMs: 230, unfoldMs: 360, foldMs: 320, flipMs: 300 },
  // 停手 quietMs 后才可能换表情，间隔由 faceMinMs 和 faceMaxMs 控制。
  idle: {
    quietMs: 8000,
    faceMinMs: 45000, faceMaxMs: 150000, blinkMs: 160, lookMs: 1800, yawnMs: 1500,
  },
};
const FEEL_FILE = path.join(__dirname, 'feel.json');

function readFeel(file = FEEL_FILE) {
  const feel = structuredClone(DEFAULT_FEEL);
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const [group, values] of Object.entries(feel)) {
      for (const key of Object.keys(values)) {
        if (Number.isFinite(raw?.[group]?.[key])) values[key] = raw[group][key];
      }
    }
  } catch { /* 文件缺失或写坏时用默认手感 */ }
  return feel;
}

function createFxLayer({ BrowserWindow, ipcMain, screen, feelFile = FEEL_FILE }) {
  let win = null;
  let loaded = false;
  let queue = [];
  let bounds = null;
  let poll = null;
  let trayPoll = null;
  let pull = null; // { settle: resolve | null, cursor }
  let trayPull = null;
  let tip = null;
  let released = null; // 同一次松手内，交给知识库/照片墙接住的预览。
  const sheets = new Map();
  const burstPoints = new Map(); // id -> { point, timer }
  let burstSerial = 0;
  const flights = new Map(); // id -> { points, shown, arrived, timer }
  let flightSerial = 0;
  let hideTimer = null;

  function send(channel, data) {
    if (!win || win.isDestroyed()) return;
    if (loaded) win.webContents.send(channel, data);
    else queue.push([channel, data]);
  }
  function ensure() {
    if (win && !win.isDestroyed()) return win;
    loaded = false; queue = []; bounds = null;
    win = new BrowserWindow({
      frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false,
      resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
      // 隐藏加载期间不显示旧名称，页面就绪后使用当前语言的标题。
      focusable: false, skipTaskbar: true, show: false, title: '',
      // 这层从不拿焦点；不关后台降频的话动画会停在半路。
      webPreferences: { preload: path.join(__dirname, 'fx-preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
    });
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setIgnoreMouseEvents(true);
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', event => event.preventDefault());
    const layer = win;
    win.webContents.on('did-finish-load', () => {
      if (win !== layer || layer.isDestroyed()) return;
      loaded = true;
      for (const [channel, data] of queue.splice(0)) win.webContents.send(channel, data);
    });
    win.on('closed', () => {
      if (win !== layer) return;
      win = null; loaded = false; tip = null;
      for (const sheet of sheets.values()) sheet.expand();
    });
    const failed = () => { if (!layer.isDestroyed()) layer.destroy(); };
    win.webContents.once('render-process-gone', failed);
    win.loadFile(path.join(__dirname, 'fx.html'))?.catch(failed);
    return win;
  }
  /** 动画层盖住当前所有动画要经过的屏；范围变了就整层搬过去，并让页面平移已有坐标。 */
  function cover() {
    if (!win || win.isDestroyed()) return;
    const points = [
      ...(pull ? [pull.cursor] : []),
      ...(tip ? [tip.center] : []),
      ...(trayPull ? [trayPull.anchor, trayPull.cursor] : []),
      ...[...sheets.values()].flatMap(sheet => sheet.points),
      ...[...burstPoints.values()].map(b => b.point),
      ...[...flights.values()].flatMap(flight => flight.points),
    ];
    if (!points.length) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const point of points) {
      const b = screen.getDisplayNearestPoint(point).bounds;
      x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y);
      x1 = Math.max(x1, b.x + b.width); y1 = Math.max(y1, b.y + b.height);
    }
    // 少 1px，避免系统把它当成全屏程序而收起任务栏。
    const next = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 - 1 };
    if (bounds && next.x === bounds.x && next.y === bounds.y && next.width === bounds.width && next.height === bounds.height) return;
    const previous = bounds;
    bounds = next;
    win.setBounds(next);
    if (previous) send('fx:shift', { dx: previous.x - next.x, dy: previous.y - next.y });
    if (tip) paintTip();
  }
  const local = point => ({ x: point.x - bounds.x, y: point.y - bounds.y });
  function stopPoll() { clearInterval(poll); poll = null; }
  function stopTrayPoll() {
    if (trayPull) return;
    clearInterval(trayPoll);
    trayPoll = null;
  }
  function settleIdle(delay = 120) {
    clearTimeout(hideTimer);
    if (tip || pull || trayPull || sheets.size || burstPoints.size || flights.size) return;
    hideTimer = setTimeout(() => {
      if (!tip && !pull && !trayPull && !sheets.size && !burstPoints.size && !flights.size && win && !win.isDestroyed()) { win.hide(); bounds = null; }
    }, delay);
  }
  function wake() {
    ensure();
    clearTimeout(hideTimer);
    cover();
    if (!win.isVisible()) win.showInactive();
  }

  // 90 像素的有熊窗口既不放大也不挪动。跟随动画层跨屏时重新换算工作区。
  function paintTip() {
    const { data, anchor, center } = tip;
    const display = screen.getDisplayNearestPoint(center);
    const area = display.workArea || display.bounds;
    send('fx:parcel-tip', { data, anchor: { ...anchor, ...local(anchor) }, area: { ...area, ...local(area) } });
  }
  function parcelTip(data, anchor) {
    if (!data) {
      if (!tip) return;
      tip = null;
      send('fx:parcel-tip', { data: null });
      settleIdle();
      return;
    }
    tip = { data, anchor, center: {
      x: Math.round(anchor.x + anchor.width / 2), y: Math.round(anchor.y + anchor.height / 2),
    } };
    const previous = bounds;
    wake();
    // 换屏时 cover 已经重绘。
    if (bounds === previous) paintTip();
  }

  /** 开始拉出：纸从 from（桌宠手里小纸的屏幕矩形，可带 tilt）被扯出来，跟着光标走。 */
  function pullStart({ from, color, size, grab }) {
    if (pull?.settle) pull.settle(false);
    const cursor = screen.getCursorScreenPoint();
    pull = { settle: null, cursor };
    wake();
    const feel = readFeel(feelFile).pull;
    send('fx:pull-start', {
      feel, from: { ...from, ...local(from) }, cursor: local(cursor), color, size, grab,
    });
    stopPoll();
    poll = setInterval(() => {
      if (!pull) return;
      pull.cursor = screen.getCursorScreenPoint();
      cover();
      send('fx:cursor', local(pull.cursor));
    }, 8);
    return feel;
  }
  /** 松手：纸落到 rect（真实浮窗将出现的屏幕矩形）。落稳后 resolve(true)。 */
  function pullRelease(rect) {
    if (!pull) return Promise.resolve(false);
    stopPoll();
    return new Promise(resolve => {
      const current = pull;
      const timer = setTimeout(() => finish(true), 1500);
      function finish(ok) {
        clearTimeout(timer);
        if (current.settle !== finish) return;
        current.settle = null;
        resolve(ok);
      }
      current.settle = finish;
      send('fx:pull-release', { ...local(rect), width: rect.width, height: rect.height });
    });
  }
  /** 真实窗口已经显示在同一位置，可以撤掉假纸。 */
  function pullClear() {
    send('fx:pull-clear');
    stopPoll(); pull = null;
    settleIdle();
  }
  /** 没能建成：假纸缩回去淡出。 */
  function pullCancel() {
    if (!pull) return;
    if (pull.settle) pull.settle(false);
    send('fx:pull-cancel');
    stopPoll(); pull = null;
    settleIdle(400);
  }
  /**
   * 回收：纸从 rect 抬起，沿弧线飞向 to（屏幕坐标），边飞边缩。image 是这张贴的截图。
   * 返回 { shown, arrived }：shown 表示假纸已画出，可以关真实窗口；arrived 表示快钻进去了。
   */
  /** land 为真时纸落回小镇画板里的原位（大小不变、不钻进去）；否则飞回小熊。 */
  function fly({ rect, to, color, image, land = false, drawerReturn = false }) {
    const id = ++flightSerial;
    const center = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    let shown, arrived;
    const result = {
      shown: new Promise(resolve => { shown = resolve; }),
      arrived: new Promise(resolve => { arrived = resolve; }),
    };
    const flight = { points: [center, to], shown, arrived, timer: null };
    flights.set(id, flight);
    wake();
    // 跨屏重排或复用可见的动画层时也从面板前方接纸，不激活任何窗口。
    if (drawerReturn) win.moveTop();
    flight.timer = setTimeout(() => endFlight(id), 2500);
    send('fx:fly', {
      id, feel: readFeel(feelFile).recycle, color, image, land, drawerReturn,
      rect: { ...local(rect), width: rect.width, height: rect.height }, to: local(to),
    });
    return result;
  }
  function endFlight(id) {
    const flight = flights.get(id);
    if (!flight) return;
    clearTimeout(flight.timer);
    flights.delete(id);
    flight.shown(); flight.arrived();
    settleIdle();
  }
  const own = event => win && !win.isDestroyed() && event.sender === win.webContents;
  function onSettled(event) { if (own(event)) pull?.settle?.(true); }
  function onFlight(event, id, stage) {
    if (!own(event)) return;
    if (stage === 'expanded') { sheets.get(id)?.expand(); return; }
    const flight = flights.get(id);
    if (!flight) return;
    if (stage === 'shown') flight.shown();
    else if (stage === 'arrived') flight.arrived();
    else if (stage === 'done') endFlight(id);
  }
  function ensureTrayPoll() {
    if (trayPoll) return;
    trayPoll = setInterval(() => {
      const cursor = screen.getCursorScreenPoint();
      if (trayPull) trayPull.cursor = cursor;
      cover();
      if (trayPull) {
        const dist = Math.hypot(cursor.x - trayPull.anchor.x, cursor.y - trayPull.anchor.y);
        if (!trayPull.shown && dist >= 8) {
          wake();
          trayPull.shown = true;
          send('fx:tray-pull', {
            phase: 'tension',
            kind: trayPull.kind,
            anchor: local(trayPull.anchor),
            cursor: local(cursor),
            iconUrl: trayPull.iconUrl,
            label: trayPull.label,
            colorHex: trayPull.colorHex,
            colorRgb: trayPull.colorRgb,
            artBaseUrl: trayPull.artBaseUrl,
            popDistance: trayPull.popDistance,
          });
        }
        if (trayPull.shown && !trayPull.popped && dist >= trayPull.popDistance) {
          trayPull.popped = true;
          const pt = local(cursor);
          send('fx:tray-pull', { phase: 'pop', cursor: pt });
          burst({ kind: 'pop-ring', x: cursor.x, y: cursor.y, artBaseUrl: trayPull.artBaseUrl });
          burst({ kind: 'sparks', x: cursor.x, y: cursor.y, artBaseUrl: trayPull.artBaseUrl });
        } else if (trayPull.shown) {
          send('fx:tray-pull', { phase: 'move', cursor: local(cursor) });
        }
      }
    }, 8);
  }

  /** 抽屉里拖出收纳盒或知识库：全屏动画层承接，飞出小镇窗口也能继续跟手和爆星芒。 */
  function trayPullStart({ kind, anchor, iconUrl = '', label = '', colorHex = '#fce080', colorRgb = '252, 224, 128', artBaseUrl = '', popDistance = 64 }) {
    const cursor = screen.getCursorScreenPoint();
    trayPull = { kind, anchor, iconUrl, label, colorHex, colorRgb, artBaseUrl, popDistance, cursor, popped: false, shown: false };
    ensure();
    clearTimeout(hideTimer);
    ensureTrayPoll();
  }

  function trayPullEnd() {
    const current = trayPull;
    trayPull = null;
    stopTrayPoll();
    if (current && (current.kind === 'kb' || current.kind === 'photos')) {
      // 松手可以早于最后一次 8ms 轮询。仍在主进程用屏幕 DIP 核对，不信任页面给的落点。
      const cursor = screen.getCursorScreenPoint();
      if (current.popped || Math.hypot(cursor.x - current.anchor.x, cursor.y - current.anchor.y) >= current.popDistance) {
        released = current;
        current.startedAt = Date.now();
        // 此轮调用没有建窗（已打开、掉线、权限改变）时，照常收掉预览。
        queueMicrotask(() => {
          if (released !== current) return;
          released = null;
          send('fx:tray-pull', { phase: 'end' });
          settleIdle();
        });
        return { popped: true, screenX: cursor.x, screenY: cursor.y };
      }
    }
    send('fx:tray-pull', { phase: 'end' });
    settleIdle(400);
    if (!current) return { popped: false, screenX: 0, screenY: 0 };
    return { popped: current.popped, screenX: current.cursor.x, screenY: current.cursor.y };
  }

  // 从落点直接接纸，先投递再创建实窗。只有同一轮真实抽屉拖出使用，CLI 打开不播放。
  function unfold(kind, point, rect) {
    if (released?.kind !== kind || !loaded || !win || win.isDestroyed()) return null;
    const { startedAt } = released;
    const id = ++flightSerial;
    const center = { x: rect.x + Math.floor(rect.width / 2), y: rect.y + Math.floor(rect.height / 2) };
    const sheet = { points: [point, center] };
    const expanded = new Promise(resolve => { sheet.expand = resolve; });
    sheets.set(id, sheet);
    // 动画层没有回执时仍能交给实窗，绝不让实窗无限等动画。
    const timer = setTimeout(sheet.expand, 850);
    function finish(shown) {
      if (!sheets.delete(id)) return;
      clearTimeout(timer);
      sheet.expand();
      if (loaded && win && !win.isDestroyed()) send('fx:tray-pull', { phase: 'handoff', id, shown });
      settleIdle(190);
    }
    try {
      wake();
      send('fx:tray-pull', { phase: 'unfold', id, kind, startedAt, cursor: local(point),
        rect: { ...local(rect), width: rect.width, height: rect.height } });
      released = null;
      return { expanded, finish, startedAt };
    } catch {
      finish(false);
      return null;
    }
  }

  function trayPullCancel() {
    if (!trayPull) return;
    trayPull = null;
    stopTrayPoll();
    send('fx:tray-pull', { phase: 'end' });
    settleIdle(400);
  }

  /** 全屏手绘特效（啵环、四星芒）。不被任何盒子边缘裁切。 */
  function burst({ kind, x, y, artBaseUrl = '' }) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const id = ++burstSerial;
    const point = { x, y };
    const timer = setTimeout(() => {
      burstPoints.delete(id);
      settleIdle();
    }, 700);
    burstPoints.set(id, { point, timer });
    wake();
    const pt = local(point);
    send('fx:burst', { kind, x: pt.x, y: pt.y, artBaseUrl });
  }

  function destroy() {
    stopPoll();
    tip = null;
    trayPull = null;
    released = null;
    for (const sheet of sheets.values()) sheet.expand();
    sheets.clear();
    clearInterval(trayPoll);
    trayPoll = null;
    for (const item of burstPoints.values()) clearTimeout(item.timer);
    burstPoints.clear();
    if (pull?.settle) pull.settle(false);
    pull = null;
    for (const id of [...flights.keys()]) endFlight(id);
    clearTimeout(hideTimer);
    ipcMain.removeListener('fx:settled', onSettled);
    ipcMain.removeListener('fx:flight', onFlight);
    if (win && !win.isDestroyed()) win.destroy();
  }
  ipcMain.on('fx:settled', onSettled);
  ipcMain.on('fx:flight', onFlight);

  return {
    warm: ensure,
    pullStart,
    pullRelease,
    pullClear,
    pullCancel,
    trayPullStart,
    trayPullEnd,
    unfold,
    trayPullCancel,
    burst,
    parcelTip,
    fly,
    destroy,
    getWindow: () => win,
  };
}

// 两扇抽屉窗都先接住松手，再并行等首帧和纸张到位。内容请求不在这里等。
const opening = new WeakSet();
function frontDrawerWindow(win) {
  if (opening.has(win)) return;
  if (win.isMinimized?.()) win.restore();
  win.show();
  win.focus();
}
function openDrawerWindow({ BrowserWindow, kind, point, fx, options, file, attach, valid }) {
  const source = BrowserWindow.getFocusedWindow?.();
  const sheet = fx?.unfold?.(kind, point, options);
  let win, contents, timer, paperIpc, painted = false, expanded = !sheet, done = false;
  function finish(shown) {
    if (done) return;
    done = true;
    clearTimeout(timer);
    if (win) opening.delete(win);
    paperIpc?.removeListener('paper:present', presented);
    contents?.removeListener('render-process-gone', abort);
    sheet?.finish(shown);
  }
  function abort() {
    if (done) return;
    finish(false);
    if (win && !win.isDestroyed()) win.destroy();
  }
  function reveal() {
    if (done) return;
    if (win.isDestroyed() || !valid(win)) return abort();
    finish(win.isVisible() && !win.flyingHome);
  }
  function presented(event) {
    if (event.sender !== contents || event.senderFrame !== contents.mainFrame) return;
    reveal();
  }
  function handoff() {
    if (done || !painted || !expanded) return;
    if (win.isDestroyed() || !valid(win)) return abort();
    // 拖出后切到别处，迟到的首帧不能把焦点抢回去。
    if (source && BrowserWindow.getFocusedWindow() !== source) win.showInactive();
    else { win.show(); win.focus(); }
    if (!sheet || done) return finish(true);
    // ready-to-show 只说明隐藏时画过首帧。显示后让本窗预加载确认又有一次绘制机会。
    // 锁屏或退到后台时帧回调可能暂停，已显示的实窗不能被假纸长期盖住。
    clearTimeout(timer);
    timer = setTimeout(reveal, 850);
    timer.unref?.();
    paperIpc = contents.ipc;
    paperIpc.on('paper:present', presented);
    try { contents.send('paper:present'); }
    catch { abort(); }
  }
  try {
    win = new BrowserWindow(options);
    contents = win.webContents;
    opening.add(win);
    win.once('closed', () => finish(false));
    contents.once('render-process-gone', abort);
    win.once('ready-to-show', () => { painted = true; handoff(); });
    attach(win);
    timer = setTimeout(abort, 10000);
    timer.unref?.();
    if (sheet) sheet.expanded.then(() => { expanded = true; handoff(); });
    // 仅传本次拖出时刻，不带账户、内容或窗口权限。实窗接续假纸的着墨进度。
    const loaded = sheet ? win.loadFile(file, { query: { paperStart: String(sheet.startedAt) } }) : win.loadFile(file);
    loaded?.catch(abort);
  } catch (error) {
    abort();
    throw error;
  }
}

module.exports = { createFxLayer, readFeel, DEFAULT_FEEL, openDrawerWindow, frontDrawerWindow };
