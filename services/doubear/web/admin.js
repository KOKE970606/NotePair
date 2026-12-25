// 手账熊管理页：寄信、模型（网关 + 各业务模块的调用）、后台、错误记录、统计、知识库、备份、主机、密码；首次设密码、登录、退出。
// 只用原生模块和 fetch，没有框架、没有打包。信封和信纸用 /assets/looseleaf/letter.js（和桌面端同一套）。
const $ = (id) => document.getElementById(id);
const LetterPaper = window.LetterPaper;

// 静态叶节点由 language.js 更新。动态叶节点只保存取词函数；表单、选区和展开的详情始终留在原处。
const t = (key, params) => NotePair.t('admin.' + key, params);
const word = (key, params) => () => t(key, params);
const bindings = new WeakMap();
function bind(node, value, attr = 'textContent') {
  let parts = bindings.get(node);
  if (!parts) {
    parts = new Map();
    bindings.set(node, parts);
    node.dataset.local = '';
  }
  parts.set(attr, value);
  paint(node, attr, value);
}
function paint(node, attr, value) {
  const text = String((typeof value === 'function' ? value() : value) ?? '');
  if (attr === 'textContent') {
    if (node.textContent !== text) node.textContent = text;
  } else node.setAttribute(attr, text);
}
function label(node, key) {
  node.dataset.msg = 'admin.' + key;
  node.textContent = t(key);
}
function mapped(keys, id, original = id) {
  return Object.hasOwn(keys, id) ? word(keys[id]) : original;
}
const join = parts => parts.filter(Boolean).join(NotePair.locale === 'en' ? ' ' : '');

function updateTitle() {
  const title = t(personal ? 'settings' : document.body.dataset.view === 'login' ? 'signIn' : 'center');
  $('adminTitle').textContent = title;
  document.title = personal ? t('settingsTitle') : t('pageTitle', { title });
}
NotePair.onChange(() => {
  updateTitle();
  for (const node of document.querySelectorAll('[data-local]')) {
    for (const [attr, value] of bindings.get(node)) paint(node, attr, value);
  }
});
// 首次解析由共享入口完成。普通浏览器运行中修改语言时，按同一规则把新语言交给 set。
if (!window.notePairLocale) window.addEventListener('languagechange', () => {
  NotePair.set(/^zh(?:[-_]|$)/i.test(navigator.language) ? 'zh-CN' : 'en');
});

async function api(path, body) {
  try {
    const r = await fetch(path, body === undefined ? undefined : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const data = await r.json();
    if (data && typeof data === 'object') return { ok: r.ok, status: r.status, data };
  } catch { /* 断网和非 JSON 响应都交回当前操作，不能把异常或请求片段显示出来。 */ }
  return { ok: false, status: 0, data: {} };
}

function msg(el, text, kind = '') {
  bind(el, text);
  el.className = 'msg' + (kind ? ' ' + kind : '');
  if (el.id === 'sessionMsg') el.hidden = !text;
}

function failed(r, el, scope, fallback) {
  if (r.ok) return false;
  if (r.status === 401 && document.body.dataset.view === 'panel' && !personal) {
    show('login');
    msg($('loginMsg'), word('expired'), 'bad');
  } else if (personal && [401, 404].includes(r.status)) {
    msg(el, word('forbidden'), 'bad');
  } else {
    const { key, params } = NotePair.adminIssue(scope, r.data.error, fallback);
    msg(el, r.status === 413 ? word('large') : word(key, params), 'bad');
  }
  return true;
}

// 保留浏览器的约束校验，说明写在原表单里，切换时不再次触发校验或提交。
document.addEventListener('invalid', e => {
  const input = e.target;
  const form = input.form;
  if (!form) return;
  e.preventDefault();
  if (form.querySelector(':invalid') !== input) return;
  const text = input.type === 'number' ? word('numeric', { min: input.min, max: input.max, step: input.step })
    : input.type === 'url' ? word('urlRequired') : word(input.validity.valueMissing ? 'required' : 'tooShort');
  msg(form.querySelector('.msg'), text, 'bad');
  input.focus();
}, true);

function fmtTime(ts) {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return String(ts ?? '');
  return d.toLocaleString(NotePair.locale, { hourCycle: 'h23' });
}

let hostUpdateSupported = false, updateTimer, updateRequest = 0, updateState, pendingVersion = '';
function show(which) {
  document.body.dataset.view = which;
  updateTitle();
  $('setup').hidden = which !== 'setup';
  $('login').hidden = which !== 'login';
  $('panel').hidden = which !== 'panel';
  $('logout').hidden = personal || which !== 'panel';
  if (which !== 'panel') {
    if (hostUpdateSupported) {
      clearTimeout(updateTimer);
      updateRequest++;
      updateState = undefined;
      pendingVersion = '';
      $('hostUpdate').hidden = true;
    }
    $('badge').hidden = true;
    $('sessionMsg').hidden = true;
  }
}

/* ---------------- 左边的胶带目录 ---------------- */

const PAGES = ['letters', 'model', 'background', 'errors', 'stats', 'kb', 'backups', 'host', 'password'];
const SOLO_PAGES = ['model', 'background', 'errors', 'stats', 'kb', 'backups'];
function go(page, remember = true) {
  if (!(personal ? SOLO_PAGES : PAGES).includes(page)) page = personal ? 'model' : 'letters';
  for (const section of document.querySelectorAll('.page')) section.hidden = section.dataset.page !== page;
  for (const tab of document.querySelectorAll('.toc button')) tab.setAttribute('aria-current', String(tab.dataset.page === page));
  if (remember && location.hash !== `#${page}`) history.replaceState(null, '', `#${page}`);
  if (page === 'errors') void loadErrors();
  if (page === 'stats') void loadStats();
  if (page === 'kb') void loadKb();
  if (page === 'background') void loadBackground();
  if (page === 'backups') void loadBackups();
  if (page === 'host') void loadHost();
  if (hostUpdateSupported && updateState) paintUpdate();
}
for (const tab of document.querySelectorAll('.toc button')) tab.addEventListener('click', () => go(tab.dataset.page));

/* ---------------- 就地确认：一张纸片，不弹系统框 ---------------- */

// 寄信一页用 #confirmSlip；别的页面可以给自己那张（例如备份一页的 #backupSlip）。同一时刻只开一张。
let answerSlip = null;
function confirmSlip(text, yes, slip = $('confirmSlip')) {
  answerSlip?.(false);
  bind(slip.querySelector('p'), word(text));
  bind(slip.querySelector('[data-answer="yes"]'), word(yes));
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
  if (e.key === 'Escape' && !e.isComposing) answerSlip?.(false);
});

/* ---------------- 设置 ---------------- */

let personal = Boolean(window.notePairLocale);
const MODULE_NAMES = { daily: 'daily', stars: 'stars' };
const MODULE_HINTS = { daily: 'dailyHint', stars: 'starsHint' };
const CALL_NAMES = { 'daily-summary': 'digest', 'kb-ingest': 'ingest', 'kb-summary': 'summary' };
const CALL_HINTS = { 'daily-summary': 'digestHint', 'kb-ingest': 'ingestHint', 'kb-summary': 'summaryHint' };
const ARCHIVE_SOURCES = ['codexPhotos', 'antigravityPhotos'];
const ARCHIVE_STATES = {
  off: 'codexOff', unavailable: 'codexUnavailable', idle: 'codexIdle', running: 'codexRunning',
  retry: 'codexRetry', limited: 'codexLimited', missing: 'codexMissing',
};
const nameOf = (keys, item) => Object.hasOwn(keys, item.id) ? t(keys[item.id]) : item.name;
const promptName = c => () => t('promptName', { name: nameOf(CALL_NAMES, c) });

function showPersonalFields() {
  const compatible = $('provider').value === 'compatible';
  for (const key of ['baseUrl', 'apiKey', 'personalModel']) {
    $(key).parentElement.hidden = !compatible;
    $(key).disabled = !compatible;
  }
  $('testBtn').hidden = !compatible;
  $('modelsBtn').hidden = !compatible;
}

// 只展示和提交当前单机主机支持的来源。旧版可能只有 Codex。
function showPhotoSettings(settings, refresh = false) {
  for (const id of ARCHIVE_SOURCES) {
    const input = $(id);
    const edited = refresh && input.checked !== input.defaultChecked;
    input.parentElement.hidden = typeof settings[id] !== 'boolean';
    input.defaultChecked = settings[id] === true;
    if (!edited || input.parentElement.hidden) input.checked = input.defaultChecked;
  }
  $('codexPhotoSettings').hidden = ARCHIVE_SOURCES.every(id => $(id).parentElement.hidden);
  showCodexProgress(settings);
}

// 只提交手动改过的来源，避免保存模型时覆盖熊 CLI 刚刚改过的选择。
function changedPhotoSettings() {
  const fields = {};
  for (const id of ARCHIVE_SOURCES) {
    const input = $(id);
    if (!input.parentElement.hidden && input.checked !== input.defaultChecked) fields[id] = input.checked;
  }
  return fields;
}

function showCodexProgress(settings) {
  const enabled = ARCHIVE_SOURCES.some(id => settings[id] === true);
  const progress = settings.codexProgress;
  $('codexRefresh').hidden = !enabled || !progress;
  bind($('codexProgress'), () => {
    if (!progress) return '';
    const state = !enabled ? 'off' : progress.state === 'off' ? 'idle' : progress.state;
    const status = Object.hasOwn(ARCHIVE_STATES, state) ? t(ARCHIVE_STATES[state]) : t('loadFailed');
    return state === 'off' ? status : status + ' · ' + t('codexCounts', progress);
  });
}

// 刷新也同步熊 CLI 改过的开关，保留尚未保存的模型、密钥和勾选。
$('codexRefresh').addEventListener('click', async () => {
  $('codexRefresh').disabled = true;
  const r = await api('/api/admin/settings');
  if (r.ok) showPhotoSettings(r.data, true);
  else bind($('codexProgress'), word('loadFailed'));
  $('codexRefresh').disabled = false;
});

// 这里仅提示遮罩尾号。提交时由主机核对最新的地址和密钥。
function showKeyHint({ baseUrl, hasKey, keyMasked }) {
  const address = $('baseUrl');
  const clean = value => value.trim().replace(/\/+$/, '');
  const saved = clean(baseUrl || '');
  const mask = /^••••.{0,4}$/u.test(keyMasked) ? keyMasked : '••••';
  const update = () => {
    const reuse = hasKey && saved && clean(address.value) === saved;
    bind($('apiKey'), reuse ? word('savedKey', { mask }) : word('noKey'), 'placeholder');
  };
  address.oninput = update;
  update();
}

function fill(s, savedCall) {
  // 旧客户端的独立接笔配置留在主机，模板册不使用模型。
  const modules = s.modules.map(m => ({ ...m, calls: m.calls.filter(c => c.id !== 'sketch-assist') })).filter(m => m.calls.length);
  if (!savedCall || savedCall === 'gateway') {
    $('provider').value = s.gateway.provider || '';
    $('baseUrl').value = s.gateway.baseUrl || '';
    $('apiKey').value = '';
    showKeyHint(s.gateway);
  }
  if (personal) {
    const calls = modules.flatMap(m => m.calls);
    showPhotoSettings(s);
    $('personalModel').value = s.gateway.provider === 'compatible' ? calls.find(c => c.id === 'daily-summary').model.model : '';
    $('modules').replaceChildren(...calls.map(c => {
      const details = document.createElement('details');
      details.className = 'read-prompt';
      const title = document.createElement('summary');
      bind(title, promptName(c));
      details.append(title);
      appendPrompt(details, c);
      return details;
    }));
    showPersonalFields();
    return;
  }
  renderModules(modules, savedCall);
  const calls = modules.flatMap((m) => m.calls.map((c) => ({ ...c, module: m })));
  const missing = calls.filter((c) => !c.configured);
  const badge = $('badge');
  badge.hidden = false;
  bind(badge, !missing.length ? word('allReady') : () => t(missing.length === 1 ? 'missingOne' : 'missingMany', {
    group: nameOf(MODULE_NAMES, missing[0].module), call: nameOf(CALL_NAMES, missing[0]), count: missing.length,
  }));
  badge.classList.toggle('on', !missing.length);
}

/* ---------------- 业务模块：一个模块一张纸，每个调用一组设置 ----------------
   第一层只有模型；温度、最大输出、超时、提示词收在「更多设置」里。
   提示词随主机版本发布。 */

const TAPES = ['green', 'blue', ''];
function field(label, input) {
  const l = document.createElement('label');
  const caption = document.createElement('span');
  bind(caption, word(label));
  l.append(caption, input);
  return l;
}
function numberInput(value, min, max, step) {
  const i = document.createElement('input');
  Object.assign(i, { type: 'number', min, max, step, value });
  return i;
}
function appendPrompt(container, c) {
  const prompt = document.createElement('textarea');
  Object.assign(prompt, { rows: 10, spellcheck: false, readOnly: true, value: c.prompt });
  bind(prompt, promptName(c), 'aria-label');
  if (NotePair.adminMissingPrompt(c.prompt)) {
    prompt.value = '';
    bind(prompt, word('noPrompt'), 'placeholder');
  }
  const hint = document.createElement('p');
  hint.className = 'hint';
  container.append(field('prompt', prompt), hint);
  bind(hint, word('promptHint'));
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
    bind(title, mapped(MODULE_NAMES, m.id, m.name));
    const hint = document.createElement('p');
    hint.className = 'hint';
    bind(hint, mapped(MODULE_HINTS, m.id, m.hint));
    sheet.append(title, hint, ...m.calls.map((c) => drafts.get(c.id) || callForm(c, open.has(c.id))));
    return sheet;
  }));
}
function callForm(c, opened) {
  const form = document.createElement('form');
  form.className = 'call';
  const head = document.createElement('h3');
  head.className = 'call-name';
  const name = document.createElement('span');
  bind(name, mapped(CALL_NAMES, c.id, c.name));
  const state = document.createElement('small');
  state.className = `call-state${c.configured ? ' on' : ''}`;
  bind(state, word(c.configured ? 'ready' : 'missing'));
  head.append(name, state);
  const hint = document.createElement('p');
  hint.className = 'hint';
  bind(hint, mapped(CALL_HINTS, c.id, c.hint));
  const model = document.createElement('input');
  model.value = c.model.model || '';
  bind(model, word('modelPh'), 'placeholder');
  model.setAttribute('list', 'modelOptions');
  const temperature = numberInput(c.model.temperature, 0, 2, 0.1);
  const maxTokens = numberInput(c.model.maxTokens, 1, 393216, 1);
  const timeoutMs = numberInput(c.model.timeoutMs, 1000, 600000, 1000);
  const more = document.createElement('details');
  more.dataset.call = c.id;
  more.open = opened;
  const sum = document.createElement('summary');
  bind(sum, word('more'));
  const grid = document.createElement('div');
  grid.className = 'grid3';
  grid.append(field('temperature', temperature), field('maxTokens', maxTokens), field('timeout', timeoutMs));
  more.append(sum, grid);
  appendPrompt(more, c);
  const save = document.createElement('button');
  save.type = 'submit';
  save.className = 'tape-btn';
  bind(save, word('save'));
  const note = document.createElement('span');
  note.className = 'msg';
  note.setAttribute('role', 'status');
  const row = document.createElement('div');
  row.className = 'row';
  row.append(save, note);
  form.append(head, hint, field('model', model), more, row);
  form.addEventListener('input', () => {
    form.dataset.dirty = 'true';
    msg(note, word('unsaved'));
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    msg(note, word('saving'));
    const r = await api('/api/admin/model', {
      call: c.id,
      model: model.value,
      temperature: Number(temperature.value),
      maxTokens: Number(maxTokens.value),
      timeoutMs: Number(timeoutMs.value),
    });
    if (failed(r, note, 'model', 'saveFailed')) return;
    fill(r.data, c.id);
    const fresh = $('modules').querySelector(`details[data-call="${c.id}"]`)?.closest('form')?.querySelector('.msg');
    if (fresh) msg(fresh, word('saved'), 'good');
  });
  return form;
}

async function loadSettings() {
  msg($('modelMsg'), word('reading'));
  const r = await api('/api/admin/settings');
  if (failed(r, $('modelMsg'), 'model', 'loadFailed')) return false;
  msg($('modelMsg'), '');
  fill(r.data);
  return true;
}

/* ---------------- 对话记手账：两个开关即时保存，不随模型或照片设置一起提交。 ---------------- */

const WORK_STATES = {
  off: 'workOff', unavailable: 'workUnavailable', limited: 'workLimited', retry: 'workRetry',
  idle: 'workIdle', running: 'workRunning', missing: 'workMissing',
};
const WORK_ISSUES = {
  quota: 'workQuota', request: 'workRequest', timeout: 'workTimeout', local: 'workLocal',
  length: 'workLength', format: 'workFormat', filtered: 'workFiltered',
  rejected: 'workRejected', rate: 'workRate', auth: 'workAuth',
};
const LARK_ISSUES = {
  unavailable: 'workLarkUnavailable', retry: 'workLarkRetry', partial: 'workLarkPartial',
};

function validWorkPage({ today, status }) {
  return typeof today === 'string' && /^\d{4}-\d\d-\d\d$/.test(today)
    && typeof status?.enabled === 'boolean' && typeof status.lark === 'boolean' && (status.enabled || !status.lark)
    && typeof status.state === 'string' && Object.hasOwn(WORK_STATES, status.state) && status.enabled === (status.state !== 'off')
    && ['pending', 'notes', 'boards', 'open', 'captions'].every(k => Number.isSafeInteger(status[k]) && status[k] >= 0);
}

// 异常只按约定类别显示本地译文，不把模型或飞书报文带到页面上。
function workStateText({ enabled, state, issue, lark, larkIssue }) {
  if (!enabled) return t('workOff');
  let text = t(WORK_STATES[state]);
  if ((state === 'retry' || state === 'running') && typeof issue === 'string' && Object.hasOwn(WORK_ISSUES, issue))
    text = t('workRetryReason', { reason: t(WORK_ISSUES[issue]) });
  if (lark && typeof larkIssue === 'string' && Object.hasOwn(LARK_ISSUES, larkIssue))
    text += ' · ' + t(LARK_ISSUES[larkIssue]);
  return text;
}

function showWorkSettings() {
  const toggle = $('workToggle'), lark = $('workLark'), refresh = $('workRefresh'), progress = $('workProgress');
  $('workSettings').hidden = false;

  async function loadWork(body) {
    if (refresh.disabled) return;
    toggle.disabled = lark.disabled = refresh.disabled = true;
    msg(progress, word(body ? 'saving' : 'reading'));
    const r = await api('/api/admin/work-journal', body);
    refresh.disabled = false;
    const { status } = r.data;
    if (!r.ok || !validWorkPage(r.data) ||
        (body && (status.enabled !== body.enabled || status.lark !== body.lark))) {
      // 写入结果不明时只能刷新，不能把未确认的勾选当作下一次授权。
      toggle.indeterminate = lark.indeterminate = true;
      msg(progress, word('workUnconfirmed'), 'bad');
      return;
    }
    toggle.indeterminate = lark.indeterminate = false;
    toggle.checked = status.enabled;
    lark.checked = status.lark;
    toggle.disabled = false;
    lark.disabled = !status.enabled;
    msg(progress, () => {
      const counts = status.enabled || status.notes || status.boards || status.captions || status.open;
      return workStateText(status) + (counts ? ' · ' + t('workCounts', status) : '');
    });
  }
  toggle.addEventListener('change', () => {
    if (!toggle.disabled) void loadWork({ enabled: toggle.checked, lark: false });
  });
  lark.addEventListener('change', () => {
    if (!lark.disabled) void loadWork({ enabled: true, lark: lark.checked });
  });
  refresh.addEventListener('click', () => void loadWork());
  void loadWork();
}

function table(headers, rows, emptyText) {
  if (!rows.length) {
    const d = document.createElement('div');
    d.className = 'empty';
    bind(d, word(emptyText));
    return d;
  }
  const t = document.createElement('table');
  const thead = document.createElement('thead');
  const htr = document.createElement('tr');
  for (const h of headers) {
    const th = document.createElement('th');
    bind(th, h);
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
        bind(td, v.text);
        if (v.cls) td.className = v.cls;
        if (v.title) td.title = v.title;
      } else if (typeof v === 'function') bind(td, v);
      else td.textContent = String(v ?? '');
      tr.append(td);
    }
    tbody.append(tr);
  }
  t.append(thead, tbody);
  return t;
}

const SOURCE = { model: 'model', host: 'host', backup: 'backup' };
const WHAT = { http: 'http', 'note-review': 'daily', kb: 'kbDelivery', backup: 'autoBackup', 'backup-manual': 'manualBackup' };
const BACKUP = { daily: 'dailyBackup', monthly: 'monthly', release: 'release', manual: 'manual' };
const TABLE = { notes: 'notes', note_assets: 'photos', note_daily_reviews: 'daily', kb_items: 'entries', letters: 'mail' };
const KB_KIND = { line: 'line', note: 'note', sketch: 'sketch', memo: 'memo' };
const headers = (...keys) => keys.map(key => word(key));

async function readPage(page) {
  const note = $(page + 'Msg');
  msg(note, word('reading'));
  const r = await api('/api/admin/' + page);
  if (failed(r, note, page === 'backups' ? 'backup' : page, 'loadFailed')) return null;
  msg(note, '');
  return r.data;
}

async function loadErrors() {
  const d = await readPage('errors');
  if (!d) return;
  // 原文只放在日志列，用纯文本显示。提示和后台摘要不回显异常。
  $('errors').replaceChildren(table(
    headers('time', 'source', 'business', 'model', 'reason', 'kept'),
    d.items.map(it => it.source === 'model'
      ? [() => fmtTime(it.ts), word('model'), it.business, it.model, it.reason, word(it.draftKept ? 'yes' : 'no')]
      : [() => fmtTime(it.ts), mapped(SOURCE, it.source),
        () => [Object.hasOwn(WHAT, it.what) ? t(WHAT[it.what]) : it.what, it.path].filter(Boolean).join(' '), '', it.reason, '']),
    'noErrors',
  ));
}

/* ---------------- 后台、备份、主机 ---------------- */

const mbText = bytes => bytes == null ? '—' : t('sizeMb', { size: (bytes / 1024 / 1024).toFixed(1) });
function ago(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return t('underMinute');
  if (m < 60) return t('minutes', { m });
  const h = Math.floor(m / 60);
  if (h < 24) return t('hours', { h, m: m % 60 });
  return t('days', { d: Math.floor(h / 24), h: h % 24 });
}
const clock = ts => new Date(ts).toLocaleTimeString(NotePair.locale, { hourCycle: 'h23', hour: '2-digit', minute: '2-digit' });
const shortDate = date => date.slice(5).replace('-', '/');

const DAY = {
  ready: { text: word('done'), cls: 'st-ok' },
  running: { text: word('running'), cls: 'st-wait' },
  queued: { text: word('queued'), cls: 'st-wait' },
  failed: { text: word('failed'), cls: 'st-bad' },
  stopped: { text: word('stopped'), cls: 'st-bad' },
  empty: { text: word('empty'), cls: 'st-none' },
};
function failureLine(f, task) {
  return f ? t('recentFailure', { task: t(task), time: fmtTime(f.ts) }) : '';
}
const retryText = (count, ts) => () => t(count > 0 ? 'retryCount' : 'retryAt', { count, time: clock(ts) });
const stars = count => word(count === 1 ? 'oneStar' : 'manyStars', { count });

async function loadBackground() {
  const d = await readPage('background');
  if (!d) return false;
  const checked = new Date();
  msg($('backgroundMsg'), () => t('checked', { time: checked.toLocaleTimeString(NotePair.locale, { hourCycle: 'h23' }) }));
  $('backgroundSim').hidden = personal || !d.checkTools;

  // 日期键始终按主机的日界计算，不受设备时区影响。
  const past = Array.from({ length: 7 }, (_, i) => new Date(Date.parse(d.today + 'T00:00:00Z') - (i + 1) * 86400000).toISOString().slice(0, 10));
  const hasToday = d.review.users.some(u => u.days.some(x => x.date === d.today));
  const dates = hasToday ? [d.today, ...past] : past;
  bind($('reviewHint'), () => join([
    d.review.configured ? t(hasToday ? 'reviewToday' : 'reviewWeek') : t('noDigest', { page: t(personal ? 'myAI' : 'models') }),
    failureLine(d.review.lastFailure, 'daily'),
  ]));
  $('reviewHint').classList.toggle('overdue', !d.review.configured);
  $('reviewDays').replaceChildren(table(
    [word('account'), ...dates.map(shortDate)],
    d.review.users.map(u => [u.user, ...dates.map(date => {
      const day = u.days.find(x => x.date === date);
      if (!day) return '';
      if (day.status === 'failed' && day.retryAt) return { cls: 'st-bad', text: retryText(day.attempts, day.retryAt) };
      return Object.hasOwn(DAY, day.status) ? DAY[day.status] : day.status;
    })]),
    'noAccounts',
  ));
  bind($('kbSendHint'), () => join([t(d.kb.configured ? 'kbQueue' : 'noIngest'), failureLine(d.kb.lastFailure, 'ingest')]));
  $('kbSendHint').classList.toggle('overdue', !d.kb.configured);
  $('kbPending').replaceChildren(table(
    headers('account', 'due', 'tomorrowCount', 'retry'),
    d.kb.users.map(u => {
      const retry = u.stopped
        ? { text: word('halted'), cls: 'st-bad' }
        : u.attempts > 0 && u.nextAt ? { text: retryText(u.attempts, u.nextAt), cls: 'st-bad' } : '';
      if (u.pending === null) return [u.user, '—', '—', '—'];
      return [u.user, u.due ? { text: stars(u.due), cls: 'st-wait' } : { text: word('caughtUp'), cls: 'st-ok' },
        u.pending - u.due ? stars(u.pending - u.due) : '', retry];
    }),
    'noAccounts',
  ));

  const b = d.backup;
  const box = $('backupState');
  box.replaceChildren();
  const line = (text, cls = '') => {
    const p = document.createElement('p');
    p.className = 'state-line ' + cls;
    bind(p, text);
    box.append(p);
  };
  if (!b.on) line(word('autoOff'));
  else if (!b.lastResult) line(word('autoPending'));
  else if (b.lastResult.ok) line(() => t('autoDone', { time: fmtTime(b.lastResult.at), name: b.lastResult.name }), 'st-ok');
  else line(() => t('autoFailed', { time: fmtTime(b.lastResult.at) }), 'st-bad');
  if (b.readError) {
    line(word('backupRead'), 'st-bad');
    return true;
  }
  line(() => join([
    b.latestAuto ? t('latestAuto', { time: fmtTime(b.latestAuto), ago: ago(checked - Date.parse(b.latestAuto)) }) : t('neverAuto'),
    b.overdue ? t(b.latestAuto ? 'overdue' : 'seeLog') : '',
  ]), b.overdue ? 'overdue' : '');
  const latest = document.createElement('div');
  latest.className = 'table-wrap';
  latest.append(table(
    headers('kind', 'latest'),
    Object.entries(BACKUP).map(([kind, key]) => [word(key), b.latest[kind]?.at ? () => fmtTime(b.latest[kind].at) : word('noneYet')]),
    'noBackups',
  ));
  box.append(latest);
  return true;
}

async function loadBackups(data) {
  const d = data || await readPage('backups');
  if (!d) return;
  bind($('backupsHint'), word(personal ? 'soloBackups' : 'backupHint', { dir: d.dir }));
  const TAPE = { daily: '', monthly: 'green', release: 'blue', manual: '' };
  $('backupKinds').replaceChildren(...d.kinds.map(k => {
    const sheet = document.createElement('div');
    sheet.className = 'sheet';
    const title = document.createElement('h3');
    title.className = 'tape-title small ' + (TAPE[k.kind] ?? '');
    bind(title, mapped(BACKUP, k.kind, k.label));
    const hint = document.createElement('p');
    hint.className = 'hint';
    bind(hint, word('retention', { count: k.items.length, keep: k.keep }));
    const wrap = document.createElement('div');
    wrap.className = 'table-wrap';
    wrap.append(table(
      headers('backupTime', 'files', 'size', 'folder'),
      k.items.map(it => [it.at ? () => fmtTime(it.at) : '—', it.files ?? '—', () => mbText(it.bytes), it.name]),
      'noBackups',
    ));
    sheet.append(title, hint, wrap);
    return sheet;
  }));
}

$('backupRun').addEventListener('click', async () => {
  if (!(await confirmSlip('confirmBackup', 'doBackup', $('backupSlip')))) return;
  $('backupRun').disabled = true;
  msg($('backupsMsg'), word('backingUp'));
  try {
    const r = await api('/api/admin/backups/run', {});
    if (failed(r, $('backupsMsg'), 'backup', 'backupFailed')) return;
    const x = r.data.result;
    msg($('backupsMsg'), () => join([
      t('backupDone', { ...x, size: mbText(x.bytes) }),
      x.removed?.length ? t('removed', { names: x.removed.join(t('separator')) }) : '',
    ]), 'good');
    await loadBackups(r.data);
  } finally {
    $('backupRun').disabled = false;
  }
});

async function loadHost() {
  const d = await readPage('host');
  if (!d) return;
  const facts = [
    ['version', NotePair.adminDev(d.version) ? word('dev') : d.version],
    ['uptime', () => t('since', { duration: ago(d.uptimeMs), time: fmtTime(d.startedAt) })],
    ['root', d.root],
    ['database', () => d.db.walBytes ? t('wal', { size: mbText(d.db.bytes), wal: mbText(d.db.walBytes) }) : mbText(d.db.bytes)],
    ['account', d.users === null ? '—' : word('accountCount', { count: d.users })],
    ['updateVersion', d.updates ?? word('none')],
    ['access', word(d.access === 'local' ? 'local' : 'lan')],
    ['timezone', word('zoneToday', { zone: d.timezone, today: d.today })],
  ];
  $('hostFacts').replaceChildren(...facts.flatMap(([k, v]) => {
    const dt = document.createElement('dt');
    bind(dt, word(k));
    const dd = document.createElement('dd');
    bind(dd, v);
    return [dt, dd];
  }));
  $('hostTables').replaceChildren(table(
    headers('records', 'count', 'table'),
    d.tables.map(row => [mapped(TABLE, row.name, row.label), row.count === null ? word('noTable') : row.count, row.name]),
    'noTables',
  ));
}

async function loadStats() {
  const d = await readPage('stats');
  if (!d) return;
  $('stats').replaceChildren(table(
    headers('business', 'calls', 'success', 'failed', 'elapsed', 'inputTokens', 'outputTokens'),
    d.items.map(it => [it.business, it.count, it.ok, it.fail, it.durationMs, it.promptTokens, it.completionTokens]),
    'noCalls',
  ));
}

async function loadKb() {
  const d = await readPage('kb');
  if (!d) return false;
  $('kbRun').hidden = personal || !d.checkTools;
  $('kb').replaceChildren(table(
    headers('delivered', 'who', 'day', 'kind', 'cleaned', 'tags'),
    d.items.map(it => [() => fmtTime(it.createdAt), it.user, it.date, mapped(KB_KIND, it.kind), it.text, () => (it.tags ?? []).join(t('separator'))]),
    'noItems',
  ));
  return true;
}

// 仅官方自部署包的本机管理页启用。轮询只读状态，只有管理员按下的那一次会发升级请求。
const updateMessages = {
  checking: 'hostChecking', current: 'hostCurrent', ready: 'hostReady', offline: 'hostOffline',
  downloading: 'hostDownloading', saving: 'hostSaving', restarting: 'hostRestarting',
  updated: 'hostUpdated', busy: 'hostBusy', backupFailed: 'hostBackupFailed',
  downloadFailed: 'hostDownloadFailed', rolledBack: 'hostRollback',
};
const updateRetry = ['downloadFailed', 'backupFailed', 'rolledBack', 'busy'];
const preparingMessages = { manifest: 'hostManifest', rollback: 'hostRollbackPrep', unpack: 'hostUnpack' };

function transferMessage(file) {
  const item = file.kind === 'host' ? (file.rollback ? 'hostRollbackPackage' : 'hostPackage')
    : (file.rollback ? 'hostRollbackClient' : 'hostClientPackage');
  const action = file.stage === 'verifying' ? 'hostVerifying' : file.stage === 'probing' ? 'hostProbe'
    : file.switched ? 'hostSwitched' : 'hostTransfer';
  return () => t(action, { item: t(item), version: file.version });
}

function transferInfo({ bytes, total, source, speed, eta, stage }) {
  const size = n => n >= 1e6 ? (n / 1e6).toFixed(1) + ' MB'
    : n >= 1e3 ? (n / 1e3).toFixed(1) + ' KB' : Math.round(n) + ' B';
  const parts = [Math.floor(bytes / total * 100) + '%', size(bytes) + ' / ' + size(total)];
  if (source === 'github') parts.push('GitHub');
  if (source === 'cnb') parts.push(t('hostCNB'));
  if (stage === 'download' && speed > 0) {
    parts.push(size(speed) + '/s');
    if (eta > 0) parts.push(eta >= 60 ? t('hostEtaMinutes', { minutes: Math.ceil(eta / 60) })
      : t('hostEta', { seconds: Math.ceil(eta) }));
  }
  return parts.join(' · ');
}

function paintUpdate() {
  const { phase, current, target, notes, preparing, transfer } = updateState;
  $('hostUpdate').hidden = !target && $('page-host').hidden;
  bind($('hostUpdateTitle'), word(target ? 'hostNew' : 'hostVersion', { current, target }));
  bind($('hostUpdateNotes'), () => notes?.[NotePair.locale === 'en' ? 'en' : 'zh'] ?? '');
  const retry = updateRetry.includes(phase);
  // 原目录启动的旧版升级程序只有粗略阶段，不能用猜测的百分比代替进度。
  const file = phase === 'downloading' && transfer;
  const key = phase === 'downloading' && preparing ? preparingMessages[preparing] : updateMessages[phase];
  const message = file ? transferMessage(file) : word(key, { current });
  msg($('hostUpdateMsg'), message, retry ? 'bad' : phase === 'updated' ? 'good' : '');
  $('hostTransfer').hidden = !file;
  if (file) {
    $('hostProgress').max = file.total;
    $('hostProgress').value = file.bytes;
    bind($('hostTransferInfo'), () => transferInfo(file));
  }
  $('hostInstall').hidden = !target || (phase !== 'ready' && !retry);
  $('hostInstall').disabled = !!pendingVersion;
  bind($('hostInstall'), word(retry ? 'hostRetry' : 'hostInstall', { target }));
}

async function pollUpdate(install) {
  clearTimeout(updateTimer);
  const request = ++updateRequest;
  const response = await api('/api/admin/host-update', install ? { target: install } : undefined);
  if (request !== updateRequest || document.body.dataset.view !== 'panel') return;
  if (response.status === 401) {
    // 主机切换后原来的管理会话失效。先核对实际版本，再提示重新登录。
    const actual = pendingVersion && await api('/api/version');
    if (request !== updateRequest) return;
    const success = actual?.ok && actual.data.version === pendingVersion;
    const key = !actual?.ok ? 'expired' : success ? 'hostUpdatedLogin' : 'hostRollbackLogin';
    show('login');
    msg($('loginMsg'), word(key, { current: actual?.data?.version }), success ? 'good' : 'bad');
    return;
  }
  if ((response.ok || response.status === 409) && Object.hasOwn(updateMessages, response.data.phase)) {
    updateState = response.data;
    pendingVersion = ['downloading', 'saving', 'restarting'].includes(updateState.phase) ? updateState.target : '';
    paintUpdate();
  } else if (pendingVersion) {
    $('hostTransfer').hidden = true;
    msg($('hostUpdateMsg'), word('hostReconnect'));
  }
  updateTimer = setTimeout(pollUpdate, pendingVersion || updateState?.phase === 'checking' ? 1200 : 30000);
}
$('hostInstall').addEventListener('click', () => {
  if (!hostUpdateSupported || pendingVersion || !updateState?.target) return;
  pendingVersion = updateState.target;
  $('hostInstall').disabled = true;
  void pollUpdate(pendingVersion);
});

async function enterPanel() {
  show('panel');
  if (hostUpdateSupported) void pollUpdate();
  // 即使取信延迟或中断，空表单的标题、按钮和读屏名称也要齐全。
  refreshLetter();
  const loaded = await loadSettings();
  if (document.body.dataset.view !== 'panel') return;
  go(loaded ? location.hash.slice(1) : 'model', false);
  await loadLetters();
}

async function boot() {
  const { ok, data } = await api('/api/admin/status');
  if (!ok || !(data.solo || typeof data.passwordSet === 'boolean') || (personal && !data.solo)) throw Error('status');
  hostUpdateSupported = !data.solo && data.hostUpdate === true;
  if (data.solo) {
    personal = true;
    label(document.querySelector('#page-model h2'), 'myAI');
    label(document.querySelector('.toc [data-page="model"]'), 'myAI');
    label(document.querySelector('#page-model .hint'), 'soloHint');
    label($('provider').options[0], 'off');
    label($('provider').querySelector('[value="mock"]'), 'offline');
    $('provider').addEventListener('change', showPersonalFields);
    label($('gatewayForm').querySelector('button[type="submit"]'), 'saveSettings');
    for (const tab of document.querySelectorAll('.toc button')) {
      if (!SOLO_PAGES.includes(tab.dataset.page)) tab.remove();
    }
    showPersonalFields();
    show('panel');
    go('model', false);
    window.addEventListener('hashchange', () => {
      if (location.hash === '#model') go('model', false);
    });
    if (data.workJournal === true) showWorkSettings();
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
  if (pw !== $('setupPw2').value) return msg($('setupMsg'), word('mismatch'), 'bad');
  msg($('setupMsg'), word('saving'));
  const r = await api('/api/admin/setup', { password: pw });
  if (failed(r, $('setupMsg'), 'password', 'saveFailed')) return;
  $('setupPw').value = '';
  $('setupPw2').value = '';
  msg($('setupMsg'), '');
  await enterPanel();
});

$('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  msg($('loginMsg'), word('signingIn'));
  const r = await api('/api/admin/login', { password: $('loginPw').value });
  if (failed(r, $('loginMsg'), 'password', 'loginFailed')) return;
  $('loginPw').value = '';
  msg($('loginMsg'), '');
  await enterPanel();
});

$('logout').addEventListener('click', async () => {
  const r = await api('/api/admin/logout', {});
  if (failed(r, $('sessionMsg'), 'logout', 'logoutFailed')) return;
  msg($('sessionMsg'), '');
  show('login');
});

/* ---------------- 网关 ---------------- */

$('gatewayForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  msg($('gatewayMsg'), word('saving'));
  const r = await api(personal ? '/api/admin/personal-model' : '/api/admin/gateway', {
    ...(personal ? { model: $('personalModel').value, ...changedPhotoSettings() } : {}),
    provider: $('provider').value,
    baseUrl: $('baseUrl').value,
    apiKey: $('apiKey').value,
  });
  if (failed(r, $('gatewayMsg'), 'model', 'saveFailed')) return;
  fill(r.data, 'gateway');
  msg($('gatewayMsg'), word(personal ? 'settingsSaved' : 'gatewaySaved'), 'good');
});

async function probe(resultKey) {
  const btns = [$('testBtn'), $('modelsBtn')];
  btns.forEach((b) => {
    b.disabled = true;
  });
  msg($('gatewayMsg'), word(resultKey === 'connected' ? 'testing' : 'listing'));
  const t0 = Date.now();
  try {
    const r = await api('/api/admin/test', {
      provider: $('provider').value,
      baseUrl: $('baseUrl').value,
      apiKey: $('apiKey').value,
    });
    if (failed({ ...r, ok: r.ok && r.data.ok }, $('gatewayMsg'), 'probe', 'probeFailed')) return;
    const models = r.data.models ?? [];
    const dl = $('modelOptions');
    dl.textContent = '';
    for (const id of models) {
      const o = document.createElement('option');
      o.value = id;
      dl.append(o);
    }
    msg($('gatewayMsg'), word(resultKey, { count: models.length, ms: Date.now() - t0 }), 'good');
  } finally {
    btns.forEach((b) => {
      b.disabled = false;
    });
  }
}

$('testBtn').addEventListener('click', () => probe('connected'));
$('modelsBtn').addEventListener('click', () => probe('listed'));

/* ---------------- 错误 / 统计 ---------------- */

$('errorsBtn').addEventListener('click', () => void loadErrors());
$('statsBtn').addEventListener('click', () => void loadStats());
$('kbBtn').addEventListener('click', () => void loadKb());
$('backgroundBtn').addEventListener('click', () => void loadBackground());
$('backgroundSim').addEventListener('click', async () => {
  $('backgroundSim').disabled = true;
  msg($('backgroundMsg'), word('simulating'));
  try {
    const r = await api('/api/admin/background/simulate', {});
    if (failed(r, $('backgroundMsg'), 'background', 'runFailed')) return;
    if (await loadBackground()) msg($('backgroundMsg'), () => t('simulated', { date: r.data.as ?? t('tomorrow') }));
  } finally {
    $('backgroundSim').disabled = false;
  }
});
$('backupsBtn').addEventListener('click', () => void loadBackups());
$('hostBtn').addEventListener('click', () => void loadHost());
$('kbRun').addEventListener('click', async () => {
  $('kbRun').disabled = true;
  msg($('kbMsg'), word('organizing'));
  try {
    const r = await api('/api/admin/kb/simulate', {});
    if (failed(r, $('kbMsg'), 'kb', 'runFailed')) return;
    const d = r.data;
    if (await loadKb()) msg($('kbMsg'), d.unconfigured ? word('noIngest') : () => t(d.left ? 'simulationLeft' : 'simulationSent', {
      date: d.as ?? t('tomorrow'), sent: d.sent ?? 0, left: d.left,
    }));
  } finally {
    $('kbRun').disabled = false;
  }
});

/* ---------------- 改密码 ---------------- */

$('pwForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const pw = $('newPw').value;
  if (pw !== $('newPw2').value) return msg($('pwMsg'), word('mismatch'), 'bad');
  msg($('pwMsg'), word('saving'));
  const r = await api('/api/admin/password', { password: pw });
  if (failed(r, $('pwMsg'), 'password', 'saveFailed')) return;
  $('newPw').value = '';
  $('newPw2').value = '';
  msg($('pwMsg'), word('passwordSaved'), 'good');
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
  bind(input, word('changePh'), 'placeholder');
  const count = document.createElement('small');
  count.className = 'count';
  const drop = document.createElement('button');
  drop.type = 'button';
  drop.className = 'drop-change';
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
  bind(many, word('changeCount', { min: advice.minChanges, max: advice.maxChanges, count: form.changes.length }));
  many.classList.toggle('over', form.changes.length < advice.minChanges || form.changes.length > advice.maxChanges);
  for (const [i, li] of [...$('lChanges').children].entries()) {
    const input = li.querySelector('input'), drop = li.querySelector('.drop-change');
    const index = i + 1;
    counter(li.querySelector('small'), chars(input.value.trim()), advice.change);
    bind(input, word('changeLabel', { index }), 'aria-label');
    bind(drop, word('removeChange', { index }), 'title');
    bind(drop, word('removeChange', { index }), 'aria-label');
  }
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
  bind($('letterHeading'), word(current ? (sent ? 'editSent' : 'continue') : 'write'));
  bind($('lSave'), word(sent ? 'saveChanges' : 'saveDraft'));
  $('lSave').disabled = !dirty && !!current;
  $('lSend').hidden = sent;
  $('lRecall').hidden = !sent;
  $('lDelete').hidden = !current || sent;
  bind($('letterState'), !current ? word('newState') : sent
    ? word('sentState', { date: current.date ?? '' }) : word(dirty ? 'dirtyState' : 'draftState'));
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
    bind(note, sent ? word('sentOn', { date: letter.date ?? '' }) : word('draft'));
    item.append(note);
    item.addEventListener('click', () => void pick(letter.id));
    shelf.append(item);
  }
}

/** 换一封来改；手上有没存的改动时先就地问一句。 */
async function pick(id) {
  const letter = id === null ? null : letterBox.items.find((row) => row.id === id) ?? null;
  if (letter && letter.id === letterBox.current?.id) return;
  if (formKey() !== letterBox.saved && !(await confirmSlip('confirmSwitch', 'switchLetter'))) return;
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
  msg($('letterMsg'), word('reading'));
  const r = await api('/api/admin/letters');
  if (failed(r, $('letterMsg'), 'letter', 'loadFailed')) return;
  msg($('letterMsg'), '');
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
    msg($('letterMsg'), word('working'));
    const r = await api(path, body);
    if (failed(r, $('letterMsg'), 'letter', 'letterFailed')) {
      if (r.data.items) takeList(r.data);
      return;
    }
    takeList(r.data);
    load(r.data.letter ?? null);
    const tips = (r.data.letter?.advice ?? []).map(text => NotePair.adminIssue('advice', text)).filter(tip => tip.key);
    msg($('letterMsg'), tips.length ? () => t('advice', {
      result: t(done), tips: join(tips.map(({ key, params }) => t(key, params))),
    }) : word(done), 'good');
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
  void letterAction('/api/admin/letters/save', { ...readForm(), id: letterBox.current?.id ?? null }, 'letterSaved');
});
$('lSend').addEventListener('click', async () => {
  if (!(await confirmSlip('confirmSend', 'send'))) return;
  void letterAction('/api/admin/letters/send', { ...readForm(), id: letterBox.current?.id ?? null }, 'letterSent');
});
$('lRecall').addEventListener('click', async () => {
  if (!(await confirmSlip('confirmRecall', 'recall'))) return;
  void letterAction('/api/admin/letters/recall', { id: letterBox.current.id }, 'recalled');
});
$('lDelete').addEventListener('click', async () => {
  if (!(await confirmSlip('confirmDelete', 'delete'))) return;
  void letterAction('/api/admin/letters/delete', { id: letterBox.current.id }, 'deleted');
});
$('lNew').addEventListener('click', () => void pick(null));

writeForm(null);
letterBox.saved = formKey();
$('retryAdmin').addEventListener('click', () => location.reload());
updateTitle();
boot().catch(() => {
  if (document.body.dataset.view === 'loading') {
    document.body.dataset.view = 'unavailable';
    $('unavailable').hidden = false;
  } else {
    const active = document.querySelector('.page:not([hidden]) .msg');
    if (active) msg(active, word('loadFailed'), 'bad');
  }
});
