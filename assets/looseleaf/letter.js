// 桌面来信、寄信预览和信架共用。信上原文只写入 textContent，不拼 HTML。
(function (global) {
  const { t, onChange } = global.NotePair;
  const updates = new WeakMap();
  function localize(node, update) {
    updates.set(node, update);
    update();
    return node;
  }
  onChange(() => {
    for (const node of document.querySelectorAll('.letter-envelope, .letter-paper')) updates.get(node)?.();
  });

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function svg(viewBox, className, paths) {
    const make = name => document.createElementNS('http://www.w3.org/2000/svg', name);
    const drawing = make('svg');
    drawing.setAttribute('class', className);
    drawing.setAttribute('viewBox', viewBox);
    drawing.setAttribute('aria-hidden', 'true');
    for (const d of paths) {
      const line = make('path');
      line.setAttribute('d', d);
      drawing.append(line);
    }
    return drawing;
  }

  // 齿孔邮票和日戳分别落在信封和纸角。未填日期的草稿只留邮票。
  function post(node, date) {
    const stamp = el('span', 'letter-stamp');
    stamp.setAttribute('aria-hidden', 'true');
    node.append(stamp);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return () => {};
    const time = el('time', 'letter-date');
    time.dateTime = date;
    const from = el('small'), sent = el('i');
    time.append(svg('0 0 145 86', 'letter-rings', [
      'M6 43a38 38 0 1 0 76 0a38 38 0 1 0-76 0M10 32H78M10 53H78M82 35q8-5 16 0t16 0t16 0t14 0M83 42q8-5 16 0t16 0t16 0t13 0M82 49q8-5 16 0t16 0t16 0t14 0',
      'M8.5 43a35.5 35.5 0 1 0 71 0a35.5 35.5 0 1 0-71 0',
    ]), from, el('b', '', date.replaceAll('-', '.')), sent);
    node.append(time);
    return () => {
      from.textContent = t('letter.sender');
      sent.textContent = t('letter.sent');
      time.setAttribute('aria-label', t('letter.sentDate', { date }));
    };
  }

  // 只有随包来信附带英文稿。管理页预览和主机寄出的信一直读原文。
  const copy = letter => global.NotePair.locale === 'en' && letter.en ? letter.en : letter;
  const subject = letter => copy(letter).title || t('letter.untitled');

  function envelope(letter, opts = {}) {
    const node = el('div', 'letter-envelope');
    if (opts.unread) node.classList.add('is-unread');
    const flap = el('div', 'letter-flap');
    const title = el('strong', 'letter-subject');
    flap.append(svg('0 0 390 242', 'letter-crease', [
      'M0 0H390V81L208 143Q195 152 182 143L0 81Z',
      'M1 80L182 142Q195 151 208 142L389 80',
    ]), el('span', 'letter-number', letter.number ? 'No. ' + letter.number : ''), title);
    const refresh = post(flap, letter.date);
    const seal = svg('0 0 40 40', 'letter-seal', [
      'M18 2Q27 0 32 7Q40 11 38 22Q39 30 29 35Q18 42 10 36Q0 31 3 20Q-1 9 10 6Z',
      'M6 20a14 14 0 1 0 28 0a14 14 0 1 0-28 0',
      'M14 24Q14 21 18 18Q21 15 24 19Q31 26 25 26L20 25Q14 28 14 24ZM11 17a2 2 0 1 0 4 0a2 2 0 1 0-4 0M16 13a2 2 0 1 0 4 0a2 2 0 1 0-4 0M21 13a2 2 0 1 0 4 0a2 2 0 1 0-4 0M26 17a2 2 0 1 0 4 0a2 2 0 1 0-4 0',
    ]);
    node.append(svg('0 0 390 242', 'letter-folds', ['M0 242L163 128H227L390 242']), flap, seal);
    const draft = letter.draft && el('span', 'letter-draft');
    if (draft) node.append(draft);
    return localize(node, () => {
      refresh();
      if (draft) draft.textContent = t('letter.draft');
      title.textContent = subject(letter);
      const label = [letter.number, title.textContent].filter(Boolean).join(' · ');
      node.setAttribute('aria-label', draft ? t('letter.draftLabel', { label }) : label);
    });
  }

  function paper(letter) {
    const node = el('article', 'letter-paper');
    const head = el('header', 'letter-head');
    const series = el('span', 'letter-series');
    const title = el('h2', 'letter-title');
    head.append(series, title);
    const refresh = post(head, letter.date);
    node.append(head);
    const opening = letter.opening && el('p', 'letter-opening');
    if (opening) node.append(opening);
    const list = el('ul', 'letter-changes');
    const rows = (letter.changes || []).map(() => el('li'));
    if (rows.length) {
      list.append(...rows);
      node.append(list);
    }
    const sign = el('p', 'letter-sign');
    node.append(sign);
    const draft = letter.draft && el('span', 'letter-draft');
    if (draft) head.append(draft);
    let current;
    return localize(node, () => {
      refresh();
      const text = copy(letter);
      if (text !== current) {
        series.textContent = [letter.number ? 'v' + letter.number : letter.major, text.series].filter(Boolean).join(' · ');
        if (opening) opening.textContent = text.opening;
        rows.forEach((row, i) => { row.textContent = text.changes[i]; });
        current = text;
      }
      title.textContent = subject(letter);
      node.setAttribute('aria-label', title.textContent);
      sign.textContent = t('letter.signature');
      if (draft) draft.textContent = t('letter.draft');
    });
  }

  global.LetterPaper = { envelope, paper, subject };
})(window);
