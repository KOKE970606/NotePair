const kbWord = (key, params) => NotePair.t('kb.' + key, params);
// 知识库窗口（0.3 主线）：按标签翻打了星寄进来的想法。
// 左边一列标签胶带（按条目多少排）；右边一页：熊理的汇总是这一页的焦点（只读、能复制、能再理一次），
// 下面退后一层是理出它的那些条目：只是回原文的路，一条一行「日期 · 熊起的大致标题 · 原文」（用户 11-24），
// 标题能就地改、条目能撕。汇总分主次两层，次点缩进、小一号、铅笔色，不折叠。
// 一条也理汇总；没有汇总时（没配、没理出来、「没贴标签」那页）标题下面露出熊清理过的正文。
// 标签：双击改名，拖到另一个上合并，撕掉只摘标签。没有搜索框。所有动作都落在「抽出来、放回去、撕掉」里。
'use strict';

const kb = window.doubearKb;
const UNTAGGED = 'untagged';
/** 几条起才理汇总（和主机的 MIN_SUMMARY 一样）：一条也理（用户 11-24）。 */
const MIN_SUMMARY = 1;
const ICONS = {
  redo: '<path d="M4.4 4.8 14.2 4.2 14.8 16.4 4.8 16.9Z"/><path class="line" d="M6.8 8.4h4.8M7 11.2h3.8"/><path class="red" d="M19.4 9.6C21.2 14.6 18 20 12.2 20.3 10.4 20.4 8.8 19.9 7.6 19"/><path class="red" d="M17.2 10.9 19.4 9.4 20.8 11.8"/>',
  copy: '<path class="shade" d="M4.4 3.8 14.8 3.4 15.2 15.8 4.8 16.2Z"/><path d="M8.6 7.6 19.4 7.2 19.8 20.4 9 20.8Z"/><path class="line" d="M11.4 11.4h5.4M11.6 14.2h4.6M11.6 17h3.4"/>',
  tear: '<path d="M4.2 4.4 19.4 3.8 19.8 11 16.8 12.6 14 10.8 11 13 8.2 11 6 12.8 4.2 11.6Z"/><path d="M4.4 14.8 6.2 16 8.4 14.2 11.2 16.2 14.2 14 17 15.8 19.8 14.4 20 20 4.6 20.4Z"/><path class="red" d="M6 12.8 8.2 11 11 13 14 10.8 16.8 12.6"/>',
  // 原文（0.3-第 5 步新画）：一张纸，红箭头往回指。
  original: '<path d="M8.4 4.2 19.4 3.8 19.8 19.6 8.8 20Z"/><path class="line" d="M11.4 8.2h5.6M11.6 11h4.6M11.6 13.8h5"/><path class="red" d="M2.8 15.8h8.4M5.8 12.8l-3 3 3 3"/>',
};
const PAGE_DOODLES = ['sun-1.png', 'flowers.png', 'tulip.png', 'cloud.png', 'bird-1.png', 'smile-1.png', 'daisy.png'];
function pageDoodleFor(name) {
  let hash = 0;
  for (const ch of String(name || '')) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return PAGE_DOODLES[hash % PAGE_DOODLES.length];
}
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
let tearFeel = { ms: 420, undoMs: 6000, scraps: 7 };
const $ = id => document.getElementById(id);
const tagsEl = $('kbTags');
const pageEl = $('kbPage');
const nowEl = $('kbNow');
const countEl = $('kbCount');
const stamp = countEl.parentElement;
const compactCount = $('kbCompactCount');
let overview = { tags: [], untagged: 0, pending: 0 };
let current = null;
let page = null;
let lastRenderedTag = null;
/** 汇总按标签各记各的：哪几页熊正在理、哪页理失败过（失败时的条目样子）、给哪页留了一句话。 */
const summarizing = new Set();
const failedFor = new Map();
const summaryNotes = new Map();
const torn = new Set();
/** 正在拖标签、改名、改一条的时候，别整页重画（窗口拿到焦点时会刷新一次）。 */
let busyHands = 0;
const handsBusy = () => busyHands > 0 || !!document.querySelector('.kb-rename') || document.activeElement?.classList?.contains('kb-text');

function iconButton(name, label, run, extra = '') {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `ink-button ${extra}`.trim();
  button.title = label;
  button.setAttribute('aria-label', label);
  button.innerHTML = `<svg class="ink" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;
  button.addEventListener('click', event => { event.stopPropagation(); run(event); });
  return button;
}

let statusTimer = 0;
function say(text) {
  const el = $('kbStatus');
  el.textContent = text;
  el.hidden = !text;
  clearTimeout(statusTimer);
  if (text) statusTimer = setTimeout(() => { el.hidden = true; }, 3200);
}

async function call(method, path, body) {
  try { return await kb.call(method, path, body); } catch { return { status: 0, data: {} }; }
}

/* ---------------- 整页 ---------------- */

// 每次目录或正文请求只准最新的一次落纸。翻页和重试都可能先于旧响应完成。
const kbLoading = paperLoading($('kbLoading'));
let reading = false, request = 0, session = 0;
function readFailure(status, notFound = false) {
  if (status === 401 || status === 403) {
    // 明确失去身份时丢掉旧目录和旧页，旧账号的汇总回执也不能写回同名新页。
    session++;
    request++;
    endRead();
    overview = { tags: [], untagged: 0, pending: 0 };
    current = lastRenderedTag = null;
    summarizing.clear();
    failedFor.clear();
    summaryNotes.clear();
    nowEl.disabled = false;
    say('');
    renderNow();
    renderTags();
    showEmptyPage('login');
  } else if (notFound) showEmptyPage('gone');
  else if (page) say(kbWord('offline'));
  else showEmptyPage('offline');
}
async function refresh() {
  const turn = ++request;
  reading = true;
  if (!page && !emptyMessage) kbLoading.wait(() => kbWord('openingIndex'), current != null);
  try {
    const r = await call('GET', '/api/notes/kb/overview');
    if (turn !== request) return;
    if (r.status !== 200) return readFailure(r.status);
    overview = r.data;
    renderNow();
    const ids = [...overview.tags.map(t => t.id), ...(overview.untagged ? [UNTAGGED] : [])];
    if (!ids.includes(current)) current = ids[0] ?? null;
    const first = !tagsEl.children.length;
    renderTags();
    if (current) {
      if (first && !calm) tagsEl.animate([{ opacity: 0, transform: 'translateY(3px)' }, {}], { duration: 185, easing: 'ease-out' });
      await openTag(current);
    } else showEmptyPage('empty');
  } finally {
    if (turn === request) endRead();
  }
}

function endRead() {
  reading = false;
  kbLoading.finish();
}

let emptyMessage;
function showEmptyPage(text) {
  emptyMessage = text;
  page = null;
  stamp.hidden = true;
  pageEl.replaceChildren(stamp, empty(kbWord(text)));
  if (text !== 'empty') {
    const retry = document.createElement('button');
    retry.className = 'kb-retry';
    retry.textContent = kbWord('retryLoad');
    retry.addEventListener('click', () => {
      if (reading) return;
      emptyMessage = null;
      pageEl.replaceChildren(stamp);
      void refresh();
    });
    pageEl.append(retry);
  }
}

function empty(text) {
  const p = document.createElement('p');
  p.className = 'kb-empty';
  p.textContent = text;
  return p;
}

/* ---------------- 现在就理 ---------------- */

/** 还有星没寄才出现；没东西可理就藏起来（用户 11-23）。 */
function renderNow() {
  const n = overview.pending || 0;
  nowEl.hidden = n <= 0;
  if (nowEl.disabled) nowEl.textContent = kbWord('busy');
  else {
    const number = document.createElement('b');
    number.textContent = String(n);
    nowEl.replaceChildren(kbWord('now'), number);
  }
  nowEl.title = kbWord('pending', { n });
}
nowEl.addEventListener('click', async () => {
  nowEl.disabled = true;
  nowEl.textContent = kbWord('busy');
  const owner = session;
  const r = await call('POST', '/api/notes/kb/run', {});
  if (owner !== session) return;
  if (r.status === 401 || r.status === 403) return readFailure(r.status);
  nowEl.disabled = false;
  const d = r.data || {};
  if (r.status !== 200) say(d.error || kbWord('fail'));
  else if (d.status === 'unconfigured') say(kbWord('setup'));
  else if (d.left) say(kbWord('left', d));
  await refresh();
});

/* ---------------- 左边的标签 ---------------- */

function renderTags() {
  const multi = overview.tags.filter(tag => tag.count > 1);
  const single = overview.tags.filter(tag => tag.count <= 1);
  const nodes = [];
  for (const tag of multi) nodes.push(tagRow(tag.id, tag.name, tag.count));
  if (multi.length && single.length) {
    const sep = document.createElement('span');
    sep.className = 'kb-tags-sep';
    sep.textContent = kbWord('single');
    nodes.push(sep);
  }
  for (const tag of single) nodes.push(tagRow(tag.id, tag.name, tag.count));
  if (overview.untagged) nodes.push(tagRow(UNTAGGED, kbWord('untagged'), overview.untagged));
  tagsEl.replaceChildren(...nodes);
}

function tagRow(id, name, count) {
  const row = document.createElement('div');
  row.className = 'kb-tagrow';
  row.dataset.id = id;
  row.dataset.name = name;
  row.classList.toggle('is-on', id === current);
  row.classList.toggle('is-untagged', id === UNTAGGED);
  row.classList.toggle('is-single', id !== UNTAGGED && count <= 1);
  const tape = document.createElement('button');
  tape.type = 'button';
  tape.className = 'kb-tape';
  tape.title = id === UNTAGGED ? kbWord('noTags') : kbWord('edit', { name });
  tape.setAttribute('aria-pressed', String(id === current));
  const label = document.createElement('span');
  label.textContent = name;
  tape.append(label);
  if (id === UNTAGGED || count > 1) {
    const small = document.createElement('small');
    small.textContent = String(count);
    tape.append(small);
  }
  row.append(tape);
  if (id !== UNTAGGED) {
    tape.addEventListener('dblclick', () => rename(row, id, name));
    dragToMerge(tape, row, id);
    tape.addEventListener('click', event => { if (!event.detail) void select(id); });
    row.append(iconButton('tear', kbWord('remove'), () => tearTag(row, id, name), 'kb-tear'));
  } else tape.addEventListener('click', () => select(id));
  return row;
}

async function select(id) {
  if (current === id) return;
  current = id;
  for (const row of tagsEl.querySelectorAll('.kb-tagrow')) {
    const on = row.dataset.id === id;
    row.classList.toggle('is-on', on);
    row.querySelector('.kb-tape')?.setAttribute('aria-pressed', String(on));
  }
  await openTag(id);
}

/** 双击改名：就地写，回车或点别处存，Esc 不改。改成和另一个标签一样，就并进那一个。 */
function rename(row, id, name) {
  const tape = row.querySelector('.kb-tape');
  const input = document.createElement('input');
  input.className = 'kb-rename';
  input.value = name;
  input.maxLength = 48;
  tape.replaceWith(input);
  input.focus();
  input.select();
  let done = false;
  const finish = async save => {
    if (done) return;
    done = true;
    const next = input.value.trim();
    if (!save || !next || next === name) { renderTags(); return; }
    const r = await call('POST', '/api/notes/kb/tag/rename', { id, name: next });
    if (r.status === 200 && r.data?.into) { current = r.data.into; say(kbWord('merged', { name: next })); }
    else if (r.status !== 200) say(kbWord('renameFail'));
    await refresh();
  };
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); void finish(true); }
    if (event.key === 'Escape') { event.preventDefault(); void finish(false); }
  });
  input.addEventListener('blur', () => void finish(true));
}

/** 按住一个标签拖到另一个上松手：并成一个（放回去）。只点一下就是打开这一页。 */
function dragToMerge(tape, row, id) {
  tape.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    const start = { x: event.clientX, y: event.clientY };
    let ghost = null;
    let target = null;
    const pointer = event.pointerId;
    busyHands++;
    const move = e => {
      if (e.pointerId !== pointer) return;
      if (!ghost && Math.hypot(e.clientX - start.x, e.clientY - start.y) < 6) return;
      if (!ghost) {
        ghost = tape.cloneNode(true);
        ghost.classList.add('kb-ghost');
        document.body.append(ghost);
        row.classList.add('is-dragging');
      }
      ghost.style.left = `${e.clientX - 20}px`;
      ghost.style.top = `${e.clientY - 14}px`;
      const hit = document.elementsFromPoint(e.clientX, e.clientY).map(el => el.closest?.('.kb-tagrow')).find(r => r && r !== row && r.dataset.id !== UNTAGGED) || null;
      if (hit !== target) { target?.classList.remove('is-target'); target = hit; target?.classList.add('is-target'); }
    };
    const end = async e => {
      if (e.pointerId !== pointer) return;
      document.removeEventListener('pointermove', move, true);
      document.removeEventListener('pointerup', end, true);
      document.removeEventListener('pointercancel', end, true);
      busyHands--;
      row.classList.remove('is-dragging');
      target?.classList.remove('is-target');
      if (!ghost) { if (e.type === 'pointerup') void select(id); return; }
      const into = e.type === 'pointerup' ? target : null;
      if (into && !calm) {
        const box = into.querySelector('.kb-tape').getBoundingClientRect();
        // 动画只是样子：窗口在后台时动画会停住，最多等 0.3 秒就往下走。
        const flight = ghost.animate([{ opacity: 1 }, { left: `${box.left}px`, top: `${box.top}px`, opacity: 0, transform: 'scale(.6) rotate(8deg)' }], { duration: 220, easing: 'ease-in' }).finished.catch(() => {});
        await Promise.race([flight, new Promise(resolve => setTimeout(resolve, 300))]);
      }
      ghost.remove();
      if (!into) return;
      const r = await call('POST', '/api/notes/kb/tag/merge', { from: id, into: into.dataset.id });
      if (r.status === 200) { current = into.dataset.id; say(kbWord('merged', { name: into.dataset.name || '' })); }
      else say(kbWord('mergeFail'));
      await refresh();
    };
    // 挂在整页上：拖的时候列表重画了也收得到松手。
    document.addEventListener('pointermove', move, true);
    document.addEventListener('pointerup', end, true);
    document.addEventListener('pointercancel', end, true);
  });
}

/* ---------------- 撕掉：落下、留纸屑、过了时间才算 ---------------- */

function tearAway(el, paper, commit, restore) {
  const box = el.getBoundingClientRect();
  const pile = document.createElement('button');
  pile.type = 'button';
  pile.className = 'kb-pile';
  pile.setAttribute('aria-label', kbWord('undo'));
  pile.style.setProperty('--paper', paper);
  for (let i = 0; i < tearFeel.scraps; i++) {
    const scrap = document.createElement('i');
    const size = 6 + Math.random() * 7;
    scrap.style.cssText = `left:${6 + Math.random() * 46}px;top:${10 + Math.random() * 16}px;width:${size}px;height:${size * .8}px;transform:rotate(${Math.random() * 360}deg)`;
    pile.append(scrap);
  }
  const fall = calm ? null : el.animate([{ transform: 'none', opacity: 1 }, { transform: 'translateY(30px) rotate(7deg)', opacity: 0 }], { duration: tearFeel.ms * .7, easing: 'cubic-bezier(.5, 0, .9, .5)', fill: 'forwards' });
  let placed = false;
  const placeholder = () => { if (placed) return; placed = true; el.after(pile); el.hidden = true; };
  // 落下的动画只是样子：窗口在后台时动画会停住，最多等一会儿就把纸屑放上。
  if (fall) { fall.finished.then(placeholder, placeholder); setTimeout(placeholder, tearFeel.ms); } else placeholder();
  void box;
  const pending = {
    timer: setTimeout(() => finish(true), tearFeel.undoMs),
  };
  torn.add(pending);
  function finish(keep) {
    clearTimeout(pending.timer);
    if (!torn.delete(pending)) return;
    pile.remove();
    if (keep) void commit();
    else { el.hidden = false; fall?.cancel(); restore?.(); }
  }
  pile.addEventListener('click', () => finish(false));
  pending.finish = finish;
}
// 关窗前把没到时间的撕掉都算数，免得撕了等于没撕。
addEventListener('beforeunload', () => { for (const pending of [...torn]) pending.finish(true); });

function tearTag(row, id, name) {
  tearAway(row, '#f3cf6b', async () => {
    const r = await call('POST', '/api/notes/kb/tag/delete', { id });
    if (r.status !== 200) say(kbWord('removeFail', { name }));
    if (current === id) current = null;
    await refresh();
  });
}

/* ---------------- 当前这页 ---------------- */

async function openTag(id) {
  const turn = ++request;
  reading = true;
  if (page?.tag.id !== id) {
    page = null;
    emptyMessage = null;
    stamp.hidden = true;
    pageEl.replaceChildren(stamp);
    kbLoading.wait(() => kbWord('openingPage'), true);
  }
  const r = await call('GET', `/api/notes/kb/tag?id=${encodeURIComponent(id)}`);
  if (turn !== request) return;
  endRead();
  if (current !== id) return;
  if (r.status !== 200) return readFailure(r.status, r.status === 404);
  emptyMessage = null;
  page = r.data;
  renderPage();
  // 有新条目：先显示旧的汇总，熊在后台重理，理好了换上。
  // 这一页理失败过、条目也没变：不再自己重理，等条目变了或点「再理一次」。
  const stale = page.items.length >= MIN_SUMMARY && (!page.summary || !page.summary.fresh);
  if (id !== UNTAGGED && stale && failedFor.get(id) !== itemsSig(page.items)) void summarize(id, false);
}

const itemsSig = items => items.map(i => `${i.id}:${i.text}`).join('\n');

// 条数属于当前标签。窄窗用同一枚戳里的短文字给主题和操作留位置。
function updateCount(n) {
  stamp.hidden = !n;
  countEl.classList.toggle('is-long', n >= 1000);
  countEl.textContent = kbWord('count', { n });
  compactCount.textContent = n === 1 ? kbWord('compactOne', { n }) : kbWord('compactMany', { n });
}

function renderPage() {
  if (!page) return;
  const parts = [];
  const head = document.createElement('header');
  head.className = 'kb-page-head';
  if (page.items.length) {
    const doodle = document.createElement('img');
    doodle.className = 'kb-page-doodle';
    doodle.src = `../assets/looseleaf/doodle/${pageDoodleFor(page.tag.name)}`;
    doodle.alt = '';
    doodle.setAttribute('aria-hidden', 'true');
    doodle.draggable = false;
    head.append(doodle);
  }
  const title = document.createElement('h2');
  title.textContent = page.tag.id === UNTAGGED ? kbWord('untagged') : page.tag.name;
  head.append(title, stamp);
  updateCount(page.items.length);
  const sums = page.tag.id !== UNTAGGED && page.items.length >= MIN_SUMMARY;
  const hasSummary = sums && !!page.summary?.text;
  parts.push(sums ? summarySheet(head) : head);
  if (!page.items.length) parts.push(empty(kbWord('blank')));
  else {
    // 有汇总时条目退后一层：小一号、铅笔色，一条只有一行标题。没有汇总时标题下面露出正文。
    const from = document.createElement('p');
    from.className = 'kb-from';
    const count = hasSummary && page.summary.fresh ? page.summary.sourceCount : null;
    from.textContent = kbWord('all', { n: page.items.length });
    if (count === page.items.length) from.textContent = kbWord('source', { n: count });
    else if (count > 0 && count < page.items.length) from.textContent = kbWord('latest', { n: count, total: page.items.length });
    const list = document.createElement('ul');
    list.className = 'kb-items';
    list.classList.toggle('is-quiet', hasSummary);
    for (const item of page.items) list.append(itemRow(item));
    parts.push(from, list);
  }
  const switched = lastRenderedTag !== page.tag.id;
  lastRenderedTag = page.tag.id;
  pageEl.replaceChildren(...parts);
  if (switched) pageEl.scrollTop = 0;
  if (switched && !calm) pageEl.animate([{ opacity: .45, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }], { duration: 190, easing: 'ease-out' });
}

/** 熊理的汇总：这一页的焦点。一点一行；两个工具收淡，鼠标停上去才明显。 */
function summarySheet(head) {
  const id = page.tag.id;
  const busy = summarizing.has(id);
  const sheet = document.createElement('section');
  sheet.className = 'kb-summary';
  sheet.classList.toggle('is-busy', busy);
  const text = page.summary?.text || '';
  sheet.classList.toggle('is-empty', !text);
  sheet.setAttribute('aria-label', kbWord('digest'));
  head.append(
    iconButton('redo', kbWord('redo'), () => void summarize(id, true)),
    ...(text ? [iconButton('copy', kbWord('copy'), () => copySummary(sheet))] : []));
  sheet.append(head);
  if (text) {
    const list = document.createElement('ul');
    list.className = 'kb-points';
    // 主点「· 」开头；次点前面多一个全角空格，挂在上一个主点下面。
    let main = null;
    for (const raw of text.split('\n')) {
      const line = raw.replace(/^[\s　]*·\s*/, '').trim();
      if (!line) continue;
      const li = document.createElement('li');
      li.textContent = line;
      if (/^[\s　]/.test(raw) && main) {
        let sub = main.querySelector('ul');
        if (!sub) { sub = document.createElement('ul'); sub.className = 'kb-sub'; main.append(sub); }
        sub.append(li);
      } else { list.append(li); main = li; }
    }
    sheet.append(list);
  }
  const note = busy ? (text ? kbWord('older') : kbWord('working')) : (summaryNotes.get(id) || (text ? '' : kbWord('pendingSummary')));
  if (note) {
    const small = document.createElement('p');
    small.className = 'kb-note';
    small.textContent = note;
    sheet.append(small);
  }
  return sheet;
}

async function summarize(id, manual) {
  if (summarizing.has(id)) return;
  const owner = session, before = page.summary?.text, signature = itemsSig(page.items);
  summarizing.add(id);
  summaryNotes.delete(id);
  if (manual) failedFor.delete(id);
  if (current === id) renderPage();
  const r = await call('POST', '/api/notes/kb/summary', { tagId: id });
  if (owner !== session) return;
  if (r.status === 401 || r.status === 403) return readFailure(r.status);
  summarizing.delete(id);
  const status = r.status === 200 ? r.data?.status : 'failed';
  const fresh = current === id && page?.tag.id === id;
  if (fresh && (page.summary?.text !== before || signature !== itemsSig(page.items))) {
    // 摘要生成期间已重读了更新的来源或摘要，保留当前页。
    renderPage();
    return;
  }
  if (status === 'ready' && r.data.summary) {
    failedFor.delete(id);
    if (fresh) page.summary = r.data.summary;
  } else if (status === 'unconfigured') summaryNotes.set(id, kbWord('missing'));
  else if (status !== 'empty' && status !== 'single') {
    if (fresh) failedFor.set(id, itemsSig(page.items));
    summaryNotes.set(id, kbWord('retry'));
  }
  // 理好的时候已经翻到别的页：那一页下次打开就是新的。
  if (fresh) renderPage();
}

function copySummary(sheet) {
  const text = page?.summary?.text;
  if (!text) return;
  kb.copy(text);
  // 不出「已复制」：纸面上揭起一层薄影再落下，和小镇的复制一样。
  if (calm) return;
  sheet.animate([{ transform: 'none' }, { transform: 'translate(-4px, -7px) rotate(-1.2deg)', offset: .45 }, { transform: 'none' }], { duration: 420, easing: 'cubic-bezier(.3, .7, .4, 1)' });
}

function itemRow(item) {
  const row = document.createElement('li');
  row.className = 'kb-item';
  const time = document.createElement('time');
  time.dateTime = item.date;
  time.textContent = `${Number(item.date.slice(5, 7))}-${String(Number(item.date.slice(8, 10))).padStart(2, '0')}`;
  const main = document.createElement('div');
  main.className = 'kb-main';
  // 标题：熊起的一个大致的名字，老条目是正文第一行压一压。就地改：点别处（或回车）才存，只改标题，正文和汇总不动。
  const title = document.createElement('div');
  title.className = 'kb-text kb-title';
  title.contentEditable = 'plaintext-only';
  title.spellcheck = false;
  title.textContent = item.title || item.text;
  title.setAttribute('aria-label', kbWord('rename'));
  title.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); title.blur(); }
    if (event.key === 'Escape') { title.textContent = item.title; title.blur(); }
  });
  title.addEventListener('blur', async () => {
    const next = title.textContent.replace(/\s+/g, ' ').trim();
    if (!next) { title.textContent = item.title; return; }
    if (next === item.title) return;
    const r = await call('POST', '/api/notes/kb/item', { id: item.id, title: next });
    if (r.status === 200) { item.title = next; item.edited = true; }
    else { title.textContent = item.title; say(kbWord('notSaved')); }
  });
  main.append(title);
  // 没有汇总时，标题下面露出熊清理过的正文（只读；要看当时的样子点「原文」）。
  const body = document.createElement('div');
  body.className = 'kb-gist';
  body.textContent = item.text;
  main.append(body);
  const sourceLabel = item.kind === 'sketch' ? kbWord('sketch') : item.noteId ? kbWord('note') : kbWord('review');
  const original = iconButton('original', sourceLabel, () => kb.original({ date: item.date, noteId: item.noteId }));
  const tear = iconButton('tear', kbWord('tear'), () => tearAway(row, '#fffdf6', async () => {
    const r = await call('POST', '/api/notes/kb/item/delete', { id: item.id, deleted: true });
    if (r.status !== 200) say(kbWord('tearFail'));
    await refresh();
  }), 'kb-tear');
  row.append(time, main, original, tear);
  return row;
}

/* ---------------- 窗口 ---------------- */

// 系统标题栏会接管鼠标，页面画不出抓手。这里只接管顶栏空白和标题，按钮照常点击。
const bar = document.querySelector('.kb-bar');
let grip = null;
bar.addEventListener('pointerdown', event => {
  if (grip || event.button !== 0 || !event.isPrimary || event.target.closest('button')) return;
  bar.setPointerCapture(event.pointerId);
  grip = { id: event.pointerId, x: event.clientX / innerWidth, y: event.clientY };
  bar.classList.add('is-grabbing');
});
bar.addEventListener('pointermove', event => {
  if (grip?.id !== event.pointerId) return;
  if (!(event.buttons & 1)) return releaseBar();
  kb.drag(grip.x, grip.y);
});
function releaseBar(event) {
  if (!grip || (event?.pointerId != null && event.pointerId !== grip.id)) return;
  const { id } = grip;
  grip = null;
  bar.classList.remove('is-grabbing');
  if (bar.hasPointerCapture(id)) bar.releasePointerCapture(id);
}
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) bar.addEventListener(type, releaseBar);
addEventListener('blur', releaseBar);
bar.addEventListener('dblclick', event => {
  if (!event.target.closest('button')) kb.toggleMaximize();
});

$('kbClose').addEventListener('click', () => kb.close());
// 窗口拿到焦点时刷新一次（别处寄来了新的、小镇里打了星）；手上正忙着就不刷。
// 首次打开已经请求了目录。只有离开后再回来才需要刷新。
let leftWindow = false;
addEventListener('blur', () => { leftWindow = true; });
addEventListener('focus', () => {
  if (leftWindow && !reading && !handsBusy()) void refresh();
  leftWindow = false;
});
Promise.resolve(kb.feel?.()).then(next => { if (next?.tear) tearFeel = { ...tearFeel, ...next.tear }; }, () => {});
void refresh();

NotePair.onChange(() => {
  kbLoading.localize();
  renderNow();
  if (handsBusy() || torn.size) {
    if (page) updateCount(page.items.length);
    return;
  }
  renderTags();
  if (page) renderPage();
  else if (emptyMessage) showEmptyPage(emptyMessage);
});
