// DouBear M3：竖屏一页，小镇占位在上，纸页独立滚动，正文写进当天原稿。
const paper = document.getElementById('paper');
const sheet = document.getElementById('sheet');
const dateEl = document.getElementById('date');
const draft = document.getElementById('draft');
const statusEl = document.getElementById('status');
const notice = document.getElementById('notice');

const params = new URLSearchParams(location.search);
const dateParam = params.get('date');

let dirty = false;
let saving = false;
let timer = 0;
let lastSavedAt = null;

function setStatus(text, keep = false) {
  statusEl.textContent = text;
  statusEl.classList.add('on');
  window.clearTimeout(setStatus._t);
  if (!keep) setStatus._t = window.setTimeout(() => statusEl.classList.remove('on'), 1600);
}

function grow() {
  draft.style.height = 'auto';
  draft.style.height = `${draft.scrollHeight}px`;
}

function fmtTime(iso) {
  const d = new Date(iso);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

async function load() {
  const q = dateParam ? `?date=${encodeURIComponent(dateParam)}` : '';
  const r = await fetch(`/api/day${q}`);
  const d = await r.json();

  dateEl.textContent = d.label ?? '';
  draft.value = d.draft ?? '';
  grow();

  if (d.writable === false) {
    draft.disabled = true;
    notice.hidden = false;
    notice.textContent = '今天已归档，只能看。要改，用加班（M4）。';
  }
  document.title = `${d.label} · DouBear`;
  setStatus(d.draft ? '已载入' : '空白的一天');
}

function schedule() {
  dirty = true;
  setStatus('未保存', true);
  window.clearTimeout(timer);
  timer = window.setTimeout(flush, 700);
}

async function flush() {
  if (!dirty || saving || draft.disabled) return;
  saving = true;
  dirty = false;
  setStatus('保存中…', true);
  try {
    const r = await fetch('/api/day', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ date: dateParam ?? undefined, text: draft.value }),
    });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error ?? 'save failed');
    lastSavedAt = d.savedAt;
    setStatus(`已保存 ${fmtTime(d.savedAt)}`);
  } catch (e) {
    dirty = true;
    setStatus('没保存上，会重试');
    window.setTimeout(flush, 2000);
  } finally {
    saving = false;
  }
}

draft.addEventListener('input', () => {
  grow();
  schedule();
});
draft.addEventListener('blur', flush);

// 切后台/关页前尽量把最后一段写下去
document.addEventListener('visibilitychange', () => {
  if (document.hidden) void flush();
});
window.addEventListener('beforeunload', () => {
  if (!dirty) return;
  navigator.sendBeacon?.(
    '/api/day',
    new Blob([JSON.stringify({ date: dateParam ?? undefined, text: draft.value })], { type: 'application/json' }),
  );
});

// 键盘：⌘/Ctrl+S 手动保存
window.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    void flush();
  }
});

load().catch((e) => setStatus(`载入失败：${e.message}`, true));
