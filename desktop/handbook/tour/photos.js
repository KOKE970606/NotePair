// 先预览分类，确认后再出现标签，最后通过标签找回有备注的相纸。
(() => {
  const msg = (key, params) => NotePair.t('photos.' + key, params);
  const colors = ['#b8d8ef', '#d8c9e9', '#acdac7', '#f1bd93'];
  const groups = [0, 1, 0, 1, 2, 2, 3, 3];
  // 前四张取自照片墙，后两张取自海边手账。只截原图区域，不带界面文字。
  const crops = [
    [94, 273, 254, 455],
    [432, 273, 253, 140],
    [1444, 274, 253, 451],
    [432, 629, 252, 138],
    [889, 261, 351, 271],
    [1358, 309, 351, 268],
  ];
  const palettes = [
    ['#ffd9a7', '#faac92', '#d07a76', '#804b73', '#584971'],
    ['#ffebb2', '#accaab', '#80bcb4', '#578694', '#394d6d'],
  ];
  // 相纸编号、左边距、上边距、画面高度、倾角。
  const layout = [
    [0, 19, 18, 120, -2],
    [4, 178, 20, 91, 1],
    [1, 336, 17, 86, -1],
    [6, 495, 22, 77, 1.5],
    [7, 19, 230, 84, 1],
    [3, 178, 205, 99, -2],
    [5, 336, 200, 104, 1.5],
    [2, 495, 191, 122, -1],
  ];

  function photo(i) {
    if (i >= crops.length) {
      const swatches = palettes[i - crops.length].map(
        (c, j) =>
          '<path d="M' +
          (15 + j * 25) +
          ' 16 l-3 43" stroke="' +
          c +
          '" stroke-width="22" stroke-linecap="round"/>',
      );
      return (
        '<svg viewBox="0 0 130 75"><rect width="130" height="75" fill="#fbf4e3"/>' + swatches.join('') + '</svg>'
      );
    }
    const [x, y, w, h] = crops[i];
    const source = i < 4 ? 'media/wall.webp' : 'tour/media/layout.webp';
    const width = i < 4 ? 1792 : 1800;
    return (
      '<div class="crop pic' +
      i +
      '" style="width:min(100cqw,' +
      (w / h) * 100 +
      'cqh);aspect-ratio:' +
      w +
      '/' +
      h +
      ';position:relative;overflow:hidden">' +
      '<img draggable="false" alt="" src="' +
      source +
      '" style="position:absolute;max-width:none;top:' +
      (-100 * y) / h +
      '%;left:' +
      (-100 * x) / w +
      '%;width:' +
      (100 * width) / w +
      '%;height:auto"></div>'
    );
  }

  function memo(color, title, first, second) {
    const node = document.createElement('div');
    node.className = 'memo';
    node.style.setProperty('--color', color);
    node.innerHTML = '<small>⋯</small><strong class="under"></strong>';
    node.querySelector('strong').textContent = title;
    node.append(first, document.createElement('br'), second);
    return node;
  }

  function build(root, labels) {
    const get = (id) => root.querySelector('#' + id);
    const cards = [
      msg('brief'),
      msg('wings'),
      msg('skirt'),
      msg('sailor'),
      msg('cape'),
      msg('sailboat'),
      msg('dusk'),
      msg('salt'),
    ];
    get('date').textContent = msg('date');
    get('weather').textContent = msg('weather');
    get('bear').textContent = msg('bear');
    get('wallname').textContent = msg('wall');
    get('notes').replaceChildren(
      memo('#ebe4f1', msg('today'), msg('poster'), msg('review')),
      memo('#ffedb5', msg('edits'), msg('rename'), msg('lamp')),
    );
    function print(i) {
      const node = document.createElement('article');
      node.innerHTML =
        '<b class="tape tape-' +
        i +
        '" style="--c:' +
        colors[(i + 2) % 4] +
        '"></b><div class="image">' +
        photo(i) +
        '</div>';
      return node;
    }
    const caption = (text) => {
      const label = document.createElement('p');
      label.textContent = text;
      return label;
    };
    const added = [msg('waiting'), msg('model')].map((text, i) => {
      const node = print(i);
      node.append(caption(text));
      return node;
    });
    get('added').replaceChildren(...added);
    const tabs = [msg('all'), ...labels].map((text, i) => {
      const node = document.createElement('span');
      node.style.setProperty('--c', i ? colors[i - 1] : '#f5d589');
      node.textContent = text;
      return node;
    });
    get('tabs').replaceChildren(...tabs);
    function card(i, x, y, h, deg, big = false) {
      const node = print(i);
      node.style.cssText = 'left:' + x + 'px;top:' + y + 'px;rotate:' + deg + 'deg';
      node.querySelector('.image').style.height = h + 'px';
      const stamp = caption('2026-12-' + (21 - Math.floor(i / 2)));
      stamp.className = 'stamp';
      const tag = document.createElement('span');
      tag.className = 'tag';
      tag.style.background = colors[groups[i]];
      tag.textContent = labels[groups[i]];
      node.append(stamp, caption(big && i === 0 ? msg('waiting') : cards[i]), tag);
      return node;
    }
    const board = get('board'),
      wall = get('wall'),
      spread = get('spread'),
      matches = get('matches'),
      pointer = get('pointer'),
      count = get('count');
    const photos = layout.map((v) => card(...v));
    spread.replaceChildren(...photos);
    matches.replaceChildren(card(0, 72, 17, 261, -1.8, true), card(2, 361, 24, 261, 1.7, true));
    const tags = photos.map((node) => node.querySelector('.tag'));
    const totals = [msg('count', { number: 8 }), msg('count', { number: 2 })];
    return (t, reduced) => {
      const ramp = (a, d) =>
        reduced ? Number(t >= a) : 0.5 - 0.5 * Math.cos(Math.PI * Math.max(0, Math.min(1, (t - a) / d)));
      const reveal = (node, f, y, x = 0, deg = 0) => {
        node.style.opacity = f;
        node.style.transform = 'translate(' + x * (1 - f) + 'px,' + y * (1 - f) + 'px) rotate(' + deg + 'deg)';
      };
      added.forEach((node, i) => reveal(node, ramp(1.28 + i * 0.77, 0.7), -38, -95, i ? 2 : -2));
      const opened = ramp(6.52, 0.6),
        selected = ramp(20.12, 0.54);
      reveal(wall, opened, 60);
      board.style.opacity = 1 - opened;
      tabs.forEach((node, i) => {
        const p = i ? ramp(13.83 + i * 0.2, 0.35) : 1;
        node.style.display = p === 0 ? 'none' : '';
        reveal(node, p, -7);
        node.classList.toggle('selected', i === Number(t >= 20.12));
      });
      photos.forEach((node, i) => {
        const p = ramp(7.04 + i * 0.21, 0.25) - ramp(7.67 + i * 0.21, 0.38);
        node.style.boxShadow = p > 0.06 ? '0 0 0 2px rgba(193,139,67,' + p + '),0 2px 6px #55381a2b' : '';
        reveal(tags[i], ramp(14.37 + i * 0.235, 0.32), 4);
      });
      reveal(spread, 1 - selected, 10);
      reveal(matches, selected, 14);
      matches.style.setProperty('--mark', ramp(21.15, 0.75));
      const total = totals[Number(selected > 0.5)];
      if (count.textContent !== total) count.textContent = total;
      const alpha = ramp(19.32, 0.15) - ramp(20.36, 0.23);
      pointer.style.opacity = alpha;
      if (alpha > 0) {
        const u = ramp(19.3, 0.69),
          tab = tabs[1];
        pointer.style.left = 510 + (tab.offsetLeft + tab.offsetWidth * 0.55 - 510) * u + 'px';
        pointer.style.top = 280 - 246 * u + 'px';
        pointer.style.scale = 1 - 0.23 * (ramp(20, 0.09) - ramp(20.13, 0.1));
      }
    };
  }

  window.handbookChapters[1] = () => {
    const labels = [msg('portraits'), msg('views'), msg('scenes'), msg('palettes')];
    return {
      duration: 24,
      title: msg('title'),
      turns: [
        [0, 0, 3.6, msg('pinAsk'), msg('pinning'), msg('pinned'), msg('pinReply')],
        [5, 6.2, 9.2, msg('sortAsk'), msg('checking'), msg('checked'), msg('suggest')],
        [12.5, 13.3, 16.7, msg('agree'), msg('tagging'), msg('verified'), msg('tagged')],
        [18.2, 19.3, 21.5, msg('findAsk'), msg('finding'), msg('found'), msg('findReply')],
      ],
      chatExtras: [
        { start: 1.1, attachments: labels.slice(0, 2) },
        { start: 6.4, labels, confirm: msg('confirm') },
        { start: 14 },
        { start: 19.6 },
      ],
      mount: (root) => build(root, labels),
    };
  };
})();
