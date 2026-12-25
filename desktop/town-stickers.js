// 贴纸与相纸分开。画板和草图纸共用图案、沿透明轮廓的描边和选择面板。
const townStickers = (() => {
  const stickerWord = (key, params) => NotePair.t('stickers.' + key, params);
  const artKey = art => 'art_' + art.replace(/-/g, '_');
  const { stickerArt, newStickerArt, stickerChoices, stickerSize } = DoodleTemplates;
  const librarySet = new Set(stickerArt.filter(art => !newStickerArt(art)));
  const wideArt = new Set(['notepair', 'post', 'ink', 'flight', 'arrow-lift', 'arrow-arrival']);
  const randomArt = ['bird-1', 'cloud', 'sun-1', 'smile-2', 'bird-2', 'tulip', 'daisy'];
  const allRandomArt = [...randomArt, 'you-flight', 'you-write', 'spark', 'star', 'origami'];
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
  const icon = `<svg class="tool-icon" viewBox="0 0 42 42" fill="none" aria-hidden="true">
    <path d="M9 8 Q21 1 32 9 Q40 15 37 26 L25 37 Q9 39 5 26 Q1 15 9 8Z" stroke="#75593e" fill="#fffdf6" stroke-width="1.5"/>
    <image x="9" y="8" width="24" height="24" href="../assets/looseleaf/doodle/smile-1.png"/>
    <path d="M37 25Q23 23 25 37Z" fill="#efe3cb" stroke="#75593e" stroke-width="1.4" stroke-linejoin="round"/>
  </svg>`;
  const kit = document.getElementById('kitSticker');
  kit.innerHTML = icon;
  const originals = new Map(), pieces = new Map();
  const scope = () => ({ owner: state.accountName, workDate: state.viewDate });
  const editable = () => state?.editable && !isHistory() && !document.querySelector('dialog[open]') &&
    !document.body.classList.contains('is-folded');
  const bound = (v, min, max) => Math.max(min, Math.min(max, Math.round(v)));
  let account, day, active, drag, epoch = 0;
  function random() {
    const library = state.paperExtras === false ? randomArt : allRandomArt;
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

  const panel = document.createElement('aside');
  panel.hidden = true;
  panel.id = 'stickerPicker';
  panel.innerHTML = `<div class="sticker-tabs">
    <button data-page="builtin"></button><button data-page="arrows"></button><button data-page="mine"></button>
    <button class="sticker-close"><img src="../assets/looseleaf/hand-close.svg" alt=""></button></div>
    <div class="sticker-grid" data-grid="builtin"></div>
    <div class="sticker-grid" data-grid="arrows" hidden></div>
    <div class="sticker-grid" data-grid="mine" hidden><button class="sticker-add"></button></div>
    <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden multiple>
    <hr><div class="sticker-setting"><span class="sticker-outline-label"></span>
    <button data-weight="0"></button><button data-weight="3"></button><button data-weight="6"></button></div>
    <div class="sticker-setting sticker-colors"><span class="sticker-colors-label"></span></div>
    <button class="sticker-tear"></button>`;
  document.body.append(panel);
  for (const grid of panel.querySelectorAll('.sticker-grid')) {
    window.PaperScroll?.mount(grid, { compact: true, fade: 7, minThumb: 18, observe: 'children' });
  }
  const updateStickerScroll = () => {
    for (const el of panel.querySelectorAll('.sticker-grid')) window.PaperScroll?.update(el);
  };
  const find = selector => panel.querySelector(selector);
  let choosingFile = false;
  const picker = find('input'), mine = find('[data-grid=mine]');
  function close() {
    active?.el?.classList.remove('is-open');
    active = null;
    panel.hidden = true;
    updateStickerScroll();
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
    updateStickerScroll();
  }
  async function change(patch) {
    const session = active;
    if (!session || !editable() || session.busy) return;
    const before = session.get();
    if (!before || (patch?.art && state.paperExtras === false && newStickerArt(patch.art))) return;
    if (patch?.art && patch.art !== before.art && (newStickerArt(before.art) || newStickerArt(patch.art))) {
      // 宽字标换成小星星时以面积估算边长，围绕原中心换图。
      const edge = wideArt.has(before.art) && !wideArt.has(patch.art)
        ? Math.sqrt(before.w * before.h) : Math.max(before.w, before.h);
      const minSize = patch.art === 'notepair' ? 184 : wideArt.has(patch.art) ? 130 : 36;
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
    updateStickerScroll();
  }
  const artPage = art => art.startsWith('arrow-') ? 'arrows' : 'builtin';
  let extrasEnabled;
  function refreshChoices(enabled) {
    if (extrasEnabled === enabled) return;
    extrasEnabled = enabled;
    for (const grid of [find('[data-grid=builtin]'), find('[data-grid=arrows]')]) grid.replaceChildren();
    for (const art of stickerChoices(enabled)) tile(find('[data-grid=' + artPage(art) + ']'), art, stickerWord(artKey(art)));
    refresh();
    updateStickerScroll();
  }
  refreshChoices(state?.paperExtras !== false);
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
    const tabMap = { builtin: 'tabBuiltin', arrows: 'tabArrows', mine: 'tabMine' };
    for (const el of panel.querySelectorAll('[data-page]')) el.textContent = stickerWord(tabMap[el.dataset.page]);
    find('.sticker-close').setAttribute('aria-label', stickerWord('close'));
    const addBtn = find('.sticker-add');
    addBtn.title = stickerWord('addTitle');
    addBtn.textContent = stickerWord('addButton');
    find('.sticker-outline-label').textContent = stickerWord('outline');
    const weightMap = { 0: 'weightNone', 3: 'weightThin', 6: 'weightThick' };
    for (const el of panel.querySelectorAll('[data-weight]')) el.textContent = stickerWord(weightMap[el.dataset.weight]);
    find('.sticker-colors-label').textContent = stickerWord('outlineColor');
    find('.sticker-tear').textContent = stickerWord('remove');
    for (const btn of panel.querySelectorAll('[data-grid=builtin] [data-art], [data-grid=arrows] [data-art]')) {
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
    updateStickerScroll();
  }
  refreshLocale();
  NotePair.onChange(refreshLocale);
  function open(el, get, apply, paperId) {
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
  }
  panel.addEventListener('pointerdown', e => e.stopPropagation());
  panel.addEventListener('click', e => {
    const btn = e.target.closest('button');
    if (!btn || !active) return;
    const { page, weight, rim, art } = btn.dataset;
    if (page) tab(page);
    else if (weight) void change({ weight: Number(weight) });
    else if (rim) void change({ rim, weight: active.get()?.weight || 3 });
    else if (art) void change({ art });
    else if (btn.matches('.sticker-add')) { choosingFile = true; picker.click(); }
    else if (btn.matches('.sticker-tear')) { void change(null); close(); }
    else close();
  });
  document.addEventListener('pointerdown', e => { if (active && !panel.contains(e.target)) close(); }, true);
  document.addEventListener('keydown', e => {
    if (!active) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); close(); }
    else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); e.stopImmediatePropagation(); void change(null); close(); }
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
  function cancel() {
    const d = drag;
    drag = null;
    if (!d) return;
    if (d.source.hasPointerCapture(d.pointer)) d.source.releasePointerCapture(d.pointer);
    d.ghost?.remove();
    d.highlight?.classList.remove('is-catching-image');
    if (d.piece) { d.source.classList.remove('on-the-move'); position(d.piece); }
  }
  function ghost(s) {
    const el = picture(s);
    el.className = 'sticker-ghost';
    const scale = Math.min(1, 144 / Math.max(s.w, s.h));
    el.style.width = s.w * scale + 'px';
    el.style.height = s.h * scale + 'px';
    document.body.append(el);
    return el;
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
      d.ghost = ghost(d.model);
      if (d.piece) d.source.classList.add('on-the-move');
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
  window.addEventListener('pointerup', e => {
    const d = drag;
    if (!d || e.pointerId !== d.pointer) return;
    cancel();
    if (!editable()) return;
    if (!d.moved) {
      if (d.piece) openBoard(d.piece);
      else nudgeKit(d.source);
      return;
    }
    if (d.resizing) {
      void place({ ...d.model, ...d.size });
      return;
    }
    const { clientX: x, clientY: y } = e;
    // 新贴纸拖回文具条或在纸面外松开时收回，不落到按钮下面。
    if (!d.piece) {
      const hit = document.elementFromPoint(x, y);
      if (!viewport.contains(hit) || (hit.closest('.is-sketch') && !hit.closest('.sketch-stage'))) return;
    }
    const target = resolveAt(x, y);
    if (target) {
      if (d.piece) target.editor.acceptSticker(d.model, target.point);
      else target.editor.addSticker(d.model, target.point);
      return;
    }
    if (floatId) return;
    if (x < 0 || x >= innerWidth || y < 0 || y >= innerHeight) {
      if (d.piece) void place(d.model, false, 'offer');
      return;
    }
    const box = board.getBoundingClientRect();
    if (y < viewport.getBoundingClientRect().top) return;
    // 仅在手指松开后移动，拖离画板或取消手势时原贴纸仍在。
    if (d.piece) {
      const dx = x - d.x + d.origin.left - box.left, dy = y - d.y + d.origin.top - box.top;
      void place(at(d.model, dx + d.model.w / 2, dy + d.model.h / 2));
    } else void place({ ...at(d.model, x - box.left, y - box.top), version: 0 });
  });
  function createOnBoard(model) {
    const result = at(model, boardWidth() * .72, viewport.scrollTop + viewport.clientHeight * .38);
    void place({ ...result, version: 0 }).then(ok => {
      const piece = pieces.get(result.id);
      if (ok && piece) openBoard(piece);
    });
  }
  function place(sticker, remove = false, action = 'place') {
    const piece = pieces.get(sticker.id);
    if (!editable() || piece?.busy) return Promise.resolve(false);
    const run = epoch;
    if (piece) piece.busy = true;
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
  function openBoard(piece) {
    const { el, model } = piece;
    open(el, () => pieces.get(model.id)?.model, patch => place({ ...piece.model, ...patch }, !patch));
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
    board.append(el);
    bringPaperForward(el);
    pieces.set(model.id, piece);
    return piece;
  }
  function sync(next) {
    if (next.paperExtras === false && newStickerArt(drag?.model?.art)) cancel();
    refreshChoices(next.paperExtras !== false);
    const reset = account !== next.accountName || day !== next.viewDate;
    if (reset || !next.accountEditable) {
      epoch++;
      account = next.accountName;
      day = next.viewDate;
      close();
      cancel();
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
      const piece = pieces.get(s.id) || addPiece(s);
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
    btn.innerHTML = icon;
    btn.addEventListener('pointerdown', e => start(e, btn, null, editor));
    btn.addEventListener('click', e => { if (!e.detail && editable()) editor.addSticker(random()); });
  }
  return { open, close, sync, draw, ghost, bind, stickerError, choosingFile: () => choosingFile };
})();
