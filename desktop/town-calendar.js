// 月历本：从文具里抽出来，翻页看月份，点一天翻到那天。
/* ---- 月历本：从文具里抽出来，摊在小镇窗口里；翻页看月份，点一天翻到那天 ---- */
const book = document.getElementById('monthBook');
const bookVeil = document.getElementById('bookVeil');
const bookPage = document.getElementById('bookPage');
const bookGrid = document.getElementById('bookGrid');
const noMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
let bookMonth = '';
let bookBusy = false;
const bookCache = new Map(); // 月份 -> 概览；每次打开重新取
const monthKey = (year, month) => `${year}-${String(month).padStart(2, '0')}`;
const shiftMonth = (key, step) => {
  const d = new Date(Date.UTC(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1 + step, 1));
  return monthKey(d.getUTCFullYear(), d.getUTCMonth() + 1);
};
/** 换日期时画板像翻过一页：往后翻从右边进来，往前翻从左边进来；日期数字跟着翻一下。 */
function turnBoard(direction) {
  if (noMotion) return;
  board.animate([
    { opacity: 0, transform: `translateX(${direction * 34}px) rotate(${direction * 0.7}deg)` },
    { opacity: 1, transform: 'none' },
  ], { duration: 340, easing: 'cubic-bezier(.2, .8, .3, 1)' });
  document.querySelector('#townDate .day-num')?.animate([
    { transform: 'rotateX(-90deg)', opacity: 0 }, { transform: 'rotateX(0)', opacity: 1 },
  ], { duration: 300, easing: 'cubic-bezier(.3, 1.4, .6, 1)' });
}
/** 几月是哪个季节：3–5 春，6–8 夏，9–11 秋，12–2 冬。 */
const seasonOf = mm => (mm >= 3 && mm <= 5 ? 'spring' : mm >= 6 && mm <= 8 ? 'summer' : mm >= 9 && mm <= 11 ? 'autumn' : 'winter');
/** 那天用得最多的贴色；一样多取先出现的。 */
function mostColor(colors) {
  const counts = new Map();
  for (const color of colors || []) if (typeof color === 'string' && color) counts.set(color, (counts.get(color) || 0) + 1);
  let best = '', most = 0;
  for (const [color, n] of counts) if (n > most) { best = color; most = n; }
  return paperTint(best);
}
function fillBook(month) {
  bookMonth = month;
  const year = Number(month.slice(0, 4)), mm = Number(month.slice(5, 7));
  document.getElementById('bookMonth').textContent = NotePair.locale === 'en' ? dayFormat(new Date(month + '-01T00:00:00Z'), { month: 'short' }) : String(mm);
  document.querySelector('.book-title small').hidden = NotePair.locale === 'en';
  document.querySelectorAll('.book-week i').forEach((el, i) => {
    el.textContent = dayFormat(new Date(Date.UTC(2024, 0, 1 + i)), { weekday: 'narrow' });
  });
  document.getElementById('bookYear').textContent = String(year);
  // 封面跟着翻到的季节换色（用户 11-30），和右边的月份标签同一套：春绿、夏黄、秋橙、冬蓝。
  book.dataset.season = seasonOf(mm);
  const today = state?.today || '';
  document.getElementById('bookNext').disabled = month >= today.slice(0, 7);
  const data = new Map((bookCache.get(month)?.days || []).map(day => [day.date, day]));
  const lead = (new Date(Date.UTC(year, mm - 1, 1)).getUTCDay() + 6) % 7; // 周一开头
  const count = new Date(Date.UTC(year, mm, 0)).getUTCDate();
  bookGrid.textContent = '';
  for (let i = 0; i < lead; i++) bookGrid.append(document.createElement('span'));
  for (let dayNumber = 1; dayNumber <= count; dayNumber++) {
    const date = `${month}-${String(dayNumber).padStart(2, '0')}`;
    const info = data.get(date);
    const cell = document.createElement('button');
    cell.type = 'button'; cell.className = 'book-day'; cell.dataset.date = date;
    const has = !!info && (info.notes > 0 || info.photos > 0);
    cell.disabled = date > today || (!has && date !== today);
    if (date === today) cell.classList.add('is-today');
    if (date === state?.viewDate) cell.classList.add('is-viewing');
    if (date > today) cell.classList.add('is-future');
    const number = document.createElement('b'); number.textContent = String(dayNumber); cell.append(number);
    const label = [dayLabel(new Date(date + 'T00:00:00Z'))];
    if (info && (info.weather || info.mood)) {
      const stamps = document.createElement('span'); stamps.className = 'book-stamps';
      for (const kind of ['weather', 'mood']) {
        const chosen = STAMPS[kind][info[kind]];
        if (!chosen) continue;
        const mark = document.createElement('i'); mark.innerHTML = stampSvg(chosen[1]); stamps.append(mark);
        label.push(NotePair.t('stamp.' + info[kind]));
      }
      cell.append(stamps);
    }
    if (has) {
      // 写过的那天，格子里淡淡一层蜡笔涂色，颜色取那天用得最多的贴色（用户 11-30）：一翻开就看得出哪几天写了。
      const wash = mostColor(info.colors);
      if (wash) { cell.classList.add('has-wash'); cell.style.setProperty('--wash', wash); }
      const dots = document.createElement('span'); dots.className = 'book-dots';
      for (const color of info.colors) { const dot = document.createElement('i'); dot.style.background = paperTint(color); dots.append(dot); }
      if (info.photos) { const photo = document.createElement('i'); photo.className = 'is-photo'; dots.append(photo); }
      cell.append(dots);
      label.push(boardWord('counts', info));
    }
    cell.setAttribute('aria-label', label.join(NotePair.locale === 'en' ? ', ' : '，'));
    cell.onclick = () => goDay(date, cell, info);
    bookGrid.append(cell);
  }
  // 每个月都补满六行，翻页时本子的高度不变。
  for (let i = lead + count; i < 42; i++) bookGrid.append(document.createElement('span'));
  const tabs = document.getElementById('bookTabs');
  tabs.textContent = '';
  for (let m = 1; m <= 12; m++) {
    const key = monthKey(year, m);
    const tab = document.createElement('button');
    tab.type = 'button'; tab.textContent = String(m); const monthName = dayFormat(new Date(Date.UTC(year, m - 1)), { month: 'long' });
    tab.setAttribute('aria-label', monthName);
    tab.disabled = key > today.slice(0, 7);
    if (m === mm) tab.setAttribute('aria-current', 'true');
    if (key === today.slice(0, 7)) { tab.classList.add('is-now'); tab.setAttribute('aria-label', boardWord('monthNow', { month: monthName })); }
    tab.onclick = () => { if (key !== bookMonth) void showMonth(key); };
    tabs.append(tab);
  }
}
async function loadMonth(month) {
  if (bookCache.has(month)) return;
  const result = await api.month?.(month).catch(() => null);
  bookCache.set(month, result || { days: [] });
}
/**
 * 翻到另一个月：整张纸翻过去，不只是字在动。
 * 往后翻：旧的一页整张从右往左翻走，露出垫在下面的新一页。
 * 往前翻：新的一页整张从左边翻回来，盖住旧的一页。
 */
async function showMonth(month) {
  if (bookBusy || month === bookMonth) return;
  bookBusy = true;
  const forward = month > bookMonth;
  try {
    await loadMonth(month);
    if (noMotion) { fillBook(month); return; }
    // 把现在这一页拍成一张不带标识的静态纸，真正的那一页换成目标月份。
    const still = bookPage.cloneNode(true);
    still.removeAttribute('id');
    for (const element of still.querySelectorAll('[id]')) element.removeAttribute('id');
    still.classList.add('book-sheet');
    still.inert = true;
    still.style.cssText = `left:${bookPage.offsetLeft}px;top:${bookPage.offsetTop}px;width:${bookPage.offsetWidth}px;height:${bookPage.offsetHeight}px;`;
    fillBook(month);
    const timing = { duration: 520, easing: 'cubic-bezier(.45, .05, .3, 1)' };
    const lifted = 'perspective(1500px) rotateY(-97deg)';
    const flat = 'perspective(1500px) rotateY(0deg)';
    if (forward) {
      // 旧页在上面翻走。
      still.style.zIndex = '3';
      bookPage.after(still);
      await still.animate([
        { transform: flat, filter: 'brightness(1)', opacity: 1 },
        { filter: 'brightness(.78)', opacity: 1, offset: 0.82 },
        { transform: lifted, filter: 'brightness(.6)', opacity: 0 },
      ], timing).finished;
    } else {
      // 旧页垫在下面，新页从左边翻回来。
      still.style.zIndex = '1';
      bookPage.before(still);
      bookPage.style.zIndex = '3';
      await bookPage.animate([
        { transform: lifted, filter: 'brightness(.6)', opacity: 0 },
        { filter: 'brightness(.78)', opacity: 1, offset: 0.18 },
        { transform: flat, filter: 'brightness(1)', opacity: 1 },
      ], timing).finished;
      bookPage.style.zIndex = '';
    }
    still.remove();
  } catch { /* 动画被打断也没关系 */ } finally {
    for (const leftover of book.querySelectorAll('.book-sheet')) leftover.remove();
    bookBusy = false;
  }
}
async function openBook(at) {
  if (!state || !book.hidden) return;
  bookCache.clear();
  const month = state.viewDate.slice(0, 7);
  fillBook(month);
  book.hidden = false; bookVeil.hidden = false;
  const box = book.getBoundingClientRect();
  book.style.transformOrigin = `${Math.round(at.clientX - box.left)}px ${Math.round(at.clientY - box.top)}px`;
  if (!noMotion) book.animate([{ transform: 'scale(.08) rotate(-9deg)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 340, easing: 'cubic-bezier(.3, 1.3, .6, 1)' });
  await loadMonth(month);
  if (!book.hidden && bookMonth === month) fillBook(month);
}
/** 放回去：月历缩回文具里的台历。 */
async function closeBook() {
  if (book.hidden || book.dataset.closing) return;
  book.dataset.closing = '1';
  const home = document.getElementById('kitCalendar').getBoundingClientRect();
  const box = book.getBoundingClientRect();
  book.style.transformOrigin = `${Math.round(home.left + home.width / 2 - box.left)}px ${Math.round(home.top + home.height / 2 - box.top)}px`;
  if (!noMotion) await book.animate([{ transform: 'none', opacity: 1 }, { transform: 'scale(.06) rotate(8deg)', opacity: 0 }], { duration: 240, easing: 'cubic-bezier(.5, 0, .8, .4)' }).finished.catch(() => {});
  book.hidden = true; bookVeil.hidden = true;
  delete book.dataset.closing;
}
/** 点一天：那一格像一张纸被拿起来，放大铺到画板上，月历收起，画板翻到那天。 */
async function goDay(date, cell, info) {
  if (!state || bookBusy) return;
  if (clipBoard.busy() && !await clipBoard.flush()) return;
  if (date === state.viewDate) { void closeBook(); return; }
  if (!noMotion) {
    const from = cell.getBoundingClientRect();
    const to = viewport.getBoundingClientRect();
    const sheet = document.createElement('div');
    sheet.className = 'day-lift';
    sheet.style.cssText = `left:${from.left}px;top:${from.top}px;width:${from.width}px;height:${from.height}px;`;
    sheet.style.setProperty('--paper', paperTint(info?.colors?.[0] || '#fbf8f1'));
    document.body.append(sheet);
    const lift = sheet.animate([
      { transform: 'none', opacity: 1 },
      { transform: `translate(${to.left - from.left}px, ${to.top - from.top}px) scale(${to.width / from.width}, ${to.height / from.height})`, opacity: 0.0 },
    ], { duration: 380, easing: 'cubic-bezier(.4, 0, .2, 1)', fill: 'forwards' });
    lift.finished.then(() => sheet.remove(), () => sheet.remove());
  }
  void closeBook();
  api.view(date);
}
if (book) {
  document.getElementById('bookPrev').onclick = () => void showMonth(shiftMonth(bookMonth, -1));
  document.getElementById('bookNext').onclick = () => void showMonth(shiftMonth(bookMonth, 1));
  bookVeil.addEventListener('pointerdown', () => void closeBook());
  document.addEventListener('keydown', event => { if (event.key === 'Escape' && !book.hidden) void closeBook(); });
}

