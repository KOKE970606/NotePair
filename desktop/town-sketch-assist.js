// 小熊模板册。只在本机按主机和账号收藏，普通照片仍归原板。
const sketchAssist = (() => {
  const dialog = document.getElementById('sketchAssist');
  const find = (selector) => dialog.querySelector(selector);
  const tabs = dialog.querySelectorAll('[data-page]');
  const graph = find('#assistGraph'),
    deck = find('#templateDeck'),
    index = find('#templateIndex'),
    counts = find('#templateCounts');
  const footer = find('footer'),
    status = find('#assistStatus'),
    go = find('.template-go'),
    drop = find('.template-remove');
  const close = find('form button'),
    arrows = dialog.querySelectorAll('[data-step]');
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const changed = '涂鸦板有了变化，请重新打开模板册';
  const unreadable = '暂时读不到这台电脑的收藏，请检查存储权限。';
  const unwritable = '没能保存这次改动，请检查本机空间和写入权限。';
  let active,
    serial = 0;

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
      announce('请先写完这一笔');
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

  function favorite(id) {
    const job = source(id);
    if (!job) return;
    const { body, width, height } = job.item;
    const sheet = parseSketchBody(body);
    const hasPhotos = sheet.shapes.some((s) => s?.kind === 'image');
    const spec = DoodleTemplates.favorite(body, width, height);
    if (!spec) {
      if (hasPhotos && !sheet.strokes.length && sheet.shapes.every((s) => s?.kind === 'image')) {
        announce('只有照片的涂鸦板暂时不能收藏');
      } else if (!sheet.shapes.length && !sheet.edges.length && !sheet.strokes.length) {
        announce('先在板上写点什么，再收藏为模板');
      } else announce('暂时没能收藏这张涂鸦板');
      return;
    }
    const rows = readBook(job);
    if (!rows) {
      announce(unreadable);
      return;
    }
    const exists = rows.some((row) => row.body === spec.body && row.width === spec.width && row.height === spec.height);
    if (!exists && !writeBook(job, [spec, ...rows])) {
      announce(unwritable);
      return;
    }
    const message = exists ? '这张板已在「我的模板」里' : '已收藏到本机的「我的模板」';
    announce(hasPhotos ? message + '，不含照片和与照片相连的线。' : message);
  }

  function remove(spec) {
    // 浮窗和大画板可能同时开着，各次移除先重读，不能按旧序号删除。
    const rows = readBook(active);
    if (!rows) {
      status.textContent = unreadable;
      return;
    }
    const kept = rows.filter((row) => row.body !== spec.body || row.width !== spec.width || row.height !== spec.height);
    if (kept.length < rows.length && !writeBook(active, kept)) {
      status.textContent = unwritable;
      return;
    }
    page('mine');
  }

  // 模板册只绘制中心及左右相邻的纸，翻到时再创建其余画面。
  function specFor(row) {
    if (row.kind === 'favorite') return row;
    const edits = {};
    for (const [id, value] of Object.entries(row.edits)) {
      if (value instanceof Map) {
        if (value.has(row.n)) edits[id] = value.get(row.n);
      } else edits[id] = value;
    }
    return { kind: 'card', template: row.kind, n: row.n, edits };
  }
  function draw(slot, row) {
    slot.replaceChildren();
    try {
      const spec = specFor(row);
      const snapshot = row.kind === 'favorite';
      const paper = snapshot
        ? { ...row, body: DoodleTemplates.create(spec, row.width) }
        : DoodleCards.makeCard({ ...spec, kind: row.kind, day: active.today });
      // 旧收藏可能包含超过外窗高度的长板。
      if (snapshot) paper.height = Math.max(paper.height, DoodleTemplates.height(paper.body) - 88);
      const svg = mountSketchEditor(document.createElement('div'), { ...paper, id: 'template-' + ++serial }, true);
      const page = element(slot, 'div', '', 'note is-sketch template-paper');
      page.style.aspectRatio = paper.width + '/' + paper.height;
      page.style.width = Math.min(100, (100 * 716 * paper.width) / (672 * paper.height)) + '%';
      page.append(svg);
      slot.preview = paper;
    } catch {
      slot.preview = null;
      element(slot, 'p', '这张模板暂时打不开', 'template-error');
    }
  }
  function turn(next) {
    if (!active || active.busy || !active.rows.length) return;
    finishEdit();
    status.textContent = '';
    active.i = (next + active.rows.length) % active.rows.length;
    arrange();
  }
  function arrange(delta = 0) {
    const job = active;
    if (!job?.rows.length) return;
    const size = job.rows.length;
    const w = Math.min(542, graph.clientWidth * 0.72, ((graph.clientHeight - 16) * 672) / 716);
    const gap = Math.min(w * 0.73, graph.clientWidth * 0.31);
    graph.style.setProperty('--card-w', w + 'px');
    graph.style.setProperty('--card-h', (w * 716) / 672 + 'px');
    const row = job.rows[job.i];
    job.slots.forEach((slot, i) => {
      let k = i - job.i;
      if (k > size / 2) k -= size;
      if (k < -size / 2) k += size;
      slot.hidden = Math.abs(k) > 2;
      if (slot.hidden) {
        delete slot.dataset.side;
        if (slot.hasChildNodes()) {
          slot.replaceChildren();
          slot.preview = null;
        }
        return;
      }
      if (!slot.hasChildNodes()) draw(slot, job.rows[i]);
      const v = k + delta,
        d = Math.abs(v),
        s = Math.sign(v),
        r = Math.min(1, d);
      const x = s * (gap * r + Math.max(0, d - 1) * w * 0.4);
      const a = s * (48 * r + Math.max(0, d - 1) * 9);
      const z = -w * (r * 0.48 + Math.max(0, d - 1) * 0.4);
      slot.style.transition = delta || Number(slot.dataset.side) * k < 0 ? 'none' : '';
      const scale = 1 - r * 0.09 - Math.max(0, d - 1) * 0.08;
      slot.style.transform = `translate3d(${x}px,${r * 8}px,${z}px) rotateY(${-a}deg) rotateZ(${s * r * 1.6}deg) scale(${scale})`;
      slot.style.zIndex = String(100 - Math.floor(d * 25));
      slot.dataset.side = k;
      slot.setAttribute('aria-hidden', String(k !== 0));
    });
    if (delta) return;
    go.disabled = !job.slots[job.i].preview;
    go.textContent = (job.blank ? '铺到这张板上' : '铺到新板上') + ' ↘';
    drop.textContent = '移除';
    job.confirm = null;
    for (const b of counts.querySelectorAll('button'))
      b.setAttribute('aria-pressed', String(Number(b.textContent) === row.n));
    [...index.children].forEach((b, i) => b.setAttribute('aria-pressed', String(i === job.i)));
    const chosen = index.children[job.i];
    index.scrollLeft = chosen.offsetLeft - index.clientWidth / 2 + chosen.offsetWidth / 2;
  }
  function page(name) {
    finishEdit();
    const job = active,
      mine = name === 'mine';
    job.tab = name;
    job.i = 0;
    job.drag = null;
    job.confirm = null;
    for (const tab of tabs) tab.setAttribute('aria-pressed', String(tab.dataset.page === name));
    status.textContent = '';
    deck.replaceChildren();
    index.replaceChildren();
    if (mine) job.mine = readBook(job)?.map((original) => ({ ...original, original }));
    job.rows = mine ? job.mine || [] : job.daily;
    const empty = !job.rows.length;
    footer.hidden = empty;
    counts.hidden = mine;
    drop.hidden = !mine;
    for (const arrow of arrows) arrow.hidden = job.rows.length < 2;
    index.hidden = empty;
    if (empty) {
      const emptyCard = element(deck, 'div', '', 'template-empty');
      const img = element(emptyCard, 'img');
      img.src = '../assets/looseleaf/doodle/stamp-bear.png';
      img.alt = '';
      element(emptyCard, 'p', job.mine ? '打开涂鸦板的「⋯」，选择「收藏为模板」' : unreadable);
    }
    job.slots = job.rows.map((row, i) => {
      const slot = element(deck, 'div', '', 'template-slot');
      const name = mine ? row.title : row.label;
      const tab = button(index, name, () => turn(i));
      tab.title = name;
      slot.addEventListener('click', (ev) => {
        if (active !== job || job.busy || performance.now() < job.ignoreClick || ev.target.closest('textarea')) return;
        if (job.i !== i) turn(i);
        else rewrite(ev, slot, row);
      });
      return slot;
    });
    arrange();
  }

  function finishEdit() {
    find('.template-write')?.blur();
  }
  // 只有完成单击才改字。翻卡时不选字、不触发编辑器的缩放手柄。
  function rewrite(event, slot, row) {
    if (!slot.preview) return;
    const page = slot.querySelector('.template-paper');
    const text = [...page.querySelectorAll('text')].reverse().find((el) => {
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
    box.ariaLabel = '改写文字';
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
      box.remove();
      if (!active || !dialog.open || cancel || value === orig) return;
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
        status.textContent = '字有些多，已保留原文。铺到板上可继续调整。';
        return;
      }
      status.textContent = '';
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
    announce(result.inPlace ? '已铺到这张板上' : '新涂鸦板已铺好，原板还在');
  }
  go.onclick = async () => {
    finishEdit();
    const job = active;
    if (!job || job.busy || go.disabled) return;
    if (!current(job)) {
      status.textContent = changed;
      return;
    }
    job.busy = close.disabled = dialog.inert = true;
    status.textContent = '';
    try {
      const result = await applyDoodleTemplate(job.item, specFor(job.rows[job.i]));
      if (active !== job || !dialog.open) return;
      if (result) {
        dialog.close();
        if ((!floatId && !isHistory()) || result.inPlace) reveal(result);
      } else status.textContent = '没能铺好这张模板，请再试一次';
    } catch {
      if (active === job) status.textContent = '没能铺好这张模板，请再试一次';
    } finally {
      if (active === job) job.busy = close.disabled = dialog.inert = false;
    }
  };
  drop.onclick = () => {
    const row = active.rows[active.i];
    if (active.confirm === row) remove(row.original);
    else {
      active.confirm = row;
      drop.textContent = '确认移除';
      status.textContent = '只从模板册中移除，已经铺好的板会保留。';
    }
  };
  function open(id) {
    const job = source(id);
    if (!job) return;
    active = job;
    const sheet = parseSketchBody(job.item.body);
    job.blank =
      state.editable && job.day === job.today && !sheet.shapes.length && !sheet.edges.length && !sheet.strokes.length;
    job.daily = DoodleCards.catalog.map((row) => ({ ...row, edits: {} }));
    job.ignoreClick = 0;
    close.disabled = dialog.inert = false;
    dialog.showModal();
    page('daily');
  }
  function sync() {
    if (!active || !dialog.open) return;
    if (!sameAccount(active) || state.today !== active.today || state.viewDate !== active.day) dialog.close();
    else if (!active.busy && !current(active)) status.textContent = changed;
  }
  for (const tab of tabs) tab.onclick = () => page(tab.dataset.page);
  for (const arrow of arrows) arrow.onclick = () => turn(active.i + Number(arrow.dataset.step));
  for (let n = 1; n <= 4; n++)
    button(counts, String(n), () => {
      finishEdit();
      const job = active,
        row = job.rows[job.i];
      if (job.busy || row.n === n) return;
      row.n = n;
      const slot = job.slots[job.i];
      draw(slot, row);
      arrange();
      if (!calm.matches)
        slot.firstChild.animate(
          [
            { opacity: 0.3, transform: 'translateY(5px)' },
            { opacity: 1, transform: 'none' },
          ],
          { duration: 200 },
        );
    });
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
    if (!d.moved) deck.setPointerCapture(ev.pointerId);
    d.moved = true;
    if (active.rows.length > 1) arrange(Math.max(-1, Math.min(1, dx / Math.min(350, graph.clientWidth * 0.45))));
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
    if (dialog.open) arrange();
  }).observe(graph);
  dialog.addEventListener('cancel', (event) => {
    if (active?.busy) event.preventDefault();
  });
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    active = null;
    deck.replaceChildren();
    index.replaceChildren();
    status.textContent = '';
  });
  window.addEventListener('storage', (event) => {
    if (active?.tab === 'mine' && dialog.open && !active.busy && event.key === key(active)) page('mine');
  });
  return { open, sync, favorite };
})();
