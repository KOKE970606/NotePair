// DouBear M4：五个状态（未上班 / 上班中 / 搬运 / 已下班 / 加班）+ 仓库入口。
// 全部仍是占位：小镇是两个色块，熊是字，贴纸是虚线胶囊。素材在 M5 换。
const $ = (id) => document.getElementById(id);

const dateEl = $('date');
const sticker = $('startSticker');
const draft = $('draft');
const rest = $('rest');
const clockout = $('clockout');
const overtime = $('overtime');
const pendingNote = $('pendingNote');
const countdownEl = $('countdown');
const house = $('house');
const barn = $('barn');
const scene = $('scene');
const history = $('history');
const historyBody = $('historyBody');
const statusEl = $('status');

const dateParam = new URLSearchParams(location.search).get('date');

let state = null;
let dirty = false;
let saving = false;
let saveTimer = 0;
let tickTimer = 0;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function setStatus(text, keep = false) {
  statusEl.textContent = text;
  statusEl.classList.add('on');
  window.clearTimeout(setStatus._t);
  if (!keep) setStatus._t = window.setTimeout(() => statusEl.classList.remove('on'), 1600);
}

async function api(path, body) {
  const r = await fetch(path, body ? {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  } : undefined);
  const data = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, data };
}

function grow() {
  if (draft.hidden) return;
  draft.style.height = 'auto';
  draft.style.height = `${draft.scrollHeight}px`;
}

function fmt(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const p = (n) => String(n).padStart(2, '0');
  return `${p(Math.floor(s / 3600))}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`;
}

function msToMidnight() {
  const n = new Date();
  const next = new Date(n.getFullYear(), n.getMonth(), n.getDate() + 1, 0, 0, 0, 0);
  return next.getTime() - n.getTime();
}

function startCountdown() {
  stopCountdown();
  const paint = () => {
    countdownEl.textContent = `距离明天 ${fmt(msToMidnight())}`;
  };
  paint();
  tickTimer = window.setInterval(paint, 1000);
}

function stopCountdown() {
  if (tickTimer) window.clearInterval(tickTimer);
  tickTimer = 0;
}

function applyState(s) {
  state = s;
  const phase = s.phase ?? 'not_started';
  document.body.dataset.state = phase;
  dateEl.textContent = s.label ?? '';
  document.title = `${s.label} · DouBear`;

  const isNotStarted = phase === 'not_started';
  const isWorking = phase === 'working';
  const isResting = phase === 'done' || phase === 'clockout_pending';

  sticker.hidden = !isNotStarted;
  draft.hidden = !isWorking;
  rest.hidden = !isResting;
  clockout.hidden = !s.canClockout;
  overtime.hidden = !s.canOvertime;
  pendingNote.hidden = phase !== 'clockout_pending';

  if (isWorking) {
    if (!dirty) draft.value = s.draft ?? '';
    grow();
  }
  if (isResting) startCountdown();
  else stopCountdown();
}

async function refresh() {
  const q = dateParam ? `?date=${encodeURIComponent(dateParam)}` : '';
  const { ok, data } = await api(`/api/day${q}`);
  if (!ok) throw new Error(data.error ?? 'load failed');
  applyState(data);
}

/** 页面开着过午夜时，服务端会自动收稿；这里定时对一下相位，变了就切过去。 */
async function poll() {
  const q = dateParam ? `?date=${encodeURIComponent(dateParam)}` : '';
  try {
    const { ok, data } = await api(`/api/day${q}`);
    if (!ok || !state) return;
    if (data.phase === state.phase && data.date === state.date) return;
    dirty = false; // 服务端已按当时的稿子收过，别再回写
    applyState(data);
    setStatus('状态更新了');
  } catch {
    /* 网络抖动就算了，下次再对 */
  }
}
window.setInterval(poll, 15000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) void poll();
});

function schedule() {
  dirty = true;
  setStatus('未保存', true);
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(flush, 700);
}

async function flush() {
  if (!dirty || saving || !draft || draft.hidden) return;
  saving = true;
  dirty = false;
  setStatus('保存中…', true);
  try {
    const { ok, data } = await api('/api/day', { date: dateParam ?? undefined, text: draft.value });
    if (!ok) throw new Error(data.error ?? 'save failed');
    setStatus('已保存');
  } catch (e) {
    dirty = true;
    setStatus('没保存上，会重试');
    window.setTimeout(flush, 2000);
  } finally {
    saving = false;
  }
}

/* ---------- 动作 ---------- */

sticker.addEventListener('click', async () => {
  sticker.disabled = true;
  try {
    const { ok, data } = await api('/api/action', { action: 'start', date: dateParam ?? undefined });
    if (!ok) throw new Error(data.error ?? 'start failed');
    applyState(data.state);
  } catch (e) {
    setStatus(`没进得去：${e.message}`, true);
  } finally {
    sticker.disabled = false;
  }
});

async function clockoutFlow() {
  clockout.disabled = true;
  try {
    await flush();
    const { ok, data } = await api('/api/action', { action: 'clockout', date: dateParam ?? undefined });
    if (!ok) throw new Error(data.error ?? 'clockout failed');
    scene.hidden = false;
    await sleep(1150);
    scene.hidden = true;
    applyState(data.state);
  } catch (e) {
    scene.hidden = true;
    setStatus(`没下成班：${e.message}`, true);
  } finally {
    clockout.disabled = false;
  }
}

house.addEventListener('click', (e) => {
  // 只有“下班”这块牌子（或上班中）才触发下班；看历史要点仓库
  if (!state?.canClockout) return;
  if (e.target.closest('.clockout') || state.canClockout) void clockoutFlow();
});

overtime.addEventListener('click', async () => {
  overtime.disabled = true;
  try {
    const { ok, data } = await api('/api/action', { action: 'overtime', date: dateParam ?? undefined });
    if (!ok) throw new Error(data.error ?? 'overtime failed');
    applyState(data.state);
  } catch (e) {
    setStatus(`加不了班：${e.message}`, true);
  } finally {
    overtime.disabled = false;
  }
});

/* ---------- 仓库 ---------- */

async function openHistory() {
  history.hidden = false;
  historyBody.innerHTML = '<div class="history__empty">翻一翻…</div>';
  const { ok, data } = await api('/api/history');
  if (!ok) {
    historyBody.innerHTML = `<div class="history__empty">打不开：${data.error ?? ''}</div>`;
    return;
  }
  if (!data.items.length) {
    historyBody.innerHTML = '<div class="history__empty">仓库还是空的。下班后会有一张卡。</div>';
    return;
  }
  historyBody.innerHTML = '';
  for (const it of data.items) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'history__item';
    b.innerHTML = `<span>${it.label}</span><span>第 ${it.version} 版</span>`;
    b.addEventListener('click', () => void openCard(it.date));
    historyBody.append(b);
  }
}

async function openCard(date) {
  const { ok, data } = await api(`/api/history/card?date=${encodeURIComponent(date)}`);
  if (!ok) {
    historyBody.innerHTML = `<div class="history__empty">没有这一天的卡片</div>`;
    return;
  }
  historyBody.innerHTML = `
    <article class="history__card">
      <h3>${data.label} · ${data.title}</h3>
      <p>${escapeHtml(data.summary)}</p>
      <p>${escapeHtml(data.carry)}</p>
      <button class="history__back" type="button">← 回列表</button>
    </article>`;
  historyBody.querySelector('.history__back').addEventListener('click', () => void openHistory());
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

barn.addEventListener('click', () => void openHistory());
$('historyClose').addEventListener('click', () => {
  history.hidden = true;
});
history.addEventListener('click', (e) => {
  if (e.target === history) history.hidden = true;
});

/* ---------- 输入 ---------- */

draft.addEventListener('input', () => {
  grow();
  schedule();
});
draft.addEventListener('blur', flush);

document.addEventListener('visibilitychange', () => {
  if (document.hidden) void flush();
});
window.addEventListener('beforeunload', () => {
  if (!dirty || draft.hidden) return;
  navigator.sendBeacon?.(
    '/api/day',
    new Blob([JSON.stringify({ date: dateParam ?? undefined, text: draft.value })], { type: 'application/json' }),
  );
});
window.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    void flush();
  }
  if (e.key === 'Escape') history.hidden = true;
});

refresh()
  .then(() => {
    // 截图/调试用：?panel=history 直接把仓库打开
    if (new URLSearchParams(location.search).get('panel') === 'history') void openHistory();
  })
  .catch((e) => setStatus(`载入失败：${e.message}`, true));
