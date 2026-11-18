// 豆豆小镇管理页：寄信、模型（网关 + 每日整理）、错误记录、统计、密码；首次设密码、登录、退出。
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

const PAGES = ['letters', 'model', 'errors', 'stats', 'password'];
function go(page, remember = true) {
  if (!PAGES.includes(page)) page = 'letters';
  for (const section of document.querySelectorAll('.page')) section.hidden = section.dataset.page !== page;
  for (const tab of document.querySelectorAll('.toc button')) tab.setAttribute('aria-current', String(tab.dataset.page === page));
  if (remember && location.hash !== `#${page}`) history.replaceState(null, '', `#${page}`);
  if (page === 'errors') void loadErrors();
  if (page === 'stats') void loadStats();
}
for (const tab of document.querySelectorAll('.toc button')) tab.addEventListener('click', () => go(tab.dataset.page));

/* ---------------- 就地确认：一张纸片，不弹系统框 ---------------- */

let answerSlip = null;
function confirmSlip(text, yes) {
  const slip = $('confirmSlip');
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
$('confirmSlip').addEventListener('click', (e) => {
  const answer = e.target.closest?.('[data-answer]')?.dataset.answer;
  if (answer) answerSlip?.(answer === 'yes');
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') answerSlip?.(false);
});

/* ---------------- 设置 ---------------- */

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
  const badge = $('badge');
  badge.hidden = false;
  badge.textContent = s.configured ? '每日整理：配好了' : '每日整理：还没配好';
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
  if (!(await loadSettings())) return;
  go(location.hash.slice(1), false);
  await loadLetters();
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

/* ---------------- 每日整理 ---------------- */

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
