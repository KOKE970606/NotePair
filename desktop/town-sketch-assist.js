// 小熊模板册。只在本机按主机和账号收藏，普通照片仍归原板。
const sketchAssist = (() => {
  const dialog = document.getElementById('sketchAssist');
  const find = selector => dialog.querySelector(selector);
  const tabs = dialog.querySelectorAll('[data-page]');
  const graph = find('#assistGraph'), footer = find('footer'), status = find('#assistStatus');
  const pages = { daily: find('#templateDaily'), grid: find('#templateGrid'),
    mine: find('#templateMine'), preview: find('#templatePreview') };
  const close = find('form button');
  const names = { schedule: '日程表', week: '周计划', list: '分类清单', ledger: '随手记账',
    journal: '日记回顾', cards: '灵感卡片', quadrant: '四象限', flow: '流程图' };
  // 仅给目录缩略图试写。点开后展示将要铺到板上的空模板。
  const examples = {
    schedule: ['吃早餐', '图书馆还书', '吃午饭', '去看展', '散散步', '整理书包'],
    week: ['去游泳', '还书', '烤面包', '给花浇水', '看画展', '去野餐', '逛花市', '买明信片'],
    list: ['饭团和水果', '野餐垫', '明天的天气'], ledger: ['零花钱 50 元', '买花 12 元'],
    journal: ['沿着小巷慢慢走。', '雨后的空气真好。', '转角开了一家面包店。'],
    cards: ['旧书市集', '柠檬饼干', '坐轮渡看日落', '公园的树'],
    quadrant: ['交还借书', '整理照片', '取快递', '挑选花盆'],
  };
  const changed = '涂鸦板有了变化，请重新打开模板册';
  const unreadable = '暂时读不到这台电脑的收藏，请检查存储权限。';
  const unwritable = '没能保存这次改动，请检查本机空间和写入权限。';
  let active, serial = 0;

  function element(parent, tag, text = '', className = '') {
    const node = document.createElement(tag);
    node.textContent = text;
    node.className = className;
    parent.append(node);
    return node;
  }

  function button(parent, label, click, className) {
    const node = element(parent, 'button', label, className);
    node.type = 'button';
    node.onclick = click;
    return node;
  }

  function source(id) {
    const editor = sketchEditors.get(id);
    const item = state?.items?.find(row => row.id === id);
    if (dialog.open || !editor || !item || !state.accountEditable) return null;
    if (!editor.flush()) { announce('请先写完这一笔'); return null; }
    const body = editor.assistBody();
    return { editor, item: { ...item, body }, scope: state.templateScope, owner: state.accountName,
      today: state.today, day: state.viewDate };
  }

  function sameAccount(job) {
    return state?.accountEditable && state.accountName === job.owner && state.templateScope === job.scope;
  }

  function current(job) {
    return sameAccount(job) && state.today === job.today && state.viewDate === job.day &&
      sketchEditors.get(job.item.id) === job.editor && job.editor.assistBody() === job.item.body;
  }

  function key(job) {
    return job.scope && sameAccount(job) ? 'doubear.doodle-templates.v1.' + job.scope : null;
  }

  function readBook(job) {
    const partition = key(job);
    if (!partition) return null;
    try {
      const rows = JSON.parse(localStorage.getItem(partition) ?? '[]');
      if (Array.isArray(rows) && rows.every(row => row?.kind === 'favorite' && typeof row.title === 'string' &&
          typeof row.body === 'string' && Number.isFinite(row.width) && Number.isFinite(row.height))) return rows;
    } catch { /* 存储不可用时，日常和分区仍可照常使用。 */ }
    return null;
  }

  function writeBook(job, rows) {
    const partition = key(job);
    if (!partition) return false;
    try { localStorage.setItem(partition, JSON.stringify(rows)); return true; }
    catch { return false; }
  }

  function favorite(id) {
    const job = source(id);
    if (!job) return;
    const { body, width, height } = job.item;
    const sheet = parseSketchBody(body);
    const hasPhotos = sheet.shapes.some(s => s?.kind === 'image');
    const spec = DoodleTemplates.favorite(body, width, height);
    if (!spec) {
      if (hasPhotos && !sheet.strokes.length && sheet.shapes.every(s => s?.kind === 'image')) {
        announce('只有照片的涂鸦板暂时不能收藏');
      } else if (!sheet.shapes.length && !sheet.edges.length && !sheet.strokes.length) {
        announce('先在板上写点什么，再收藏为模板');
      } else announce('暂时没能收藏这张涂鸦板');
      return;
    }
    const rows = readBook(job);
    if (!rows) { announce(unreadable); return; }
    const exists = rows.some(row => row.body === spec.body && row.width === spec.width && row.height === spec.height);
    if (!exists && !writeBook(job, [spec, ...rows])) { announce(unwritable); return; }
    const message = exists ? '这张板已在「我的模板」里' : '已收藏到本机的「我的模板」';
    announce(hasPhotos ? message + '，不含照片和与照片相连的线。' : message);
  }

  function remove(spec) {
    // 浮窗和大画板可能同时开着，各次移除先重读，不能按旧序号删除。
    const rows = readBook(active);
    if (!rows) { status.textContent = unreadable; return; }
    const kept = rows.filter(row => row.body !== spec.body || row.width !== spec.width || row.height !== spec.height);
    if (kept.length < rows.length && !writeBook(active, kept)) { status.textContent = unwritable; return; }
    page('mine');
  }

  function demo(spec, body, width) {
    if (!examples[spec.kind]) return body;
    const sheet = JSON.parse(body);
    let i = 0;
    for (const shape of sheet.shapes) if (shape.tplRole === 'add') shape.text = examples[spec.kind][i++] || '';
    return JSON.stringify(DoodleTemplates.reflow(sheet, width));
  }

  // 复用涂鸦板的画笔。每个预览有自己的滤镜编号，不注册编辑器或保存任务。
  function draw(parent, spec, thumbnail) {
    try {
      const width = spec.kind === 'favorite' ? spec.width : thumbnail && spec.kind !== 'grid' ?
        (spec.kind === 'week' ? 820 : 640) : active.width;
      let body = DoodleTemplates.create({ ...spec, day: state.today }, width);
      if (thumbnail) body = demo(spec, body, width);
      const item = { id: 'template-' + (++serial), body, width, height: DoodleTemplates.height(body) };
      const svg = mountSketchEditor(document.createElement('div'), item, true);
      svg.setAttribute('aria-hidden', 'true');
      parent.append(svg);
      const box = svg.querySelector('.sketch-viewport').getBBox();
      if (box.width && box.height) {
        svg.setAttribute('viewBox', [box.x - 22, box.y - 25, box.width + 44, box.height + 50].join(' '));
      }
      return true;
    } catch {
      parent.textContent = '暂时无法预览';
      return false;
    }
  }

  function card(parent, spec, label, defer = false) {
    const choose = button(parent, '', () => spec.kind === 'grid' ? apply(spec) : detail(spec), 'template-card');
    const paper = element(choose, 'span', '', 'template-thumb');
    element(choose, 'span', label);
    if (!defer) draw(paper, spec, true);
    else {
      paper.template = spec;
      active.observer.observe(paper);
    }
  }

  function showMine() {
    const mine = pages.mine;
    mine.replaceChildren();
    const rows = readBook(active);
    if (!rows) { status.textContent = unreadable; return; }
    if (!rows.length) {
      const empty = element(mine, 'div', '', 'template-empty');
      const bear = element(empty, 'img');
      bear.src = '../assets/looseleaf/doodle/stamp-bear.png';
      bear.alt = '';
      element(empty, 'p', '打开涂鸦板的 ⋯，选择「收藏为模板」');
      return;
    }
    const shelf = element(mine, 'div', '', 'template-shelf');
    // 收藏可以包含整板笔迹，只给接近可见区域的作品画缩略图。
    active.observer = new IntersectionObserver((entries, observer) => {
      if (!dialog.open || active?.observer !== observer || !sameAccount(active)) return;
      for (const entry of entries) if (entry.isIntersecting) {
        observer.unobserve(entry.target);
        draw(entry.target, entry.target.template, true);
      }
    }, { root: graph, rootMargin: '180px' });
    rows.forEach((row, i) => card(shelf, row, row.title, i >= 6));
  }

  function confirmRemove(spec) {
    footer.replaceChildren();
    element(footer, 'small', '从模板册移除这张模板？');
    button(footer, '保留', () => detail(spec)).focus();
    button(footer, '确认移除', () => remove(spec), 'template-remove');
  }

  function detail(spec) {
    const origin = active.tab;
    page('preview');
    const paper = element(pages.preview, 'div', '', 'template-paper');
    const drawn = draw(paper, spec, false);
    button(footer, '‹ 返回', () => page(origin));
    if (origin === 'mine') button(footer, '移除', () => confirmRemove(spec), 'template-remove');
    const text = active.blank ? '铺到这张板上' : '铺到新板上';
    const go = button(footer, text, () => apply(spec), 'template-go');
    go.disabled = !drawn;
    go.focus({ preventScroll: true });
  }

  function page(name) {
    active.observer?.disconnect();
    active.observer = null;
    if (name !== 'preview') active.tab = name;
    active.page = name;
    for (const tab of tabs) tab.setAttribute('aria-pressed', tab.dataset.page === active.tab);
    for (const [id, node] of Object.entries(pages)) node.hidden = id !== name;
    status.textContent = '';
    pages.preview.replaceChildren();
    footer.replaceChildren();
    footer.hidden = name !== 'preview';
    if (name === 'daily' && !pages.daily.childElementCount) {
      for (const [kind, label] of Object.entries(names)) card(pages.daily, { kind }, label);
    }
    if (name === 'grid' && !pages.grid.childElementCount) {
      for (let n = 2; n <= 9; n++) {
        const labels = Array.from({ length: n }, (_, i) => '第 ' + (i + 1) + ' 格');
        card(pages.grid, { kind: 'grid', labels }, n + ' 格');
      }
    }
    if (name === 'mine') showMine();
    graph.scrollTop = 0;
  }

  async function apply(spec) {
    const job = active;
    if (job.busy) return;
    if (!current(job)) { status.textContent = changed; return; }
    job.busy = close.disabled = dialog.inert = true;
    status.textContent = '';
    try {
      const applied = await applyDoodleTemplate(job.item, spec);
      if (active !== job) return;
      if (applied) dialog.close();
      else status.textContent = '没能铺好这张模板，请再试一次';
    } catch {
      if (active === job) status.textContent = '没能铺好这张模板，请再试一次';
    } finally {
      if (active === job) job.busy = close.disabled = dialog.inert = false;
    }
  }

  function open(id) {
    const job = source(id);
    if (!job) return;
    active = job;
    const sheet = parseSketchBody(job.item.body);
    job.blank = state.editable && job.day === job.today && !sheet.shapes.length && !sheet.edges.length && !sheet.strokes.length;
    job.width = job.blank ? job.item.width : floatId ? 840 : Math.max(460, Math.min(960, boardWidth() - 52));
    close.disabled = dialog.inert = false;
    dialog.showModal();
    page('daily');
  }

  function sync() {
    if (!active || !dialog.open) return;
    if (!sameAccount(active) || state.today !== active.today || state.viewDate !== active.day) dialog.close();
    else if (!active.busy && !current(active)) status.textContent = changed;
  }

  for (const tab of tabs) tab.onclick = () => page(tab.dataset.page);
  dialog.addEventListener('keydown', event => event.stopPropagation());
  dialog.addEventListener('cancel', event => { if (active?.busy) event.preventDefault(); });
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    active?.observer?.disconnect();
    active = null;
    for (const node of [...Object.values(pages), footer]) node.replaceChildren();
    status.textContent = '';
  });
  window.addEventListener('storage', event => {
    if (active?.tab === 'mine' && dialog.open && !active.busy && event.key === key(active)) page('mine');
  });
  return { open, sync, favorite };
})();
