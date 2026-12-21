// 每日整理卡呈现与弹窗逻辑：从 town.js 拆出；跨日携带反馈（celebrateCarry / markCarried）留在 town.js 供共用。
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
  chain.setAttribute('aria-label', reviewWord('order'));
  for (const step of steps) write('span', step, write('li', '', chain));
}

// 主题里各条的先后：定下来的在前，做完的放最后。
const MINUTES_ORDER = { decision: 0, memo: 1, fact: 2, done: 3 };

/**
 * 整理卡上「还挂着的」那张小便签：和便利贴一样，右上角一个「⋯」，里面「带到今天」。
 * 点了整块变成今天的一张新贴：第一行写是哪天还挂着的，下面每条一行 ☐。不新增动作、不记来源。
 */
function carryMenu(block, texts, date) {
  if (!texts.length || !state?.accountEditable) return;
  const tools = document.createElement('div'); tools.className = 'tools';
  const menu = document.createElement('div'); menu.className = 'more-menu'; menu.setAttribute('role', 'menu');
  const entry = iconButton('reuse', reviewWord('carry'), () => { closeMenus(); void carryToToday(texts, date, block); }, 'menu-item');
  entry.setAttribute('role', 'menuitem');
  const caption = document.createElement('span');
  caption.textContent = reviewWord('carry');
  entry.append(caption);
  menu.append(entry);
  const more = iconButton('more', reviewWord('more'), () => {
    const open = !block.classList.contains('menu-open');
    closeMenus();
    block.classList.toggle('menu-open', open);
  }, 'more');
  more.setAttribute('aria-haspopup', 'menu');
  tools.append(more, menu);
  block.append(tools);
}

async function carryToToday(texts, date, block) {
  if (!state) return;
  const dialog = document.getElementById('dailyReview');
  const day = date === state.today ? reviewWord('today') : dayLabel(new Date(date + 'T00:00:00Z'));
  const text = [reviewWord('carryTitle', { day }), ...texts.map(line => `☐ ${line}`)].join('\n');
  const body = JSON.stringify({ version: 2, text, marks: { v: 1, hl: {} }, images: [] });
  if (state.viewDate !== state.today) {
    // 留在当前过去这一天，不关整理卡、不强切回今天（用户 12-05）。
    const created = await api.add({ body, toToday: true }).catch(() => null);
    if (!created) { announce(reviewWord('carryError')); return; }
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
    const caption = reviewWord('view', { title: sheet.title });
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
    write('h3', reviewWord('open'), block);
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
 * 历史页用 Past 变体，其余状态共用同一条。
 */
const reviewWord = (key, params) => NotePair.t('review.' + key, params);
const REVIEW_WORDS = ["reading","running","pending","queued","empty","unconfigured","failed","unsynced","stale","offline","kept"];
const PAST_WORDS = ["reading","running","pending","empty"];

// 没整理时卡上那段胶带写什么、点了做什么；没写的状态不给胶带。
const REVIEW_ASK = { pending: ['ask', true], failed: ['retry', true], unsynced: ['retry', true], offline: ['retry', true], queued: ['check', false] };

/**
 * 整理卡：拉出来只读已有的整理，不自动整理；只有跨日时后台会自己理一次，其余都由他自己点。
 * 关闭旁边的小图标是「再理一次」：先出新的，成功了才换掉旧的。
 */
async function openDailyReview(run = false) {
  const date = state?.viewDate;
  if (!date || !isHistory() || !kbVisible()) return;
  const request = ++reviewRequest;
  const past = isHistory() ? 1 : 0;
  const words = key => reviewWord(past && PAST_WORDS.includes(key) ? key + 'Past' : key);
  const action = document.getElementById('openDailyReview');
  const dialog = document.getElementById('dailyReview');
  const content = document.getElementById('dailyReviewBody');
  if (!reviewRerun) {
    reviewRerun = iconButton('redo', reviewWord('redo'), () => void openDailyReview(true), 'review-rerun');
    dialog.querySelector('form').prepend(reviewRerun);
  }
  reviewRerun.title = reviewWord('redo');
  reviewRerun.setAttribute('aria-label', reviewRerun.title);
  const write = (tag, value, parent = content) => {
    const element = document.createElement(tag);
    element.textContent = value;
    parent.append(element);
    return element;
  };
  // 标题里写明是哪一天，免得把过去某天的整理当成今天的。
  document.getElementById('dailyReviewTitle').textContent = past
    ? reviewWord('day', { date: dayLabel(new Date(date + 'T00:00:00Z')) }) : reviewWord('soFar');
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
      kept = review && review.status !== 'failed' && REVIEW_WORDS.includes(review.status) ? words(review.status) : words('kept');
      review = old;
    }
  }
  if (request === reviewRequest) action.disabled = false;
  if (request !== reviewRequest || !dialog.open || state?.viewDate !== date) return;
  content.replaceChildren();
  if (review?.status !== 'ready') {
    const status = !review ? 'offline' : review.status === 'running' ? 'queued' : REVIEW_WORDS.includes(review.status) ? review.status : 'pending';
    if (state.solo && !state.aiReady && !['offline', 'empty'].includes(status)) {
      write('p', reviewWord('setup')).className = 'review-wait';
      const button = write('button', boardWord('configure'));
      button.type = 'button';
      button.className = 'review-ask';
      button.onclick = () => { dialog.close(); api.exit(); };
      return;
    }
    write('p', words(status)).className = 'review-wait';
    const ask = REVIEW_ASK[status];
    if (ask && !(status === 'pending' && run)) {
      const button = write('button', reviewWord(ask[0]));
      button.type = 'button';
      button.className = 'review-ask';
      button.onclick = () => void openDailyReview(ask[1]);
    }
    return;
  }
  reviewRerun.hidden = false;
  if (kept) write('p', kept).className = 'review-slip';
  const { summary, structure = {} } = review.result;
  const stamp = review.capturedAt ? new Intl.DateTimeFormat(NotePair.locale, {
    timeZone: state.timezone || 'Asia/Singapore', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(new Date(review.capturedAt)) : '';
  const weekday = dayFormat(new Date(date + 'T00:00:00Z'), { weekday: 'long' });
  write('p', [date, weekday, ...(stamp ? [reviewWord('through', { time: stamp })] : [])].join('  ·  ')).className = 'review-date';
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
    listInto(reviewWord('open'), structure.todos, 'review-todos');
    const todos = threads.querySelector('.review-todos');
    if (todos) carryMenu(todos, structure.todos, date);
    listInto(reviewWord('decisions'), points, 'review-decisions');
    listInto(reviewWord('remember'), structure.memories?.filter(text => !structure.todos?.includes(text)), 'review-memories');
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
    if (more) { more.className = 'review-more'; write('summary', reviewWord('details'), more); }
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
