// DouBear 入口：取出页面元素，接上五态 / 纸页书写 / 摆图，启动时拉一次当天状态。
// 三块之间不互相 import；共用的纯函数在 shared.js，跨块调用走这个 app 对象。
import { createState } from './state.js?v=29';
import { createWrite } from './write.js?v=28';
import { createPhotos } from './photos.js?v=30';

const $ = (id) => document.getElementById(id);

const els = {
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
  frames: $('frames'),
  menu: $('lineMenu'),
  history: $('history'),
  historyBody: $('historyBody'),
  historyClose: $('historyClose'),
  status: $('status'),
  dropHint: $('dropHint'),
};

const dateParam = new URLSearchParams(location.search).get('date');
const q = () => (dateParam ? `?date=${encodeURIComponent(dateParam)}` : '');

function setStatus(text, keep = false) {
  els.status.textContent = text;
  els.status.classList.add('on');
  window.clearTimeout(setStatus._t);
  if (!keep) setStatus._t = window.setTimeout(() => els.status.classList.remove('on'), 1600);
}

async function api(path, body) {
  const r = await fetch(path, body ? {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  } : undefined);
  const data = await r.json().catch(() => ({}));
  return { ok: r.ok, data };
}

const app = { els, dateParam, q, api, setStatus };
app.state = createState(app);
app.write = createWrite(app);
app.photos = createPhotos(app);

/* ---------------- 页面级接线 ---------------- */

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
    app.state.hideHistory();
    app.photos.hideFrames();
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
