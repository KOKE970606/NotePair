// 会议小样和知识库续画共用车站夜景。
(() => {
  const msg = (key) => NotePair.t('scenes.' + key);

  const bloom =
    '<svg viewBox="0 0 48 48" class="npa-bloom"><path fill="#fff7e0" stroke="#644536" stroke-width="2" d="M24 14C33 -6 54 11 36 22C56 29 39 50 29 36C26 55 5 44 14 30C-6 34 2 9 17 17C10 1 27 -2 24 14Z"/><circle fill="#ffd471" stroke="#614233" stroke-width="2" cx="24" cy="24" r="7"/></svg>';
  const arrow =
    '<svg viewBox="0 0 44 16" class="npa-arrow"><path d="M3 7q18 3 37 0M31 2l9 5-9 6" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" stroke="#647783"/></svg>';
  const top = (hour) =>
    '<div class="npa-top"><span>' +
    msg('today') +
    '</span><span class="wordmark">Notep<b>AI</b>r</span><span>☼　' +
    msg('sunny') +
    '　 ·　 ' +
    hour +
    '</span></div>';
  const getRamp =
    (t, reduced) =>
    (at, secs = 0.42) =>
      reduced ? Number(t >= at) : (1 - Math.cos(Math.PI * Math.max(0, Math.min(1, (t - at) / secs)))) / 2;
  const appear = (el, p, dx = 0, dy = 0) => {
    el.style.opacity = p;
    el.style.transform = 'translate(' + dx * (1 - p) + 'px,' + dy * (1 - p) + 'px)';
  };
  function night(two) {
    const sky = Array.from(
      { length: 26 },
      (_, i) =>
        '<circle cx="' +
        (13 + ((i * 143) % 531)) +
        '" cy="' +
        (8 + ((i * 27) % 89)) +
        '" r="' +
        [0.8, 1.3, 1.9][i % 3] +
        '" fill="' +
        (i % 3 ? '#fbe8b4' : '#d8f2ff') +
        '"/>',
    ).join('');
    return `<svg viewBox="0 0 564 248" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg" stroke-linejoin="round" stroke-linecap="round">
      <defs>
        <linearGradient id="na-night" x1=".23" y1="0" x2=".45" y2="1"><stop stop-color="#22334f"/><stop offset=".88" stop-color="#405875"/></linearGradient>
        <radialGradient id="na-glow"><stop stop-color="#ffdd96" stop-opacity=".84"/><stop offset="1" stop-color="#ffb85e" stop-opacity="0"/></radialGradient>
      </defs>
      <rect width="564" height="248" fill="url(#na-night)" rx="3"/>
      <path fill="#314762" d="M0 138h40l23 7 18-7h50v22h17v-13h21v-24h10v-9h4v8h13v30h20v-19h25v-27h23v38h23v-10h14v16h30v-16h24v-11h23v35h15v-34h17v-10h13v33h34v-14h17v19h26v-44h29v39h9v-28h26v92H0z"/>
      <path d="M217 150h4m25-27h8m-6 6h5m18 32h6m228-30h8m0 6h6m18 14h5m-231 6h4" fill="none" stroke="#fbc382" stroke-width="3" opacity=".84"/>
      <path d="M0 190Q292 186 564 192V248H0z" fill="#283b53"/>
      <path d="M0 189q212 2 564 1M23 213l173 -1m34 -1h25m19 0h12" stroke="#a4becd" stroke-width="2" fill="none"/>
      ${sky}<path d="M202 24v10m-5-5h10M464 50v7m-4-3h8m-392 1v11m-5-5h10M280 60v6m-3-3h7" fill="none" stroke="#fff0c8" stroke-width="2.1"/>
      <path d="M480 189V92m-12-1a12 12 0 1 0 24 0 12 12 0 1 0-24 0z" stroke="#b8ccda" stroke-width="2.6" fill="none"/>
      <path d="M475 87h10v7h-10zm2 9h1m4 0h1" fill="none" stroke="#ffdda0" stroke-width="2"/>
      <g class="npa-lamp">
      <circle cx="382" cy="53" r="57" fill="url(#na-glow)" opacity=".72"/>
      <path d="M382 54L313 188H453L390 55Z" fill="#ffdc851a"/>
      <path d="M325 187Q322 92 324 62Q324 37 353 37Q383 36 384 49M376 72L360 108M354 121L322 186M398 74L415 110M421 124L447 181" stroke="#ecbc6d" stroke-width="2.2" fill="none"/>
      <path d="M375 55c1 11 17 11 18 0" fill="#fff4c2"/><path d="M370 51q9-4 28 0l1 5-31 1z" fill="#ffcb74"/>
      <path d="M300 189Q380 182 462 189Q400 195 300 189z" fill="#f7cb85"/>
      </g>
      <g class="npa-duo" stroke-width="2.25" stroke="#fce7b9">
      <path d="M362 174l-2 13m17-14 2 14" stroke="#ffdaa2" stroke-width="4.1"/>
      <path d="M358 122q-9 4-8 46q0 10 8 10h20q7 0 6-13l-2-34q-1-13-24-9z" fill="#668299"/>
      <path d="M356 167q-4-19 0-29m23-5-1 29" fill="none" stroke="#a7bbbf" stroke-width="1.6"/>
      <path d="M356 119c-7-23 22-28 23-9q1 17-13 15-8 1-10-6z" fill="#263347"/>
      <path d="M351 124q8-6 29-3l3 8q-12-3-33 2z" fill="#ffc365" stroke="#f8c874"/>
      ${
        two
          ? `<g class="npa-friend">
      <path d="M400 175l-1 12m17-14 1 14" stroke-width="4.3"/>
      <path d="M393 143q-3 7-1 33l30 1q1-16-2-36-2-14-14-12-12 0-13 14z" fill="#cb704f"/>
      <path d="M396 127c-2-17 19-21 22-4 2 12-12 15-18 10z" fill="#2a3244"/>
      <path d="M394 135q11 4 25-1l12 4 8 7-23-6-23 2z" fill="#f4e9cd"/>
      <path d="M393 151l-7 13-4-5" fill="none" stroke-width="3.1"/>
      </g>`
          : ''
      }
      </g>
      <g class="npa-bus">
      <path d="M157 161l84-4m-74 11h42" opacity=".8" stroke="#f68a62" stroke-width="3"/>
      <path d="M-16 86q96-5 163-1 19 1 20 16l1 69q-50 5-184 2z" fill="#537490" stroke="#b1c9da" stroke-width="2.6"/>
      <path d="M-7 143q119-2 174 1" stroke="#c5d5df" stroke-width="3.5" fill="none"/>
      ${[0, 1, 2, 3].map((j) => '<rect x="' + j * 39 + '" y="97" rx="5" width="32" height="34" fill="#ffdb87" stroke="#ffe6a5" stroke-width="2"/>').join('')}
      <path d="M10 116l9-11m-5 15 11-14m55 8 8-10m40 13 9-12" stroke="#fff1c8" stroke-width="2.5" fill="none"/>
      <circle cx="115" cy="175" r="14" fill="#263349" stroke="#bbccda" stroke-width="2.4"/><circle cx="115" cy="175" r="6" fill="#698ca7"/>
      <rect x="146" y="154" width="17" height="7" rx="3" fill="#fc8d63"/>
      </g>
      <text x="472" y="225" font-family="var(--hand)" font-size="21" letter-spacing="2" fill="#ffe8ab">23:59</text>
    </svg>`;
  }
  window.handbookChapters[3] = () => {
    const turns = [
      [0, 0, 2.85, msg('layoutAsk'), msg('layoutWorking'), msg('layoutDone'), msg('layoutReply')],
      [4.0, 4.86, 7.25, msg('flowAsk'), msg('flowWorking'), msg('flowDone'), msg('flowReply')],
      [8.68, 9.67, 13.23, msg('sketchAsk'), msg('sketchWorking'), msg('sketchDone'), msg('sketchReply')],
    ];
    return {
      title: msg('meetingTitle'),
      duration: 16,
      turns,
      mount(root) {
        const cols = [
          [msg('visuals'), msg('keepLight'), msg('busLeaves'), '#c5e6cd'],
          [msg('copy'), msg('keepTitle'), msg('timeRight'), '#f8d1bc'],
        ];
        const labels = [msg('flowRevise'), msg('flowCheck'), msg('flowApprove'), msg('flowSend')];
        root.innerHTML =
          '<div class="npa">' +
          top('14:30') +
          '<div class="npa-page"><div class="npa-title">' +
          msg('editSheet') +
          '</div>' +
          bloom +
          '<div class="npa-cols">' +
          cols
            .map(
              ([head, a, b, c]) =>
                '<div style="--c:' +
                c +
                '"><div class="npa-kicker">' +
                head +
                '</div><div class="npa-line">' +
                a +
                '</div><div class="npa-line">' +
                b +
                '</div></div>',
            )
            .join('') +
          '</div>' +
          '<div class="npa-flow"><div class="npa-kicker" style="--c:#c3e4f3">' +
          msg('handoff') +
          '</div><div class="npa-row">' +
          labels
            .map(
              (text, i) =>
                '<div class="npa-box" style="--c:' +
                ['#d4e9f7', '#deedd6', '#f9ddc6', '#ffedb4'][i] +
                ';--r:' +
                [0.5, -0.9, 0.8, -2.2][i] +
                'deg">' +
                text +
                '</div>',
            )
            .join(arrow) +
          '</div></div>' +
          '<div class="npa-thumb">' +
          night(false) +
          '<div class="npa-cap"><div>' +
          msg('thumbnail') +
          '</div>' +
          msg('waiting') +
          '</div></div></div></div>';
        const q = (s) => root.querySelector(s),
          many = (s) => [...root.querySelectorAll(s)];
        const page = q('.npa-page'),
          title = q('.npa-title'),
          colsEl = q('.npa-cols'),
          rows = many('.npa-cols .npa-kicker,.npa-line'),
          flow = q('.npa-flow'),
          boxes = many('.npa-row>*'),
          painting = q('.npa-thumb svg'),
          caption = q('.npa-cap'),
          man = q('.npa-duo');
        return (t, reduced) => {
          const r = getRamp(t, reduced);
          appear(page, r(0, 0.35), -25, 13);
          title.style.clipPath = 'inset(0 ' + (1 - r(0.12, 0.5)) * 100 + '% 0 0)';
          appear(colsEl, r(0.55, 0.22));
          rows.forEach(
            (el, i) => (el.style.clipPath = 'inset(0 ' + (1 - r(0.53 + i * 0.27, 0.54)) * 100 + '% 0 0)'),
          );
          appear(flow, r(4.95, 0.3), 0, 5);
          boxes.forEach((el, i) => appear(el, r(5.21 + i * 0.252, 0.31), -13, 0));
          painting.style.clipPath = 'inset(0 ' + (1 - r(9.84, 1.96)) * 100 + '% 0 0)';
          appear(man, r(11.49, 0.48));
          appear(caption, r(12.0, 0.6), -10);
        };
      },
    };
  };
  window.handbookChapters[5] = (en) => {
    const turns = [
      [0, 0, 2.62, msg('searchAsk'), msg('searchWorking'), msg('searchDone'), msg('searchReply')],
      [4.25, 5.0, 7.52, msg('sourceAsk'), msg('sourceWorking'), msg('sourceDone'), msg('sourceReply')],
      [9.1, 10.25, 15.25, msg('posterAsk'), msg('posterWorking'), msg('posterDone'), msg('posterReply')],
    ];
    return {
      title: msg('ideasTitle'),
      duration: 18,
      turns,
      mount(root) {
        const stamp = msg('sourceDate'),
          q1 = msg('quoteQuestion'),
          q2 = msg('quoteAnswer');
        root.innerHTML =
          '<div class="npa">' +
          '<div class="npa-bg"><img class="npa-library" src="media/' +
          (en ? 'en/' : '') +
          'ai-kb.webp" alt="' +
          msg('libraryAlt') +
          '"><div class="npa-highlight" style="top:42%;left:34%;width:32%;height:3%"></div><div class="npa-highlight" style="top:66%;left:28.5%;width:29%;height:4%"></div></div>' +
          '<div class="npa-source"><div class="npa-original"><small>' +
          stamp +
          '<span>★</span></small><strong>' +
          msg('sourceTitle') +
          '</strong><div class="npa-quote">' +
          q1 +
          '</div><div class="npa-quote">' +
          q2 +
          '</div></div></div>' +
          '<div class="npa-sheet npa-poster">' +
          top('17:20') +
          '<div class="npa-page"><div class="npa-title">' +
          msg('posterTitle') +
          '</div><small>' +
          msg('finalPoster') +
          '</small>' +
          bloom +
          '<div class="npa-picture">' +
          night(true) +
          '</div><div class="npa-qa"><span>' +
          q1 +
          '</span><span class="npa-q">' +
          q2 +
          '</span></div><div class="npa-credit">' +
          msg('credit') +
          '</div></div></div></div>';
        const q = (s) => root.querySelector(s),
          many = (s) => [...root.querySelectorAll(s)];
        const bg = q('.npa-bg'),
          marks = many('.npa-highlight'),
          source = q('.npa-source'),
          paper = q('.npa-original'),
          quotes = many('.npa-quote'),
          sheet = q('.npa-sheet'),
          art = q('.npa-picture'),
          bus = q('.npa-bus'),
          friend = q('.npa-friend'),
          lines = many('.npa-qa span,.npa-credit');
        return (t, reduced) => {
          const r = getRamp(t, reduced);
          const end = r(10.47, 0.48);
          appear(bg, 1 - end);
          marks.forEach((el, i) => (el.style.transform = 'scaleX(' + r(0.53 + 1.12 * i, 0.68) + ')'));
          appear(source, r(5.15, 0.42) * (1 - end));
          appear(paper, r(5.2, 0.51), -15, 41);
          quotes.forEach((el, i) => appear(el, r(5.8 + i * 0.95, 0.44), -7));
          appear(sheet, end, 0, 30);
          art.style.clipPath = 'inset(0 ' + (1 - r(10.91, 1.1)) * 100 + '% 0 0)';
          bus.setAttribute('transform', 'translate(' + (1 - r(11.32, 1.98)) * 297 + ',0)');
          appear(friend, r(12.06, 0.76), 19);
          lines.forEach((el, i) => appear(el, r(13.26 + i * 0.67, 0.5), 0, 5));
        };
      },
    };
  };
})();
