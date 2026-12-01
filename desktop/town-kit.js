// 文具角和小工具抽屉。
/* ---- 文具角：从一叠便利贴、一卷胶带、一个收纳盒里把东西抽出来 ---- */
const kit = document.getElementById('kit');
const pick = list => list[Math.floor(Math.random() * list.length)];
let kitPaper = pick(COLORS);
let kitTape = pick(TAPE_COLORS);
function syncKit(next) {
  if (!kit) return;
  const signedIn = !!next.accountName && !next.needsLogin;
  kit.hidden = !town || !!floatId || !signedIn;
  const writable = !!next.editable && !isHistory();
  const kitDay = document.querySelector('#kitCalendar .kit-day');
  // 台历上的日子跟着画板正在看的那天（用户 11-30）：翻到 27 号，台历也是 27，和左上角的大日期一致。
  if (kitDay) kitDay.textContent = String(Number((next.viewDate || next.today || '').slice(8, 10)) || '');
  document.getElementById('kitPad').hidden = !writable;
  document.getElementById('kitTape').hidden = !writable;
  document.getElementById('kitPad').style.setProperty('--kit-paper', kitPaper);
  document.getElementById('kitTape').style.setProperty('--kit-tape', kitTape);
}
// 抽出的手感和从小熊手里拉纸一致：先绷紧（纸还小、被拉长，文具被扯歪），拖过一段「啵」地脱手，再展开。
let kitFeel = { popDistance: 72, tensionFollow: 0.38, tensionStretch: 0.55, lean: 7, stretch: 0.07, popMs: 520 };
function kitSource(button, { ghostClass, paper, drop }) {
  let pull = null;
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const end = (event, cancelled) => {
    if (!pull || event.pointerId !== pull.pointer) return;
    const current = pull; pull = null;
    try { button.releasePointerCapture(current.pointer); } catch { /* 已释放 */ }
    current.ghost?.remove();
    button.style.transform = '';
    // 没扯到「啵」就松手：算没拿，文具弹回去。只点了一下没拖的，俏皮地提醒要拖出来。
    if (!current.popped) { if (current.ghost) bounce(0); else nudge(); return; }
    if (cancelled) return;
    const inside = event.clientX >= 0 && event.clientY >= 0 && event.clientX < innerWidth && event.clientY < innerHeight;
    if (inside) drop({ clientX: event.clientX, clientY: event.clientY });
  };
  function nudge() {
    document.querySelector('.kit-hint')?.remove();
    const box = button.getBoundingClientRect();
    const hint = document.createElement('div');
    hint.className = 'kit-hint';
    hint.textContent = '按住我，拖出来～';
    document.body.append(hint);
    hint.style.left = `${Math.max(8, Math.min(innerWidth - hint.offsetWidth - 8, box.left + box.width / 2 - hint.offsetWidth / 2))}px`;
    // 顶部抽屉里的工具上面没地方，提示放到下面。
    hint.style.top = `${box.top > 44 ? box.top - 36 : box.bottom + 8}px`;
    setTimeout(() => hint.remove(), 1750);
    if (calm) return;
    button.animate([
      { transform: 'none' }, { transform: 'rotate(-12deg) scale(1.1)', offset: 0.2 }, { transform: 'rotate(10deg) scale(1.1)', offset: 0.45 },
      { transform: 'rotate(-6deg)', offset: 0.7 }, { transform: 'none' },
    ], { duration: 520, easing: 'ease-out' });
  }
  function bounce(side) {
    if (calm) return;
    const { lean, stretch, popMs } = kitFeel;
    button.animate([
      { transform: button.style.transform || 'none' },
      { transform: `rotate(${-lean * 1.4 * side}deg) scale(${1 - stretch * 1.6}, ${1 + stretch * 1.4})`, offset: 0.22 },
      { transform: `rotate(${lean * 0.7 * side}deg) scale(${1 + stretch}, ${1 - stretch * 0.8})`, offset: 0.48 },
      { transform: `rotate(${-lean * 0.25 * side}deg) scale(${1 - stretch * 0.4}, ${1 + stretch * 0.4})`, offset: 0.74 },
      { transform: 'none' },
    ], { duration: popMs, easing: 'ease-out' });
  }
  button.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    event.preventDefault(); event.stopPropagation();
    const box = button.getBoundingClientRect();
    pull = { pointer: event.pointerId, x: event.clientX, y: event.clientY, cx: box.left + box.width / 2, cy: box.top + box.height / 2, ghost: null, popped: false, last: event.clientX };
    button.setPointerCapture(event.pointerId);
    api.feel?.().then(next => {
      if (next?.pull && next?.bear) kitFeel = { ...next.pull, lean: next.bear.lean, stretch: next.bear.stretch, popMs: next.bear.popMs };
    }, () => {});
  });
  button.addEventListener('pointermove', event => {
    if (!pull || event.pointerId !== pull.pointer) return;
    const dx = event.clientX - pull.x, dy = event.clientY - pull.y;
    const dist = Math.hypot(dx, dy);
    if (!pull.ghost) {
      if (dist < 6) return;
      const ghost = document.createElement('div');
      ghost.className = `kit-ghost ${ghostClass}`;
      ghost.style.setProperty('--paper', paper());
      document.body.append(ghost);
      pull.ghost = ghost;
    }
    const ghost = pull.ghost;
    if (!pull.popped && dist < kitFeel.popDistance && !calm) {
      // 绷紧：纸还卡在文具上，只跟一部分，被朝光标方向拉长；文具也被扯歪。
      const t = dist / kitFeel.popDistance;
      const dir = Math.atan2(dy, dx);
      ghost.style.translate = `${pull.cx + dx * kitFeel.tensionFollow - 20}px ${pull.cy + dy * kitFeel.tensionFollow - 14}px`;
      ghost.style.transform = `rotate(${dir}rad) scale(${1 + kitFeel.tensionStretch * t}, ${1 - 0.3 * kitFeel.tensionStretch * t}) rotate(${-dir}rad)`;
      const ux = dx / (dist || 1), uy = dy / (dist || 1);
      button.style.transform = `rotate(${kitFeel.lean * 1.6 * t * ux}deg) scale(${1 + kitFeel.stretch * 1.5 * t * Math.abs(ux)}, ${1 + kitFeel.stretch * 1.5 * t * Math.abs(uy)})`;
      return;
    }
    if (!pull.popped) {
      // 啵：脱手。纸弹开长大，文具向反方向弹回晃两下。
      pull.popped = true;
      ghost.style.transform = '';
      ghost.classList.add('is-out');
      bounce(dx >= 0 ? 1 : -1);
      button.style.transform = '';
    }
    // 展开后完全跟手，倾斜随左右移动的快慢。
    const tilt = Math.max(-7, Math.min(7, (event.clientX - pull.last) * 0.9));
    pull.last = event.clientX;
    ghost.style.translate = `${event.clientX - 20}px ${event.clientY - 14}px`;
    ghost.style.rotate = `${tilt}deg`;
  });
  button.addEventListener('pointerup', event => end(event, false));
  button.addEventListener('pointercancel', event => end(event, true));
  // 键盘：回车直接拿一个，放在默认位置。
  button.addEventListener('keydown', event => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    const rect = viewport.getBoundingClientRect();
    drop({ clientX: rect.left + 80, clientY: rect.top + 70 });
  });
}
/* ---- 小工具抽屉：点拉手滑出一排，从里面把工具拖出来；点别处、按 Esc 收回 ---- */
const drawer = document.getElementById('drawer');
const toolShelf = document.getElementById('toolShelf');
function setShelf(open) {
  if (!drawer || toolShelf.hidden === !open) return;
  toolShelf.hidden = !open;
  drawer.classList.toggle('is-open', open);
  document.getElementById('drawerPull').setAttribute('aria-expanded', String(open));
  reportBoard();
}
if (drawer) {
  document.getElementById('drawerPull').onclick = () => setShelf(toolShelf.hidden);
  document.addEventListener('pointerdown', event => { if (!toolShelf.hidden && !event.target.closest?.('#drawer')) setShelf(false); }, true);
  document.addEventListener('keydown', event => { if (event.key === 'Escape') setShelf(false); });
}
/** 抽屉显不显：登录了、在小镇窗口、看的是今天。 */
function syncDrawer(next) {
  if (!drawer) return;
  const show = town && !floatId && !!next.accountName && !next.needsLogin && !!next.editable && !isHistory();
  drawer.hidden = !show;
  if (!show) setShelf(false);
  else { void checkDrinkSeen(); void checkKeysSeen(); }
  if (drinkSheet && !drinkSheet.hidden) fillDrinkSheet();
  // 抽屉露不露变了，知识库收回时飞去的地方也跟着变。
  reportBoard();
}
/** 每种饮品一天只有一排：已经有了就让那一排晃一下，不再拿新的。 */
async function addDrink(color, at) {
  const existing = state?.items.find(item => item.day === state.today && item.color === color);
  if (existing) {
    const node = nodes.get(existing.id);
    node?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (node && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      node.animate([{ rotate: '0deg' }, { rotate: '-1.5deg', offset: .3 }, { rotate: '1deg', offset: .65 }, { rotate: '0deg' }], { duration: 420, easing: 'ease-out' });
    }
    return;
  }
  await addNote({ ...boardPointAt(at), color, width: DRINKS[color].width, height: 180 });
}
const boardPointAt = ({ clientX, clientY }) => {
  const rect = board.getBoundingClientRect();
  return { x: Math.max(0, clientX - rect.left - 20), y: Math.max(0, clientY - rect.top - 14) };
};

