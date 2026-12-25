/* 小镇窗口与桌面贴共用的页面。带 ?note=<id> 打开的是一张桌面贴，否则是小镇画板。 */
const api = window.doubearTown;
// 下面几样固定值和桌面主进程的 note-kinds.cjs、主机的 notes.ts 一样，note-kinds.test.cjs 逐项对比。
const COLORS = ['#fff0ad', '#f8dce1', '#dfead6', '#e4dff3', '#dcecf4'];
// 画板胶带：颜色取自这组胶带色的便利贴记录，画成固定大小的一条彩色胶带，用来给一片区域写个标签。
const TAPE_COLORS = ['#f2a98f', '#9cc5a1', '#f3cf6b', '#9db9dc', '#d7a6c9', '#f3e6cf', '#f7d5dc', '#d3e4f1'];
const isTape = item => !!item && TAPE_COLORS.includes(item.color);
// 只在显示时换色。记录、色板选中判定和拖出新贴仍使用原色值。
function paperTint(color) {
  const paper = COLORS.indexOf(color);
  if (paper >= 0) return `var(--board-paper-${paper + 1}, ${color})`;
  const index = TAPE_COLORS.indexOf(color);
  return index < 0 ? color : `var(--ll-tape-${index + 1}, ${color})`;
}
// 饮品：每一种是一条便利贴记录，靠各自专门的颜色认出来；正文只存每杯的时间（一行一个「HH:MM」），纸上只画杯子。
const WATER_COLOR = '#cfe8f4';
const COFFEE_COLOR = '#e6d3bf';
const MILK_COLOR = '#f4efe4';
const TEA_COLOR = '#ecd9bd';
const PLAIN_TEA_COLOR = '#d8e9bd';
const DRINK_COLORS = [WATER_COLOR, COFFEE_COLOR, MILK_COLOR, TEA_COLOR, PLAIN_TEA_COLOR];
const isDrink = item => !!item && DRINK_COLORS.includes(item.color);
const SKETCH_COLOR = '#ffffff';
const CLIP_COLOR = '#fff4ca';
const isClip = item => item.kind === 'note' && item.color === CLIP_COLOR;
const isSketch = item => !!item && item.color === SKETCH_COLOR;
/** 星的编号。 */
const STAR_KEY = /^[a-z0-9]{4,16}$/;
// 喝水：一瓶 200ml，一排 10 瓶是一天的 2L；超过 2.5L（第 13 瓶起）新长的瓶子小一点、淡一点。
const WATER = { cupMl: 200, goal: 10, softFrom: 12 };
const PLAIN_TEA_ML = 300;
// 每杯是固定的估计值，不让改：咖啡一杯约 100mg 咖啡因，奶茶一杯约 30g 糖（一块方糖按 4g）。
const COFFEE_MG = 100;
const TEA_SUGAR_G = 30;
const SUGAR_CUBE_G = 4;
const params = new URLSearchParams(location.search);
const floatId = params.get('note');
const town = !floatId;
const board = document.getElementById('board');
const viewport = document.getElementById('viewport');
/** 小镇画板左右各留的空白（CSS --town-side）；画板的可用宽度要扣掉它。 */
const townSide = () => parseFloat(getComputedStyle(viewport).paddingLeft) || 0;
const boardWidth = () => viewport.clientWidth - townSide() * 2;
/**
 * 小镇里东西都收在画板里，右边留白和左边一样空着：最宽是画板宽，右沿不出画板。
 * 只改显示，不改记录；窗口拉宽就回到原位，下次挪动时才按收进来的位置存。桌面贴窗口不管这个。
 */
function fitOnBoard(item) {
  if (!town || floatId) return { x: item.x, width: item.width };
  const room = Math.max(0, boardWidth());
  const width = Math.min(item.width, Math.max(room, 80));
  return { x: Math.max(0, Math.min(item.x, room - width)), width };
}
// 主机保留原来并排的纸。窄窗口把右边那张收进来时，若会压到左边，就在本次显示中换行。
// 只处理收窄造成的新遮挡，保留用户有意叠放的位置。拉宽窗口即可恢复，不写回手账。
function wrapCarriedPapers(items, stickers) {
  const tops = new Map();
  if (floatId || !items.some(p => p.source)) return tops;
  const room = boardWidth();
  if (!items.some(p => p.x + p.width > room)) return tops;
  const fitted = p => ({ ...p, ...fitOnBoard(p), original: p });
  const occupied = items.filter(p => !p.source).map(fitted);
  for (const s of stickers) {
    const box = { x: s.x, y: s.y, width: s.w, height: s.h };
    occupied.push({ ...box, original: box });
  }
  const copies = items.filter(p => p.source).sort((a, b) => a.y - b.y || a.x - b.x);
  const crosses = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width;
  const overlaps = (a, b) => a.y < b.y + b.height && b.y < a.y + a.height;
  occupied.sort((a, b) => a.y - b.y);
  for (const original of copies) {
    const paper = fitted(original);
    for (const other of occupied) {
      if (other.y >= paper.y + paper.height) break;
      if (!crosses(paper, other) || !overlaps(paper, other)) continue;
      if (paper.y === original.y && other.y === other.original.y && crosses(original, other.original)) continue;
      paper.y = other.y + other.height + 22;
    }
    if (paper.y !== original.y) tops.set(paper.id, paper.y);
    const i = occupied.findIndex(p => p.y > paper.y);
    occupied.splice(i < 0 ? occupied.length : i, 0, paper);
  }
  return tops;
}
const status = document.getElementById('status');
let reusingHistory = false;
const actionWord = (key, params) => NotePair.t('action.' + key, params);
const boardWord = (name, params) => NotePair.t('board.' + name, params);
const photoWord = (key, params) => NotePair.t('photo.' + key, params);
const PHOTO_UPLOAD_ERRORS = {
  '图片放在今天的手账上': 'addTodayOnly',
  '请先登录同一账号后保存图片': 'addSignIn',
  '只支持 PNG、JPEG、WebP 或 GIF': 'unsupportedFormat',
  '图片超过 8 MB': 'tooLarge',
  '本机暂存失败，图片没有收下；原文件仍在原处': 'addStageFailed',
};
const photoUploadError = message => photoWord(Object.hasOwn(PHOTO_UPLOAD_ERRORS, message) ? PHOTO_UPLOAD_ERRORS[message] : 'addFailed');
const PHOTO_HANDLE_LABELS = {
  'resize-x': 'resizeWidth',
  'resize-y': 'resizeHeight',
  resize: 'resizeSize',
  rotate: 'rotate',
};
function localizePhotoNode(node) {
  if (!node) return;
  const grip = node.querySelector('.grip');
  if (grip) {
    grip.title = actionWord('dragPhoto');
    grip.setAttribute('aria-label', NotePair.t('slip.photo'));
  }
  for (const [kind, key] of Object.entries(PHOTO_HANDLE_LABELS)) {
    const handle = node.querySelector(kind === 'rotate' ? '.photo-rotate' : `.resize.${kind}`);
    if (!handle) continue;
    const label = photoWord(key);
    handle.title = label;
    handle.setAttribute('aria-label', label);
  }
  const image = node.querySelector('.photo-image');
  if (image) image.alt = photoWord('cardAlt');
  const dateInput = node.querySelector('.polaroid__date');
  if (dateInput) dateInput.setAttribute('aria-label', photoWord('dateLabel'));
  const captionInput = node.querySelector('.polaroid__caption');
  if (captionInput) {
    captionInput.setAttribute('aria-label', photoWord('captionLabel'));
    captionInput.placeholder = photoWord('captionPlaceholder');
  }
  node.dataset.photoLocale = NotePair.locale;
}
if (typeof NotePair !== 'undefined' && NotePair.onChange) {
  NotePair.onChange(() => {
    for (const node of document.querySelectorAll('.formal-photo')) localizePhotoNode(node);
    for (const pile of document.querySelectorAll('.tear-pile[data-photo-undo="1"]')) {
      pile.setAttribute('aria-label', photoWord('undoTear'));
    }
    for (const pile of document.querySelectorAll('.tear-pile[data-sketch-undo="1"]')) {
      pile.setAttribute('aria-label', NotePair.t('sketchTools.undoTear'));
    }
    for (const grip of document.querySelectorAll('.note.is-sketch > .grip')) localizeSketchGrip(grip);
  });
}
const dayFormat = (day, options) => new Intl.DateTimeFormat(NotePair.locale, { timeZone: 'UTC', ...options }).format(day);
const dayLabel = day => dayFormat(day, { month: 'short', day: 'numeric' });
let state = null;
let selected = null;
let pendingFocus = null;
let photoSettingsId = null;
let photoCardModule;
const composingPhotoInputs = new Set();
const pendingImages = new Map();
let gesture = null;
if (!floatId) PaperScroll.mount(viewport, { cssBounds: true, fade: 20, minThumb: 28, insetTop: 8, insetBottom: 8, canDrag: () => !gesture });
let scrollFrame = 0;
let saveMessageTimer;
const nodes = new Map();
if (floatId) document.body.classList.add('floating');
/** 把画板位置再报一次给主进程（抽屉开关、换天时工具图标挪了位置）。小镇窗口里才有。 */
let reportBoard = () => {};
/** 抽屉开着就回知识库或相纸图标，收着就回日期下面的小抽屉；都看不见就不报。 */
function kbHomeTarget(kind) {
  const icon = document.getElementById(kind === 'photos' ? 'shelfPhotos' : 'shelfKb');
  const pull = document.getElementById('drawerPull');
  for (const el of [icon?.querySelector('img') || icon, pull]) {
    if (!el || el.closest('[hidden]')) continue;
    const r = el.getBoundingClientRect();
    if (r.width && r.height) return el;
  }
  return null;
}
function kbHomeSpot(kind) {
  const r = kbHomeTarget(kind)?.getBoundingClientRect();
  return r ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null;
}
/** 知识库或照片墙钻回来了，接住它的图标弹一下。 */
function catchKb(kind) {
  const el = kbHomeTarget(kind);
  if (!el || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  el.animate([
    { transform: 'none' }, { transform: 'translateY(2px) scale(1.18, .82)' },
    { transform: 'translateY(-3px) scale(.94, 1.08) rotate(-4deg)' }, { transform: 'none' },
  ], { duration: 420, easing: 'cubic-bezier(.3, 1.4, .5, 1)' });
}
// 只记这一页的拿起顺序。取消选择时不还原，也不重挂节点，以免丢失光标或拖动捕获。
let boardOrder = 0;
function bringPaperForward(node) {
  if (!town || node?.parentElement !== board || node.matches('.is-detached, .tear-half')) return;
  if (node.style.getPropertyValue('--board-order') === String(boardOrder)) return;
  const order = String(++boardOrder);
  node.style.setProperty('--board-order', order);
  board.style.setProperty('--board-front', order);
}
if (town) {
  document.body.classList.add('town');
  const raiseTarget = event => bringPaperForward(event.target.closest?.('.note, .board-sticker'));
  board.addEventListener('pointerdown', event => { if (event.button === 0) raiseTarget(event); }, true);
  board.addEventListener('focusin', raiseTarget, true);
  board.addEventListener('beforeinput', raiseTarget, true);
  // 每次打开面板只选一次。翻日、重绘和切语言都不打扰它。
  const bear = document.querySelector('.board-bear img');
  const writing = Math.random() < .3;
  bear.classList.toggle('writing', writing);
  bear.onerror = () => { bear.hidden = true; };
  bear.src = writing ? '../assets/looseleaf/board-bear-writing.png' : '../assets/looseleaf/board-bear-poses.png';
  document.title = boardWord('board');
  document.getElementById('townScene').hidden = false;
  document.getElementById('openDailyReview').onclick = () => void openDailyReview();
  document.getElementById('backToToday').onclick = () => { if (state) api.view(state.today); };
  // 交给主进程的是画板本身的原点和宽度：两边的空白不算画板，主进程换算落点时不用再管它。
  const report = () => {
    const { x, y, width, height } = viewport.getBoundingClientRect();
    const side = townSide();
    api.reportViewport({ x: x + side, y, width: width - side * 2, height, side, scrollLeft: viewport.scrollLeft, scrollTop: viewport.scrollTop,
      kbHome: kbHomeSpot(), photoHome: kbHomeSpot('photos') });
  };
  reportBoard = report;
  const reportSize = new ResizeObserver(report);
  reportSize.observe(viewport);
  // 统计纸可能稍后才露出。抽屉展开的第一帧还在缩放，落稳后重新量一次。
  const shelf = document.getElementById('toolShelf');
  reportSize.observe(shelf);
  shelf.addEventListener('animationend', event => { if (event.target === shelf) report(); });
  document.getElementById('drawerPull').addEventListener('transitionend', report);
  // 窗口变宽变窄：画板跟着变，东西重新收进画板。
  let boardSpan = 0;
  new ResizeObserver(() => {
    if (floatId || !state || viewport.clientWidth === boardSpan) return;
    boardSpan = viewport.clientWidth;
    render(state);
  }).observe(viewport);
  // 画板不横着滚：聚焦、拖动时浏览器偶尔会把它横着推一点，推回来。
  viewport.addEventListener('scroll', () => { if (!floatId && viewport.scrollLeft) viewport.scrollLeft = 0; });
  viewport.addEventListener('scroll', report);
}
// 每日整理卡呈现与弹窗逻辑已拆到 town-review.js；跨日携带反馈（celebrateCarry / markCarried）留在此处共用。
let carriedCount = 0;
let carriedDay = '';
let carriedTarget = null;
const carriedKeys = new Set();

function syncBackToToday(next = state) {
  const button = document.getElementById('backToToday');
  if (!button) return;
  button.hidden = !next?.accountName || !isHistory();
  if (carriedCount > 0) button.innerHTML = `${boardWord('today')}<span class="carry-badge">+${carriedCount}</span>`;
  else button.textContent = boardWord('today');
}

function markCarried(el, key) {
  if (!el || !key || !carriedKeys.has(key)) return;
  if (el.querySelector('.carry-stamp')) return;
  const stamp = document.createElement('span');
  stamp.className = 'carry-stamp';
  stamp.setAttribute('aria-hidden', 'true');
  stamp.dataset.msg = 'action.carried';
  stamp.textContent = actionWord('carried');
  el.append(stamp);
}

/**
 * 带到今天成功后：不强切回今天，就地盖轻印 + 纸旁轻飘「熊叼去今天啦～」+ 揭一张同色小纸飞向「回到今日」。
 * 整理卡弹窗里触发时把飞纸和飘字挂在 dialog 里，保证在 top-layer 上不被遮挡。
 */
function celebrateCarry(sourceEl, { color = '#fff0ad', key = '', container = null, fly = true, copy = null } = {}) {
  carriedTarget = copy && fly ? { id: copy.id, day: copy.day, scope: state.templateScope } : null;
  if (key) carriedKeys.add(key);
  markCarried(sourceEl, key);
  carriedCount++;
  syncBackToToday();

  const host = container || document.body;
  const backBtn = document.getElementById('backToToday');
  const rect = sourceEl?.getBoundingClientRect?.();

  if (rect && rect.width && rect.height) {
    const floatText = document.createElement('span');
    floatText.className = 'carry-float';
    floatText.dataset.msg = 'action.done';
    floatText.textContent = actionWord('done');
    floatText.style.left = `${Math.round(Math.min(innerWidth - 150, Math.max(16, rect.right - 128)))}px`;
    floatText.style.top = `${Math.round(Math.max(16, rect.top + 8))}px`;
    host.append(floatText);
    if (noMotion) setTimeout(() => floatText.remove(), 1400);
    else {
      const anim = floatText.animate([
        { opacity: 0, transform: 'translateY(6px) rotate(-2deg) scale(.9)' },
        { opacity: 1, transform: 'translateY(-4px) rotate(-3deg) scale(1.04)', offset: .18 },
        { opacity: 1, transform: 'translateY(-14px) rotate(-2deg)', offset: .72 },
        { opacity: 0, transform: 'translateY(-24px) rotate(-1deg)' },
      ], { duration: 1550, easing: 'ease-out', fill: 'forwards' });
      anim.finished.then(() => floatText.remove(), () => floatText.remove());
    }
  }

  const catchBack = () => {
    if (!backBtn || backBtn.hidden || noMotion) return;
    backBtn.animate([
      { transform: 'rotate(-2deg)' },
      { transform: 'rotate(-4deg) scale(1.16, .88)', offset: .35 },
      { transform: 'rotate(-1deg) scale(.96, 1.06)', offset: .7 },
      { transform: 'rotate(-2deg)' },
    ], { duration: 360, easing: 'cubic-bezier(.3, 1.4, .5, 1)' });
  };

  if (!fly || noMotion || !rect?.width || !backBtn || backBtn.hidden) { catchBack(); return; }
  const target = backBtn.getBoundingClientRect();
  if (!target.width || !target.height) { catchBack(); return; }

  const flyer = document.createElement('div');
  flyer.className = 'carry-flyer';
  flyer.style.setProperty('--paper', paperTint(color || '#fff0ad'));
  const w = Math.max(88, Math.min(180, rect.width * 0.45));
  const h = Math.max(66, Math.min(130, rect.height * 0.45));
  const startX = rect.left + rect.width * 0.28;
  const startY = rect.top + rect.height * 0.14;
  flyer.style.cssText += `;left:${Math.round(startX)}px;top:${Math.round(startY)}px;width:${Math.round(w)}px;height:${Math.round(h)}px;`;
  host.append(flyer);

  const dx = target.left + target.width / 2 - (startX + w / 2);
  const dy = target.top + target.height / 2 - (startY + h / 2);
  const arcX = dx * 0.42;
  const arcY = Math.min(-34, dy * 0.35 - 40);
  const flight = flyer.animate([
    { transform: 'translate(0, 0) rotate(-1deg) scale(1)', opacity: .96 },
    { transform: `translate(${Math.round(arcX)}px, ${Math.round(arcY)}px) rotate(-10deg) scale(.62)`, opacity: .95, offset: .45 },
    { transform: `translate(${Math.round(dx)}px, ${Math.round(dy)}px) rotate(-16deg) scale(.14)`, opacity: .2 },
  ], { duration: 460, easing: 'cubic-bezier(.28, .82, .42, 1)', fill: 'forwards' });
  flight.finished.then(() => { flyer.remove(); catchBack(); }, () => flyer.remove());
}

/**
 * 小镇翻到原件那一天，选中那张原件。「⋯」里的「来源」0.3 去掉了（用户 11-20）；
 * 留着给主线知识库里每条的「原文」用。
 */
async function openOriginal(entry) {
  const next = await api.openOriginal({ date: entry.date }).catch(() => null);
  if (next) render(next);
  if (!next || next.viewDate !== entry.date) { tell('originalDay'); return; }
  if (!entry.noteId) return;
  const item = next.items.find(item => item.id === entry.noteId);
  if (!item) { tell('originalGone'); return; }
  if (isSketch(item) && next.detached.includes(item.id)) { api.reveal(item.id); return; }
  select(item.id);
  nodes.get(item.id)?.scrollIntoView({ block: 'center', inline: 'nearest' });
  if (entry.revision && item.revision !== entry.revision) tell('originalVersion', { revision: item.revision });
}

async function reuseHistory(id, floating = false) {
  if (reusingHistory) return;
  reusingHistory = true;
  try {
    const result = await api.reuseHistory({ id, floating });
    if (!result?.ok) { tell(COPY_ERRORS.get(result?.error) || 'copyFailed'); return; }
    if (result.show && !floating) {
      render(await api.get());
      nodes.get(result.note?.id)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      if (result.note) focusEditor(result.note.id);
    } else {
      const color = state?.items?.find(item => item.id === id)?.color || '#fff0ad';
      celebrateCarry(nodes.get(id), { color, key: id, fly: !floating, copy: result.note });
    }
  } catch { tell('copyFailed'); }
  finally { reusingHistory = false; }
}

/** reuse：拖出窗口算不算「带到今天」。相纸和饮品一排只在原来那天挪动，拖出去就回原位。 */
function beginHistoryDrag(event, id, grip, reuse = true) {
  if (event.button !== 0) return;
  const pointer = event.pointerId;
  const start = { x: event.clientX, y: event.clientY };
  // 过去的日子也能挪位置（用户 11-25：归档后贴叠住了也能挪开）：纸跟着手走，在窗口里松手就停在那里。
  const node = nodes.get(id);
  const from = node ? { left: parseFloat(node.style.left) || 0, top: parseFloat(node.style.top) || 0 } : null;
  const canMove = !!node && !!state?.accountEditable;
  let moved = false;
  grip.setPointerCapture(pointer);
  const follow = move => {
    if (move.pointerId !== pointer || !canMove) return;
    const dx = move.clientX - start.x; const dy = move.clientY - start.y;
    if (!moved && Math.hypot(dx, dy) < 5) return;
    moved = true;
    node.classList.add('is-dragging');
    node.style.left = `${Math.max(0, from.left + dx)}px`;
    node.style.top = `${Math.max(0, from.top + dy)}px`;
  };
  const finish = release => {
    if (release.pointerId !== pointer) return;
    grip.removeEventListener('pointermove', follow);
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) grip.removeEventListener(name, finish);
    node?.classList.remove('is-dragging');
    const outside = release.clientX < 0 || release.clientY < 0 || release.clientX >= innerWidth || release.clientY >= innerHeight;
    const far = Math.hypot(release.clientX - start.x, release.clientY - start.y) >= 10;
    if (release.type === 'pointerup' && isHistory() && far && outside && reuse) {
      // 拖出窗口：照旧是带到今天的桌面贴，原件回到原位。
      if (moved) Object.assign(node.style, { left: `${from.left}px`, top: `${from.top}px` });
      void reuseHistory(id, true);
      return;
    }
    if (!moved) return;
    if (release.type !== 'pointerup' || !isHistory() || outside) { Object.assign(node.style, { left: `${from.left}px`, top: `${from.top}px` }); return; }
    const x = Math.max(0, Math.min(parseFloat(node.style.left), boardWidth() - node.offsetWidth));
    const y = Math.max(0, parseFloat(node.style.top));
    Object.assign(node.style, { left: `${x}px`, top: `${y}px` });
    clipBoard.patch({ id, x, y }, release.clientY);
  };
  grip.addEventListener('pointermove', follow);
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) grip.addEventListener(name, finish);
}

/* ---- 撕掉与撤销：不问「确定吗」，撕完留一小堆纸屑，点一下就拼回来 ---- */
let tearFeel = { ms: 460, undoMs: 6000, scraps: 7 };
const torn = new Map(); // id -> { node, halves, motions, pile, timer }
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
function tearAway(id) {
  const node = nodes.get(id);
  const item = state?.items.find(row => row.id === id);
  if (!node || !item || torn.has(id) || !state?.editable) return;
  if (pendingImages.has(id)) { announce(() => photoWord('savingWait')); return; }
  if (photoSettingsId) closePhotoSettings();
  // 撕掉时先退出被撕纸的输入焦点，避免浮窗按 Ctrl+Z 被捕获期编辑器抢走。
  if (document.activeElement && node.contains(document.activeElement)) document.activeElement.blur();
  sketchEditors.get(id)?.flush?.();
  api.feel?.().then(next => { if (next?.tear) tearFeel = next.tear; }, () => {});
  if (selected === id) select(null);
  const w = node.offsetWidth, h = node.offsetHeight;
  const { halves, motions, duration, seam } = tearHalves(node, board, w, h);
  node.classList.add('is-torn');
  // 纸屑沿撕裂线掉下来，落成一小堆；这一堆就是撤销入口。
  const pile = document.createElement('button');
  pile.type = 'button';
  pile.className = `tear-pile${isSketch(item) ? ' is-sketch-pile' : ''}`;
  if (item.kind === 'photo') pile.dataset.photoUndo = '1';
  else if (isSketch(item)) pile.dataset.sketchUndo = '1';
  else pile.dataset.msg = 'notice.undoNote:aria-label';
  pile.setAttribute('aria-label', item.kind === 'photo' ? photoWord('undoTear') : isSketch(item) ? NotePair.t('sketchTools.undoTear') : noticeWord('undoNote'));
  let pileLeft = node.offsetLeft + seam - 34;
  let pileTop = node.offsetTop + h - 46;
  if (floatId) {
    pileLeft = Math.max(node.offsetLeft, Math.min(Math.max(node.offsetLeft, node.offsetLeft + w - 68), pileLeft));
    pileTop = Math.max(node.offsetTop, Math.min(Math.max(node.offsetTop, node.offsetTop + h - 46), pileTop));
  }
  pile.style.left = `${pileLeft}px`;
  pile.style.top = `${pileTop}px`;
  pile.style.setProperty('--paper', item.kind === 'photo' ? '#fffdf7' : paperTint(item.color));
  fillTearPile(pile, h, motions, duration);
  pile.onclick = () => mendTorn(id);
  pile.addEventListener('pointerdown', event => event.stopPropagation());
  board.append(pile);
  // 浮窗撕开后立刻把纸屑堆以外的透明区域穿透回桌面。
  window.syncFloatPass?.(true);
  const entry = { node, halves, motions, pile, kind: item.kind, formal: !!item.formal, timer: setTimeout(() => commitTorn(id), tearFeel.undoMs) };
  torn.set(id, entry);
}
function tearPolygon(points) {
  return `polygon(${points.map(([x, y]) => `${x.toFixed(1)}px ${y.toFixed(1)}px`).join(',')})`;
}
function tearHalves(node, parent, w, h, scale = 1) {
  // 一条从上到下的锯齿撕裂线。
  const steps = Math.max(5, Math.round(h / 34));
  const base = w * (0.38 + Math.random() * 0.24);
  const line = Array.from({ length: steps + 1 }, (_, i) => [
    Math.max(8, Math.min(w - 8, base + ((i % 2 ? 1 : -1) * (5 + Math.random() * 9) + (Math.random() - 0.5) * 6) * scale)), h * i / steps,
  ]);
  const shapes = [[[0, 0], ...line, [0, h]], [[w, 0], ...line, [w, h]]];
  const duration = matchMedia('(prefers-reduced-motion: reduce)').matches ? 1 : tearFeel.ms;
  const motions = [];
  const halves = shapes.map((shape, index) => {
    const half = node.cloneNode(true);
    half.classList.remove('is-selected'); half.classList.add('tear-half'); half.inert = true;
    half.removeAttribute('data-id');
    half.style.clipPath = tearPolygon(shape);
    parent.append(half);
    const side = index ? 1 : -1;
    motions.push(half.animate([
      { transform: 'none', opacity: 1 },
      { transform: `translate(${side * 5}px, 1px) rotate(${side * 1.6}deg)`, opacity: 1, offset: 0.22, easing: 'cubic-bezier(.5, 0, .9, .5)' },
      { transform: `translate(${side * (16 + Math.random() * 10) * scale}px, ${(54 + Math.random() * 30) * scale}px) rotate(${side * (8 + Math.random() * 5)}deg)`, opacity: 0 },
    ], { duration, fill: 'forwards' }));
    return half;
  });
  return { halves, motions, duration, seam: line[Math.floor(steps / 2)][0] };
}
function fillTearPile(pile, h, motions, duration, scale = 1, image) {
  for (let i = 0; i < tearFeel.scraps; i++) {
    const scrap = document.createElement('i');
    const size = (7 + Math.random() * 8) * scale;
    const x = (8 + Math.random() * 44) * scale, y = (14 + Math.random() * 18) * scale, turn = Math.random() * 360;
    scrap.style.cssText = `left:${x}px;top:${y}px;width:${size}px;height:${size * (0.6 + Math.random() * 0.5)}px;transform:rotate(${turn}deg);`;
    scrap.style.clipPath = tearPolygon([[0, size * 0.2], [size * 0.5, 0], [size, size * 0.3], [size * 0.8, size], [size * 0.15, size * 0.8]]);
    if (image && i % 3) {
      const print = image.cloneNode(false);
      print.style.cssText = 'position:absolute;inset:-40%;width:180%;height:180%;object-fit:cover';
      scrap.append(print);
    }
    pile.append(scrap);
    motions.push(scrap.animate([
      { transform: `translate(${(Math.random() - 0.5) * 30}px, ${-(h * (0.25 + Math.random() * 0.6))}px) rotate(${turn - 160}deg)`, opacity: 0 },
      { opacity: 1, offset: 0.2 },
      { transform: `rotate(${turn}deg)`, opacity: 1 },
    ], { duration: duration * (0.75 + Math.random() * 0.4), easing: 'cubic-bezier(.4, 0, .7, 1)', fill: 'backwards' }));
  }
}
// 贴纸只借用撕纸的画面，原件、撤销期限和写入由各自的画板管理。
function stickerTearEffect({ image, parent, left, top, width, height, label, undo }) {
  const scale = Math.max(.7, Math.min(1, Math.sqrt(width * height) / 110));
  const pad = 8; // 给白边和阴影留出裁切余量。
  const holder = document.createElement('div');
  holder.style.cssText = `position:absolute;left:${left - pad}px;top:${top - pad}px;width:${width + 2 * pad}px;height:${height + 2 * pad}px`;
  const art = image.cloneNode(false);
  art.removeAttribute('id');
  art.className = '';
  art.alt = '';
  art.style.cssText = `position:absolute;left:${pad}px;top:${pad}px;width:${width}px;height:${height}px;object-fit:contain`;
  art.style.filter = image.style.filter;
  holder.append(art);
  const { halves, motions, duration, seam } = tearHalves(holder, parent, width + 2 * pad, height + 2 * pad, scale);
  const pile = document.createElement('button');
  pile.type = 'button';
  pile.className = 'tear-pile is-sticker-pile';
  pile.setAttribute('aria-label', label);
  pile.title = label;
  // 放大过的板内坐标可能落在已滚过的区域，撤销入口留在当前可见范围内。
  const x = Math.max(parent.scrollLeft, Math.min(parent.scrollLeft + parent.clientWidth - 68 * scale, left - pad + seam - 34 * scale));
  const y = Math.max(parent.scrollTop, Math.min(parent.scrollTop + parent.clientHeight - 46 * scale, top + height - 46 * scale));
  pile.style.cssText = `left:${x}px;top:${y}px;width:${68 * scale}px;height:${46 * scale}px;--paper:#fffaf0;filter:drop-shadow(0 1px 1px #51351c70)`;
  if (duration === 1) { pile.style.transition = 'none'; pile.style.transform = 'none'; }
  fillTearPile(pile, height, motions, duration, scale, art);
  pile.addEventListener('pointerdown', event => event.stopPropagation());
  pile.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
  });
  pile.onclick = event => { event.stopPropagation(); undo(); };
  parent.append(pile);
  let reversing, cleared = false;
  function reverse() {
    if (cleared) return Promise.resolve();
    if (reversing) return reversing;
    pile.disabled = true;
    pile.classList.add('is-leaving');
    for (const motion of motions) motion.reverse();
    reversing = Promise.allSettled(motions.map(motion => motion.finished));
    return reversing;
  }
  function clear() {
    if (cleared) return;
    cleared = true;
    for (const motion of motions) motion.cancel();
    for (const half of halves) half.remove();
    pile.remove();
  }
  return { pile, reverse, clear };
}
/** 撤销：纸屑飞回去，两半拼合。 */
function mendTorn(id) {
  const entry = torn.get(id);
  if (!entry || entry.mending || entry.leaving) return;
  entry.mending = true;
  clearTimeout(entry.timer);
  for (const motion of entry.motions) motion.reverse();
  entry.pile.classList.add('is-leaving');
  const done = () => {
    if (torn.get(id) !== entry) return;
    torn.delete(id);
    for (const half of entry.halves) half.remove();
    entry.pile.remove();
    entry.node.classList.remove('is-torn');
    if (!torn.size) window.syncFloatPass?.(false);
  };
  Promise.allSettled(entry.motions.map(motion => motion.finished)).then(done);
  setTimeout(done, tearFeel.ms + 400);
}
/** 撤销时间过了，或者窗口要收起、换日期：真正删除。 */
function commitTorn(id, remove = true, immediate = false) {
  const entry = torn.get(id);
  if (!entry) return;
  clearTimeout(entry.timer);
  // 淡出期间仍由 torn 跟踪。若此时收回或退出，立即完成，避免计时器随浮窗一起消失。
  if (floatId && remove && !entry.mending && !immediate && !still) {
    entry.leaving = true;
    entry.pile.classList.add('is-leaving');
    entry.timer = setTimeout(() => commitTorn(id, true, true), 220);
    return;
  }
  torn.delete(id);
  for (const half of entry.halves) half.remove();
  entry.pile.classList.add('is-leaving');
  if (!remove || entry.mending) {
    setTimeout(() => entry.pile.remove(), 260);
    entry.node.classList.remove('is-torn');
    if (!torn.size) window.syncFloatPass?.(false);
    return;
  }
  setTimeout(() => entry.pile.remove(), 260);
  api.remove(id);
}
function commitAllTorn() { for (const id of [...torn.keys()]) commitTorn(id, true, true); }
window.addEventListener('pagehide', commitAllTorn);

// 记录层的兼容返回值，界面只认已知原因，不把主机响应、账号或异常堆栈直接显示出来。
const noticeWord = (key, params) => NotePair.t('notice.' + key, params);
const SYNC_ERRORS = new Map([
  ['请先登录', 'loginRequired'],
  ['登录已失效，请重新登录', 'reauth'],
  ['新的一天，昨天的便利贴已经收进历史', 'newDaySaved'],
  ['本机暂存失败，这段字还没有可靠保存', 'draftUnsafe'],
  ['图片已暂存在本机，稍后自动补传', 'uploadLater'],
  ['图片已暂存在本机，连上主机后自动上传', 'uploadOffline'],
  ['登录已失效，图片留在本机', 'imageSession'],
  ['图片归属不一致，本机原图已保留', 'ownerMismatch'],
  ['相纸已在别处修改，本机摆放已保留。重新调整这张相纸可继续同步', 'photoConflict'],
  ['图片请求被拒收', 'imageRejected'],
  ['图片上传失败，稍后自动重试', 'imageRetry'],
  ['登录已失效，内容只在本机；重新登录同一账号后补传', 'draftSession'],
  ['移动期间涂鸦板有改动，本机稿已保留', 'sketchConflict'],
  ['登录已失效，请重新登录后再移动图片', 'moveLogin'],
  ['主机已移除相纸，本机暂存未能清理干净', 'photoCleanup'],
  ['相纸已在别处彻底删除，本机未同步的修改仍保留在暂存目录', 'photoRemoved'],
  ['请重新登录后打开照片墙', 'wallLogin'],
  ['相纸暂存失败，编辑现场已保留', 'photoUnsaved'],
  ['账号已经切换，这份稿留在原账号里', 'switchedAccount'],
  ['暂时连不上主机，已暂存在本机，恢复后自动补传', 'offlineDraft'],
  ['今天的起始贴已在别处修改，本机稿已保留', 'startConflict'],
  ['这张贴已在别处改过，本机稿还在，请选择处理方式', 'noteConflict'],
  ['这张便利贴已在别处删除，本机还有一份稿', 'noteRemoved'],
  ['内容格式或大小未被主机接收，本机稿已保留', 'noteRejected'],
  ['保存失败，稍后自动重试', 'saveRetry'],
  ['主机还是旧版本，没有便利贴接口；请在主机更新服务后再用', 'hostOutdated'],
  ['主机暂时不可用', 'hostUnavailable'],
  ['主机暂时不可用，本机稿会继续补传', 'hostDraft'],
  ['连不上主机', 'hostOffline'],
  ['连不上主机，已暂存在本机的内容会补传', 'localQueue'],
  ['贴纸已存到主机，本机缓存暂存失败', 'stickerCache'],
  ['图章暂存不可读，已保留原文件', 'stampCache'],
  ['请先登录再新建便利贴', 'createLogin'],
  ['历史只读，回到今天再新建', 'createToday'],
  ['已改用主机上的版本', 'serverCopy'],
  ['会用本机稿重新提交', 'retryCopy'],
  ['还有内容没能可靠暂存，窗口保持打开', 'keepOpen'],
  ['编辑还没结束，请完成输入后再试', 'finishTyping'],
  ['涂鸦板内容格式不对', 'sketchInvalid'],
  ['历史只读，回到今天再改', 'editToday'],
  ['还有未保存的内容，请先重试保存', 'unsynced'],
  ['涂鸦板内容或图片归属不对', 'sketchImages'],
]);
const COPY_ERRORS = new Map([
  ['正在复制这张便利贴', 'copyBusy'],
  ['今天的画板没有空位，请先腾出位置再试', 'copyNoSpace'],
  ['原件已变更或无法打开，请刷新后再试', 'originalGone'],
  ['原件的图片无法复制', 'copyImages'],
  ['已经跨日，请重新打开原件', 'copyDay'],
  ['账号已经切换，请重新登录', 'copyAccount'],
  ['登录账号已变化', 'copyAccount'],
  ['请先登录', 'loginRequired'],
  ['请先连上主机再复制涂鸦板', 'copySketchOffline'],
  ['请先更新主机，才能把带图的涂鸦板带到今天', 'copySketchUpdate'],
  ['请在历史画板选一张已同步的便利贴', 'copySynced'],
  ['还有未保存的内容，请先重试保存', 'unsynced'],
]);
function syncMessage(next) {
  if (!next?.error) return '';
  if (town && next.needsLogin) return noticeWord('loginRequired');
  const limit = typeof next.error === 'string' && /^正文超过 (\d{1,9}) 字，请缩短后再保存$/.exec(next.error);
  if (limit) return noticeWord('bodyLimit', { count: limit[1] });
  return noticeWord(SYNC_ERRORS.get(next.error) || 'syncFailed');
}
let activeNotice = null;
function showStatus() {
  const text = activeNotice ? activeNotice() : syncMessage(state);
  if (text !== status.textContent) status.textContent = text;
}
function announce(message) {
  activeNotice = typeof message === 'function' ? message : () => message;
  showStatus();
  clearTimeout(saveMessageTimer);
  saveMessageTimer = setTimeout(() => { activeNotice = null; showStatus(); }, 3200);
}
function tell(key, params) { announce(() => noticeWord(key, params)); }
function nativeNotice(message) {
  if (message === '退出登录失败，请确认主机连接后再试') tell('logoutFailed');
  else if (message === NotePair.t('photoNative.offline')) announce(() => NotePair.t('photoNative.offline'));
  else tell('syncFailed');
}
function isHistory() { return state && state.viewDate !== state.today && !floatId; }
const kbVisible = (next = state) => !(next?.solo && !next?.aiReady);
function select(id) {
  if (photoSettingsId && id !== photoSettingsId) closePhotoSettings();
  selected = id;
  if (id) bringPaperForward(nodes.get(id));
  for (const [key, node] of nodes) node.classList.toggle('is-selected', key === id);
}
function focusEditor(id) {
  if (nodes.get(id)?.matches('.is-sketch, .photo')) {
    select(id);
    if (nodes.get(id).matches('.is-sketch')) nodes.get(id).focus({ preventScroll: true });
    return;
  }
  pendingFocus = id;
  const editor = nodes.get(id)?.querySelector('.editor');
  if (!editor || editor.contentEditable !== 'true') return;
  pendingFocus = null;
  select(id); editor.focus();
  const line = editor.querySelector('p[data-line]');
  // 一个字都没有的贴（刚抽出来的）：光标放在第一行开头，水印就在那一行（用户 11-30）。
  // 原来空的第一行里什么都没有，光标没有可落的一行，浏览器会把它落到末尾那行空白里，看着像在第二行。
  // 垫一个换行占位（和末尾那行一样），存的时候不算字。
  if (line && isBlankDraft(editor)) {
    if (!line.firstChild || !line.textContent) line.replaceChildren(document.createElement('br'));
    getSelection()?.collapse(line, 0);
  }
  else if (line && !editor.contains(getSelection()?.anchorNode)) {
    getSelection()?.collapse(line, line.childNodes.length);
  }
}
/** 贴里一个字、一个记号都没有：只有空的第一行（加末尾那行空白）。 */
function isBlankDraft(editor) {
  if (editor.textContent.trim() || editor.querySelector('[data-block]')) return false;
  const lines = editor.querySelectorAll('p[data-line]:not([data-line="tail"])');
  if (lines.length > 1) return false;
  const p = lines[0];
  return !p || (p.dataset.check === undefined && !p.dataset.head && !p.dataset.tape && !p.dataset.mark && !p.querySelector('.marker'));
}
/** 空贴第一行显示水印「想到什么，写在这里…」：打第一个字就没了，删空了又回来。 */
function watchBlank(editor) {
  const mark = () => editor.classList.toggle('is-blank', isBlankDraft(editor));
  new MutationObserver(mark).observe(editor, { childList: true, subtree: true, characterData: true });
  mark();
}
/*
 * 手画小图标：和小熊头同一套笔触——深棕描边、圆头圆角、米色纸填充、线条略歪。
 * 描边与填充由 CSS 的 .ink 统一给，这里只画形状；红色只用在动作提示上（箭头、撕口）。
 */
const ICONS = {
  exportImage: '<path d="M10 3.4 14 3l-.2 7.2 3.7-.2-5.4 6.1-5.7-5.7 3.8-.1Z"/><path class="line" d="M3.5 15.5 4 20l16-.3.3-4.4"/>',
  trayBasket: `<g stroke="#584632" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" fill="none" transform="translate(0 1) scale(.5) rotate(4 24 22)">
    <path d="m3.5 21 5-7.3q1-1.5 3-1.4l25 .1q2 0 2.7 1.4l5.5 7.6-6 12-30-.6Z" fill="#cb7857"/>
    <path d="M11 25 5 9.5 6.5 3l5.9 4L18 23" fill="#ffcf67"/>
    <path d="M5.2 9.6 12 7M7.3 14.5l6.7-2.7" fill="none" stroke-width="1.5"/>
    <path d="m28.6 21 5.1-16.5 9.1 2.7-5 17Z" fill="#95cbbf"/>
    <path stroke-width="1.6" d="m33 9 3.7 1.2m-5 3.4 2 .7"/>
    <path fill="#fff9e9" d="m13.5 25 .3-13.6 11-2.3 5.6 2.8 1.4 13"/>
    <path d="m19 16 6-1" fill="none" stroke-width="1.5"/>
    <path d="m5 22 38 .3-3 15q-.3 2.6-3 2.7l-26-.4q-2.5 0-3-2.4Z" fill="#f19870"/>
    <path d="M3 19.6q20 .7 41 .2l-.3 5q-20-.3-40.2 0Z" fill="#ffcb8f"/>
    <path d="m15 30 .7 4.1M24 30l.1 4.5M33 30l-.8 4.4" stroke-width="2.6"/>
  </g>`,
  more: '<circle class="dot" cx="4.7" cy="12.3" r="2.05"/><circle class="dot" cx="12" cy="11.8" r="1.95"/><circle class="dot" cx="19.2" cy="12.2" r="2.1"/>',
  fold: '<path class="shade" d="M3.7 12.4 4.1 20.8 20 20.3 20.3 12" stroke-dasharray="2.1 2.3"/><path d="M3.4 4 20.1 3.4 20.3 12 3.7 12.4Z"/><path class="red" d="M12 16.8 11.8 7.3M8.4 11 11.8 7.3 15.4 10.8"/>',
  unfold: '<path d="M3.9 4.3 20 3.7 20.4 19.8 3.6 20.3Z"/>',
  resize: '<path class="line" d="M20 9.5 9.6 19.8M20.2 15.4 15.4 20.2"/>',
  reuse: '<path d="M4.4 4.6 15 4 15.6 19.6 4 20Z"/><path class="red" d="M9.8 8.4v7.2M6.2 12h7.2"/>',
  tear: '<path d="M4.2 4.4 19.4 3.8 19.8 11 16.8 12.6 14 10.8 11 13 8.2 11 6 12.8 4.2 11.6Z"/><path d="M4.4 14.8 6.2 16 8.4 14.2 11.2 16.2 14.2 14 17 15.8 19.8 14.4 20 20 4.6 20.4Z"/><path class="red" d="M6 12.8 8.2 11 11 13 14 10.8 16.8 12.6"/>',
  original: '<path d="M3.8 5.2 20 4.6 20.4 19 4.2 19.6Z"/><path class="line" d="M5.6 17.2 10.2 11.6 13.4 15 15.6 12.8 18.6 17"/><circle class="dot" cx="15.6" cy="8.6" r="1.4"/>',
  frame: '<path d="M5.4 3.6 18.6 3.4 19 20.4 5 20.6Z"/><path class="shade" d="M7.6 5.8 16.4 5.6 16.6 15.2 7.6 15.4Z"/><path class="tape" d="M9.2 2.4 15 2.2 15 4.8 9.2 5Z"/>',
  // 旋转贴纸：略歪的蜂蜜黄圆贴纸底 + 晴蓝粗弯弧 + 亮橘红箭头与两笔俏皮动感线（不用熊的粉色）。
  rotate: '<path d="M12.3 2.1C18.5 1.8 22.7 5.8 22.4 12.1 22.2 18.2 18 22.4 11.7 22.1 5.6 21.8 1.5 17.8 1.8 11.7 2 5.9 6.3 2.3 12.3 2.1Z" fill="#ffe178" stroke="#6f5a43" stroke-width="1.35" stroke-linejoin="round"/><path d="M17.3 12.8a5.4 5.4 0 1 1 -2.2 -5.2" fill="none" stroke="#4a97d2" stroke-width="2.35" stroke-linecap="round"/><path d="M12.6 5 16.4 7.7 13.1 10.4Z" fill="#e05832" stroke="#6f5a43" stroke-width=".95" stroke-linejoin="round"/><path d="M18.9 5.5l1.9-1.2M19.8 8.2l2.1-.2" fill="none" stroke="#e05832" stroke-width="1.45" stroke-linecap="round"/>',
  star: '<path class="gold" d="M12 2.4 14.7 8.5 21.2 9.1 16.2 13.5 17.8 20.1 12 16.6 6.2 20 7.8 13.6 2.8 9.2 9.3 8.4Z"/>',
  unstar: '<path class="gold" d="M12 2.4 14.7 8.5 21.2 9.1 16.2 13.5 17.8 20.1 12 16.6 6.2 20 7.8 13.6 2.8 9.2 9.3 8.4Z"/><path class="red" d="M4.2 19.6 19.8 4.6"/>',
  copySignAdd: '<path class="tape" d="M2.6 5.5 21 5l-1.7 3.8 2 3-1.5 3.2 1.8 3.3-18.8.5 1.6-3.3-1.8-3.2 1.7-3.5Z"/><path d="M8.5 11.9h7M12 8.3v7"/>',
  copySignEdit: '<path class="gold" d="M4 16.5 16.5 4l3.2 3.1L7 19.7l-4 1Z"/><path d="m14.5 6 3.1 3.1M11.2 19.8l9.3-.4"/>',
  copySignRemove: '<path class="tape" d="M2.6 5.5 21 5l-1.7 3.8 2 3-1.5 3.2 1.8 3.3-18.8.5 1.6-3.3-1.8-3.2 1.7-3.5Z"/><path d="m8.3 12.2 7.8-.3"/>',
  // 只看清单：一张纸下半截折到后面，红箭头往上收。
  tuck: '<path d="M4.4 3.8 19.6 3.4 19.9 12 4.6 12.4Z"/><path class="line" d="M7 6.8h9M7 9.4h6.2"/><path class="shade" d="M4.6 12.4 19.9 12 18.8 15.2 5.6 15.6Z"/><path class="red" d="M12.2 21.2V17.6M10 19.4l2.2-2.2 2.2 2.2"/>',
  // 全部摊开：折着的纸拉直，红箭头往下抽。
  untuck: '<path d="M4.4 3.8 19.6 3.4 20 20 4.8 20.4Z"/><path class="line" d="M7 6.8h9M7 9.4h6.2M7 12h8M7 14.6h5"/><path class="red" d="M17.2 14.2V18.4M15 16.4l2.2 2.2 2.2-2.2"/>',
  // 再理一次：一张纸，外面绕一道红色手写箭头。
  redo: '<path d="M4.4 4.8 14.2 4.2 14.8 16.4 4.8 16.9Z"/><path class="line" d="M6.8 8.4h4.8M7 11.2h3.8"/><path class="red" d="M19.4 9.6C21.2 14.6 18 20 12.2 20.3 10.4 20.4 8.8 19.9 7.6 19"/><path class="red" d="M17.2 10.9 19.4 9.4 20.8 11.8"/>',
  // 自动带到明天（A1）：晴蓝小图钉；取消态与 unstar 一致，统一划一道红斜线。
  autoCarry: '<g transform="rotate(24 12 12)"><path d="M12 14.6 12 21.4" stroke-width="1.7"/><path class="sky" d="M8.6 5.2c0-1.6 1.5-2.6 3.4-2.6s3.4 1 3.4 2.6l.5 4.2c1.7.8 2.8 2.3 2.8 3.9 0 1-.8 1.5-1.9 1.5H7.2c-1.1 0-1.9-.5-1.9-1.5 0-1.6 1.1-3.1 2.8-3.9Z"/><path d="M9.8 5.2c.4-.8 1.3-1.2 2.2-1.2" fill="none" stroke="#eef8ff" stroke-width="1.2"/></g>',
  unautoCarry: '<g transform="rotate(24 12 12)"><path d="M12 14.6 12 21.4" stroke-width="1.7"/><path class="sky" d="M8.6 5.2c0-1.6 1.5-2.6 3.4-2.6s3.4 1 3.4 2.6l.5 4.2c1.7.8 2.8 2.3 2.8 3.9 0 1-.8 1.5-1.9 1.5H7.2c-1.1 0-1.9-.5-1.9-1.5 0-1.6 1.1-3.1 2.8-3.9Z"/><path d="M9.8 5.2c.4-.8 1.3-1.2 2.2-1.2" fill="none" stroke="#eef8ff" stroke-width="1.2"/></g><path class="red" d="M4.2 19.6 19.8 4.6"/>',
  // 不加入整理（B1）：牛皮纸整理盒 + 盒面红 ✕；恢复加入整理时去掉红 ✕，回到干净盒子，避免双重否定。
  skipReview: '<path d="M7.2 7.2 8 3 16 2.6 16.8 7"/><path class="line" d="M9.6 4.9h4.8" stroke-width="1"/><path class="kraft" d="M4.6 10.6 19.4 10.3 18.8 20.2 5.2 20.5Z"/><path class="kraft-lid" d="M3.2 7.2 20.8 6.8 21.1 10.6 3.5 11Z"/><rect x="9.6" y="13.4" width="4.8" height="2.6" rx=".5" stroke-width="1"/><path class="paper-stroke" d="M8.6 11.8 15.4 18.6M15.4 11.8 8.6 18.6" stroke-width="3.6"/><path class="red" d="M8.6 11.8 15.4 18.6M15.4 11.8 8.6 18.6" stroke-width="2.1"/>',
  unskipReview: '<path d="M7.2 7.2 8 3 16 2.6 16.8 7"/><path class="line" d="M9.6 4.9h4.8" stroke-width="1"/><path class="kraft" d="M4.6 10.6 19.4 10.3 18.8 20.2 5.2 20.5Z"/><path class="kraft-lid" d="M3.2 7.2 20.8 6.8 21.1 10.6 3.5 11Z"/><rect x="9.6" y="13.4" width="4.8" height="2.6" rx=".5" stroke-width="1"/>',
  // 收藏为模板：一张分区小卡片，右上角贴一枚薄荷绿小书签，与黄星（知识库）区分开。
  templateSave: '<path d="M4.2 5 19.4 4.6 19.8 19.6 4.6 20Z"/><path class="shade" d="M6.8 7.8 12.2 7.6 12.4 13.6 7 13.8Z" stroke-width="1.1"/><path class="shade" d="M6.8 15.6 16.8 15.4 16.9 17.6 6.9 17.8Z" stroke-width="1"/><path class="tape" d="M14.2 2.4 18.2 2.3 18.3 9.2 16.3 7.8 14.3 9.2Z"/>',
};
// 收回和召回共用小尺寸有熊，独立于用户手账里的熊头贴纸。
const BEAR_HEAD = '../assets/looseleaf/you-bear-recall.svg';
function icon(name) {
  if (name === 'bear') return `<img class="ink ink-recall" src="${BEAR_HEAD}" alt="" draggable="false" aria-hidden="true">`;
  return `<svg class="ink" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;
}
function iconButton(name, label, run, className = '') {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `ink-button ${className}`.trim();
  button.title = label;
  button.setAttribute('aria-label', label);
  button.innerHTML = icon(name);
  button.onclick = event => { event.stopPropagation(); run(event); };
  return button;
}
function closeMenus(except = null) {
  for (const node of document.querySelectorAll('.note.menu-open, .review-open.menu-open, .review-todos.menu-open')) if (node !== except) node.classList.remove('menu-open');
}
/** 整张那颗星的编号，涂鸦板放在顶层，普通贴放在 marks。 */
function starNoteKeyOf(item) {
  if (item?.kind !== 'note' || typeof item.body !== 'string') return '';
  try {
    const data = JSON.parse(item.body);
    const key = isSketch(item) && item.formatVersion === 1 ? data?.starNote : item.formatVersion === 2 ? data?.marks?.starNote : '';
    return typeof key === 'string' && STAR_KEY.test(key) ? key : '';
  } catch { return ''; }
}
/**
 * 寄到了：主机说已经寄进知识库的星，盖上邮戳（三道波浪线加一个小圆）。
 * 按星的编号写成一段样式：贴重画、撤销重画以后邮戳都还在。图的地址按 theme.css 的位置算。
 */
const sentStyle = document.createElement('style');
document.head.append(sentStyle);
let sentSignature = '';
function paintSent(keys) {
  const ok = [...new Set(keys || [])].filter(key => STAR_KEY.test(key)).sort();
  const signature = ok.join(',');
  if (signature === sentSignature) return;
  sentSignature = signature;
  if (!ok.length) { sentStyle.textContent = ''; return; }
  const base = document.querySelector('link[href$="theme.css"]')?.href || location.href;
  const asset = name => new URL(name, base).href;
  const line = ok.map(key => `[data-looseleaf="board"] .note .draft .marker--star[data-key="${key}"]`).join(',');
  const sticker = ok.map(key => `[data-looseleaf="board"] .note[data-star-note="${key}"] .note-star`).join(',');
  sentStyle.textContent = `${line}{background-image:url("${asset('postmark.svg')}"),url("${asset('star-line.svg')}")}`
    + `${sticker}{background-image:url("${asset('postmark.svg')}"),url("${asset('star-sticker.svg')}");background-size:66% 66%,contain;background-position:78% 74%,center;background-repeat:no-repeat}`;
}
/** 整理卡里「想记住」那一条后面的淡星：点一下寄进知识库；排上队是实心星，寄到了盖邮戳。 */
function memoStar(row, date, text, status) {
  if (!state?.accountEditable || !text) return;
  const star = document.createElement('button');
  star.type = 'button';
  star.className = 'memo-star';
  const set = value => {
    star.dataset.state = value || 'none';
    star.disabled = !!value;
    const key = value === 'sent' ? 'memoSent' : value === 'queued' ? 'memoQueued' : 'memoSend';
    star.dataset.msg = 'notice.' + key + ':aria-label';
    star.setAttribute('aria-label', noticeWord(key));
  };
  set(status);
  star.onclick = async () => {
    star.disabled = true;
    const result = await api.kbMemo?.({ date, text }).catch(() => null);
    if (result?.ok) set('queued');
    else { star.disabled = false; tell(result?.error === '暂时连不上主机，过一会儿再点' ? 'memoOffline' : 'memoFailed'); }
  };
  row.append(star);
}
/** 这张便利贴或涂鸦板开了哪些纸面标记。 */
function noteFlagsOf(item) {
  if (!item || typeof item.body !== 'string') return { autoCarry: false, skipReview: false };
  if (isDrink(item) || isTape(item)) return { autoCarry: false, skipReview: false };
  try {
    const parsed = JSON.parse(item.body);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { autoCarry: false, skipReview: false };
    if (isSketch(item)) {
      return { autoCarry: parsed.autoCarry === true, skipReview: parsed.skipReview === true };
    }
    if (item.kind === 'note' && item.formatVersion === 2 && parsed.marks && typeof parsed.marks === 'object') {
      return { autoCarry: parsed.marks.autoCarry === true, skipReview: parsed.marks.skipReview === true };
    }
  } catch { /* 非法 JSON 当作无标记 */ }
  return { autoCarry: false, skipReview: false };
}
/** 单独让某一枚贴纸播一次 Q 弹落纸动效，不影响同一排已经贴上的其他贴纸。 */
function popSticker(node, selector) {
  const el = node?.querySelector(selector);
  if (!el) return;
  el.classList.remove('is-fresh');
  void el.offsetWidth;
  el.classList.add('is-fresh');
  setTimeout(() => el.classList.remove('is-fresh'), 500);
}
/** 统一同步左上角贴纸排（星 → 自动带到明天 → 不加入整理），涂鸦板顺带更新 count 供标题避让。 */
function syncNoteStickers(node, item) {
  if (!node || !item || isDrink(item) || isTape(item)) return;
  const noteKey = starNoteKeyOf(item);
  const starred = !!noteKey;
  const { autoCarry, skipReview } = noteFlagsOf(item);
  const seen = !!node.dataset.stickersSeen;
  if (seen && starred && !node.classList.contains('is-starred')) popSticker(node, '.note-star');
  if (seen && autoCarry && !node.classList.contains('is-auto-carry')) popSticker(node, '.note-carry');
  if (seen && skipReview && !node.classList.contains('is-skip-review')) popSticker(node, '.note-skip');
  node.classList.toggle('is-starred', starred);
  node.classList.toggle('is-auto-carry', autoCarry);
  node.classList.toggle('is-skip-review', skipReview);
  node.dataset.stickerCount = String((starred ? 1 : 0) + (autoCarry ? 1 : 0) + (skipReview ? 1 : 0));
  node.dataset.stickersSeen = '1';
  if (noteKey) node.dataset.starNote = noteKey; else delete node.dataset.starNote;
}
/** 「⋯」里的纸面标记开关：仅今天和桌面浮窗可改；样式与「请熊搬进知识库 / 不用搬了」完全一致。 */
function flagEntries(item, entries) {
  if (isHistory()) return;
  const instance = isSketch(item) ? sketchEditors.get(item.id) : formalEditors.get(item.id)?.instance;
  if (!instance) return;
  const carrying = !!instance.autoCarry;
  entries.push([
    carrying ? 'unautoCarry' : 'autoCarry',
    carrying ? actionWord('stop') : actionWord('carry'),
    () => {
      if (!instance.setAutoCarry(!carrying)) { tell('settingBusy'); return; }
      const next = state?.items.find(row => row.id === item.id);
      const node = nodes.get(item.id);
      if (node && next) {
        const body = isSketch(item) ? instance.assistBody() : instance.body;
        syncNoteStickers(node, { ...next, body });
      }
    },
  ]);
  if (kbVisible()) {
    const skipping = !!instance.skipReview;
    entries.push([
      skipping ? 'unskipReview' : 'skipReview',
      skipping ? actionWord('restore') : actionWord('skip'),
      () => {
        if (!instance.setSkipReview(!skipping)) { tell('settingBusy'); return; }
        const next = state?.items.find(row => row.id === item.id);
        const node = nodes.get(item.id);
        if (node && next) {
          const body = isSketch(item) ? instance.assistBody() : instance.body;
          syncNoteStickers(node, { ...next, body });
        }
      },
    ]);
  }
}
/** 「⋯」里的「打星 / 取消星」：整张的星。今天、桌面贴、过去的日子（补星）都有。 */
function starEntry(item, entries) {
  if (!kbVisible()) return;
  const instance = isSketch(item) ? sketchEditors.get(item.id) : formalEditors.get(item.id)?.instance;
  if (!instance) return;
  const on = instance.starNote;
  const remove = isSketch(item) ? (state.kbSent?.includes(on) ? actionWord('sent') : actionWord('pending')) : actionWord('unstar');
  // 界面上不叫「打星」（术语，看不出做什么；用户 11-25），叫「请熊搬进知识库」。
  entries.push([on ? 'unstar' : 'star', on ? remove : actionWord('star'), () => {
    if (!instance.setStarNote(!on)) tell(isHistory() && !state?.accountEditable ? 'starLogin' : 'starBusy');
  }]);
}
// 一扇窗口只挂一张导出纸条。它不跟画布缩放，也不占用同步错误的提示位置。
let sketchExport = null;
function syncSketchExport(next) {
  if (sketchExport && (next.accountName !== state?.accountName || next.templateScope !== state?.templateScope ||
      next.viewDate !== state?.viewDate || next.today !== state?.today || !next.accountEditable ||
      !next.items.some(row => row.id === sketchExport.id && isSketch(row)))) clearSketchExport();
}
function unlockSketchExport() {
  for (const button of document.querySelectorAll('.menu-item[data-menu-icon="exportImage"]')) {
    button.disabled = false;
  }
}
function clearSketchExport() {
  if (!sketchExport) return;
  if (!sketchExport.finished) unlockSketchExport();
  clearTimeout(sketchExport.timer);
  sketchExport.slip.remove();
  sketchExport = null;
}
function timeSketchExport() {
  const job = sketchExport;
  if (!job?.finished) return;
  clearTimeout(job.timer);
  if (!document.hidden) job.timer = setTimeout(clearSketchExport, job.phase === 'error' ? 7500 : 5000);
}
function paintSketchExport() {
  const job = sketchExport;
  if (!job) return;
  job.slip.dataset.phase = job.phase;
  job.label.textContent = sketchWord(job.key, job.params);
  const percent = job.percent;
  job.progress.hidden = percent == null;
  job.progress.textContent = percent == null ? '' : percent + '%';
  job.slip.style.setProperty('--rendered', percent == null ? '0%' : percent + '%');
}
function finishSketchExport(job, result) {
  if (job !== sketchExport) return;
  if (result?.canceled) return clearSketchExport();
  job.finished = true;
  unlockSketchExport();
  job.percent = null;
  job.phase = result?.ok ? 'success' : 'error';
  if (!result?.ok) {
    const code = result?.errorCode;
    job.key = result?.busy ? 'exportRunning' : code === 'changed' ? 'exportChanged' :
      code === 'editing' ? 'exportBusy' : 'exportFailed';
  } else {
    const name = typeof result.name === 'string' && result.name.split(/[\\/]/).pop();
    job.key = name ? 'exportSucceeded' : 'exportComplete';
    if (name) job.params = { name };
  }
  paintSketchExport();
  timeSketchExport();
}
api.onSketchProgress?.(({ id, phase, done, total }) => {
  const job = sketchExport;
  if (!job || job.finished || job.id !== id || !['render', 'write'].includes(phase)) return;
  job.phase = phase;
  job.key = phase === 'render' ? 'exportRender' : 'exportWrite';
  job.percent = phase === 'render' && Number.isFinite(total) && total > 0 && Number.isFinite(done) ?
    Math.max(0, Math.min(100, Math.floor(done * 100 / total))) : null;
  paintSketchExport();
});
NotePair.onChange(paintSketchExport);
document.addEventListener('visibilitychange', timeSketchExport);
window.addEventListener('pagehide', clearSketchExport);

/** 「⋯」里的动作只在点开后出现。桌面贴展开后也能撕掉。 */
const DOODLE_TEMPLATE_ERRORS = {
  '原板或日期变了，请重新打开模板册': 'expired',
  '请重新选一个模板': 'reselect',
  '暂时铺不开，请稍后再试': 'applyUnavailable',
};
async function applyDoodleTemplate(item, spec) {
  const editor = sketchEditors.get(item.id);
  if (!editor?.flush() || editor.assistBody() !== item.body) {
    announce(NotePair.t('doodle.changedApply'));
    return false;
  }
  const result = await api.doodleTemplate({
    id: item.id, original: item.body, spec, today: state.today, date: state.viewDate, owner: state.accountName,
    width: floatId ? 840 : Math.max(460, Math.min(960, boardWidth() - 52)),
  }).catch(() => null);
  if (!result?.ok) {
    const key = Object.hasOwn(DOODLE_TEMPLATE_ERRORS, result?.error) && DOODLE_TEMPLATE_ERRORS[result.error];
    announce(NotePair.t('doodle.' + (key || 'applyUnavailable')));
    return false;
  }
  if (result.inPlace) {
    if (sketchEditors.get(item.id) !== editor || !editor.takeFrame(item.body, result.body)) {
      announce(NotePair.t('doodle.changedSource'));
      return false;
    }
    if (!floatId && (item.width !== result.width || item.height !== result.height)) {
      clipBoard.patch({ id: item.id, width: result.width, height: result.height, x: Math.max(0, Math.min(item.x, boardWidth() - result.width)) });
    }
  } else if (floatId || isHistory()) announce(() => boardWord('moved'));
  else {
    const next = await api.get();
    if (next) render(next);
  }
  return { id: result.inPlace ? item.id : result.id, inPlace: result.inPlace };
}

async function exportSketchImage(item) {
  if (sketchExport && !sketchExport.finished) return;
  clearSketchExport();
  const slip = document.createElement('div'), label = document.createElement('span'), progress = document.createElement('span');
  slip.className = 'sketch-export-status';
  slip.dataset.id = item.id;
  slip.setAttribute('role', 'status');
  slip.setAttribute('aria-atomic', 'true');
  slip.innerHTML = icon('exportImage');
  label.className = 'sketch-export-label';
  progress.className = 'sketch-export-progress';
  slip.append(label, progress);
  document.body.append(slip);
  const job = sketchExport = { id: item.id, slip, label, progress, phase: 'prepare', key: 'exportPrepare' };
  paintSketchExport();
  const editor = sketchEditors.get(item.id);
  if (!state?.accountEditable || !editor) return finishSketchExport(job, { errorCode: 'changed' });
  try {
    if (!editor.flush() || pendingImages.has(item.id)) return finishSketchExport(job, { errorCode: 'editing' });
    const body = editor.assistBody();
    const result = await api.exportSketch(item.id, body, NotePair.locale);
    finishSketchExport(job, result);
  } catch {
    finishSketchExport(job, null);
  }
}

function menuEntries(item) {
  const entries = [];
  // 喝水一排：小镇里今天的那排只能撕掉；桌面上、过去的日子里什么都没有。
  if (isDrink(item)) {
    if (!floatId && !isHistory()) entries.push(['tear', actionWord('tear'), () => tearAway(item.id), 'tear']);
    return entries;
  }
  if (isSketch(item)) {
    if (state?.accountEditable) {
      if (isHistory()) entries.push(['bear', actionWord('templates'), () => sketchAssist.open(item.id)]);
      entries.push(['templateSave', actionWord('favorite'), () => sketchAssist.favorite(item.id)]);
      entries.push(['exportImage', sketchWord('exportImage'), () => exportSketchImage(item)]);
      starEntry(item, entries);
    }
    flagEntries(item, entries);
    if (!isHistory()) entries.push(['tear', actionWord('tear'), () => tearAway(item.id), 'tear']);
    else if (!floatId && isHistory() && state?.accountEditable) entries.push(['reuse', actionWord('bring'), () => void reuseHistory(item.id)]);
    return entries;
  }
  const tape = isTape(item);
  if (isHistory()) {
    if (item.kind === 'note' && !tape) {
      foldEntry(item, entries);
      if (state?.accountEditable) starEntry(item, entries);
      entries.push(['reuse', actionWord('bring'), () => void reuseHistory(item.id)]);
    }
    if (item.kind === 'photo') entries.push(['original', actionWord('original'), () => showOriginal(item.id)]);
    return entries;
  }
  if (item.kind === 'note' && !tape) {
    foldEntry(item, entries);
    starEntry(item, entries);
    flagEntries(item, entries);
    const entry = formalEditors.get(item.id);
    if (entry && state.paperExtras !== false && entry.instance.canEdit) window.firstCopySigns.append(entry, entries);
  }
  if (item.kind === 'photo') {
    entries.push(['original', actionWord('original'), () => showOriginal(item.id)]);
    entries.push(['frame', actionWord('frame'), () => showPhotoSettings(item.id)]);
  }
  if (!floatId || (item.kind === 'note' && !tape)) entries.push(['tear', actionWord('tear'), () => tearAway(item.id), 'tear']);
  return entries;
}
/** 这张贴里有勾选项带着要点时，「⋯」里多一项：一次收起所有要点，只看清单；都收着时是「全部摊开」。 */
function foldEntry(item, entries) {
  const instance = formalEditors.get(item.id)?.instance;
  const info = instance?.folds?.();
  if (!info?.foldable) return;
  const allTucked = info.folded === info.foldable;
  entries.push(allTucked
    ? ['untuck', actionWord('unfold'), () => formalEditors.get(item.id)?.instance?.setAllFolds(false)]
    : ['tuck', actionWord('checklist'), () => formalEditors.get(item.id)?.instance?.setAllFolds(true)]);
}
function toolsFor(item) {
  const tools = document.createElement('div'); tools.className = 'tools';
  const menu = document.createElement('div'); menu.className = 'more-menu'; menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', noticeWord('editorMenu'));
  const fill = () => {
    menu.replaceChildren();
    // 胶带只能换胶带色，便利贴只能换纸色；涂鸦板与过去的一天不放纸色盘。
    if (item.kind === 'note' && !isHistory() && !isDrink(item) && !isSketch(item)) {
      const row = document.createElement('div'); row.className = 'swatches';
      const tape = isTape(item);
      for (const [index, color] of (tape ? TAPE_COLORS : COLORS).entries()) {
        const dot = document.createElement('button'); dot.type = 'button'; dot.className = 'swatch'; dot.style.setProperty('--swatch', paperTint(color)); dot.dataset.color = color;
        dot.dataset.shade = String(tape ? index : index + 8);
        dot.title = actionWord('color' + dot.dataset.shade);
        dot.setAttribute('aria-label', actionWord('color', { color: dot.title }));
        dot.setAttribute('aria-pressed', String((state?.items.find(row => row.id === item.id)?.color ?? item.color) === color));
        dot.onclick = event => { event.stopPropagation(); api.patch({ id: item.id, color }); closeMenus(); };
        row.append(dot);
      }
      menu.append(row);
    }
    for (const [name, label, run, extra] of menuEntries(item)) {
      const entry = iconButton(name, label, () => { if (name !== 'original') closeMenus(); run(); }, `menu-item ${extra || ''}`);
      entry.dataset.menuIcon = name;
      if (name === 'exportImage') entry.disabled = !!sketchExport && !sketchExport.finished;
      entry.setAttribute('role', 'menuitem');
      entry.insertAdjacentHTML('beforeend', `<span>${label}</span>`);
      menu.append(entry);
    }
  };
  fill();
  const node = () => tools.closest('.note');
  if (menu.childElementCount) {
    const more = iconButton('more', actionWord('options'), () => {
      fill();
      const open = !node()?.classList.contains('menu-open');
      closeMenus(node());
      node()?.classList.toggle('menu-open', open);
    }, 'more');
    more.setAttribute('aria-haspopup', 'menu');
    tools.append(more);
  }
  if (floatId) {
    // 桌面贴右上角：折起 / 还原、⋯、小熊头（收回）。折起后只剩还原和小熊头。
    // 喝水一排本来就是一窄条，不折。
    if (!isDrink(item)) tools.prepend(iconButton('fold', NotePair.t('slip.fold'), () => setFolded(true), 'fold'), iconButton('unfold', NotePair.t('slip.expand'), () => setFolded(false), 'unfold'));
    tools.append(iconButton('bear', NotePair.t('slip.recall'), () => api.recycle(item.id), 'recycle'));
  }
  tools.append(menu);
  tools.addEventListener('pointerdown', event => event.stopPropagation());
  return tools;
}
// 正式贴：每贴一个编辑器实例，规则来自旧 write.js；撤销栈按贴隔离。
const formalEditors = new Map();
let formalEditorModule;
async function mountFormalEditor(node, item, editor) {
  let createNoteEditor;
  try {
    ({ createNoteEditor } = await (formalEditorModule ??= import('./note-editor.js')));
  } catch {
    tell('editNotLoaded');
    return;
  }
  const latest = state?.items.find(row => row.id === item.id);
  if (!editor.isConnected || !latest) return;
  const lineMenu = ensureLineMenu();
  const entry = { editor, node, scroll: editor.parentElement, id: item.id };
  const instance = createNoteEditor({
    draft: editor,
    menu: lineMenu,
    initialBody: latest.body ?? latest.html ?? '',
    initialVersion: latest.formatVersion,
    editable: () => editor.contentEditable === 'true',
    save: (body) => api.patch({ id: item.id, body }),
    // 过去的日子（月历本翻到的旧日子）：字不能改，只能补星；只记星，走另一条路。
    canStar: () => !floatId && isHistory() && !!state?.accountEditable && kbVisible() && !isDrink(item) && !isTape(item),
    allowStar: () => kbVisible(),
    saveStars: (body) => api.stars({ id: item.id, body }),
    onStatus: (text) => announce(text),
    // 贴里不放图，文字不用给图让位。
    relayoutGaps: () => {},
  });
  entry.instance = instance;
  watchBlank(editor);
  entry.copyText = () => entry.instance.copyText();
  formalEditors.set(item.id, entry);
  node._formal = entry;
  editor.addEventListener('compositionstart', () => api.composition({ id: item.id, active: true }));
  editor.addEventListener('compositionend', () => api.composition({ id: item.id, active: false }));
  // 图片粘贴由文档在捕获阶段按鼠标位置统一接收，正文编辑器只处理文字。
  editor.addEventListener('drop', (event) => {
    if (![...(event.dataTransfer?.files || [])].some(file => file.type.startsWith('image/'))) return;
    // 交给画板去放；这里只拦住浏览器把图塞进正文。
    if (!town || floatId) { event.preventDefault(); event.stopPropagation(); announce(() => photoWord('boardOnly')); }
  });
  editor.addEventListener('dblclick', (event) => event.stopPropagation());
  syncFormalEntry(latest);
  if (pendingFocus === item.id) focusEditor(item.id);
}
function ensureLineMenu() {
  let menu = document.getElementById('lineMenu');
  if (menu) return menu;
  menu = document.createElement('div');
  menu.id = 'lineMenu';
  menu.className = 'line-menu';
  menu.hidden = true;
  menu.setAttribute('role', 'menu');
  menu.dataset.msg = 'slip.format:aria-label';
  menu.setAttribute('aria-label', NotePair.t('slip.format'));
  // 一条文具样本：每项前面画出套上之后真正的样子，字只是旁边的小注。
  for (const act of ['check', 'pri', 'ol', 'ul', 'head', 'hl', 'unhl', 'tape', 'tapecolor', 'table', 'flow', 'star']) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.act = act;
    button.setAttribute('role', 'menuitem');
    button.innerHTML = '<i class="slip-sample" aria-hidden="true"></i><span class="slip-label"></span>';
    button.lastElementChild.dataset.msg = 'slip.' + act;
    button.lastElementChild.textContent = NotePair.t('slip.' + act);
    menu.append(button);
  }
  document.body.append(menu);
  return menu;
}
function syncFormalEntry(item) {
  const entry = formalEditors.get(item.id);
  if (!entry || !entry.editor.isConnected) return;
  // 浮窗里这张贴正是可编辑的那一份；只有框内的半隐藏占位才只读。
  const detachedHere = !floatId && state.detached.includes(item.id);
  entry.editor.contentEditable = String(state.editable && !isHistory() && !detachedHere);
  // 正在输入的贴由编辑器自己守住 DOM；这里只同步记录。
  entry.instance.sync(item.body ?? '', item.formatVersion);
  if (!isTape(item)) window.firstCopySigns.sync(entry);
}
document.addEventListener('keydown', (event) => {
  if (!(event.ctrlKey || event.metaKey) || event.isComposing) return;
  const host = document.activeElement?.closest?.('.note[data-id]');
  const entry = host && formalEditors.get(host.dataset.id);
  if (!entry || !entry.editor.contains(document.activeElement)) return;
  const key = event.key.toLowerCase();
  if (key !== 'z' && key !== 'y') return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (key === 'z' && !event.shiftKey) entry.instance.undo();
  else entry.instance.redo();
  window.firstCopySigns.sync(entry);
}, true);

function stageImages(id, job, finished) {
  pendingImages.set(id, (pendingImages.get(id) || 0) + 1);
  void job().catch(() => announce(() => photoWord('saveFailed'))).finally(() => {
    const remaining = pendingImages.get(id) - 1;
    if (remaining) pendingImages.set(id, remaining);
    else pendingImages.delete(id);
    finished?.();
  });
}
function readFileBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.onerror = () => reject(new Error(photoWord('readFailed')));
    reader.readAsDataURL(file);
  });
}
/**
 * 画板独立相纸：原图先落本机，回执后由正式资源列表画到画板；
 * 上传在后台继续，断网也不影响显示与摆放。
 */
// 刚放进来的相片：先闪一下，相纸从上往下吐出来，画面慢慢显影。只对这次新放的那张播放。
const freshPhotos = new Map();
function playFresh(target, { reveal }) {
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const face = target.querySelector('.photo-card-face');
  const picture = target.querySelector('.photo-image');
  // 先把新相片轻轻移到视野中间，再让它吐出来；否则相片落在边上时只看得到一半。
  const frames = [viewport, target.closest('.note-scroll')].filter(Boolean).map(element => element.getBoundingClientRect());
  const rect = target.getBoundingClientRect();
  const inView = !reveal || frames.every(frame => rect.top >= frame.top + 4 && rect.bottom <= frame.bottom - 4);
  if (!inView) target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: calm ? 'auto' : 'smooth' });
  if (calm) return;
  // 等它滚到位的这一小会儿先不露出相片，免得先看到成品再看到吐出。
  if (face) face.style.opacity = '0';
  setTimeout(() => {
    if (face) face.style.opacity = '';
    if (!target.isConnected) return;
    const box = target.getBoundingClientRect();
    const flash = document.createElement('div');
    flash.className = 'shutter-flash';
    flash.style.left = `${box.left + box.width / 2}px`;
    flash.style.top = `${box.top + box.height / 2}px`;
    document.body.append(flash);
    setTimeout(() => flash.remove(), 420);
    // 吐出来的是一张盖在上面、不接收鼠标的白相纸；真实相片只做透明度变化。
    // 这样相片本身的位置和可点区域从头到尾不变，放进来后马上去拖、去写备注都不受影响。
    if (face) {
      const sheet = document.createElement('div');
      sheet.className = 'eject-sheet';
      target.append(sheet);
      const slide = sheet.animate([
        { translate: '0 -58%', clipPath: 'inset(58% -12px -12px -12px)', opacity: 1 },
        { translate: '0 0', clipPath: 'inset(-12px)', opacity: 1, offset: 0.72 },
        { translate: '0 0', clipPath: 'inset(-12px)', opacity: 0 },
      ], { duration: 860, delay: 120, easing: 'cubic-bezier(.2, .9, .3, 1.12)', fill: 'both' });
      slide.finished.then(() => sheet.remove(), () => sheet.remove());
      face.animate([{ opacity: 0 }, { opacity: 0, offset: 0.7 }, { opacity: 1 }], { duration: 980, easing: 'linear', fill: 'backwards' });
    }
    picture?.animate([
      { filter: 'brightness(1.9) contrast(.2) saturate(0) sepia(.6)' },
      { filter: 'brightness(1.4) contrast(.55) saturate(.3) sepia(.35)', offset: 0.4 },
      { filter: 'saturate(.93) contrast(.97)' },
    ], { duration: 2500, delay: 200, easing: 'ease-out', fill: 'backwards' });
  }, inView ? 0 : 420);
}
const newPhotoSize = { width: 240, height: 260 };
// 在读图前锁住这次粘贴的纸面坐标和可见边界。滚动或挪鼠标都不再改变落点。
function paperPastePlacement(pointer, size = newPhotoSize) {
  const area = viewport.getBoundingClientRect(), paper = board.getBoundingClientRect();
  const room = boardWidth(), width = Math.min(room, size.width);
  const top = Math.max(0, area.top - paper.top);
  const x = pointer ? pointer.x - paper.left : room / 2;
  const y = pointer ? pointer.y - paper.top : top + area.height / 2;
  function place(value, min, max, index) {
    const base = Math.max(min, Math.min(max, value));
    const offset = index * 18;
    // 第一张已贴右边或下边时，下一张往纸面里错开，免得整张压在原处。
    const next = base + offset > max && base - min > max - base ? base - offset : base + offset;
    return Math.round(Math.min(20_000, Math.max(min, Math.min(max, next))));
  }
  return index => ({
    x: place(x - width / 2, 0, room - width, index),
    y: place(y - size.height / 2, top, area.bottom - paper.top - size.height, index),
  });
}
async function addIndependentPhoto(files, point, { paste = false, token } = {}) {
  const { accountName: owner, today: workDate, templateScope } = state;
  const current = () => state?.editable && !isHistory() && state.today === workDate &&
    state.accountName === owner && state.templateScope === templateScope;
  const place = paste ? paperPastePlacement(point) : () => point;
  const grabY = paste && point ? clipBoard.at(point.y) : point?.y;
  let index = 0;
  async function save(name, mime, data) {
    if (!current()) return;
    const assetId = crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const placement = { ...place(index++), ...newPhotoSize, ...freshPhotoLook(), labelDate: workDate };
    if (clipBoard.active() && (!await clipBoard.room(placement, placement.height, grabY) || !current())) return;
    freshPhotos.set(assetId, { reveal: !paste });
    try {
      const staged = await api.uploadImage({ assetId, noteId: null, owner, workDate, name, mime, data, placement });
      if (!staged?.ok) { announce(() => photoUploadError(staged?.error)); return; }
      const next = await api.get();
      if (next && current()) render(next);
    } finally { freshPhotos.delete(assetId); }
  }
  if (token) {
    const copy = await api.doodlePaste({ token, id: null, owner, workDate });
    if (!current()) return;
    const header = /^data:(image\/(?:png|jpeg|gif|webp));base64,/.exec(copy?.url);
    if (!header || copy.part?.kind !== 'image') { announce(sketchWord('copyReselect')); return; }
    return save('image.' + header[1].slice(6), header[1], copy.url.slice(header[0].length));
  }
  for (const file of files) {
    if (!current()) return;
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)) { announce(() => photoWord('unsupportedFormat')); continue; }
    if (file.size > 8 * 1024 * 1024) { announce(() => photoWord('tooLarge')); continue; }
    let data;
    try { data = await readFileBase64(file); } catch { announce(() => photoWord('readFailed')); continue; }
    await save(file.name || 'image.png', file.type, data);
  }
}

function localizeSketchGrip(grip) {
  const history = isHistory();
  if (!floatId) grip.title = history ? NotePair.t('sketchTools.copyHistory') : actionWord('move');
  grip.setAttribute('aria-label', NotePair.t(history ? 'sketchTools.copyHistoryLabel' : 'sketchTools.moveSketch'));
}

function createNode(item) {
  const node = document.createElement('section'); node.className = `note${item.kind === 'photo' ? ' photo' : ''}`; node.dataset.id = item.id;
  const grip = document.createElement('div'); grip.className = 'grip'; grip.setAttribute('aria-label', NotePair.t('slip.move'));
  // 「移出窗口可放到桌面」只对小镇里的贴说得通；桌面贴（尤其折起后整条都是拖动处）不挂这句，免得鼠标一停就冒出来。
  if (!floatId) grip.title = actionWord('move');
  if (isDrink(item)) {
    // 饮品一排：左边一句总结，中间一排杯子，右边「手抱着杯子」的按钮。点按钮喝一杯，点喝过的杯子看是几点喝的。
    const drink = drinkOf(item);
    node.classList.add('is-drink', `is-${drink.key}`);
    node.style.setProperty('--drink', drink.badge);
    node.style.setProperty('--drink-paper', drink.paper);
    const name = drinkName(drink);
    grip.setAttribute('aria-label', drinkWord('move', { name }));
    const face = document.createElement('div'); face.className = 'drink-face';
    face.setAttribute('role', 'group'); face.setAttribute('aria-label', name);
    node.append(face);
    // 整条都能拖：按住任何地方拖一小段就是挪位置（拖出窗口到桌面）；没拖开的才算点。
    face.addEventListener('pointerdown', event => {
      drinkPress = { id: item.id, x: event.clientX, y: event.clientY, sx: event.screenX, sy: event.screenY, target: event.target.closest?.('.bottle, .sip') || null };
      beginGesture(event, item.id, 'move', face);
    });
    face.addEventListener('click', event => onDrinkClick(item.id, event));
  } else if (isSketch(item)) {
    node.classList.add('is-sketch');
    localizeSketchGrip(grip);
    mountSketchEditor(node, item);
  } else if (item.kind === 'note') {
    // 正式贴：正文按旧 write.js 的行结构渲染。贴里不放图。
    const editor = document.createElement('div'); editor.className = 'draft editor'; editor.contentEditable = 'false'; editor.spellcheck = false;
    editor.setAttribute('role', 'textbox'); editor.setAttribute('aria-multiline', 'true'); editor.setAttribute('aria-label', noticeWord('noteText'));
    const scroll = document.createElement('div'); scroll.className = 'note-scroll';
    scroll.append(editor);
    node.append(scroll);
    void mountFormalEditor(node, item, editor);
  } else {
    node.classList.add('formal-photo');
    grip.title = actionWord('dragPhoto');
    grip.setAttribute('aria-label', NotePair.t('slip.photo'));
    const face = document.createElement('div');
    face.className = 'photo-card-face';
    node.append(face);
    face.addEventListener('pointerdown', event => {
      if (!event.target.closest('input,textarea,button')) beginGesture(event, item.id, 'move', face);
    });
    node.addEventListener('dblclick', event => {
      if (!event.target.closest('input,textarea,button')) void showOriginal(item.id);
    });
  }
  if (item.kind === 'note' && !isDrink(item) && !isTape(item)) {
    const stickers = document.createElement('div');
    stickers.className = 'note-stickers';
    stickers.setAttribute('aria-hidden', 'true');
    stickers.innerHTML = '<span class="note-sticker note-star"></span><span class="note-sticker note-carry"></span><span class="note-sticker note-skip"></span>';
    node.append(stickers);
  }
  node.append(grip, toolsFor(item));
  if (town && item.kind === 'note' && isHistory() && !isDrink(item)) {
    if (!isSketch(item)) {
      grip.title = NotePair.t('sketchTools.copyHistory');
      grip.setAttribute('aria-label', noticeWord('copyLabel'));
    }
    grip.tabIndex = 0;
    grip.onfocus = () => select(item.id);
  }
  if (!floatId && item.kind === 'note') {
    // 已拖到桌面的占位上一个小熊头：点一下把那张桌面贴拉回这里。
    const recall = iconButton('bear', noticeWord('recallNote'), () => api.recall(item.id), 'recall recycle');
    recall.addEventListener('pointerdown', event => event.stopPropagation());
    node.append(recall);
  }
  if (floatId) {
    // 桌面贴的缩放角：拖动时窗口和纸一起变大变小，松手后写回这张贴的大小。
    const handle = document.createElement('button');
    handle.type = 'button';
    handle.className = 'resize ink-button';
    handle.title = actionWord('resize');
    handle.setAttribute('aria-label', actionWord('resize'));
    handle.innerHTML = icon('resize');
    handle.addEventListener('pointerdown', event => beginFloatResize(event, item.id, handle));
    node.append(handle);
  } else {
    const controls = item.formal && item.kind === 'photo'
      ? Object.entries(PHOTO_HANDLE_LABELS).map(([kind, key]) => [kind, photoWord(key)])
      : [['resize', actionWord('resize')]];
    for (const [kind, label] of controls) {
      const handle = document.createElement('button');
      handle.type = 'button';
      handle.className = kind === 'rotate' ? 'photo-rotate ink-button' : `resize ${kind}${kind === 'resize' ? ' ink-button' : ''}`;
      handle.title = label;
      handle.setAttribute('aria-label', label);
      if (kind === 'rotate') handle.innerHTML = icon('rotate');
      if (kind === 'resize') handle.innerHTML = icon('resize');
      handle.addEventListener('pointerdown', event => beginGesture(event, item.id, kind, handle));
      if (kind === 'rotate') handle.addEventListener('click', event => {
        if (event.detail !== 0 || !state?.editable) return;
        const current = state.items.find(row => row.id === item.id);
        if (current) clipBoard.patch({ id: item.id, rot: wrapRotation(current.placement.rot + 15) });
      });
      if (item.formal && item.kind === 'photo') handle.addEventListener('keydown', event => {
        const steps = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -1, ArrowDown: 1 };
        if (!Object.hasOwn(steps, event.key) || !state.editable) return;
        const current = state.items.find(row => row.id === item.id);
        if (!current) return;
        const delta = steps[event.key] * (event.shiftKey ? 24 : 8);
        const patch = {};
        if (kind === 'rotate') patch.rot = wrapRotation(current.placement.rot + delta);
        if (kind === 'resize' || kind === 'resize-x') patch.width = current.width + delta;
        if (kind === 'resize' || kind === 'resize-y') patch.height = current.height + delta;
        event.preventDefault();
        clipBoard.patch({ id: item.id, ...patch });
      });
      node.append(handle);
    }
  }
  node.addEventListener('pointerdown', event => {
    if (event.target.closest?.('.recall')) return;
    if (state.detached.includes(item.id) && !floatId) { api.reveal(item.id); return; }
    if (!isHistory() || (town && item.formal && item.kind === 'note')) select(item.id);
    event.stopPropagation();
  });
  grip.addEventListener('pointerdown', event => beginGesture(event, item.id, 'move', grip));
  return node;
}

// 原图跟着当页的相纸节点走。换纸框、编辑备注和看原图共用一次读取，移除节点后不再保留。
const photoSources = new WeakMap();
function photoSource(item, node) {
  const last = photoSources.get(node);
  if (last && last.rev === item.srcRev) return last;
  if (last) {
    node.querySelector('.photo-image')?.removeAttribute('src');
    photoSources.delete(node);
  }
  if (!item.srcRev) return null;
  const entry = { rev: item.srcRev, url: '' };
  photoSources.set(node, entry);
  entry.pending = api.readImage(item.id, null, item.srcRev).catch(() => '').then(url => {
    if (!node.isConnected || photoSources.get(node) !== entry) return '';
    if (!url) {
      // 下一次状态更新可重取。翻页、换号或移出相纸的旧回复不能盖到新图上。
      photoSources.delete(node);
      return '';
    }
    entry.url = url;
    const image = node.querySelector('.photo-image');
    if (image) image.src = url;
    return url;
  });
  return entry;
}

let originalId = null;
let originalVisit = 0;
let originalAnim = null;
let originalClosing = false;
function photoReducedMotion() {
  return matchMedia('(prefers-reduced-motion: reduce)').matches;
}
function photoFlipTransform(sourceEl, targetEl, rot = 0) {
  const sRect = sourceEl.getBoundingClientRect();
  const tRect = targetEl.getBoundingClientRect();
  if (!sRect.width || !sRect.height || !tRect.width || !tRect.height) return '';
  const dx = (sRect.left + sRect.width / 2) - (tRect.left + tRect.width / 2);
  const dy = (sRect.top + sRect.height / 2) - (tRect.top + tRect.height / 2);
  const scale = Math.max(0.08, Math.min(sRect.width / tRect.width, sRect.height / tRect.height));
  return `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px) scale(${scale.toFixed(3)}) rotate(${(Number(rot) || 0).toFixed(1)}deg)`;
}
function closeOriginal(immediate = false) {
  const dialog = document.getElementById('originalPhoto');
  if (!dialog?.open || originalClosing) return;
  originalAnim?.cancel();
  originalAnim = null;
  const node = originalId ? nodes.get(originalId) : null;
  const sourceImg = node?.querySelector('.photo-image');
  const item = originalId ? state?.items.find(row => row.id === originalId) : null;
  const rot = Number(item?.placement?.rot) || 0;
  if (immediate || photoReducedMotion() || !sourceImg?.isConnected) {
    dialog.classList.remove('is-open');
    dialog.close();
    return;
  }
  const endTransform = photoFlipTransform(sourceImg, dialog, rot);
  if (!endTransform) {
    dialog.classList.remove('is-open');
    dialog.close();
    return;
  }
  originalClosing = true;
  dialog.classList.remove('is-open');
  originalAnim = dialog.animate([
    { transform: 'none', opacity: 1 },
    { transform: endTransform, opacity: 0.15 },
  ], { duration: 230, easing: 'cubic-bezier(.4, 0, .7, 1)' });
  originalAnim.finished.catch(() => {}).finally(() => {
    originalAnim = null;
    originalClosing = false;
    if (dialog.open) dialog.close();
  });
}
async function showOriginal(id) {
  const node = nodes.get(id);
  const item = state.items.find(row => row.id === id && row.kind === 'photo');
  if (!node || !item) return;
  const source = photoSource(item, node);
  const { templateScope, viewDate } = state;
  const src = source ? await source.pending : await api.readImage(id).catch(() => '');
  if (nodes.get(id) !== node || state.templateScope !== templateScope || state.viewDate !== viewDate) return;
  if (source && state.items.find(row => row.id === id)?.srcRev !== source.rev) return;
  if (!src) { announce(() => photoWord('openFailed')); return; }
  const dialog = document.getElementById('originalPhoto');
  const img = dialog.querySelector('img');
  img.src = src;
  await img.decode?.().catch(() => {});
  if (nodes.get(id) !== node || state.templateScope !== templateScope || state.viewDate !== viewDate) return;
  const caption = nodes.get(id)?.querySelector('.polaroid__caption')?.value ?? item?.placement?.labelText ?? '';
  const captionEl = dialog.querySelector('.original-caption');
  captionEl.textContent = caption;
  captionEl.hidden = !caption.trim();
  dialog.querySelector('.develop-slip').hidden = true;
  dialog.querySelector('.develop-tape').disabled = false;
  originalVisit++;
  originalAnim?.cancel();
  originalAnim = null;
  originalClosing = false;
  originalId = id;
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
  const sourceImg = node.querySelector('.photo-image');
  if (photoReducedMotion() || !sourceImg?.isConnected) {
    dialog.classList.add('is-open');
    return;
  }
  const startTransform = photoFlipTransform(sourceImg, dialog, item.placement?.rot);
  dialog.classList.remove('is-open');
  void dialog.offsetWidth;
  dialog.classList.add('is-open');
  if (startTransform) {
    originalAnim = dialog.animate([
      { transform: startTransform, opacity: 0.6 },
      { transform: 'none', opacity: 1 },
    ], { duration: 300, easing: 'cubic-bezier(.22, 1, .36, 1)' });
    originalAnim.finished.catch(() => {}).finally(() => { originalAnim = null; });
  }
}
async function developOriginal() {
  const id = originalId, visit = originalVisit;
  const dialog = document.getElementById('originalPhoto');
  if (!id || !dialog.open) return;
  const { savePhotoCopy } = await (photoCardModule ??= import('./photo-card.js'));
  return savePhotoCopy(dialog.querySelector('.develop-tape'), dialog.querySelector('.develop-slip'),
    () => api.saveImage(id), () => visit === originalVisit && originalId === id && dialog.open);
}

let photoPopInited = false;
let photoPopCloseTimer = 0;
function paintPhotoPopFrame(pop) {
  const frame = pop?.querySelector('.hand-frame');
  if (!frame) return;
  const w = pop.offsetWidth;
  const h = pop.offsetHeight;
  if (!w || !h) return;
  frame.setAttribute('viewBox', `-3 -3 ${w + 6} ${h + 6}`);
  frame.innerHTML = '';
  const ns = 'http://www.w3.org/2000/svg';
  let seed = 4219;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const r = 9;
  const segs = [];
  const addLine = (x1, y1, x2, y2) => {
    const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy);
    if (len <= 0) return;
    const ux = dx / len, uy = dy / len, nx = -uy, ny = ux;
    let t = 0;
    while (t < len) {
      const end = Math.min(len, t + 10 + rnd() * 10);
      const j1 = (rnd() - .5) * 1.4, j2 = (rnd() - .5) * 1.4, jm = (rnd() - .5) * 1.7;
      segs.push(`M ${(x1 + ux * t + nx * j1).toFixed(1)} ${(y1 + uy * t + ny * j1).toFixed(1)} Q ${(x1 + ux * ((t + end) / 2) + nx * jm).toFixed(1)} ${(y1 + uy * ((t + end) / 2) + ny * jm).toFixed(1)} ${(x1 + ux * end + nx * j2).toFixed(1)} ${(y1 + uy * end + ny * j2).toFixed(1)}`);
      t = end + 4 + rnd() * 3;
    }
  };
  addLine(r, 0.5, w - r, 0.5);
  addLine(w - 0.5, r, w - 0.5, h - r);
  addLine(w - r, h - 0.5, r, h - 0.5);
  addLine(0.5, h - r, 0.5, r);
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', segs.join(' '));
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', '#6f5a43');
  path.setAttribute('stroke-width', '1.45');
  path.setAttribute('stroke-linecap', 'round');
  frame.appendChild(path);
}
function initPhotoSettingsPop() {
  if (photoPopInited) return;
  const pop = document.getElementById('photoSettings');
  if (!pop) return;
  photoPopInited = true;
  const ns = 'http://www.w3.org/2000/svg';
  pop.querySelectorAll('.style-dot').forEach((btn, idx) => {
    const s = document.createElementNS(ns, 'svg');
    s.setAttribute('class', 'swatch-svg');
    s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('aria-hidden', 'true');
    const isNone = !btn.dataset.frame;
    const color = btn.dataset.color || '#ffffff';
    const seed = 7100 + idx * 97;
    if (typeof rough !== 'undefined') {
      const rc = rough.svg(s);
      if (isNone) {
        s.appendChild(rc.circle(12, 12, 13.5, { fill: '#ffffff', fillStyle: 'solid', stroke: 'rgb(111 90 67 / .48)', strokeWidth: 1, roughness: 1.05, disableMultiStroke: true, seed }));
        const slash = rc.line(7.6, 16.4, 16.4, 7.6, { stroke: '#c2412d', strokeWidth: 1.6, roughness: .9, disableMultiStroke: true, seed: seed + 7 });
        slash.querySelectorAll('path').forEach(p => p.setAttribute('stroke-linecap', 'round'));
        s.appendChild(slash);
      } else {
        s.appendChild(rc.circle(12, 12, 14, { fill: color, fillStyle: 'solid', stroke: 'rgb(80 68 54 / .28)', strokeWidth: 1, roughness: 1.1, disableMultiStroke: true, seed }));
      }
      const ringWrap = document.createElementNS(ns, 'g');
      ringWrap.setAttribute('class', 'swatch-ring');
      ringWrap.appendChild(rc.circle(12, 12, 20.5, { fill: 'none', stroke: '#504436', strokeWidth: 1.6, roughness: 1.45, bowing: 1.1, disableMultiStroke: true, seed: seed + 19 }));
      s.appendChild(ringWrap);
    } else {
      s.innerHTML = isNone
        ? '<circle cx="12" cy="12" r="7" fill="#fff" stroke="#6f5a43"/><path d="M7.5 16.5 16.5 7.5" stroke="#c2412d" stroke-width="1.6" stroke-linecap="round"/><circle class="swatch-ring" cx="12" cy="12" r="10" fill="none" stroke="#504436" stroke-width="1.5"/>'
        : `<circle cx="12" cy="12" r="7.5" fill="${color}" stroke="#50443640"/><circle class="swatch-ring" cx="12" cy="12" r="10" fill="none" stroke="#504436" stroke-width="1.5"/>`;
    }
    btn.replaceChildren(s);
  });
}
function syncPhotoSettings() {
  const pop = document.getElementById('photoSettings');
  const item = photoSettingsId ? state?.items.find(row => row.id === photoSettingsId && row.kind === 'photo') : null;
  if (!pop || !item?.placement) return;
  const { frame = '', tapeLayout = 'top', tapeCount = 1 } = item.placement;
  const noFrame = !frame;
  pop.querySelectorAll('.style-dot').forEach(btn => {
    const active = btn.dataset.frame === frame;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
  for (const name of ['tapeLayout', 'tapeCount']) {
    const row = pop.querySelector(`[data-row="${name}"]`);
    row?.classList.toggle('is-disabled', noFrame);
    row?.querySelectorAll('button').forEach(btn => { btn.disabled = noFrame; });
  }
  pop.querySelectorAll('[data-tape-layout]').forEach(btn => {
    const active = btn.dataset.tapeLayout === tapeLayout;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
  pop.querySelectorAll('[data-tape-count]').forEach(btn => {
    const active = Number(btn.dataset.tapeCount) === Number(tapeCount);
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
}
function positionPhotoSettings() {
  const pop = document.getElementById('photoSettings');
  const node = photoSettingsId ? nodes.get(photoSettingsId) : null;
  if (!pop || pop.hidden || !node?.isConnected) return;
  const r = node.getBoundingClientRect();
  const pw = pop.offsetWidth || 278;
  const ph = pop.offsetHeight || 210;
  const gap = 16;
  let left = r.right + gap;
  let top = r.top + 8;
  if (left + pw > window.innerWidth - 12) {
    if (r.left - gap - pw >= 12) left = r.left - gap - pw;
    else {
      left = Math.min(window.innerWidth - pw - 12, Math.max(12, r.left));
      top = r.bottom + gap;
    }
  }
  top = Math.min(window.innerHeight - ph - 12, Math.max(12, top));
  pop.style.left = `${Math.round(left)}px`;
  pop.style.top = `${Math.round(top)}px`;
}
function closePhotoSettings(immediate = false) {
  const pop = document.getElementById('photoSettings');
  photoSettingsId = null;
  if (!pop || pop.hidden) return;
  clearTimeout(photoPopCloseTimer);
  if (immediate || photoReducedMotion()) {
    pop.classList.remove('is-closing');
    pop.hidden = true;
    return;
  }
  pop.classList.add('is-closing');
  photoPopCloseTimer = setTimeout(() => {
    pop.hidden = true;
    pop.classList.remove('is-closing');
  }, 170);
}
function showPhotoSettings(id) {
  const item = state?.items.find(row => row.id === id && row.kind === 'photo');
  if (!item?.placement || !state.editable || isHistory()) return;
  const pop = document.getElementById('photoSettings');
  if (!pop) return;
  initPhotoSettingsPop();
  clearTimeout(photoPopCloseTimer);
  photoSettingsId = id;
  pop.classList.remove('is-closing');
  pop.hidden = false;
  syncPhotoSettings();
  requestAnimationFrame(() => {
    positionPhotoSettings();
    paintPhotoPopFrame(pop);
  });
}

function wrapRotation(value) {
  return ((value + 180) % 360 + 360) % 360 - 180;
}

/**
 * 新放到画板上的相纸，样子随手一点（用户 11-26：太规整一致，不够随意、不够好玩）：
 * 胶带五种颜色里挑一种，位置上沿 / 左上 / 右上 / 侧边挑一个，偶尔两条。纸照旧摆正，角度不随机（用户 11-26）。
 * 只在放下那一刻挑一次，之后照旧在「相纸样式」里改；放哪就在哪，不替他挪。
 */
function freshPhotoLook(random = Math.random) {
  const pick = list => list[Math.floor(random() * list.length) % list.length];
  const frame = pick(['sage-tape', 'terracotta-tape', 'yellow-tape', 'blue-tape', 'pink-tape']);
  const tapeLayout = pick(['top', 'top', 'top-left', 'top-right', 'sides']);
  const tapeCount = random() < 0.25 ? 2 : 1;
  return { frame, tapeLayout, tapeCount };
}
function renderPhoto(item, node) {
  photoSource(item, node);
  const face = node.querySelector('.photo-card-face');
  const { frame, tapeLayout, tapeCount, rot, size } = item.placement;
  const key = JSON.stringify([frame, tapeLayout, tapeCount]);
  if (gesture?.id !== item.id || gesture.kind !== 'rotate') {
    face.style.transform = `rotate(${rot}deg) scale(${size / 100})`;
    face.style.setProperty('--tape-scale', size > 100 ? String(100 / size) : '1');
  }
  if (face.dataset.style === key) {
    if (node.dataset.photoLocale !== NotePair.locale) localizePhotoNode(node);
    for (const [name, value] of [['date', item.placement.labelDate], ['caption', item.placement.labelText]]) {
      const input = face.querySelector(`.polaroid__${name}`);
      if (input) {
        input.readOnly = !state.editable || isHistory();
        if (input !== document.activeElement && input.value !== value) {
          input.value = value ?? '';
          input.scrollTop = 0;
        }
      }
    }
    return;
  }
  face.dataset.style = key;
  void (photoCardModule ??= import('./photo-card.js')).then(({ makeCardContent }) => {
    const latest = state.items.find(row => row.id === item.id);
    if (!latest || !face.isConnected || face.dataset.style !== key) return;
    face.replaceChildren();
    face.classList.toggle('has-frame', !!frame);
    const src = photoSources.get(node)?.url || '';
    const image = makeCardContent(face, latest.placement, () => src,
      patch => api.patch({ id: item.id, ...patch }), () => {});
    if (!src) image.removeAttribute('src');
    image.classList.add('photo-image');
    image.alt = photoWord('cardAlt');
    for (const input of face.querySelectorAll('input, textarea')) {
      input.addEventListener('focus', () => { if (state?.editable && !isHistory()) select(item.id); });
      input.addEventListener('compositionstart', () => {
        composingPhotoInputs.add(input);
        api.composition({ id: item.id, active: true });
      });
      input.addEventListener('compositionend', () => {
        composingPhotoInputs.delete(input);
        api.composition({ id: item.id, active: false });
      });
    }
    node.dataset.photoLocale = NotePair.locale;
    renderPhoto(latest, node);
  }).catch(() => announce(() => photoWord('styleLoadFailed')));
}
// 相纸按备注自动长高。拖动缩放角只改基础高度，不把新增的行高再存一遍。
function heightProperty(item) {
  return item.kind === 'photo' ? '--photo-height' : 'height';
}
function beginGesture(event, id, kind, handle) {
  if (event.button !== 0 || state.detached.includes(id) && !floatId) return;
  const item = state.items.find(item => item.id === id);
  if (!item) return;
  if (isHistory()) {
    if (town && item.formal && kind === 'move') {
      beginHistoryDrag(event, id, handle, item.kind === 'note' && !isDrink(item));
    }
    return;
  }
  if (pendingImages.has(id)) { announce(() => photoWord('savingWait')); return; }
  if (photoSettingsId) closePhotoSettings();
  // 拖出后主进程只接收浮窗的正文，交接前先发出画板上最后一笔。
  if (isSketch(item) && !sketchEditors.get(id)?.flush()) return;
  event.preventDefault(); event.stopPropagation();
  if (town && kind === 'move' && !isTape(item) && !isDrink(item)) {
    // 上沿或相纸正面表示操作整张，不能让上一个输入框继续接走快捷键。
    const paper = nodes.get(id);
    if (!isSketch(item)) paper.tabIndex = -1;
    paper.focus({ preventScroll: true });
    sketchEditors.get(id)?.selectPaper();
  }
  select(id);
  const rect = nodes.get(id).getBoundingClientRect();
  const centerX = rect.x + rect.width / 2;
  const centerY = rect.y + (item.kind === 'photo' ? item.height : rect.height) / 2;
  gesture = {
    id, kind, startX: event.screenX, startY: event.screenY, original: { ...item, ...fitOnBoard(item), y: nodes.get(id).offsetTop },
    x: event.clientX - rect.x, y: event.clientY - rect.y, centerX, centerY,
    angle: Math.atan2(event.clientY - centerY, event.clientX - centerX),
    scrollTop: viewport.scrollTop, boardHeight: board.offsetHeight,
    started: false, handle, pointerId: event.pointerId,
  };
  if (town && kind === 'move' && !isTape(item) && !isDrink(item)) {
    // 相纸的旋转、缩放和多行备注都会改变可见边缘。抓起时量一次，滚动中只平移。
    const face = item.kind === 'photo' && nodes.get(id).querySelector('.photo-card-face');
    const box = face ? face.getBoundingClientRect() : rect;
    gesture.paperEdges = { above: event.clientY - box.top, below: box.bottom - event.clientY };
  }
  handle.setPointerCapture(event.pointerId);
}
document.addEventListener('pointermove', event => {
  if (!gesture || event.pointerId !== gesture.pointerId) return;
  const dx = event.screenX - gesture.startX; const dy = event.screenY - gesture.startY;
  if (!gesture.started && Math.hypot(dx, dy) < 5) return;
  if (!gesture.started) {
    gesture.started = true;
    if (drinkPress?.id === gesture.id) drinkPress.moved = true; // 饮品一排拖开了：松手不算喝
    if (gesture.kind === 'move' && gesture.original.kind === 'note') api.dragStart({ id: gesture.id, x: gesture.x, y: gesture.y });
  }
  const node = nodes.get(gesture.id);
  if (gesture.kind === 'rotate') {
    const angle = Math.atan2(event.clientY - gesture.centerY, event.clientX - gesture.centerX);
    gesture.rotation = wrapRotation(gesture.original.placement.rot + (angle - gesture.angle) * 180 / Math.PI);
    node.querySelector('.photo-card-face').style.transform = `rotate(${gesture.rotation}deg) scale(${gesture.original.placement.size / 100})`;
  } else if (gesture.kind.startsWith('resize')) {
    const photo = gesture.original.kind === 'photo' && gesture.original.formal;
    const sketch = isSketch(gesture.original);
    // 小镇里往右拉不超过画板右沿。
    const room = town && !floatId ? boardWidth() - node.offsetLeft : Infinity;
    if (gesture.kind !== 'resize-y') node.style.width = `${Math.max(photo ? 80 : sketch ? 460 : 220, Math.min(photo ? 2000 : sketch ? 1080 : 760, room, gesture.original.width + Math.round(dx)))}px`;
    if (sketch && town && gesture.kind !== 'resize-x') {
      // 抓住右下角贴着面板边缘可连续拉长或收短，只改外框，不改板内的纸和视图。
      const direction = Math.sign(dy - (gesture.point?.dy ?? 0)) || gesture.point?.direction || 0;
      gesture.point = { x: event.clientX, y: event.clientY, dy, direction };
      resizeSketchFrame();
      if (!scrollFrame) scrollFrame = requestAnimationFrame(scrollWhileDragging);
    } else if (gesture.kind !== 'resize-x') {
      const height = Math.max(photo ? 80 : 180, Math.min(photo ? 2000 : 940, gesture.original.height + dy));
      node.style.setProperty(heightProperty(gesture.original), `${height}px`);
    }
  } else if (!floatId && !state.detached.includes(gesture.id)) {
    const direction = gesture.paperEdges ? paperMoveDirection(gesture, dx, dy) : 0;
    gesture.point = { x: event.clientX, y: event.clientY, dx, dy, direction };
    updateDraggedItem();
    if (town && !scrollFrame) scrollFrame = requestAnimationFrame(scrollWhileDragging);
  }
});
// 拖着相纸时跳过相纸自身，只看落点最上面一张纸，不能穿过便利贴放到背后。
function photoTarget(id, x, y) {
  for (const el of document.elementsFromPoint(x, y)) {
    const paper = el.closest('.note');
    if (!paper || paper.dataset.id === id) continue;
    const editor = sketchEditors.get(paper.dataset.id);
    return editor?.canPutImages() ? paper : null;
  }
  return null;
}

function updateDraggedItem() {
  const current = gesture;
  const node = current && nodes.get(current.id);
  if (!node || state.detached.includes(current.id)) return;
  const { dx, dy } = current.point;
  clipBoard.highlight(current.point.y);
  if (current.original.kind === 'photo') {
    const target = photoTarget(current.id, current.point.x, current.point.y);
    if (target !== current.targetPaper) {
      current.targetPaper?.classList.remove('is-catching-image');
      current.targetPaper = target;
      target?.classList.add('is-catching-image');
    }
  }
  // 相片和胶带只属于画板：左右都不许出界，免得被窗口边缘遮住。便利贴还要能拖出窗口放到桌面，不限右边。
  const boardOnly = current.original.kind === 'photo' || isTape(current.original);
  const maxLeft = boardOnly ? Math.max(0, board.clientWidth - node.offsetWidth) : Infinity;
  node.style.left = `${Math.min(maxLeft, Math.max(0, current.original.x + dx))}px`;
  node.style.top = `${Math.max(8, Math.min(20_000, current.original.y + dy + viewport.scrollTop - current.scrollTop))}px`;
}
function resizeSketchFrame() {
  const height = gesture.original.height + Math.round(gesture.point.dy + viewport.scrollTop - gesture.scrollTop);
  gesture.frameHeight = Math.max(280, Math.min(DoodleTemplates.canvasMaxHeight, height));
  nodes.get(gesture.id).style.height = gesture.frameHeight + 'px';
}
// 整纸移动看前进方向那条纸边。拉角仍看抓点，越界后交给原有的桌面拖放处理。
function dragScrollSpeed(x, y, rect, current) {
  if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return 0;
  let band = Math.min(120, rect.height / 4);
  const up = y - rect.top, down = rect.bottom - y;
  let direction = up < down ? -1 : 1;
  let distance = Math.min(up, down);
  if (current.paperEdges) {
    direction = current.point.direction;
    if (!direction) return 0;
    const { above, below } = current.paperEdges;
    let reach = direction > 0 ? below : above;
    const spare = rect.height - above - below;
    if (spare >= band) {
      // 小窗里只要纸还放得下，仍看真实纸边。两端平分剩余空间，避免回拉时撞上另一端。
      band = Math.min(band, spare / 2);
    } else {
      // 接近一屏或更长的纸给抓点留出中间的微调区，不让屏外纸底直接触发满速。
      reach = Math.min(reach, Math.max(0, rect.height / 2 - band - 12));
    }
    distance = (direction > 0 ? down : up) - reach;
  }
  if (distance >= band) return 0;
  const pressure = 1 - Math.max(0, distance) / band;
  return direction * rect.height * pressure * (1 + pressure);
}
// 累积短距离位移，避免慢拖时每个事件都只有一个像素。反向先刹住，停在边缘则保持滚动。
function paperMoveDirection(current, dx, dy) {
  const last = current.point;
  const horizontal = dx - (current.axisX ?? 0);
  const vertical = dy - (current.axisY ?? 0);
  if (Math.max(Math.abs(horizontal), Math.abs(vertical)) < 4) {
    if (last && (dy - last.dy) * last.direction < 0) return 0;
    return last?.direction || 0;
  }
  current.axisX = dx;
  current.axisY = dy;
  return Math.abs(vertical) >= Math.abs(horizontal) ? Math.sign(vertical) : 0;
}
function scrollWhileDragging(now) {
  scrollFrame = 0;
  if (!gesture?.point || state.detached.includes(gesture.id)) return;
  const { x, y } = gesture.point;
  const speed = dragScrollSpeed(x, y, viewport.getBoundingClientRect(), gesture);
  const direction = Math.sign(speed);
  const previous = gesture.scrollTick;
  gesture.scrollTick = null;
  if (!speed || (gesture.frameHeight && direction !== gesture.point.direction)) return;
  const before = viewport.scrollTop;
  if (speed < 0 && before === 0) return;
  // 时间积分消除刷新率差异。保留未滚出的亚像素，低速时不强推每帧 1px，卡顿后也不追赶整段时间。
  const tick = previous?.direction === direction ? previous : { direction, time: now, remainder: 0 };
  const delta = speed * Math.min(50, now - tick.time) / 1000 + tick.remainder;
  gesture.scrollTick = { direction, time: now, remainder: delta };
  if (Math.abs(delta) < 1) {
    scrollFrame = requestAnimationFrame(scrollWhileDragging);
    return;
  }
  let step = delta;
  if (gesture.frameHeight) {
    step = Math.max(280 - gesture.frameHeight, Math.min(delta, DoodleTemplates.canvasMaxHeight - gesture.frameHeight));
  } else if (step > 0) {
    const top = gesture.original.y + gesture.point.dy + before - gesture.scrollTop;
    step = Math.min(step, 20_000 - top);
  }
  if (Math.sign(step) !== direction) return;
  if (step > 0) {
    const needed = before + viewport.clientHeight + Math.max(128, step);
    // 纸的顶边最大坐标仍是 20,000，底边还要容下整张长板和页尾留白。
    const limit = gesture.frameHeight ? gesture.original.y + DoodleTemplates.canvasMaxHeight + 55 : 20_940;
    board.style.height = `${Math.max(board.offsetHeight, Math.min(limit, needed))}px`;
  }
  viewport.scrollTop += step;
  if (viewport.scrollTop === before) return;
  gesture.scrollTick.remainder = step - (viewport.scrollTop - before);
  if (step > 0) gesture.scrolledDown = true;
  if (gesture.frameHeight) resizeSketchFrame();
  else updateDraggedItem();
  scrollFrame = requestAnimationFrame(scrollWhileDragging);
}
function endGesture(event) {
  if (!gesture) return;
  if (event?.pointerId != null && event.pointerId !== gesture.pointerId) return;
  const current = gesture; gesture = null;
  clipBoard.highlight(null);
  current.targetPaper?.classList.remove('is-catching-image');
  cancelAnimationFrame(scrollFrame); scrollFrame = 0;
  if (event?.type === 'pointerup' && current.kind === 'rotate' && !current.started) {
    clipBoard.patch({ id: current.id, rot: wrapRotation(current.original.placement.rot + 15) });
  } else if (current.started && nodes.has(current.id)) {
    const node = nodes.get(current.id);
    if (current.kind === 'rotate') clipBoard.patch({ id: current.id, rot: current.rotation });
    else if (current.kind.startsWith('resize')) {
      const patch = { id: current.id };
      if (current.kind !== 'resize-y') patch.width = parseFloat(node.style.width);
      if (current.kind !== 'resize-x') patch.height = parseFloat(node.style.getPropertyValue(heightProperty(current.original)));
      clipBoard.patch(patch);
    }
    else {
      const photo = current.original.kind === 'photo';
      const dropped = event?.type === 'pointerup';
      const target = photo && dropped && photoTarget(current.id, event.clientX, event.clientY);
      const outside = photo && dropped && (event.clientX < 0 || event.clientX >= innerWidth || event.clientY < 0 || event.clientY >= innerHeight);
      if (photo && (target || outside || !dropped)) {
        node.style.left = current.original.x + 'px';
        node.style.top = current.original.y + 'px';
        if (target) {
          const editor = sketchEditors.get(target.dataset.id);
          editor.acceptPhoto({ assetId: current.id }, editor.clientToWorld(event.clientX, event.clientY));
        } else if (outside) {
          stageImages(current.id, async () => {
            const result = await api.offerPhoto({ assetId: current.id, owner: state.accountName, workDate: current.original.day });
            if (!result?.ok) announce(() => photoWord('dropOnSketch'));
          });
        }
      } else if (!floatId && !state.detached.includes(current.id) && event?.type !== 'pointercancel') {
        // 在小镇里松手：右沿收回画板里，和左边停在 0 一样；拖出窗口的贴已经变成桌面贴，不走这里。
        const w = isSketch(current.original) ? current.original.width : node.offsetWidth;
        const x = Math.max(0, Math.min(parseFloat(node.style.left), boardWidth() - w));
        node.style.left = `${x}px`;
        clipBoard.patch({ id: current.id, x, y: parseFloat(node.style.top) }, event?.clientY);
      }
      if (current.original.kind === 'note') api.dragEnd(event?.type === 'pointerup');
      // 桌面贴窗口里拖动只是挪窗口，不动贴里的东西；加高、滚动画板只属于小镇窗口。
      // 原来这里在桌面贴里也加高画板，纸跟着变长、下半截跑出窗口，缩放角和折起的那一条都看不见了。
      if (!floatId) {
        board.style.height = `${Math.max(current.boardHeight, node.offsetTop + node.offsetHeight + 55)}px`;
        if (town && current.scrolledDown && event?.type === 'pointerup' && current.original.kind === 'note'
            && !state.detached.includes(current.id) && node.offsetHeight <= viewport.clientHeight
            && dragScrollSpeed(event.clientX, event.clientY, viewport.getBoundingClientRect(), current) > 0) {
          const bottom = node.offsetTop + Math.min(node.offsetHeight + 16, viewport.clientHeight);
          viewport.scrollTop = Math.max(viewport.scrollTop, bottom - viewport.clientHeight);
        }
      }
    }
  }
  try { current.handle.releasePointerCapture(current.pointerId); } catch { /* 已释放 */ }
}
document.addEventListener('pointerup', endGesture);
document.addEventListener('pointercancel', endGesture);
document.addEventListener('lostpointercapture', endGesture);

/* ---- 空的一天：白熊旁边随机几个涂鸦（笑脸 / 太阳 / 花朵 / 小鸟），加一行很淡的铅笔字。
   放上任何东西（喝水一排喝过一杯也算）就收起涂鸦和字，底层的白熊保留。
   涂鸦是 GPT 画的手账涂鸦（《柒豆熊IP-设计记录》第 14 节），放在 assets/looseleaf/doodle/（窗口、知识库、来信、登录页都从这一处拿）；哪张还没有就不画那张。
   同一天里组合不变（按日期取随机数），换一天换一组。 */
const BLANK_DOODLES = {
  smile: ['smile-1', 'smile-2', 'smile-3', 'smile-4'],
  sky: ['sun-1', 'sun-2', 'cloud'],
  ground: ['daisy', 'tulip', 'flowers', 'bird-1', 'bird-2'],
};
const BLANK_LINES = ['blank1', 'blank2', 'blank3'];
const blankDay = document.getElementById('blankDay');
let blankShown = '';
function dayRandom(date) {
  let h = 2166136261;
  for (const ch of date) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return () => { h = Math.imul(h ^ (h >>> 15), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); h ^= h >>> 16; return (h >>> 0) / 4294967296; };
}
function doodleImg(name, cls) {
  const img = document.createElement('img');
  img.className = cls; img.alt = ''; img.draggable = false;
  img.onerror = () => img.remove();
  img.src = `../assets/looseleaf/doodle/${name}.png`;
  return img;
}
function syncBlankDay(next, visible) {
  if (!blankDay) return;
  const empty = !!town && !floatId && !isHistory() && !next.needsLogin
    && !next.stickers?.length && visible.every(item => isDrink(item) && !String(item.body ?? '').trim());
  blankDay.hidden = !empty;
  if (!empty || blankShown === next.viewDate) return;
  blankShown = next.viewDate;
  const rand = dayRandom(next.viewDate);
  const pick = list => list[Math.floor(rand() * list.length)];
  const doodles = blankDay.querySelector('.blank-doodles');
  doodles.replaceChildren(
    doodleImg(pick(BLANK_DOODLES.smile), 'doodle is-smile'),
    doodleImg(pick(BLANK_DOODLES.sky), 'doodle is-sky'),
    doodleImg(pick(BLANK_DOODLES.ground), 'doodle is-ground'),
  );
  const line = blankDay.querySelector('.blank-line');
  line.dataset.msg = 'board.' + pick(BLANK_LINES);
  line.textContent = NotePair.t(line.dataset.msg);
}

function localizeBoardBar(next) {
  const date = document.getElementById('townDate');
  date.dateTime = next.viewDate;
  const day = new Date(next.viewDate + 'T00:00:00Z');
  date.setAttribute('aria-label', dayFormat(day, { month: 'long', day: 'numeric', weekday: 'long' }));
  date.querySelector('.day-num').textContent = String(day.getUTCDate());
  date.querySelector('.day-month').textContent = dayFormat(day, { month: 'short' });
  const week = date.querySelector('.day-week');
  week.textContent = dayFormat(day, { weekday: NotePair.locale === 'en' ? 'short' : 'long' });
  week.dataset.day = String(day.getUTCDay());
  const login = document.getElementById('exit');
  login.hidden = !next.needsLogin && !next.accountName;
  const signedIn = next.accountName && !next.needsLogin;
  login.classList.toggle('personal-ai', !!next.solo);
  const loginLabel = boardWord(next.solo ? (next.aiReady ? 'personal' : 'configure') : signedIn ? 'logout' : 'login');
  login.querySelector('.bar-text').textContent = loginLabel;
  login.setAttribute('aria-label', loginLabel);
  login.title = next.solo ? boardWord(next.aiReady ? 'model' : 'modelHint') :
    signedIn ? boardWord('account', { name: next.accountName }) : boardWord('signIn');
  const review = document.getElementById('openDailyReview');
  review.hidden = true;
  review.textContent = boardWord(isHistory() ? 'review' : 'soFar');
  syncBackToToday(next);
}

// 只根据可见外框计算滚动范围，缩小时不留下原先的长空白。
function fitBoardHeight(next = state) {
  if (!next || floatId) return;
  const height = Math.max(viewport.clientHeight, gesture?.point ? board.offsetHeight : 0, clipBoard.height(),
    ...(next.stickers || []).map(s => s.y + s.h + 55), ...next.items.filter(item => item.day === next.viewDate).map(item => {
      const h = item.kind === 'photo' || isSketch(item) ? nodes.get(item.id)?.offsetHeight ?? item.height : item.height;
      return (nodes.get(item.id)?.offsetTop ?? item.y) + h + 55;
    }));
  board.style.height = height + 'px';
  PaperScroll.update(viewport);
}

function render(next) {
  if (!next) return;
  paperClipboard?.sync(next);
  syncSketchExport(next);
  if (originalId && (next.templateScope !== state?.templateScope || next.viewDate !== state?.viewDate ||
      !next.items.some(row => row.kind === 'photo' && row.id === originalId))) {
    closeOriginal(true);
  }
  const previousDay = state?.today;
  const previousDate = state?.viewDate;
  if (previousDate && previousDate !== next.viewDate) commitAllTorn();
  state = next;
  if (previousDate && previousDate !== next.viewDate) {
    selected = null;
    viewport.scrollTo(0, 0);
    turnBoard(next.viewDate > previousDate ? 1 : -1);
  }
  if (previousDay && next.today !== previousDay) tell('newDay');
  if (!floatId && next.viewDate !== carriedDay) {
    carriedDay = next.viewDate;
    carriedKeys.clear();
    if (next.viewDate === next.today) carriedCount = 0;
  }
  paintSent(next.kbSent);
  if (typeof townStickers !== 'undefined') townStickers.sync(next);
  const shelfKb = document.getElementById('shelfKb');
  if (shelfKb) shelfKb.hidden = !next.accountEditable || !kbVisible(next);
  const shelfPhotos = document.getElementById('shelfPhotos');
  if (shelfPhotos) shelfPhotos.hidden = !next.accountEditable;
  document.body.classList.toggle('is-history', isHistory());
  const daily = next.items.filter(item => floatId ? item.id === floatId : item.day === next.viewDate);
  const visible = daily.filter(item => !isClip(item));
  const carriedTops = clipBoard.wrap(daily.filter(isClip), visible, next.stickers || []);
  if (floatId) document.title = isSketch(visible[0]) ? noticeWord('sketchWindow') : boardWord('note');
  const live = new Set(visible.map(item => item.id));
  for (const [id, node] of nodes) {
    if (live.has(id)) continue;
    commitTorn(id, false);
    formalEditors.get(id)?.instance.dispose();
    formalEditors.delete(id);
    sketchEditors.get(id)?.dispose();
    sketchEditors.delete(id);
    node.remove();
    nodes.delete(id);
  }
  for (const item of visible) {
    let node = nodes.get(item.id);
    if (!node) {
      node = createNode(item); nodes.set(item.id, node); board.append(node);
      if (!isTape(item) && !isDrink(item)) bringPaperForward(node);
      if (item.kind === 'photo' && freshPhotos.has(item.id)) {
        const fresh = node, options = freshPhotos.get(item.id);
        freshPhotos.delete(item.id);
        requestAnimationFrame(() => { if (fresh.isConnected) playFresh(fresh, options); });
      }
    }
    node.style.setProperty('--paper', paperTint(item.color));
    node.classList.toggle('is-tape', isTape(item));
    node.classList.toggle('is-sketch', isSketch(item));
    node.dataset.paper = item.color;
    const detached = next.detached.includes(item.id) && !floatId;
    node.classList.toggle('is-detached', detached);
    node.classList.toggle('is-selected', item.id === selected && !detached);
    // 历史拖动期间也可能收到原图加载或同步回执，松手前别把纸拉回旧坐标。
    if ((gesture?.id !== item.id && !node.classList.contains('is-dragging')) || detached) {
      const fit = fitOnBoard(item);
      node.style.left = `${fit.x}px`; node.style.top = `${carriedTops.get(item.id) ?? item.y}px`; node.style.width = `${fit.width}px`;
      node.style.setProperty(heightProperty(item), `${item.height}px`);
    }
    if (isDrink(item)) { renderDrink(item, node); continue; }
    if (isSketch(item)) {
      syncSketchEntry(item, node);
      syncNoteStickers(node, item);
      if (isHistory()) markCarried(node, item.id);
      continue;
    }
    if (item.kind === 'note') {
      syncNoteStickers(node, item);
      syncFormalEntry(item);
      if (isHistory()) markCarried(node, item.id);
    }
    else { renderPhoto(item, node); continue; }
    for (const dot of node.querySelectorAll('.swatch')) dot.setAttribute('aria-pressed', String(dot.dataset.color === item.color));
  }
  if (!floatId) {
    // 画板不往右撑：东西都收在画板宽里（fitOnBoard），右边留白才空得出来。
    board.style.width = boardWidth() + 'px';
    clipBoard.sync(next, visible, carriedTops);
    fitBoardHeight(next);
    // 可以连续从历史页挑多张。等用户自己回今天后才定位最后一张，不激活编辑器也不改变板内滚动。
    if (carriedTarget && (carriedTarget.day !== next.today || carriedTarget.scope !== next.templateScope)) carriedTarget = null;
    if (carriedTarget && next.viewDate === next.today) {
      const target = nodes.get(carriedTarget.id);
      if (target && !next.detached.includes(carriedTarget.id)) viewport.scrollTop = Math.max(0, target.offsetTop - 38);
      carriedTarget = null;
    }
    localizeBoardBar(next);
    void loadDayMeta(next.viewDate);
    syncKit(next);
    syncDrawer(next);
    if (typeof syncLetters === 'function') syncLetters(next);
    const dialog = document.getElementById('dailyReview');
    if (state.viewDate !== dialog.dataset.date || !isHistory() || !kbVisible(next)) {
      if (dialog.open) dialog.close();
      dialog.dataset.date = state.viewDate;
    }
  }
  syncBlankDay(next, daily);
  if (photoSettingsId) {
    const alive = next.editable && !isHistory() && next.items.some(row => row.kind === 'photo' && row.id === photoSettingsId);
    if (alive) { syncPhotoSettings(); requestAnimationFrame(positionPhotoSettings); }
    else closePhotoSettings(true);
  }
  sketchAssist.sync();
  // 桌面上的喝水一排：平时半透明，鼠标在纸上才清楚（和折起的便利贴一样）。
  if (floatId) {
    document.body.classList.toggle('drink-float', isDrink(visible[0]));
    document.body.classList.toggle('sketch-float', isSketch(visible[0]));
  }
  showStatus();
}

document.getElementById('hide').onclick = () => api.hide();
document.getElementById('exit').onclick = () => api.exit();
/* ---- 顶栏的新版包裹：和小熊脚边那个同一个，点哪个都一样 ---- */
const updateParcel = document.getElementById('updateParcel');
if (updateParcel && !floatId && api.onUpdate) {
  NotePair.bindParcel(updateParcel, api);
}
