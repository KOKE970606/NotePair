// 复制签跟着便利贴保存。样例和旧日只可点签，只有今天的原件能改签。
(() => {
  'use strict';
  NotePair.add('copySign', {
    whole: ['复制整张便利贴的文字，含收起的要点', 'Copy the entire note, including folded details'],
    add: ['添加复制签', 'Add copy tab'],
    label: ['复制', 'Copy'],
    edit: ['复制签改名', 'Rename copy tab'],
    remove: ['取下复制签', 'Remove copy tab'],
    unchanged: ['复制签没改好，请检查字数或稍后再试。', 'Couldn’t change the copy tab. Check the length or try again.'],
    text: ['复制签上的文字', 'Copy tab label'],
    keys: ['回车保存，Esc 取消', 'Enter to save, Esc to cancel'],
    confirm: ['确认改名', 'Confirm label'],
    empty: ['这张纸还空着', 'Empty note'],
    copied: ['已复制', 'Copied'],
    error: ['复制失败', 'Copy failed'],
    retry: ['复制失败，请选中文字后按 Ctrl+C。', 'Couldn’t copy. Select the text and press Ctrl+C.'],
  });
  const word = key => NotePair.t('copySign.' + key);
  const twin = '<svg viewBox="0 0 28 28" aria-hidden="true"><path d="M3.2 9.3 18 8.8 18.6 24 3.8 24.4Z"/><path d="m9 6 .1-2.3 15.3-.5.4 15.1-3.5.2M8 14l5-.1M8 18l6-.2"/></svg>';
  const tick = '<svg viewBox="0 0 22 22" aria-hidden="true"><path d="m3.2 10.9 5.1 5.9 10.3-12"/></svg>';
  const writable = entry => entry.instance.canEdit && state.paperExtras !== false;

  function append(entry, entries) {
    if (!entry.instance.copySign) {
      entries.push(['copySignAdd', word('add'), () => {
        if (!change(entry, word('label'))) return;
        const strip = entry.node.querySelector('.copy-sign-strip');
        strip.classList.add('just-added');
        strip.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
        setTimeout(() => strip.classList.remove('just-added'), 3700);
      }]);
    } else {
      entries.push(['copySignEdit', word('edit'), () => rename(entry)]);
      entries.push(['copySignRemove', word('remove'), () => change(entry, '')]);
    }
    // 菜单展开后才有尺寸。靠纸面下缘时往上挪，别把最后几项和撕纸挡住。
    if (!floatId) queueMicrotask(() => {
      if (!entry.node.classList.contains('menu-open')) return;
      const menu = entry.node.querySelector('.more-menu');
      menu.style.top = '';
      const rect = menu.getBoundingClientRect();
      const view = viewport.getBoundingClientRect();
      const up = Math.min(rect.bottom - view.bottom + 10, rect.top - view.top - 9);
      if (up > 0) menu.style.top = (26 - up) + 'px';
    });
  }

  function change(entry, name) {
    if (!entry.node.isConnected || !writable(entry)) return false;
    if (!entry.instance.setCopySign(name)) {
      announce(() => word('unchanged'));
      return false;
    }
    sync(entry);
    return true;
  }

  function rename(entry) {
    const { node, instance } = entry;
    const strip = node.querySelector('.copy-sign-strip');
    if (!strip || !writable(entry)) return;
    const before = instance.copySign;
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'copy-sign-name';
    input.autocomplete = 'off';
    input.maxLength = Math.max(before.length, NotePair.locale === 'en' ? 20 : 10);
    input.value = before;
    input.dataset.msg = 'copySign.text:aria-label copySign.keys:title';
    input.setAttribute('aria-label', word('text'));
    input.title = word('keys');
    const commit = document.createElement('button');
    commit.type = 'button';
    commit.className = 'copy-sign-done';
    commit.dataset.msg = 'copySign.confirm:aria-label';
    commit.setAttribute('aria-label', word('confirm'));
    commit.innerHTML = tick;
    const controls = document.createElement('div');
    controls.className = 'copy-sign-form';
    controls.append(input, commit);
    strip.replaceWith(controls);
    let editing = true;
    function finish(save, focus) {
      if (!editing || !controls.isConnected) return;
      editing = false;
      controls.replaceWith(strip);
      const name = input.value.trim();
      if (save && name && name !== before && instance.copySign === before) change(entry, name);
      if (focus) node.querySelector('.copy-sign')?.focus({ preventScroll: true });
    }
    controls.addEventListener('focusout', event => {
      if (!controls.contains(event.relatedTarget)) finish(true, false);
    });
    controls.addEventListener('keydown', event => {
      event.stopPropagation();
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key !== 'Enter' && event.key !== 'Escape') return;
      event.preventDefault();
      finish(event.key === 'Enter', true);
    });
    commit.addEventListener('click', () => finish(true, true));
    input.focus();
    input.select();
  }

  // 签名与编辑权限不变时保留原按钮，避免手账同步打断输入或复制反馈。
  function sync(entry) {
    const name = entry.instance.copySign;
    const editable = writable(entry);
    if (entry.signName === name && entry.signEditable === editable) return;
    entry.signName = name;
    entry.signEditable = editable;
    paint(entry, name, editable, entry.copyText);
  }

  function paint(entry, name, editable, read) {
    const { node } = entry;
    node.querySelector(':scope > .copy-sign-strip,:scope > .copy-sign-form')?.remove();
    node.classList.toggle('has-copy-sign', !!name);
    if (!name) return;
    const strip = document.createElement('div');
    strip.className = 'copy-sign-strip';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'copy-sign';
    button.dataset.msg = 'copySign.whole:title';
    button.title = word('whole');
    button.setAttribute('aria-live', 'polite');
    button.setAttribute('aria-atomic', 'true');
    const label = document.createElement('span');
    button.innerHTML = twin + tick;
    label.textContent = name;
    button.append(label);
    let waiting = false, timer;
    function reset() {
      clearTimeout(timer);
      button.removeAttribute('data-copied');
      button.style.removeProperty('width');
      label.textContent = name;
    }
    function flash(ok, message) {
      if (!button.isConnected) return;
      button.style.width = Math.max(button.offsetWidth, ok ? 112 : 135) + 'px';
      button.dataset.copied = String(ok);
      label.textContent = message;
      timer = setTimeout(reset, ok ? 1550 : 2400);
    }
    button.addEventListener('click', async event => {
      event.stopPropagation();
      if (waiting) return;
      closeMenus();
      reset();
      waiting = true;
      try {
        const text = read();
        if (!text.trim()) {
          flash(false, word('empty'));
          return;
        }
        if (await api.copyText(text) !== true) throw new Error();
        flash(true, word('copied'));
      } catch {
        flash(false, word('error'));
        if (button.isConnected && editable) announce(() => word('retry'));
      } finally {
        waiting = false;
      }
    });
    if (editable) {
      const pen = document.createElement('button');
      pen.type = 'button';
      pen.className = 'copy-sign-pen';
      pen.dataset.msg = 'copySign.edit:aria-label copySign.edit:title';
      pen.title = word('edit');
      pen.setAttribute('aria-label', pen.title);
      pen.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 16.5 16.5 4l3.2 3.1L7 19.7l-4 1Z" fill="#ffe398"/><path d="m14.5 6 3.1 3.1M11.2 19.8l9.3-.4"/></svg>';
      pen.addEventListener('click', event => {
        event.stopPropagation();
        closeMenus();
        rename(entry);
      });
      strip.append(pen);
    }
    strip.append(button);
    node.append(strip);
  }

  function example(entry, name) {
    paint(entry, name, false, () => entry.instance.copyText());
  }
  window.firstCopySigns = { append, sync, example };
})();
