// 早晨从清单开始，夜里把海报交稿的提醒带到明天。
(() => {
  const msg = (key) => NotePair.t('scenes.' + key);

  const curve =
    (t, reduced) =>
    (a, d = 0.32) =>
      reduced ? Number(t >= a) : 0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, Math.max(0, (t - a) / d)));
  function app(d, clock) {
    return (
      '<div class="nb-head"><b>' +
      d +
      '</b><div>' +
      msg('december') +
      '<small>' +
      (d === 21 ? msg('monday') : msg('tuesday')) +
      '</small></div><img alt="" src="../../assets/looseleaf/doodle/sun-1.png"><img alt="" src="../../assets/looseleaf/doodle/smile-1.png"><span class="wordmark">Notep<b>AI</b>r</span><time>' +
      clock +
      '</time></div>'
    );
  }
  const ribbon = (t, cls = '') => '<div class="nb-ribbon ' + cls + '">' + t + '</div>';
  const hd = (txt) => '<div class="nb-heading">' + txt + '</div>';
  const todo = (v, checked = false) =>
    '<div class="nb-line"><img alt="" src="../../assets/looseleaf/checkbox' +
    (checked ? '-checked' : '') +
    '.svg"><span>' +
    v +
    '</span></div>';
  function show(node, p, x = 0, y = 0, angle = 0) {
    node.style.opacity = p;
    node.style.transform =
      'translate(' + x * (1 - p) + 'px,' + y * (1 - p) + 'px) rotate(' + (1 - p) * angle + 'deg)';
  }
  const revision = () =>
    hd(msg('editsTitle')) +
    [msg('editTitle'), msg('editLight'), msg('editTime')]
      .map((s) => '<div class="nb-point">' + s + '</div>')
      .join('');
  const arrow =
    '<svg class="nb-arrow" viewBox="0 0 78 51"><path d="M6 16Q19 13 39 15L39 5Q42 0 72 25Q64 36 40 47L39 35L5 35Q1 33 6 16Z" fill="#fffaf0" stroke="#6a4f35" stroke-width="2.4" stroke-linejoin="round"/><path d="M10 21L44 19L44 11L65 25L44 39L44 30L9 31Z" fill="#f3c954"/></svg>';
  window.handbookChapters[0] = () => {
    return {
      title: msg('planTitle'),
      duration: 11,
      turns: [
        [0, 0, 2.1, msg('planAsk'), msg('planWorking'), msg('planDone'), msg('planReply')],
        [2.6, 3.32, 4.82, msg('flagAsk'), msg('flagWorking'), msg('flagDone'), msg('flagReply')],
        [5.46, 6.25, 8.65, msg('pinEditsAsk'), msg('pinEditsWorking'), msg('pinEditsDone'), msg('pinEditsReply')],
      ],
      mount(root) {
        const tasks = [
          msg('taskPoster'),
          msg('taskSignups'),
          msg('taskVenue'),
          msg('taskReview'),
          msg('taskOuttakes'),
          msg('taskArchive'),
          msg('taskWater'),
        ];
        root.innerHTML =
          '<div class="nb-page">' +
          app(21, '08:30') +
          '<div class="nb-sheet nb-list">' +
          hd(msg('schedule')) +
          ribbon(msg('priorities')) +
          tasks
            .slice(0, 4)
            .map((x) => todo(x))
            .join('') +
          ribbon(msg('later'), 'coral') +
          tasks
            .slice(4)
            .map((x) => todo(x))
            .join('') +
          '</div>' +
          arrow +
          '<div class="nb-sheet nb-rev">' +
          revision() +
          '</div></div>';
        const q = (s) => root.querySelector(s),
          qa = (s) => [...root.querySelectorAll(s)],
          list = q('.nb-list'),
          rows = qa('.nb-line'),
          labels = qa('.nb-ribbon'),
          memo = q('.nb-rev'),
          pts = qa('.nb-point');
        const state = (i, mode, at, t, r) => {
          const v = t >= at ? mode : '';
          let row = rows[i],
            img = row.firstElementChild;
          if (img.dataset.mode !== v) {
            img.dataset.mode = v;
            img.src = '../../assets/looseleaf/checkbox' + v + '.svg';
          }
          img.style.scale = 1 + 0.46 * (r(at, 0.13) - r(at + 0.13, 0.23));
          row.style.setProperty('--mark', r(at, 0.26));
        };
        return (t, reduced) => {
          const r = curve(t, reduced);
          show(list, r(0.08, 0.31), -115, -18, -7);
          show(labels[0], r(0.23, 0.24), -36);
          show(labels[1], r(1.05, 0.23), -36);
          rows.forEach((n, i) => show(n, r([0.34, 0.5, 0.66, 0.82, 1.24, 1.4, 4.12][i], 0.24), -26, 5));
          state(0, '-doing', 3.47, t, r);
          state(3, '-urgent', 3.81, t, r);
          list.style.height = 334 + 32 * r(4, 0.25) + 'px';
          show(q('.nb-arrow'), r(6.38, 0.29), -30, 0, 9);
          show(memo, r(6.58, 0.36), -100, 10, -9);
          pts.forEach((p, i) => show(p, r(6.96 + i * 0.31, 0.29), -19, 3));
          memo.style.setProperty('--mark', r(7.94, 0.32));
        };
      },
    };
  };
  window.handbookChapters[7] = () => {
    return {
      title: msg('wrapTitle'),
      duration: 14,
      turns: [
        [0, 0, 3.65, msg('wrapAsk'), msg('wrapWorking'), msg('wrapDone'), msg('wrapReply')],
        [4.3, 5.08, 7.62, msg('carryAsk'), msg('carryWorking'), msg('carryDone'), msg('carryReply')],
        [8.65, 9.36, 11.36, msg('stopAsk'), msg('stopWorking'), msg('stopDone'), msg('stopReply')],
      ],
      mount(root) {
        root.innerHTML =
          '<div class="nb-page nb-night"><div class="nb-today">' +
          app(21, '23:00') +
          '<div class="nb-sheet nb-endnote">' +
          hd(msg('wrapSheet')) +
          ribbon(msg('version')) +
          '<div class="nb-point">' +
          msg('busGone') +
          '</div><div class="nb-point">' +
          msg('streetlight') +
          '</div>' +
          ribbon(msg('beforeSend'), 'coral') +
          todo(msg('checkTime'), true) +
          todo(msg('exportLayouts'), true) +
          '</div></div><div class="nb-tmr">' +
          app(22, '08:30') +
          '<div class="nb-quiet"><div class="nb-bear"></div></div></div><div class="nb-sheet nb-carry"><img alt="" class="nb-pin" src="../../assets/looseleaf/carry-sticker.svg">' +
          hd(msg('tomorrow')) +
          todo(msg('sendPoster')) +
          '</div></div>';
        const q = (s) => root.querySelector(s),
          note = q('.nb-endnote'),
          todoCard = q('.nb-carry'),
          bits = [...note.children];
        return (t, reduced) => {
          const r = curve(t, reduced),
            flip = r(9.57, 0.84);
          show(note, r(0.18, 0.48), -48, -19, -5);
          bits.forEach((n, i) => show(n, r(0.42 + i * 0.36, 0.31), -25, 1));
          show(q('.nb-today'), 1 - flip, -540);
          show(q('.nb-tmr'), flip, 490);
          show(todoCard, r(5.24, 0.55), 70, 12, 9);
          todoCard.style.left = 366 - 323 * flip + 'px';
          todoCard.style.top = 177 - 79 * flip + 'px';
          show(q('.nb-pin'), r(6.35, 0.31), 17, -26, 20);
          q('.nb-pin').style.scale = 1 + 0.35 * (r(6.6, 0.13) - r(6.74, 0.23));
        };
      },
    };
  };
})();
