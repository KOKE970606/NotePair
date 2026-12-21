/*
 * 来信：小镇左上角的小信封 → 一摞信 → 拆开一封 → 塞回去。
 * 只用「抽出来」「放回去」两个动作；来信是历史，不能撕。
 * 信封、信纸的样子在 ../assets/looseleaf/letter.js / letter.css，和管理页的预览是同一套。
 * 依赖 town.js 里的 town、floatId（同一页面的普通脚本）。
 */
(() => {
  if (typeof town === 'undefined' || !town || floatId || !window.LetterPaper) return;
  const api = window.doubearTown;
  const button = document.getElementById('letters');
  const veil = document.getElementById('letterVeil');
  const stack = document.getElementById('letterStack');
  const pile = document.getElementById('letterPile');
  const empty = document.getElementById('letterEmpty');
  const layer = document.getElementById('letterSheet');
  if (!button || !stack || !pile || !layer) return;
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

  let feel = { flyMs: 240, tenseMs: 150, tension: 0.05, popMs: 200, slideMs: 230, unfoldMs: 360, foldMs: 320, flipMs: 300 };
  let letters = [];
  let read = new Set();
  let cards = [];
  let cur = 0; // 最前面那封在 letters 里的位置；往后翻就是把它塞到最底下
  let opened = null; // { card, letter, paper }
  let busy = false;
  let session = null;

  const unread = letter => !letter.draft && !read.has(letter.key);
  const loadFeel = () => api.feel?.().then(next => { if (next?.letter) feel = next.letter; }, () => {});
  const ms = value => (calm ? 0 : Math.max(0, Number(value) || 0));
  const wait = time => new Promise(resolve => setTimeout(resolve, time));
  const finish = animation => animation?.finished.catch(() => {});

  function nameCard(card) {
    const envelope = card.firstChild;
    const label = envelope.getAttribute('aria-label');
    card.setAttribute('aria-label', NotePair.t(envelope.classList.contains('is-unread') ? 'letter.openUnread' : 'letter.open', { label }));
  }
  // 共享信纸先更新信封名称。这里不重排、不取信，也不碰正在裂开的封蜡。
  NotePair.onChange(() => cards.forEach(nameCard));
  function syncSeal() {
    const hasUnread = !!session && session.inbox.some(unread);
    button.classList.toggle('has-unread', hasUnread);
    const id = hasUnread ? 'letter.unreadMail' : 'board.mail';
    // 首次取信也可能早于 DOMContentLoaded，静态绑定和当前名称要一致。
    button.dataset.msg = 'board.mail:title ' + id + ':aria-label';
    button.setAttribute('aria-label', NotePair.t(id));
    if (stack.hidden) return;
    cards.forEach((card, index) => {
      // 已读回执到达时可能已重新摊开信堆。正在拆的那封仍等动画揭蜡。
      if (card === opened?.card || unread(letters[index])) return;
      card.firstChild.classList.remove('is-unread');
      nameCard(card);
    });
  }

  // 翻动、拖动、拆信期间仍按手中这摞的序号操作，放稳才换新信。
  function applyInbox() {
    if (!session || busy || opened || drag || stack.dataset.closing) return;
    const next = session.inbox;
    if (letters === next) return;
    const changed = letters.length !== next.length || letters.some((letter, i) =>
      letter.key !== next[i].key || letter.title !== next[i].title);
    const key = letters[cur]?.key;
    letters = next;
    if (stack.hidden) return;
    if (changed) {
      const focused = cards.includes(document.activeElement) || document.activeElement === stack;
      cur = Math.max(0, letters.findIndex(letter => letter.key === key));
      build();
      if (focused) (cards[cur] || stack).focus({ preventScroll: true });
    }
  }

  /** 从主机取一摞；取不到就留着上一次的。 */
  function refresh() {
    const current = session;
    if (!current) return Promise.resolve();
    current.loading ??= Promise.resolve(api.letters?.())
      .then(box => {
        if (!box || current !== session) return;
        current.inbox = Array.isArray(box.letters) ? box.letters : [];
        // 先发出的取信可能晚于已读回执。只合并本次在架的 key，重寄另算。
        const seen = new Set(box.read || []);
        read = new Set(current.inbox.filter(letter => read.has(letter.key) || seen.has(letter.key)).map(letter => letter.key));
        syncSeal();
        applyInbox();
      }, () => {})
      .finally(() => { current.loading = null; });
    return current.loading;
  }

  /** 小镇窗口每次刷新状态时调用：登录了才有小信封。 */
  window.syncLetters = next => {
    const owner = next?.accountName && !next.needsLogin ? next.accountName : '';
    button.hidden = !owner;
    if (session && session.owner === owner && session.scope === next.templateScope) return;
    if (!session && !owner) return;
    session = owner ? { owner, scope: next.templateScope, inbox: [] } : null;
    letters = []; read.clear(); cards = []; drag = null; wheelAt = 0;
    pile.textContent = '';
    resetStack();
    syncSeal();
    if (session) void refresh();
  };
  addEventListener('focus', refresh);

  /* ---- 一摞：每封略歪，最新的在最前；后面几封露出边 ---- */
  const TILTS = [-2.2, 1.7, -0.9, 2.5, -1.5, 0.8];
  function position(index) {
    const n = letters.length;
    const depth = ((index - cur) % n + n) % n;
    const tilt = TILTS[index % TILTS.length];
    const shown = Math.min(depth, 4);
    return {
      depth,
      transform: `translate(-50%, -50%) translate(${shown * 19}px, ${-shown * 14}px) rotate(${tilt + shown * 1.2}deg) scale(${1 - shown * 0.035})`,
      z: 100 - depth,
      opacity: depth <= 3 ? 1 : 0,
    };
  }
  function place(card, index, animate = true) {
    const at = position(index);
    card.style.transition = animate && !calm ? '' : 'none';
    card.style.transform = at.transform;
    card.style.zIndex = String(at.z);
    card.style.opacity = String(at.opacity);
    card.style.pointerEvents = at.depth <= 3 ? '' : 'none';
    card.tabIndex = at.depth === 0 ? 0 : -1;
    card.setAttribute('aria-hidden', String(at.depth > 3));
  }
  function layout(animate = true) {
    stack.style.setProperty('--flip-ms', `${ms(feel.flipMs)}ms`);
    cards.forEach((card, index) => place(card, index, animate));
  }
  function build() {
    pile.textContent = '';
    cur = Math.min(cur, Math.max(0, letters.length - 1));
    cards = letters.map((letter, index) => {
      const card = document.createElement('div');
      card.className = 'letter-card';
      card.setAttribute('role', 'button');
      card.dataset.index = String(index);
      card.append(window.LetterPaper.envelope(letter, { unread: unread(letter) }));
      nameCard(card);
      pile.append(card);
      return card;
    });
    empty.hidden = letters.length > 0;
    layout(false);
  }

  /** 往后翻：最前面那封朝一边抽出去，塞到最底下；往前翻：最底下那封从另一边抽回来放到最前。 */
  async function flip(step) {
    const current = session;
    const n = letters.length;
    if (n < 2 || busy || opened) return;
    busy = true;
    const time = ms(feel.flipMs);
    const moving = step > 0 ? cards[cur] : cards[(cur - 1 + n) % n];
    const from = moving.style.transform;
    cur = (cur + (step > 0 ? 1 : -1) + n) % n;
    const index = Number(moving.dataset.index);
    layout(true);
    if (time) {
      const to = position(index);
      const side = step > 0 ? 1 : -1;
      const out = `translate(-50%, -50%) translate(${side * 70}%, -6%) rotate(${side * 9}deg) scale(.96)`;
      moving.style.transition = 'none';
      await finish(moving.animate([
        { transform: from, zIndex: step > 0 ? 200 : 0, opacity: 1 },
        { transform: out, zIndex: step > 0 ? 200 : 0, opacity: 1, offset: 0.48 },
        { transform: out, zIndex: step > 0 ? 0 : 200, opacity: 1, offset: 0.5 },
        { transform: to.transform, zIndex: to.z, opacity: to.opacity },
      ], { duration: time * 1.4, easing: 'cubic-bezier(.35, .1, .3, 1)' }));
    }
    if (current !== session) return;
    place(moving, index, false);
    busy = false;
    if (cards.includes(document.activeElement)) cards[cur].focus({ preventScroll: true });
    applyInbox();
  }

  /* ---- 打开、收起这一摞：从小信封里抽出来，收回小信封 ---- */
  function openStack() {
    if (!session || !stack.hidden) return;
    void loadFeel();
    cur = 0;
    build();
    stack.hidden = false; veil.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    const home = button.getBoundingClientRect();
    const box = pile.getBoundingClientRect();
    pile.style.transformOrigin = `${Math.round(home.left + home.width / 2 - box.left)}px ${Math.round(home.top + home.height / 2 - box.top)}px`;
    if (!calm) pile.animate([{ transform: 'scale(.06) rotate(-8deg)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 320, easing: 'cubic-bezier(.3, 1.3, .6, 1)' });
    (cards[0] || stack).focus?.({ preventScroll: true });
    void refresh();
  }
  async function closeStack() {
    const current = session;
    if (stack.hidden || stack.dataset.closing) return;
    if (opened) {
      if (busy) return; // 还在拆，等它展开再收
      await foldBack();
      if (current !== session) return;
    }
    stack.dataset.closing = '1';
    const home = button.getBoundingClientRect();
    const box = pile.getBoundingClientRect();
    pile.style.transformOrigin = `${Math.round(home.left + home.width / 2 - box.left)}px ${Math.round(home.top + home.height / 2 - box.top)}px`;
    if (!calm) await finish(pile.animate([{ transform: 'none', opacity: 1 }, { transform: 'scale(.06) rotate(8deg)', opacity: 0 }], { duration: 220, easing: 'cubic-bezier(.5, 0, .8, .4)' }));
    if (current !== session) return;
    stack.hidden = true; veil.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    delete stack.dataset.closing;
    applyInbox();
  }
  function resetStack() {
    pile.getAnimations().forEach(animation => animation.cancel());
    for (const node of layer.children) node.getAnimations().forEach(animation => animation.cancel());
    layer.textContent = ''; layer.hidden = true; delete layer.dataset.state; opened = null; busy = false;
    stack.hidden = true; veil.hidden = true; delete stack.dataset.closing;
    button.setAttribute('aria-expanded', 'false');
  }

  /* ---- 拆开一封：飞到前面、封口绷紧、啵地打开、信纸滑出展开 ---- */
  function sheetBox(paper) {
    const width = Math.min(460, innerWidth - 48);
    paper.style.width = `${width}px`;
    const height = paper.offsetHeight;
    const left = Math.round((innerWidth - width) / 2);
    const top = Math.round(Math.max(36, (innerHeight - height) / 2));
    paper.style.left = `${left}px`; paper.style.top = `${top}px`;
    return { left, top, width, height };
  }
  /** 信纸在信封口的样子：缩到信封宽，只露出口上面 rise 那么高。 */
  function inEnvelope(env, box, rise) {
    const scale = (env.width * 0.84) / box.width;
    const x = env.left + env.width / 2 - (box.width * scale) / 2 - box.left;
    const y = env.top - rise - box.top;
    const hidden = Math.max(0, box.height - rise / scale);
    return { transform: `translate(${x}px, ${y}px) scale(${scale})`, clipPath: `inset(0 0 ${hidden}px 0)` };
  }

  async function open(index) {
    const current = session;
    if (busy || opened || !letters[index]) return;
    if (index !== cur) {
      // 点的是后面那几封：先把它抽到最前面。
      busy = true;
      cur = index;
      layout(true);
      await wait(ms(feel.flipMs));
      if (current !== session) return;
      busy = false;
    }
    busy = true;
    await loadFeel();
    if (current !== session) return;
    const letter = letters[index];
    const card = cards[index];
    const envelope = card.firstChild;
    const flap = envelope.querySelector('.letter-flap');
    const seal = envelope.querySelector('.letter-seal');
    const paper = window.LetterPaper.paper(letter);
    paper.classList.add('letter-sheet');
    paper.tabIndex = -1;
    layer.textContent = '';
    layer.append(paper);
    layer.dataset.state = 'opening';
    layer.hidden = false;
    opened = { card, letter, paper, index };
    // 打开过的信算读过；草稿不记。
    if (!letter.draft) {
      void Promise.resolve(api.letterRead?.(letter.key)).then(box => {
        if (current !== session) return;
        for (const key of box?.read ?? [letter.key]) read.add(key);
        syncSeal();
      }, () => {});
    }
    const box = sheetBox(paper);
    // 前两拍信纸还在信封里：先藏起来，三拍滑出时才露面，免得一开始就整张摊在中间闪一下。
    paper.style.visibility = 'hidden';
    if (calm) {
      paper.style.visibility = '';
      layer.dataset.state = 'open';
      envelope.classList.remove('is-unread');
      nameCard(card);
      envelope.classList.add('is-open');
      card.style.visibility = 'hidden';
      paper.focus({ preventScroll: true });
      busy = false;
      return;
    }
    const front = card.style.transform;
    const lifted = 'translate(-50%, -50%) translateY(-4%) rotate(0deg) scale(1.08)';
    const t = Number(feel.tension) || 0;
    const tense = `translate(-50%, -50%) translateY(-4%) rotate(0deg) scale(${1.08 * (1 + t)}, ${1.08 * (1 - t * 0.7)})`;
    card.style.zIndex = '120';
    card.style.transition = 'none';
    // 一拍：飞到前面，封口绷紧。
    const fly = ms(feel.flyMs), tenseMs = ms(feel.tenseMs);
    await finish(card.animate([
      { transform: front },
      { transform: lifted, offset: fly / Math.max(1, fly + tenseMs) },
      { transform: tense },
    ], { duration: fly + tenseMs, easing: 'cubic-bezier(.3, .9, .4, 1)', fill: 'forwards' }));
    if (current !== session) return;
    // 二拍：啵——封蜡裂开，封口翻上去，信封弹一下。
    const pop = ms(feel.popMs);
    const sealGone = envelope.classList.contains('is-unread')
      ? seal?.animate([{ transform: 'rotate(-8deg) scale(1)', opacity: 1 }, { transform: 'rotate(14deg) scale(1.45)', opacity: 0 }], { duration: pop, easing: 'ease-out', fill: 'forwards' })
      : null;
    const flapOpen = flap.animate([{ transform: 'rotateX(0deg)' }, { transform: 'rotateX(180deg)' }], { duration: pop, easing: 'cubic-bezier(.3, 1.5, .6, 1)', fill: 'forwards' });
    const kick = card.animate([
      { transform: tense },
      { transform: `translate(-50%, -50%) translateY(-4%) scale(${1.08 * (1 - t * 0.5)}, ${1.08 * (1 + t * 0.45)})`, offset: 0.35 },
      { transform: lifted },
    ], { duration: pop, easing: 'ease-out', fill: 'forwards' });
    await Promise.all([finish(flapOpen), finish(kick), finish(sealGone)]);
    if (current !== session) return;
    envelope.classList.remove('is-unread');
    nameCard(card);
    sealGone?.cancel();
    envelope.classList.add('is-open');
    flapOpen.cancel();
    // 三拍：信纸从信封口滑出来，再展开铺平；信封沉下去。
    const env = envelope.getBoundingClientRect();
    const start = inEnvelope(env, box, 0);
    const out = inEnvelope(env, box, env.height * 0.55);
    paper.style.transformOrigin = '0 0';
    paper.style.visibility = '';
    await finish(paper.animate([
      { transform: start.transform, clipPath: start.clipPath },
      { transform: out.transform, clipPath: out.clipPath },
    ], { duration: ms(feel.slideMs), easing: 'cubic-bezier(.25, .8, .35, 1)', fill: 'forwards' }));
    if (current !== session) return;
    const unfold = ms(feel.unfoldMs);
    card.animate([{ transform: lifted, opacity: 1 }, { transform: 'translate(-50%, -50%) translateY(14%) scale(1.02)', opacity: 0 }], { duration: unfold * 0.8, easing: 'ease-in', fill: 'forwards' });
    await finish(paper.animate([
      { transform: out.transform, clipPath: out.clipPath },
      { transform: 'none', clipPath: 'inset(0 0 0 0)' },
    ], { duration: unfold, easing: 'cubic-bezier(.3, 1.15, .55, 1)', fill: 'forwards' }));
    if (current !== session) return;
    paper.getAnimations().forEach(animation => animation.cancel());
    paper.focus({ preventScroll: true });
    layer.dataset.state = 'open';
    busy = false;
  }

  /** 看完点一下：信纸折回信封，封口合上，塞回那一摞。 */
  async function foldBack() {
    const current = session;
    if (!opened || busy) return;
    const { card, paper, index } = opened;
    busy = true;
    const envelope = card.firstChild;
    const flap = envelope.querySelector('.letter-flap');
    const time = ms(feel.foldMs);
    if (time) {
      const box = paper.getBoundingClientRect();
      const lifted = 'translate(-50%, -50%) translateY(-4%) rotate(0deg) scale(1.08)';
      card.style.visibility = '';
      card.getAnimations().forEach(animation => animation.cancel());
      card.style.transition = 'none';
      card.style.transform = lifted;
      card.style.opacity = '1';
      const env = envelope.getBoundingClientRect();
      const rect = { left: box.left, top: box.top, width: box.width, height: box.height };
      const out = inEnvelope(env, rect, env.height * 0.55);
      const end = inEnvelope(env, rect, 0);
      paper.style.transformOrigin = '0 0';
      card.animate([{ opacity: 0, transform: `${lifted} translateY(10%)` }, { opacity: 1, transform: lifted }], { duration: time * 0.5, easing: 'ease-out' });
      await finish(paper.animate([
        { transform: 'none', clipPath: 'inset(0 0 0 0)' },
        { transform: out.transform, clipPath: out.clipPath, offset: 0.6 },
        { transform: end.transform, clipPath: end.clipPath },
      ], { duration: time, easing: 'cubic-bezier(.5, 0, .4, 1)', fill: 'forwards' }));
      if (current !== session) return;
      envelope.classList.remove('is-open');
      await finish(flap.animate([{ transform: 'rotateX(180deg)' }, { transform: 'rotateX(0deg)' }], { duration: time * 0.5, easing: 'cubic-bezier(.4, 0, .4, 1.3)' }));
      if (current !== session) return;
    }
    layer.textContent = ''; layer.hidden = true; delete layer.dataset.state;
    envelope.classList.remove('is-open');
    card.style.visibility = '';
    card.getAnimations().forEach(animation => animation.cancel());
    opened = null;
    place(card, index, true);
    busy = false;
    card.focus?.({ preventScroll: true });
    applyInbox();
  }

  /* ---- 手势：点信封、点空白、滚轮、拖动、方向键 ---- */
  button.addEventListener('click', () => { if (stack.hidden) openStack(); else void closeStack(); });
  veil.addEventListener('pointerdown', () => void closeStack());
  stack.addEventListener('pointerdown', event => { if (event.target === stack || event.target === pile || event.target === empty) void closeStack(); });
  layer.addEventListener('click', () => void foldBack());

  let drag = null;
  pile.addEventListener('pointerdown', event => {
    const card = event.target.closest?.('.letter-card');
    if (!card || event.button !== 0 || busy || opened) return;
    event.preventDefault();
    drag = { card, pointer: event.pointerId, x: event.clientX, moved: false, base: card.style.transform };
    try { card.setPointerCapture(event.pointerId); } catch { /* 合成的指针拿不到捕获也没关系 */ }
  });
  pile.addEventListener('pointermove', event => {
    if (!drag || event.pointerId !== drag.pointer) return;
    const dx = event.clientX - drag.x;
    if (!drag.moved && Math.abs(dx) < 7) return;
    drag.moved = true;
    const front = cards[cur];
    front.style.transition = 'none';
    front.style.transform = `${position(cur).transform} translateX(${dx * 0.6}px) rotate(${dx * 0.02}deg)`;
  });
  const endDrag = (event, cancelled) => {
    if (!drag || event.pointerId !== drag.pointer) return;
    const current = drag; drag = null;
    try { current.card.releasePointerCapture(current.pointer); } catch { /* 已释放 */ }
    const dx = event.clientX - current.x;
    if (!current.moved && !cancelled) { void open(Number(current.card.dataset.index)); return; }
    if (Math.abs(dx) > 48 && !cancelled && cards.length > 1) void flip(dx > 0 ? 1 : -1);
    else { layout(true); applyInbox(); }
  };
  pile.addEventListener('pointerup', event => endDrag(event, false));
  pile.addEventListener('pointercancel', event => endDrag(event, true));

  let wheelAt = 0;
  stack.addEventListener('wheel', event => {
    event.preventDefault();
    if (opened) return;
    const delta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
    if (Math.abs(delta) < 4 || Date.now() - wheelAt < Math.max(160, ms(feel.flipMs))) return;
    wheelAt = Date.now();
    void flip(delta > 0 ? 1 : -1);
  }, { passive: false });
  layer.addEventListener('wheel', event => event.stopPropagation());

  // 这一摞摊开时，方向键、回车、Esc 归它；别的快捷键照旧。
  document.addEventListener('keydown', event => {
    if (stack.hidden || event.isComposing) return;
    const handled = ['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'Enter', ' ', 'Escape'];
    if (!handled.includes(event.key)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.key === 'Escape') { if (opened) void foldBack(); else void closeStack(); return; }
    if (opened) { if (event.key === 'Enter' || event.key === ' ') void foldBack(); return; }
    if (event.key === 'Enter' || event.key === ' ') void open(cur);
    else void flip(event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1);
  }, true);
})();
