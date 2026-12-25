// 常规检查无需浏览器。另用 node admin-language.test.cjs --browser 在装有 Playwright 和 Chrome 的环境跑整页。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { create, resolve } = require('../assets/looseleaf/language.js');
const { register } = require('../assets/looseleaf/admin-words.js');
const { MODULES } = require('../services/doubear/src/settings.ts');
const { BACKUP_KINDS } = require('../services/doubear/src/backup.ts');
const { letterAdvice } = require('../services/doubear/src/letters.ts');
const web = path.resolve(__dirname, '../services/doubear/web');
const html = fs.readFileSync(path.join(web, 'admin.html'), 'utf8');
const code = fs.readFileSync(path.join(web, 'admin.js'), 'utf8');

test('管理页的动态模块、调用、备份、表头与状态必须有编号和译文，新增模块也要检查', () => {
  const ui = create('en');
  register(ui);
  ui.validate();
  const active = MODULES.filter(m => m.id !== 'sketch');
  function check(script) {
    const data = name => vm.runInNewContext('(' + script.match(new RegExp('const ' + name + ' = (\\{[^;]+\\});'))[1] + ')');
    for (const [group, ids] of [
      ['MODULE_NAMES', active.map(m => m.id)], ['MODULE_HINTS', active.map(m => m.id)],
      ['ARCHIVE_STATES', ['off', 'unavailable', 'idle', 'running', 'retry', 'limited', 'missing']],
      ['WORK_STATES', ['off', 'unavailable', 'idle', 'running', 'retry', 'limited', 'missing']],
      ['WORK_ISSUES', ['quota', 'request', 'timeout', 'length', 'format', 'filtered', 'local', 'rejected', 'rate', 'auth']],
      ['LARK_ISSUES', ['unavailable', 'retry', 'partial']],
      ['CALL_NAMES', active.flatMap(m => m.calls.map(c => c.id))], ['CALL_HINTS', active.flatMap(m => m.calls.map(c => c.id))],
      ['BACKUP', Object.keys(BACKUP_KINDS)], ['TABLE', ['notes', 'note_assets', 'note_daily_reviews', 'kb_items', 'letters']],
      ['SOURCE', ['model', 'host', 'backup']], ['WHAT', ['http', 'note-review', 'kb', 'backup', 'backup-manual']],
      ['KB_KIND', ['note', 'line', 'sketch', 'memo']],
    ]) {
      const keys = data(group);
      assert.deepEqual(Object.keys(keys).sort(), ids.sort(), group);
      for (const key of Object.values(keys)) assert.doesNotMatch(ui.t('admin.' + key), /\p{Script=Han}/u);
    }
    for (const [, params] of script.matchAll(/\bheaders\(([^)]*)\)/g)) {
      for (const [, key] of params.matchAll(/'(\w+)'/g)) ui.t('admin.' + key);
    }
    const day = vm.runInNewContext('(' + script.match(/const DAY = (\{[^;]+\});/)[1] + ')', { word: key => ui.t('admin.' + key) });
    assert.deepEqual(Object.keys(day), ['ready', 'running', 'queued', 'failed', 'stopped', 'empty']);
  }
  check(code);
  assert.throws(() => check(code.replace("stars: 'starsHint'", "stars: 'misspelled'")), /admin.misspelled/);
  assert.throws(() => check(code.replace("daily: 'daily',", '')), /MODULE_NAMES/);
  const scripts = [...html.matchAll(/<script[^>]* src="([^"?]+)/g)].map(m => m[1]);
  assert.deepEqual(scripts, ['language', 'letter-words', 'letter', 'admin-words'].map(name => '/assets/looseleaf/' + name + '.js').concat('/web/admin.js'));
  assert.doesNotMatch(code + html, /innerHTML|outerHTML|insertAdjacentHTML|X-DouBear-Local|interface-language|localStorage/i);
});

test('两个收图来源独立勾选、合计进度，切换语言和手动刷新都保留未保存的勾选', async () => {
  const NotePair = create('en');
  register(NotePair);
  const data = { codexPhotos: true, antigravityPhotos: false, codexProgress: { state: 'running', archived: 12, skipped: 3, pending: 7 } };
  const nodes = {
    codexRefresh: { addEventListener(event, fn) { this[event] = fn; } },
    codexPhotos: { parentElement: {} }, antigravityPhotos: { parentElement: {} },
    codexPhotoSettings: {}, codexProgress: { dataset: {} }, adminTitle: {},
  };
  const context = vm.createContext({ NotePair, data, window: { notePairLocale: {} },
    document: { getElementById: id => nodes[id], querySelectorAll: () => [nodes.codexProgress] },
    fetch: async () => ({ ok: true, json: async () => data }),
  });
  vm.runInContext(code.slice(0, code.indexOf("document.addEventListener('invalid'")) +
    code.slice(code.indexOf('let personal ='), code.indexOf('function showKeyHint')) +
    'showPhotoSettings(data)', context);
  const fields = () => ({ ...vm.runInContext('changedPhotoSettings()', context) });
  assert.equal(nodes.codexPhotos.checked, true);
  assert.equal(nodes.antigravityPhotos.checked, false);
  assert.deepEqual(fields(), {});
  assert.match(nodes.codexProgress.textContent, /Total .*12 archived .*3 skipped .*7 pending/);
  assert.equal(nodes.codexRefresh.hidden, false);
  nodes.antigravityPhotos.checked = true;
  assert.deepEqual(fields(), { antigravityPhotos: true });
  nodes.codexPhotos.checked = false;
  NotePair.set('zh-CN');
  assert.match(nodes.codexProgress.textContent, /正在整理.*合计收录 12 张.*略过 3 张.*待处理 7 张/);
  data.codexProgress.state = 'limited';
  await nodes.codexRefresh.click();
  assert.match(nodes.codexProgress.textContent, /5 小时.*每周.*85%/);
  assert.deepEqual(fields(), { codexPhotos: false, antigravityPhotos: true });
  data.codexPhotos = false;
  data.antigravityPhotos = true;
  data.codexProgress.state = 'idle';
  await nodes.codexRefresh.click();
  assert.equal(nodes.codexRefresh.hidden, false);
  assert.match(nodes.codexProgress.textContent, /等待下次整理.*合计收录 12 张/);
  assert.deepEqual(fields(), {});
  data.codexProgress.state = 'private';
  await nodes.codexRefresh.click();
  assert.doesNotMatch(nodes.codexProgress.textContent, /private/);
  data.antigravityPhotos = false;
  // 熊 CLI 已停收，但页面还没刷新。只保存模型时不能重新开启收图。
  assert.equal(nodes.antigravityPhotos.checked, true);
  assert.deepEqual(fields(), {});
  await nodes.codexRefresh.click();
  assert.equal(nodes.codexRefresh.hidden, true);
  assert.equal(nodes.codexProgress.textContent, NotePair.t('admin.codexOff'));
  assert.equal(nodes.antigravityPhotos.checked, false);
  assert.deepEqual(fields(), {});

  // 旧主机不认识的开关不能显示或回写，非布尔值也不能视作同意开启。
  vm.runInContext('showPhotoSettings({ codexPhotos: true })', context);
  assert.equal(nodes.codexPhotoSettings.hidden, false);
  assert.equal(nodes.antigravityPhotos.parentElement.hidden, true);
  nodes.codexPhotos.checked = false;
  nodes.antigravityPhotos.checked = true;
  assert.deepEqual(fields(), { codexPhotos: false });
  vm.runInContext("showPhotoSettings({ antigravityPhotos: 'true' })", context);
  assert.equal(nodes.codexPhotoSettings.hidden, true);
  assert.deepEqual(fields(), {});
});

const workOff = { enabled: false, lark: false, state: 'off', pending: 0, notes: 0, boards: 0, open: 0, captions: 0 };
const workOn = { enabled: true, lark: false, state: 'running', pending: 3, notes: 12, boards: 1, open: 4, captions: 2 };
const workScript = code.slice(code.indexOf('const WORK_STATES'), code.indexOf('function table(headers,'));

test('设置和手册都说明飞书仅取本人发出的纯文本搜索片段，长消息可能不完整', () => {
  const ui = create('zh-CN');
  register(ui);
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'handbook/words.js'), 'utf8'), { NotePair: ui });
  for (const key of ['admin.workLarkHint', 'guide.digestHint']) {
    ui.set('zh-CN');
    assert.match(ui.t(key), /已有的 search:message 权限.*你发出的纯文本消息的搜索片段.*长消息可能不完整.*不查.*详情.*他人 @ 你的消息或附件/);
    ui.set('en');
    assert.match(ui.t(key), /existing search:message permission.*snippets.*plain text messages you sent.*Long messages may be incomplete.*details.*mentions from others and attachments/);
  }
});

test('对话记手账只根据双开关、固定状态和计数显示进度，不显示上游报文', () => {
  const ui = create('zh-CN');
  register(ui);
  const context = vm.createContext({ t: (key, params) => ui.t('admin.' + key, params) });
  vm.runInContext(workScript, context);
  const valid = data => context.validWorkPage({ today: '2026-12-24', status: data });
  assert.equal(valid(workOff), true);
  assert.equal(valid({ ...workOn, lark: true }), true);
  for (const change of [{ state: 'private' }, { state: ['idle'] }, { state: 'constructor' }, { state: 'off' },
    { lark: 'true' }, { enabled: 1 }, { pending: -1 }, { notes: 0.5 }, { boards: null },
    { open: '0' }, { captions: Number.MAX_SAFE_INTEGER + 1 }]) assert.equal(valid({ ...workOn, ...change }), false);
  assert.equal(valid({ ...workOff, lark: true }), false);
  assert.equal(context.validWorkPage({ status: workOn }), false);
  const hint = (issue, state = 'retry', enabled = true) => context.workStateText({ enabled, state, issue });
  for (const [issue, zh, en] of [
    ['quota', '没查到套餐用量', 'check plan usage'], ['request', '处理请求', 'process the request'],
    ['timeout', '超时', 'timed out'], ['local', '本机', 'Local processing'],
    ['rejected', '未接收', 'rejected'], ['rate', '频率', 'rate limit'], ['auth', '订阅', 'Subscription'],
    ['length', '截断', 'cut short'], ['format', '格式不完整', 'incomplete format'], ['filtered', '脱敏', 'redaction'],
  ]) {
    ui.set('zh-CN');
    assert.ok(hint(issue).includes(zh) && hint(issue).includes('15 分钟'));
    ui.set('en');
    assert.ok(hint(issue).includes(en) && hint(issue).includes('15 minutes'));
  }
  assert.match(hint('quota', 'limited'), /Low plan quota.*1 hour/);
  assert.equal(hint('format', 'retry', false), ui.t('admin.workOff'));
  for (const issue of [undefined, '__proto__', 'constructor', 'private upstream text', ['quota'], { toString: null }]) {
    assert.equal(hint(issue), ui.t('admin.workRetry'));
    assert.equal(hint(issue, 'running'), ui.t('admin.workRunning'));
    assert.equal(context.workStateText({ ...workOn, lark: true, larkIssue: issue }), ui.t('admin.workRunning'));
  }
  for (const larkIssue of ['unavailable', 'retry', 'partial']) {
    assert.match(context.workStateText({ ...workOn, lark: true, larkIssue }), /Lark/);
    assert.equal(context.workStateText({ ...workOn, larkIssue }), ui.t('admin.workRunning'));
  }
});

test('对话记手账单独勾选，刷新和切换语言不授权，关闭联动飞书，回执不明须先刷新', async () => {
  const NotePair = create('en');
  register(NotePair);
  const input = () => ({ dataset: {}, addEventListener(event, fn) { this[event] = fn; } });
  const nodes = { workSettings: { hidden: true }, workProgress: { dataset: {} }, adminTitle: {},
    workToggle: input(), workLark: input(), workRefresh: input() };
  const { workToggle: toggle, workLark: lark, workRefresh: refresh, workProgress: progress } = nodes;
  const calls = [];
  let data = workOff;
  const context = vm.createContext({ NotePair, window: { notePairLocale: {} },
    document: { getElementById: id => nodes[id], querySelectorAll: () => [progress] },
    fetch: async (url, options) => {
      assert.equal(url, '/api/admin/work-journal');
      calls.push(options ? JSON.parse(options.body) : 'GET');
      return { ok: true, json: async () => ({ today: '2026-12-24', status: await data }) };
    },
  });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  vm.runInContext(code.slice(0, code.indexOf("document.addEventListener('invalid'")) +
    'let personal = true;\n' + workScript + 'showWorkSettings()', context);
  await settle();
  assert.equal(nodes.workSettings.hidden, false);
  assert.equal(toggle.checked, false);
  assert.equal(lark.disabled, true);
  assert.equal(progress.textContent, 'Off');
  const delayed = Promise.withResolvers();
  data = delayed.promise;
  toggle.checked = true;
  toggle.change();
  assert.ok(toggle.disabled && lark.disabled && refresh.disabled);
  refresh.click();
  lark.change();
  delayed.resolve({ ...workOn, raw: 'private' });
  await settle();
  assert.equal(lark.disabled, false);
  assert.match(progress.textContent, /Sticky notes 12.*Sketchboards 1.*Open tasks 4.*Photo captions 2.*Pending batches 3/);
  assert.doesNotMatch(progress.textContent, /private/);
  NotePair.set('zh-CN');
  assert.match(progress.textContent, /便利贴 12 张.*涂鸦板 1 张.*未完成 4 项.*照片批注 2 条.*待整理 3 批/);
  data = { ...workOn, lark: true, larkIssue: 'partial' };
  lark.checked = true;
  lark.change();
  await settle();
  assert.match(progress.textContent, /飞书只读到一部分/);
  toggle.checked = false;
  toggle.change();
  await settle();
  assert.match(progress.textContent, /还不能确认/);
  assert.ok(toggle.disabled && lark.disabled && !refresh.disabled);
  toggle.change();
  lark.change();
  data = { ...workOff, notes: 12 };
  refresh.click();
  await settle();
  assert.match(progress.textContent, /未开启.*便利贴 12/);
  assert.ok(!toggle.disabled && !toggle.checked && !lark.checked && lark.disabled);
  assert.deepEqual(calls, ['GET', { enabled: true, lark: false }, { enabled: true, lark: true },
    { enabled: false, lark: false }, 'GET']);
  assert.doesNotMatch(html, /data-page="work"|id="workReport"/);
  assert.doesNotMatch(html.match(/<form id="gatewayForm">[\s\S]*?<\/form>/)[0], /workToggle|workLark/);
});

test('主机已知提示按操作解释，网关报文、未知异常、备份路径不会成为提示或参数', () => {
  const ui = create('en');
  register(ui);
  const secret = 'token-never-display';
  for (const [scope, raw, expected] of [
    ['probe', '获取模型列表失败：HTTP 403 Bearer ' + secret, 'listHttp'],
    ['probe', '请求超时（10000 ms）', 'timedOut'],
    ['probe', '密码不对', 'probeFailed'],
    ['probe', '__proto__', 'probeFailed'],
    ['probe', '密钥还没填', 'keyRequired'],
    ['model', '为这个接口填入密钥', 'keyRequired'],
    ['password', '密码不对', 'wrongPassword'],
    ['backup', '相纸校验失败：' + secret, 'backupPhotos'],
    ['letter', '第 2 条变化太长了，40 个字以内', 'changeLong'],
    ['letter', '0.6 这一系列叫「花灯」，同一大版本的信用同一个名字', 'sameSeries'],
    ['letter', '0.6.9 已经有一封了', 'duplicate'],
    ['letter', 'Unexpected error ' + secret, 'probeFailed'],
  ]) {
    const { key, params } = ui.adminIssue(scope, raw, 'probeFailed');
    assert.equal(key, expected);
    assert.ok(!JSON.stringify({ key, params }).includes(secret));
    for (const lang of ['en', 'zh-CN']) {
      ui.set(lang);
      const text = ui.t('admin.' + key, params);
      assert.ok(!text.includes(secret));
      if (key === 'listHttp') assert.match(text, /HTTP 403/);
      if (key === 'sameSeries') assert.match(text, /花灯/);
    }
  }
  const advice = letterAdvice({ title: '长'.repeat(30), opening: '长'.repeat(60), changes: ['长'.repeat(30)] });
  ui.set('en');
  assert.equal(advice.length, 4);
  for (const text of advice) {
    const { key, params } = ui.adminIssue('advice', text);
    assert.doesNotMatch(ui.t('admin.' + key, params), /\p{Script=Han}/u);
  }
});

test('浏览器换语言沿用共享解析规则，设备桥不被浏览器覆盖。等待与异常只换字，不重试', async () => {
  for (const solo of [false, true]) {
    const NotePair = create('en');
    register(NotePair);
    const events = {}, nodes = { adminTitle: {}, gatewayMsg: { dataset: {} } };
    const reply = Promise.withResolvers();
    const requests = [];
    const context = vm.createContext({
      NotePair, navigator: { language: 'en-US' },
      window: { notePairLocale: solo ? {} : null, addEventListener(k, fn) { events[k] = fn; } },
      document: {
        body: { dataset: { view: 'panel' } }, getElementById: id => nodes[id],
        querySelectorAll: selector => { assert.equal(selector, '[data-local]'); return [nodes.gatewayMsg]; },
      },
      fetch: (...args) => { requests.push(args); return reply.promise; },
    });
    vm.runInContext(code.slice(0, code.indexOf("document.addEventListener('invalid'")) + 'let personal = Boolean(window.notePairLocale);', context);
    const pending = vm.runInContext("msg($('gatewayMsg'), word('testing')); api('/api/admin/test', {})", context);
    const switchTo = lang => {
      context.navigator.language = lang;
      if (solo) {
        assert.equal(events.languagechange, undefined);
        NotePair.set(resolve('system', lang));
      } else events.languagechange();
      assert.equal(NotePair.locale, resolve('system', lang));
    };
    switchTo('zh-Hant');
    assert.equal(nodes.gatewayMsg.textContent, '正在测试…');
    reply.reject(Error('private'));
    context.reply = await pending;
    vm.runInContext("failed(reply, $('gatewayMsg'), 'probe', 'probeFailed')", context);
    for (const lang of ['fr-FR', 'zh', 'ZH_CN', 'zhx', 'en-US']) {
      switchTo(lang);
      assert.equal(nodes.gatewayMsg.textContent, NotePair.t('admin.probeFailed'));
      assert.doesNotMatch(nodes.gatewayMsg.textContent, /private/);
    }
    assert.equal(requests.length, 1);
  }
});


// 使用浏览器自己的表单、焦点、选区和组合输入。仅允许本地资源，所有业务请求在路由替身终止。
if (process.argv.includes('--browser')) {
  const { chromium } = require('playwright');
  const stamp = '2026-12-21T04:15:00Z', today = '2026-12-21', original = '原文 <b>{date}</b>';
  const settings = {
    gateway: { provider: 'compatible', baseUrl: 'https://gateway.invalid/v1', hasKey: true, keyMasked: '••••1234' },
    modules: MODULES.map(m => ({ ...m, calls: m.calls.map(c => ({
      ...c, configured: false, prompt: (original + '\n').repeat(40),
      model: { model: 'model/云', temperature: 0.3, maxTokens: 2000, timeoutMs: 60000 },
    })) })),
  };
  for (const edition of ['personal', 'self', 'solo']) test('隔离整页 · ' + edition, async t => {
    const solo = edition === 'solo';
    const browser = await chromium.launch({ channel: 'chrome', headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage({
      locale: edition === 'self' ? 'es-ES' : 'zh-TW', viewport: { width: 760, height: 510 },
      deviceScaleFactor: 1.5, reducedMotion: 'reduce', serviceWorkers: 'block',
    });
    page.setDefaultTimeout(5000);
    const calls = [], faults = [], probe = Promise.withResolvers();
    const replies = {
      status: solo ? { solo: true, workJournal: true } : { passwordSet: edition === 'self', authed: false },
      'work-journal': { today, status: workOff },
      settings: solo ? { ...settings, codexPhotos: false, antigravityPhotos: false } : settings,
      letters: { today, items: [] }, setup: { ok: true }, login: { ok: true }, logout: { ok: true },
      test: probe.promise, 'personal-model': settings, model: settings, gateway: settings, password: { ok: true },
      errors: { items: [{ ts: stamp, source: 'model', business: 'kb-ingest', model: 'model/云', reason: original, draftKept: true }] },
      stats: { items: [] },
      background: {
        today, review: { configured: true, users: [{ user: '用户', days: [{ date: today, status: 'stopped' }] }] },
        kb: { configured: false, users: [] }, backup: { on: false, latest: {}, overdue: true },
      },
      kb: { items: [{ kind: 'note', createdAt: stamp, date: today, user: '用户', text: original, tags: ['花灯', 'tea'] }] },
      backups: { dir: 'Q:/测试/backup', kinds: [{ kind: 'daily', keep: 14, items: [] }] },
      host: { version: '0.6.9', startedAt: stamp, uptimeMs: 120000, access: edition === 'self' ? 'local' : 'lan',
        db: { bytes: 1048576 }, today, timezone: 'Asia/Singapore', tables: [{ name: 'notes', count: 3 }] },
    };
    page.on('pageerror', error => faults.push(error.message));
    if (solo) {
      const preload = fs.readFileSync(path.join(__dirname, 'settings-preload.cjs'), 'utf8');
      await page.addInitScript({ content: `(() => {
        window.windowCalls = [];
        const require = () => ({
          contextBridge: { exposeInMainWorld(key, value) { window[key] = value; } },
          ipcRenderer: {
            sendSync() { return 'en'; },
            on(channel, fn) { window.change = lang => fn({}, lang); },
            send(...args) { window.windowCalls.push(args); },
          },
        });
        ${preload}
      })()` });
    } else await page.addInitScript(() => {
      window.change = lang => {
        Object.defineProperty(navigator, 'language', { configurable: true, value: lang });
        dispatchEvent(new Event('languagechange'));
      };
    });
    const origin = 'https://' + edition + '.invalid';
    await page.route('**/*', async route => {
      const req = route.request(), url = new URL(req.url()), p = url.pathname;
      if (url.origin === origin) {
        if (p === '/admin') return route.fulfill({ contentType: 'text/html', body: html });
        if (p.startsWith('/web/') || p.startsWith('/assets/')) {
          const dir = p.startsWith('/web/') ? web : path.resolve(__dirname, '../assets');
          const file = path.resolve(dir, p.slice(p.indexOf('/', 1) + 1));
          if (file.startsWith(dir + path.sep) && fs.existsSync(file)) return route.fulfill({ path: file });
        }
        if (p.startsWith('/api/admin/')) {
          const action = p.slice('/api/admin/'.length);
          calls.push({ action, body: req.postDataJSON(), ...(action === 'work-journal' ? {
            method: req.method(), params: Object.fromEntries(url.searchParams),
          } : {}) });
          if (Object.hasOwn(replies, action)) {
            const reply = replies[action];
            const json = await (typeof reply === 'function' ? reply(url.searchParams) : reply);
            return route.fulfill({ status: json.error && action !== 'test' ? 400 : 200, json });
          }
        }
        if (p === '/favicon.ico') return route.fulfill({ status: 204 });
      }
      faults.push(p);
      return route.abort();
    });
    const view = async lang => {
      const before = calls.length;
      await page.evaluate(value => window.change(value), lang);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      assert.equal(await page.getAttribute('html', 'lang'), lang);
      assert.equal(calls.length, before);
    };
    const waitText = (selector, part) => page.waitForFunction(([q, text]) => document.querySelector(q).textContent.includes(text), [selector, part]);
    await page.goto(origin + '/admin#letters');
    assert.equal(await page.getAttribute('html', 'lang'), edition === 'personal' ? 'zh-CN' : 'en');
    if (!solo) {
      if (edition === 'personal') {
        await page.fill('#setupPw', 'test');
        await page.fill('#setupPw2', 'mismatch');
        await page.click('#setupForm button');
        await view('en');
        await waitText('#setupMsg', 'don’t match');
        assert.equal(await page.inputValue('#setupPw'), 'test');
        await page.fill('#setupPw2', 'test');
        await page.click('#setupForm button');
      } else {
        replies.login = { error: '密码不对' };
        await page.fill('#loginPw', 'test');
        await page.click('#loginForm button');
        await waitText('#loginMsg', 'Incorrect password');
        await view('zh-CN');
        await waitText('#loginMsg', '密码不对');
        await view('en');
        replies.login = { ok: true };
        await page.click('#loginForm button');
      }
      await page.waitForSelector('.letter-paper');
      await page.fill('#lNumber', '0.6.9');
      await page.fill('#lSeries', '花灯');
      await page.fill('#lTitle', 'Hello');
      await page.fill('#lOpening', original);
      await page.locator('#lChanges input').first().fill('中文变化');
      const cdp = await page.context().newCDPSession(page);
      await page.focus('#lTitle');
      await cdp.send('Input.imeSetComposition', { text: '拼音', selectionStart: 1, selectionEnd: 2 });
      const composition = await page.inputValue('#lTitle');
      await view('zh-CN');
      assert.equal(await page.inputValue('#lTitle'), composition);
      await cdp.send('Input.insertText', { text: '手账' });
      assert.equal(await page.inputValue('#lTitle'), 'Hello手账');
      await page.click('#lSend');
      await view('en');
      await waitText('#confirmSlip', 'Everyone');
      assert.equal(await page.evaluate(() => document.activeElement.dataset.answer), 'no');
      await page.keyboard.press('Escape');
      replies['letters/save'] = { error: '标题太长了，32 个字以内' };
      await page.click('#lSave');
      await waitText('#letterMsg', '32 characters');
      assert.equal(calls.at(-1).body.opening, original);
      assert.equal(await page.textContent('.letter-opening'), original);
      assert.equal(await page.locator('.letter-opening b').count(), 0);
      const letter = { ...calls.at(-1).body, id: 1, status: 'draft', advice: ['变化建议写 3 到 5 条'] };
      replies['letters/save'] = { letter, items: [letter] };
      await page.click('#lSave');
      await waitText('#letterMsg', 'Suggestions');
      await view('zh-CN');
      await waitText('#letterMsg', '建议写 3 到 5 条');
      await view('en');
      assert.equal(await page.inputValue('#lOpening'), original);
      for (const [button, action, result, expected] of [
        ['lSend', 'send', { ...letter, status: 'sent', date: today }, 'Sent.'],
        ['lRecall', 'recall', letter, 'Returned to drafts.'],
        ['lDelete', 'delete', null, 'Draft deleted.'],
      ]) {
        const key = 'letters/' + action;
        replies[key] = { letter: result, items: result ? [result] : [] };
        await page.click('#' + button);
        await view('zh-CN');
        await view('en');
        await page.click('#confirmSlip [data-answer=yes]');
        await waitText('#letterMsg', expected);
        assert.equal(calls.at(-1).action, key);
        assert.equal(calls.at(-1).body.id, letter.id);
        if (action === 'send') {
          assert.equal(calls.at(-1).body.opening, original);
          assert.match(await page.textContent('#letterState'), /2026-12-21/);
        }
      }
      assert.equal(await page.getAttribute('#letterShelf', 'data-empty'), 'No letters yet.');
      await page.click('.toc [data-page=model]');
    }
    await page.waitForSelector('#modules details', { state: 'attached' });
    const nav = await page.locator('.toc button').evaluateAll(nodes => nodes.map(n => n.dataset.page));
    const common = ['model', 'background', 'errors', 'stats', 'kb', 'backups'];
    assert.deepEqual(nav, solo ? common : ['letters', ...common, 'host', 'password']);
    assert.equal(await page.title(), solo ? 'NotePair · My settings' : 'NotePair · Admin center');
    assert.equal(await page.isVisible('#logout'), !solo);
    assert.equal(await page.isVisible('#settingsControls'), solo);
    assert.equal(await page.isVisible('#codexPhotos'), solo);
    assert.equal(await page.isVisible('#antigravityPhotos'), solo);
    assert.equal(await page.isVisible('#workSettings'), solo);
    if (solo) {
      assert.equal(await page.isChecked('#codexPhotos'), false);
      assert.equal(await page.isChecked('#antigravityPhotos'), false);
      await page.check('#antigravityPhotos');
      replies['personal-model'] = { ...settings, codexPhotos: false, antigravityPhotos: true };
      const size = page.locator('[data-window="size"]');
      assert.equal(await size.getAttribute('aria-label'), 'Maximize or restore');
      await view('zh-CN');
      assert.equal(await size.getAttribute('title'), '最大化或还原');
      await size.evaluate(button => button.click());
      await size.click();
      assert.deepEqual(await page.evaluate(() => window.windowCalls), [['settings:window', 'size']]);
      await view('en');
    }
    assert.equal(await page.locator('#modules details').count(), 3);
    assert.equal(await page.locator('#modules textarea[readonly]').count(), 3);
    assert.match(await page.getAttribute('#apiKey', 'placeholder'), /••••1234/);
    const oldUrl = settings.gateway.baseUrl, otherUrl = oldUrl + '/other';
    const beforeUrlEdits = calls.length;
    await page.fill('#baseUrl', otherUrl);
    assert.equal(await page.getAttribute('#apiKey', 'placeholder'), 'Enter the key for this URL');
    await view('zh-CN');
    assert.equal(await page.getAttribute('#apiKey', 'placeholder'), '请填写此地址的密钥');
    await view('en');
    await page.fill('#baseUrl', oldUrl + '///');
    assert.match(await page.getAttribute('#apiKey', 'placeholder'), /••••1234/);
    await page.fill('#baseUrl', oldUrl);
    assert.equal(calls.length, beforeUrlEdits);
    const model = solo ? '#personalModel' : '.call input[list]';
    await page.locator(model).first().fill('手填模型');
    await page.fill('#apiKey', 'fake-only');
    await page.evaluate(() => {
      const d = document.querySelector('details');
      d.open = true;
      d.querySelector('textarea').scrollTop = 65;
      const key = document.getElementById('apiKey');
      key.focus();
      key.setSelectionRange(1, 6, 'backward');
      window.keyNode = key;
      scrollTo(0, 220);
    });
    const snapshot = () => page.evaluate(() => {
      const key = document.activeElement, d = document.querySelector('details');
      return [key === window.keyNode, key.value, key.selectionStart, key.selectionEnd, key.selectionDirection,
        scrollY, d.open, d.querySelector('textarea').scrollTop, location.hash];
    });
    const before = await snapshot();
    await view('zh-CN');
    assert.deepEqual(await snapshot(), before);
    await view('en');
    assert.deepEqual(await snapshot(), before);
    assert.equal(await page.locator(model).first().inputValue(), '手填模型');
    await page.click('#testBtn');
    await page.waitForFunction(() => document.getElementById('testBtn').disabled);
    assert.equal(calls.at(-1).action, 'test');
    await view('zh-CN');
    await waitText('#gatewayMsg', '正在测试');
    probe.resolve({ ok: false, error: '获取模型列表失败：HTTP 401 Bearer fake-only' });
    await waitText('#gatewayMsg', '没取到');
    await view('en');
    await waitText('#gatewayMsg', 'HTTP 401');
    assert.doesNotMatch(await page.content(), /fake-only/);
    assert.equal(await page.inputValue('#apiKey'), 'fake-only');
    replies.test = { ok: true, models: ['model/云'] };
    await page.click('#modelsBtn');
    await waitText('#gatewayMsg', 'List updated');
    assert.equal(await page.locator('datalist option').getAttribute('value'), 'model/云');
    await page.fill('#apiKey', '');
    await page.click('#gatewayForm button[type=submit]');
    await waitText('#gatewayMsg', 'saved');
    assert.deepEqual(calls.at(-1), { action: solo ? 'personal-model' : 'gateway', body: {
      ...(solo ? { model: '手填模型', antigravityPhotos: true } : {}), provider: 'compatible', baseUrl: 'https://gateway.invalid/v1', apiKey: '',
    } });
    const save = solo ? 'personal-model' : 'gateway';
    replies[save] = { error: '为这个接口填入密钥' };
    replies.test = { ok: false, error: '密钥还没填' };
    await page.fill('#baseUrl', otherUrl);
    await page.click('#gatewayForm button[type=submit]');
    await waitText('#gatewayMsg', 'Enter a key');
    await view('zh-CN');
    await waitText('#gatewayMsg', '换地址要重填');
    await page.click('#testBtn');
    await page.waitForFunction(() => !document.getElementById('testBtn').disabled);
    await waitText('#gatewayMsg', '换地址要重填');
    await view('en');
    await waitText('#gatewayMsg', 'Enter a key');
    assert.deepEqual(calls.slice(-2).map(c => [c.action, c.body.baseUrl, c.body.apiKey]),
      [[save, otherUrl, ''], ['test', otherUrl, '']]);
    assert.equal(await page.inputValue('#baseUrl'), otherUrl);
    assert.equal(await page.getAttribute('#apiKey', 'placeholder'), 'Enter the key for this URL');
    await page.fill('#baseUrl', oldUrl);
    assert.match(await page.getAttribute('#apiKey', 'placeholder'), /••••1234/);
    replies[save] = settings;
    if (solo) {
      for (const value of ['mock', '']) {
        await page.selectOption('#provider', value);
        await view('zh-CN');
        assert.equal(await page.isVisible('#apiKey'), false);
        await view('en');
        assert.match(await page.textContent('#provider option:checked'), /clears.*key/);
      }
    } else {
      assert.equal(await page.locator(model).first().inputValue(), '手填模型');
      await page.locator('.call button').first().click();
      await waitText('.call .msg', 'Saved');
      assert.deepEqual(calls.at(-1).body, { call: 'daily-summary', model: '手填模型', temperature: 0.3, maxTokens: 2000, timeoutMs: 60000 });
    }
    for (const [name, selector, text] of [
      ['background', '#reviewDays', 'Stopped'], ['errors', '#errors', original], ['stats', '#stats', 'No model calls'],
      ['kb', '#kb', 'Whole note'], ['backups', '#backupKinds', 'Daily'],
      ...solo ? [] : [['host', '#hostFacts', edition === 'self' ? 'This computer only' : 'local network'], ['password', '#pwForm', 'New password']],
    ]) {
      await page.click('.toc [data-page=' + name + ']');
      await waitText(selector, text);
      await view('zh-CN');
      assert.equal(await page.locator('.toc [aria-current=true]').getAttribute('data-page'), name);
      await view('en');
      await waitText(selector, text);
      if (name === 'kb') assert.ok((await page.textContent(selector)).includes(original));
      if (name === 'backups') {
        const run = 'backups/run';
        await page.click('#backupRun');
        await view('zh-CN');
        await waitText('#backupSlip', '10 份');
        await page.keyboard.press('Escape');
        await view('en');
        assert.equal(calls.some(c => c.action === run), false);
        replies[run] = { error: 'private-not-for-the-page' };
        await page.click('#backupRun');
        await page.click('#backupSlip [data-answer=yes]');
        await waitText('#backupsMsg', 'Couldn’t confirm');
        assert.doesNotMatch(await page.content(), /private-not-for-the-page/);
        replies[run] = { ...replies.backups, result: { name: 'manual-01', users: 1, notes: 2, files: 3,
          bytes: 1048576, removed: ['manual-00'] } };
        await page.click('#backupRun');
        await page.click('#backupSlip [data-answer=yes]');
        await waitText('#backupsMsg', 'manual-00');
        await view('zh-CN');
        await waitText('#backupsMsg', '删掉了最旧的');
        await view('en');
        await waitText('#backupsMsg', '1.0 MB');
        assert.deepEqual(calls.slice(-2), [{ action: run, body: {} }, { action: run, body: {} }]);
      }
      if (name === 'password') {
        await page.fill('#newPw', 'demo');
        await page.fill('#newPw2', 'demo');
        await view('zh-CN');
        await page.click('#pwForm button');
        await waitText('#pwMsg', '改好了');
        await view('en');
        await waitText('#pwMsg', 'Password changed');
        assert.equal(await page.inputValue('#newPw'), '');
      }
    }
    if (solo) {
      assert.deepEqual(calls.map(c => c.action), [
        'status', 'work-journal', 'settings', 'test', 'test', 'personal-model', 'personal-model', 'test', ...common.slice(1), 'backups/run', 'backups/run',
      ]);
      const journal = 'work-journal';
      await page.click('.toc [data-page=model]');
      await waitText('#workProgress', 'Off');
      assert.equal(await page.isChecked('#workToggle'), false);
      assert.equal(await page.isDisabled('#workLark'), true);
      assert.match(await page.textContent('#workSettings'), /Codex.*Antigravity.*Git.*MiniMax.*redaction.*lark-cli/s);
      await page.click('#workRefresh');
      await page.waitForSelector('#workToggle:enabled');
      assert.deepEqual(calls.filter(c => c.action === journal).map(c => [c.method, c.params]), [['GET', {}], ['GET', {}]]);
      replies[journal] = { today, status: workOn };
      await page.check('#workToggle');
      await waitText('#workProgress', 'Sticky notes 12');
      await view('zh-CN');
      await waitText('#workProgress', '未完成 4 项');
      replies[journal] = { today, status: { ...workOn, lark: true, larkIssue: 'partial' } };
      await page.check('#workLark');
      await waitText('#workProgress', '飞书只读到一部分');
      await page.setViewportSize({ width: 390, height: 650 });
      for (const locale of ['zh-CN', 'en']) {
        await view(locale);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      }
      replies[journal] = { today, status: { ...workOff, notes: 12 } };
      await page.uncheck('#workToggle');
      await waitText('#workProgress', 'Off');
      assert.equal(await page.isChecked('#workLark'), false);
      assert.equal(await page.isDisabled('#workLark'), true);
      assert.deepEqual(calls.filter(c => c.action === journal && c.method === 'POST').map(c => c.body), [
        { enabled: true, lark: false }, { enabled: true, lark: true }, { enabled: false, lark: false },
      ]);
      replies[journal] = { error: 'private-response-never-shown' };
      await page.click('#workToggle');
      await waitText('#workProgress', 'Couldn’t confirm');
      assert.doesNotMatch(await page.content(), /private-response-never-shown/);
      assert.equal(await page.isDisabled('#workToggle'), true);
      replies[journal] = { today, status: workOn };
      await page.reload();
      await waitText('#workProgress', 'Sticky notes 12');
      assert.equal(calls.filter(c => c.action === journal).at(-1).method, 'GET');
      replies.status = { solo: true };
      const before = calls.filter(c => c.action === journal).length;
      await page.reload();
      await page.waitForSelector('#page-model');
      assert.equal(await page.isVisible('#workSettings'), false);
      assert.equal(calls.filter(c => c.action === journal).length, before);
    } else {
      await page.click('#logout');
      await page.waitForSelector('#login');
      assert.equal(await page.title(), 'NotePair · Admin sign-in');
    }
    assert.deepEqual(faults, []);
  });
}
