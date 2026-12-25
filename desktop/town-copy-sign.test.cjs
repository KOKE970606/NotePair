// node desktop/town-copy-sign.test.cjs --browser
// 面板接内存快照和模拟剪贴板。默认单测不启动浏览器。
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

test('便利贴复制签在改写、追加、改待办、打星后保留，标签不进入正文', async () => {
  const { writePaper, unpack, setPaperStar, setPaperTask } = await import('./pen-paper.mjs');
  const note = { formatVersion: 2, body: JSON.stringify({
    version: 2, text: '第一天', marks: { v: 1, hl: {}, copySign: '复制行程' }, images: [],
  }) };
  note.body = writePaper('- [ ] Sea', note);
  note.body = writePaper('Home', note, 'append');
  note.body = setPaperTask(note, { line: 1, state: 'done' }).body;
  note.body = setPaperStar(note, true);
  const { text, marks } = unpack(note);
  assert.equal(marks.copySign, '复制行程');
  assert.match(text, /^☑ Sea/);
  assert.doesNotMatch(text, /复制行程/);
});

if (process.argv.includes('--browser')) test('中英文面板的复制签能改名、重开、撤销，复制包含折叠要点，失败不报成功', async t => {
  const browser = await require('playwright').chromium.launch({
    channel: 'chrome', headless: true, args: ['--allow-file-access-from-files', '--disable-background-networking'],
  });
  t.after(() => browser.close());
  const errors = [];
  for (const locale of ['zh-CN', 'en']) {
    const page = await browser.newPage({ viewport: { width: 1200, height: 880 }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(4500);
    page.on('pageerror', error => errors.push(error.message));
    await page.route(/^https?:/, route => route.abort());
    await page.addInitScript(locale => {
      window.notePairLocale = { initial: locale, onChange() {} };
      const today = '2026-12-25';
      const item = { id: 'test-note', kind: 'note', formal: true, day: today, color: '#fff0ad',
        width: 317, height: 242, x: 142, y: 346, formatVersion: 2,
        body: sessionStorage.body || JSON.stringify({ version: 2, text: '❖Beach\n☐ Travel\n　　Camera',
          marks: { v: 1, hl: {}, fold: [1] }, images: [] }) };
      const data = window.sample = { today, viewDate: today, accountName: 'Test', editable: true,
        accountEditable: true, stickers: [], detached: [], items: [item] };
      window.doubearTown = new Proxy({
        get: async () => structuredClone(data), dayMeta: async () => ({}), onMotion: null, passThrough: null,
        onState: notify => { window.refresh = () => notify(structuredClone(data)); },
        patch(change) {
          Object.assign(item, change);
          sessionStorage.body = item.body;
          queueMicrotask(window.refresh);
        },
        async copyText(text) { window.copied = text; return !window.fail; },
      }, { get: (obj, key) => key in obj ? obj[key] : () => Promise.resolve(null) });
    }, locale);
    await page.goto(pathToFileURL(path.join(__dirname, 'town.html')).href);
    const zh = locale === 'zh-CN';
    const note = page.locator('#board [data-id=test-note]');
    const tag = note.locator('.copy-sign');
    const name = note.locator('.copy-sign-name');
    const more = note.locator('.more');
    const action = async id => {
      await more.click();
      assert.equal(await note.locator('[data-menu-icon=copy]').count(), 0);
      await note.locator('[data-menu-icon=' + id + ']').click();
    };
    const draft = note.locator('.draft');
    await draft.locator('p[data-check]').click();
    assert.equal(await draft.locator('.tucked').count(), 1);
    await action('copySignAdd');
    assert.equal(await tag.innerText(), zh ? '复制' : 'Copy');
    await tag.click();
    await note.locator('[data-copied=true]').waitFor();
    assert.equal(await page.evaluate(() => window.copied), 'Beach\n☐ Travel\n　　Camera');
    await action('copySignEdit');
    await name.fill('Trip');
    await name.press('Enter');
    assert.equal(await tag.innerText(), 'Trip');
    await page.reload();
    assert.equal(await tag.innerText(), 'Trip');
    await tag.hover();
    await note.locator('.copy-sign-pen').click();
    await name.fill('Cancel');
    await name.press('Escape');
    assert.equal(await tag.innerText(), 'Trip');
    await draft.locator('p[data-head]').click();
    await page.keyboard.press('End');
    await page.keyboard.insertText('!');
    await tag.click();
    assert.equal(await page.evaluate(() => window.copied), 'Beach!\n☐ Travel\n　　Camera');
    assert.equal(await page.evaluate(() => JSON.parse(sessionStorage.body).marks.copySign), 'Trip');
    await page.evaluate(() => { window.fail = true; });
    await tag.click();
    await note.locator('[data-copied=false]').waitFor();
    assert.equal(await tag.innerText(), zh ? '复制失败' : 'Copy failed');
    await action('copySignRemove');
    assert.equal(await tag.count(), 0);
    assert.equal(await page.evaluate(() => JSON.parse(sessionStorage.body).marks.copySign), undefined);
    await draft.focus();
    await page.keyboard.press('Control+z');
    assert.equal(await tag.innerText(), 'Trip');
    await page.keyboard.press('Control+y');
    assert.equal(await tag.count(), 0);
    await page.evaluate(() => { window.sample.paperExtras = false; window.refresh(); });
    await more.click();
    assert.equal(await note.locator('[data-menu-icon^=copySign]').count(), 0);
    await more.click();
    await page.locator('#paperPlane').click();
    const sample = page.locator('#you-sample[open]');
    await sample.waitFor();
    assert.equal(await sample.locator('.copy-sign').count(), 5);
    assert.equal(await sample.locator('.copy-sign-pen').count(), 0);
    await page.evaluate(() => { window.fail = false; });
    await sample.locator('[data-copy-paper=connect]').click();
    const example = await page.evaluate(() => window.copied);
    assert.match(example, /status/);
    assert.doesNotMatch(example, /复制给我的 AI|Copy for my AI|❖/);
    await page.keyboard.press('Escape');
    await sample.waitFor({ state: 'hidden' });
    await page.evaluate(() => { window.sample.paperExtras = true; window.refresh(); });
    await action('copySignAdd');
    await page.evaluate(() => { window.sample.today = '2026-12-26'; window.sample.editable = false; window.refresh(); });
    assert.equal(await note.locator('.copy-sign-pen').count(), 0);
    await tag.click();
    assert.equal(await page.evaluate(() => window.copied), 'Beach!\n☐ Travel\n　　Camera');
    await more.click();
    assert.equal(await note.locator('[data-menu-icon^=copySign]').count(), 0);
    await page.setViewportSize({ width: 288, height: 200 });
    await page.goto(pathToFileURL(path.join(__dirname, 'town.html')).href + '?note=test-note');
    await tag.click();
    assert.equal(await page.evaluate(() => window.copied), 'Beach!\n☐ Travel\n　　Camera');
    await note.locator('.fold').click();
    await tag.waitFor({ state: 'hidden' });
    await note.locator('.unfold').click();
    await action('copySignRemove');
    assert.equal(await tag.count(), 0);
    await page.close();
  }
  assert.deepEqual(errors, []);
});
