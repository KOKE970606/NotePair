// 两扇演示窗口共用同一只钟。切语言、拖动进度和重播均从秒数还原，无需连接手账。
(() => {
  const el = (id) => document.getElementById(id);
  const msg = (key) => NotePair.t('tour.' + key);
  const guide = (key, args) => NotePair.t('guide.' + key, args);
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const seenKey = 'notePair.handbook.coverSeen';
  const tour = el('tour'),
    seek = el('seek');
  const titles = ['plan', 'references', 'logDrinks', 'meeting', 'boxes', 'ideas', 'clickCount', 'tomorrow'];
  const times = ['08:30', '10:00', '12:00', '14:30', '16:40', '17:20', '18:30', '23:00'];
  // 收纳盒没有独立的手动教学。饮品场景后半段改教桌面贴。
  const manualSteps = [0, 1, 2, 4, -1, 5, 6, 7];
  let view = 'menu',
    index = 0,
    elapsed = 0,
    speed = 1,
    auto = false,
    playing = false;
  let story,
    drawChat,
    drawPanel,
    frame,
    timer,
    lastTick,
    scrubbing = false,
    resume = false;

  function fit() {
    const height = innerHeight - document.querySelector('.titlebar').offsetHeight;
    tour.style.setProperty('--scale', Math.min(innerWidth / 1120, height / 630));
  }
  function buttonLabel(id, label) {
    el(id).title = label;
    el(id).setAttribute('aria-label', label);
  }
  function wordLine(id, start, end, mark, newline = false) {
    const accent = document.createElement(mark);
    accent.textContent = end;
    el(id).replaceChildren(start, newline ? document.createElement('br') : '', accent);
  }
  function labels() {
    buttonLabel('showCover', msg('cover'));
    wordLine('headline', msg('opening'), msg('headline'), 'em');
    wordLine('lastline', msg('ending'), msg('ownership'), 'span', true);
    el('trip').alt = msg('trip');
    el('vision').textContent = msg('vision');
    el('enter').textContent = '▷  ' + msg('enter');
    el('back').textContent = '‹  ' + msg('back');
    el('replay').textContent = '↻  ' + guide('replay');
    el('previous').textContent = '‹  ' + msg('previous');
    el('tourToggle').textContent = msg('tour');
    el('restart').textContent = '↻  ' + msg('restart');
    el('finish').textContent = msg('finish');
    el('controls').setAttribute('aria-label', guide('controls'));
    el('chat').setAttribute('aria-label', guide('captions'));
    seek.setAttribute('aria-label', msg('progress'));
    seek.title = msg('scrub');
    el('hand').title = msg('byHand');
    el('speed').title = msg('changeSpeed');
  }
  function switchView(next) {
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    playing = scrubbing = resume = false;
    el('trip').onload = null;
    el('trip').removeAttribute('src');
    view = next;
    tour.hidden = view === 'menu';
    el('db-story').hidden = !tour.hidden;
    for (const name of ['cover', 'photos', 'end']) el(name).hidden = view !== name;
  }
  function contents() {
    const fromCover = view === 'cover';
    switchView('menu');
    if (fromCover) {
      try {
        localStorage.setItem(seenKey, '1');
      } catch {
        /* 存储不可用时，下次照常显示封面。 */
      }
    }
    window.handbookMenu('ai', fromCover ? 0 : index);
  }
  function cover() {
    if (view === 'menu') window.handbookMenu('reset');
    switchView('cover');
    const lang = NotePair.locale === 'en' ? 'en' : 'zh';
    const image = el('trip'),
      still = 'tour/media/still-' + lang + '.webp';
    if (reduced.matches) {
      image.src = still;
    } else {
      image.onload = () => {
        image.onload = null;
        // GIF 本身循环，在第一轮结束前切到成品，避免下一轮闪回。
        timer = setTimeout(() => {
          image.src = still;
          timer = setTimeout(contents, 1080);
        }, 6920);
      };
      image.src = 'tour/media/travel-' + lang + '.gif?play=' + Date.now();
    }
    el('enter').focus({ preventScroll: true });
  }
  function mountScene() {
    const en = NotePair.locale === 'en';
    const title = index === 1 ? msg('photos') : guide(titles[index]);
    el('photos').dataset.idx = index;
    el('scenehead').querySelector('time').textContent = times[index];
    el('heading').textContent = title;
    el('number').textContent = '0' + (index + 1) + ' / 08';
    el('previous').disabled = !index;
    el('next').textContent = index === 7 ? msg('epilogue') + '  ›' : msg('next') + '  ›';
    el('hand').textContent = manualSteps[index] < 0 ? msg('manualMenu') : guide('manual');
    el('np').setAttribute('aria-label', guide('scene', { label: title }));
    const canvas = el('canvas');
    canvas.replaceChildren();
    canvas.removeAttribute('style');
    canvas.hidden = index === 1;
    el('wallScene').hidden = !canvas.hidden;
    story = window.handbookChapters[index](en);
    drawPanel = story.mount(canvas.hidden ? el('wallScene') : canvas);
    drawChat = window.mountHandbookChat(el('chat'), story, en);
    seek.max = story.duration;
  }
  function updateControls() {
    el('play').textContent = playing ? 'Ⅱ  ' + guide('pause') : '▷  ' + msg('play');
    el('speed').textContent = speed + '×';
    el('speed').setAttribute('aria-label', guide('speedLabel', { rate: speed }));
    el('tourToggle').setAttribute('aria-pressed', String(auto));
  }
  const stamp = (t) => '0:' + String(Math.floor(t)).padStart(2, '0');
  function paint() {
    drawChat(elapsed, reduced.matches);
    drawPanel(elapsed, reduced.matches);
    seek.value = elapsed;
    seek.style.setProperty('--p', (elapsed / story.duration) * 100 + '%');
    const text = stamp(elapsed) + ' / ' + stamp(story.duration);
    if (el('time').textContent !== text) el('time').textContent = text;
  }
  function queueNext() {
    clearTimeout(timer);
    if (auto && view === 'photos' && elapsed >= story.duration)
      timer = setTimeout(() => (document.hidden ? queueNext() : next()), 650);
  }
  function tick(now) {
    if (!playing) return;
    if (!document.hidden)
      elapsed = Math.min(story.duration, elapsed + (Math.min(100, Math.max(0, now - lastTick)) * speed) / 1000);
    lastTick = now;
    paint();
    if (elapsed < story.duration) frame = requestAnimationFrame(tick);
    else {
      playing = false;
      updateControls();
      queueNext();
    }
  }
  function play(value) {
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    playing = value;
    if (playing && elapsed >= story.duration) elapsed = 0;
    updateControls();
    paint();
    lastTick = performance.now();
    if (playing) frame = requestAnimationFrame(tick);
  }
  function open(i) {
    switchView('photos');
    index = i;
    elapsed = 0;
    mountScene();
    play(true);
    el('photos').focus({ preventScroll: true });
  }
  function start(i, all = false) {
    speed = 1;
    auto = all;
    open(i);
  }
  function next() {
    if (index < 7) return open(index + 1);
    switchView('end');
    el('lastline').focus({ preventScroll: true });
  }
  function scrub(value) {
    clearTimeout(timer);
    elapsed = Math.min(story.duration, Math.max(0, value));
    paint();
    if (playing && elapsed === story.duration) play(false);
  }
  function release() {
    if (!scrubbing) return;
    scrubbing = false;
    if (resume && elapsed < story.duration) play(true);
  }
  seek.oninput = () => scrub(Number(seek.value));
  seek.onpointerdown = () => {
    scrubbing = true;
    resume = playing;
    play(false);
  };
  seek.onpointerup = seek.onpointercancel = seek.onchange = release;
  el('windows').onclick = (event) => {
    if (!event.target.closest('button')) play(!playing);
  };
  el('play').onclick = () => play(!playing);
  el('replay').onclick = () => {
    elapsed = 0;
    play(true);
  };
  el('speed').onclick = () => {
    speed = speed === 1 ? 1.5 : speed === 1.5 ? 2 : 1;
    updateControls();
  };
  el('tourToggle').onclick = () => {
    auto = !auto;
    updateControls();
    queueNext();
  };
  el('next').onclick = next;
  el('previous').onclick = () => {
    if (index > 0) open(index - 1);
  };
  el('hand').onclick = () => {
    const step = index === 2 && elapsed >= 5 ? 3 : manualSteps[index];
    switchView('menu');
    window.handbookMenu(step < 0 ? 'manual' : 'step', step);
  };
  el('showCover').onclick = cover;
  el('back').onclick = el('cover').onclick = el('finish').onclick = contents;
  el('restart').onclick = () => start(0, true);
  document.addEventListener('keydown', (event) => {
    if (view === 'menu' || event.isComposing) return;
    if (event.key === 'Escape') return closeGuide();
    if (
      view !== 'photos' ||
      event.target.closest('input,button') ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey
    )
      return;
    if (event.code === 'Space') {
      event.preventDefault();
      if (!event.repeat) play(!playing);
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      scrub(elapsed + (event.key === 'ArrowRight' ? 2 : -2));
    }
  });
  function refresh() {
    if (view === 'cover') cover();
    if (view === 'photos') {
      mountScene();
      updateControls();
      paint();
    }
  }
  NotePair.onChange(() => {
    labels();
    fit();
    refresh();
  });
  reduced.addEventListener('change', refresh);
  window.addEventListener('resize', fit);
  window.handbookTour = { start };
  labels();
  fit();
  let seen = false;
  try {
    seen = localStorage.getItem(seenKey) === '1';
  } catch {
    /* 目录始终可由封面进入。 */
  }
  if (!seen) cover();
})();
