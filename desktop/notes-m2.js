/* M2 正式便利贴：每贴独立正文、光标、滚动、撤销/重做与本机暂存状态。 */
const api = window.notesM2;
const COLORS = ['#fff0ad', '#f8dce1', '#dfead6', '#e4dff3', '#dcecf4'];
const COLOR_NAMES = ['浅黄', '浅粉', '浅绿', '浅紫', '浅蓝'];
const board = document.getElementById('board');
const viewport = document.getElementById('viewport');
const status = document.getElementById('status');
const empty = document.getElementById('empty');
const loginGate = document.getElementById('loginGate');
const historyPanel = document.getElementById('historyPanel');
const conflictPanel = document.getElementById('conflictPanel');

let state = null;
let selected = null;
let gesture = null;
let dragged = false;
let announceTimer = null;
let undoState = null;
const nodes = new Map(); // noteId -> 元素与状态
const ui = new Map(); // noteId -> 撤销/重做/光标/滚动
const undoBar = document.getElementById('undoBar');

function announce(message, ms = 3600) {
  status.textContent = message;
  clearTimeout(announceTimer);
  announceTimer = setTimeout(() => {
    if (!state?.error) status.textContent = '';
  }, ms);
}

function statusText(note) {
  if (!note) return '';
  if (note.status === 'conflict') return '版本冲突，本机稿还在';
  if (note.status === 'unsaved') return '本机暂存失败，先别关窗口';
  if (note.syncing) return '正在保存到主机…';
  if (note.status === 'local') return '已暂存到本机，待保存到主机';
  return '已保存到主机';
}

function noteUi(id) {
  let entry = ui.get(id);
  if (!entry) {
    entry = { undo: [], redo: [], caret: 0, scroll: 0, committed: '', timer: null, composing: false };
    ui.set(id, entry);
  }
  return entry;
}

/** 一次输入组（或一次粘贴）结束时记一步撤销，中文组词不会被拆成乱码步骤。 */
function commitStep(id) {
  const entry = noteUi(id);
  const node = nodes.get(id);
  if (!node) return;
  clearTimeout(entry.timer);
  entry.timer = null;
  const current = node.editor.value;
  if (current === entry.committed) return;
  entry.undo.push(entry.committed);
  if (entry.undo.length > 200) entry.undo.shift();
  entry.redo.length = 0;
  entry.committed = current;
}

function applyText(id, text, caret) {
  const node = nodes.get(id);
  if (!node) return;
  const entry = noteUi(id);
  node.editor.value = text;
  entry.committed = text;
  const pos = Math.max(0, Math.min(caret, text.length));
  node.editor.setSelectionRange(pos, pos);
  entry.caret = pos;
  api.edit({ noteId: id, body: text });
}

function undo(id) {
  const entry = noteUi(id);
  const node = nodes.get(id);
  if (!node) return;
  commitStep(id);
  if (!entry.undo.length) return;
  const current = node.editor.value;
  const next = entry.undo.pop();
  entry.redo.push(current);
  applyText(id, next, entry.caret);
}

function redo(id) {
  const entry = noteUi(id);
  const node = nodes.get(id);
  if (!node) return;
  commitStep(id);
  if (!entry.redo.length) return;
  const current = node.editor.value;
  const next = entry.redo.pop();
  entry.undo.push(current);
  applyText(id, next, entry.caret);
}

function noteOf(id) {
  return state?.notes.find((row) => row.noteId === id) || null;
}

function refreshStatus(id) {
  const node = nodes.get(id);
  if (!node) return;
  const note = noteOf(id);
  node.statusText.textContent = statusText(note);
  node.node.dataset.status = note?.status || 'saved';
  node.node.classList.toggle('has-conflict', note?.status === 'conflict');
  node.conflict.hidden = note?.status !== 'conflict';
}

function select(id) {
  selected = id;
  for (const [key, entry] of nodes) entry.node.classList.toggle('is-selected', key === id);
}

function insertPlain(editor, text) {
  const start = editor.selectionStart;
  const end = editor.selectionEnd;
  editor.value = editor.value.slice(0, start) + text + editor.value.slice(end);
  const pos = start + text.length;
  editor.setSelectionRange(pos, pos);
  return pos;
}

function createNode(note) {
  const node = document.createElement('section');
  node.className = 'note';
  node.dataset.id = note.noteId;

  const grip = document.createElement('div');
  grip.className = 'grip';
  grip.title = '从纸的上沿拖动';
  grip.setAttribute('aria-label', '移动便利贴');

  const editor = document.createElement('textarea');
  editor.className = 'editor';
  editor.spellcheck = false;
  editor.value = note.body;
  editor.setAttribute('aria-label', '便利贴内容');

  const statusRow = document.createElement('div');
  statusRow.className = 'note-status';
  const statusTextNode = document.createElement('span');
  statusRow.append(statusTextNode);

  const tools = document.createElement('div');
  tools.className = 'tools';
  for (const [index, color] of COLORS.entries()) {
    const dot = document.createElement('button');
    dot.className = 'swatch';
    dot.style.setProperty('--swatch', color);
    dot.dataset.color = color;
    dot.title = COLOR_NAMES[index];
    dot.setAttribute('aria-label', `改为${COLOR_NAMES[index]}`);
    dot.onclick = () => api.place({ noteId: note.noteId, patch: { color } });
    tools.append(dot);
  }
  const del = document.createElement('button');
  del.className = 'delete';
  del.textContent = '×';
  del.title = '删除这张贴（可撤销）';
  del.setAttribute('aria-label', '删除这张贴');
  del.onclick = () => removeNote(note.noteId);
  tools.append(del);
  tools.addEventListener('pointerdown', (event) => event.stopPropagation());

  const handle = document.createElement('div');
  handle.className = 'resize';
  handle.title = '改变纸张大小';

  const conflict = document.createElement('div');
  conflict.className = 'note-conflict';
  conflict.hidden = true;
  const conflictButton = document.createElement('button');
  conflictButton.textContent = '处理冲突';
  conflictButton.onclick = (event) => {
    event.stopPropagation();
    openConflictPanel(note.noteId);
  };
  conflict.append(conflictButton);

  node.append(editor, grip, statusRow, tools, conflict, handle);

  const entry = noteUi(note.noteId);
  entry.committed = note.body;

  const syncTyping = () => {
    const memo = noteUi(note.noteId);
    memo.caret = editor.selectionStart;
    api.edit({ noteId: note.noteId, body: editor.value });
  };

  editor.addEventListener('focus', () => select(note.noteId));
  editor.addEventListener('input', () => {
    const memo = noteUi(note.noteId);
    memo.caret = editor.selectionStart;
    if (memo.composing) return;
    // 按输入组记录撤销：连续打字合成一步，停顿后才收一步。
    clearTimeout(memo.timer);
    memo.timer = setTimeout(() => commitStep(note.noteId), 600);
    syncTyping();
    announce('已暂存到本机');
  });
  editor.addEventListener('compositionstart', () => {
    noteUi(note.noteId).composing = true;
    api.composing({ noteId: note.noteId, active: true });
  });
  editor.addEventListener('compositionend', () => {
    const memo = noteUi(note.noteId);
    memo.composing = false;
    memo.caret = editor.selectionStart;
    commitStep(note.noteId);
    syncTyping();
    api.composing({ noteId: note.noteId, active: false });
  });
  for (const type of ['keyup', 'click', 'select']) {
    editor.addEventListener(type, () => {
      noteUi(note.noteId).caret = editor.selectionStart;
    });
  }
  editor.addEventListener('blur', () => {
    const memo = noteUi(note.noteId);
    memo.caret = editor.selectionStart;
    commitStep(note.noteId);
  });
  editor.addEventListener('scroll', () => {
    noteUi(note.noteId).scroll = editor.scrollTop;
  });
  editor.addEventListener('paste', (event) => {
    const files = [...(event.clipboardData?.files || [])].filter((file) => file.type.startsWith('image/'));
    event.preventDefault();
    if (files.length) {
      // 正式模式本轮只收纯文本，不伪装图片已保存。
      announce('图片稍后支持，先贴文字');
      return;
    }
    const text = event.clipboardData?.getData('text/plain') ?? '';
    if (!text) return;
    commitStep(note.noteId);
    const memo = noteUi(note.noteId);
    memo.caret = insertPlain(editor, text);
    commitStep(note.noteId);
    syncTyping();
    announce('已暂存到本机');
  });
  editor.addEventListener('dragover', (event) => event.preventDefault());
  editor.addEventListener('drop', (event) => {
    event.preventDefault();
    if ([...(event.dataTransfer?.files || [])].length) announce('图片稍后支持，先贴文字');
  });

  node.addEventListener('pointerdown', (event) => {
    if (event.target === editor || tools.contains(event.target)) return;
    select(note.noteId);
  });
  grip.addEventListener('pointerdown', (event) => beginGesture(event, note.noteId, 'move', grip));
  handle.addEventListener('pointerdown', (event) => beginGesture(event, note.noteId, 'resize', handle));

  return { node, editor, grip, handle, statusText: statusTextNode, conflict, tools };
}

function beginGesture(event, id, kind, handle) {
  if (event.button !== 0 || !state?.editable) return;
  const note = noteOf(id);
  const entry = nodes.get(id);
  if (!note || !entry) return;
  event.preventDefault();
  event.stopPropagation();
  select(id);
  dragged = false;
  gesture = {
    id,
    kind,
    startX: event.screenX,
    startY: event.screenY,
    original: { ...note.placement },
    pointerId: event.pointerId,
    handle,
  };
  handle.setPointerCapture(event.pointerId);
}

document.addEventListener('pointermove', (event) => {
  if (!gesture) return;
  const dx = event.screenX - gesture.startX;
  const dy = event.screenY - gesture.startY;
  if (!dragged && Math.hypot(dx, dy) < 4) return;
  dragged = true;
  const entry = nodes.get(gesture.id);
  if (!entry) return;
  if (gesture.kind === 'resize') {
    entry.node.style.width = `${Math.max(220, Math.min(760, gesture.original.width + dx))}px`;
    entry.node.style.height = `${Math.max(180, Math.min(940, gesture.original.height + dy))}px`;
  } else {
    entry.node.style.left = `${Math.max(0, gesture.original.x + dx)}px`;
    entry.node.style.top = `${Math.max(8, gesture.original.y + dy)}px`;
  }
});

function endGesture() {
  if (!gesture) return;
  const current = gesture;
  gesture = null;
  const entry = nodes.get(current.id);
  if (dragged && entry) {
    const patch =
      current.kind === 'resize'
        ? { width: parseFloat(entry.node.style.width), height: parseFloat(entry.node.style.height) }
        : { x: parseFloat(entry.node.style.left), y: parseFloat(entry.node.style.top) };
    api.place({ noteId: current.id, patch });
  }
  dragged = false;
  try {
    current.handle.releasePointerCapture(current.pointerId);
  } catch {
    /* 已释放 */
  }
}
document.addEventListener('pointerup', endGesture);
document.addEventListener('pointercancel', endGesture);

function removeNote(id) {
  const note = noteOf(id);
  if (!note) return;
  // 整贴删除只在窗口内按钮发生；正文里的 Delete/Backspace 仍只是编辑文字。
  api.remove(id);
  if (undoState) clearTimeout(undoState.timer);
  const timer = setTimeout(() => {
    undoBar.hidden = true;
    undoState = null;
  }, 9000);
  undoState = { noteId: id, timer };
  document.getElementById('undoText').textContent = '已删除这张贴';
  undoBar.hidden = false;
  // 撤销条自己就说明清楚了，不再另弹一条状态，免得两个提示叠在一起。
  status.textContent = '';
  clearTimeout(announceTimer);
  announceTimer = null;
}

document.getElementById('undoButton').onclick = () => {
  const target = undoState?.noteId;
  if (!target) return;
  clearTimeout(undoState.timer);
  undoState = null;
  undoBar.hidden = true;
  api.restore(target);
  announce('已经恢复这张贴');
};

function openConflictPanel(id) {
  const note = noteOf(id);
  if (!note?.conflict) return;
  const latest = note.conflict.latest || {};
  const deletedRemote = note.conflict.deletedRemote === true || latest.deleted === true;
  document.getElementById('conflictLocal').value = note.body || '（本机这张是空的）';
  document.getElementById('conflictRemote').value = deletedRemote
    ? '（主机上这张已删除）'
    : typeof latest.body === 'string'
      ? latest.body
      : '（主机没有可用正文）';
  conflictPanel.dataset.id = id;
  conflictPanel.hidden = false;
}

document.getElementById('conflictKeepLocal').onclick = () => {
  const id = conflictPanel.dataset.id;
  conflictPanel.hidden = true;
  if (id) api.resolveConflict({ noteId: id, choice: 'local' });
};
document.getElementById('conflictKeepRemote').onclick = () => {
  const id = conflictPanel.dataset.id;
  conflictPanel.hidden = true;
  if (id) api.resolveConflict({ noteId: id, choice: 'server' });
};
document.getElementById('conflictCancel').onclick = () => {
  conflictPanel.hidden = true;
};

function renderDates(next) {
  const dates = document.getElementById('historyDates');
  dates.replaceChildren();
  const todayButton = document.createElement('button');
  todayButton.textContent = '回到今天';
  todayButton.className = next.viewDate === next.today ? 'is-current' : '';
  todayButton.onclick = () => {
    api.view(next.today);
    historyPanel.hidden = true;
    viewport.scrollTo(0, 0);
  };
  dates.append(todayButton);
  for (const item of next.history) {
    const button = document.createElement('button');
    button.textContent = `${item.date}（${item.count} 张）`;
    button.className = item.date === next.viewDate ? 'is-current' : '';
    button.onclick = () => {
      api.view(item.date);
      historyPanel.hidden = true;
      viewport.scrollTo(0, 0);
    };
    dates.append(button);
  }
  if (!next.history.length) {
    const hint = document.createElement('div');
    hint.className = 'history-empty';
    hint.textContent = '还没有更早的日子';
    dates.append(hint);
  }
}

function render(next) {
  if (!next) return;
  state = next;
  document.body.classList.toggle('is-history', next.readOnly);
  document.body.classList.toggle('is-locked', !next.editable);
  loginGate.hidden = !next.needsLogin;
  empty.hidden = next.notes.length > 0 || next.readOnly || next.needsLogin;

  const live = new Set(next.notes.map((note) => note.noteId));
  for (const [id, entry] of nodes) {
    if (!live.has(id)) {
      // 切换贴/切日只移除节点；撤销栈保留在同一进程内。
      entry.node.remove();
      nodes.delete(id);
    }
  }
  // 同一张贴只能有一个节点：任何残留的同 id 节点都清掉，避免重复渲染叠出两张。
  const seen = new Set();
  for (const child of [...board.children]) {
    const id = child.dataset?.id;
    if (!id || seen.has(id) || !live.has(id)) {
      child.remove();
      continue;
    }
    seen.add(id);
  }

  for (const note of next.notes) {
    let entry = nodes.get(note.noteId);
    if (!entry) {
      entry = createNode(note);
      nodes.set(note.noteId, entry);
      board.append(entry.node);
    }
    const p = note.placement;
    entry.node.style.setProperty('--paper', p.color);
    if (gesture?.noteId !== note.noteId) {
      entry.node.style.left = `${p.x}px`;
      entry.node.style.top = `${p.y}px`;
      entry.node.style.width = `${p.width}px`;
      entry.node.style.height = `${p.height}px`;
      entry.node.style.zIndex = String(10 + p.z);
    }
    const focused = document.activeElement === entry.editor;
    entry.editor.readOnly = !next.editable;
    // 正在输入的贴不被回包重建：值只在非焦点时跟随状态。
    if (!focused && entry.editor.value !== note.body) {
      entry.editor.value = note.body;
      const memo = noteUi(note.noteId);
      memo.committed = note.body;
    }
    for (const dot of entry.tools.querySelectorAll('.swatch')) {
      dot.setAttribute('aria-pressed', String(dot.dataset.color === p.color));
    }
    entry.node.classList.toggle('is-selected', note.noteId === selected);
    refreshStatus(note.noteId);
  }

  if (!next.readOnly) {
    const width = Math.max(
      viewport.clientWidth,
      ...next.notes.map((note) => note.placement.x + note.placement.width + 60),
    );
    const height = Math.max(
      viewport.clientHeight,
      ...next.notes.map((note) => note.placement.y + note.placement.height + 70),
    );
    board.style.width = `${Math.round(width)}px`;
    board.style.height = `${Math.round(height)}px`;
  }

  document.getElementById('dayLabel').textContent = `${next.viewDate}${next.readOnly ? ' · 历史（只读）' : ' · 今天'}`;
  document.getElementById('hint').textContent = next.readOnly
    ? '历史原稿只读 · 点“历史”选其他日子，或回到今天继续写'
    : next.editable
      ? '上沿拖动 · 选中后角点改大小、色点改颜色；字会自动保存'
      : '这一段字还留在本机 · 登录同一账号后会补传到主机';
  document.getElementById('add').disabled = !next.editable;
  const retry = document.getElementById('retry');
  retry.hidden = !(next.needsLogin || (next.pending > 0 && !!next.error));
  retry.textContent = next.needsLogin ? '登录后重试' : '重试补传';

  renderDates(next);

  if (next.error) {
    status.textContent = next.error;
    clearTimeout(announceTimer);
  } else if (!announceTimer) {
    status.textContent = next.pending > 0 ? `${next.pending} 张还在本机，等待保存到主机` : '';
  }
  refreshStatus(selected);
}

async function addNote() {
  const count = state?.notes.length || 0;
  const note = await api.add({
    x: viewport.scrollLeft + 56 + (count % 4) * 46,
    y: viewport.scrollTop + 52 + (count % 4) * 42,
  });
  if (!note) return;
  const entry = nodes.get(note.noteId);
  if (entry) {
    select(note.noteId);
    entry.editor.focus();
    entry.editor.setSelectionRange(entry.editor.value.length, entry.editor.value.length);
  }
  announce('已暂存到本机');
}

document.getElementById('add').onclick = () => void addNote();
document.getElementById('emptyAdd').onclick = () => void addNote();
document.getElementById('hide').onclick = () => void api.close();
document.getElementById('diary').onclick = () => api.openDiary();
document.getElementById('gateDiary').onclick = () => api.openDiary();
document.getElementById('retry').onclick = () => api.retry();
document.getElementById('history').onclick = () => {
  historyPanel.hidden = !historyPanel.hidden;
};
board.addEventListener('pointerdown', (event) => {
  if (event.target === board) {
    select(null);
    historyPanel.hidden = true;
  }
});

document.addEventListener('keydown', (event) => {
  const active = document.activeElement;
  const isEditor = !!active && active.classList?.contains('editor');
  const id = isEditor ? active.closest('.note')?.dataset.id : null;
  if (event.key === 'Escape') {
    historyPanel.hidden = true;
    conflictPanel.hidden = true;
    select(null);
    if (active?.blur) active.blur();
    return;
  }
  if (!isEditor || !id) return;
  // 输入法组词期间不拦按键，避免把拼音打散成乱码步骤。
  if (event.isComposing) return;
  if (!(event.ctrlKey || event.metaKey)) return;
  const key = event.key.toLowerCase();
  if (key === 'z' && !event.shiftKey) {
    event.preventDefault();
    undo(id);
  } else if (key === 'y' || (key === 'z' && event.shiftKey)) {
    event.preventDefault();
    redo(id);
  }
});

api.onState((next) => render(next));
api.state().then((next) => render(next));
