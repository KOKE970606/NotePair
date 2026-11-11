/* M1：本地交互样例。图文只在独立样例文件保存，不调用日记或模型接口。 */
const api = window.stickyM1;
const COLORS = ['#fff0ad', '#f8dce1', '#dfead6', '#e4dff3', '#dcecf4'];
const params = new URLSearchParams(location.search);
const floatId = params.get('note');
const town = params.get('town') === '1' && !floatId;
const board = document.getElementById('board');
const viewport = document.getElementById('viewport');
const status = document.getElementById('status');
let state = null;
let selected = null;
let pendingFocus = null;
let lastDeletedPhoto = null;
let photoSettingsId = null;
let photoCardModule;
const composingPhotoInputs = new Set();
const pendingImages = new Map();
let gesture = null;
let saveMessageTimer;
const nodes = new Map();
const imageOK = src => /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(src || '');
if (floatId) document.body.classList.add('floating');
if (town) {
  document.body.classList.add('town');
  document.title = '豆豆小镇';
  document.querySelector('.brand').firstChild.textContent = '豆豆小镇 ';
  document.getElementById('townScene').hidden = false;
  document.getElementById('townCalendar').onclick = () => api.calendar();
}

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
  pendingFocus = id;
  const editor = nodes.get(id)?.querySelector('.editor');
  if (!editor || editor.contentEditable !== 'true') return;
  pendingFocus = null;
  select(id); editor.focus();
  const line = editor.querySelector('p[data-line]');
  if (line && !editor.contains(getSelection()?.anchorNode)) {
    getSelection()?.collapse(line, line.childNodes.length);
  }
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
    if (item.formal && item.kind === 'photo') {
      for (const [label, run] of [
        ['原图', () => showOriginal(item.id)],
        ['相纸', () => showPhotoSettings(item.id)],
      ]) {
        const action = document.createElement('button');
        action.type = 'button'; action.textContent = label; action.onclick = run; tools.append(action);
      }
    }
    const button = document.createElement('button'); button.className = 'delete'; button.textContent = '×';
    button.setAttribute('aria-label', item.kind === 'photo' ? '删除相纸' : '删除便利贴');
    button.onclick = () => {
      if (item.formal && item.kind === 'photo') {
        lastDeletedPhoto = item.id;
        document.getElementById('restorePhoto').hidden = false;
      }
      api.remove(item.id);
    };
    tools.append(button);
  }
  tools.addEventListener('pointerdown', event => event.stopPropagation());
  return tools;
}
// 正式贴：每贴一个编辑器实例，规则来自旧 write.js；撤销栈按贴隔离。
const formalEditors = new Map();
let formalEditorModule;
async function mountFormalEditor(node, item, editor, photosLayer) {
  let createNoteEditor;
  try {
    ({ createNoteEditor } = await (formalEditorModule ??= import('./note-editor.js')));
  } catch {
    announce('便利贴编辑器没有加载，请重开窗口');
    return;
  }
  const latest = state?.items.find(row => row.id === item.id);
  if (!editor.isConnected || !latest) return;
  const lineMenu = ensureLineMenu();
  const instance = createNoteEditor({
    draft: editor,
    menu: lineMenu,
    initialBody: latest.body ?? latest.html ?? '',
    initialVersion: latest.formatVersion,
    editable: () => editor.contentEditable === 'true',
    save: (body) => api.patch({ id: item.id, body }),
    onStatus: (text) => announce(text),
  });
  const entry = { instance, editor, node, photosLayer, id: item.id };
  formalEditors.set(item.id, entry);
  node._formal = entry;
  photosLayer.style.left = '22px';
  photosLayer.style.right = '22px';
  photosLayer.style.top = '24px';
  photosLayer.style.bottom = '9px';
  photosLayer.style.pointerEvents = 'none';
  editor.style.position = 'relative';
  editor.style.zIndex = '2';
  editor.style.pointerEvents = 'auto';
  editor.addEventListener('compositionstart', () => api.composition({ id: item.id, active: true }));
  editor.addEventListener('compositionend', () => api.composition({ id: item.id, active: false }));
  editor.addEventListener('paste', (event) => {
    if (editor.contentEditable !== 'true') return;
    const files = [...(event.clipboardData?.files || [])].filter(file => file.type.startsWith('image/'));
    if (!files.length) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    stageImages(item.id, () => attachImagesToNote(item.id, files));
  }, true);
  // 贴内拖入图片：属于这张贴（2B 接线）。
  editor.addEventListener('dragover', (event) => {
    if (editor.contentEditable !== 'true') return;
    if (![...(event.dataTransfer?.files || [])].some((f) => f.type.startsWith('image/'))) return;
    event.preventDefault();
    event.stopPropagation();
    node.classList.add('drop-target');
  });
  editor.addEventListener('dragleave', () => node.classList.remove('drop-target'));
  editor.addEventListener('drop', (event) => {
    const files = [...(event.dataTransfer?.files || [])].filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;
    event.preventDefault();
    event.stopPropagation();
    node.classList.remove('drop-target');
    stageImages(item.id, () => attachImagesToNote(item.id, files));
  });
  editor.addEventListener('dblclick', (event) => event.stopPropagation());
  syncFormalEntry(latest);
  if (pendingFocus === item.id) focusEditor(item.id);
}
function ensureLineMenu() {
  let menu = document.getElementById('lineMenu');
  if (menu) return menu;
  menu = document.createElement('div');
  menu.id = 'lineMenu';
  menu.className = 'line-menu';
  menu.hidden = true;
  menu.setAttribute('role', 'menu');
  menu.innerHTML = ['check:勾选', 'ol:序号', 'ul:要点', 'hl:马克笔', 'unhl:取消马克笔', 'head:设为标题']
    .map((pair) => { const [act, text] = pair.split(':'); return `<button type="button" data-act="${act}" role="menuitem">${text}</button>`; })
    .join('');
  document.body.append(menu);
  return menu;
}
function syncFormalEntry(item) {
  const entry = formalEditors.get(item.id);
  if (!entry || !entry.editor.isConnected) return;
  // 浮窗里这张贴正是可编辑的那一份；只有框内的半隐藏占位才只读。
  const detachedHere = !floatId && state.detached.includes(item.id);
  entry.editor.contentEditable = String(state.editable && !isHistory() && !detachedHere);
  // 正在输入的贴由编辑器自己守住 DOM；这里只同步记录。
  entry.instance.sync(item.body ?? '', item.formatVersion);
  // 重开、回收或浮窗打开后，都从已保存的引用重画贴内图。
  void renderNoteImages(item.id);
}
document.addEventListener('keydown', (event) => {
  if (!(event.ctrlKey || event.metaKey) || event.isComposing) return;
  const host = document.activeElement?.closest?.('.note[data-id]');
  const entry = host && formalEditors.get(host.dataset.id);
  if (!entry) return;
  const key = event.key.toLowerCase();
  if (key !== 'z' && key !== 'y') return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (key === 'z' && !event.shiftKey) entry.instance.undo();
  else entry.instance.redo();
}, true);

function isFormalNote() { return state?.storage === 'notes'; }
function stageImages(id, job) {
  pendingImages.set(id, (pendingImages.get(id) || 0) + 1);
  void job().catch(() => announce('图片未能保存，请重试')).finally(() => {
    const remaining = pendingImages.get(id) - 1;
    if (remaining) pendingImages.set(id, remaining);
    else pendingImages.delete(id);
  });
}
function readFileBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.onerror = () => reject(new Error('图片没有读成功'));
    reader.readAsDataURL(file);
  });
}
/** 把图片放进这张贴：原图先落本机，拿到回执后写进该贴 v2 正文。 */
async function attachImagesToNote(noteId, files) {
  const entry = formalEditors.get(noteId);
  const item = state?.items.find((row) => row.id === noteId);
  if (!entry || !item) return;
  for (const file of files) {
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)) { announce('只支持 PNG、JPEG、WebP 或 GIF'); continue; }
    if (file.size > 8 * 1024 * 1024) { announce('这张图超过 8 MB，没有放进去'); continue; }
    announce('图片保存中…');
    let data;
    try { data = await readFileBase64(file); } catch (error) { announce(error.message); continue; }
    const assetId = (crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`);
    const staged = await api.uploadImage({ assetId, noteId, workDate: item.day, name: file.name || 'image.png', mime: file.type, data, placement: { x: 18, y: 18, width: 180, height: 220 } });
    if (!staged?.ok) { announce(`图片没有放进去：${staged?.error || '未知原因'}`); continue; }
    // 引用写进正文，图片随贴保存、拖出和回收。
    const offset = entry.instance.images.length * 24;
    const images = [...entry.instance.images, { assetId, x: 14 + offset, y: 14 + offset, width: 180, height: 220, size: 100, rot: 0, frame: '', tapeLayout: 'top', tapeCount: 1, labelDate: '', labelText: '' }];
    entry.instance.setImages(images);
    void renderNoteImages(noteId);
    announce('图片已放进这张贴');
  }
}
/** 同一贴的一次重画完整提交，过期读图结果不能改动新画面。 */
async function renderNoteImages(noteId) {
  const entry = formalEditors.get(noteId);
  if (!entry) return;
  const layer = entry.photosLayer;
  const images = entry.instance.images;
  const key = JSON.stringify(images.map(({ assetId, x, y, width, height }) => [assetId, x, y, width, height]));
  const previous = entry.imageRender;
  if (previous?.key === key) {
    if (previous.pending) { previous.refresh = true; return; }
    if (previous.complete) return;
  }
  const render = { key, pending: true, complete: false, refresh: false };
  entry.imageRender = render;
  const sources = await Promise.all(images.map(({ assetId }) => api.readImage(assetId).catch(() => '')));
  if (formalEditors.get(noteId) !== entry || entry.imageRender !== render || !layer.isConnected) return;
  const next = document.createDocumentFragment();
  images.forEach((image, index) => {
    if (!sources[index]) return;
    const img = document.createElement('img');
    img.src = sources[index];
    img.dataset.assetId = image.assetId;
    img.alt = '贴内图片';
    img.style.cssText = `position:absolute;left:${image.x}px;top:${image.y}px;width:${image.width}px;height:${image.height}px;object-fit:cover;border-radius:2px;`;
    next.append(img);
  });
  layer.replaceChildren(next);
  render.pending = false;
  render.complete = sources.every(Boolean);
  if (!render.complete && render.refresh) void renderNoteImages(noteId);
}
/**
 * 画板独立相纸：原图先落本机，回执后由正式资源列表画到画板；
 * 上传在后台继续，断网也不影响显示与摆放。
 */
async function addIndependentPhoto(files, point) {
  for (const file of files) {
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)) { announce('只支持 PNG、JPEG、WebP 或 GIF'); continue; }
    if (file.size > 8 * 1024 * 1024) { announce('这张图超过 8 MB，没有放进去'); continue; }
    announce('图片保存中…');
    let data;
    try { data = await readFileBase64(file); } catch (error) { announce(error.message); continue; }
    const assetId = (crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`);
    const staged = await api.uploadImage({ assetId, noteId: null, workDate: state.today, name: file.name || 'image.png', mime: file.type, data, placement: { x: point.x, y: point.y, width: 240, height: 260, frame: 'sage-tape' } });
    if (!staged?.ok) { announce(`图片没有放进去：${staged?.error || '未知原因'}`); continue; }
    announce('图片已放好，正在保存到主机');
    const next = await api.get();
    if (next) render(next);
  }
}

function createNode(item) {
  const node = document.createElement('section'); node.className = `note${item.kind === 'photo' ? ' photo' : ''}`; node.dataset.id = item.id;
  const grip = document.createElement('div'); grip.className = 'grip'; grip.title = '从这里拖动，移出窗口可放到桌面'; grip.setAttribute('aria-label', '移动便利贴');
  if (item.kind === 'note' && !item.formal) {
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
  } else if (item.kind === 'note') {
    // 正式贴：正文按旧 write.js 的行结构渲染，图片放进独立图层。
    const photos = document.createElement('div'); photos.className = 'note-photos';
    const editor = document.createElement('div'); editor.className = 'draft editor'; editor.contentEditable = 'false'; editor.spellcheck = false;
    editor.setAttribute('role', 'textbox'); editor.setAttribute('aria-multiline', 'true'); editor.setAttribute('aria-label', '便利贴内容');
    node.append(photos, editor);
    void mountFormalEditor(node, item, editor, photos);
  } else {
    if (item.formal) {
      node.classList.add('formal-photo');
      const face = document.createElement('div');
      face.className = 'photo-card-face';
      node.append(face);
      node.addEventListener('dblclick', event => {
        if (!event.target.closest('input,button')) void showOriginal(item.id);
      });
    } else {
      const image = document.createElement('img'); image.className = 'photo-image'; image.alt = '独立图片'; image.draggable = false; node.append(image);
    }
  }
  node.append(grip, toolsFor(item));
  const away = document.createElement('span'); away.className = 'away'; away.textContent = '↗ 在桌面'; node.append(away);
  if (!floatId) {
    const controls = item.formal && item.kind === 'photo'
      ? [['resize-x', '调整相纸宽度'], ['resize-y', '调整相纸高度'], ['resize', '调整相纸大小'], ['rotate', '旋转相纸']]
      : [['resize', '改变纸张大小']];
    for (const [kind, label] of controls) {
      const handle = document.createElement('button');
      handle.type = 'button';
      handle.className = kind === 'rotate' ? 'photo-rotate' : `resize ${kind}`;
      handle.title = label;
      handle.setAttribute('aria-label', label);
      if (kind === 'rotate') handle.textContent = '↻';
      handle.addEventListener('pointerdown', event => beginGesture(event, item.id, kind, handle));
      if (item.formal && item.kind === 'photo') handle.addEventListener('keydown', event => {
        const steps = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -1, ArrowDown: 1 };
        if (!Object.hasOwn(steps, event.key) || !state.editable) return;
        const current = state.items.find(row => row.id === item.id);
        if (!current) return;
        const delta = steps[event.key] * (event.shiftKey ? 24 : 8);
        const patch = {};
        if (kind === 'rotate') patch.rot = wrapRotation(current.placement.rot + delta);
        if (kind === 'resize' || kind === 'resize-x') patch.width = current.width + delta;
        if (kind === 'resize' || kind === 'resize-y') patch.height = current.height + delta;
        event.preventDefault();
        api.patch({ id: item.id, ...patch });
      });
      node.append(handle);
    }
  }
  node.addEventListener('pointerdown', event => {
    if (state.detached.includes(item.id) && !floatId) { api.reveal(item.id); return; }
    if (!isHistory()) select(item.id);
    event.stopPropagation();
  });
  grip.addEventListener('pointerdown', event => beginGesture(event, item.id, 'move', grip));
  return node;
}

async function showOriginal(id) {
  const src = state.items.find(item => item.id === id)?.src || await api.readImage(id);
  if (!src) { announce('原图暂时无法打开'); return; }
  const dialog = document.getElementById('originalPhoto');
  dialog.querySelector('img').src = src;
  if (!dialog.open) dialog.showModal();
}

function showPhotoSettings(id) {
  const item = state?.items.find(row => row.id === id);
  if (!item?.placement || !state.editable || isHistory()) return;
  const dialog = document.getElementById('photoSettings');
  photoSettingsId = id;
  for (const control of dialog.querySelectorAll('select, input')) {
    control.value = String(item.placement[control.name]);
  }
  if (!dialog.open) dialog.showModal();
}

function wrapRotation(value) {
  return ((value + 180) % 360 + 360) % 360 - 180;
}

function renderPhoto(item, node) {
  const face = node.querySelector('.photo-card-face');
  const { frame, tapeLayout, tapeCount, rot, size } = item.placement;
  const key = JSON.stringify([frame, tapeLayout, tapeCount]);
  if (gesture?.id !== item.id || gesture.kind !== 'rotate') {
    face.style.transform = `rotate(${rot}deg) scale(${size / 100})`;
  }
  if (face.dataset.style === key) {
    const image = face.querySelector('.photo-image');
    if (image && image.getAttribute('src') !== (item.src || null)) {
      if (item.src) image.src = item.src; else image.removeAttribute('src');
    }
    for (const [name, value] of [['date', item.placement.labelDate], ['caption', item.placement.labelText]]) {
      const input = face.querySelector(`.polaroid__${name}`);
      if (input) {
        input.readOnly = !state.editable || isHistory();
        if (input !== document.activeElement) input.value = value;
      }
    }
    return;
  }
  face.dataset.style = key;
  void (photoCardModule ??= import('./photo-card.js')).then(({ makeCardContent }) => {
    const latest = state.items.find(row => row.id === item.id);
    if (!latest || !face.isConnected || face.dataset.style !== key) return;
    face.replaceChildren();
    face.classList.toggle('has-frame', !!frame);
    const image = makeCardContent(face, latest.placement, () => latest.src || '',
      patch => api.patch({ id: item.id, ...patch }), () => {});
    if (!latest.src) image.removeAttribute('src');
    image.classList.add('photo-image');
    image.alt = '独立相纸';
    for (const input of face.querySelectorAll('input')) {
      input.addEventListener('compositionstart', () => {
        composingPhotoInputs.add(input);
        api.composition({ id: item.id, active: true });
      });
      input.addEventListener('compositionend', () => {
        composingPhotoInputs.delete(input);
        api.composition({ id: item.id, active: false });
      });
    }
    renderPhoto(latest, node);
  }).catch(() => announce('相纸样式未能加载'));
}
function beginGesture(event, id, kind, handle) {
  if (event.button !== 0 || isHistory() || state.detached.includes(id) && !floatId) return;
  if (pendingImages.has(id)) { announce('图片正在保存，请稍等'); return; }
  event.preventDefault(); event.stopPropagation(); select(id);
  const item = state.items.find(item => item.id === id);
  const rect = nodes.get(id).getBoundingClientRect();
  const centerX = rect.x + rect.width / 2;
  const centerY = rect.y + rect.height / 2;
  gesture = {
    id, kind, startX: event.screenX, startY: event.screenY, original: { ...item },
    x: event.clientX - rect.x, y: event.clientY - rect.y, centerX, centerY,
    angle: Math.atan2(event.clientY - centerY, event.clientX - centerX),
    started: false, handle, pointerId: event.pointerId,
  };
  handle.setPointerCapture(event.pointerId);
}
document.addEventListener('pointermove', event => {
  if (!gesture) return;
  const dx = event.screenX - gesture.startX; const dy = event.screenY - gesture.startY;
  if (!gesture.started && Math.hypot(dx, dy) < 5) return;
  if (!gesture.started) {
    gesture.started = true;
    if (gesture.kind === 'move' && gesture.original.kind === 'note') api.dragStart({ id: gesture.id, x: gesture.x, y: gesture.y });
  }
  const node = nodes.get(gesture.id);
  if (gesture.kind === 'rotate') {
    const angle = Math.atan2(event.clientY - gesture.centerY, event.clientX - gesture.centerX);
    gesture.rotation = wrapRotation(gesture.original.placement.rot + (angle - gesture.angle) * 180 / Math.PI);
    node.querySelector('.photo-card-face').style.transform = `rotate(${gesture.rotation}deg) scale(${gesture.original.placement.size / 100})`;
  } else if (gesture.kind.startsWith('resize')) {
    const photo = gesture.original.kind === 'photo' && gesture.original.formal;
    if (gesture.kind !== 'resize-y') node.style.width = `${Math.max(photo ? 80 : 220, Math.min(photo ? 2000 : 760, gesture.original.width + dx))}px`;
    if (gesture.kind !== 'resize-x') node.style.height = `${Math.max(photo ? 80 : 180, Math.min(photo ? 2000 : 940, gesture.original.height + dy))}px`;
  } else if (!floatId && !state.detached.includes(gesture.id)) {
    node.style.left = `${Math.max(0, gesture.original.x + dx)}px`; node.style.top = `${Math.max(8, gesture.original.y + dy)}px`;
  }
});
function endGesture() {
  if (!gesture) return;
  const current = gesture; gesture = null;
  if (current.started && nodes.has(current.id)) {
    const node = nodes.get(current.id);
    if (current.kind === 'rotate') api.patch({ id: current.id, rot: current.rotation });
    else if (current.kind.startsWith('resize')) {
      const patch = { id: current.id };
      if (current.kind !== 'resize-y') patch.width = parseFloat(node.style.width);
      if (current.kind !== 'resize-x') patch.height = parseFloat(node.style.height);
      api.patch(patch);
    }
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
  const previousError = town && state?.needsLogin && state.error ? '请先登录小镇' : state?.error;
  state = next;
  if (previousDay && next.today !== previousDay) announce('新的一天，昨天的碎片已经收好');
  document.body.classList.toggle('is-history', isHistory());
  const visible = next.items.filter(item => floatId ? item.id === floatId : item.day === next.viewDate);
  const live = new Set(visible.map(item => item.id));
  for (const [id, node] of nodes) {
    if (live.has(id)) continue;
    formalEditors.get(id)?.instance.dispose();
    formalEditors.delete(id);
    node.remove();
    nodes.delete(id);
  }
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
    if (editor && item.formal) {
      syncFormalEntry(item);
    } else if (editor) {
      const editable = !detached && !isHistory(); editor.contentEditable = String(editable);
      const html = safeHTML(item.html);
      if (editor !== document.activeElement && editor.innerHTML !== html) editor.innerHTML = html;
    } else if (item.kind === 'photo') {
      if (item.formal) { renderPhoto(item, node); continue; }
      const image = node.querySelector('.photo-image');
      if (image && image.getAttribute('src') !== (item.src || null)) {
        if (item.src) image.src = item.src;
        else image.removeAttribute('src');
      }
    }
    for (const dot of node.querySelectorAll('.swatch')) dot.setAttribute('aria-pressed', String(dot.dataset.color === item.color));
  }
  if (!floatId) {
    const width = Math.max(viewport.clientWidth, ...visible.map(item => item.x + item.width + 55));
    const height = Math.max(viewport.clientHeight, ...visible.map(item => item.y + item.height + 55));
    board.style.width = `${width}px`; board.style.height = `${height}px`;
    // 正式记录下不写“M1 体验”，避免把同一窗口误认成样例。
    const label = town ? '' : next.storage === 'notes' ? ' · 正式' : '　/　M1 体验';
    document.getElementById('dayLabel').textContent = `${next.viewDate}${isHistory() ? ' · 原始碎片' : ' · 今天'}${label}`;
    const readOnly = isHistory() || (town && !next.editable);
    document.getElementById('add').disabled = readOnly; document.getElementById('addPhoto').disabled = readOnly;
    document.getElementById('empty').hidden = visible.length > 0 || readOnly;
    if (town) {
      const login = document.getElementById('exit');
      login.hidden = !next.needsLogin && !next.accountName;
      const signedIn = next.accountName && !next.needsLogin;
      login.textContent = signedIn ? '退出登录' : '登录';
      login.title = signedIn ? `当前账号：${next.accountName}` : '登录小镇';
      document.getElementById('townCalendar').disabled = !next.accountName || !!next.needsLogin;
      document.getElementById('hint').textContent = '双击空白建贴 · 图片可以放入贴内或独立摆放';
    }
    const dates = document.getElementById('historyDates'); dates.replaceChildren();
    for (const date of [next.today, ...next.historyDates]) {
      const button = document.createElement('button'); button.textContent = date === next.today ? '回到今天' : date;
      button.onclick = () => {
        if (pendingImages.size) { announce('图片正在保存，请稍等'); return; }
        api.view(date); document.getElementById('historyPanel').hidden = true; selected = null; viewport.scrollTo(0, 0);
      };
      dates.append(button);
    }
  }
  if (next.error) status.textContent = town && next.needsLogin ? '请先登录小镇' : next.error;
  else if (previousError && status.textContent === previousError) status.textContent = '';
}

async function addNote(point) {
  if (!state || (town && !state.editable)) return;
  try {
    const count = state.items.filter(item => item.day === state.today).length;
    const item = await api.add(point || { x: viewport.scrollLeft + 55 + count % 4 * 36, y: viewport.scrollTop + 48 + count % 4 * 30 });
    if (!item) return;
    render(await api.get()); focusEditor(item.id);
  } catch (error) { announce(error.message); }
}
document.getElementById('add').onclick = () => addNote();
document.getElementById('emptyAdd').onclick = () => addNote();
document.getElementById('hide').onclick = () => api.hide();
document.getElementById('exit').onclick = () => api.exit();
document.getElementById('history').onclick = () => { const panel = document.getElementById('historyPanel'); panel.hidden = !panel.hidden; };
document.getElementById('addPhoto').onclick = () => document.getElementById('files').click();
document.getElementById('files').onchange = event => {
  const files = [...event.target.files];
  event.target.value = '';
  const point = { x: viewport.scrollLeft + 80, y: viewport.scrollTop + 70 };
  if (isFormalNote()) stageImages('board', () => addIndependentPhoto(files, point));
  else void addImages(files, null, point);
};
board.addEventListener('pointerdown', () => { select(null); document.getElementById('historyPanel').hidden = true; });
board.addEventListener('dblclick', event => {
  if (!town || event.target !== board || !state?.editable) return;
  const rect = board.getBoundingClientRect();
  void addNote({ x: Math.max(0, event.clientX - rect.left), y: Math.max(0, event.clientY - rect.top) });
});
board.addEventListener('dragover', event => { if (!isHistory()) event.preventDefault(); });
board.addEventListener('drop', event => {
  event.preventDefault(); if (isHistory() || floatId) return;
  const rect = board.getBoundingClientRect();
  const files = [...event.dataTransfer.files];
  const point = { x: Math.max(0, event.clientX - rect.x), y: Math.max(8, event.clientY - rect.y) };
  if (isFormalNote()) stageImages('board', () => addIndependentPhoto(files, point));
  else void addImages(files, null, point);
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') { endGesture(); select(null); document.activeElement?.blur(); document.getElementById('historyPanel').hidden = true; }
  // 整贴删除仅在框内按钮发生；Delete/Backspace 始终留给正文编辑。
});
api.onState(render);
api.onFocus(id => focusEditor(id));
api.onNotice(announce);
api.onFlushRequest(token => {
  const ready = !pendingImages.size && ![...composingPhotoInputs].some(input => input.isConnected)
    && [...formalEditors.values()].every(({ instance }) => instance.flush());
  api.flushReady(token, ready);
});
document.getElementById('restorePhoto').onclick = () => {
  if (lastDeletedPhoto) api.restorePhoto(lastDeletedPhoto);
  lastDeletedPhoto = null;
  document.getElementById('restorePhoto').hidden = true;
};
document.getElementById('photoSettings').addEventListener('change', event => {
  const control = event.target;
  if (!photoSettingsId || !state?.editable || !['frame', 'tapeLayout', 'tapeCount', 'rot'].includes(control.name)) return;
  const value = ['tapeCount', 'rot'].includes(control.name) ? Number(control.value) : control.value;
  api.patch({ id: photoSettingsId, [control.name]: value });
});
document.getElementById('photoSettings').addEventListener('close', () => { photoSettingsId = null; });
api.get().then(next => { render(next); if (floatId) select(floatId); });
