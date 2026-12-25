// 分区只在主画板接线。浏览时适配窄窗，只有主动操作才把受影响的坐标交给主进程。
const clipBoard = (() => {
  const L = ClipLayout;
  let clips = [], papers = [], adjustments = [], key, pending = 0, sliding = null;
  const removed = [];
  const tool = document.getElementById('clip-tool');
  const at = y => y - board.getBoundingClientRect().top;
  const nodeOf = p => p.sticker ? townStickers.boardElement(p.id) : nodes.get(p.id);
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  let push;
  // 纸张用合成层做位移。夹子还要判断何时变成页边缩略，沿用同一段时间曲线逐帧排。
  function stopPush() {
    if (!push) return;
    cancelAnimationFrame(push.frame);
    for (const animation of push.animations) animation.cancel();
    push = null;
  }
  function pushY(clip) {
    const path = push?.paths.get(clip.id);
    return path ? path.from + (path.to - path.from) * push.progress : clip.y;
  }
  function keepDestinations() {
    if (!push) return;
    for (const [el, y] of push.destinations) el.style.top = y + 'px';
  }
  function spread(moves, delay = 0) {
    if (!moves.length || calm.matches) return;
    const dest = new Map(moves.map(m => [m.id, m.y]));
    const paths = new Map(), destinations = new Map(), animations = [];
    for (const c of clips) {
      if (dest.has(c.id)) paths.set(c.id, { from: pushY(c), to: dest.get(c.id) });
    }
    for (const p of papers) {
      if (!dest.has(p.id)) continue;
      const el = nodeOf(p);
      if (el) destinations.set(el, dest.get(p.id));
    }
    const start = document.timeline.currentTime ?? performance.now();
    const duration = 310;
    const offsets = [...destinations].map(([el, y]) => [el, el.offsetTop + (parseFloat(getComputedStyle(el).translate.split(' ')[1]) || 0) - y]);
    stopPush();
    const run = push = { paths, destinations, animations, progress: 0 };
    keepDestinations();
    for (const [el, offset] of offsets) {
      if (Math.abs(offset) < 1) continue;
      const animation = el.animate([{ translate: '0 ' + offset + 'px' }, { translate: '0 0' }],
        { duration, delay, easing: 'cubic-bezier(.33333,0,.66667,1)', fill: 'backwards' });
      animation.startTime = start;
      animations.push(animation);
    }
    function frame(time) {
      if (run !== push) return;
      const t = Math.max(0, Math.min(1, (time - start - delay) / duration));
      run.progress = t * t * (3 - 2 * t);
      if (paths.size) view.arrange();
      if (t < 1) run.frame = requestAnimationFrame(frame);
      else if (run.saved) stopPush();
    }
    run.frame = requestAnimationFrame(frame);
    return run;
  }
  async function saveShift(action, data, moves, delay) {
    const run = spread(moves, delay);
    const ok = await save(action, data, moves);
    if (run && run === push) {
      run.saved = true;
      if (!ok || run.progress === 1) {
        stopPush();
        if (!ok) render(state);
        else view.arrange();
      }
    }
    return ok;
  }
  function warn(zh, en) { announce(() => NotePair.locale === 'en' ? en : zh); }
  function full() { warn('纸面到底了，往上挪一点再试', 'No room below. Try moving up a little.'); }
  function wrap(rows, items, stickers) {
    clips = rows.map(row => {
      let body;
      try { body = JSON.parse(row.body); } catch { return null; }
      return body?.kind === 'clip' ? { id: row.id, y: row.y, rawY: row.y, title: body.title, color: body.color, autoCarry: !!body.autoCarry } : null;
    }).filter(Boolean).sort((a, b) => a.y - b.y);
    if (!clips.length || !items.some(p => p.source)) return wrapCarriedPapers(items, stickers);
    const tops = new Map();
    // 同一排的纸折行时不能挤进下一枚针的分区。
    for (let i = -1; i < clips.length; ++i) {
      const inZone = p => (i < 0 || p.y >= clips[i].y) && (!clips[i + 1] || p.y < clips[i + 1].y);
      for (const [id, y] of wrapCarriedPapers(items.filter(inZone), stickers.filter(inZone))) tops.set(id, y);
    }
    return tops;
  }
  function measure(item, y, wrap = 0, change = {}) {
    const el = nodes.get(item.id);
    const face = item.kind === 'photo' && el?.querySelector('.photo-card-face');
    const height = change.height ?? (el?.offsetHeight || item.height);
    let edge = 0;
    if (face) {
      // 键盘旋转和拉角尚未收到渲染回执，按即将保存的相纸外框计算。
      const angle = (change.rot ?? item.placement.rot) * Math.PI / 180;
      const scale = (change.size ?? item.placement.size) / 100;
      const width = change.width ?? face.offsetWidth;
      const bounds = (Math.abs(Math.sin(angle)) * width + Math.abs(Math.cos(angle)) * height) * scale;
      edge = Math.max(0, (bounds - height) / 2);
    }
    return { id: item.id, y, wrap, top: y - edge, bottom: y + height + edge };
  }
  function measurePage(items, tops) {
    const rows = items.filter(p => !state.detached.includes(p.id)).map(p => measure(p, p.y, (tops.get(p.id) ?? p.y) - p.y));
    for (const s of state.stickers || []) rows.push({ id: s.id, sticker: true, y: s.y, top: s.y, bottom: s.y + s.h });
    return rows;
  }
  function sync(next, items, tops) {
    const scope = JSON.stringify([next.accountName, next.templateScope, next.viewDate]);
    if (key !== scope) { stopPush(); removed.length = 0; sliding = null; key = scope; }
    papers = [];
    adjustments = [];
    if (clips.length) {
      papers = measurePage(items, tops);
      adjustments = L.fit(clips, papers);
      const byId = new Map(adjustments.map(m => [m.id, m.y]));
      for (const c of clips) c.y = byId.get(c.id) ?? c.y;
      for (const p of papers) {
        const dy = (byId.get(p.id) ?? p.y) - p.y;
        p.y += dy; p.top += dy; p.bottom += dy;
        const el = nodeOf(p);
        if (dy && el && gesture?.id !== p.id && !el.classList.contains('is-dragging')) el.style.top = p.y + 'px';
      }
    }
    const available = next.paperClips === true && !!api.clip;
    view.sync({ clips, key, editable: available && next.editable && !isHistory(), available });
    keepDestinations();
    // 同步回执可能刚把纸画回起点，按仍在手里的夹子重放位移。
    if (sliding) slide(sliding.id, sliding.delta, false);
  }
  function height() {
    if (sliding) return sliding.base + sliding.delta;
    return clips.length ? Math.max(clips.at(-1).y + L.pitch + 55, ...papers.map(p => p.bottom + 55)) : 0;
  }
  async function save(action, data = {}, moves = []) {
    const before = key;
    const batch = new Map();
    for (const move of [...adjustments, ...moves]) batch.set(move.id, move);
    if (action === 'remove') batch.delete(data.id);
    if (isHistory()) for (const [id, move] of batch) if (move.sticker) batch.delete(id);
    if ([...batch.values()].some(m => m.y > L.limit)) { full(); render(state); return false; }
    pending++;
    try {
      const result = await api.clip({ owner: state.accountName, workDate: state.viewDate, scope: state.templateScope,
        action, ...data, moves: [...batch.values()] });
      if (before !== key) return false;
      if (!result?.ok) throw new Error();
      if (result.stickerFailed) {
        // 以主机返回的贴纸位置为准，不能让预演的让位遮住部分保存失败。
        stopPush();
        warn('部分贴纸没跟上，请联网后再挪动', 'Some stickers stayed in place. Reconnect and move them again.');
      }
      // 创建时常在落盘回执之前收到广播，避免重复重绘一整页。
      if (action === 'create' && !result.stickerFailed && clips.some(c => c.id === result.id)) return true;
      const next = await api.get();
      if (before !== key) return false;
      if (next && next.viewDate === state.viewDate && next.accountName === state.accountName && next.templateScope === state.templateScope) render(next);
      return true;
    } catch {
      if (before === key) { render(state); warn('分区没能保存，请重试', 'Could not save the section. Try again.'); }
      return false;
    } finally { pending--; }
  }
  function insert(y, color, launch) {
    if (!clips.length) {
      const items = state.items.filter(item => item.day === state.viewDate && !isClip(item));
      papers = measurePage(items, wrapCarriedPapers(items, state.stickers || []));
      for (const p of papers) if (p.wrap) {
        p.y += p.wrap; p.top += p.wrap; p.bottom += p.wrap;
        adjustments.push({ id: p.id, y: p.y });
      }
    }
    const plan = L.cut(clips, papers, y);
    if (!plan) { full(); return false; }
    select(null);
    const delay = launch(plan.y);
    return saveShift('create', { y: plan.y, color, title: '' }, plan.moves, delay);
  }
  function slide(id, delta, commit) {
    if (!sliding) {
      stopPush();
      const base = board.offsetHeight;
      sliding = { clips, papers, base, id };
    }
    const plan = L.slide(sliding.clips, sliding.papers, id, commit === 'cancel' ? 0 : delta);
    sliding.delta = plan.delta;
    const start = sliding.clips.find(c => c.id === id);
    if (start) for (const p of sliding.papers) {
      const el = nodeOf(p);
      if (el && p.y >= start.y) el.style.top = (p.y + plan.delta) + 'px';
    }
    board.style.height = Math.max(viewport.clientHeight, sliding.base + plan.delta) + 'px';
    if (!commit) return plan.delta;
    sliding = null;
    if (commit === 'cancel' || !plan.delta) { fitBoardHeight(); return 0; }
    return save('move', {}, plan.moves).then(ok => ok ? plan.delta : 0);
  }
  async function remove(id) {
    select(null);
    if (!await save('remove', { id })) return false;
    removed.push(id);
    if (removed.length > 30) removed.shift();
    return true;
  }
  function undo(event) {
    if (!removed.length || event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey ||
      !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'z' ||
      event.target.closest?.('input,textarea,[contenteditable=true],dialog,.clip-popup')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (pending || event.repeat || view.isBusy()) return;
    const id = removed.at(-1);
    void save('restore', { id }).then(ok => { if (ok && id === removed.at(-1)) removed.pop(); });
  }
  const view = town && window.createTownClips({
    board, viewport, tool, locale: () => NotePair.locale, insert, slide, remove, pushY,
    change: (id, change) => save('edit', { id, ...change }),
    busy: () => !!(pending || gesture || document.querySelector('dialog[open]')),
  });
  if (town) {
    document.addEventListener('keydown', undo, true);
    board.addEventListener('pointerdown', () => { removed.length = 0; }, true);
  }
  function highlight(clientY) {
    if (!clips.length) return;
    if (clientY == null) { view.highlight(null); return; }
    const y = at(clientY), zone = L.zone(clips, y);
    const index = zone ?? clips.findLastIndex(c => c.y <= y);
    view.highlight(clips[index]?.id ?? null, zone === null);
  }
  function patch(change, clientY) {
    const item = state.items.find(p => p.id === change.id);
    const original = papers.find(p => p.id === change.id);
    if (!town || !clips.length || !original || !item) return api.patch(change);
    const y = change.y ?? original.y;
    const paper = measure(item, y, 0, change);
    const plan = L.drop(clips, papers.filter(p => p !== original), paper, clientY == null ? original.y : at(clientY));
    if (!plan) {
      if (clientY == null || L.zone(clips, at(clientY)) !== null) full();
      render(state);
      return;
    }
    if (calm.matches) nodes.get(change.id).style.top = plan.y + 'px';
    const moved = { ...change, y: plan.y };
    // 手里这张已跟到指针处，只让它从放手位置滑到合法落点。
    return saveShift('move', {}, [...plan.moves, moved]);
  }
  // 新纸先根据抓点认区，再让下一枚夹子和后面的内容一起让位。
  async function room(point, height, grab = point.y, id) {
    if (!clips.length) return true;
    const paper = { y: point.y, top: point.y, bottom: point.y + height };
    const plan = L.drop(clips, papers.filter(p => p.id !== id), paper, grab);
    if (!plan) {
      if (L.zone(clips, grab) !== null) full();
      else warn('夹口留空，请放在分隔线上方或下方', 'Leave the clip clear. Drop above or below the divider.');
      return false;
    }
    point.y = plan.y;
    return !(plan.moves.length || adjustments.length) || saveShift('move', {}, plan.moves);
  }
  return { wrap, sync, height, patch, room, highlight, at, relabel: () => view.relabel(), active: () => !!clips.length,
    busy: () => !!pending || !!view?.isBusy?.(), flush: async () => !pending && !sliding && (await view?.flush?.()) !== false };
})();
