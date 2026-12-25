// 回形针只保留一个视图，滚进视野夹住字条，滚出去横卧在页顶或页底。
window.createTownClips = function createTownClips({ board, viewport, tool, locale, insert, slide, change, remove, busy, pushY = c => c.y }) {
  const colors = [
    ['杏橘', 'Apricot', '#b5735f', '#efaf98'], ['海蓝', 'Sea blue', '#5781a0', '#a5cbe4'],
    ['青绿', 'Sage', '#618f79', '#a8d1af'], ['藤紫', 'Lilac', '#89749c', '#c8b3de'],
    ['蜂蜜', 'Honey', '#aa8135', '#f2c66e'], ['莓红', 'Berry', '#b0566a', '#e99ba9'],
    ['湖青', 'Teal', '#428985', '#91cdc4'], ['栗棕', 'Chestnut', '#93694a', '#d1ac90'],
  ];
  const text = (zh, en) => locale() === 'en' ? en : zh;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
  const halfBand = 42;
  const titleOnly = title => Array.from(title.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\ud800-\udfff]/gu, '')).slice(0, 24).join('');
  const colorName = c => text(colors[c][0], colors[c][1]);
  const titleFor = c => c.title || text(`${colorName(c.color)}回形针`, `${colorName(c.color)} paperclip`);
  function make(parent, tag, className) {
    const el = document.createElement(tag);
    if (tag === 'button') el.type = 'button';
    el.className = className;
    parent.append(el);
    return el;
  }
  function label(el, value, tip = false) {
    el.setAttribute('aria-label', value);
    if (tip) el.title = value;
  }
  function tint(el, color) {
    el.style.setProperty('--clip-edge', colors[color][2]);
    el.style.setProperty('--clip-tint', colors[color][3]);
    el.style.setProperty('--clip-angle', `${[-4, -5, 3, -4, 3, -3, 4, -3][color]}deg`);
  }
  // 夹住字条时只画露在纸前面的一截。路径和颜色全是内置值，标题另用 textContent。
  function wire(color, hook = false) {
    const ink = ['#ed936c', '#77b5d1', '#91c09c', '#b591cb', '#efbf61', '#e88292', '#75c1b8', '#bc936f'][color];
    const path = hook
      ? 'M4 17 C3 8 7 4 13.1 3.6 Q23.5 3.1 23.4 14.5 L22.4 45.8 Q22.3 55.5 14.2 54 C8.3 53.7 8.3 49 8.5 43 L9.4 24'
      : 'M25.5 19.7 C26 26.8 25.4 45 24.8 53.4 Q24 65.1 13.2 64.3 C6 64 2.3 58.8 2.9 52 L4.8 13.4 C5.8 .3 22.7 .4 21.9 14.5 L20.5 44.4 Q19.7 52.2 14.3 51.9 C9.4 51.4 9 47.1 9.5 42 L10.4 19';
    const shine = hook ? 'M6 10q2-5 7-6M9 36l-.4 8' : 'M6 12Q7 6 13 5M4 32l-.5 9M25 24l-.1 4';
    return `<svg class="clip-wire${hook ? ' clip-hook' : ''}" aria-hidden="true" viewBox="-1 0 31 ${hook ? 59 : 69}" fill="none" stroke-linecap="round" stroke-linejoin="round">
      <path d="${path}" stroke="#624333" stroke-width="5.6"/>
      <path d="${path}" stroke="${ink}" stroke-width="3.25" transform="translate(-.16 -.21)"/>
      <path d="${shine}" stroke="#fff4d8" stroke-width="1.2" opacity=".8"/></svg>`;
  }

  const rail = make(document.body, 'div', 'clip-rail');
  const trace = make(rail, 'div', 'clip-trace');
  const popup = make(document.body, 'div', 'clip-popup');
  trace.hidden = popup.hidden = true;
  const page = { above: 0, below: 0 };
  let key, rows = [], editable = false, supply = 0, saving = false;
  let panel, drag, trip, origin, tap, arrivalTimer, landing;
  function restock() {
    supply = colors.findIndex((_, index) => !rows.some(r => r.clip.color === index));
    if (supply < 0) supply = rows.length % colors.length;
    tool.innerHTML = wire((supply + 1) % 8) + wire((supply + 3) % 8) + wire(supply);
  }
  function buildRow(id) {
    const band = make(rail, 'div', 'clip-band');
    const nav = make(band, 'button', 'clip-nav');
    const metal = make(nav, 'span', 'clip-metal');
    const slip = make(band, 'button', 'clip-slip');
    const more = make(band, 'button', 'clip-more ink-button more');
    nav.dataset.id = band.dataset.id = id;
    more.innerHTML = icon('more');
    more.setAttribute('aria-haspopup', 'menu');
    more.setAttribute('aria-expanded', 'false');
    const row = { band, nav, metal, slip, more };
    nav.addEventListener('pointerdown', e => grab(e, row));
    slip.addEventListener('pointerdown', e => grab(e, row));
    nav.onclick = e => jump(row, e);
    slip.onclick = () => open(row, true);
    more.onclick = () => panel?.row === row ? close(true) : open(row, false);
    return row;
  }
  function display(row, clip) {
    const { band, nav, metal, slip, more } = row;
    const { color, title, autoCarry } = clip;
    if (color !== row.clip?.color) {
      tint(band, color);
      metal.innerHTML = wire(color) + wire(color, true);
    }
    if (title !== row.clip?.title || autoCarry !== row.clip?.autoCarry) {
      band.classList.toggle('titled', !!title);
      slip.hidden = !title;
      slip.replaceChildren();
      nav.querySelector('.clip-thumbtack')?.remove();
      if (autoCarry) make(title ? slip : nav, 'i', 'clip-thumbtack');
      if (title) make(slip, 'span', 'clip-title').textContent = title;
    }
    row.clip = clip;
    nav.dataset.label = titleFor(clip);
    label(nav, titleFor(clip) + text('，单击跳转，双击返回', '. Click to jump, double-click to return'));
    label(slip, title ? text('修改标题', 'Edit title') : text('写标题', 'Add title'), editable);
    label(more, text('回形针选项', 'Paperclip options'));
    slip.disabled = more.hidden = !editable;
    if (!editable) slip.removeAttribute('title');
  }

  // 横排缩略只占按钮本身的位置。放不下时可在该排滚轮翻页，手账其他位置照常滚动。
  function arrange() {
    if (!rows.length) return;
    const { clientHeight: h, clientWidth: w, scrollTop: top } = viewport;
    const pitch = matchMedia('(pointer: coarse)').matches ? 44 : 30;
    const limit = Math.max(1, Math.floor((w - 28) / pitch));
    const piles = { above: [], below: [] };
    let current;
    for (const row of rows) {
      const { band, nav, clip } = row;
      const y = pushY(clip) + halfBand - top + (drag?.row && clip.y >= drag.row.clip.y ? drag.delta : 0);
      // 纸条倾斜时也要给相邻一排缩略留出可点击的整行。手里正拉着的夹子仍然跟手。
      const upper = row === rows[0] ? halfBand : 74;
      const lower = row === rows.at(-1) ? halfBand : 74;
      const place = drag?.moving && drag.row === row ? 'inside'
        : y < upper ? 'above' : y > h - lower ? 'below' : 'inside';
      if (place !== nav.dataset.place) {
        band.dataset.place = nav.dataset.place = place;
        band.classList.toggle('mini', place !== 'inside');
      }
      if (place === 'inside') {
        band.hidden = false;
        band.style.transform = `translate3d(0,${y - halfBand}px,0)`;
      } else piles[place].push(row);
      if (y - halfBand <= h * .28) current = row;
    }
    for (const place of ['above', 'below']) {
      const pile = piles[place];
      page[place] = clamp(page[place], 0, Math.max(0, pile.length - limit));
      pile.forEach(({ band }, i) => {
        const slot = i - page[place];
        band.hidden = slot < 0 || slot >= limit;
        if (band.hidden) return;
        const x = 11 + slot * pitch;
        band.style.transform = `translate3d(${x}px,${place === 'above' ? 2 : h - 38}px,0)`;
        band.style.setProperty('--clip-tip-x', `${Math.max(-x + 9, Math.min(-10, w - x - 232))}px`);
      });
    }
    for (const row of rows) {
      if (row === (trip?.row || current)) row.nav.setAttribute('aria-current', 'location');
      else row.nav.removeAttribute('aria-current');
    }
  }
  function highlight(id, blocked = false) {
    for (const { band, clip } of rows) {
      band.classList.toggle('target', clip.id === id);
      band.classList.toggle('blocked', clip.id === id && blocked);
    }
  }
  function greet(row) {
    for (const r of rows) r.band.classList.toggle('arrived', r === row);
    clearTimeout(arrivalTimer);
    if (!row) return;
    arrivalTimer = setTimeout(() => row.band.classList.remove('arrived'), 690);
    if (reduced.matches) return;
    row.metal.animate([{ scale: .8 }, { scale: 1.21, offset: .4 }, { scale: 1 }], { duration: 290, easing: 'ease-out' });
    row.slip.animate([{ translate: '-5px' }, { translate: '4px' }, { translate: '-1px' }, { translate: '0' }], { duration: 340, easing: 'ease-out' });
  }
  function stopTrip() {
    if (!trip) return;
    cancelAnimationFrame(trip.frame);
    trip = null;
    arrange();
  }
  function travel(goal, row) {
    stopTrip();
    const start = viewport.scrollTop;
    const end = clamp(goal, 0, viewport.scrollHeight - viewport.clientHeight);
    const duration = Math.min(430, 194 + Math.abs(end - start) * .135);
    const now = performance.now();
    trip = { row, duration };
    function step(time) {
      const t = reduced.matches || Math.abs(end - start) < 3 ? 1 : clamp((time - now) / duration, 0, 1);
      viewport.scrollTop = start + (end - start) * (1 - (1 - t) ** 3);
      if (t < 1) trip.frame = requestAnimationFrame(step);
      else { trip = null; greet(row); }
      arrange();
    }
    step(now);
  }
  function jump(row, event) {
    if (busy() || drag) return;
    const dest = clamp(row.clip.y - Math.min(62, viewport.clientHeight * .11), 0, viewport.scrollHeight - viewport.clientHeight);
    if (event.detail) tap = { time: performance.now(), x: event.clientX, y: event.clientY };
    if (origin?.row !== row || Math.abs(viewport.scrollTop - dest) > 5) origin = { row, top: viewport.scrollTop };
    travel(dest, row);
  }
  // 第一击后夹子已随纸移动。仍以原来的落指点识别第二击，不在纸上留拦截点击的透明层。
  document.addEventListener('pointerdown', e => {
    if (!popup.contains(e.target) && !panel?.row.more.contains(e.target)) close(true);
    const previous = tap;
    tap = null;
    stopTrip();
    if (e.button || !origin || !previous || performance.now() - previous.time > 340
      || Math.hypot(e.clientX - previous.x, e.clientY - previous.y) > 6) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    rail.setPointerCapture(e.pointerId);
    travel(origin.top);
    origin = null;
  }, true);
  viewport.addEventListener('scroll', () => { close(true); arrange(); followScroll(); }, { passive: true });
  viewport.addEventListener('wheel', () => { stopTrip(); tap = null; }, { passive: true });
  rail.addEventListener('wheel', e => {
    if (e.ctrlKey) return;
    e.preventDefault();
    stopTrip();
    tap = null;
    const place = e.target.closest('.clip-nav')?.dataset.place;
    const dy = e.deltaY * (e.deltaMode ? 24 : 1);
    if (place && place !== 'inside') {
      const was = page[place];
      page[place] += Math.sign(dy);
      arrange();
      if (page[place] !== was) return;
    }
    viewport.scrollTop += dy;
  }, { passive: false });

  // 编辑器单独挂在窗口上，不随面板同步重建输入框，也不把中文组字拆开。
  async function commit(fn) {
    saving = true;
    try { return await fn(); }
    finally { saving = false; }
  }
  async function close(accept) {
    if (!panel) return true;
    if (accept && panel.composing) return false;
    const { row, input, draft } = panel;
    panel = null;
    row.band.classList.remove('editing');
    row.more.setAttribute('aria-expanded', 'false');
    popup.hidden = true;
    popup.replaceChildren();
    if (!input || !accept) return true;
    draft.title = titleOnly(input.value).trim();
    if (!Object.keys(draft).some(k => draft[k] !== row.clip[k])) return true;
    const scope = key;
    const ok = await commit(() => change(row.clip.id, draft));
    if (ok && row.band.isConnected) greet(row);
    // 写入失败时让用户可以重试；已经翻日或切账号就不能把草稿带去另一张纸。
    if (!ok && scope === key && row.band.isConnected && !panel) open(row, true, draft);
    return ok;
  }
  function position() {
    const { row, input } = panel;
    const box = (input ? (row.slip.hidden ? row.nav : row.slip) : row.more).getBoundingClientRect();
    const h = popup.offsetHeight;
    const top = input ? box.top + (box.height - h) / 2 : box.bottom + h + 8 > innerHeight ? box.top - h - 3 : box.bottom;
    popup.style.top = `${clamp(top, viewport.getBoundingClientRect().top + 12, innerHeight - h - 9)}px`;
    popup.style.left = `${clamp(box.left, 14, innerWidth - popup.offsetWidth - 12)}px`;
  }
  function menu(row) {
    const palette = make(popup, 'div', 'clip-palette swatches');
    const entry = (iconName, className, run) => {
      const button = iconButton(iconName, '', run, 'menu-item ' + className);
      button.dataset.menuIcon = iconName;
      button.setAttribute('role', 'menuitem');
      make(button, 'span', '');
      popup.append(button);
      return button;
    };
    const rename = (button, value) => {
      label(button, value, true);
      button.querySelector('span').textContent = value;
    };
    // 菜单中的换色、带到明天都是一次点击完成，保留同一枚针的其余设置。
    async function set(patch) {
      if (busy() || saving) return;
      close(false);
      const { id, title, color, autoCarry } = row.clip;
      const ok = await commit(() => change(id, { title, color, autoCarry, ...patch }));
      if (ok && row.band.isConnected) greet(row);
    }
    colors.forEach((_, i) => {
      const swatch = make(palette, 'button', 'clip-color swatch');
      swatch.dataset.color = i;
      swatch.style.setProperty('--swatch', colors[i][3]);
      swatch.setAttribute('aria-pressed', String(i === row.clip.color));
      swatch.onclick = () => i === row.clip.color ? close(false) : set({ color: i });
    });
    const write = entry('copySignEdit', 'clip-write', () => open(row, true));
    const carry = entry(row.clip.autoCarry ? 'unautoCarry' : 'autoCarry', 'clip-carry', () => set({ autoCarry: !row.clip.autoCarry }));
    const tear = entry('tear', 'clip-tear tear', async () => {
      if (busy() || saving) return;
      close(false);
      const r = row.nav.getBoundingClientRect();
      const air = fly(r.left + r.width / 2, r.top + r.height / 2, row.clip.color);
      row.band.classList.add('docking');
      flyBack(air);
      try { await commit(() => remove(row.clip.id)); }
      finally { row.band.classList.remove('docking'); }
    });
    panel.relabel = () => {
      label(popup, text('回形针选项', 'Paperclip options'));
      Array.from(palette.children).forEach((button, i) => label(button, colorName(i), true));
      rename(write, row.clip.title ? text('修改标题', 'Edit title') : text('写标题', 'Add title'));
      rename(carry, row.clip.autoCarry ? text('不用带到明天', 'Stop carrying over') : text('带到明天', 'Carry over tomorrow'));
      rename(tear, text('撕掉', 'Tear off'));
    };
    panel.relabel();
    write.focus({ preventScroll: true });
  }
  function open(row, editing, initial = row.clip) {
    if (!editable || busy() || saving || drag) return;
    close(false);
    panel = { row };
    popup.hidden = false;
    popup.classList.toggle('clip-edit', editing);
    popup.classList.toggle('clip-menu', !editing);
    popup.classList.toggle('more-menu', !editing);
    popup.setAttribute('role', editing ? 'group' : 'menu');
    row.more.setAttribute('aria-expanded', 'true');
    if (editing) {
      row.band.classList.add('editing');
      edit(row, initial);
    } else {
      closeMenus();
      menu(row);
    }
    position();
    if (!reduced.matches) popup.animate([{ opacity: .3, scale: .91 }, { opacity: 1, scale: 1 }], { duration: 145, easing: 'ease-out' });
  }
  function edit(row, { title, color, autoCarry }) {
    const draft = panel.draft = { color, autoCarry };
    const hook = make(popup, 'span', 'clip-sample');
    const pin = make(popup, 'button', 'clip-pin');
    const input = panel.input = make(popup, 'input', 'clip-input');
    tint(popup, color);
    hook.innerHTML = wire(color, true);
    input.value = title;
    const editor = panel;
    editor.relabel = () => {
      label(popup, text('回形针标题', 'Paperclip title'));
      input.placeholder = text('写标题', 'Add title');
      label(input, text('标题，最多 24 个字', 'Title, up to 24 characters'));
      label(pin, draft.autoCarry ? text('不用带到明天', 'Stop carrying forward') : text('自动带到明天', 'Carry forward automatically'), true);
      pin.setAttribute('aria-pressed', String(draft.autoCarry));
    };
    input.addEventListener('compositionstart', () => { editor.composing = true; });
    input.addEventListener('compositionend', () => {
      editor.composing = false;
      input.value = titleOnly(input.value);
      if (editor === panel && !popup.contains(document.activeElement)) close(true);
    });
    input.oninput = e => {
      if (!e.isComposing && !editor.composing && input.value !== titleOnly(input.value)) input.value = titleOnly(input.value);
    };
    pin.onclick = () => { draft.autoCarry = !draft.autoCarry; editor.relabel(); input.focus(); };
    editor.relabel();
    input.focus({ preventScroll: true });
  }
  popup.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.isComposing || panel.composing) return;
    if (!panel.input && ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
      e.preventDefault();
      const horizontal = e.key === 'ArrowLeft' || e.key === 'ArrowRight';
      const buttons = [...popup.querySelectorAll(horizontal ? '.clip-color' : '.menu-item')];
      const index = buttons.indexOf(e.target);
      const step = e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 1;
      const next = index < 0 ? (horizontal ? panel.row.clip.color : 0) : (index + step + buttons.length) % buttons.length;
      buttons[next].focus({ preventScroll: true });
    }
    if (e.key === 'Escape' || (e.key === 'Enter' && e.target === panel.input)) {
      e.preventDefault();
      const trigger = panel.row.more;
      close(e.key === 'Enter');
      if (e.key === 'Escape') trigger.focus({ preventScroll: true });
    }
  });
  popup.addEventListener('focusout', e => {
    if (e.relatedTarget && !popup.contains(e.relatedTarget) && e.relatedTarget !== panel?.row.more) close(true);
  });
  popup.addEventListener('pointerdown', e => e.stopPropagation());

  // 松手、取消和撕掉共用这枚手里的夹子。飞回文具栏时不生成纸屑。
  function fly(x, y, color) {
    const air = make(document.body, 'span', 'clip-air');
    air.innerHTML = wire(color);
    air.style.translate = `${x}px ${y}px`;
    return air;
  }
  function flyBack(air) {
    const r = tool.getBoundingClientRect();
    const x = r.left + r.width * .68, y = r.top + r.height / 2;
    const rect = air.getBoundingClientRect();
    const dx = x - rect.left - rect.width / 2, dy = y - rect.top - rect.height / 2;
    const distance = Math.hypot(dx, dy);
    const done = () => { air.remove(); bounce(); };
    if (reduced.matches) { done(); return; }
    const lift = Math.min(105, distance * .13, Math.max(0, rect.top - 14));
    const frames = Array.from({ length: 19 }, (_, i) => {
      const t = i / 18, u = 4 * t * (1 - t);
      const angle = 17 - u * 19 + t * 11;
      return { transform: `translate(-50%,-50%) translate(${dx * t}px,${dy * t - lift * u}px) rotate(${angle}deg) scale(${1 - t * .29})` };
    });
    const motion = air.animate(frames, { duration: clamp(220 + distance * .23, 225, 540), easing: 'cubic-bezier(.2,.4,.2,1)', fill: 'forwards' });
    motion.oncancel = motion.onfinish = done;
  }
  function bounce() {
    if (!reduced.matches) tool.animate([{ scale: .93, rotate: '-4deg' }, { scale: 1.08, rotate: '3deg' }, { scale: 1, rotate: '0deg' }], { duration: 250, easing: 'ease-out' });
  }
  // 松手就飞。保存回执和飞行独立完成，广播比回执早到也只显示手里这一枚。
  function finishLanding(f, abort = false) {
    if (f !== landing || (!abort && !(f.arrived && f.row))) return;
    landing = null;
    f.motion?.cancel();
    f.air.remove();
    if (!f.row) return;
    const { band, metal } = f.row;
    band.style.visibility = '';
    band.classList.remove('docking');
    if (abort || reduced.matches) return;
    // 沿用贴纸落下时的轻压、回弹，接缝处大小和角度连续。
    metal.animate([{ transform: 'translateY(-2px) scale(1.07)' },
      { transform: 'scale(1.035,.94)', offset: .44 }, { transform: 'none' }],
      { duration: 170, easing: 'ease-out' });
    band.animate([{ opacity: .8 }, { opacity: 1 }], { duration: 135 });
  }
  function followScroll() {
    const f = landing;
    if (!f) return;
    // 滚轮中止自动滚动时，按剩余路程修正落点，不能飞向旧的屏幕坐标。
    if (f.scroll && trip === f.scroll) return;
    const progress = f.arrived ? 1 : f.motion?.effect.getComputedTiming().progress || 0;
    const offset = clamp(f.end - viewport.scrollTop, halfBand - f.target, viewport.clientHeight - halfBand - f.target);
    f.air.style.translate = '0 ' + offset * progress + 'px';
  }
  function launch(d, y) {
    const { air, color } = d, box = viewport.getBoundingClientRect();
    const rect = air.getBoundingClientRect();
    const x0 = rect.left + rect.width / 2, y0 = rect.top + rect.height / 2;
    const top = viewport.scrollTop;
    const end = Math.max(0, clamp(top, y + halfBand * 2 + 42 - box.height, y - 42));
    if (end > top && viewport.scrollHeight < end + box.height) board.style.height = Math.ceil(end + box.height) + 'px';
    const f = landing = { air, color, y, end, target: y + halfBand - end, existing: new Set(rows), arrived: reduced.matches };
    if (Math.abs(end - top) > 1) {
      travel(end);
      f.scroll = trip;
    }
    const dx = box.left + 28 - x0, dy = box.top + y + halfBand - end - y0;
    const distance = Math.hypot(dx, dy);
    // 跨过长板时纸面在针下滚过，针始终在窗口内，最后才交给已到达的夹口。
    const duration = reduced.matches ? 0 : Math.max(clamp(125 + distance * .23, 175, 355), (f.scroll?.duration || 0) + 26);
    const lift = Math.min(34, distance * .1, Math.max(0, y0 - box.top - 20));
    const angle = [-8, -10, 6, -8, 6, -6, 8, -6][color];
    const scale = Number(air.style.scale || 1);
    air.style.scale = air.style.translate = '';
    const frames = Array.from({ length: 25 }, (_, i) => {
      const t = i / 24, arc = 4 * t * (1 - t);
      const x = x0 + dx * t, y = y0 + dy * t - lift * arc;
      const rotate = 17 + (angle - 17) * t + Math.sign(dx) * arc * 13;
      return { transform: 'translate(-50%,-50%) translate(' + x + 'px,' + y + 'px) rotate(' + rotate + 'deg) scale(' + (scale + (.75 - scale) * t) + ')' };
    });
    air.style.transform = frames.at(-1).transform;
    if (duration) {
      f.motion = air.animate(frames, { duration, easing: 'cubic-bezier(.22,.54,.28,1)', fill: 'both' });
      f.motion.onfinish = () => {
        if (landing !== f) return;
        f.arrived = true;
        followScroll();
        finishLanding(f);
      };
    }
    return duration * .72;
  }
  async function dock(d) {
    const y = Math.round(d.y - board.getBoundingClientRect().top - halfBand);
    const ok = await commit(() => insert(y, d.color, to => launch(d, to)));
    if (key !== d.key || (ok && landing?.row)) return;
    if (landing?.air === d.air) {
      const f = landing;
      const r = d.air.getBoundingClientRect();
      finishLanding(f, true);
      stopTrip();
      fitBoardHeight();
      if (!f.row) flyBack(fly(r.left + r.width / 2, r.top + r.height / 2, d.color));
    } else if (d.air.isConnected) flyBack(d.air);
  }

  function inside(d) {
    const r = d.rect;
    return d.x >= r.left && d.x < r.right && d.y >= r.top && d.y < r.bottom;
  }
  function preview(d) {
    if (d.row) {
      d.delta = slide(d.row.clip.id, d.y - d.y0 + viewport.scrollTop - d.top, false);
      arrange();
      return;
    }
    const distance = Math.hypot(d.x - d.x0, d.y - d.y0);
    const tension = reduced.matches ? 1 : Math.min(1, distance / 60);
    const follow = .45 + .55 * tension ** 2;
    const x = d.x0 + (d.x - d.x0) * follow;
    const y = d.y0 + (d.y - d.y0) * follow;
    d.air.style.translate = `${x}px ${y}px`;
    d.air.style.scale = String(.68 + .32 * tension);
    trace.hidden = !inside(d);
    trace.style.transform = `translateY(${d.y - d.rect.top}px)`;
  }
  // 与整张纸靠边翻页的加速度一致。新夹子还没有真实坐标，用临时占位给纸尾留出拖动空间。
  function scrollEdge(now) {
    const d = drag;
    if (!d?.moving) return;
    d.frame = 0;
    const up = d.y - d.rect.top, down = d.rect.bottom - d.y;
    const pressure = 1 - Math.min(up, down) / Math.min(120, d.rect.height / 4);
    if (!inside(d) || pressure <= 0) return;
    const speed = (up < down ? -1 : 1) * d.rect.height * pressure * (1 + pressure);
    const requested = d.y - d.y0 + viewport.scrollTop - d.top;
    if (d.row && (requested - d.delta) * Math.sign(speed) > 1) return;
    const dy = speed * Math.min(50, now - d.tick) / 1000 + d.remainder;
    d.tick = now;
    d.remainder = dy;
    if (Math.abs(dy) >= 1) {
      const before = viewport.scrollTop;
      if (!d.row && dy > 0 && before + viewport.clientHeight + dy > viewport.scrollHeight) {
        d.tail ??= make(board, 'div', 'clip-tail');
        d.tail.style.top = `${Math.min(20000, before + viewport.clientHeight + 160)}px`;
      }
      viewport.scrollTop += dy;
      if (viewport.scrollTop === before) return;
      d.remainder -= viewport.scrollTop - before;
      preview(d);
    }
    d.frame = requestAnimationFrame(scrollEdge);
  }
  function grab(e, row) {
    if (e.button !== 0 || !e.isPrimary || drag || !editable || busy() || saving || row?.band.classList.contains('mini')) return;
    if (landing) {
      if (!landing.row) return;
      landing.arrived = true;
      finishLanding(landing);
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    drag = { row, key, color: supply, target: e.currentTarget, pointer: e.pointerId, top: viewport.scrollTop,
      rect: viewport.getBoundingClientRect(), x0: e.clientX, y0: e.clientY, delta: 0 };
  }
  tool.addEventListener('pointerdown', e => grab(e));
  tool.onclick = () => { if (!saving && !busy()) nudgeKit(tool); };
  window.addEventListener('pointermove', e => {
    const d = drag;
    if (!d || e.pointerId !== d.pointer) return;
    d.x = e.clientX;
    d.y = e.clientY;
    if (!d.moving) {
      if (Math.hypot(d.x - d.x0, d.y - d.y0) < 6) return;
      d.moving = true;
      document.body.classList.add('is-pinching');
      if (d.row) d.row.band.classList.add('sliding');
      else {
        d.air = fly(d.x0, d.y0, d.color);
        tint(trace, d.color);
        tool.classList.add('pulling');
        bounce();
      }
    }
    preview(d);
    if (!d.frame) {
      d.tick = performance.now();
      d.remainder = 0;
      d.frame = requestAnimationFrame(scrollEdge);
    }
  });
  function release(cancelled, e) {
    const d = drag;
    if (!d || (e && d.pointer !== e.pointerId)) return;
    drag = null;
    if (d.target.hasPointerCapture(d.pointer)) d.target.releasePointerCapture(d.pointer);
    if (!d.moving) return;
    cancelAnimationFrame(d.frame);
    document.body.classList.remove('is-pinching');
    if (e && !cancelled) { d.x = e.clientX; d.y = e.clientY; }
    if (d.row) {
      d.row.band.classList.remove('sliding');
      if (cancelled || !inside(d)) {
        slide(d.row.clip.id, 0, 'cancel');
        arrange();
      } else {
        const delta = d.y - d.y0 + viewport.scrollTop - d.top;
        void commit(() => slide(d.row.clip.id, delta, true)).then(() => { arrange(); greet(d.row); });
      }
    } else {
      trace.hidden = true;
      tool.classList.remove('pulling');
      if (!cancelled && inside(d)) void dock(d).finally(() => d.tail?.remove());
      else { d.tail?.remove(); flyBack(d.air); }
    }
    // 浏览器仍可能在指针释放后合成一次单击，避免拖完又跳转或打开编辑器。
    const suppress = event => { event.preventDefault(); event.stopImmediatePropagation(); };
    d.target.addEventListener('click', suppress, true);
    setTimeout(() => d.target.removeEventListener('click', suppress, true), 0);
  }
  window.addEventListener('pointerup', e => release(false, e));
  window.addEventListener('pointercancel', e => release(true, e));
  window.addEventListener('lostpointercapture', e => release(true, e));
  window.addEventListener('blur', () => { release(true); close(true); });
  document.addEventListener('keydown', e => {
    if (drag && e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      release(true);
    }
  }, true);
  function cancel() {
    if (landing) finishLanding(landing, true);
    stopTrip();
    release(true);
    close(false);
    tap = origin = null;
    highlight(null);
  }
  function labelTool() {
    label(tool, text('拖出回形针，给手账分区', 'Drag out a paperclip to start a section'), true);
  }
  function relabel() {
    labelTool();
    for (const row of rows) display(row, row.clip);
    if (panel) { panel.relabel(); position(); }
  }
  function sync(next) {
    if (next.key !== key) {
      cancel();
      key = next.key;
      page.above = page.below = 0;
    }
    editable = next.editable;
    tool.hidden = !next.available || !editable;
    labelTool();
    const old = new Map(rows.map(row => [row.clip.id, row]));
    rows = next.clips.map(clip => {
      const row = old.get(clip.id) || buildRow(clip.id);
      old.delete(clip.id);
      display(row, clip);
      if (landing && !landing.row && !landing.existing.has(row) &&
          clip.color === landing.color && (clip.rawY ?? clip.y) === landing.y) {
        landing.row = row;
        row.band.classList.add('docking');
        row.band.style.visibility = 'hidden';
      }
      return row;
    });
    for (const row of old.values()) row.band.remove();
    if (panel && (!editable || !rows.includes(panel.row))) close(false);
    if (drag && (!editable || (drag.row && !rows.includes(drag.row)))) release(true);
    viewport.classList.toggle('has-clips', !!rows.length);
    restock();
    arrange();
    if (landing) finishLanding(landing);
  }
  new ResizeObserver(() => {
    arrange();
    if (panel) position();
  }).observe(viewport);
  return { sync, highlight, cancel, relabel, arrange, isBusy: () => !!(panel || drag || saving || landing),
    flush: async () => !drag && !saving && close(true) };
};
