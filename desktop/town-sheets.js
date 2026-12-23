// 饮品统计纸和键鼠统计纸。
/* ---- 饮品统计纸：抽屉第二排，有了饮品记录才出现；拖出来是一张方格纸，各种饮品放在一起比 ----
   今天、本月：每种饮品叠成一堆，喝多少叠多少（一个月的水可能叠几百瓶，不用精确看，看的是那一堆）。
   今年：每种一行，图标 + 12 根统计条 + 全年总数；有往年的记录就能往前翻。 */
const drinkSheet = document.getElementById('drinkSheet');
const drinkVeil = document.getElementById('drinkVeil');
const shelfStats = document.getElementById('shelfStats');
const DRINK_KEYS = Object.values(DRINKS).map(drink => drink.key);
const emptyDrinkCounts = () => Object.fromEntries(DRINK_KEYS.map(key => [key, 0]));
const drinkByKey = key => Object.values(DRINKS).find(drink => drink.key === key);
let sheetRange = 'day';
let sheetMonth = '';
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
// 一根手指算多少下：今天一百下一根，本月一千下一根金手指（一个月按一百下算要堆几千根；换成金的，单位大了不显得少）；
// 本月满 10 万下合并为一根大钻石手指（面积 8 倍，线性高 2.85 倍），和金手指纯上下叠放、不前后遮挡。
const KEYS_PER_FINGER = { day: 100, month: 1000 };
const KEYS_PER_DIAMOND = 100000;
const DIAMOND_RATIO = 2.85;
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
const DIAMOND_GLINT = '<path class="finger-glint" d="M18.2 2Q18.7 7 23.8 7.5 18.7 8 18.2 13 17.7 8 12.6 7.5 17.7 7 18.2 2Z" fill="#ffffff" stroke="#538bb8" stroke-width=".9" stroke-linejoin="round"';
const FINGER_ART = fingerArt({ skin: '#f7dcc4', nail: '#fdf0e4', cuff: '#b9cdec' });
const GOLD_FINGER_ART = fingerArt({ skin: '#f3c94e', nail: '#fff1b8', cuff: '#d99a2b', sheen: '#fff3c4' });
const DIAMOND_FINGER_ART = '<path d="M4.5 31.3 21.3 30.9 21.6 38.2 4.3 38.4Z" fill="#4f88c9" stroke="#6f5a43" stroke-width="1.25" stroke-linejoin="round"/>'
  + '<path d="M5.2 33.4 20.6 33.1" fill="none" stroke="#d8f3ff" stroke-width="1.05" stroke-linecap="round"/><circle cx="17.8" cy="35.6" r=".85" fill="#fff"/>'
  + '<path d="M5 30 5 6.6C5 4.4 6.4 3 8 3 9.6 3 10.9 4.4 10.9 6.6L11 16.4C11.6 15.4 13 15 14.2 15.2 15.4 15.4 16 16.2 16.1 17 16.9 16.3 18.2 16.2 19 16.8 19.7 17.3 19.9 18.1 19.9 18.8 20.8 18.6 21.6 19.6 21.5 21L21.2 27.4C21 30.6 19.6 32 18 32.4L7.2 32.6C5.8 32 5 31 5 30Z" fill="#b8ebff" stroke="#6f5a43" stroke-width="1.2" stroke-linejoin="round"/>'
  + '<path d="M5.4 10.2 8.1 8.8 8.3 21.5 5.4 22.8Z" fill="#effbff"/><path d="M8.1 8.8 10.6 10.6 10.8 17.2 8.3 21.5Z" fill="#89d3f5"/>'
  + '<path d="M11 16.8 15.6 16.4 18.6 24.4 13.8 26.8 10.8 22.6Z" fill="#dff7ff" opacity=".88"/>'
  + '<path d="M13.6 26.6 20.8 23.6 20.4 28.4 17.4 31.6 7.8 31.8 6.4 28.4Z" fill="#9cd6fa" opacity=".82"/>'
  + '<path d="M5.4 12.2 8.1 10.6 10.6 12.4M8.1 10.6 8.3 22M11 18.4 15.4 20.6 20.8 19.8M15.4 20.6 14.2 27.4 19.6 29.2M14.2 27.4 8.2 31.2" fill="none" stroke="#538bb8" stroke-width=".65" stroke-linecap="round" stroke-linejoin="round" opacity=".75"/>'
  + '<path d="M6.4 7C6.4 5.2 9.6 5.2 9.6 7 9.6 8.4 6.4 8.4 6.4 7Z" fill="#fff" stroke="#6f5a43" stroke-width=".85"/>'
  + '<path d="M11 16.4C11.1 18 11 19.4 10.8 20.4M16.1 17C16.2 18.4 16.1 19.6 15.9 20.4M19.9 18.8C20 20 19.9 21 19.7 21.6" fill="none" stroke="#6f5a43" stroke-width=".95" stroke-linecap="round"/>'
  + '<path d="M5.1 23.2C8.6 21.6 13 22 14.7 23.8 15.5 24.8 14.5 26.1 12.6 25.9 10.4 25.7 7.6 26.1 5.2 27.2" fill="#e6f9ff" stroke="#6f5a43" stroke-width="1.05" stroke-linecap="round" stroke-linejoin="round"/>'
  + '<path d="M6.5 13.4 7.7 18.2M12.2 17.6 14.2 18.8" fill="none" stroke="#fff" stroke-width="1.15" stroke-linecap="round"/>';
// 本月饮品大号容器（46×56 格）：水每 20 瓶合成一桶，其他饮品每 10 杯合成一壶或一桶。
const DRINK_BIG = {
  water: { unit: 20, sym: 'jugWater' },
  coffee: { unit: 10, sym: 'jugCoffee' },
  milk: { unit: 10, sym: 'jugMilk' },
  tea: { unit: 10, sym: 'jugTea' },
  plaintea: { unit: 10, sym: 'jugPlainTea' },
};
const JUG_ARTS = {
  jugPlainTea: '<path d="M30.6 20.8C47 13.2 49.2 39.1 33 41.4L31.4 36.2C42 35 41.6 20.2 31.2 26.2Z" fill="#e0edce" stroke="#6f5a43" stroke-width="1.6"/>'
    + '<path d="M15 18.2Q22 16 30.7 18Q43.8 33.4 33.4 47.6Q31 51.4 25 51.8L17.4 52Q6.6 51.8 7.8 37Q4.1 34.2 1.2 21.4L6.6 21Q9.7 27.8 11.6 26.3Z" fill="#bdd990" stroke="#6f5a43" stroke-width="1.6" stroke-linejoin="round"/>'
    + '<path d="M12.1 18.5Q13 13 20.3 12.3Q16.8 6.4 22.3 6Q27.6 6.1 24.6 12.3Q31.8 12.6 33 18Z" fill="#f8f4db" stroke="#6f5a43" stroke-width="1.6" stroke-linejoin="round"/><path d="M14.2 23Q22 21.5 31.4 22.8M13.4 46.2Q21.1 47.5 31 46" fill="none" stroke="#fff9df" stroke-width="2.2" stroke-linecap="round"/>'
    + `<g transform="translate(4.5 -.5) scale(1.4)">${TEA_LEAVES}</g>`,
  jugWater: '<path d="M18.4 4.4 28 4.2 28.2 9.4C35.8 10.8 40 15.2 40 21.2L39.6 46.8C39.6 50.6 36.8 52.4 32.8 52.6L13.4 52.8C9.2 52.8 6.4 50.8 6.4 46.8L6.6 21.2C6.6 15.2 10.8 10.8 18.2 9.4Z" fill="#fbf8f1"/>'
    + '<path d="M6.5 21.8C13.6 20.6 32.8 20.6 39.9 21.8L39.6 46.8C39.6 50.6 36.8 52.4 32.8 52.6L13.4 52.8C9.2 52.8 6.4 50.8 6.4 46.8Z" fill="#a6d2e7"/>'
    + '<path d="M17.8 4.4 28.6 4.2 28.8 8.4 17.6 8.6Z" fill="#79bade" stroke="#6f5a43" stroke-width="1.3" stroke-linejoin="round"/>'
    + '<path d="M7.6 29.8C15.8 31.2 30.6 31.2 38.8 29.8M7.6 39.4C15.8 40.8 30.6 40.8 38.8 39.4" fill="none" stroke="#6f5a43" stroke-width="1.2" stroke-linecap="round" opacity=".55"/>'
    + '<path d="M12.4 22.8V45.4" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" opacity=".62"/>'
    + '<path d="M39.8 23.6C44.2 23.2 44.6 31.8 39.8 32.2" fill="none" stroke="#6f5a43" stroke-width="1.5" stroke-linecap="round"/>'
    + '<path d="M18.4 4.4 28 4.2 28.2 9.4C35.8 10.8 40 15.2 40 21.2L39.6 46.8C39.6 50.6 36.8 52.4 32.8 52.6L13.4 52.8C9.2 52.8 6.4 50.8 6.4 46.8L6.6 21.2C6.6 15.2 10.8 10.8 18.2 9.4Z" fill="none" stroke="#6f5a43" stroke-width="1.55" stroke-linejoin="round"/>',
  jugCoffee: '<path d="M16.2 11.4C14.2 8.8 17.8 6.8 15.8 3.6M24.6 10.8C22.6 8.2 26.2 6.2 24.2 3" fill="none" stroke="#8e887f" stroke-width="1.35" stroke-linecap="round" opacity=".75"/>'
    + '<path d="M12.2 19.6 29.4 19.2 33 34.4C34.4 44.6 30.4 52 21 52.2 11.4 52.2 7.4 44.8 9 34.4Z" fill="#fbf8f1"/>'
    + '<path d="M9.6 31.8C15.8 30.8 26.4 30.8 32.2 31.8L33 34.4C34.4 44.6 30.4 52 21 52.2 11.4 52.2 7.4 44.8 9 34.4Z" fill="#8a5a3b"/>'
    + '<path d="M12.2 19.6 6.2 18.4 9.8 25.8" fill="#fbf8f1" stroke="#6f5a43" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"/>'
    + '<path d="M30.4 23.4C39.2 22.4 40.6 37.8 33.4 40.4" fill="none" stroke="#6f5a43" stroke-width="1.8" stroke-linecap="round"/>'
    + '<path d="M11 19.6C11.2 14.8 30.4 14.6 30.6 19.2Z" fill="#d8b998" stroke="#6f5a43" stroke-width="1.45" stroke-linejoin="round"/><circle cx="20.8" cy="14.2" r="2.1" fill="#6f5a43"/>'
    + '<path d="M13.6 36.2C12.8 41.2 13.8 45.4 16 47.8" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" opacity=".45"/>'
    + '<path d="M12.2 19.6 29.4 19.2 33 34.4C34.4 44.6 30.4 52 21 52.2 11.4 52.2 7.4 44.8 9 34.4Z" fill="none" stroke="#6f5a43" stroke-width="1.55" stroke-linejoin="round"/>',
  jugMilk: '<path d="M12.6 20.6C12.2 7.8 33.8 7.8 33.4 20.6" fill="none" stroke="#6f5a43" stroke-width="1.5" stroke-linecap="round"/>'
    + '<path d="M12.8 18.4 33.2 18.2 36.8 26.8 36.8 49.4C36.8 51.6 35 52.8 32.4 52.8L13.6 53C11 53 9.2 51.6 9.2 49.4L9.2 26.8Z" fill="#fffdf8"/>'
    + '<path d="M9.3 32.8 36.7 32.4 36.7 39.6 9.3 40Z" fill="#a1b9d6" opacity=".88"/><path d="M23 42.4C21.2 44.8 21.4 47.4 23.2 47.4 25 47.4 25.2 44.8 23 42.4Z" fill="#a1b9d6"/>'
    + '<path d="M11.6 15.2 34.4 14.8 34.6 18.4 11.4 18.6Z" fill="#e9eff8" stroke="#6f5a43" stroke-width="1.45" stroke-linejoin="round"/>'
    + '<path d="M9.4 26.8 36.6 26.4" fill="none" stroke="#6f5a43" stroke-width="1.35" stroke-linecap="round"/>'
    + '<path d="M12.8 18.4 33.2 18.2 36.8 26.8 36.8 49.4C36.8 51.6 35 52.8 32.4 52.8L13.6 53C11 53 9.2 51.6 9.2 49.4L9.2 26.8Z" fill="none" stroke="#6f5a43" stroke-width="1.55" stroke-linejoin="round"/>',
  jugTea: '<path d="M10.4 20.6C8.8 10.4 37.2 10.4 35.6 20.6" fill="none" stroke="#6f5a43" stroke-width="1.45" stroke-linecap="round"/>'
    + '<path d="M27.4 15.8 32.4 3.4" fill="none" stroke="#e2a6a4" stroke-width="3.2" stroke-linecap="round"/>'
    + '<path d="M8.8 19.6 37.2 19.2 34.8 49.6C34.6 51.8 33.2 52.8 31 52.8L15 53C12.8 53 11.4 51.8 11.2 49.6Z" fill="#d5b594"/>'
    + '<path d="M9.4 20.2 36.6 19.8 36.2 25.4C29.8 26.8 16.4 26.6 9.8 25.2Z" fill="#f7ebd8" opacity=".88"/>'
    + '<g fill="#4a3426"><circle cx="15.2" cy="48.8" r="2.2"/><circle cx="20.4" cy="49.4" r="2.2"/><circle cx="25.8" cy="49" r="2.2"/><circle cx="30.8" cy="48.6" r="2.2"/>'
    + '<circle cx="17.8" cy="44.8" r="2.1"/><circle cx="23.2" cy="45.2" r="2.1"/><circle cx="28.4" cy="44.6" r="2.1"/><circle cx="20.6" cy="41.2" r="2"/></g>'
    + '<path d="M7 19.8C7.2 12.8 38.8 12.6 39 19.4Z" fill="#fbf8f1" stroke="#6f5a43" stroke-width="1.5" stroke-linejoin="round"/>'
    + '<path d="M8.8 19.6 37.2 19.2 34.8 49.6C34.6 51.8 33.2 52.8 31 52.8L15 53C12.8 53 11.4 51.8 11.2 49.6Z" fill="none" stroke="#6f5a43" stroke-width="1.55" stroke-linejoin="round"/>',
};
const fmtKeys = n => String(Math.max(0, Math.floor(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
/** 抽屉第二排的图标：一样东西，旁边斜放一张画着三根条的小方格纸。 */
const sheetIcon = art => `<svg viewBox="0 0 44 40" aria-hidden="true"><g transform="translate(1 2) scale(.88)">${art}</g>`
  + '<g transform="rotate(5 32 26)"><path d="M21.4 14.2 41.6 13.8 42 37.4 21.6 37.8Z" fill="#fbf8f1" stroke="#6f5a43" stroke-width="1.3" stroke-linejoin="round"/>'
  + '<path d="M21.6 20h20.2M21.6 26h20.2M21.6 32h20.2M28.2 14v23.6M35 13.9v23.6" stroke="#a1b9d6" stroke-width=".7"/>'
  + '<path d="M25 34.2V28.6M31.6 34.2V23M38.2 34.2V18" stroke="#df6b3c" stroke-width="2.4" stroke-linecap="round"/></g></svg>';
const sheetWord = (key, params) => NotePair.t('sheets.' + key, params);
// 年度页每次刷新最多画 60 根条，同一种语言的月份读法只需格式化一次。
const sheetMonths = new Map();
function sheetMonthName(index) {
  const locale = NotePair.locale;
  if (!sheetMonths.has(locale)) {
    sheetMonths.set(locale, Array.from({ length: 12 }, (_, month) =>
      dayFormat(new Date(Date.UTC(2000, month, 1)), { month: locale === 'en' ? 'long' : 'short' })));
  }
  return sheetMonths.get(locale)[index];
}
const roundUnitParts = (value, small, big) => value >= 1000
  ? { value: (value / 1000).toFixed(1).replace(/\.0$/, ''), unit: big }
  : { value, unit: small };
/** 一堆底下的两行字：几杯，和换算出来的那一样。 */
function drinkStat(drink, n) {
  const count = drinkCount(drink, n);
  if (drink.key === 'water' || drink.key === 'plaintea') return [count, drink.sum(n)];
  if (drink.key === 'coffee') return [count, sheetWord('caffeine', roundUnitParts(n * COFFEE_MG, 'mg', 'g'))];
  if (drink.key === 'tea') return [count, sheetWord('sugar', roundUnitParts(n * TEA_SUGAR_G, 'g', 'kg'))];
  return [count, ''];
}
/** 今天每种喝了几杯：直接看画板上今天的那几排（比主机上的新）。 */
function todayDrinks() {
  const counts = emptyDrinkCounts();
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
/** 今天或指定月份一共按了几下；不分小时、不分天，只有一个数。 */
function rangeKeys(range, month = state.today.slice(0, 7)) {
  const curMonth = state.today.slice(0, 7);
  let sum = range === 'day' || month === curMonth ? todayKeys() : 0;
  if (range === 'day') return sum;
  for (const [date, n] of keyCache.get(month.slice(0, 4))?.days || []) if (date.startsWith(month) && date !== state.today) sum += n;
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
 * 本月有 10 万以上时：大钻石先稳坐地面，金手指按重力落进两侧空地，
 * 填到齐高后再一起往上堆成一座不悬空、无前后遮挡的完整小山。
 */
function diamondHeapHtml(total, per) {
  const bigCount = Math.floor(total / KEYS_PER_DIAMOND);
  const rem = total - bigCount * KEYS_PER_DIAMOND;
  const goldCount = rem > 0 ? Math.ceil(rem / per) : 0;
  const BIG_SLOT_COLS = 3;
  const BIG_MAX_COLS = 6;
  const BIG_STEP = 0.88;
  const STEP = 0.78;
  const GW = 0.62;
  const bh = DIAMOND_RATIO;
  const bw = bh * GW;

  const bigCols = Math.min(bigCount, BIG_MAX_COLS);
  const bigSlots = bigCols * BIG_SLOT_COLS;
  const maxSearchCols = Math.max(bigSlots + 44, 80);

  const simulate = cols => {
    const colH = Array(cols).fill(0);
    const bigs = [];
    const mid = (cols - 1) / 2;
    for (let b = 0; b < bigCount; b++) {
      const layer = Math.floor(b / BIG_MAX_COLS);
      const inRow = Math.min(BIG_MAX_COLS, bigCount - layer * BIG_MAX_COLS);
      const col = b % BIG_MAX_COLS;
      const startSlot = (cols - inRow * BIG_SLOT_COLS) / 2 + col * BIG_SLOT_COLS;
      const bottom = layer * bh * BIG_STEP;
      const centerSlot = startSlot + (BIG_SLOT_COLS - 1) / 2;
      const left = centerSlot * GW + GW / 2 - bw / 2;
      bigs.push({ left, bottom, layer, col, b });
      for (let s = 0; s < BIG_SLOT_COLS; s++) {
        const cIdx = Math.round(startSlot + s);
        if (cIdx >= 0 && cIdx < cols) colH[cIdx] = Math.max(colH[cIdx], bottom + bh);
      }
    }

    const golds = [];
    for (let i = 0; i < goldCount; i++) {
      let pick = -1;
      let bestH = Infinity;
      let bestDist = Infinity;
      for (let c = 0; c < cols; c++) {
        const cap = Math.min(c, cols - 1 - c) * STEP + 0.35;
        if (colH[c] > cap) continue;
        const dist = Math.abs(c - mid);
        const sideBias = (i % 2 === 0 ? c < mid : c > mid) ? -0.05 : 0.05;
        if (colH[c] < bestH - 1e-4 || (Math.abs(colH[c] - bestH) < 1e-4 && dist + sideBias < bestDist)) {
          pick = c;
          bestH = colH[c];
          bestDist = dist + sideBias;
        }
      }
      if (pick === -1) return null;
      const bottom = colH[pick];
      golds.push({ col: pick, bottom, i });
      colH[pick] += STEP;
    }

    let normH = 0;
    for (let c = 0; c < cols; c++) normH = Math.max(normH, colH[c]);
    for (const g of golds) normH = Math.max(normH, g.bottom + 1);
    const normW = Math.max(cols * GW + 0.3, (bigSlots * GW) + 0.3);
    const goldH = Math.min(46, 330 / Math.max(1, normH), 660 / Math.max(1, normW));
    return { cols, bigs, golds, normH, normW, goldH };
  };

  let best = null;
  for (let cols = bigSlots; cols <= maxSearchCols; cols += 2) {
    const res = simulate(cols);
    if (res && (!best || res.goldH > best.goldH + 0.01)) best = res;
  }
  if (!best) best = simulate(maxSearchCols);

  const goldH = best.goldH;
  const goldW = goldH * GW;
  const bigH = goldH * DIAMOND_RATIO;
  const bigW = bigH * GW;
  const pileW = best.normW * goldH;
  const pileH = best.normH * goldH;

  const fingers = [];
  for (const item of best.bigs) {
    const { b, left, bottom } = item;
    const tilt = ((b * 23) % 9) - 4;
    const delay = b * 55;
    const glint = `${DIAMOND_GLINT} style="--g:${delay + 450 + b * 240}ms;--p:2800ms"/>`;
    fingers.push(`<svg class="is-big" data-heavy="1" viewBox="0 0 25 40" aria-hidden="true" style="left:${(left * goldH).toFixed(1)}px;bottom:${(bottom * goldH).toFixed(1)}px;width:${bigW.toFixed(1)}px;height:${bigH.toFixed(1)}px;rotate:${tilt}deg;--d:${delay}ms"><use href="#keyFingerDiamond"/>${glint}</svg>`);
  }
  for (const item of best.golds) {
    const { col, bottom, i } = item;
    const wobble = ((i * 29) % 3 - 1) * 0.05 * goldW;
    const tilt = (i * 47) % 25 - 12;
    const flip = (i * 7) % 3 === 1 ? 'scale:-1 1;' : '';
    const delay = 100 + Math.round(i * Math.min(36, 620 / Math.max(1, goldCount)));
    const glint = (goldCount <= 12 || i % 3 === 0)
      ? `${GLINT} style="--g:${delay + 500 + ((i * 37) % 23) * 140}ms;--p:${2600 + ((i * 53) % 7) * 350}ms"/>` : '';
    fingers.push(`<svg viewBox="0 0 25 40" aria-hidden="true" style="left:${(col * goldW + wobble).toFixed(1)}px;bottom:${(bottom * goldH).toFixed(1)}px;width:${goldW.toFixed(1)}px;height:${goldH.toFixed(1)}px;rotate:${tilt}deg;${flip}--d:${delay}ms"><use href="#keyFingerGold"/>${glint}</svg>`);
  }

  return `<div class="sheet-heaps"><figure class="sheet-heap sheet-heap--keys" style="--ink:${KEY_INK}"><div class="heap-pile" style="width:${pileW.toFixed(1)}px;height:${pileH.toFixed(1)}px">${fingers.join('')}</div>`
    + `<figcaption><b class="key-total">${fmtKeys(total)}</b></figcaption></figure></div>`;
}
/**
 * 一堆手指：一根手指算一百下（本月是金手指，一根一千下；满十万合一根大钻石手指），不满也算一根。
 * 今天保持慢堆舒适底线（不压成芝麻），爆满时山尖顶出纸上沿、两侧滚出两根到纸边外。
 */
function fingerHeapHtml(total, per, empty, symbol = 'keyFinger') {
  if (!(total > 0)) return `<p class="sheet-empty">${empty}</p>`;
  if (symbol === 'keyFingerGold' && total >= KEYS_PER_DIAMOND) return diamondHeapHtml(total, per);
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
  const overflow = symbol === 'keyFinger' && best.h < 32;
  const cols = overflow ? Math.min(Math.max(best.cols, 28), 33) : best.cols;
  const h = overflow ? 32 : best.h;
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
  const pileW = (used + 0.3) * w;
  if (overflow) {
    fingers.push(`<svg viewBox="0 0 25 40" aria-hidden="true" style="left:-26px;bottom:4px;width:${w.toFixed(1)}px;height:${h.toFixed(1)}px;rotate:-48deg;--d:620ms"><use href="#${symbol}"/></svg>`);
    fingers.push(`<svg viewBox="0 0 25 40" aria-hidden="true" style="left:${(pileW + 6).toFixed(1)}px;bottom:8px;width:${w.toFixed(1)}px;height:${h.toFixed(1)}px;rotate:42deg;scale:-1 1;--d:660ms"><use href="#${symbol}"/></svg>`);
  }
  const layers = layersFor(cols);
  const pileH = Math.min(overflow ? 340 : 999, ((layers - 1) * STEP + 1) * h);
  return `<div class="sheet-heaps"><figure class="sheet-heap sheet-heap--keys" style="--ink:${KEY_INK}"><div class="heap-pile" style="width:${pileW.toFixed(1)}px;height:${pileH.toFixed(1)}px">${fingers.join('')}</div>`
    + `<figcaption><b class="key-total">${fmtKeys(total)}</b></figcaption></figure></div>`;
}
/** 今年：和饮品一样，一行 12 根统计条 + 全年总数；只有一种，条高一些。点一根条看那个月按了几下。 */
function keyYearHtml(data, year) {
  const months = Array.from({ length: 12 }, () => 0);
  for (const [date, n] of data.days) if (date.startsWith(year) && date !== state.today) months[Number(date.slice(5, 7)) - 1] += n;
  const thisYear = year === state.today.slice(0, 4);
  if (thisYear) months[Number(state.today.slice(5, 7)) - 1] += todayKeys();
  if (!months.some(Boolean)) return `<p class="sheet-empty">${sheetWord('emptyYear', { year })}</p>`;
  const now = thisYear ? Number(state.today.slice(5, 7)) : 13;
  const most = Math.max(1, ...months);
  const sum = months.reduce((a, b) => a + b, 0);
  const bars = months.map((n, i) => (n
    ? `<button type="button" class="year-bar${i + 1 === now ? ' is-now' : ''}" style="--h:${Math.max(0.03, n / most).toFixed(3)};--d:${i * 30}ms" data-count="${fmtKeys(n)}" aria-label="${sheetWord('keysMonthBar', { month: sheetMonthName(i), count: fmtKeys(n) })}"></button>`
    : '<span class="year-bar is-zero" aria-hidden="true"></span>')).join('');
  const labels = Array.from({ length: 12 }, (_, i) => `<span class="${i + 1 === now ? 'is-now' : ''}">${i + 1}</span>`).join('');
  return `<div class="sheet-year sheet-year--keys"><div class="year-row" style="--ink:${KEY_INK}"><svg viewBox="0 0 25 40" aria-label="${sheetWord('keysItem')}"><use href="#keyFinger"/></svg><div class="year-bars">${bars}</div><b><small>${sheetWord('yearTotal')}</small>${fmtKeys(sum)}</b></div>`
    + `<div class="year-row year-months" aria-hidden="true"><i></i><div class="year-bars">${labels}</div><b></b></div></div>`;
}
/** 统计纸现在是哪一种：年份数据从哪里来、怎么取。 */
const yearCache = () => (sheetKind === 'keys' ? keyCache : sheetCache);
const loadSheetYear = year => (sheetKind === 'keys' ? loadKeyYear(year) : loadDrinkYear(year));

/** 今天或指定月份每种喝了几杯；今天那一天用画板上的。 */
function rangeDrinks(range, month = state.today.slice(0, 7)) {
  const curMonth = state.today.slice(0, 7);
  const counts = range === 'day' || month === curMonth ? todayDrinks() : emptyDrinkCounts();
  if (range === 'day') return counts;
  for (const [date, day] of sheetCache.get(month.slice(0, 4))?.days || []) {
    if (!date.startsWith(month) || date === state.today) continue;
    for (const key of DRINK_KEYS) counts[key] += Number(day[key]) || 0;
  }
  return counts;
}
/** 本月统一堆（重力落地：大容器坐稳底层，单杯先填大容器身旁的空地，再一起往上叠；零悬空、无前后遮挡），各堆共用比例尺保证公平。 */
function bigDrinksHtml(counts, shown) {
  const BIG_RATIO = 1.75;
  const BIG_COLS = 2;
  const SMALL_COLS = 5;
  const SIDE_COLS = 2;
  const pileW = shown.length > 4 ? 116 : 148;
  const plan = shown.map(key => {
    const n = counts[key];
    const spec = DRINK_BIG[key];
    const bigN = Math.floor(n / spec.unit);
    const smallN = n % spec.unit;
    const fullPairs = Math.floor(bigN / BIG_COLS);
    const hasOddTop = bigN % BIG_COLS === 1;
    // 最顶一层只有一个大容器时，右半边空地先落地放小杯（每层 2 列、最多 2 层），剩下的小杯才落到最上方
    const sideCap = hasOddTop ? SIDE_COLS * 2 : 0;
    const sideN = Math.min(smallN, sideCap);
    const topN = smallN - sideN;
    const bigLayers = Math.ceil(bigN / BIG_COLS);
    const topLayers = Math.ceil(topN / SMALL_COLS);
    return { key, n, spec, bigN, smallN, fullPairs, hasOddTop, sideN, topN, bigLayers, topLayers };
  });
  let bigH = 66;
  for (const p of plan) {
    const topPart = p.topLayers ? (p.topLayers * 0.88 + 0.12) / BIG_RATIO : 0;
    const bigPart = p.bigLayers ? p.bigLayers * 0.86 + 0.14 : 0;
    const gapH = p.bigLayers && p.topLayers ? 0.1 : 0;
    const hFromH = 330 / Math.max(0.5, bigPart + gapH + topPart);
    const bigInRow = Math.min(BIG_COLS, p.bigN);
    const smallInRow = Math.min(SMALL_COLS, p.topN);
    const wBig = bigInRow ? pileW / (bigInRow * (46 / 56) * 0.94) : 999;
    const wSmall = smallInRow ? (pileW * BIG_RATIO) / ((smallInRow * 0.9 + 0.1) * 0.62) : 999;
    bigH = Math.min(bigH, hFromH, wBig, wSmall);
  }
  const bigW = bigH * (46 / 56);
  const smallH = bigH / BIG_RATIO;
  const smallW = smallH * 0.62;

  return `<div class="sheet-heaps">${plan.map((p, idx) => {
    const drink = drinkByKey(p.key);
    const items = [];
    for (let i = 0; i < p.bigN; i++) {
      const layer = Math.floor(i / BIG_COLS);
      const col = i % BIG_COLS;
      const oddRow = layer === p.bigLayers - 1 && p.hasOddTop;
      const inRow = oddRow ? 1 : Math.min(BIG_COLS, p.bigN - layer * BIG_COLS);
      const rowW = inRow * bigW * 0.92;
      // 如果这一层只有一个大容器且右边要落小杯，大容器靠左半边放稳，空出右边
      const x = oddRow && p.sideN > 0
        ? (pileW / 2 - bigW) / 2 + 4
        : (pileW - rowW) / 2 + col * bigW * 0.92 + ((i * 13) % 5 - 2);
      const bottom = layer * bigH * 0.86;
      const tilt = ((i * 19) % 9) - 4;
      const delay = idx * 40 + i * 28;
      items.push(`<svg class="is-big" data-heavy="1" viewBox="0 0 46 56" aria-hidden="true" style="left:${x.toFixed(1)}px;bottom:${bottom.toFixed(1)}px;width:${bigW.toFixed(1)}px;height:${bigH.toFixed(1)}px;rotate:${tilt}deg;--d:${delay}ms"><use href="#${p.spec.sym}"/></svg>`);
    }
    const art = cupArt(p.key);
    // 右侧空位重力落地小杯
    const oddFloor = p.fullPairs * bigH * 0.86;
    for (let i = 0; i < p.sideN; i++) {
      const layer = Math.floor(i / SIDE_COLS);
      const col = i % SIDE_COLS;
      const x = pileW / 2 + 6 + col * smallW * 0.95 + ((i * 17) % 3 - 1);
      const bottom = oddFloor + layer * smallH * 0.86;
      const tilt = ((i * 31) % 13) - 6;
      const delay = idx * 40 + p.bigN * 28 + i * 18;
      items.push(`<svg viewBox="0 0 25 40" aria-hidden="true" style="left:${x.toFixed(1)}px;bottom:${bottom.toFixed(1)}px;width:${smallW.toFixed(1)}px;height:${smallH.toFixed(1)}px;rotate:${tilt}deg;--d:${delay}ms">${art}</svg>`);
    }
    const baseTop = p.bigLayers ? (p.bigLayers - 1) * bigH * 0.86 + bigH * 0.96 : 0;
    for (let i = 0; i < p.topN; i++) {
      const layer = Math.floor(i / SMALL_COLS);
      const col = i % SMALL_COLS;
      const inRow = Math.min(SMALL_COLS, p.topN - layer * SMALL_COLS);
      const rowW = inRow * smallW * 0.9;
      const x = (pileW - rowW) / 2 + col * smallW * 0.9 + ((i * 17) % 5 - 2);
      const bottom = baseTop + layer * smallH * 0.88;
      const tilt = ((i * 31) % 13) - 6;
      const delay = idx * 40 + p.bigN * 28 + (p.sideN + i) * 18;
      items.push(`<svg viewBox="0 0 25 40" aria-hidden="true" style="left:${x.toFixed(1)}px;bottom:${bottom.toFixed(1)}px;width:${smallW.toFixed(1)}px;height:${smallH.toFixed(1)}px;rotate:${tilt}deg;--d:${delay}ms">${art}</svg>`);
    }
    const sideTop = p.sideN ? oddFloor + (Math.ceil(p.sideN / SIDE_COLS) - 1) * smallH * 0.86 + smallH : 0;
    const pileH = p.topLayers ? baseTop + (p.topLayers - 1) * smallH * 0.88 + smallH : Math.max(bigH, baseTop, sideTop);
    const [count, extra] = drinkStat(drink, p.n);
    return `<figure class="sheet-heap" style="--ink:${drink.ink}"><div class="heap-pile" style="width:${pileW}px;height:${pileH.toFixed(1)}px">${items.join('')}</div>`
      + `<figcaption aria-label="${drinkName(drink)}"><b>${count}</b>${extra ? `<small>${extra}</small>` : ''}</figcaption></figure>`;
  }).join('')}</div>`;
}
/**
 * 叠成一堆：各堆用同一个杯子大小，比得公平；最高的那堆放不下时一起缩小。
 * 每层错开半个、每个微微歪一点，像真的堆起来；歪多少按位置算，每次打开都是同一个样子。
 */
function heapsHtml(counts, empty, useBig = false) {
  const shown = DRINK_KEYS.filter(key => counts[key] > 0);
  if (!shown.length) return `<p class="sheet-empty">${empty}</p>`;
  if (useBig && shown.some(key => counts[key] >= DRINK_BIG[key].unit)) return bigDrinksHtml(counts, shown);
  const most = Math.max(...shown.map(key => counts[key]));
  let best = { cols: 1, h: 0 };
  for (let cols = 1; cols <= 30; cols++) {
    const layers = Math.ceil(most / cols);
    // 纸放大后（用户 11-30）：每堆高约 330、宽约 140；一个杯子最大 52 高。
    const h = Math.min(52, 330 / (layers * 0.9 + 0.1), (shown.length > 4 ? 116 : 140) / ((cols + 0.5) * 0.62));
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
      + `<figcaption aria-label="${drinkName(drink)}"><b>${count}</b>${extra ? `<small>${extra}</small>` : ''}</figcaption></figure>`;
  }).join('')}</div>`;
}
/**
 * 今年：每种一行，图标 + 12 根统计条 + 全年总数。
 * 各种饮品用同一个基准：这一年里最多的那一根（不论哪种、哪个月）顶满，其余都按它等比压缩；点一根条看那个月的数。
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
  if (!shown.length) return `<p class="sheet-empty">${sheetWord('emptyYear', { year })}</p>`;
  const now = thisYear ? Number(state.today.slice(5, 7)) : 13;
  // 藏起来的不算进基准；这一年只剩一种有记录时它不能藏（藏了就什么都看不到）。
  const hidden = key => hiddenDrinks?.has(key) && shown.some(other => other !== key && !hiddenDrinks.has(other));
  const open = shown.filter(key => !hidden(key));
  const most = Math.max(1, ...open.flatMap(key => totals[key]));
  const rows = shown.map((key, row) => {
    const drink = drinkByKey(key);
    const name = drinkName(drink);
    if (hidden(key)) {
      // 藏起来也占原来那么高：上下几行不挪位置，只是这一行空了、图标变淡。
      return `<div class="year-row is-hidden" style="--ink:${drink.ink}"><button type="button" class="year-toggle" data-drink="${key}" aria-pressed="true" aria-label="${sheetWord('showDrink', { name })}"><svg viewBox="0 0 25 40">${cupArt(key)}</svg></button><div class="year-bars" aria-hidden="true"></div><b></b></div>`;
    }
    const icon = open.length > 1
      ? `<button type="button" class="year-toggle" data-drink="${key}" aria-pressed="false" aria-label="${sheetWord('hideDrink', { name })}"><svg viewBox="0 0 25 40">${cupArt(key)}</svg></button>`
      : `<svg viewBox="0 0 25 40" aria-label="${name}">${cupArt(key)}</svg>`;
    const months = totals[key];
    const sum = months.reduce((a, b) => a + b, 0);
    const bars = months.map((n, i) => {
      if (!n) return '<span class="year-bar is-zero" aria-hidden="true"></span>';
      const count = drinkStat(drink, n)[0];
      return `<button type="button" class="year-bar${i + 1 === now ? ' is-now' : ''}" style="--h:${Math.max(0.04, n / most).toFixed(3)};--d:${row * 60 + i * 25}ms" data-count="${count}" aria-label="${sheetWord('drinkMonthBar', { month: sheetMonthName(i), name, count })}"></button>`;
    }).join('');
    return `<div class="year-row" style="--ink:${drink.ink}">${icon}<div class="year-bars">${bars}</div><b><small>${sheetWord('yearTotal')}</small>${drinkStat(drink, sum)[0]}</b></div>`;
  });
  const labels = Array.from({ length: 12 }, (_, i) => `<span class="${i + 1 === now ? 'is-now' : ''}">${i + 1}</span>`).join('');
  return `<div class="sheet-year">${rows.join('')}<div class="year-row year-months" aria-hidden="true"><i></i><div class="year-bars">${labels}</div><b></b></div></div>`;
}
let sheetHtml = '', sheetLocale = '';
// 同一页切语言时只换文字和可访问属性，保留统计条的键盘焦点、浮出的数和杯子堆。
function translateSheetChart(chart, html) {
  const selector = 'figcaption, .year-row > b, [aria-label]';
  const current = chart.querySelectorAll(selector);
  if (!current.length) return false;
  const next = document.createElement('div');
  next.innerHTML = html;
  const translated = next.querySelectorAll(selector);
  if (current.length !== translated.length || !Array.from(current).every((el, i) =>
    el.tagName === translated[i].tagName && el.getAttribute('class') === translated[i].getAttribute('class'))) return false;
  current.forEach((el, i) => {
    const source = translated[i];
    if (source.hasAttribute('aria-label')) el.setAttribute('aria-label', source.getAttribute('aria-label'));
    if (source.hasAttribute('data-count')) {
      el.dataset.count = source.dataset.count;
      const bubble = el.querySelector('.bar-count');
      if (bubble) bubble.textContent = source.dataset.count;
    }
    if (el.matches('figcaption, .year-row > b')) el.replaceChildren(...source.childNodes);
  });
  return true;
}
function setSheetChart(chart, html) {
  if (html === sheetHtml && chart.innerHTML) return;
  // 翻页和重新打开会清空 sheetHtml，仍使用原来的整页绘制。
  if (!sheetHtml || sheetLocale === NotePair.locale || !translateSheetChart(chart, html)) chart.innerHTML = html;
  sheetHtml = html;
  sheetLocale = NotePair.locale;
}
/** 已知有记录的年份（升序，不含未来年）。 */
function knownYears() {
  const now = state.today.slice(0, 4);
  return [...new Set([...(yearCache().get(now)?.years || []), now])].filter(item => item <= now).sort();
}
/** 某一年里所有有记录的月份（YYYY-MM 升序，不含未来月）。 */
function monthsInYear(year) {
  const curMonth = state.today.slice(0, 7);
  const set = new Set();
  const data = yearCache().get(year);
  if (data) {
    for (const [date, val] of data.days) {
      if (!date.startsWith(year)) continue;
      const m = date.slice(0, 7);
      if (m > curMonth) continue;
      if (sheetKind === 'keys' ? val > 0 : anyDrink(val)) set.add(m);
    }
  }
  if (year === state.today.slice(0, 4)) set.add(curMonth);
  return [...set].sort();
}
function fillDrinkSheet() {
  if (!state || !drinkSheet) return;
  const keys = sheetKind === 'keys';
  drinkSheet.setAttribute('aria-label', sheetWord(keys ? 'keys' : 'drinks'));
  for (const button of drinkSheet.querySelectorAll('[data-range]')) button.setAttribute('aria-pressed', String(button.dataset.range === sheetRange));
  const chart = document.getElementById('sheetChart');
  const title = document.getElementById('sheetSum');
  const prev = document.getElementById('sheetPrev');
  const next = document.getElementById('sheetNext');
  chart.dataset.range = sheetRange;
  const y = Number(state.today.slice(0, 4));
  prev.hidden = next.hidden = sheetRange === 'day';
  if (sheetRange === 'day') {
    title.textContent = dayLabel(new Date(state.today + 'T00:00:00Z'));
    setSheetChart(chart, keys ? fingerHeapHtml(rangeKeys('day'), KEYS_PER_FINGER.day, sheetWord('emptyDay')) : heapsHtml(rangeDrinks('day'), sheetWord('emptyDay')));
    return;
  }
  if (sheetRange === 'month') {
    const curMonth = state.today.slice(0, 7);
    const month = sheetMonth || curMonth;
    const yearStr = month.slice(0, 4);
    const months = monthsInYear(yearStr);
    const years = knownYears();
    prev.setAttribute('aria-label', sheetWord('prevMonth'));
    next.setAttribute('aria-label', sheetWord('nextMonth'));
    title.textContent = dayFormat(new Date(month + '-01T00:00:00Z'), { year: 'numeric', month: 'short' });
    prev.disabled = !months.some(item => item < month) && !years.some(item => item < yearStr);
    next.disabled = month >= curMonth;
    setSheetChart(chart, keys
      ? fingerHeapHtml(rangeKeys('month', month), KEYS_PER_FINGER.month, sheetWord('emptyMonth'), 'keyFingerGold')
      : heapsHtml(rangeDrinks('month', month), sheetWord('emptyMonth'), true));
    return;
  }
  const year = sheetYear || String(y);
  const data = yearCache().get(year) || { days: new Map(), years: [] };
  const years = (yearCache().get(String(y))?.years || []).filter(item => item <= String(y));
  prev.setAttribute('aria-label', sheetWord('prevYear'));
  next.setAttribute('aria-label', sheetWord('nextYear'));
  title.textContent = dayFormat(new Date(Date.UTC(Number(year), 0, 1)), { year: 'numeric' });
  prev.disabled = !years.some(item => item < year);
  next.disabled = year >= String(y);
  setSheetChart(chart, keys ? keyYearHtml(data, year) : yearHtml(data, year));
}
/** 往月：只在有记录的月份之间翻，跨年自动拉那一年的数据。 */
async function shiftSheetMonth(step) {
  const curMonth = state.today.slice(0, 7);
  const month = sheetMonth || curMonth;
  const yearStr = month.slice(0, 4);
  await loadSheetYear(yearStr);
  const months = monthsInYear(yearStr);
  const at = months.indexOf(month);
  let target = months[at + step];
  if (!target) {
    const years = knownYears();
    let yIdx = years.indexOf(yearStr) + step;
    while (yIdx >= 0 && yIdx < years.length) {
      const ny = years[yIdx];
      await loadSheetYear(ny);
      const list = monthsInYear(ny);
      if (list.length) { target = step < 0 ? list[list.length - 1] : list[0]; break; }
      yIdx += step;
    }
  }
  if (!target || target > curMonth) return;
  await turnSheet(() => { sheetMonth = target; fillDrinkSheet(); }, step > 0);
}
/** 往年：只在有记录的年份之间翻。 */
async function shiftSheetYear(step) {
  const now = state.today.slice(0, 4);
  const years = knownYears();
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
function strumRect(el, pile, zoom) {
  let box = strumBox.get(el);
  if (!box) {
    box = { x: parseFloat(el.style.left) || 0, b: parseFloat(el.style.bottom) || 0, w: parseFloat(el.style.width) || 0, h: parseFloat(el.style.height) || 0, flip: (el.style.scale || '').trim().startsWith('-') };
    strumBox.set(el, box);
  }
  const left = pile.left + box.x * zoom, bottom = pile.bottom - box.b * zoom;
  return { left, right: left + box.w * zoom, top: bottom - box.h * zoom, bottom, h: box.h, flip: box.flip };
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
  const heavy = el.dataset.heavy === '1';
  const tip = (heavy ? 0.55 : 1) * (rect.flip ? -dir : dir) * (12 + 22 * power);
  const hop = -(heavy ? 0.06 + 0.1 * power : 0.12 + 0.3 * power) * rect.h;
  el.animate([
    { transform: 'none' },
    { transform: `translateY(${hop.toFixed(1)}px) rotate(${tip.toFixed(1)}deg)`, offset: 0.24 },
    { transform: `rotate(${(-tip * 0.42).toFixed(1)}deg) scale(1.08, .9)`, offset: 0.52 },
    { transform: `rotate(${(tip * 0.16).toFixed(1)}deg) scale(.98, 1.03)`, offset: 0.76 },
    { transform: 'none' },
  ], { duration: Math.round((heavy ? 680 : 560) + 180 * power), easing: 'cubic-bezier(.25, .8, .35, 1)' });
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
  // 矮窗口里的统计纸会缩小，命中框与指针都使用屏幕上的尺寸。
  const zoom = drinkSheet.currentCSSZoom || 1;
  for (const pile of drinkSheet.querySelectorAll('.heap-pile')) {
    const box = pile.getBoundingClientRect();
    if (Math.max(prev.x, event.clientX) < box.left - 8 || Math.min(prev.x, event.clientX) > box.right + 8
      || Math.max(prev.y, event.clientY) < box.top - 8 || Math.min(prev.y, event.clientY) > box.bottom + 8) continue;
    for (const el of pile.children) {
      if (el.tagName.toLowerCase() !== 'svg') continue;
      const rect = strumRect(el, box, zoom);
      if (segmentHits(prev.x, prev.y, event.clientX, event.clientY, rect)) pluck(el, rect, dir, power, now);
    }
  }
}
async function openDrinkSheet(at, kind = 'drinks') {
  if (!state || !drinkSheet || !drinkSheet.hidden) return;
  sheetKind = kind;
  drinkSheet.setAttribute('aria-label', sheetWord(kind === 'keys' ? 'keys' : 'drinks'));
  sheetRange = 'day';
  sheetMonth = state.today.slice(0, 7);
  sheetYear = state.today.slice(0, 4);
  sheetCache.clear();
  keyCache.clear();
  sheetHtml = '';
  if (kind === 'keys') await loadKeysLocal();
  else loadHiddenDrinks();
  fillDrinkSheet();
  drinkSheet.hidden = false; drinkVeil.hidden = false;
  const box = drinkSheet.getBoundingClientRect();
  const zoom = drinkSheet.currentCSSZoom || 1;
  drinkSheet.style.transformOrigin = `${Math.round((at.clientX - box.left) / zoom)}px ${Math.round((at.clientY - box.top) / zoom)}px`;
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
  const zoom = drinkSheet.currentCSSZoom || 1;
  drinkSheet.style.transformOrigin = `${Math.round((home.left + home.width / 2 - box.left) / zoom)}px ${Math.round((home.top + home.height / 2 - box.top) / zoom)}px`;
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
    if (!range) return;
    if (!noMotion) range.animate([
      { scale: '.96 .84', translate: '0 2px' },
      { scale: '1.04 1.12', translate: '0 -1px', offset: .46 },
      { scale: '1', translate: '0 0' },
    ], { duration: 210, easing: 'ease-out' });
    if (range.dataset.range === sheetRange) return;
    const next = range.dataset.range;
    const forward = RANGES.indexOf(next) > RANGES.indexOf(sheetRange);
    // 纸签回弹时，整页跟着翻开。
    sheetRange = next;
    for (const button of drinkSheet.querySelectorAll('[data-range]')) button.setAttribute('aria-pressed', String(button.dataset.range === next));
    void turnSheet(() => fillDrinkSheet(), forward);
  });
  document.getElementById('sheetPrev').onclick = () => void (sheetRange === 'month' ? shiftSheetMonth(-1) : shiftSheetYear(-1));
  document.getElementById('sheetNext').onclick = () => void (sheetRange === 'month' ? shiftSheetMonth(1) : shiftSheetYear(1));
  drinkVeil.addEventListener('pointerdown', () => void closeDrinkSheet());
  document.addEventListener('keydown', event => { if (event.key === 'Escape' && !drinkSheet.hidden) void closeDrinkSheet(); });
  NotePair.onChange(() => { if (!drinkSheet.hidden) fillDrinkSheet(); });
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
    const jugSymbols = Object.entries(JUG_ARTS).map(([id, art]) => `<symbol id="${id}" viewBox="0 0 46 56">${art}</symbol>`).join('');
    document.body.insertAdjacentHTML('beforeend', `<svg width="0" height="0" style="position:absolute" aria-hidden="true">${jugSymbols}</svg>`);
    shelfStats.innerHTML = sheetIcon(cupArt('water'));
    kitSource(shelfStats, {
      ghostClass: 'kit-ghost--sheet', paper: () => '#fbf8f1',
      drop: at => { setShelf(false); void openDrinkSheet(at); },
    });
  }
  if (drawer && shelfKeys) {
    document.body.insertAdjacentHTML('beforeend', `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><symbol id="keyFinger" viewBox="0 0 25 40">${FINGER_ART}</symbol><symbol id="keyFingerGold" viewBox="0 0 25 40">${GOLD_FINGER_ART}</symbol><symbol id="keyFingerDiamond" viewBox="0 0 25 40">${DIAMOND_FINGER_ART}</symbol></svg>`);
    shelfKeys.innerHTML = sheetIcon(FINGER_ART);
    kitSource(shelfKeys, {
      ghostClass: 'kit-ghost--sheet', paper: () => '#fbf8f1',
      drop: at => { setShelf(false); void openDrinkSheet(at, 'keys'); },
    });
  }
  // 第三排：知识库图标和收纳盒并排；拖出窗口即覆盖全电脑桌面预览并放置。
  const shelfKb = document.getElementById('shelfKb');
  if (drawer && shelfKb) {
    desktopPullSource(shelfKb, {
      kind: 'kb',
      fallback: at => api.openKb?.({ x: at.clientX, y: at.clientY }),
    });
  }
  const shelfPhotos = document.getElementById('shelfPhotos');
  if (drawer && shelfPhotos) {
    desktopPullSource(shelfPhotos, {
      kind: 'photos',
      fallback: at => api.openPhotos?.({ x: at.clientX, y: at.clientY }),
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
  const kitSketchBtn = document.getElementById('kitSketch');
  if (kitSketchBtn) {
    kitSource(kitSketchBtn, {
      ghostClass: 'kit-ghost--sketch', paper: () => SKETCH_COLOR,
      previewSize: () => DoodleTemplates.blankSize(boardWidth(), viewport.clientHeight),
      drop: at => { void addNote({ ...boardPointAt(at), color: SKETCH_COLOR }); },
    });
  }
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
