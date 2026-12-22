// 动画层和实窗只在初次拖出时共用松手时间。翻页、重试从本次请求重新计时。
function paperLoading(root, startedAt) {
  if (startedAt === undefined && typeof location !== 'undefined' && location.search) {
    const value = new URLSearchParams(location.search).get('paperStart');
    if (/^\d+$/.test(value)) startedAt = Number(value);
  }
  let timer, visible = false, read, right, inkStart;
  function write() {
    if (!visible) return;
    const text = read().replace(/…$/, '');
    const message = document.createElement('span');
    message.className = 'paper-loading-message';
    message.textContent = text + '…';
    const ink = document.createElement('span');
    ink.className = 'paper-loading-ink';
    ink.setAttribute('aria-hidden', 'true');
    const offset = Math.max(0, Date.now() - inkStart);
    const letters = [...text];
    const pace = Math.min(67, 560 / letters.length);
    for (const [i, c] of letters.entries()) {
      const letter = document.createElement('span');
      letter.textContent = c;
      letter.style.animationDelay = (i * pace - offset) + 'ms';
      ink.append(letter);
    }
    for (let i = 0; i < 3; i++) {
      const dot = document.createElement('i');
      dot.style.animationDelay = (letters.length * pace + i * 81 - offset) + 'ms';
      ink.append(dot);
    }
    root.dataset.page = String(right);
    root.replaceChildren(message, ink);
  }
  function wait(label, inPage = false) {
    const now = Date.now();
    read = label;
    if (visible && right !== inPage) inkStart = now;
    right = inPage;
    if (visible) return write();
    if (timer !== undefined) return;
    const age = now - startedAt;
    // 首开在纸面展开途中就落笔。翻页、重试和未提供有效起点的调用仍让快请求直接通过。
    inkStart = Number.isSafeInteger(startedAt) && age >= 0 && age <= 10000 ? startedAt + 110 : now + 360;
    startedAt = undefined;
    function reveal() {
      timer = undefined;
      visible = true;
      // 实窗首帧较晚时承接已经展开的纸面，字和墨点也从同一个时刻接着走。
      root.style.animationDelay = Math.min(0, inkStart - Date.now()) + 'ms';
      write();
    }
    if (inkStart <= now) reveal();
    else timer = setTimeout(reveal, inkStart - now);
  }
  function finish() {
    clearTimeout(timer);
    timer = undefined;
    visible = false;
    root.replaceChildren();
  }
  return { wait, finish, localize: write };
}
