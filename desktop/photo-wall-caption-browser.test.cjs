// 照片墙备注原位编辑：默认不启动浏览器，显式 --browser 才跑隔离无头页。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const read = file => fs.readFileSync(path.join(__dirname, file), 'utf8');

function loadPlaywright() {
  try { return require('playwright'); } catch { /* 开发目录未装依赖时改用本机缓存 */ }
  const root = path.join(process.env.LOCALAPPDATA || '', 'npm-cache', '_npx');
  if (!fs.existsSync(root)) return null;
  for (const dir of fs.readdirSync(root)) {
    const candidate = path.join(root, dir, 'node_modules', 'playwright');
    if (fs.existsSync(path.join(candidate, 'package.json'))) return require(candidate);
  }
  return null;
}

test('照片墙备注界面保留 16A 滚动接入，编辑文案走双语词典', () => {
  const html = read('photo-wall.html');
  const js = read('photo-wall.js');
  const css = read('photo-wall.css');
  assert.ok(html.indexOf('paper-scroll.js') > 0 && html.indexOf('paper-scroll.js') < html.indexOf('photo-wall.js'));
  assert.match(js, /PaperScroll\.mount\(scroll/);
  assert.match(js, /api\.caption\(/);
  assert.match(js, /captionVersion/);
  assert.match(css, /\.caption-edit/);
  assert.match(read('photo-words.js'), /captionBoardHint/);
  assert.match(read('handbook/words.js'), /先点一下板面/);
});

if (process.argv.includes('--browser')) test('无头页面核对备注原位编辑、命中、失败留稿并留下截图', async t => {
  const playwright = loadPlaywright();
  if (!playwright) return t.skip('本机没有 Playwright');
  const shots = fs.mkdtempSync(path.join(os.tmpdir(), 'doubear-card16b-'));
  t.diagnostic('截图目录 ' + shots);
  const browser = await playwright.chromium.launch({
    channel: 'chrome', headless: true,
    ignoreDefaultArgs: ['--hide-scrollbars'],
    args: ['--allow-file-access-from-files'],
  });
  t.after(() => browser.close());

  const monday = '2026-01-05', friday = '2026-01-09';
  const long = '  开头空白\n' + '花市 Rain 🌧️ '.repeat(60) + '\n末尾  ';

  const wallInit = ({ locale, items, delay, sizes }) => {
    // addInitScript 不能引用 Node 闭包。让页面自行生成尺寸可辨的缩图与原图。
    function picture(width, height = width * 2 / 3) {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#b2d5dd';
      ctx.fillRect(0, 0, width, canvas.height);
      ctx.fillStyle = '#608899';
      ctx.fillRect(0, height / 2, width, height / 2);
      return canvas.toDataURL();
    }
    const thumb = picture(240), original = picture(480);
    window.notePairLocale = {
      initial: locale || 'zh-CN',
      onChange(fn) { window.changeLanguage = fn; },
    };
    const store = items.map(item => ({ ...item }));
    const calls = [];
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    window.__photoCalls = calls;
    window.__photoStore = store;
    window.doubearPhotos = {
      async list({ date } = {}) {
        calls.push(['list', date || '']);
        if (delay?.list) await wait(delay.list);
        const rows = store.filter(item => !date || item.workDate === date);
        const itemsOut = (date ? rows : [
          store.find(item => item.assetId === 'same' && item.workDate === '2026-01-09'),
          ...store.filter(item => item.assetId !== 'same'),
        ]).filter(Boolean);
        return { status: 200, data: {
          ownerId: window.__owner || 'demo', scope: 'wall', today: '2026-01-10', date,
          items: structuredClone(date ? rows : itemsOut), total: (date ? rows : itemsOut).length,
          count: store.length, bytes: 4096, nextCursor: null, tags: [],
        } };
      },
      async caption(assetId, baseRow, captionVersion, labelText) {
        calls.push(['caption', assetId, baseRow, captionVersion, labelText]);
        if (delay?.caption) await Promise.all([wait(delay.caption), window.__captionGate]);
        if (window.__captionMode === 'offline') return { status: 0, data: {} };
        if (window.__captionMode === 'conflict') return { status: 409, data: {} };
        if (window.__captionMode === 'gone') return { status: 410, data: {} };
        if (window.__captionMode === 'late') {
          await wait(80);
          if (window.__owner && window.__owner !== 'demo') return { status: 403, data: {} };
        }
        const row = store.find(item => item.assetId === assetId && item.rowVersion === baseRow && item.captionVersion === captionVersion);
        if (!row) return { status: 409, data: {} };
        if (!Number.isSafeInteger(row.captionVersion)) return { status: 501, data: {} };
        const changed = labelText !== (row.labelText || '');
        if (changed) {
          row.labelText = labelText;
          row.captionVersion += 1;
          if (row.noteId == null) row.rowVersion += 1;
        }
        return { status: 200, data: {
          ok: true, ownerId: window.__owner || 'demo', assetId, workDate: row.workDate, noteId: row.noteId ?? null,
          rowVersion: row.rowVersion, captionVersion: row.captionVersion, labelText,
        } };
      },
      async image(id, full) {
        calls.push(['image', id, !!full]);
        if (delay?.image) await wait(delay.image);
        if (full && sizes) return picture(...sizes[id]);
        return full ? original : thumb;
      },
      async saveImage() { return { ok: true, canceled: true }; },
      async tag() { return { status: 200 }; },
      async purge() { return { status: 200, data: { canceled: true } }; },
      close() { calls.push(['close']); },
      drag() {},
      toggleMaximize() {},
      onChanged(fn) { window.__photoChanged = fn; },
    };
  };

  const sample = [
    { assetId: 'same', workDate: monday, noteId: null, rowVersion: 2, captionVersion: 2, labelText: '周一原文', tags: [], copies: 1 },
    { assetId: 'same', workDate: friday, noteId: null, rowVersion: 5, captionVersion: 5, labelText: long, tags: ['海边'], copies: 1 },
    { assetId: 'board', workDate: friday, noteId: 'sketch', rowVersion: 3, captionVersion: 0, protected: true, labelText: '板图旧字', tags: [], copies: 1 },
    { assetId: 'empty', workDate: friday, noteId: null, rowVersion: 1, captionVersion: 1, labelText: '', tags: [], copies: 1 },
    { assetId: 'legacy', workDate: friday, noteId: null, rowVersion: 1, labelText: '旧主机原文', tags: [], copies: 1 },
  ];

  async function openWall(viewport, locale, extra = {}) {
    // browser.newPage() 的隐式上下文会在 close() 返回时销毁，无法等用户取消离页。
    const context = await browser.newContext({
      viewport, deviceScaleFactor: extra.dpr || 1,
      reducedMotion: extra.reducedMotion ? 'reduce' : 'no-preference',
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route(/^https?:/, route => route.abort());
    await page.addInitScript(wallInit, { locale, items: sample, delay: extra.delay, sizes: extra.sizes });
    await page.goto(pathToFileURL(path.join(__dirname, 'photo-wall.html')).href);
    await page.waitForSelector('#scroll .card');
    await page.evaluate(() => document.fonts.ready);
    await page.waitForFunction(() => [...document.querySelectorAll('#scroll .card')].every(card => {
      const img = card.querySelector('.picture img.ready');
      return img && img.complete && img.naturalWidth === 240 && img.naturalHeight === 160;
    }), null, { timeout: 5000 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    return { page, errors };
  }

  for (const width of [1280, 640]) await t.test('原图窗口 ' + width + '：固定位置连续翻看，保留备注与原图操作', async () => {
    const narrow = width === 640, height = narrow ? 440 : 850;
    const sizes = { same: [1520, 500], board: [320, 900], empty: [150, 100], legacy: [1920, 1200] };
    const { page, errors } = await openWall({ width, height }, narrow ? 'en' : 'zh-CN', {
      dpr: narrow ? 1.5 : 1, reducedMotion: narrow, sizes, delay: { caption: 40 },
    });
    page.setDefaultTimeout(5000);
    const detail = page.locator('#detail'), earlier = page.locator('#earlier'), later = page.locator('#later');
    await page.locator('.card[data-id="same"]').dblclick({ position: { x: 60, y: 56 } });
    await page.waitForSelector('#detail.is-open');
    const points = () => Promise.all([earlier.boundingBox(), later.boundingBox()]);
    const fixed = await points();
    for (const b of fixed) {
      assert.ok(b.width >= 40 && b.height >= 44);
      assert.ok(Math.abs(b.y + b.height / 2 - height / 2) < 1);
    }
    assert.ok(fixed[0].x >= 16 && fixed[0].x <= 48);
    assert.ok(Math.abs(fixed[0].x - (width - fixed[1].x - fixed[1].width)) < 1);
    const turn = (side = 1) => {
      const b = fixed[side];
      return page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
    };
    const check = async id => {
      await page.waitForFunction(([w, h]) => {
        const img = document.getElementById('original');
        return img.complete && img.naturalWidth === w && img.naturalHeight === h;
      }, sizes[id]);
      await page.locator('#detailPaper').evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
      assert.deepEqual(await points(), fixed);
      const paper = await page.locator('#detailPaper').boundingBox();
      assert.ok(paper.x > fixed[0].x + fixed[0].width && paper.x + paper.width < fixed[1].x);
      assert.ok(paper.y >= 0 && paper.y + paper.height <= height);
      assert.equal(await earlier.isDisabled(), id === 'same');
      assert.equal(await later.isDisabled(), id === 'legacy');
      // 只测命中，不移动指针，下一次仍在上次的落点翻图。
      assert.ok(await detail.locator('.dismiss').evaluate(el => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      }));
    };
    await check('same');
    await page.screenshot({ path: path.join(shots, 'wide-' + width + '.png') });
    await turn();
    await check('board');
    await page.screenshot({ path: path.join(shots, 'tall-' + width + '.png') });
    await turn();
    await check('empty');
    await page.screenshot({ path: path.join(shots, 'small-' + width + '.png') });
    await turn();
    await check('legacy');
    await page.locator('#original').click();
    await page.waitForSelector('#original.zoom');
    await check('legacy');
    await page.screenshot({ path: path.join(shots, 'zoom-' + width + '.png') });
    await page.keyboard.press('ArrowLeft');
    await check('empty');
    assert.equal(await page.locator('#original.zoom').count(), 0);
    await page.locator('#saveOriginal').click({ trial: true });
    await turn(0);
    await check('board');
    await detail.locator('.caption').click();
    await detail.locator('.caption-edit').fill('翻图之前');
    await page.evaluate(() => { window.__captionMode = 'offline'; });
    await turn();
    await detail.locator('.caption-fail').waitFor();
    assert.equal(await detail.locator('.caption-edit').inputValue(), '翻图之前');
    await check('board');
    await page.evaluate(() => { window.__captionMode = ''; });
    await detail.locator('.caption-edit').fill('翻图前保存');
    await turn();
    await check('empty');
    assert.equal(await page.evaluate(() => window.__photoStore.find(i => i.assetId === 'board').labelText), '翻图前保存');
    await page.keyboard.press('ArrowRight');
    await check('legacy');
    await page.mouse.click(8, 8);
    await page.waitForSelector('#detail[open]', { state: 'detached' });
    t.diagnostic('翻图按钮 ' + JSON.stringify(fixed));
    assert.deepEqual(errors, []);
    await page.context().close();
  });

  const measure = page => page.evaluate(() => {
    const card = document.querySelector('#scroll .card');
    const caption = card.querySelector('.caption-box, .caption, .caption-edit');
    const cards = [...document.querySelectorAll('#scroll .card')];
    const firstBottom = card.getBoundingClientRect().bottom;
    const nextRow = cards.find(item => item.getBoundingClientRect().top >= firstBottom - 1);
    const tags = card.querySelector('.card-tags');
    const scroll = document.getElementById('scroll');
    const rail = document.querySelector('#scroll + .paper-scroll');
    const hit = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const node = document.elementFromPoint(r.left + Math.min(12, r.width / 2), r.top + Math.min(8, r.height / 2));
      return { w: r.width, h: r.height, top: r.top, bottom: r.bottom, hit: !!(node && (el === node || el.contains(node))) };
    };
    return {
      caption: hit(caption),
      next: hit(nextRow),
      tags: hit(tags),
      scrollRight: scroll.getBoundingClientRect().right,
      overflow: scroll.scrollHeight > scroll.clientHeight + 1,
      rail: rail ? getComputedStyle(rail).display : 'missing',
      native: getComputedStyle(scroll).scrollbarWidth,
    };
  });

  // 真实关页才会触发 Chromium 的 beforeunload 确认。选择留在页面，交由应用在回执成功后关窗。
  async function systemClose(page) {
    const dialog = page.waitForEvent('dialog', { timeout: 3000 }).then(async d => {
      await d.dismiss();
      assert.equal(d.type(), 'beforeunload');
    });
    await Promise.all([dialog, page.close({ runBeforeUnload: true })]);
    assert.equal(page.isClosed(), false);
  }

  for (const system of [false, true]) {
    await t.test(system ? '保存中系统关窗留稿，后续正常关窗只关一次' : '指针点关闭只提交一次，失败后失焦不重试', async () => {
      const { page, errors } = await openWall({ width: 640, height: 440 }, system ? 'zh-CN' : 'en', { delay: { caption: 250 } });
      const card = page.locator('.card[data-id="board"]');
      const edit = card.locator('.caption-edit');
      const calls = () => page.evaluate(() => window.__photoCalls.filter(c => ['caption', 'close'].includes(c[0])));
      const first = ['caption', 'board', 3, 0, '待保存'];
      await card.locator('.caption').click();
      await edit.fill('待保存');
      await page.evaluate(() => {
        window.__captionMode = 'offline';
        // 至少延迟 250ms，慢机器上也等到选字与关窗都操作完再放行。
        window.__captionGate = new Promise(resolve => { window.__releaseCaption = resolve; });
      });
      if (system) {
        await edit.press('Control+Enter');
        await systemClose(page);
      } else await page.locator('#close').click();
      assert.deepEqual(await calls(), [first]);
      assert.equal(await edit.evaluate(el => el.readOnly && !el.disabled), true);
      await edit.click();
      await page.keyboard.press('Control+A');
      assert.equal(await edit.evaluate(el => el === document.activeElement && el.selectionStart === 0 && el.selectionEnd === el.value.length), true);
      await page.keyboard.press('Backspace');
      assert.equal(await edit.inputValue(), '待保存');
      await page.evaluate(() => window.__releaseCaption());
      const fail = card.locator('.caption-fail');
      await fail.waitFor({ timeout: 3000 });
      assert.equal(await edit.isEditable(), true);
      assert.equal(await edit.inputValue(), '待保存');
      await fail.scrollIntoViewIfNeeded();
      const gap = await card.evaluate(el => {
        const r = el.getBoundingClientRect();
        const next = [...el.parentElement.children].map(c => c.getBoundingClientRect())
          .find(c => c.top > r.top && Math.abs(c.left - r.left) < 1);
        return next.top - el.querySelector('.caption-fail').getBoundingClientRect().bottom;
      });
      assert.ok(gap >= 0, '下一张相纸不能盖住失败提示，间距 ' + gap);
      t.diagnostic((system ? '简中' : '英文') + '失败提示到下一张相纸 ' + gap + 'px');
      await page.screenshot({ path: path.join(shots, system ? 'system-fail.png' : 'close-fail.png') });
      await page.locator('#space').click();
      await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
      assert.deepEqual(await calls(), [first]);
      await edit.press('Control+End');
      await page.keyboard.insertText('续写');
      assert.equal(await edit.inputValue(), '待保存续写');
      await edit.press('Escape');
      assert.equal(await card.locator('.caption').innerText(), '板图旧字');
      assert.equal(await card.locator('.caption:focus').count(), 1);
      if (system) {
        await page.evaluate(() => { window.__captionMode = ''; });
        await card.locator('.caption').click();
        await edit.fill('系统关闭');
        await systemClose(page);
        await page.waitForFunction(() => window.__photoCalls.some(c => c[0] === 'close'), null, { timeout: 3000 });
        assert.deepEqual(await calls(), [first, ['caption', 'board', 3, 0, '系统关闭'], ['close']]);
        assert.equal(await card.locator('.caption').innerText(), '系统关闭');
      }
      assert.deepEqual(errors, []);
      await page.context().close();
    });
  }

  for (const locale of ['zh-CN', 'en']) {
    for (const viewport of [{ width: 1300, height: 880 }, { width: 640, height: 440 }]) {
      for (const dpr of [1, 1.5]) {
        for (const reducedMotion of [false, true]) {
          const { page, errors } = await openWall(viewport, locale, { dpr, reducedMotion });
          await page.locator('#scroll .card .caption-box').first().scrollIntoViewIfNeeded();
          const box = await measure(page);
          assert.ok(box.caption.w > 20 && box.caption.h > 10, JSON.stringify({ locale, viewport, dpr, box }));
          assert.equal(box.caption.hit, true, JSON.stringify({ locale, viewport, dpr, reducedMotion, box }));
          assert.ok(box.scrollRight > viewport.width / 2, JSON.stringify({ locale, viewport, box }));
          assert.equal(box.rail === 'missing', false);
          t.diagnostic(JSON.stringify({ locale, viewport, dpr, reducedMotion, native: box.native, overflow: box.overflow, rail: box.rail }));
          if (viewport.width === 640) {
            assert.ok(box.next && box.next.top >= box.caption.bottom - 1, JSON.stringify({ locale, viewport, box }));
            assert.equal(box.overflow, true);
          }
          if (box.tags) assert.ok(box.tags.top >= box.caption.top, JSON.stringify({ locale, viewport, box }));
          await page.screenshot({ path: path.join(shots, `${locale}-${viewport.width}-dpr${dpr}-${reducedMotion ? 'reduce' : 'motion'}.png`) });
          assert.deepEqual(errors, []);
          await page.context().close();
        }
      }
    }
  }

  const { page, errors } = await openWall({ width: 1300, height: 880 }, 'zh-CN', { delay: { list: 40, image: 30 } });
  const fridayCard = page.locator('#scroll .card[data-id="same"]');
  await fridayCard.locator('.caption').click();
  const editor = fridayCard.locator('.caption-edit');
  await editor.waitFor();
  const input = await editor.elementHandle();
  const imageCalls = () => page.evaluate(() => window.__photoCalls.filter(c => c[0] === 'image'));
  const thumbs = await imageCalls();
  assert.equal(thumbs.length, 4);
  assert.ok(thumbs.every(call => call[2] === false));
  await editor.press('Control+End');
  await editor.type('改末尾');
  await editor.press('Shift+ArrowLeft');
  const selection = () => input.evaluate(el => ({
    scroll: document.getElementById('scroll').scrollTop,
    start: el.selectionStart, end: el.selectionEnd,
    same: el === document.querySelector('.caption-edit') && el === document.activeElement,
  }));
  const beforeLang = await selection();
  await page.evaluate(() => window.changeLanguage('en'));
  const afterLang = await selection();
  assert.equal(afterLang.same, true);
  assert.deepEqual(afterLang, beforeLang);
  assert.equal(await editor.inputValue(), long + '改末尾');
  assert.equal(await editor.getAttribute('aria-label'), 'Photo caption');
  t.diagnostic(JSON.stringify({ beforeLang, afterLang }));

  await editor.press('Control+End');
  const client = await page.context().newCDPSession(page);
  await client.send('Input.imeSetComposition', { text: 'ni', selectionStart: 2, selectionEnd: 2 });
  const composing = await selection();
  await page.evaluate(() => window.changeLanguage('zh-CN'));
  assert.equal(composing.same, true);
  assert.deepEqual(await selection(), composing);
  assert.equal(await editor.inputValue(), long + '改末尾ni');
  assert.equal(await page.evaluate(() => window.__photoCalls.filter(c => c[0] === 'caption').length), 0);
  await client.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });

  await editor.press('Control+Enter');
  await page.waitForFunction(() => window.__photoStore.find(i => i.assetId === 'same' && i.workDate === '2026-01-09').labelText.endsWith('改末尾'));
  const fridaySaved = await page.evaluate(() => window.__photoStore.find(i => i.assetId === 'same' && i.workDate === '2026-01-09'));
  assert.equal(fridaySaved.captionVersion, 6);
  assert.equal(fridaySaved.rowVersion, 6);
  assert.equal(fridaySaved.labelText, long + '改末尾');
  assert.deepEqual(await imageCalls(), thumbs);
  assert.equal(await page.evaluate(() => window.__photoStore.find(i => i.assetId === 'same' && i.workDate === '2026-01-05').labelText), '周一原文');

  await fridayCard.dblclick();
  await page.waitForSelector('#detail[open] .caption');
  await page.waitForFunction(() => {
    const img = document.getElementById('original');
    return img.complete && img.naturalWidth === 480 && img.naturalHeight === 320;
  }, null, { timeout: 5000 });
  const imagesBefore = [...thumbs, ['image', 'same', true]];
  assert.deepEqual(await imageCalls(), imagesBefore);
  await page.locator('#detail .caption').click();
  await page.locator('#detail .caption-edit').fill('');
  await page.locator('#detail .caption-edit').press('Control+Enter');
  await page.waitForFunction(() => window.__photoStore.find(i => i.assetId === 'same' && i.workDate === '2026-01-09').labelText === '');
  assert.deepEqual(await imageCalls(), imagesBefore);
  assert.equal(await page.locator('#original').evaluate(img => img.naturalWidth), 480);
  const emptyCaption = page.locator('#detail .caption.is-empty');
  await emptyCaption.evaluate(el => el.blur());
  await emptyCaption.hover();
  assert.ok(await emptyCaption.evaluate(el => Number(getComputedStyle(el).opacity) > 0), '清空后悬停原图底栏仍能看到备注入口');
  const detailFooter = await page.evaluate(() => document.querySelector('#detail figcaption')?.getBoundingClientRect().height || 0);
  assert.ok(detailFooter > 20, '原图底栏应可测量');
  await page.locator('#detail .dismiss').click();
  await page.waitForFunction(() => !document.getElementById('detail').open);

  await page.locator('#wallDateInput').evaluate((el, day) => { el.value = day; el.dispatchEvent(new Event('change')); }, monday);
  await page.waitForFunction(() => document.getElementById('dateValue').textContent === '2026-01-05');
  await page.waitForSelector('#scroll .card[data-id="same"] .caption');
  assert.equal(await page.locator('#scroll .card[data-id="same"] .caption').innerText(), '周一原文');

  await page.locator('#clearDate').click();
  await page.waitForSelector('#scroll .card[data-id="board"]');
  await page.locator('#scroll .card[data-id="board"] .caption').click();
  assert.equal(await page.locator('#scroll .card[data-id="board"] .caption-hint').innerText(), '仅在照片墙显示');
  await page.locator('#scroll .card[data-id="board"] .caption-edit').fill('墙上板图');
  await page.locator('#scroll .card[data-id="board"] .caption-edit').press('Control+Enter');
  await page.waitForFunction(() => window.__photoStore.find(i => i.assetId === 'board').labelText === '墙上板图');
  const board = await page.evaluate(() => window.__photoStore.find(i => i.assetId === 'board'));
  assert.equal(board.captionVersion, 1);
  assert.equal(board.rowVersion, 3);

  await page.locator('#scroll .card[data-id="legacy"] .caption').click();
  assert.equal(await page.locator('#scroll .card[data-id="legacy"] .caption-edit').count(), 0);
  await page.locator('#scroll .card[data-id="legacy"] .caption').dblclick();

  await page.locator('#scroll .card[data-id="empty"]').hover();
  await page.locator('#scroll .card[data-id="empty"] .caption').click();
  const emptyEdit = page.locator('#scroll .card[data-id="empty"] .caption-edit');
  await emptyEdit.waitFor();
  await emptyEdit.dblclick();
  await emptyEdit.press('Control+A');
  await emptyEdit.press('Backspace');
  await emptyEdit.type('一行');
  await emptyEdit.press('Enter');
  await emptyEdit.type('二行');
  await emptyEdit.press('Control+Z');
  const afterUndo = await emptyEdit.inputValue();
  assert.notEqual(afterUndo, '一行\n二行');
  await emptyEdit.type('拖选');
  const dragBox = await emptyEdit.boundingBox();
  await page.mouse.move(dragBox.x + 4, dragBox.y + 8);
  await page.mouse.down();
  await page.mouse.move(dragBox.x + Math.min(48, dragBox.width - 4), dragBox.y + 8);
  await page.mouse.up();
  const dragged = await page.evaluate(() => ({
    start: document.querySelector('.caption-edit')?.selectionStart,
    end: document.querySelector('.caption-edit')?.selectionEnd,
    picked: document.querySelectorAll('#scroll .card[aria-pressed="true"]').length,
  }));
  assert.ok(dragged.end > dragged.start, JSON.stringify(dragged));
  assert.equal(dragged.picked, 0);
  await emptyEdit.press('Escape');
  assert.equal(await page.locator('#scroll .card[data-id="empty"] .caption:focus').count(), 1);
  await page.locator('#scroll .card[data-id="empty"]').hover();
  await page.locator('#scroll .card[data-id="empty"] .caption').click();
  await page.locator('#scroll .card[data-id="empty"] .caption-edit').waitFor();
  await page.keyboard.press('Tab');
  await page.waitForFunction(() => document.querySelectorAll('.caption-edit').length === 0);
  assert.equal(await page.evaluate(() => window.__photoCalls.filter(c => c[0] === 'caption' && c[1] === 'empty').length), 0);

  await page.locator('#scroll .card[data-id="empty"]').hover();
  await page.locator('#scroll .card[data-id="empty"] .caption').click();
  await page.locator('#scroll .card[data-id="empty"] .caption-edit').fill('只交一次');
  await page.locator('#scroll .card[data-id="board"]').click();
  await page.waitForFunction(() => window.__photoStore.find(i => i.assetId === 'empty').labelText === '只交一次');
  assert.equal(await page.evaluate(() => window.__photoCalls.filter(c => c[0] === 'caption' && c[1] === 'empty').length), 1);

  await page.evaluate(() => { window.__captionMode = 'conflict'; });
  await page.locator('#scroll .card[data-id="empty"]').hover();
  await page.locator('#scroll .card[data-id="empty"] .caption').click();
  await page.locator('#scroll .card[data-id="empty"] .caption-edit').fill('冲突稿');
  await page.locator('#scroll .card[data-id="empty"] .caption-edit').press('Control+Enter');
  await page.waitForSelector('#scroll .card[data-id="empty"] .caption-fail');
  assert.equal(await page.locator('#scroll .card[data-id="empty"] .caption-edit').inputValue(), '冲突稿');
  await page.evaluate(() => { window.__captionMode = 'offline'; });
  await page.locator('#scroll .card[data-id="empty"] .caption-fail button').first().click();
  await page.waitForFunction(() => /还没保存|isn’t saved/.test(document.querySelector('.caption-fail p')?.textContent || ''));
  await page.locator('#scroll .card[data-id="empty"] .caption-fail button').nth(1).click();
  assert.deepEqual(errors, []);
  assert.equal(await emptyEdit.count(), 0);
  assert.equal(await page.evaluate(() => window.__photoStore.find(i => i.assetId === 'empty').labelText), '只交一次');

  await page.evaluate(() => { window.__captionMode = 'late'; window.__owner = 'other'; });
  await page.locator('#scroll .card[data-id="board"] .caption').click();
  await page.locator('#scroll .card[data-id="board"] .caption-edit').fill('跨号稿');
  const late = page.locator('#scroll .card[data-id="board"] .caption-edit').press('Control+Enter');
  await page.evaluate(() => { window.__photoChanged?.(); });
  await late;
  assert.equal(await page.evaluate(() => window.__photoStore.find(i => i.assetId === 'board').labelText), '墙上板图');
  assert.equal(await page.locator('#scroll .card[data-id="board"] .caption-edit').inputValue(), '跨号稿');
  await page.waitForSelector('#scroll .card[data-id="board"] .caption-fail');
  await page.evaluate(() => { window.__captionMode = 'gone'; window.__owner = 'demo'; });
  await page.locator('#scroll .card[data-id="board"] .caption-fail button').first().click();
  await page.waitForFunction(() => /不在了|no longer here/.test(document.querySelector('#scroll .card[data-id="board"] .caption-fail p')?.textContent || ''));
  await page.locator('#scroll .card[data-id="board"] .caption-fail button').nth(1).click();
  assert.equal(await page.locator('.caption-edit').count(), 0);
  assert.equal(await page.evaluate(() => window.__photoStore.find(i => i.assetId === 'board').labelText), '墙上板图');

  t.diagnostic('原图底栏高度 ' + detailFooter);
  await page.screenshot({ path: path.join(shots, 'caption-flow.png') });
  const counts = await page.evaluate(() => ({
    caption: window.__photoCalls.filter(c => c[0] === 'caption').length,
    image: window.__photoCalls.filter(c => c[0] === 'image').length,
    list: window.__photoCalls.filter(c => c[0] === 'list').length,
  }));
  t.diagnostic(JSON.stringify({ counts, shots: fs.readdirSync(shots) }));
  assert.deepEqual(errors, []);
  await page.context().close();
});
