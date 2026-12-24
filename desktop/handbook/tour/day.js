// 午间的饮品与便签，傍晚的键鼠统计。鼠标位置使用演示画布坐标。
(() => {
  const msg = (key) => NotePair.t('scenes.' + key);

  const icon =
    '<svg class="dy-mouse" viewBox="0 0 28 34"><path fill="#303940" stroke="white" stroke-width="1.8" d="M2 2L23 19L13 20L19 30L14 32L8 21L2 27Z"/></svg><div class="dy-ring"></div>';
  const toolbar =
    '<div class="dy-dock"><svg viewBox="0 0 24 24" fill="none" stroke="#493322" stroke-linejoin="round" stroke-linecap="round" stroke-width="2"><path d="M3.7 12.4 4.1 20.8 20 20.3 20.3 12" stroke-dasharray="2.1 2.3"/><path d="M3.4 4 20.1 3.4 20.3 12 3.7 12.4Z"/><path stroke="#c0523d" d="M12 16.8 11.8 7.3M8.4 11 11.8 7.3 15.4 10.8"/></svg><svg viewBox="0 0 24 24" fill="#493322"><circle cx="4.7" cy="12.3" r="2.05"/><circle cx="12" cy="11.8" r="1.95"/><circle cx="19.2" cy="12.2" r="2.1"/></svg><img src="../../assets/looseleaf/you-bear-recall.svg" alt=""></div>';
  const setup = (root, en) => {
    const $ = (name) => root.querySelector('.dy-' + name);
    const src = (s) => 'media/' + (en && !['tray', 'pet'].includes(s) ? 'en/' : '') + s + '.webp';
    const img = (s, c = 'native') => '<img class="dy-' + c + '" alt="" src="' + src(s) + '">';

    const opacity = (n, v) => ($(n).style.opacity = v);
    const move = (n, x, y, s = 1, a = 0) =>
      ($(n).style.transform = 'translate(' + x + 'px,' + y + 'px) scale(' + s + ') rotate(' + a + 'deg)');
    const ease =
      (t, red) =>
      (start, d = 0.35) =>
        red ? Number(t >= start) : 0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, Math.max(0, (t - start) / d)));
    const ring = (x, y, a) => {
      const n = $('ring');
      n.style.left = x + 'px';
      n.style.top = y + 'px';
      n.style.opacity = a;
    };
    return { $, src, img, opacity, move, ease, ring };
  };
  window.handbookChapters[2] = (en) => {
    return {
      title: msg('lunchTitle'),
      duration: 15,
      turns: [
        [0, 0, 2.4, msg('drinksAsk'), msg('drinksWorking'), msg('drinksDone'), msg('drinksReply')],
        [4.6, 5.65, 7.9, msg('desktopAsk'), msg('desktopWorking'), msg('desktopDone'), msg('desktopReply')],
        [8.9, 9.85, 10.55, msg('foldAsk'), msg('foldWorking'), msg('foldDone'), msg('foldReply')],
      ],
      mount(root) {
        const { $, src, img, opacity, move, ease, ring } = setup(root, en);
        const tasks = [
          msg('taskPoster'),
          msg('miniTaskSignups'),
          msg('miniTaskVenue'),
          msg('miniTaskReview'),
          msg('miniTaskOuttakes'),
          msg('miniTaskArchive'),
          msg('taskWater'),
        ];
        const taskRows = tasks
          .map(
            (a, i) =>
              (i === 4 ? '<label class="dy-later">' + msg('later') + '</label>' : '') +
              '<p><img alt="" src="../../assets/looseleaf/checkbox' +
              (i === 0 ? '-doing' : i === 3 ? '-urgent' : '') +
              '.svg">' +
              a +
              '</p>',
          )
          .join('');
        root.innerHTML =
          '<div class="dy-space"><div class="dy-base"><div class="dy-strip">' +
          img('sipped') +
          '<div class="dy-empty" style="background-image:url(' +
          src('blank') +
          ')"></div>' +
          img('sips', 'sip') +
          img('sipped', 'sip dy-full') +
          '<div class="dy-coffee" style="position:absolute;inset:0;background:#f3f1e8">' +
          img('sipped') +
          '</div><div class="dy-pop dy-water">+ 1</div><div class="dy-pop cafe">+ 1</div></div><div class="dy-ghost"></div><div class="dy-ghost dy-gold"></div></div>' +
          '<div class="dy-paper dy-tasks">' +
          toolbar +
          '<strong>' +
          msg('miniSchedule') +
          '</strong><label>' +
          msg('miniFirst') +
          '</label>' +
          taskRows +
          // 本幕把对稿标为加急，折起时它优先于进行中的改海报。
          '<div class="dy-collapsed"><img alt="" src="../../assets/looseleaf/checkbox-urgent.svg">' +
          msg('miniTaskReview') +
          '<svg viewBox="0 0 24 24" fill="none" stroke="#493322" stroke-width="2" stroke-linejoin="round"><path d="M3.9 4.3 20 3.7 20.4 19.8 3.6 20.3Z"/></svg>' +
          '<img alt="" src="../../assets/looseleaf/you-bear-recall.svg"></div>' +
          '</div>' +
          '<div class="dy-paper dy-edit">' +
          toolbar +
          '<strong>' +
          msg('miniEdits') +
          '</strong>' +
          [msg('miniEditTitle'), msg('miniEditLight'), msg('miniEditTime')]
            .map((s) => '<p>' + s + '</p>')
            .join('') +
          '</div>' +
          icon +
          '</div>';
        const strip = $('strip');
        strip.firstElementChild.style.clipPath = 'inset(0 0 83% 0)';
        strip.querySelector('.dy-coffee').style.transformOrigin = '440px 115px';
        return (t, reduced) => {
          const r = ease(t, reduced),
            focus = r(0.05, 0.45) - r(2.45, 0.65),
            desktop = r(5.73, 0.86),
            first = r(5.86, 0.86),
            second = r(6.45, 0.88),
            fold = r(11.93, 0.38),
            fade = r(12.54, 0.35);
          const ss = 1 + 0.31 * focus - 0.508 * desktop,
            bx = -56 * focus + 323 * desktop,
            by = -12 * focus + 111 * desktop;
          move('base', bx, by, ss);
          opacity('ghost', first);
          opacity('gold', second);
          opacity('sip', r(0.47, 0.17));
          opacity('full', r(1.0, 0.17));
          opacity('coffee', r(1.52, 0.19));
          const p = r(0.38, 0.15) - r(0.77, 0.15),
            q = r(0.94, 0.15) - r(1.32, 0.15),
            c = r(1.54, 0.15) - r(2.05, 0.17);
          opacity('water', reduced ? 0 : p + q);
          move('water', 12 + 20 * q, 11 - 14 * (p + q));
          opacity('pop.cafe', reduced ? 0 : c);
          move('pop.cafe', 23, 13 - 12 * c);
          const a = Math.sin(first * Math.PI),
            b = Math.sin(second * Math.PI);
          move(
            'tasks',
            (38 * ss + bx) * (1 - first) + 27 * first,
            157 * ss * (1 - first) + by * (1 - first) + 23 * first - 36 * a,
            ss * (1 - first) + first * 0.88 + 0.08 * a,
            -1 - 3 * a,
          );
          move(
            'edit',
            (338 * ss + bx) * (1 - second) + 31 * second,
            (188 * ss + by) * (1 - second) + 309 * second - 167 * fold - 45 * b,
            ss * (1 - second) + second * (0.91 + 0.08 * fold) + 0.08 * b,
            1.5 + 2 * b,
          );
          $('tasks').style.height = 309 - 267 * fold + 'px';
          opacity('tasks', 1 - 0.5 * fade);
          opacity('collapsed', r(12.13, 0.16));
          const bars = root.querySelectorAll('.dy-dock');
          bars[0].style.opacity = first;
          bars[1].style.opacity = second;
          const enter = r(10.65, 0.98),
            exit = r(12.28, 0.5),
            click = r(11.8, 0.13) - r(11.93, 0.14);
          opacity('mouse', r(10.65, 0.2) - r(12.67, 0.21));
          move('mouse', 490 - 277 * enter + 185 * exit, 300 - 263 * enter + 163 * exit, 1 - 0.25 * click);
          ring(214, 36, r(10.45, 0.25) - r(12.01, 0.18));
        };
      },
    };
  };
  window.handbookChapters[6] = (en) => {
    return {
      title: msg('countTitle'),
      duration: 16,
      turns: [
        [0, 0, 1.5, msg('todayAsk'), msg('todayWorking'), msg('todayDone'), msg('todayReply')],
        [3.2, 4.05, 5.15, msg('monthAsk'), msg('monthWorking'), msg('monthDone'), msg('monthReply')],
        [11.28, 12.1, 12.75, msg('diamondAsk'), msg('diamondWorking'), msg('diamondDone'), msg('diamondReply')],
      ],
      mount(root) {
        const { $, img, opacity, move, ease, ring } = setup(root, en);
        root.innerHTML =
          '<div class="dy-space">' +
          img('pet', 'pet') +
          '<div class="dy-number"></div><div class="dy-note">' +
          msg('dailyCount') +
          '</div>' +
          '<div class="dy-base">' +
          img('blank') +
          img('tray', 'drawer') +
          '<div class="dy-token"></div><div class="dy-chart">' +
          img('count') +
          img('month', 'native dy-month') +
          '<span class="dy-spark"></span></div></div>' +
          icon +
          '</div>';
        return (t, reduced) => {
          const r = ease(t, reduced),
            board = r(5.95, 0.45),
            drawer = r(7.07, 0.23) - r(8.92, 0.18),
            pick = r(7.85, 0.2) - r(8.85, 0.15),
            pull = r(7.85, 1),
            chart = r(8.94, 0.4),
            month = r(10.7, 0.28);
          const pet = r(4.95, 0.55),
            toDrawer = r(6.32, 0.65),
            toFinger = r(7.26, 0.53),
            toMonth = r(9.65, 0.85),
            close = r(11.13, 0.48);
          const tap = (s) => r(s, 0.09) - r(s + 0.09, 0.11);
          opacity('number', r(0.42, 0.32) - r(4.75, 0.35));
          opacity('note', r(1.45, 0.3) - r(4.75, 0.3));
          opacity('base', board);
          move('base', 0, 12 * (1 - board), 1);
          const magnify = r(6.4, 0.47) - r(8.12, 0.65);
          $('base').style.scale = 1 + 0.48 * magnify;
          move('drawer', 0, 0, 0.85 + 0.15 * drawer);
          opacity('drawer', drawer);
          move('token', 118 + 200 * pull, 98 + 151 * pull);
          opacity('token', pick);
          opacity('chart', chart);
          move('chart', 0, 11 * (1 - chart), 0.9 + 0.1 * chart);
          opacity('month', month);
          opacity('mouse', r(4.95, 0.2) - r(11.11, 0.22));
          const xx = 440 - 120 * pet - 280 * toDrawer + 78 * toFinger + 200 * pull - 131 * toMonth + 82 * close;
          const yy = 370 - 165 * pet - 143 * toDrawer + 36 * toFinger + 151 * pull - 172 * toMonth + 60 * close;
          move(
            'mouse',
            xx * (1 + 0.48 * magnify),
            yy * (1 + 0.48 * magnify),
            1 - 0.25 * (tap(5.56) + tap(5.82) + tap(6.98) + tap(10.61)) - 0.17 * pick,
          );
          if (t < 6.3) ring(320, 205, tap(5.55) + tap(5.81));
          else if (t < 7.25) ring(58, 92, r(6.56, 0.22) - r(7.05, 0.18));
          else if (t < 9.2) ring(174, 145, r(7.27, 0.18) - r(7.86, 0.18));
          else ring(187, 77, r(9.85, 0.3) - r(10.8, 0.27));
          opacity('spark', 0.75 * (r(12.63, 0.38) - r(14.55, 0.65)));
        };
      },
    };
  };
})();
