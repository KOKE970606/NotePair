// 左栏选信，右侧拆信。只在主动打开时记已读，换语言和换账号都不代读。
(() => {
  if (typeof town === 'undefined' || !town || floatId || !window.LetterPaper) return;
  const api = window.doubearTown;
  const button = document.getElementById('letters');
  const veil = document.getElementById('letterVeil');
  const stack = document.getElementById('letterStack');
  const pile = document.getElementById('letterPile');
  const empty = document.getElementById('letterEmpty');
  const cover = document.getElementById('letterCover');
  const edition = document.getElementById('letterEdition');
  const theme = document.getElementById('letterTheme');
  const version = document.getElementById('letterVersion');
  const close = document.getElementById('letterClose');
  const layer = document.getElementById('letterSheet');
  if (!button || !stack || !pile || !layer || !cover || !close) return;
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const feel = { flyMs: 240, tenseMs: 150, tension: .05, popMs: 200, slideMs: 230, unfoldMs: 360, foldMs: 320 };
  let session = null, letters = [], read = new Set(), cards = [], cur = 0;
  let turn = 0;
  const animations = new Set();
  const unread = letter => !letter.draft && !read.has(letter.key);

  function labels() {
    // 右上角始终是本机桌面的版本，翻旧信不变。
    edition.hidden = !session?.version;
    theme.textContent = session?.theme?.[NotePair.locale === 'en' ? 'en' : 'zh'] || '';
    version.textContent = session?.version || '';
    const hasUnread = !!session && session.inbox.some(unread);
    button.classList.toggle('has-unread', hasUnread);
    const id = hasUnread ? 'letter.unreadMail' : 'board.mail';
    button.dataset.msg = 'board.mail:title ' + id + ':aria-label';
    button.setAttribute('aria-label', NotePair.t(id));
    close.title = NotePair.t('letter.close');
    close.setAttribute('aria-label', close.title);
    pile.setAttribute('aria-label', NotePair.t('letter.postmark'));
    cards.forEach((card, i) => {
      const letter = letters[i];
      const title = window.LetterPaper.subject(letter);
      card.querySelector('.letter-row-title').textContent = title;
      card.title = title;
      const label = [letter.number, title].filter(Boolean).join(' · ');
      if (letter.draft) card.querySelector('.letter-draft').textContent = NotePair.t('letter.draft');
      const name = NotePair.t(unread(letter) ? 'letter.openUnread' : 'letter.open', {
        label: letter.draft ? NotePair.t('letter.draftLabel', { label }) : label,
      });
      card.classList.toggle('is-unread', unread(letter));
      card.setAttribute('aria-label', name);
      if (i === cur) {
        cover.setAttribute('aria-label', name);
        cover.firstChild?.classList.toggle('is-unread', unread(letter));
      }
    });
    window.PaperScroll?.update(pile);
    const activeSheet = layer.querySelector('.letter-sheet');
    if (activeSheet) window.PaperScroll?.update(activeSheet);
  }
  NotePair.onChange(labels);

  function envelopeIcon() {
    const make = tag => document.createElementNS('http://www.w3.org/2000/svg', tag);
    const icon = make('svg');
    icon.setAttribute('viewBox', '0 0 28 22');
    icon.setAttribute('aria-hidden', 'true');
    const edge = make('path'), lines = make('path');
    edge.setAttribute('d', 'M2 4L25.4 3.3 26 19 2.4 19.6Z');
    lines.setAttribute('d', 'M2 4L14 13 25.4 3.3M2.4 19.6L10.8 11M26 19L17 11');
    lines.setAttribute('fill', 'none');
    icon.append(edge, lines);
    return icon;
  }

  function select(index) {
    cards[cur]?.removeAttribute('aria-current');
    cur = index;
    cards[cur]?.setAttribute('aria-current', 'true');
    cover.textContent = '';
    const letter = letters[cur];
    if (letter) cover.append(window.LetterPaper.envelope(letter, { unread: unread(letter) }));
    cover.hidden = !letter || !layer.hidden;
    empty.hidden = !!letter;
    labels();
  }

  function clearSheet() {
    const sheet = layer.querySelector('.letter-sheet');
    if (sheet) window.PaperScroll?.destroy(sheet);
    layer.textContent = '';
    layer.hidden = true;
    delete layer.dataset.state;
  }

  // 在新来信到达时保留仍在架的原稿和阅读位置。重寄或撤信只能回到未拆封。
  function applyInbox() {
    if (stack.hidden || stack.dataset.closing || layer.dataset.state === 'opening' || !session) return;
    const next = session.inbox;
    if (letters === next) return;
    const selected = letters[cur];
    const focused = cards.indexOf(document.activeElement);
    const focusKey = letters[focused]?.key;
    const focusList = focused >= 0 || document.activeElement === stack;
    const index = selected ? next.findIndex(item => item.key === selected.key) : -1;
    const keepSheet = index >= 0 && JSON.stringify(selected) === JSON.stringify(next[index]);
    const returnFocus = !keepSheet && (document.activeElement === layer.firstChild || document.activeElement === cover);
    if (!keepSheet) clearSheet();
    letters = next;
    const { scrollTop, scrollLeft } = pile;
    pile.textContent = '';
    cards = letters.map((letter, i) => {
      const card = document.createElement('button');
      card.className = 'letter-card';
      card.type = 'button';
      card.dataset.index = String(i);
      const title = document.createElement('span'), version = document.createElement('small');
      title.className = 'letter-row-title';
      version.className = 'letter-row-number';
      version.textContent = letter.number ? 'v' + letter.number : '';
      card.append(envelopeIcon(), title, version);
      if (letter.draft) {
        const draft = document.createElement('span');
        draft.className = 'letter-draft';
        card.append(draft);
      }
      card.addEventListener('click', () => void open(i));
      pile.append(card);
      return card;
    });
    pile.scrollTop = scrollTop;
    pile.scrollLeft = scrollLeft;
    window.PaperScroll?.update(pile);
    select(Math.max(0, index));
    if (focusList || returnFocus) {
      const target = cards[letters.findIndex(item => item.key === focusKey)] || cards[cur] || stack;
      target.focus({ preventScroll: true });
      target.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    }
  }

  // 先按信上日期排，同日信件的 key 含实际寄出时刻。同一时间保留主机次序。
  function sentTime(letter) {
    const stamp = letter.key.split('@')[1] || '';
    return (letter.date || '') + (/^\d{4}-\d\d-\d\dT/.test(stamp) ? stamp : '');
  }
  function refresh() {
    const current = session;
    if (!current) return;
    current.loading ??= Promise.resolve(api.letters?.()).then(box => {
      if (!box || current !== session) return;
      current.version = box.version;
      current.theme = box.theme;
      const next = Array.isArray(box.letters) ? [...box.letters] : [];
      next.sort((a, b) => sentTime(b).localeCompare(sentTime(a)));
      if (JSON.stringify(next) !== JSON.stringify(current.inbox)) current.inbox = next;
      // 先发出的取信可能晚于已读回执。只合并本次在架的 key，重寄另算。
      const seen = new Set(box.read || []);
      read = new Set(next.filter(letter => read.has(letter.key) || seen.has(letter.key)).map(letter => letter.key));
      labels();
      applyInbox();
    }, () => {}).finally(() => { current.loading = null; });
    return current.loading;
  }

  window.PaperScroll?.mount(pile, { fade: 16, minThumb: 28, observe: 'children' });
  window.syncLetters = next => {
    const owner = next?.accountName && !next.needsLogin ? next.accountName : '';
    button.hidden = !owner;
    if (session && session.owner === owner && session.scope === next.templateScope) return;
    if (!session && !owner) return;
    session = owner ? { owner, scope: next.templateScope, inbox: [], pending: new Set() } : null;
    read.clear();
    reset();
    if (session) void refresh();
  };
  addEventListener('focus', refresh);
  // 首个面板快照也可能早于此脚本加载完成。
  if (typeof state !== 'undefined' && state) window.syncLetters(state);

  function remember(letter) {
    const current = session;
    if (!unread(letter) || current.pending.has(letter.key)) return;
    current.pending.add(letter.key);
    Promise.resolve(api.letterRead?.(letter.key)).then(box => {
      if (current !== session) return;
      for (const key of box?.read ?? [letter.key]) read.add(key);
      labels();
    }, () => {}).finally(() => current.pending.delete(letter.key));
  }

  function animate(node, frames, duration, easing = 'ease-out') {
    if (motion.matches || !duration) return;
    const animation = node.animate(frames, { duration, easing, fill: 'forwards' });
    animations.add(animation);
    return animation.finished.catch(() => {});
  }
  function cancelAnimations() {
    for (const animation of animations) animation.cancel();
    animations.clear();
  }
  motion.addEventListener?.('change', () => { if (motion.matches) cancelAnimations(); });

  function reset() {
    turn++;
    cancelAnimations();
    stack.hidden = veil.hidden = cover.hidden = true;
    delete stack.dataset.closing;
    button.setAttribute('aria-expanded', 'false');
    pile.textContent = cover.textContent = '';
    cover.removeAttribute('aria-label');
    cards = []; letters = []; cur = 0;
    clearSheet();
    labels();
  }
  function openStack() {
    if (!session || !stack.hidden) return;
    api.feel?.().then(next => Object.assign(feel, next?.letter), () => {});
    stack.hidden = veil.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    pile.scrollLeft = pile.scrollTop = 0;
    applyInbox();
    window.PaperScroll?.update(pile);
    (cards[0] || stack).focus({ preventScroll: true });
    void refresh();
  }

  // 封口绷紧、封蜡弹开、纸页从封口滑出。换信或退出打断任一拍时，旧动画不能重获焦点。
  async function unfold(ticket, paper) {
    const lifted = 'translateY(-4%) scale(1.04)';
    const tense = 'translateY(-4%) scale(' + (1.04 + feel.tension) + ',' + (1.04 - feel.tension * .7) + ')';
    const time = feel.flyMs + feel.tenseMs;
    await animate(cover, [
      { transform: 'rotate(-2deg)' },
      { transform: lifted, offset: feel.flyMs / Math.max(1, time) },
      { transform: tense },
    ], time, 'cubic-bezier(.3,.9,.4,1)');
    if (ticket !== turn) return;
    await Promise.all([
      animate(cover.querySelector('.letter-seal'), [{ transform: 'scale(1)', opacity: 1 },
        { transform: 'rotate(14deg) scale(1.45)', opacity: 0 }], feel.popMs),
      animate(cover.querySelector('.letter-flap'), [{ transform: 'rotateX(0)' },
        { transform: 'rotateX(117deg)', opacity: .45 }], feel.popMs, 'cubic-bezier(.3,1.2,.6,1)'),
      animate(cover, [{ transform: tense }, { transform: 'translateY(-4%) scale(1,1.08)', offset: .35 },
        { transform: lifted }], feel.popMs),
    ]);
    if (ticket !== turn) return;
    const env = cover.getBoundingClientRect(), box = paper.getBoundingClientRect();
    const scale = env.width * .84 / box.width;
    const edge = env.top - box.top;
    const rise = Math.min(edge * .8, env.height * .55);
    const position = distance => ({
      transform: 'translateY(' + (edge - distance) + 'px) scale(' + scale + ')',
      clipPath: 'inset(0 0 ' + Math.max(0, box.height - distance / scale) + 'px 0)',
    });
    const out = position(rise);
    paper.style.transformOrigin = 'top center';
    paper.style.visibility = '';
    await animate(paper, [position(0), out], feel.slideMs, 'cubic-bezier(.25,.8,.35,1)');
    if (ticket !== turn) return;
    await Promise.all([
      animate(cover, [{ transform: lifted, opacity: 1 }, { transform: 'translateY(14%)', opacity: 0 }], feel.unfoldMs * .8),
      animate(paper, [out, { transform: 'none', clipPath: 'inset(0 0 0 0)' }], feel.unfoldMs, 'cubic-bezier(.3,1.08,.55,1)'),
    ]);
  }

  async function open(index) {
    if (stack.hidden || stack.dataset.closing || !letters[index]) return;
    if (!layer.hidden && index === cur) {
      if (layer.dataset.state === 'open') layer.firstChild.focus({ preventScroll: true });
      return;
    }
    const ticket = ++turn;
    const first = layer.hidden;
    cancelAnimations();
    if (index !== cur) select(index);
    const paper = window.LetterPaper.paper(letters[index]);
    paper.classList.add('letter-sheet');
    paper.tabIndex = 0;
    const previous = layer.querySelector('.letter-sheet');
    if (previous) window.PaperScroll?.destroy(previous);
    layer.textContent = '';
    layer.append(paper);
    window.PaperScroll?.mount(paper, {
      fade: 16, minThumb: 28, observe: 'children',
      enabled: () => layer.dataset.state === 'open' && !stack.dataset.closing,
    });
    layer.dataset.state = 'opening';
    layer.hidden = false;
    remember(letters[index]);
    if (first && !motion.matches) {
      paper.style.visibility = 'hidden';
      await unfold(ticket, paper);
      if (turn !== ticket) return;
      cancelAnimations();
    }
    cover.hidden = true;
    layer.dataset.state = 'open';
    window.PaperScroll?.update(paper);
    paper.focus({ preventScroll: true });
    applyInbox();
  }

  async function closeStack() {
    if (stack.hidden || stack.dataset.closing) return;
    stack.dataset.closing = '1';
    const closingSheet = layer.querySelector('.letter-sheet');
    if (closingSheet) window.PaperScroll?.update(closingSheet);
    const ticket = ++turn;
    cancelAnimations();
    if (layer.dataset.state === 'open' && !motion.matches) {
      cover.hidden = false;
      await animate(layer.firstChild, [{ transform: 'none', opacity: 1 },
        { transform: 'translateY(20%) scale(.54)', opacity: 0 }], feel.foldMs, 'ease-in');
      if (ticket !== turn) return;
    }
    reset();
    button.focus({ preventScroll: true });
  }

  button.addEventListener('click', () => stack.hidden ? openStack() : void closeStack());
  close.addEventListener('click', () => void closeStack());
  veil.addEventListener('pointerdown', event => { event.preventDefault(); void closeStack(); });
  cover.addEventListener('click', () => void open(cur));

  // 读信时不把复制、粘贴或撤销传给后面的画板。仍允许浏览器复制正文选区。
  for (const name of ['copy', 'paste', 'cut']) {
    document.addEventListener(name, event => { if (!stack.hidden) event.stopImmediatePropagation(); }, true);
  }
  document.addEventListener('keydown', event => {
    if (stack.hidden || event.isComposing) return;
    event.stopImmediatePropagation();
    const key = event.key, active = document.activeElement;
    const i = cards.indexOf(active);
    if (key === 'Tab') {
      const first = close, last = layer.dataset.state === 'open' ? layer.firstChild : cover.hidden ? close : cover;
      if (active !== stack && active !== (event.shiftKey ? first : last)) return;
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
      return;
    }
    if (!['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'Enter', ' ', 'Escape'].includes(key)) return;
    if (key !== 'Escape' && (active === close || (active === layer.firstChild && !['ArrowLeft', 'ArrowRight'].includes(key)))) return;
    event.preventDefault();
    if (key === 'Escape') return void closeStack();
    if (!cards.length || stack.dataset.closing) return;
    if (key === 'Enter' || key === ' ') return void open(i < 0 ? cur : i);
    const step = key === 'ArrowRight' || key === 'ArrowDown' ? 1 : -1;
    const index = ((i < 0 ? cur : i) + step + cards.length) % cards.length;
    if (layer.hidden) select(index);
    cards[index].focus();
  }, true);
})();
