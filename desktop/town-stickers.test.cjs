// 仅显式 --browser 时启动无头 Chrome，所有写入都留在页面内的模拟桥。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

if (process.argv.includes('--browser')) test('两个贴纸入口单击只提示，拖出才落纸，已有贴纸仍可换图', async t => {
  const browser = await require('playwright').chromium.launch({
    channel: 'chrome', headless: true, args: ['--allow-file-access-from-files'],
  });
  t.after(() => browser.close());
  const shots = fs.mkdtempSync(path.join(os.tmpdir(), 'notepair-stickers-'));
  t.diagnostic('截图目录 ' + shots);
  const page = await browser.newPage({ viewport: { width: 1000, height: 720 }, deviceScaleFactor: 1.5 });
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route(/^https?:/, route => route.abort());
  await page.addInitScript(() => {
    window.notePairLocale = { initial: 'zh-CN', onChange(fn) { window.changeLocale = fn; } };
    const today = '2026-12-23';
    const item = { id: 'sketch-001', kind: 'note', formal: true, formatVersion: 1, day: today,
      x: 24, y: 32, width: 520, height: 390, color: '#ffffff',
      body: JSON.stringify({ kind: 'sketch', v: 1, shapes: [], edges: [], strokes: [] }) };
    const sample = { accountName: 'Demo', today, viewDate: today, editable: true, accountEditable: true,
      items: [item], detached: [], stickers: [], paperExtras: true, stickerSheets: true,
      stickerLibrary: Array.from({ length: 48 }, (_, i) => ({ art: 'u-' + crypto.randomUUID(), name: '我的贴纸 ' + i })) };
    window.writes = [];
    window.stickerMotion = [];
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...args) {
      if (this.matches('.sticker-ghost, .board-sticker img, .sketch-layer-media image')) {
        window.stickerMotion.push(this.matches('.sticker-ghost') ? 'pull' : this instanceof SVGElement ? 'paper' : 'board');
      }
      return animate.apply(this, args);
    };
    window.doubearTown = new Proxy({
      get: async () => structuredClone(sample), dayMeta: async () => ({}), onMotion: null, passThrough: null,
      onState(fn) { window.refresh = () => fn(structuredClone(sample)); },
      patch(change) { writes.push('patch'); Object.assign(item, change); },
      async sticker({ action, sticker, body, toBoard, remove }) {
        if (action === 'read') {
          const canvas = document.createElement('canvas');
          canvas.getContext('2d').fillRect(0, 0, canvas.width, canvas.height);
          return { ok: true, url: canvas.toDataURL() };
        }
        writes.push(remove ? 'remove' : action);
        if (action === 'move') item.body = body;
        sample.stickers = sample.stickers.filter(s => s.id !== sticker.id);
        if (!remove && (action === 'place' || toBoard)) sample.stickers.push({ ...sticker, version: sticker.version + 1 });
        refresh();
        return { ok: true };
      },
    }, { get: (obj, key) => key in obj ? obj[key] : () => Promise.resolve(null) });
  });
  await page.goto(pathToFileURL(path.join(__dirname, 'town.html')).href);
  const kit = page.locator('#kitSticker'), dock = page.locator('.sketch-dock [data-tool=sticker]');
  const stage = page.locator('.sketch-stage'), picker = page.locator('#stickerPicker');
  const hint = page.locator('.kit-hint'), piece = page.locator('.board-sticker');
  const more = picker.locator('.sticker-more'), tear = picker.locator('.sticker-tear');
  const undo = page.locator('.sticker-undo:visible');
  const closePicker = async () => {
    assert.ok(await picker.isVisible());
    assert.equal(await picker.locator('.sticker-close, img[src$="hand-close.svg"]').count(), 0);
    assert.ok(await more.isVisible());
    assert.equal(await tear.isVisible(), false);
    await page.keyboard.press('Escape');
    assert.equal(await picker.isVisible(), false);
    assert.equal(await undo.count(), 0);
  };
  const checkScroll = async grid => {
    assert.ok(await grid.evaluate(el => getComputedStyle(el).scrollbarWidth === 'none' ||
      getComputedStyle(el, '::-webkit-scrollbar').display === 'none'), '不显示系统滚动条');
    assert.equal(await picker.locator('.paper-scroll-rail:visible, .paper-scroll-thumb:visible').count(), 0);
  };
  const checkLayout = async (locale, compact = false) => {
    await page.evaluate(() => document.fonts.ready);
    const { gaps, blocked } = await picker.evaluate(panel => {
      const box = selector => panel.querySelector(selector).getBoundingClientRect();
      const outer = panel.getBoundingClientRect(), css = getComputedStyle(panel);
      const head = box('.sticker-tabs'), grid = box('[data-grid]:not([hidden])'), line = box('hr');
      const weight = box('.sticker-setting'), colors = box('.sticker-colors');
      const rows = [head, grid, line, weight, colors];
      const gaps = {
        左: Math.min(...rows.map(r => r.left)) - outer.left - parseFloat(css.borderLeftWidth),
        右: outer.right - Math.max(...rows.map(r => r.right)) - parseFloat(css.borderRightWidth),
        上: head.top - outer.top - parseFloat(css.borderTopWidth),
        下: outer.bottom - colors.bottom - parseFloat(css.borderBottomWidth),
        页签到图库: grid.top - head.bottom, 图库到分隔线: line.top - grid.bottom,
        分隔线到描边: weight.top - line.bottom, 描边到颜色: colors.top - weight.bottom,
      };
      // 逐个测真实命中位置，避免 Playwright 点击时自动滚动掩盖越界或遮挡。
      const blocked = [];
      for (const button of panel.querySelectorAll('[data-page]:not([hidden]), .sticker-more, [data-weight], [data-rim]')) {
        const r = button.getBoundingClientRect();
        if (r.left < Math.max(outer.left, 0) || r.top < Math.max(outer.top, 0) ||
            r.right > Math.min(outer.right, innerWidth) || r.bottom > Math.min(outer.bottom, innerHeight) ||
            !button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))) {
          blocked.push(button.outerHTML.slice(0, 85));
        }
      }
      return { gaps, blocked };
    });
    assert.deepEqual(blocked, [], locale + ' 页签和底部操作应完整可点');
    if (compact) return;
    const minimum = { 左: 15, 右: 15, 上: 14, 下: 14, 页签到图库: 12, 图库到分隔线: 12, 分隔线到描边: 10, 描边到颜色: 6 };
    for (const [name, px] of Object.entries(minimum)) {
      assert.ok(gaps[name] >= px - .1, locale + ' ' + name + ' 应至少留 ' + px + 'px，实际 ' + gaps[name]);
    }
  };
  const screenshotPicker = async name => {
    await page.mouse.move(0, 0);
    await page.evaluate(() => document.activeElement?.blur());
    await picker.screenshot({ path: path.join(shots, name + '.png') });
  };
  const checkHint = async (source, expected, name) => {
    await source.click();
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.kit-hint')).opacity === '1');
    assert.equal(await hint.textContent(), expected);
    assert.equal(await picker.isVisible(), false);
    assert.equal(await piece.count(), 0);
    assert.equal(await stage.locator('.sketch-layer-media image').count(), 0);
    await page.screenshot({ path: path.join(shots, name + '.png') });
  };
  const drag = async (source, x, y) => {
    await source.hover();
    await page.mouse.down();
    await page.mouse.move(x, y, { steps: 6 });
    assert.equal(await page.locator('.sticker-ghost').count(), 1);
    await page.mouse.up();
    assert.equal(await page.locator('.sticker-ghost').count(), 0);
  };
  await stage.waitFor();
  await page.evaluate(() => document.fonts.ready);
  await checkHint(kit, '按住我，拖出来～', 'kit');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => changeLocale('en'));
  await stage.click();
  await checkHint(dock, 'Hold and drag me out', 'dock');
  assert.equal(await hint.evaluate(el => getComputedStyle(el).animationName), 'none');
  const box = await dock.boundingBox();
  await drag(dock, box.x + 3, box.y + 3);
  await hint.waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => writes), []);
  await drag(dock, 270, 300);
  const inner = stage.locator('.sketch-layer-media image');
  assert.equal(await inner.count(), 1);
  await page.waitForFunction(() => writes.includes('patch'));
  await inner.click();
  assert.ok(await picker.isVisible());
  await closePicker();
  await drag(kit, 790, 320);
  assert.equal(await piece.count(), 1);
  assert.match(await piece.locator('img').getAttribute('src'), /np-daily-\d{2}\.png$/);
  await piece.click();
  assert.ok(await picker.isVisible());
  assert.equal(await picker.locator('[data-weight][aria-pressed=true]').getAttribute('data-weight'), '6');
  assert.equal(await picker.locator('[data-rim][aria-pressed=true]').getAttribute('data-rim'), '#ffffff');
  assert.deepEqual(await page.evaluate(() => writes), ['patch', 'place']);
  await closePicker();
  // 已贴好的贴纸拉进板里、再拖回面板，始终保留原编号。
  const id = await piece.getAttribute('data-sticker-id');
  await drag(piece, 460, 340);
  const transferred = stage.locator('[data-shape-id="' + id + '"] image');
  await transferred.waitFor();
  assert.equal(await piece.count(), 0);
  await drag(transferred, 790, 320);
  await piece.waitFor();
  assert.equal(await piece.getAttribute('data-sticker-id'), id);
  assert.equal(await inner.count(), 1);
  assert.deepEqual(await page.evaluate(() => stickerMotion), [], '减少动画模式下不播放抽取与落贴');
  await kit.press('Enter');
  assert.equal(await piece.count(), 2);
  assert.deepEqual(await page.evaluate(() => writes), ['patch', 'place', 'move', 'move', 'place']);
  await closePicker();
  await stage.click();
  await dock.press('Space');
  assert.equal(await inner.count(), 2);
  assert.ok(await picker.isVisible());
  const tabs = picker.locator('[data-page]:visible');
  assert.deepEqual(await tabs.allTextContents(), ['Daily', 'YouBear', 'DouBear', 'AI Girls', 'Mine']);
  assert.equal(await picker.locator('[data-grid=daily]').isVisible(), true);
  for (const [name, count] of [['daily', 45], ['you', 24], ['dou', 25], ['ai', 25]]) {
    await picker.locator('[data-page=' + name + ']').click();
    const grid = picker.locator('[data-grid=' + name + ']');
    await checkScroll(grid);
    assert.equal(await grid.locator('[data-art]').count(), count);
    await grid.locator('img').evaluateAll(imgs => Promise.all(imgs.map(img => img.decode())));
    await screenshotPicker(name);
    if (name === 'daily') {
      await checkLayout('en');
      await screenshotPicker('daily-en');
      await page.evaluate(() => changeLocale('zh-CN'));
      await checkLayout('zh-CN');
      await screenshotPicker('daily-zh');
      await page.evaluate(() => changeLocale('en'));
    }
    const covered = await grid.locator('[data-art]').evaluateAll(buttons => buttons.filter(btn => {
      const b = btn.getBoundingClientRect();
      return document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)?.closest('button') !== btn;
    }).map(btn => btn.dataset.art));
    assert.deepEqual(covered, []);
  }
  await page.evaluate(() => changeLocale('zh-CN'));
  assert.deepEqual(await tabs.allTextContents(), ['日常', 'YouBear', 'DouBear', 'AI 娘', '我的']);
  const dragon = picker.locator('[data-art="np-ai-13"]');
  const slot = await dragon.boundingBox();
  await dragon.hover();
  assert.deepEqual(await dragon.boundingBox(), slot, '悬停时按钮原位不动');
  assert.ok((await dragon.locator('img').boundingBox()).width > slot.width, '悬停时图片抬起放大');
  await picker.screenshot({ path: path.join(shots, 'hover.png') });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await dragon.click();
  await page.waitForFunction(() => document.querySelector('.sketch-layer-media image[href$="np-ai-13.png"]'));
  await closePicker();
  await piece.last().click();
  await picker.locator('[data-art="np-daily-45"]').click();
  await piece.last().locator('img[src$="np-daily-45.png"]').waitFor();
  assert.deepEqual(await page.evaluate(() => stickerMotion), ['paper', 'board'], '两种纸上的换图只播放一次');
  await closePicker();

  // 用比工具栏预览还宽的字标测试偏心抓取，按下、移动、松手始终看同一处。
  const logo = piece.last(), ghost = page.locator('.sticker-ghost');
  const origin = await logo.boundingBox();
  assert.ok(origin.width >= 184);
  const grabX = Math.round(origin.x + origin.width / 4), grabY = Math.round(origin.y + origin.height / 3);
  const before = await page.evaluate(() => writes);
  const checkPosition = async (target, dx, dy) => {
    const r = await target.boundingBox();
    for (const [key, delta] of Object.entries({ x: dx, y: dy, width: 0, height: 0 })) {
      assert.ok(Math.abs(r[key] - origin[key] - delta) <= 1, key + ' 应为 ' + (origin[key] + delta) + '，实际 ' + r[key]);
    }
  };
  for (const cancel of [true, false]) {
    await page.mouse.move(grabX, grabY);
    await page.mouse.down();
    await page.mouse.move(grabX + 9, grabY + 6);
    assert.equal(await logo.evaluate(el => getComputedStyle(el).opacity), '0', '原位不能残留影子');
    assert.equal(await ghost.count(), 1);
    await checkPosition(ghost, 9, 6);
    await page.mouse.move(grabX + 50, grabY + 160, { steps: 6 });
    await checkPosition(ghost, 50, 160);
    if (cancel) await page.keyboard.press('Escape');
    await page.mouse.up();
    assert.equal(await ghost.count(), 0);
    assert.equal(await logo.evaluate(el => getComputedStyle(el).opacity), '1');
    await checkPosition(logo, cancel ? 0 : 50, cancel ? 0 : 160);
    assert.deepEqual(await page.evaluate(() => writes), cancel ? before : [...before, 'place']);
  }
  await logo.click();
  await picker.locator('[data-page=mine]').click();
  assert.ok(await picker.locator('.sticker-add').isVisible());
  const mine = picker.locator('[data-grid=mine]');
  assert.ok(await mine.evaluate(el => el.clientHeight > 284), '个人图库随内容增高');
  assert.ok(await picker.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight), '增高后仍可看到底部控件');
  assert.equal(await mine.locator('[data-art]').count(), 48);
  assert.ok(await mine.evaluate(el => el.scrollHeight > el.clientHeight), '个人贴纸可换行向下延伸');
  const last = mine.locator('[data-art]').last();
  await last.scrollIntoViewIfNeeded();
  assert.ok(await mine.evaluate(el => el.scrollTop > 0));
  await checkScroll(mine);
  await last.locator('img[src^="blob:"]').waitFor();
  await last.click();
  await logo.locator('img[src^="blob:"]').waitFor();
  assert.equal(await last.getAttribute('aria-pressed'), 'true');
  await closePicker();
  await page.evaluate(() => { stickerMotion.length = 0; });
  await drag(kit, 810, 560);
  assert.deepEqual(await page.evaluate(() => stickerMotion), ['pull', 'board'], '新贴纸抽出、贴合各一次');

  // 两种纸面共用撕贴入口。右键只展开菜单，确认撕掉后才留下能点回去的纸屑。
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const checkTear = async (all, target, art) => {
    const count = await all.count(), box = await target.boundingBox();
    const center = [box.x + box.width / 2, box.y + box.height / 2];
    const image = await art();
    assert.ok(image);
    assert.equal(await undo.count(), 0);
    await page.mouse.click(...center, { button: 'right' });
    await tear.waitFor();
    assert.ok(await more.isVisible());
    assert.equal(await all.count(), count, '右键不直接删除');
    assert.equal(await undo.count(), 0);
    await page.keyboard.press('Escape');
    assert.equal(await tear.isVisible(), false);
    if (await picker.isVisible()) await closePicker();
    await page.mouse.click(...center);
    await more.waitFor();
    assert.equal(await tear.isVisible(), false);
    const panel = await picker.boundingBox(), menu = await more.boundingBox();
    assert.ok(menu.x > panel.x + panel.width * .75 && menu.y < panel.y + 48, '更多按钮在右上角');
    await more.click();
    await tear.waitFor();
    assert.equal(await tear.locator('svg.ink').count(), 1);
    await picker.screenshot({ path: path.join(shots, 'more.png') });
    assert.equal(await all.count(), count);
    assert.equal(await undo.count(), 0);
    await tear.click();
    await undo.waitFor();
    assert.equal(await page.locator('.tear-half').count(), 2);
    assert.equal(await picker.isVisible(), false);
    assert.equal(await all.count(), count - 1);
    await undo.click();
    await undo.waitFor({ state: 'hidden' });
    assert.equal(await all.count(), count);
    assert.equal(await art(), image, '还原原图');
    const restored = await target.boundingBox();
    for (const key of ['x', 'y', 'width', 'height']) {
      assert.ok(Math.abs(restored[key] - box[key]) <= 1, '还原原位和尺寸 ' + key);
    }
  };
  await checkTear(piece, piece.last(), () => piece.last().locator('img').getAttribute('src'));
  const sketchDragon = stage.locator('.sketch-layer-media image[href$="np-ai-13.png"]');
  await checkTear(inner, sketchDragon, () => sketchDragon.getAttribute('href'));

  await page.setViewportSize({ width: 360, height: 420 });
  // 缩放会关闭已有弹窗，等布局完成再从文具条打开新的一张。
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await kit.press('Enter');
  await picker.waitFor();
  for (const locale of ['zh-CN', 'en']) {
    await page.evaluate(lang => changeLocale(lang), locale);
    for (const name of ['daily', 'you', 'dou', 'ai', 'mine']) {
      await picker.locator('[data-page=' + name + ']').click();
      assert.ok(await picker.locator('[data-grid=' + name + ']').isVisible());
      await checkLayout(locale, true);
    }
    const weight = picker.locator(locale === 'en' ? '[data-weight="6"]' : '[data-weight="3"]');
    const color = picker.locator('[data-rim]').nth(locale === 'en' ? 0 : -1);
    for (const control of [weight, color]) {
      await control.click();
      assert.equal(await control.getAttribute('aria-pressed'), 'true');
    }
  }
  await closePicker();
  assert.deepEqual(errors, []);
});
