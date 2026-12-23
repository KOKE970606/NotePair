// 给已有纵向滚动容器挂上手绘滑块和边缘渐隐。位置只跟原生 scrollTop。
(() => {
  const HIDE_MS = 740;
  const EDGE_PX = 18;
  const mounted = new WeakMap();

  function metrics(scroller) {
    const view = scroller.clientHeight;
    const size = scroller.scrollHeight;
    const max = Math.max(0, size - view);
    return { view, size, max, top: scroller.scrollTop };
  }

  function mount(scroller, options = {}) {
    if (!scroller || !scroller.parentElement) return null;
    destroy(scroller);
    const parent = scroller.parentElement;
    if (getComputedStyle(parent).position === 'static') parent.classList.add('paper-scroll-host');
    const ui = document.createElement('div');
    ui.className = 'paper-scroll' + (options.compact ? ' is-compact' : '');
    ui.setAttribute('aria-hidden', 'true');
    ui.innerHTML = '<i class="paper-scroll-fade paper-scroll-fade-top"></i><i class="paper-scroll-fade paper-scroll-fade-bottom"></i><div class="paper-scroll-rail"><span class="paper-scroll-thumb"></span></div>';
    parent.insertBefore(ui, scroller.nextSibling);

    const rail = ui.querySelector('.paper-scroll-rail');
    const thumb = ui.querySelector('.paper-scroll-thumb');
    const minThumb = options.minThumb || (options.compact ? 18 : 28);
    const fade = options.fade ?? (options.compact ? 7 : 16);
    const rawInsetTop = Math.max(0, options.insetTop || 0);
    const rawInsetBottom = Math.max(0, options.insetBottom || 0);
    let hideTimer = 0;
    let frame = 0;
    let hold = null;
    let live = false;
    let nearEdge = false;
    let watched = null;
    let lastPaper = '';
    let lastInk = '';
    let disposed = false;
    let wasConnected = scroller.isConnected;
    let wheelCarry = 0;
    let wheelMoving = false;

    const enabled = () => options.enabled ? !!options.enabled() : true;
    const canDrag = () => options.canDrag ? !!options.canDrag() : true;

    function applyTheme() {
      const style = getComputedStyle(scroller);
      const paper = style.getPropertyValue('--paper-scroll-paper').trim();
      const ink = style.getPropertyValue('--paper-scroll-ink').trim();
      if (paper !== lastPaper) {
        lastPaper = paper;
        if (paper) ui.style.setProperty('--paper-scroll-paper', paper);
        else ui.style.removeProperty('--paper-scroll-paper');
      }
      if (ink !== lastInk) {
        lastInk = ink;
        if (ink) ui.style.setProperty('--paper-scroll-ink', ink);
        else ui.style.removeProperty('--paper-scroll-ink');
      }
    }

    function placeBounds() {
      // 主面板和浮层共用 CSS 边界，避免 body 的边框被 offsetTop / Left 重复计入。
      if (options.cssBounds) return;
      if (scroller.offsetParent === parent) {
        ui.style.top = (scroller.offsetTop + scroller.clientTop) + 'px';
        ui.style.left = (scroller.offsetLeft + scroller.clientLeft) + 'px';
      } else {
        const box = scroller.getBoundingClientRect();
        const host = parent.getBoundingClientRect();
        ui.style.top = (box.top - host.top + parent.scrollTop - parent.clientTop) + 'px';
        ui.style.left = (box.left - host.left + parent.scrollLeft - parent.clientLeft) + 'px';
      }
      ui.style.width = scroller.clientWidth + 'px';
      ui.style.height = scroller.clientHeight + 'px';
    }

    function place() {
      placeBounds();
      const view = scroller.clientHeight;
      // 区域很矮时按比例收起上下避让，保证轨道仍能容纳最小滑块。
      let insetTop = rawInsetTop;
      let insetBottom = rawInsetBottom;
      const room = Math.max(0, view - minThumb);
      if (insetTop + insetBottom > room) {
        const total = insetTop + insetBottom;
        const scale = total > 0 ? room / total : 0;
        insetTop = Math.floor(insetTop * scale);
        insetBottom = Math.floor(insetBottom * scale);
      }
      ui.style.setProperty('--paper-scroll-inset-top', insetTop + 'px');
      ui.style.setProperty('--paper-scroll-inset-bottom', insetBottom + 'px');
      const fadePx = Math.min(fade, Math.floor(view / 3));
      for (const node of ui.querySelectorAll('.paper-scroll-fade')) node.style.height = fadePx + 'px';
    }

    function armWindow() {
      window.addEventListener('pointerup', finish);
      window.addEventListener('pointercancel', finish);
      window.addEventListener('blur', finish);
    }

    function disarmWindow() {
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      window.removeEventListener('blur', finish);
    }

    function scheduleHide() {
      clearTimeout(hideTimer);
      hideTimer = 0;
      if (hold || nearEdge || ui.hidden) return;
      hideTimer = setTimeout(() => {
        hideTimer = 0;
        if (hold || nearEdge || disposed) return;
        live = false;
        ui.classList.remove('is-live');
        ui.classList.add('is-quiet');
      }, HIDE_MS);
    }

    function showThumb() {
      if (!enabled() || ui.hidden) return;
      live = true;
      ui.classList.add('is-live');
      ui.classList.remove('is-quiet');
      scheduleHide();
    }

    function watchContent() {
      const next = scroller.firstElementChild;
      if (watched === next) return;
      if (watched) resize.unobserve(watched);
      watched = next;
      if (watched) resize.observe(watched);
    }

    function sync() {
      if (disposed) return;
      if (scroller.isConnected) wasConnected = true;
      else {
        if (wasConnected) destroy(scroller);
        else ui.hidden = true;
        return;
      }
      applyTheme();
      watchContent();
      place();
      const { view, size, max, top } = metrics(scroller);
      const overflow = enabled() && max > 1 && view > 0 && !scroller.hidden && scroller.clientHeight > 0;
      ui.hidden = !overflow;
      ui.classList.toggle('is-overflow', overflow);
      const locked = !canDrag();
      ui.classList.toggle('is-locked', locked);
      ui.classList.toggle('has-before', overflow && top > 1);
      ui.classList.toggle('has-after', overflow && max - top > 1);
      if (!overflow || locked) {
        if (hold && (!overflow || locked)) finish();
      }
      if (!overflow) {
        clearTimeout(hideTimer);
        hideTimer = 0;
        live = false;
        nearEdge = false;
        ui.classList.remove('is-live', 'is-dragging');
        scroller.classList.remove('paper-scroll-ready');
        return;
      }
      const added = !scroller.classList.contains('paper-scroll-ready');
      scroller.classList.add('paper-scroll-ready');
      // 隐藏系统滚动条后立刻按释放出来的宽度重排浮层，避免出现一帧偏移。
      if (added) place();
      const track = Math.max(1, rail.clientHeight);
      const height = Math.min(track, Math.max(minThumb, track * view / size));
      const travel = Math.max(0, track - height);
      const ratio = max > 0 ? Math.min(1, Math.max(0, top / max)) : 0;
      thumb.style.height = height + 'px';
      thumb.style.transform = 'translateY(' + (travel * ratio) + 'px)';
      if (!live && !hold) ui.classList.add('is-quiet');
    }

    function schedule() {
      if (frame || disposed) return;
      frame = requestAnimationFrame(() => { frame = 0; sync(); });
    }

    function finish(event) {
      if (!hold || (event && event.pointerId != null && hold.id !== event.pointerId)) return;
      if (thumb.hasPointerCapture && thumb.hasPointerCapture(hold.id)) thumb.releasePointerCapture(hold.id);
      hold = null;
      ui.classList.remove('is-dragging');
      disarmWindow();
      if (!ui.hidden) {
        if (nearEdge) showThumb();
        else scheduleHide();
      }
    }

    thumb.addEventListener('pointerdown', event => {
      if (event.button || !event.isPrimary || !canDrag() || ui.hidden) return;
      event.preventDefault();
      event.stopPropagation();
      const { max } = metrics(scroller);
      if (max <= 1) return;
      wheelCarry = 0;
      hold = { id: event.pointerId, start: event.clientY, top: scroller.scrollTop };
      nearEdge = true;
      thumb.setPointerCapture(event.pointerId);
      ui.classList.add('is-dragging');
      armWindow();
      showThumb();
    });
    thumb.addEventListener('pointermove', event => {
      if (!hold || hold.id !== event.pointerId) return;
      if (!(event.buttons & 1)) { finish(event); return; }
      const { max } = metrics(scroller);
      if (max <= 1) { finish(event); return; }
      const track = Math.max(1, rail.clientHeight - thumb.offsetHeight);
      const next = hold.top + (event.clientY - hold.start) * max / track;
      scroller.scrollTop = Math.min(max, Math.max(0, next));
    });
    thumb.addEventListener('pointerup', finish);
    thumb.addEventListener('pointercancel', finish);
    thumb.addEventListener('lostpointercapture', finish);
    thumb.addEventListener('pointerenter', () => {
      if (ui.hidden || !enabled()) return;
      nearEdge = true;
      showThumb();
    });
    thumb.addEventListener('pointerleave', () => {
      nearEdge = false;
      if (!hold) scheduleHide();
    });
    const onThumbWheel = event => {
      if (event.ctrlKey || event.metaKey || ui.hidden || !enabled()) return;
      if (hold) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      const dx = event.deltaX || 0;
      const dy = event.deltaY || 0;
      if (!dy || Math.abs(dx) > Math.abs(dy)) return;
      const style = getComputedStyle(scroller);
      let step = dy;
      if (event.deltaMode === 1) {
        const lh = parseFloat(style.lineHeight);
        step = dy * (Number.isFinite(lh) && lh > 0 ? lh : Math.round((parseFloat(style.fontSize) || 16) * 1.25));
      } else if (event.deltaMode === 2) {
        step = dy * scroller.clientHeight;
      }
      const { max, top } = metrics(scroller);
      if (max <= 0) {
        wheelCarry = 0;
        return;
      }
      if (wheelCarry && Math.sign(step) !== Math.sign(wheelCarry)) wheelCarry = 0;
      const total = wheelCarry + step;
      const oy = style.overscrollBehaviorY || style.overscrollBehavior || 'auto';
      const contained = oy === 'contain' || oy === 'none';
      if ((top <= 0 && total < 0) || (max - top <= 0.5 && total > 0)) {
        wheelCarry = 0;
        if (contained) {
          event.preventDefault();
          event.stopPropagation();
        }
        return;
      }
      if (Math.abs(total) < 1) {
        wheelCarry = total;
        event.preventDefault();
        event.stopPropagation();
        showThumb();
        return;
      }
      const desired = Math.min(max, Math.max(0, top + total));
      const before = scroller.scrollTop;
      wheelMoving = true;
      scroller.scrollTop = desired;
      wheelMoving = false;
      const moved = scroller.scrollTop - before;
      if (moved === 0) {
        wheelCarry = 0;
        if (contained) {
          event.preventDefault();
          event.stopPropagation();
        }
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      wheelCarry = (desired <= 0 || desired >= max) ? 0 : total - moved;
      showThumb();
    };
    thumb.addEventListener('wheel', onThumbWheel, { passive: false });

    const isEditableTarget = target => !!(target && target !== scroller
      && (target.isContentEditable || /^(INPUT|TEXTAREA)$/.test(target.tagName || '')));
    const onScroll = () => {
      if (!wheelMoving) wheelCarry = 0;
      sync();
      showThumb();
    };
    const onKey = event => {
      if (event.isComposing || event.keyCode === 229 || isEditableTarget(event.target)) return;
      if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) showThumb();
    };
    const onFocus = event => {
      if (isEditableTarget(event.target)) return;
      if (event.target?.matches?.(':focus-visible')) showThumb();
    };
    const onPointer = event => {
      if (ui.hidden || hold) return;
      const box = scroller.getBoundingClientRect();
      const inside = event.clientX >= box.right - EDGE_PX && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom;
      if (inside) {
        nearEdge = true;
        showThumb();
      } else if (nearEdge) {
        nearEdge = false;
        scheduleHide();
      }
    };
    const onLeave = event => {
      if (event && event.relatedTarget && (thumb === event.relatedTarget || thumb.contains(event.relatedTarget))) return;
      nearEdge = false;
      if (!hold) scheduleHide();
    };

    scroller.addEventListener('scroll', onScroll, { passive: true });
    scroller.addEventListener('keydown', onKey);
    scroller.addEventListener('focusin', onFocus);
    scroller.addEventListener('pointermove', onPointer);
    scroller.addEventListener('pointerleave', onLeave);
    scroller.addEventListener('load', schedule, true);
    scroller.addEventListener('toggle', schedule, true);
    window.addEventListener('resize', schedule);

    const resize = new ResizeObserver(schedule);
    resize.observe(scroller);
    watchContent();
    const mutate = options.observe === 'children' ? new MutationObserver(schedule) : null;
    if (mutate) mutate.observe(scroller, { childList: true, subtree: false });

    const record = {
      sync, showThumb, destroy: () => destroy(scroller),
      stop() {
        disposed = true;
        wheelCarry = 0;
        clearTimeout(hideTimer);
        hideTimer = 0;
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
        finish();
        resize.disconnect();
        if (mutate) mutate.disconnect();
        thumb.removeEventListener('wheel', onThumbWheel);
        scroller.removeEventListener('scroll', onScroll);
        scroller.removeEventListener('keydown', onKey);
        scroller.removeEventListener('focusin', onFocus);
        scroller.removeEventListener('pointermove', onPointer);
        scroller.removeEventListener('pointerleave', onLeave);
        scroller.removeEventListener('load', schedule, true);
        scroller.removeEventListener('toggle', schedule, true);
        window.removeEventListener('resize', schedule);
        disarmWindow();
        scroller.classList.remove('paper-scroll-ready');
        ui.remove();
        if (parent.classList.contains('paper-scroll-host') && !parent.querySelector(':scope > .paper-scroll')) {
          parent.classList.remove('paper-scroll-host');
        }
      },
    };
    mounted.set(scroller, record);
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => { if (!disposed && mounted.get(scroller) === record) schedule(); });
    }
    sync();
    return record;
  }

  function update(scroller) {
    const record = mounted.get(scroller);
    if (record) record.sync();
  }

  function destroy(scroller) {
    const record = mounted.get(scroller);
    if (!record) return;
    record.stop();
    mounted.delete(scroller);
  }

  window.PaperScroll = { mount, update, destroy };
})();
