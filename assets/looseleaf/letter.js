// 来信的信封和信纸：桌面端小镇窗口和管理页的实时预览共用这一份，样子只写一处（配 letter.css）。
// 普通脚本，挂在 window.LetterPaper 上；只用 textContent 填字，不拼 HTML。
(function (global) {
  // 大版本的信封颜色：0.1 黄、0.2 绿，往后按便利贴纸色轮换；胶带取同一色系深一点的那支。
  const PAPERS = ['#fff0ad', '#dfead6', '#dcecf4', '#f8dce1', '#e4dff3'];
  const TAPES = ['#f3cf6b', '#9cc5a1', '#9db9dc', '#f2a98f', '#d7a6c9'];

  function tint(major) {
    const [x, y] = String(major || '').split('.').map(Number);
    const i = Number.isFinite(x) && Number.isFinite(y) ? (((x * 100 + y - 1) % PAPERS.length) + PAPERS.length) % PAPERS.length : 0;
    return { paper: PAPERS[i], tape: TAPES[i] };
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  const majorOf = letter => letter.major || String(letter.number || '').split('.').slice(0, 2).join('.');
  // 信封盖版本，信纸盖寄出日期。与知识库共用一枚蓝墨戳。
  function imprint(tag, top, middle, bottom) {
    const mark = el(tag, 'll-imprint ' + (tag === 'time' ? 'letter-date' : 'letter-postmark'));
    mark.append(el('small', '', top), el('b', '', middle), el('i', '', bottom));
    return mark;
  }

  /** 一个信封：大版本的颜色、邮戳写大版本号、一段胶带写编号和标题；没读过的在封口上有一枚封蜡。 */
  function envelope(letter, opts = {}) {
    const major = majorOf(letter);
    const { paper, tape } = tint(major);
    const node = el('div', 'letter-envelope');
    node.style.setProperty('--env', paper);
    node.style.setProperty('--env-tape', tape);
    if (opts.unread) node.classList.add('is-unread');
    if (letter.draft) node.classList.add('is-draft');
    const folds = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    folds.setAttribute('class', 'letter-folds');
    folds.setAttribute('viewBox', '0 0 100 64');
    folds.setAttribute('preserveAspectRatio', 'none');
    folds.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M1.5 63 C18 51 34 40 49.5 33.5 C66 40 82 51 98.5 63');
    folds.append(path);
    const flap = el('i', 'letter-flap');
    const seal = el('i', 'letter-seal');
    const mark = imprint('span', '来信', major || '·', '手账熊');
    const label = [letter.number, letter.title].filter(Boolean).join(' · ');
    node.append(folds, flap, seal, mark, el('span', 'letter-tape', label || '还没写标题'));
    if (letter.draft) node.append(el('span', 'letter-draft', '草稿'));
    node.setAttribute('aria-label', `${letter.draft ? '草稿 ' : ''}${label}`);
    return node;
  }

  /** 一张信纸：系列标签、日期、标题、开头、几条变化、署名。 */
  function paper(letter) {
    const major = majorOf(letter);
    const { tape } = tint(major);
    const node = el('article', 'letter-paper');
    node.style.setProperty('--env-tape', tape);
    const head = el('header', 'letter-head');
    head.append(el('span', 'letter-series', [major, letter.series].filter(Boolean).join(' · ')));
    if (/^\d{4}-\d{2}-\d{2}$/.test(letter.date || '')) {
      const [year, month, day] = letter.date.split('-');
      const time = imprint('time', year, month + '.' + day, '寄出');
      time.dateTime = letter.date;
      time.setAttribute('aria-label', letter.date);
      head.append(time);
    }
    node.append(head, el('h2', 'letter-title', letter.title || ''));
    if (letter.opening) node.append(el('p', 'letter-opening', letter.opening));
    const list = el('ul', 'letter-changes');
    for (const row of letter.changes || []) list.append(el('li', '', row));
    if (list.childElementCount) node.append(list);
    node.append(el('p', 'letter-sign', '—— 手账熊'));
    if (letter.draft) node.append(el('span', 'letter-draft', '草稿'));
    return node;
  }

  global.LetterPaper = { envelope, paper, tint };
})(window);
