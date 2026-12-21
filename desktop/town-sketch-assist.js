// 小熊模板册。只在本机按主机和账号收藏，普通照片仍归原板。
const sketchAssist = (() => {
  const dialog = document.getElementById('sketchAssist');
  const find = (selector) => dialog.querySelector(selector);
  const tabs = dialog.querySelectorAll('[data-page]');
  const graph = find('#assistGraph'),
    deck = find('#templateDeck'),
    counts = find('#templateCounts'),
    mineCount = find('.template-mine-count');
  const footer = find('footer'),
    status = find('#assistStatus'),
    go = find('.template-go'),
    drop = find('.template-remove');
  const close = find('form button'),
    arrows = dialog.querySelectorAll('[data-step]');
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const doodleWord = (key, params) => NotePair.t('doodle.' + key, params);
  let active,
    statusState = null,
    serial = 0;

  function setStatus(key, params) {
    statusState = { key, params };
    status.textContent = doodleWord(key, params);
  }

  function clearStatus() {
    statusState = null;
    status.textContent = '';
  }

  function element(parent, tag, text = '', className = '') {
    const node = document.createElement(tag);
    node.textContent = text;
    node.className = className;
    parent.append(node);
    return node;
  }

  function button(parent, label, click, className) {
    const node = element(parent, 'button', label, className);
    node.type = 'button';
    node.onclick = click;
    return node;
  }

  function source(id) {
    const editor = sketchEditors.get(id);
    const item = state?.items?.find((row) => row.id === id);
    if (dialog.open || !editor || !item || !state.accountEditable) return null;
    if (!editor.flush()) {
      announce(doodleWord('finishStroke'));
      return null;
    }
    const body = editor.assistBody();
    return {
      editor,
      item: { ...item, body },
      scope: state.templateScope,
      owner: state.accountName,
      today: state.today,
      day: state.viewDate,
    };
  }

  function sameAccount(job) {
    return state?.accountEditable && state.accountName === job.owner && state.templateScope === job.scope;
  }

  function current(job) {
    return (
      sameAccount(job) &&
      state.today === job.today &&
      state.viewDate === job.day &&
      sketchEditors.get(job.item.id) === job.editor &&
      job.editor.assistBody() === job.item.body
    );
  }

  function key(job) {
    return job.scope && sameAccount(job) ? 'doubear.doodle-templates.v1.' + job.scope : null;
  }

  function readBook(job) {
    const partition = key(job);
    if (!partition) return null;
    try {
      const rows = JSON.parse(localStorage.getItem(partition) ?? '[]');
      if (
        Array.isArray(rows) &&
        rows.every(
          (row) =>
            row?.kind === 'favorite' &&
            typeof row.title === 'string' &&
            typeof row.body === 'string' &&
            Number.isFinite(row.width) &&
            Number.isFinite(row.height),
        )
      )
        return rows;
    } catch {
      /* 存储不可用时，日常和分区仍可照常使用。 */
    }
    return null;
  }

  function writeBook(job, rows) {
    const partition = key(job);
    if (!partition) return false;
    try {
      localStorage.setItem(partition, JSON.stringify(rows));
      return true;
    } catch {
      return false;
    }
  }

  function syncMineCount(job, rows = undefined) {
    if (!mineCount) return;
    const list = Array.isArray(rows) ? rows : readBook(job);
    if (!list) { mineCount.hidden = true; return; }
    mineCount.textContent = String(list.length);
    mineCount.hidden = false;
  }

  function celebrateFavorite(id, spec) {
    const node = nodes.get(id);
    const targetBtn = node?.querySelector('.sketch-dock .sketch-templates');
    const nodeRect = node?.getBoundingClientRect?.();
    const targetRect = targetBtn?.getBoundingClientRect?.();
    const hasTarget = !!targetRect && targetRect.width > 0 && targetRect.height > 0;

    const showPlusOne = () => {
      const anchor = hasTarget ? targetBtn.getBoundingClientRect() : node?.getBoundingClientRect?.();
      if (!anchor || !anchor.width) return;
      const badge = document.createElement('span');
      badge.className = 'template-plus-one';
      badge.setAttribute('aria-hidden', 'true');
      badge.textContent = '+1';
      const left = hasTarget ? anchor.left + anchor.width / 2 : anchor.right - 34;
      const top = hasTarget ? anchor.top - 6 : anchor.top + 18;
      badge.style.left = `${Math.round(left)}px`;
      badge.style.top = `${Math.round(Math.max(12, top))}px`;
      document.body.append(badge);
      if (calm.matches) {
        setTimeout(() => badge.remove(), 850);
        return;
      }
      const anim = badge.animate([
        { opacity: 0, transform: 'translate(-50%, 6px) scale(.62) rotate(-8deg)' },
        { opacity: 1, transform: 'translate(-50%, -10px) scale(1.12) rotate(3deg)', offset: 0.28 },
        { opacity: 1, transform: 'translate(-50%, -16px) scale(1) rotate(0deg)', offset: 0.65 },
        { opacity: 0, transform: 'translate(-50%, -26px) scale(.94) rotate(0deg)' },
      ], { duration: 920, easing: 'cubic-bezier(.26, 1.28, .48, 1)', fill: 'forwards' });
      const clean = () => badge.remove();
      anim.finished.then(clean, clean);
      setTimeout(clean, 1100);
    };

    const catchTemplate = () => {
      if (hasTarget && !calm.matches && targetBtn.isConnected) {
        targetBtn.animate([
          { transform: 'scale(1)' },
          { transform: 'scale(1.18, .88) rotate(-3deg)', offset: 0.34 },
          { transform: 'scale(.95, 1.06) rotate(1.5deg)', offset: 0.72 },
          { transform: 'scale(1)' },
        ], { duration: 380, easing: 'cubic-bezier(.3, 1.4, .5, 1)' });
      }
      showPlusOne();
    };

    if (calm.matches || !nodeRect || !nodeRect.width || !nodeRect.height) {
      catchTemplate();
      return;
    }

    const ratio = spec.width && spec.height ? spec.height / spec.width : 0.72;
    const w = 148;
    const h = Math.max(96, Math.min(168, Math.round(w * ratio)));
    const startX = nodeRect.left + (nodeRect.width - w) / 2;
    const startY = nodeRect.top + Math.max(18, (nodeRect.height - h) * 0.42);

    const flyer = document.createElement('div');
    flyer.className = 'template-fly-card';
    flyer.setAttribute('aria-hidden', 'true');
    Object.assign(flyer.style, {
      left: `${Math.round(startX)}px`,
      top: `${Math.round(startY)}px`,
      width: `${w}px`,
    });
    const frame = element(flyer, 'div', '', 'template-fly-frame');
    frame.style.height = `${h}px`;
    try {
      const thumbSvg = mountSketchEditor(
        document.createElement('div'),
        { ...spec, id: 'fav-fly-' + ++serial, body: DoodleTemplates.create(spec, spec.width) },
        true,
      );
      if (thumbSvg) frame.append(thumbSvg);
    } catch {
      /* 极个别异常快照仍保留白相纸卡片完成飞行反馈 */
    }
    element(flyer, 'div', !spec.title || spec.title === '涂鸦板' ? doodleWord('untitled') : spec.title, 'template-fly-caption');
    document.body.append(flyer);

    const cardH = h + 24;
    const dx = hasTarget
      ? targetRect.left + targetRect.width / 2 - (startX + w / 2)
      : Math.min(84, nodeRect.width * 0.16);
    const dy = hasTarget
      ? targetRect.top + targetRect.height / 2 - (startY + cardH / 2)
      : -56;
    const arcX = dx * 0.44;
    const arcY = hasTarget ? Math.min(-26, dy * 0.32 - 36) : dy * 0.6;

    const flight = flyer.animate([
      { opacity: 0, transform: 'translate(0, 8px) rotate(-1deg) scale(.84)' },
      { opacity: 1, transform: 'translate(0, -4px) rotate(-4deg) scale(1.03)', offset: 0.18 },
      { opacity: 0.96, transform: `translate(${Math.round(arcX)}px, ${Math.round(arcY)}px) rotate(-10deg) scale(.56)`, offset: 0.62 },
      { opacity: 0.12, transform: `translate(${Math.round(dx)}px, ${Math.round(dy)}px) rotate(-16deg) scale(.14)` },
    ], { duration: 560, easing: 'cubic-bezier(.28, .82, .42, 1)', fill: 'forwards' });
    let finished = false;
    const land = () => {
      if (finished) return;
      finished = true;
      flyer.remove();
      catchTemplate();
    };
    flight.finished.then(land, land);
    setTimeout(land, 720);
  }

  function favorite(id) {
    const job = source(id);
    if (!job) return;
    const { body, width, height } = job.item;
    const sheet = parseSketchBody(body);
    const hasPhotos = sheet.shapes.some((s) => s?.kind === 'image');
    const spec = DoodleTemplates.favorite(body, width, height);
    if (!spec) {
      if (hasPhotos && !sheet.strokes.length && sheet.shapes.every((s) => s?.kind === 'image')) {
        announce(doodleWord('favoritePhotoOnly'));
      } else if (!sheet.shapes.length && !sheet.edges.length && !sheet.strokes.length) {
        announce(doodleWord('favoriteEmpty'));
      } else announce(doodleWord('favoriteFailed'));
      return;
    }
    const rows = readBook(job);
    if (!rows) {
      announce(doodleWord('unreadable'));
      return;
    }
    const exists = rows.some((row) => row.body === spec.body && row.width === spec.width && row.height === spec.height);
    if (!exists && !writeBook(job, [spec, ...rows])) {
      announce(doodleWord('unwritable'));
      return;
    }
    if (exists) {
      announce(doodleWord('favoriteExists'));
      return;
    }
    const nextRows = [spec, ...rows];
    if (active && sameAccount(active)) syncMineCount(active, nextRows);
    celebrateFavorite(id, spec);
    if (hasPhotos) announce(doodleWord('favoriteNoPhotos'));
  }

  function remove(spec) {
    // 浮窗和大画板可能同时开着，各次移除先重读，不能按旧序号删除。
    const rows = readBook(active);
    if (!rows) {
      setStatus('unreadable');
      return;
    }
    const kept = rows.filter((row) => row.body !== spec.body || row.width !== spec.width || row.height !== spec.height);
    if (kept.length < rows.length && !writeBook(active, kept)) {
      setStatus('unwritable');
      return;
    }
    page('mine');
  }

  // 保留不同布局各自的分类标题，普通事项跨布局共用。
  function specFor(row) {
    if (row.kind === 'favorite') return row;
    const edits = {};
    for (const [id, value] of Object.entries(row.edits)) {
      if (value instanceof Map) {
        if (value.has(row.n)) edits[id] = value.get(row.n);
      } else edits[id] = value;
    }
    return { kind: 'card', template: row.kind, n: row.n, edits, locale: NotePair.locale };
  }
  function draw(slot, row, animate = false) {
    try {
      const spec = specFor(row);
      const snapshot = row.kind === 'favorite';
      const paper = snapshot
        ? { ...row, body: DoodleTemplates.create(spec, row.width) }
        : DoodleCards.makeCard({ ...spec, kind: row.kind, day: active.today });
      // 旧收藏可能包含超过外窗高度的长板。
      if (snapshot) paper.height = Math.max(paper.height, DoodleTemplates.height(paper.body) - 88);
      slot.previewId ??= 'template-' + ++serial;
      const svg = mountSketchEditor(document.createElement('div'), { ...paper, id: slot.previewId }, true);
      const existing = slot.querySelector('.template-paper');
      if (existing && animate && !calm.matches) {
        updateLayout(existing, svg);
        slot.preview = paper;
        return;
      }
      slot.replaceChildren();
      const page = element(slot, 'div', '', 'note is-sketch template-paper');
      page.style.aspectRatio = paper.width + '/' + paper.height;
      page.style.width = Math.min(100, (100 * 716 * paper.width) / (672 * paper.height)) + '%';
      page.append(svg);
      slot.preview = paper;
    } catch {
      slot.preview = null;
      slot.replaceChildren();
      element(slot, 'p', doodleWord('cardError'), 'template-error');
    }
  }
  // 仅让发生变化的图形叠化，标题、相同笔迹和没有移动的贴纸留在纸上；按编号建桶 O(N) 匹配，兼容缺失与重复编号。
  function layoutKey(el) {
    const s = el.getAttribute?.('data-shape-id');
    if (s) return 'shape:' + s;
    const e = el.getAttribute?.('data-edge-id');
    if (e) return 'edge:' + e;
    const st = el.getAttribute?.('data-stroke-id');
    if (st) return 'stroke:' + st;
    if (el.firstElementChild?.localName === 'image') {
      return 'img:' + (el.firstElementChild.getAttribute?.('href') || '');
    }
    return '';
  }
  function updateLayout(page, next) {
    const svg = page.querySelector('svg');
    for (const old of svg.querySelectorAll('[data-fading]')) old.remove();
    for (const layer of svg.querySelector('.sketch-viewport').children) {
      const incoming = next.querySelector('.' + layer.classList[0]);
      if (!incoming) continue;
      const buckets = new Map();
      const remaining = new Set();
      for (const item of [...layer.children]) {
        remaining.add(item);
        const k = layoutKey(item);
        let list = buckets.get(k);
        if (!list) { list = []; buckets.set(k, list); }
        list.push(item);
      }
      const takeMatch = (el, k) => {
        const list = buckets.get(k);
        if (!list?.length) return null;
        const isImg = el.firstElementChild?.localName === 'image';
        const idx = list.findIndex(item => item.isEqualNode(el) ||
          (isImg && el.firstElementChild.isEqualNode(item.firstElementChild)));
        if (idx === -1) return null;
        const [picked] = list.splice(idx, 1);
        remaining.delete(picked);
        return picked;
      };
      for (const el of [...incoming.children]) {
        const k = layoutKey(el);
        const prev = takeMatch(el, k) || (k ? takeMatch(el, '') : null);
        if (prev) {
          layer.append(prev);
          continue;
        }
        layer.append(el);
        el.animate([{opacity:0}, {opacity:1}], {duration:210, easing:'ease-out'});
      }
      for (const el of remaining) {
        el.dataset.fading = '';
        el.setAttribute('aria-hidden', 'true');
        el.removeAttribute('data-shape-id');
        el.removeAttribute('data-edge-id');
        el.animate([{opacity:1}, {opacity:0}], {duration:160, easing:'ease-in'}).onfinish = () => el.remove();
      }
    }
  }

  function turn(next) {
    const job = active;
    if (!job || job.busy || !job.rows.length) return;
    finishEdit();
    clearStatus();
    cancelAnimationFrame(job.frame);
    const size = job.rows.length;
    const target = size < 6 ? Math.max(0, Math.min(size - 1, next)) : next;
    const from = job.offset + target - job.i;
    if (job.i !== next) job.confirm = null;
    job.i = (target + size) % size;
    controls(job);
    if (calm.matches || Math.abs(from) < .002) return arrange();
    const start = performance.now();
    function frame(now) {
      if (active !== job) return;
      const t = Math.min(1, Math.max(0, now - start) / 330);
      arrange(from * (1 - t) ** 3);
      if (t < 1) job.frame = requestAnimationFrame(frame);
    }
    frame(start);
  }

  // 用同一条连续位置曲线处理跟手和松手。两侧各留一张缓冲，用淡出替代直接卸载。
  function arrange(delta = 0) {
    const job = active;
    if (!job?.rows.length) return;
    job.offset = delta;
    const size = job.rows.length;
    const w = Math.min(574, graph.clientWidth * .72, (graph.clientHeight - 18) * 672 / 716);
    const gap = Math.min(w * .73, graph.clientWidth * .31);
    graph.style.setProperty('--card-w', w + 'px');
    graph.style.setProperty('--card-h', w * 716 / 672 + 'px');
    job.slots.forEach((slot, i) => {
      let v = i - job.i + delta;
      if (size >= 6) v -= Math.round(v / size) * size;
      const d = Math.abs(v);
      slot.hidden = d > 3;
      if (slot.hidden) {
        if (d > 4 && job.tab === 'mine' && slot.preview) {
          slot.replaceChildren();
          slot.preview = null;
        }
        return;
      }
      if (!slot.hasChildNodes() && (Math.abs(delta) <= 0.001 || d <= 1.5)) draw(slot, job.rows[i]);
      const s = Math.sign(v), r = Math.min(1, d), far = Math.max(0, d - 1);
      const x = s * (gap * r + far * w * .4);
      const a = s * (48 * r + far * 9);
      const z = -w * (r * .48 + far * .4);
      const scale = 1 - r * .09 - far * .08;
      slot.style.transform = `translate3d(${x}px,${r * 8}px,${z}px) rotateY(${-a}deg) rotateZ(${s * r * 1.6}deg) scale(${scale})`;
      slot.style.zIndex = String(100 - Math.round(d * 25));
      slot.style.opacity = String(Math.min(1, 3 - d));
      slot.style.pointerEvents = d >= 2.85 ? 'none' : '';
      slot.style.setProperty('--ink-opacity', String(1 - r * .24 - far * .33));
    });
    go.disabled = !job.slots[job.i].preview;
  }

  function controls(job) {
    job.slots.forEach((slot, i) => {
      slot.dataset.side = i - job.i;
      slot.setAttribute('aria-hidden', String(i !== job.i));
    });
    for (const arrow of arrows) {
      const next = job.i + Number(arrow.dataset.step);
      arrow.disabled = job.rows.length < 6 && (next < 0 || next >= job.rows.length);
    }
    go.textContent = doodleWord(job.blank ? 'applyBlank' : 'applyNew');
    drop.textContent = doodleWord(job.confirm === job.rows[job.i] ? 'confirmRemove' : 'remove');
    const row = job.rows[job.i];
    if (!row) {
      counts.hidden = true;
      return;
    }
    if (!row.layouts && counts.contains(document.activeElement)) go.focus({ preventScroll: true });
    counts.hidden = !row.layouts;
    if (row.layouts) for (const btn of counts.querySelectorAll('button')) {
      const n = Number(btn.dataset.n);
      btn.hidden = !row.layouts.includes(n);
      btn.setAttribute('aria-pressed', String(n === row.n));
      const [name, path] = layoutIcon(row.kind, n);
      btn.title = name;
      btn.setAttribute('aria-label', name);
      if (btn.firstChild?.firstChild?.getAttribute('d') !== path)
        btn.innerHTML = `<svg viewBox="0 0 32 26" aria-hidden="true"><path d="${path}" /></svg>`;
    }
  }

  function layoutIcon(kind, n) {
    if (kind === 'map') {
      const arms = ['M16 13 6 5', 'M16 13 26 5', 'M16 13 16 22', 'M16 13 6 21  M16 13 26 21'];
      const label = n === 1 ? doodleWord('layoutBranchOne') : doodleWord('layoutBranches', { n });
      return [label, 'M14 13a2 2 0 1 0 4 0a2 2 0 1 0-4 0 ' +
        (n === 4 ? [arms[0], arms[1], arms[3]] : arms.slice(0, n)).join(' ')];
    }
    const outline = 'M3 4Q16 3 29 4L28.5 22Q14 23 3 22Z ';
    if (kind === 'list' || kind === 'flow') {
      const label = n === 1 ? doodleWord('layoutColOne') : doodleWord('layoutCols', { n });
      return [label, outline + ['', 'M16 4V22', 'M16 4V22M22 4V22', 'M10 4V22M16 4V22M22 4V22'][n - 1]];
    }
    const third = kind === 'ledger' ? 'M16 4V22M16 13H29' : 'M16 4V13M3 13H29';
    return [doodleWord('layoutGrid' + n),
      outline + ['', 'M16 4V22', third, 'M16 4V22M3 13H29'][n - 1]];
  }
  function page(name) {
    finishEdit();
    const job = active,
      mine = name === 'mine';
    job.tab = name;
    cancelAnimationFrame(job.frame);
    job.i = job.offset = 0;
    job.drag = null;
    job.confirm = null;
    for (const tab of tabs) tab.setAttribute('aria-pressed', String(tab.dataset.page === name));
    clearStatus();
    deck.replaceChildren();
    if (mine) job.mine = readBook(job)?.map((original) => ({ ...original, original }));
    syncMineCount(job, mine ? job.mine || null : undefined);
    job.rows = mine ? job.mine || [] : job.daily;
    const empty = !job.rows.length;
    footer.hidden = empty;
    counts.hidden = mine;
    drop.hidden = !mine;
    for (const arrow of arrows) arrow.hidden = job.rows.length < 2;
    if (empty) {
      const emptyCard = element(deck, 'div', '', 'template-empty');
      const img = element(emptyCard, 'img');
      img.src = '../assets/looseleaf/doodle/stamp-bear.png';
      img.alt = '';
      element(emptyCard, 'p', doodleWord(job.mine ? 'emptyMine' : 'unreadable'));
    }
    job.slots = job.rows.map((row, i) => {
      const slot = element(deck, 'div', '', 'template-slot');
      const name = mine ? row.title : row.label;
      slot.setAttribute('aria-label', name);
      slot.addEventListener('click', (ev) => {
        if (active !== job || job.busy || performance.now() < job.ignoreClick || ev.target.closest('textarea')) return;
        if (job.i !== i) turn(i);
        else rewrite(ev, slot, row);
      });
      return slot;
    });
    controls(job);
    arrange();
  }

  function finishEdit() {
    find('.template-write')?.blur();
  }
  // 只有完成单击才改字。翻卡时不选字、不触发编辑器的缩放手柄。
  function rewrite(event, slot, row) {
    if (!slot.preview) return;
    const page = slot.querySelector('.template-paper');
    const text = [...page.querySelectorAll('text')].filter(el => !el.closest('[data-fading]')).reverse().find((el) => {
      const r = el.getBoundingClientRect();
      return (
        event.clientX >= r.left - 4 &&
        event.clientX <= r.right + 4 &&
        event.clientY >= r.top - 3 &&
        event.clientY <= r.bottom + 3
      );
    });
    if (!text) return;
    const sheet = JSON.parse(slot.preview.body);
    const edge = text.parentElement.dataset.edgeId;
    const s = edge
      ? sheet.edges.find((o) => o.id === edge)
      : sheet.shapes.find((o) => o.id === text.parentElement.dataset.shapeId);
    if (!s || s.tplRole === 'add') return;
    const key = edge ? 'label' : 'text',
      orig = s[key],
      fs = edge ? s.labelSize : s.fontSize;
    const rect = page.getBoundingClientRect(),
      r = text.getBoundingClientRect(),
      scale = rect.width / slot.preview.width;
    const width = Math.min(rect.width - 8, Math.max(126, r.width + 36, (s.w || 0) * scale + 16));
    const box = element(page, 'textarea', '', 'template-write');
    box.ariaLabel = doodleWord('editLabel');
    box.value = orig;
    box.spellcheck = false;
    Object.assign(box.style, {
      width: width + 'px',
      height: Math.max(40, r.height + 16) + 'px',
      fontSize: Math.max(15, fs * scale) + 'px',
      left: Math.max(4, Math.min(rect.width - width - 4, r.left - rect.left - 7)) + 'px',
      top: Math.max(0, Math.min(rect.height - 44, r.top - rect.top - 6)) + 'px',
    });
    let cancel = false;
    box.onkeydown = (ev) => {
      if (ev.isComposing) return;
      if (ev.key === 'Tab') return DoodleTemplates.splitAtCaret(ev, box, s);
      if (ev.key === 'Escape' || (ev.key === 'Enter' && !ev.shiftKey)) {
        ev.preventDefault();
        cancel = ev.key === 'Escape';
        box.blur();
      }
    };
    box.onblur = () => {
      const cells = DoodleTemplates.columns(s, box.value);
      const value = cells ? cells.join('\t') : box.value.trim();
      const deferred = slot.dataset.pendingLocaleRedraw === '1';
      delete slot.dataset.pendingLocaleRedraw;
      box.remove();
      if (!active || !dialog.open) return;
      const shouldRedraw = deferred && active.tab === 'daily';
      if (cancel || value === orig) {
        if (shouldRedraw) {
          draw(slot, row);
          go.disabled = !active.slots[active.i]?.preview;
        }
        return;
      }
      const ctx = document.createElement('canvas').getContext('2d');
      ctx.font = fs + 'px Excalifont,Xiaolai,Yozai,sans-serif';
      const max = edge ? 55 : s.kind === 'rect' ? s.w - 10 : s.kind === 'ellipse' ? s.w * 0.84 : s.w - 3;
      if (
        value.length > 500 ||
        value.split('\n').length > orig.split('\n').length ||
        (value.includes('\t') && !cells) ||
        (cells ? ctx.measureText(cells.join('')).width > s.w - 44 :
          value.split('\n').some((line) => ctx.measureText(line).width > max))
      ) {
        setStatus('tooLong');
        if (shouldRedraw) {
          draw(slot, row);
          go.disabled = !active.slots[active.i]?.preview;
        }
        return;
      }
      clearStatus();
      if (row.kind === 'favorite') {
        s[key] = value;
        if (s.id === 'main' || s.tplRole === 'heading') sheet.title = value || '涂鸦板';
        row.body = JSON.stringify(sheet);
        row.title = sheet.title;
      } else if (/^(group|cat)/.test(s.id)) {
        (row.edits[s.id] ??= new Map()).set(row.n, value);
      } else row.edits[s.id] = value;
      draw(slot, row);
      go.disabled = !slot.preview;
    };
    box.focus({ preventScroll: true });
    box.select();
  }

  function reveal(result) {
    const node = nodes.get(result.id);
    if (!node || node.classList.contains('is-detached')) return;
    for (const other of board.querySelectorAll('.doodle-active'))
      if (other !== node) other.classList.remove('doodle-active');
    select(result.id);
    node.focus({ preventScroll: true });
    const stage = node.querySelector('.sketch-stage');
    if (stage) {
      stage.scrollTop = 0;
      stage.scrollLeft = 0;
    }
    const reduce = calm.matches;
    node.scrollIntoView({ block: node.offsetHeight > viewport.clientHeight ? 'start' : 'center', inline: 'nearest', behavior: reduce ? 'instant' : 'smooth' });
    if (!reduce)
      node.animate(
        [
          { opacity: 0.1, transform: 'translateY(-26px) rotate(-2deg) scale(.94)' },
          { opacity: 1, transform: 'translateY(4px) rotate(.4deg) scale(1.005)', offset: 0.78 },
          { opacity: 1, transform: 'none' },
        ],
        { duration: 540, easing: 'ease-out' },
      );
    announce(doodleWord(result.inPlace ? 'appliedInPlace' : 'appliedNew'));
  }
  go.onclick = async () => {
    finishEdit();
    const job = active;
    if (!job || job.busy || go.disabled) return;
    if (!current(job)) {
      setStatus('changed');
      return;
    }
    job.busy = close.disabled = dialog.inert = true;
    clearStatus();
    try {
      const result = await applyDoodleTemplate(job.item, specFor(job.rows[job.i]));
      if (active !== job || !dialog.open) return;
      if (result) {
        dialog.close();
        if ((!floatId && !isHistory()) || result.inPlace) reveal(result);
      } else setStatus('applyFailed');
    } catch {
      if (active === job) setStatus('applyFailed');
    } finally {
      if (active === job) job.busy = close.disabled = dialog.inert = false;
    }
  };
  drop.onclick = () => {
    const row = active.rows[active.i];
    if (active.confirm === row) remove(row.original);
    else {
      active.confirm = row;
      drop.textContent = doodleWord('confirmRemove');
      setStatus('removeHint');
    }
  };
  function open(id) {
    const job = source(id);
    if (!job) return;
    active = job;
    const sheet = parseSketchBody(job.item.body);
    job.blank =
      state.editable && job.day === job.today && !sheet.shapes.length && !sheet.edges.length && !sheet.strokes.length;
    job.daily = DoodleCards.catalogFor(NotePair.locale).map((row) => ({ ...row, edits: {} }));
    job.ignoreClick = 0;
    close.disabled = dialog.inert = false;
    dialog.showModal();
    syncMineCount(job);
    page('daily');
  }
  function refreshLocale() {
    if (!active || !dialog.open) return;
    const job = active;
    const nextMeta = new Map(DoodleCards.catalogFor(NotePair.locale).map((row) => [row.kind, row]));
    for (const row of job.daily) {
      const meta = nextMeta.get(row.kind);
      if (!meta) continue;
      row.label = meta.label;
      row.title = meta.title;
    }
    if (job.tab === 'daily') {
      job.slots.forEach((slot, i) => {
        const row = job.rows[i];
        slot.setAttribute('aria-label', row.label);
        const edit = slot.querySelector('.template-write');
        if (edit) {
          edit.ariaLabel = doodleWord('editLabel');
          slot.dataset.pendingLocaleRedraw = '1';
          return;
        }
        delete slot.dataset.pendingLocaleRedraw;
        if (!slot.hasChildNodes()) return;
        if (slot.hidden) {
          slot.replaceChildren();
          slot.preview = null;
          return;
        }
        draw(slot, row);
      });
    } else if (!job.rows.length) {
      const emptyText = deck.querySelector('.template-empty p');
      if (emptyText) emptyText.textContent = doodleWord(job.mine ? 'emptyMine' : 'unreadable');
    } else {
      const edit = deck.querySelector('.template-write');
      if (edit) edit.ariaLabel = doodleWord('editLabel');
    }
    controls(job);
    if (job.slots[job.i]) go.disabled = !job.slots[job.i].preview;
    if (statusState) status.textContent = doodleWord(statusState.key, statusState.params);
  }
  if (typeof NotePair !== 'undefined' && NotePair.onChange) NotePair.onChange(refreshLocale);
  function sync() {
    if (!active || !dialog.open) return;
    if (!sameAccount(active) || state.today !== active.today || state.viewDate !== active.day) dialog.close();
    else if (!active.busy && !current(active)) setStatus('changed');
  }
  for (const tab of tabs) tab.onclick = () => page(tab.dataset.page);
  for (const arrow of arrows) arrow.onclick = () => turn(active.i + Number(arrow.dataset.step));
  for (let n = 1; n <= 4; n++) {
    const control = button(counts, '', () => {
      finishEdit();
      const job = active, row = job.rows[job.i];
      if (job.busy || !row.layouts?.includes(n) || row.n === n) return;
      row.n = n;
      draw(job.slots[job.i], row, true);
      controls(job);
      arrange(job.offset);
    });
    control.dataset.n = n;
  }
  deck.addEventListener('pointerdown', (ev) => {
    if (!active || active.busy || ev.button !== 0 || ev.target.closest('textarea') || !active.rows.length) return;
    finishEdit();
    ev.preventDefault();
    active.drag = { id: ev.pointerId, x: ev.clientX, y: ev.clientY };
  });
  deck.addEventListener('pointermove', (ev) => {
    const d = active?.drag;
    if (!d || d.id !== ev.pointerId || !(ev.buttons & 1)) return;
    const dx = ev.clientX - d.x;
    if (!d.moved && Math.hypot(dx, ev.clientY - d.y) < 7) return;
    if (!d.moved) {
      cancelAnimationFrame(active.frame);
      d.from = active.offset;
      deck.setPointerCapture(ev.pointerId);
    }
    d.moved = true;
    if (active.rows.length > 1) arrange(Math.max(-1, Math.min(1, d.from + dx / Math.min(350, graph.clientWidth * 0.45))));
  });
  function release(ev) {
    const d = active?.drag;
    if (!d || d.id !== ev.pointerId) return;
    active.drag = null;
    if (!d.moved) return;
    active.ignoreClick = performance.now() + 130;
    const dx = ev.clientX - d.x;
    turn(active.i + (ev.type === 'pointerup' && Math.abs(dx) > 48 ? -Math.sign(dx) : 0));
  }
  window.addEventListener('pointerup', release);
  window.addEventListener('pointercancel', release);
  let lastWheel = -500,
    delta = 0;
  graph.addEventListener(
    'wheel',
    (ev) => {
      if (!active || ev.target.closest('textarea')) return;
      ev.preventDefault();
      if (performance.now() - lastWheel < 400) return;
      delta += Math.abs(ev.deltaX) > Math.abs(ev.deltaY) ? ev.deltaX : ev.deltaY;
      if (Math.abs(delta) > 32) {
        turn(active.i + Math.sign(delta));
        lastWheel = performance.now();
        delta = 0;
      }
    },
    { passive: false },
  );
  dialog.addEventListener('keydown', (ev) => {
    ev.stopPropagation();
    if (ev.target.matches('textarea') || ev.isComposing || !active) return;
    if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
      ev.preventDefault();
      turn(active.i + (ev.key === 'ArrowLeft' ? -1 : 1));
    }
  });
  new ResizeObserver(() => {
    if (dialog.open) arrange(active?.offset);
  }).observe(graph);
  dialog.addEventListener('cancel', (event) => {
    if (active?.busy) event.preventDefault();
  });
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    cancelAnimationFrame(active?.frame);
    active = null;
    deck.replaceChildren();
    clearStatus();
  });
  window.addEventListener('storage', (event) => {
    if (!active || !dialog.open || active.busy || event.key !== key(active)) return;
    if (active.tab === 'mine') page('mine');
    else syncMineCount(active);
  });
  return { open, sync, favorite };
})();
