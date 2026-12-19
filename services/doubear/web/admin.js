// 手账熊管理页：寄信、模型（网关 + 各业务模块的调用）、后台、错误记录、统计、知识库、备份、主机、密码；首次设密码、登录、退出。
// 只用原生模块和 fetch，没有框架、没有打包。信封和信纸用 /assets/looseleaf/letter.js（和桌面端同一套）。
const $ = (id) => document.getElementById(id);
const LetterPaper = window.LetterPaper;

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
  if (which !== 'panel') $('badge').hidden = true;
}

/* ---------------- 左边的胶带目录 ---------------- */

const PAGES = ['letters', 'model', 'background', 'errors', 'stats', 'kb', 'backups', 'host', 'password'];
function go(page, remember = true) {
  if (!PAGES.includes(page)) page = 'letters';
  for (const section of document.querySelectorAll('.page')) section.hidden = section.dataset.page !== page;
  for (const tab of document.querySelectorAll('.toc button')) tab.setAttribute('aria-current', String(tab.dataset.page === page));
  if (remember && location.hash !== `#${page}`) history.replaceState(null, '', `#${page}`);
  if (page === 'errors') void loadErrors();
  if (page === 'stats') void loadStats();
  if (page === 'kb') void loadKb();
  if (page === 'background') void loadBackground();
  if (page === 'backups') void loadBackups();
  if (page === 'host') void loadHost();
}
for (const tab of document.querySelectorAll('.toc button')) tab.addEventListener('click', () => go(tab.dataset.page));

/* ---------------- 就地确认：一张纸片，不弹系统框 ---------------- */

// 寄信一页用 #confirmSlip；别的页面可以给自己那张（例如备份一页的 #backupSlip）。同一时刻只开一张。
let answerSlip = null;
function confirmSlip(text, yes, slip = $('confirmSlip')) {
  answerSlip?.(false);
  slip.querySelector('p').textContent = text;
  slip.querySelector('[data-answer="yes"]').textContent = yes;
  slip.hidden = false;
  slip.querySelector('[data-answer="no"]').focus();
  return new Promise((resolve) => {
    answerSlip = (value) => {
      answerSlip = null;
      slip.hidden = true;
      resolve(value);
    };
  });
}
for (const slip of document.querySelectorAll('.confirm-slip')) {
  slip.addEventListener('click', (e) => {
    const answer = e.target.closest?.('[data-answer]')?.dataset.answer;
    if (answer) answerSlip?.(answer === 'yes');
  });
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') answerSlip?.(false);
});

/* ---------------- 设置 ---------------- */

let personal = false;
const SKETCH = 'sketch-assist';
function showPersonalFields() {
  const compatible = $('provider').value === 'compatible';
  for (const key of ['baseUrl', 'apiKey', 'personalModel', 'sketchModel']) {
    $(key).parentElement.hidden = !compatible;
    $(key).disabled = !compatible;
  }
  $('personalSketchHint').textContent = compatible
    ? '默认跟随上面的模型。也可以在同一接口下单独指定接笔模型，清空后恢复跟随。'
    : $('provider').value === 'mock'
      ? '模拟会用你写的短句排出框架，不联网。切换到兼容接口后才会用到提示词。'
      : '可以先调整提示词。选择兼容接口后就能指定接笔模型。';
  $('testBtn').hidden = !compatible;
  $('modelsBtn').hidden = !compatible;
}

function fill(s, savedCall) {
  if (!savedCall || savedCall === 'gateway') {
    $('provider').value = s.gateway.provider || '';
    $('baseUrl').value = s.gateway.baseUrl || '';
    $('apiKey').value = '';
    $('apiKey').placeholder = s.gateway.hasKey ? `已保存 ${s.gateway.keyMasked}，留空表示不改` : '还没填';
  }
  if (personal) {
    const calls = s.modules.flatMap(m => m.calls);
    const sketch = calls.find(c => c.id === SKETCH);
    $('personalModel').value = s.gateway.provider === 'compatible' ? calls.find(c => c.id === 'daily-summary').model.model : '';
    $('personalSketch').hidden = !sketch;
    if (sketch) {
      $('sketchModel').value = sketch.followsPersonal ? '' : sketch.model.model;
      $('personalPrompt').replaceChildren();
      appendPrompt($('personalPrompt'), sketch);
    }
    $('modules').replaceChildren(...calls.filter(c => c.id !== SKETCH).map(c => {
      const details = document.createElement('details');
      details.className = 'read-prompt';
      const title = document.createElement('summary');
      title.textContent = c.name + '提示词';
      details.append(title);
      appendPrompt(details, c);
      return details;
    }));
    showPersonalFields();
    return;
  }
  renderModules(s.modules, savedCall);
  const calls = s.modules.flatMap((m) => m.calls.map((c) => ({ ...c, module: m.name })));
  const missing = calls.filter((c) => !c.configured);
  const badge = $('badge');
  badge.hidden = false;
  badge.textContent = missing.length ? `${missing[0].module}·${missing[0].name}：还没配好${missing.length > 1 ? ` 等 ${missing.length} 个` : ''}` : '模型：都配好了';
  badge.classList.toggle('on', !missing.length);
}

/* ---------------- 业务模块：一个模块一张纸，每个调用一组设置 ----------------
   第一层只有模型；温度、最大输出、超时、提示词收在「更多设置」里。
   小熊接笔可自定提示词，其余提示词随主机版本发布。 */

const TAPES = ['green', 'blue', ''];
function field(label, input) {
  const l = document.createElement('label');
  l.append(label, input);
  return l;
}
function numberInput(value, min, max, step) {
  const i = document.createElement('input');
  Object.assign(i, { type: 'number', min, max, step, value });
  return i;
}
function appendPrompt(container, c) {
  const editable = c.id === SKETCH && typeof c.defaultPrompt === 'string';
  const prompt = document.createElement('textarea');
  Object.assign(prompt, { rows: 10, spellcheck: false, readOnly: !editable, value: c.prompt });
  prompt.setAttribute('aria-label', (editable ? '小熊接笔' : c.name) + '提示词');
  const hint = document.createElement('p');
  hint.className = 'hint';
  container.append(field('提示词', prompt), hint);
  if (editable) {
    prompt.maxLength = 12000;
    const reset = document.createElement('button');
    reset.type = 'button';
    reset.className = 'tape-btn ghost';
    reset.textContent = '恢复默认提示词';
    const update = () => {
      const custom = prompt.value.trim() && prompt.value.trim() !== c.defaultPrompt.trim();
      hint.textContent = (custom ? '自定义提示词' : '默认提示词') + '。请保留 JSON 格式和字数限制。保存后下次接笔生效。';
      reset.disabled = prompt.value === c.defaultPrompt;
    };
    prompt.addEventListener('input', update);
    reset.onclick = () => {
      prompt.value = c.defaultPrompt;
      prompt.dispatchEvent(new Event('input', { bubbles: true }));
      prompt.focus();
    };
    container.append(reset);
    update();
  } else {
    hint.textContent = '提示词随主机版本发布，这里只看不改。';
  }
  return prompt;
}
function renderModules(modules, savedCall) {
  const box = $('modules');
  const open = new Set([...box.querySelectorAll('details[open]')].map((d) => d.dataset.call));
  // 保存网关或另一组模型时，保留正在改写的提示词和参数。
  const drafts = new Map();
  if (savedCall) {
    for (const form of box.querySelectorAll('form[data-dirty]')) drafts.set(form.querySelector('details').dataset.call, form);
  }
  drafts.delete(savedCall);
  box.replaceChildren(...modules.map((m, i) => {
    const sheet = document.createElement('div');
    sheet.className = 'sheet module';
    const title = document.createElement('h2');
    title.className = `tape-title ${TAPES[i % TAPES.length]}`;
    title.textContent = m.name;
    const hint = document.createElement('p');
    hint.className = 'hint';
    hint.textContent = m.hint;
    sheet.append(title, hint, ...m.calls.map((c) => drafts.get(c.id) || callForm(c, open.has(c.id))));
    return sheet;
  }));
}
function callForm(c, opened) {
  const form = document.createElement('form');
  form.className = 'call';
  const head = document.createElement('h3');
  head.className = 'call-name';
  head.textContent = c.name;
  const state = document.createElement('small');
  state.className = `call-state${c.configured ? ' on' : ''}`;
  state.textContent = c.configured ? '配好了' : '还没配好';
  head.append(state);
  const hint = document.createElement('p');
  hint.className = 'hint';
  hint.textContent = c.hint;
  const model = document.createElement('input');
  Object.assign(model, { value: c.model.model || '', placeholder: '手填，或从模型列表里选' });
  model.setAttribute('list', 'modelOptions');
  const temperature = numberInput(c.model.temperature, 0, 2, 0.1);
  const sketch = c.id === SKETCH;
  const maxTokens = sketch ? numberInput(c.model.maxTokens, 2000, 3000, 1) : numberInput(c.model.maxTokens, 1, 393216, 1);
  const timeoutMs = numberInput(c.model.timeoutMs, 1000, 600000, 1000);
  const more = document.createElement('details');
  more.dataset.call = c.id;
  more.open = opened;
  const sum = document.createElement('summary');
  sum.textContent = sketch ? '提示词与更多设置' : '更多设置';
  const grid = document.createElement('div');
  grid.className = 'grid3';
  grid.append(field('温度', temperature), field('最大输出', maxTokens), field('超时（毫秒）', timeoutMs));
  more.append(sum, grid);
  const prompt = appendPrompt(more, c);
  const save = document.createElement('button');
  save.type = 'submit';
  save.className = 'tape-btn';
  save.textContent = '保存';
  const note = document.createElement('span');
  note.className = 'msg';
  const row = document.createElement('div');
  row.className = 'row';
  row.append(save, note);
  form.append(head, hint, field('模型', model), more, row);
  form.addEventListener('input', () => {
    form.dataset.dirty = 'true';
    msg(note, '尚未保存');
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const r = await api('/api/admin/model', {
      call: c.id,
      ...(!prompt.readOnly ? { prompt: prompt.value } : {}),
      model: model.value,
      temperature: Number(temperature.value),
      maxTokens: Number(maxTokens.value),
      timeoutMs: Number(timeoutMs.value),
    });
    if (r.status === 401) return show('login');
    if (!r.ok) return msg(note, r.data.error ?? '没保存上', 'bad');
    fill(r.data, c.id);
    const fresh = $('modules').querySelector(`details[data-call="${c.id}"]`)?.closest('form')?.querySelector('.msg');
    if (fresh) msg(fresh, '保存了', 'good');
  });
  return form;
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
      // 一格可以是 { text, cls, title }：带样子的字（后台一页的状态、红铅笔）。
      if (v && typeof v === 'object') {
        td.textContent = String(v.text ?? '');
        if (v.cls) td.className = v.cls;
        if (v.title) td.title = v.title;
      } else td.textContent = String(v ?? '');
      tr.append(td);
    }
    tbody.append(tr);
  }
  t.append(thead, tbody);
  return t;
}

const SOURCE = { model: '模型', host: '主机', backup: '备份' };
const WHAT = { http: '接口', 'note-review': '每日整理', kb: '知识库寄送', backup: '自动备份', 'backup-manual': '手动备份' };
async function loadErrors() {
  const r = await api('/api/admin/errors');
  if (r.status === 401) return show('login');
  const items = r.data.items ?? [];
  const wrap = $('errors');
  wrap.textContent = '';
  wrap.append(
    table(
      ['时间', '哪里', '业务', '模型', '原因', '原稿还在'],
      items.map((it) => it.source === 'model'
        ? [fmtTime(it.ts), SOURCE.model, it.business, it.model, it.reason, it.draftKept ? '在' : '不在']
        : [fmtTime(it.ts), SOURCE[it.source] ?? it.source, [WHAT[it.what] ?? it.what, it.path].filter(Boolean).join(' '), '', it.reason, '']),
      '还没有失败记录。',
    ),
  );
}

/* ---------------- 后台、备份、主机 ---------------- */

const mbText = (bytes) => (bytes === null || bytes === undefined ? '—' : `${(bytes / 1024 / 1024).toFixed(1)} MB`);
function ago(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return '不到一分钟';
  if (m < 60) return `${m} 分钟`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} 小时 ${m % 60} 分钟`;
  return `${Math.floor(h / 24)} 天 ${h % 24} 小时`;
}
const clock = (ts) => new Date(ts).toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' });
const shortDate = (date) => date.slice(5).replace('-', '/');

const DAY = {
  ready: { text: '理好了', cls: 'st-ok' },
  running: { text: '正在理', cls: 'st-wait' },
  queued: { text: '在排队', cls: 'st-wait' },
  failed: { text: '失败了', cls: 'st-bad' },
  stopped: { text: '已停，试了 5 次没成，改好模型后会重新开始', cls: 'st-bad' },
  empty: { text: '空的一天', cls: 'st-none' },
};
function failureLine(f, what) {
  return f ? `${what}最近一次失败：${fmtTime(f.ts)}，${f.reason}。` : '';
}

async function loadBackground() {
  const r = await api('/api/admin/background');
  if (r.status === 401) return show('login');
  if (!r.ok) return msg($('backgroundMsg'), r.data.error ?? '读不到后台', 'bad');
  msg($('backgroundMsg'), `${new Date().toLocaleTimeString('zh-CN', { hour12: false })} 看的`);
  const d = r.data;
  $('backgroundSim').hidden = !d.checkTools;

  // 每日整理：一个账号一行，最近 7 天一天一格（左边是昨天）。检核把今天理过之后，今天也放在最左边。
  const past = Array.from({ length: 7 }, (_, i) => new Date(Date.parse(`${d.today}T00:00:00Z`) - (i + 1) * 86400000).toISOString().slice(0, 10));
  const hasToday = d.review.users.some((u) => u.days.some((x) => x.date === d.today));
  const dates = hasToday ? [d.today, ...past] : past;
  $('reviewHint').textContent = [
    d.review.configured
      ? `跨日以后，熊在后台把昨天理成纪要。这里是最近 7 天${hasToday ? '，加上今天（检核把今天当成已经过去）' : '（不含今天）'}每天理好了没有；没写东西的日子空着。`
      : '每日整理的模型还没配好：后台不理，日子都在排队。到「模型」一页配好就会接着理。',
    failureLine(d.review.lastFailure, '整理'),
  ].filter(Boolean).join('');
  $('reviewHint').classList.toggle('overdue', !d.review.configured);
  $('reviewDays').replaceChildren(table(
    ['账号', ...dates.map(shortDate)],
    d.review.users.map((u) => [u.user, ...dates.map((date) => {
      const day = u.days.find((x) => x.date === date);
      if (!day) return '';
      const look = DAY[day.status] ?? { text: day.status };
      if (day.status === 'failed' && day.retryAt) {
        const nth = day.attempts > 0 ? `第 ${day.attempts} 次，` : '';
        return { ...look, text: `失败了，${nth}${clock(day.retryAt)} 再试` };
      }
      return look;
    })]),
    '还没有账号。',
  ));

  // 知识库：还有几颗星没寄。
  $('kbSendHint').textContent = [
    d.kb.configured ? '打了星的，跨日以后寄进知识库。今天的星要到明天才寄，单独数出来。' : '入库的模型还没配好：星都留着，不会丢。',
    failureLine(d.kb.lastFailure, '入库'),
  ].filter(Boolean).join('');
  $('kbSendHint').classList.toggle('overdue', !d.kb.configured);
  $('kbPending').replaceChildren(table(
    ['账号', '该寄还没寄的', '今天的（明天寄）', '重试'],
    d.kb.users.map((u) => {
      const retry = u.stopped
        ? { text: '已停', cls: 'st-bad' }
        : u.attempts > 0 && u.nextAt
          ? { text: `失败 ${u.attempts} 次，${clock(u.nextAt)} 再试`, cls: 'st-bad' }
          : '';
      if (u.pending === null) return [u.user, '—', '—', '—'];
      return [u.user, u.due ? { text: `${u.due} 颗`, cls: 'st-wait' } : { text: '都寄到了', cls: 'st-ok' }, u.pending - u.due ? `${u.pending - u.due} 颗` : '', retry];
    }),
    '还没有账号。',
  ));

  // 备份：最近一次自动备份；每一种最新一份。两天多没有一份成功的自动备份，用红铅笔标出来。
  const b = d.backup;
  const box = $('backupState');
  box.textContent = '';
  const line = (text, cls = '') => {
    const p = document.createElement('p');
    p.className = `state-line${cls ? ` ${cls}` : ''}`;
    p.textContent = text;
    box.append(p);
    return p;
  };
  if (!b.on) line('这台主机关着每日自动备份（DOUBEAR_AUTO_BACKUP=0）。');
  else if (!b.lastResult) line('主机这次开起来以后还没轮到自动备份（今天已经备过，或刚开）。');
  else if (b.lastResult.ok) line(`最近一次自动备份：${fmtTime(b.lastResult.at)} 备好了 ${b.lastResult.name}。`, 'st-ok');
  else line(`最近一次自动备份：${fmtTime(b.lastResult.at)} 没成功：${b.lastResult.error}。过一会儿会再试。`, 'st-bad');
  if (b.readError) {
    line(b.readError, 'st-bad');
    return;
  }
  const auto = b.latestAuto ? `最近一份成功的自动备份：${fmtTime(b.latestAuto)}（${ago(Date.now() - Date.parse(b.latestAuto))}前）` : '还没有一份成功的自动备份';
  const why = b.latestAuto ? '超过两天了' : '';
  line(b.overdue ? `${auto}${why ? `，${why}` : ''}。去「错误记录」看看是怎么回事。` : `${auto}。`, b.overdue ? 'overdue' : '');
  const LABEL = { daily: '每日', monthly: '每月', release: '发布前', manual: '手动' };
  const latest = document.createElement('div');
  latest.className = 'table-wrap';
  latest.append(table(
    ['种类', '最新一份'],
    Object.entries(LABEL).map(([kind, label]) => [label, b.latest[kind]?.at ? fmtTime(b.latest[kind].at) : '还没有']),
    '',
  ));
  box.append(latest);
}

async function loadBackups(data) {
  let d = data;
  if (!d) {
    const r = await api('/api/admin/backups');
    if (r.status === 401) return show('login');
    if (!r.ok) {
      $('backupKinds').replaceChildren();
      return msg($('backupsMsg'), r.data.error ?? '读不到备份', 'bad');
    }
    msg($('backupsMsg'), '');
    d = r.data;
  }
  $('backupsHint').textContent = `放在 ${d.dir}。主机每天自动备一份；发布前、双击 备份.bat 也会备。还原要先停主机，再用 scripts/restore.mjs（见 docs/备份与还原.md）。`;
  const TAPE = { daily: '', monthly: 'green', release: 'blue', manual: '' };
  $('backupKinds').replaceChildren(...d.kinds.map((k) => {
    const sheet = document.createElement('div');
    sheet.className = 'sheet';
    const title = document.createElement('h3');
    title.className = `tape-title small ${TAPE[k.kind] ?? ''}`;
    title.textContent = k.label;
    const hint = document.createElement('p');
    hint.className = 'hint';
    hint.textContent = `${k.items.length} 份，最多留 ${k.keep} 份，多了自动删最旧的。`;
    const wrap = document.createElement('div');
    wrap.className = 'table-wrap';
    wrap.append(table(
      ['备份时间', '文件', '大小', '文件夹'],
      k.items.map((it) => [it.at ? fmtTime(it.at) : '—', it.files ?? '—', mbText(it.bytes), it.name]),
      '还没有。',
    ));
    sheet.append(title, hint, wrap);
    return sheet;
  }));
}

$('backupRun').addEventListener('click', async () => {
  if (!(await confirmSlip('现在备一份「手动」？主机开着也能备，要一小会儿。手动的最多留 10 份，多了删最旧的。', '备一份', $('backupSlip')))) return;
  $('backupRun').disabled = true;
  msg($('backupsMsg'), '正在备…');
  try {
    const r = await api('/api/admin/backups/run', {});
    if (r.status === 401) return show('login');
    if (!r.ok) return msg($('backupsMsg'), `没备成：${r.data.error ?? '出错了'}`, 'bad');
    const x = r.data.result;
    msg($('backupsMsg'), `备好了：${x.name}，${x.users} 个账号、${x.notes} 张没撕的便利贴，${x.files} 个文件，共 ${mbText(x.bytes)}${x.removed?.length ? `；删掉了最旧的 ${x.removed.join('、')}` : ''}。`, 'good');
    await loadBackups(r.data);
  } catch (e) {
    msg($('backupsMsg'), `没备成：${e.message}`, 'bad');
  } finally {
    $('backupRun').disabled = false;
  }
});

async function loadHost() {
  const r = await api('/api/admin/host');
  if (r.status === 401) return show('login');
  const d = r.data ?? {};
  const facts = [
    ['版本', d.version],
    ['开了多久', `${ago(d.uptimeMs ?? 0)}（${fmtTime(d.startedAt)} 开的）`],
    ['数据根', d.root],
    ['库文件', `${mbText(d.db?.bytes)}${d.db?.walBytes ? `，另有还没并进去的 ${mbText(d.db.walBytes)}（-wal）` : ''}`],
    ['账号', d.users === null ? '—' : `${d.users} 个`],
    ['更新源里的版本', d.updates ?? '没有'],
    ['管理页谁能打开', d.access === 'local' ? '只许本机' : '本机和局域网'],
    ['日界时区', `${d.timezone}（今天是 ${d.today}）`],
  ];
  $('hostFacts').replaceChildren(...facts.flatMap(([k, v]) => {
    const dt = document.createElement('dt');
    dt.textContent = k;
    const dd = document.createElement('dd');
    dd.textContent = String(v ?? '');
    return [dt, dd];
  }));
  $('hostTables').replaceChildren(table(
    ['', '多少', '表'],
    (d.tables ?? []).map((t) => [t.label, t.count === null ? '没有这张表' : t.count, t.name]),
    '',
  ));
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

const KB_KIND = { line: '一行', note: '整张', memo: '想记住' };
async function loadKb() {
  const r = await api('/api/admin/kb');
  if (r.status === 401) return show('login');
  const items = r.data?.items ?? [];
  $('kbRun').hidden = !r.data?.checkTools;
  const wrap = $('kb');
  wrap.textContent = '';
  wrap.append(
    table(
      ['寄到', '谁', '哪天', '种类', '清理后的文字', '标签'],
      items.map((it) => [fmtTime(it.createdAt), it.user, it.date, KB_KIND[it.kind] ?? it.kind, it.text, (it.tags ?? []).join('、')]),
      '还没有寄进来的。',
    ),
  );
}

async function enterPanel() {
  show('panel');
  if (!(await loadSettings())) return;
  go(location.hash.slice(1), false);
  await loadLetters();
}

async function boot() {
  const { data } = await api('/api/admin/status');
  if (data.solo) {
    personal = true;
    document.querySelector('.masthead h1').textContent = '手账熊 · 我的设置';
    document.querySelector('#page-model h2').textContent = '我的 AI';
    document.querySelector('.toc [data-page="model"]').textContent = '我的 AI';
    document.querySelector('#page-model .hint').textContent = '不配也能记。每日整理和知识库共用一个模型，小熊接笔可以单独选。使用云端接口时，待整理的内容会发给你选的服务商。修改模型可留空密钥，换地址请重填。';
    $('provider').options[0].textContent = '暂不使用（保存后移除当前密钥）';
    $('provider').querySelector('[value="mock"]').textContent = '模拟（离线试用，保存后移除当前密钥）';
    $('provider').addEventListener('change', showPersonalFields);
    $('gatewayForm').querySelector('button[type="submit"]').textContent = '保存设置';
    show('panel');
    $('logout').hidden = true;
    for (const tab of document.querySelectorAll('.toc button')) {
      if (!['model', 'backups', 'stats', 'background', 'errors', 'kb'].includes(tab.dataset.page)) tab.remove();
    }
    go('model', false);
    await loadSettings();
    return;
  }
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
  const prompt = $('personalPrompt').querySelector('textarea');
  const r = await api(personal ? '/api/admin/personal-model' : '/api/admin/gateway', {
    ...(personal ? { model: $('personalModel').value } : {}),
    ...(personal && !$('sketchModel').disabled ? { sketchModel: $('sketchModel').value } : {}),
    ...(personal && prompt && !prompt.readOnly ? { sketchPrompt: prompt.value } : {}),
    provider: $('provider').value,
    baseUrl: $('baseUrl').value,
    apiKey: $('apiKey').value,
  });
  if (!r.ok) return msg($('gatewayMsg'), r.data.error ?? '没保存上', 'bad');
  fill(r.data, 'gateway');
  msg($('gatewayMsg'), personal ? '设置已保存，可以回手账了。' : '网关保存了', 'good');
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

/* ---------------- 错误 / 统计 ---------------- */

$('errorsBtn').addEventListener('click', () => void loadErrors());
$('statsBtn').addEventListener('click', () => void loadStats());
$('kbBtn').addEventListener('click', () => void loadKb());
$('backgroundBtn').addEventListener('click', () => void loadBackground());
$('backgroundSim').addEventListener('click', async () => {
  $('backgroundSim').disabled = true;
  msg($('backgroundMsg'), '熊在跑…');
  try {
    const r = await api('/api/admin/background/simulate', {});
    if (r.status === 401) return show('login');
    if (!r.ok) return msg($('backgroundMsg'), r.data.error ?? '没跑成', 'bad');
    await loadBackground();
    msg($('backgroundMsg'), `当成 ${r.data.as ?? '明天'} 跑了一次。`);
  } catch (e) {
    msg($('backgroundMsg'), `没跑成：${e.message}`, 'bad');
  } finally {
    $('backgroundSim').disabled = false;
  }
});
$('backupsBtn').addEventListener('click', () => void loadBackups());
$('hostBtn').addEventListener('click', () => void loadHost());
$('kbRun').addEventListener('click', async () => {
  $('kbRun').disabled = true;
  $('kbMsg').textContent = '熊在理…';
  const r = await api('/api/admin/kb/simulate', {});
  $('kbRun').disabled = false;
  if (r.status === 401) return show('login');
  const d = r.data ?? {};
  $('kbMsg').textContent = d.unconfigured ? '模型还没配好，星都留着' : `当成 ${d.as ?? '明天'} 跑了一次：寄到 ${d.sent ?? 0} 条${d.left ? `，还有 ${d.left} 条没寄到` : ''}。手账翻一下日子就能看到邮戳。`;
  await loadKb();
});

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

/* ---------------- 寄信 ---------------- */
// 校验规则只在主机的 letters.ts；这里只按主机给的建议数字提醒，存不存由主机说了算。

const letterBox = {
  items: [],
  advice: { title: 12, opening: 40, change: 20, minChanges: 3, maxChanges: 5 },
  limits: { changes: 6 },
  today: '',
  current: null, // 正在改的那封（存过的）；null 是新的一封
  saved: '', // 上次存下或载入时表单的样子，用来判断有没有没存的改动
};
const chars = (text) => [...String(text ?? '')].length;
const majorOf = (number) => (/^\d+\.\d+\.\d+$/.test(number) ? number.split('.').slice(0, 2).join('.') : '');

function changeRow(text = '') {
  const li = document.createElement('li');
  const input = document.createElement('input');
  input.value = text;
  input.placeholder = '一件用户能感觉到的事';
  const count = document.createElement('small');
  count.className = 'count';
  const drop = document.createElement('button');
  drop.type = 'button';
  drop.className = 'drop-change';
  drop.textContent = '去掉这条';
  drop.title = '去掉这条';
  drop.addEventListener('click', () => {
    li.remove();
    if (!$('lChanges').children.length) $('lChanges').append(changeRow());
    refreshLetter();
  });
  li.append(input, count, drop);
  return li;
}

function readForm() {
  return {
    number: $('lNumber').value.trim(),
    series: $('lSeries').value.trim(),
    title: $('lTitle').value.trim(),
    opening: $('lOpening').value.trim(),
    changes: [...$('lChanges').querySelectorAll('input')].map((input) => input.value.trim()).filter(Boolean),
  };
}
const formKey = () => JSON.stringify(readForm());

function writeForm(letter) {
  $('lNumber').value = letter?.number ?? '';
  $('lSeries').value = letter?.series ?? '';
  $('lTitle').value = letter?.title ?? '';
  $('lOpening').value = letter?.opening ?? '';
  const list = $('lChanges');
  list.textContent = '';
  const rows = letter?.changes?.length ? letter.changes : ['', '', ''];
  for (const row of rows) list.append(changeRow(row));
}

function counter(el, length, max) {
  el.textContent = length ? `${length}/${max}` : '';
  el.classList.toggle('over', length > max);
}

/** 字数提醒、信纸预览、按钮状态：表单一动就跟着变。 */
function refreshLetter() {
  const form = readForm();
  const { advice } = letterBox;
  counter(document.querySelector('[data-count="title"]'), chars(form.title), advice.title);
  counter(document.querySelector('[data-count="opening"]'), chars(form.opening), advice.opening);
  const many = document.querySelector('[data-count="changes"]');
  many.textContent = `建议 ${advice.minChanges} 到 ${advice.maxChanges} 条，现在 ${form.changes.length} 条`;
  many.classList.toggle('over', form.changes.length < advice.minChanges || form.changes.length > advice.maxChanges);
  for (const li of $('lChanges').children) counter(li.querySelector('small'), chars(li.querySelector('input').value.trim()), advice.change);
  $('lAddChange').disabled = $('lChanges').children.length >= letterBox.limits.changes;

  const current = letterBox.current;
  const sent = current?.status === 'sent';
  const preview = $('letterPreview');
  preview.textContent = '';
  preview.append(LetterPaper.paper({
    ...form,
    major: majorOf(form.number),
    date: sent ? current.date : letterBox.today,
    draft: !sent,
  }));
  const dirty = formKey() !== letterBox.saved;
  $('letterHeading').textContent = current ? (sent ? '改这封信' : '接着写这封') : '写一封信';
  $('lSave').textContent = sent ? '存下改动' : '存草稿';
  $('lSave').disabled = !dirty && !!current;
  $('lSend').hidden = sent;
  $('lRecall').hidden = !sent;
  $('lDelete').hidden = !current || sent;
  const state = $('letterState');
  state.textContent = '';
  if (!current) state.textContent = '新的一封，还没存过。';
  else if (sent) {
    state.append('这封 ');
    const b = document.createElement('b');
    b.textContent = `${current.date ?? ''} 寄出了`;
    state.append(b, '：改了存下就是改错字，用户那边跟着变。');
  } else state.textContent = dirty ? '草稿，有没存的改动。' : '草稿，用户还看不到。';
  for (const item of $('letterShelf').children) item.setAttribute('aria-current', String(Number(item.dataset.id) === current?.id));
}

function renderShelf() {
  const shelf = $('letterShelf');
  shelf.textContent = '';
  for (const letter of letterBox.items) {
    const sent = letter.status === 'sent';
    const item = document.createElement('button');
    item.type = 'button';
    item.className = `shelf-item${sent ? ' is-sent' : ''}`;
    item.dataset.id = String(letter.id);
    item.append(LetterPaper.envelope({ ...letter, draft: !sent }));
    const note = document.createElement('span');
    note.textContent = sent ? `已寄出 · ${letter.date ?? ''}` : '草稿';
    item.append(note);
    item.addEventListener('click', () => void pick(letter.id));
    shelf.append(item);
  }
}

/** 换一封来改；手上有没存的改动时先就地问一句。 */
async function pick(id) {
  const letter = id === null ? null : letterBox.items.find((row) => row.id === id) ?? null;
  if (letter && letter.id === letterBox.current?.id) return;
  if (formKey() !== letterBox.saved && !(await confirmSlip('这封还没存，换过去会丢掉刚才的改动。', '换过去'))) return;
  load(letter);
}

function load(letter) {
  letterBox.current = letter;
  writeForm(letter);
  letterBox.saved = formKey();
  msg($('letterMsg'), '');
  answerSlip?.(false);
  if (!letter) $('lNumber').placeholder = nextNumber();
  refreshLetter();
}

/** 新的一封的编号提示：最新那封的下一号。只是提示，不填进去。 */
function nextNumber() {
  const latest = letterBox.items[0]?.number;
  if (!latest) return '0.2.0';
  const [x, y, z] = latest.split('.').map(Number);
  return `${x}.${y}.${z + 1}`;
}

function takeList(data) {
  letterBox.items = data.items ?? [];
  renderShelf();
}

async function loadLetters() {
  const r = await api('/api/admin/letters');
  if (r.status === 401) return show('login');
  if (!r.ok) return msg($('letterMsg'), r.data.error ?? '读不到来信', 'bad');
  letterBox.advice = r.data.advice ?? letterBox.advice;
  letterBox.limits = r.data.limits ?? letterBox.limits;
  letterBox.today = r.data.today ?? '';
  takeList(r.data);
  const keep = letterBox.current && letterBox.items.find((row) => row.id === letterBox.current.id);
  if (keep && formKey() === letterBox.saved) load(keep);
  else if (!letterBox.current && formKey() === letterBox.saved) load(null);
  else refreshLetter();
}

/** 存、寄、收、删都走这里：成功后表单换成主机存下的样子。 */
async function letterAction(path, body, done) {
  const buttons = document.querySelectorAll('#letterForm .actions button');
  buttons.forEach((b) => { b.disabled = true; });
  try {
    const r = await api(path, body);
    if (r.status === 401) return show('login');
    if (!r.ok) {
      msg($('letterMsg'), r.data.error ?? '没成', 'bad');
      if (r.data.items) takeList(r.data);
      return;
    }
    takeList(r.data);
    load(r.data.letter ?? null);
    const tips = r.data.letter?.advice ?? [];
    msg($('letterMsg'), tips.length ? `${done}。提醒：${tips.join('；')}` : done, 'good');
  } finally {
    buttons.forEach((b) => { b.disabled = false; });
    refreshLetter();
  }
}

$('letterForm').addEventListener('input', (e) => {
  // 编号写到一个已有的大版本时，系列名跟着那一系列。
  if (e.target === $('lNumber') && !$('lSeries').value.trim()) {
    const major = majorOf($('lNumber').value.trim());
    const same = letterBox.items.find((row) => row.major === major && row.series);
    if (same) $('lSeries').value = same.series;
  }
  refreshLetter();
});
$('lAddChange').addEventListener('click', () => {
  const row = changeRow();
  $('lChanges').append(row);
  row.querySelector('input').focus();
  refreshLetter();
});
$('letterForm').addEventListener('submit', (e) => {
  e.preventDefault();
  void letterAction('/api/admin/letters/save', { ...readForm(), id: letterBox.current?.id ?? null }, '存好了');
});
$('lSend').addEventListener('click', async () => {
  if (!(await confirmSlip('寄出后，每个人的小信封上都会亮一枚封蜡。', '寄出'))) return;
  void letterAction('/api/admin/letters/send', { ...readForm(), id: letterBox.current?.id ?? null }, '寄出了');
});
$('lRecall').addEventListener('click', async () => {
  if (!(await confirmSlip('收回成草稿后，用户那边就看不到这封了。', '收回'))) return;
  void letterAction('/api/admin/letters/recall', { id: letterBox.current.id }, '收回成草稿了');
});
$('lDelete').addEventListener('click', async () => {
  if (!(await confirmSlip('删掉这封草稿？删了就找不回来了。', '删掉'))) return;
  void letterAction('/api/admin/letters/delete', { id: letterBox.current.id }, '删掉了');
});
$('lNew').addEventListener('click', () => void pick(null));

writeForm(null);
letterBox.saved = formKey();
boot().catch((e) => msg($('loginMsg'), `载入失败：${e.message}`, 'bad'));
