// 豆豆小镇管理页：密码、网关、晚间总结、提示词、错误与统计。
// 只用原生模块和 fetch，没有框架、没有打包。
const $ = (id) => document.getElementById(id);

async function api(path, body) {
  const r = await fetch(
    path,
    body === undefined
      ? undefined
      : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
  );
  const data = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, data };
}

function msg(el, text, kind = '') {
  el.textContent = text;
  el.className = `msg${kind ? ` ${kind}` : ''}`;
}

function fmtTime(ts) {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return String(ts ?? '');
  return d.toLocaleString('zh-CN', { hour12: false });
}

function show(which) {
  $('setup').hidden = which !== 'setup';
  $('login').hidden = which !== 'login';
  $('panel').hidden = which !== 'panel';
  $('logout').hidden = which !== 'panel';
  if (which !== 'panel') {
    $('badge').hidden = true;
    $('logout').hidden = true;
  }
}

function fill(s) {
  $('provider').value = s.gateway.provider || '';
  $('baseUrl').value = s.gateway.baseUrl || '';
  $('apiKey').value = '';
  $('apiKey').placeholder = s.gateway.hasKey ? `已保存 ${s.gateway.keyMasked}，留空表示不改` : '还没填';
  $('model').value = s.model.model || '';
  $('temperature').value = s.model.temperature;
  $('maxTokens').value = s.model.maxTokens;
  $('timeoutMs').value = s.model.timeoutMs;
  $('prompt').value = s.prompt.text;
  $('promptSource').textContent = s.prompt.source === 'root' ? '你的改稿（数据根）' : '仓库默认稿';
  const badge = $('badge');
  badge.hidden = false;
  badge.textContent = s.configured ? '晚间总结：配好了' : '晚间总结：还没配好';
  badge.classList.toggle('on', s.configured);
}

async function loadSettings() {
  const r = await api('/api/admin/settings');
  if (r.status === 401) {
    show('login');
    return false;
  }
  if (!r.ok) {
    msg($('modelMsg'), r.data.error ?? '读不到设置', 'bad');
    return false;
  }
  fill(r.data);
  return true;
}

function table(headers, rows, emptyText) {
  if (!rows.length) {
    const d = document.createElement('div');
    d.className = 'empty';
    d.textContent = emptyText;
    return d;
  }
  const t = document.createElement('table');
  const thead = document.createElement('thead');
  const htr = document.createElement('tr');
  for (const h of headers) {
    const th = document.createElement('th');
    th.textContent = h;
    htr.append(th);
  }
  thead.append(htr);
  const tbody = document.createElement('tbody');
  for (const row of rows) {
    const tr = document.createElement('tr');
    for (const v of row) {
      const td = document.createElement('td');
      td.textContent = String(v ?? '');
      tr.append(td);
    }
    tbody.append(tr);
  }
  t.append(thead, tbody);
  return t;
}

async function loadErrors() {
  const r = await api('/api/admin/errors');
  if (r.status === 401) return show('login');
  const items = r.data.items ?? [];
  const wrap = $('errors');
  wrap.textContent = '';
  wrap.append(
    table(
      ['时间', '业务', '模型', '原因', '原稿还在'],
      items.map((it) => [fmtTime(it.ts), it.business, it.model, it.reason, it.draftKept ? '在' : '不在']),
      '还没有失败记录。',
    ),
  );
}

async function loadStats() {
  const r = await api('/api/admin/stats');
  if (r.status === 401) return show('login');
  const items = r.data.items ?? [];
  const wrap = $('stats');
  wrap.textContent = '';
  wrap.append(
    table(
      ['业务', '次数', '成功', '失败', '耗时（毫秒）', '输入 token', '输出 token'],
      items.map((it) => [
        it.business,
        it.count,
        it.ok,
        it.fail,
        it.durationMs,
        it.promptTokens,
        it.completionTokens,
      ]),
      '还没有调用记录。',
    ),
  );
}

async function enterPanel() {
  show('panel');
  $('logout').hidden = false;
  if (!(await loadSettings())) return;
  await Promise.all([loadErrors(), loadStats()]);
}

async function boot() {
  const { data } = await api('/api/admin/status');
  if (!data.passwordSet) return show('setup');
  if (!data.authed) return show('login');
  await enterPanel();
}

/* ---------------- 设置密码 / 登录 / 退出 ---------------- */

$('setupForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const pw = $('setupPw').value;
  if (pw !== $('setupPw2').value) return msg($('setupMsg'), '两次输入不一样', 'bad');
  const r = await api('/api/admin/setup', { password: pw });
  if (!r.ok) return msg($('setupMsg'), r.data.error ?? '没设成', 'bad');
  $('setupPw').value = '';
  $('setupPw2').value = '';
  msg($('setupMsg'), '');
  await enterPanel();
});

$('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const r = await api('/api/admin/login', { password: $('loginPw').value });
  if (!r.ok) return msg($('loginMsg'), r.data.error ?? '进不去', 'bad');
  $('loginPw').value = '';
  msg($('loginMsg'), '');
  await enterPanel();
});

$('logout').addEventListener('click', async () => {
  await api('/api/admin/logout', {});
  show('login');
});

/* ---------------- 网关 ---------------- */

$('gatewayForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const r = await api('/api/admin/gateway', {
    provider: $('provider').value,
    baseUrl: $('baseUrl').value,
    apiKey: $('apiKey').value,
  });
  if (!r.ok) return msg($('gatewayMsg'), r.data.error ?? '没保存上', 'bad');
  fill(r.data);
  msg($('gatewayMsg'), '网关保存了', 'good');
});

async function probe(okText) {
  const btns = [$('testBtn'), $('modelsBtn')];
  btns.forEach((b) => {
    b.disabled = true;
  });
  msg($('gatewayMsg'), '正在测试…');
  const t0 = Date.now();
  try {
    const r = await api('/api/admin/test', {
      provider: $('provider').value,
      baseUrl: $('baseUrl').value,
      apiKey: $('apiKey').value,
    });
    if (!r.ok || !r.data.ok) {
      msg($('gatewayMsg'), r.data.error ?? '没连上', 'bad');
      return;
    }
    const models = r.data.models ?? [];
    const dl = $('modelOptions');
    dl.textContent = '';
    for (const id of models) {
      const o = document.createElement('option');
      o.value = id;
      dl.append(o);
    }
    msg($('gatewayMsg'), `${okText}，${models.length} 个模型（${Date.now() - t0} ms）`, 'good');
  } catch (e) {
    msg($('gatewayMsg'), `没连上：${e.message}`, 'bad');
  } finally {
    btns.forEach((b) => {
      b.disabled = false;
    });
  }
}

$('testBtn').addEventListener('click', () => probe('连上了'));
$('modelsBtn').addEventListener('click', () => probe('模型列表已更新'));

/* ---------------- 晚间总结 ---------------- */

$('modelForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const r = await api('/api/admin/model', {
    model: $('model').value,
    temperature: Number($('temperature').value),
    maxTokens: Number($('maxTokens').value),
    timeoutMs: Number($('timeoutMs').value),
  });
  if (!r.ok) return msg($('modelMsg'), r.data.error ?? '没保存上', 'bad');
  fill(r.data);
  msg($('modelMsg'), '保存了', 'good');
});

/* ---------------- 提示词 ---------------- */

$('promptSave').addEventListener('click', async () => {
  const r = await api('/api/admin/prompt', { prompt: $('prompt').value });
  if (!r.ok) return msg($('promptMsg'), r.data.error ?? '没保存上', 'bad');
  fill(r.data);
  msg($('promptMsg'), '提示词保存了', 'good');
});

$('promptReset').addEventListener('click', async () => {
  const source = $('promptSource').textContent || '';
  if (!window.confirm('恢复仓库默认稿会覆盖数据根里的当前改稿，继续吗？')) return;
  const r = await api('/api/admin/prompt', { reset: true });
  if (!r.ok) return msg($('promptMsg'), r.data.error ?? '没恢复成', 'bad');
  fill(r.data);
  msg($('promptMsg'), source.includes('改稿') ? '已恢复仓库默认稿，原改稿已被覆盖' : '已恢复仓库默认稿', 'good');
});

/* ---------------- 错误 / 统计 ---------------- */

$('errorsBtn').addEventListener('click', () => void loadErrors());
$('statsBtn').addEventListener('click', () => void loadStats());

/* ---------------- 改密码 ---------------- */

$('pwForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const pw = $('newPw').value;
  if (pw !== $('newPw2').value) return msg($('pwMsg'), '两次输入不一样', 'bad');
  const r = await api('/api/admin/password', { password: pw });
  if (!r.ok) return msg($('pwMsg'), r.data.error ?? '没改成', 'bad');
  $('newPw').value = '';
  $('newPw2').value = '';
  msg($('pwMsg'), '改好了', 'good');
});

boot().catch((e) => msg($('loginMsg'), `载入失败：${e.message}`, 'bad'));
