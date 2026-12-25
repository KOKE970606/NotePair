// 真正的第一页由主机按账号生成。界面只负责一次开场，以及随时可看的只读范例。
window.firstMeeting = (() => {
  if (floatId) return null;
  const t = (zh, en) => (NotePair.locale === 'en' ? en : zh);
  const el = (tag, cls, html) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (html) node.innerHTML = html;
    return node;
  };
  const $ = (s) => document.querySelector(s);
  const less = matchMedia('(prefers-reduced-motion: reduce)');
  const plane =
    '<svg viewBox="0 0 60 50" fill="none" stroke="#633e31" stroke-width="2.15" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path fill="#f9b18b" d="M4 18 55 4 39 45 25 31 18 40 16 26Z"/><path fill="#e77a55" d="M16 26 55 4 25 31 18 40Z"/><path d="M18 40 21 28 55 4M21 28 25 31" stroke-width="1.6"/><path fill="#ffdfae" d="M16 26 4 18 55 4Z"/><path d="M11 19 34 12.3M36 39 28 31" stroke="#fff7e0" stroke-width="2.2"/></svg>';
  const logo =
    '<img class="d-wordmark" src="../assets/looseleaf/stickers/notepair.png" alt="NotePair" draggable="false">';

  const open = el('button', '', plane + '<span></span>');
  open.id = 'paperPlane';
  open.type = 'button';
  open.setAttribute('aria-haspopup', 'dialog');
  $('#openHandbook').before(open);
  let guideTimer;
  const guide = el('button', '', '<span>' + t('点这里看示例', 'Open examples') + '</span>');
  guide.type = 'button';
  guide.id = 'plane-guide';
  guide.hidden = true;
  guide.tabIndex = -1;
  document.body.append(guide);
  const clearGuide = () => {
    guide.hidden = true;
    clearTimeout(guideTimer);
    for (const animation of guide.getAnimations()) animation.cancel();
  };
  function pointToPlane() {
    clearGuide();
    const target = open.getBoundingClientRect();
    const calendar = $('#kitCalendar')?.getBoundingClientRect();
    const endX = Math.min(target.left + 60, calendar?.width ? calendar.left - 10 : target.right);
    guide.style.left = Math.round(endX - 138) + 'px';
    guide.style.top = Math.round(target.bottom - 1) + 'px';
    guide.hidden = false;
    if (!less.matches)
      guide.animate(
        [
          { opacity: 0, translate: '-7px 5px' },
          { opacity: 1, translate: '0 0' },
        ],
        { duration: 355, easing: 'ease-out' },
      );
    guideTimer = setTimeout(() => {
      if (less.matches) return clearGuide();
      const fade = guide.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 460 });
      fade.onfinish = () => {
        if (!guide.hidden) clearGuide();
      };
    }, 5500);
  }
  document.addEventListener(
    'pointerdown',
    (event) => {
      if (!guide.contains(event.target)) clearGuide();
    },
    true,
  );
  document.addEventListener('keydown', clearGuide, true);
  open.addEventListener('click', clearGuide);
  guide.onclick = () => {
    clearGuide();
    open.click();
  };

  function label() {
    open.querySelector('span').textContent = t('有熊的手账', 'YouBear’s journal');
    open.title = t('打开有熊的手账，看看示例', 'Open YouBear’s example journal');
    open.setAttribute('aria-label', open.title);
    guide.querySelector('span').textContent = t('点这里看示例', 'Open examples');
  }
  label();

  let stopIntro,
    sample,
    opening = false,
    attempted = '';
  function closeAll() {
    clearGuide();
    stopIntro?.();
    sample?.dispose();
    sample = null;
  }
  NotePair.onChange(() => {
    closeAll();
    label();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      closeAll();
      attempted = '';
    } else if (state) receive(state);
  });
  open.addEventListener('click', async () => {
    if (opening || $('#you-sample')?.open) return;
    opening = true;
    try {
      const { createExample } = await import('./town-example.js');
      if (document.hidden || !state?.accountEditable) return;
      sample ??= createExample({ t, en: NotePair.locale === 'en', el, less, logo, plane, play });
      sample.show();
    } finally {
      opening = false;
    }
  });

  async function receive(next) {
    if (!next.accountEditable) {
      closeAll();
      attempted = '';
      return;
    }
    if (
      !next.firstPagePending ||
      !next.editable ||
      next.today !== next.viewDate ||
      document.hidden ||
      next.items.length ||
      next.stickers?.length ||
      !next.templateScope ||
      attempted === next.templateScope
    )
      return;
    attempted = next.templateScope;
    // 等顶栏里的来信和字体排好，随后的新建和换号仍由主进程与主机再次核对。
    await document.fonts.ready;
    await new Promise((resolve) => requestAnimationFrame(resolve));
    if (document.hidden || state?.templateScope !== next.templateScope || !state.firstPagePending || state.items.length)
      return;
    const icon = open.querySelector('svg').getBoundingClientRect();
    const width = Math.round(boardWidth());
    // 用布局坐标测量，避免出场时整个窗口的缩放改变箭头落点。
    const rect = board.getBoundingClientRect();
    const planeX = Math.max(
      0,
      Math.min(width, Math.round(((icon.left + icon.width / 2 - rect.left) * width) / (rect.width || width))),
    );
    const created = await api
      .openFirstPage({ width, height: viewport.clientHeight, planeX, workDate: next.today, scope: next.templateScope })
      .catch(() => false);
    if (
      created &&
      !document.hidden &&
      state?.templateScope === next.templateScope &&
      state?.viewDate === next.today &&
      state.editable &&
      !$('dialog[open]') &&
      !document.activeElement?.isContentEditable
    )
      play();
  }

  function play() {
    if (stopIntro || document.hidden) return;
    clearGuide();
    const en = NotePair.locale === 'en';
    // 扇开的相纸收回时让纸飞机落在手册旁。动画无音效。
    const dialog = el(
      'dialog',
      '',
      '<div class="d-background"></div>' +
        '<div class="intro-rig"><div class="intro-stack">' +
        '<div class="d-small-note"><b>' +
        t('海边的一天', 'By the sea') +
        '</b><i>' +
        t('看灯塔', 'The lighthouse') +
        '</i><i>' +
        t('寄明信片', 'Send a postcard') +
        '</i></div>' +
        '<figure class="d-photo d-far"><img src="../assets/looseleaf/first-page/lighthouse.webp" alt=""><img class="d-wave" src="../assets/looseleaf/stickers/ink.png" alt=""></figure>' +
        '<figure class="d-photo d-near"><img src="../assets/looseleaf/first-page/plane.webp" alt=""><img class="d-postmark" src="../assets/looseleaf/stickers/post.png" alt=""></figure>' +
        '<div class="d-hello-card"><div class="d-washi"></div><div class="hello-letter">' +
        logo +
        '<h1>' +
        t('第一天，<em>见到你真好！</em>', '<em>So glad you’re here!</em>') +
        '</h1></div><img src="../assets/looseleaf/board-bear-writing.png" class="hello-you" alt=""><img src="../assets/looseleaf/stickers/spark.png" class="hello-spark" alt=""></div>' +
        '</div></div><div class="launch-plane">' +
        plane +
        '</div><button class="skip-now">' +
        t('跳过', 'Skip') +
        '</button>',
    );
    dialog.id = 'welcome-flight';
    dialog.lang = en ? 'en' : 'zh-CN';
    dialog.setAttribute('aria-label', t('第一天，见到你真好！', 'So glad you’re here!'));
    document.body.append(dialog);
    const rig = dialog.querySelector('.intro-rig');
    const K = Math.min(1.06, innerWidth / 1090, innerHeight / 696);
    rig.style.setProperty('--motion-scale', String(K));
    const stack = rig.firstChild;
    let closing = false,
      animTimer;
    const launch = dialog.querySelector('.launch-plane');
    const trigger = () => open.querySelector('svg').getBoundingClientRect();
    const animate = (n, keys, duration, delay = 0, easing = 'cubic-bezier(.18,.73,.28,1)') =>
      n.animate(keys, { duration, delay, easing, fill: 'both' });
    const reveal = () => {
      if (closing) return;
      closing = true;
      clearTimeout(animTimer);
      dialog.close();
      clean();
      pointToPlane();
      if (!less.matches) {
        animate(
          open.querySelector('svg'),
          [
            { transform: 'rotate(-9deg) scale(1.24)' },
            { transform: 'rotate(7deg) scale(1.06)', offset: 0.55 },
            { transform: 'rotate(0deg) scale(1)' },
          ],
          430,
        );
      }
    };
    const intro = () => {
      if (closing) return;
      dialog.classList.add('prepared');
      if (less.matches) {
        animTimer = setTimeout(reveal, 2200);
        return;
      }
      const rect = trigger(),
        dx = rect.left + rect.width / 2 - innerWidth / 2,
        dy = rect.top + rect.height / 2 - innerHeight / 2;
      const base = 'translate3d(0px,0px,0px) rotate(0deg) scale(1)';
      animate(
        stack,
        [
          { transform: 'translateY(22px) rotate(-1.5deg) scale(.94)', opacity: 0.1 },
          { transform: base, opacity: 1 },
        ],
        570,
      );
      const fan = (s, x, y, r, d) => {
        const n = stack.querySelector(s);
        animate(
          n,
          [
            { opacity: 0, transform: 'rotate(0deg) scale(.78)' },
            { opacity: 1, offset: 0.25 },
            { opacity: 1, transform: 'translate3d(' + x + 'px,' + y + 'px,0) rotate(' + r + 'deg) scale(1)' },
          ],
          772,
          d,
          'cubic-bezier(.18,.76,.35,1.08)',
        );
      };
      fan('.d-far', -325, -54, -11, 205);
      fan('.d-near', 322, 61, 10, 328);
      fan('.d-small-note', 209, -113, 8, 410);
      // 开场纸先摊稳，飞机从下沿起飞，留下的虚线始终通向真的纸飞机入口。
      const sx = innerWidth / 2,
        sy = innerHeight / 2;
      const path =
        'M' +
        (sx - 168 * K) +
        ' ' +
        (sy + 152 * K) +
        ' C' +
        (sx - 65 * K) +
        ' ' +
        (sy + 222 * K) +
        ' ' +
        (sx + 140 * K) +
        ' ' +
        (sy + 215 * K) +
        ' ' +
        (sx + 215 * K) +
        ' ' +
        (sy + 100 * K) +
        ' C' +
        (sx + 281 * K) +
        ' ' +
        (sy + 1 * K) +
        ' ' +
        (sx + dx - 155 * K) +
        ' ' +
        (sy + dy + 122 * K) +
        ' ' +
        (sx + dx) +
        ' ' +
        (sy + dy);
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'launch-path');
      svg.setAttribute('aria-hidden', 'true');
      svg.innerHTML =
        '<defs><mask id="fly-path"><path d="' +
        path +
        '" pathLength="1" fill="none" stroke="white" stroke-width="12" stroke-dasharray="1 1" stroke-dashoffset="1"/></mask></defs><path d="' +
        path +
        '" mask="url(#fly-path)" stroke="#bc805c" stroke-opacity=".85" stroke-width="2.3" stroke-linecap="round" fill="none" stroke-dasharray="4 9"/>';
      dialog.insertBefore(svg, launch);
      launch.style.offsetPath = 'path("' + path + '")';
      launch.style.offsetRotate = 'auto 22deg';
      const flightTime = 1960,
        leave = 2060,
        ease = 'cubic-bezier(.37,.03,.28,1)';
      animate(
        launch,
        [
          { opacity: 0, offsetDistance: '0%', transform: 'scale(.48)' },
          { opacity: 1, offsetDistance: '6%', transform: 'scale(1.18)', offset: 0.11 },
          { opacity: 1, offsetDistance: '50%', transform: 'scale(1.15)', offset: 0.52 },
          { opacity: 1, offsetDistance: '82%', transform: 'scale(.94)', offset: 0.81 },
          { opacity: 1, offsetDistance: '100%', transform: 'scale(' + rect.width / 64 + ') rotate(14deg)' },
        ],
        flightTime,
        leave,
        ease,
      );
      animate(
        svg.querySelector('mask path'),
        [{ strokeDashoffset: '1' }, { strokeDashoffset: '.02' }],
        flightTime,
        leave,
        ease,
      );
      animate(svg, [{ opacity: 1 }, { opacity: 0 }], 610, 3530);
      animate(
        rig,
        [
          { transform: 'translate(0px,0px) scale(' + K + ')', opacity: 1 },
          { transform: 'translate(0px,7px) scale(' + K * 0.944 + ')', offset: 0.2 },
          { opacity: 0.97, offset: 0.48 },
          { transform: 'translate(' + dx + 'px,' + dy + 'px) scale(.031)', opacity: 0 },
        ],
        1250,
        2540,
        'cubic-bezier(.42,0,.21,1)',
      );
      animate(dialog.querySelector('.d-background'), [{ opacity: 1 }, { opacity: 0 }], 820, 2880);
      animate(dialog.querySelector('.skip-now'), [{ opacity: 1 }, { opacity: 0 }], 240, 3090);
      animTimer = setTimeout(reveal, 4180);
    };
    dialog.addEventListener('click', reveal);
    dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      reveal();
    });

    const keys = (e) => {
      if (['Escape', 'Enter', ' '].includes(e.key)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        reveal();
      }
    };
    function clean() {
      closing = true;
      clearTimeout(animTimer);
      window.removeEventListener('keydown', keys, true);
      less.removeEventListener('change', reveal);
      for (const animation of dialog.getAnimations({ subtree: true })) animation.cancel();
      dialog.remove();
      stopIntro = null;
    }
    stopIntro = () => {
      dialog.close();
      clean();
    };
    window.addEventListener('keydown', keys, true);
    less.addEventListener('change', reveal);
    dialog.showModal();
    const resources = [...dialog.querySelectorAll('img')].map((i) => i.decode().catch(() => {}));
    Promise.race([Promise.all([...resources, document.fonts.ready]), new Promise((r) => setTimeout(r, 650))]).then(() =>
      requestAnimationFrame(intro),
    );
  }
  return { receive };
})();
