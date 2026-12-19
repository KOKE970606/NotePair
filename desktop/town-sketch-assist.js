// 小熊只读这一张草图的文字与连线。预览后再决定是否落笔。
const sketchAssist = (() => {
  const dialog = document.getElementById('sketchAssist');
  const part = name => document.getElementById('assist' + name);
  const prompt = part('Prompt'), graph = part('Graph'), message = part('Status');
  const go = part('Go'), back = part('Back'), close = dialog.querySelector('form button');
  const changed = '原图或日期变了，请重新打开草图再试';
  let active;

  function edit() {
    active.result = null;
    message.textContent = '';
    graph.replaceChildren();
    graph.hidden = back.hidden = true;
    prompt.hidden = false;
    go.textContent = '请小熊画一版';
    prompt.focus();
  }
  function showPreview(job, result) {
    const title = document.createElement('strong');
    title.textContent = parseSketchBody(result.frame.body).title;
    const svg = mountSketchEditor(document.createElement('div'), { ...result.frame, id: 'preview-' + result.token }, true);
    graph.replaceChildren(title, svg);
    graph.hidden = back.hidden = false;
    prompt.hidden = true;
    const { x, y, width, height } = svg.querySelector('.sketch-viewport').getBBox();
    svg.setAttribute('viewBox', [x - 18, y - 26, width + 36, height + 52].join(' '));
    go.textContent = result.inPlace ? '画在这张纸上' : '放到今天的新草图';
    message.textContent = '';
    job.result = result;
  }
  function current(job) {
    return active === job && dialog.open && state?.accountEditable && state.accountName === job.owner &&
      state.today === job.today && sketchEditors.get(job.id) === job.editor && job.editor.assistBody() === job.body;
  }
  async function generate(job) {
    if (state.solo && !state.aiReady) {
      message.textContent = '请先在小镇右上角的「配置 AI」里选好模型。';
      return;
    }
    const instruction = prompt.value.trim();
    if (!job.hasWords && !instruction) {
      message.textContent = '写几句想法，小熊会根据文字和连线画图。';
      return;
    }
    const result = await api.sketchAssist({ id: job.id, body: job.body, prompt: instruction });
    if (!current(job)) return;
    if (!result?.ok) { message.textContent = result?.error || '暂时没能整理出来，请再试一次'; return; }
    showPreview(job, result);
  }
  async function place(job) {
    const result = await api.sketchPlace({ token: job.result.token });
    if (active !== job) return;
    if (!result?.ok) { message.textContent = result?.error || '没能放到今天，请再试一次'; return; }
    if (result.inPlace && !job.editor.takeFrame(job.body, job.result.frame.body)) {
      message.textContent = '纸上有了新内容，请重新整理';
      return;
    }
    dialog.close();
    if (result.inPlace) { select(job.id); return; }
    if (result.status === 'unsaved') { announce('未能暂存，请查看今天的画板'); return; }
    if (floatId || isHistory()) { announce('新草图已放到今天'); return; }
    render(await api.get());
    nodes.get(result.id)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    focusEditor(result.id);
  }
  go.onclick = async () => {
    const job = active;
    if (!job || job.busy) return;
    if (!current(job)) { message.textContent = changed; return; }
    job.busy = true;
    job.placing = !!job.result;
    go.disabled = prompt.disabled = true;
    back.disabled = close.disabled = job.placing;
    message.textContent = job.placing ? '正在放到今天…' : '小熊正在整理…';
    try {
      if (job.placing) await place(job);
      else await generate(job);
    } catch {
      if (active === job) message.textContent = '没能完成这次整理，请再试一次';
    } finally {
      job.busy = job.placing = false;
      if (active === job && dialog.open) {
        back.disabled = close.disabled = go.disabled = prompt.disabled = false;
        if (!current(job)) {
          message.textContent = state?.accountEditable ? changed : '请重新登录';
          go.disabled = true;
        } else if (job.result) go.focus();
        else prompt.focus();
      }
    }
  };
  back.onclick = edit;
  dialog.addEventListener('keydown', event => event.stopPropagation());
  dialog.addEventListener('cancel', event => { if (active?.placing) event.preventDefault(); });
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    active = null;
    prompt.value = '';
    graph.replaceChildren();
  });
  function open(id) {
    const editor = sketchEditors.get(id);
    if (dialog.open || !editor || !state?.accountEditable) return;
    if (!editor.flush()) { announce('请先写完这一笔'); return; }
    const body = editor.assistBody(), paper = parseSketchBody(body);
    const hasWords = paper.title !== '草图纸' || paper.shapes.some(s => s.text?.trim()) || paper.edges.some(e => e.label?.trim());
    active = { id, editor, body, hasWords, owner: state.accountName, today: state.today };
    prompt.value = '';
    go.disabled = back.disabled = prompt.disabled = close.disabled = false;
    dialog.showModal();
    edit();
  }
  function sync() {
    if (!active || !dialog.open) return;
    if (!state.accountEditable || state.accountName !== active.owner) {
      dialog.close();
    } else if (!active.placing && !current(active)) {
      message.textContent = changed;
      go.disabled = true;
    }
  }
  return { open, sync };
})();
