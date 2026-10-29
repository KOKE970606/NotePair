// 五态：未上班 / 上班中 / 下班搬运 / 已下班 / 总结待完成。
// 管相位切换、上班 / 下班 / 加班、倒计时、仓库列表、小镇姿态，以及正文的保存。
import { createClockoutScene } from './clockout-scene.js?v=1';
const POSES = {
  not_started: '/assets/art/town-v1/bear-start.png',
  working: '/assets/art/town-v1/bear-pencil.png',
  clockout_pending: '/assets/art/town-v1/bear-rest.png',
  done: '/assets/art/town-v1/bear-rest.png',
};

export function createState(app) {
  const els = app.els;
  const clockoutScene = createClockoutScene(app);

  let state = null;
  let dirty = false;
  let saving = false;
  let saveTimer = 0;
  let tickTimer = 0;

  /* ---------------- 相位 ---------------- */

  function applyState(s) {
    state = s;
    const phase = s.phase ?? 'not_started';
    document.body.dataset.state = phase;
    const dateParts = /^(\d{1,2}月\d{1,2}日)\s+(星期[一二三四五六日天])$/.exec(s.label ?? '');
    els.date.replaceChildren();
    if (dateParts) {
      const day = document.createElement('span');
      day.textContent = dateParts[1];
      const week = document.createElement('span');
      week.className = 'date__week';
      week.textContent = dateParts[2];
      els.date.append(day, week);
    } else els.date.textContent = s.label ?? '';
    document.title = `${s.label} · DouBear`;

    const isNotStarted = phase === 'not_started';
    const isWorking = phase === 'working';
    const isResting = phase === 'done' || phase === 'clockout_pending';

    els.sticker.hidden = !isNotStarted;
    els.draft.hidden = !isWorking;
    els.photos.hidden = !isWorking;
    els.rest.hidden = !isResting;
    els.clockout.hidden = !s.canClockout;
    els.overtime.hidden = !s.canOvertime;
    els.pendingNote.hidden = phase !== 'clockout_pending';
    els.bear.src = POSES[phase] ?? POSES.not_started;

    if (isWorking) {
      if (!dirty) {
        app.write.renderDraft(s.draft, s.marks);
        app.photos.renderImages(s.images);
      }
    }
    if (isResting) startCountdown();
    else stopCountdown();
    app.photos.hidePhotoUi();
    app.write.hideMenu();
  }

  async function refresh() {
    const { ok, data } = await app.api(`/api/day${app.q()}`);
    if (!ok) throw new Error(data.error ?? 'load failed');
    dirty = false;
    applyState(data);
  }

  async function poll() {
    if (els.clockout.disabled) return;
    try {
      const { ok, status, data } = await app.api(`/api/day${app.q()}`);
      if (status === 401 || !ok || !state) return;
      if (data.phase === state.phase && data.date === state.date) return;
      dirty = false;
      applyState(data);
      app.setStatus('状态更新了');
    } catch {
      /* 忽略 */
    }
  }

  /* ---------------- 保存 ---------------- */

  function schedule() {
    dirty = true;
    app.setStatus('未保存', true);
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(flush, 700);
  }

  async function flush() {
    if (!dirty || saving || els.draft.hidden) return;
    saving = true;
    dirty = false;
    app.setStatus('保存中…', true);
    try {
      const { text, marks } = app.write.serialize();
      const res = await app.api('/api/day', { date: app.dateParam ?? undefined, text, marks });
      if (res.status === 401) { dirty = false; return; } // 已被别处登录顶掉
      if (!res.ok) throw new Error(res.data.error ?? 'save failed');
      app.setStatus('已保存');
    } catch (e) {
      dirty = true;
      app.setStatus('没保存上，会重试');
      window.setTimeout(flush, 2000);
    } finally {
      saving = false;
    }
  }

  /** 关页 / 切走时把没保存的字送出去。 */
  function saveOnLeave() {
    if (!dirty || els.draft.hidden) return;
    const { text, marks } = app.write.serialize();
    navigator.sendBeacon?.(
      '/api/day',
      new Blob([JSON.stringify({ date: app.dateParam ?? undefined, text, marks })], { type: 'application/json' }),
    );
  }

  /* ---------------- 动作 ---------------- */

  els.sticker.addEventListener('click', async () => {
    els.sticker.disabled = true;
    try {
      const { ok, data } = await app.api('/api/action', { action: 'start', date: app.dateParam ?? undefined });
      if (!ok) throw new Error(data.error ?? 'start failed');
      applyState(data.state);
    } catch (e) {
      app.setStatus(`没进得去：${e.message}`, true);
    } finally {
      els.sticker.disabled = false;
    }
  });

  els.clockout.addEventListener('click', async (e) => {
    e.stopPropagation();
    if (els.clockout.disabled) return;
    els.clockout.disabled = true;

    // 立即整理，确认归档成功才入库；保留纸页，整个过程在原小镇内。
    clockoutScene.begin();
    els.draft.contentEditable = 'false';
    els.paper.setAttribute('aria-busy','true');
    app.photos.hidePhotoUi();
    app.write.hideMenu();

    try {
      await flush();
      if (dirty || saving) throw new Error('原稿还没有保存成功，请稍后重试');
      await app.photos.flush();
      const { ok, data } = await app.api('/api/action', {
        action: 'clockout',
        date: app.dateParam ?? undefined,
      });
      if (!ok) throw new Error(data.error ?? 'clockout failed');
      if (!data.state) throw new Error('没有读到归档后的状态');
      if (data.state.phase === 'done') await clockoutScene.deliver();
      clockoutScene.end();
      applyState(data.state);
      if (data.state.phase === 'clockout_pending') app.setStatus('原稿已保留，整理还未完成',true);
    } catch (err) {
      clockoutScene.end();
      app.setStatus(`没下成班：${err.message}`, true);
      // 回读真实相位，别把界面停在“整理中”
      // 本地还有未保存正文时不能用服务端旧稿覆盖它。
      if (!dirty && !saving) await refresh().catch(() => {});
    } finally {
      clockoutScene.end();
      els.draft.contentEditable = 'true';
      els.paper.removeAttribute('aria-busy');
      els.clockout.disabled = false;
    }
  });

  els.overtime.addEventListener('click', async () => {
    els.overtime.disabled = true;
    try {
      const { ok, data } = await app.api('/api/action', { action: 'overtime', date: app.dateParam ?? undefined });
      if (!ok) throw new Error(data.error ?? 'overtime failed');
      applyState(data.state);
    } catch (e) {
      app.setStatus(`加不了班：${e.message}`, true);
    } finally {
      els.overtime.disabled = false;
    }
  });

  els.draft.addEventListener('blur', () => void flush());

  /* ---------------- 倒计时 ---------------- */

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
      els.countdown.textContent = `距离明天 ${fmt(msToMidnight())}`;
    };
    paint();
    tickTimer = window.setInterval(paint, 1000);
  }

  function stopCountdown() {
    if (tickTimer) window.clearInterval(tickTimer);
    tickTimer = 0;
  }

  /* ---------------- 仓库 ---------------- */

  async function openHistory() {
    els.history.hidden = false;
    els.historyBody.innerHTML = '<div class="history__empty">翻一翻…</div>';
    const { ok, data } = await app.api('/api/history');
    if (!ok) {
      els.historyBody.innerHTML = `<div class="history__empty">打不开：${data.error ?? ''}</div>`;
      return;
    }
    if (!data.items.length) {
      els.historyBody.innerHTML = '<div class="history__empty">仓库还是空的。下班后会有一张卡。</div>';
      return;
    }
    els.historyBody.innerHTML = '';
    for (const it of data.items) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'history__item';
      b.innerHTML = `<span>${it.label}</span><span>第 ${it.version} 版</span>`;
      b.addEventListener('click', () => void openCard(it.date));
      els.historyBody.append(b);
    }
  }

  async function openCard(date) {
    const { ok, data } = await app.api(`/api/history/card?date=${encodeURIComponent(date)}`);
    if (!ok) {
      els.historyBody.innerHTML = '<div class="history__empty">没有这一天的卡片</div>';
      return;
    }
    const s = data.structure;
    const ul = (items) => `<ul>${items.map((x) => `<li>${escapeHtml(x)}</li>`).join('')}</ul>`;
    let body = '';
    if (s) {
      const sections = s.sections
        .map((x) => `<p><strong>${escapeHtml(x.title)}</strong>${x.title && x.text ? '：' : ''}${escapeHtml(x.text)}</p>`)
        .join('');
      const points = s.points
        .map((x) => `<li>${escapeHtml(x.text)}${x.tags.length ? `（${x.tags.map(escapeHtml).join('、')}）` : ''}</li>`)
        .join('');
      body = [
        s.overview ? `<p>${escapeHtml(s.overview)}</p>` : '',
        sections ? `<h4>智能章节</h4>${sections}` : '',
        points ? `<h4>知识点</h4><ul>${points}</ul>` : '',
        s.memories.length ? `<h4>记忆点</h4>${ul(s.memories)}` : '',
        s.flow ? `<h4>流程</h4><p>${escapeHtml(s.flow)}</p>` : '',
        s.todos.length ? `<h4>待办</h4>${ul(s.todos)}` : '',
        s.tags.length ? `<h4>标签</h4><p>${s.tags.map(escapeHtml).join('、')}</p>` : '',
        s.images.length
          ? `<h4>相纸</h4><ul>${s.images.map((x) => `<li>${escapeHtml(x.date)} ${escapeHtml(x.note)}</li>`).join('')}</ul>`
          : '',
      ].join('');
    } else {
      body = `<p>${escapeHtml(data.summary)}</p><p>${escapeHtml(data.carry)}</p>`;
    }
    els.historyBody.innerHTML = `
    <article class="history__card">
      <h3>${data.label} · ${data.title}</h3>
      ${body}
      <button class="history__back" type="button">← 回列表</button>
    </article>`;
    els.historyBody.querySelector('.history__back').addEventListener('click', () => void openHistory());
  }

  function escapeHtml(s) {
    return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }

  // 历史阅读入口改为小镇上方的日历本；仓库建筑保留，点它同样打开日历。
  els.barn.addEventListener('click', () => void app.calendar?.open());
  els.historyClose.addEventListener('click', () => {
    els.history.hidden = true;
  });
  els.history.addEventListener('click', (e) => {
    if (e.target === els.history) els.history.hidden = true;
  });

  function hideHistory() {
    els.history.hidden = true;
  }

  /* ---------------- 对外 ---------------- */

  function phase() {
    return state?.phase;
  }

  function current() {
    return state;
  }

  function isDirty() {
    return dirty;
  }

  function start() {
    refresh().catch((e) => app.setStatus(`载入失败：${e.message}`, true));
  }

  return { refresh, poll, schedule, flush, saveOnLeave, phase, current, isDirty, hideHistory, start };
}
