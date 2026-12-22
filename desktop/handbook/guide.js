// 两套分页共用同一条演示时间线。只读取随包图片和文案。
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
    lines = el('#db-lines'),
    composer = el('.db-typing'),
    next = el('#db-next'),
    pause = el('[data-go=pause]'),
    speedBtn = el('[data-go=speed]');
  const reduced = matchMedia('(prefers-reduced-motion:reduce)');
  // 时间、标题、起始画面和每轮的提问、动作、回答。
  const stories = [
    [
      '08:30',
      msg('plan'),
      'blank',
      [
        [msg('planAsk'), 'plan', msg('planReply')],
        [msg('busyAsk'), 'focus', msg('busyReply')],
        [msg('editsAsk'), 'memo', msg('editsReply')],
      ],
    ],
    [
      '10:00',
      msg('photos'),
      'memo',
      [
        [msg('photosAsk'), 'pair', msg('photosReply')],
        [msg('tapeAsk'), 'words', msg('tapeReply')],
      ],
    ],
    [
      '12:00',
      msg('drinks'),
      'words',
      [
        [msg('drinksAsk'), 'cup', msg('drinksReply')],
        [msg('desktopAsk'), 'out', msg('desktopReply')],
        [msg('foldAsk'), 'shut', msg('foldReply')],
      ],
    ],
    [
      '14:30',
      msg('meeting'),
      'cup',
      [
        [msg('meetingAsk'), 'map', msg('meetingReply')],
        [msg('flowAsk'), 'meeting', msg('flowReply')],
      ],
    ],
    [
      '16:40',
      msg('boxes'),
      'proposal',
      [
        [msg('boxesAsk'), 'proposal', msg('boxesReply')],
        [msg('confirmAsk'), 'result', msg('confirmReply')],
      ],
    ],
    [
      '17:20',
      msg('ideas'),
      'meeting',
      [
        [msg('ideasAsk'), 'ai-kb', msg('ideasReply')],
        [msg('sourceAsk'), 'ai-history', msg('sourceReply')],
        [msg('drawAsk'), 'ai-art', msg('drawReply')],
      ],
    ],
    [
      '18:30',
      msg('input'),
      'pet',
      [
        [msg('inputAsk'), 'count', msg('inputReply')],
        [msg('monthAsk'), 'month', msg('monthReply')],
      ],
    ],
    [
      '23:00',
      msg('tomorrow'),
      'ai-art',
      [
        [msg('tomorrowAsk'), 'evening', msg('tomorrowReply')],
        [msg('carryAsk'), 'carry', msg('carryReply')],
        [msg('digestAsk'), 'days-ready', msg('digestReply')],
      ],
    ],
  ];
  // 每步依次给出结果画面、操作、说明、手势坐标、动作和可选的放大中心。坐标为画面百分比。
  const keySteps = [
    ['blank', msg('openBoard'), msg('bearCount'), [50, 45], 'double'],
    ['tray', msg('openDrawer'), msg('drawerStats'), [6.1, 12.9], 'tap', [2, 3, 1.85]],
    ['count', msg('pullStats'), msg('dropStats'), [18, 20, 47, 49], 'drag', [2, 3, 1.85]],
    ['month', msg('selectMonth'), msg('diamond'), [28.2, 15.6], 'tap', [30, 22, 1.24]],
  ];
  const guides = [
    [
      msg('notes'),
      'pocket',
      [
        ['pull', msg('takeNote'), msg('takeHint'), [77.5, 13, 24, 34], 'drag'],
        ['format', msg('split'), msg('splitHint'), null, 'write'],
        ['context', msg('lineMenu'), msg('lineHint'), [26.5, 34], 'right', [9, 51, 1.5]],
        ['format', msg('outside'), msg('menuHint'), [58, 42], 'tap'],
        ['more', msg('more'), msg('moreHint'), [45, 20], 'tap', [16, 26, 1.66]],
      ],
    ],
    [
      msg('photosWall'),
      'memo',
      [
        ['paper', msg('paste'), msg('pasteHint'), null, 'paste'],
        ['pmenu', msg('photoMenu'), msg('photoHint'), [89.7, 40.9], 'tap', [96, 46, 1.65]],
        ['paper', msg('outside'), msg('browse'), [65, 28], 'tap'],
        ['tray', msg('drawer'), msg('cameraHint'), [6, 13], 'tap', [2, 3, 1.85]],
        ['wall', msg('camera'), msg('wallHint'), [17.4, 26.1, 52, 48], 'drag', [2, 3, 1.85]],
      ],
    ],
    [
      msg('drinkStats'),
      'sips',
      [
        ['sipped', msg('paw'), msg('pawHint'), [48.7, 23], 'tap', [36, 23, 1.35]],
        ['tray', msg('openDrawer'), msg('statsHint'), [6, 13], 'tap', [2, 3, 1.85]],
        ['waterpaper', msg('pullDrinks'), msg('dropDrinks'), [12.3, 20, 50, 51], 'drag', [2, 3, 1.85]],
      ],
    ],
    [msg('desktop'), 'cup', []],
    [
      msg('sketch'),
      'pre',
      [
        ['pad', msg('pullSketch'), msg('dropSketch'), [83.5, 12.7, 32, 45], 'drag'],
        ['album', msg('templates'), msg('templatesHint'), [53.29, 92.56], 'tap', [48, 97, 1.45]],
        ['chosen', msg('mindMap'), msg('mindMapHint'), [90, 50], 'twice'],
        ['loadmap', msg('apply'), msg('applyHint'), [50, 94.54], 'tap'],
        ['smenu', msg('sketchMenu'), msg('sketchHint'), [60.5, 17.39], 'tap', [56, 30, 1.8]],
      ],
    ],
    [
      msg('sources'),
      'meeting',
      [
        ['tray', msg('drawer'), msg('kbHint'), [6, 13], 'tap', [2, 3, 1.85]],
        ['source', msg('pullKb'), msg('dropKb'), [12.2, 26, 51, 49], 'drag', [2, 3, 1.85]],
        ['days-past', msg('page'), msg('pageHint'), [90.57, 68.48], 'tap', [94, 50, 1.37]],
      ],
    ],
    [msg('stats'), 'pet', keySteps],
    [
      msg('calendarDigest'),
      'meeting',
      [
        ['days-month', msg('pullCalendar'), msg('dropCalendar'), [72, 13, 51, 53], 'drag'],
        ['days-past', msg('selectDate'), msg('dateHint'), [54.55, 50.55], 'tap', [54, 51, 1.4]],
        ['days-ready', msg('digestBox'), msg('boxHint'), [93.7, 13, 49, 51], 'drag', [96, 5, 1.53]],
      ],
    ],
  ];
  let restoring = false,
    manual = false,
    current = -1,
    phase = 0,
    events = [],
    duration = 0,
    elapsed = 0,
    stamp = 0,
    playing = false,
    done = false,
    frame = 0,
    previous = '',
    activeLine = null;
  let rate = 1;
  // 倾角与片头长宽比沿用原稿，目录位置交给网格。
  const cards = [
    [-1.7, 1.15], [-1.4, 1.38], [-1.7, 1.31], [-1.8, 1.22],
    [-1.6, 1.41], [-1.7, 1.40], [-1.15, 1.19], [1.7, 1.15],
  ];
  function pen(path) {
    return '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="' + path + '"/></svg>';
  }
  el('[data-go=back]').innerHTML =
    pen('M3 11L12 3 21 11M5 10L5.6 21 10 21 10 14 15 14 15.2 20.5 19 20.8 19 10') + msg('home');
  el('[data-go=again]').innerHTML = pen('M5 9 A8 8 0 1 1 4.6 15 M4 3L4.4 10 11 9') + msg('replay');
  composer.dataset.hint = msg('placeholder');
  function image(name) {
    return '<img alt="" draggable="false" src="' + images[name] + '">';
  }
  const aiCards = [
    ['plan', 248, '10% 53%'],
    ['words', 108, '45% 81%'],
    ['cup', 100, 'center'],
    ['meeting', 156, '8% 48%'],
    ['result', 150, '99% 3%'],
    ['ai-kb', 149, '80% 28%'],
    ['month', 166, '50% 76%'],
    ['carry', 235, '90% 51%'],
  ];
  const howCards = [
    [msg('fromBear'), msg('slip'), 'format', 217, '10% 31%'],
    [msg('browseLabel'), msg('wall'), 'wall', 173, '9% 47%'],
    [msg('log'), msg('cups'), 'cup', 200, '0 0'],
    [msg('pin'), msg('tasks'), 'drag', 128, '39% 60%'],
    [msg('sketch'), msg('useTemplate'), 'loadmap', 155, '4% 41%'],
    [msg('knowledge'), msg('original'), 'source', 140, '90% 91%'],
    [msg('keys'), msg('monthly'), 'month', 155, '50% 79%'],
    [msg('calendarLabel'), msg('digests'), 'days-month', 161, '36% 28%'],
  ];
  function catalog(toManual) {
    curtain?.remove();
    curtain = null;
    cancelAnimationFrame(frame);
    playing = false;
    current = -1;
    done = false;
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
        : msg('aiTitle', { codex: '<span>Codex</span>' })) +
      '</h1></div><div class="bear-rack"></div><button class="db-go cursor-interaction" data-go="0">' +
      msg('start') +
      '</button>';
    const rack = shelf.querySelector('.bear-rack');
    cards.forEach(([angle, shape], idx) => {
      const [verb, detail, pic, z, p] = manual
        ? howCards[idx]
        : [
            stories[idx][0],
            [
              msg('plan'),
              msg('references'),
              msg('logDrinks'),
              msg('meeting'),
              msg('boxes'),
              msg('ideas'),
              msg('clickCount'),
              msg('tomorrow'),
            ][idx],
            aiCards[idx][0],
            aiCards[idx][1],
            aiCards[idx][2],
          ];
      const card = document.createElement('button');
      card.className = 'db-mini bear-card cursor-interaction';
      card.dataset.go = idx;
      card.setAttribute('aria-label', manual ? guides[idx][0] + ' · ' + verb + ' ' + detail : verb + ' ' + detail);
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
        tile.innerHTML =
          '<span class="pocket-pet has-slip"></span><span class="pocket-paper"></span>';
      }
      rack.append(card);
    });
  }
  const overlays = {
    tray: [8.89, 9.92, 18.39, 19.84],
    more: [30.71, 22.04, 15.86, 27],
    context: [26.77, 33.75, 17.37, 43.39],
    smenu: [48.65, 18.88, 13.17, 25.38],
    pmenu: [78.27, 42.59, 13.21, 14.14],
  };
  // 菜单按实际面板中的位置叠放。英文菜单更宽，不能沿用中文尺寸。
  if (english)
    Object.assign(overlays, {
      more: [27.27, 22.04, 19.39, 32.23],
      context: [27.07, 33.75, 26.06, 42.29],
      smenu: [45.94, 18.87, 15.89, 31.14],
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
  function change(name, fast = false) {
    if (name === previous) return;
    const old = area.lastElementChild,
      node = document.createElement('div');
    node.className = 'db-sheet';
    if (!overlays[name]) baseImage = name;
    node.innerHTML = special(baseImage);
    if (manual && current === 0 && baseImage !== 'pocket' && baseImage !== 'nopaper')
      node.insertAdjacentHTML('beforeend', '<span class="pocket-return"></span>');
    if (baseImage !== 'cup' && baseImage !== 'pet') node.classList.add('native-screen');
    if (overlays[name]) {
      const [x, y, w, h] = overlays[name],
        overlay = document.createElement('span');
      overlay.className = 'native-menu';
      Object.assign(overlay.style, {
        left: x + '%',
        top: y + '%',
        width: w + '%',
        height: h + '%',
        backgroundImage: 'url(' + images[name] + ')',
      });
      node.append(overlay);
    }
    area.append(node);
    const speed = rate;
    if (!restoring && !fast && !reduced.matches && old) {
      const pop = [
        'days-month',
        'days-ready',
        'count',
        'waterpaper',
        'album',
        'wall',
        'source',
        'pull',
        'pad',
      ].includes(name);
      const frames = pop
        ? [
            { opacity: 0.2, transform: 'scale(.94)' },
            { opacity: 1, transform: 'none' },
          ]
        : name === 'format' && previous === 'pull'
          ? [{ clipPath: 'inset(0 0 79% 0)' }, { clipPath: 'inset(0 0 0 0)' }]
          : name === 'pair'
            ? [
                { opacity: 0.2, transform: 'translateY(15%)' },
                { opacity: 1, transform: 'none' },
              ]
            : [{ opacity: 0.05 }, { opacity: 1 }];
      const motion = node.animate(frames, {
        duration: (name === 'format' && previous === 'pull' ? 840 : pop || name === 'pair' ? 475 : 260) / speed,
        easing: 'cubic-bezier(.2,.64,.24,1)',
      });
      motion.onfinish = () => old.remove();
    } else old?.remove();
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
    exportImage: '<path d="M10 3.4 14 3l-.2 7.2 3.7-.2-5.4 6.1-5.7-5.7 3.8-.1Z"/><path class="line" d="M3.5 15.5 4 20l16-.3.3-4.4"/>',
  };
  const noteSymbols = { 0: 'more', 6: 'fold', 7: 'unfold', 36: 'exportImage' };
  function mark(id) {
    if (id === 'pet') return '<i class="db-sign pet" aria-hidden="true"></i>';
    if (id === 11) return '<i class="db-sign db-recall" aria-hidden="true"></i>';
    if (typeof id === 'string') return '<span class="db-key">' + id + '</span>';
    if (noteSymbols[id]) {
      return '<svg class="db-sign db-tool" aria-hidden="true" viewBox="0 0 24 24">' + noteIcons[noteSymbols[id]] + '</svg>';
    }
    return (
      '<i class="db-sign" aria-hidden="true" style="--pos:' +
      (id % 6) * 20 +
      '% ' +
      Math.floor(id / 6) * 20 +
      '%"></i>'
    );
  }
  const signs = {
    blank: 'pet',
    tray: 18,
    count: 20,
    month: msg('month'),
    pull: 25,
    format: 25,
    context: msg('rightClick'),
    more: 0,
    paper: 'Ctrl + V',
    pmenu: 0,
    wall: 22,
    sipped: 28,
    waterpaper: 19,
    pad: 23,
    album: 10,
    chosen: '›',
    loadmap: 23,
    smenu: 0,
    source: 21,
    'days-past': 24,
    'days-month': 24,
    'days-ready': 26,
  };
  function instruction(symbol, label, words) {
    if (lines.querySelector('.db-help')) lines.replaceChildren();
    if (lines.children.length >= 2) lines.firstElementChild.remove();
    addLine('<b>' + (symbol === null ? '' : mark(symbol)) + label + '</b>' + words, false);
  }
  const panelInfo = {
    context: [
      msg('singleLine'),
      [
        [33, msg('todo'), msg('todoHint')],
        [34, msg('doing'), msg('doingHint')],
        [35, msg('done'), msg('doneHint')],
        [1, msg('save'), msg('starLine')],
      ],
      msg('urgent'),
    ],
    more: [
      msg('whole'),
      [
        [32, msg('color'), msg('colorHint')],
        [1, msg('save'), msg('star')],
        [2, msg('carry'), msg('carryHint')],
        [3, msg('skip'), msg('skipHint')],
        [4, msg('copy'), msg('copyHint')],
        [5, msg('tear'), msg('undo')],
      ],
      msg('stopCarry'),
    ],
    pmenu: [
      msg('photoCorner'),
      [
        [8, msg('view'), msg('viewHint')],
        [9, msg('style'), msg('styleHint')],
        [5, msg('tear'), msg('removePhoto')],
      ],
      msg('download'),
    ],
    wall: [
      msg('wallTitle'),
      [
        [22, msg('range'), msg('rangeHint')],
        [8, msg('doubleClick'), msg('caption')],
        [msg('rightClick'), msg('tag'), msg('tagHint')],
      ],
      msg('deletePhoto'),
    ],
    waterpaper: [
      msg('pullDrinks'),
      [
        [28, msg('water'), msg('waterHint')],
        [27, msg('coffee'), msg('coffeeHint')],
        [19, msg('totals'), msg('totalsHint')],
      ],
      msg('drinkTotal'),
    ],
    desk: [
      msg('foldTasks'),
      [
        [6, msg('fold'), msg('foldHint')],
        [7, msg('expand'), msg('expandHint')],
        [11, msg('returnNote'), msg('returnHint')],
      ],
      msg('priority'),
    ],
    smenu: [
      msg('sketchCorner'),
      [
        [8, msg('insertImage'), msg('insertImageHint')],
        [10, msg('favorite'), msg('favoriteHint')],
        [36, msg('exportImage'), msg('exportHint')],
        [1, msg('save'), msg('star')],
        [2, msg('carry'), msg('sketchCarry')],
        [3, msg('skip'), msg('sketchSkip')],
        [5, msg('tear'), msg('undo')],
      ],
      msg('model'),
    ],
    sourceBack: [
      msg('december'),
      [
        [21, msg('kbName'), msg('kbBox')],
        [30, msg('viewSource'), msg('returnSource')],
        [5, msg('remove'), msg('removeHint')],
      ],
      msg('originalNote'),
    ],
    month: [
      msg('monthTitle'),
      [
        ['pet', msg('today'), msg('todayHint')],
        [20, msg('stats'), msg('finger')],
      ],
      msg('countHint'),
    ],
    'days-ready': [
      msg('digestTitle'),
      [
        [24, msg('calendar'), msg('calendarHint')],
        [26, msg('box'), msg('dayHint')],
      ],
      msg('digestHint'),
    ],
  };
  function explain(id) {
    const [title, items, end] = panelInfo[id];
    const node = document.createElement('div');
    node.className = 'db-answer db-help' + (items.length > 4 ? ' tight' : '');
    node.innerHTML =
      '<b>' +
      title +
      '</b>' +
      items
        .map(
          ([symbol, what, why]) =>
            '<div class="pairing">' + mark(symbol) + '<em>' + what + '</em><span>' + why + '</span></div>',
        )
        .join('') +
      '<p class="afterword">' +
      end +
      '</p>';
    lines.replaceChildren(node);
    lines.scrollTop = 0;
  }
  function cue(step, when) {
    const [pic, label, description, pos, type, zoom] = step;
    handStep = null;
    detail.replaceChildren();
    zoomAt(zoom);
    instruction(
      type === 'tap' && (pic === 'format' || pic === 'paper')
        ? null
        : pic === 'days-past' && current === 5
          ? 30
          : (signs[pic] ?? null),
      label,
      description,
    );
    if (!pos) {
      if (type === 'paste') detail.innerHTML = '<kbd class="key-hint">Ctrl + V</kbd>';
      return;
    }
    const [x, y, u = x, v = y] = pos;
    const cursor = document.createElement('span'),
      spot = document.createElement('span'),
      token = document.createElement('span');
    cursor.className = 'real-hand';
    spot.className = 'real-target';
    token.className = 'real-token';
    spot.style.left = x + '%';
    spot.style.top = y + '%';

    if (type === 'drag') {
      const fromTray = previous === 'tray';
      const file = fromTray ? 'tray' : baseImage;
      const fx = fromTray ? (x - 8.89) / 18.39 : x / 100,
        fy = fromTray ? (y - 9.92) / 19.84 : y / 100;
      const size = fromTray ? 3.45 : 18.6;
      token.style.backgroundImage = 'url(' + images[file] + ')';
      token.style.backgroundSize = size * 100 + '% auto';
      token.style.backgroundPosition =
        ((fx * size - 0.5) / (size - 1)) * 100 + '% ' + ((fy * size * 0.76 - 0.5) / (size * 0.76 - 1)) * 100 + '%';
    }
    detail.append(spot, token, cursor);
    if (type === 'right') {
      const k = document.createElement('kbd');
      k.className = 'key-hint';
      k.textContent = msg('rightClick');
      detail.append(k);
    }
    handStep = { time: when, x, y, u, v, type, cursor, spot, token, zoom };
  }
  function gesture() {
    if (!handStep) return;
    const { time, x, y, u, v, type, cursor, spot, token, zoom } = handStep,
      t = elapsed - time,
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
    if (drag && zoom && t > 990) zoomAt([zoom[0], zoom[1], 1]);
  }
  function scheduleGuide(steps, start, at) {
    let clock = start;
    for (const step of steps) {
      const [pic, , desc, pos, type, zoom] = step;
      const when = clock,
        changeAt = when + (type === 'drag' ? 2080 : type === 'twice' ? 1850 : type === 'double' ? 1280 : 1100);
      at(when, () => cue(step, when));
      if (type === 'twice') at(when + 930, () => change('quadrant'));
      at(changeAt, () => {
        change(pic);
        detail.querySelector('kbd')?.remove();
      });
      if (zoom && !['context', 'more', 'smenu', 'pmenu'].includes(pic)) at(changeAt + 190, () => zoomAt());
      const key = pic === 'days-past' && current === 5 ? 'sourceBack' : pic;
      if (panelInfo[key]) at(changeAt + 330, () => explain(key));
      clock =
        changeAt +
        (key === 'context'
          ? 6300
          : key === 'pmenu'
            ? 4900
            : Math.max(1550, Math.min(3100, desc.length * (english ? 38 : 61)))) +
        (type === 'write' ? 700 : 0);
    }
    return clock;
  }
  function addLine(text, who) {
    const row = document.createElement('div');
    row.className = who ? 'db-mine' : 'db-answer';
    if (manual || stage.classList.contains('db-guide')) row.innerHTML = text;
    else row.textContent = text;
    lines.append(row);
    lines.scrollTop = lines.scrollHeight;
  }
  let desk = null,
    curtain = null,
    dragAt = Infinity,
    foldAt = Infinity;
  const cap = (x) => Math.max(0, Math.min(1, x));
  const ease = (x) => x * x * (3 - 2 * x);
  const lerp = (from, to, p) => from + (to - from) * p;
  const ramp = (time, start, span) =>
    reduced.matches ? Number(time >= start + span * 0.55) : ease(cap((time - start) / span));
  function intro() {
    curtain?.remove();
    curtain = document.createElement('div');
    curtain.className = 'db-slide cursor-interaction';
    const copy = shelf.querySelectorAll('.db-mini')[current].cloneNode(true);
    copy.removeAttribute('data-go');
    copy.disabled = true;
    curtain.append(copy);
    el('.db-scene').append(curtain);
  }
  const cardTime = 2350;
  function present() {
    if (!curtain) return;
    if (elapsed >= cardTime) {
      curtain.remove();
      curtain = null;
      return;
    }
    const arrive = ramp(elapsed, 0, 420),
      leave = ramp(elapsed, 1930, 420);
    curtain.style.opacity = 1 - leave;
    if (!reduced.matches)
      curtain.firstElementChild.style.transform =
        'translateY(' +
        ((1 - arrive) * 17 - leave * 6) +
        'px) rotate(' +
        (-4 + arrive * 2.6) +
        'deg) scale(' +
        (0.92 + 0.08 * arrive + 0.05 * leave) +
        ')';
  }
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
      '</div>' +
      (manual ? '<div class="db-grab"></div>' : '');
    node.querySelector('.db-folded').style.backgroundImage = 'url(' + images.folded + ')';

    area.replaceChildren(node);
    for (const note of node.querySelectorAll('.db-note')) note.style.backgroundImage = 'url(' + images.cup + ')';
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
  // 桌面与面板共用 810 × 594 的演示坐标。手动版跟随手势移动，AI 版只展示执行过程。
  function moveDesk() {
    if (!desk) return;
    const t = elapsed - dragAt;
    const { app, holes, papers, grip, bars, folded, edge } = desk;
    const zoom = ramp(t, 0, manual ? 970 : 360),
      s = lerp(1, 0.617, zoom),
      x = zoom * 290,
      y = zoom * 72;
    rect(app, x, y, 810 * s, 594 * s);
    const a = manual ? ramp(t, 1880, 2050) : ramp(t, 470, 200),
      b = manual ? ramp(t, 5060, 2240) : ramp(t, 1160, 200),
      f = manual ? ramp(elapsed - foldAt, 1070, 1000) : ramp(elapsed - foldAt, 0, 330);
    const mid = (p) => Math.sin(Math.PI * p);
    function shift(i, p, grab, mx, my, sw, sh, dx, dy, dw) {
      if (!manual) {
        holes[i].style.opacity = p;
        bars[i].style.opacity = p;
        papers[i].style.opacity = p;
        papers[i].style.transform = 'translateY(' + (1 - p) * 6 + 'px)';
        rect(papers[i], dx, dy, dw, lerp((dw * sh) / sw, 38, i ? 0 : f));
        return;
      }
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
    folded.style.opacity = manual ? ramp(elapsed - foldAt, 1640, 420) : ramp(elapsed - foldAt, 80, 215);
    edge.style.opacity = mid(f);
    bars[0].style.top = f * 1.5 + 0.4 + 'cqw';
    bars[0].style.opacity = Number(bars[0].style.opacity) * (1 - f);
    papers[0].style.opacity =
      Number(papers[0].style.opacity) * (1 - 0.5 * (manual ? ramp(elapsed - foldAt, 2200, 680) : f));
    bars[0].firstElementChild.classList.toggle(
      'db-foldTap',
      manual && elapsed - foldAt > 620 && elapsed - foldAt < 1310,
    );
    if (f > 0.96 && !bars[0].dataset.closed) {
      bars[0].dataset.closed = '1';
      bars[0].firstElementChild.innerHTML = noteIcons.unfold;
    }
    if (!manual) return;
    const glide = ramp(t, 4180, 685),
      intro = ramp(t, 980, 615),
      reach = ramp(elapsed - foldAt, 0, 760);
    const falling = ramp(elapsed - foldAt, 2000, 450);
    const handX = lerp(lerp(lerp(605, one[0], intro), two[0], glide), 201, reach);
    const handY = lerp(lerp(lerp(142, one[1], intro), two[1], glide), 232, reach);
    const hold =
      (t > 1640 && t < 4050) || (t > 4860 && t < 7400) || (elapsed - foldAt > 720 && elapsed - foldAt < 1420);
    grip.style.setProperty('--pressed', hold ? 1 : 0);
    grip.style.backgroundImage = 'url(' + images[hold ? 'closed' : 'open'] + ')';
    grip.style.opacity = cap(ramp(t, 900, 260) - ramp(t, 7530, 300) + Number(elapsed >= foldAt) - falling);
    grip.style.left = handX / 8.1 + '%';
    grip.style.top = handY / 5.94 + '%';
    grip.style.transform = 'scale(' + (hold ? 0.87 : 1) + ')';
    grip.toggleAttribute('data-fold', elapsed >= foldAt);
  }
  const jobs = {
    plan: msg('sorting'),
    focus: msg('updating'),
    memo: msg('pinning'),
    pair: msg('saving'),
    words: msg('styling'),
    cup: msg('logging'),
    out: msg('moving'),
    shut: msg('folding'),
    map: msg('drawing'),
    meeting: msg('mapping'),
    proposal: msg('checking'),
    result: msg('movingSix'),
    'ai-kb': msg('searching'),
    'ai-art': msg('sketching'),
    count: msg('counting'),
    month: msg('adding'),
    evening: msg('recording'),
    carry: msg('carrying'),
  };
  function progress(label, byHand = false) {
    let row = lines.querySelector('.db-working');
    if (!row) {
      row = document.createElement('div');
      row.className = 'db-working';
      lines.append(row);
    }
    row.innerHTML = label ? (byHand ? msg('byHandStep') : msg('working')) + ' <small>' + label + '</small>' : msg('thinking');
    lines.scrollTop = lines.scrollHeight;
  }
  let pocket = null;
  function planPocket(at, t) {
    const shell = area.querySelector('.pocket-scene');
    pocket = { t, parts: [...shell.children] };
    at(t + 120, () => instruction('pet', msg('clickBear'), msg('clickBearHint')));
    at(t + 2040, () => instruction(25, msg('pullSlip'), msg('pullSlipHint')));
    at(t + 4910, () => instruction(null, msg('write'), msg('daisies')));
    at(t + 7430, () => instruction(11, msg('clickHead'), msg('returnToday')));
    at(t + 9740, () => instruction('pet', msg('openBoard'), msg('where')));
    at(t + 11080, () => {
      pocket = null;
      change('nopaper');
    });
    return t + 12200;
  }
  function playPocket() {
    if (!pocket) return;
    const t = elapsed - pocket.t,
      [pet, slip, paper, ring, hand] = pocket.parts;
    const r = (a, b) => ramp(t, a, b),
      mix = (a, b, k) => lerp(a, b, k);
    const pulse = (a, b) => (reduced.matches ? 0 : r(a, b * 0.4) - r(a + b * 0.4, b * 0.6));
    // 对齐正式桌宠的 90 × 110 窗口。侧袋纸角中心约 (56, 47)，演示按四倍显示。
    const left = 410, top = 52, scale = 4;
    const pocketX = left + 56 * scale, pocketY = top + 47 * scale;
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
    hand.style.opacity = r(120, 170) - r(4300, 280) + r(7380, 220) - r(8470, 230) + r(9720, 230) - r(10820, 220);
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
  // 按发生时间建立本幕的事件表。快放仍逐个执行事件，暂停时停止推进演示时钟。
  function build() {
    pocket = null;
    events = [];
    let t = cardTime;
    desk = null;
    dragAt = foldAt = Infinity;
    const at = (when, act) => events.push([when, act]);
    if (manual && current === 3) {
      dragAt = t + 320;
      foldAt = dragAt + 8300;
      at(dragAt, () => {
        mountDesk();
        instruction(25, msg('grab'), msg('drag'));
      });
      at(dragAt + 4110, () => instruction(25, msg('again'), msg('dragAgain')));
      at(foldAt, () => instruction(6, msg('foldOne'), msg('keepOpen')));
      at(foldAt + 1780, () => explain('desk'));
      t = foldAt + 3400;
    } else if (manual) {
      if (current === 0) t = planPocket(at, t);
      t = scheduleGuide(guides[current][2], t + 140, at);
    } else {
      stories[current][3].forEach(([ask, pic, answer], index) => {
        const typing = Math.min(1650, ask.length * (english ? 21 : 42) + 400);
        const start = t + 150;
        at(start, () => {
          activeLine = [ask, start, typing];
        });
        at(t + 150 + typing, () => {
          composer.textContent = '';
          activeLine = null;
          addLine(ask, true);
        });
        const sent = t + 150 + typing,
          action = sent + 1600;
        at(sent + 140, () => progress());
        if (current !== 6) at(action - 270, () => progress(jobs[pic] || msg('openCalendar'), ['shut', 'days-ready', 'ai-history'].includes(pic)));
        let wait = 880;
        if (current === 6) {
          at(action - 265, () => progress(pic === 'count' ? msg('checkCount') : msg('adding')));
          wait = 750;
        } else if (pic === 'out') {
          dragAt = action;
          at(action, mountDesk);
          at(action + 1040, () => progress(msg('moveEdits'), true));
          wait = 1920;
        } else if (pic === 'shut') {
          foldAt = action;
          wait = 900;
        } else if (pic === 'days-ready' || pic === 'ai-history') {
          at(action, () => change('days-month'));
          at(action + 780, () => {
            progress(msg('locate'), true);
            detail.innerHTML = '<div class="db-calendar"></div>';
          });
          at(action + 1870, () => {
            detail.innerHTML = '';
            progress(msg('revisit'), true);
            change('days-past');
          });
          if (pic === 'days-ready')
            at(action + 3390, () => {
              progress(msg('openDigest'), true);
              change('days-ready');
            });
          wait = pic === 'days-ready' ? 4740 : 3300;
        } else at(action, () => change(pic));
        at(action + wait, () => {
          lines.querySelector('.db-working')?.remove();
          addLine(answer, false);
        });
        t = action + wait + 1700 + answer.length * (english ? 19 : 30);
      });
    }
    if (!manual && current === 6) {
      at(t, () => {
        lines.replaceChildren();
        stage.classList.add('db-guide');
        el('.db-brand').innerHTML = '<strong>' + msg('manual') + '</strong>' + msg('monthStats');
      });
      t = scheduleGuide(keySteps, t + 340, at);
    }
    duration = t;
  }
  function setControl() {
    pause.innerHTML = playing
      ? pen('M8 5L7.8 19M15.8 4.8L16.2 19') + msg('pause')
      : pen('M6 4L19 12 6.6 20Z') + msg('resume');
    pause.hidden = done;
    speedBtn.hidden = done;
    speedBtn.textContent = rate + '×';
    const speedAction = rate === 1 ? msg('speed') : msg('normal');
    speedBtn.title = speedAction;
    speedBtn.setAttribute('aria-label', msg('speedLabel', { rate }) + ' · ' + speedAction);
    speedBtn.setAttribute('aria-pressed', String(rate === 2));
    const pair = el('[data-go=pair]');
    pair.hidden = !done || current !== (manual ? 3 : 2);
    pair.textContent = manual ? msg('watchAI') : msg('watchManual');
    const total = (manual ? guides : stories).length;
    el('#scene-counter').textContent = String(current + 1).padStart(2, '0') + ' / ' + String(total).padStart(2, '0');
    next.textContent = current + 1 < total ? msg('next') : msg('back');
    next.classList.toggle('done', done);
    el('.db-scene').classList.toggle('cursor-interaction', !done);
  }
  function show(i, restore) {
    if (!Number.isInteger(i) || !(manual ? guides : stories)[i]) return;
    cancelAnimationFrame(frame);
    current = i;
    elapsed = phase = 0;
    playing = true;
    done = false;
    activeLine = null;
    previous = '';
    home.hidden = true;
    stage.hidden = false;
    stage.classList.toggle('db-guide', manual);
    detail.innerHTML = area.innerHTML = lines.innerHTML = composer.textContent = '';
    const [time, label, first] = manual ? ['', guides[i][0], guides[i][1]] : stories[i];
    handStep = null;
    zoomAt();
    el('header h2').innerHTML = (time ? '<b>' + time + '</b>' : '') + label;
    el('.db-preview').setAttribute('aria-label', msg('scene', { label }));
    el('.db-brand').innerHTML = manual
      ? '<strong>' + msg('manual') + '</strong>' + label
      : '<strong>Codex</strong>' + msg('day') + '<small>' + msg('demo') + '</small>';
    change(first, true);
    build();
    intro();
    // 按相邻两次动作间的进度还原，换语言后文案长度、阅读时长可能不同。
    if (restore) {
      const [from, to] = interval(restore.phase);
      elapsed = restore.done ? duration : from + (to - from) * restore.ratio;
      playing = restore.playing;
    }
    stamp = performance.now();
    restoring = !!restore;
    draw();
    restoring = false;
    setControl();
    if (playing) frame = requestAnimationFrame(tick);
    if (!restore) pause.focus({ preventScroll: true });
  }
  function draw() {
    present();
    if (!reduced.matches) lines.style.setProperty('--spin', elapsed * 0.38 + 'deg');
    while (phase < events.length && events[phase][0] <= elapsed) events[phase++][1]();
    moveDesk();
    playPocket();
    gesture();
    if (activeLine && !reduced.matches)
      composer.textContent = activeLine[0].slice(
        0,
        Math.ceil(activeLine[0].length * Math.min(1, (elapsed - activeLine[1]) / activeLine[2])),
      );
    if (activeLine && reduced.matches) composer.textContent = activeLine[0];
    if (activeLine) lines.scrollTop = lines.scrollHeight;
    el('.db-track div').style.transform = 'scaleX(' + Math.min(elapsed / duration, 1) + ')';
    if (elapsed >= duration) {
      cancelAnimationFrame(frame);
      done = true;
      playing = false;
      detail.innerHTML = '';
      const moveFocus = document.activeElement === pause || document.activeElement === speedBtn;
      rate = 1;
      setControl();
      if (moveFocus) next.focus({ preventScroll: true });
      // 对话追到最后一句，收尾说明留在开头或读者已经滚到的位置。
      if (!lines.querySelector('.db-help')) lines.scrollTop = lines.scrollHeight;
    }
  }
  function tick(now) {
    if (!playing) return;
    if (!document.hidden) elapsed += Math.max(0, Math.min(100, now - stamp)) * rate;
    stamp = now;
    draw();
    if (playing) frame = requestAnimationFrame(tick);
  }
  function toggle() {
    if (done) return;
    playing = !playing;
    cancelAnimationFrame(frame);
    for (const a of stage.getAnimations({ subtree: true })) {
      if (playing) a.play();
      else a.pause();
    }
    if (playing) {
      stamp = performance.now();
      frame = requestAnimationFrame(tick);
    }
    setControl();
  }
  function contents() {
    const index = current;
    catalog(manual);
    shelf.querySelectorAll('.db-mini')[index].focus({ preventScroll: true });
  }
  root.onclick = (e) => {
    const action = e.target.closest('button')?.dataset.go;
    if (action === 'ai' || action === 'manual') {
      catalog(action === 'manual');
      shelf.querySelector('[aria-pressed=true]').focus({ preventScroll: true });
    } else if (action === 'back') contents();
    else if (action === 'again') show(current);
    else if (action === 'pair') {
      catalog(!manual);
      show(manual ? 3 : 2);
    } else if (action === 'pause') toggle();
    else if (action === 'speed' && !done) {
      rate = rate === 1 ? 2 : 1;
      setControl();
    } else if (action === 'next') {
      if (current + 1 < (manual ? guides : stories).length) show(current + 1);
      else contents();
    } else if (action != null) show(Number(action));
    else if (e.target.closest('.db-scene')) toggle();
  };

  function interval(index) {
    return [events[index - 1]?.[0] ?? 0, events[index]?.[0] ?? duration];
  }
  catalog(state?.manual ?? false);
  if (state?.current >= 0) {
    rate = state.rate;
    show(state.current, state);
  }
  return () => {
    cancelAnimationFrame(frame);
    curtain?.remove();
    const [from, to] = interval(phase);
    return { manual, current, done, playing, phase, rate, ratio: (elapsed - from) / (to - from || 1) };
  };
}
let unmount = mount();
NotePair.onChange(() => {
  // 目录随语言重建，让键盘焦点仍落在同一张卡或同一按钮上。
  const shelf = document.getElementById('db-shelf');
  const focused = document.activeElement;
  const index = [...shelf.querySelectorAll('button')].indexOf(focused);
  unmount = mount(unmount());
  if (index >= 0) shelf.querySelectorAll('button')[index].focus({ preventScroll: true });
  else if (focused.closest('#db-stage') && !focused.hidden) focused.focus({ preventScroll: true });
});
function closeGuide() {
  window.notePairGuide?.close();
}
document.getElementById('closeGuide').onclick = closeGuide;
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeGuide();
  // 聚焦按钮时保留空格键原有的点击行为，避免重复触发。
  if (e.code !== 'Space' || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || document.activeElement.closest('button')) return;
  const stage = document.getElementById('db-stage');
  const pause = stage.querySelector('[data-go=pause]');
  if (stage.hidden || pause.hidden) return;
  e.preventDefault();
  if (!e.repeat) pause.click();
});
