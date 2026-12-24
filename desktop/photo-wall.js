import { decoratePhoto, savePhotoCopy } from './photo-card.js';

const api = window.doubearPhotos;
const ui = window.NotePair;
const wallWord = (key, params) => ui.t('photoWall.' + key, params);
const wallCount = (base, count) => wallWord(count === 1 ? base + 'One' : base + 'Many', { count });
const wallDate = (day, options) => new Intl.DateTimeFormat(ui.locale, { timeZone: 'UTC', ...options }).format(day);
const $ = id => document.getElementById(id);
const rail = $('tags'), scroll = $('scroll'), dates = $('dates'), editor = $('editor'), detail = $('detail');
const detailPaper = $('detailPaper');
const brush={
 search:'<circle cx="10" cy="10" r="6.8"/><path d="M15.2 15.1 21 21"/>',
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
 prev:'<path d="m16 4-9 8 9 8"/>',next:'<path d="m8 4 9 8-9 8"/>',
 earlier:'<path d="M16 4.3Q11.6 7.8 7.3 12.2Q11.2 16.3 16.1 19.8"/>',
 later:'<path d="M8.2 4.2Q12.4 7.7 16.7 11.9Q12.3 16.2 8 19.8"/>'
};
const icon=id=>id === 'bear' ? '<img class="icon" src="../assets/looseleaf/doodle/stamp-bear.png" alt="">' : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linejoin="round" stroke-linecap="round" class="icon" aria-hidden="true">'+brush[id]+'</svg>';
// 与主面板一致的手绘 .ink 小图标，用于卡片右上角「⋯」及其展开菜单。
const inkArt = {
  more: '<circle class="dot" cx="4.7" cy="12.3" r="2.05"/><circle class="dot" cx="12" cy="11.8" r="1.95"/><circle class="dot" cx="19.2" cy="12.2" r="2.1"/>',
  original: '<path d="M3.8 5.2 20 4.6 20.4 19 4.2 19.6Z"/><path class="line" d="M5.6 17.2 10.2 11.6 13.4 15 15.6 12.8 18.6 17"/><circle class="dot" cx="15.6" cy="8.6" r="1.4"/>',
  tag: '<path class="gold" d="M3.2 4.6 3.6 12l8.4 8.4 8.4-8.4-8.4-8.4Z"/><circle cx="8.2" cy="8.4" r="1.5" fill="#fff9e9"/>',
  untag: '<path d="M3.4 5 19.8 4.6 20.2 19.2 3.8 19.6Z"/><path class="line" d="M7.2 12.2h9.6"/>',
  tear: '<path d="M4.2 4.4 19.4 3.8 19.8 11 16.8 12.6 14 10.8 11 13 8.2 11 6 12.8 4.2 11.6Z"/><path d="M4.4 14.8 6.2 16 8.4 14.2 11.2 16.2 14.2 14 17 15.8 19.8 14.4 20 20 4.6 20.4Z"/><path class="red" d="M6 12.8 8.2 11 11 13 14 10.8 16.8 12.6"/>',
};
const inkIcon = id => '<svg viewBox="0 0 24 24" class="ink" aria-hidden="true">' + inkArt[id] + '</svg>';
const reducedMotion = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
function paintHandFrame(box, seed = 7, tip = 0) {
  const svg = box?.querySelector?.('.hand-frame');
  if (!svg || typeof document.createElementNS !== 'function') return;
  const w = Math.round(box.offsetWidth || 0), h = Math.round(box.offsetHeight || 0);
  if (!w || !h) return;
  const ns = 'http://www.w3.org/2000/svg';
  svg.setAttribute('viewBox', `0 0 ${w + 6} ${h + 6}`);
  svg.replaceChildren?.();
  let s = seed >>> 0;
  const rng = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const j = (v = 1.4) => (rng() - 0.5) * v;
  const edge = (x1, y1, x2, y2) => {
    const mx = (x1 + x2) / 2 + j(1.8), my = (y1 + y2) / 2 + j(1.8);
    return `Q${mx.toFixed(1)} ${my.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`;
  };
  const d = `M${(3 + j(1)).toFixed(1)} ${(4 + j(1)).toFixed(1)} `
    + (tip ? edge(3, 4, tip - 11, 4) + ` Q${tip - 4} 0 ${tip} -7 Q${tip + 4} 0 ${tip + 11} 4 `
      + edge(tip + 11, 4, w + 2.5, 3.5) : edge(3, 4, w + 2.5, 3.5 + j(1))) + ' '
    + edge(w + 2.5, 3.5, w + 2.8 + j(1), h + 2.5) + ' '
    + edge(w + 2.8, h + 2.5, 3.5 + j(1), h + 2.8) + ' '
    + edge(3.5, h + 2.8, 3, 4) + ' Z';
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', d);
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', '#6f5a43');
  path.setAttribute('stroke-width', '1.45');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  path.setAttribute('stroke-dasharray', '9 4 14 4.5 7 3.5');
  path.setAttribute('opacity', '0.82');
  svg.appendChild(path);
}
const colors=['#f3cd6d','#8dcbb1','#a5ccee','#efa281','#c6b3e4','#a4cfcc'];
const line='<svg class="ruleLine" viewBox="0 0 430 12" preserveAspectRatio="none" fill="none" stroke="currentColor" aria-hidden="true"><path vector-effect="non-scaling-stroke" d="M2 7Q44 5 85 7T168 6Q214 5 259 7T347 6T428 7" stroke-linecap="round" stroke-dasharray="5 6 4 6 4 7" stroke-width="1.45"/></svg>';
function el(type, className, text) {
  const node = document.createElement(type);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}
// 内嵌图形都是上面的固定笔画，标签、日期和批注始终按纯文字放进来。
for (const [id, name] of Object.entries({ findTags: 'search', searchLine: 'search', closeFinder: 'close', newTag: 'plus', addName: 'plus', prev: 'prev', next: 'next', earlier: 'earlier',
  later: 'later', label: 'tag', untag: 'minus', trash: 'tear', clear: 'close' })) {
  $(id).insertAdjacentHTML('afterbegin', icon(name));
}
editor.hidden = true;
editor.open = false;
{
  const editorDismiss = editor.querySelector('.dismiss');
  if (editorDismiss) {
    editorDismiss.innerHTML = icon('close');
    editorDismiss.onclick = () => closeEditor();
  }
}
for (const dialog of document.querySelectorAll('dialog')) {
  if (dialog === editor) continue;
  const dismiss = dialog.querySelector('.dismiss');
  dismiss.innerHTML = icon('close');
  const shut = dialog === detail ? () => { void closeOriginal(); } : () => dialog.close();
  dismiss.onclick = shut;
  dialog.addEventListener('click', e => {
    const r = dialog.getBoundingClientRect();
    if (e.target === dialog && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) shut();
  });
  if (dialog === detail) {
    dialog.addEventListener('cancel', e => { e.preventDefault(); void closeOriginal(); });
  }
}

let page, tag = '', unit = 'day', cursors = [''], busy = false, loading = false, refreshDue = false;
let filters = [], topics = [];
const dimensions = ['usage', 'style', 'content', 'project', 'source'];
const topicIds = ['characters', 'animals', 'plants', 'scenes', 'buildings', 'props', 'transport', 'interface', 'effects', 'decor'];
// 主机仍按标签原文精确匹配。只在展示和筛选时分开来源，手工贴签沿用原始列表。
const isSource = name => /^(?:Codex|Antigravity)$/i.test(name);
const contentTags = tags => tags.filter(name => !isSource(name));
let chosenDate = '';
const protectedPhoto = item => !!item && (item.protected === true || !!item.noteId || item.copies > 1);
const cardTitle = item => [item.noteId && wallWord('sketchSource'), item.copies > 1 && wallWord('samePicture', { count: item.copies }),
  contentTags(item.tags).join(' · ')].filter(Boolean).join(' · ') || wallWord('cardHint');
let anchor, preview, previewSourceId = '', detailClosing = false, pendingTag = '', drag, noticeTimer, refreshTimer;
const wallHint = $('wallLoading'), wallLoading = paperLoading(wallHint);
let waitingForPicture = false;
function finishPictureWait() {
  if (!waitingForPicture) return;
  waitingForPicture = false;
  wallLoading.finish();
  scroll.append(wallHint);
}
let hintKey = 'loading', activeNotice = null, editorState = null;
let captionEdit = null, captionCommit = null, closingWall = false;
const CAPTION_MAX = 200_000;
let knownTags = null, pendingPopTags = null;
const picked = new Set();
const cards = new Map(), ratios = new Map();
function closeCardMenus(exceptCard = null) {
  for (const card of cards.values()) {
    if (card === exceptCard || !card.classList.contains('menu-open')) continue;
    card.classList.remove('menu-open');
    card._moreBtn?.setAttribute('aria-expanded', 'false');
  }
}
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
const finder = $('tagFinder'), picker = $('tagIcons'), results = $('tagResults');
const activeFilters = $('activeFilters'), expanded = new Set();
const artLabels = new Map([['bear', 'iconBear'], ['cat', 'iconCat'], ['palette', 'iconPalette'],
  ['pen', 'iconPen'], ['hill', 'iconHill'], ['leaf', 'iconLeaf'], ['', 'iconAuto']]);
let iconKey, savedIcons = new Map(), iconTarget;
let bubble = false, firstMatch;
function loadIcons(owner) {
  const key = owner && 'photo-tag-icons:' + owner;
  if (key === iconKey) return;
  iconKey = key;
  savedIcons = new Map();
  if (!key) return;
  try {
    const rows = JSON.parse(window.localStorage.getItem(key) || '[]');
    if (Array.isArray(rows)) for (const row of rows) {
      if (Array.isArray(row) && typeof row[0] === 'string' && row[1] && artLabels.has(row[1])) savedIcons.set(row[0], row[1]);
    }
  } catch { /* 本机偏好不可用，仍按标签名自动匹配。 */ }
}
function tagStyle(name) {
  const art = /熊|bear/i.test(name) ? 'bear' : /配色|颜色|色彩/.test(name) ? 'palette' : /猫|角色|宠物|动物/.test(name) ? 'cat'
    : /插画|画风|设计|绘/.test(name) ? 'pen' : /山|风景|场景/.test(name) ? 'hill' : 'leaf';
  const hash = [...name].reduce((n, ch) => n + ch.codePointAt(0), 0);
  const color = ({ palette: 1, cat: 2, pen: 3, hill: 4 })[art] ?? (1 + hash % 5);
  return name ? { art: savedIcons.get(name) || art, color: colors[color] } : { art: 'all', color: colors[0] };
}
function placeBubble(box, target) {
  const rect = target?.getBoundingClientRect?.();
  if (!rect) return;
  const w = box.offsetWidth, x = rect.left + rect.width / 2;
  const left = Math.round(Math.max(12, Math.min(innerWidth - w - 12, x - w / 2)));
  const tip = Math.round(Math.max(20, Math.min(w - 20, x - left)));
  const gap = box === finder ? $('filterBar').getBoundingClientRect().bottom - rect.bottom + 10
    : !rail.contains(target) ? 20 : 14;
  const above = rect.bottom + gap + box.offsetHeight > innerHeight - 8;
  box.classList.toggle('above', above);
  box.style.left = left + 'px';
  box.style.top = Math.round(above ? rect.top - box.offsetHeight - gap : rect.bottom + gap) + 'px';
  box.style.setProperty('--tip', tip + 'px');
  paintHandFrame(box, 17, tip + 3);
}
function closeIcons() {
  picker.hidden = true;
  iconTarget = null;
}
function chooseIcon(name, art) {
  const next = new Map(savedIcons);
  if (art) next.set(name, art);
  else next.delete(name);
  try {
    if (!iconKey) throw Error();
    if (next.size) window.localStorage.setItem(iconKey, JSON.stringify([...next]));
    else window.localStorage.removeItem(iconKey);
  } catch {
    notice(() => wallWord('iconFailed'));
    return;
  }
  savedIcons = next;
  closeIcons();
  drawTags();
}
function openIcons(btn) {
  if (!canRefresh()) return;
  if (rail.contains(btn)) closeBubble();
  iconTarget = btn;
  const name = btn.dataset.tag;
  picker.setAttribute('aria-label', wallWord('changeIcon', { name }));
  $('iconChoices').replaceChildren();
  for (const [art, key] of artLabels) {
    const choice = el('button');
    choice.title = wallWord(key);
    choice.setAttribute('aria-label', choice.title);
    choice.setAttribute('aria-pressed', String((savedIcons.get(name) || '') === art));
    if (art) choice.innerHTML = icon(art);
    else choice.textContent = choice.title;
    choice.onclick = () => chooseIcon(name, art);
    $('iconChoices').append(choice);
  }
  picker.hidden = false;
  placeBubble(picker, btn);
  $('iconChoices').querySelector('[aria-pressed=true]')?.focus({ preventScroll: true });
}
function localizeTag(btn, count) {
  const name = btn.dataset.tag, display = name || wallWord('allPhotos');
  if (!name) btn.lastChild.textContent = display;
  btn.setAttribute('aria-label', name ? wallWord('tagFilter', { name }) : display);
  btn.title = wallWord('tagTitle', { name: display, count: wallCount('photoCount', count) });
  if (name && (page.facets || page.suggested)) btn.title += ' · ' + wallWord('iconHint');
}
function tape({ name, count }, i) {
  const btn = el('button', 'tag'), style = tagStyle(name);
  btn.dataset.tag = name;
  btn.dataset.count = count;
  btn.style.setProperty('--c', style.color);
  btn.style.setProperty('--r', [-2, 1.8, -1, 2, -1.4][i % 5] + 'deg');
  btn.innerHTML = icon(style.art);
  btn.append(el('span', '', name));
  btn.setAttribute('aria-pressed', String(name ? filters.includes(name) : !hasFilters()));
  if (name && (page.facets || page.suggested)) btn.append(el('small', '', count));
  if (name) btn.oncontextmenu = e => { e.preventDefault(); openIcons(btn); };
  localizeTag(btn, count);
  btn.onclick = name ? () => toggleFilter(name) : resetFilters;
  return btn;
}
function hasFilters() { return !!(filters.length || topics.length || chosenDate); }
function resetFilters() { return navigate([], [''], false, '', []); }
function toggleFilter(name) {
  const next = filters.includes(name) ? filters.filter(t => t !== name)
    : [...(isSource(name) ? filters.filter(t => !isSource(t)) : filters), name];
  return navigate(next, ['']);
}
function toggleTopic(id) {
  const next = topics.includes(id) ? topics.filter(t => t !== id) : [...topics, id];
  return navigate(filters, [''], false, chosenDate, next);
}
function drawFilterBar() {
  const bar = $('filterBar'), active = hasFilters();
  bar.hidden = !active && !bubble;
  $('filterCount').textContent = wallCount('photoCount', page.total);
  $('filterHint').hidden = active;
  $('clearFilters').hidden = !active;
  const focused = [...activeFilters.children].indexOf(document.activeElement);
  const left = activeFilters.scrollLeft;
  const previous = [...activeFilters.children].map(btn => btn.dataset);
  let added;
  activeFilters.replaceChildren();
  function add(type, key, name, clear) {
    const btn = el('button');
    btn.dataset[type] = key;
    btn.append(el('span', '', name), el('i', '', '×'));
    btn.title = wallWord(type === 'tag' && isSource(key) ? 'clearSource' : 'clearFilter', { name });
    btn.setAttribute('aria-label', btn.title);
    btn.onclick = clear;
    activeFilters.append(btn);
    if (!previous.some(data => data[type] === key)) added = btn;
  }
  if (chosenDate) add('date', chosenDate, chosenDate, $('clearDate').onclick);
  for (const name of filters) add('tag', name, name, () => toggleFilter(name));
  for (const id of topics) add('topic', id, wallWord('topicName', { name: wallWord(id) }), () => toggleTopic(id));
  activeFilters.scrollLeft = left;
  if (focused >= 0) (activeFilters.children[focused] || activeFilters.lastChild || $('findTags')).focus();
  else added?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
$('clearFilters').onclick = resetFilters;
activeFilters.onwheel = e => {
  if (e.ctrlKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY) || activeFilters.scrollWidth <= activeFilters.clientWidth) return;
  e.preventDefault();
  activeFilters.scrollLeft += e.deltaY * (e.deltaMode === 1 ? 20 : 1);
};
function closeBubble() {
  closeIcons();
  if (!bubble) return;
  finder.hidden = true;
  bubble = false;
  $('findTags').setAttribute('aria-expanded', 'false');
  drawFilterBar();
}
function showTagResults() {
  if (!bubble) return;
  const needle = $('tagSearch').value.trim().normalize('NFC').toLowerCase();
  const matches = name => name.toLowerCase().includes(needle);
  const tagList = page.facets?.tags || page.tags.map(t => ({ ...t, dimension: isSource(t.name) ? 'source' : 'content' }));
  // 只调整筛选面板，组内仍沿用主机的常用顺序。零张可主动选，便于换条件。
  const selected = new Set(filters), selectedTopics = new Set(topics);
  const priority = t => (t.id ? selectedTopics.has(t.id) : selected.has(t.name)) ? 0 : t.count ? 1 : 2;
  const byAvailability = (a, b) => priority(a) - priority(b);
  const shortcuts = (page.facets?.topics || []).filter(t => topicIds.includes(t.id) && matches(wallWord(t.id))).sort(byAvailability);
  const focused = results.contains(document.activeElement) && document.activeElement.dataset;
  const keyboard = focused && document.activeElement.matches?.(':focus-visible');
  const scrollTop = results.scrollTop;
  let restore;
  firstMatch = null;
  results.replaceChildren();
  function option(item, topic = false) {
    const key = topic ? 'topic' : 'tag', value = topic ? item.id : item.name;
    const name = topic ? wallWord(value) : value;
    const pressed = (topic ? selectedTopics : selected).has(value);
    const btn = el('button');
    btn.dataset[key] = value;
    btn.setAttribute('aria-pressed', String(pressed));
    if (!item.count && !pressed) btn.className = 'no-match';
    const source = !topic && isSource(value);
    if (!topic && !source) {
      btn.innerHTML = icon(tagStyle(name).art);
      btn.oncontextmenu = e => { e.preventDefault(); openIcons(btn); };
    }
    btn.append(el('span', '', name), el('small', '', item.count));
    const label = topic ? wallWord('topicName', { name }) : name;
    btn.title = wallWord('tagTitle', { name: label, count: wallCount('photoCount', item.count) });
    if (!topic && !source) btn.title += ' · ' + wallWord('iconHint');
    const action = source ? (pressed ? 'clearSource' : 'filterSource') : (pressed ? 'clearFilter' : 'tagFilter');
    btn.setAttribute('aria-label', topic && !pressed ? label : wallWord(action, { name: label }));
    btn.onclick = topic ? () => toggleTopic(value) : () => toggleFilter(value);
    if (!firstMatch || name.toLowerCase() === needle) firstMatch = btn;
    if (focused?.[key] === value) restore = btn;
    return btn;
  }
  for (const dimension of dimensions) {
    const tags = tagList.filter(item => item.dimension === dimension && matches(item.name)).sort(byAvailability);
    const withTopics = dimension === 'content' && shortcuts.length > 0;
    const projectHint = dimension === 'project' && page.facets && !needle && !tags.length;
    if (!tags.length && !withTopics && !projectHint) continue;
    const row = el('section', 'facet');
    row.dataset.dimension = dimension;
    row.append(el('h3', '', wallWord(dimension)));
    if (projectHint) row.append(el('p', '', wallWord('projectHint')));
    if (withTopics) {
      const group = el('div', 'facet-list');
      group.append(el('span', '', wallWord('topics')));
      for (const topic of shortcuts) group.append(option(topic, true));
      row.append(group);
    }
    if (tags.length) {
      const group = el('div', 'facet-list');
      if (withTopics) group.append(el('span', '', wallWord('exactTags')));
      const open = expanded.has(dimension);
      const limit = Math.max(5, tags.filter(t => selected.has(t.name)).length);
      const shown = open || needle ? tags : tags.slice(0, limit);
      for (const item of shown) group.append(option(item));
      if (!needle && tags.length > limit) {
        const more = el('button', 'facet-more', wallWord(open ? 'fewerTags' : 'moreTags'));
        more.dataset.more = dimension;
        more.setAttribute('aria-expanded', String(open));
        more.onclick = () => {
          if (open) expanded.delete(dimension);
          else expanded.add(dimension);
          showTagResults();
        };
        // 展开后从第一张新增的签继续。取消低频签后若它折回去了，焦点还在本组。
        if (focused?.more === dimension) {
          restore = open && keyboard ? group.children[limit + Number(withTopics)] : more;
        } else if (keyboard && !open && !restore && tags.some(t => t.name === focused.tag)) restore = more;
        group.append(more);
      }
      row.append(group);
    }
    results.append(row);
  }
  $('noTags').hidden = !!results.children.length;
  results.scrollTop = scrollTop;
  placeBubble(finder, $('findTags'));
  restore?.focus({ preventScroll: true });
  if (restore && keyboard) restore.scrollIntoView({ block: 'nearest' });
}
$('closeFinder').onclick = () => { closeBubble(); $('findTags').focus(); };
$('findTags').onclick = async () => {
  if (captionEdit && !(await finishCaption())) return;
  if (!canRefresh()) return;
  if (bubble) return closeBubble();
  closeIcons();
  bubble = true;
  expanded.clear();
  $('tagSearch').value = '';
  $('findTags').setAttribute('aria-expanded', 'true');
  drawFilterBar();
  finder.hidden = false;
  results.scrollTop = 0;
  showTagResults();
  $('tagSearch').focus();
};
$('tagSearch').oninput = () => { results.scrollTop = 0; showTagResults(); };
$('tagSearch').onkeydown = e => {
  if (e.key === 'Enter' && !e.isComposing) {
    e.preventDefault();
    firstMatch?.click();
  }
};
function drawTags() {
  loadIcons(page.ownerId);
  closeIcons();
  const left = rail.scrollLeft;
  const focusedTag = rail.contains(document.activeElement) ? document.activeElement.dataset.tag : undefined;
  const fresh = knownTags ? page.tags.filter(t => !knownTags.has(t.name)).map(t => t.name) : [];
  knownTags = new Set(page.tags.map(t => t.name));
  rail.replaceChildren();
  const created = new Map();
  $('findTags').hidden = !page.facets && !page.tags.length && !hasFilters();
  // 顶栏按全墙常用度固定顺序，筛选时只更新可匹配的张数。
  const facets = new Map((page.facets?.tags || []).map(item => [item.name, item]));
  const shown = page.tags.filter(t => !isSource(t.name) && facets.get(t.name)?.dimension !== 'project')
    .sort((a, b) => b.count - a.count).slice(0, 5);
  for (const [i, item] of [{ name: '', count: page.count }, ...shown].entries()) {
    const btn = tape(facets.get(item.name) || item, i);
    rail.append(btn);
    if (item.name) created.set(item.name, { btn, rot: btn.style.getPropertyValue('--r') });
  }
  rail.scrollLeft = left;
  if (focusedTag !== undefined) {
    const restored = [...rail.children].find(btn => btn.dataset.tag === focusedTag) || rail.children[0];
    // 键盘焦点可能早已滚到屏外，后台刷新不能把已翻走的标签再拉回来。
    const position = rail.scrollLeft;
    restored?.focus({ preventScroll: true });
    rail.scrollLeft = position;
  }
  drawFilterBar();
  showTagResults();
  if (fresh.some(name => created.has(name))) {
    for (const name of fresh) {
      const hit = created.get(name);
      if (!hit) continue;
      hit.btn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      if (!reducedMotion() && typeof hit.btn.animate === 'function') {
        hit.btn.animate([
          { opacity: 0, transform: 'translateY(-10px) scale(.72) rotate(-7deg)' },
          { opacity: 1, transform: `translateY(1px) scale(1.06) rotate(${hit.rot})`, offset: .68 },
          { opacity: 1, transform: `rotate(${hit.rot})` },
        ], { duration: 360, easing: 'cubic-bezier(.22, 1, .36, 1)' });
      }
    }
  }
  observeTagStrip();
}
rail.onscroll = () => {
  if (iconTarget && rail.contains(iconTarget)) closeIcons();
};
// 折角、纸痕只跟随原生 scrollLeft。标签、气泡与拖照片的落点仍在原来的 #tags 上。
function bindTagStrip() {
  const strip = $('tagStrip'), track = $('tagTrack'), thumb = $('tagThumb');
  const left = $('tagLeft'), right = $('tagRight');
  const range = () => rail.scrollWidth - rail.clientWidth;
  let timer, hold;
  function sync() {
    const max = range(), x = rail.scrollLeft;
    left.disabled = x < 1;
    right.disabled = max - x < 1;
    track.hidden = !(max > 0);
    if (track.hidden) return;
    const width = Math.max(32, track.clientWidth * rail.clientWidth / rail.scrollWidth);
    thumb.style.width = width + 'px';
    thumb.style.transform = 'translateX(' + (track.clientWidth - width) * x / max + 'px)';
  }
  rail.addEventListener('scroll', () => {
    sync();
    strip.classList.add('is-scrolling');
    clearTimeout(timer);
    timer = setTimeout(() => strip.classList.remove('is-scrolling'), 740);
  });
  for (const [button, step] of [[left, -1], [right, 1]]) {
    button.onclick = () => rail.scrollBy({
      left: step * rail.clientWidth * .69, behavior: reducedMotion() ? 'instant' : 'smooth',
    });
  }
  strip.onwheel = e => {
    if (e.ctrlKey || !range()) return;
    const horizontal = Math.abs(e.deltaX) >= Math.abs(e.deltaY);
    if (horizontal && rail.contains(e.target)) return; // 触控板保留原生惯性
    e.preventDefault();
    const unit = e.deltaMode === 2 ? rail.clientWidth : e.deltaMode === 1 ? 20 : 1;
    rail.scrollLeft += (horizontal ? e.deltaX : e.deltaY) * unit;
  };
  // 点击仍归标签，横向拉出一小段后才把指针交给外层，松手不误选。
  strip.onpointerdown = e => {
    if (e.button || !e.isPrimary || !range() || e.target.closest('.tag-edge')) return;
    const sliding = e.target === thumb;
    hold = { id: e.pointerId, start: e.clientX, x: rail.scrollLeft, sliding };
    if (sliding) strip.setPointerCapture(e.pointerId);
  };
  strip.onpointermove = e => {
    if (hold?.id !== e.pointerId || !(e.buttons & 1)) return;
    const delta = e.clientX - hold.start;
    if (!strip.hasPointerCapture(e.pointerId)) {
      if (Math.abs(delta) < 5) return;
      strip.setPointerCapture(e.pointerId);
    }
    strip.classList.add('is-dragging');
    const scale = hold.sliding ? range() / Math.max(1, track.clientWidth - thumb.offsetWidth) : -1;
    rail.scrollLeft = hold.x + delta * scale;
  };
  const finish = e => {
    if (!hold || (e.pointerId != null && hold.id !== e.pointerId)) return;
    hold = null;
    strip.classList.remove('is-dragging');
  };
  strip.onlostpointercapture = finish;
  window.addEventListener('pointerup', finish);
  window.addEventListener('pointercancel', finish);
  window.addEventListener('blur', finish);
  // 左右键只移动焦点，回车切换筛选。
  rail.onkeydown = e => {
    if (bubble || iconTarget || e.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
    const index = [...rail.children].indexOf(e.target);
    if (index < 0) return;
    const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: rail.children.length - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    rail.children[next]?.focus();
  };
  rail.addEventListener('focusin', e => {
    if (e.target.matches(':focus-visible')) e.target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });
  // 切语言或筛选后数字宽度也会变，不能只看窗口大小。
  const observer = new ResizeObserver(sync);
  return () => {
    observer.disconnect();
    observer.observe(rail);
    for (const btn of rail.children) observer.observe(btn);
    sync();
  };
}
const observeTagStrip = bindTagStrip();
PaperScroll.mount(scroll, { fade: 16, minThumb: 28 });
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
  // 全墙先量高再落位，避免首屏逐张交替读写触发布局。
  const sizes = new Map();
  for (const card of cards.values()) sizes.set(card, card.offsetHeight);
  for (const grid of dates.querySelectorAll('.masonry')) {
    const heights = Array(columns).fill(0);
    for (const card of grid.children) {
      const col = heights.indexOf(Math.min(...heights));
      card.style.left = (col * (w + gap)) + 'px';
      card.style.top = heights[col] + 'px';
      heights[col] += sizes.get(card) + gap;
    }
    grid.style.height = Math.max(...heights) - gap + 'px';
  }
  PaperScroll.update(scroll);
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
    else { waiting.delete(pic); pic.classList.remove('ready'); pic.removeAttribute('src'); }
  }
  pump();
}, { root: scroll, rootMargin: '640px 0px' });

function renderCardTags(container, item, popNames = null) {
  if (!container) return;
  container.replaceChildren();
  const list = contentTags(item.tags || []);
  if (!list.length) {
    container.hidden = true;
    return;
  }
  container.hidden = false;
  for (const name of list.slice(0, 3)) {
    const chip = el('button', 'mini-tag', name);
    chip.type = 'button';
    chip.dataset.tag = name;
    chip.style.setProperty('--c', tagStyle(name).color);
    chip.setAttribute('aria-pressed', String(filters.includes(name)));
    chip.title = wallWord(filters.includes(name) ? 'clearFilter' : hasFilters() ? 'alsoTagged' : 'tagFilter', { name });
    chip.setAttribute('aria-label', chip.title);
    chip.onclick = e => {
      e?.stopPropagation?.();
      closeCardMenus();
      void toggleFilter(name);
    };
    container.append(chip);
    if (popNames?.has(name) && !reducedMotion() && typeof chip.animate === 'function') {
      chip.animate([
        { opacity: 0, transform: 'scale(.72) translateY(4px)' },
        { opacity: 1, transform: 'scale(1.06)', offset: .65 },
        { opacity: 1, transform: 'none' },
      ], { duration: 280, easing: 'cubic-bezier(.22, 1, .36, 1)' });
    }
  }
  if (list.length > 3) {
    const more = el('span', 'mini-tag is-more', '+' + (list.length - 3));
    more.title = list.slice(3).join(' · ');
    container.append(more);
  }
}
function localizeCardMenu(card) {
  const moreBtn = card._moreBtn;
  if (moreBtn) {
    const label = wallWord('moreOptions');
    moreBtn.title = label;
    moreBtn.setAttribute('aria-label', label);
  }
  const items = card._menuItems;
  if (!items) return;
  items.view.lastChild.textContent = wallWord('viewOriginal');
  items.tag.lastChild.textContent = wallWord('addTags');
  items.untag.lastChild.textContent = wallWord('untag');
  items.untag.hidden = !tag;
  items.untag.title = wallWord('untagTitle', { tag });
  items.trash.lastChild.textContent = wallWord('deletePhotos');
  items.trash.hidden = protectedPhoto(card._item);
}
function makeCardMenuItem(act, iconId, className, onClick) {
  const btn = el('button', className || 'menu-item');
  btn.type = 'button';
  btn.dataset.act = act;
  btn.setAttribute('role', 'menuitem');
  btn.innerHTML = inkIcon(iconId);
  btn.append(el('span', '', ''));
  btn.onclick = onClick;
  return btn;
}
const captionWritable = item => Number.isSafeInteger(item?.captionVersion) && item.captionVersion >= 0;
const captionNoteId = item => item?.noteId ?? null;
const sameCaptionSource = (a, b) => !!a && !!b && a.assetId === b.assetId && a.workDate === b.workDate && captionNoteId(a) === captionNoteId(b);
const foldCaption = text => String(text ?? '').replace(/</g, '＜').replace(/>/g, '＞');
const captionPreview = text => String(text || '').slice(0, 400);
function captionDraft() {
  return captionEdit ? foldCaption(captionEdit.input.value) : '';
}
function fitCaptionInput(input) {
  input.style.height = 'auto';
  input.style.height = Math.max(input.scrollHeight || 0, 24) + 'px';
}
function foldCaptionInput(input) {
  const next = foldCaption(input.value);
  if (next === input.value) return;
  const start = input.selectionStart, end = input.selectionEnd;
  input.value = next;
  if (Number.isInteger(start) && Number.isInteger(end)) input.setSelectionRange(start, end);
}
function captionStatusKey(status) {
  if (status === 400) return 'captionInvalid';
  if (status === 401 || status === 403) return 'captionDenied';
  if (status === 404 || status === 501) return 'captionHostOld';
  if (status === 409) return 'captionConflict';
  if (status === 410) return 'captionGone';
  if (status === 0 || status >= 500) return 'captionOffline';
  return 'captionFailed';
}
function captionFace(item) {
  const face = el('span', 'caption');
  face.tabIndex = 0;
  paintCaptionFace(face, item);
  return face;
}
function paintCaptionFace(face, item) {
  const text = item.labelText || '';
  const writable = captionWritable(item);
  face.classList.toggle('is-empty', !text);
  face.classList.toggle('is-readonly', !writable);
  face.setAttribute('aria-label', wallWord('captionLabel'));
  if (text) face.textContent = captionPreview(text);
  else face.textContent = writable ? wallWord('captionEntry') : '';
}
function makeCaptionBox(item, origin) {
  const box = el('div', 'caption-box');
  const face = captionFace(item);
  box.append(face);
  box._face = face;
  box._item = item;
  box._origin = origin;
  bindCaptionBox(box);
  return box;
}
function bindCaptionBox(box) {
  const stop = e => { e?.stopPropagation?.(); };
  box.onpointerdown = stop;
  box.onclick = async e => {
    stop(e);
    if (e?.detail > 1) return;
    const item = box._item;
    if (captionEdit && captionEdit.box !== box && !(await finishCaption())) return;
    if (!captionWritable(item) || captionEdit) return;
    void startCaptionEdit(item, box, box._origin);
  };
  box.ondblclick = stop;
  box.onkeydown = e => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    if (captionEdit) return;
    e.preventDefault();
    stop(e);
    const item = box._item;
    if (captionWritable(item)) void startCaptionEdit(item, box, box._origin);
  };
}
function renderCardCaption(card, item) {
  if (!card._captionBox) return;
  card._captionBox._item = item;
  if (captionEdit && captionEdit.box === card._captionBox) return;
  paintCaptionFace(card._captionBox._face, item);
}
function fillOriginalCaption(item) {
  const caption = detail.querySelector('figcaption');
  const box = makeCaptionBox(item, 'detail');
  caption.replaceChildren(el('time', '', item.labelDate || item.workDate), box);
  const tags = contentTags(item.tags);
  if (tags.length) caption.append(el('small', '', tags.join(' · ')));
  if (preview?.source) caption.append(preview.source);
  detail._captionBox = box;
}
function localizeCaptionEdit() {
  if (!captionEdit) {
    for (const card of cards.values()) renderCardCaption(card, card._item);
    return;
  }
  captionEdit.input.setAttribute('aria-label', wallWord('captionLabel'));
  if (captionEdit.hint) captionEdit.hint.textContent = wallWord('captionBoardHint');
  if (captionEdit.fail) {
    captionEdit.failText.textContent = wallWord(captionEdit.failKey);
    captionEdit.retry.textContent = wallWord('captionRetry');
    captionEdit.discard.textContent = wallWord('captionDiscard');
  }
}
function restoreCaptionBox(box, item) {
  const face = captionFace(item);
  box.replaceChildren(face);
  box._face = face;
  box._item = item;
  bindCaptionBox(box);
}
function showCaptionFail(key, draft) {
  if (!captionEdit) return;
  captionEdit.failKey = key;
  captionEdit.failedDraft = draft;
  if (!captionEdit.fail) {
    const fail = el('div', 'caption-fail');
    const text = el('p');
    text.setAttribute('role', 'alert');
    const retry = el('button', '', wallWord('captionRetry'));
    const discard = el('button', '', wallWord('captionDiscard'));
    retry.type = 'button';
    discard.type = 'button';
    retry.onclick = e => { e?.stopPropagation?.(); void finishCaption({ retry: true }); };
    discard.onclick = e => { e?.stopPropagation?.(); cancelCaption(); };
    fail.append(text, retry, discard);
    captionEdit.box.append(fail);
    captionEdit.fail = fail;
    captionEdit.failText = text;
    captionEdit.retry = retry;
    captionEdit.discard = discard;
  }
  captionEdit.fail.hidden = false;
  captionEdit.failText.textContent = wallWord(key);
  captionEdit.retry.textContent = wallWord('captionRetry');
  captionEdit.discard.textContent = wallWord('captionDiscard');
  captionEdit.input.focus({ preventScroll: true });
  reflow();
}
function closeCaptionEdit(restoreFocus = true) {
  if (!captionEdit) return;
  const { box, lock } = captionEdit;
  const item = page?.items.find(row => sameCaptionSource(row, lock)) || lock;
  captionEdit = null;
  restoreCaptionBox(box, item);
  reflow();
  PaperScroll.update(scroll);
  if (restoreFocus) box._face.focus({ preventScroll: true });
  if (refreshDue) scheduleRefresh();
}
function cancelCaption() {
  if (!captionEdit || captionEdit.saving) return;
  closeCaptionEdit(true);
}
async function startCaptionEdit(item, box, origin) {
  if (captionEdit) {
    if (captionEdit.box === box) {
      captionEdit.input.focus({ preventScroll: true });
      return;
    }
    if (!(await finishCaption())) return;
  }
  if (!captionWritable(item) || busy || loading || !page) return;
  const lock = {
    assetId: item.assetId, workDate: item.workDate, noteId: captionNoteId(item),
    rowVersion: item.rowVersion, captionVersion: item.captionVersion,
    labelText: item.labelText || '', ownerId: page.ownerId,
  };
  const input = el('textarea', 'caption-edit');
  input.value = lock.labelText;
  input.spellcheck = false;
  input.autocomplete = 'off';
  input.setAttribute('aria-label', wallWord('captionLabel'));
  const hint = item.noteId ? el('small', 'caption-hint', wallWord('captionBoardHint')) : null;
  box.replaceChildren(input);
  if (hint) box.append(hint);
  box._face = null;
  captionEdit = {
    lock, box, origin, input, hint, fail: null, retry: null, discard: null, failKey: '',
    composing: false, saving: false,
  };
  input.addEventListener('compositionstart', () => { if (captionEdit?.input === input) captionEdit.composing = true; });
  function updateDraft() {
    if (captionEdit?.input !== input) return;
    if (!captionEdit.composing) foldCaptionInput(input);
    if (captionEdit.fail) captionEdit.fail.hidden = captionEdit.failedDraft !== input.value;
    fitCaptionInput(input);
    reflow();
  }
  input.addEventListener('compositionend', () => {
    if (captionEdit?.input !== input) return;
    captionEdit.composing = false;
    updateDraft();
  });
  input.addEventListener('input', updateDraft);
  input.addEventListener('pointerdown', e => e.stopPropagation());
  input.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.isComposing || e.keyCode === 229 || captionEdit?.composing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      cancelCaption();
    } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      void finishCaption({ retry: true });
    }
  });
  input.addEventListener('blur', () => {
    setTimeout(() => {
      if (!captionEdit || captionEdit.input !== input || captionEdit.saving || captionEdit.composing) return;
      const active = document.activeElement;
      if (active === input || captionEdit.fail?.contains?.(active)) return;
      void finishCaption();
    }, 0);
  });
  fitCaptionInput(input);
  input.focus({ preventScroll: true });
  reflow();
  PaperScroll.update(scroll);
}
function captionReceiptOk(data, lock, draft) {
  return data?.ok === true && data.ownerId === lock.ownerId && data.assetId === lock.assetId &&
    data.workDate === lock.workDate && (data.noteId ?? null) === lock.noteId && data.labelText === draft &&
    Number.isSafeInteger(data.rowVersion) && Number.isSafeInteger(data.captionVersion);
}
function applyCaptionSuccess(lock, data) {
  const item = page?.items.find(row => sameCaptionSource(row, lock));
  if (!item || page.ownerId !== lock.ownerId) return;
  item.labelText = data.labelText;
  item.rowVersion = data.rowVersion;
  item.captionVersion = data.captionVersion;
  const card = cards.get(item.assetId);
  if (card && sameCaptionSource(card._item, lock)) {
    card._item = item;
    if (!(captionEdit && captionEdit.box === card._captionBox)) renderCardCaption(card, item);
  }
  if (detail.open && preview) {
    const shown = page.items[preview.index];
    if (shown && sameCaptionSource(shown, lock) && !(captionEdit && captionEdit.origin === 'detail')) fillOriginalCaption(shown);
  }
  reflow();
  PaperScroll.update(scroll);
}
async function finishCaption({ retry = false } = {}) {
  if (!captionEdit) return true;
  if (captionEdit.saving) return captionCommit;
  if (captionEdit.composing) return false;
  const edit = captionEdit;
  const { input, lock } = edit;
  foldCaptionInput(input);
  const draft = captionDraft();
  if (draft === lock.labelText) {
    closeCaptionEdit(false);
    return true;
  }
  // 按下、失焦、点击和系统关闭可能来自同一个动作。失败后只有明确重试或另写新稿才能再发。
  if (!retry && draft === edit.failedDraft) return false;
  if (draft.length > CAPTION_MAX) {
    showCaptionFail('captionTooLong', draft);
    return false;
  }
  if (/[\0\p{Cs}]/u.test(draft)) {
    showCaptionFail('captionInvalid', draft);
    return false;
  }
  if (page?.ownerId !== lock.ownerId) {
    closeCaptionEdit(false);
    return false;
  }
  edit.saving = true;
  input.readOnly = true;
  input.setAttribute('aria-busy', 'true');
  busy = true;
  captionCommit = (async () => {
    let result;
    try {
      result = await api.caption(lock.assetId, lock.rowVersion, lock.captionVersion, draft);
    } catch {
      result = { status: 0, data: {} };
    }
    if (captionEdit !== edit) return false;
    edit.saving = false;
    input.readOnly = false;
    input.removeAttribute('aria-busy');
    if (page?.ownerId !== lock.ownerId) {
      closeCaptionEdit(false);
      return false;
    }
    if (result?.status === 200 && captionReceiptOk(result.data, lock, draft)) {
      applyCaptionSuccess(lock, result.data);
      // 只读期间仍可能收到迟到的输入法事件。只确认发出的文字，下一稿沿用新版本。
      if (edit.composing || captionDraft() !== draft) {
        edit.lock = { ...lock, labelText: draft, rowVersion: result.data.rowVersion, captionVersion: result.data.captionVersion };
        edit.failedDraft = undefined;
        if (edit.fail) edit.fail.hidden = true;
        fitCaptionInput(input);
        reflow();
        return false;
      }
      closeCaptionEdit(document.activeElement === input);
      return true;
    }
    showCaptionFail(captionStatusKey(result?.status), draft);
    return false;
  })();
  try {
    return await captionCommit;
  } finally {
    busy = false;
    captionCommit = null;
    updateSelection();
  }
}

function makeCard(item, index) {
  const card = el('div', 'card photo-card-face');
  card.tabIndex = 0;
  card.dataset.id = item.assetId;
  card._item = item;
  card._index = index;
  card.title = cardTitle(item);
  const picture = el('span', 'picture'), pic = el('img');
  pic.dataset.id = item.assetId;
  pic.alt = '';
  pic.style.aspectRatio = ratios.get(item.assetId) || 'auto 1';
  pic.onload = () => {
    if (!pic.isConnected || !pic.near || !pic.naturalWidth) return;
    finishPictureWait();
    pic.classList.add('ready');
    pic.style.aspectRatio = pic.naturalWidth + ' / ' + pic.naturalHeight;
    ratios.set(item.assetId, pic.style.aspectRatio);
    reflow();
  };
  pic.onerror = () => {
    if (!pic.isConnected || !pic.near) return;
    if (index === 0) finishPictureWait();
    nearby.unobserve(pic);
    picture.classList.add('missing');
    picture.textContent = wallWord('missingOriginal');
    reflow();
  };
  picture.append(pic);
  // 标签、日期和批注已经可用。有熊只留在第一张空相纸里，第一张缩图成功就让开。
  if (index === 0 && waitingForPicture) picture.append(wallHint);
  const tools = el('div', 'card-tools');
  const moreBtn = el('button', 'more-btn');
  moreBtn.type = 'button';
  moreBtn.setAttribute('aria-haspopup', 'menu');
  moreBtn.setAttribute('aria-expanded', 'false');
  moreBtn.innerHTML = inkIcon('more');
  const menu = el('div', 'more-menu');
  menu.setAttribute('role', 'menu');
  const viewItem = makeCardMenuItem('view', 'original', 'menu-item', e => {
    e?.stopPropagation?.();
    // 方案 B：从「⋯」看原图，收回原图后仍保持菜单展开。
    void showOriginal(index, card);
  });
  const tagItem = makeCardMenuItem('tag', 'tag', 'menu-item', e => {
    e?.stopPropagation?.();
    closeCardMenus();
    editTags(false, card, [item.assetId]);
  });
  const untagItem = makeCardMenuItem('untag', 'untag', 'menu-item', e => {
    e?.stopPropagation?.();
    closeCardMenus();
    void applyTags(new Map([[tag, false]]), [item.assetId]);
  });
  const trashItem = makeCardMenuItem('trash', 'tear', 'menu-item tear', e => {
    e?.stopPropagation?.();
    closeCardMenus();
    void removePhotos([item.assetId]);
  });
  menu.append(viewItem, tagItem, untagItem, trashItem);
  moreBtn.onclick = e => {
    e?.stopPropagation?.();
    if (busy || loading || picked.size >= 2) return;
    const open = !card.classList.contains('menu-open');
    closeCardMenus(open ? card : null);
    card.classList.toggle('menu-open', open);
    moreBtn.setAttribute('aria-expanded', String(open));
  };
  tools.append(moreBtn, menu);
  const tagsBox = el('div', 'card-tags');
  card._tagsBox = tagsBox;
  card._moreBtn = moreBtn;
  card._menu = menu;
  card._menuItems = { view: viewItem, tag: tagItem, untag: untagItem, trash: trashItem };
  const captionBox = makeCaptionBox(item, 'card');
  card._captionBox = captionBox;
  localizeCardMenu(card);
  renderCardTags(tagsBox, item);
  card.append(el('span', 'paper'), tools, picture, el('span', 'date', item.labelDate || item.workDate), captionBox, tagsBox);
  decoratePhoto(card, item);
  card.onclick = e => {
    if (busy || loading || e?.detail > 1 || swallowClick) return;
    if (e?.target?.closest?.('.card-tools, .mini-tag, .caption, .caption-box, .caption-edit, .caption-fail')) return;
    closeCardMenus();
    if (e?.shiftKey && anchor != null) {
      for (const row of page.items.slice(Math.min(anchor, index), Math.max(anchor, index) + 1)) picked.add(row.assetId);
    } else {
      if (picked.has(item.assetId)) picked.delete(item.assetId);
      else picked.add(item.assetId);
      anchor = index;
    }
    updateSelection();
  };
  card.ondblclick = e => {
    if (e?.target?.closest?.('.card-tools, .mini-tag, .caption, .caption-box, .caption-edit, .caption-fail')) return;
    void showOriginal(index, card);
  };
  card.oncontextmenu = e => {
    e.preventDefault();
    if (e?.target?.closest?.('.caption, .caption-box, .caption-edit, .caption-fail')) return;
    if (busy || loading) return;
    closeCardMenus();
    if (!picked.has(item.assetId)) { picked.clear(); picked.add(item.assetId); anchor = index; updateSelection(); }
    editTags(false, card);
  };
  cards.set(item.assetId, card);
  nearby.observe(pic);
  return card;
}
function animateWallEntrance() {
  if (reducedMotion()) return;
  for (const ink of dates.querySelectorAll('time.ll-imprint')) {
    if (typeof ink.animate !== 'function') continue;
    ink.animate([
      { opacity: 0, transform: 'scale(1.12) rotate(-6deg)' },
      { opacity: 1, transform: 'none' },
    ], { duration: 260, easing: 'cubic-bezier(.22, 1, .36, 1)' });
  }
  let idx = 0;
  for (const card of cards.values()) {
    if (typeof card.animate !== 'function') break;
    const tilt = idx % 2 === 0 ? -1.4 : 1.4;
    card.animate([
      { opacity: 0, transform: `translateY(14px) scale(.96) rotate(${tilt}deg)` },
      { opacity: 1, transform: 'none' },
    ], { duration: 300, delay: Math.min(idx * 24, 220), easing: 'cubic-bezier(.22, 1, .36, 1)', fill: 'backwards' });
    idx++;
  }
}
function draw(animate = false) {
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
  PaperScroll.update(scroll);
  if (animate) animateWallEntrance();
}
function size(bytes) {
  if (bytes >= 1024 ** 3) return (bytes / 1024 ** 3).toFixed(2) + ' GB';
  if (bytes >= 1024 ** 2) return (bytes / 1024 ** 2).toFixed(1) + ' MB';
  return Math.ceil(bytes / 1024) + ' KB';
}
function updateFooter() {
  $('dateFilter').hidden = page.scope !== 'wall';
  $('dateValue').textContent = chosenDate;
  $('wallDateInput').value = chosenDate;
  $('wallDateInput').max = page.today || '';
  $('clearDate').hidden = !chosenDate;
  $('space').innerHTML = icon('stack');
  const count = wallCount('photoCount', page.count);
  $('space').append(wallWord('spaceSummary', { count: filters.length || topics.length ? page.total + ' / ' + count : count, size: size(page.bytes) }));
  $('pages').hidden = !page.nextCursor && cursors.length === 1;
  $('number').textContent = cursors.length + ' / ' + Math.ceil(page.total / 60);
  $('prev').disabled = cursors.length === 1;
  $('next').disabled = !page.nextCursor;
  $('empty').hidden = page.items.length > 0;
  hintKey = filters.length || topics.length ? 'emptyMatch' : chosenDate ? 'emptyDay' : 'emptyHint';
  $('hint').textContent = wallWord(hintKey);
  $('retry').hidden = true;
}
function listErrorKey(status) {
  if (status === 404) return 'hostUnsupported';
  if (status === 401 || status === 403) return 'signInAgain';
  return 'connectFailed';
}
function canRefresh() { return !busy && !drag && !loading && !editor.open && !captionEdit && !document.querySelector('dialog[open]'); }
async function navigate(next, stack, keep = false, requestedDate = chosenDate, nextTopics = topics) {
  if (captionEdit && !(await finishCaption())) return;
  if (!canRefresh()) return;
  if (next.length + nextTopics.length > 30) return notice(() => wallWord('tooManyFilters'));
  loading = true;
  refreshDue = false;
  if (!page) {
    $('empty').hidden = true;
    wallLoading.wait(() => wallWord('loading'));
  }
  try {
    let data;
    for (;;) {
      const res = await api.list({ tag: next.length > 1 ? next : next[0] || '', cursor: stack.at(-1),
        ...(nextTopics.length && { topics: nextTopics }),
        ...(requestedDate && { date: requestedDate }) });
      if (res.status !== 200) {
        const err = new Error(wallWord(listErrorKey(res.status)));
        err.key = listErrorKey(res.status);
        throw err;
      }
      data = res.data;
      if (data.items.length) break;
      // 交集为空时保留所有条件。翻页后照片减少，只退回上一页。
      if (!data.total) { stack = ['']; break; }
      if (stack.length === 1) break;
      stack = stack.slice(0, -1);
      keep = false;
    }
    // 只改签时相纸不用重排，也不用重新取图。版号覆盖批注和相纸样式的变动。
    const hadPage = !!page;
    const faceKey = item => [item.assetId, item.frame, item.tapeLayout, item.tapeCount, item.rot, item.size,
      item.width, item.height, item.labelDate, item.workDate, item.noteId || '',
      item.copies || 1, item.protected === true].join('|');
    const changed = !keep || !page || page.items.length !== data.items.length || dates.querySelector('.missing') ||
      data.items.some((item, i) => faceKey(item) !== faceKey(page.items[i]));
    const y = keep ? scroll.scrollTop : 0;
    if (!keep) { picked.clear(); pendingTag = ''; ratios.clear(); }
    else {
      const live = new Set(data.items.map(item => item.assetId));
      for (const id of ratios.keys()) if (!live.has(id)) ratios.delete(id);
    }
    chosenDate = requestedDate;
    filters = next;
    topics = nextTopics;
    // 「摘下标签」会写入相纸。组合筛选时让用户在编辑器里明确选择要摘哪一张。
    tag = !topics.length && filters.length === 1 && !isSource(filters[0]) ? filters[0] : '';
    cursors = stack;
    page = data;
    $('wall').dataset.loaded = 'true';
    const pop = pendingPopTags;
    pendingPopTags = null;
    updateFooter();
    drawTags();
    if (changed) {
      finishPictureWait();
      waitingForPicture = !hadPage && data.items.length > 0;
      anchor = null;
      draw(!keep && hadPage);
      scroll.scrollTop = y;
    }
    else {
      for (const item of page.items) {
        const card = cards.get(item.assetId);
        if (!card) continue;
        card._item = item;
        card.title = cardTitle(item);
        localizeCardMenu(card);
        renderCardCaption(card, item);
        renderCardTags(card._tagsBox, item, pop?.ids.has(item.assetId) ? pop.tags : null);
      }
      updateSelection();
      reflow();
    }
  } catch (err) {
    finishPictureWait();
    const key = err?.key || 'connectFailed';
    if (page) notice(() => wallWord(key));
    else {
      hintKey = key;
      $('empty').hidden = false;
      $('hint').textContent = wallWord(key);
      $('retry').hidden = false;
    }
  } finally {
    if (!waitingForPicture) wallLoading.finish();
    loading = false;
    if (refreshDue) scheduleRefresh();
  }
}
function reload() { return navigate(filters, cursors, true); }
function scheduleRefresh() {
  refreshDue = true;
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => { if (refreshDue && canRefresh()) void reload(); }, 550);
}
api.onChanged(scheduleRefresh);
// 首次聚焦与打开共用同一份列表，不为每张缩图再开一轮请求。
let leftWindow = false;
window.addEventListener('blur', () => { leftWindow = true; });
window.addEventListener('focus', () => {
  if (leftWindow && !loading) scheduleRefresh();
  leftWindow = false;
});
for (const dialog of document.querySelectorAll('dialog')) dialog.addEventListener('close', () => { if (refreshDue) scheduleRefresh(); });
$('refresh').onclick = $('retry').onclick = reload;
$('pickDate').onclick = async () => {
  if (captionEdit && !(await finishCaption())) return;
  if (!canRefresh()) return;
  $('wallDateInput').showPicker();
};
$('wallDateInput').onchange = async () => {
  const date = $('wallDateInput').value;
  if (date !== chosenDate) await navigate(filters, [''], false, date);
  $('wallDateInput').value = chosenDate;
};
$('clearDate').onclick = () => navigate(filters, [''], false, '');
$('prev').onclick = () => page && navigate(filters, cursors.slice(0, -1));
$('next').onclick = () => page && navigate(filters, [...cursors, page.nextCursor]);
for (const button of document.querySelectorAll('[data-unit]')) button.onclick = async () => {
  if (unit === button.dataset.unit || !page || (busy && !captionEdit) || loading) return;
  if (captionEdit && !(await finishCaption())) return;
  unit = button.dataset.unit;
  draw(true);
  scroll.scrollTop = 0;
};

// 整理只作用于眼前这一页，翻页或切换收藏时解除选择。
// 选中 1 张只显轻框与右上角「⋯」，选中 2 张及以上才切到多选批量模式。
function updateSelection() {
  const multi = picked.size >= 2;
  $('wall').classList.toggle('is-multi', multi);
  if (multi) closeCardMenus();
  for (const [id, card] of cards) card.setAttribute('aria-pressed', String(picked.has(id)));
  const showTools = multi || !!pendingTag;
  $('tools').hidden = !showTools;
  const countText = wallCount('photoCount', picked.size);
  $('chosen').textContent = pendingTag ? wallWord('chosenPending', { tag: pendingTag, count: countText }) : countText;
  $('untag').hidden = !tag || !picked.size;
  $('untag').title = wallWord('untagTitle', { tag });
  $('trash').hidden = !picked.size || [...picked].some(id => protectedPhoto(cards.get(id)?._item));
  $('label').lastChild.textContent = wallWord(pendingTag ? 'applyTag' : 'addTags');
  for (const btn of $('tools').querySelectorAll('button')) btn.disabled = busy;
  if (showTools) requestAnimationFrame(() => paintHandFrame($('tools'), 7));
}
function clearSelection() {
  picked.clear(); anchor = null; pendingTag = ''; updateSelection();
}
$('clear').onclick = clearSelection;
$('help').onclick = () => $('guide').showModal();
$('label').onclick = () => {
  if (pendingTag && picked.size) void applyTags(new Map([[pendingTag, true]]));
  else if (pendingTag) notice(() => wallWord('pickBeforeApply'));
  else editTags(false, $('tools'));
};
$('newTag').onclick = () => editTags(true, $('newTag'));
$('untag').onclick = () => applyTags(new Map([[tag, false]]));
$('trash').onclick = () => removePhotos();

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
    const style = tagStyle(name);
    btn.style.setProperty('--c', style.color);
    btn.setAttribute('aria-pressed', checked === null ? 'mixed' : String(checked));
    btn.innerHTML = icon(style.art) + (checked === false ? '' : icon(checked ? 'check' : 'minus'));
    btn.append(name);
    btn.onclick = () => { choices.set(name, !checked); renderChoices(); };
    $('choices').append(btn);
  }
}
function placeEditor(anchorEl) {
  if (typeof editor.getBoundingClientRect !== 'function') return;
  const target = anchorEl || (!$('tools').hidden ? $('tools') : $('newTag'));
  const rect = target?.getBoundingClientRect?.();
  if (!rect) return;
  const w = editor.offsetWidth || 340, h = editor.offsetHeight || 220;
  let left = (innerWidth - w) / 2, top = (innerHeight - h) / 2;
  if (target?.classList?.contains?.('card')) {
    left = rect.right + 12;
    if (left + w > innerWidth - 12) left = rect.left - w - 12;
    top = rect.top;
  } else if (target === $('newTag')) {
    left = rect.left - w / 2 + rect.width / 2;
    top = rect.bottom + 8;
  } else {
    left = rect.left + rect.width / 2 - w / 2;
    top = rect.top - h - 12;
  }
  left = Math.max(12, Math.min(innerWidth - w - 12, left));
  top = Math.max(12, Math.min(innerHeight - h - 12, top));
  editor.style.left = Math.round(left) + 'px';
  editor.style.top = Math.round(top) + 'px';
}
function closeEditor(immediate = false) {
  if (!editor.open && editor.hidden) return;
  editor.open = false;
  editorState = null;
  if (immediate || reducedMotion() || typeof editor.animate !== 'function') {
    editor.hidden = true;
    editor.classList.remove('is-closing');
  } else {
    editor.classList.add('is-closing');
    const anim = editor.animate([
      { opacity: 1, transform: 'rotate(-.5deg) scale(1)' },
      { opacity: 0, transform: 'rotate(-.5deg) scale(.95)' },
    ], { duration: 120, easing: 'ease-in' });
    const done = () => { if (!editor.open) { editor.hidden = true; editor.classList.remove('is-closing'); } };
    anim?.finished?.then?.(done, done) || done();
  }
  if (refreshDue) scheduleRefresh();
}
function editTags(focus = false, anchorEl = null, targetIds = null) {
  if (busy || loading || captionEdit || !page) return;
  if (!page.count) { notice(() => wallWord('needPhotoFirst')); return; }
  hideNotice();
  const ids = targetIds ?? [...picked];
  const rows = page.items.filter(x => ids.includes(x.assetId));
  editorState = { count: rows.length, invalid: false, ids: rows.map(r => r.assetId), anchorEl };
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
  editor.classList.remove('is-closing');
  editor.hidden = false;
  editor.open = true;
  placeEditor(anchorEl);
  requestAnimationFrame(() => {
    placeEditor(anchorEl);
    paintHandFrame(editor, 13);
  });
  if (!reducedMotion() && typeof editor.animate === 'function') {
    editor.animate([
      { opacity: 0, transform: 'rotate(-.5deg) scale(.94) translateY(4px)' },
      { opacity: 1, transform: 'rotate(-.5deg) scale(1)' },
    ], { duration: 160, easing: 'cubic-bezier(.22, 1, .36, 1)' });
  }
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
  requestAnimationFrame(() => paintHandFrame(editor, 13));
  return true;
}
$('addName').onclick = addChoice;
$('tagForm').onsubmit = e => {
  e.preventDefault();
  const targetIds = editorState?.ids ?? [...picked];
  if ((!targetIds.length || $('newName').value.trim()) && !addChoice()) return;
  closeEditor(true);
  pendingTag = '';
  if (!targetIds.length) {
    pendingTag = choices.keys().next().value;
    updateSelection();
    return;
  }
  const changes = new Map([...choices].filter(([name, value]) => value !== originalChoices.get(name)));
  if (changes.size) void applyTags(changes, targetIds);
};
function captureCardSnapshots(items, tagName) {
  const shots = [];
  for (const item of items) {
    if (shots.length >= 3) break;
    if (item.tags.includes(tagName)) continue;
    const card = cards.get(item.assetId);
    const img = card?.querySelector?.('.picture img');
    const rect = img?.getBoundingClientRect?.() || card?.getBoundingClientRect?.();
    if (!rect || !rect.width || !rect.height) continue;
    shots.push({ id: item.assetId, rect, src: img?.getAttribute?.('src') || '' });
  }
  return shots;
}
function flyPhotosToTag(shots, tagName, count) {
  if (!tagName || reducedMotion() || typeof document.body?.append !== 'function') return;
  const target = [...rail.children].find(btn => btn.dataset?.tag === tagName);
  if (!target) return;
  target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  const dst = target.getBoundingClientRect?.();
  if (!dst || !dst.width) return;
  const bounceTarget = () => {
    if (typeof target.animate === 'function') {
      const rot = target.style?.getPropertyValue?.('--r') || '0deg';
      target.animate([
        { transform: `rotate(${rot}) scale(1)` },
        { transform: 'rotate(-4deg) scale(1.12)', offset: .4 },
        { transform: `rotate(${rot}) scale(.97)`, offset: .75 },
        { transform: `rotate(${rot}) scale(1)` },
      ], { duration: 320, easing: 'ease-out' });
    }
    const badge = el('span', 'tag-plus', '+' + Math.max(1, count));
    target.append(badge);
    if (typeof badge.animate === 'function') {
      const anim = badge.animate([
        { opacity: 0, transform: 'translateY(6px) scale(.7)' },
        { opacity: 1, transform: 'translateY(-4px) scale(1.05)', offset: .3 },
        { opacity: 1, transform: 'translateY(-8px) scale(1)', offset: .7 },
        { opacity: 0, transform: 'translateY(-16px) scale(.9)' },
      ], { duration: 650, easing: 'ease-out', fill: 'forwards' });
      anim?.finished?.then?.(() => badge.remove(), () => badge.remove()) || setTimeout(() => badge.remove(), 650);
    } else {
      setTimeout(() => badge.remove(), 650);
    }
  };
  if (!shots.length) { bounceTarget(); return; }
  let landed = false;
  shots.forEach((shot, i) => {
    const flyer = el('div', 'photo-flyer');
    const fw = Math.min(72, Math.max(44, shot.rect.width * 0.42));
    const fh = Math.min(72, Math.max(44, shot.rect.height * 0.42));
    Object.assign(flyer.style, { left: shot.rect.left + 'px', top: shot.rect.top + 'px', width: fw + 'px', height: fh + 'px' });
    if (shot.src) {
      const img = el('img');
      img.src = shot.src;
      img.alt = '';
      flyer.append(img);
    }
    document.body.append(flyer);
    const dx = dst.left + dst.width / 2 - (shot.rect.left + fw / 2);
    const dy = dst.top + dst.height / 2 - (shot.rect.top + fh / 2);
    if (typeof flyer.animate !== 'function') {
      flyer.remove();
      if (!landed) { landed = true; bounceTarget(); }
      return;
    }
    const anim = flyer.animate([
      { opacity: 1, transform: 'translate(0, 0) scale(1) rotate(-2deg)' },
      { opacity: .96, transform: `translate(${dx * 0.5}px, ${dy * 0.5 - 38}px) scale(.62) rotate(${i % 2 ? 12 : -12}deg)`, offset: .55 },
      { opacity: .15, transform: `translate(${dx}px, ${dy}px) scale(.18) rotate(${i % 2 ? 22 : -22}deg)` },
    ], { duration: 420, delay: i * 55, easing: 'cubic-bezier(.22, 1, .36, 1)', fill: 'forwards' });
    const done = () => {
      flyer.remove();
      if (!landed) { landed = true; bounceTarget(); }
    };
    anim?.finished?.then?.(done, done) || done();
  });
}
async function applyTags(changes, targetIds = null) {
  const ids = targetIds ?? [...picked];
  if (busy || loading || captionEdit || !ids.length) return;
  const idSet = new Set(ids);
  const items = page.items.filter(row => idSet.has(row.assetId));
  const addedTags = [...changes.entries()].filter(([, add]) => add).map(([name]) => name);
  const shots = addedTags.length ? captureCardSnapshots(items, addedTags[0]) : [];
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
      if (addedTags.length) pendingPopTags = { ids: idSet, tags: new Set(addedTags) };
      const adding = addedTags.length > 0;
      notice(() => wallWord(adding ? 'tagsAdded' : 'tagsRemoved'));
    } else notice(() => wallCount('tagsPartialFailed', failed));
  } finally {
    busy = false;
    updateSelection();
    await reload();
    if (!failed && addedTags.length) flyPhotosToTag(shots, addedTags[0], items.length);
  }
}
async function removePhotos(targetIds = null) {
  const ids = targetIds ?? [...picked];
  if (busy || loading || captionEdit || !ids.length) return;
  if (ids.some(id => protectedPhoto(cards.get(id)?._item))) return notice(() => wallWord('protectedPhoto'));
  busy = true;
  updateSelection();
  try {
    const result = await api.purge(ids).catch(() => null);
    if (result?.data?.canceled) return;
    const removed = result?.data?.removed || [];
    for (const id of removed) { picked.delete(id); cards.get(id)?.remove(); }
    const remaining = ids.filter(id => !removed.includes(id));
    if (remaining.length) {
      const kept = remaining.length;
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
  if (preview.source) preview.source.textContent = wallWord('sourceName', { name: preview.sources });
}
function flipTransform(from, to) {
  if (!from || !to || !from.width || !from.height || !to.width || !to.height) return null;
  const dx = from.left + from.width / 2 - (to.left + to.width / 2);
  const dy = from.top + from.height / 2 - (to.top + to.height / 2);
  const scale = Math.max(0.08, Math.min(from.width / to.width, from.height / to.height));
  return `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px) scale(${scale.toFixed(3)})`;
}
async function closeOriginal(immediate = false) {
  if (captionEdit && !(await finishCaption())) return;
  if (!detail.open || detailClosing) return;
  detail.classList.remove('is-open');
  if (immediate || reducedMotion() || typeof detailPaper.animate !== 'function') {
    detail.close();
    return;
  }
  const sourceCard = cards.get(previewSourceId);
  const from = detailPaper.getBoundingClientRect();
  const to = sourceCard?.querySelector?.('.picture img')?.getBoundingClientRect?.() || sourceCard?.getBoundingClientRect?.();
  const t = flipTransform(to, from);
  detailClosing = true;
  const anim = detailPaper.animate([
    { opacity: 1, transform: 'none' },
    { opacity: t ? .35 : 0, transform: t || 'scale(.94)' },
  ], { duration: 220, easing: 'cubic-bezier(.4, 0, .2, 1)', fill: 'forwards' });
  const done = () => {
    detailClosing = false;
    anim?.cancel?.();
    if (detail.open) detail.close();
  };
  anim?.finished?.then?.(done, done) || done();
}
async function showOriginal(index, sourceCard = null) {
  const item = page?.items[index];
  if (!item || detailClosing || (busy && !captionEdit) || loading) return;
  if (captionEdit && !(await finishCaption())) return;
  const wasOpen = detail.open;
  previewSourceId = item.assetId;
  const sources = item.tags.filter(isSource).join(' · ');
  const turn = preview = { index, id: item.assetId, status: 'loading', sources,
    source: sources ? el('small', 'photo-source') : null };
  $('saveOriginal').disabled = true;
  $('saveError').hidden = true;
  const img = $('original');
  img.classList.remove('zoom');
  img.removeAttribute('src');
  syncPreviewAlt();
  fillOriginalCaption(item);
  $('earlier').disabled = index === 0;
  $('later').disabled = index === page.items.length - 1;
  if (!wasOpen) {
    detail.showModal();
    if (!reducedMotion() && typeof detailPaper.animate === 'function') {
      requestAnimationFrame(() => {
        if (!detail.open || detailClosing) return;
        detail.classList.add('is-open');
        const card = sourceCard || cards.get(item.assetId);
        const from = card?.querySelector?.('.picture img')?.getBoundingClientRect?.() || card?.getBoundingClientRect?.();
        const to = detailPaper.getBoundingClientRect();
        const t = flipTransform(from, to);
        detailPaper.animate([
          { opacity: t ? .35 : 0, transform: t || 'scale(.92)' },
          { opacity: 1, transform: 'none' },
        ], { duration: 280, easing: 'cubic-bezier(.22, 1, .36, 1)' });
      });
    } else {
      detail.classList.add('is-open');
    }
  }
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
  if (!turn) return;
  return savePhotoCopy($('saveOriginal'), $('saveError'), () => api.saveImage(turn.id),
    () => turn === preview && detail.open);
};
// 不关闭卡片的「⋯」菜单（方案 B）。
detail.onclose = () => {
  detailClosing = false;
  detail.classList.remove('is-open');
  preview = null;
  $('original').removeAttribute('src');
  detail.querySelector('figcaption').replaceChildren();
};
$('earlier').onclick = () => preview && showOriginal(preview.index - 1);
$('later').onclick = () => preview && showOriginal(preview.index + 1);
$('original').onclick = () => $('original').classList.toggle('zoom');

// 空白处框选，照片上起拖可以直接扔到某张胶带签。
let swallowClick = false;
scroll.onpointerdown = e => {
  if (e.button || busy || loading || !page || e.target.closest('#empty, .card-tools, .mini-tag, .caption, .caption-box, .caption-edit, .caption-fail') || e.clientX >= scroll.clientWidth) return;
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
    closeCardMenus();
    scroll.setPointerCapture(e.pointerId);
    if (drag.card && !picked.has(drag.card.dataset.id)) { picked.clear(); picked.add(drag.card.dataset.id); updateSelection(); }
  }
  if (drag.card) {
    const target = document.elementFromPoint(x, y)?.closest('#tags .tag, #newTag');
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
    else if (!cancel && last.target?.id === 'newTag') editTags(true, $('newTag'));
    setTimeout(() => { swallowClick = false; }, 0);
  } else if (!last.card && !cancel && !last.additive) {
    closeCardMenus();
    clearSelection();
  }
  if (refreshDue) scheduleRefresh();
}
window.addEventListener('pointerup', e => endDrag(e, false));
window.addEventListener('pointercancel', e => endDrag(e, true));
window.addEventListener('blur', e => endDrag(e, true));
window.addEventListener('pointerdown', e => {
  const target = e.target;
  if (!target?.closest?.('#tagIcons')) {
    closeIcons();
    if (!target?.closest?.('#tagFinder, #tags .tag, #findTags, #filterBar, .mini-tag')) closeBubble();
  }
  if (editor.open && !target?.closest?.('#editor, #newTag, #label, .more-menu')) closeEditor();
  if (captionEdit && !target?.closest?.('.caption-box, .caption-edit, .caption-fail')) void finishCaption();
  if (!target?.closest?.('.card.menu-open .card-tools')) closeCardMenus();
});
window.addEventListener('resize', () => {
  closeIcons();
  showTagResults();
  if (editor.open) { placeEditor(editorState?.anchorEl); paintHandFrame(editor, 13); }
  if (!$('tools').hidden) paintHandFrame($('tools'), 7);
});
window.addEventListener('keydown', e => {
  if (e.target === $('wallDateInput')) return;
  if (captionEdit) {
    if (e.isComposing || captionEdit.composing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      cancelCaption();
      return;
    }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      void finishCaption({ retry: true });
    }
    return;
  }
  if (!page || e.isComposing || busy || loading || drag) return;
  if (iconTarget || bubble) {
    if (e.key === 'Escape') {
      e.preventDefault();
      const target = iconTarget || $('findTags');
      if (iconTarget) closeIcons();
      else closeBubble();
      target?.focus({ preventScroll: true });
    }
    return;
  }
  if (detail.open) {
    if (e.key === 'ArrowLeft') $('earlier').click();
    else if (e.key === 'ArrowRight') $('later').click();
    else if (e.key === 'Escape') { e.preventDefault(); void closeOriginal(); }
    return;
  }
  if (editor.open) {
    if (e.key === 'Escape') { e.preventDefault(); closeEditor(); }
    return;
  }
  if (document.querySelector('dialog[open]')) return;
  if (e.key === 'Escape') {
    const anyMenuOpen = [...cards.values()].some(card => card.classList.contains('menu-open'));
    if (anyMenuOpen) closeCardMenus();
    else clearSelection();
  } else if (e.key === 'Delete' && !e.repeat) void removePhotos();
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
    e.preventDefault();
    for (const id of cards.keys()) picked.add(id);
    updateSelection();
  }
});

const bar = document.querySelector('.wall-bar');
let grip;
bar.onpointerdown = e => {
  if (e.button || e.target.closest('button, #tags, #tagStrip, .period')) return;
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
bar.ondblclick = e => { if (!e.target.closest('button, #tags, #tagStrip, .period')) api.toggleMaximize(); };
let closeSent = false;
async function requestWallClose() {
  if (closingWall || closeSent || (busy && !captionEdit)) return;
  closingWall = true;
  try {
    if (!(await finishCaption()) || captionEdit) return;
    // 交给主进程拍下纸面后再销毁。等待期间不能再开一份新稿。
    closeSent = true;
    busy = true;
    api.close();
  } finally { closingWall = false; }
}
$('close').onclick = requestWallClose;
window.addEventListener('beforeunload', e => {
  // 系统关窗也走同一条保存与飞回路径。退出和换号由主进程直接销毁，不经过这里。
  if (closeSent) return;
  e.preventDefault();
  e.returnValue = '';
  void requestWallClose();
});

// 实时切换语言：不重拉数据、不重建整墙、不丢草稿/焦点/选区/滚动/分页/预览缩放。
function localizeWall() {
  wallLoading.localize();
  document.title = wallWord('windowTitle');
  if (page) {
    // 保留焦点、横向滚动和拖放目标，用户标签原文不动。
    for (const btn of rail.children) localizeTag(btn, Number(btn.dataset.count));
    const editing = iconTarget;
    drawFilterBar();
    showTagResults();
    if (editing) openIcons([...results.querySelectorAll('[data-tag]')].find(b => b.dataset.tag === editing.dataset.tag) || editing);
    updateFooter();
    for (const ink of dates.querySelectorAll('time.ll-imprint')) {
      if (ink.dateTime) fillStamp(ink, ink.dateTime);
    }
    for (const item of page.items) {
      const card = cards.get(item.assetId);
      if (!card) continue;
      card.title = cardTitle(item);
      localizeCardMenu(card);
      renderCardCaption(card, item);
      renderCardTags(card._tagsBox, item);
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
  if (detail.open && preview) {
    syncPreviewAlt();
    const item = page?.items[preview.index];
    if (item && !(captionEdit && captionEdit.origin === 'detail')) fillOriginalCaption(item);
    else localizeCaptionEdit();
  } else localizeCaptionEdit();
  if (captionEdit) reflow();
  if (activeNotice && !$('notice').hidden) $('notice').textContent = activeNotice();
}
ui.onChange(localizeWall);
localizeWall();
void reload();
