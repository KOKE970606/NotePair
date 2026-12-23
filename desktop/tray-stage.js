// 统一桌面舞台：单扇全屏透明窗口承接全部收纳盒、盒外散落图标、跟手浮卡、60fps 物理与手绘特效。
(() => {
  const api = window.trayStageApi;
  const physics = window.trayBoxPhysics;
  const { GLASS, COLORS, THEME_ICONS, FX, MARKS, colorTone, glassSize, artHref, slotCoords, snapSize, pickPanelSide, createCrest, createItem, stepWorld, swipeAt, crestWave, injectImpulse } = physics;

  const calmQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const stage = document.getElementById('stage');
  const deskLayer = document.getElementById('deskIcons');
  const boxesLayer = document.getElementById('boxesLayer');

  let origin = { x: 0, y: 0 };
  let workArea = { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight };
  let workAreas = [];
  let artBase = '';
  let boxes = [];
  let looseItems = [];
  const physMap = new Map();
  const boxPhysMap = new Map();
  const crestPhysMap = new Map();
  const domBoxMap = new Map();
  const boxDataMap = new Map();
  const domItemMap = new Map();
  const domDeskMap = new Map();

  let dragPreview = null;
  let editingBoxId = null;
  let selectedKeys = new Set();
  let currentBoxId = null;
  let pasting = false;
  let armedTearBoxId = null;
  let armedTimer = 0;
  let activeDrag = false;
  let dissolvingIds = new Set();
  let cancelPointer = null;
  let gesture = 0;
  // 只拦截系统拖回舞台的文件，不让迟到的外部回执锁住下一次指针操作。
  const nativeFileDrags = new Set();
  let lastSpawnToken = 0;
  let lastStateSeq = 0;
  let rafId = 0;
  let doubleClickMs = 500;
  let renamingItem = null;
  let pendingRename = 0;
  let savingRename = false;
  let lastClick = null;

  // 动态创建时先填一次，之后由公共语言引擎原位更新。只标记固定文案，不碰输入值和项目名称。
  function bindWord(el, id, ...attrs) {
    const value = NotePair.t(id);
    if (!attrs.length) el.textContent = value;
    for (const attr of attrs) el.setAttribute(attr, value);
    const bindings = attrs.length ? attrs.map(attr => id + ':' + attr) : [id];
    el.dataset.msg = [el.dataset.msg, ...bindings].filter(Boolean).join(' ');
  }

  function gridSize(badge, box) {
    badge.classList.remove('is-warn');
    badge.textContent = NotePair.t('tray.grid', box);
  }
  function minSlots(badge, count) {
    badge.dataset.minimum = String(count);
    badge.textContent = NotePair.t(count === 1 ? 'tray.minOne' : 'tray.minMany', { count });
    badge.classList.add('is-warn');
  }
  NotePair.onChange(() => {
    for (const { badge } of boxDataMap.values()) {
      if (badge.classList.contains('is-warn')) minSlots(badge, Number(badge.dataset.minimum));
    }
    const slip = stage.querySelector('.storage-slip');
    if (slip) {
      slip.textContent = NotePair.t(slip.dataset.notice, { count: slip.dataset.count });
      // 纸签宽度会变，只更新穿透区域。全窗捕获时，沿用原有的收尾同步。
      if (!activeDrag && !editingBoxId && !armedTearBoxId) syncStageShape();
    }
  });

  function art(file) {
    return artHref(artBase, file);
  }
  function projIconSvg(name) {
    return `<svg class="ink" viewBox="0 0 24 24" aria-hidden="true">${MARKS[name]}</svg>`;
  }
  function bigIconImg(id) {
    const found = THEME_ICONS.find((t) => t.id === id) || THEME_ICONS[1];
    return `<img src="${physics.iconHref(artBase, found)}" alt="" draggable="false">`;
  }

  const stageFx = window.trayStageFx.create({
    get stage() { return stage; },
    calmQuery,
    getFeel: api.getFeel,
    art,
    FX,
  });
  const { GLASS_ANIMS, playBoxAnim, spawnPopRing, spawnDropSparks, spawnBonk } = stageFx;

  // 用布局坐标划定原生窗口区域。悬停、碰撞、图标摇晃都不重设窗口；频繁变动合并到同一帧读取布局。
  let shapeRaf = 0;
  let shapeWasFull = false;
  function syncStageShapeNow() {
    const full = !!(activeDrag || editingBoxId || armedTearBoxId || renamingItem);
    shapeWasFull = full;
    if (full) {
      api.setStageShape(null);
      return;
    }
    const rects = boxes.map((box) => {
      const el = domBoxMap.get(box.id);
      const size = glassSize(box);
      // 盒顶图标伸出约 41 像素。用布局位置，排除回弹变形和拖动途中刷新的旧坐标。
      return {
        x: (el?.offsetLeft ?? box.x - origin.x) - 16,
        y: (el?.offsetTop ?? box.y - origin.y) - 46,
        width: (el?.offsetWidth || size.width) + 32,
        height: (el?.offsetHeight || size.height) + 72,
      };
    });
    for (const it of looseItems) {
      const el = domDeskMap.get(it.key)?.el;
      if (el) rects.push({ x: it.x - origin.x, y: it.y - origin.y - 3,
        width: el.offsetWidth || 78, height: (el.offsetHeight || 88) + 3 });
    }
    const slip = stage.querySelector('.storage-slip');
    if (slip) {
      const { left, top, width, height } = slip.getBoundingClientRect();
      if (width && height) rects.push({ x: left, y: top, width, height });
    }
    api.setStageShape(rects);
  }
  function syncStageShape(immediate = false) {
    if (immediate || activeDrag || editingBoxId || armedTearBoxId || renamingItem || shapeWasFull || typeof window.requestAnimationFrame !== 'function') {
      if (shapeRaf && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(shapeRaf);
        shapeRaf = 0;
      }
      syncStageShapeNow();
      return;
    }
    if (shapeRaf) return;
    shapeRaf = window.requestAnimationFrame(() => {
      shapeRaf = 0;
      syncStageShapeNow();
    });
  }

  // 按下就捕获指针，快速划出原区域也能收到移动和松手。失焦或系统取消时共用收尾。
  function trackPointer(e, onMove, onEnd) {
    const { pointerId, target } = e;
    cancelPointer?.();
    ++gesture;
    const finish = (ev) => {
      if (ev.pointerId !== pointerId || cancelPointer !== cancel) return;
      cancelPointer = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      target.removeEventListener('lostpointercapture', finish);
      try { target.releasePointerCapture(pointerId); } catch {}
      const wasDragging = activeDrag;
      activeDrag = false;
      try {
        onEnd(ev, ev.type !== 'pointerup');
      } finally {
        if (wasDragging) syncStageShape();
      }
    };
    const cancel = () => finish({ pointerId, type: 'pointercancel' });
    cancelPointer = cancel;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    target.addEventListener('lostpointercapture', finish);
    try { target.setPointerCapture(pointerId); } catch {}
    return cancel;
  }

  function clearArmedTear() {
    armedTearBoxId = null;
    if (armedTimer) { window.clearTimeout(armedTimer); armedTimer = 0; }
    stage.querySelectorAll('.tear-confirm-slip').forEach((n) => n.remove());
    stage.querySelectorAll('.glass-box.is-armed-tear').forEach((n) => n.classList.remove('is-armed-tear'));
  }

  function iconFor(key) {
    return domItemMap.get(key) || domDeskMap.get(key)?.el;
  }

  // 选中项按稳定的项目键标记。空盒也可以接住 Ctrl+V，焦点和选择分开记。
  function setSelection(keys, boxId, focus = true) {
    for (const key of selectedKeys) {
      if (!keys.has(key)) iconFor(key)?.classList.remove('is-selected');
    }
    for (const key of keys) {
      if (!iconFor(key)) keys.delete(key);
      else iconFor(key).classList.add('is-selected');
    }
    const hadFocus = !!currentBoxId || selectedKeys.size > 0;
    if (currentBoxId !== boxId) domBoxMap.get(currentBoxId)?.classList.remove('is-current');
    currentBoxId = domBoxMap.has(boxId) ? boxId : null;
    domBoxMap.get(currentBoxId)?.classList.add('is-current');
    selectedKeys = keys;
    if (!focus || editingBoxId || renamingItem) return;
    if (currentBoxId || selectedKeys.size) api.focusWindow(true);
    else if (hadFocus) api.focusWindow(false);
  }

  function clearSelection(releaseFocus = true) {
    setSelection(new Set(), null, releaseFocus);
  }

  function selectItem(key, boxId, toggle) {
    const keys = toggle ? new Set(selectedKeys) : new Set();
    if (!keys.delete(key)) keys.add(key);
    setSelection(keys, boxId);
  }

  function bindMarquee(area, boxId) {
    area.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target !== area) return;
      e.stopPropagation();
      closePopups(true);
      const previous = selectedKeys;
      const previousBox = currentBoxId;
      const base = e.ctrlKey ? previous : new Set();
      setSelection(new Set(base), boxId);
      const bounds = area.getBoundingClientRect();
      const startX = e.clientX;
      const startY = e.clientY;
      // 按下时取一次图标位置，框选时不让划拨物理推走图标。
      const icons = findBox(boxId).items.map(({ key }) => [key, iconFor(key)?.getBoundingClientRect()]);
      let frame;
      const move = (ev) => {
        if (ev.pointerId !== e.pointerId) return;
        const x = Math.min(bounds.right, Math.max(bounds.left, ev.clientX));
        const y = Math.min(bounds.bottom, Math.max(bounds.top, ev.clientY));
        if (!frame) {
          if (Math.hypot(x - startX, y - startY) < 4) return;
          activeDrag = true;
          syncStageShape();
          frame = document.createElement('div');
          frame.className = 'tray-marquee';
          area.appendChild(frame);
        }
        const left = Math.min(startX, x);
        const top = Math.min(startY, y);
        const right = Math.max(startX, x);
        const bottom = Math.max(startY, y);
        frame.style.left = (left - bounds.left) + 'px';
        frame.style.top = (top - bounds.top) + 'px';
        frame.style.width = (right - left) + 'px';
        frame.style.height = (bottom - top) + 'px';
        const keys = new Set(base);
        for (const [key, r] of icons) {
          if (r && r.right > left && r.left < right && r.bottom > top && r.top < bottom) {
            if (!keys.delete(key)) keys.add(key);
          }
        }
        setSelection(keys, boxId, false);
      };
      trackPointer(e, move, (ev, cancelled) => {
        if (cancelled) setSelection(previous, previousBox, false);
        else if (frame) move(ev);
        frame?.remove();
      });
    });
  }

  function workAreaFor(box) {
    if (!workAreas.length || !box) return workArea;
    const size = glassSize(box);
    const cx = box.x + size.width / 2;
    const cy = box.y + size.height / 2;
    let best = workAreas[0];
    let bestDist = Infinity;
    for (const wa of workAreas) {
      if (cx >= wa.x && cx <= wa.x + wa.width && cy >= wa.y && cy <= wa.y + wa.height) return wa;
      const clampX = Math.max(wa.x, Math.min(wa.x + wa.width, cx));
      const clampY = Math.max(wa.y, Math.min(wa.y + wa.height, cy));
      const d = Math.hypot(cx - clampX, cy - clampY);
      if (d < bestDist) {
        bestDist = d;
        best = wa;
      }
    }
    return best;
  }

  function closePopups(animatePanel = false) {
    let hadPanel = false;
    stage.querySelectorAll('.customize-panel:not(.is-closing)').forEach((p) => {
      hadPanel = true;
      if (animatePanel && !calmQuery.matches) {
        p.classList.add('is-closing');
        window.setTimeout(() => p.remove(), 220);
      } else {
        p.remove();
      }
    });
    stage.querySelectorAll('.glass-box.is-editing').forEach((b) => b.classList.remove('is-editing'));
    if ((editingBoxId || hadPanel) && !selectedKeys.size && !currentBoxId) api.focusWindow(false);
    const restoreShape = editingBoxId || armedTearBoxId;
    editingBoxId = null;
    clearArmedTear();
    if (restoreShape) syncStageShape();
  }

  const { openCustomizePanel } = window.trayStagePanel.create({
    bindWord,
    stage,
    api,
    calmQuery,
    physics,
    COLORS,
    THEME_ICONS,
    boxDataMap,
    crestPhysMap,
    glassSize,
    pickPanelSide,
    bigIconImg,
    art,
    closePopups,
    syncStageShape,
    renderTitleChars,
    spawnDropSparks,
    editingBoxId: () => editingBoxId,
    setEditingBoxId: (id) => { editingBoxId = id; },
    workArea: () => workArea,
    workAreaFor,
    origin: () => origin,
    wakePhysics: () => wakePhysics(),
  });

  function renderTitleChars(wrap, box, animateEnter = false) {
    wrap.textContent = '';
    Array.from(box.title).forEach((ch, idx) => {
      const sp = document.createElement('span');
      sp.className = animateEnter && !calmQuery.matches ? 'title-char is-entering' : 'title-char';
      if (animateEnter && !calmQuery.matches) {
        sp.style.animationDelay = `${idx * 38}ms`;
        sp.addEventListener('animationend', () => {
          sp.classList.remove('is-entering');
          sp.style.animationDelay = '';
        }, { once: true });
      }
      sp.textContent = ch === ' ' ? '\u00a0' : ch;
      sp.dataset.charIdx = String(idx);
      wrap.appendChild(sp);
    });
  }

  function findBox(boxId) {
    return boxes.find((b) => b.id === boxId) || null;
  }

  function findBoxItem(boxId, key) {
    const box = findBox(boxId);
    return box ? (box.items.find((it) => it.key === key) || null) : null;
  }

  function ensureBoxState(box) {
    if (!boxPhysMap.has(box.id)) boxPhysMap.set(box.id, { chaos: 0, dragging: false });
    const cp = crestPhysMap.get(box.id);
    const len = Array.from(box.title).length;
    if (!cp) {
      crestPhysMap.set(box.id, createCrest(box.title));
    } else if (cp.chars.length !== len) {
      cp.chars = Array.from(box.title).map(() => physics.blankNode());
    }
    box.items.forEach((it, idx) => {
      if (!physMap.has(it.key)) {
        physMap.set(it.key, createItem(it.key, idx, box.cols));
      }
    });
  }

  function syncIconGraphic(container, url, imgClass, fallbackClass) {
    const want = url || '';
    if (container._iconUrl === want && container.children.length) return;
    container._iconUrl = want;
    container.textContent = '';
    if (want) {
      const img = document.createElement('img');
      if (imgClass) img.className = imgClass;
      img.src = want;
      img.alt = '';
      img.draggable = false;
      container.appendChild(img);
    } else {
      const fb = document.createElement('div');
      fb.className = fallbackClass;
      container.appendChild(fb);
    }
  }

  function createDeskElement(it) {
    const el = document.createElement('div');
    el.className = 'desk-icon';
    el.dataset.key = it.key;
    const gfx = document.createElement('div');
    gfx.className = 'desk-ico-wrap';
    syncIconGraphic(gfx, it.iconUrl, 'desk-ico', 'desk-fallback');
    const label = document.createElement('div');
    label.className = 'desk-name';
    label.textContent = it.name || '';
    el.append(gfx, label);

    bindItemDrag(el, it.key);
    el.addEventListener('dblclick', (e) => {
      e.preventDefault();
      e.stopPropagation();
      cancelPendingRename();
      if (e.ctrlKey) return;
      const rec = domDeskMap.get(it.key);
      if (rec && rec.item) api.launchItem(rec.item.parsePath);
    });
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      closePopups(true);
      const rec = domDeskMap.get(it.key);
      if (rec && rec.item) api.contextMenu(rec.item.parsePath, e.screenX, e.screenY);
    });
    return { el, gfx, label, item: it };
  }

  function createPhysCell(it, box) {
    const cell = document.createElement('div');
    cell.className = 'phys-item';
    cell.dataset.key = it.key;
    cell.dataset.boxId = box.id;
    const ico = document.createElement('div');
    ico.className = 'ico-clean';
    syncIconGraphic(ico, it.iconUrl, '', 'ico-fallback');
    const lbl = document.createElement('div');
    lbl.className = 'ico-label';
    lbl.textContent = it.name || '';
    cell.append(ico, lbl);

    const p = physMap.get(it.key);
    if (p) {
      cell.style.transform = `translate3d(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px, 0) rotate(${p.rot.toFixed(1)}deg) scale(${p.sx.toFixed(3)}, ${p.sy.toFixed(3)})`;
    }

    bindItemDrag(cell, it.key);
    cell.addEventListener('dblclick', (e) => {
      e.preventDefault();
      e.stopPropagation();
      cancelPendingRename();
      if (e.ctrlKey) return;
      const cur = findBoxItem(cell.dataset.boxId, it.key);
      if (!cur) return;
      const r = cell.getBoundingClientRect();
      spawnPopRing(r.left + r.width / 2, r.top + r.height / 2);
      const p = physMap.get(cur.key);
      if (p && !calmQuery.matches) { p.sx = 1.18; p.sy = 0.84; p.vy = -2.4; wakePhysics(); }
      cell.classList.add('is-pressed');
      window.setTimeout(() => cell.classList.remove('is-pressed'), 300);
      api.launchItem(cur.parsePath);
    });
    cell.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      closePopups(true);
      const cur = findBoxItem(cell.dataset.boxId, it.key);
      if (cur) api.contextMenu(cur.parsePath, e.screenX, e.screenY);
    });
    return cell;
  }

  function createBoxElement(box) {
    const size = glassSize(box);
    const el = document.createElement('div');
    el.className = 'glass-box';
    el.dataset.boxId = box.id;
    el.dataset.color = box.color;
    el.dataset.tone = colorTone(box.color);
    el.style.left = `${box.x - origin.x}px`;
    el.style.top = `${box.y - origin.y}px`;
    el.style.width = `${size.width}px`;
    el.style.height = `${size.height}px`;

    const sweepWrap = document.createElement('div');
    sweepWrap.className = 'box-color-sweep';
    const topBar = document.createElement('div');
    topBar.className = 'box-top-bar';
    topBar.innerHTML = `
      <div class="box-crest">
        <span class="box-big-ico">${bigIconImg(box.icon)}</span>
        <span class="box-title-wrap"></span>
      </div>
      <div class="box-actions">
        <button type="button" class="ink-button js-edit">${projIconSvg('more')}</button>
        <button type="button" class="ink-button js-tear">${projIconSvg('tear')}</button>
      </div>
    `;
    const area = document.createElement('div');
    area.className = 'box-physics-area';
    const badge = document.createElement('div');
    badge.className = 'grid-badge';
    gridSize(badge, box);
    const resizeHandle = document.createElement('div');
    resizeHandle.className = 'box-resize';
    bindWord(resizeHandle, 'tray.resize', 'title', 'aria-label');
    bindWord(topBar.querySelector('.box-crest'), 'tray.crest', 'title');
    bindWord(topBar.querySelector('.js-edit'), 'tray.edit', 'title', 'aria-label');
    bindWord(topBar.querySelector('.js-tear'), 'tray.tear', 'title', 'aria-label');
    resizeHandle.innerHTML = projIconSvg('resize');

    el.append(sweepWrap, topBar, area, badge, resizeHandle);
    const titleWrap = topBar.querySelector('.box-title-wrap');
    const bigIcoEl = topBar.querySelector('.box-big-ico');
    renderTitleChars(titleWrap, box, false);

    bindMarquee(area, box.id);
    bindContinuousAreaSwipe(area, box.id);
    bindCrestHoverWave(topBar, el, box.id);
    bindBoxMove(topBar, el, box.id);
    bindBoxResize(resizeHandle, el, box.id);
    bindExternalDrop(el, box.id);

    const crestEl = topBar.querySelector('.box-crest');
    if (crestEl) {
      crestEl.addEventListener('dblclick', (e) => {
        if (e.target && e.target.closest && e.target.closest('button')) return;
        e.stopPropagation();
        clearArmedTear();
        clearSelection(false);
        const latest = findBox(box.id);
        if (latest) openCustomizePanel(latest, el, { focusInput: true });
      });
    }
    topBar.querySelector('.js-edit').addEventListener('click', (e) => {
      e.stopPropagation();
      clearArmedTear();
      clearSelection(false);
      const latest = findBox(box.id);
      if (latest) openCustomizePanel(latest, el);
    });
    topBar.querySelector('.js-tear').addEventListener('click', (e) => {
      e.stopPropagation();
      const latest = findBox(box.id);
      if (latest) handleTearClick(latest, el);
    });

    return {
      el,
      area,
      badge,
      titleWrap,
      bigIcoEl,
      icon: box.icon,
      title: box.title,
      order: null,
    };
  }

  function syncDom() {
    if (editingBoxId && !boxes.some((b) => b.id === editingBoxId && !dissolvingIds.has(b.id))) {
      closePopups(false);
    }
    if (armedTearBoxId && !boxes.some((b) => b.id === armedTearBoxId && !dissolvingIds.has(b.id))) {
      clearArmedTear();
    }

    const looseKeys = new Set(looseItems.map((it) => it.key));
    for (const [key, rec] of domDeskMap.entries()) {
      if (!looseKeys.has(key)) {
        rec.el.remove();
        domDeskMap.delete(key);
      }
    }
    looseItems.forEach((it) => {
      let rec = domDeskMap.get(it.key);
      if (!rec) {
        rec = createDeskElement(it);
        domDeskMap.set(it.key, rec);
        deskLayer.appendChild(rec.el);
      } else {
        rec.item = it;
        syncIconGraphic(rec.gfx, it.iconUrl, 'desk-ico', 'desk-fallback');
        if (rec.label.textContent !== (it.name || '')) rec.label.textContent = it.name || '';
      }
      rec.el.style.left = `${it.x - origin.x}px`;
      rec.el.style.top = `${it.y - origin.y}px`;
      rec.el.style.opacity = '';
    });

    const activeBoxes = boxes.filter((b) => !dissolvingIds.has(b.id));
    const activeBoxIds = new Set(activeBoxes.map((b) => b.id));
    const allBoxItemKeys = new Set();
    activeBoxes.forEach((b) => b.items.forEach((it) => allBoxItemKeys.add(it.key)));

    for (const [key, cell] of domItemMap.entries()) {
      if (!allBoxItemKeys.has(key)) {
        cell.remove();
        domItemMap.delete(key);
      }
    }
    for (const key of physMap.keys()) {
      if (!allBoxItemKeys.has(key)) physMap.delete(key);
    }
    for (const [boxId, el] of domBoxMap.entries()) {
      if (!activeBoxIds.has(boxId)) {
        el.remove();
        domBoxMap.delete(boxId);
        boxDataMap.delete(boxId);
      }
    }

    activeBoxes.forEach((box) => {
      ensureBoxState(box);
      let rec = boxDataMap.get(box.id);
      if (!rec) {
        rec = createBoxElement(box);
        domBoxMap.set(box.id, rec.el);
        boxDataMap.set(box.id, rec);
        boxesLayer.appendChild(rec.el);
      } else {
        rec.el.dataset.color = box.color;
        rec.el.dataset.tone = colorTone(box.color);
        const bp = boxPhysMap.get(box.id);
        if (!bp || !bp.dragging) {
          rec.el.style.left = `${box.x - origin.x}px`;
          rec.el.style.top = `${box.y - origin.y}px`;
        }
        if (!rec.el.classList.contains('is-resizing')) {
          const size = glassSize(box);
          rec.el.style.width = `${size.width}px`;
          rec.el.style.height = `${size.height}px`;
          gridSize(rec.badge, box);
        }
        if (rec.icon !== box.icon) {
          rec.icon = box.icon;
          rec.bigIcoEl.innerHTML = bigIconImg(box.icon);
        }
        if (rec.title !== box.title) {
          rec.title = box.title;
          renderTitleChars(rec.titleWrap, box, false);
        }
      }

      const prevOrder = rec.order;
      const nextOrder = box.items.map((it) => it.key);
      const orderChanged = prevOrder !== null && (prevOrder.length !== nextOrder.length || prevOrder.some((k, i) => k !== nextOrder[i]));

      const existingTip = rec.area.querySelector('.box-empty-tip');
      if (!box.items.length) {
        if (!existingTip) {
          const tip = document.createElement('div');
          tip.className = 'box-empty-tip';
          bindWord(tip, 'tray.empty');
          rec.area.appendChild(tip);
        }
      } else {
        if (existingTip) existingTip.remove();
        box.items.forEach((it) => {
          let cell = domItemMap.get(it.key);
          if (!cell) {
            cell = createPhysCell(it, box);
            domItemMap.set(it.key, cell);
            rec.area.appendChild(cell);
          } else {
            cell.dataset.boxId = box.id;
            cell.style.opacity = '';
            if (cell.parentElement !== rec.area) {
              rec.area.appendChild(cell);
            }
            const ico = cell.querySelector('.ico-clean');
            if (ico) syncIconGraphic(ico, it.iconUrl, '', 'ico-fallback');
            const lbl = cell.querySelector('.ico-label');
            if (lbl && lbl.textContent !== (it.name || '')) lbl.textContent = it.name || '';
          }
        });
        if (orderChanged && !calmQuery.matches) {
          box.items.forEach((it, idx) => {
            const p = physMap.get(it.key);
            if (!p) return;
            p.vrot += (idx % 2 === 0 ? 1 : -1) * 3.8;
            p.sx = 1.08;
            p.sy = 0.93;
          });
        }
      }
      rec.order = nextOrder;
    });
  }

  /* ============ 60fps 统一物理循环：有运动才醒，静止就停 ============ */
  function wakePhysics() {
    if (rafId === 0) rafId = window.requestAnimationFrame(stepPhysics);
  }

  function stepPhysics(now) {
    const calm = calmQuery.matches;
    let keep = dragPreview !== null;
    boxes.forEach((box) => {
      if (dissolvingIds.has(box.id)) return;
      const boxEl = domBoxMap.get(box.id);
      if (!boxEl) return;
      const bp = boxPhysMap.get(box.id) || { chaos: 0, dragging: false };
      const cp = crestPhysMap.get(box.id);
      const area = boxEl.querySelector('.box-physics-area');
      if (!area) return;

      const heldInBox = dragPreview && dragPreview.sourceBoxId === box.id ? dragPreview.itemKey : null;
      const previewSlot = dragPreview && dragPreview.boxId === box.id && dragPreview.slotIdx < box.cols * box.rows
        ? dragPreview.slotIdx
        : null;

      let ring = area.querySelector('.slot-preview-ring');
      if (Number.isInteger(previewSlot)) {
        if (!ring) {
          ring = document.createElement('div');
          ring.className = 'slot-preview-ring';
          area.appendChild(ring);
        }
        const sp = slotCoords(previewSlot, box.cols);
        ring.style.left = `${sp.x}px`;
        ring.style.top = `${sp.y}px`;
      } else if (ring) {
        ring.remove();
      }

      const world = {
        chaos: bp.chaos,
        dragging: bp.dragging,
        calm,
        items: box.items.map((it) => physMap.get(it.key)).filter(Boolean),
        order: box.items.map((it) => it.key),
        heldKey: heldInBox,
        previewSlot,
        area: { width: area.clientWidth || 200, height: area.clientHeight || 120 },
        crest: cp,
      };
      const { active, bonks } = stepWorld(world, box);
      bp.chaos = world.chaos;
      if (active) keep = true;
      if (bonks.length) void spawnBonk(area, bonks[0].x, bonks[0].y, now);

      for (const it of box.items) {
        if (it.key === heldInBox) continue;
        const p = physMap.get(it.key);
        const cell = domItemMap.get(it.key);
        if (p && cell) {
          cell.style.transform = `translate3d(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px, 0) rotate(${p.rot.toFixed(1)}deg) scale(${p.sx.toFixed(3)}, ${p.sy.toFixed(3)})`;
        }
      }

      if (cp) {
        const icoEl = boxEl.querySelector('.box-big-ico');
        if (icoEl && !icoEl.classList.contains('is-punching')) {
          const n = cp.ico;
          icoEl.style.transform = `translate3d(${n.x.toFixed(1)}px, ${n.y.toFixed(1)}px, 0) rotate(${n.rot.toFixed(1)}deg) scale(${n.sx.toFixed(3)}, ${n.sy.toFixed(3)})`;
        }
        boxEl.querySelectorAll('.box-title-wrap .title-char').forEach((cEl, i) => {
          const n = cp.chars[i];
          if (!n || cEl.classList.contains('is-entering')) return;
          cEl.style.transform = `translate3d(${n.x.toFixed(1)}px, ${n.y.toFixed(1)}px, 0) rotate(${n.rot.toFixed(1)}deg) scale(${n.sx.toFixed(3)}, ${n.sy.toFixed(3)})`;
        });
      }
    });
    if (keep) rafId = window.requestAnimationFrame(stepPhysics);
    else rafId = 0;
  }

  function bindContinuousAreaSwipe(area, boxId) {
    let last = null;
    area.addEventListener('pointermove', (e) => {
      if (e.buttons || dragPreview || calmQuery.matches) { last = null; return; }
      const box = findBox(boxId);
      if (!box) return;
      const now = performance.now();
      if (!last) { last = { x: e.clientX, y: e.clientY, t: now }; return; }
      const dt = Math.max(8, now - last.t);
      const dx = e.clientX - last.x;
      const dy = e.clientY - last.y;
      last = { x: e.clientX, y: e.clientY, t: now };
      const rect = area.getBoundingClientRect();
      const bodies = box.items.map((it) => physMap.get(it.key)).filter(Boolean);
      swipeAt(bodies, e.clientX - rect.left, e.clientY - rect.top, dx, dy, dt);
      wakePhysics();
    });
    area.addEventListener('pointerleave', () => { last = null; });
  }

  function bindCrestHoverWave(topBar, boxEl, boxId) {
    let prev = null;
    topBar.addEventListener('pointermove', (e) => {
      const bp = boxPhysMap.get(boxId);
      if ((bp && bp.dragging) || calmQuery.matches) return;
      const cp = crestPhysMap.get(boxId);
      if (!cp) return;
      const now = performance.now();
      const vx = prev ? (e.clientX - prev.x) / Math.max(8, now - prev.t) : 0;
      prev = { x: e.clientX, t: now };
      const targets = [{ key: 'ico', el: boxEl.querySelector('.box-big-ico') }];
      boxEl.querySelectorAll('.box-title-wrap .title-char').forEach((cEl, i) => targets.push({ key: `c${i}`, el: cEl }));
      targets.forEach((t) => {
        if (!t.el) return;
        const r = t.el.getBoundingClientRect();
        if (e.clientX >= r.left - 2 && e.clientX <= r.right + 2 && e.clientY >= r.top - 4 && e.clientY <= r.bottom + 6) {
          if (crestWave(cp, t.key, vx, now)) wakePhysics();
        }
      });
    });
    topBar.addEventListener('pointerleave', () => { prev = null; });
  }

  function hitTestBoxAndSlot(clientX, clientY, draggingKey) {
    for (let i = boxes.length - 1; i >= 0; i -= 1) {
      const box = boxes[i];
      if (dissolvingIds.has(box.id)) continue;
      const bEl = domBoxMap.get(box.id);
      if (!bEl) continue;
      const r = bEl.getBoundingClientRect();
      if (clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom) {
        const area = bEl.querySelector('.box-physics-area').getBoundingClientRect();
        const others = box.items.filter((it) => it.key !== draggingKey).length;
        const slotIdx = physics.hitSlot(clientX - area.left, clientY - area.top, box.cols, others);
        return { box, slotIdx };
      }
    }
    return null;
  }

  function cancelPendingRename() {
    if (pendingRename) window.clearTimeout(pendingRename);
    pendingRename = 0;
  }

  function cancelRename() {
    cancelPendingRename();
    const editor = renamingItem;
    if (!editor) return;
    // 移除焦点元素时 Chromium 会同步触发 blur。先清状态，避免取消也提交或重入。
    renamingItem = null;
    editor.wrap.remove();
    editor.el.classList.remove('is-renaming');
    syncStageShape();
  }

  async function beginRename(item, boxId) {
    if (!item || item.isVirtual || renamingItem || savingRename || pasting || nativeFileDrags.size) return;
    const { key, parsePath } = item;
    const el = iconFor(key);
    if (!el || selectedKeys.size !== 1 || !selectedKeys.has(key)) return;
    cancelPendingRename();
    const wrap = document.createElement('span');
    wrap.className = 'desk-editor';
    const input = document.createElement('input');
    input.className = 'desk-rename';
    input.value = item.name;
    input.setAttribute('aria-label', item.name);
    const editor = renamingItem = { key, boxId, parsePath, el, wrap, input };
    for (const type of ['pointerdown', 'dblclick', 'contextmenu']) {
      wrap.addEventListener(type, e => e.stopPropagation());
    }
    input.addEventListener('compositionstart', () => { editor.composing = true; });
    input.addEventListener('compositionend', () => {
      editor.composing = false;
      if (editor.finish) void commitRename(editor);
    });
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.isComposing || editor.composing || e.keyCode === 229) return;
      if (e.key === 'Escape' || e.key === 'Enter') {
        e.preventDefault();
        if (e.key === 'Escape') cancelRename();
        else void commitRename(editor);
      }
    });
    input.addEventListener('blur', () => {
      // 切去语言菜单会暂时失去窗口焦点，保留草稿。舞台内点别处或 Tab 才提交。
      if (document.hasFocus()) void commitRename(editor);
    });
    wrap.appendChild(input);
    el.classList.add('is-renaming');
    el.appendChild(wrap);
    api.focusWindow(true);
    input.focus();
    input.select();
    syncStageShape();

    // 先接住键入。主进程核对源身份后才知道带点的名字是文件夹还是带后缀的文件。
    const ready = await api.beginRename({ key, boxId, parsePath }).catch(() => null);
    if (renamingItem !== editor) return;
    if (!ready?.ok) {
      cancelRename();
      showNotice('tray.rename');
      return;
    }
    editor.token = ready.token;
    editor.stem = ready.stem;
    if (input.value === item.name && !editor.composing && input.value !== ready.stem) {
      input.value = ready.stem;
      input.select();
    }
    if (!ready.directory && item.name.startsWith(ready.stem + '.')) {
      const suffix = document.createElement('span');
      suffix.className = 'desk-suffix';
      suffix.textContent = item.name.slice(ready.stem.length);
      wrap.appendChild(suffix);
    }
    if (editor.finish) void commitRename(editor);
  }

  async function commitRename(editor) {
    if (!editor || renamingItem !== editor) return;
    if (!editor.token || editor.composing) {
      editor.finish = true;
      return;
    }
    const { input, key, boxId, parsePath, token, stem } = editor;
    const next = input.value;
    cancelRename();
    if (next === stem) return;
    const selection = selectedKeys;
    savingRename = true;
    const result = await api.renameItem(key, boxId, next, parsePath, token).catch(() => null);
    if (result?.state) applyFullState(result.state, { suppressAnim: true });
    savingRename = false;
    if (result?.ok && selection === selectedKeys && result.key && iconFor(result.key)) {
      // 主进程可能先推送换键后的清单。保留期间用户主动改选的目标。
      setSelection(new Set([result.key]), boxId, false);
    } else if (!currentBoxId && !selectedKeys.size && !editingBoxId) {
      api.focusWindow(false);
    }
    if (!result?.ok) {
      const reason = result?.reason;
      showNotice(reason === 'exists' ? 'tray.renameExists'
        : ['invalid', 'empty', 'dot', 'char', 'reserved', 'trail', 'long'].includes(reason) ? 'tray.renameInvalid'
        : !result || ['check', 'storage', 'uncertain'].includes(reason) ? 'tray.checkRename'
        : 'tray.rename');
    }
  }

  function scheduleRename(readSource, boxId) {
    const selection = selectedKeys;
    pendingRename = window.setTimeout(() => {
      pendingRename = 0;
      if (selection === selectedKeys && !cancelPointer) void beginRename(readSource(), boxId);
    }, doubleClickMs);
  }

  /* ============ 统一拖拽图标（桌面散落 / 盒内调序 / 跨盒 / 拖回桌面） ============ */
  function bindItemDrag(el, itemKey) {
    el.addEventListener('pointerdown', (e) => {
      cancelPendingRename();
      if (e.button !== 0) return;
      e.stopPropagation();
      if (renamingItem) return;
      closePopups(true);
      const quick = lastClick?.key === itemKey && e.timeStamp - lastClick.time <= doubleClickMs;
      const canRename = !quick && !e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey &&
        selectedKeys.size === 1 && selectedKeys.has(itemKey) && e.target.closest('.desk-name, .ico-label');
      const sourceBoxId = el.dataset.boxId || null;
      const readSource = () => sourceBoxId ? findBoxItem(sourceBoxId, itemKey) : domDeskMap.get(itemKey)?.item;
      const item = readSource();
      if (!item) return;
      // 文件监视器会原位刷新节点、替换项目对象。复用最新坐标，换路径或换盒则丢弃旧手势。
      const currentSource = () => {
        const latest = readSource();
        return gesture === token && iconFor(itemKey) === el && latest?.parsePath === item.parsePath ? latest : null;
      };
      const pointerId = e.pointerId;
      const startX = e.clientX;
      const startY = e.clientY;
      const origRect = el.getBoundingClientRect();
      let moved = false;
      let ghost = null;
      let probeTimer = 0;
      let probing = false;
      let dirty = false;

      // 不常驻轮询、不为每个 pointermove 排队。只在图标移动时探测，一次最多一个在途请求。
      async function probe(recheck = false) {
        probeTimer = 0;
        if (cancelPointer !== cancel || !dirty || probing || item.isVirtual) return;
        probing = true;
        dirty = false;
        const target = await api.dragTarget().catch(() => null);
        probing = false;
        if (cancelPointer !== cancel) return;
        if (target !== 'external') {
          if (dirty) probeTimer = window.setTimeout(probe, 32);
          return;
        }
        // 探测期间若已移动，再核对一次。连续跨窗移动也不必等鼠标停稳，交接时原生会复核物理指针。
        if (dirty && !recheck) return probe(true);
        const source = currentSource();
        cancel(); // 先还原源图、捕获和穿透区域，再让系统接管。
        if (!source || source.isVirtual) return;
        nativeFileDrags.add(token);
        try {
          const result = await api.dragFile(itemKey, sourceBoxId).catch(() => null);
          if (currentSource() && !result?.copied && result?.outcome !== 'cancel') {
            if (result?.outcome === 'refused' || result?.outcome === 'timeout') showNotice('tray.dragRefused');
            else if (result?.outcome === 'start') showNotice('tray.dragTooQuick');
            else showNotice('tray.dragUnavailable');
          }
        } finally { nativeFileDrags.delete(token); }
      }

      const onMove = (ev) => {
        if (ev.pointerId !== pointerId) return;
        if (ev.pointerType === 'mouse' && ev.buttons === 0) { cancel(); return; }
        if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 6) return;
        if (!moved) {
          moved = true;
          activeDrag = true;
          syncStageShape();
          ghost = document.createElement('div');
          ghost.className = 'drag-ghost';
          // 先保留焦点，切成不可聚焦会让 Windows 在拖到一半时发来失焦。
          if (currentBoxId || selectedKeys.size) setSelection(new Set([itemKey]), sourceBoxId, false);
          if (item.iconUrl) {
            const img = document.createElement('img');
            img.src = item.iconUrl;
            img.alt = '';
            ghost.appendChild(img);
          } else {
            const fb = document.createElement('div');
            fb.className = 'ico-fallback';
            ghost.appendChild(fb);
          }
          const lbl = document.createElement('span');
          lbl.textContent = item.name || '';
          ghost.appendChild(lbl);
          stage.appendChild(ghost);
          el.style.opacity = '.4';
        }
        ghost.style.left = `${ev.clientX}px`;
        ghost.style.top = `${ev.clientY}px`;
        dirty = true;
        if (!probeTimer && !probing && !item.isVirtual) {
          if (!dragPreview) void probe();
          else probeTimer = window.setTimeout(probe, 32);
        }
        const hit = hitTestBoxAndSlot(ev.clientX, ev.clientY, item.key);
        domBoxMap.forEach((bEl, bId) => {
          bEl.classList.toggle('is-drop-target', !!(hit && hit.box.id === bId && bId !== sourceBoxId));
          bEl.classList.toggle('is-pull-hint', !!(sourceBoxId === bId && !hit));
        });
        dragPreview = hit
          ? { boxId: hit.box.id, sourceBoxId, itemKey: item.key, slotIdx: hit.slotIdx }
          : { boxId: null, sourceBoxId, itemKey: item.key, slotIdx: -1 };
        wakePhysics();
      };

      const finish = async (ev, cancelled) => {
        if (probeTimer) window.clearTimeout(probeTimer);
        if (ghost) ghost.remove();
        el.style.opacity = '';
        domBoxMap.forEach((bEl) => bEl.classList.remove('is-drop-target', 'is-pull-hint'));
        dragPreview = null;

        if (!moved) {
          if (!cancelled && currentSource()) {
            lastClick = { key: itemKey, time: e.timeStamp };
            selectItem(itemKey, sourceBoxId, e.ctrlKey);
            if (canRename && !item.isVirtual && !ev.ctrlKey && !ev.shiftKey && !ev.altKey && !ev.metaKey) {
              scheduleRename(currentSource, sourceBoxId);
            }
          }
          return;
        }
        if (cancelled) return;

        // 快速滑出就松手时，移动探测可能还没返回。只允许在确认命中桌面时执行原来的入盒、出盒和改坐标。
        const pos = { x: origin.x + ev.clientX, y: origin.y + ev.clientY };
        const target = await api.dragTarget(pos).catch(() => null);
        const latest = currentSource();
        if (!latest || origin.x + ev.clientX !== pos.x || origin.y + ev.clientY !== pos.y) return;
        if (target !== 'desktop') {
          showNotice(target === 'external' ? 'tray.dragTooQuick' : 'tray.dragUnavailable');
          return;
        }
        const hit = hitTestBoxAndSlot(ev.clientX, ev.clientY, item.key);
        if (hit) {
          const targetBox = hit.box;
          const bArea = domBoxMap.get(targetBox.id).querySelector('.box-physics-area').getBoundingClientRect();
          physMap.set(item.key, {
            key: item.key,
            x: ev.clientX - bArea.left - 40,
            y: ev.clientY - bArea.top - 42,
            vx: 0, vy: 0, rot: -10, vrot: 0, sx: 1.24, sy: 0.8,
          });
          spawnDropSparks(ev.clientX, ev.clientY);
          try {
            const saved = await api.putItem(targetBox.id, latest, hit.slotIdx);
            if (saved && saved.ok && saved.state) {
              applyFullState(saved.state, { suppressAnim: true });
              if (selectedKeys.has(itemKey)) setSelection(new Set([itemKey]), targetBox.id, false);
              const bEl = domBoxMap.get(targetBox.id);
              playBoxAnim(bEl, saved.expanded ? 'is-jelly-grow' : 'is-catching');
            } else {
              if (saved?.reason !== 'storage') showNotice('tray.put');
              syncStageShape();
            }
          } catch {
            showNotice('tray.put');
            syncStageShape();
          }
        } else {
          const pos = { x: Math.round(origin.x + ev.clientX - 39), y: Math.round(origin.y + ev.clientY - 38) };
          if (sourceBoxId) {
            spawnPopRing(origRect.left + origRect.width / 2, origRect.top + origRect.height / 2);
            spawnDropSparks(origRect.left + origRect.width / 2, origRect.top + origRect.height / 2);
            try {
              const res = await api.removeItem(sourceBoxId, item.key, pos);
              if (res && res.ok && res.state) {
                applyFullState(res.state, { suppressAnim: true });
                if (selectedKeys.has(itemKey)) setSelection(new Set([itemKey]), null, false);
              } else {
                if (res?.reason !== 'storage') showNotice('tray.remove');
                syncStageShape();
              }
            } catch {
              showNotice('tray.remove');
              syncStageShape();
            }
          } else {
            latest.x = pos.x;
            latest.y = pos.y;
            el.style.left = `${pos.x - origin.x}px`;
            el.style.top = `${pos.y - origin.y}px`;
            // 异步核验前已恢复旧穿透区域。同步更新可见和命中区域，否则新位置会被裁掉。
            syncStageShape(true);
            api.moveLoose(itemKey, pos.x, pos.y);
          }
        }
      };

      const cancel = trackPointer(e, onMove, finish);
      const token = gesture;
    });
  }

  /* ============ M × N 整数格磁吸缩放 ============ */
  function bindBoxResize(handle, boxEl, boxId) {
    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const box = findBox(boxId);
      if (!box) return;
      e.stopPropagation();
      closePopups(true);
      const pointerId = e.pointerId;
      const startX = e.clientX;
      const startY = e.clientY;
      const startSize = glassSize(box);
      const badge = boxEl.querySelector('.grid-badge');
      const itemCount = box.items.length;
      let lastBumpAt = 0;
      gridSize(badge, box);
      boxEl.classList.add('is-resizing');

      const curArea = workAreaFor(box);
      const limits = {
        maxCols: Math.max(2, Math.floor((curArea.x + curArea.width - box.x - 16 - GLASS.padX * 2) / GLASS.cellW)),
        maxRows: Math.max(2, Math.floor((curArea.y + curArea.height - box.y - 48 - GLASS.topBar - GLASS.padBot) / GLASS.cellH)),
      };

      const onMove = (ev) => {
        if (ev.pointerId !== pointerId) return;
        wakePhysics();
        const raw = { width: startSize.width + (ev.clientX - startX), height: startSize.height + (ev.clientY - startY) };
        const snapped = snapSize({ cols: box.cols, rows: box.rows }, raw, limits, itemCount);
        if (!snapped.ok) {
          minSlots(badge, snapped.minSlots);
          const now = performance.now();
          if (now - lastBumpAt > 260) {
            lastBumpAt = now;
            playBoxAnim(boxEl, 'is-limit-bump');
          }
          return;
        }
        if (badge.classList.contains('is-warn')) gridSize(badge, box);
        if (snapped.cols !== box.cols || snapped.rows !== box.rows) {
          box.cols = snapped.cols;
          box.rows = snapped.rows;
          const nextSize = glassSize(box);
          boxEl.style.width = `${nextSize.width}px`;
          boxEl.style.height = `${nextSize.height}px`;
          gridSize(badge, box);
          playBoxAnim(boxEl, snapped.grew ? 'is-jelly-grow' : 'is-jelly-shrink');
          void api.updateBox(box.id, { cols: box.cols, rows: box.rows });
        }
      };

      const onEnd = () => {
        gridSize(badge, box);
        boxEl.classList.remove('is-resizing');
      };
      trackPointer(e, onMove, onEnd);
      activeDrag = true;
      syncStageShape();
    });
  }

  /* ============ 拖动盒子本体：纯 DOM 60fps 丝滑跟手 + 惯性冲量 ============ */
  function bindBoxMove(handle, boxEl, boxId) {
    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('button, .tear-confirm-slip')) return;
      const box = findBox(boxId);
      if (!box) return;
      e.stopPropagation();
      closePopups(true);
      const pointerId = e.pointerId;
      const startX = e.clientX;
      const startY = e.clientY;
      const origX = box.x;
      const origY = box.y;
      let moved = false;
      let prevX = origX;
      let prevY = origY;
      let prevVx = 0;
      let prevVy = 0;
      const bp = boxPhysMap.get(box.id);
      const size = glassSize(box);

      const onMove = (ev) => {
        if (ev.pointerId !== pointerId) return;
        if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 4) return;
        if (!moved) {
          moved = true;
          activeDrag = true;
          syncStageShape();
          bp.dragging = true;
          boxEl.classList.remove(...GLASS_ANIMS);
          boxEl.classList.add('is-grabbed');
        }
        const nx = Math.max(origin.x + 8, Math.min(origin.x + stage.clientWidth - size.width - 8, origX + (ev.clientX - startX)));
        const ny = Math.max(origin.y + 24, Math.min(origin.y + stage.clientHeight - size.height - 16, origY + (ev.clientY - startY)));
        const vx = nx - prevX;
        const vy = ny - prevY;
        const dvx = vx - prevVx;
        const dvy = vy - prevVy;
        prevX = nx; prevY = ny; prevVx = vx; prevVy = vy;
        box.x = nx;
        box.y = ny;
        boxEl.style.left = `${nx - origin.x}px`;
        boxEl.style.top = `${ny - origin.y}px`;
        if (!calmQuery.matches) {
          const fakeWorld = {
            chaos: bp.chaos,
            items: box.items.map((it) => physMap.get(it.key)).filter(Boolean),
            heldKey: null,
            crest: crestPhysMap.get(box.id),
          };
          injectImpulse(fakeWorld, vx * 0.55 + dvx * 0.9, vy * 0.55 + dvy * 0.9);
          bp.chaos = fakeWorld.chaos;
          wakePhysics();
        }
      };

      const onEnd = (_ev, cancelled) => {
        bp.dragging = false;
        boxEl.classList.remove('is-grabbed');
        if (!moved && !cancelled) setSelection(new Set(), boxId);
        if (moved) {
          playBoxAnim(boxEl, 'is-drop-bounce');
          void api.updateBox(box.id, { x: Math.round(box.x), y: Math.round(box.y) });
        }
      };
      trackPointer(e, onMove, onEnd);
    });
  }

  function extractDroppedTargets(dt) {
    const paths = [];
    const urls = [];
    const pushPath = (p) => { if (p && !paths.includes(p)) paths.push(p); };
    const pushUrl = (u) => { if (u && !urls.includes(u)) urls.push(u); };
    if (dt && dt.files) {
      for (const file of dt.files) {
        const found = api.filePath(file);
        if (found) pushPath(found);
      }
    }
    const consumeLine = (raw) => {
      const s = (raw || '').trim();
      if (!s || s[0] === '#') return;
      if (/^file:\/\//i.test(s)) {
        try {
          const parsed = new URL(s);
          let pathname = decodeURIComponent(parsed.pathname || '');
          if (/^\/[a-zA-Z]:/.test(pathname)) pathname = pathname.slice(1);
          if (parsed.host) pathname = `\\\\${parsed.host}${pathname}`;
          pathname = pathname.replace(/\//g, '\\');
          if (pathname) pushPath(pathname);
        } catch {}
        return;
      }
      if (/^https?:\/\//i.test(s)) pushUrl(s);
      else if (/^(?:[a-zA-Z]:[\\/]|\\\\)/.test(s)) pushPath(s);
    };
    if (dt && typeof dt.getData === 'function') {
      const uri = dt.getData('text/uri-list');
      if (uri) uri.split(/\r?\n/).forEach(consumeLine);
      if (!paths.length && !urls.length) {
        const plain = dt.getData('text/plain');
        if (plain) plain.split(/\r?\n/).forEach(consumeLine);
      }
    }
    return { paths, urls };
  }

  function bindExternalDrop(boxEl, boxId) {
    boxEl.addEventListener('dragover', (e) => {
      e.preventDefault();
      if (nativeFileDrags.size) { e.dataTransfer.dropEffect = 'none'; return; }
      boxEl.classList.add('is-drop-target');
    });
    boxEl.addEventListener('dragleave', () => boxEl.classList.remove('is-drop-target'));
    boxEl.addEventListener('drop', async (e) => {
      e.preventDefault();
      boxEl.classList.remove('is-drop-target');
      if (nativeFileDrags.size) return;
      const box = findBox(boxId);
      if (!box) return;
      const { paths, urls } = extractDroppedTargets(e.dataTransfer);
      if (!paths.length && !urls.length) return;
      spawnDropSparks(e.clientX, e.clientY);
      try {
        const res = await api.dropExternal(box.id, { paths, urls });
        if (res && res.ok && res.state) {
          applyFullState(res.state, { suppressAnim: true });
          playBoxAnim(domBoxMap.get(box.id), 'is-catching');
        } else if (res?.reason !== 'storage' && !(res?.createdShortcuts?.length && res.added === 0)) {
          showNotice('tray.drop');
        }
      } catch {
        showNotice('tray.drop');
      }
    });
  }

  /* ============ 解除盒子二次确认 + 气泡破开 ============ */
  function handleTearClick(box, boxEl) {
    if (armedTearBoxId === box.id) {
      clearArmedTear();
      void dissolveBox(box, boxEl);
      return;
    }
    closePopups(true);
    armedTearBoxId = box.id;
    boxEl.classList.add('is-armed-tear');
    syncStageShape();
    const slip = document.createElement('button');
    slip.type = 'button';
    slip.className = 'tear-confirm-slip';
    bindWord(slip, 'tray.confirm');
    bindWord(slip, 'tray.confirmLabel', 'aria-label');
    slip.addEventListener('pointerdown', (e) => e.stopPropagation());
    slip.addEventListener('click', (e) => {
      e.stopPropagation();
      clearArmedTear();
      void dissolveBox(box, boxEl);
    });
    boxEl.appendChild(slip);
    armedTimer = window.setTimeout(() => {
      clearArmedTear();
      syncStageShape();
    }, 3500);
  }

  async function dissolveBox(box, boxEl) {
    if (dissolvingIds.has(box.id)) return;
    dissolvingIds.add(box.id);
    const boxRect = boxEl.getBoundingClientRect();
    if (!calmQuery.matches) boxEl.classList.add('is-bubble-pop');

    if (!calmQuery.matches) {
      window.setTimeout(() => {
        const cx = boxRect.left + boxRect.width / 2;
        const cy = boxRect.top + boxRect.height / 2;
        spawnPopRing(cx, cy);
        for (let k = 0; k < 12; k += 1) {
          const ang = (Math.PI * 2 * k) / 12 + (Math.random() - 0.5) * 0.25;
          const dist = 56 + Math.random() * 62;
          const sz = k % 2 === 0 ? (18 + Math.random() * 10) : (14 + Math.random() * 8);
          const imgName = k % 2 === 0 ? FX.bubble[k % FX.bubble.length] : FX.drop[k % FX.drop.length];
          const b = document.createElement('img');
          b.className = 'bubble-drop';
          b.src = art(imgName);
          b.alt = '';
          b.style.width = `${sz}px`;
          b.style.height = `${sz}px`;
          b.style.left = `${cx + Math.cos(ang) * (boxRect.width * 0.36) - sz / 2}px`;
          b.style.top = `${cy + Math.sin(ang) * (boxRect.height * 0.32) - sz / 2}px`;
          b.style.setProperty('--dx', `${(Math.cos(ang) * dist).toFixed(0)}px`);
          b.style.setProperty('--dy', `${(Math.sin(ang) * dist).toFixed(0)}px`);
          b.style.setProperty('--rot', `${((Math.random() - 0.5) * 60).toFixed(0)}deg`);
          stage.appendChild(b);
          window.setTimeout(() => b.remove(), 600);
        }
      }, 180);
    }

    window.setTimeout(async () => {
      dissolvingIds.delete(box.id);
      boxPhysMap.delete(box.id);
      crestPhysMap.delete(box.id);
      try {
        const res = await api.dissolveBox(box.id);
        if (res?.state) {
          if (!res.ok) boxEl.classList.remove('is-bubble-pop');
          applyFullState(res.state);
        } else if (!res?.ok) {
          boxEl.classList.remove('is-bubble-pop');
        }
        if (!res?.ok && res?.reason !== 'storage') showNotice('tray.dissolve');
      } catch {
        boxEl.classList.remove('is-bubble-pop');
        showNotice('tray.dissolve');
      } finally {
        syncStageShape();
      }
    }, calmQuery.matches ? 40 : 540);
  }

  /* ============ 统一状态同步与全屏命中管理 ============ */
  function showNotice(id, count) {
    stage.querySelector('.storage-slip')?.remove();
    const slip = document.createElement('div');
    slip.className = 'storage-slip';
    slip.setAttribute('role', 'alert');
    slip.dataset.notice = id;
    if (count !== undefined) slip.dataset.count = String(count);
    slip.textContent = NotePair.t(id, { count });
    slip.style.left = (workArea.x - origin.x + workArea.width / 2) + 'px';
    slip.style.setProperty('--work-width', workArea.width + 'px');
    slip.style.top = (workArea.y - origin.y + 32) + 'px';
    stage.appendChild(slip);
    syncStageShape();
    window.setTimeout(() => { slip.remove(); syncStageShape(); }, 6000);
  }

  function applyFullState(data, opts) {
    if (!data) return;
    if (Number.isFinite(data.stateSeq)) {
      if (data.stateSeq < lastStateSeq) return;
      lastStateSeq = data.stateSeq;
    }
    if (Number.isFinite(data.doubleClickMs) && data.doubleClickMs > 0) doubleClickMs = data.doubleClickMs;
    if (data.origin) origin = data.origin;
    if (data.workArea) workArea = data.workArea;
    if (Array.isArray(data.workAreas) && data.workAreas.length) workAreas = data.workAreas;
    else if (data.workArea) workAreas = [data.workArea];
    if (data.artBaseUrl) artBase = data.artBaseUrl;
    boxes = Array.isArray(data.boxes) ? data.boxes : [];
    looseItems = Array.isArray(data.loose) ? data.loose : [];
    if (renamingItem) {
      const { key, boxId, parsePath } = renamingItem;
      const source = boxId ? findBoxItem(boxId, key) : looseItems.find(it => it.key === key);
      if (!source || source.isVirtual || source.parsePath !== parsePath) cancelRename();
    }
    syncDom();
    if (currentBoxId || selectedKeys.size) {
      // 文件监视器也会推送原位刷新，别把它误判为用户另选了目标盒。
      setSelection(selectedKeys, currentBoxId, false);
      if (!currentBoxId && !selectedKeys.size && !editingBoxId && !savingRename) api.focusWindow(false);
    }
    if (data.notice) showNotice(window.trayNoticeId(data.notice));
    if ((!opts || !opts.suppressAnim) && data.spawn && data.spawn.token && data.spawn.token !== lastSpawnToken) {
      lastSpawnToken = data.spawn.token;
      const boxEl = domBoxMap.get(data.spawn.id);
      const box = boxes.find((b) => b.id === data.spawn.id);
      if (boxEl && box && !calmQuery.matches) {
        playBoxAnim(boxEl, 'is-jelly-grow');
        const icoEl = boxEl.querySelector('.box-big-ico');
        if (icoEl) {
          icoEl.classList.add('is-punching');
          icoEl.addEventListener('animationend', () => icoEl.classList.remove('is-punching'), { once: true });
        }
        renderTitleChars(boxEl.querySelector('.box-title-wrap'), box, true);
        const r = boxEl.getBoundingClientRect();
        spawnDropSparks(r.left + 48, r.top + 10);
      }
    }
    syncStageShape(true);
    wakePhysics();
  }

  async function pasteInBox(boxId) {
    if (pasting) return;
    pasting = true;
    const atStart = selectedKeys;
    try {
      const result = await api.pasteItems(boxId);
      if (!result?.ok) {
        const notes = {
          empty: 'tray.pasteEmpty',
          busy: 'tray.pasteBusy',
          missing: 'tray.pasteMissing',
          clipboard: 'tray.pasteClipboard',
          unfiled: 'tray.pasteUnfiled',
          copy: 'tray.pasteCopy',
        };
        showNotice(Object.hasOwn(notes, result?.reason) ? notes[result.reason] : 'tray.paste');
        return;
      }
      const keepFocus = currentBoxId === boxId && selectedKeys === atStart;
      applyFullState(result.state, { suppressAnim: true });
      if (keepFocus) setSelection(new Set(result.keys), boxId, false);
      const el = domBoxMap.get(boxId);
      if (el) playBoxAnim(el, result.expanded ? 'is-jelly-grow' : 'is-catching');
      if (result.failed) showNotice(result.failed === 1 ? 'tray.pasteOne' : 'tray.pasteMany', result.failed);
    } catch {
      showNotice('tray.paste');
    } finally {
      pasting = false;
    }
  }

  // 盒子和图标的按下事件会停止冒泡，捕获阶段统一结束上一次单击或编辑。
  document.addEventListener('pointerdown', (e) => {
    cancelPendingRename();
    if (renamingItem && !e.target.closest('.desk-editor')) void commitRename(renamingItem);
  }, true);
  document.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.desk-icon, .phys-item, .customize-panel, .tear-confirm-slip, .js-edit, .js-tear')) return;
    closePopups(true);
    clearSelection();
  });
  window.addEventListener('keydown', async (e) => {
    cancelPendingRename();
    if (e.key === 'Escape') {
      ++gesture;
      cancelPointer?.();
      if (renamingItem) {
        cancelRename();
        return;
      }
      closePopups(true);
      clearSelection();
      return;
    }
    const active = document.activeElement;
    if (renamingItem || editingBoxId || cancelPointer || e.isComposing || e.defaultPrevented ||
        active?.tagName === 'INPUT' || active?.tagName === 'TEXTAREA' || active?.isContentEditable) return;
    if (e.key === 'F2' && !e.repeat && !e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey && selectedKeys.size === 1) {
      e.preventDefault();
      const [key] = selectedKeys;
      const boxId = iconFor(key)?.dataset.boxId || null;
      const target = boxId ? findBoxItem(boxId, key) : domDeskMap.get(key)?.item;
      await beginRename(target, boxId);
      return;
    }
    if (e.ctrlKey && !e.altKey && !e.shiftKey) {
      const key = e.key.toLowerCase();
      if (key === 'a' && (currentBoxId || selectedKeys.size)) {
        e.preventDefault();
        const items = currentBoxId ? findBox(currentBoxId)?.items : looseItems;
        if (items && !e.repeat) setSelection(new Set(items.map(it => it.key)), currentBoxId);
      } else if (key === 'c' && selectedKeys.size) {
        e.preventDefault();
        if (e.repeat) return;
        const result = await api.copyItems([...selectedKeys]).catch(() => null);
        if (!result?.ok) showNotice(result?.reason === 'selection' ? 'tray.selection' : 'tray.copy');
      } else if (key === 'v' && currentBoxId) {
        e.preventDefault();
        if (!e.repeat) await pasteInBox(currentBoxId);
      }
      return;
    }
    if (e.key === 'Delete' && !e.repeat && selectedKeys.size) {
      if (selectedKeys.size > 1) {
        showNotice('tray.deleteOne');
        return;
      }
      const [key] = selectedKeys;
      const targetEl = iconFor(key);
      const boxId = targetEl?.dataset.boxId || null;
      const target = boxId ? findBoxItem(boxId, key) : domDeskMap.get(key)?.item;
      if (!target || target.isVirtual) return;
      const rect = targetEl ? targetEl.getBoundingClientRect() : null;
      const res = await api.deleteItem(target.parsePath, key, boxId).catch(() => null);
      if (res && res.ok && res.state) {
        if (rect && !calmQuery.matches) {
          const cx = rect.left + rect.width / 2;
          const cy = rect.top + rect.height / 2;
          spawnPopRing(cx, cy);
          spawnDropSparks(cx, cy);
        }
        if (selectedKeys.has(key)) clearSelection();
        applyFullState(res.state, { suppressAnim: true });
        if (boxId) playBoxAnim(domBoxMap.get(boxId), 'is-catching');
      } else if (!res?.ok && !res?.recycled) {
        // 已删除但收纳关系未保存时，主进程另发专用通知。未知结果不能断言文件还在。
        const untouched = ['virtual', 'not-desktop', 'selection', 'unsupported', 'busy', 'recycle 0'];
        showNotice(untouched.includes(res?.reason) ? 'tray.notDeleted' : 'tray.checkDelete');
      }
    }
  });

  window.addEventListener('pagehide', cancelRename);
  api.onBlur(() => {
    ++gesture;
    cancelPointer?.();
    cancelPendingRename();
    if (renamingItem) return;
    closePopups(true);
    clearSelection();
  });
  api.onState((data) => applyFullState(data));
  api.getState().then((res) => {
    if (res && res.ok) {
      applyFullState(res);
      api.stageReady();
    }
  });
})();
