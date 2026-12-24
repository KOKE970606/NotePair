const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');
const vm = require('node:vm');
const { create } = require('../assets/looseleaf/language.js');
const read = name => readFileSync(join(__dirname, name), 'utf8');

function noticeFixture() {
  const NotePair = create('zh-CN'), status = {}, state = {};
  let timeout;
  const context = {
    NotePair, status, state, town: true, saveMessageTimer: null,
    setTimeout(fn, ms) { assert.equal(ms, 3200); timeout = fn; return 1; },
    clearTimeout() {},
  };
  vm.runInNewContext(read('board-words.js') + '\n' + read('photo-words.js'), context);
  const source = read('town.js');
  const api = vm.runInNewContext(source.slice(source.indexOf('const noticeWord ='), source.indexOf('function isHistory()'))
    + '\n({ syncMessage, showStatus, nativeNotice, tell, SYNC_ERRORS, COPY_ERRORS })', context);
  return { ...api, NotePair, state, status, timeout: () => timeout };
}

test('编辑、撤销与跨日通知按当前界面语言显示，切换不会延长计时，到期恢复最新同步状态', () => {
  const { showStatus, tell, NotePair, status, state, timeout } = noticeFixture();
  state.error = '本机暂存失败，这段字还没有可靠保存';
  showStatus();
  assert.equal(status.textContent, state.error);
  tell('newDay');
  const expire = timeout();
  assert.match(status.textContent, /新的一天/);
  NotePair.set('en');
  showStatus();
  assert.equal(timeout(), expire);
  assert.match(status.textContent, /new day/i);
  state.error = '登录已失效，请重新登录';
  expire();
  assert.equal(status.textContent, NotePair.t('notice.reauth'));
  tell('originalVersion', { revision: 23 });
  assert.match(status.textContent, /revision 23/);
  NotePair.set('zh-CN');
  showStatus();
  assert.match(status.textContent, /第 23 版/);
});

test('已知业务错误只按整句匹配，未知主机响应和凭据不显示', () => {
  const { syncMessage, nativeNotice, NotePair, status, SYNC_ERRORS, COPY_ERRORS } = noticeFixture();
  for (const locale of ['en','zh-CN']) {
    NotePair.set(locale);
    const msg = key => NotePair.t('notice.' + key);
    for (const [error, key] of SYNC_ERRORS) assert.equal(syncMessage({ error }), msg(key));
    for (const key of COPY_ERRORS.values()) assert.ok(msg(key));
    assert.match(syncMessage({ error: '正文超过 12345 字，请缩短后再保存' }), /12345/);
    for (const error of ['toString','__proto__','正文超过 12 字，请缩短后再保存 secret','Token: abc',{}]) {
      assert.equal(syncMessage({ error }), msg('syncFailed'));
      nativeNotice(error);
      assert.equal(status.textContent, msg('syncFailed'));
    }
    assert.equal(syncMessage({ error: 'raw', needsLogin: true }), msg('loginRequired'));
    assert.equal(syncMessage({}), '');
    nativeNotice('退出登录失败，请确认主机连接后再试');
    assert.equal(status.textContent, msg('logoutFailed'));
    nativeNotice(NotePair.t('photoNative.offline'));
    assert.equal(status.textContent, NotePair.t('photoNative.offline'));
  }
});

test('历史页带到今天失败时按语言提示原因，只有成功才显示 +1', async () => {
  const { NotePair, status, tell, COPY_ERRORS } = noticeFixture();
  const source = read('town.js');
  let error, carried = 0;
  const reuseHistory = vm.runInNewContext(source.slice(source.indexOf('async function reuseHistory('),
    source.indexOf('function beginHistoryDrag(')) + '\nreuseHistory', {
    reusingHistory: false, state: { items: [] }, nodes: new Map(), tell, COPY_ERRORS,
    api: { reuseHistory: async () => error ? { error } : { ok: true, show: false } },
    celebrateCarry() { carried++; },
  });
  for (const locale of ['zh-CN', 'en']) {
    NotePair.set(locale);
    for (const [reason, expected] of [
      ['今天的画板没有空位，请先腾出位置再试', 'copyNoSpace'],
      ['已经跨日，请重新打开原件', 'copyDay'],
      ['原件的图片无法复制', 'copyImages'],
      ['原件已变更或无法打开，请刷新后再试', 'originalGone'],
      ['账号已经切换，请重新登录', 'copyAccount'],
      ['今天的画板没有空位，请先腾出位置再试 Token: abc', 'copyFailed'],
    ]) {
      error = reason;
      await reuseHistory('old-sketch');
      assert.equal(status.textContent, NotePair.t('notice.' + expected));
      assert.equal(/\p{Script=Han}/u.test(status.textContent), locale === 'zh-CN');
      assert.doesNotMatch(status.textContent, /Token|abc/);
    }
  }
  assert.equal(carried, 0);
  error = null;
  await reuseHistory('old-sketch');
  assert.equal(carried, 1);
});

// 只给隔离的无头页面注入本地替身，不加载 Electron 或桌面助手。
function init() {
  const day = '2026-12-22';
  const blocks = ['```table','| 名称 | 地点 |','| --- | --- |','| 原稿 | 北京 |','```','','```mermaid','flowchart TD','A[出发] --> B[回家]','```'].join('\n');
  const row = (id, y, text, version) => ({
    id, y, x: 20, width: 400, height: 256, kind: 'note', day, formal: true,
    color: '#fff0ad', formatVersion: version, body: version === 1 ? text : JSON.stringify({ version, text, images: [] }),
  });
  window.sample = {
    accountName: 'Demo', today: day, viewDate: day, detached: [], editable: true, accountEditable: true,
    items: [row('a', 18, '周五带雨伞', 1), row('b', 290, blocks, 2)], stickers: [],
  };
  window.calls = [];
  window.notePairLocale = { initial: 'zh-CN', onChange(fn) { window.changeLanguage = fn; } };
  window.doubearDesktop = { paperShell: true, hide() { calls.push('hide'); } };
  window.doubearTown = new Proxy({
    get: async () => sample, onState(fn) { window.sendState = fn; }, onMotion: null, passThrough: null,
    dayMeta: async () => ({ weather: 'sun', mood: 'good' }),
    review: async () => { calls.push('review'); return { status: 'ready', result: { summary: '已经生成的历史原文' } }; },
  }, { get: (obj, key) => key in obj ? obj[key] : (...args) => { calls.push(key); return Promise.resolve(null); } });
}

if (process.argv.includes('--browser')) test('无头真实面板、桌面贴和断线信纸，两种窗口尺寸，中英往返', async t => {
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--allow-file-access-from-files'] });
  t.after(() => browser.close());
  for (const narrow of [false, true]) {
    const page = await browser.newPage({
      viewport: narrow ? { width: 560, height: 400 } : { width: 1200, height: 800 },
      reducedMotion: narrow ? 'reduce' : 'no-preference', deviceScaleFactor: narrow ? 1.5 : 1,
    });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route(/^https?:/, route => route.abort());
    await page.addInitScript(init);
    const entry = pathToFileURL(join(__dirname, 'town.html')).href;
    await page.goto(entry);
    await page.waitForFunction(() => document.querySelector('[data-id="b"] .paper-field'), null, {timeout: 5000});
    await page.evaluate(() => document.fonts.ready);
    const cdp = await page.context().newCDPSession(page);
    const draft = page.locator('[data-id="a"] .editor');
    await draft.focus();
    await page.keyboard.press('End');
    await cdp.send('Input.imeSetComposition', { text: '和帽子', selectionStart: 1, selectionEnd: 2 });
    await page.evaluate(() => {
      window.input = document.activeElement;
      window.selection = getSelection().anchorNode;
      calls.length = 0;
    });
    const caret = () => page.evaluate(() => {
      const s = getSelection();
      return [input === document.activeElement, selection === s.anchorNode, s.anchorOffset, s.focusOffset, input.innerText];
    });
    const before = await caret();
    assert.match(before[4], /和帽子/);
    for (const lang of ['en', 'zh-CN']) {
      await page.evaluate(lang => changeLanguage(lang), lang);
      assert.deepEqual(await caret(), before);
    }
    assert.deepEqual(await page.evaluate(() => calls), []);
    await cdp.send('Input.insertText', {text: '和帽子'});
    await page.evaluate(() => changeLanguage('en'));
    await page.keyboard.press('Control+z');
    assert.equal((await draft.innerText()).trim(), '周五带雨伞');
    await page.keyboard.press('Control+y');
    assert.match(await draft.innerText(), /和帽子/);
    const fields = await page.evaluate(() => {
      const all = [...document.querySelectorAll('.paper-field')];
      const f = all[0];
      f.focus(); f.setSelectionRange(0, 1, 'backward');
      calls.length = 0;
      const snapshot = () => all.map(el => [el.value, el.getAttribute('aria-label'), el.isConnected]);
      const english = snapshot();
      changeLanguage('zh-CN');
      const chinese = snapshot();
      changeLanguage('en');
      return { english, chinese, round: snapshot(), focused: document.activeElement === f, calls,
        selection: [f.selectionStart, f.selectionEnd, f.selectionDirection] };
    });
    assert.equal(fields.focused, true);
    assert.deepEqual(fields.selection, [0,1,'backward']);
    assert.deepEqual(fields.calls, []);
    assert.deepEqual(fields.round, fields.english);
    assert.deepEqual(fields.english.map(x => x[0]), ['名称','地点','原稿','北京','出发','回家','']);
    for (const [i, [value, label]] of fields.english.entries()) {
      assert.doesNotMatch(label, /\p{Script=Han}/u);
      assert.equal(fields.chinese[i][0], value);
      assert.match(fields.chinese[i][1], /\p{Script=Han}/u);
      assert.equal(fields.chinese[i][2], true);
    }
    const menu = await page.evaluate(() => {
      const node = document.querySelector('[data-id="a"]');
      select('a');
      node.scrollIntoView();
      node.querySelector('.more').click();
      const menu = node.querySelector('.more-menu');
      const first = menu.querySelector('.swatch');
      first.focus();
      calls.length = 0;
      return ['zh-CN','en'].map(lang => {
        changeLanguage(lang);
        tell('originalVersion', {revision: 12});
        const s = document.querySelector('#status');
        const box = menu.getBoundingClientRect();
        return { right: box.right, bottom: box.bottom, left: box.left, top: box.top, width: box.width,
          overflow: menu.scrollWidth - menu.clientWidth, statusOverflow: s.scrollWidth - s.clientWidth,
          focused: document.activeElement === first, text: menu.innerText, swatch: first.title, calls };
      });
    });
    t.diagnostic(JSON.stringify(menu));
    assert.match(menu[0].text, /复制/);
    assert.doesNotMatch(menu[1].text + menu[1].swatch, /\p{Script=Han}/u);
    for (const item of menu) {
      assert.equal(item.focused, true);
      assert.deepEqual(item.calls, []);
      assert.ok(item.width > 0 && item.left >= 0 && item.top >= 0 && item.right <= page.viewportSize().width);
      assert.ok(item.overflow <= 1 && item.statusOverflow <= 1);
    }
    const month = await page.evaluate(async () => {
      closeMenus();
      await openBook({ clientX: 50, clientY: 50 });
      calls.length = 0;
      document.querySelector('#bookTabs button:nth-child(2)').focus();
      changeLanguage('zh-CN');
      const tab = document.activeElement.textContent;
      document.querySelector('#bookGrid [data-date="2026-12-22"]').focus();
      changeLanguage('en');
      const date = document.activeElement.dataset.date;
      await closeBook();
      return { tab, date, calls };
    });
    assert.deepEqual(month, { tab: '2', date: '2026-12-22', calls: [] });
    const history = await page.evaluate(async () => {
      sendState({...sample, viewDate: '2026-12-21', items: [{...sample.items[0],day:'2026-12-21',id:'past'}], editable: false});
      calls.length = 0;
      await openDailyReview();
      const dialog = document.getElementById('dailyReview');
      const source = dialog.querySelector('.review-overview');
      const control = dialog.querySelector('.review-rerun');
      control.focus();
      const rows = ['zh-CN','en'].map(lang => {
        changeLanguage(lang);
        return [source.textContent, source.isConnected, document.activeElement === control, control.title,
          document.querySelector('[data-id="past"] .grip').getAttribute('aria-label')];
      });
      return { calls, rows };
    });
    assert.deepEqual(history.calls, ['review']);
    for (const row of history.rows) assert.deepEqual(row.slice(0,3), ['已经生成的历史原文',true,true]);
    assert.match(history.rows[0][3], /\p{Script=Han}/u);
    assert.doesNotMatch(history.rows[1].slice(3).join(''), /\p{Script=Han}/u);
    await page.goto(entry + '?note=a');
    await page.waitForSelector('.editor p', {state: 'attached', timeout: 5000});
    const floating = await page.evaluate(() => {
      calls.length = 0;
      const el = document.querySelector('.tools .fold');
      const labels = ['en','zh-CN'].map(lang => {
        changeLanguage(lang);
        return [el.title, el.getAttribute('aria-label'), document.querySelector('.tools .recycle').title];
      });
      return { labels, calls };
    });
    assert.deepEqual(floating.calls, []);
    for (const [title,label] of floating.labels) assert.equal(title, label);
    assert.doesNotMatch(floating.labels[0].join(''), /\p{Script=Han}/u);
    assert.match(floating.labels[1].join(''), /\p{Script=Han}/u);
    await page.setViewportSize(narrow ? { width:300, height:360 } : { width:360, height:464 });
    const html = require('./workspace-window.cjs').workspaceErrorPage('https://example.invalid:9443', 'zh-CN');
    await page.goto('data:text/html;charset=UTF-8,' + encodeURIComponent(html));
    await page.focus('a');
    for (const lang of ['en','zh-CN']) {
      const layout = await page.evaluate(lang => {
        changeLanguage(lang);
        const body = document.body, a = document.querySelector('a');
        return [body.scrollWidth - body.clientWidth, body.scrollHeight - body.clientHeight, a === document.activeElement, a.href];
      }, lang);
      assert.deepEqual(layout, [0,0,true,'https://example.invalid:9443/']);
    }
    // 真实登录页脚本和样式。所有请求都由本地静态文件或固定响应满足。
    const requests = [];
    await page.route('https://login.invalid/**', async route => {
      const name = new URL(route.request().url()).pathname;
      if (name.startsWith('/api/')) {
        requests.push(name);
        if (name === '/api/auth/status') return route.fulfill({ json: { hasUsers: true } });
        return route.fulfill({ status: 403, json: { error: 'Token: secret' } });
      }
      if (name === '/') return route.fulfill({ path: join(__dirname, '../services/doubear/web/index.html') });
      if (!/^\/(assets|web)\/[\w./-]+$/.test(name) || name.includes('..')) return route.abort();
      const base = name.startsWith('/assets/') ? '..' : '../services/doubear';
      return route.fulfill({ path: join(__dirname, base, name) });
    });
    await page.goto('https://login.invalid/');
    await page.fill('#authName', '小王');
    await page.fill('#authPw', 'fake-password');
    await page.click('#authSubmit');
    await page.waitForFunction(() => document.querySelector('#authMsg').textContent !== '');
    const login = await page.evaluate(() => {
      const p = document.querySelector('#authPw');
      p.focus(); p.setSelectionRange(1, 4, 'backward');
      return ['en', 'zh-CN'].map(lang => {
        changeLanguage(lang);
        const auth = document.querySelector('#auth');
        return [p === document.activeElement, p.value, p.selectionStart, p.selectionEnd, p.selectionDirection,
          document.querySelector('#authName').value, auth.scrollWidth - auth.clientWidth,
          document.querySelector('#authMsg').textContent, document.querySelector('.brand-band button').title];
      });
    });
    assert.deepEqual(requests, ['/api/auth/status','/api/auth/login']);
    for (const row of login) {
      assert.deepEqual(row.slice(0,7), [true,'fake-password',1,4,'backward','小王',0]);
      assert.doesNotMatch(row[7], /Token|secret/);
      assert.ok(row[8]);
    }
    assert.doesNotMatch(login[0].slice(7).join(''), /\p{Script=Han}/u);
    assert.match(login[1].slice(7).join(''), /\p{Script=Han}/u);
    assert.deepEqual(errors, []);
    await page.close();
  }
});
