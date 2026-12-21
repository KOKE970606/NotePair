// 贴在玻璃四周的美化面板：改名、换色、换大图标。坐标和手感沿用舞台主控传进来的同一套。
(() => {
  function create(host) {
    let titleTimer = 0;

    function openCustomizePanel(box, boxEl, panelOpts) {
      if (host.editingBoxId() === box.id) {
        if (panelOpts && panelOpts.focusInput) return;
        host.closePopups(true);
        return;
      }
      host.closePopups(false);
      host.setEditingBoxId(box.id);
      boxEl.classList.add('is-editing');
      host.syncStageShape();
      host.api.focusWindow(true);

      const size = host.glassSize(box);
      const area = typeof host.workAreaFor === 'function' ? host.workAreaFor(box) : host.workArea();
      const place = host.pickPanelSide(
        { x: box.x, y: box.y, width: size.width, height: size.height },
        area,
      );
      const editPanelSide = place.side;

      const panel = document.createElement('div');
      panel.className = 'customize-panel';
      panel.dataset.side = place.side;
      panel.style.width = place.width + 'px';
      panel.style.height = place.height + 'px';
      panel.style.left = `${place.x - host.origin().x}px`;
      panel.style.top = `${place.y - host.origin().y}px`;
      panel.style.transformOrigin = place.origin;
      panel.style.setProperty('--arrow-off', `${place.arrowOff}px`);

      const nameZone = document.createElement('div');
      nameZone.className = 'panel-zone zone-name';
      const inputEl = document.createElement('input');
      inputEl.className = 'slip-input';
      inputEl.type = 'text';
      inputEl.maxLength = 10;
      host.bindWord(inputEl, 'tray.name', 'placeholder', 'aria-label');
      inputEl.value = box.title;
      nameZone.appendChild(inputEl);

      const colorZone = document.createElement('div');
      colorZone.className = 'panel-zone zone-color';
      const colorRow = document.createElement('div');
      colorRow.className = 'color-row';
      host.COLORS.forEach((c) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `color-dot${box.color === c.id ? ' is-picked' : ''}`;
        btn.dataset.c = c.id;
        btn.style.background = c.hex;
        host.bindWord(btn, 'trayColor.' + c.id, 'title', 'aria-label');
        btn.addEventListener('click', () => {
          if (box.color === c.id) return;
          box.color = c.id;
          const tone = c.tone || 'light';
          const rec = host.boxDataMap.get(box.id);
          if (rec) {
            rec.el.dataset.color = c.id;
            rec.el.dataset.tone = tone;
          }
          boxEl.dataset.color = c.id;
          boxEl.dataset.tone = tone;
          colorRow.querySelectorAll('.color-dot').forEach((d) => d.classList.toggle('is-picked', d === btn));
          void host.api.updateBox(box.id, { color: c.id });
          if (host.calmQuery.matches) return;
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
      host.THEME_ICONS.forEach((ic) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `icon-pick-btn${box.icon === ic.id ? ' is-picked' : ''}`;
        btn.dataset.ic = ic.id;
        host.bindWord(btn, 'trayIcon.' + ic.id, 'title', 'aria-label');
        btn.innerHTML = host.bigIconImg(ic.id);
        btn.addEventListener('click', () => {
          if (box.icon === ic.id) return;
          box.icon = ic.id;
          const rec = host.boxDataMap.get(box.id);
          if (rec) rec.icon = ic.id;
          const icoEl = boxEl.querySelector('.box-big-ico');
          icoEl.innerHTML = host.bigIconImg(ic.id);
          iconGrid.querySelectorAll('.icon-pick-btn').forEach((b) => b.classList.toggle('is-picked', b === btn));
          void host.api.updateBox(box.id, { icon: ic.id });
          if (host.calmQuery.matches) return;
          icoEl.classList.remove('is-punching');
          void icoEl.offsetWidth;
          icoEl.classList.add('is-punching');
          icoEl.addEventListener('animationend', () => icoEl.classList.remove('is-punching'), { once: true });
          window.setTimeout(() => {
            if (!icoEl.isConnected) return;
            const ir = icoEl.getBoundingClientRect();
            host.spawnDropSparks(ir.left + ir.width / 2, ir.top + ir.height / 2);
            const cp = host.crestPhysMap.get(box.id);
            if (cp) {
              cp.chars.forEach((ch, idx) => {
                window.setTimeout(() => {
                  ch.vy = -6.2 + idx * 0.35;
                  ch.vrot = 6;
                  ch.sx = 1.16;
                  ch.sy = 0.84;
                  host.wakePhysics();
                }, idx * 36);
              });
            }
            host.wakePhysics();
          }, 220);
        });
        iconGrid.appendChild(btn);
      });
      iconZone.appendChild(iconGrid);

      panel.append(nameZone, colorZone, iconZone);
      panel.addEventListener('pointerdown', (e) => e.stopPropagation());

      function applyNewTitle(val) {
        const next = (val || '').trim() || NotePair.t('tray.blank');
        if (next === box.title) return;
        const wrap = boxEl.querySelector('.box-title-wrap');
        const oldChars = Array.from(box.title);
        box.title = next;
        const rec = host.boxDataMap.get(box.id);
        if (rec) rec.title = next;
        const cp = host.crestPhysMap.get(box.id);
        if (cp) cp.chars = Array.from(next).map(() => host.physics.blankNode());
        void host.api.updateBox(box.id, { title: next });
        if (host.calmQuery.matches) {
          host.renderTitleChars(wrap, box, false);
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
          host.renderTitleChars(wrap, box, true);
          const r = wrap.getBoundingClientRect();
          host.spawnDropSparks(r.right + 4, r.top + 8);
          host.wakePhysics();
        }, enterWait);
      }

      let typeTimer = 0;
      let composing = false;
      function scheduleTitle() {
        window.clearTimeout(typeTimer);
        typeTimer = window.setTimeout(() => applyNewTitle(inputEl.value), 360);
      }
      inputEl.addEventListener('compositionstart', () => {
        composing = true;
        window.clearTimeout(typeTimer);
      });
      inputEl.addEventListener('compositionend', () => {
        composing = false;
        scheduleTitle();
      });
      inputEl.addEventListener('input', (e) => {
        if (!composing && !e.isComposing) scheduleTitle();
      });
      inputEl.addEventListener('keydown', (e) => {
        if (composing || e.isComposing) return;
        if (e.key === 'Enter') {
          window.clearTimeout(typeTimer);
          applyNewTitle(inputEl.value);
        } else if (e.key === 'Escape') {
          host.closePopups(true);
        }
      });

      host.stage.appendChild(panel);
      if (panelOpts && panelOpts.focusInput) {
        if (typeof inputEl.focus === 'function') inputEl.focus();
        if (typeof inputEl.select === 'function') inputEl.select();
      }
    }

    return { openCustomizePanel };
  }

  window.trayStagePanel = { create };
})();
