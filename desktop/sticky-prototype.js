/* M1：本地交互样例。图文只在独立样例文件保存，不调用日记或模型接口。 */
const api = window.stickyM1;
const COLORS = ['#fff0ad', '#f8dce1', '#dfead6', '#e4dff3', '#dcecf4'];
const floatId = new URLSearchParams(location.search).get('note');
const board = document.getElementById('board');
const viewport = document.getElementById('viewport');
const status = document.getElementById('status');
let state = null;
let selected = null;
let gesture = null;
let saveMessageTimer;
const nodes = new Map();
const imageOK = src => /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(src || '');
if (floatId) document.body.classList.add('floating');

// 所有载入内容重建为纯文本、换行和受限的本地图片，不执行存储中的 HTML。
function safeHTML(value) {
  const parsed = new DOMParser().parseFromString(String(value), 'text/html');
  const target = document.createElement('div');
  function walk(source, dest) {
    for (const child of source.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) dest.append(document.createTextNode(child.textContent));
      else if (child.nodeType === Node.ELEMENT_NODE) {
        if (['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'SVG'].includes(child.tagName)) continue;
        if (child.tagName === 'BR') dest.append(document.createElement('br'));
        else if (child.tagName === 'IMG') {
          if (imageOK(child.getAttribute('src'))) {
            const img = document.createElement('img'); img.src = child.getAttribute('src'); img.alt = '贴入的图片'; dest.append(img);
          }
        } else if (['P', 'DIV'].includes(child.tagName)) {
          const div = document.createElement('div'); walk(child, div); dest.append(div);
        } else walk(child, dest);
      }
    }
  }
  walk(parsed.body, target);
  return target.innerHTML;
}
function announce(message) {
  status.textContent = message;
  clearTimeout(saveMessageTimer);
  saveMessageTimer = setTimeout(() => { if (!state?.error) status.textContent = ''; }, 3200);
}
function isHistory() { return state && state.viewDate !== state.today && !floatId; }
function select(id) {
  selected = id;
  for (const [key, node] of nodes) node.classList.toggle('is-selected', key === id);
}
function saveEditor(id, editor) { api.patch({ id, html: safeHTML(editor.innerHTML) }); }
function focusEditor(id) {
  const editor = nodes.get(id)?.querySelector('.editor');
  if (!editor || editor.contentEditable !== 'true') return;
  select(id); editor.focus();
}
function insert(editor, node) {
  editor.focus();
  const sel = window.getSelection();
  const range = sel?.rangeCount && editor.contains(sel.getRangeAt(0).commonAncestorContainer) ? sel.getRangeAt(0) : document.createRange();
  if (!editor.contains(range.commonAncestorContainer)) { range.selectNodeContents(editor); range.collapse(false); }
  range.deleteContents(); range.insertNode(node); range.setStartAfter(node); range.collapse(true);
  sel.removeAllRanges(); sel.addRange(range);
}
async function readImage(file) {
  if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)) throw new Error('可以贴 PNG、JPEG、WebP 或 GIF 图片');
  if (file.size > 5_000_000) throw new Error('这张图片超过样例的 5 MB 上限');
  return new Promise((resolve, reject) => {
    const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(new Error('图片没有读成功')); reader.readAsDataURL(file);
  });
}
async function addImages(files, editor, point) {
  try {
    for (const file of files) {
      const src = await readImage(file);
      if (editor) {
        if (editor.contentEditable !== 'true' || !editor.isConnected) break;
        const img = document.createElement('img'); img.src = src; img.alt = '贴入的图片';
        insert(editor, img); insert(editor, document.createElement('br'));
        saveEditor(editor.closest('.note').dataset.id, editor);
      } else {
        const image = new Image(); image.src = src; await image.decode();
        const width = Math.min(330, Math.max(220, image.width));
        await api.add({ kind: 'photo', src, width, height: Math.max(180, Math.min(450, width * image.height / image.width + 25)), ...point });
      }
    }
  } catch (error) { announce(error.message); }
}
function toolsFor(item) {
  const tools = document.createElement('div'); tools.className = 'tools';
  if (floatId) {
    const button = document.createElement('button'); button.className = 'recycle'; button.textContent = '↙ 回收'; button.title = '收回主窗口，内容继续保留';
    button.onclick = () => api.recycle(item.id); tools.append(button);
  } else {
    if (item.kind === 'note') for (const [index, color] of COLORS.entries()) {
      const dot = document.createElement('button'); dot.className = 'swatch'; dot.style.setProperty('--swatch', color); dot.dataset.color = color;
      dot.title = ['浅黄', '浅粉', '浅绿', '浅紫', '浅蓝'][index]; dot.setAttribute('aria-label', `改为${dot.title}`);
      dot.onclick = () => api.patch({ id: item.id, color }); tools.append(dot);
    }
    const button = document.createElement('button'); button.className = 'delete'; button.textContent = '×'; button.title = '删除这张样例'; button.setAttribute('aria-label', '删除这张样例');
    button.onclick = () => api.remove(item.id); tools.append(button);
  }
  tools.addEventListener('pointerdown', event => event.stopPropagation());
  return tools;
}
function createNode(item) {
  const node = document.createElement('section'); node.className = `note${item.kind === 'photo' ? ' photo' : ''}`; node.dataset.id = item.id;
  const grip = document.createElement('div'); grip.className = 'grip'; grip.title = '从这里拖动，移出窗口可放到桌面'; grip.setAttribute('aria-label', '移动便利贴');
  if (item.kind === 'note') {
    const editor = document.createElement('div'); editor.className = 'editor'; editor.contentEditable = 'true'; editor.spellcheck = false;
    editor.setAttribute('role', 'textbox'); editor.setAttribute('aria-multiline', 'true'); editor.setAttribute('aria-label', '便利贴内容');
    editor.innerHTML = safeHTML(item.html);
    editor.addEventListener('input', () => saveEditor(item.id, editor));
    editor.addEventListener('compositionstart', () => api.composition({ id: item.id, active: true }));
    editor.addEventListener('compositionend', () => { saveEditor(item.id, editor); api.composition({ id: item.id, active: false }); });
    editor.addEventListener('paste', event => {
      if (editor.contentEditable !== 'true') return;
      event.preventDefault();
      const images = [...event.clipboardData.files].filter(file => file.type.startsWith('image/'));
      if (images.length) void addImages(images, editor);
      else { insert(editor, document.createTextNode(event.clipboardData.getData('text/plain'))); saveEditor(item.id, editor); }
    });
    editor.addEventListener('dragover', event => { if (!isHistory()) { event.preventDefault(); node.classList.add('drop-target'); } });
    editor.addEventListener('dragleave', () => node.classList.remove('drop-target'));
    editor.addEventListener('drop', event => {
      event.preventDefault(); event.stopPropagation(); node.classList.remove('drop-target');
      if (editor.contentEditable === 'true') void addImages([...event.dataTransfer.files], editor);
    });
    node.append(editor);
  } else {
    const image = document.createElement('img'); image.className = 'photo-image'; image.src = item.src; image.alt = '独立图片'; image.draggable = false; node.append(image);
  }
  node.append(grip, toolsFor(item));
  const away = document.createElement('span'); away.className = 'away'; away.textContent = '↗ 在桌面'; node.append(away);
  if (!floatId) {
    const handle = document.createElement('div'); handle.className = 'resize'; handle.title = '改变纸张大小'; node.append(handle);
    handle.addEventListener('pointerdown', event => beginGesture(event, item.id, 'resize', handle));
  }
  node.addEventListener('pointerdown', event => {
    if (state.detached.includes(item.id) && !floatId) { api.reveal(item.id); return; }
    if (!isHistory()) select(item.id);
    event.stopPropagation();
  });
  grip.addEventListener('pointerdown', event => beginGesture(event, item.id, 'move', grip));
  return node;
}
function beginGesture(event, id, kind, handle) {
  if (event.button !== 0 || isHistory() || state.detached.includes(id) && !floatId) return;
  event.preventDefault(); event.stopPropagation(); select(id);
  const item = state.items.find(item => item.id === id);
  const rect = nodes.get(id).getBoundingClientRect();
  gesture = { id, kind, startX: event.screenX, startY: event.screenY, original: { ...item }, x: event.clientX - rect.x, y: event.clientY - rect.y, started: false, handle, pointerId: event.pointerId };
  handle.setPointerCapture(event.pointerId);
}
document.addEventListener('pointermove', event => {
  if (!gesture) return;
  const dx = event.screenX - gesture.startX; const dy = event.screenY - gesture.startY;
  if (!gesture.started && Math.hypot(dx, dy) < 5) return;
  if (!gesture.started) {
    gesture.started = true;
    if (gesture.kind === 'move') api.dragStart({ id: gesture.id, x: gesture.x, y: gesture.y });
  }
  const node = nodes.get(gesture.id);
  if (gesture.kind === 'resize') {
    node.style.width = `${Math.max(220, Math.min(760, gesture.original.width + dx))}px`;
    node.style.height = `${Math.max(180, Math.min(940, gesture.original.height + dy))}px`;
  } else if (!floatId && !state.detached.includes(gesture.id)) {
    node.style.left = `${Math.max(0, gesture.original.x + dx)}px`; node.style.top = `${Math.max(8, gesture.original.y + dy)}px`;
  }
});
function endGesture() {
  if (!gesture) return;
  const current = gesture; gesture = null;
  if (current.started) {
    const node = nodes.get(current.id);
    if (current.kind === 'resize') api.patch({ id: current.id, width: parseFloat(node.style.width), height: parseFloat(node.style.height) });
    else {
      if (!floatId && !state.detached.includes(current.id)) api.patch({ id: current.id, x: parseFloat(node.style.left), y: parseFloat(node.style.top) });
      api.dragEnd();
    }
  }
  try { current.handle.releasePointerCapture(current.pointerId); } catch { /* 已释放 */ }
}
document.addEventListener('pointerup', endGesture);
document.addEventListener('pointercancel', endGesture);
document.addEventListener('lostpointercapture', endGesture);

function render(next) {
  if (!next) return;
  const previousDay = state?.today;
  state = next;
  if (previousDay && next.today !== previousDay) announce('新的一天，昨天的碎片已经收好');
  document.body.classList.toggle('is-history', isHistory());
  const visible = next.items.filter(item => floatId ? item.id === floatId : item.day === next.viewDate);
  const live = new Set(visible.map(item => item.id));
  for (const [id, node] of nodes) if (!live.has(id)) { node.remove(); nodes.delete(id); }
  for (const item of visible) {
    let node = nodes.get(item.id);
    if (!node) { node = createNode(item); nodes.set(item.id, node); board.append(node); }
    node.style.setProperty('--paper', item.color);
    const detached = next.detached.includes(item.id) && !floatId;
    node.classList.toggle('is-detached', detached);
    node.classList.toggle('is-selected', item.id === selected && !detached);
    if (gesture?.id !== item.id || detached) {
      node.style.left = `${item.x}px`; node.style.top = `${item.y}px`; node.style.width = `${item.width}px`; node.style.height = `${item.height}px`;
    }
    const editor = node.querySelector('.editor');
    if (editor) {
      const editable = !detached && !isHistory(); editor.contentEditable = String(editable);
      const html = safeHTML(item.html);
      if (editor !== document.activeElement && editor.innerHTML !== html) editor.innerHTML = html;
    }
    for (const dot of node.querySelectorAll('.swatch')) dot.setAttribute('aria-pressed', String(dot.dataset.color === item.color));
  }
  if (!floatId) {
    const width = Math.max(viewport.clientWidth, ...visible.map(item => item.x + item.width + 55));
    const height = Math.max(viewport.clientHeight, ...visible.map(item => item.y + item.height + 55));
    board.style.width = `${width}px`; board.style.height = `${height}px`;
    document.getElementById('dayLabel').textContent = `${next.viewDate}${isHistory() ? ' · 原始碎片' : ' · 今天'}　/　M1 体验`;
    document.getElementById('add').disabled = isHistory(); document.getElementById('addPhoto').disabled = isHistory();
    document.getElementById('empty').hidden = visible.length > 0 || isHistory();
    const dates = document.getElementById('historyDates'); dates.replaceChildren();
    for (const date of [next.today, ...next.historyDates]) {
      const button = document.createElement('button'); button.textContent = date === next.today ? '回到今天' : date;
      button.onclick = () => { api.view(date); document.getElementById('historyPanel').hidden = true; selected = null; viewport.scrollTo(0, 0); };
      dates.append(button);
    }
  }
  if (next.error) status.textContent = next.error;
}

async function addNote() {
  try {
    const count = state.items.filter(item => item.day === state.today).length;
    const item = await api.add({ x: viewport.scrollLeft + 55 + count % 4 * 36, y: viewport.scrollTop + 48 + count % 4 * 30 });
    if (!item) return;
    render(await api.get()); focusEditor(item.id);
  } catch (error) { announce(error.message); }
}
document.getElementById('add').onclick = addNote;
document.getElementById('emptyAdd').onclick = addNote;
document.getElementById('hide').onclick = () => api.hide();
document.getElementById('exit').onclick = () => api.exit();
document.getElementById('history').onclick = () => { const panel = document.getElementById('historyPanel'); panel.hidden = !panel.hidden; };
document.getElementById('addPhoto').onclick = () => document.getElementById('files').click();
document.getElementById('files').onchange = event => { void addImages([...event.target.files], null, { x: viewport.scrollLeft + 80, y: viewport.scrollTop + 70 }); event.target.value = ''; };
board.addEventListener('pointerdown', () => { select(null); document.getElementById('historyPanel').hidden = true; });
board.addEventListener('dragover', event => { if (!isHistory()) event.preventDefault(); });
board.addEventListener('drop', event => {
  event.preventDefault(); if (isHistory() || floatId) return;
  const rect = board.getBoundingClientRect();
  void addImages([...event.dataTransfer.files], null, { x: Math.max(0, event.clientX - rect.x), y: Math.max(8, event.clientY - rect.y) });
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') { endGesture(); select(null); document.activeElement?.blur(); document.getElementById('historyPanel').hidden = true; }
  // 整贴删除仅在框内按钮发生；Delete/Backspace 始终留给正文编辑。
});
api.onState(render);
api.onFocus(id => focusEditor(id));
api.get().then(next => { render(next); if (floatId) select(floatId); });
