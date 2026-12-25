// 贴纸与相纸分开。画板和草图纸共用图案、沿透明轮廓的描边和选择面板。
const townStickers = (() => {
  const stickerWord = (key, params) => NotePair.t('stickers.' + key, params);
  const artKey = art => 'art_' + art.replace(/-/g, '_');
  const { stickerArt, newStickerArt, stickerChoices, stickerSize, sheetSticker } = DoodleTemplates;
  const librarySet = new Set(stickerArt.filter(art => !newStickerArt(art)));
  const wideArt = new Set(['notepair', 'post', 'ink', 'flight', 'arrow-lift', 'arrow-arrival']);
  const randomArt = ['bird-1', 'cloud', 'sun-1', 'smile-2', 'bird-2', 'tulip', 'daisy'];
  const allRandomArt = [...randomArt, 'you-flight', 'you-write', 'spark', 'star', 'origami'];
  for (const art of stickerArt) {
    const item = sheetSticker(art);
    if (item && item.w > item.h * 2) wideArt.add(art);
  }
  const dailyArt = stickerChoices(true, true).filter(art => sheetSticker(art)?.page === 'daily' && !wideArt.has(art));
  const hasSheets = data => data?.paperExtras !== false && data?.stickerSheets === true;
  const arrows = new Map([
    ['arrow-left', [180, '#ffb3a1']], ['arrow-up', [-90, '#a5d9bd']],
    ['arrow-right', [0, '#ffda70']], ['arrow-down', [90, '#aacfed']],
    ['arrow-up-left', [-135, '#cdbbeb']], ['arrow-up-right', [-45, '#ffbd82']],
    ['arrow-down-left', [135, '#a7dadd']], ['arrow-down-right', [45, '#f6b3c3']],
  ]);
  const STICKER_ERRORS = {
    '纸张或账号已变化，请重新放图': 'errChanged',
    '请选一张 8 MB 以内的 PNG、JPEG、WebP 或 GIF 图片': 'invalidImage',
    '贴纸或纸张已变化，请刷新后再试': 'stale',
    '请先连上主机，再试一次': 'offline',
    '请先更新主机，再使用贴纸': 'updateHost',
    '登录已失效，请重新登录': 'signIn',
    '历史只读': 'history',
    '贴纸名称无效': 'invalidName',
    '还有未保存的内容，请先保存再移动贴纸': 'waitSave',
    '纸张或图片还没同步好，请稍后再试': 'waitSave',
    '请把贴纸放到展开的涂鸦板上': 'dropOnSketch',
    '请把贴纸放到今天的大画板上': 'dropOnBoard',
  };
  const stickerError = (message, fallbackKey) => stickerWord(Object.hasOwn(STICKER_ERRORS, message) ? STICKER_ERRORS[message] : fallbackKey);
  // 所有方向共用同一支手绘箭头。空白处透明，沿用贴纸自己的轮廓色。
  function arrowUrl([angle, fill]) {
    const body = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96">
      <g transform="rotate(${angle} 48 48)" stroke="#694935" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
        <path fill="${fill}" d="M12 37Q30 35 52 37L51 23Q51 18 56 21Q74 32 88 45Q92 48 88 51Q72 63 55 75Q50 78 51 70L52 59Q32 61 11 59Q6 59 6 54L7 42Q7 37 12 37Z"/>
        <path stroke="#fff9e6" stroke-width="3.5" fill="none" d="M16 44Q27 42 39 43M59 31L70 39"/>
        <path stroke-width="2" stroke="#704532" opacity=".44" fill="none" d="M16 54Q32 55 44 54M58 66L78 51"/>
      </g></svg>`;
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(body);
  }
  const colors = ['#ffffff', '#ffe197', '#ffbe91', '#a9dbbe', '#afd7f0', '#d1bff2', '#8b664d'];
  const stickerIcon = `<svg class="tool-icon" viewBox="0 0 42 42" fill="none" aria-hidden="true">
    <path d="M9 8 Q21 1 32 9 Q40 15 37 26 L25 37 Q9 39 5 26 Q1 15 9 8Z" stroke="#75593e" fill="#fffdf6" stroke-width="1.5"/>
    <image x="9" y="8" width="24" height="24" href="../assets/looseleaf/doodle/smile-1.png"/>
    <path d="M37 25Q23 23 25 37Z" fill="#efe3cb" stroke="#75593e" stroke-width="1.4" stroke-linejoin="round"/>
  </svg>`;
  const kit = document.getElementById('kitSticker');
  kit.innerHTML = stickerIcon;
  const originals = new Map(), pieces = new Map();
  const scope = () => ({ owner: state.accountName, workDate: state.viewDate });
  const editable = () => state?.editable && !isHistory() && !document.querySelector('dialog[open]') &&
    !document.body.classList.contains('is-folded');
  const bound = (v, min, max) => Math.max(min, Math.min(max, Math.round(v)));
  let account, day, active, drag, epoch = 0;
  function random() {
    const library = hasSheets(state) ? dailyArt : state.paperExtras === false ? randomArt : allRandomArt;
    const art = library[Math.floor(Math.random() * library.length)];
    return { kind: 'sticker', id: crypto.randomUUID(), art, weight: 6, rim: '#ffffff',
      seed: Math.floor(Math.random() * 2147483646) + 1, ...stickerSize(art, 96), x: 0, y: 0 };
  }
  function svg(tag, attrs) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, val] of Object.entries(attrs)) el.setAttribute(key, val);
    return el;
  }
  const filters = svg('svg', { width: 0, height: 0, 'aria-hidden': true });
  filters.style.position = 'absolute';
  document.body.append(filters);
  function outline(s) {
    if (![3, 6].includes(s.weight) || !/^#[0-9a-f]{6}$/i.test(s.rim)) return '';
    const id = 'sticker-' + s.weight + '-' + s.rim.slice(1);
    if (!document.getElementById(id)) {
      const fx = svg('filter', { id, x: '-35%', y: '-35%', width: '170%', height: '170%', 'color-interpolation-filters': 'sRGB' });
      const merge = svg('feMerge', {});
      merge.append(svg('feMergeNode', { in: 'rim' }), svg('feMergeNode', { in: 'SourceGraphic' }));
      fx.append(svg('feMorphology', { in: 'SourceAlpha', operator: 'dilate', radius: s.weight, result: 'edge' }),
        svg('feFlood', { 'flood-color': s.rim, result: 'color' }),
        svg('feComposite', { in: 'color', in2: 'edge', operator: 'in', result: 'rim' }), merge);
      filters.append(fx);
    }
    return 'url(#' + id + ') ';
  }

  // 仅从内置清单或当前账号的图库取图，正文不提供文件路径或网址。
  function load(el, art, id = '') {
    const apply = url => {
      if (el instanceof HTMLImageElement) el.src = url;
      else el.setAttribute('href', url);
    };
    if (art === 'you-write' || ((art === 'bear-pencil' || art === 'bear-sitting') && id.startsWith('you-' + art + '-')))
      return apply('../assets/looseleaf/board-bear-writing.png');
    if (arrows.has(art)) return apply(arrowUrl(arrows.get(art)));
    if (librarySet.has(art)) return apply('../assets/looseleaf/doodle/' + art + '.png');
    if (newStickerArt(art)) return apply('../assets/looseleaf/stickers/' + art + '.png');
    if (!/^u-[a-f0-9-]{36}$/i.test(art)) return;
    const run = epoch;
    if (!originals.has(art)) {
      const promise = api.sticker({ action: 'read', art, ...scope() }).then(result => {
        if (run !== epoch || !result?.ok || !/^data:image\/(png|jpeg|webp|gif);base64,/.test(result.url)) return '';
        const [header, data] = result.url.split(',');
        const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
        return URL.createObjectURL(new Blob([bytes], { type: header.slice(5, -7) }));
      }).catch(() => '');
      originals.set(art, promise);
    }
    const original = originals.get(art);
    original.then(url => {
      if (run !== epoch || originals.get(art) !== original) return;
      if (url) apply(url);
      else {
        originals.delete(art);
        if (el instanceof HTMLImageElement) {
          el.dataset.stickerUnavailable = '1';
          el.alt = stickerWord('unavailable');
        }
        else if (el.parentNode) {
          el.setAttribute('data-sticker-unavailable', '1');
          el.setAttribute('aria-label', stickerWord('unavailable'));
          el.parentNode.prepend(svg('rect', { x: el.getAttribute('x'), y: el.getAttribute('y'),
            width: el.getAttribute('width'), height: el.getAttribute('height'), rx: 12, fill: '#eee8de' }));
        }
      }
    });
  }
  function draw(group, s) {
    const sticker = svg('image', { x: s.x, y: s.y, width: s.w, height: s.h, preserveAspectRatio: 'xMidYMid meet' });
    sticker.style.filter = outline(s) + 'drop-shadow(0 2px 2px #51351c32)';
    load(sticker, s.art, s.id);
    group.append(sticker);
  }
  function picture(s) {
    const image = new Image();
    image.draggable = false;
    image.alt = '';
    image.style.filter = outline(s) + 'drop-shadow(0 2px 2px #51351c32)';
    load(image, s.art, s.id);
    return image;
  }

  // 动作只附着在刚被拿起、换图或放下的那一枚，存档和整页重绘不播放。
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  function settle(el, mode) {
    if (!el || calm.matches) return;
    const image = el.querySelector('image, img') || el;
    image.style.transformBox = 'fill-box';
    image.style.transformOrigin = mode === 'swap' ? '36% 65%' : '50% 60%';
    const swap = mode === 'swap';
    image.animate(swap ? [
      { transform: 'rotate(-5deg) scale(.8)', opacity: .55 },
      { transform: 'rotate(1.4deg) scale(1.045)', opacity: 1, offset: .62 },
      { transform: 'none', opacity: 1 },
    ] : [
      { transform: 'translateY(-2px) scale(1.035)' },
      { transform: 'scale(1.014,.97)', offset: .46 },
      { transform: 'none' },
    ], { duration: swap ? 205 : 155, easing: 'ease-out' });
  }
  const landings = new Map();
  const scraps = new Map();
  function clearScrap(id) {
    const entry = scraps.get(id);
    if (!entry) return;
    scraps.delete(id);
    clearTimeout(entry.timer);
    entry.effect.clear();
  }
  // 纸屑只对应这次撕下的一枚，换号、跨日和远端重绘都不能把旧状态写回。
  function tear(model, el, parent, restore) {
    if (!el || typeof stickerTearEffect !== 'function') return;
    const { id } = model;
    clearScrap(id);
    const box = el.getBoundingClientRect(), root = parent.getBoundingClientRect();
    const image = picture(model);
    const painted = el.querySelector('img, image');
    if (painted) image.src = painted.getAttribute('href') || painted.src || image.src;
    const effect = stickerTearEffect({
      image, parent, label: stickerWord('undoTear'), width: box.width, height: box.height,
      left: box.left - root.left + parent.scrollLeft, top: box.top - root.top + parent.scrollTop,
      async undo() {
        if (!editable() || scraps.get(id) !== entry || entry.restoring) return;
        entry.restoring = true;
        clearTimeout(entry.timer);
        await effect.reverse();
        if (scraps.get(id) !== entry) return;
        clearScrap(id);
        if (editable() && parent.isConnected) await restore();
      },
    });
    effect.pile.classList.add('sticker-undo');
    const entry = { effect, timer: setTimeout(() => clearScrap(id), tearFeel.undoMs) };
    scraps.set(id, entry);
  }
  function removeActive() {
    if (!active || active.busy || !editable()) return;
    void change(null);
    close();
  }
  function expectDrop(id, arrived) {
    const finish = () => { if (landings.get(id) === ticket) landings.delete(id); };
    const ticket = { arrived, finish };
    landings.set(id, ticket);
    return finish;
  }

  const panel = document.createElement('aside');
  panel.hidden = true;
  panel.id = 'stickerPicker';
  panel.innerHTML = `<div class="sticker-tabs">
    <button data-page="builtin"></button><button data-page="arrows"></button>
    <button data-page="daily"></button><button data-page="you"></button><button data-page="dou"></button>
    <button data-page="ai"></button><button data-page="mine"></button>
    <button class="sticker-more ink-button" aria-expanded="false" aria-controls="stickerMenu">${typeof icon === 'function' ? icon('more') : '⋯'}</button></div>
    <div class="more-menu" id="stickerMenu" hidden>
      <button class="sticker-tear menu-item tear">${typeof icon === 'function' ? icon('tear') : ''}<span></span></button>
    </div>
    <div class="sticker-grid" data-grid="builtin"></div>
    <div class="sticker-grid" data-grid="arrows" hidden></div>
    <div class="sticker-grid sticker-sheet" data-grid="daily" hidden></div>
    <div class="sticker-grid sticker-sheet" data-grid="you" hidden></div>
    <div class="sticker-grid sticker-sheet" data-grid="dou" hidden></div>
    <div class="sticker-grid sticker-sheet" data-grid="ai" hidden></div>
    <div class="sticker-grid" data-grid="mine" hidden><button class="sticker-add"></button></div>
    <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden multiple>
    <hr><div class="sticker-setting"><span class="sticker-outline-label"></span>
    <button data-weight="0"></button><button data-weight="3"></button><button data-weight="6"></button></div>
    <div class="sticker-setting sticker-colors"><span class="sticker-colors-label"></span></div>`;
  document.body.append(panel);
  const find = selector => panel.querySelector(selector);
  let choosingFile = false;
  const picker = find('input'), mine = find('[data-grid=mine]');
  const more = find('.sticker-more'), menu = find('#stickerMenu');
  function showMenu(show) {
    menu.hidden = !show;
    more.setAttribute('aria-expanded', String(show));
  }
  function close() {
    active?.el?.classList.remove('is-open');
    active = null;
    panel.hidden = true;
    showMenu(false);
  }
  function refresh() {
    if (!active) return;
    const model = active.get();
    if (!model) { close(); return; }
    for (const button of panel.querySelectorAll('[data-art],[data-weight],[data-rim]')) {
      const key = Object.hasOwn(button.dataset, 'art') ? 'art' : Object.hasOwn(button.dataset, 'weight') ? 'weight' : 'rim';
      button.setAttribute('aria-pressed', String(String(model[key]) === button.dataset[key]));
    }
  }
  function tab(page) {
    for (const el of panel.querySelectorAll('[data-grid]')) {
      el.hidden = el.dataset.grid !== page;
      if (el.hidden) continue;
      const picked = el.querySelector('[aria-pressed=true]');
      el.scrollTop = picked ? Math.max(0, picked.offsetTop - (el.clientHeight - picked.offsetHeight) / 2) : 0;
    }
    for (const el of panel.querySelectorAll('[data-page]')) el.setAttribute('aria-pressed', String(el.dataset.page === page));
    clampPanel();
  }
  async function change(patch) {
    const session = active;
    if (!session || !editable() || session.busy) return;
    const before = session.get();
    if (!before || (patch?.art && state.paperExtras === false && newStickerArt(patch.art)) ||
        (sheetSticker(patch?.art) && !hasSheets(state))) return;
    if (patch?.art && patch.art !== before.art && (newStickerArt(before.art) || newStickerArt(patch.art))) {
      // 宽字标换成小星星时以面积估算边长，围绕原中心换图。
      const edge = wideArt.has(before.art) && !wideArt.has(patch.art)
        ? Math.sqrt(before.w * before.h) : Math.max(before.w, before.h);
      const minSize = patch.art === 'notepair' || patch.art === 'np-daily-45' ? 184 : wideArt.has(patch.art) ? 130 : 36;
      Object.assign(patch, stickerSize(patch.art, Math.max(edge, minSize)));
      const cx = before.x + before.w / 2, cy = before.y + before.h / 2;
      if (session.paperId) {
        patch.x = Math.max(0, Math.round(cx - patch.w / 2));
        patch.y = Math.max(0, Math.round(cy - patch.h / 2));
      } else Object.assign(patch, at(patch, cx, cy));
    }
    session.busy = true;
    try { await session.apply(patch); }
    catch { announce(stickerWord('saveFailed')); }
    finally { session.busy = false; refresh(); }
  }
  function tile(grid, art, name) {
    const btn = document.createElement('button');
    btn.dataset.art = art;
    if (wideArt.has(art)) btn.classList.add('wide-art');
    btn.title = name;
    btn.setAttribute('aria-label', name);
    const image = new Image();
    image.alt = '';
    image.loading = 'lazy';
    const item = sheetSticker(art);
    if (item) {
      image.style.setProperty('--sheet-edge', outline({ weight: 3, rim: '#ffffff' }).trim());
      // 每张底纸使用同一套逻辑坐标。只有图片抬起，按钮原位不动，避免重叠处来回闪。
      const { x, y, w, h, size, z, angle } = item;
      const unit = value => (value / 5.12).toFixed(3) + 'cqw';
      const k = size / Math.max(w, h);
      btn.style.left = unit(x - w * k / 2);
      btn.style.top = unit(y - h * k / 2);
      btn.style.width = unit(w * k);
      btn.style.height = unit(h * k);
      btn.style.setProperty('--tilt', angle + 'deg');
      btn.style.setProperty('--layer', z);
      const lift = () => {
        const r = grid.getBoundingClientRect(), b = btn.getBoundingClientRect();
        const shift = (lo, hi, mid, span) => {
          const pad = Math.min((hi - lo) / 2, span * .61 + 5);
          return Math.min(hi - pad, Math.max(lo + pad, mid)) - mid + 'px';
        };
        image.style.setProperty('--dx', shift(r.left, r.right, b.left + b.width / 2, b.width));
        image.style.setProperty('--dy', shift(r.top, r.bottom, b.top + b.height / 2, b.height));
      };
      btn.addEventListener('pointerenter', lift);
      btn.addEventListener('focus', lift);
    }
    if (grid === mine) {
      observer.observe(btn);
    } else load(image, art);
    btn.append(image);
    grid.append(btn);
  }
  const observer = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      observer.unobserve(target);
      load(target.firstChild, target.dataset.art);
    }
  }, { root: mine });
  let libraryKey;
  function refreshLibrary() {
    const entries = state.stickerLibrary || [];
    const key = JSON.stringify(entries);
    if (libraryKey === key) return;
    libraryKey = key;
    observer.disconnect();
    mine.querySelectorAll('[data-art]').forEach(el => el.remove());
    for (const { art, name } of entries) tile(mine, art, name);
    clampPanel();
  }
  let extrasEnabled, sheetsEnabled;
  const artPage = art => sheetsEnabled ? sheetSticker(art)?.page || 'daily' : art.startsWith('arrow-') ? 'arrows' : 'builtin';
  const grids = new Map([...panel.querySelectorAll('[data-grid]')].map(grid => [grid.dataset.grid, grid]));
  function refreshChoices(enabled, sheets) {
    if (extrasEnabled === enabled && sheetsEnabled === sheets) return;
    extrasEnabled = enabled;
    sheetsEnabled = sheets;
    panel.classList.toggle('has-sheets', sheets);
    for (const btn of panel.querySelectorAll('[data-page]')) {
      const page = btn.dataset.page;
      btn.hidden = page !== 'mine' && sheets === (page === 'builtin' || page === 'arrows');
    }
    for (const grid of grids.values()) if (grid !== mine) grid.replaceChildren();
    const heights = new Map();
    for (const art of stickerChoices(enabled, sheets)) {
      const grid = grids.get(artPage(art));
      tile(grid, art, stickerWord(artKey(art)));
      const item = sheetSticker(art);
      if (item) heights.set(grid, Math.max(heights.get(grid) || 488, item.y + item.size * item.h / Math.max(item.w, item.h) / 2));
    }
    for (const [grid, height] of heights) grid.style.setProperty('--sheet-height', height / 5.12 + 'cqw');
    refreshLocale();
    refresh();
    if (active) tab(sheets ? 'daily' : 'builtin');
  }
  refreshChoices(state?.paperExtras !== false, hasSheets(state));
  colors.forEach((rim, i) => {
    const name = stickerWord('rim' + i);
    const btn = document.createElement('button');
    btn.title = name;
    btn.setAttribute('aria-label', name);
    btn.dataset.rim = rim;
    btn.style.backgroundColor = rim;
    find('.sticker-colors').append(btn);
  });
  function clampPanel() {
    if (!active || panel.hidden) return;
    const w = panel.offsetWidth || 0, h = panel.offsetHeight || 0;
    const left = parseFloat(panel.style.left), top = parseFloat(panel.style.top);
    if (w && Number.isFinite(left)) panel.style.left = bound(left, 6, Math.max(6, innerWidth - w - 6)) + 'px';
    if (h && Number.isFinite(top)) panel.style.top = bound(top, 6, Math.max(6, innerHeight - h - 6)) + 'px';
  }
  function refreshLocale() {
    panel.setAttribute('aria-label', stickerWord('changeTitle'));
    const tabMap = { builtin: 'tabBuiltin', arrows: 'tabArrows', daily: 'tabDaily', you: 'tabYou',
      dou: 'tabDou', ai: 'tabAI', mine: sheetsEnabled ? 'tabPersonal' : 'tabMine' };
    for (const el of panel.querySelectorAll('[data-page]')) el.textContent = stickerWord(tabMap[el.dataset.page]);
    more.title = stickerWord('more');
    more.setAttribute('aria-label', more.title);
    const addBtn = find('.sticker-add');
    addBtn.title = stickerWord('addTitle');
    addBtn.textContent = stickerWord('addButton');
    find('.sticker-outline-label').textContent = stickerWord('outline');
    const weightMap = { 0: 'weightNone', 3: 'weightThin', 6: 'weightThick' };
    for (const el of panel.querySelectorAll('[data-weight]')) el.textContent = stickerWord(weightMap[el.dataset.weight]);
    find('.sticker-colors-label').textContent = stickerWord('outlineColor');
    find('.sticker-tear span').textContent = stickerWord('remove');
    for (const { effect } of scraps.values()) {
      effect.pile.title = stickerWord('undoTear');
      effect.pile.setAttribute('aria-label', effect.pile.title);
    }
    for (const btn of panel.querySelectorAll(sheetsEnabled ? '[data-grid]:not([data-grid=mine]) [data-art]' :
      '[data-grid=builtin] [data-art], [data-grid=arrows] [data-art]')) {
      const name = stickerWord(artKey(btn.dataset.art));
      btn.title = name;
      btn.setAttribute('aria-label', name);
    }
    const colorBtns = panel.querySelectorAll('[data-rim]');
    colorBtns.forEach((btn, i) => {
      const name = stickerWord('rim' + i);
      btn.title = name;
      btn.setAttribute('aria-label', name);
    });
    for (const piece of pieces.values()) piece.el.setAttribute('aria-label', stickerWord('changeTitle'));
    for (const img of document.querySelectorAll('img[data-sticker-unavailable="1"]')) img.alt = stickerWord('unavailable');
    for (const image of document.querySelectorAll('image[data-sticker-unavailable="1"]')) image.setAttribute('aria-label', stickerWord('unavailable'));
    clampPanel();
  }
  refreshLocale();
  NotePair.onChange(refreshLocale);
  function open(el, get, apply, paperId, withMenu = false) {
    close();
    const model = get();
    if (!model || !editable()) return;
    active = { el, get, apply, paperId };
    el.classList.add('is-open');
    refreshLibrary();
    refresh();
    panel.hidden = false;
    tab(stickerArt.includes(model.art) ? artPage(model.art) : 'mine');
    const r = el.getBoundingClientRect(), w = panel.offsetWidth, h = panel.offsetHeight;
    const right = r.left < w + 24;
    panel.style.left = bound(right ? r.right + 18 : r.left - w - 18, 6, innerWidth - w - 6) + 'px';
    panel.style.top = bound((r.top + r.bottom - h) / 2, 6, innerHeight - h - 6) + 'px';
    if (withMenu) showMenu(true);
  }
  panel.addEventListener('pointerdown', e => e.stopPropagation());
  panel.addEventListener('click', e => {
    const btn = e.target.closest('button');
    if (!btn || !active) return;
    if (btn === more) { showMenu(menu.hidden); return; }
    showMenu(false);
    const { page, weight, rim, art } = btn.dataset;
    if (page) tab(page);
    else if (weight) void change({ weight: Number(weight) });
    else if (rim) void change({ rim, weight: active.get()?.weight || 3 });
    else if (art) void change({ art });
    else if (btn.matches('.sticker-add')) { choosingFile = true; picker.click(); }
    else if (btn.matches('.sticker-tear')) removeActive();
    else close();
  });
  document.addEventListener('pointerdown', e => { if (active && !panel.contains(e.target)) close(); }, true);
  document.addEventListener('keydown', e => {
    if (!active) return;
    if (e.key === 'Escape') {
      e.preventDefault(); e.stopImmediatePropagation();
      if (!menu.hidden) { showMenu(false); more.focus(); } else close();
    }
    else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); e.stopImmediatePropagation(); removeActive(); }
    else if (e.ctrlKey && ['y', 'z'].includes(e.key.toLowerCase())) close();
  }, true);
  viewport.addEventListener('scroll', close);
  window.addEventListener('resize', close);
  picker.addEventListener('cancel', () => { choosingFile = false; });
  picker.addEventListener('change', () => {
    choosingFile = false;
    const session = active, files = [...picker.files];
    picker.value = '';
    if (!session || !editable()) return;
    const data = scope();
    stageImages('sticker', async () => {
      for (const file of files) {
        if (active !== session || !editable()) break;
        if (!['image/png','image/jpeg','image/webp','image/gif'].includes(file.type) || file.size > 8 * 1024 * 1024) {
          announce(stickerWord('invalidImage')); continue;
        }
        const img = new Image();
        img.src = URL.createObjectURL(file);
        try { await img.decode(); }
        catch { announce(stickerWord('readFailed')); continue; }
        finally { URL.revokeObjectURL(img.src); }
        let bytes;
        try { bytes = await readFileBase64(file); }
        catch { announce(stickerWord('readFailed')); continue; }
        if (active !== session || !editable()) return;
        const result = await api.sticker({ ...data, action: 'upload', name: file.name, mime: file.type, data: bytes }).catch(() => null);
        if (active !== session) return;
        if (!result?.ok) { announce(stickerError(result?.error, 'uploadFailed')); continue; }
        if (!state.stickerLibrary?.some(s => s.art === result.art)) {
          const latest = await api.get();
          if (latest && active === session) render(latest);
        }
        if (active === session) { refreshLibrary(); await change({ art: result.art }); }
      }
    });
  });
  function at(s, x, y) {
    return { ...s, x: bound(x - s.w / 2, 0, boardWidth() - s.w), y: bound(y - s.h / 2, 8, 20000) };
  }
  function atClient(s, centerX, centerY) {
    const box = board.getBoundingClientRect();
    return at(s, centerX - box.left, centerY - box.top);
  }
  function resolveAt(x, y) {
    for (const el of document.elementsFromPoint(x, y)) {
      const node = el.closest('.note');
      if (!node) continue;
      const editor = sketchEditors.get(node.dataset.id);
      return editor?.canPutImages() ? { node, editor, point: editor.clientToWorld(x, y) } : null;
    }
    return null;
  }
  function start(e, source, piece, paper, resizing = false) {
    if (e.button !== 0 || drag || !editable() || piece?.busy) return;
    e.stopPropagation();
    e.preventDefault();
    drag = { source, piece, resizing, model: piece?.model, pointer: e.pointerId,
      x: e.clientX, y: e.clientY, origin: source.getBoundingClientRect() };
    source.setPointerCapture(e.pointerId);
    select(paper?.id || null);
  }
  function putBack(d) {
    if (d.returned) return;
    d.returned = true;
    d.ghost?.remove();
    if (d.piece) { d.source.classList.remove('on-the-move'); position(d.piece); }
  }
  function detach() {
    const d = drag;
    drag = null;
    if (!d) return;
    if (d.source.hasPointerCapture(d.pointer)) d.source.releasePointerCapture(d.pointer);
    d.highlight?.classList.remove('is-catching-image');
    return d;
  }
  function cancel() {
    const d = detach();
    if (d) putBack(d);
  }
  // 既有贴纸保持抓点和屏幕尺寸，含缩放的涂鸦板。新贴纸才从文具中心展开。
  function ghost(s, rect, offset) {
    const el = picture(s);
    el.className = 'sticker-ghost';
    const width = rect?.width || s.w, height = rect?.height || s.h;
    el.style.width = width + 'px';
    el.style.height = height + 'px';
    el.style.translate = `${-(offset?.x ?? width / 2)}px ${-(offset?.y ?? height / 2)}px`;
    el.style.filter = outline(s) + 'drop-shadow(0 5px 4px #51351c48)';
    document.body.append(el);
    return el;
  }
  function unfold(d, dx) {
    if (calm.matches) return;
    const side = dx < 0 ? -1 : 1;
    d.source.animate([
      { transform: 'none' }, { transform: `rotate(${side * 8}deg) scale(.89,1.08)`, offset: .24 },
      { transform: `rotate(${-side * 4}deg) scale(1.06,.95)`, offset: .55 }, { transform: 'none' },
    ], { duration: 300, easing: 'ease-out' });
    d.ghost.animate([
      { transform: `rotate(${side * 14}deg) scale(.36,.48)` },
      { transform: `rotate(${-side * 3}deg) scale(1.05)`, offset: .68 },
      { transform: 'none' },
    ], { duration: 215, easing: 'ease-out' });
  }
  window.addEventListener('pointermove', e => {
    const d = drag;
    if (!d || d.pointer !== e.pointerId) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 5) return;
    d.moved = true;
    if (d.resizing) {
      const size = bound(Math.max(d.model.w, d.model.h) + (dx + dy) / 2, 36, 300);
      d.size = stickerSize(d.model.art, size);
      d.source.style.width = d.size.w + 'px';
      d.source.style.height = d.size.h + 'px';
      return;
    }
    if (!d.ghost) {
      d.model ??= random();
      if (d.piece) {
        d.offset = { x: d.x - d.origin.left, y: d.y - d.origin.top };
        d.ghost = ghost(d.model, d.origin, d.offset);
        d.source.classList.add('on-the-move');
      } else {
        d.ghost = ghost(d.model);
        unfold(d, dx);
      }
    }
    d.ghost.style.left = e.clientX + 'px';
    d.ghost.style.top = e.clientY + 'px';
    const target = resolveAt(e.clientX, e.clientY)?.node;
    if (d.highlight !== target) {
      d.highlight?.classList.remove('is-catching-image');
      d.highlight = target;
      target?.classList.add('is-catching-image');
    }
  });
  window.addEventListener('pointercancel', e => { if (drag?.pointer === e.pointerId) cancel(); });
  window.addEventListener('lostpointercapture', e => { if (drag?.pointer === e.pointerId) cancel(); });
  window.addEventListener('blur', cancel);
  window.addEventListener('keydown', e => { if (e.key === 'Escape') cancel(); });
  window.addEventListener('pointerup', async e => {
    const d = drag;
    if (!d || e.pointerId !== d.pointer) return;
    detach();
    try { await release(d, e); }
    finally { putBack(d); }
  });
  async function release(d, e) {
    if (!editable()) return;
    if (!d.moved) {
      if (d.piece) openBoard(d.piece);
      else nudgeKit(d.source);
      return;
    }
    if (d.resizing) {
      const resized = { ...d.model, ...d.size };
      if (!floatId && clipBoard.active() && !await clipBoard.room(resized, resized.h, d.model.y, resized.id)) return;
      await place(resized);
      return;
    }
    const { clientX: x, clientY: y } = e;
    // 新贴纸拖回文具条或在纸面外松开时收回，不落到按钮下面。
    if (!d.piece) {
      const hit = document.elementFromPoint(x, y);
      if (!viewport.contains(hit) || (hit.closest('.is-sketch') && !hit.closest('.sketch-stage'))) return;
    }
    // 目标由指针判定。既有贴纸保留捏取点与中心的距离，松手不会忽然居中。
    const shiftX = d.offset ? d.origin.width / 2 - d.offset.x : 0;
    const shiftY = d.offset ? d.origin.height / 2 - d.offset.y : 0;
    const target = resolveAt(x, y);
    if (target) {
      if (d.piece) {
        const point = target.point;
        point.x += shiftX;
        point.y += shiftY;
        await target.editor.acceptSticker(d.model, point);
      } else target.editor.addSticker(d.model, target.point);
      return;
    }
    if (floatId) return;
    if (x < 0 || x >= innerWidth || y < 0 || y >= innerHeight) {
      if (d.piece) await place(d.model, false, 'offer');
      return;
    }
    if (y < viewport.getBoundingClientRect().top) return;
    const model = atClient(d.model, x + shiftX, y + shiftY);
    if (clipBoard.active() && !await clipBoard.room(model, model.h, clipBoard.at(y), model.id)) return;
    await place(d.piece ? model : { ...model, version: 0 }, false, 'place', () => putBack(d));
  }
  function createOnBoard(model) {
    const result = at(model, boardWidth() * .72, viewport.scrollTop + viewport.clientHeight * .38);
    void place({ ...result, version: 0 }).then(ok => {
      const piece = pieces.get(result.id);
      if (ok && piece) openBoard(piece);
    });
  }
  function place(sticker, remove = false, action = 'place', arrived) {
    const piece = pieces.get(sticker.id);
    if (!editable() || piece?.busy) return Promise.resolve(false);
    const run = epoch;
    if (piece) piece.busy = true;
    const finish = (arrived || !piece) ? expectDrop(sticker.id, arrived) : null;
    const request = api.sticker({ action, sticker, remove, ...scope() }).then(async result => {
      if (run !== epoch) return false;
      if (!result?.ok) { announce(stickerError(result?.error, action === 'offer' ? 'dropOnSketch' : piece ? 'saveFailed' : 'placeFailed')); return false; }
      if (action === 'place' && pieces.get(sticker.id)?.model?.version === piece?.model?.version &&
          (!piece || piece.model.version === sticker.version)) {
        const next = await api.get();
        if (run === epoch && next) render(next);
      }
      return true;
    }).catch(() => { announce(stickerWord(action === 'offer' ? 'moveFailed' : piece ? 'saveFailed' : 'placeFailed')); return false; }).finally(() => {
      finish?.();
      if (piece) piece.busy = false;
    });
    stageImages('sticker', () => request);
    return request;
  }
  function position(piece) {
    const { model: s, el } = piece;
    el.style.left = bound(s.x, 0, boardWidth() - s.w) + 'px';
    el.style.top = s.y + 'px';
    el.style.width = s.w + 'px';
    el.style.height = s.h + 'px';
  }
  function openBoard(piece, withMenu = false) {
    const { el, model } = piece;
    open(el, () => pieces.get(model.id)?.model, async patch => {
      if (patch) return place({ ...piece.model, ...patch });
      const original = piece.model, run = epoch;
      tear(original, el, board, async () => {
        if (await removed && run === epoch && editable() && !pieces.has(original.id)) {
          await place({ ...original, version: 0 });
        }
      });
      el.classList.add('is-torn');
      const removed = place(original, true);
      if (!await removed) { clearScrap(original.id); el.classList.remove('is-torn'); }
    }, null, withMenu);
  }
  function addPiece(model) {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'board-sticker';
    el.dataset.stickerId = model.id;
    el.setAttribute('aria-label', stickerWord('changeTitle'));
    const piece = { model, el };
    el.addEventListener('pointerdown', e => start(e, el, piece, null, e.target.matches('.sticker-size')));
    el.addEventListener('click', e => { if (!e.detail && editable()) openBoard(piece); });
    el.addEventListener('contextmenu', e => {
      e.preventDefault();
      if (editable() && !piece.busy) openBoard(piece, true);
    });
    board.append(el);
    bringPaperForward(el);
    pieces.set(model.id, piece);
    return piece;
  }
  function sync(next) {
    if ((next.paperExtras === false && newStickerArt(drag?.model?.art)) ||
        (!hasSheets(next) && sheetSticker(drag?.model?.art))) cancel();
    refreshChoices(next.paperExtras !== false, hasSheets(next));
    const reset = account !== next.accountName || day !== next.viewDate;
    if (reset || !next.accountEditable) {
      epoch++;
      account = next.accountName;
      day = next.viewDate;
      close();
      cancel();
      for (const ticket of landings.values()) ticket.arrived?.();
      landings.clear();
      for (const id of scraps.keys()) clearScrap(id);
      for (const promise of originals.values()) promise.then(url => { if (url) URL.revokeObjectURL(url); });
      originals.clear();
      libraryKey = null;
      observer.disconnect();
      mine.querySelectorAll('[data-art]').forEach(el => el.remove());
      for (const piece of pieces.values()) piece.el.remove();
      pieces.clear();
    }
    // CLI 删除图库素材后，同一账号当天也要释放已读的原图，包括尚未返回的读图请求。
    if (originals.size && Array.isArray(next.stickerLibrary)) {
      const available = new Set(next.stickerLibrary.map(entry => entry.art));
      for (const [art, promise] of originals) if (!available.has(art)) {
        originals.delete(art);
        promise.then(url => { if (url) URL.revokeObjectURL(url); });
      }
    }
    kit.hidden = !!floatId || !next.editable || isHistory();
    const live = new Set();
    if (!floatId && next.accountEditable) for (const s of next.stickers || []) {
      live.add(s.id);
      const existing = pieces.get(s.id);
      const landed = !existing || existing.model.version !== s.version ? landings.get(s.id) : null;
      const swapped = existing && existing.model.art !== s.art && existing.busy;
      const piece = existing || addPiece(s);
      const { el } = piece;
      piece.model = s;
      if (drag?.piece !== piece) position(piece);
      el.disabled = !next.editable || isHistory();
      const look = JSON.stringify([s.art, s.weight, s.rim]);
      if (piece.look !== look) {
        piece.look = look;
        const handle = document.createElement('i');
        handle.className = 'sticker-size';
        el.replaceChildren(picture(s), handle);
      }
      if (landed) {
        landed.finish();
        landed.arrived?.();
        settle(el, 'drop');
      } else if (swapped) settle(el, 'swap');
    }
    for (const [id, piece] of pieces) {
      if (live.has(id)) continue;
      if (piece === drag?.piece) cancel();
      piece.el.remove();
      pieces.delete(id);
    }
    if (active?.paperId && !next.items.some(it => it.id === active.paperId && (floatId || !next.detached.includes(it.id)))) close();
    if (active) { refreshLibrary(); refresh(); }
  }
  // 指针手势在松手时处理。保留键盘和辅助技术触发的无点击次数激活。
  kit.addEventListener('pointerdown', e => start(e, kit));
  kit.addEventListener('click', e => { if (!e.detail && editable()) createOnBoard(random()); });
  api.onSketchSticker?.(({ id, token, sticker, x, y, owner, workDate }) => {
    if (floatId === id && owner === state?.accountName && workDate === state.today) {
      sketchEditors.get(id)?.acceptSticker(sticker, { x, y }, token);
    }
  });
  function bind(btn, editor) {
    btn.innerHTML = stickerIcon;
    btn.addEventListener('pointerdown', e => start(e, btn, null, editor));
    btn.addEventListener('click', e => { if (!e.detail && editable()) editor.addSticker(random()); });
  }
  return { open, close, sync, draw, ghost, bind, settle, expectDrop, atClient, tear, clearScrap, stickerError,
    boardElement: id => pieces.get(id)?.el, choosingFile: () => choosingFile };
})();
