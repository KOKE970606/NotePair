// 饮品统计纸和键鼠统计纸。
/* ---- 饮品统计纸：抽屉第二排，有了饮品记录才出现；拖出来是一张方格纸，四种饮品放在一起比 ----
   今天、本月：每种饮品叠成一堆，喝多少叠多少（一个月的水可能叠几百瓶，不用精确看，看的是那一堆）。
   今年：每种一行，图标 + 12 根统计条 + 全年总数；有往年的记录就能往前翻。 */
const drinkSheet = document.getElementById('drinkSheet');
const drinkVeil = document.getElementById('drinkVeil');
const shelfStats = document.getElementById('shelfStats');
const DRINK_KEYS = ['water', 'coffee', 'milk', 'tea'];
const drinkByKey = key => Object.values(DRINKS).find(drink => drink.key === key);
let sheetRange = 'day';
let sheetYear = '';
const sheetCache = new Map();
let drinkSeen = false;
let drinkProbe = '';
/* 同一张方格纸也是键鼠统计纸（sheetKind = 'keys'）：只有一个数（键盘加鼠标），不分小时、不分天，堆成一堆手指。 */
let sheetKind = 'drinks';
const shelfKeys = document.getElementById('shelfKeys');
const keyCache = new Map();
let keysSeen = false;
let keysProbe = '';
let keysLocal = 0;
// 一根手指算多少下：今天一百下一根，本月一千下一根金手指（一个月按一百下算要堆几千根；换成金的，单位大了不显得少）。
const KEYS_PER_FINGER = { day: 100, month: 1000 };
const KEY_INK = '#7f9fd6';
// 一只竖着食指的小手（戴着蓝袖口），和杯子同一个画框（25×40），堆起来和杯子一样排。
// 食指在左边、拇指横在前面（像 ☝）；手指居中两边握拳会像比中指，不要那样画。
// 金手指（本月，一根一千下）：整只手是金的，食指上一道亮边，单位变大不显得少了；闪光另画在每根手指上，好各闪各的。
const fingerArt = ({ skin, nail, cuff, sheen }) => `<path d="M4.6 31.4 21.2 31 21.4 38 4.4 38.2Z" fill="${cuff}" stroke="#6f5a43" stroke-width="1.3" stroke-linejoin="round"/>`
  + `<path d="M5 30 5 6.6C5 4.4 6.4 3 8 3 9.6 3 10.9 4.4 10.9 6.6L11 16.4C11.6 15.4 13 15 14.2 15.2 15.4 15.4 16 16.2 16.1 17 16.9 16.3 18.2 16.2 19 16.8 19.7 17.3 19.9 18.1 19.9 18.8 20.8 18.6 21.6 19.6 21.5 21L21.2 27.4C21 30.6 19.6 32 18 32.4L7.2 32.6C5.8 32 5 31 5 30Z" fill="${skin}" stroke="#6f5a43" stroke-width="1.4" stroke-linejoin="round"/>`
  + `<path d="M6.4 7C6.4 5.2 9.6 5.2 9.6 7 9.6 8.4 6.4 8.4 6.4 7Z" fill="${nail}" stroke="#6f5a43" stroke-width=".9"/>`
  + '<path d="M11 16.4C11.1 18 11 19.4 10.8 20.4M16.1 17C16.2 18.4 16.1 19.6 15.9 20.4M19.9 18.8C20 20 19.9 21 19.7 21.6" fill="none" stroke="#6f5a43" stroke-width="1.1" stroke-linecap="round"/>'
  + `<path d="M5.1 23.2C8.6 21.6 13 22 14.7 23.8 15.5 24.8 14.5 26.1 12.6 25.9 10.4 25.7 7.6 26.1 5.2 27.2" fill="${skin}" stroke="#6f5a43" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/>`
  + (sheen ? `<path d="M6.9 10.4V20.6M13.4 17.2 13.3 19.2" fill="none" stroke="${sheen}" stroke-width="1.3" stroke-linecap="round"/>` : '');
/** 金手指右上角的一颗小星：平时看不见，隔一会儿闪一下。 */
const GLINT = '<path class="finger-glint" d="M17.6 3.6Q18 7.6 22 8 18 8.4 17.6 12.4 17.2 8.4 13.2 8 17.2 7.6 17.6 3.6Z" fill="#fffbe6" stroke="#d99a2b" stroke-width="1.1" stroke-linejoin="round"';
const FINGER_ART = fingerArt({ skin: '#f7dcc4', nail: '#fdf0e4', cuff: '#b9cdec' });
const GOLD_FINGER_ART = fingerArt({ skin: '#f3c94e', nail: '#fff1b8', cuff: '#d99a2b', sheen: '#fff3c4' });
const fmtKeys = n => String(Math.max(0, Math.floor(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
/** 抽屉第二排的图标：一样东西，旁边斜放一张画着三根条的小方格纸。 */
const sheetIcon = art => `<svg viewBox="0 0 44 40" aria-hidden="true"><g transform="translate(1 2) scale(.88)">${art}</g>`
  + '<g transform="rotate(5 32 26)"><path d="M21.4 14.2 41.6 13.8 42 37.4 21.6 37.8Z" fill="#fbf8f1" stroke="#6f5a43" stroke-width="1.3" stroke-linejoin="round"/>'
  + '<path d="M21.6 20h20.2M21.6 26h20.2M21.6 32h20.2M28.2 14v23.6M35 13.9v23.6" stroke="#9db9dc" stroke-width=".7"/>'
  + '<path d="M25 34.2V28.6M31.6 34.2V23M38.2 34.2V18" stroke="#df6b3c" stroke-width="2.4" stroke-linecap="round"/></g></svg>';
const roundUnit = (value, small, big) => value >= 1000 ? `${(value / 1000).toFixed(1).replace(/\.0$/, '')}${big}` : `${value}${small}`;
/** 一堆底下的两行字：几杯，和换算出来的那一样。 */
function drinkStat(drink, n) {
  if (drink.key === 'water') return [`${n} 瓶`, liters(n)];
  if (drink.key === 'coffee') return [`${n} 杯`, `约 ${roundUnit(n * COFFEE_MG, 'mg', 'g')} 咖啡因`];
  if (drink.key === 'tea') return [`${n} 杯`, `约 ${roundUnit(n * TEA_SUGAR_G, 'g', 'kg')} 糖`];
  return [`${n} 杯`, ''];
}
/** 今天每种喝了几杯：直接看画板上今天的那几排（比主机上的新）。 */
function todayDrinks() {
  const counts = { water: 0, coffee: 0, milk: 0, tea: 0 };
  for (const item of state?.items || []) {
    if (item.day === state.today && isDrink(item)) counts[drinkOf(item).key] += drinkTimes(item).length;
  }
  return counts;
}
async function loadDrinkYear(year) {
  if (sheetCache.has(year)) return sheetCache.get(year);
  const result = await api.drinks?.(year).catch(() => null);
  const data = { year, days: new Map((result?.days || []).map(day => [day.date, day])), years: (result?.years || []).map(String) };
  if (result) sheetCache.set(year, data);
  return data;
}
const anyDrink = day => DRINK_KEYS.some(key => Number(day?.[key]) > 0);
/** 统计纸这一样只在有过饮品记录后才放进抽屉。今天有就立刻出现；没有的话每天问一次主机有没有。 */
async function checkDrinkSeen() {
  if (!shelfStats || drinkSeen || !state) return;
  if (anyDrink(todayDrinks())) drinkSeen = true;
  else if (drinkProbe !== state.today) {
    drinkProbe = state.today;
    sheetCache.clear();
    const data = await loadDrinkYear(state.today.slice(0, 4));
    drinkSeen = data.years.length > 0 || [...data.days.values()].some(anyDrink);
  }
  shelfStats.hidden = !drinkSeen;
}
/* ---- 键鼠统计纸的数 ---- */
const keyDayTotal = day => (Number(day?.keys) || 0) + (Number(day?.clicks) || 0);
async function loadKeyYear(year) {
  if (keyCache.has(year)) return keyCache.get(year);
  const result = await api.keys?.(year).catch(() => null);
  const data = { year, days: new Map((result?.days || []).map(day => [day.date, keyDayTotal(day)])), years: (result?.years || []).map(String) };
  if (result) keyCache.set(year, data);
  return data;
}
/** 今天这台电脑数到多少（比主机上的新，和小熊脚下的牌子同一个数）；几台电脑时主机上的可能更多，取大的。 */
async function loadKeysLocal() {
  const status = await api.keysStatus?.().catch(() => null);
  keysLocal = Number(status?.total) || 0;
  return keysLocal;
}
const todayKeys = () => Math.max(keysLocal, keyCache.get(state.today.slice(0, 4))?.days.get(state.today) || 0);
/** 今天或这个月一共按了几下；不分小时、不分天，只有一个数。 */
function rangeKeys(range) {
  let sum = todayKeys();
  if (range === 'day') return sum;
  const month = state.today.slice(0, 7);
  for (const [date, n] of keyCache.get(state.today.slice(0, 4))?.days || []) if (date.startsWith(month) && date !== state.today) sum += n;
  return sum;
}
/** 键鼠统计纸这一样：今天按过（小熊脚下有数）或主机上有过记录才放进抽屉。 */
async function checkKeysSeen() {
  if (!shelfKeys || keysSeen || !state) return;
  if (await loadKeysLocal() > 0) keysSeen = true;
  else if (keysProbe !== state.today) {
    keysProbe = state.today;
    keyCache.clear();
    const data = await loadKeyYear(state.today.slice(0, 4));
    keysSeen = data.years.length > 0;
  }
  shelfKeys.hidden = !keysSeen;
}
/**
 * 一堆手指：一根手指算一百下（本月是金手指，一根一千下），不满也算一根。只有一堆，所以堆成一座小山：
 * 每往上一层两边各少一根、居中，两边自然斜下去；每根歪得不一样、有的朝左有的朝右，像随手倒出来的。
 * 歪多少按位置算，每次打开都是同一个样子。底下只写一个数，没有字。
 */
function fingerHeapHtml(total, per, empty, symbol = 'keyFinger') {
  if (!(total > 0)) return `<p class="sheet-empty">${empty}</p>`;
  const n = Math.min(2000, Math.ceil(total / per));
  const STEP = 0.78;
  const layersFor = cols => { let left = n, layers = 0; while (left > 0) { left -= Math.max(1, cols - 2 * layers); layers++; } return layers; };
  // 底下至少要宽到能堆成一个尖顶，不然几根手指会叠成一根柱子。
  let minCols = 1;
  for (let sum = 1; sum < n; ) { minCols++; sum = 0; for (let k = minCols; k > 0; k -= 2) sum += k; }
  let best = { cols: minCols, h: 0 };
  for (let cols = minCols; cols <= Math.max(120, minCols); cols++) {
    const layers = layersFor(cols);
    // 纸放大后（用户 11-30）一堆能占的地方：高约 330、宽约 660；一根手指最大 52 高。
    const h = Math.min(52, 330 / ((layers - 1) * STEP + 1), 660 / ((Math.min(cols, n) + 0.3) * 0.62));
    if (h > best.h + 0.01) best = { cols, h };
  }
  const { cols, h } = best;
  const w = h * 0.62;
  const used = Math.min(cols, n);
  const fingers = [];
  let i = 0;
  for (let layer = 0; i < n; layer++) {
    const inLayer = Math.min(Math.max(1, cols - 2 * layer), n - i);
    const start = (used - inLayer) * w / 2;
    for (let col = 0; col < inLayer; col++, i++) {
      const wobble = ((i * 29) % 5 - 2) * 0.12 * w;
      const lift = ((i * 13) % 3) * 0.04 * h;
      const tilt = (i * 47) % 29 - 14;
      const flip = (i * 7) % 3 === 1 ? 'scale:-1 1;' : '';
      const delay = Math.round(i * Math.min(40, 700 / n));
      // 金手指闪一闪：落定以后各隔一阵闪一下，错开着来，一堆里总有几根在闪。多了只让三根里的一根闪，不至于满纸乱闪。
      const glint = symbol === 'keyFingerGold' && (n <= 12 || i % 3 === 0)
        ? `${GLINT} style="--g:${delay + 500 + ((i * 37) % 23) * 140}ms;--p:${2600 + ((i * 53) % 7) * 350}ms"/>` : '';
      fingers.push(`<svg viewBox="0 0 25 40" aria-hidden="true" style="left:${(start + col * w + wobble).toFixed(1)}px;bottom:${(layer * h * STEP + lift).toFixed(1)}px;width:${w.toFixed(1)}px;height:${h.toFixed(1)}px;rotate:${tilt}deg;${flip}--d:${delay}ms"><use href="#${symbol}"/>${glint}</svg>`);
    }
  }
  const layers = layersFor(cols);
  return `<div class="sheet-heaps"><figure class="sheet-heap sheet-heap--keys" style="--ink:${KEY_INK}"><div class="heap-pile" style="width:${((used + 0.3) * w).toFixed(1)}px;height:${(((layers - 1) * STEP + 1) * h).toFixed(1)}px">${fingers.join('')}</div>`
    + `<figcaption><b class="key-total">${fmtKeys(total)}</b></figcaption></figure></div>`;
}
/** 今年：和饮品一样，一行 12 根统计条 + 全年总数；只有一种，条高一些。点一根条看那个月按了几下。 */
function keyYearHtml(data, year) {
  const months = Array.from({ length: 12 }, () => 0);
  for (const [date, n] of data.days) if (date.startsWith(year) && date !== state.today) months[Number(date.slice(5, 7)) - 1] += n;
  const thisYear = year === state.today.slice(0, 4);
  if (thisYear) months[Number(state.today.slice(5, 7)) - 1] += todayKeys();
  if (!months.some(Boolean)) return `<p class="sheet-empty">${year}年还没有记录</p>`;
  const now = thisYear ? Number(state.today.slice(5, 7)) : 13;
  const most = Math.max(1, ...months);
  const sum = months.reduce((a, b) => a + b, 0);
  const bars = months.map((n, i) => (n
    ? `<button type="button" class="year-bar${i + 1 === now ? ' is-now' : ''}" style="--h:${Math.max(0.03, n / most).toFixed(3)};--d:${i * 30}ms" data-count="${fmtKeys(n)}" aria-label="${i + 1}月 ${fmtKeys(n)}"></button>`
    : '<span class="year-bar is-zero" aria-hidden="true"></span>')).join('');
  const labels = Array.from({ length: 12 }, (_, i) => `<span class="${i + 1 === now ? 'is-now' : ''}">${i + 1}</span>`).join('');
  return `<div class="sheet-year sheet-year--keys"><div class="year-row" style="--ink:${KEY_INK}"><svg viewBox="0 0 25 40" aria-label="键盘和鼠标"><use href="#keyFinger"/></svg><div class="year-bars">${bars}</div><b><small>全年</small>${fmtKeys(sum)}</b></div>`
    + `<div class="year-row year-months" aria-hidden="true"><i></i><div class="year-bars">${labels}</div><b></b></div></div>`;
}
/** 统计纸现在是哪一种：年份数据从哪里来、怎么取。 */
const yearCache = () => (sheetKind === 'keys' ? keyCache : sheetCache);
const loadSheetYear = year => (sheetKind === 'keys' ? loadKeyYear(year) : loadDrinkYear(year));

/** 今天或这个月每种喝了几杯；今天那一天用画板上的。 */
function rangeDrinks(range) {
  const counts = todayDrinks();
  if (range === 'day') return counts;
  const month = state.today.slice(0, 7);
  for (const [date, day] of sheetCache.get(state.today.slice(0, 4))?.days || []) {
    if (!date.startsWith(month) || date === state.today) continue;
    for (const key of DRINK_KEYS) counts[key] += Number(day[key]) || 0;
  }
  return counts;
}
/**
 * 叠成一堆：四堆用同一个杯子大小，比得公平；最高的那堆放不下时一起缩小。
 * 每层错开半个、每个微微歪一点，像真的堆起来；歪多少按位置算，每次打开都是同一个样子。
 */
function heapsHtml(counts, empty) {
  const shown = DRINK_KEYS.filter(key => counts[key] > 0);
  if (!shown.length) return `<p class="sheet-empty">${empty}</p>`;
  const most = Math.max(...shown.map(key => counts[key]));
  let best = { cols: 1, h: 0 };
  for (let cols = 1; cols <= 30; cols++) {
    const layers = Math.ceil(most / cols);
    // 纸放大后（用户 11-30）：每堆高约 330、宽约 140；一个杯子最大 52 高。
    const h = Math.min(52, 330 / (layers * 0.9 + 0.1), 140 / ((cols + 0.5) * 0.62));
    if (h > best.h + 0.01) best = { cols, h };
  }
  const { cols, h } = best;
  const w = h * 0.62;
  return `<div class="sheet-heaps">${shown.map(key => {
    const drink = drinkByKey(key);
    const n = counts[key];
    const art = cupArt(key);
    const used = Math.min(cols, n);
    const layers = Math.ceil(n / cols);
    const cups = [];
    for (let i = 0; i < n; i++) {
      const layer = Math.floor(i / cols);
      const col = i % cols;
      const shift = layer % 2 ? w / 2 : 0;
      const wobble = ((i * 29) % 5 - 2) * 0.1 * w;
      const tilt = (i * 47) % 13 - 6;
      // 从下往上一个个掉下来：杯子多就掉得快，一堆总共不超过 0.6 秒。
      const delay = Math.round(i * Math.min(40, 600 / n));
      cups.push(`<svg viewBox="0 0 25 40" aria-hidden="true" style="left:${(col * w + shift + wobble).toFixed(1)}px;bottom:${(layer * h * 0.9).toFixed(1)}px;width:${w.toFixed(1)}px;height:${h.toFixed(1)}px;rotate:${tilt}deg;--d:${delay}ms">${art}</svg>`);
    }
    const [count, extra] = drinkStat(drink, n);
    return `<figure class="sheet-heap" style="--ink:${drink.ink}"><div class="heap-pile" style="width:${((used + 0.5) * w).toFixed(1)}px;height:${((layers * 0.9 + 0.1) * h).toFixed(1)}px">${cups.join('')}</div>`
      + `<figcaption aria-label="${drink.name}"><b>${count}</b>${extra ? `<small>${extra}</small>` : ''}</figcaption></figure>`;
  }).join('')}</div>`;
}
/**
 * 今年：每种一行，图标 + 12 根统计条 + 全年总数。
 * 四种用同一个基准：这一年里最多的那一根（不论哪种、哪个月）顶满，其余都按它等比压缩；点一根条看那个月的数。
 * 点行首的饮品图标把这一种藏起来：只留一个淡图标在原位，其余的按剩下最多的那根重新拉满；再点一下回来。
 * 藏哪几种记在本机（每个账号一份），重开、翻往年都还藏着；最后一种不能藏。
 */
let hiddenDrinks = null;
function loadHiddenDrinks() {
  if (hiddenDrinks) return;
  hiddenDrinks = new Set();
  void Promise.resolve(api.hiddenDrinks?.()).then(list => {
    if (!Array.isArray(list) || !list.length) return;
    hiddenDrinks = new Set(list);
    if (!drinkSheet.hidden && sheetKind === 'drinks') fillDrinkSheet();
  }).catch(() => {});
}
function toggleDrink(key) {
  if (!hiddenDrinks) hiddenDrinks = new Set();
  if (hiddenDrinks.has(key)) hiddenDrinks.delete(key);
  else hiddenDrinks.add(key);
  void Promise.resolve(api.hiddenDrinks?.([...hiddenDrinks])).catch(() => {});
  fillDrinkSheet();
}
function yearHtml(data, year) {
  const totals = Object.fromEntries(DRINK_KEYS.map(key => [key, Array.from({ length: 12 }, () => 0)]));
  for (const [date, day] of data.days) {
    if (!date.startsWith(year) || date === state.today) continue;
    for (const key of DRINK_KEYS) totals[key][Number(date.slice(5, 7)) - 1] += Number(day[key]) || 0;
  }
  const thisYear = year === state.today.slice(0, 4);
  if (thisYear) { const today = todayDrinks(); for (const key of DRINK_KEYS) totals[key][Number(state.today.slice(5, 7)) - 1] += today[key]; }
  const shown = DRINK_KEYS.filter(key => totals[key].some(Boolean));
  if (!shown.length) return `<p class="sheet-empty">${year}年还没有记录</p>`;
  const now = thisYear ? Number(state.today.slice(5, 7)) : 13;
  // 藏起来的不算进基准；这一年只剩一种有记录时它不能藏（藏了就什么都看不到）。
  const hidden = key => hiddenDrinks?.has(key) && shown.some(other => other !== key && !hiddenDrinks.has(other));
  const open = shown.filter(key => !hidden(key));
  const most = Math.max(1, ...open.flatMap(key => totals[key]));
  const rows = shown.map((key, row) => {
    const drink = drinkByKey(key);
    if (hidden(key)) {
      // 藏起来也占原来那么高：上下几行不挪位置，只是这一行空了、图标变淡。
      return `<div class="year-row is-hidden" style="--ink:${drink.ink}"><button type="button" class="year-toggle" data-drink="${key}" aria-pressed="true" aria-label="把${drink.name}拿回来"><svg viewBox="0 0 25 40">${cupArt(key)}</svg></button><div class="year-bars" aria-hidden="true"></div><b></b></div>`;
    }
    const icon = open.length > 1
      ? `<button type="button" class="year-toggle" data-drink="${key}" aria-pressed="false" aria-label="先把${drink.name}藏起来"><svg viewBox="0 0 25 40">${cupArt(key)}</svg></button>`
      : `<svg viewBox="0 0 25 40" aria-label="${drink.name}">${cupArt(key)}</svg>`;
    const months = totals[key];
    const sum = months.reduce((a, b) => a + b, 0);
    const bars = months.map((n, i) => (n
      ? `<button type="button" class="year-bar${i + 1 === now ? ' is-now' : ''}" style="--h:${Math.max(0.04, n / most).toFixed(3)};--d:${row * 60 + i * 25}ms" data-count="${drinkStat(drink, n)[0]}" aria-label="${i + 1}月 ${drink.name} ${drinkStat(drink, n)[0]}"></button>`
      : '<span class="year-bar is-zero" aria-hidden="true"></span>')).join('');
    return `<div class="year-row" style="--ink:${drink.ink}">${icon}<div class="year-bars">${bars}</div><b><small>全年</small>${drinkStat(drink, sum)[0]}</b></div>`;
  });
  const labels = Array.from({ length: 12 }, (_, i) => `<span class="${i + 1 === now ? 'is-now' : ''}">${i + 1}</span>`).join('');
  return `<div class="sheet-year">${rows.join('')}<div class="year-row year-months" aria-hidden="true"><i></i><div class="year-bars">${labels}</div><b></b></div></div>`;
}
let sheetHtml = '';
/** 换图：内容一样就不动，免得画板一刷新，杯子又掉一遍、统计条又长一遍。 */
function setSheetChart(chart, html) {
  if (html === sheetHtml && chart.innerHTML) return;
  sheetHtml = html;
  chart.innerHTML = html;
}
function fillDrinkSheet() {
  if (!state || !drinkSheet) return;
  for (const button of drinkSheet.querySelectorAll('[data-range]')) button.setAttribute('aria-pressed', String(button.dataset.range === sheetRange));
  const chart = document.getElementById('sheetChart');
  const title = document.getElementById('sheetSum');
  const prev = document.getElementById('sheetPrev');
  const next = document.getElementById('sheetNext');
  chart.dataset.range = sheetRange;
  const [y, m, d] = state.today.split('-').map(Number);
  prev.hidden = next.hidden = sheetRange !== 'year';
  const keys = sheetKind === 'keys';
  if (sheetRange === 'day') {
    title.textContent = `${m}月${d}日`;
    setSheetChart(chart, keys ? fingerHeapHtml(rangeKeys('day'), KEYS_PER_FINGER.day, '今天还没有记录') : heapsHtml(rangeDrinks('day'), '今天还没有记录'));
    return;
  }
  if (sheetRange === 'month') {
    title.textContent = `${y}年${m}月`;
    setSheetChart(chart, keys ? fingerHeapHtml(rangeKeys('month'), KEYS_PER_FINGER.month, '这个月还没有记录', 'keyFingerGold') : heapsHtml(rangeDrinks('month'), '这个月还没有记录'));
    return;
  }
  const year = sheetYear || String(y);
  const data = yearCache().get(year) || { days: new Map(), years: [] };
  const years = (yearCache().get(String(y))?.years || []).filter(item => item <= String(y));
  title.textContent = `${year}年`;
  prev.disabled = !years.some(item => item < year);
  next.disabled = year >= String(y);
  setSheetChart(chart, keys ? keyYearHtml(data, year) : yearHtml(data, year));
}
/** 往年：只在有记录的年份之间翻。 */
async function shiftSheetYear(step) {
  const now = state.today.slice(0, 4);
  const years = [...new Set([...(yearCache().get(now)?.years || []), now])].filter(item => item <= now).sort();
  const at = years.indexOf(sheetYear || now);
  const target = years[at + step];
  if (!target) return;
  await loadSheetYear(target);
  await turnSheet(() => { sheetYear = target; fillDrinkSheet(); }, step > 0);
}
/**
 * 换页：方格纸像月历那样整张翻过去，不只是图在变。
 * 往后翻：旧的一页从右往左翻走，露出垫在下面的新一页；往前翻：新的一页从左边翻回来盖住旧的。
 */
let sheetBusy = false;
async function turnSheet(change, forward) {
  const paper = drinkSheet.querySelector('.sheet-paper');
  const chart = document.getElementById('sheetChart');
  // 换页一定重画：两页内容碰巧一样（比如这个月的记录全在今天）也要再落一遍。
  sheetHtml = '';
  if (noMotion || sheetBusy || drinkSheet.hidden) { change(); return; }
  sheetBusy = true;
  // 往后翻时新一页垫在旧页下面，立刻开始落就会在旧页背后落完；先憋住，翻过大半再放。
  chart.classList.add('is-held');
  const release = setTimeout(() => chart.classList.remove('is-held'), 300);
  try {
    const still = paper.cloneNode(true);
    still.removeAttribute('id');
    for (const element of still.querySelectorAll('[id]')) element.removeAttribute('id');
    still.classList.add('sheet-still');
    still.inert = true;
    still.style.cssText = `left:${paper.offsetLeft}px;top:${paper.offsetTop}px;width:${paper.offsetWidth}px;height:${paper.offsetHeight}px;`;
    change();
    const timing = { duration: 480, easing: 'cubic-bezier(.45, .05, .3, 1)' };
    const lifted = 'perspective(1500px) rotateY(-97deg)';
    const flat = 'perspective(1500px) rotateY(0deg)';
    if (forward) {
      still.style.zIndex = '4';
      paper.after(still);
      await still.animate([
        { transform: flat, filter: 'brightness(1)', opacity: 1 },
        { filter: 'brightness(.8)', opacity: 1, offset: 0.82 },
        { transform: lifted, filter: 'brightness(.6)', opacity: 0 },
      ], timing).finished;
    } else {
      still.style.zIndex = '1';
      paper.before(still);
      paper.style.zIndex = '4';
      await paper.animate([
        { transform: lifted, filter: 'brightness(.6)', opacity: 0 },
        { filter: 'brightness(.8)', opacity: 1, offset: 0.18 },
        { transform: flat, filter: 'brightness(1)', opacity: 1 },
      ], timing).finished;
      paper.style.zIndex = '';
    }
  } catch { /* 动画被打断也没关系 */ } finally {
    for (const leftover of drinkSheet.querySelectorAll('.sheet-still')) leftover.remove();
    clearTimeout(release);
    chart.classList.remove('is-held');
    sheetBusy = false;
  }
}
/** 点一根统计条：条顶上浮出那个月的数，几秒后消失。 */
function showBarCount(bar) {
  bar.querySelector('.bar-count')?.remove();
  const tag = document.createElement('span');
  tag.className = 'bar-count';
  tag.textContent = bar.dataset.count || '';
  bar.append(tag);
  setTimeout(() => tag.remove(), 2600);
}
/*
 * 拨一拨：鼠标划过今天、本月那一堆，划到的杯子、手指往划的方向一歪、轻轻蹦一下，落回来时压扁一点再晃两下站稳。
 * 「今年」也一样：划过一行，行首的图标蹦一下，统计条像果冻一样晃一晃。
 * 划得快歪得多、蹦得高；一路划过去就像手指拨过一排小东西。只是好玩，不改任何数，不出声。
 * 命中按每个小东西写在 style 里的位置算（不用屏幕上的样子），刚掉下来还在落的时候也拨得准。
 */
let strumLast = null;
const plucked = new WeakMap();
const strumBox = new WeakMap();
function strumRect(el, pile) {
  let box = strumBox.get(el);
  if (!box) {
    box = { x: parseFloat(el.style.left) || 0, b: parseFloat(el.style.bottom) || 0, w: parseFloat(el.style.width) || 0, h: parseFloat(el.style.height) || 0, flip: (el.style.scale || '').trim().startsWith('-') };
    strumBox.set(el, box);
  }
  return { left: pile.left + box.x, right: pile.left + box.x + box.w, top: pile.bottom - box.b - box.h, bottom: pile.bottom - box.b, h: box.h, flip: box.flip };
}
/** 线段 (x0,y0)→(x1,y1) 有没有碰到这个框（Liang–Barsky）。 */
function segmentHits(x0, y0, x1, y1, r) {
  let t0 = 0, t1 = 1;
  const dx = x1 - x0, dy = y1 - y0;
  for (const [p, q] of [[-dx, x0 - r.left], [dx, r.right - x0], [-dy, y0 - r.top], [dy, r.bottom - y0]]) {
    if (p === 0) { if (q < 0) return false; continue; }
    const t = q / p;
    if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; }
    else { if (t < t0) return false; if (t < t1) t1 = t; }
  }
  return true;
}
function pluck(el, rect, dir, power, now) {
  if (now - (plucked.get(el) || 0) < 280) return;
  plucked.set(el, now);
  const tip = (rect.flip ? -dir : dir) * (12 + 22 * power);
  const hop = -(0.12 + 0.3 * power) * rect.h;
  el.animate([
    { transform: 'none' },
    { transform: `translateY(${hop.toFixed(1)}px) rotate(${tip.toFixed(1)}deg)`, offset: 0.24 },
    { transform: `rotate(${(-tip * 0.42).toFixed(1)}deg) scale(1.08, .9)`, offset: 0.52 },
    { transform: `rotate(${(tip * 0.16).toFixed(1)}deg) scale(.98, 1.03)`, offset: 0.76 },
    { transform: 'none' },
  ], { duration: Math.round(560 + 180 * power), easing: 'cubic-bezier(.25, .8, .35, 1)' });
}
/** 「今年」的统计条被拨到：从底下往划的方向晃一晃，像果冻一样拉长、压扁再站稳。原来那一点歪（±2°）照旧留着。 */
function sway(el, dir, power, now) {
  if (now - (plucked.get(el) || 0) < 280) return;
  plucked.set(el, now);
  const tip = dir * (5 + 10 * power);
  const stretch = 1.06 + 0.12 * power;
  el.animate([
    { rotate: '0deg', scale: '1 1' },
    { rotate: `${tip.toFixed(1)}deg`, scale: `1 ${stretch.toFixed(3)}`, offset: 0.24 },
    { rotate: `${(-tip * 0.45).toFixed(1)}deg`, scale: '1.04 .93', offset: 0.52 },
    { rotate: `${(tip * 0.16).toFixed(1)}deg`, scale: '.99 1.02', offset: 0.78 },
    { rotate: '0deg', scale: '1 1' },
  ], { duration: Math.round(560 + 180 * power), easing: 'cubic-bezier(.25, .8, .35, 1)' });
}
/** 「今年」：划过一行，行首的图标和这一行的统计条都被拨到。条按整列算命中，矮的条也拨得到。 */
function strumYear(prev, event, dir, power, now) {
  for (const row of drinkSheet.querySelectorAll('.sheet-year .year-row:not(.year-months)')) {
    const box = row.getBoundingClientRect();
    if (Math.max(prev.x, event.clientX) < box.left - 8 || Math.min(prev.x, event.clientX) > box.right + 8
      || Math.max(prev.y, event.clientY) < box.top - 8 || Math.min(prev.y, event.clientY) > box.bottom + 8) continue;
    const icon = row.querySelector(':scope > svg, .year-toggle svg');
    if (icon) {
      const r = icon.getBoundingClientRect();
      if (segmentHits(prev.x, prev.y, event.clientX, event.clientY, r)) {
        icon.style.transformOrigin = '50% 100%';
        pluck(icon, { h: r.height, flip: false }, dir, power, now);
      }
    }
    const column = row.querySelector('.year-bars')?.getBoundingClientRect();
    if (!column) continue;
    for (const bar of row.querySelectorAll('.year-bar')) {
      const r = bar.getBoundingClientRect();
      if (segmentHits(prev.x, prev.y, event.clientX, event.clientY, { left: r.left - 2, right: r.right + 2, top: column.top, bottom: column.bottom })) sway(bar, dir, power, now);
    }
  }
}
function strumSheet(event) {
  if (noMotion || event.pointerType === 'touch' && event.buttons) { strumLast = null; return; }
  const now = performance.now();
  const prev = strumLast;
  strumLast = { x: event.clientX, y: event.clientY, t: now };
  if (!prev || now - prev.t > 120) return;
  const dx = event.clientX - prev.x, dy = event.clientY - prev.y;
  const length = Math.hypot(dx, dy);
  if (length < 1) return;
  // 横着划就往划的方向歪；几乎竖着划就左右随它，主要是蹦。
  const dir = Math.abs(dx) >= Math.abs(dy) * 0.4 ? Math.sign(dx) : ((Math.round(now) & 1) ? 1 : -1);
  const power = Math.min(1, 0.25 + (length / Math.max(8, now - prev.t)) * 0.8);
  if (sheetRange === 'year') { strumYear(prev, event, dir, power, now); return; }
  for (const pile of drinkSheet.querySelectorAll('.heap-pile')) {
    const box = pile.getBoundingClientRect();
    if (Math.max(prev.x, event.clientX) < box.left - 8 || Math.min(prev.x, event.clientX) > box.right + 8
      || Math.max(prev.y, event.clientY) < box.top - 8 || Math.min(prev.y, event.clientY) > box.bottom + 8) continue;
    for (const el of pile.children) {
      if (el.tagName.toLowerCase() !== 'svg') continue;
      const rect = strumRect(el, box);
      if (segmentHits(prev.x, prev.y, event.clientX, event.clientY, rect)) pluck(el, rect, dir, power, now);
    }
  }
}
async function openDrinkSheet(at, kind = 'drinks') {
  if (!state || !drinkSheet || !drinkSheet.hidden) return;
  sheetKind = kind;
  drinkSheet.setAttribute('aria-label', kind === 'keys' ? '键盘和鼠标统计' : '饮品统计');
  sheetRange = 'day';
  sheetYear = state.today.slice(0, 4);
  sheetCache.clear();
  keyCache.clear();
  sheetHtml = '';
  if (kind === 'keys') await loadKeysLocal();
  else loadHiddenDrinks();
  fillDrinkSheet();
  drinkSheet.hidden = false; drinkVeil.hidden = false;
  const box = drinkSheet.getBoundingClientRect();
  drinkSheet.style.transformOrigin = `${Math.round(at.clientX - box.left)}px ${Math.round(at.clientY - box.top)}px`;
  if (!noMotion) drinkSheet.animate([{ transform: 'scale(.08) rotate(-9deg)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 340, easing: 'cubic-bezier(.3, 1.3, .6, 1)' });
  await loadSheetYear(sheetYear);
  if (!drinkSheet.hidden) fillDrinkSheet();
}
/** 放回去：方格纸缩回抽屉拉手。 */
async function closeDrinkSheet() {
  if (!drinkSheet || drinkSheet.hidden || drinkSheet.dataset.closing) return;
  drinkSheet.dataset.closing = '1';
  const home = document.getElementById('drawerPull').getBoundingClientRect();
  const box = drinkSheet.getBoundingClientRect();
  drinkSheet.style.transformOrigin = `${Math.round(home.left + home.width / 2 - box.left)}px ${Math.round(home.top + home.height / 2 - box.top)}px`;
  if (!noMotion) await drinkSheet.animate([{ transform: 'none', opacity: 1 }, { transform: 'scale(.06) rotate(8deg)', opacity: 0 }], { duration: 240, easing: 'cubic-bezier(.5, 0, .8, .4)' }).finished.catch(() => {});
  drinkSheet.hidden = true; drinkVeil.hidden = true;
  delete drinkSheet.dataset.closing;
}
if (drinkSheet) {
  const RANGES = ['day', 'month', 'year'];
  drinkSheet.addEventListener('pointermove', strumSheet);
  drinkSheet.addEventListener('pointerleave', () => { strumLast = null; });
  drinkSheet.addEventListener('click', event => {
    const bar = event.target.closest?.('button.year-bar');
    if (bar) { showBarCount(bar); return; }
    const drink = event.target.closest?.('button.year-toggle');
    if (drink) { toggleDrink(drink.dataset.drink); return; }
    const range = event.target.closest?.('[data-range]');
    if (!range || range.dataset.range === sheetRange) return;
    const next = range.dataset.range;
    const forward = RANGES.indexOf(next) > RANGES.indexOf(sheetRange);
    // 标签先压下去，纸再翻。
    sheetRange = next;
    for (const button of drinkSheet.querySelectorAll('[data-range]')) button.setAttribute('aria-pressed', String(button.dataset.range === next));
    void turnSheet(() => fillDrinkSheet(), forward);
  });
  document.getElementById('sheetPrev').onclick = () => void shiftSheetYear(-1);
  document.getElementById('sheetNext').onclick = () => void shiftSheetYear(1);
  drinkVeil.addEventListener('pointerdown', () => void closeDrinkSheet());
  document.addEventListener('keydown', event => { if (event.key === 'Escape' && !drinkSheet.hidden) void closeDrinkSheet(); });
}
if (kit) {
  // 抽屉里的饮品：每样画成自己的杯子，按住拖出来一排。
  if (drawer) for (const button of toolShelf.querySelectorAll('[data-drink]')) {
    const color = button.dataset.drink;
    if (!DRINKS[color]) continue;
    button.innerHTML = `<svg viewBox="0 0 25 40" aria-hidden="true">${cupArt(DRINKS[color].key)}</svg>`;
    kitSource(button, {
      ghostClass: 'kit-ghost--drink', paper: () => DRINKS[color].paper,
      drop: at => { setShelf(false); void addDrink(color, at); },
    });
  }
  // 第二排：两张统计纸，各自单独拖出来。
  if (drawer && shelfStats) {
    shelfStats.innerHTML = sheetIcon(cupArt('water'));
    kitSource(shelfStats, {
      ghostClass: 'kit-ghost--sheet', paper: () => '#fbf8f1',
      drop: at => { setShelf(false); void openDrinkSheet(at); },
    });
  }
  if (drawer && shelfKeys) {
    document.body.insertAdjacentHTML('beforeend', `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><symbol id="keyFinger" viewBox="0 0 25 40">${FINGER_ART}</symbol><symbol id="keyFingerGold" viewBox="0 0 25 40">${GOLD_FINGER_ART}</symbol></svg>`);
    shelfKeys.innerHTML = sheetIcon(FINGER_ART);
    kitSource(shelfKeys, {
      ghostClass: 'kit-ghost--sheet', paper: () => '#fbf8f1',
      drop: at => { setShelf(false); void openDrinkSheet(at, 'keys'); },
    });
  }
  // 第三排：放大镜（镜片里一颗星），拖出来是知识库窗口。
  const shelfKb = document.getElementById('shelfKb');
  if (drawer && shelfKb) {
    shelfKb.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><g fill="none" stroke="#6f5a43" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="10" cy="9.8" r="6.3" fill="#e4f1f6"/><path d="M6.8 7.6q1.4-2 3.6-2.3" stroke="#fff" stroke-width="1.3"/><path d="m14.6 14.4 5.6 5.8" stroke-width="3.2"/><path d="m14.6 14.4 5.6 5.8" stroke="#f6e7cf" stroke-width="1.2"/></g><path transform="translate(10 9.8) scale(.34) translate(-12 -12.4)" d="M12 2.4 14.7 8.5 21.2 9.1 16.2 13.5 17.8 20.1 12 16.6 6.2 20 7.8 13.6 2.8 9.2 9.3 8.4Z" fill="#f6cf5a" stroke="#6f5a43" stroke-width="1.8" stroke-linejoin="round"/></svg>';
    kitSource(shelfKb, {
      ghostClass: 'kit-ghost--sheet', paper: () => '#fbf8f1',
      drop: at => { setShelf(false); api.openKb?.({ x: at.clientX, y: at.clientY }); },
    });
  }
  kitSource(document.getElementById('kitCalendar'), {
    ghostClass: 'kit-ghost--book', paper: () => '#fbf8f1',
    drop: at => void openBook(at),
  });
  kitSource(document.getElementById('kitPad'), {
    ghostClass: 'kit-ghost--note', paper: () => kitPaper,
    drop: at => { const color = kitPaper; kitPaper = pick(COLORS); if (state) syncKit(state); void addNote({ ...boardPointAt(at), color }); },
  });
  kitSource(document.getElementById('kitTape'), {
    ghostClass: 'kit-ghost--tape', paper: () => kitTape,
    drop: at => { const color = kitTape; kitTape = pick(TAPE_COLORS); if (state) syncKit(state); void addNote({ ...boardPointAt(at), color }); },
  });
  kitSource(document.getElementById('kitBox'), {
    ghostClass: 'kit-ghost--box', paper: () => '#dcc8a3',
    drop: at => {
      // 整理卡片从松手的地方展开。
      const dialog = document.getElementById('dailyReview');
      dialog.style.setProperty('--from-x', `${Math.round(at.clientX / innerWidth * 100)}%`);
      dialog.style.setProperty('--from-y', `${Math.round(at.clientY / innerHeight * 100)}%`);
      void openDailyReview();
    },
  });
}
