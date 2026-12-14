// 统一桌面舞台：单扇全屏透明窗口承接全部收纳盒、盒外散落图标、跟手浮卡、60fps 物理与手绘特效。
(() => {
  const api = window.trayStageApi;
  const physics = window.trayBoxPhysics;
  const { GLASS, COLORS, THEME_ICONS, FX, MARKS, glassSize, artHref, slotCoords, snapSize, pickPanelSide, createCrest, createItem, stepWorld, swipeAt, crestWave, injectImpulse } = physics;

  const calmQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const stage = document.getElementById('stage');
  const deskLayer = document.getElementById('deskIcons');
  const boxesLayer = document.getElementById('boxesLayer');

  let origin = { x: 0, y: 0 };
  let workArea = { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight };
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
  let editPanelSide = 'left';
  let armedTearBoxId = null;
  let armedTimer = 0;
  let activeDrag = false;
  let dissolvingIds = new Set();
  let passing = true;
  let lastSpawnToken = 0;
  let lastCaughtToken = 0;
  let titleTimer = 0;

  function art(file) {
    return artHref(artBase, file);
  }
  function projIconSvg(name) {
    return `<svg class="ink" viewBox="0 0 24 24" aria-hidden="true">${MARKS[name]}</svg>`;
  }
  function bigIconImg(id) {
    const found = THEME_ICONS.find((t) => t.id === id) || THEME_ICONS[1];
    return `<img src="${art(found.file)}" alt="" draggable="false">`;
  }

  function setPass(ignore) {
    const next = ignore === true;
    if (next === passing) return;
    passing = next;
    api.setMousePass(next);
  }

  function updatePassAt(clientX, clientY) {
    if (activeDrag || editingBoxId || armedTearBoxId) {
      setPass(false);
      return;
    }
    const hit = document.elementFromPoint(clientX, clientY);
    setPass(!(hit && hit.closest('.glass-box, .desk-icon, .customize-panel, .tear-confirm-slip')));
  }

  const GLASS_ANIMS = ['is-drop-bounce', 'is-jelly-grow', 'is-jelly-shrink', 'is-catching', 'is-limit-bump'];
  function playBoxAnim(boxEl, cls) {
    if (!boxEl || calmQuery.matches) return;
    boxEl.classList.remove(...GLASS_ANIMS);
    void boxEl.offsetWidth;
    boxEl.classList.add(cls);
    boxEl.addEventListener('animationend', () => boxEl.classList.remove(cls), { once: true });
  }

  function clearArmedTear() {
    armedTearBoxId = null;
    if (armedTimer) { window.clearTimeout(armedTimer); armedTimer = 0; }
    stage.querySelectorAll('.tear-confirm-slip').forEach((n) => n.remove());
    stage.querySelectorAll('.glass-box.is-armed-tear').forEach((n) => n.classList.remove('is-armed-tear'));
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
    if (editingBoxId || hadPanel) api.focusWindow(false);
    editingBoxId = null;
    clearArmedTear();
  }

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
        <button type="button" class="ink-button js-edit" title="美化主题名、柔和玻璃色与主题大图标">${projIconSvg('more')}</button>
        <button type="button" class="ink-button js-tear" title="解除盒子">${projIconSvg('tear')}</button>
      </div>
    `;
    const area = document.createElement('div');
    area.className = 'box-physics-area';
    const badge = document.createElement('div');
    badge.className = 'grid-badge';
    badge.textContent = `${box.cols} × ${box.rows}`;
    const resizeHandle = document.createElement('div');
    resizeHandle.className = 'box-resize';
    resizeHandle.title = '按图标整数格拉伸';
    resizeHandle.innerHTML = projIconSvg('resize');

    el.append(sweepWrap, topBar, area, badge, resizeHandle);
    const titleWrap = topBar.querySelector('.box-title-wrap');
    const bigIcoEl = topBar.querySelector('.box-big-ico');
    renderTitleChars(titleWrap, box, false);

    bindContinuousAreaSwipe(area, box.id);
    bindCrestHoverWave(topBar, el, box.id);
    bindBoxMove(topBar, el, box.id);
    bindBoxResize(resizeHandle, el, box.id);
    bindExternalDrop(el, box.id);

    topBar.querySelector('.js-edit').addEventListener('click', (e) => {
      e.stopPropagation();
      clearArmedTear();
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
        const bp = boxPhysMap.get(box.id);
        if (!bp || !bp.dragging) {
          rec.el.style.left = `${box.x - origin.x}px`;
          rec.el.style.top = `${box.y - origin.y}px`;
        }
        if (!rec.el.classList.contains('is-resizing')) {
          const size = glassSize(box);
          rec.el.style.width = `${size.width}px`;
          rec.el.style.height = `${size.height}px`;
          rec.badge.textContent = `${box.cols} × ${box.rows}`;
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
          tip.textContent = '把桌面图标拖进来';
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

  /* ============ 60fps 统一物理循环 ============ */
  function stepPhysics(now) {
    const calm = calmQuery.matches;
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
        lastBonkAt: bp.lastBonkAt || 0,
      };
      const result = stepWorld(world, box, now);
      bp.chaos = world.chaos;
      bp.lastBonkAt = world.lastBonkAt;

      for (const it of box.items) {
        if (it.key === heldInBox) continue;
        const p = physMap.get(it.key);
        const cell = domItemMap.get(it.key);
        if (p && cell) {
          cell.style.transform = `translate3d(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px, 0) rotate(${p.rot.toFixed(1)}deg) scale(${p.sx.toFixed(3)}, ${p.sy.toFixed(3)})`;
        }
      }

      if (!calm && result.bonks.length) {
        const ar = area.getBoundingClientRect();
        result.bonks.forEach((bk) => spawnBonk(ar.left + bk.x, ar.top + bk.y));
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
    window.requestAnimationFrame(stepPhysics);
  }

  function bindContinuousAreaSwipe(area, boxId) {
    let last = null;
    area.addEventListener('pointermove', (e) => {
      if (dragPreview || calmQuery.matches) { last = null; return; }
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
          crestWave(cp, t.key, vx, now);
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

  /* ============ 统一拖拽图标（桌面散落 / 盒内调序 / 跨盒 / 拖回桌面） ============ */
  function bindItemDrag(el, itemKey) {
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      closePopups(true);
      const sourceBoxId = el.dataset.boxId || null;
      const item = sourceBoxId ? findBoxItem(sourceBoxId, itemKey) : (domDeskMap.get(itemKey)?.item || null);
      if (!item) return;
      const pointerId = e.pointerId;
      const startX = e.clientX;
      const startY = e.clientY;
      const origRect = el.getBoundingClientRect();
      let moved = false;
      let ghost = null;
      activeDrag = true;
      setPass(false);
      try { el.setPointerCapture(pointerId); } catch {}

      const onMove = (ev) => {
        if (ev.pointerId !== pointerId) return;
        if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 6) return;
        if (!moved) {
          moved = true;
          ghost = document.createElement('div');
          ghost.className = 'drag-ghost';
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
          el.style.opacity = sourceBoxId ? '0' : '.22';
        }
        ghost.style.left = `${ev.clientX}px`;
        ghost.style.top = `${ev.clientY}px`;
        const hit = hitTestBoxAndSlot(ev.clientX, ev.clientY, item.key);
        domBoxMap.forEach((bEl, bId) => {
          bEl.classList.toggle('is-drop-target', !!(hit && hit.box.id === bId && bId !== sourceBoxId));
          bEl.classList.toggle('is-pull-hint', !!(sourceBoxId === bId && !hit));
        });
        dragPreview = hit
          ? { boxId: hit.box.id, sourceBoxId, itemKey: item.key, slotIdx: hit.slotIdx }
          : { boxId: null, sourceBoxId, itemKey: item.key, slotIdx: -1 };
      };

      const finish = async (ev, cancelled) => {
        if (ev.pointerId !== pointerId) return;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onCancel);
        try { el.releasePointerCapture(pointerId); } catch {}
        activeDrag = false;
        if (ghost) ghost.remove();
        domBoxMap.forEach((bEl) => bEl.classList.remove('is-drop-target', 'is-pull-hint'));
        dragPreview = null;

        if (!moved) {
          el.style.opacity = '';
          if (!cancelled && sourceBoxId) {
            spawnPopRing(origRect.left + origRect.width / 2, origRect.top + origRect.height / 2);
            const p = physMap.get(item.key);
            if (p && !calmQuery.matches) { p.sx = 1.18; p.sy = 0.84; p.vy = -2.4; }
            el.classList.add('is-pressed');
            window.setTimeout(() => el.classList.remove('is-pressed'), 300);
            api.launchItem(item.parsePath);
          } else if (!cancelled && !sourceBoxId) {
            stage.querySelectorAll('.desk-icon.is-selected').forEach((n) => n.classList.remove('is-selected'));
            el.classList.add('is-selected');
          }
          updatePassAt(ev.clientX, ev.clientY);
          return;
        }
        if (cancelled) {
          el.style.opacity = '';
          updatePassAt(ev.clientX, ev.clientY);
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
          const saved = await api.putItem(targetBox.id, item, hit.slotIdx);
          if (saved && saved.ok && saved.state) {
            applyFullState(saved.state, { suppressAnim: true });
            const bEl = domBoxMap.get(targetBox.id);
            playBoxAnim(bEl, saved.expanded ? 'is-jelly-grow' : 'is-catching');
          } else {
            el.style.opacity = '';
          }
        } else {
          const pos = { x: Math.round(origin.x + ev.clientX - 39), y: Math.round(origin.y + ev.clientY - 38) };
          if (sourceBoxId) {
            spawnPopRing(origRect.left + origRect.width / 2, origRect.top + origRect.height / 2);
            spawnDropSparks(origRect.left + origRect.width / 2, origRect.top + origRect.height / 2);
            const res = await api.removeItem(sourceBoxId, item.key, pos);
            if (res && res.ok && res.state) applyFullState(res.state, { suppressAnim: true });
            else el.style.opacity = '';
          } else {
            el.style.opacity = '';
            item.x = pos.x;
            item.y = pos.y;
            el.style.left = `${pos.x - origin.x}px`;
            el.style.top = `${pos.y - origin.y}px`;
            api.moveLoose(item.key, pos.x, pos.y);
          }
        }
        updatePassAt(ev.clientX, ev.clientY);
      };

      const onUp = (ev) => void finish(ev, false);
      const onCancel = (ev) => void finish(ev, true);
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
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
      activeDrag = true;
      setPass(false);
      badge.textContent = `${box.cols} × ${box.rows}`;
      badge.classList.remove('is-warn');
      boxEl.classList.add('is-resizing');
      try { handle.setPointerCapture(pointerId); } catch {}

      const limits = {
        maxCols: Math.max(2, Math.floor((workArea.x + workArea.width - box.x - 16 - GLASS.padX * 2) / GLASS.cellW)),
        maxRows: Math.max(2, Math.floor((workArea.y + workArea.height - box.y - 48 - GLASS.topBar - GLASS.padBot) / GLASS.cellH)),
      };

      const onMove = (ev) => {
        if (ev.pointerId !== pointerId) return;
        const raw = { width: startSize.width + (ev.clientX - startX), height: startSize.height + (ev.clientY - startY) };
        const snapped = snapSize({ cols: box.cols, rows: box.rows }, raw, limits, itemCount);
        if (!snapped.ok) {
          badge.textContent = `至少需 ${snapped.minSlots} 格`;
          badge.classList.add('is-warn');
          const now = performance.now();
          if (now - lastBumpAt > 260) {
            lastBumpAt = now;
            playBoxAnim(boxEl, 'is-limit-bump');
          }
          return;
        }
        badge.classList.remove('is-warn');
        if (snapped.cols !== box.cols || snapped.rows !== box.rows) {
          box.cols = snapped.cols;
          box.rows = snapped.rows;
          const nextSize = glassSize(box);
          boxEl.style.width = `${nextSize.width}px`;
          boxEl.style.height = `${nextSize.height}px`;
          badge.textContent = `${box.cols} × ${box.rows}`;
          playBoxAnim(boxEl, snapped.grew ? 'is-jelly-grow' : 'is-jelly-shrink');
          void api.updateBox(box.id, { cols: box.cols, rows: box.rows });
        }
      };

      const onEnd = (ev) => {
        if (ev.pointerId !== pointerId) return;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onEnd);
        window.removeEventListener('pointercancel', onEnd);
        try { handle.releasePointerCapture(pointerId); } catch {}
        activeDrag = false;
        badge.classList.remove('is-warn');
        badge.textContent = `${box.cols} × ${box.rows}`;
        boxEl.classList.remove('is-resizing');
        updatePassAt(ev.clientX, ev.clientY);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onEnd);
      window.addEventListener('pointercancel', onEnd);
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
      let prevX = origX;
      let prevY = origY;
      let prevVx = 0;
      let prevVy = 0;
      const bp = boxPhysMap.get(box.id);
      const size = glassSize(box);
      bp.dragging = true;
      activeDrag = true;
      setPass(false);
      boxEl.classList.remove(...GLASS_ANIMS);
      boxEl.classList.add('is-grabbed');
      try { handle.setPointerCapture(pointerId); } catch {}

      const onMove = (ev) => {
        if (ev.pointerId !== pointerId) return;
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
        }
      };

      const onEnd = (ev) => {
        if (ev.pointerId !== pointerId) return;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onEnd);
        window.removeEventListener('pointercancel', onEnd);
        try { handle.releasePointerCapture(pointerId); } catch {}
        bp.dragging = false;
        activeDrag = false;
        boxEl.classList.remove('is-grabbed');
        playBoxAnim(boxEl, 'is-drop-bounce');
        void api.updateBox(box.id, { x: Math.round(box.x), y: Math.round(box.y) });
        updatePassAt(ev.clientX, ev.clientY);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onEnd);
      window.addEventListener('pointercancel', onEnd);
    });
  }

  function bindExternalDrop(boxEl, boxId) {
    boxEl.addEventListener('dragover', (e) => {
      e.preventDefault();
      boxEl.classList.add('is-drop-target');
    });
    boxEl.addEventListener('dragleave', () => boxEl.classList.remove('is-drop-target'));
    boxEl.addEventListener('drop', async (e) => {
      e.preventDefault();
      boxEl.classList.remove('is-drop-target');
      const box = findBox(boxId);
      if (!box) return;
      const paths = [];
      if (e.dataTransfer && e.dataTransfer.files) {
        for (const file of e.dataTransfer.files) {
          const found = api.filePath(file);
          if (found) paths.push(found);
        }
      }
      const uri = e.dataTransfer ? e.dataTransfer.getData('text/uri-list') : '';
      const urls = uri ? uri.split(/\r?\n/).map((s) => s.trim()).filter((s) => s && s[0] !== '#') : [];
      if (!paths.length && !urls.length) return;
      spawnDropSparks(e.clientX, e.clientY);
      const res = await api.dropExternal(box.id, { paths, urls });
      if (res && res.ok && res.state) {
        applyFullState(res.state, { suppressAnim: true });
        playBoxAnim(domBoxMap.get(box.id), 'is-catching');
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
    setPass(false);
    const slip = document.createElement('button');
    slip.type = 'button';
    slip.className = 'tear-confirm-slip';
    slip.textContent = '再点一下啵开 ✕';
    slip.addEventListener('pointerdown', (e) => e.stopPropagation());
    slip.addEventListener('click', (e) => {
      e.stopPropagation();
      clearArmedTear();
      void dissolveBox(box, boxEl);
    });
    boxEl.appendChild(slip);
    armedTimer = window.setTimeout(() => {
      clearArmedTear();
      updatePassAt(0, 0);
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
      const res = await api.dissolveBox(box.id);
      if (res && res.ok && res.state) applyFullState(res.state);
      updatePassAt(0, 0);
    }, calmQuery.matches ? 40 : 540);
  }

  /* ============ 智能四周吸附美化面板（与玻璃共享同一舞台，点任意空白自然缩回） ============ */
  function openCustomizePanel(box, boxEl) {
    if (editingBoxId === box.id) {
      closePopups(true);
      return;
    }
    closePopups(false);
    editingBoxId = box.id;
    boxEl.classList.add('is-editing');
    setPass(false);
    api.focusWindow(true);

    const size = glassSize(box);
    const place = pickPanelSide({ x: box.x, y: box.y, width: size.width, height: size.height }, workArea);
    editPanelSide = place.side;

    const panel = document.createElement('div');
    panel.className = 'customize-panel';
    panel.dataset.side = place.side;
    panel.style.left = `${place.x - origin.x}px`;
    panel.style.top = `${place.y - origin.y}px`;
    panel.style.transformOrigin = place.origin;
    panel.style.setProperty('--arrow-off', `${place.arrowOff}px`);

    const nameZone = document.createElement('div');
    nameZone.className = 'panel-zone zone-name';
    const inputEl = document.createElement('input');
    inputEl.className = 'slip-input';
    inputEl.type = 'text';
    inputEl.maxLength = 10;
    inputEl.placeholder = '给小盒起个名…';
    inputEl.value = box.title;
    nameZone.appendChild(inputEl);

    const colorZone = document.createElement('div');
    colorZone.className = 'panel-zone zone-color';
    const colorRow = document.createElement('div');
    colorRow.className = 'color-row';
    COLORS.forEach((c) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `color-dot${box.color === c.id ? ' is-picked' : ''}`;
      btn.dataset.c = c.id;
      btn.style.background = c.hex;
      btn.title = c.name;
      btn.addEventListener('click', () => {
        if (box.color === c.id) return;
        box.color = c.id;
        const rec = boxDataMap.get(box.id);
        if (rec) rec.el.dataset.color = c.id;
        boxEl.dataset.color = c.id;
        colorRow.querySelectorAll('.color-dot').forEach((d) => d.classList.toggle('is-picked', d === btn));
        void api.updateBox(box.id, { color: c.id });
        if (calmQuery.matches) return;
        const sweepWrap = boxEl.querySelector('.box-color-sweep');
        const dropSize = Math.hypot(size.width, size.height) * 2.15;
        const posMap = { left: ['8%', '50%'], right: ['92%', '50%'], bottom: ['50%', '92%'], top: ['50%', '8%'] };
        const [ox, oy] = posMap[editPanelSide] || posMap.left;
        const drop = document.createElement('div');
        drop.className = 'watercolor-drop';
        drop.style.width = `${dropSize}px`;
        drop.style.height = `${dropSize}px`;
        drop.style.left = ox;
        drop.style.top = oy;
        drop.style.background = `radial-gradient(circle, rgba(${c.rgb}, .48) 0%, rgba(${c.rgb}, .34) 48%, rgba(${c.rgb}, .12) 74%, transparent 100%)`;
        sweepWrap.appendChild(drop);
        window.setTimeout(() => drop.remove(), 840);
      });
      colorRow.appendChild(btn);
    });
    colorZone.appendChild(colorRow);

    const iconZone = document.createElement('div');
    iconZone.className = 'panel-zone zone-icon';
    const iconGrid = document.createElement('div');
    iconGrid.className = 'icon-pick-grid';
    THEME_ICONS.forEach((ic) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `icon-pick-btn${box.icon === ic.id ? ' is-picked' : ''}`;
      btn.dataset.ic = ic.id;
      btn.title = ic.name;
      btn.innerHTML = bigIconImg(ic.id);
      btn.addEventListener('click', () => {
        if (box.icon === ic.id) return;
        box.icon = ic.id;
        const rec = boxDataMap.get(box.id);
        if (rec) rec.icon = ic.id;
        const icoEl = boxEl.querySelector('.box-big-ico');
        icoEl.innerHTML = bigIconImg(ic.id);
        iconGrid.querySelectorAll('.icon-pick-btn').forEach((b) => b.classList.toggle('is-picked', b === btn));
        void api.updateBox(box.id, { icon: ic.id });
        if (calmQuery.matches) return;
        icoEl.classList.remove('is-punching');
        void icoEl.offsetWidth;
        icoEl.classList.add('is-punching');
        icoEl.addEventListener('animationend', () => icoEl.classList.remove('is-punching'), { once: true });
        window.setTimeout(() => {
          if (!icoEl.isConnected) return;
          const ir = icoEl.getBoundingClientRect();
          spawnDropSparks(ir.left + ir.width / 2, ir.top + ir.height / 2);
          const cp = crestPhysMap.get(box.id);
          if (cp) {
            cp.chars.forEach((ch, idx) => {
              window.setTimeout(() => {
                ch.vy = -6.2 + idx * 0.35;
                ch.vrot = 6;
                ch.sx = 1.16;
                ch.sy = 0.84;
              }, idx * 36);
            });
          }
        }, 220);
      });
      iconGrid.appendChild(btn);
    });
    iconZone.appendChild(iconGrid);

    panel.append(nameZone, colorZone, iconZone);
    panel.addEventListener('pointerdown', (e) => e.stopPropagation());

    function applyNewTitle(val) {
      const next = (val || '').trim() || '收纳盒';
      if (next === box.title) return;
      const wrap = boxEl.querySelector('.box-title-wrap');
      const oldChars = Array.from(box.title);
      box.title = next;
      const rec = boxDataMap.get(box.id);
      if (rec) rec.title = next;
      const cp = crestPhysMap.get(box.id);
      if (cp) cp.chars = Array.from(next).map(() => physics.blankNode());
      void api.updateBox(box.id, { title: next });
      if (calmQuery.matches) {
        renderTitleChars(wrap, box, false);
        return;
      }
      const ghost = document.createElement('span');
      ghost.className = 'title-exit-ghost';
      oldChars.forEach((ch, idx) => {
        const sp = document.createElement('span');
        sp.className = 'title-exit-char';
        sp.style.animationDelay = `${idx * 32}ms`;
        sp.textContent = ch === ' ' ? '\u00a0' : ch;
        ghost.appendChild(sp);
      });
      wrap.textContent = '';
      wrap.appendChild(ghost);
      window.clearTimeout(titleTimer);
      const enterWait = Math.min(180, oldChars.length * 32 + 70);
      titleTimer = window.setTimeout(() => {
        if (!wrap.isConnected) return;
        renderTitleChars(wrap, box, true);
        const r = wrap.getBoundingClientRect();
        spawnDropSparks(r.right + 4, r.top + 8);
      }, enterWait);
    }

    let typeTimer = 0;
    inputEl.addEventListener('input', () => {
      window.clearTimeout(typeTimer);
      typeTimer = window.setTimeout(() => applyNewTitle(inputEl.value), 360);
    });
    inputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        window.clearTimeout(typeTimer);
        applyNewTitle(inputEl.value);
      } else if (e.key === 'Escape') {
        closePopups(true);
      }
    });

    stage.appendChild(panel);
  }

  /* ============ 手绘特效（无窗口裁切，直接在全屏舞台画） ============ */
  function spawnPopRing(cx, cy) {
    if (calmQuery.matches) return;
    const ring = document.createElement('div');
    ring.className = 'pop-ring';
    ring.style.left = `${cx}px`;
    ring.style.top = `${cy}px`;
    stage.appendChild(ring);
    window.setTimeout(() => ring.remove(), 460);
    for (let i = 0; i < 3; i += 1) {
      const ang = (Math.PI * 2 * i) / 3 + Math.random() * 0.6;
      const dist = 24 + Math.random() * 14;
      const b = document.createElement('img');
      b.className = 'bubble-drop';
      b.src = art(i === 0 ? FX.bubble[0] : FX.drop[i % FX.drop.length]);
      b.alt = '';
      b.style.width = '16px';
      b.style.height = '16px';
      b.style.left = `${cx - 8}px`;
      b.style.top = `${cy - 8}px`;
      b.style.setProperty('--dx', `${(Math.cos(ang) * dist).toFixed(0)}px`);
      b.style.setProperty('--dy', `${(Math.sin(ang) * dist).toFixed(0)}px`);
      b.style.setProperty('--rot', `${((Math.random() - 0.5) * 40).toFixed(0)}deg`);
      stage.appendChild(b);
      window.setTimeout(() => b.remove(), 580);
    }
  }

  function spawnDropSparks(cx, cy) {
    if (calmQuery.matches) return;
    const offsets = [
      { sx: '-26px', sy: '-24px' },
      { sx: '28px', sy: '-20px' },
      { sx: '-22px', sy: '24px' },
      { sx: '26px', sy: '22px' },
    ];
    offsets.forEach((o, i) => {
      const sp = document.createElement('div');
      sp.className = 'drop-spark';
      sp.style.left = `${cx - 10}px`;
      sp.style.top = `${cy - 10}px`;
      sp.style.setProperty('--sx', o.sx);
      sp.style.setProperty('--sy', o.sy);
      const img = document.createElement('img');
      img.src = art(FX.spark[i % FX.spark.length]);
      img.alt = '';
      sp.appendChild(img);
      stage.appendChild(sp);
      window.setTimeout(() => sp.remove(), 500);
    });
  }

  function spawnBonk(cx, cy) {
    const el = document.createElement('div');
    el.className = 'fx-bonk';
    el.style.left = `${cx}px`;
    el.style.top = `${cy}px`;
    const file = FX.bonk[Math.floor(Math.random() * FX.bonk.length)];
    const img = document.createElement('img');
    img.src = art(file);
    img.alt = '';
    el.appendChild(img);
    stage.appendChild(el);
    window.setTimeout(() => el.remove(), 250);
  }

  /* ============ 统一状态同步与全屏命中管理 ============ */
  function applyFullState(data, opts) {
    if (!data) return;
    if (data.origin) origin = data.origin;
    if (data.workArea) workArea = data.workArea;
    if (data.artBaseUrl) artBase = data.artBaseUrl;
    boxes = Array.isArray(data.boxes) ? data.boxes : [];
    looseItems = Array.isArray(data.loose) ? data.loose : [];
    syncDom();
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
    if (data.caught && data.caught.token && data.caught.token !== lastCaughtToken) {
      lastCaughtToken = data.caught.token;
    }
  }

  window.addEventListener('mousemove', (e) => updatePassAt(e.clientX, e.clientY));
  window.addEventListener('mouseleave', () => {
    if (!activeDrag && !editingBoxId && !armedTearBoxId) setPass(true);
  });
  document.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.customize-panel, .tear-confirm-slip, .js-edit, .js-tear')) return;
    closePopups(true);
    updatePassAt(e.clientX, e.clientY);
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closePopups(true);
      updatePassAt(0, 0);
    }
  });

  api.onBlur(() => {
    closePopups(true);
    updatePassAt(0, 0);
  });
  api.onState((data) => applyFullState(data));
  api.getState().then((res) => {
    if (res && res.ok) applyFullState(res);
  });
  window.requestAnimationFrame(stepPhysics);
})();
