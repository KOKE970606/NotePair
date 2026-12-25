// 两套目录与「自己动手」演示。AI 的八幕播放交给 handbookTour。
function mount(state) {
  const msg = (key, params) => NotePair.t('guide.' + key, params);
  const english = NotePair.locale === 'en';
  const root = document.getElementById('db-story');
  const el = (s) => root.querySelector(s);
  const shared = 'open closed pet pet-cue tray signs';
  const localized =
    'fold cup plan focus memo pair words map meeting proposal result ai-kb ai-art days-ready paper wall days-month days-past blank format pull nopaper count month sipped sips waterpaper pre pad chosen album loadmap carry evening quadrant pmenu source more context smenu drag folded quick backnote';
  const assets = (list, dir) => list.split(' ').map((key) => [key, dir + key + '.webp']);
  const images = Object.fromEntries([
    ...assets(shared, 'media/'),
    ...assets(localized, english ? 'media/en/' : 'media/'),
  ]);
  const shelf = el('#db-shelf'),
    home = el('#db-home'),
    stage = el('#db-stage');
  const area = el('#db-window'),
    detail = el('#db-detail'),
    pause = el('[data-go=pause]'),
    speedBtn = el('[data-go=speed]');
  const reduced = matchMedia('(prefers-reduced-motion:reduce)');
  // 每步依次为时长（毫秒）、结果画面、提示图标、动作坐标、手势与放大中心。
  // 连续绘制的口袋和桌面贴用动作时间段代替坐标。其余坐标按画面百分比。
  const guides = [
    {
      first: 'nopaper',
      steps: [
        [2650, 'pocket', 'pet', [0, 4660]],
        [2110, 'pocket', 25, [4660, 7250]],
        [3040, 'pocket', 11, [7250, 12300]],
        [2600, 'pull', 25, [77.5, 13, 24, 34], 'drag'],
        [2690, 'format', 25, null, 'write'],
        [2840, 'context', msg('rightClick'), [26.5, 34], 'right', [9, 51, 1.5]],
      ],
    },
    {
      first: 'paper',
      steps: [
        [3100, 'paste', 'Ctrl + V'],
        [2560, 'pmenu', 0, [89.7, 40.9], 'tap', [96, 46, 1.65]],
        [2320, 'tray', 18, [6, 13], 'tap', [2, 3, 1.85]],
        [2650, 'wall', 22, [17.4, 26.1, 52, 48], 'drag', [2, 3, 1.85]],
        [3610, 'wall', 22, null, 'filter'],
      ],
    },
    {
      first: 'sips',
      steps: [
        [2540, 'sipped', 28, [48.7, 23], 'tap', [36, 23, 1.35]],
        [2220, 'tray', 18, [6, 13], 'tap', [2, 3, 1.85]],
        [2930, 'waterpaper', 19, [12.3, 20, 50, 51], 'drag', [2, 3, 1.85]],
      ],
    },
    {
      first: 'cup',
      steps: [
        [3200, 'desk', 25, [0, 4150]],
        [2770, 'desk', 25, [4150, 8300]],
        [3270, 'desk', 6, [8300, 12300]],
      ],
    },
    {
      first: 'pre',
      steps: [
        [2400, 'pad', 23, [83.5, 12.7, 32, 45], 'drag'],
        [2180, 'album', 10, [53.29, 92.56], 'tap', [48, 97, 1.45]],
        [2710, 'chosen', '›', [90, 50], 'twice'],
        [3250, 'loadmap', 23, [50, 94.54], 'tap'],
      ],
    },
    {
      first: 'meeting',
      steps: [
        [2210, 'tray', 18, [6, 13], 'tap', [2, 3, 1.85]],
        [3080, 'source', 21, [12.2, 26, 51, 49], 'drag', [2, 3, 1.85]],
        [3480, 'days-past', 30, [90.57, 68.48], 'tap', [94, 50, 1.37]],
      ],
    },
    {
      first: 'pet',
      steps: [
        [2060, 'blank', 'pet', [50, 45], 'double'],
        [2100, 'tray', 18, [6.1, 12.9], 'tap', [2, 3, 1.85]],
        [2590, 'count', 20, [18, 20, 47, 49], 'drag', [2, 3, 1.85]],
        [3050, 'month', msg('month'), [28.2, 15.6], 'tap', [30, 22, 1.24]],
      ],
    },
    {
      first: 'meeting',
      steps: [
        [2540, 'days-month', 24, [72, 13, 51, 53], 'drag'],
        [2840, 'days-past', 24, [54.55, 50.55], 'tap', [54, 51, 1.4]],
        [3510, 'days-ready', 26, [93.7, 13, 49, 51], 'drag', [96, 5, 1.53]],
      ],
    },
  ];
  const data = window.stepsCopy();
  let manual = false,
    current = -1,
    duration = 0,
    elapsed = 0,
    stamp = 0,
    playing = false,
    frame = 0,
    previous = '',
    rate = 1;
  // 目录卡片的倾角、构图比例、画面截取位置都沿用手账原稿。
  const cards = [
    [-1.7, 1.15],
    [-1.4, 1.38],
    [-1.7, 1.31],
    [-1.8, 1.22],
    [-1.6, 1.41],
    [-1.7, 1.4],
    [-1.15, 1.19],
    [1.7, 1.15],
  ];
  function pen(path) {
    return '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="' + path + '"/></svg>';
  }
  el('[data-go=back]').innerHTML =
    pen('M3 11L12 3 21 11M5 10L5.6 21 10 21 10 14 15 14 15.2 20.5 19 20.8 19 10') + msg('home');
  function image(name) {
    return '<img alt="" draggable="false" src="' + images[name] + '">';
  }
  const aiCards = [
    ['08:30', msg('plan'), 'plan', 248, '10% 53%'],
    ['10:00', msg('references'), 'words', 108, '45% 81%'],
    ['12:00', msg('logDrinks'), 'cup', 100, 'center'],
    ['14:30', msg('meeting'), 'meeting', 156, '8% 48%'],
    ['16:40', msg('boxes'), 'result', 150, '99% 3%'],
    ['17:20', msg('ideas'), 'ai-kb', 149, '80% 28%'],
    ['18:30', msg('clickCount'), 'month', 166, '50% 76%'],
    ['23:00', msg('tomorrow'), 'carry', 235, '90% 51%'],
  ];
  const howCards = [
    [msg('fromBear'), msg('slip'), 'format', 217, '10% 31%'],
    [msg('browseLabel'), msg('wall'), 'wall', 156, '3% 7%'],
    [msg('log'), msg('cups'), 'cup', 200, '0 0'],
    [msg('pin'), msg('tasks'), 'drag', 128, '39% 60%'],
    [msg('sketch'), msg('useTemplate'), 'loadmap', 155, '4% 41%'],
    [msg('knowledge'), msg('original'), 'source', 181, '76% 14%'],
    [msg('keys'), msg('monthly'), 'month', 155, '50% 79%'],
    [msg('calendarLabel'), msg('digests'), 'days-month', 161, '36% 28%'],
  ];
  function catalog(toManual) {
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    playing = false;
    current = -1;
    resume = false;
    manual = toManual;
    home.hidden = false;
    stage.hidden = true;
    shelf.innerHTML =
      '<div class="db-over"><div class="db-tabrow"><button class="cursor-interaction" data-go="ai" aria-pressed="' +
      !manual +
      '">' +
      msg('ai') +
      '</button><button class="cursor-interaction" data-go="manual" aria-pressed="' +
      manual +
      '">' +
      msg('manual') +
      '</button></div><h1 class="db-title">' +
      (manual
        ? msg('byHandTitle', { bear: '<span>' + msg('bear') + '</span>' })
        : msg('aiTitle', { ai: '<span>AI</span>' })) +
      '</h1></div><div class="bear-rack"></div><button class="db-go cursor-interaction" data-go="start">' +
      (manual ? msg('start') : msg('playDay')) +
      '</button>';
    const rack = shelf.querySelector('.bear-rack');
    cards.forEach(([angle, shape], idx) => {
      const [verb, detail, pic, z, p] = manual ? howCards[idx] : aiCards[idx];
      const card = document.createElement('button');
      card.className = 'db-mini bear-card cursor-interaction';
      card.dataset.go = idx;
      if (!manual && idx === 0) card.classList.add('photo-focus');
      card.setAttribute(
        'aria-label',
        manual ? data[idx].title + ' · ' + verb + ' ' + detail : verb + ' ' + detail,
      );
      card.style.setProperty('--r', angle + 'deg');
      card.style.setProperty('--shape', shape);
      card.style.setProperty('--z', z + '%');
      card.style.setProperty('--p', p);
      card.style.setProperty('--pic', 'url(' + images[pic] + ')');
      card.innerHTML =
        (idx === 2 ? '<i class="drinks"><span></span><span></span></i>' : '<i></i>') +
        '<strong><b>' +
        verb +
        '</b>' +
        detail +
        '</strong>';
      if (manual && idx === 0) {
        const tile = card.querySelector('i');
        tile.className = 'pocket-peek';
        tile.innerHTML = '<span class="pocket-pet has-slip"></span><span class="pocket-paper"></span>';
      }
      rack.append(card);
    });
  }
  const overlays = {
    tray: [8.89, 9.92, 18.39, 19.84],

    context: [26.77, 33.75, 17.37, 43.39],

    pmenu: [78.27, 42.59, 13.21, 14.14],
  };
  // 菜单按实际面板中的位置叠放。英文菜单更宽，不能沿用中文尺寸。
  if (english)
    Object.assign(overlays, {
      context: [27.07, 33.75, 26.06, 42.29],

      pmenu: [74.81, 42.59, 16.54, 14.31],
    });
  let baseImage = '';
  function special(name) {
    if (name === 'pocket')
      return '<div class="pocket-scene"><span class="pocket-pet"></span><span class="pocket-piece"></span><span class="pocket-paper"></span><span class="real-target"></span><span class="real-hand"></span></div>';
    if (name === 'pet')
      return '<div class="pet-view"><span style="background-image:url(' + images.pet + ')"></span></div>';
    return image(name);
  }
  function change(name) {
    if (name === previous) return;
    const old = area.lastElementChild,
      node = document.createElement('div');
    node.className = 'db-sheet';
    if (!overlays[name]) baseImage = name;
    node.innerHTML = special(baseImage);
    if (current === 0 && baseImage !== 'pocket' && baseImage !== 'nopaper')
      node.insertAdjacentHTML('beforeend', '<span class="pocket-return"></span>');
    if (baseImage !== 'cup' && baseImage !== 'pet') node.classList.add('native-screen');
    if (overlays[name]) {
      const [x, y, w, h] = overlays[name],
        overlay = document.createElement('span');
      overlay.className = 'native-menu';
      if (name === 'tray') {
        overlay.classList.add('db-tray');
        const tools = document.createElement('span');
        tools.className = 'db-tray-tools';
        for (const [id, label] of [[21, msg('drawerKb')], [22, msg('drawerPhotos')], [17, msg('drawerBox')]]) {
          const tool = document.createElement('span');
          tool.innerHTML = mark(id) + '<span></span>';
          tool.lastElementChild.textContent = label;
          tools.append(tool);
        }
        overlay.append(tools);
      }
      Object.assign(overlay.style, {
        left: x + '%',
        top: y + '%',
        width: w + '%',
        height: h + '%',
        backgroundImage: name === 'tray' ? 'none' : 'url(' + images[name] + ')',
      });
      node.append(overlay);
    }
    area.append(node);
    old?.remove();
    previous = name;
  }
  let handStep = null;
  function zoomAt(point) {
    const [x, y, z] = point || [50, 50, 1];
    for (const layer of [area, detail]) {
      layer.style.transformOrigin = x + '% ' + y + '%';
      layer.style.transform = 'scale(' + z + ')';
    }
  }
  root.style.setProperty('--signs', 'url(' + images.signs + ')');
  root.style.setProperty('--peticon', 'url(' + images.pet + ')');
  root.style.setProperty('--petcue', 'url(' + images['pet-cue'] + ')');
  root.style.setProperty('--quick', 'url(' + images.quick + ')');
  root.style.setProperty('--backnote', 'url(' + images.backnote + ')');
  // 保留说明图的原编号。桌面贴上的按钮和说明共用新图形，不再从旧图集截取。
  const noteIcons = {
    more: '<circle class="dot" cx="4.7" cy="12.3" r="2.05"/><circle class="dot" cx="12" cy="11.8" r="1.95"/><circle class="dot" cx="19.2" cy="12.2" r="2.1"/>',
    fold: '<path class="shade" d="M3.7 12.4 4.1 20.8 20 20.3 20.3 12" stroke-dasharray="2.1 2.3"/><path d="M3.4 4 20.1 3.4 20.3 12 3.7 12.4Z"/><path class="red" d="M12 16.8 11.8 7.3M8.4 11 11.8 7.3 15.4 10.8"/>',
    unfold: '<path d="M3.9 4.3 20 3.7 20.4 19.8 3.6 20.3Z"/>',
    exportImage:
      '<path d="M10 3.4 14 3l-.2 7.2 3.7-.2-5.4 6.1-5.7-5.7 3.8-.1Z"/><path class="line" d="M3.5 15.5 4 20l16-.3.3-4.4"/>',
  };
  const noteSymbols = { 0: 'more', 6: 'fold', 7: 'unfold', 36: 'exportImage' };
  const drawerSymbols = { 21: 'db-books', 22: 'db-photo-stack' };
  function mark(id) {
    if (id === 'pet') return '<i class="db-sign pet" aria-hidden="true"></i>';
    if (id === 11) return '<i class="db-sign db-recall" aria-hidden="true"></i>';
    if (drawerSymbols[id]) return '<i class="db-sign ' + drawerSymbols[id] + '" aria-hidden="true"></i>';
    if (typeof id === 'string') return '<span class="db-key">' + id + '</span>';
    if (noteSymbols[id]) {
      return (
        '<svg class="db-sign db-tool" aria-hidden="true" viewBox="0 0 24 24">' +
        noteIcons[noteSymbols[id]] +
        '</svg>'
      );
    }
    return (
      '<i class="db-sign" aria-hidden="true" style="--pos:' +
      (id % 6) * 20 +
      '% ' +
      Math.floor(id / 6) * 20 +
      '%"></i>'
    );
  }
  let desk = null;
  const cap = (x) => Math.max(0, Math.min(1, x));
  const ease = (x) => x * x * (3 - 2 * x);
  const lerp = (from, to, p) => from + (to - from) * p;
  const ramp = (time, start, span) =>
    reduced.matches ? Number(time >= start + span * 0.55) : ease(cap((time - start) / span));
  function mountDesk() {
    const node = document.createElement('div');
    node.className = 'db-desk';
    const tools = '<div class="db-noteTools">' + mark(6) + mark(0) + mark(11) + '</div>';
    node.innerHTML =
      '<div class="db-wall">' +
      image('fold') +
      '</div><div class="db-app"><div class="db-bookimg">' +
      image('cup') +
      '</div><div class="db-hole" style="left:8%;top:30%;width:37.5%;height:59.5%"><div></div></div><div class="db-hole" style="left:54%;top:42%;width:33%;height:29%"><div></div></div></div><div class="db-task db-lift"><div class="db-note"></div><div class="db-folded"></div><div class="db-edge"></div>' +
      tools +
      '</div><div class="db-memo db-lift"><div class="db-note"></div>' +
      tools +
      '</div><div class="db-grab"></div>';
    node.querySelector('.db-folded').style.backgroundImage = 'url(' + images.folded + ')';

    area.replaceChildren(node);
    for (const note of node.querySelectorAll('.db-note'))
      note.style.backgroundImage = 'url(' + images.cup + ')';
    desk = {
      node,
      app: node.querySelector('.db-app'),
      holes: node.querySelectorAll('.db-hole'),
      papers: node.querySelectorAll('.db-lift'),
      grip: node.querySelector('.db-grab'),
      bars: node.querySelectorAll('.db-noteTools'),
      folded: node.querySelector('.db-folded'),
      edge: node.querySelector('.db-edge'),
    };
  }
  function rect(node, x, y, w, h) {
    Object.assign(node.style, {
      left: x / 8.1 + '%',
      top: y / 5.94 + '%',
      width: w / 8.1 + '%',
      height: h / 5.94 + '%',
    });
  }
  // 桌面与面板共用 810 × 594 的演示坐标。手动版跟随手势移动。
  function moveDesk(t) {
    if (!desk) return;
    const foldAt = 8300;
    const { app, holes, papers, grip, bars, folded, edge } = desk;
    const zoom = ramp(t, 0, 970),
      s = lerp(1, 0.617, zoom),
      x = zoom * 290,
      y = zoom * 72;
    rect(app, x, y, 810 * s, 594 * s);
    const a = ramp(t, 1880, 2050),
      b = ramp(t, 5060, 2240),
      f = ramp(t - foldAt, 1070, 1000);
    const mid = (p) => Math.sin(Math.PI * p);
    function shift(i, p, grab, mx, my, sw, sh, dx, dy, dw) {
      const lift = ramp(t, grab - 240, 220) - ramp(t, grab + (i ? 2240 : 2050), 260);
      const w = lerp(sw * s, dw, p) * (1 + 0.045 * lift);
      const left = lerp(x + mx * s, dx, p) - mid(p) * 6;
      const top = lerp(y + my * s, dy, p) - mid(p) * (i ? 37 : 27);
      const h = lerp((w * sh) / sw, 38, i ? 0 : f);
      holes[i].style.opacity = cap(lift + p * 25);
      papers[i].style.opacity = t <= 960 ? 0 : 1;
      papers[i].style.zIndex = lift > 0 ? 3 : 1;
      papers[i].style.rotate = -2.7 * mid(p) + 'deg';
      papers[i].style.boxShadow = '0 ' + (2 + lift * 7) + 'px ' + (5 + lift * 11) + 'px #32293f35';
      bars[i].style.opacity = cap((p - 0.4) * 3);
      rect(papers[i], left, top, w, h);
      return [left + w * 0.43, top + 6];
    }
    const one = shift(0, a, 1880, 72, 185, 289, 340, 28, 220, 230);
    const two = shift(1, b, 5060, 446, 258, 250, 152, 28, 50, 230);
    folded.style.opacity = ramp(t - foldAt, 1640, 420);
    edge.style.opacity = mid(f);
    bars[0].style.top = f * 1.5 + 0.4 + 'cqw';
    bars[0].style.opacity = Number(bars[0].style.opacity) * (1 - f);
    papers[0].style.opacity = Number(papers[0].style.opacity) * (1 - 0.5 * ramp(t - foldAt, 2200, 680));
    bars[0].firstElementChild.classList.toggle('db-foldTap', t - foldAt > 620 && t - foldAt < 1310);
    const closed = f > 0.96;
    if (closed !== bars[0].hasAttribute('data-closed')) {
      bars[0].toggleAttribute('data-closed', closed);
      bars[0].firstElementChild.innerHTML = closed ? noteIcons.unfold : noteIcons.fold;
    }
    const glide = ramp(t, 4180, 685),
      intro = ramp(t, 980, 615),
      reach = ramp(t - foldAt, 0, 760);
    const falling = ramp(t - foldAt, 2000, 450);
    const handX = lerp(lerp(lerp(605, one[0], intro), two[0], glide), 201, reach);
    const handY = lerp(lerp(lerp(142, one[1], intro), two[1], glide), 232, reach);
    const hold = (t > 1640 && t < 4050) || (t > 4860 && t < 7400) || (t - foldAt > 720 && t - foldAt < 1420);
    grip.style.setProperty('--pressed', hold ? 1 : 0);
    grip.style.backgroundImage = 'url(' + images[hold ? 'closed' : 'open'] + ')';
    grip.style.opacity = cap(ramp(t, 900, 260) - ramp(t, 7530, 300) + Number(t >= foldAt) - falling);
    grip.style.left = handX / 8.1 + '%';
    grip.style.top = handY / 5.94 + '%';
    grip.style.transform = 'scale(' + (hold ? 0.87 : 1) + ')';
    grip.toggleAttribute('data-fold', t >= foldAt);
  }
  let pocket = null;
  function playPocket(t) {
    if (!pocket) return;
    const [pet, slip, paper, ring, hand] = pocket;
    const r = (a, b) => ramp(t, a, b),
      mix = (a, b, k) => lerp(a, b, k);
    const pulse = (a, b) => (reduced.matches ? 0 : r(a, b * 0.4) - r(a + b * 0.4, b * 0.6));
    // 对齐正式桌宠的 90 × 110 窗口。侧袋纸角中心约 (56, 47)，演示按四倍显示。
    const left = 410,
      top = 52,
      scale = 4;
    const pocketX = left + 56 * scale,
      pocketY = top + 47 * scale;
    rect(pet, left, top, 90 * scale, 110 * scale);
    pet.classList.toggle('has-slip', t >= 1210 && t < 2810);
    const pull = r(2810, 1470),
      detach = r(3000, 355),
      land = r(4200, 440),
      back = r(8420, 810);
    const tug = pulse(2790, 540),
      pop = pulse(3040, 400),
      press = pulse(830, 310) + pulse(10330, 230) + pulse(10590, 260) + pulse(9060, 450);
    pet.style.transform =
      'translateX(' +
      (-2.5 * tug + 1.3 * pop) +
      '%) rotate(' +
      (-4 * tug + 2 * pop) +
      'deg) scale(' +
      (1 + press * 0.05 - tug * 0.03) +
      ',' +
      (1 - press * 0.08 + tug * 0.04) +
      ')';
    // 露纸姿已包含黄纸。开始拉动的同一帧切回侧站，由单独的纸角接手。
    const sx = mix(pocketX, 233, pull),
      sy = mix(pocketY, 183, pull) - Math.sin(pull * Math.PI) * 44;
    const sw = mix(14 * scale, 124, detach),
      sh = mix(12 * scale, 88, detach);
    rect(slip, sx - sw / 2, sy - sh / 2, sw, sh);
    slip.style.transform = 'rotate(' + (-7 - 5 * Math.sin(Math.PI * pull)) + 'deg)';
    slip.style.opacity = t < 2810 ? 0 : 1 - land;
    const w = mix(mix(sw, 369, land), 40, back),
      h = w * 0.66;
    const lx = mix(sx - w * 0.5, pocketX - w * 0.5, back),
      ly = mix(sy - h * 0.22, pocketY - h * 0.5, back) - Math.sin(Math.PI * back) * 60;
    rect(paper, lx, ly, w, h);
    paper.style.opacity = land * (1 - r(9080, 150));
    paper.style.rotate = -4 * (1 - land) + back * 8 + 'deg';
    const chars = Math.floor(cap((t - 5150) / 1100) * 12);
    paper.style.setProperty('--reveal', (reduced.matches ? (t < 5420 ? 0 : 100) : 7 + chars * 4.92) + '%');
    paper.style.setProperty('--caret', t > 4780 && t < 6600 && !reduced.matches ? 1 : 0);
    const down = r(1770, 750),
      toBear = r(9730, 585);
    let x = mix(670, 588, r(120, 650)),
      y = mix(166, 211, r(120, 650));
    x = mix(x, sx + sw * 0.25, down);
    y = mix(y, sy - sh * 0.22, down);
    if (t > 6900) {
      x = mix(mix(315, 398, r(7390, 660)), 590, toBear);
      y = mix(mix(284, 145, r(7390, 660)), 211, toBear);
    }
    const held =
      (t >= 2650 && t < 4280) ||
      (t >= 833 && t < 1060) ||
      (t >= 8110 && t < 8390) ||
      (t >= 10330 && t < 10480) ||
      (t >= 10590 && t < 10760);
    hand.style.backgroundImage = 'url(' + images[held ? 'closed' : 'open'] + ')';
    hand.style.left = x / 8.1 + '%';
    hand.style.top = y / 5.94 + '%';
    hand.style.opacity =
      r(120, 170) - r(4300, 280) + r(7380, 220) - r(8470, 230) + r(9720, 230) - r(10820, 220);
    const target = t < 1580 ? [588, 211] : t < 7050 ? [pocketX, pocketY] : t < 9670 ? [398, 145] : [590, 211];
    ring.style.left = target[0] / 8.1 + '%';
    ring.style.top = target[1] / 5.94 + '%';
    ring.style.opacity =
      r(680, 100) -
      r(1090, 150) +
      r(2260, 130) -
      r(2840, 170) +
      r(7890, 150) -
      r(8370, 170) +
      r(10210, 120) -
      r(10820, 180);
  }
  function cue({ pos, type, zoom, symbol }) {
    if (!pos) return;
    let [x, y, u = x, v = y] = pos;
    // 英文名称占两行，抽屉也更宽。捏住当前画面里的图案中心再拖动。
    const tool = drawerSymbols[symbol] && area.querySelector('.db-tray .' + drawerSymbols[symbol]);
    if (tool) {
      const rect = tool.getBoundingClientRect(), scene = area.getBoundingClientRect();
      x = (rect.left + rect.width / 2 - scene.left) * 100 / scene.width;
      y = (rect.top + rect.height / 2 - scene.top) * 100 / scene.height;
    }
    const cursor = document.createElement('span'),
      spot = document.createElement('span'),
      token = document.createElement('span');
    cursor.className = 'real-hand';
    spot.className = 'real-target';
    token.className = 'real-token';
    spot.style.left = x + '%';
    spot.style.top = y + '%';

    if (type === 'drag' && drawerSymbols[symbol]) {
      token.classList.add(drawerSymbols[symbol]);
    } else if (type === 'drag') {
      const fromTray = previous === 'tray';
      const file = fromTray ? 'tray' : baseImage;
      const fx = fromTray ? (x - 8.89) / 18.39 : x / 100,
        fy = fromTray ? (y - 9.92) / 19.84 : y / 100;
      const size = fromTray ? 3.45 : 18.6;
      token.style.backgroundImage = 'url(' + images[file] + ')';
      token.style.backgroundSize = size * 100 + '% auto';
      token.style.backgroundPosition =
        ((fx * size - 0.5) / (size - 1)) * 100 +
        '% ' +
        ((fy * size * 0.76 - 0.5) / (size * 0.76 - 1)) * 100 +
        '%';
    }
    detail.append(spot, token, cursor);
    if (type === 'right') {
      const k = document.createElement('kbd');
      k.className = 'key-hint';
      k.textContent = msg('rightClick');
      detail.append(k);
    }
    handStep = { x, y, u, v, type, cursor, spot, token, zoom };
  }
  function gesture(t) {
    if (!handStep) return;
    const { x, y, u, v, type, cursor, spot, token, zoom } = handStep,
      drag = type === 'drag';
    const move = drag ? ramp(t, 890, 1120) : 0;
    const hold =
      (t > 650 && t < (drag ? 2050 : 1010)) ||
      (type === 'double' && t > 1090 && t < 1280) ||
      (type === 'twice' && t > 1540 && t < 1810);
    const reach = ramp(t, 60, 550),
      px = lerp(x + (x > 73 ? -6 : 7), lerp(x, u, move), reach),
      py = lerp(y + (y > 75 ? -8 : 8), lerp(y, v, move), reach) - Math.sin(move * Math.PI) * 3;
    const fade =
      ramp(t, 0, 225) - ramp(t, drag ? 2070 : type === 'twice' ? 1810 : type === 'double' ? 1320 : 1040, 290);
    const s = 1 / Math.pow(zoom?.[2] || 1, 0.56);
    spot.style.opacity = cap(fade - move * 3);
    spot.style.transform = 'scale(' + s * (hold ? 1.08 : 1) + ')';
    for (const item of [cursor, token]) {
      item.style.left = px + '%';
      item.style.top = py + '%';
      item.style.transform = 'scale(' + s * (hold ? 0.94 : 1) + ')';
    }
    cursor.style.opacity = fade;
    const g = hold ? 'closed' : 'open';
    if (cursor.dataset.pic !== g) {
      cursor.style.backgroundImage = 'url(' + images[g] + ')';
      cursor.dataset.pic = g;
    }
    token.style.opacity = drag ? cap(move * 7) * fade : 0;
  }
  const by = (key) => el('[data-go="' + key + '"]');
  const outline = el('#outline'),
    tips = el('#tipsPanel'),
    bar = el('#scrub'),
    page = el('.db-preview');
  const pad = (value) => String(value).padStart(2, '0');
  const time = (value) => '0:' + pad(Math.floor(value / 1000));
  let timeline,
    step = -1,
    loop = false,
    timer,
    stopAt = 0,
    resume = false,
    lastFrame = '',
    wall,
    paste;

  // 每步单独重建起始画面。拖回上一帧、切换语言和重看某一步走同一条路径。
  function cueFrame(item) {
    pocket = desk = handStep = wall = paste = null;
    area.replaceChildren();
    detail.replaceChildren();
    previous = baseImage = lastFrame = '';
    zoomAt();
    if (item.pic === 'pocket') {
      change(item.pic);
      pocket = area.querySelector('.pocket-scene').children;
    } else if (item.pic === 'desk') {
      mountDesk();
    } else if (item.type === 'filter') {
      wall = document.createElement('div');
      wall.className = 'wallHost';
      area.append(wall);
    } else if (item.pic === 'paste') {
      change('paper');
      area.insertAdjacentHTML(
        'beforeend',
        '<div class="pasteSurface"></div><div class="maskPic pose"></div><div class="maskPic views"></div>',
      );
      paste = area.querySelectorAll('.maskPic');
      paste.forEach((node) => (node.style.backgroundImage = 'url(' + images.paper + ')'));
      detail.innerHTML = '<kbd class="key-hint">Ctrl + V</kbd>';
    } else {
      change(item.base);
      if (item.fromTray) change('tray');
      cue(item);
    }
  }

  function gestureFrame(item, p) {
    const { pic, type, zoom, fromTray } = item;
    const drag = type === 'drag',
      twice = type === 'twice';
    const release = drag ? 2080 : twice ? 1850 : type === 'double' ? 1280 : 1100;
    const t = (p * release) / (drag ? 0.57 : twice ? 0.58 : type === 'write' ? 0.16 : 0.428);
    const action = t >= release;
    const key = action ? 'to' : twice && t > 930 ? 'mid' : 'from';
    if (lastFrame !== key) {
      if (key === 'from' && lastFrame) cueFrame(item);
      if (key === 'mid') change('quadrant');
      if (key === 'to') change(pic);
      lastFrame = key;
    }
    gesture(t);
    const kbd = detail.querySelector('kbd');
    if (kbd) kbd.hidden = action;
    if (zoom) {
      const lift =
        (drag && fromTray ? 1 : ramp(t, 0, 365)) *
        (overlays[pic] ? 1 : 1 - ramp(t, drag ? 990 : release - 60, drag ? 890 : 375));
      const src = item.base === 'source' ? 0.16 * (1 - ramp(t, 0, 365)) : 0;
      zoomAt([zoom[0], zoom[1], 1 + (zoom[2] - 1) * lift + src]);
    }
    if (type === 'write') zoomAt([5, 18, 1 + 0.37 * (ramp(p, 0, 0.19) - ramp(p, 0.74, 0.23))]);
    if (!action) return;
    const win = area.lastElementChild;
    if (type === 'write') {
      win.style.clipPath = 'inset(0 0 ' + (1 - ramp(p, 0.16, 0.62)) * 76 + '% 0)';
    } else if (!reduced.matches && !overlays[pic]) {
      const arr = ramp(t, release, 320);
      win.style.transform = 'scale(' + (1 - 0.032 * (1 - arr)) + ')';
      win.style.opacity = 0.65 + 0.35 * arr;
    }
    // 同一张旧日面板，知识库要读清原话，月历还要继续点右上角的整理盒。
    const target = {
      'days-past': item.base === 'source' ? [15, 28, 1.56] : null,
      waterpaper: [50, 84, 1.53],
      month: [50, 80, 1.17],
      loadmap: [7, 18, 1.21],
      source: [92, 65, 1.16],
      'days-ready': [52, 52, 1.18],
    }[pic];
    if (target) zoomAt([target[0], target[1], 1 + (target[2] - 1) * ramp(p, drag ? 0.65 : 0.53, 0.22)]);
  }

  function pasteFrame(p) {
    const k = detail.firstElementChild;
    const press = (i) => ramp(p, i, 0.08) - ramp(p, i + 0.21, 0.095);
    k.style.opacity = press(0.02) + press(0.435);
    k.style.transform = 'translateY(' + 3 * (press(0.1) + press(0.51)) + 'px)';
    for (let i = 0; i < 2; i++) {
      const q = ramp(p, 0.216 + i * 0.41, 0.113);
      paste[i].style.opacity = q;
      paste[i].style.transform =
        'translateY(' +
        (1 - q) * -3 +
        '%) rotate(' +
        (i ? 2 : -3) * (1 - q) +
        'deg) scale(' +
        (0.91 + 0.09 * q) +
        ')';
    }
  }

  function drawAt(t) {
    let id = timeline.findIndex((item) => t < item.end);
    if (id < 0) id = timeline.length - 1;
    const item = timeline[id];
    const { pic, start, end, pos } = item;
    const p = reduced.matches ? 1 : cap((t - start) / (end - start));
    if (id !== step) {
      step = id;
      cueFrame(item);
      updatePaper();
    }
    if (pic === 'pocket') {
      const local = lerp(pos[0], pos[1], p);
      if (local >= 11080) {
        change('nopaper');
        pocket = null;
      } else {
        if (!pocket) cueFrame(item);
        playPocket(local);
      }
    } else if (pic === 'desk') moveDesk(lerp(pos[0], pos[1], p));
    else if (item.type === 'filter') window.renderWallStep(wall, p, english);
    else if (pic === 'paste') pasteFrame(p);
    else gestureFrame(item, p);
    elapsed = t;
    bar.value = t;
    bar.style.setProperty('--played', (100 * t) / duration + '%');
    const label = time(t) + ' / ' + time(duration);
    if (el('#elapsed').textContent !== label) {
      el('#elapsed').textContent = label;
      bar.setAttribute('aria-valuetext', label);
    }
  }

  function updatePaper() {
    el('#stepNum').textContent = msg('stepNum', { num: step + 1, total: timeline.length });
    [...outline.children].forEach((node, i) => {
      node.setAttribute('aria-current', i === step ? 'step' : 'false');
      node.classList.toggle('past', i < step);
      node.lastElementChild.hidden = i !== step;
    });
    by('prevStep').disabled = step === 0;
    by('nextStep').disabled = step === timeline.length - 1;
    page.setAttribute('aria-label', msg('scene', { label: data[current].steps[step].join(' ') }));
  }

  function controls() {
    const done = elapsed >= duration;
    pause.innerHTML =
      (playing ? pen('M8 5L7.8 19M15.8 4.8L16.2 19') : pen('M6 4L19 12 6.6 20Z')) +
      (playing ? msg('pause') : done ? msg('replay') : msg('play'));
    speedBtn.textContent = rate + '×';
    speedBtn.title = msg('playbackSpeed');
    speedBtn.setAttribute('aria-label', msg('speedLabel', { rate }));
    by('auto').setAttribute('aria-pressed', String(loop));
    by('again').title = msg('restartScene');
    by('pair').hidden = !done || current !== 3;
    by('pair').textContent = msg('watchAI');
    by('next').textContent = current === guides.length - 1 ? msg('back') : msg('next');
  }
  function tick(now) {
    if (!playing) return;
    if (!document.hidden) drawAt(Math.min(stopAt, elapsed + Math.min(100, Math.max(0, now - stamp)) * rate));
    stamp = now;
    if (elapsed >= stopAt) {
      playing = false;
      controls();
      if (loop && elapsed >= duration) timer = setTimeout(advance, 1000);
    } else frame = requestAnimationFrame(tick);
  }
  function advance() {
    if (document.hidden) {
      timer = setTimeout(advance, 400);
      return;
    }
    if (current + 1 < guides.length) show(current + 1);
    else window.handbookMenu('manual', current);
  }
  function play(on, until = duration) {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    playing = on;
    stopAt = until;
    if (on) {
      hideTips();
      if (elapsed >= duration) drawAt(0);
      stamp = performance.now();
      frame = requestAnimationFrame(tick);
    }
    controls();
  }
  function visit(i) {
    const item = timeline[i];
    if (!item) return;
    hideTips();
    // 末帧停在本步，避免恰好进入下一步。
    drawAt(reduced.matches ? item.end - 1 : item.start);
    play(!reduced.matches, item.end - 1);
  }
  function hideTips() {
    tips.hidden = true;
    by('tips').setAttribute('aria-expanded', 'false');
    outline.inert = false;
    by('tips').inert = false;
  }
  function openTips() {
    play(false);
    tips.hidden = false;
    by('tips').setAttribute('aria-expanded', 'true');
    outline.inert = true;
    by('tips').inert = true;
    tips.scrollTop = 0;
    by('hideTips').focus({ preventScroll: true });
  }

  function makeTimeline(guide) {
    let base = guide.first,
      cursor = 0,
      fromTray = false;
    return guide.steps.map(([length, pic, symbol, pos, type, zoom]) => {
      const item = { base, fromTray, pic, symbol, pos, type, zoom, start: cursor, end: cursor + length };
      cursor = item.end;
      if (!overlays[pic] && !['pocket', 'paste', 'desk'].includes(pic)) base = pic;
      fromTray = pic === 'tray';
      return item;
    });
  }
  function show(i, restore) {
    if (!guides[i]) return;
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    current = i;
    step = -1;
    home.hidden = true;
    stage.hidden = false;
    hideTips();
    timeline = makeTimeline(guides[i]);
    duration = timeline.at(-1).end;
    bar.max = duration;
    el('#scene-title').textContent = data[i].title;
    el('#scene-counter').textContent = pad(i + 1) + ' / ' + pad(guides.length);
    el('#howLabel').textContent = msg('manual');
    el('.tipsTop span').textContent = msg('tipsTitle');
    by('hideTips').setAttribute('aria-label', msg('hideTips'));
    tips.querySelector('ul').replaceChildren(
      ...data[i].tips.map((t) => {
        const li = document.createElement('li');
        li.textContent = t;
        return li;
      }),
    );
    outline.replaceChildren(
      ...data[i].steps.map(([label, hint], j) => {
        const button = document.createElement('button');
        button.dataset.go = 'step' + j;
        button.title = msg('showStep');
        button.innerHTML =
          '<span class="count">' +
          (j + 1) +
          '</span><span class="do"><b></b></span><span class="why"></span>';
        button.querySelector('b').textContent = label;
        const desc = button.lastElementChild;
        desc.innerHTML = mark(timeline[j].symbol) + ' ';
        desc.append(hint);
        return button;
      }),
    );
    drawAt(restore?.time ?? 0);
    play(restore?.playing ?? !reduced.matches, restore?.end ?? duration);
    if (restore?.tips) openTips();
    else if (!restore) pause.focus({ preventScroll: true });
  }
  by('prevStep').textContent = msg('prevStep');
  by('nextStep').textContent = msg('nextStep');
  by('tips').innerHTML =
    pen('M3 5 Q6 3 12 6 Q17 3 21 5 L21 19 Q17 17 12 20 Q7 17 3 19 Z M12 6 L12 20') + msg('tips');
  by('again').innerHTML = pen('M5 9 A8 8 0 1 1 4.6 15 M4 3 L4.4 10 11 9');
  by('again').setAttribute('aria-label', msg('replay'));
  by('auto').textContent = msg('auto');
  bar.setAttribute('aria-label', msg('progress'));
  bar.onpointerdown = () => {
    resume = playing;
    play(false);
  };
  bar.oninput = () => {
    hideTips();
    drawAt(+bar.value);
    play(false);
  };
  bar.onpointerup =
    bar.onpointercancel =
    bar.onchange =
      () => {
        if (resume && elapsed < duration) play(true);
        resume = false;
      };

  function openTour(index, continuous = false) {
    catalog(false);
    window.handbookTour.start(index, continuous);
  }
  window.handbookMenu = (mode, index = 0) => {
    catalog(mode === 'manual' || mode === 'step');
    loop = false;
    if (mode === 'step') show(index);
    else if (mode !== 'reset') shelf.querySelectorAll('.db-mini')[index]?.focus({ preventScroll: true });
  };
  root.onclick = (e) => {
    const act = e.target.closest('button')?.dataset.go;
    if (act === 'ai' || act === 'manual') {
      catalog(act === 'manual');
      shelf.querySelector('[aria-pressed=true]').focus({ preventScroll: true });
    } else if (act === 'start' || /^\d$/.test(act)) {
      const idx = act === 'start' ? 0 : +act;
      loop = act === 'start';
      if (manual) show(idx);
      else openTour(idx, loop);
    } else if (act === 'back') window.handbookMenu('manual', current);
    else if (act === 'pair') openTour(2);
    else if (act === 'pause' || page.contains(e.target)) play(!playing);
    else if (act === 'again') {
      drawAt(0);
      play(true);
    } else if (act === 'next') advance();
    else if (act === 'auto') {
      loop = !loop;
      controls();
      if (!loop) clearTimeout(timer);
      else if (elapsed >= duration) advance();
    } else if (act === 'speed') {
      rate = rate === 1 ? 1.5 : rate === 1.5 ? 2 : 1;
      controls();
    } else if (act === 'tips') openTips();
    else if (act === 'hideTips') {
      hideTips();
      by('tips').focus({ preventScroll: true });
    } else if (act === 'prevStep') visit(step - 1);
    else if (act === 'nextStep') visit(step + 1);
    else if (act?.startsWith('step')) visit(+act.slice(4));
  };
  function keys(e) {
    if (root.hidden || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Escape') {
      if (!stage.hidden && !tips.hidden) by('hideTips').click();
      else closeGuide();
      return;
    }
    if (stage.hidden || !tips.hidden || e.target === bar) return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      visit(step + (e.key === 'ArrowLeft' ? -1 : 1));
    }
    if (e.code === 'Space' && !e.target.closest('button')) {
      e.preventDefault();
      if (!e.repeat) play(!playing);
    }
  }
  const motion = () => {
    if (current >= 0) {
      play(false);
      step = -1;
      drawAt(elapsed);
    }
  };
  document.addEventListener('keydown', keys);
  reduced.addEventListener('change', motion);
  catalog(state?.manual ?? false);
  if (state?.current >= 0) {
    rate = state.rate;
    loop = state.loop;
    show(state.current, state);
  }
  return () => {
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    document.removeEventListener('keydown', keys);
    reduced.removeEventListener('change', motion);
    return { current, manual, rate, loop, playing, time: elapsed, end: stopAt, tips: !tips.hidden };
  };
}
let unmount = mount();
NotePair.onChange(() => {
  // 语言变化会重建目录与步骤按钮，保留当前焦点与播放时间。
  const focused = document.activeElement;
  const action = focused.dataset.go;
  unmount = mount(unmount());
  if (action) document.querySelector('#db-story [data-go="' + action + '"]')?.focus({ preventScroll: true });
});
function closeGuide() {
  window.notePairGuide?.close();
}
document.getElementById('closeGuide').onclick = closeGuide;
