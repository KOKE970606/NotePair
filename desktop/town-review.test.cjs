const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');
const vm = require('node:vm');
const { create } = require('../assets/looseleaf/language.js');
const read = file => readFileSync(join(__dirname, file), 'utf8');

test('每日整理页眉沿用有熊字标、浅纸与彩铅，关闭与重理分开', () => {
  const dialog = read('town.html').match(/<dialog id="dailyReview"[\s\S]*?<\/dialog>/)[0];
  assert.match(dialog, /class="brand-mark" role="img"[\s\S]*?Notep<b>AI<\/b>r/);
  assert.match(dialog, /id="dailyReviewTitle" data-msg="board.review"/);
  assert.match(dialog, /type="button" hidden class="review-rerun"/);
  assert.match(dialog, /review-close[^>]+board.closeReview:aria-label/);
  const section = css => css.slice(css.indexOf('#dailyReview'));
  const skin = section(read('town-sketch.css'));
  const theme = section(read('../assets/looseleaf/theme.css'));
  assert.match(theme, /you-bear-recall\.svg/);
  assert.match(theme, /review-minutes h4[^{}]+\{[^{}]*crayon-fill/);
  assert.doesNotMatch(skin + theme, /#dailyReviewTitle::before|#dailyReview::before/);
  assert.doesNotMatch((skin + theme).match(/[^{}]*review[^{}]*\{[^{}]*\}/gi).join(''), /bear-pencil|tape-stripes|tape-ends/);
});

test('整理页的原始日期不随时区变化，截止时间取账号时区，语言切换不重新读取', () => {
  const ui = create('zh-CN');
  const rerun = {}, stamp = {
    setAttribute(key, value) { this[key] = value; },
    replaceChildren(...parts) { this.textContent = parts.map(part => part.textContent || part).join(''); },
  };
  const row = { time: stamp, span: {}, small: {} };
  const line = { dataset: { capturedAt: '2026-12-31T23:03:00Z' }, querySelector: key => row[key] };
  const dialog = { dataset: { date: '2026-12-31' }, querySelector: () => line, querySelectorAll: () => [] };
  const dayFormat = (day, options) => new Intl.DateTimeFormat(ui.locale, { timeZone:'UTC', ...options }).format(day);
  const context = vm.createContext({
    NotePair: ui, dayFormat, state: { timezone: 'Asia/Shanghai' }, isHistory: () => true,
    dayLabel: day => dayFormat(day, { month: 'short', day: 'numeric' }),
    floatId: null, PaperScroll: { mount() {}, update() {} },
    document: {
      querySelector: () => rerun, createElement: () => ({}),
      getElementById: () => ({ addEventListener() {} }),
    },
  });
  vm.runInContext(read('board-words.js'), context);
  vm.runInContext(read('town-review.js'), context);
  const display = data => context.reviewDisplayState({status: 'pending', ...data});
  const retryAt = Date.parse('2026-12-31T23:03:00Z');
  assert.equal(display({retryAt}), 'waiting');
  assert.equal(display({stopped: true}), 'stopped');
  assert.equal(display({empty: true}), 'empty');
  assert.equal(display({retryAt: Infinity}), 'pending');
  assert.equal(vm.runInContext('REVIEW_ASK.waiting[1]', context), false);
  const wait = { dataset: { reviewState: 'waiting', issue: 'timeout', retryAt: String(retryAt) } };
  dialog.querySelectorAll = selector => selector === '[data-review-state]' ? [wait] : [];
  for (const locale of ['zh-CN','en','zh-CN']) {
    ui.set(locale);
    context.localizeReviewDate(dialog);
    assert.match(wait.textContent, locale === 'en' ? /timed out.*07:03/ : /超时.*07:03/);
    assert.doesNotMatch(context.reviewWaitText({ ...wait.dataset, issue: 'private failure' }), /private failure/);
    assert.match(context.reviewWaitText({reviewState:'stopped', attempts:'5'}), /5/);
    assert.equal(stamp.dateTime, '2026-12-31');
    assert.equal(stamp.textContent, locale === 'en' ? 'Dec 31' : '12月31日');
    assert.equal(row.span.textContent, locale === 'en' ? 'Thursday' : '星期四');
    assert.match(row.small.textContent, /2026.*07:03/);
  }
  delete line.dataset.capturedAt;
  context.localizeReviewDate(dialog);
  assert.equal(row.small.textContent, '2026年');
});

// 选跑真实页面。使用虚构的旧日记录和替身桥，不启动 Electron 或访问主机。
function init() {
  const day = '2026-12-19';
  window.calls = [];
  window.notePairLocale = { initial: 'zh-CN', onChange(fn) { window.changeLanguage = fn; } };
  window.sample = {
    accountName: 'Demo', today: '2026-12-22', viewDate: day, timezone: 'Asia/Shanghai', accountEditable: true,
    editable: false, items: [], stickers: [], detached: [],
  };
  window.result = {status: 'ready', capturedAt: '2026-12-19T13:36:00Z', result: { structure: {
    topics: [
      { title: '花市小摊', items: [{kind:'done',text:'买花'}, {kind:'todo',text:'还木箱'}] },
      { title: '日记', items: [{kind:'fact',text:'窗边有阳光'}] },
      { title: '喝水', items: [{kind:'fact',text:'两瓶水'}] },
      { title: '相纸', items: [{kind:'memo',text:'小雏菊'}] },
    ],
  } } };
  window.doubearTown = new Proxy({
    get: async () => sample, dayMeta: async () => ({}), onMotion: null, passThrough: null, onState(fn) { window.push = fn; },
    review: async (date, run) => { calls.push({date,run}); return run ? {status:'failed'} : result; },
    kbMemo: async arg => { calls.push({memo:arg}); return {ok:true}; },
    add: async arg => { calls.push({add:arg}); return {id:'new'}; },
  }, { get: (o,k) => k in o ? o[k] : () => Promise.resolve(null) });
}

if (process.argv.includes('--browser')) test('真实面板的整理阅读、星标、带到今天、重理回退、旧版详情、窄窗与切换语言', async t => {
  const browser = await require('playwright').chromium.launch({
    channel: 'chrome', headless: true, args: ['--allow-file-access-from-files'],
  });
  t.after(() => browser.close());
  for (const [width, height, dpr] of [[1040,820,1],[560,400,1.5],[380,320,1]]) {
    const page = await browser.newPage({
      viewport: {width,height}, deviceScaleFactor: dpr, reducedMotion: width < 800 ? 'reduce' : 'no-preference',
    });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route(/^https?:/, route => route.abort());
    await page.addInitScript(init);
    await page.goto(pathToFileURL(join(__dirname, 'town.html')).href);
    await page.evaluate(async () => {
      await openDailyReview();
      await document.fonts.ready;
      await Promise.allSettled(document.getAnimations().filter(a => a.effect.target.id === 'dailyReview').map(a => a.finished));
    });
    const checkFit = async () => {
      const metrics = await page.evaluate(() => {
        const dialog = document.getElementById('dailyReview');
        return [dialog, ...dialog.querySelectorAll('.review-head,.review-date,#dailyReviewBody,.review-open')].map(node => {
          const r = node.getBoundingClientRect();
          return { left:r.left, right:r.right, overflow:node.scrollWidth - node.clientWidth };
        });
      });
      for (const m of metrics) assert.ok(m.left >= 0 && m.right <= width && m.overflow <= 1, JSON.stringify(m));
    };
    await checkFit();
    await page.click('#dailyReview .memo-star');
    await page.click('.review-open .more');
    await page.evaluate(() => changeLanguage('en'));
    await checkFit();
    assert.equal(await page.textContent('.review-open .menu-item span'), 'Bring to today');
    assert.equal(await page.getAttribute('.memo-star','data-state'), 'queued');
    assert.equal(await page.textContent('.is-memo'), '小雏菊');
    await page.click('.review-open .menu-item');
    assert.equal(await page.evaluate(() => dailyReview.open), true);
    const calls = await page.evaluate(() => window.calls);
    assert.equal(calls.length, 3);
    assert.equal(calls[1].memo.text, '小雏菊');
    assert.equal(calls[2].add.toToday, true);
    assert.match(JSON.parse(calls[2].add.body).text, /还木箱/);
    await page.click('.review-rerun');
    await page.waitForSelector('.review-slip');
    assert.deepEqual(await page.evaluate(() => window.calls.slice(-2).map(c => c.run)), [true,false]);
    assert.equal(await page.textContent('.is-memo'), '小雏菊');
    await page.evaluate(async () => {
      result.result = { summary:'旧纪要', structure:{
        todos:['还木箱'], memories:['图书馆'], points:[{text:'周六去花市'}],
        sections:[{title:'标题',text:'一直保留的原文'}], tags:['原文','S'.repeat(120)],
        flows:[{title:'步骤',steps:['摘花','插瓶','B'.repeat(80)]}],
        comparisons:[{title:'对照', columns:Array(10).fill('项目'), rows:[Array(10).fill('原值')]}],
      }};
      await openDailyReview();
      document.querySelector('.review-more').open = true;
    });
    await checkFit();
    const old = await page.evaluate(() => {
      const detail = document.querySelector('.review-more');
      const table = document.querySelector('.review-table');
      const count = calls.length;
      changeLanguage('zh-CN');
      return [document.querySelector('.review-overview').textContent, detail.open, detail.isConnected,
        table.querySelectorAll('td').length, calls.length - count];
    });
    assert.deepEqual(old, ['旧纪要',true,true,10,0]);
    await page.click('.review-close');
    assert.equal(await page.evaluate(() => dailyReview.open), false);
    assert.deepEqual(errors, []);
    await page.close();
  }
});
