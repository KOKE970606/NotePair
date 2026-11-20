/* 小镇窗口与桌面贴共用的页面。带 ?note=<id> 打开的是一张桌面贴，否则是小镇画板。 */
const api = window.stickyM1;
const COLORS = ['#fff0ad', '#f8dce1', '#dfead6', '#e4dff3', '#dcecf4'];
// 画板胶带：颜色取自这组胶带色的便利贴记录，画成固定大小的一条彩色胶带，用来给一片区域写个标签。
const TAPE_COLORS = ['#f2a98f', '#9cc5a1', '#f3cf6b', '#9db9dc', '#d7a6c9'];
const isTape = item => !!item && TAPE_COLORS.includes(item.color);
// 饮品：每一种是一条便利贴记录，靠各自专门的颜色认出来；正文只存每杯的时间（一行一个「HH:MM」），纸上只画杯子。
const WATER_COLOR = '#cfe8f4';
const COFFEE_COLOR = '#e6d3bf';
const MILK_COLOR = '#f4efe4';
const TEA_COLOR = '#ecd9bd';
const DRINK_COLORS = [WATER_COLOR, COFFEE_COLOR, MILK_COLOR, TEA_COLOR];
const isDrink = item => !!item && DRINK_COLORS.includes(item.color);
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
const status = document.getElementById('status');
const deleteConfirmation = document.getElementById('deleteConfirmation');
const memoryDialog = document.getElementById('memoryDialog');
const memoryForm = document.getElementById('memorySearch');
const memoryResults = document.getElementById('memoryResults');
let memoryQuery = {};
let memoryRequest = 0;
let reusingHistory = false;
let confirmedAction = null;
const dateStyle = new Intl.DateTimeFormat('zh-CN', { timeZone: 'UTC', month: 'long', day: 'numeric' });
const weekdayStyle = new Intl.DateTimeFormat('zh-CN', { timeZone: 'UTC', weekday: 'long' });
let state = null;
let selected = null;
let pendingFocus = null;
let lastDeletedPhoto = null;
let photoSettingsId = null;
let photoCardModule;
const composingPhotoInputs = new Set();
const pendingImages = new Map();
let gesture = null;
let scrollFrame = 0;
let photoTarget = null;
let saveMessageTimer;
const nodes = new Map();
if (floatId) document.body.classList.add('floating');
if (town) {
  document.body.classList.add('town');
  document.title = '豆豆小镇';
  document.getElementById('townScene').hidden = false;
  document.getElementById('openDailyReview').onclick = () => void openDailyReview();
  document.getElementById('backToToday').onclick = () => { if (state) api.view(state.today); };
  const report = () => {
    const { x, y, width, height } = viewport.getBoundingClientRect();
    api.reportViewport({ x, y, width, height, scrollLeft: viewport.scrollLeft, scrollTop: viewport.scrollTop });
  };
  new ResizeObserver(report).observe(viewport);
  viewport.addEventListener('scroll', report);
}
/** 表格：虚线格子，横向放不下时在自己的框里滚。 */
function reviewTable(write, parent, { columns, rows }) {
  const scroller = write('div', '', parent);
  scroller.className = 'review-table';
  const table = write('table', '', scroller);
  const header = write('tr', '', write('thead', '', table));
  for (const column of columns) write('th', column, header).scope = 'col';
  const body = write('tbody', '', table);
  for (const values of rows) {
    const row = write('tr', '', body);
    for (const value of values) write('td', value, row);
  }
}
// 主题里各条的先后：定下来的在前，做完的放最后。
const MINUTES_ORDER = { decision: 0, memo: 1, fact: 2, done: 3 };
/**
 * 纪要式整理：最上面一张「还挂着的」小便签，下面单栏按主题分点。
 * 每条只出现一次：还要做的只在上面，不再在主题里重复；主题标题就是那段小胶带，点了找相关记录。
 */
function renderMinutes({ review, structure, write, dialog }) {
  const { topics } = structure;
  const pointLabel = new Map((review.memoryPoints ?? []).map(point => [point.original, point.label]));
  const tagLabel = new Map((review.memoryTags ?? []).map(tag => [tag.original, tag.label]));
  const open = topics.flatMap(topic => topic.items.filter(item => item.kind === 'todo').map(item => ({ ...item, topic: topic.title })));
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
  }
  const sheet = write('div', '');
  sheet.className = 'review-minutes';
  const titles = new Set();
  for (const topic of topics) {
    const items = topic.items.filter(item => item.kind !== 'todo')
      .sort((a, b) => (MINUTES_ORDER[a.kind] ?? 2) - (MINUTES_ORDER[b.kind] ?? 2));
    if (!items.length && !topic.flow && !topic.table) continue;
    const section = write('section', '', sheet);
    if (topic.title) {
      // 改过的主题词按改过的显示；改成空（排除）时只留字，不能点。
      const label = tagLabel.has(topic.title) ? tagLabel.get(topic.title) : topic.title;
      const heading = write('h4', '', section);
      if (label) {
        titles.add(label);
        const button = write('button', label, heading);
        button.type = 'button';
        button.title = '找相关记录';
        button.onclick = () => { dialog.close(); openMemory({ topic: label }); };
      } else write('span', topic.title, heading);
    }
    if (topic.flow) {
      const chain = write('ol', '', section);
      chain.className = 'review-chain';
      chain.setAttribute('aria-label', '先后');
      for (const step of topic.flow) write('span', step, write('li', '', chain));
    }
    if (items.length) {
      const list = write('ul', '', section);
      for (const item of items) {
        const text = item.kind === 'decision' && pointLabel.get(item.text) ? pointLabel.get(item.text) : item.text;
        write('li', text, list).className = `is-${item.kind}`;
      }
    }
    if (topic.table) reviewTable(write, section, topic.table);
  }
  // 主题词里没当标题用过的，才在最后排一排小胶带。
  const rest = (review.memoryTags ?? (structure.tags ?? []).map(label => ({ label }))).filter(tag => tag.label && !titles.has(tag.label));
  if (rest.length) {
    const tags = write('div', '');
    tags.className = 'review-tags';
    for (const { label } of rest) write('button', label, tags).onclick = () => { dialog.close(); openMemory({ topic: label }); };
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
  if (!date) return;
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
  write('p', stamp ? `${date} · 截至 ${stamp}` : date).className = 'review-date';
  // 纪要式整理（按主题分点）走新的排法；以前存下的整理仍按原来的样子显示。
  if (structure.topics?.length) renderMinutes({ review, structure, write, dialog });
  else {
    if (summary) write('p', summary).className = 'review-overview';
    const points = review.memoryPoints
      ? review.memoryPoints.filter(point => point.label).map(point => point.label + (point.corrected ? '（已修正）' : ''))
      : structure.points?.map(point => point.text);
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
    listInto('定下来的', points, 'review-decisions');
    listInto('想记住的', structure.memories?.filter(text => !structure.todos?.includes(text)), 'review-memories');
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
        const steps = write('ol', '', more);
        steps.className = 'review-flow';
        for (const step of flow.steps) write('li', step, steps);
      }
    } else if (structure.flow) {
      write('p', structure.flow, more);
    }
    for (const comparison of structure.comparisons ?? []) {
      write('h4', comparison.title, more);
      const scroller = write('div', '', more);
      scroller.className = 'review-table';
      const table = write('table', '', scroller);
      const header = write('tr', '', write('thead', '', table));
      for (const column of comparison.columns) write('th', column, header).scope = 'col';
      const body = write('tbody', '', table);
      for (const values of comparison.rows) {
        const row = write('tr', '', body);
        for (const value of values) write('td', value, row);
      }
    }
    const memoryTags = review.memoryTags ?? (structure.tags ?? []).map(label => ({ label }));
    if (memoryTags.some(tag => tag.label)) {
      const tags = write('div', '');
      tags.className = 'review-tags';
      for (const { label } of memoryTags) {
        if (label) write('button', label, tags).onclick = () => {
          dialog.close();
          openMemory({ topic: label });
        };
      }
    }
  }
  for (const [kind, title, entries] of [
    ['tag', '改一改主题', review.memoryTags],
    ['point', '改一改定下来的', review.memoryPoints],
  ]) {
    if (!entries?.length) continue;
    const details = write('details', '');
    details.className = 'review-tag-edit';
    details.dataset.kind = kind;
    write('summary', title, details);
    for (const entry of entries) {
      const form = write('form', '', details);
      const field = write(kind === 'tag' ? 'input' : 'textarea', '', form);
      field.maxLength = kind === 'tag' ? 80 : 1000;
      field.value = entry.label;
      field.setAttribute('aria-label', `修正 ${entry.original}`);
      write('span', entry.label ? entry.original : `${entry.original}（已排除）`, form);
      const save = write('button', '保存', form);
      const exclude = write('button', entry.label ? '排除' : '恢复', form);
      const message = write('small', '', form);
      exclude.type = 'button';
      const update = async (replacement) => {
        save.disabled = exclude.disabled = true;
        const result = await api.memory('correct', { date, kind, original: entry.original, replacement }).catch(() => null);
        if (result?.ok && dialog.open && state?.viewDate === date) {
          await openDailyReview();
          dialog.querySelector(`.review-tag-edit[data-kind="${kind}"]`)?.setAttribute('open', '');
        } else {
          message.textContent = result?.error || '修正未保存';
          save.disabled = exclude.disabled = false;
        }
      };
      form.onsubmit = event => { event.preventDefault(); void update(field.value.trim()); };
      exclude.onclick = () => void update(entry.label ? '' : entry.original);
    }
  }
}

function memoryElement(parent, tag, text = '') {
  const element = document.createElement(tag);
  element.textContent = text;
  parent.append(element);
  return element;
}

function openMemory(query = {}) {
  memoryQuery = { ...query };
  memoryForm.reset();
  document.getElementById('memoryModes').hidden = !query.anchor;
  if (!memoryDialog.open) memoryDialog.showModal();
  void searchMemory();
}

async function openMemoryOriginal(entry) {
  memoryDialog.close();
  const next = await api.openMemory({ date: entry.date }).catch(() => null);
  if (next) render(next);
  if (!next || next.viewDate !== entry.date) { announce('暂时无法打开这天的原件'); return; }
  if (!entry.noteId) return;
  const item = next.items.find(item => item.id === entry.noteId);
  if (!item) { announce('这张原件已变更或无法打开'); return; }
  select(item.id);
  nodes.get(item.id)?.scrollIntoView({ block: 'center', inline: 'nearest' });
  if (entry.revision && item.revision !== entry.revision) announce(`原件已更新，当前为第 ${item.revision} 版`);
}

function memoryEntry(parent, entry, query) {
  const section = memoryElement(parent, 'article');
  memoryElement(section, 'time', entry.date).dateTime = entry.date;
  memoryElement(section, 'p', entry.excerpt ? (entry.caption ? `相纸备注 · ${entry.excerpt}` : entry.excerpt) : (entry.photo ? '相纸' : '图片便利贴'));
  memoryElement(section, 'button', '打开原件').onclick = () => void openMemoryOriginal(entry);
  const unlink = query.mode === 'linked' && entry.direct;
  if (query.anchor && (query.mode !== 'linked' || unlink)) {
    const link = memoryElement(section, 'button', unlink ? '取消直接关联' : '关联为同一事项');
    link.onclick = async () => {
      link.disabled = true;
      const result = await api.memory('link', { from: query.anchor, to: entry.noteId, linked: !unlink }).catch(() => null);
      if (query !== memoryQuery || !memoryDialog.open) return;
      if (result?.ok) {
        memoryQuery = { ...memoryQuery, mode: 'linked' };
        memoryForm.elements.q.value = '';
        void searchMemory();
      } else {
        memoryElement(section, 'p', result?.error || '关联未保存');
        link.disabled = false;
      }
    };
  }
}

async function searchMemory() {
  const request = ++memoryRequest;
  const query = memoryQuery;
  const filters = Object.fromEntries(new FormData(memoryForm));
  const resultQuery = { ...query, ...filters };
  for (const button of document.querySelectorAll('#memoryModes button')) {
    button.setAttribute('aria-pressed', String(button.dataset.mode === query.mode));
  }
  document.getElementById('memoryTitle').textContent = query.topic ? `主题 · ${query.topic}` : '找记录';
  memoryResults.textContent = '正在查找…';
  const result = await api.memory('search', resultQuery).catch(() => null);
  if (request !== memoryRequest || !memoryDialog.open) return;
  memoryResults.replaceChildren();
  if (!result || result.error) { memoryElement(memoryResults, 'p', result?.error || '暂时无法查找'); return; }
  if (query.mode === 'related') memoryElement(memoryResults, 'p', '按正文相似度推荐，可手动关联为同一事项。');
  if (!result.days?.length && !result.entries?.length) {
    memoryElement(memoryResults, 'p', query.mode === 'linked' ? '还没有已关联的原件。' : '没有找到符合条件的记录。');
  }
  for (const day of result.days ?? []) {
    const group = memoryElement(memoryResults, 'section');
    memoryElement(group, 'h3', `${day.date} · ${day.tags.some(tag => tag.corrected) ? '已修正的主题' : 'AI 归纳的主题'}`);
    memoryElement(group, 'button', '打开当天').onclick = () => void openMemoryOriginal({ date: day.date });
    for (const entry of day.entries) memoryEntry(group, entry, query);
  }
  for (const entry of result.entries ?? []) memoryEntry(memoryResults, entry, query);
  if (result.truncated) memoryElement(memoryResults, 'p', '还有更多结果，可以缩小日期范围。');
}

memoryForm.onsubmit = event => {
  event.preventDefault();
  const typed = memoryForm.elements.q.value.trim();
  memoryQuery = { ...memoryQuery, ...(typed ? { mode: 'search', topic: undefined } : {}) };
  void searchMemory();
};
document.getElementById('memoryModes').onclick = event => {
  const mode = event.target.closest('button')?.dataset.mode;
  if (!mode) return;
  memoryForm.elements.q.value = '';
  memoryQuery = { ...memoryQuery, mode };
  void searchMemory();
};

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
    }
  } catch { announce('暂时无法复制原件，请重试'); }
  finally { reusingHistory = false; }
}

function beginHistoryDrag(event, id, grip) {
  if (event.button !== 0) return;
  const pointer = event.pointerId;
  const start = { x: event.clientX, y: event.clientY };
  grip.setPointerCapture(pointer);
  const finish = release => {
    if (release.pointerId !== pointer) return;
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) grip.removeEventListener(name, finish);
    if (release.type !== 'pointerup' || !isHistory() || Math.hypot(release.clientX - start.x, release.clientY - start.y) < 10) return;
    if (release.clientX < 0 || release.clientY < 0 || release.clientX >= innerWidth || release.clientY >= innerHeight) {
      void reuseHistory(id, true);
    }
  };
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
  pile.type = 'button'; pile.className = 'tear-pile'; pile.setAttribute('aria-label', item.kind === 'photo' ? '撤销删除相纸' : '撤销删除便利贴');
  pile.style.left = `${node.offsetLeft + line[Math.floor(steps / 2)][0] - 34}px`;
  pile.style.top = `${node.offsetTop + h - 46}px`;
  pile.style.setProperty('--paper', item.kind === 'photo' ? '#fffdf7' : item.color);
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
  const entry = { node, halves, motions, pile, kind: item.kind, formal: !!item.formal, timer: setTimeout(() => commitTorn(id), tearFeel.undoMs) };
  torn.set(id, entry);
}
/** 撤销：纸屑飞回去，两半拼合。 */
function mendTorn(id) {
  const entry = torn.get(id);
  if (!entry || entry.mending) return;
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
  };
  Promise.allSettled(entry.motions.map(motion => motion.finished)).then(done);
  setTimeout(done, tearFeel.ms + 400);
}
/** 撤销时间过了，或者窗口要收起、换日期：真正删除。 */
function commitTorn(id, remove = true) {
  const entry = torn.get(id);
  if (!entry) return;
  clearTimeout(entry.timer);
  torn.delete(id);
  for (const half of entry.halves) half.remove();
  entry.pile.classList.add('is-leaving');
  setTimeout(() => entry.pile.remove(), 260);
  if (!remove || entry.mending) { entry.node.classList.remove('is-torn'); return; }
  if (entry.formal && entry.kind === 'photo') {
    lastDeletedPhoto = id;
    document.getElementById('restorePhoto').hidden = false;
  }
  api.remove(id);
}
function commitAllTorn() { for (const id of [...torn.keys()]) commitTorn(id); for (const pending of [...tornInline]) pending.commit(); }
/** 贴内相片被拖出去删除：相片先落下淡出，原地留一堆纸屑；点纸屑就回来，过了时间才真正移除。 */
const tornInline = new Set();
function tearInlinePhoto(entry, image, card, remove) {
  if ([...tornInline].some(pending => pending.assetId === image.assetId)) return;
  api.feel?.().then(next => { if (next?.tear) tearFeel = next.tear; }, () => {});
  const fall = card.animate([
    { transform: 'none', opacity: 1 },
    { transform: 'translateY(46px) rotate(9deg)', opacity: 0 },
  ], { duration: still ? 1 : tearFeel.ms * 0.7, easing: 'cubic-bezier(.5, 0, .9, .5)', fill: 'forwards' });
  card.style.pointerEvents = 'none';
  const pile = document.createElement('button');
  pile.type = 'button'; pile.className = 'tear-pile'; pile.setAttribute('aria-label', '撤销删除相纸');
  const box = card.getBoundingClientRect(), host = entry.node.getBoundingClientRect();
  pile.style.left = `${Math.max(4, Math.min(host.width - 72, box.left - host.left + box.width / 2 - 34))}px`;
  pile.style.top = `${Math.max(4, Math.min(host.height - 50, box.top - host.top + box.height - 46))}px`;
  pile.style.setProperty('--paper', '#fffdf7');
  for (let i = 0; i < tearFeel.scraps; i++) {
    const scrap = document.createElement('i');
    const size = 7 + Math.random() * 8;
    scrap.style.cssText = `left:${8 + Math.random() * 44}px;top:${14 + Math.random() * 18}px;width:${size}px;height:${size * 0.8}px;transform:rotate(${Math.random() * 360}deg);`;
    pile.append(scrap);
  }
  entry.node.append(pile);
  const pending = {
    assetId: image.assetId,
    timer: setTimeout(() => pending.commit(), tearFeel.undoMs),
    finish() { clearTimeout(pending.timer); tornInline.delete(pending); pile.remove(); },
    commit() { if (!tornInline.has(pending)) return; pending.finish(); remove(); },
    undo() { if (!tornInline.has(pending)) return; pending.finish(); fall.cancel(); card.style.pointerEvents = ''; },
  };
  tornInline.add(pending);
  pile.onclick = () => pending.undo();
  pile.addEventListener('pointerdown', event => event.stopPropagation());
}
window.addEventListener('pagehide', commitAllTorn);

function confirmDeletion(label, action) {
  if (deleteConfirmation.open) return;
  confirmedAction = action;
  deleteConfirmation.returnValue = 'cancel';
  document.getElementById('deletePrompt').textContent = label;
  deleteConfirmation.showModal();
}
deleteConfirmation.addEventListener('close', () => {
  const action = confirmedAction;
  confirmedAction = null;
  if (deleteConfirmation.returnValue === 'delete') action?.();
});

function announce(message) {
  status.textContent = message;
  clearTimeout(saveMessageTimer);
  saveMessageTimer = setTimeout(() => { if (!state?.error) status.textContent = ''; }, 3200);
}
function isHistory() { return state && state.viewDate !== state.today && !floatId; }
function select(id) {
  selected = id;
  for (const [key, node] of nodes) node.classList.toggle('is-selected', key === id);
}
function focusEditor(id) {
  pendingFocus = id;
  const editor = nodes.get(id)?.querySelector('.editor');
  if (!editor || editor.contentEditable !== 'true') return;
  pendingFocus = null;
  select(id); editor.focus();
  const line = editor.querySelector('p[data-line]');
  if (line && !editor.contains(getSelection()?.anchorNode)) {
    getSelection()?.collapse(line, line.childNodes.length);
  }
}
/*
 * 手画小图标：和小熊头同一套笔触——深棕描边、圆头圆角、米色纸填充、线条略歪。
 * 描边与填充由 CSS 的 .ink 统一给，这里只画形状；红色只用在动作提示上（箭头、撕口）。
 */
const ICONS = {
  bear: '<circle cx="6.4" cy="6.6" r="3.1"/><circle cx="17.6" cy="6.6" r="3.1"/><circle cx="12" cy="13.2" r="8.1"/><ellipse class="muzzle" cx="12" cy="15.6" rx="3.3" ry="2.6"/><circle class="dot" cx="8.9" cy="12" r=".95"/><circle class="dot" cx="15.1" cy="12" r=".95"/><ellipse class="dot" cx="12" cy="14.7" rx="1.1" ry=".8"/>',
  more: '<circle class="dot" cx="5" cy="12.4" r="1.75"/><circle class="dot" cx="11.4" cy="11.6" r="1.6"/><circle class="dot" cx="17.8" cy="12.2" r="1.85"/>',
  fold: '<path d="M3.6 4 19.4 3.5 19.9 12.2 3.8 12.8Z"/><path class="shade" d="M3.8 12.8 19.9 12.2 19.2 19 4.5 19.5Z" stroke-dasharray="2 1.6"/><path class="red" d="M11.6 15.6V9.2M9 11.6l2.6-2.7 2.6 2.7"/>',
  unfold: '<path d="M4.5 5 18.8 4.4 19.4 18.6 4 19.2Z"/>',
  resize: '<path class="line" d="M20 9.5 9.6 19.8M20.2 15.4 15.4 20.2"/>',
  related: '<path d="M3.8 6.4 13 5.6 13.6 16.4 4.4 17Z"/><path d="M10.6 8.8 19.6 8.2 20.2 19 11 19.6Z"/><path class="line" d="M13.4 12.6h3.6M13.6 15.2h3"/>',
  source: '<path d="M4.4 4.6 14.6 4 15.2 19.6 4 20Z"/><path class="red" d="M10.4 12.4C14 12 17 11.6 20.2 11.8M17.6 9.2l2.8 2.6-2.8 2.6"/>',
  reuse: '<path d="M4.4 4.6 15 4 15.6 19.6 4 20Z"/><path class="red" d="M9.8 8.4v7.2M6.2 12h7.2"/>',
  tear: '<path d="M4.2 4.4 19.4 3.8 19.8 11 16.8 12.6 14 10.8 11 13 8.2 11 6 12.8 4.2 11.6Z"/><path d="M4.4 14.8 6.2 16 8.4 14.2 11.2 16.2 14.2 14 17 15.8 19.8 14.4 20 20 4.6 20.4Z"/><path class="red" d="M6 12.8 8.2 11 11 13 14 10.8 16.8 12.6"/>',
  original: '<path d="M3.8 5.2 20 4.6 20.4 19 4.2 19.6Z"/><path class="line" d="M5.6 17.2 10.2 11.6 13.4 15 15.6 12.8 18.6 17"/><circle class="dot" cx="15.6" cy="8.6" r="1.4"/>',
  frame: '<path d="M5.4 3.6 18.6 3.4 19 20.4 5 20.6Z"/><path class="shade" d="M7.6 5.8 16.4 5.6 16.6 15.2 7.6 15.4Z"/><path class="tape" d="M9.2 2.4 15 2.2 15 4.8 9.2 5Z"/>',
  rotate: '<path class="line" d="M18.6 13.4A7 7 0 1 1 15.8 6.6"/><path class="red" d="M13.4 4.4 16.4 6.4 14.4 9.4"/>',
  // 复制：后面一张浅色的纸，前面一张带字的，像复写纸揭下来一张。
  copy: '<path class="shade" d="M4.4 3.8 14.8 3.4 15.2 15.8 4.8 16.2Z"/><path d="M8.6 7.6 19.4 7.2 19.8 20.4 9 20.8Z"/><path class="line" d="M11.4 11.4h5.4M11.6 14.2h4.6M11.6 17h3.4"/>',
  // 只看清单：一张纸下半截折到后面，红箭头往上收。
  tuck: '<path d="M4.4 3.8 19.6 3.4 19.9 12 4.6 12.4Z"/><path class="line" d="M7 6.8h9M7 9.4h6.2"/><path class="shade" d="M4.6 12.4 19.9 12 18.8 15.2 5.6 15.6Z"/><path class="red" d="M12.2 21.2V17.6M10 19.4l2.2-2.2 2.2 2.2"/>',
  // 全部摊开：折着的纸拉直，红箭头往下抽。
  untuck: '<path d="M4.4 3.8 19.6 3.4 20 20 4.8 20.4Z"/><path class="line" d="M7 6.8h9M7 9.4h6.2M7 12h8M7 14.6h5"/><path class="red" d="M17.2 14.2V18.4M15 16.4l2.2 2.2 2.2-2.2"/>',
  // 再理一次：一张纸，外面绕一道红色手写箭头。
  redo: '<path d="M4.4 4.8 14.2 4.2 14.8 16.4 4.8 16.9Z"/><path class="line" d="M6.8 8.4h4.8M7 11.2h3.8"/><path class="red" d="M19.4 9.6C21.2 14.6 18 20 12.2 20.3 10.4 20.4 8.8 19.9 7.6 19"/><path class="red" d="M17.2 10.9 19.4 9.4 20.8 11.8"/>',
};
function icon(name) { return `<svg class="ink" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`; }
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
  for (const node of document.querySelectorAll('.note.menu-open')) if (node !== except) node.classList.remove('menu-open');
}
/** 「⋯」里能做的事：只在点开后出现，输入时什么都不冒出来。桌面贴里没有撕掉。 */
function menuEntries(item) {
  const entries = [];
  // 喝水一排：小镇里今天的那排只能撕掉；桌面上、过去的日子里什么都没有。
  if (isDrink(item)) {
    if (!floatId && !isHistory()) entries.push(['tear', '撕掉', () => tearAway(item.id), 'tear']);
    return entries;
  }
  const tape = isTape(item);
  if (isHistory()) {
    if (item.kind === 'note' && !tape) {
      foldEntry(item, entries);
      entries.push(['copy', '复制', () => copyNote(item.id)]);
      entries.push(['reuse', '带到今天', () => void reuseHistory(item.id)]);
      entries.push(['related', '找相关', () => openMemory({ anchor: item.id, mode: 'related' })]);
      if (item.source) entries.push(['source', '来源', () => void openMemoryOriginal(item.source)]);
    }
    if (item.kind === 'photo') entries.push(['original', '看原图', () => showOriginal(item.id)]);
    return entries;
  }
  if (item.kind === 'note' && !tape) {
    foldEntry(item, entries);
    entries.push(['copy', '复制', () => copyNote(item.id)]);
    entries.push(['related', '找相关', () => floatId ? api.memoryFromFloat({ id: item.id, action: 'related' }) : openMemory({ anchor: item.id, mode: 'related' })]);
    const source = state?.items.find(row => row.id === item.id)?.source || item.source;
    if (source) entries.push(['source', '来源', () => floatId ? api.memoryFromFloat({ id: item.id, action: 'source' }) : void openMemoryOriginal(source)]);
  }
  if (item.kind === 'photo') {
    entries.push(['original', '看原图', () => showOriginal(item.id)]);
    entries.push(['frame', '相纸样式', () => showPhotoSettings(item.id)]);
  }
  if (!floatId) entries.push(['tear', '撕掉', () => tearAway(item.id), 'tear']);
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
function noteCopyText(raw) {
  return String(raw || '').split('\n')
    .map(line => line.replace(/^((?:　　)*(?:[☐☑] )?)❖/, '$1').replace(/^〓[①-④]?/, ''))
    .join('\n').replace(/\s+$/, '');
}
function copyNote(id) {
  const entry = formalEditors.get(id);
  if (!entry) return;
  api.copyText?.(noteCopyText(entry.instance.serialize().text.text));
  // 不出「已复制」：纸面上揭起一层薄影再落下，像揭下一张复写纸。
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const box = entry.node.getBoundingClientRect();
  const sheet = document.createElement('div');
  sheet.className = 'copy-sheet';
  Object.assign(sheet.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
  sheet.style.setProperty('--paper', entry.node.dataset.paper || '#fff0ad');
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
    // 胶带只能换胶带色，便利贴只能换纸色；看过去的一天不能改。
    if (item.kind === 'note' && !isHistory() && !isDrink(item)) {
      const row = document.createElement('div'); row.className = 'swatches';
      const tape = isTape(item);
      for (const [index, color] of (tape ? TAPE_COLORS : COLORS).entries()) {
        const dot = document.createElement('button'); dot.type = 'button'; dot.className = 'swatch'; dot.style.setProperty('--swatch', color); dot.dataset.color = color;
        dot.title = (tape ? ['橘', '绿', '黄', '蓝', '紫'] : ['浅黄', '浅粉', '浅绿', '浅紫', '浅蓝'])[index]; dot.setAttribute('aria-label', `改为${dot.title}`);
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
async function mountFormalEditor(node, item, editor, photosLayer) {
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
  const entry = { editor, node, photosLayer, scroll: editor.parentElement, id: item.id };
  const instance = createNoteEditor({
    draft: editor,
    menu: lineMenu,
    initialBody: latest.body ?? latest.html ?? '',
    initialVersion: latest.formatVersion,
    editable: () => editor.contentEditable === 'true',
    save: (body) => api.patch({ id: item.id, body }),
    onStatus: (text) => announce(text),
    relayoutGaps: () => layoutNotePhotos(entry),
  });
  entry.instance = instance;
  formalEditors.set(item.id, entry);
  node._formal = entry;
  entry.resizeObserver = new ResizeObserver(() => layoutNotePhotos(entry));
  entry.resizeObserver.observe(entry.scroll);
  editor.addEventListener('compositionstart', () => api.composition({ id: item.id, active: true }));
  editor.addEventListener('compositionend', () => api.composition({ id: item.id, active: false }));
  editor.addEventListener('paste', (event) => {
    if (editor.contentEditable !== 'true') return;
    const files = [...(event.clipboardData?.files || [])].filter(file => file.type.startsWith('image/'));
    if (!files.length) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    stageImages(item.id, () => attachImagesToNote(item.id, files));
  }, true);
  // 贴内拖入图片：属于这张贴（2B 接线）。
  editor.addEventListener('dragover', (event) => {
    if (editor.contentEditable !== 'true') return;
    if (![...(event.dataTransfer?.items || [])].some(entry => entry.kind === 'file' && entry.type.startsWith('image/'))) return;
    event.preventDefault();
    event.stopPropagation();
    node.classList.add('drop-target');
  });
  editor.addEventListener('dragleave', () => node.classList.remove('drop-target'));
  editor.addEventListener('drop', (event) => {
    if (editor.contentEditable !== 'true') return;
    const files = [...(event.dataTransfer?.files || [])].filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;
    event.preventDefault();
    event.stopPropagation();
    node.classList.remove('drop-target');
    stageImages(item.id, () => attachImagesToNote(item.id, files, event.clientY));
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
  menu.innerHTML = ['check:勾选', 'ol:序号', 'ul:要点', 'head:设为标题', 'hl:马克笔', 'unhl:取消马克笔', 'tape:贴一条胶带', 'tapecolor:换个胶带色']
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
  // 重开、回收或浮窗打开后，都从已保存的引用重画贴内图。
  void renderNoteImages(item.id);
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

function stageImages(id, job) {
  pendingImages.set(id, (pendingImages.get(id) || 0) + 1);
  void job().catch(() => announce('图片未能保存，请重试')).finally(() => {
    const remaining = pendingImages.get(id) - 1;
    if (remaining) pendingImages.set(id, remaining);
    else pendingImages.delete(id);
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
/** 把图片放进这张贴：原图先落本机，拿到回执后写进该贴 v2 正文。 */
async function attachImagesToNote(noteId, files, dropY) {
  const entry = formalEditors.get(noteId);
  const item = state?.items.find((row) => row.id === noteId);
  if (!entry || !item) return;
  for (const file of files) {
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)) { announce('只支持 PNG、JPEG、WebP 或 GIF'); continue; }
    if (file.size > 8 * 1024 * 1024) { announce('这张图超过 8 MB，没有放进去'); continue; }
    let data;
    try { data = await readFileBase64(file); } catch (error) { announce(error.message); continue; }
    const assetId = (crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`);
    const placement = { x: 14, y: 28, width: 180, height: 215, size: 100, rot: 0,
      frame: 'sage-tape', tapeLayout: 'top', tapeCount: 1, labelDate: item.day, labelText: '' };
    const staged = await api.uploadImage({ assetId, noteId, workDate: item.day, name: file.name || 'image.png', mime: file.type, data, placement });
    if (!staged?.ok) { announce(`图片没有放进去：${staged?.error || '未知原因'}`); continue; }
    // 引用写进正文，图片随贴保存、拖出和回收。
    freshPhotos.add(assetId);
    const images = [...entry.instance.images, { ...placement, assetId, y: notePhotoY(entry, dropY) }];
    if (!entry.instance.setImages(images)) { announce('这张贴暂时放不进更多图片'); return; }
    void renderNoteImages(noteId);
  }
}
function notePhotoY(entry, clientY) {
  const last = entry.instance.images.reduce((end, image) => Math.max(end, image.y + image.height + 16), 28);
  const top = entry.scroll.getBoundingClientRect().top;
  return Math.max(last, Number.isFinite(clientY) ? Math.round(clientY - top + entry.scroll.scrollTop) : 28);
}
function layoutNotePhotos(entry) {
  if (!entry.editor.isConnected) return;
  const lines = [...entry.editor.querySelectorAll('p[data-line]')];
  // 重排时会先撤掉每行为避让相片留的空，内容瞬间变矮，滚动位置会被浏览器顶回上面。
  // 所以先记下滚到哪了，排完再放回去。
  const keepScroll = entry.scroll.scrollTop;
  for (const line of lines) line.style.paddingTop = '';
  const layerTop = entry.photosLayer.getBoundingClientRect().top;
  const occupied = [...entry.photosLayer.children].map(card => {
    const rect = card.firstElementChild.getBoundingClientRect();
    return [rect.top - layerTop - 6, rect.bottom - layerTop + 8];
  }).sort((a, b) => a[0] - b[0]);
  for (const line of lines) {
    const top = line.offsetTop;
    let y = top;
    for (const [start, end] of occupied) {
      if (y < end && y + line.offsetHeight > start) y = end;
    }
    if (y > top) line.style.paddingTop = `${y - top}px`;
  }
  entry.editor.style.setProperty('--photo-extent', `${Math.max(0, ...occupied.map(([, end]) => end))}px`);
  if (entry.scroll.scrollTop !== keepScroll) entry.scroll.scrollTop = keepScroll;
}
/** 同一贴的一次重画完整提交，过期读图结果不能改动新画面。 */
async function renderNoteImages(noteId) {
  const entry = formalEditors.get(noteId);
  if (!entry) return;
  const layer = entry.photosLayer;
  const item = state?.items.find(row => row.id === noteId);
  const unresolved = ['unsaved', 'conflict'].includes(item?.status);
  const images = unresolved ? entry.instance.images.filter(image =>
    !state.items.some(row => row.kind === 'photo' && row.id === image.assetId)) : entry.instance.images;
  const key = JSON.stringify(images);
  const previous = entry.imageRender;
  if (previous?.key === key) {
    if (previous.pending) { previous.refresh = true; return; }
    if (previous.complete) return;
  }
  const render = { key, pending: true, complete: false, refresh: false };
  entry.imageRender = render;
  const [{ makeCardContent }, sources] = await Promise.all([
    (photoCardModule ??= import('./photo-card.js')),
    Promise.all(images.map(({ assetId }) => api.readImage(assetId).catch(() => ''))),
  ]);
  if (formalEditors.get(noteId) !== entry || entry.imageRender !== render || !layer.isConnected) return;
  const next = document.createDocumentFragment();
  images.forEach((image, index) => {
    if (!sources[index]) return;
    const card = document.createElement('div');
    card.className = 'inline-photo';
    card.style.setProperty('--photo-x', `${image.x}px`);
    card.style.setProperty('--photo-width', `${image.width}px`);
    card.style.top = `${image.y}px`;
    card.style.width = `${image.width}px`;
    card.style.height = `${image.height}px`;
    const face = document.createElement('div');
    face.className = `photo-card-face${image.frame ? ' has-frame' : ''}`;
    face.style.transform = `rotate(${image.rot || 0}deg)`;
    const img = makeCardContent(face, image, () => sources[index], () => {}, () => {});
    img.classList.add('photo-image');
    img.dataset.assetId = image.assetId;
    img.alt = '贴内图片';
    for (const input of face.querySelectorAll('input')) { input.readOnly = true; input.tabIndex = -1; }
    card.append(face);
    card.addEventListener('pointerdown', event => dragInlinePhoto(event, entry, image, card));
    if (freshPhotos.delete(image.assetId)) requestAnimationFrame(() => { if (card.isConnected) playFresh(card); });
    next.append(card);
  });
  layer.replaceChildren(next);
  layoutNotePhotos(entry);
  render.pending = false;
  render.complete = sources.every(Boolean);
  if (!render.complete && render.refresh) void renderNoteImages(noteId);
}
function dragInlinePhoto(event, entry, image, card) {
  if (event.button !== 0 || !entry.instance.canEdit || pendingImages.has(entry.id)) return;
  event.preventDefault();
  event.stopPropagation();
  select(entry.id);
  const start = { x: event.screenX, y: event.screenY, scrollTop: entry.scroll.scrollTop };
  const pointerId = event.pointerId;
  let moved = false;
  const listeners = new AbortController();
  const { signal } = listeners;
  card.setPointerCapture(pointerId);
  const finish = (end) => {
    if (end.pointerId !== pointerId) return;
    listeners.abort();
    card.style.transform = '';
    if (!moved || end.type !== 'pointerup' || !entry.instance.canEdit) return;
    const bounds = entry.node.getBoundingClientRect();
    const inside = end.clientX >= bounds.left && end.clientX < bounds.right && end.clientY >= bounds.top && end.clientY < bounds.bottom;
    if (inside) {
      const width = Math.min(image.width, entry.scroll.clientWidth);
      const x = Math.max(0, Math.min(entry.scroll.clientWidth - width, image.x + end.screenX - start.x));
      const y = Math.max(0, image.y + end.screenY - start.y + entry.scroll.scrollTop - start.scrollTop);
      if (entry.instance.setImages(entry.instance.images.map(row => row.assetId === image.assetId ? { ...row, x, y } : row))) void renderNoteImages(entry.id);
      return;
    }
    const release = async (remove = false) => {
      if (!entry.instance.canEdit || !entry.instance.flush()) return;
      const result = await api.releasePhoto({ noteId: entry.id, assetId: image.assetId, remove });
      if (result?.confirm) { tearInlinePhoto(entry, image, card, () => stageImages(entry.id, () => release(true))); return; }
      if (!result?.ok) { if (result?.error) announce(result.error); return; }
      if (entry.instance.setImages(entry.instance.images.filter(row => row.assetId !== image.assetId))) void renderNoteImages(entry.id);
    };
    stageImages(entry.id, release);
  };
  card.addEventListener('pointermove', move => {
    if (move.pointerId !== pointerId) return;
    const dx = move.screenX - start.x;
    const dy = move.screenY - start.y;
    if (!moved && Math.hypot(dx, dy) < 5) return;
    moved = true;
    last = { dx, dy, clientY: move.clientY };
    place();
    if (!autoScroll) autoScroll = requestAnimationFrame(scrollNote);
  }, { signal });
  // 拖着相片靠近贴的上下边缘时，贴里的内容自动滚动；滚到底还往下拖，就把可放的空间往下延。
  let last = null;
  let autoScroll = 0;
  function place() {
    // 相片跟着内容一起滚，所以画面上的位移要把滚动量补回来，相片才一直在光标下。
    card.style.transform = `translate(${last.dx}px, ${last.dy + entry.scroll.scrollTop - start.scrollTop}px)`;
  }
  function scrollNote() {
    autoScroll = 0;
    if (signal.aborted || !last) return;
    const box = entry.scroll.getBoundingClientRect();
    const edge = Math.min(46, box.height / 4);
    const over = last.clientY < box.top + edge ? last.clientY - (box.top + edge)
      : last.clientY > box.bottom - edge ? last.clientY - (box.bottom - edge) : 0;
    if (over) {
      const step = Math.max(-14, Math.min(14, over * 0.3));
      if (step > 0 && entry.scroll.scrollTop + entry.scroll.clientHeight >= entry.scroll.scrollHeight - 1) {
        const extent = Number.parseFloat(entry.editor.style.getPropertyValue('--photo-extent')) || 0;
        entry.editor.style.setProperty('--photo-extent', `${Math.max(extent, entry.scroll.scrollHeight) + step}px`);
      }
      entry.scroll.scrollTop += step;
      place();
    }
    autoScroll = requestAnimationFrame(scrollNote);
  }
  signal.addEventListener('abort', () => cancelAnimationFrame(autoScroll));
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) card.addEventListener(name, finish, { signal });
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
    const staged = await api.uploadImage({ assetId, noteId: null, workDate: state.today, name: file.name || 'image.png', mime: file.type, data, placement: { x: point.x, y: point.y, width: 240, height: 260, frame: 'sage-tape', labelDate: state.today } });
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
      drinkPress = { id: item.id, x: event.clientX, y: event.clientY, target: event.target.closest?.('.bottle, .sip') || null };
      beginGesture(event, item.id, 'move', face);
    });
    face.addEventListener('click', event => onDrinkClick(item.id, event));
  } else if (item.kind === 'note') {
    // 正式贴：正文按旧 write.js 的行结构渲染，图片放进独立图层。
    const photos = document.createElement('div'); photos.className = 'note-photos';
    const editor = document.createElement('div'); editor.className = 'draft editor'; editor.contentEditable = 'false'; editor.spellcheck = false;
    editor.setAttribute('role', 'textbox'); editor.setAttribute('aria-multiline', 'true'); editor.setAttribute('aria-label', '便利贴内容');
    const scroll = document.createElement('div'); scroll.className = 'note-scroll';
    scroll.append(photos, editor);
    node.append(scroll);
    void mountFormalEditor(node, item, editor, photos);
  } else {
    node.classList.add('formal-photo');
    const face = document.createElement('div');
    face.className = 'photo-card-face';
    node.append(face);
    face.addEventListener('pointerdown', event => {
      if (!event.target.closest('input,button')) beginGesture(event, item.id, 'move', face);
    });
    node.addEventListener('dblclick', event => {
      if (!event.target.closest('input,button')) void showOriginal(item.id);
    });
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
  grip.addEventListener('pointerdown', event => {
    // 过去某天的喝水一排只留着看，不能拖出副本。
    if (isDrink(item) && isHistory()) return;
    if (town && item.formal && item.kind === 'note' && isHistory()) beginHistoryDrag(event, item.id, grip);
    else beginGesture(event, item.id, 'move', grip);
  });
  return node;
}

async function showOriginal(id) {
  const src = state.items.find(item => item.id === id)?.src || await api.readImage(id);
  if (!src) { announce('原图暂时无法打开'); return; }
  const dialog = document.getElementById('originalPhoto');
  dialog.querySelector('img').src = src;
  if (!dialog.open) dialog.showModal();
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
        if (input !== document.activeElement) input.value = value;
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
    for (const input of face.querySelectorAll('input')) {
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
function beginGesture(event, id, kind, handle) {
  if (event.button !== 0 || isHistory() || state.detached.includes(id) && !floatId) return;
  if (pendingImages.has(id)) { announce('图片正在保存，请稍等'); return; }
  event.preventDefault(); event.stopPropagation(); select(id);
  const item = state.items.find(item => item.id === id);
  const rect = nodes.get(id).getBoundingClientRect();
  const centerX = rect.x + rect.width / 2;
  const centerY = rect.y + rect.height / 2;
  gesture = {
    id, kind, startX: event.screenX, startY: event.screenY, original: { ...item },
    x: event.clientX - rect.x, y: event.clientY - rect.y, centerX, centerY,
    angle: Math.atan2(event.clientY - centerY, event.clientX - centerX),
    scrollTop: viewport.scrollTop, boardHeight: board.offsetHeight,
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
    if (gesture.kind === 'move' && gesture.original.kind === 'note') api.dragStart({ id: gesture.id, x: gesture.x, y: gesture.y });
  }
  const node = nodes.get(gesture.id);
  if (gesture.kind === 'rotate') {
    const angle = Math.atan2(event.clientY - gesture.centerY, event.clientX - gesture.centerX);
    gesture.rotation = wrapRotation(gesture.original.placement.rot + (angle - gesture.angle) * 180 / Math.PI);
    node.querySelector('.photo-card-face').style.transform = `rotate(${gesture.rotation}deg) scale(${gesture.original.placement.size / 100})`;
  } else if (gesture.kind.startsWith('resize')) {
    const photo = gesture.original.kind === 'photo' && gesture.original.formal;
    if (gesture.kind !== 'resize-y') node.style.width = `${Math.max(photo ? 80 : 220, Math.min(photo ? 2000 : 760, gesture.original.width + dx))}px`;
    if (gesture.kind !== 'resize-x') node.style.height = `${Math.max(photo ? 80 : 180, Math.min(photo ? 2000 : 940, gesture.original.height + dy))}px`;
  } else if (!floatId && !state.detached.includes(gesture.id)) {
    const previousY = gesture.point?.y ?? event.clientY - dy;
    if (event.clientY !== previousY) gesture.movingDown = event.clientY > previousY;
    gesture.point = { x: event.clientX, y: event.clientY, dx, dy };
    updateDraggedItem();
    if (town && !scrollFrame) scrollFrame = requestAnimationFrame(scrollWhileDragging);
  }
});
function updateDraggedItem() {
  const current = gesture;
  const node = current && nodes.get(current.id);
  if (!node || state.detached.includes(current.id)) return;
  const { x, y, dx, dy } = current.point;
  // 相片和胶带只属于画板：左右都不许出界，免得被窗口边缘遮住。便利贴还要能拖出窗口放到桌面，不限右边。
  const boardOnly = current.original.kind === 'photo' || isTape(current.original);
  const maxLeft = boardOnly ? Math.max(0, board.clientWidth - node.offsetWidth) : Infinity;
  node.style.left = `${Math.min(maxLeft, Math.max(0, current.original.x + dx))}px`;
  node.style.top = `${Math.max(8, current.original.y + dy + viewport.scrollTop - current.scrollTop)}px`;
  if (!town || current.original.kind !== 'photo' || !current.original.formal) return;
  const target = document.elementsFromPoint(x, y)
    .map(element => element.closest('.note:not(.photo):not(.is-detached)'))
    .find(note => note?.querySelector('.editor')?.isContentEditable);
  if (photoTarget === target) return;
  photoTarget?.classList.remove('drop-target');
  photoTarget = target;
  photoTarget?.classList.add('drop-target');
}
function scrollWhileDragging() {
  scrollFrame = 0;
  if (!gesture?.point || state.detached.includes(gesture.id)) return;
  const { x, y } = gesture.point;
  const rect = viewport.getBoundingClientRect();
  if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return;
  const gripBottom = y - gesture.y + Math.min(gesture.original.height, rect.height * 0.65);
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
  const target = photoTarget;
  photoTarget?.classList.remove('drop-target');
  photoTarget = null;
  cancelAnimationFrame(scrollFrame); scrollFrame = 0;
  if (event?.type === 'pointerup' && current.kind === 'rotate' && !current.started) {
    api.patch({ id: current.id, rot: wrapRotation(current.original.placement.rot + 15) });
  } else if (current.started && nodes.has(current.id)) {
    const node = nodes.get(current.id);
    if (current.kind === 'rotate') api.patch({ id: current.id, rot: current.rotation });
    else if (current.kind.startsWith('resize')) {
      const patch = { id: current.id };
      if (current.kind !== 'resize-y') patch.width = parseFloat(node.style.width);
      if (current.kind !== 'resize-x') patch.height = parseFloat(node.style.height);
      api.patch(patch);
    }
    else {
      const entry = event?.type === 'pointerup' && target && formalEditors.get(target.dataset.id);
      if (entry?.instance.canEdit && !entry.instance.images.some(image => image.assetId === current.id)) {
        const { placement } = current.original;
        const width = Math.min(placement.width, 180);
        const height = Math.max(40, Math.round(placement.height * width / placement.width));
        const placed = entry.instance.setImages([...entry.instance.images, {
          ...placement, assetId: current.id, x: 14, y: notePhotoY(entry, event.clientY), width, height,
        }]);
        if (placed) void renderNoteImages(target.dataset.id);
        else { render(state); announce('这张贴暂时放不进更多图片'); }
      } else if (!floatId && !state.detached.includes(current.id) && event?.type !== 'pointercancel') {
        api.patch({ id: current.id, x: parseFloat(node.style.left), y: parseFloat(node.style.top) });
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
  document.body.classList.toggle('is-history', isHistory());
  const visible = next.items.filter(item => floatId ? item.id === floatId : item.day === next.viewDate);
  const live = new Set(visible.map(item => item.id));
  for (const [id, node] of nodes) {
    if (live.has(id)) continue;
    commitTorn(id, false);
    formalEditors.get(id)?.instance.dispose();
    formalEditors.get(id)?.resizeObserver.disconnect();
    formalEditors.delete(id);
    node.remove();
    nodes.delete(id);
  }
  for (const item of visible) {
    let node = nodes.get(item.id);
    if (!node) {
      node = createNode(item); nodes.set(item.id, node); board.append(node);
      if (item.kind === 'photo' && freshPhotos.delete(item.id)) { const fresh = node; requestAnimationFrame(() => { if (fresh.isConnected) playFresh(fresh); }); }
    }
    node.style.setProperty('--paper', item.color);
    node.classList.toggle('is-tape', isTape(item));
    node.dataset.paper = item.color;
    const detached = next.detached.includes(item.id) && !floatId;
    node.classList.toggle('is-detached', detached);
    node.classList.toggle('is-selected', item.id === selected && !detached);
    if (gesture?.id !== item.id || detached) {
      node.style.left = `${item.x}px`; node.style.top = `${item.y}px`; node.style.width = `${item.width}px`; node.style.height = `${item.height}px`;
    }
    if (isDrink(item)) { renderDrink(item, node); continue; }
    if (item.kind === 'note') syncFormalEntry(item);
    else { renderPhoto(item, node); continue; }
    for (const dot of node.querySelectorAll('.swatch')) dot.setAttribute('aria-pressed', String(dot.dataset.color === item.color));
  }
  if (!floatId) {
    const width = Math.max(viewport.clientWidth, ...visible.map(item => item.x + item.width + 55));
    const height = Math.max(viewport.clientHeight, gesture?.point ? board.offsetHeight : 0, ...visible.map(item => item.y + item.height + 55));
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
    login.querySelector('.bar-text').textContent = signedIn ? '退出登录' : '登录';
    login.setAttribute('aria-label', signedIn ? '退出登录' : '登录');
    login.title = signedIn ? `当前账号：${next.accountName}` : '登录小镇';
    const review = document.getElementById('openDailyReview');
    review.hidden = true;
    syncKit(next);
    syncDrawer(next);
    if (typeof syncLetters === 'function') syncLetters(next);
    review.textContent = isHistory() ? '每日整理' : '整理到现在';
    document.getElementById('backToToday').hidden = !next.accountName || !isHistory();
    if (state.viewDate !== document.getElementById('dailyReview').dataset.date) {
      const dialog = document.getElementById('dailyReview');
      if (dialog.open) dialog.close();
      dialog.dataset.date = state.viewDate;
    }
  }
  // 桌面上的喝水一排：平时半透明，鼠标在纸上才清楚（和折起的便利贴一样）。
  if (floatId) document.body.classList.toggle('drink-float', isDrink(visible[0]));
  if (next.error) status.textContent = town && next.needsLogin ? '请先登录' : next.error;
  else if (previousError && status.textContent === previousError) status.textContent = '';
}

/* ---- 饮品一排：喝水、咖啡、牛奶、奶茶 ---- */
// 杯子都画在同一块 25×40 的格子里，一排高低一致。body 是杯身（装饮品的形状），outline 是描边（可以带把手、盖子），
// level 是满杯时饮品的高度（从杯身顶上往下裁掉多少），deco 一直画着，extra 只在喝过的杯子上出现。
const BOTTLE_PATH = 'M9.6 3.2 15.8 3 16 7.6C19.6 9 21.4 11.6 21.2 15L21 33.6C21 35.8 19.6 37 17.4 37.2L7.4 37.4C5 37.4 3.6 36 3.6 33.8L3.8 15.2C3.8 11.8 5.8 9.2 9.4 7.8Z';
const MUG_PATH = 'M3.8 17.4 19 17 18.6 34.2C18.6 36.4 17.2 37.4 15.2 37.4L7.4 37.6C5.2 37.6 4.2 36.4 4.2 34.2Z';
const CARTON_PATH = 'M4.6 16.6 8.6 9.8 8.6 6.6 16.4 6.4 16.6 9.6 20.4 16.2 20.6 37 4.4 37.2Z';
const TEA_CUP_PATH = 'M5.2 16 19.8 15.8 18 36.8C17.9 37.4 17.4 37.6 16.8 37.6L8.2 37.8C7.6 37.8 7.1 37.4 7 36.8Z';
const CUPS = {
  water: { body: BOTTLE_PATH, outline: BOTTLE_PATH, liquid: '#9fd3ec', level: 40,
    extra: '<path d="M7 21.5v9" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" opacity=".55"/>' },
  coffee: { body: MUG_PATH, outline: `${MUG_PATH}M18.9 21.4C23 20.8 24 25.8 22.6 28.2 21.6 30 19.9 30.4 18.7 30.2`, liquid: '#8a5a3b', level: 16,
    extra: '<path d="M8.4 14.2C7 12.4 9.6 11 8.2 8.8M13.6 14C12.2 12.2 14.8 10.8 13.4 8.6" fill="none" stroke="#8e887f" stroke-width="1.2" stroke-linecap="round" opacity=".7"/>' },
  milk: { body: CARTON_PATH, outline: `${CARTON_PATH}M4.6 16.6 20.4 16.2M8.6 9.8 16.6 9.6`, liquid: '#fffdf8', level: 0,
    extra: '<path d="M4.5 23.8 20.5 23.4 20.5 28.6 4.5 29Z" fill="#9db9dc" opacity=".85"/><path d="M12.4 31.2C11.2 32.6 11.4 34 12.6 34 13.8 34 14 32.6 12.4 31.2Z" fill="#9db9dc"/>' },
  tea: { body: TEA_CUP_PATH, outline: `${TEA_CUP_PATH}M3.8 16.2C3.6 11.6 21.4 11.4 21.2 15.8Z`, liquid: '#d9b48c', level: 8,
    deco: '<path d="M14.2 12.4 17.4 2.4" fill="none" stroke="#e9a3a0" stroke-width="2.2" stroke-linecap="round"/>',
    extra: '<g fill="#4a3426"><circle cx="10" cy="34.2" r="1.3"/><circle cx="12.9" cy="34.6" r="1.3"/><circle cx="15.6" cy="34" r="1.3"/><circle cx="11.5" cy="31.6" r="1.3"/><circle cx="14.4" cy="31.6" r="1.3"/></g>' },
};
/** 一排里的一个杯子：空杯只有虚线，喝过的杯子从杯底涨满（CSS 按 --level 裁）。 */
const cupSvg = key => {
  const cup = CUPS[key];
  return `<svg viewBox="0 0 25 40" aria-hidden="true" style="--liquid:${cup.liquid};--level:${cup.level}%"><path class="b-water" d="${cup.body}"/>${cup.deco ? `<g class="b-deco">${cup.deco}</g>` : ''}<g class="b-extra">${cup.extra || ''}</g><path class="b-line" d="${cup.outline}"/></svg>`;
};
/** 画好的一整杯（抽屉里的工具、「喝」按钮手里抱着的那件）。 */
const cupArt = (key, stroke = 1.4) => {
  const cup = CUPS[key];
  return `<path d="${cup.body}" fill="#fbf8f1"/><path d="${cup.body}" fill="${cup.liquid}" style="clip-path:inset(${cup.level}% 0 0 0)"/>${cup.deco || ''}${cup.extra || ''}<path d="${cup.outline}" fill="none" stroke="#6f5a43" stroke-width="${stroke}" stroke-linejoin="round" stroke-linecap="round"/>`;
};
// 喝的按钮：一双手抱着这一种饮品（不画熊头，留白）。
const PAWS = '<g class="s-paw"><path d="M3.4 25.2C2.6 21.6 5.6 19.4 9.4 20 12.6 20.6 14.4 23 13.8 25.6 13.2 28.4 9.6 29.6 6.6 29 4.8 28.6 3.8 27.2 3.4 25.2Z"/><path d="M32.6 25.2C33.4 21.6 30.4 19.4 26.6 20 23.4 20.6 21.6 23 22.2 25.6 22.8 28.4 26.4 29.6 29.4 29 31.2 28.6 32.2 27.2 32.6 25.2Z"/></g><g class="s-bean"><circle cx="11.6" cy="22.4" r=".95"/><circle cx="12.6" cy="24.6" r=".95"/><circle cx="12.2" cy="26.9" r=".95"/><circle cx="24.4" cy="22.4" r=".95"/><circle cx="23.4" cy="24.6" r=".95"/><circle cx="23.8" cy="26.9" r=".95"/></g>';
const sipSvg = key => `<svg viewBox="0 0 36 40" aria-hidden="true"><g transform="translate(6.6 .8) scale(.92)">${cupArt(key, 1.8)}</g>${PAWS}</svg>`;
const drinkTimes = item => String(item?.body || '').split('\n').map(line => line.trim()).filter(line => /^\d{2}:\d{2}$/.test(line));
const liters = cups => `${(cups * WATER.cupMl / 1000).toFixed(1).replace(/\.0$/, '')}L`;
// 每种饮品：名字、杯子怎么数、尽头那句总结、杯旁攒起的小东西（咖啡豆一颗按 50mg，方糖一块按 4g）。
// 喝水有目标（一排 10 瓶）；其他的只记录、不鼓励多喝：先只有一个虚线杯，喝一杯长出下一个。
// 颜色：paper 是这一排纸的底色（柔和、一眼分得开），badge 是「喝」那枚圆贴纸，ink 是统计纸上画它用的颜色。
// 存储认的是记录颜色（WATER_COLOR 等），这几样只管画，以后想换随时换。
const DRINKS = {
  [WATER_COLOR]: { key: 'water', name: '喝水', unit: '瓶', sip: '喝一瓶', width: 380, goal: WATER.goal, softFrom: WATER.softFrom, sum: n => liters(n),
    paper: '#e1f2fb', badge: '#bce2f6', ink: '#6dbbe6' },
  [COFFEE_COLOR]: { key: 'coffee', name: '咖啡', unit: '杯', sip: '喝一杯咖啡', width: 240, sum: n => `约 ${n * COFFEE_MG}mg`, pile: n => ['bean', n * COFFEE_MG / 50],
    paper: '#f6e7d6', badge: '#ebcfb0', ink: '#b07a52' },
  [MILK_COLOR]: { key: 'milk', name: '牛奶', unit: '杯', sip: '喝一杯牛奶', width: 240, sum: n => `${n} 杯`,
    paper: '#ecf0fc', badge: '#d3ddf6', ink: '#8faee0' },
  [TEA_COLOR]: { key: 'tea', name: '奶茶', unit: '杯', sip: '喝一杯奶茶', width: 240, sum: n => `约 ${n * TEA_SUGAR_G}g 糖`, pile: n => ['cube', Math.round(n * TEA_SUGAR_G / SUGAR_CUBE_G)],
    paper: '#fde5d6', badge: '#f8caae', ink: '#ee9b6c' },
};
const drinkOf = item => DRINKS[item?.color] || DRINKS[WATER_COLOR];
/** 这一排现在能不能喝：今天的、可写的、在这扇窗口里不是半隐藏的占位。 */
function canDrink(item) {
  if (!state?.editable || isHistory() || item.day !== state.today) return false;
  return !!floatId || !state.detached.includes(item.id);
}
function renderDrink(item, node) {
  const drink = drinkOf(item);
  const times = drinkTimes(item);
  const open = canDrink(item);
  const key = `${times.join(',')}|${open}`;
  if (node.dataset.drinkKey === key) return;
  const first = node.dataset.drinkKey === undefined;
  const before = Number(node.dataset.cups || 0);
  node.dataset.drinkKey = key;
  node.dataset.cups = String(times.length);
  node.classList.toggle('is-closed', !open);
  const grown = times.length + (open ? 1 : 0);
  const total = drink.goal ? Math.max(drink.goal, grown) : Math.max(1, grown);
  const rows = [];
  for (let start = 0; start < total; start += 10) {
    const cells = [];
    for (let i = start; i < Math.min(total, start + 10); i++) {
      const full = i < times.length;
      const fresh = !first && full && i >= before;
      const cls = ['bottle', `cup-${drink.key}`, full && 'is-full', drink.softFrom && i >= drink.softFrom && 'is-soft', fresh && 'just-filled'].filter(Boolean).join(' ');
      // 喝过的杯子点一下看时间；空杯只是个虚线位置，点了什么都不发生。
      cells.push(full
        ? `<button type="button" class="${cls}" data-time="${times[i]}" aria-label="第 ${i + 1} ${drink.unit}，${times[i]}">${cupSvg(drink.key)}</button>`
        : `<span class="${cls}" aria-hidden="true">${cupSvg(drink.key)}</span>`);
    }
    rows.push(`<div class="drink-row">${cells.join('')}</div>`);
  }
  // 杯旁攒起的小东西：咖啡豆、方糖。只是事实，不吓人。
  const [pileKind, pileCount] = times.length && drink.pile ? drink.pile(times.length) : ['', 0];
  // 刚喝的那一杯带来的豆子、方糖：从上面一颗颗掉下来落进那一堆。
  const had = first ? pileCount : before && drink.pile ? drink.pile(before)[1] : 0;
  const beans = Array.from({ length: pileCount }, (_, i) => (i >= had ? `<i class="is-new" style="--k:${i - had}"></i>` : '<i></i>')).join('');
  const pile = pileCount ? `<span class="drink-pile is-${pileKind}" aria-hidden="true">${beans}</span>` : '';
  const face = node.querySelector('.drink-face');
  const sip = open ? `<button type="button" class="sip" title="${drink.sip}" aria-label="${drink.sip}">${sipSvg(drink.key)}</button>` : '';
  // 总结在最左边，杯子在中间，喝的按钮在最右边（小镇里压住右边框伸出去一截）。
  // 还没喝的时候左边整栏收掉，只剩虚线杯和抱杯子的手；不加引导字，虚线杯就是引导。
  const left = times.length ? `<span class="drink-left">${pile}<span class="drink-sum">${drink.sum(times.length)}</span></span>` : '';
  face.innerHTML = `${left}<div class="drink-rows">${rows.join('')}</div>${sip}`;
  if (floatId) requestAnimationFrame(() => fitDrinkFloat(node));
}
/**
 * 桌面上的饮品一排：和小镇里完全一样（豆子、方糖往上冒，「喝」压住右边框伸出去），
 * 窗口按内容开，比纸大出冒出去的那一圈。豆子多冒出一层时窗口往上挪同样多，纸本身不动。
 */
let drinkSpill = null;
function fitDrinkFloat(node) {
  const face = node.querySelector('.drink-face');
  if (!face) return;
  const box = face.getBoundingClientRect();
  const pile = face.querySelector('.drink-pile')?.getBoundingClientRect();
  const sip = face.querySelector('.sip')?.getBoundingClientRect();
  const top = Math.ceil(Math.max(0, pile ? box.top - pile.top + 2 : 0));
  const right = Math.ceil(Math.max(0, sip ? sip.right - box.right + 6 : 0));
  node.style.setProperty('--spill-top', `${top}px`);
  // 第一次只按现在的位置开（重开程序时窗口已经在老地方），之后冒出的高度变了才挪。
  const lift = drinkSpill === null ? 0 : top - drinkSpill;
  drinkSpill = top;
  api.fold({ id: floatId, folded: true, width: Math.ceil(box.width) + right, height: Math.ceil(box.height) + top, lift });
}
let drinkPress = null;
function onDrinkClick(id, event) {
  // 键盘按下按钮时（detail 为 0）直接看按的是谁；鼠标点的要先确认没有拖开。
  const press = drinkPress; drinkPress = null;
  let target;
  if (event.detail === 0) target = event.target.closest?.('.bottle, .sip');
  else {
    if (!press || press.id !== id || Math.hypot(event.clientX - press.x, event.clientY - press.y) >= 5) return;
    target = press.target;
  }
  if (target?.classList.contains('is-full')) { showDrinkTime(target); return; }
  if (!target?.classList.contains('sip')) return;
  const item = state?.items.find(row => row.id === id);
  if (!item || !canDrink(item)) return;
  const now = new Date();
  const time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  api.patch({ id, body: [...drinkTimes(item), time].join('\n') });
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
    // 抱着杯子仰一下；整条纸像被按了一下的果冻：先压扁，再弹高，晃两下停住。
    target.animate([{ transform: 'none' }, { transform: 'translateY(-3px) rotate(-14deg) scale(1.06)', offset: .4 }, { transform: 'none' }], { duration: 420, easing: 'cubic-bezier(.3, 1.4, .6, 1)' });
    target.closest('.note')?.animate([
      { scale: '1 1' }, { scale: '1.035 .92', offset: .16 }, { scale: '.975 1.06', offset: .42 }, { scale: '1.012 .985', offset: .68 }, { scale: '1 1' },
    ], { duration: 560, easing: 'ease-out' });
  }
}
/** 点一下喝过的杯子：杯子上方淡淡浮出几点喝的，几秒后消失。 */
function showDrinkTime(bottle) {
  bottle.querySelector('.drink-time')?.remove();
  const tag = document.createElement('span');
  tag.className = 'drink-time';
  tag.textContent = bottle.dataset.time || '';
  bottle.append(tag);
  setTimeout(() => tag.remove(), 2600);
}
async function addNote(point) {
  if (!state || (town && !state.editable)) return;
  try {
    const count = state.items.filter(item => item.day === state.today).length;
    const seed = town && point ? {
      ...(point.color ? { color: point.color } : {}),
      x: Math.max(12, Math.min(point.x, viewport.scrollLeft + Math.max(12, viewport.clientWidth - (TAPE_COLORS.includes(point.color) ? 252 : DRINK_COLORS.includes(point.color) ? 400 : 314)))),
      y: Math.max(TAPE_COLORS.includes(point.color) ? 8 : 38, point.y),
    } : point;
    if (seed && point?.width) Object.assign(seed, { width: point.width, height: point.height });
    const item = await api.add(seed || { x: viewport.scrollLeft + 55 + count % 4 * 36, y: viewport.scrollTop + 48 + count % 4 * 30 });
    if (!item) return;
    render(await api.get());
    if (town) nodes.get(item.id)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    focusEditor(item.id);
  } catch (error) { announce(error.message); }
}
document.getElementById('hide').onclick = () => api.hide();
document.getElementById('exit').onclick = () => api.exit();
/* ---- 天气与心情：日期旁两枚可选的小图章，点一下选；不选也没关系 ---- */
const face = mouth => `<circle cx="14" cy="14" r="10.500000" fill="#fbf2c8" stroke="#4a423b" stroke-width="1.400000"/><circle cx="10.200000" cy="11.800000" r="1.150000" fill="#4a423b"/><circle cx="17.800000" cy="11.800000" r="1.150000" fill="#4a423b"/><path d="${mouth}" fill="none" stroke="#4a423b" stroke-width="1.500000" stroke-linecap="round" stroke-linejoin="round"/>`;
const cloud = 'M8.200000 20.500000C4.600000 20.600000 3.300000 16.200000 6.600000 14.800000 6.200000 11.200000 10.600000 9.400000 12.800000 12 14.800000 9.200000 19.800000 10.400000 19.600000 14.200000 23.600000 14.400000 23.800000 20.200000 19.800000 20.400000Z';
const STAMPS = {
  weather: {
    sun: ['晴', '<circle cx="14" cy="14" r="5.200000" fill="#fbd63a" stroke="#4a423b" stroke-width="1.300000"/><path d="M14 3.200000v3M14 21.800000v3M3.200000 14h3M21.800000 14h3M6.400000 6.400000l2.100000 2.100000M19.500000 19.500000l2.100000 2.100000M6.400000 21.600000l2.100000-2.100000M19.500000 8.500000l2.100000-2.100000" stroke="#df6b3c" stroke-width="1.600000" stroke-linecap="round"/>'],
    cloud: ['多云', `<path d="${cloud}" fill="#f8f5ee" stroke="#4a423b" stroke-width="1.400000" stroke-linejoin="round"/>`],
    rain: ['雨', `<path d="${cloud}" transform="translate(0 -4)" fill="#dcecf4" stroke="#4a423b" stroke-width="1.400000" stroke-linejoin="round"/><path d="M9 20.500000l-1.200000 3.600000M14 20.500000l-1.200000 3.600000M19 20.500000l-1.200000 3.600000" stroke="#4aa8e8" stroke-width="1.700000" stroke-linecap="round"/>`],
    snow: ['雪', `<path d="${cloud}" transform="translate(0 -4)" fill="#f8f5ee" stroke="#4a423b" stroke-width="1.400000" stroke-linejoin="round"/><path d="M8.600000 22h.100000M14 23.600000h.100000M19.400000 22h.100000M11.300000 25.200000h.100000M16.700000 25.200000h.100000" stroke="#4aa8e8" stroke-width="2.600000" stroke-linecap="round"/>`],
    wind: ['风', '<path d="M4 10.500000C10 9.200000 15 11.600000 19 9.800000 22.500000 8.200000 20.600000 4.400000 17.800000 6.200000M4.500000 15.500000C12 14.200000 18 16.800000 23.500000 14.600000M5 20.500000C9.500000 19.600000 13 21.600000 16.200000 20.200000 19 19 21.200000 22.200000 18.600000 23.600000" fill="none" stroke="#2fb1a3" stroke-width="1.700000" stroke-linecap="round"/>'],
  },
  mood: {
    great: ['很开心', face('M8.600000 15.600000C10.200000 20.600000 17.800000 20.600000 19.400000 15.600000Z')],
    good: ['不错', face('M9.200000 16.400000C11.200000 19.200000 16.800000 19.200000 18.800000 16.400000')],
    okay: ['一般', face('M9.800000 17.600000C12 17 16 18.200000 18.200000 17.400000')],
    low: ['有点低落', face('M9.400000 19C11.400000 16.400000 16.600000 16.400000 18.600000 19')],
    bad: ['很糟', face('M9.200000 19.600000C10.800000 15.200000 17.200000 15.200000 18.800000 19.600000M7.600000 9.200000 11.400000 10.400000M20.400000 9.200000 16.600000 10.400000')],
  },
};
const stampSvg = inner => `<svg viewBox="0 0 28 28" aria-hidden="true">${inner}</svg>`;
const stampEmpty = { weather: '<path d="M14 5.500000v2.600000M14 19.900000v2.600000M5.500000 14h2.600000M19.900000 14h2.600000" stroke-width="1.400000" stroke-linecap="round"/><circle cx="14" cy="14" r="4.200000" fill="none" stroke-width="1.400000"/>', mood: '<circle cx="14" cy="14" r="9.500000" fill="none" stroke-width="1.400000" stroke-dasharray="2.600000 3"/><path d="M10 16.500000C11.600000 18.400000 16.400000 18.400000 18 16.500000" fill="none" stroke-width="1.400000" stroke-linecap="round"/>' };
let dayMeta = { date: '', weather: '', mood: '' };
const stampPicker = document.getElementById('stampPicker');
function drawStamps() {
  for (const [kind, id] of [['weather', 'dayWeather'], ['mood', 'dayMood']]) {
    const button = document.getElementById(id);
    if (!button) continue;
    const value = dayMeta[kind];
    const chosen = STAMPS[kind][value];
    button.innerHTML = stampSvg(chosen ? chosen[1] : stampEmpty[kind]);
    button.classList.toggle('is-empty', !chosen);
    const canPick = !!state?.editable && !isHistory();
    // 历史日期没选过就不显示空轮廓；今天没选时留一个淡淡的轮廓。
    button.hidden = !state?.accountName || !!state?.needsLogin || (!chosen && !canPick);
    button.disabled = !canPick;
    button.setAttribute('aria-label', `${kind === 'weather' ? '天气' : '心情'}${chosen ? `：${chosen[0]}` : '：还没选'}`);
  }
}
async function loadDayMeta(date) {
  if (!api.dayMeta) return;
  if (dayMeta.date !== date) { dayMeta = { date, weather: '', mood: '' }; stampPicker.hidden = true; }
  drawStamps();
  if (dayMeta.loaded || dayMeta.loading) return;
  const current = dayMeta;
  current.loading = true;
  const result = await api.dayMeta(date).catch(() => null);
  current.loading = false;
  // 等结果的时候换了日期或用户已经自己点了，就不用这次的结果。
  if (dayMeta !== current || !result) return;
  dayMeta = { date, weather: result.weather || '', mood: result.mood || '', loaded: true };
  drawStamps();
}
function openStampPicker(kind, anchor) {
  if (!stampPicker.hidden && stampPicker.dataset.kind === kind) { stampPicker.hidden = true; return; }
  stampPicker.dataset.kind = kind;
  stampPicker.innerHTML = '';
  for (const [value, [label, inner]] of Object.entries(STAMPS[kind])) {
    const option = document.createElement('button');
    option.type = 'button'; option.setAttribute('role', 'menuitemradio');
    option.setAttribute('aria-label', label); option.setAttribute('aria-checked', String(dayMeta[kind] === value));
    option.innerHTML = stampSvg(inner);
    option.onclick = async () => {
      stampPicker.hidden = true;
      const date = dayMeta.date;
      const before = { ...dayMeta };
      // 再点一次已选的那枚就是取消。
      dayMeta = { ...dayMeta, [kind]: dayMeta[kind] === value ? '' : value, loaded: true };
      drawStamps();
      const saved = await api.dayMeta(date, { weather: dayMeta.weather, mood: dayMeta.mood }).catch(() => null);
      if (!saved && dayMeta.date === date) { dayMeta = before; drawStamps(); announce('这枚图章暂时没有记下，稍后再试'); }
    };
    stampPicker.append(option);
  }
  const rect = anchor.getBoundingClientRect();
  stampPicker.hidden = false;
  stampPicker.style.left = `${Math.max(8, Math.min(rect.left - 8, innerWidth - stampPicker.offsetWidth - 8))}px`;
  stampPicker.style.top = `${rect.bottom + 6}px`;
}
document.getElementById('dayWeather')?.addEventListener('click', event => openStampPicker('weather', event.currentTarget));
document.getElementById('dayMood')?.addEventListener('click', event => openStampPicker('mood', event.currentTarget));
document.addEventListener('pointerdown', event => {
  if (!stampPicker.hidden && !event.target.closest('#stampPicker, .stamp')) stampPicker.hidden = true;
});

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
function fillBook(month) {
  bookMonth = month;
  const year = Number(month.slice(0, 4)), mm = Number(month.slice(5, 7));
  document.getElementById('bookMonth').textContent = String(mm);
  document.getElementById('bookMonthName').textContent = `${mm}月`;
  document.getElementById('bookYear').textContent = String(year);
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
    const label = [`${mm}月${dayNumber}日`];
    if (info && (info.weather || info.mood)) {
      const stamps = document.createElement('span'); stamps.className = 'book-stamps';
      for (const kind of ['weather', 'mood']) {
        const chosen = STAMPS[kind][info[kind]];
        if (!chosen) continue;
        const mark = document.createElement('i'); mark.innerHTML = stampSvg(chosen[1]); stamps.append(mark);
        label.push(chosen[0]);
      }
      cell.append(stamps);
    }
    if (has) {
      const dots = document.createElement('span'); dots.className = 'book-dots';
      for (const color of info.colors) { const dot = document.createElement('i'); dot.style.background = color; dots.append(dot); }
      if (info.photos) { const photo = document.createElement('i'); photo.className = 'is-photo'; dots.append(photo); }
      cell.append(dots);
      label.push(`${info.notes} 张便利贴${info.photos ? `，${info.photos} 张相片` : ''}`);
    }
    cell.setAttribute('aria-label', label.join('，'));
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
    tab.type = 'button'; tab.textContent = String(m); tab.setAttribute('aria-label', `${m}月`);
    tab.disabled = key > today.slice(0, 7);
    if (m === mm) tab.setAttribute('aria-current', 'true');
    if (key === today.slice(0, 7)) { tab.classList.add('is-now'); tab.setAttribute('aria-label', `${m}月，本月`); }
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
  if (date === state.viewDate) { void closeBook(); return; }
  if (!noMotion) {
    const from = cell.getBoundingClientRect();
    const to = viewport.getBoundingClientRect();
    const sheet = document.createElement('div');
    sheet.className = 'day-lift';
    sheet.style.cssText = `left:${from.left}px;top:${from.top}px;width:${from.width}px;height:${from.height}px;`;
    sheet.style.setProperty('--paper', info?.colors?.[0] || '#fbf8f1');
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
  if (kitDay) kitDay.textContent = String(Number((next.today || '').slice(8, 10)) || '');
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
    const h = Math.min(40, 226 / ((layers - 1) * STEP + 1), 470 / ((Math.min(cols, n) + 0.3) * 0.62));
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
    const h = Math.min(40, 230 / (layers * 0.9 + 0.1), 104 / ((cols + 0.5) * 0.62));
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
 */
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
  const most = Math.max(1, ...shown.flatMap(key => totals[key]));
  const rows = shown.map((key, row) => {
    const drink = drinkByKey(key);
    const months = totals[key];
    const sum = months.reduce((a, b) => a + b, 0);
    const bars = months.map((n, i) => (n
      ? `<button type="button" class="year-bar${i + 1 === now ? ' is-now' : ''}" style="--h:${Math.max(0.04, n / most).toFixed(3)};--d:${row * 60 + i * 25}ms" data-count="${drinkStat(drink, n)[0]}" aria-label="${i + 1}月 ${drink.name} ${drinkStat(drink, n)[0]}"></button>`
      : '<span class="year-bar is-zero" aria-hidden="true"></span>')).join('');
    return `<div class="year-row" style="--ink:${drink.ink}"><svg viewBox="0 0 25 40" aria-label="${drink.name}">${cupArt(key)}</svg><div class="year-bars">${bars}</div><b><small>全年</small>${drinkStat(drink, sum)[0]}</b></div>`;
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
  drinkSheet.addEventListener('click', event => {
    const bar = event.target.closest?.('button.year-bar');
    if (bar) { showBarCount(bar); return; }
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
// 胶带只有一行：回车就是写完了。
document.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || event.isComposing) return;
  const tape = event.target.closest?.('.note.is-tape');
  if (!tape) return;
  event.preventDefault(); event.stopPropagation();
  document.activeElement?.blur(); select(null);
}, true);

board.addEventListener('pointerdown', () => select(null));
board.addEventListener('dblclick', event => {
  if (!town || event.target !== board || !state?.editable) return;
  const rect = board.getBoundingClientRect();
  void addNote({ x: Math.max(0, event.clientX - rect.left), y: Math.max(0, event.clientY - rect.top) });
});
board.addEventListener('dragover', event => { if (!isHistory()) event.preventDefault(); });
board.addEventListener('drop', event => {
  event.preventDefault(); if (isHistory() || floatId) return;
  const rect = board.getBoundingClientRect();
  const files = [...event.dataTransfer.files];
  const point = { x: Math.max(0, event.clientX - rect.x), y: Math.max(8, event.clientY - rect.y) };
  stageImages('board', () => addIndependentPhoto(files, point));
});
document.addEventListener('paste', event => {
  if (!town || !state?.editable || event.target.closest('.editor, input, dialog')) return;
  const files = [...(event.clipboardData?.files || [])].filter(file => file.type.startsWith('image/'));
  if (!files.length) return;
  event.preventDefault();
  stageImages('board', () => addIndependentPhoto(files, { x: viewport.scrollLeft + 40, y: viewport.scrollTop + 40 }));
});
document.addEventListener('keydown', event => {
  // 不在输入时，Ctrl+Z 把最近撕掉的那张拼回来。
  if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === 'z' && torn.size
      && !event.target.closest?.('.editor, input, textarea, dialog')) {
    event.preventDefault(); mendTorn([...torn.keys()].at(-1)); return;
  }
  if (event.key === 'Escape') { endGesture(); select(null); document.activeElement?.blur(); }
  // 整贴删除仅在框内按钮发生；Delete/Backspace 始终留给正文编辑。
});
api.onState(render);
api.onFocus(id => focusEditor(id));
api.onNotice(announce);
// 桌面贴正落回画板原位：先藏着画板上这张，纸落稳了再露出来。
api.onLanding?.((id, active) => nodes.get(id)?.classList.toggle('is-landing', active === true));
// 桌面贴里点的「找相关」「来源」，在小镇窗口里接着打开。
api.onOpenMemory?.(query => {
  if (floatId || !query) return;
  if (query.source) void openMemoryOriginal(query.source);
  else openMemory({ anchor: query.anchor, mode: 'related' });
});
api.onFlushRequest(token => {
  commitAllTorn();
  const ready = !pendingImages.size && ![...composingPhotoInputs].some(input => input.isConnected)
    && [...formalEditors.values()].every(({ instance }) => instance.flush());
  api.flushReady(token, ready);
});
document.getElementById('restorePhoto').onclick = () => {
  if (lastDeletedPhoto) api.restorePhoto(lastDeletedPhoto);
  lastDeletedPhoto = null;
  document.getElementById('restorePhoto').hidden = true;
};
document.getElementById('photoSettings').addEventListener('change', event => {
  const control = event.target;
  if (!photoSettingsId || !state?.editable || !['frame', 'tapeLayout', 'tapeCount', 'rot'].includes(control.name)) return;
  const value = ['tapeCount', 'rot'].includes(control.name) ? Number(control.value) : control.value;
  api.patch({ id: photoSettingsId, [control.name]: value });
});
document.getElementById('photoSettings').addEventListener('close', () => { photoSettingsId = null; });
if (floatId && api.passThrough) {
  let through = false;
  // 鼠标在不在纸上：折起的那一条平时半透明，鼠标在纸上才清楚。移出纸面、移出窗口一定变回半透明。
  const near = value => document.body.classList.toggle('is-near', value);
  const sync = event => {
    const paper = document.querySelector('.note')?.getBoundingClientRect();
    // 饮品一排的「喝」压住右边框伸出纸外，那一截也算在纸上，免得点下去穿透到桌面。
    const outside = (!paper || event.clientX < paper.left || event.clientX >= paper.right || event.clientY < paper.top || event.clientY >= paper.bottom)
      && !event.target.closest?.('.sip');
    near(!outside);
    // 按着鼠标（正在拖动、选字）时不切换穿透，免得拖到一半失手。
    if (event.buttons) return;
    const overTools = !!event.target.closest?.('.tools, .line-menu, dialog, .tear-pile');
    const next = outside && !overTools;
    if (next !== through) { through = next; api.passThrough(next); }
  };
  window.addEventListener('mousemove', sync);
  window.addEventListener('mouseleave', () => { near(false); if (through) { through = false; api.passThrough(false); } });
  document.addEventListener('mouseleave', () => near(false));
  // 主进程在拖动、缩放前后把开关关掉了，这边的记录也跟着归零，下一次移动再按光标位置重新判断。
  api.onPassReset?.(() => { through = false; });
  // 窗口重新拿到焦点时一律先关掉，别让开关停在旧状态。
  window.addEventListener('focus', () => { if (through) { through = false; api.passThrough(false); } });
}
/* ---- 「⋯」菜单：点别处、按 Esc 就收起 ---- */
document.addEventListener('pointerdown', event => { if (!event.target.closest?.('.tools')) closeMenus(); }, true);
document.addEventListener('keydown', event => { if (event.key === 'Escape') closeMenus(); });

/* ---- 桌面贴：折起来 / 展开、拖缩放角改大小 ---- */
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
let folded = false;
let foldFeel = { ms: 220 };
// 折起后的那一条：一排「第一行 + 口 + 小熊头」，存在感低，整条都能拖，不能选字。
const FOLDED = { width: 220, height: 34 };
/** 把第一行原样（标题的蜡笔底、要点符号等）复制进那一条；第一行是空行就是一条空白纸。 */
function fillStrip(note) {
  let strip = note.querySelector('.fold-strip');
  if (!strip) {
    strip = document.createElement('div'); strip.className = 'fold-strip'; strip.setAttribute('aria-hidden', 'true');
    note.append(strip);
  }
  const line = document.createElement('div'); line.className = 'draft fold-line';
  const first = note.querySelector('.editor p');
  if (first) {
    const copy = first.cloneNode(true);
    copy.removeAttribute('contenteditable');
    copy.style.paddingLeft = '';
    line.append(copy);
  }
  strip.replaceChildren(line);
}
async function setFolded(value) {
  const note = document.querySelector('.note');
  if (!floatId || !note || folded === value) return;
  closeMenus();
  api.feel?.().then(next => { if (next?.fold) foldFeel = next.fold; }, () => {});
  const ms = reducedMotion ? 0 : foldFeel.ms;
  const box = note.getBoundingClientRect();
  const clip = (width, height) => `inset(0 ${Math.max(0, width - FOLDED.width)}px ${Math.max(0, height - FOLDED.height)}px 0)`;
  if (value) {
    folded = true;
    document.activeElement?.blur();
    getSelection()?.removeAllRanges();
    fillStrip(note);
    // 纸从右下往左上折小：先在窗口里折好，再把窗口收成一条。
    if (ms) await note.animate([{ clipPath: 'inset(0 0 0 0)' }, { clipPath: clip(box.width, box.height) }], { duration: ms, easing: 'cubic-bezier(.4, 0, .2, 1)' }).finished.catch(() => {});
    document.body.classList.add('is-folded');
    api.fold({ id: floatId, folded: true, width: FOLDED.width, height: FOLDED.height });
  } else {
    folded = false;
    document.body.classList.remove('is-folded');
    // 先把窗口放回原来的大小，再把纸展开。
    api.fold({ id: floatId, folded: false });
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const now = note.getBoundingClientRect();
    if (ms) note.animate([{ clipPath: clip(now.width, now.height) }, { clipPath: 'inset(0 0 0 0)' }], { duration: ms, easing: 'cubic-bezier(.4, 0, .2, 1)' });
    focusEditor(floatId);
  }
}
if (floatId) {
  // 折着的时候双击那一条也能展开（按钮之外的快捷方式）。
  document.addEventListener('dblclick', event => {
    if (folded && event.target.closest?.('.note') && !event.target.closest('.tools')) setFolded(false);
  });
  document.addEventListener('scroll', event => {
    const target = event.target === document ? document.scrollingElement : event.target;
    // 折着的时候只露第一行：内容不跟着光标滚下去。
    if (folded && target?.classList?.contains('note-scroll')) target.scrollTop = 0;
    // 桌面贴的外框不滚：长贴里换行、聚焦时浏览器会连外层一起滚，纸的上沿（拖动条和按钮）就被推出窗口。
    // 只有贴自己的内容区可以滚。
    if (target && !target.classList?.contains('note-scroll') && (target.scrollTop || target.scrollLeft)) {
      target.scrollTop = 0; target.scrollLeft = 0;
    }
  }, true);
}
let floatResize = null;
function beginFloatResize(event, id, handle) {
  if (event.button !== 0 || folded) return;
  event.preventDefault(); event.stopPropagation();
  const note = document.querySelector('.note');
  const rect = note.getBoundingClientRect();
  floatResize = { id, handle, pointerId: event.pointerId, startX: event.screenX, startY: event.screenY, width: rect.width, height: rect.height };
  handle.setPointerCapture(event.pointerId);
}
document.addEventListener('pointermove', event => {
  if (!floatResize || event.pointerId !== floatResize.pointerId) return;
  const width = Math.round(Math.max(220, Math.min(760, floatResize.width + event.screenX - floatResize.startX)));
  const height = Math.round(Math.max(180, Math.min(940, floatResize.height + event.screenY - floatResize.startY)));
  if (width === floatResize.lastWidth && height === floatResize.lastHeight) return;
  floatResize.lastWidth = width; floatResize.lastHeight = height;
  api.floatSize({ id: floatResize.id, width, height, done: false });
});
function endFloatResize(event) {
  if (!floatResize || (event?.pointerId != null && event.pointerId !== floatResize.pointerId)) return;
  const current = floatResize; floatResize = null;
  if (current.lastWidth) api.floatSize({ id: current.id, width: current.lastWidth, height: current.lastHeight, done: true });
  try { current.handle.releasePointerCapture(current.pointerId); } catch { /* 已释放 */ }
}
document.addEventListener('pointerup', endFloatResize);
document.addEventListener('pointercancel', endFloatResize);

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

api.get().then(next => { render(next); if (floatId) select(floatId); });
