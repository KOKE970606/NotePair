import { decoratePhoto } from './photo-card.js';

const api = window.doubearPhotos;
const ui = window.NotePair;
const wallWord = (key, params) => ui.t('photoWall.' + key, params);
const wallCount = (base, count) => wallWord(count === 1 ? base + 'One' : base + 'Many', { count });
const wallDate = (day, options) => new Intl.DateTimeFormat(ui.locale, { timeZone: 'UTC', ...options }).format(day);
const $ = id => document.getElementById(id);
const rail = $('tags'), scroll = $('scroll'), dates = $('dates'), editor = $('editor'), detail = $('detail');
const brush={
 all:'<path d="M5 6.5 4 4l14-2 2.8 15-3 .5" fill="#fff8e5"/><path d="m2.5 7.5 14-1 1.3 15-14 1z" fill="#fff7dd"/><path d="M5.5 10l9-.6.6 8-9 .6z" fill="#b6d7d3"/><path d="m6 17 3-4 2.4 2 1.3-1.2 2.3 2"/>',
 palette:'<path d="M11 3C2 3 0 14 5 18c4 4 8 3.5 8 1s-3.4-5 2-5 7-1 6-5S15.5 2 11 3Z" fill="#fff4da"/><circle fill="#ea8961" cx="7" cy="13" r="1.5"/><circle fill="#90b883" cx="10" cy="8" r="1.6"/><circle fill="#78b5d1" cx="16" cy="8" r="1.4"/>',
 cat:'<path d="M4 9 5 3l5 3h4l5-3 1 6c3 8-1 12-8 12S1 17 4 9Z" fill="#fff7df"/><path d="M8 12v1m8-1v1m-6 3q1.6 1 2-.7 1.5 2 2 .7M2 12l3 1m14 .5 3-1"/>',
 pen:'<path d="M4 20q7 1 9-1t7 0M4 15l1 3 4-1 12-12-4-3Z" fill="#fff3c4"/><path d="m5 14 4 3m5-12 4 3m-1-6 4 3"/>',
 hill:'<circle cx="16" cy="6.8" r="3" fill="#ffdf75"/><path d="m2 19 7-13 5 8 3-3 5 8z" fill="#f9f6d9"/><path d="m7 11 2 1 2-1"/>',
 plus:'<path d="m5 12 14-.5M12 5l-.3 14"/><path d="M16 3c-8-4-17 5-13 14 5 9 21 4 18-7" opacity=".65"/>',
 close:'<path d="M5 5l14 14M19 5 5 19"/>',
 tag:'<path d="M2.5 4 3 12l9 9 9-9-9-9Z" fill="#efca73"/><circle cx="8" cy="8" r="1.6" fill="#fff9e9"/>',
 check:'<path d="m4 12 5 5L20 5" stroke-width="2.5"/>',
 minus:'<path d="M5 12h14"/>',
 stack:'<path d="m3 8 9-5 9 5-9 5zM3 12l9 5 9-5M3 16l9 5 9-5"/>',
 tear:'<path d="M4 3h8l-3 6 4 4-5 8H4Zm13 0h3v18h-7l4-8-4-4z" fill="#fff7e0"/>',
 zoom:'<circle cx="10.5" cy="10.5" r="6.5"/><path d="m15 16 5 5M7 10.5h7m-3.5-3.4v6.5"/>',
 leaf:'<path d="M3 21Q8 13 21 5"/><path d="M8 14Q1 7 10 3q4 5-2 11M9 15q6-5 12 0-6 7-12 0" fill="#a6c396"/>',
 prev:'<path d="m16 4-9 8 9 8"/>',next:'<path d="m8 4 9 8-9 8"/>'
};
const icon=id=>'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linejoin="round" stroke-linecap="round" class="icon" aria-hidden="true">'+brush[id]+'</svg>';
const colors=['#f3cd6d','#8dcbb1','#a5ccee','#efa281','#c6b3e4','#a4cfcc'];
const line='<svg class="ruleLine" viewBox="0 0 430 12" preserveAspectRatio="none" fill="none" stroke="currentColor" aria-hidden="true"><path vector-effect="non-scaling-stroke" d="M2 7Q44 5 85 7T168 6Q214 5 259 7T347 6T428 7" stroke-linecap="round" stroke-dasharray="5 6 4 6 4 7" stroke-width="1.45"/></svg>';
function el(type, className, text) {
  const node = document.createElement(type);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}
// 内嵌图形都是上面的固定笔画，标签、日期和批注始终按纯文字放进来。
for (const [id, name] of Object.entries({ newTag: 'plus', addName: 'plus', prev: 'prev', next: 'next', earlier: 'prev',
  later: 'next', view: 'zoom', label: 'tag', untag: 'minus', trash: 'tear', clear: 'close' })) {
  $(id).insertAdjacentHTML('afterbegin', icon(name));
}
for (const dialog of document.querySelectorAll('dialog')) {
  const dismiss = dialog.querySelector('.dismiss');
  dismiss.innerHTML = icon('close');
  dismiss.onclick = () => dialog.close();
  dialog.addEventListener('click', e => {
    const r = dialog.getBoundingClientRect();
    if (e.target === dialog && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) dialog.close();
  });
}

let page, tag = '', unit = 'day', cursors = [''], busy = false, loading = false, refreshDue = false;
let anchor, preview, pendingTag = '', drag, noticeTimer, refreshTimer;
let hintKey = 'loading', activeNotice = null, editorState = null;
const picked = new Set();
const cards = new Map(), ratios = new Map();
function notice(render) {
  clearTimeout(noticeTimer);
  activeNotice = typeof render === 'function' ? render : () => String(render);
  $('notice').textContent = activeNotice();
  $('notice').hidden = false;
  noticeTimer = setTimeout(() => { activeNotice = null; $('notice').hidden = true; }, 3200);
}
function hideNotice() {
  clearTimeout(noticeTimer);
  activeNotice = null;
  $('notice').hidden = true;
}
function tagStyle(name) {
  const art = /配色|颜色|色彩/.test(name) ? 'palette' : /猫|角色|宠物|动物/.test(name) ? 'cat'
    : /插画|画风|设计|绘/.test(name) ? 'pen' : /山|风景|场景/.test(name) ? 'hill' : 'leaf';
  const hash = [...name].reduce((n, ch) => n + ch.codePointAt(0), 0);
  const color = ({ palette: 1, cat: 2, pen: 3, hill: 4 })[art] ?? (1 + hash % 5);
  return name ? { art, color: colors[color] } : { art: 'all', color: colors[0] };
}
function localizeTag(btn, count) {
  const display = btn.dataset.tag || wallWord('allPhotos');
  if (!btn.dataset.tag) btn.lastChild.textContent = display;
  btn.setAttribute('aria-label', btn.dataset.tag ? wallWord('tagFilter', { name: display }) : display);
  btn.title = wallWord('tagTitle', { name: display, count: wallCount('photoCount', count) });
}
function drawTags() {
  const left = rail.scrollLeft;
  rail.replaceChildren();
  for (const [i, item] of [{ name: '', count: page.count }, ...page.tags].entries()) {
    const btn = el('button', 'tag'), name = item.name;
    const style = tagStyle(name);
    btn.dataset.tag = name;
    btn.style.setProperty('--c', style.color);
    btn.style.setProperty('--r', [-2, 1.8, -1, 2, -1.4][i % 5] + 'deg');
    btn.innerHTML = icon(style.art);
    btn.append(el('span', '', name));
    localizeTag(btn, item.count);
    btn.setAttribute('aria-pressed', String(name === tag));
    btn.onclick = () => navigate(name, ['']);
    rail.append(btn);
  }
  rail.scrollLeft = left;
  rail.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
rail.onwheel = e => {
  if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { e.preventDefault(); rail.scrollLeft += e.deltaY; }
};
function fillStamp(ink, date) {
  const [year, month, day] = date.split('-');
  const en = ui.locale === 'en';
  const utc = new Date(Date.UTC(Number(year), Number(month || 1) - 1, Number(day || 1)));
  const top = month ? year : wallWord('stampYear');
  const main = day
    ? (en ? wallDate(utc, { month: 'short', day: 'numeric' }) : month + '.' + day)
    : month
      ? wallDate(utc, { month: 'short' })
      : year;
  const sub = day ? wallDate(utc, { weekday: en ? 'short' : 'long' }) : '';
  const small = ink.querySelector('small');
  const bold = ink.querySelector('b');
  const italic = ink.querySelector('i');
  if (small) small.textContent = top;
  if (bold) bold.textContent = main;
  if (italic) italic.textContent = sub;
}
function stamp(date, index) {
  const [, , day] = date.split('-');
  const heading = el('h2', 'rule');
  heading.innerHTML = line + line;
  const ink = el('time', 'll-imprint');
  ink.dateTime = date;
  ink.append(el('small', '', ''), el('b', '', ''));
  if (day) ink.append(el('i', '', ''));
  else {
    const sticker = el('img');
    sticker.alt = '';
    sticker.src = '../assets/looseleaf/doodle/' + ['sun-1', 'cloud', 'bird-1', 'tulip'][index % 4] + '.png';
    ink.append(sticker);
  }
  fillStamp(ink, date);
  heading.firstChild.after(ink);
  return heading;
}

// 同一组里依次放到最短的一列。原图比例由缩略图解码后回填，不拿手账上的纸框宽高裁图。
let frame = 0;
function layout() {
  frame = 0;
  const width = dates.querySelector('.masonry')?.clientWidth;
  if (!width) return;
  const columns = Math.max(2, Math.floor((width + 35) / 226));
  const gap = Math.min(46, Math.max(24, innerWidth * .03));
  const w = (width - gap * (columns - 1)) / columns;
  for (const card of cards.values()) card.style.width = w + 'px';
  for (const grid of dates.querySelectorAll('.masonry')) {
    const heights = Array(columns).fill(0);
    for (const card of grid.children) {
      const col = heights.indexOf(Math.min(...heights));
      card.style.left = (col * (w + gap)) + 'px';
      card.style.top = heights[col] + 'px';
      heights[col] += card.offsetHeight + gap;
    }
    grid.style.height = Math.max(...heights) - gap + 'px';
  }
}
function reflow() { if (!frame) frame = requestAnimationFrame(layout); }
new ResizeObserver(reflow).observe(scroll);
document.fonts.ready.then(reflow);

// 只保留可见区附近的图片解码结果，每次最多四个请求。离屏后保留实测高度。
const waiting = new Set();
let flights = 0;
function pump() {
  while (flights < 4 && waiting.size) {
    const pic = waiting.values().next().value;
    waiting.delete(pic);
    if (!pic.isConnected || !pic.near || pic.loadingNow || pic.hasAttribute('src')) continue;
    pic.loadingNow = true;
    flights++;
    api.image(pic.dataset.id, false).catch(() => '').then(src => {
      if (!pic.isConnected || !pic.near) return;
      if (src) pic.src = src;
      else pic.onerror();
    }).finally(() => { pic.loadingNow = false; flights--; pump(); });
  }
}
const nearby = new IntersectionObserver(entries => {
  for (const entry of entries) {
    const pic = entry.target;
    pic.near = entry.isIntersecting;
    if (pic.near) waiting.add(pic);
    else { waiting.delete(pic); pic.removeAttribute('src'); }
  }
  pump();
}, { root: scroll, rootMargin: '640px 0px' });

function makeCard(item, index) {
  const card = el('button', 'card photo-card-face');
  card.dataset.id = item.assetId;
  card.title = item.tags.length ? item.tags.join(' · ') : wallWord('cardHint');
  const picture = el('span', 'picture'), pic = el('img');
  pic.dataset.id = item.assetId;
  pic.alt = '';
  pic.style.aspectRatio = ratios.get(item.assetId) || 'auto 1';
  pic.onload = () => {
    if (!pic.isConnected || !pic.naturalWidth) return;
    pic.style.aspectRatio = pic.naturalWidth + ' / ' + pic.naturalHeight;
    ratios.set(item.assetId, pic.style.aspectRatio);
    reflow();
  };
  pic.onerror = () => {
    if (!pic.isConnected) return;
    nearby.unobserve(pic);
    picture.classList.add('missing');
    picture.textContent = wallWord('missingOriginal');
    reflow();
  };
  picture.append(pic);
  card.append(el('span', 'paper'), picture, el('span', 'date', item.labelDate || item.workDate));
  if (item.labelText) card.append(el('span', 'caption', item.labelText.slice(0, 400)));
  decoratePhoto(card, item);
  card.onclick = e => {
    if (busy || loading || e.detail > 1 || swallowClick) return;
    if (e.shiftKey && anchor != null) {
      for (const row of page.items.slice(Math.min(anchor, index), Math.max(anchor, index) + 1)) picked.add(row.assetId);
    } else {
      if (picked.has(item.assetId)) picked.delete(item.assetId);
      else picked.add(item.assetId);
      anchor = index;
    }
    updateSelection();
  };
  card.ondblclick = () => { if (!busy && !loading) showOriginal(index); };
  card.oncontextmenu = e => {
    e.preventDefault();
    if (busy || loading) return;
    if (!picked.has(item.assetId)) { picked.clear(); picked.add(item.assetId); anchor = index; updateSelection(); }
    editTags();
  };
  cards.set(item.assetId, card);
  nearby.observe(pic);
  return card;
}
function draw() {
  nearby.disconnect();
  waiting.clear();
  cards.clear();
  dates.replaceChildren();
  let key, grid;
  for (const [i, item] of page.items.entries()) {
    const date = item.workDate.slice(0, { day: 10, month: 7, year: 4 }[unit]);
    if (date !== key) {
      key = date;
      const group = el('section');
      grid = el('div', 'masonry');
      group.append(stamp(date, dates.childElementCount), grid);
      dates.append(group);
    }
    grid.append(makeCard(item, i));
  }
  for (const button of document.querySelectorAll('[data-unit]')) button.setAttribute('aria-pressed', String(button.dataset.unit === unit));
  for (const id of picked) if (!cards.has(id)) picked.delete(id);
  updateSelection();
  layout();
}
function size(bytes) {
  if (bytes >= 1024 ** 3) return (bytes / 1024 ** 3).toFixed(2) + ' GB';
  if (bytes >= 1024 ** 2) return (bytes / 1024 ** 2).toFixed(1) + ' MB';
  return Math.ceil(bytes / 1024) + ' KB';
}
function updateFooter() {
  $('space').innerHTML = icon('stack');
  $('space').append(wallWord('spaceSummary', { count: wallCount('photoCount', page.count), size: size(page.bytes) }));
  $('pages').hidden = !page.nextCursor && cursors.length === 1;
  $('number').textContent = cursors.length + ' / ' + Math.ceil(page.total / 60);
  $('prev').disabled = cursors.length === 1;
  $('next').disabled = !page.nextCursor;
  $('empty').hidden = page.items.length > 0;
  hintKey = 'emptyHint';
  $('hint').textContent = wallWord(hintKey);
  $('retry').hidden = true;
}
function listErrorKey(status) {
  if (status === 404) return 'hostUnsupported';
  if (status === 401 || status === 403) return 'signInAgain';
  return 'connectFailed';
}
function canRefresh() { return !busy && !drag && !loading && !document.querySelector('dialog[open]'); }
async function navigate(name, stack, keep = false) {
  if (!canRefresh()) return;
  loading = true;
  refreshDue = false;
  try {
    let data;
    for (;;) {
      const res = await api.list({ tag: name, cursor: stack.at(-1) });
      if (res.status !== 200) {
        const err = new Error(wallWord(listErrorKey(res.status)));
        err.key = listErrorKey(res.status);
        throw err;
      }
      data = res.data;
      if (data.items.length) break;
      if (name && !data.total) { name = ''; stack = ['']; }
      else if (stack.length > 1) stack = stack.slice(0, -1);
      else break;
      keep = false;
    }
    // 只改签时相纸不用重排，也不用重新取图。版号覆盖批注和相纸样式的变动。
    const changed = !keep || !page || page.items.length !== data.items.length || dates.querySelector('.missing') ||
      data.items.some((item, i) => item.assetId !== page.items[i].assetId || item.rowVersion !== page.items[i].rowVersion);
    const y = keep ? scroll.scrollTop : 0;
    if (!keep) { picked.clear(); pendingTag = ''; ratios.clear(); }
    else {
      const live = new Set(data.items.map(item => item.assetId));
      for (const id of ratios.keys()) if (!live.has(id)) ratios.delete(id);
    }
    tag = name;
    cursors = stack;
    page = data;
    drawTags();
    updateFooter();
    if (changed) { anchor = null; draw(); scroll.scrollTop = y; }
    else {
      for (const item of page.items) cards.get(item.assetId).title = item.tags.join(' · ') || wallWord('cardHint');
      updateSelection();
    }
  } catch (err) {
    const key = err?.key || 'connectFailed';
    if (page) notice(() => wallWord(key));
    else { hintKey = key; $('hint').textContent = wallWord(key); $('retry').hidden = false; }
  } finally {
    loading = false;
    if (refreshDue) scheduleRefresh();
  }
}
function reload() { return navigate(tag, cursors, true); }
function scheduleRefresh() {
  refreshDue = true;
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => { if (refreshDue && canRefresh()) void reload(); }, 550);
}
api.onChanged(scheduleRefresh);
window.addEventListener('focus', scheduleRefresh);
for (const dialog of document.querySelectorAll('dialog')) dialog.addEventListener('close', () => { if (refreshDue) scheduleRefresh(); });
$('refresh').onclick = $('retry').onclick = reload;
$('prev').onclick = () => navigate(tag, cursors.slice(0, -1));
$('next').onclick = () => navigate(tag, [...cursors, page.nextCursor]);
for (const button of document.querySelectorAll('[data-unit]')) button.onclick = () => {
  if (unit === button.dataset.unit || !page || busy || loading) return;
  unit = button.dataset.unit;
  draw();
  scroll.scrollTop = 0;
};

// 整理只作用于眼前这一页，翻页或切换收藏时解除选择。
function updateSelection() {
  for (const [id, card] of cards) card.setAttribute('aria-pressed', String(picked.has(id)));
  $('tools').hidden = !picked.size && !pendingTag;
  const countText = wallCount('photoCount', picked.size);
  $('chosen').textContent = pendingTag ? wallWord('chosenPending', { tag: pendingTag, count: countText }) : countText;
  $('view').hidden = picked.size !== 1;
  $('untag').hidden = !tag || !picked.size;
  $('untag').title = wallWord('untagTitle', { tag });
  $('trash').hidden = !picked.size;
  $('label').lastChild.textContent = wallWord(pendingTag ? 'applyTag' : 'addTags');
  for (const btn of $('tools').querySelectorAll('button')) btn.disabled = busy;
}
function clearSelection() {
  picked.clear(); anchor = null; pendingTag = ''; updateSelection();
}
$('clear').onclick = clearSelection;
$('help').onclick = () => $('guide').showModal();
$('view').onclick = () => showOriginal(page.items.findIndex(item => picked.has(item.assetId)));
$('label').onclick = () => {
  if (pendingTag && picked.size) void applyTags(new Map([[pendingTag, true]]));
  else if (pendingTag) notice(() => wallWord('pickBeforeApply'));
  else editTags();
};
$('newTag').onclick = () => editTags(true);
$('untag').onclick = () => applyTags(new Map([[tag, false]]));
$('trash').onclick = removePhotos;

const originalChoices = new Map(), choices = new Map();
function syncEditorText() {
  if (!editorState) return;
  const { count, invalid } = editorState;
  $('tagTitle').textContent = count ? wallCount('tagDialogTitle', count) : wallWord('newTagTitle');
  $('tip').textContent = invalid ? wallWord('invalidTag') : wallWord(count ? 'tagDialogTip' : 'newTagTip');
  editor.querySelector('.save').textContent = wallWord(count ? 'saveTags' : 'pickPhotos');
}
function renderChoices() {
  $('choices').replaceChildren();
  for (const [name, checked] of choices) {
    const btn = el('button');
    btn.type = 'button';
    btn.style.setProperty('--c', tagStyle(name).color);
    btn.setAttribute('aria-pressed', checked === null ? 'mixed' : String(checked));
    if (checked !== false) btn.innerHTML = icon(checked ? 'check' : 'minus');
    btn.append(name);
    btn.onclick = () => { choices.set(name, !checked); renderChoices(); };
    $('choices').append(btn);
  }
}
function editTags(focus = false) {
  if (busy || loading || !page) return;
  if (!page.count) { notice(() => wallWord('needPhotoFirst')); return; }
  hideNotice();
  const rows = page.items.filter(x => picked.has(x.assetId));
  editorState = { count: rows.length, invalid: false };
  syncEditorText();
  $('newName').value = '';
  $('addName').hidden = !rows.length;
  originalChoices.clear();
  choices.clear();
  if (rows.length) {
    for (const { name } of page.tags) {
      const count = rows.filter(row => row.tags.includes(name)).length;
      const value = count === 0 ? false : count === rows.length ? true : null;
      choices.set(name, value);
      originalChoices.set(name, value);
    }
  }
  renderChoices();
  editor.showModal();
  if (focus || !rows.length) $('newName').focus();
}
function addChoice() {
  const input = $('newName'), name = input.value.trim().normalize('NFC');
  if (!name || name === '全部' || [...name].length > 24 || /[\p{Cc}\p{Cs}]/u.test(name)) {
    if (editorState) { editorState.invalid = true; syncEditorText(); }
    else $('tip').textContent = wallWord('invalidTag');
    input.focus();
    return false;
  }
  if (editorState && editorState.invalid) { editorState.invalid = false; syncEditorText(); }
  choices.set(name, true);
  renderChoices();
  $('choices').scrollTop = $('choices').scrollHeight;
  input.value = '';
  input.focus();
  return true;
}
$('addName').onclick = addChoice;
$('tagForm').onsubmit = e => {
  e.preventDefault();
  if ((!picked.size || $('newName').value.trim()) && !addChoice()) return;
  editor.close();
  pendingTag = '';
  if (!picked.size) {
    pendingTag = choices.keys().next().value;
    updateSelection();
    return;
  }
  const changes = new Map([...choices].filter(([name, value]) => value !== originalChoices.get(name)));
  if (changes.size) void applyTags(changes);
};
async function applyTags(changes) {
  if (busy || loading || !picked.size) return;
  const items = page.items.filter(row => picked.has(row.assetId));
  busy = true;
  updateSelection();
  let failed = 0;
  try {
    // 同一张的标签依次写，已贴过的不重复发。单张失败仍可从主机读回实际状态。
    for (const item of items) {
      for (const [name, add] of changes) {
        if (item.tags.includes(name) === add) continue;
        const result = await api.tag(item.assetId, name, add ? 'add' : 'remove').catch(() => null);
        if (result?.status !== 200) { failed++; break; }
      }
    }
    if (!failed) {
      clearSelection();
      const adding = [...changes.values()].some(Boolean);
      notice(() => wallWord(adding ? 'tagsAdded' : 'tagsRemoved'));
    } else notice(() => wallCount('tagsPartialFailed', failed));
  } finally { busy = false; updateSelection(); await reload(); }
}
async function removePhotos() {
  if (busy || loading || !picked.size) return;
  busy = true;
  updateSelection();
  try {
    const result = await api.purge([...picked]).catch(() => null);
    if (result?.data?.canceled) return;
    const removed = result?.data?.removed || [];
    for (const id of removed) { picked.delete(id); cards.get(id)?.remove(); }
    if (picked.size) {
      const kept = picked.size;
      const conflict = result?.status === 409;
      if (removed.length) {
        notice(() => wallWord(conflict ? 'deletePartialConflict' : 'deletePartialFailed', { removed: removed.length, kept }));
      } else {
        notice(() => wallWord(conflict ? 'deleteConflict' : 'deleteIncomplete'));
      }
    } else {
      notice(() => wallCount('deleted', removed.length));
    }
    refreshDue = true;
  } finally {
    busy = false;
    updateSelection();
    if (refreshDue) await reload();
  }
}

// 查看原图时才请求原始字节，翻页和收回后丢弃迟到的回复。
function syncPreviewAlt() {
  if (!preview) return;
  const key = preview.status === 'loaded' ? 'photo.originalAlt'
    : preview.status === 'failed' ? 'photoWall.missingOriginal'
    : 'photoWall.loadingOriginal';
  $('original').alt = ui.t(key);
}
async function showOriginal(index) {
  const item = page?.items[index];
  if (!item || busy || loading) return;
  const turn = preview = { index, id: item.assetId, status: 'loading' };
  $('saveOriginal').disabled = true;
  $('saveError').hidden = true;
  const img = $('original'), caption = detail.querySelector('figcaption');
  img.classList.remove('zoom');
  img.removeAttribute('src');
  syncPreviewAlt();
  caption.replaceChildren(el('time', '', item.labelDate || item.workDate), item.labelText || '');
  if (item.tags.length) caption.append(el('small', '', item.tags.join(' · ')));
  $('earlier').disabled = index === 0;
  $('later').disabled = index === page.items.length - 1;
  if (!detail.open) detail.showModal();
  detail.querySelector('figure').scrollTo(0, 0);
  const src = await api.image(item.assetId, true).catch(() => '');
  if (turn !== preview || !detail.open) return;
  if (src) {
    turn.status = 'loaded';
    syncPreviewAlt();
    img.src = src;
    $('saveOriginal').disabled = false;
  } else {
    turn.status = 'failed';
    syncPreviewAlt();
  }
}
$('original').onerror = () => {
  if (!preview || !detail.open || preview.status !== 'loaded') return;
  preview.status = 'failed';
  syncPreviewAlt();
  $('saveOriginal').disabled = true;
};
$('saveOriginal').onclick = async () => {
  const turn = preview;
  if (!turn || !detail.open || $('saveOriginal').disabled) return;
  $('saveOriginal').disabled = true;
  $('saveError').hidden = true;
  const result = await api.saveImage(turn.id).catch(() => null);
  if (turn !== preview || !detail.open) return;
  $('saveOriginal').disabled = false;
  $('saveError').hidden = !!result?.ok;
};
detail.onclose = () => { preview = null; $('original').removeAttribute('src'); detail.querySelector('figcaption').replaceChildren(); };
$('earlier').onclick = () => showOriginal(preview.index - 1);
$('later').onclick = () => showOriginal(preview.index + 1);
$('original').onclick = () => $('original').classList.toggle('zoom');

// 空白处框选，照片上起拖可以直接扔到某张胶带签。
let swallowClick = false;
scroll.onpointerdown = e => {
  if (e.button || busy || loading || !page || e.target.closest('#empty') || e.clientX >= scroll.clientWidth) return;
  swallowClick = false;
  const card = e.target.closest('.card');
  drag = { pointer: e.pointerId, card, x: e.clientX, y: e.clientY, before: new Set(picked), additive: e.ctrlKey || e.metaKey || e.shiftKey };
};
scroll.onpointermove = e => {
  if (!drag || drag.pointer !== e.pointerId || !(e.buttons & 1)) return;
  const x = e.clientX, y = e.clientY;
  if (!drag.active) {
    if (Math.hypot(x - drag.x, y - drag.y) < 6) return;
    drag.active = swallowClick = true;
    scroll.setPointerCapture(e.pointerId);
    if (drag.card && !picked.has(drag.card.dataset.id)) { picked.clear(); picked.add(drag.card.dataset.id); updateSelection(); }
  }
  if (drag.card) {
    const target = document.elementFromPoint(x, y)?.closest('.tag, #newTag');
    drag.target?.classList.remove('target');
    drag.target = (target?.dataset.tag || target?.id === 'newTag') ? target : null;
    drag.target?.classList.add('target');
    $('dragCount').hidden = false;
    $('dragCount').textContent = wallCount('photoCount', picked.size);
    Object.assign($('dragCount').style, { left: x + 12 + 'px', top: y + 10 + 'px' });
  } else {
    const left = Math.min(x, drag.x), top = Math.min(y, drag.y), right = Math.max(x, drag.x), bottom = Math.max(y, drag.y);
    $('rubber').hidden = false;
    Object.assign($('rubber').style, { left: left + 'px', top: top + 'px', width: right - left + 'px', height: bottom - top + 'px' });
    picked.clear();
    for (const [id, card] of cards) {
      const r = card.getBoundingClientRect();
      if ((drag.additive && drag.before.has(id)) || (r.right >= left && r.left <= right && r.bottom >= top && r.top <= bottom)) picked.add(id);
    }
    updateSelection();
  }
};
function endDrag(e, cancel) {
  if (!drag || (e.pointerId != null && drag.pointer !== e.pointerId)) return;
  const last = drag;
  drag = null;
  if (last.active) {
    last.target?.classList.remove('target');
    $('rubber').hidden = $('dragCount').hidden = true;
    if (!cancel && last.target?.dataset.tag) void applyTags(new Map([[last.target.dataset.tag, true]]));
    else if (!cancel && last.target?.id === 'newTag') editTags(true);
    setTimeout(() => { swallowClick = false; }, 0);
  } else if (!last.card && !cancel && !last.additive) clearSelection();
  if (refreshDue) scheduleRefresh();
}
window.addEventListener('pointerup', e => endDrag(e, false));
window.addEventListener('pointercancel', e => endDrag(e, true));
window.addEventListener('blur', e => endDrag(e, true));
window.addEventListener('keydown', e => {
  if (e.isComposing || busy || loading || drag) return;
  if (detail.open) {
    if (e.key === 'ArrowLeft') $('earlier').click();
    if (e.key === 'ArrowRight') $('later').click();
    return;
  }
  if (document.querySelector('dialog[open]')) return;
  if (e.key === 'Escape') clearSelection();
  else if (e.key === 'Delete' && !e.repeat) void removePhotos();
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
    e.preventDefault();
    for (const id of cards.keys()) picked.add(id);
    updateSelection();
  }
});

const bar = document.querySelector('.wall-bar');
let grip;
bar.onpointerdown = e => {
  if (e.button || e.target.closest('button') || e.clientY > 80) return;
  grip = { id: e.pointerId, x: e.clientX / innerWidth, y: e.clientY, startX: e.screenX, startY: e.screenY };
  bar.setPointerCapture(e.pointerId);
};
bar.onpointermove = e => {
  if (grip?.id !== e.pointerId) return;
  if (!bar.classList.contains('moving') && Math.hypot(e.screenX - grip.startX, e.screenY - grip.startY) < 4) return;
  bar.classList.add('moving');
  api.drag(grip.x, grip.y);
};
bar.onlostpointercapture = () => { grip = null; bar.classList.remove('moving'); };
bar.ondblclick = e => { if (!e.target.closest('button')) api.toggleMaximize(); };
$('close').onclick = () => api.close();

// 实时切换语言：不重拉数据、不重建整墙、不丢草稿/焦点/选区/滚动/分页/预览缩放。
function localizeWall() {
  document.title = wallWord('windowTitle');
  if (page) {
    // 保留焦点、横向滚动和拖放目标，用户标签原文不动。
    localizeTag(rail.children[0], page.count);
    page.tags.forEach((item, i) => localizeTag(rail.children[i + 1], item.count));
    updateFooter();
    for (const ink of dates.querySelectorAll('time.ll-imprint')) {
      if (ink.dateTime) fillStamp(ink, ink.dateTime);
    }
    for (const item of page.items) {
      const card = cards.get(item.assetId);
      if (card) card.title = item.tags.length ? item.tags.join(' · ') : wallWord('cardHint');
    }
    for (const box of dates.querySelectorAll('.picture.missing')) {
      box.textContent = wallWord('missingOriginal');
    }
  } else {
    $('hint').textContent = wallWord(hintKey);
  }
  updateSelection();
  if (!$('dragCount').hidden) $('dragCount').textContent = wallCount('photoCount', picked.size);
  if (editor.open) syncEditorText();
  if (detail.open) syncPreviewAlt();
  if (activeNotice && !$('notice').hidden) $('notice').textContent = activeNotice();
}
ui.onChange(localizeWall);
localizeWall();
void reload();
