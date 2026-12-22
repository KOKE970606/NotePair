// 预览、主进程和熊 CLI 共用相同的布局。所有元素都是涂鸦板的普通组件。
(() => {
  const templates = typeof module === 'object' && module.exports ? require('./doodle-templates.js') : window.DoodleTemplates;
  const words = typeof module === 'object' && module.exports ? require('./doodle-words.js') : globalThis.DoodleWords;
  const defs = [
    { kind: 'week', n: 3 },
    { kind: 'quadrant', layouts: [1, 2, 3, 4], n: 4 },
    { kind: 'map', layouts: [1, 2, 3, 4], n: 4 },
    { kind: 'schedule', n: 4 },
    { kind: 'list', layouts: [1, 2, 3, 4], n: 3 },
    { kind: 'ledger', layouts: [1, 2, 3, 4], n: 2 },
    { kind: 'journal', n: 3 },
    { kind: 'cards', n: 4 },
    { kind: 'flow', layouts: [1, 2, 3, 4], n: 3 },
  ];
  const W = 672,
    H = 716;
  const { text: textColors, ink: inks, fill: fills } = templates.palette;
  const [brown, red, blue, green, violet] = textColors;
  const [, orange, mist, sage, lavender, gold] = inks;
  const enDate = new Intl.DateTimeFormat('en', { timeZone: 'UTC', month: 'short', day: 'numeric' });

  function resolveLocale(locale) {
    if (locale === undefined) return 'zh-CN';
    if (!words.locales.includes(locale)) throw Error('暂不支持该模板语言');
    return locale;
  }

  function catalogFor(locale = 'zh-CN') {
    const loc = resolveLocale(locale);
    const say = (key, params) => words.text(loc, 'doodleTpl.' + key, params);
    return defs.map((d) => ({
      ...d,
      ...(d.layouts ? { layouts: [...d.layouts] } : {}),
      label: say(d.kind + 'Label'),
      title: say(d.kind + 'Title'),
    }));
  }

  const catalog = catalogFor('zh-CN');

  function parseDayUtc(day) {
    const match = typeof day === 'string' && /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
    if (!match) throw Error('请提供有效的手账日期');
    const [, y, m, d] = match.map(Number);
    const utc = new Date(Date.UTC(y, m - 1, d));
    if (
      !Number.isFinite(utc.getTime()) ||
      utc.getUTCFullYear() !== y ||
      utc.getUTCMonth() !== m - 1 ||
      utc.getUTCDate() !== d
    ) {
      throw Error('请提供有效的手账日期');
    }
    return utc;
  }

  function weekRange(day, loc) {
    const now = parseDayUtc(day);
    const mon = new Date(now.getTime());
    mon.setUTCDate(now.getUTCDate() - ((now.getUTCDay() + 6) % 7));
    const sun = new Date(mon.getTime());
    sun.setUTCDate(mon.getUTCDate() + 6);
    if (loc === 'en') return enDate.format(mon) + ' – ' + enDate.format(sun);
    const md = (d) => d.getUTCMonth() + 1 + '月' + d.getUTCDate() + '日';
    return md(mon) + ' — ' + md(sun);
  }

  function compose(t, loc) {
    const say = (key, params) => words.text(loc, 'doodleTpl.' + key, params);
    const shapes = [],
      edges = [],
      strokes = [];
    let sequence = 176;
    function ink(id, text, x, y, w, fs, color = brown) {
      shapes.push({
        id,
        kind: 'text',
        x,
        y,
        w,
        h: Math.round(fs * 1.38) * text.split('\n').length,
        text,
        fill: '',
        stroke: color,
        textColor: color,
        fontSize: fs,
        seed: sequence++,
      });
    }
    function sticker(art, x, y, w) {
      // 只标记新版日常卡自带的白熊。旧端仍能按原有的贴纸图案读取。
      const prefix = art === 'bear-pencil' || art === 'bear-sitting' ? 'you-' + art + '-' : '';
      shapes.push({ id: prefix + 's' + sequence, kind: 'sticker', art, x, y, w, h: w, weight: 0, rim: '#ffffff', seed: sequence++ });
    }
    function line(color, points, preset = 'pen-fine') {
      strokes.push({ id: 'p' + sequence++, preset, color, points: points.map((p) => [...p, 0.5]) });
    }
    function spark(x, y, s = 1, color = gold) {
      line(
        color,
        [
          [0, -14],
          [2, -4],
          [5, -1],
          [11, 0],
          [3, 3],
          [0, 14],
          [-2, 5],
          [-10, 1],
          [-3, -2],
          [0, -14],
        ].map(([a, b]) => [x + s * a, y + s * b]),
      );
    }
    function heart(x, y, color) {
      line(
        color,
        [
          [0, 0],
          [-10, -9],
          [-12, -16],
          [-9, -20],
          [-4, -20],
          [0, -14],
          [4, -20],
          [10, -21],
          [14, -16],
          [11, -9],
          [0, 1],
        ].map(([a, b]) => [x + a, y + b]),
      );
    }
    function rays(x, y) {
      line(gold, [
        [x - 5, y - 16],
        [x - 10, y - 30],
      ]);
      line(orange, [
        [x + 5, y - 14],
        [x + 12, y - 32],
      ]);
      line(gold, [
        [x + 13, y - 5],
        [x + 26, y - 13],
      ]);
    }

    const [, paper, yellow, mint, sky, lilac, rose] = fills;
    function box(id, text, x, y, w, h, fill, fs = 19, kind = 'rect', color = brown, stroke = templates.frameInk(kind, fill)) {
      shapes.push({
        id,
        kind,
        text,
        x,
        y,
        w,
        h,
        fill,
        fontSize: fs,
        textColor: color,
        stroke,
        seed: sequence++,
      });
    }
    function ring(id, text, x, y, w, h, fill, fs = 20, color = brown) {
      box(id, text, x, y, w, h, fill, fs, 'ellipse', color);
    }
    function group(id, x, y, w, h, stroke) {
      box('border' + id, '', x, y, w, h, '', 18, 'dashed', brown, stroke);
    }
    const lines = { [blue]: mist, [red]: orange, [green]: sage, [violet]: lavender };
    function edge(fromId, toId, bx, by, color) {
      color = lines[color] || color;
      edges.push({ id: 'e' + sequence++, fromId, toId, bendX: bx, bendY: by, color, seed: sequence++ });
    }
    function emphasis(...args) {
      ink(...args);
      shapes.at(-1).highlight = true;
    }
    function title(x, y, fs, w) {
      ink('main', t.title, x, y, w, fs);
      shapes.at(-1).accent = 'heading';
    }
    function arrow(dir, x, y, s = 60) {
      sticker('arrow-' + dir, x, y, s);
    }
    const n = t.n;

    if (t.kind === 'week') {
      sticker('bear-pencil', 39, 47, 101);
      rays(128, 64);
      title(150, 54, 44, 262);
      ink('range', weekRange(t.day, loc), 406, 72, 235, 20, blue);
      ink('intro', say('weekIntro'), 153, 120, 460, 21);
      if (n === 1) group(1, 32, 176, 606, 380);
      if (n === 2 || n === 3) group(1, 32, 176, 606, 179);
      if (n === 4) {
        group(1, 32, 176, 292, 179);
        group(2, 346, 176, 292, 179);
      }
      if (n === 2) group(2, 32, 378, 606, 178);
      if (n >= 3) {
        group(3, 32, 378, 174, 178);
        group(4, 226, 378, 412, 178);
      }
      const days = [
        [48, 183, 119, say('weekDay0'), say('weekJob0a'), say('weekJob0b'), sky],
        [190, 183, 119, say('weekDay1'), say('weekJob1a'), say('weekJob1b'), mint],
        [361, 183, 119, say('weekDay2'), say('weekJob2a'), say('weekJob2b'), rose],
        [503, 183, 119, say('weekDay3'), say('weekJob3a'), say('weekJob3b'), lilac],
        [49, 385, 140, say('weekDay4'), say('weekJob4a'), say('weekJob4b'), mint],
        [249, 385, 163, say('weekDay5'), say('weekJob5a'), say('weekJob5b'), yellow],
        [461, 385, 155, say('weekDay6'), say('weekJob6a'), say('weekJob6b'), sky],
      ];
      days.forEach(([x, y, w, d, a, b, fill], i) => {
        const fs = i === 5 ? 21 : 19;
        ink('day' + i, d, x + w / 2 - 26, y + 4, 61, 21, i === 5 ? red : brown);
        box('job' + i + 'a', a, x, y + 45, w, 41, i === 5 ? paper : fill, 19);
        box('job' + i + 'b', b, x, y + 101, w, 42, i === 5 ? yellow : paper, fs);
      });
      if (n < 4) {
        sticker('tulip', 311, 241, 47);
      } else sticker('daisy', 309, 153, 53);
      sticker('sun-1', 379, 364, 51);
      arrow('up-right', 198, 529, 67);
      ink('memo', say('weekMemo'), 38, 582, 189, 22, red);
      emphasis('budget', say('weekBudget'), 297, 596, 92, 23, brown);
      box('goal', say('weekGoal'), 425, 585, 197, 54, mint, 20);
    }
    if (t.kind === 'quadrant') {
      sticker('bear-sitting', 511, 42, 108);
      sticker('daisy', 583, 104, 55);
      rays(602, 63);
      title(44, 51, 42, 430);
      ink('intro', say('quadrantIntro'), 47, 119, 411, 23);
      const tasks = Array.from({ length: 8 }, (_, i) => say('quadrantTask' + i));
      const sets = [
        [[0, 1, 2, 3, 4, 5, 6, 7]],
        [
          [0, 1, 2, 3],
          [4, 5, 6, 7],
        ],
        [
          [0, 1],
          [2, 3],
          [4, 5, 6, 7],
        ],
        [
          [0, 1],
          [2, 3],
          [4, 5],
          [6, 7],
        ],
      ][n - 1];
      const names = Array.from({ length: n }, (_, j) => say('quadrantG' + n + '_' + j));
      const fill = [rose, mint, sky, lilac],
        tone = [red, green, blue, brown];
      sets.forEach((ids, j) => {
        const one = n === 1,
          wide = one || (n === 3 && j === 2),
          tall = n < 3;
        const x = j % 2 ? 349 : 36,
          y = j < 2 ? 183 : 392,
          w = wide ? 602 : 287,
          h = tall ? 394 : 184;
        group(j, x, y, w, h);
        ring('group' + j, names[j], x + 24, y + 11, wide ? 260 : 224, 48, fill[j], 21, tone[j]);
        ids.forEach((i, k) => {
          const col = wide ? k % 2 : 0,
            row = wide ? Math.floor(k / 2) : k;
          const xx = x + 24 + col * 298,
            yy = y + (tall ? 81 + row * 73 : 70 + row * 51);
          box(
            'task' + i,
            tasks[i],
            xx + (k % 2 && !wide ? 13 : 0),
            yy,
            wide ? 239 : 221,
            tall ? 48 : 39,
            i === 0 ? yellow : paper,
            20,
          );
        });
      });
      if (n === 4) {
        sticker('bird-2', 593, 345, 61);
        arrow('left', 271, 244, 54);
      } else {
        sticker('bird-2', 576, 147, 65);
      }
      emphasis('hint', say('quadrantHint'), 93, 607, 62, 23, brown);
      ink('memo', say('quadrantMemo'), 180, 607, 416, 21, blue);
      arrow('up-right', 575, 557, 67);
    }
    if (t.kind === 'map') {
      title(48, 53, 43, 373);
      ink('intro', say('mapIntro'), 48, 119, 420, 21);
      sticker('tulip', 495, 38, 112);
      sticker('daisy', 556, 91, 69);
      spark(490, 89, 0.88);
      const names = Array.from({ length: n }, (_, j) => say('mapG' + n + '_' + j));
      const leaves = Array.from({ length: 8 }, (_, i) => say('mapLeaf' + i));
      const colors = [sky, rose, mint, lilac],
        tones = [blue, red, green, violet];
      function category(j, cx, cy, w, bx, by) {
        ring('cat' + j, names[j], cx - w / 2, cy - 26, w, 52, colors[j], 22, tones[j]);
        edge('hub', 'cat' + j, bx, by, tones[j]);
      }
      function leaf(i, j, cx, cy, bx = 0, by = 0) {
        box('leaf' + i, leaves[i], cx - 61, cy - 21, 122, 42, i === 1 ? yellow : paper, 19);
        edge('cat' + j, 'leaf' + i, bx, by, tones[j]);
      }
      ring('hub', say('mapHub'), 234, n === 1 ? 194 : 349, 204, 89, yellow, 29);
      if (n === 1) {
        category(0, 336, 365, 184, 0, 0);
        for (let k = 0; k < 4; k++) {
          const y = 241 + 85 * k;
          leaf(k, 0, 100, y, -28, 0);
          leaf(k + 4, 0, 569, y, 28, 0);
        }
        sticker('bear-sitting', 286, 442, 105);
        arrow('up', 306, 393, 52);
      } else {
        for (let j = 0; j < n; j++) {
          const pair = n === 4 || (n === 3 && j !== 2);
          if (pair) {
            const l = j % 2 === 0,
              top = j < 2,
              cx = l ? 170 : 501,
              cy = top ? 283 : 496;
            category(j, cx, cy, 137, l ? -48 : 48, top ? 28 : -28);
            leaf(j * 2, j, cx - 74, top ? 196 : 582, -8, 0);
            leaf(j * 2 + 1, j, cx + 74, top ? 196 : 582, 8, 0);
          } else {
            const top = j === 0,
              cy = top ? 285 : 498;
            category(j, 336, cy, 165, 0, 0);
            for (let k = 0; k < 4; k++) leaf((top ? 0 : 4) + k, j, 95 + k * 160, top ? 196 : 582, 0, top ? -14 : 14);
          }
        }
        if (n > 2) {
          arrow('up-left', 259, 214, 55);
          sticker('bear-pencil', 293, 245, 83);
        } else {
          sticker('bear-pencil', 494, 333, 91);
          arrow('left', 437, 363, 60);
        }
        if (n === 4) {
          ink('aside', say('mapAside'), 114, 366, 112, 20, red);
          arrow('up', 148, 307, 54);
        } else {
          arrow('up-right', 155, 333, 64);
        }
      }
      ink('memo', say('mapMemo'), 99, 618, 449, 21, green);
    }

    // 先把四组内容按顺序并排或合并，改分区时每一件小事仍用原来的编号。
    const spans = [[4], [2, 2], [2, 1, 1], [1, 1, 1, 1]][n - 1];
    function sections(put) {
      let start = 0;
      spans.forEach((count, i) => {
        put(start, count, i);
        start += count;
      });
    }
    if (t.kind === 'schedule') {
      sticker('sun-1', 36, 49, 101);
      rays(132, 80);
      title(157, 51, 43, 387);
      ink('intro', say('scheduleIntro'), 159, 119, 457, 21);
      sections((start, count, i) => group(i, 34, 178 + start * 103, 604, count * 103 - 18));
      const rows = [
        [say('scheduleStage0'), say('scheduleTodo0a'), say('scheduleTodo0b'), yellow, red],
        [say('scheduleStage1'), say('scheduleTodo1a'), say('scheduleTodo1b'), sky, blue],
        [say('scheduleStage2'), say('scheduleTodo2a'), say('scheduleTodo2b'), mint, green],
        [say('scheduleStage3'), say('scheduleTodo3a'), say('scheduleTodo3b'), lilac, brown],
      ];
      rows.forEach(([stage, a, b, tint, tone], i) => {
        const y = 194 + i * 103;
        ring('stage' + i, stage, 54, y, 128, 53, tint, 21, tone);
        box('todo' + i + 'a', a, 220, y + 3, 160, 47, i === 1 ? yellow : paper, 20);
        box('todo' + i + 'b', b, 426, y + 2, 187, 49, paper, 20);
      });
      arrow('down-right', 169, 269, 57);
      sticker('bear-sitting', 48, 561, 86);
      ink('memo', say('scheduleMemo'), 162, 598, 362, 22, blue);
      arrow('up-right', 525, 551, 75);
    }
    if (t.kind === 'list') {
      title(43, 52, 42, 426);
      ink('intro', say('listIntro'), 47, 120, 440, 21);
      sticker('bear-sitting', 509, 46, 111);
      sticker('daisy', 479, 92, 67);
      spark(620, 71, 0.75);
      const packing = Array.from({ length: 4 }, (_, i) =>
        Array.from({ length: 3 }, (_, j) => say('listPack' + i + '_' + j)),
      );
      const labels = Array.from({ length: n }, (_, i) => say('listG' + n + '_' + i));
      sections((start, count, i) => {
        const x = 30 + start * 157,
          width = count * 157 - 15,
          w = count === 1 ? 122 : 221;
        group(i, x, 187, width, 360);
        ring(
          'group' + i,
          labels[i],
          x + (width - w) / 2,
          207,
          w,
          51,
          [rose, sky, mint, lilac][start],
          21,
          [red, blue, green, brown][start],
        );
      });
      packing.forEach((column, i) =>
        column.forEach((name, j) => {
          box('pack' + i + j, name, 43 + i * 157, 292 + j * 84, 116, 49, i === 3 && j === 2 ? yellow : paper, 19);
        }),
      );
      sticker('sun-1', 36, 562, 82);
      emphasis('aside', say('listAside'), 144, 588, 91, 23);
      ink('memo', say('listMemo'), 244, 590, 302, 21, green);
      arrow('up-right', 502, 517, 78);
    }
    if (t.kind === 'ledger') {
      sticker('bear-pencil', 39, 47, 106);
      rays(135, 79);
      title(158, 52, 43, 348);
      ink('intro', say('ledgerIntro'), 160, 119, 445, 21);
      const records = [
        [say('ledgerEntry0'), 60],
        [say('ledgerEntry1'), 48],
        [say('ledgerEntry2'), 36],
        [say('ledgerEntry3'), 16],
        [say('ledgerEntry4'), 30],
        [say('ledgerEntry5'), 24],
        [say('ledgerEntry6'), 12],
        [say('ledgerEntry7'), 4],
      ];
      const labels = Array.from({ length: n === 1 ? 2 : n }, (_, i) => say('ledgerG' + n + '_' + i));
      sections((start, count, i) => {
        const x = start < 2 ? 34 : 349,
          y = 179 + (start % 2) * 204;
        group(i, x, y, count === 4 ? 604 : 289, count > 1 ? 386 : 182);
        if (count === 4) return;
        ring('group' + i, labels[i], x + 40, y + 12, 207, 46, start < 2 ? mint : rose, 21, start < 2 ? green : red);
      });
      if (n === 1) {
        ring('group0', labels[0], 74, 191, 207, 46, mint, 21, green);
        ring('group1', labels[1], 389, 191, 207, 46, rose, 21, red);
      }
      records.forEach(([name, amount], i) => {
        const split = i < 4 ? n === 4 : n >= 3;
        const y = 250 + (split ? Math.floor((i % 4) / 2) * 204 + (i % 2) * 54 : (i % 4) * 80);
        box(
          'entry' + i,
          name + '\t' + say('ledgerAmount', { amount }),
          i < 4 ? 58 : 373,
          y,
          241,
          split ? 41 : 51,
          paper,
          20,
        );
      });
      sticker('smile-2', 51, 576, 68);
      emphasis('balance', say('ledgerBalance'), 154, 594, 143, 24);
      arrow('right', 303, 573, 70);
      box('memo', say('ledgerMemo'), 382, 581, 238, 57, paper, 21);
    }
    if (t.kind === 'journal') {
      title(45, 50, 43, 410);
      ink('intro', say('journalIntro'), 48, 118, 449, 21);
      sticker('cloud', 501, 45, 120);
      for (let i = 0; i < 3; i++)
        line(mist, [
          [539 + i * 26, 143 - (i % 2) * 6],
          [531 + i * 26, 160 - (i % 2) * 6],
        ]);
      const moments = [
        [say('journalMoment0'), say('journalStory0'), 'bird-1', sky, blue],
        [say('journalMoment1'), say('journalStory1'), 'daisy', yellow, red],
        [say('journalMoment2'), say('journalStory2'), 'tulip', rose, brown],
        [say('journalMoment3'), say('journalStory3'), 'sun-1', mint, green],
      ];
      sections((start, count, i) =>
        group(i, 34 + (start % 2) * 315, start < 2 ? 181 : 388, count === 1 ? 289 : 604, count === 4 ? 389 : 182),
      );
      moments.forEach(([name, text, art, tint, tone], i) => {
        const x = 34 + (i % 2) * 315,
          y = i < 2 ? 181 : 388;
        ring('moment' + i, name, x + 19, y + 15, 174, 48, tint, 21, tone);
        if (i === 1 || i === 2) sticker(art, x + 205, y + 7, 59);
        box('story' + i, text, x + 17, y + 77, 255, 85, paper, 20);
      });
      arrow('down-left', 307, 356, 66);
      ink('memo', say('journalMemo'), 124, 597, 383, 23, blue);
      heart(469, 624, orange);
    }
    if (t.kind === 'cards') {
      title(44, 52, 43, 415);
      ink('intro', say('cardsIntro'), 47, 120, 446, 21);
      sticker('tulip', 486, 49, 108);
      spark(613, 67, 0.79);
      const ideas = [
        [say('cardsSense0'), say('cardsIdea0a'), say('cardsIdea0b'), mint, green],
        [say('cardsSense1'), say('cardsIdea1a'), say('cardsIdea1b'), sky, blue],
        [say('cardsSense2'), say('cardsIdea2a'), say('cardsIdea2b'), rose, red],
        [say('cardsSense3'), say('cardsIdea3a'), say('cardsIdea3b'), lilac, brown],
      ];
      sections((start, count, i) =>
        group(i, 34 + (start % 2) * 336, start < 2 ? 181 : 391, count === 1 ? 268 : 604, count === 4 ? 397 : 187),
      );
      ideas.forEach(([name, a, b, tint, tone], i) => {
        const x = 34 + (i % 2) * 336,
          y = i < 2 ? 181 : 391;
        ring('sense' + i, name, x + 57, y + 10, 153, 46, tint, 22, tone);
        box('idea' + i + 'a', a, x + 15, y + 70, 237, 43, i === 2 ? yellow : paper, 20);
        box('idea' + i + 'b', b, x + 23, y + 128, 228, 42, paper, 20);
      });
      sticker('bear-pencil', 290, 332, 91);
      arrow('down-left', 300, 423, 60);
      ink('memo', say('cardsMemo'), 112, 602, 456, 22, green);
      heart(489, 627, orange);
    }
    if (t.kind === 'flow') {
      title(44, 51, 42, 426);
      ink('intro', say('flowIntro'), 47, 119, 434, 21);
      sticker('sun-1', 471, 45, 95);
      sticker('cloud', 515, 52, 119);
      for (let i = 0; i < 3; i++)
        line(mist, [
          [555 + i * 23, 147],
          [547 + i * 23, 161],
        ]);
      ring('look', say('flowLook'), 26, 242, 114, 64, yellow, 20);
      box('rain', say('flowRain'), 178, 223, 135, 102, lilac, 20);
      shapes.at(-1).accent = 'decision';
      box('porch', say('flowPorch'), 383, 180, 102, 56, sky, 20);
      box('tree', say('flowTree'), 383, 312, 102, 56, mint, 20);
      box('eat', say('flowEat'), 540, 243, 110, 62, rose, 20);
      edge('look', 'rain', 0, 0, brown);
      for (const [to, label, dy, tone] of [
        ['porch', say('flowYes'), -31, blue],
        ['tree', say('flowNo'), 31, green],
      ]) {
        edge('rain', to, 0, dy, tone);
        const id = 'to' + to;
        Object.assign(edges.at(-1), { id, label, labelSize: 18, labelColor: tone });
        edge(to, 'eat', 0, dy * 0.7, tone);
      }
      const notes = Array.from({ length: 4 }, (_, i) => say('flowNote' + i));
      const labels = Array.from({ length: n }, (_, i) => say('flowG' + n + '_' + i));
      sections((start, count, i) => {
        const x = 30 + start * 157,
          width = count * 157 - 15,
          w = count === 1 ? 118 : 216;
        group(i, x, 404, width, 144);
        ring('group' + i, labels[i], x + (width - w) / 2, 416, w, 47, [yellow, sky, mint, rose][start], 20);
      });
      notes.forEach((text, i) => box('note' + i, text, 42 + 157 * i, 482, 118, 47, paper, 20));
      sticker('bear-sitting', 48, 561, 86);
      ink('memo', say('flowMemo'), 151, 592, 330, 23, red);
      arrow('up-right', 514, 523, 73);
    }
    return { kind: 'sketch', v: 1, title: t.title, shapes, edges, strokes };
  }

  function makeCard({ kind, n, day, edits = {}, locale }) {
    const loc = resolveLocale(locale);
    const entry = catalogFor(loc).find((c) => c.kind === kind);
    if (!entry) throw Error('没有找到这个涂鸦板模板');
    if (n === undefined) n = entry.n;
    if (!Number.isInteger(n) || n < 1 || n > 4) throw Error('分区数量为 1 到 4');
    if (!edits || typeof edits !== 'object' || Array.isArray(edits)) throw Error('模板改字需要按组件编号提供文字');
    const sheet = compose({ ...entry, n, day }, loc);
    const fields = new Map();
    // 只保留内置样例原文，用来区分手账记录与模板演示。普通收藏沿用用户自己的内容。
    for (const s of sheet.shapes)
      if (s.text) {
        s.sampleText = s.text;
        fields.set(s.id, s);
      }
    for (const e of sheet.edges)
      if (e.label) {
        e.sampleLabel = e.label;
        fields.set(e.id, e);
      }
    for (const [id, text] of Object.entries(edits)) {
      const el = fields.get(id);
      if (!el) throw Error('模板里没有可改的文字组件 ' + id);
      if (typeof text !== 'string' || text.length > 500 || /[\u0000-\u0008\u000b-\u001f]/.test(text) ||
          (text.includes('\t') && !templates.columns(el, text)))
        throw Error('请用简短的文字改写模板');
      if (el.sampleLabel) el.label = text;
      else el.text = text;
    }
    const heading = fields.get('main')?.text.trim();
    // 空标题仍沿用既有内部哨兵 '涂鸦板'，保持存储层和整理逻辑兼容。
    sheet.title = heading ? heading.slice(0, 24) : '涂鸦板';
    const content = templates.favorite(sheet, W, H);
    if (!content) throw Error('模板内容不符合涂鸦板格式');
    // 每份贴纸独立编号，移出不同模板时不会冲突。手绘种子保持一致。
    return { body: templates.create(content, W), width: W, height: H };
  }
  const api = { catalog, catalogFor, makeCard };
  if (typeof window !== 'undefined') window.DoodleCards = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})();
