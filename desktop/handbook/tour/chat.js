// 共用对话时间线。只展示手册内置对白，不连接外部助手。
(() => {
  window.handbookChapters = {};
  const msg = (key) => NotePair.t('photos.' + key);
  const paths = {
    plus: 'M12 5v14M5 12h14',
    mic: 'M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0zM5 10v1a7 7 0 0 0 14 0v-1M12 18v4',
    up: 'M12 20V4m-7 7 7-7 7 7',
    min: 'M4 12h16',
    max: 'M6 4h12q2 0 2 2v12q0 2-2 2H6q-2 0-2-2V6q0-2 2-2',
    close: 'M5 5l14 14M5 19 19 5',
    tick: 'M4 12l5 5L20 6',
    wait: 'M20 12a8 8 0 1 1-8-8',
    copy: 'M10 8h9q2 0 2 2v9q0 2-2 2h-9q-2 0-2-2v-9q0-2 2-2zM15 5q0-2-2-2H5q-2 0-2 2v8q0 2 2 2',
    settings: 'M3 7h4m4 0h10M3 17h10m4 0h4M7 7a2 2 0 1 0 4 0 2 2 0 1 0-4 0M13 17a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
  };
  const svg = (key) => '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="' + paths[key] + '"/></svg>';
  const clamp = (n) => Math.min(1, Math.max(0, n));
  const ease = (n) => 1 - (1 - clamp(n)) ** 3;

  function promptBubble(text, attachments) {
    const block = document.createElement('div');
    block.className = 'cx-msg cx-ask';
    if (attachments) {
      const photos = document.createElement('div');
      photos.className = 'cx-photos';
      ['portrait', 'views'].forEach((name, i) => {
        const image = document.createElement('div');
        image.className = 'ref-image ' + name;
        image.setAttribute('role', 'img');
        image.setAttribute('aria-label', attachments[i]);
        photos.append(image);
      });
      block.append(photos);
    }
    const bubble = document.createElement('div');
    bubble.className = 'cx-bubble';
    bubble.textContent = text;
    const button = document.createElement('button');
    button.className = 'cx-copy';
    button.type = 'button';
    button.title = msg('copy');
    button.setAttribute('aria-label', button.title);
    button.innerHTML = svg('copy');
    let reset;
    button.onclick = async (e) => {
      e.stopPropagation();
      const copied = await copyPrompt(text);
      button.dataset.note = copied ? msg('copied') : msg('failed');
      clearTimeout(reset);
      reset = setTimeout(() => delete button.dataset.note, 1300);
    };
    bubble.append(button);
    block.append(bubble);
    return block;
  }

  async function copyPrompt(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // 离线页面可能没有 Clipboard API，只复制当前示例里的用户话术。
      const focused = document.activeElement;
      const field = document.createElement('textarea');
      field.style.cssText = 'position:fixed;left:-10000px;top:0;opacity:0';
      field.value = text;
      document.body.append(field);
      field.select();
      try {
        return document.execCommand('copy');
      } catch {
        return false;
      } finally {
        field.remove();
        focused?.focus({ preventScroll: true });
      }
    }
  }

  function answerBubble(reply, extra) {
    const node = document.createElement('div');
    node.className = 'cx-msg cx-answer';
    // 原话中的换行使用固定分隔符，其余内容按纯文本处理。
    reply.split('<br>').forEach((line, i) => {
      if (i) node.append(document.createElement('br'));
      node.append(line);
    });
    if (extra?.labels) {
      const tags = document.createElement('div');
      tags.className = 'cx-tags';
      const colors = ['#70a7d7', '#ac8cd0', '#74b89d', '#e4a264'];
      extra.labels.forEach((label, i) => {
        const item = document.createElement('span');
        item.style.setProperty('--cx-color', colors[i]);
        item.textContent = label;
        tags.append(item);
      });
      node.append(tags, extra.confirm);
    }
    return node;
  }

  function dialogue(story) {
    const entries = [];
    story.turns.forEach(([, sent, end, ask, working, finished, reply], i) => {
      const extra = story.chatExtras?.[i];
      entries.push({ start: sent, node: promptBubble(ask, extra?.attachments) });
      const node = document.createElement('div');
      node.className = 'cx-msg cx-action';
      node.innerHTML = svg('wait') + '<span></span>';
      const icon = node.querySelector('svg'),
        path = icon.querySelector('path'),
        label = node.querySelector('span');
      label.textContent = finished;
      let previous;
      entries.push({
        node,
        start: extra?.start ?? sent + 0.16,
        draw(t, age, reduced) {
          const done = t >= end;
          if (done !== previous) {
            previous = done;
            node.toggleAttribute('data-done', done);
            path.setAttribute('d', paths[done ? 'tick' : 'wait']);
            label.textContent = done ? finished : working;
          }
          icon.style.transform = done || reduced ? 'none' : 'rotate(' + age * 340 + 'deg)';
        },
      });
      entries.push({ start: end, node: answerBubble(reply, extra) });
    });
    return entries;
  }

  window.mountHandbookChat = (root, story) => {
    root.innerHTML =
      '<div class="cx-head"><strong>Codex</strong><span class="cx-title"></span><span class="cx-tools">' +
      svg('min') +
      svg('max') +
      svg('close') +
      '</span></div>' +
      '<div class="cx-history"><div class="cx-track"></div></div>' +
      '<div aria-hidden="true" class="cx-compose"><div class="cx-type"></div><div class="cx-controls">' +
      svg('plus') +
      svg('settings') +
      svg('mic') +
      '<div class="cx-send">' +
      svg('up') +
      '</div></div></div>';
    root.querySelector('.cx-title').textContent = story.title;
    const history = root.querySelector('.cx-history'),
      composer = root.querySelector('.cx-compose'),
      input = root.querySelector('.cx-type');
    history.onscroll = () => history.toggleAttribute('data-scrolled', history.scrollTop > 2);
    const placeholder = msg('placeholder');
    const entries = dialogue(story);
    root.querySelector('.cx-track').append(...entries.map((entry) => entry.node));
    // 首次显示后一次测量所有气泡。拖动时间轴时直接从传入的时间恢复历史和输入框。
    let measured = false,
      oldTime,
      oldReduced;
    return (t, reduced) => {
      if (oldTime === t && oldReduced === reduced) return;
      if (!measured) {
        if (!root.offsetWidth) return;
        for (const entry of entries) entry.bottom = entry.node.offsetTop + entry.node.offsetHeight + 22;
        measured = true;
      }
      oldTime = t;
      oldReduced = reduced;
      const draft = story.turns.find(([from, to]) => t >= from && t < to);
      let value = placeholder;
      if (draft) {
        const [from, to, , text] = draft;
        const fraction = clamp((t - from) / Math.max(0.01, to - from - 0.13));
        value = reduced ? text : text.slice(0, Math.max(1, Math.ceil(text.length * fraction)));
      }
      if (input.textContent !== value) {
        input.textContent = value;
        input.toggleAttribute('data-writing', !!draft);
        history.style.bottom = root.clientHeight - composer.offsetTop + 3 + 'px';
      }
      let top = 0;
      const viewHeight = history.clientHeight;
      entries.forEach(({ node, start, draw, bottom }, i) => {
        node.style.display = t < start ? 'none' : '';
        if (t < start) return;
        const age = t - start,
          alpha = reduced || !i ? 1 : ease(age / 0.24);
        node.style.opacity = alpha;
        node.style.transform = 'translateY(' + 6 * (1 - alpha) + 'px)';
        draw?.(t, age, reduced);
        top += (Math.max(0, bottom - viewHeight) - top) * (reduced ? 1 : ease(age / 0.3));
      });
      if (Math.abs(history.scrollTop - top) > 0.5) history.scrollTop = top;
    };
  };
})();
