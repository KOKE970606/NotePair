// DouBear 入口：先看登录状态；没登录只显示注册 / 登录，登录后再接上五态 / 书写 / 摆图。
import { createCalendar } from './calendar.js?v=8';
import { createState } from './state.js?v=35';
import { createWrite } from './write.js?v=28';
import { createPhotos } from './photos.js?v=34';

const $ = (id) => document.getElementById(id);

const els = {
  town: $('town'),
  paper: $('paper'),
  date: $('date'),
  sticker: $('startSticker'),
  draft: $('draft'),
  photos: $('photos'),
  rest: $('rest'),
  clockout: $('clockout'),
  overtime: $('overtime'),
  pendingNote: $('pendingNote'),
  countdown: $('countdown'),
  bear: $('bear'),
  barn: $('barn'),
  scene: $('scene'),
  photoMenu: $('photoMenu'),
  lightbox: $('lightbox'),
  lightboxImg: $('lightboxImg'),
  menu: $('lineMenu'),
  history: $('history'),
  historyBody: $('historyBody'),
  historyClose: $('historyClose'),
  calendarEntry: $('calendarEntry'),
  status: $('status'),
  dropHint: $('dropHint'),
  auth: $('auth'),
  authHint: $('authHint'),
  authForm: $('authForm'),
  authName: $('authName'),
  authPw: $('authPw'),
  authSubmit: $('authSubmit'),
  authMsg: $('authMsg'),
  authLoginTab: $('authLoginTab'),
  authRegisterTab: $('authRegisterTab'),
  userExit: $('userExit'),
  whoName: $('whoName'),
};

const dateParam = new URLSearchParams(location.search).get('date');
const q = () => (dateParam ? `?date=${encodeURIComponent(dateParam)}` : '');

function setStatus(text, keep = false) {
  els.status.textContent = text;
  els.status.classList.add('on');
  window.clearTimeout(setStatus._t);
  if (!keep) setStatus._t = window.setTimeout(() => els.status.classList.remove('on'), 1600);
}

let authLostOnce = false;
function authLost() {
  if (authLostOnce) return;
  authLostOnce = true;
  setStatus('已在别处登录，刷新后重新登录', true);
  window.setTimeout(() => location.reload(), 1800);
}

async function api(path, body) {
  const r = await fetch(path, body ? {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  } : undefined);
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 && !path.startsWith('/api/auth/')) authLost();
  return { ok: r.ok, status: r.status, data };
}

const app = { els, dateParam, q, api, setStatus, authLost };

/* ---------------- 登录 / 注册 ---------------- */

let authMode = 'login';

function setAuthMode(mode) {
  authMode = mode === 'register' ? 'register' : 'login';
  els.authLoginTab.classList.toggle('is-on', authMode === 'login');
  els.authRegisterTab.classList.toggle('is-on', authMode === 'register');
  els.authSubmit.textContent = authMode === 'login' ? '登录' : '注册并进入';
  els.authPw.autocomplete = authMode === 'login' ? 'current-password' : 'new-password';
  els.authMsg.textContent = '';
}

function showAuth(hasUsers) {
  els.auth.hidden = false;
  els.town.hidden = true;
  els.paper.hidden = true;
  els.userExit.hidden = true;
  els.calendarEntry.hidden = true;
  document.body.dataset.state = 'logged_out';
  els.authHint.textContent = hasUsers ? '登录后继续写今天的日记' : '第一次来，先给自己起个名字';
  setAuthMode('login');
}

els.authLoginTab.addEventListener('click', () => setAuthMode('login'));
els.authRegisterTab.addEventListener('click', () => setAuthMode('register'));

els.authForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = els.authName.value.trim();
  const password = els.authPw.value;
  if (!name) return void (els.authMsg.textContent = '名字不能为空');
  els.authSubmit.disabled = true;
  els.authMsg.textContent = '';
  try {
    const r = await api(authMode === 'register' ? '/api/auth/register' : '/api/auth/login', {
      name,
      password,
    });
    if (!r.ok) {
      els.authMsg.textContent = r.data.error ?? '没成功';
      return;
    }
    location.reload();
  } catch {
    els.authMsg.textContent = '连不上服务';
  } finally {
    els.authSubmit.disabled = false;
  }
});

// 退出：和日历入口一样，按钮自己接管点击，不依赖父级拖动区。
els.userExit.addEventListener('click', async () => {
  els.userExit.disabled = true;
  try {
    await api('/api/auth/logout', {});
  } catch {
    /* 连不上服务也照样回登录页，别把按钮卡在禁用状态 */
  } finally {
    els.userExit.disabled = false;
  }
  location.href = '/';
});

/* ---------------- 登录之后 ---------------- */

function startApp(user) {
  els.auth.hidden = true;
  els.town.hidden = false;
  els.paper.hidden = false;
  els.userExit.hidden = false;
  els.calendarEntry.hidden = false;
  els.whoName.textContent = user.name;
  document.body.dataset.state = 'loading';

  app.calendar = createCalendar(app);
  app.state = createState(app);
  app.write = createWrite(app);
  app.photos = createPhotos(app);

  /* ---------------- 撤销：纸页自己记，不用浏览器原生撤销 ---------------- */
  const undoStack = [];
  const redoStack = [];
  let quiet = 0;
  let snapshotTimer = 0;

  /** 记下光标在哪一行、行里第几个字：撤销后放回原位。 */
  function caretInfo() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return null;
    const r = sel.getRangeAt(0);
    if (!els.draft.contains(r.startContainer)) return null;
    const node = r.startContainer;
    const el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    const p = el?.closest?.('p[data-line]');
    if (!p) return null;
    const line = Number(p.dataset.line);
    if (!Number.isFinite(line)) return null;
    const pre = document.createRange();
    pre.selectNodeContents(p);
    try {
      pre.setEnd(r.startContainer, r.startOffset);
    } catch {
      return null;
    }
    return { line, offset: pre.toString().length };
  }

  function placeCaretAt(info) {
    if (!info) return;
    const p = els.draft.querySelector(`p[data-line="${info.line}"]`);
    if (!p) return;
    const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    let left = info.offset;
    let target = null;
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (left <= n.textContent.length) {
        target = { node: n, offset: left };
        break;
      }
      left -= n.textContent.length;
    }
    if (!target) {
      let last = null;
      for (let n = walker.nextNode(); n; n = walker.nextNode()) last = n;
      target = last ? { node: last, offset: last.textContent.length } : { node: p, offset: 0 };
    }
    const sel = window.getSelection();
    const range = document.createRange();
    range.setStart(target.node, target.offset);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
    p.scrollIntoView({ block: 'nearest' });
  }

  function snapshot() {
    return { text: app.write.serialize(), images: app.photos.snapshot(), caret: caretInfo() };
  }

  function sameSnap(a, b) {
    return (
      a.text.text === b.text.text &&
      JSON.stringify(a.text.marks) === JSON.stringify(b.text.marks) &&
      JSON.stringify(a.images) === JSON.stringify(b.images)
    );
  }

  function record() {
    if (quiet) return;
    const snap = snapshot();
    const last = undoStack[undoStack.length - 1];
    if (last && sameSnap(last, snap)) return;
    undoStack.push(snap);
    if (undoStack.length > 100) undoStack.shift();
    redoStack.length = 0;
  }

  function restore(snap) {
    quiet += 1;
    try {
      app.write.renderDraft(snap.text.text, snap.text.marks);
      app.photos.restore(snap.images);
      placeCaretAt(snap.caret);
      app.state.schedule();
    } finally {
      window.setTimeout(() => {
        quiet = Math.max(0, quiet - 1);
      }, 0);
    }
  }

  function bumpSnapshotSoon() {
    if (quiet) return;
    window.clearTimeout(snapshotTimer);
    snapshotTimer = window.setTimeout(record, 1000);
  }

  const undoObserver = new MutationObserver(bumpSnapshotSoon);
  undoObserver.observe(els.draft, { subtree: true, childList: true, characterData: true, attributes: true });
  undoObserver.observe(els.photos, { subtree: true, childList: true, characterData: true, attributes: true });

  function undoOnce() {
    const current = snapshot();
    // 记录的是“改动后的状态”，先丢掉和现在一样的那几条
    while (undoStack.length && sameSnap(undoStack[undoStack.length - 1], current)) undoStack.pop();
    const prev = undoStack.pop();
    if (!prev) return false;
    redoStack.push(current);
    restore(prev);
    return true;
  }

  function redoOnce() {
    const next = redoStack.pop();
    if (!next) return false;
    undoStack.push(snapshot());
    restore(next);
    return true;
  }

  // 摆图在动手前先记一步，第一次删图 / 拉大小也能撤回来。
  app.undo = { record };

  document.addEventListener(
    'keydown',
    (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      if (app.state.phase() !== 'working') return;
      const k = e.key.toLowerCase();
      const isUndo = k === 'z' && !e.shiftKey;
      const isRedo = k === 'y' || (k === 'z' && e.shiftKey);
      if (!isUndo && !isRedo) return;
      if (els.clockout.disabled) { e.preventDefault(); return; }
      // 关掉浏览器自带的撤销，避免两边各撤各的
      e.preventDefault();
      window.clearTimeout(snapshotTimer);
      record();
      if (isUndo) undoOnce();
      else redoOnce();
    },
    true,
  );

  // 桌面更新前：先把没保存的字存好；没存成功就不让程序退出安装。
  if (window.doubearDesktop && window.doubearDesktop.onBeforeUpdate) {
    window.doubearDesktop.onBeforeUpdate(async () => {
      if (els.clockout.disabled) return false;
      try {
        await app.state.flush();
        await app.photos.flush();
      } catch {
        /* 保存失败就当没准备好 */
      }
      return !app.state.isDirty() && !app.photos.hasPending();
    });
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { void app.state.flush(); void app.photos.flush().catch(() => {}); }
    else void app.state.poll();
  });

  window.addEventListener('beforeunload', () => { app.state.saveOnLeave(); app.photos.saveOnLeave(); });

  window.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      void app.state.flush();
      void app.photos.flush().catch(() => {});
    }
    if (e.key === 'Escape') {
      if (app.calendar?.isOpen()) app.calendar.close();
      else window.doubearDesktop?.closeCalendar?.();
      app.state.hideHistory();
      app.photos.hidePhotoUi();
      app.write.hideMenu();
    }
  });

  let relayoutTimer = 0;
  window.addEventListener('resize', () => {
    window.clearTimeout(relayoutTimer);
    relayoutTimer = window.setTimeout(app.photos.layoutAllPhotos, 150);
  });

  // 调试：?debug=1 时把测量值画在页面上
  function debugPanel() {
    if (new URLSearchParams(location.search).get('debug') !== '1') return;
    const dRect = els.draft.getBoundingClientRect();
    const rows = [...els.draft.querySelectorAll('p')].map(
      (p) => `${p.dataset.line}: L${p.offsetLeft} W${p.offsetWidth}`,
    );
    const photosDebug = [...els.photos.querySelectorAll('.photo')].map((s) => {
      const r = s.getBoundingClientRect();
      return `photo x=${s.dataset.lx} y=${s.dataset.ly} z=${s.dataset.z} top=${Math.round(r.top - dRect.top)}`;
    });
    const box = document.createElement('pre');
    box.style.cssText =
      'position:fixed;left:8px;bottom:8px;z-index:99;background:#fff;color:#000;font:11px/1.4 monospace;padding:6px;max-width:92vw;white-space:pre-wrap';
    box.textContent = [`draft.w=${els.draft.clientWidth} dLeft=${Math.round(dRect.left)}`, ...rows.slice(0, 4), ...photosDebug].join('\n');
    document.body.append(box);
  }
  setTimeout(debugPanel, 1200);

  app.state.start();
}

async function boot() {
  try {
    const st = await api('/api/auth/status');
    if (!st.ok) {
      showAuth(false);
      els.authMsg.textContent = '连不上服务';
      return;
    }
    if (!st.data.user) {
      showAuth(Boolean(st.data.hasUsers));
      return;
    }
    startApp(st.data.user);
  } catch {
    showAuth(false);
    els.authMsg.textContent = '连不上服务';
  }
}

boot();
