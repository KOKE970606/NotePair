/* 小镇窗口与桌面贴共用的页面。带 ?note=<id> 打开的是一张桌面贴，否则是小镇画板。 */
const api = window.doubearTown;
// 下面几样固定值和桌面主进程的 note-kinds.cjs、主机的 notes.ts 一样，note-kinds.test.cjs 逐项对比。
const COLORS = ['#fff0ad', '#f8dce1', '#dfead6', '#e4dff3', '#dcecf4'];
// 画板胶带：颜色取自这组胶带色的便利贴记录，画成固定大小的一条彩色胶带，用来给一片区域写个标签。
const TAPE_COLORS = ['#f2a98f', '#9cc5a1', '#f3cf6b', '#9db9dc', '#d7a6c9', '#f3e6cf', '#f7d5dc', '#d3e4f1'];
const isTape = item => !!item && TAPE_COLORS.includes(item.color);
// 数据仍沿用现有八种颜色，胶带卷、拖动预览、色板和纸面统一使用主题显示色。
function paperTint(color) {
  const index = TAPE_COLORS.indexOf(color);
  return index < 0 ? color : `var(--ll-tape-${index + 1}, ${color})`;
}
// 饮品：每一种是一条便利贴记录，靠各自专门的颜色认出来；正文只存每杯的时间（一行一个「HH:MM」），纸上只画杯子。
const WATER_COLOR = '#cfe8f4';
const COFFEE_COLOR = '#e6d3bf';
const MILK_COLOR = '#f4efe4';
const TEA_COLOR = '#ecd9bd';
const DRINK_COLORS = [WATER_COLOR, COFFEE_COLOR, MILK_COLOR, TEA_COLOR];
const isDrink = item => !!item && DRINK_COLORS.includes(item.color);
const SKETCH_COLOR = '#ffffff';
const SKETCH_SIZE = { width: 672, height: 716 };
const isSketch = item => !!item && item.color === SKETCH_COLOR;
/** 星的编号。 */
const STAR_KEY = /^[a-z0-9]{4,16}$/;
// 喝水：一瓶 200ml，一排 10 瓶是一天的 2L；超过 2.5L（第 13 瓶起）新长的瓶子小一点、淡一点。
const WATER = { cupMl: 200, goal: 10, softFrom: 12 };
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
const status = document.getElementById('status');
let reusingHistory = false;
const dateStyle = new Intl.DateTimeFormat('zh-CN', { timeZone: 'UTC', month: 'long', day: 'numeric' });
const weekdayStyle = new Intl.DateTimeFormat('zh-CN', { timeZone: 'UTC', weekday: 'long' });
let state = null;
let selected = null;
let pendingFocus = null;
let photoSettingsId = null;
let photoCardModule;
const composingPhotoInputs = new Set();
const pendingImages = new Map();
let gesture = null;
let scrollFrame = 0;
let saveMessageTimer;
const nodes = new Map();
if (floatId) document.body.classList.add('floating');
/** 把画板位置再报一次给主进程（抽屉开关、换天时知识库图标挪了位置）。小镇窗口里才有。 */
let reportBoard = () => {};
/** 知识库收回时飞回哪里：抽屉开着是知识库图标，收着是日期下面的小抽屉；都看不见就不报。 */
function kbHomeTarget() {
  const kbIcon = document.getElementById('shelfKb');
  const pull = document.getElementById('drawerPull');
  for (const el of [kbIcon, pull]) {
    if (!el || el.closest('[hidden]')) continue;
    const r = el.getBoundingClientRect();
    if (r.width && r.height) return el;
  }
  return null;
}
function kbHomeSpot() {
  const r = kbHomeTarget()?.getBoundingClientRect();
  return r ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null;
}
/** 知识库钻回来了：知识库图标（或小抽屉）弹一下，像被塞进去了。 */
function catchKb() {
  const el = kbHomeTarget();
  if (!el || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  el.animate([
    { transform: 'none' }, { transform: 'translateY(2px) scale(1.18, .82)' },
    { transform: 'translateY(-3px) scale(.94, 1.08) rotate(-4deg)' }, { transform: 'none' },
  ], { duration: 420, easing: 'cubic-bezier(.3, 1.4, .5, 1)' });
}
if (town) {
  document.body.classList.add('town');
  document.title = '手账熊';
  document.getElementById('townScene').hidden = false;
  document.getElementById('openDailyReview').onclick = () => void openDailyReview();
  document.getElementById('backToToday').onclick = () => { if (state) api.view(state.today); };
  // 交给主进程的是画板本身的原点和宽度：两边的空白不算画板，主进程换算落点时不用再管它。
  const report = () => {
    const { x, y, width, height } = viewport.getBoundingClientRect();
    const side = townSide();
    api.reportViewport({ x: x + side, y, width: width - side * 2, height, side, scrollLeft: viewport.scrollLeft, scrollTop: viewport.scrollTop, kbHome: kbHomeSpot() });
  };
  reportBoard = report;
  new ResizeObserver(report).observe(viewport);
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
/** 表格：虚线格子，横向放不下时在自己的框里滚。 */
function reviewTable(write, parent, { columns, rows }) {
  const scroller = write('div', '', parent);
  scroller.className = 'review-table';
  const table = write('table', '', scroller);
  table.className = 'paper-table';
  table.style.minWidth = columns.length * 70 + 'px';
  const header = write('tr', '', write('thead', '', table));
  for (const column of columns) write('th', column, header).scope = 'col';
  const body = write('tbody', '', table);
  for (const values of rows) {
    const row = write('tr', '', body);
    for (const value of values) write('td', value, row);
  }
}
function reviewFlow(write, parent, steps) {
  const chain = write('ol', '', parent);
  chain.className = 'review-chain';
  chain.setAttribute('aria-label', '先后');
  for (const step of steps) write('span', step, write('li', '', chain));
}
// 主题里各条的先后：定下来的在前，做完的放最后。
const MINUTES_ORDER = { decision: 0, memo: 1, fact: 2, done: 3 };
/**
 * 纪要式整理：最上面一张「还挂着的」小便签，下面单栏按主题分点。
 * 每条只出现一次：还要做的只在上面，不再在主题里重复；主题标题就是那段小胶带，只是标题，点了不做什么。
 */
/**
 * 整理卡上「还挂着的」那张小便签：和便利贴一样，右上角一个「⋯」，里面「带到今天」。
 * 点了整块变成今天的一张新贴：第一行写是哪天还挂着的，下面每条一行 ☐。不新增动作、不记来源。
 */
function carryMenu(block, texts, date) {
  if (!texts.length || !state?.accountEditable) return;
  const tools = document.createElement('div'); tools.className = 'tools';
  const menu = document.createElement('div'); menu.className = 'more-menu'; menu.setAttribute('role', 'menu');
  const entry = iconButton('reuse', '带到今天', () => { closeMenus(); void carryToToday(texts, date, block); }, 'menu-item');
  entry.setAttribute('role', 'menuitem');
  entry.insertAdjacentHTML('beforeend', '<span>带到今天</span>');
  menu.append(entry);
  const more = iconButton('more', '更多', () => {
    const open = !block.classList.contains('menu-open');
    closeMenus();
    block.classList.toggle('menu-open', open);
  }, 'more');
  more.setAttribute('aria-haspopup', 'menu');
  tools.append(more, menu);
  block.append(tools);
}
let carriedCount = 0;
let carriedDay = '';
const carriedKeys = new Set();

function syncBackToToday(next = state) {
  const button = document.getElementById('backToToday');
  if (!button) return;
  button.hidden = !next?.accountName || !isHistory();
  if (carriedCount > 0) button.innerHTML = `回到今日<span class="carry-badge">+${carriedCount}</span>`;
  else button.textContent = '回到今日';
}

function markCarried(el, key) {
  if (!el || !key || !carriedKeys.has(key)) return;
  if (el.querySelector('.carry-stamp')) return;
  const stamp = document.createElement('span');
  stamp.className = 'carry-stamp';
  stamp.setAttribute('aria-hidden', 'true');
  stamp.textContent = '已带去今天';
  el.append(stamp);
}

/**
 * 带到今天成功后：不强切回今天，就地盖轻印 + 纸旁轻飘「熊叼去今天啦～」+ 揭一张同色小纸飞向「回到今日」。
 * 整理卡弹窗里触发时把飞纸和飘字挂在 dialog 里，保证在 top-layer 上不被遮挡。
 */
function celebrateCarry(sourceEl, { color = '#fff0ad', key = '', container = null, fly = true } = {}) {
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
    floatText.textContent = '熊叼去今天啦～';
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
  flyer.style.setProperty('--paper', color || '#fff0ad');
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

async function carryToToday(texts, date, block) {
  if (!state) return;
  const dialog = document.getElementById('dailyReview');
  const text = [`❖ ${date === state.today ? '今天' : `${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日`}还挂着的`, ...texts.map(line => `☐ ${line}`)].join('\n');
  const body = JSON.stringify({ version: 2, text, marks: { v: 1, hl: {} }, images: [] });
  if (state.viewDate !== state.today) {
    // 留在当前过去这一天，不关整理卡、不强切回今天（用户 12-05）。
    const created = await api.add({ body, toToday: true }).catch(() => null);
    if (!created) { announce('没能带到今天，请再试一次'); return; }
    celebrateCarry(block, { color: '#fff0ad', key: `review:${date}`, container: dialog.open ? dialog : null, fly: true });
    return;
  }
  if (dialog.open) dialog.close();
  await addNote(undefined, body);
}
// 涂鸦板缩略图由当前账号当天的本地原件绘制，模型只提供整理结果，不决定跳转目标。
function reviewDoodles(review, write, date) {
  if (!Array.isArray(review.sketchIds)) return;
  const sources = new Set(review.sketchIds);
  const originals = state.items.filter(item => sources.has(item.id) && isSketch(item));
  if (!originals.length) return;
  const pile = write('div', '');
  pile.className = 'review-doodles';
  for (const item of originals) {
    const jump = write('button', '', pile);
    jump.type = 'button';
    jump.className = 'review-doodle';
    const sheet = parseSketchBody(item.body);
    const caption = sheet.title + '  ·  看涂鸦板 ↗';
    jump.setAttribute('aria-label', caption);
    // 只生成看得清的几张预览，其余保留直达原板的标题。
    if (pile.childElementCount <= 4) {
      try {
        const svg = mountSketchEditor(document.createElement('div'), { ...item, id: 'review-' + item.id }, true);
        svg.querySelectorAll('.doodle-add').forEach(el => el.remove());
        svg.setAttribute('aria-hidden', 'true');
        jump.append(svg);
        const box = svg.querySelector('.sketch-viewport').getBBox();
        if (box.width && box.height) svg.setAttribute('viewBox', [box.x - 6, box.y - 6, box.width + 12, box.height + 12].join(' '));
      } catch { jump.replaceChildren(); }
    }
    write('span', caption, jump);
    jump.onclick = () => {
      if (state?.viewDate !== date) return;
      document.getElementById('dailyReview').close();
      if (state.detached.includes(item.id)) api.reveal(item.id);
      else {
        select(item.id);
        nodes.get(item.id)?.scrollIntoView({ block: 'center', inline: 'nearest' });
      }
    };
  }
}
function renderMinutes({ review, structure, write, date }) {
  const { topics } = structure;
  const open = topics.flatMap(topic => topic.items.filter(item => item.kind === 'todo').map(item => ({ ...item, topic: topic.title })));
  const sheet = write('div', '');
  sheet.className = 'review-minutes';
  const titles = new Set();
  for (const topic of topics) {
    const items = topic.items.filter(item => item.kind !== 'todo')
      .sort((a, b) => (MINUTES_ORDER[a.kind] ?? 2) - (MINUTES_ORDER[b.kind] ?? 2));
    if (!items.length && !topic.flow && !topic.table) continue;
    const section = write('section', '', sheet);
    if (topic.title) {
      titles.add(topic.title);
      write('span', topic.title, write('h4', '', section));
    }
    if (topic.flow) reviewFlow(write, section, topic.flow);
    if (items.length) {
      const list = write('ul', '', section);
      for (const item of items) {
        const row = write('li', item.text, list);
        row.className = `is-${item.kind}`;
        if (item.kind === 'memo') memoStar(row, date, item.text, review.kbMemos?.[item.text]);
      }
    }
    if (topic.table) reviewTable(write, section, topic.table);
  }
  if (open.length) {
    const block = write('section', '');
    block.className = 'review-open';
    write('h3', '还挂着的', block);
    const list = write('ul', '', block);
    for (const item of open) {
      const row = write('li', item.text, list);
      row.className = 'is-todo';
      if (item.topic) write('small', item.topic, row);
    }
    carryMenu(block, open.map(item => item.text), date);
    markCarried(block, `review:${date}`);
  }
  // 主题词里没当标题用过的，才在最后排一排小胶带。
  const rest = (structure.tags ?? []).filter(label => label && !titles.has(label));
  if (rest.length) {
    const tags = write('div', '');
    tags.className = 'review-tags';
    for (const label of rest) write('span', label, tags);
  }
}
let reviewRequest = 0;
let reviewRerun = null;
/**
 * 整理卡上的话：轻一点、像身边的人随口说一句；不催、不夸、不评价。
 * 第一项是今天的说法，第二项是过去某天的说法；只有一种说法的两处一样。
 */
const REVIEW_WORDS = {
  reading: ['翻一下今天的整理…', '翻一下这一天的整理…'],
  running: ['正在把今天写下的翻一遍，稍等一下…', '正在把这一天的纸再翻一遍，稍等一下…'],
  pending: ['今天的纸还没理过。', '这一天的纸还没理过。'],
  queued: ['这一天正在后台慢慢理，过一会儿再来看看。', '这一天正在后台慢慢理，过一会儿再来看看。'],
  empty: ['今天还空着，没有要理的。', '这一天是空白的，没有要理的。'],
  unconfigured: ['主机还没接上模型，暂时理不了。', '主机还没接上模型，暂时理不了。'],
  failed: ['这次没理出来，过一会儿再试试。', '这次没理出来，过一会儿再试试。'],
  unsynced: ['还有几张纸没传到主机，等它们到了再理。', '还有几张纸没传到主机，等它们到了再理。'],
  stale: ['已经到第二天了，回到今日再理。', '已经到第二天了，回到今日再理。'],
  offline: ['暂时连不上主机，原稿照常能看。', '暂时连不上主机，原稿照常能看。'],
  kept: ['这次没理出来，原来那份还在。', '这次没理出来，原来那份还在。'],
};
// 没整理时卡上那段胶带写什么、点了做什么；没写的状态不给胶带。
const REVIEW_ASK = { pending: ['帮我理一理', true], failed: ['再试一次', true], unsynced: ['再试一次', true], offline: ['再试一次', true], queued: ['再看一眼', false] };
/**
 * 整理卡：拉出来只读已有的整理，不自动整理；只有跨日时后台会自己理一次，其余都由他自己点。
 * 关闭旁边的小图标是「再理一次」：先出新的，成功了才换掉旧的。
 */
async function openDailyReview(run = false) {
  const date = state?.viewDate;
  if (!date || !isHistory() || !kbVisible()) return;
  const request = ++reviewRequest;
  const past = isHistory() ? 1 : 0;
  const words = key => REVIEW_WORDS[key][past];
  const action = document.getElementById('openDailyReview');
  const dialog = document.getElementById('dailyReview');
  const content = document.getElementById('dailyReviewBody');
  if (!reviewRerun) {
    reviewRerun = iconButton('redo', '再理一次', () => void openDailyReview(true), 'review-rerun');
    dialog.querySelector('form').prepend(reviewRerun);
  }
  const write = (tag, value, parent = content) => {
    const element = document.createElement(tag);
    element.textContent = value;
    parent.append(element);
    return element;
  };
  // 标题里写明是哪一天，免得把过去某天的整理当成今天的。
  document.getElementById('dailyReviewTitle').textContent = past
    ? `${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日这一天` : '今天到现在';
  content.replaceChildren();
  write('p', words(run ? 'running' : 'reading')).className = 'review-wait';
  reviewRerun.hidden = true;
  if (run) action.disabled = true;
  if (!dialog.open) dialog.showModal();
  let review = await api.review(date, run).catch(() => null);
  let kept = '';
  if (run && review?.status !== 'ready' && request === reviewRequest) {
    // 没理出来：原来那份还在就照旧摆着，上面夹一张小纸条说一声。
    const old = await api.review(date, false).catch(() => null);
    if (old?.status === 'ready') {
      kept = review && review.status !== 'failed' ? REVIEW_WORDS[review.status]?.[past] ?? words('kept') : words('kept');
      review = old;
    }
  }
  if (request === reviewRequest) action.disabled = false;
  if (request !== reviewRequest || !dialog.open || state?.viewDate !== date) return;
  content.replaceChildren();
  if (review?.status !== 'ready') {
    const status = !review ? 'offline' : review.status === 'running' ? 'queued' : REVIEW_WORDS[review.status] ? review.status : 'pending';
    if (state.solo && !state.aiReady && !['offline', 'empty'].includes(status)) {
      write('p', '纸条已经收好了。想让熊帮忙整理，先选一个模型吧。').className = 'review-wait';
      const button = write('button', '配置 AI');
      button.type = 'button';
      button.className = 'review-ask';
      button.onclick = () => { dialog.close(); api.exit(); };
      return;
    }
    write('p', words(status)).className = 'review-wait';
    const ask = REVIEW_ASK[status];
    if (ask && !(status === 'pending' && run)) {
      const button = write('button', ask[0]);
      button.type = 'button';
      button.className = 'review-ask';
      button.onclick = () => void openDailyReview(ask[1]);
    }
    return;
  }
  reviewRerun.hidden = false;
  if (kept) write('p', kept).className = 'review-slip';
  const { summary, structure = {} } = review.result;
  const stamp = review.capturedAt ? new Intl.DateTimeFormat('zh-CN', {
    timeZone: state.timezone || 'Asia/Singapore', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(new Date(review.capturedAt)) : '';
  const weekday = '日一二三四五六'[new Date(date + 'T00:00:00Z').getUTCDay()];
  write('p', date + '  ·  星期' + weekday + (stamp ? '  ·  截至 ' + stamp : '')).className = 'review-date';
  if (summary && structure.topics?.length) write('p', summary).className = 'review-summary';
  reviewDoodles(review, write, date);
  content.scrollTop = 0;
  // 纪要式整理（按主题分点）走新的排法；以前存下的整理仍按原来的样子显示。
  if (structure.topics?.length) renderMinutes({ review, structure, write, date });
  else {
    if (summary) write('p', summary).className = 'review-overview';
    const points = structure.points?.map(point => point.text);
    // 先看到的只有三样：一两句话的今天、几条线头、主题小胶带。步骤和对比有才出现，默认收着。
    const threads = write('div', '');
    threads.className = 'review-threads';
    const listInto = (title, values, variant) => {
      if (!values?.length) return;
      const section = write('section', '', threads);
      section.className = `review-block ${variant}`;
      write('h3', title, section);
      const list = write('ul', '', section);
      for (const text of values) write('li', text, list);
    };
    listInto('还挂着的', structure.todos, 'review-todos');
    const todos = threads.querySelector('.review-todos');
    if (todos) carryMenu(todos, structure.todos, date);
    listInto('定下来的', points, 'review-decisions');
    listInto('想记住的', structure.memories?.filter(text => !structure.todos?.includes(text)), 'review-memories');
    for (const row of threads.querySelectorAll('.review-memories li')) memoStar(row, date, row.textContent, review.kbMemos?.[row.textContent]);
    if (!threads.childElementCount) threads.remove();
    const topics = structure.sections ?? [];
    if (topics.length) {
      const grid = write('div', '');
      grid.className = 'review-topics';
      for (const topic of topics) {
        const panel = write('section', '', grid);
        if (topic.title) write('h4', topic.title, panel);
        if (topic.text) write('p', topic.text, panel);
      }
    }
    const hasMore = structure.flows?.length || structure.flow || structure.comparisons?.length;
    const more = hasMore ? write('details', '') : null;
    if (more) { more.className = 'review-more'; write('summary', '步骤和对比', more); }
    if (structure.flows?.length) {
      for (const flow of structure.flows) {
        write('h4', flow.title, more);
        reviewFlow(write, more, flow.steps);
      }
    } else if (structure.flow) {
      write('p', structure.flow, more);
    }
    for (const comparison of structure.comparisons ?? []) {
      write('h4', comparison.title, more);
      reviewTable(write, more, comparison);
    }
    const labels = (structure.tags ?? []).filter(Boolean);
    if (labels.length) {
      const tags = write('div', '');
      tags.className = 'review-tags';
      for (const label of labels) write('span', label, tags);
    }
  }
}

/**
 * 小镇翻到原件那一天，选中那张原件。「⋯」里的「来源」0.3 去掉了（用户 11-20）；
 * 留着给主线知识库里每条的「原文」用。
 */
async function openOriginal(entry) {
  const next = await api.openOriginal({ date: entry.date }).catch(() => null);
  if (next) render(next);
  if (!next || next.viewDate !== entry.date) { announce('暂时无法打开这天的原件'); return; }
  if (!entry.noteId) return;
  const item = next.items.find(item => item.id === entry.noteId);
  if (!item) { announce('这张原件已变更或无法打开'); return; }
  select(item.id);
  nodes.get(item.id)?.scrollIntoView({ block: 'center', inline: 'nearest' });
  if (entry.revision && item.revision !== entry.revision) announce(`原件已更新，当前为第 ${item.revision} 版`);
}

async function reuseHistory(id, floating = false) {
  if (reusingHistory) return;
  reusingHistory = true;
  try {
    const result = await api.reuseHistory({ id, floating });
    if (!result?.ok) { announce(result?.error || '暂时无法复制原件'); return; }
    if (result.show && !floating) {
      render(await api.get());
      nodes.get(result.note?.id)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      if (result.note) focusEditor(result.note.id);
    } else {
      const color = state?.items?.find(item => item.id === id)?.color || '#fff0ad';
      celebrateCarry(nodes.get(id), { color, key: id, fly: !floating });
    }
  } catch { announce('暂时无法复制原件，请重试'); }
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
    api.patch({ id, x, y });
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
  if (pendingImages.has(id)) { announce('图片正在保存，请稍等'); return; }
  sketchEditors.get(id)?.flush?.();
  api.feel?.().then(next => { if (next?.tear) tearFeel = next.tear; }, () => {});
  if (selected === id) select(null);
  const w = node.offsetWidth, h = node.offsetHeight;
  // 一条从上到下的锯齿撕裂线。
  const steps = Math.max(5, Math.round(h / 34));
  const base = w * (0.38 + Math.random() * 0.24);
  const line = Array.from({ length: steps + 1 }, (_, i) => [
    Math.max(8, Math.min(w - 8, base + (i % 2 ? 1 : -1) * (5 + Math.random() * 9) + (Math.random() - 0.5) * 6)), h * i / steps,
  ]);
  const polygon = points => `polygon(${points.map(([x, y]) => `${x.toFixed(1)}px ${y.toFixed(1)}px`).join(',')})`;
  const shapes = [[[0, 0], ...line, [0, h]], [[w, 0], ...line, [w, h]]];
  const duration = still ? 1 : tearFeel.ms;
  const motions = [];
  const halves = shapes.map((shape, index) => {
    const half = node.cloneNode(true);
    half.classList.remove('is-selected'); half.classList.add('tear-half'); half.inert = true;
    half.removeAttribute('data-id');
    half.style.clipPath = polygon(shape);
    board.append(half);
    const side = index ? 1 : -1;
    motions.push(half.animate([
      { transform: 'none', opacity: 1 },
      { transform: `translate(${side * 5}px, 1px) rotate(${side * 1.6}deg)`, opacity: 1, offset: 0.22, easing: 'cubic-bezier(.5, 0, .9, .5)' },
      { transform: `translate(${side * (16 + Math.random() * 10)}px, ${54 + Math.random() * 30}px) rotate(${side * (8 + Math.random() * 5)}deg)`, opacity: 0 },
    ], { duration, fill: 'forwards' }));
    return half;
  });
  node.classList.add('is-torn');
  // 纸屑沿撕裂线掉下来，落成一小堆；这一堆就是撤销入口。
  const pile = document.createElement('button');
  pile.type = 'button';
  pile.className = `tear-pile${isSketch(item) ? ' is-sketch-pile' : ''}`;
  pile.setAttribute('aria-label', item.kind === 'photo' ? '撤销删除相纸' : isSketch(item) ? '撤销删除涂鸦板' : '撤销删除便利贴');
  let pileLeft = node.offsetLeft + line[Math.floor(steps / 2)][0] - 34;
  let pileTop = node.offsetTop + h - 46;
  if (floatId) {
    pileLeft = Math.max(node.offsetLeft, Math.min(Math.max(node.offsetLeft, node.offsetLeft + w - 68), pileLeft));
    pileTop = Math.max(node.offsetTop, Math.min(Math.max(node.offsetTop, node.offsetTop + h - 46), pileTop));
  }
  pile.style.left = `${pileLeft}px`;
  pile.style.top = `${pileTop}px`;
  pile.style.setProperty('--paper', item.kind === 'photo' ? '#fffdf7' : paperTint(item.color));
  for (let i = 0; i < tearFeel.scraps; i++) {
    const scrap = document.createElement('i');
    const size = 7 + Math.random() * 8;
    const x = 8 + Math.random() * 44, y = 14 + Math.random() * 18, turn = Math.random() * 360;
    scrap.style.cssText = `left:${x}px;top:${y}px;width:${size}px;height:${size * (0.6 + Math.random() * 0.5)}px;transform:rotate(${turn}deg);`;
    scrap.style.clipPath = polygon([[0, size * 0.2], [size * 0.5, 0], [size, size * 0.3], [size * 0.8, size], [size * 0.15, size * 0.8]]);
    pile.append(scrap);
    motions.push(scrap.animate([
      { transform: `translate(${(Math.random() - 0.5) * 30}px, ${-(h * (0.25 + Math.random() * 0.6))}px) rotate(${turn - 160}deg)`, opacity: 0 },
      { opacity: 1, offset: 0.2 },
      { transform: `rotate(${turn}deg)`, opacity: 1 },
    ], { duration: duration * (0.75 + Math.random() * 0.4), easing: 'cubic-bezier(.4, 0, .7, 1)', fill: 'backwards' }));
  }
  pile.onclick = () => mendTorn(id);
  pile.addEventListener('pointerdown', event => event.stopPropagation());
  board.append(pile);
  // 浮窗撕开后立刻把纸屑堆以外的透明区域穿透回桌面。
  window.syncFloatPass?.(true);
  const entry = { node, halves, motions, pile, kind: item.kind, formal: !!item.formal, timer: setTimeout(() => commitTorn(id), tearFeel.undoMs) };
  torn.set(id, entry);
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

function announce(message) {
  status.textContent = message;
  clearTimeout(saveMessageTimer);
  saveMessageTimer = setTimeout(() => { if (!state?.error) status.textContent = ''; }, 3200);
}
function isHistory() { return state && state.viewDate !== state.today && !floatId; }
const kbVisible = (next = state) => !(next?.solo && !next?.aiReady);
function select(id) {
  selected = id;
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
  more: '<circle class="dot" cx="5" cy="12.4" r="1.75"/><circle class="dot" cx="11.4" cy="11.6" r="1.6"/><circle class="dot" cx="17.8" cy="12.2" r="1.85"/>',
  fold: '<path d="M3.6 4 19.4 3.5 19.9 12.2 3.8 12.8Z"/><path class="shade" d="M3.8 12.8 19.9 12.2 19.2 19 4.5 19.5Z" stroke-dasharray="2 1.6"/><path class="red" d="M11.6 15.6V9.2M9 11.6l2.6-2.7 2.6 2.7"/>',
  unfold: '<path d="M4.5 5 18.8 4.4 19.4 18.6 4 19.2Z"/>',
  resize: '<path class="line" d="M20 9.5 9.6 19.8M20.2 15.4 15.4 20.2"/>',
  reuse: '<path d="M4.4 4.6 15 4 15.6 19.6 4 20Z"/><path class="red" d="M9.8 8.4v7.2M6.2 12h7.2"/>',
  tear: '<path d="M4.2 4.4 19.4 3.8 19.8 11 16.8 12.6 14 10.8 11 13 8.2 11 6 12.8 4.2 11.6Z"/><path d="M4.4 14.8 6.2 16 8.4 14.2 11.2 16.2 14.2 14 17 15.8 19.8 14.4 20 20 4.6 20.4Z"/><path class="red" d="M6 12.8 8.2 11 11 13 14 10.8 16.8 12.6"/>',
  original: '<path d="M3.8 5.2 20 4.6 20.4 19 4.2 19.6Z"/><path class="line" d="M5.6 17.2 10.2 11.6 13.4 15 15.6 12.8 18.6 17"/><circle class="dot" cx="15.6" cy="8.6" r="1.4"/>',
  frame: '<path d="M5.4 3.6 18.6 3.4 19 20.4 5 20.6Z"/><path class="shade" d="M7.6 5.8 16.4 5.6 16.6 15.2 7.6 15.4Z"/><path class="tape" d="M9.2 2.4 15 2.2 15 4.8 9.2 5Z"/>',
  rotate: '<path class="line" d="M18.6 13.4A7 7 0 1 1 15.8 6.6"/><path class="red" d="M13.4 4.4 16.4 6.4 14.4 9.4"/>',
  // 复制：后面一张浅色的纸，前面一张带字的，像复写纸揭下来一张。
  star: '<path class="gold" d="M12 2.4 14.7 8.5 21.2 9.1 16.2 13.5 17.8 20.1 12 16.6 6.2 20 7.8 13.6 2.8 9.2 9.3 8.4Z"/>',
  unstar: '<path class="gold" d="M12 2.4 14.7 8.5 21.2 9.1 16.2 13.5 17.8 20.1 12 16.6 6.2 20 7.8 13.6 2.8 9.2 9.3 8.4Z"/><path class="red" d="M4.2 19.6 19.8 4.6"/>',
  copy: '<path class="shade" d="M4.4 3.8 14.8 3.4 15.2 15.8 4.8 16.2Z"/><path d="M8.6 7.6 19.4 7.2 19.8 20.4 9 20.8Z"/><path class="line" d="M11.4 11.4h5.4M11.6 14.2h4.6M11.6 17h3.4"/>',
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
// 窗口里用手绘熊头收回，抱铅笔的熊只用于接笔。
const BEAR_HEAD = '../assets/looseleaf/doodle/stamp-bear.png';
function icon(name) {
  if (name === 'bear-pencil') return '<img class="ink ink-sticker" src="../assets/looseleaf/doodle/bear-pencil.png" alt="" draggable="false" aria-hidden="true">';
  if (name === 'bear') return `<img class="ink ink-sticker" src="${BEAR_HEAD}" alt="" draggable="false" aria-hidden="true">`;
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
/** 整张那颗星的编号（marks.starNote）；没打是空。 */
function starNoteKeyOf(item) {
  if (item?.kind !== 'note' || item.formatVersion !== 2 || typeof item.body !== 'string') return '';
  try { const key = JSON.parse(item.body)?.marks?.starNote; return typeof key === 'string' && STAR_KEY.test(key) ? key : ''; } catch { return ''; }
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
    star.setAttribute('aria-label', value === 'sent' ? '已经寄进知识库' : value === 'queued' ? '等着寄进知识库' : '寄进知识库');
  };
  set(status);
  star.onclick = async () => {
    star.disabled = true;
    const result = await api.kbMemo?.({ date, text }).catch(() => null);
    if (result?.ok) set('queued');
    else { star.disabled = false; announce(result?.error || '没寄成，过一会儿再点'); }
  };
  row.append(star);
}
/** 整张打了星没有：看正文里的 marks.starNote。 */
function starNoteOf(item) {
  if (item?.kind !== 'note' || item.formatVersion !== 2 || typeof item.body !== 'string') return false;
  try { const key = JSON.parse(item.body)?.marks?.starNote; return typeof key === 'string' && key.length > 0; } catch { return false; }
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
  const starred = !isSketch(item) && starNoteOf(item);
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
  if (!isSketch(item)) {
    const noteKey = starNoteKeyOf(item);
    if (noteKey) node.dataset.starNote = noteKey; else delete node.dataset.starNote;
  } else {
    delete node.dataset.starNote;
  }
}
/** 「⋯」里的纸面标记开关：仅今天和桌面浮窗可改；样式与「请熊搬进知识库 / 不用搬了」完全一致。 */
function flagEntries(item, entries) {
  if (isHistory()) return;
  const instance = isSketch(item) ? sketchEditors.get(item.id) : formalEditors.get(item.id)?.instance;
  if (!instance) return;
  const carrying = !!instance.autoCarry;
  entries.push([
    carrying ? 'unautoCarry' : 'autoCarry',
    carrying ? '不用带到明天' : '自动带到明天',
    () => {
      if (!instance.setAutoCarry(!carrying)) { announce('现在还改不了'); return; }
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
      skipping ? '恢复加入整理' : '不加入整理',
      () => {
        if (!instance.setSkipReview(!skipping)) { announce('现在还改不了'); return; }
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
  const instance = formalEditors.get(item.id)?.instance;
  if (!instance) return;
  const on = instance.starNote;
  // 界面上不叫「打星」（术语，看不出做什么；用户 11-25），叫「请熊搬进知识库」。
  entries.push([on ? 'unstar' : 'star', on ? '不用搬了' : '请熊搬进知识库', () => {
    if (!instance.setStarNote(!on)) announce(isHistory() && !state?.accountEditable ? '登录以后才能请熊搬' : '现在还搬不了');
  }]);
}
/** 「⋯」里能做的事：只在点开后出现，输入时什么都不冒出来。桌面贴里没有撕掉。 */
async function applyDoodleTemplate(item, spec) {
  const editor = sketchEditors.get(item.id);
  if (!editor?.flush() || editor.assistBody() !== item.body) {
    announce('涂鸦板刚刚改过，请重新打开模板册');
    return false;
  }
  const result = await api.doodleTemplate({
    id: item.id, original: item.body, spec, today: state.today, date: state.viewDate, owner: state.accountName,
    width: floatId ? 840 : Math.max(460, Math.min(960, boardWidth() - 52)),
  }).catch(() => null);
  if (!result?.ok) { announce(result?.error || '暂时铺不开，请稍后再试'); return false; }
  if (result.inPlace) {
    if (sketchEditors.get(item.id) !== editor || !editor.takeFrame(item.body, result.body)) {
      announce('原板有变化，请重新打开模板册');
      return false;
    }
    if (!floatId && (item.width !== result.width || item.height !== result.height)) {
      api.patch({ id: item.id, width: result.width, height: result.height, x: Math.max(0, Math.min(item.x, boardWidth() - result.width)) });
    }
  } else if (floatId || isHistory()) announce('新涂鸦板已放到今天的小镇');
  else {
    const next = await api.get();
    if (next) render(next);
  }
  return { id: result.inPlace ? item.id : result.id, inPlace: result.inPlace };
}

function menuEntries(item) {
  const entries = [];
  // 喝水一排：小镇里今天的那排只能撕掉；桌面上、过去的日子里什么都没有。
  if (isDrink(item)) {
    if (!floatId && !isHistory()) entries.push(['tear', '撕掉', () => tearAway(item.id), 'tear']);
    return entries;
  }
  if (isSketch(item)) {
    if (state?.accountEditable) {
      if (isHistory()) entries.push(['bear-pencil', '小熊模板册', () => sketchAssist.open(item.id)]);
      entries.push(['templateSave', '收藏为模板', () => sketchAssist.favorite(item.id)]);
    }
    flagEntries(item, entries);
    if (!isHistory()) entries.push(['tear', '撕掉', () => tearAway(item.id), 'tear']);
    else if (!floatId && isHistory() && state?.accountEditable) entries.push(['reuse', '带到今天', () => void reuseHistory(item.id)]);
    return entries;
  }
  const tape = isTape(item);
  if (isHistory()) {
    if (item.kind === 'note' && !tape) {
      foldEntry(item, entries);
      if (state?.accountEditable) starEntry(item, entries);
      entries.push(['copy', '复制', () => copyNote(item.id)]);
      entries.push(['reuse', '带到今天', () => void reuseHistory(item.id)]);
    }
    if (item.kind === 'photo') entries.push(['original', '看原图', () => showOriginal(item.id)]);
    return entries;
  }
  if (item.kind === 'note' && !tape) {
    foldEntry(item, entries);
    starEntry(item, entries);
    flagEntries(item, entries);
    entries.push(['copy', '复制', () => copyNote(item.id)]);
  }
  if (item.kind === 'photo') {
    entries.push(['original', '看原图', () => showOriginal(item.id)]);
    entries.push(['frame', '相纸样式', () => showPhotoSettings(item.id)]);
  }
  if (!floatId || (item.kind === 'note' && !tape)) entries.push(['tear', '撕掉', () => tearAway(item.id), 'tear']);
  return entries;
}
/** 这张贴里有勾选项带着要点时，「⋯」里多一项：一次收起所有要点，只看清单；都收着时是「全部摊开」。 */
function foldEntry(item, entries) {
  const instance = formalEditors.get(item.id)?.instance;
  const info = instance?.folds?.();
  if (!info?.foldable) return;
  const allTucked = info.folded === info.foldable;
  entries.push(allTucked
    ? ['untuck', '全部摊开', () => formalEditors.get(item.id)?.instance?.setAllFolds(false)]
    : ['tuck', '只看清单', () => formalEditors.get(item.id)?.instance?.setAllFolds(true)]);
}
/** 一键复制：整张贴的纯文本，收起的要点也在；☐ ☑ • 1. 和缩进照原样，标题和胶带的记号去掉。 */
function copyNote(id) {
  const entry = formalEditors.get(id);
  if (!entry) return;
  api.copyText?.(entry.instance.copyText());
  // 不出「已复制」：纸面上揭起一层薄影再落下，像揭下一张复写纸。
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const box = entry.node.getBoundingClientRect();
  const sheet = document.createElement('div');
  sheet.className = 'copy-sheet';
  Object.assign(sheet.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
  sheet.style.setProperty('--paper', paperTint(entry.node.dataset.paper || '#fff0ad'));
  document.body.append(sheet);
  sheet.animate([
    { opacity: .7, transform: 'none' },
    { opacity: .55, transform: 'translate(-5px, -9px) rotate(-2.5deg)', offset: .45 },
    { opacity: 0, transform: 'translate(-3px, -14px) rotate(-3.5deg)' },
  ], { duration: 520, easing: 'cubic-bezier(.3, .7, .4, 1)' }).finished.finally(() => sheet.remove());
}
function toolsFor(item) {
  const tools = document.createElement('div'); tools.className = 'tools';
  const menu = document.createElement('div'); menu.className = 'more-menu'; menu.setAttribute('role', 'menu');
  const fill = () => {
    menu.replaceChildren();
    // 胶带只能换胶带色，便利贴只能换纸色；涂鸦板与过去的一天不放纸色盘。
    if (item.kind === 'note' && !isHistory() && !isDrink(item) && !isSketch(item)) {
      const row = document.createElement('div'); row.className = 'swatches';
      const tape = isTape(item);
      for (const [index, color] of (tape ? TAPE_COLORS : COLORS).entries()) {
        const dot = document.createElement('button'); dot.type = 'button'; dot.className = 'swatch'; dot.style.setProperty('--swatch', paperTint(color)); dot.dataset.color = color;
        dot.title = (tape ? ['蜜橘', '薄荷绿', '明黄', '晴蓝', '葡萄紫', '小熊', '爪印', '数字七'] : ['浅黄', '浅粉', '浅绿', '浅紫', '浅蓝'])[index]; dot.setAttribute('aria-label', `改为${dot.title}`);
        dot.setAttribute('aria-pressed', String((state?.items.find(row => row.id === item.id)?.color ?? item.color) === color));
        dot.onclick = event => { event.stopPropagation(); api.patch({ id: item.id, color }); closeMenus(); };
        row.append(dot);
      }
      menu.append(row);
    }
    for (const [name, label, run, extra] of menuEntries(item)) {
      const entry = iconButton(name, label, () => { closeMenus(); run(); }, `menu-item ${extra || ''}`);
      entry.setAttribute('role', 'menuitem');
      entry.insertAdjacentHTML('beforeend', `<span>${label}</span>`);
      menu.append(entry);
    }
  };
  fill();
  const node = () => tools.closest('.note');
  if (menu.childElementCount) {
    const more = iconButton('more', '更多', () => {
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
    if (!isDrink(item)) tools.prepend(iconButton('fold', '折起来', () => setFolded(true), 'fold'), iconButton('unfold', '展开', () => setFolded(false), 'unfold'));
    tools.append(iconButton('bear', '收回小熊，内容继续保留', () => api.recycle(item.id), 'recycle'));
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
    announce('便利贴编辑器没有加载，请重开窗口');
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
  formalEditors.set(item.id, entry);
  node._formal = entry;
  editor.addEventListener('compositionstart', () => api.composition({ id: item.id, active: true }));
  editor.addEventListener('compositionend', () => api.composition({ id: item.id, active: false }));
  // 图片只在画板上，不进便利贴：在贴里粘贴、往贴上拖文件，图都落到画板上（小镇里）。
  // 粘贴落在这张贴右边；拖的落在松手的地方，叠在贴上面。桌面贴没有画板，说一句不放。
  editor.addEventListener('paste', (event) => {
    if (editor.contentEditable !== 'true') return;
    const files = [...(event.clipboardData?.files || [])].filter(file => file.type.startsWith('image/'));
    if (!files.length) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!town || floatId) { announce('图片放在手账上，便利贴里不放图'); return; }
    const here = state?.items.find(row => row.id === item.id) || item;
    stageImages('board', () => addIndependentPhoto(files, { x: here.x + here.width + 16, y: here.y }));
  }, true);
  editor.addEventListener('drop', (event) => {
    if (![...(event.dataTransfer?.files || [])].some(file => file.type.startsWith('image/'))) return;
    // 交给画板去放；这里只拦住浏览器把图塞进正文。
    if (!town || floatId) { event.preventDefault(); event.stopPropagation(); announce('图片放在手账上，便利贴里不放图'); }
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
  menu.setAttribute('aria-label', '格式');
  // 一条文具样本：每项前面画出套上之后真正的样子，字只是旁边的小注。
  menu.innerHTML = ['check:勾选', 'pri:急急急', 'ol:序号', 'ul:要点', 'head:设为标题', 'hl:画重点', 'unhl:取消重点', 'tape:贴一条胶带', 'tapecolor:换个胶带色', 'table:插入表格', 'flow:插入流程图', 'star:请熊搬进知识库']
    .map((pair) => { const [act, text] = pair.split(':'); return `<button type="button" data-act="${act}" role="menuitem"><i class="slip-sample" aria-hidden="true"></i><span class="slip-label">${text}</span></button>`; })
    .join('');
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
}
document.addEventListener('keydown', (event) => {
  if (!(event.ctrlKey || event.metaKey) || event.isComposing) return;
  const host = document.activeElement?.closest?.('.note[data-id]');
  const entry = host && formalEditors.get(host.dataset.id);
  if (!entry) return;
  const key = event.key.toLowerCase();
  if (key !== 'z' && key !== 'y') return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (key === 'z' && !event.shiftKey) entry.instance.undo();
  else entry.instance.redo();
}, true);

function stageImages(id, job, finished) {
  pendingImages.set(id, (pendingImages.get(id) || 0) + 1);
  void job().catch(() => announce('图片未能保存，请重试')).finally(() => {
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
    reader.onerror = () => reject(new Error('图片没有读成功'));
    reader.readAsDataURL(file);
  });
}
/**
 * 画板独立相纸：原图先落本机，回执后由正式资源列表画到画板；
 * 上传在后台继续，断网也不影响显示与摆放。
 */
// 刚放进来的相片：先闪一下，相纸从上往下吐出来，画面慢慢显影。只对这次新放的那张播放。
const freshPhotos = new Set();
function playFresh(target) {
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const face = target.querySelector('.photo-card-face');
  const picture = target.querySelector('.photo-image');
  // 先把新相片轻轻移到视野中间，再让它吐出来；否则相片落在边上时只看得到一半。
  const frames = [viewport, target.closest('.note-scroll')].filter(Boolean).map(element => element.getBoundingClientRect());
  const rect = target.getBoundingClientRect();
  const inView = frames.every(frame => rect.top >= frame.top + 4 && rect.bottom <= frame.bottom - 4);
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
async function addIndependentPhoto(files, point) {
  for (const file of files) {
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)) { announce('只支持 PNG、JPEG、WebP 或 GIF'); continue; }
    if (file.size > 8 * 1024 * 1024) { announce('这张图超过 8 MB，没有放进去'); continue; }
    let data;
    try { data = await readFileBase64(file); } catch (error) { announce(error.message); continue; }
    const assetId = (crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`);
    freshPhotos.add(assetId);
    const staged = await api.uploadImage({ assetId, noteId: null, workDate: state.today, name: file.name || 'image.png', mime: file.type, data, placement: { x: point.x, y: point.y, width: 240, height: 260, ...freshPhotoLook(), labelDate: state.today } });
    if (!staged?.ok) { announce(`图片没有放进去：${staged?.error || '未知原因'}`); continue; }
    const next = await api.get();
    if (next) render(next);
  }
}

function createNode(item) {
  const node = document.createElement('section'); node.className = `note${item.kind === 'photo' ? ' photo' : ''}`; node.dataset.id = item.id;
  const grip = document.createElement('div'); grip.className = 'grip'; grip.setAttribute('aria-label', '移动便利贴');
  // 「移出窗口可放到桌面」只对小镇里的贴说得通；桌面贴（尤其折起后整条都是拖动处）不挂这句，免得鼠标一停就冒出来。
  if (!floatId) grip.title = '从这里拖动，移出窗口可放到桌面';
  if (isDrink(item)) {
    // 饮品一排：左边一句总结，中间一排杯子，右边「手抱着杯子」的按钮。点按钮喝一杯，点喝过的杯子看是几点喝的。
    const drink = drinkOf(item);
    node.classList.add('is-drink', `is-${drink.key}`);
    node.style.setProperty('--drink', drink.badge);
    node.style.setProperty('--drink-paper', drink.paper);
    grip.setAttribute('aria-label', `移动${drink.name}一排`);
    const face = document.createElement('div'); face.className = 'drink-face';
    face.setAttribute('role', 'group'); face.setAttribute('aria-label', drink.name);
    node.append(face);
    // 整条都能拖：按住任何地方拖一小段就是挪位置（拖出窗口到桌面）；没拖开的才算点。
    face.addEventListener('pointerdown', event => {
      drinkPress = { id: item.id, x: event.clientX, y: event.clientY, sx: event.screenX, sy: event.screenY, target: event.target.closest?.('.bottle, .sip') || null };
      beginGesture(event, item.id, 'move', face);
    });
    face.addEventListener('click', event => onDrinkClick(item.id, event));
  } else if (isSketch(item)) {
    node.classList.add('is-sketch');
    grip.setAttribute('aria-label', '移动涂鸦板');
    mountSketchEditor(node, item);
  } else if (item.kind === 'note') {
    // 正式贴：正文按旧 write.js 的行结构渲染。贴里不放图。
    const editor = document.createElement('div'); editor.className = 'draft editor'; editor.contentEditable = 'false'; editor.spellcheck = false;
    editor.setAttribute('role', 'textbox'); editor.setAttribute('aria-multiline', 'true'); editor.setAttribute('aria-label', '便利贴内容');
    const scroll = document.createElement('div'); scroll.className = 'note-scroll';
    scroll.append(editor);
    node.append(scroll);
    void mountFormalEditor(node, item, editor);
  } else {
    node.classList.add('formal-photo');
    grip.title = '拖动相纸';
    grip.setAttribute('aria-label', '移动相纸');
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
    grip.title = '拖出窗口，在桌面新建一张副本';
    grip.setAttribute('aria-label', '拖出原件，在桌面新建一张副本');
    grip.tabIndex = 0;
    grip.onfocus = () => select(item.id);
  }
  if (!floatId && item.kind === 'note') {
    // 已拖到桌面的占位上一个小熊头：点一下把那张桌面贴拉回这里。
    const recall = iconButton('bear', '把桌面上的这张拉回来', () => api.recall(item.id), 'recall recycle');
    recall.addEventListener('pointerdown', event => event.stopPropagation());
    node.append(recall);
  }
  if (floatId) {
    // 桌面贴的缩放角：拖动时窗口和纸一起变大变小，松手后写回这张贴的大小。
    const handle = document.createElement('button');
    handle.type = 'button';
    handle.className = 'resize ink-button';
    handle.title = '改变纸张大小';
    handle.setAttribute('aria-label', '改变纸张大小');
    handle.innerHTML = icon('resize');
    handle.addEventListener('pointerdown', event => beginFloatResize(event, item.id, handle));
    node.append(handle);
  } else {
    const controls = item.formal && item.kind === 'photo'
      ? [['resize-x', '调整相纸宽度'], ['resize-y', '调整相纸高度'], ['resize', '调整相纸大小'], ['rotate', '旋转相纸']]
      : [['resize', '改变纸张大小']];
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
        if (current) api.patch({ id: item.id, rot: wrapRotation(current.placement.rot + 15) });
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
        api.patch({ id: item.id, ...patch });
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

let originalId = null;
async function showOriginal(id) {
  const item = state.items.find(row => row.id === id);
  const src = item?.src || await api.readImage(id);
  if (!src) { announce('原图暂时无法打开'); return; }
  const dialog = document.getElementById('originalPhoto');
  dialog.querySelector('img').src = src;
  const caption = dialog.querySelector('.original-caption');
  caption.textContent = nodes.get(id)?.querySelector('.polaroid__caption')?.value ?? item?.placement?.labelText ?? '';
  caption.hidden = !caption.textContent.trim();
  dialog.querySelector('.develop-slip').hidden = true;
  originalId = id;
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
}
/** 「洗一张出来」：存原图到电脑。存好、取消都不说话；没存上才出一张小纸条。 */
async function developOriginal() {
  const slip = document.querySelector('#originalPhoto .develop-slip');
  slip.hidden = true;
  if (!originalId) return;
  const result = await api.saveImage(originalId).catch(() => null);
  if (!result?.ok) slip.hidden = false;
}

function showPhotoSettings(id) {
  const item = state?.items.find(row => row.id === id);
  if (!item?.placement || !state.editable || isHistory()) return;
  const dialog = document.getElementById('photoSettings');
  photoSettingsId = id;
  for (const control of dialog.querySelectorAll('select, input')) {
    control.value = String(item.placement[control.name]);
  }
  if (!dialog.open) dialog.showModal();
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
  const face = node.querySelector('.photo-card-face');
  const { frame, tapeLayout, tapeCount, rot, size } = item.placement;
  const key = JSON.stringify([frame, tapeLayout, tapeCount]);
  if (gesture?.id !== item.id || gesture.kind !== 'rotate') {
    face.style.transform = `rotate(${rot}deg) scale(${size / 100})`;
  }
  if (face.dataset.style === key) {
    const image = face.querySelector('.photo-image');
    if (image && image.getAttribute('src') !== (item.src || null)) {
      if (item.src) image.src = item.src; else image.removeAttribute('src');
    }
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
    const image = makeCardContent(face, latest.placement, () => latest.src || '',
      patch => api.patch({ id: item.id, ...patch }), () => {});
    if (!latest.src) image.removeAttribute('src');
    image.classList.add('photo-image');
    image.alt = '独立相纸';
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
    renderPhoto(latest, node);
  }).catch(() => announce('相纸样式未能加载'));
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
  if (pendingImages.has(id)) { announce('图片正在保存，请稍等'); return; }
  // 拖出后主进程只接收浮窗的正文，交接前先发出画板上最后一笔。
  if (isSketch(item) && !sketchEditors.get(id)?.flush()) return;
  event.preventDefault(); event.stopPropagation(); select(id);
  const rect = nodes.get(id).getBoundingClientRect();
  const centerX = rect.x + rect.width / 2;
  const centerY = rect.y + (item.kind === 'photo' ? item.height : rect.height) / 2;
  gesture = {
    id, kind, startX: event.screenX, startY: event.screenY, original: { ...item, ...fitOnBoard(item) },
    x: event.clientX - rect.x, y: event.clientY - rect.y, centerX, centerY,
    angle: Math.atan2(event.clientY - centerY, event.clientX - centerX),
    scrollTop: viewport.scrollTop, boardHeight: board.offsetHeight, visibleHeight: rect.height,
    started: false, handle, pointerId: event.pointerId,
  };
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
    if (gesture.kind !== 'resize-y') node.style.width = `${Math.max(photo ? 80 : sketch ? 460 : 220, Math.min(photo ? 2000 : sketch ? 1080 : 760, room, gesture.original.width + dx))}px`;
    if (gesture.kind !== 'resize-x') {
      const height = Math.max(photo ? 80 : sketch ? 280 : 180, Math.min(photo ? 2000 : 940, gesture.original.height + dy));
      node.style.setProperty(heightProperty(gesture.original), `${height}px`);
    }
  } else if (!floatId && !state.detached.includes(gesture.id)) {
    const previousY = gesture.point?.y ?? event.clientY - dy;
    if (event.clientY !== previousY) gesture.movingDown = event.clientY > previousY;
    gesture.point = { x: event.clientX, y: event.clientY, dx, dy };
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
  node.style.top = `${Math.max(8, current.original.y + dy + viewport.scrollTop - current.scrollTop)}px`;
}
function scrollWhileDragging() {
  scrollFrame = 0;
  if (!gesture?.point || state.detached.includes(gesture.id)) return;
  const { x, y } = gesture.point;
  const rect = viewport.getBoundingClientRect();
  if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return;
  const gripBottom = y - gesture.y + Math.min(gesture.visibleHeight, rect.height * 0.65);
  const cardNearBottom = gesture.movingDown && y >= rect.top + rect.height * 0.5
    ? gripBottom - rect.bottom + 16 : 0;
  const downwardPressure = Math.max(y - rect.bottom + 56, cardNearBottom);
  const speed = downwardPressure > 0 ? Math.min(16, Math.ceil(downwardPressure / 4))
    : y < rect.top + 35 ? -Math.ceil((35 - (y - rect.top)) / 4) : 0;
  if (!speed || (speed < 0 && viewport.scrollTop === 0)) return;
  if (speed > 0) {
    const needed = viewport.scrollTop + viewport.clientHeight + 128;
    board.style.height = `${Math.min(20_940, Math.max(board.offsetHeight, needed))}px`;
  }
  const before = viewport.scrollTop;
  viewport.scrollTop += speed;
  if (viewport.scrollTop === before) return;
  if (speed > 0) gesture.scrolledDown = true;
  updateDraggedItem();
  scrollFrame = requestAnimationFrame(scrollWhileDragging);
}
function endGesture(event) {
  if (!gesture) return;
  if (event?.pointerId != null && event.pointerId !== gesture.pointerId) return;
  const current = gesture; gesture = null;
  current.targetPaper?.classList.remove('is-catching-image');
  cancelAnimationFrame(scrollFrame); scrollFrame = 0;
  if (event?.type === 'pointerup' && current.kind === 'rotate' && !current.started) {
    api.patch({ id: current.id, rot: wrapRotation(current.original.placement.rot + 15) });
  } else if (current.started && nodes.has(current.id)) {
    const node = nodes.get(current.id);
    if (current.kind === 'rotate') api.patch({ id: current.id, rot: current.rotation });
    else if (current.kind.startsWith('resize')) {
      const patch = { id: current.id };
      if (current.kind !== 'resize-y') patch.width = parseFloat(node.style.width);
      if (current.kind !== 'resize-x') patch.height = parseFloat(node.style.getPropertyValue(heightProperty(current.original)));
      api.patch(patch);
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
            if (!result?.ok) announce('请把图片放到展开的涂鸦板上');
          });
        }
      } else if (!floatId && !state.detached.includes(current.id) && event?.type !== 'pointercancel') {
        // 在小镇里松手：右沿收回画板里，和左边停在 0 一样；拖出窗口的贴已经变成桌面贴，不走这里。
        const x = Math.max(0, Math.min(parseFloat(node.style.left), boardWidth() - node.offsetWidth));
        node.style.left = `${x}px`;
        api.patch({ id: current.id, x, y: parseFloat(node.style.top) });
      }
      if (current.original.kind === 'note') api.dragEnd(event?.type === 'pointerup');
      // 桌面贴窗口里拖动只是挪窗口，不动贴里的东西；加高、滚动画板只属于小镇窗口。
      // 原来这里在桌面贴里也加高画板，纸跟着变长、下半截跑出窗口，缩放角和折起的那一条都看不见了。
      if (!floatId) {
        board.style.height = `${Math.max(current.boardHeight, Math.min(20_940, node.offsetTop + node.offsetHeight + 55))}px`;
        if (town && current.scrolledDown && event?.type === 'pointerup' && current.original.kind === 'note'
            && !state.detached.includes(current.id) && node.offsetHeight <= viewport.clientHeight) {
          const bottom = node.offsetTop + node.offsetHeight + 16;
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

/* ---- 空的一天：今天完全空白时，页角坐着一只捧着空白小纸的手绘熊，
   旁边随机几个涂鸦（笑脸 / 太阳 / 花朵 / 小鸟），加一行很淡的铅笔字。放上任何东西（喝水一排喝过一杯也算）就收起。
   涂鸦是 GPT 画的手账涂鸦（《柒豆熊IP-设计记录》第 14 节），放在 assets/looseleaf/doodle/（窗口、知识库、来信、登录页都从这一处拿）；哪张还没有就不画那张。
   同一天里组合不变（按日期取随机数），换一天换一组。 */
const BLANK_DOODLES = {
  smile: ['smile-1', 'smile-2', 'smile-3', 'smile-4'],
  sky: ['sun-1', 'sun-2', 'cloud'],
  ground: ['daisy', 'tulip', 'flowers', 'bird-1', 'bird-2'],
};
const BLANK_LINES = ['新的一天，空白的一页～', '想到什么，抽一张纸记一笔就好。', '今天还是干干净净的一页。'];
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
  const bear = blankDay.querySelector('.blank-bear');
  bear.onerror = () => { bear.hidden = true; };
  bear.hidden = false;
  bear.src = '../assets/looseleaf/doodle/bear-sitting.png';
  blankDay.querySelector('.blank-line').textContent = pick(BLANK_LINES);
}

function render(next) {
  if (!next) return;
  const previousDay = state?.today;
  const previousDate = state?.viewDate;
  const previousError = town && state?.needsLogin && state.error ? '请先登录' : state?.error;
  if (previousDate && previousDate !== next.viewDate) commitAllTorn();
  state = next;
  if (previousDate && previousDate !== next.viewDate) {
    selected = null;
    viewport.scrollTo(0, 0);
    turnBoard(next.viewDate > previousDate ? 1 : -1);
  }
  if (previousDay && next.today !== previousDay) announce('新的一天，昨天的碎片已经收好');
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
  const visible = next.items.filter(item => floatId ? item.id === floatId : item.day === next.viewDate);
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
      if (item.kind === 'photo' && freshPhotos.delete(item.id)) { const fresh = node; requestAnimationFrame(() => { if (fresh.isConnected) playFresh(fresh); }); }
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
      node.style.left = `${fit.x}px`; node.style.top = `${item.y}px`; node.style.width = `${fit.width}px`;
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
    const width = boardWidth();
    const height = Math.max(viewport.clientHeight, gesture?.point ? board.offsetHeight : 0,
      ...(next.stickers || []).map(s => s.y + s.h + 55), ...visible.map(item => {
      const h = item.kind === 'photo' ? nodes.get(item.id).offsetHeight : item.height;
      return item.y + h + 55;
    }));
    board.style.width = `${width}px`; board.style.height = `${height}px`;
    const date = document.getElementById('townDate');
    date.dateTime = next.viewDate;
    const day = new Date(next.viewDate + 'T00:00:00Z');
    date.setAttribute('aria-label', `${dateStyle.format(day)} ${weekdayStyle.format(day)}`);
    date.querySelector('.day-num').textContent = String(day.getUTCDate());
    date.querySelector('.day-month').textContent = `${day.getUTCMonth() + 1}月`;
    const week = date.querySelector('.day-week');
    week.textContent = weekdayStyle.format(day);
    week.dataset.day = String(day.getUTCDay());
    void loadDayMeta(next.viewDate);
    const login = document.getElementById('exit');
    login.hidden = !next.needsLogin && !next.accountName;
    const signedIn = next.accountName && !next.needsLogin;
    login.classList.toggle('personal-ai', !!next.solo);
    const loginLabel = next.solo ? (next.aiReady ? '我的 AI' : '配置 AI') : signedIn ? '退出登录' : '登录';
    login.querySelector('.bar-text').textContent = loginLabel;
    login.setAttribute('aria-label', loginLabel);
    login.title = next.solo ? (next.aiReady ? '修改 AI 设置和查看备份' : '配置 AI，也可以先随手记') : signedIn ? `当前账号：${next.accountName}` : '登录手账熊';
    const review = document.getElementById('openDailyReview');
    review.hidden = true;
    syncKit(next);
    syncDrawer(next);
    if (typeof syncLetters === 'function') syncLetters(next);
    review.textContent = isHistory() ? '每日整理' : '整理到现在';
    syncBackToToday(next);
    const dialog = document.getElementById('dailyReview');
    if (state.viewDate !== dialog.dataset.date || !isHistory() || !kbVisible(next)) {
      if (dialog.open) dialog.close();
      dialog.dataset.date = state.viewDate;
    }
  }
  syncBlankDay(next, visible);
  sketchAssist.sync();
  // 桌面上的喝水一排：平时半透明，鼠标在纸上才清楚（和折起的便利贴一样）。
  if (floatId) {
    document.body.classList.toggle('drink-float', isDrink(visible[0]));
    document.body.classList.toggle('sketch-float', isSketch(visible[0]));
  }
  if (next.error) status.textContent = town && next.needsLogin ? '请先登录' : next.error;
  else if (previousError && status.textContent === previousError) status.textContent = '';
}

document.getElementById('hide').onclick = () => api.hide();
document.getElementById('exit').onclick = () => api.exit();
/* ---- 顶栏的新版包裹：和小熊脚边那个同一个，点哪个都一样 ---- */
const updateParcel = document.getElementById('updateParcel');
if (updateParcel && !floatId && api.onUpdate) {
  const show = status => {
    const phase = status?.phase;
    if (phase !== 'downloading' && phase !== 'ready' && phase !== 'installing') { updateParcel.hidden = true; return; }
    if (phase === 'ready' && updateParcel.dataset.phase === 'installing') {
      updateParcel.classList.remove('is-nope'); void updateParcel.offsetWidth; updateParcel.classList.add('is-nope');
    }
    updateParcel.hidden = false;
    if (updateParcel.dataset.phase !== phase) updateParcel.dataset.phase = phase;
    updateParcel.style.setProperty('--p', String(Math.max(0, Math.min(1, Number(status.progress) || 0))));
    const label = phase === 'ready' ? `新版 ${status.version}，点开换上` : `新版 ${status.version || ''} 正在下载`;
    updateParcel.setAttribute('aria-label', label);
    updateParcel.title = phase === 'ready' ? status.version : '';
  };
  api.onUpdate(show);
  api.updateStatus?.().then(show, () => {});
  updateParcel.addEventListener('animationend', () => updateParcel.classList.remove('is-nope'));
  updateParcel.addEventListener('click', () => {
    if (updateParcel.dataset.phase !== 'ready') return;
    updateParcel.dataset.phase = 'installing';
    void api.installUpdate?.();
  });
}
