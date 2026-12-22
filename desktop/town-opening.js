// 在编辑器和涂鸦板等脚本之前接住动作，只负责纸面。正式状态仍由 town-boot.js 在末尾读取。
const townOpening = (() => {
  const card = document.body;
  const api = window.doubearTown;
  if (new URLSearchParams(location.search).get('note') || !api?.onMotion) {
    card.removeAttribute('data-town-start');
    return null;
  }
  const root = document.getElementById('townLoading');
  const unavailable = document.getElementById('townUnavailable');
  unavailable.querySelector('button').onclick = () => api.hide();
  let loading, stalled, closing = false, reset = false, session = 0;
  function stopLoading() {
    clearTimeout(stalled);
    loading?.finish();
    loading = null;
    unavailable.hidden = true;
  }
  function failed() {
    if (!card.hasAttribute('data-town-wait') || closing) return;
    stopLoading();
    unavailable.hidden = false;
  }
  function painted(next) {
    // 身份还在读取时的空快照不是空白手账。已知账号即使没有记录也不等网络刷新。
    if (next.accountEditable === false && !next.needsLogin && !next.error && !next.items.length && !next.stickers?.length) return;
    if (!card.hasAttribute('data-town-wait')) return;
    stopLoading();
    card.removeAttribute('data-town-wait');
  }
  NotePair.onChange(() => loading?.localize());
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  let motionFeel = { openMs: 300, closeMs: 190, fromScale: 0.42 };
  api.feel?.().then(next => { if (next?.window) motionFeel = next.window; }, () => {});
  let cardMotion = null, openTimer = 0, motionSeq = 0;
  const settle = visible => {
    cardMotion?.cancel(); cardMotion = null;
    card.style.opacity = visible ? '' : '0';
    card.style.transformOrigin = ''; card.style.willChange = '';
  };
  // 原点（小熊在窗口里的位置）离窗口太远时收一收，免得缩小时整张飞出窗口外看不见。
  const aim = origin => {
    if (!origin) return '50% 100%';
    const w = innerWidth, h = innerHeight;
    const x = Math.max(-0.3 * w, Math.min(1.3 * w, origin.x)), y = Math.max(-0.3 * h, Math.min(1.3 * h, origin.y));
    return `${Math.round(x)}px ${Math.round(y)}px`;
  };
  const play = (frames, ms, origin, after) => {
    cardMotion?.cancel();
    card.style.transformOrigin = aim(origin); card.style.willChange = 'transform, opacity';
    const run = card.animate(frames, { duration: ms, easing: 'linear', fill: 'forwards' }); // 每段的快慢写在关键帧上
    cardMotion = run;
    run.finished.then(() => { if (cardMotion === run) after(); }, () => {});
  };
  // 首次 CSS 到此才交棒，避免 ready-to-show 先把全尺寸手账闪出来。
  card.classList.add('town');
  card.setAttribute('data-town-wait', '');
  settle(false);
  card.removeAttribute('data-town-start');
  api.onMotion(({ kind, origin, delay = 0, interrupted = false, startedAt, sentAt } = {}) => {
    if (kind === 'resume' && motionSeq) return;
    const seq = ++motionSeq;
    clearTimeout(openTimer);
    closing = kind === 'close';
    if (kind === 'reset') {
      session++;
      reset = true;
      stopLoading();
      card.setAttribute('data-town-wait', '');
      settle(false);
      return;
    }
    const { openMs, closeMs, fromScale: s } = motionFeel;
    // 反向操作从屏幕上这一帧接着走，不能先闪回全尺寸或空白。
    const current = () => {
      const style = getComputedStyle(card);
      return { opacity: Number(style.opacity), transform: style.transform };
    };
    if (closing) {
      stopLoading();
      if (calm.matches) { settle(false); return; }
      if (!cardMotion && card.style.opacity === '0') return;
      if (cardMotion) {
        play([{ ...current(), easing: 'ease-in' }, { opacity: 0, transform: `scale(${s}) rotate(2deg)` }],
          closeMs, origin, () => settle(false));
        return;
      }
      play([
        { ...current(), easing: 'cubic-bezier(.45, 0, .85, .55)' },
        { opacity: 0.85, transform: `scale(${(1 + s) / 2}) rotate(1deg)`, offset: 0.55, easing: 'cubic-bezier(.4, 0, 1, 1)' },
        { opacity: 0, transform: `scale(${s}) rotate(2deg)` },
      ], closeMs, origin, () => settle(false));
      return;
    }
    reset = false;
    if (card.hasAttribute('data-town-wait') && !loading && unavailable.hidden) {
      loading = paperLoading(root, startedAt ?? Date.now());
      loading.wait(() => NotePair.t('board.opening'));
      // 只结束等待提示，不猜测空手账；迟到的有效快照仍能直接接上。
      stalled = setTimeout(failed, 8000);
    }
    if (calm.matches || kind === 'resume') { settle(true); return; }
    if (interrupted && cardMotion) {
      play([{ ...current(), easing: 'ease-out' }, { opacity: 1, transform: 'none' }],
        closeMs, origin, () => settle(true));
      return;
    }
    settle(false);
    // 首帧已就绪，只补小熊转身尚未走完的一拍。
    const start = () => {
      if (seq !== motionSeq) return;
      play([
        { opacity: 0, transform: `scale(${s}) rotate(-2deg)`, easing: 'ease-out' },
        { opacity: 1, transform: `scale(${s + (1 - s) * 0.45}) rotate(-1deg)`, offset: 0.2, easing: 'cubic-bezier(.2, .75, .35, 1)' },
        { opacity: 1, transform: 'scale(1.012) rotate(.2deg)', offset: 0.72, easing: 'ease-in-out' },
        { opacity: 1, transform: 'none' },
      ], openMs, origin, () => settle(true));
    };
    // 预加载接住动作后，脚本解析经过的时间也属于这一拍。
    const remaining = delay - Math.max(0, Date.now() - (sentAt ?? Date.now()));
    if (remaining > 0) openTimer = setTimeout(start, remaining);
    else start();
  });
  document.addEventListener('visibilitychange', () => {
    // 繁忙时实际 hide 可能早于动画尾帧。最小化、失焦不改变打开意图。
    if (closing && document.visibilityState === 'hidden') settle(false);
  });
  // 切号前未返回的初读回执不能揭开下个账号的遮罩。
  return { painted, failed, get session() { return reset ? null : session; } };
})();
