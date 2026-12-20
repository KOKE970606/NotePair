// 预览、主进程和熊 CLI 共用相同的布局。所有元素都是涂鸦板的普通组件。
(() => {
  const templates = typeof module === 'object' && module.exports ? require('./doodle-templates.js') : window.DoodleTemplates;
  const catalog = [
    { kind: 'week', label: '周计划', title: '我的摆摊周', n: 3 },
    { kind: 'quadrant', layouts: [1, 2, 3, 4], label: '四象限', title: '摆摊前，先做什么？', n: 4 },
    { kind: 'map', layouts: [1, 2, 3, 4], label: '思维导图', title: '小摊卖什么？', n: 4 },
    { kind: 'schedule', label: '日程表', title: '出摊这一天', n: 4 },
    { kind: 'list', layouts: [1, 2, 3, 4], label: '分类清单', title: '野餐篮里装什么？', n: 3 },
    { kind: 'ledger', layouts: [1, 2, 3, 4], label: '随手记账', title: '摆摊小账本', n: 2 },
    { kind: 'journal', label: '日记回顾', title: '雨里的小花摊', n: 3 },
    { kind: 'cards', label: '灵感卡片', title: '把春天装进信封', n: 4 },
    { kind: 'flow', layouts: [1, 2, 3, 4], label: '流程图', title: '下雨还去野餐吗？', n: 3 },
  ];
  const W = 672,
    H = 716;
  const { text: textColors, ink: inks, fill: fills } = templates.palette;
  const [brown, red, blue, green, violet] = textColors;
  const [, orange, mist, sage, lavender, gold] = inks;
  function compose(t) {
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
      shapes.push({ id: 's' + sequence, kind: 'sticker', art, x, y, w, h: w, weight: 0, rim: '#ffffff', seed: sequence++ });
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
      const now = new Date(t.day + 'T12:00:00'),
        mon = new Date(now),
        sun = new Date(now);
      mon.setDate(now.getDate() - ((now.getDay() + 6) % 7));
      sun.setDate(mon.getDate() + 6);
      if (!Number.isFinite(now.getTime())) throw Error('请提供有效的手账日期');
      const md = (d) => d.getMonth() + 1 + '月' + d.getDate() + '日';
      sticker('bear-pencil', 39, 47, 101);
      rays(128, 64);
      title(150, 54, 44, 262);
      ink('range', md(mon) + ' — ' + md(sun), 406, 72, 235, 20, blue);
      ink('intro', '周六去森林市集，把自己画的花卖出去。', 153, 120, 460, 21);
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
        [48, 183, 119, '周一', '确认摊位', '付定金', sky],
        [190, 183, 119, '周二', '画郁金香', '画小雏菊', mint],
        [361, 183, 119, '周三', '印明信片', '裁价签', rose],
        [503, 183, 119, '周四', '取印刷品', '试摆小桌', lilac],
        [49, 385, 140, '周五', '借折叠桌', '装箱清点', mint],
        [249, 385, 163, '周六', '东门碰头', '森林市集开摊', yellow],
        [461, 385, 155, '周日', '算算收支', '记下客人反馈', sky],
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
      ink('memo', '别忘了收款码！', 38, 582, 189, 22, red);
      emphasis('budget', '小目标', 297, 596, 92, 23, brown);
      box('goal', '卖出 20 张明信片', 425, 585, 197, 54, mint, 20);
    }
    if (t.kind === 'quadrant') {
      sticker('bear-sitting', 511, 42, 108);
      sticker('daisy', 583, 104, 55);
      rays(602, 63);
      title(44, 51, 42, 430);
      ink('intro', '先保住摊位，剩下的慢慢来。', 47, 119, 411, 23);
      const tasks = [
        '交摊位定金',
        '发印刷文件',
        '试摆摊位',
        '核算单张成本',
        '请小满借推车',
        '托阿禾取货',
        '换头像',
        '挑桌布花色',
      ];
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
      const names = [
        ['开摊准备'],
        ['亲自做', '委托或暂缓'],
        ['马上做', '排进计划', '找人帮忙或先放放'],
        ['重要又紧急', '重要不紧急', '紧急不重要', '不紧急也不重要'],
      ][n - 1];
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
      emphasis('hint', '提醒', 93, 607, 62, 23, brown);
      ink('memo', '桌布用家里的，省下的钱多印一套。', 180, 607, 416, 21, blue);
      arrow('up-right', 575, 557, 67);
    }
    if (t.kind === 'map') {
      title(48, 53, 43, 373);
      ink('intro', '围着一朵花，想出一整个小摊。', 48, 119, 420, 21);
      sticker('tulip', 495, 38, 112);
      sticker('daisy', 556, 91, 69);
      spark(490, 89, 0.88);
      const names = [
        ['花主题小物'],
        ['随身小物', '家里的花'],
        ['纸品', '小配件', '带回家的花'],
        ['纸品', '小配件', '家居', '花束'],
      ][n - 1];
      const leaves = ['花语书签', '明信片', '刺绣胸针', '花瓣发夹', '压花杯垫', '小花瓶', '干花束', '迷你花篮'];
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
      ring('hub', '森林杂货铺', 234, n === 1 ? 194 : 349, 204, 89, yellow, 29);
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
          ink('aside', '纸品优先', 114, 366, 112, 20, red);
          arrow('up', 148, 307, 54);
        } else {
          arrow('up-right', 155, 333, 64);
        }
      }
      ink('memo', '先做小批量，看看大家最喜欢哪一款。', 99, 618, 449, 21, green);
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
      ink('intro', '约好和小满一起，把花摊搬进树林里。', 159, 119, 457, 21);
      sections((start, count, i) => group(i, 34, 178 + start * 103, 604, count * 103 - 18));
      const rows = [
        ['起床后', '烤两片吐司', '装一壶热茶', yellow, red],
        ['出门前', '带上收款码', '给小满发定位', sky, blue],
        ['开摊时', '挂起小花旗', '摆好明信片', mint, green],
        ['回家后', '清点存货', '把合照传给小满', lilac, brown],
      ];
      rows.forEach(([stage, a, b, tint, tone], i) => {
        const y = 194 + i * 103;
        ring('stage' + i, stage, 54, y, 128, 53, tint, 21, tone);
        box('todo' + i + 'a', a, 220, y + 3, 160, 47, i === 1 ? yellow : paper, 20);
        box('todo' + i + 'b', b, 426, y + 2, 187, 49, paper, 20);
      });
      arrow('down-right', 169, 269, 57);
      sticker('bear-sitting', 48, 561, 86);
      ink('memo', '还有咱俩笑得眯起眼的那张！', 162, 598, 362, 22, blue);
      arrow('up-right', 525, 551, 75);
    }
    if (t.kind === 'list') {
      title(43, 52, 42, 426);
      ink('intro', '带上两人份的午饭，去湖边找小满。', 47, 120, 440, 21);
      sticker('bear-sitting', 509, 46, 111);
      sticker('daisy', 479, 92, 67);
      spark(620, 71, 0.75);
      const packing = [
        ['紫菜饭团', '草莓一盒', '小番茄'],
        ['柠檬茶', '两只杯子', '小冰袋'],
        ['格子餐布', '软坐垫', '垃圾袋'],
        ['一副牌', '拍立得', '燕子风筝'],
      ];
      const labels = [
        ['野餐清单'],
        ['吃的喝的', '坐下玩一会儿'],
        ['吃的喝的', '小装备', '一起玩'],
        ['吃一点', '喝一点', '小装备', '一起玩'],
      ][n - 1];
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
      emphasis('aside', '风筝线', 144, 588, 91, 23);
      ink('memo', '藏在篮子侧面的小口袋里。', 244, 590, 302, 21, green);
      arrow('up-right', 502, 517, 78);
    }
    if (t.kind === 'ledger') {
      sticker('bear-pencil', 39, 47, 106);
      rays(135, 79);
      title(158, 52, 43, 348);
      ink('intro', '第一次摆摊，小满收钱，我来记账。', 160, 119, 445, 21);
      const records = [
        ['雏菊卡', 60],
        ['郁金香卡', 48],
        ['压花书签', 36],
        ['刺绣胸针', 16],
        ['摊位费', 30],
        ['印刷费', 24],
        ['两份饭团', 12],
        ['公交车票', 4],
      ];
      const labels = [
        ['收进来', '花出去'],
        ['收进来', '花出去'],
        ['收进来', '出摊花费', '吃饭和坐车'],
        ['明信片收入', '小物件收入', '出摊花费', '吃饭和坐车'],
      ][n - 1];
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
          name + '\t' + amount + ' 元',
          i < 4 ? 58 : 373,
          y,
          241,
          split ? 41 : 51,
          paper,
          20,
        );
      });
      sticker('smile-2', 51, 576, 68);
      emphasis('balance', '剩下 90 元', 154, 594, 143, 24);
      arrow('right', 303, 573, 70);
      box('memo', '留着印下一批新花样', 382, 581, 238, 57, paper, 21);
    }
    if (t.kind === 'journal') {
      title(45, 50, 43, 410);
      ink('intro', '雨点敲在篷布上，噼里啪啦像在炒豆子。', 48, 118, 449, 21);
      sticker('cloud', 501, 45, 120);
      for (let i = 0; i < 3; i++)
        line(mist, [
          [539 + i * 26, 143 - (i % 2) * 6],
          [531 + i * 26, 160 - (i % 2) * 6],
        ]);
      const moments = [
        ['刚摆好摊', '风把价签吹跑了。\n我追到隔壁的花桶边。', 'bird-1', sky, blue],
        ['第一位客人', '小姑娘撑着一把黄伞，\n挑了画着雏菊的那张。', 'daisy', yellow, red],
        ['她说', '「寄给外婆，她家门口\n也开着这样的小花。」', 'tulip', rose, brown],
        ['收摊时', '鞋子里全是水，\n心里倒是暖烘烘的。', 'sun-1', mint, green],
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
      ink('memo', '回家也给外婆写一张明信片吧。', 124, 597, 383, 23, blue);
      heart(469, 624, orange);
    }
    if (t.kind === 'cards') {
      title(44, 52, 43, 415);
      ink('intro', '给远方的朋友寄一封能摸到春天的信。', 47, 120, 446, 21);
      sticker('tulip', 486, 49, 108);
      spark(613, 67, 0.79);
      const ideas = [
        ['能闻到', '一片晒干的薄荷叶', '橘子皮做的小印章', mint, green],
        ['能看见', '画一张花期地图', '在信封上剪个花窗', sky, blue],
        ['能摸到', '压一朵小雏菊', '绣一片毛茸茸的叶子', rose, red],
        ['能听见', '写下屋檐的雨声', '折一只纸响蝉', lilac, brown],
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
      ink('memo', '先试试这一朵，夹在书里刚好压平。', 112, 602, 456, 22, green);
      heart(489, 627, orange);
    }
    if (t.kind === 'flow') {
      title(44, 51, 42, 426);
      ink('intro', '和小满约好了，出门前先看看天。', 47, 119, 434, 21);
      sticker('sun-1', 471, 45, 95);
      sticker('cloud', 515, 52, 119);
      for (let i = 0; i < 3; i++)
        line(mist, [
          [555 + i * 23, 147],
          [547 + i * 23, 161],
        ]);
      ring('look', '看天气', 26, 242, 114, 64, yellow, 20);
      box('rain', '下雨吗？', 178, 223, 135, 102, lilac, 20);
      shapes.at(-1).accent = 'decision';
      box('porch', '去长廊', 383, 180, 102, 56, sky, 20);
      box('tree', '去树下', 383, 312, 102, 56, mint, 20);
      box('eat', '一起野餐', 540, 243, 110, 62, rose, 20);
      edge('look', 'rain', 0, 0, brown);
      for (const [to, label, dy, tone] of [
        ['porch', '是', -31, blue],
        ['tree', '否', 31, green],
      ]) {
        edge('rain', to, 0, dy, tone);
        const id = 'to' + to;
        Object.assign(edges.at(-1), { id, label, labelSize: 18, labelColor: tone });
        edge(to, 'eat', 0, dy * 0.7, tone);
      }
      const notes = ['南门碰头', '沿湖走', '一把折伞', '一盒草莓'];
      const labels = [
        ['出门前的小约定'],
        ['碰头和路线', '装进包里'],
        ['碰头和路线', '遮雨用', '饭后吃'],
        ['见面', '路线', '遮雨用', '饭后吃'],
      ][n - 1];
      sections((start, count, i) => {
        const x = 30 + start * 157,
          width = count * 157 - 15,
          w = count === 1 ? 118 : 216;
        group(i, x, 404, width, 144);
        ring('group' + i, labels[i], x + (width - w) / 2, 416, w, 47, [yellow, sky, mint, rose][start], 20);
      });
      notes.forEach((text, i) => box('note' + i, text, 42 + 157 * i, 482, 118, 47, paper, 20));
      sticker('bear-sitting', 48, 561, 86);
      ink('memo', '最大最红的那颗留给小满！', 151, 592, 330, 23, red);
      arrow('up-right', 514, 523, 73);
    }
    return { kind: 'sketch', v: 1, title: t.title, shapes, edges, strokes };
  }

  function makeCard({ kind, n, day, edits = {} }) {
    const entry = catalog.find((c) => c.kind === kind);
    if (!entry) throw Error('没有找到这个涂鸦板模板');
    if (n === undefined) n = entry.n;
    if (!Number.isInteger(n) || n < 1 || n > 4) throw Error('分区数量为 1 到 4');
    if (!edits || typeof edits !== 'object' || Array.isArray(edits)) throw Error('模板改字需要按组件编号提供文字');
    const sheet = compose({ ...entry, n, day });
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
    sheet.title = heading ? heading.slice(0, 24) : '涂鸦板';
    const content = templates.favorite(sheet, W, H);
    if (!content) throw Error('模板内容不符合涂鸦板格式');
    // 每份贴纸独立编号，移出不同模板时不会冲突。手绘种子保持一致。
    return { body: templates.create(content, W), width: W, height: H };
  }
  const api = { catalog, makeCard };
  if (typeof window !== 'undefined') window.DoodleCards = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})();
