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
      items: [item], detached: [], stickers: [], stickerLibrary: [] };
    window.writes = [];
    window.doubearTown = new Proxy({
      get: async () => structuredClone(sample), dayMeta: async () => ({}), onMotion: null, passThrough: null,
      onState(fn) { window.refresh = () => fn(structuredClone(sample)); },
      patch(change) { writes.push('patch'); Object.assign(item, change); },
      async sticker({ action, sticker, body, toBoard }) {
        writes.push(action);
        if (action === 'move') item.body = body;
        sample.stickers = sample.stickers.filter(s => s.id !== sticker.id);
        if (action === 'place' || toBoard) sample.stickers.push({ ...sticker, version: sticker.version + 1 });
        refresh();
        return { ok: true };
      },
    }, { get: (obj, key) => key in obj ? obj[key] : () => Promise.resolve(null) });
  });
  await page.goto(pathToFileURL(path.join(__dirname, 'town.html')).href);
  const kit = page.locator('#kitSticker'), dock = page.locator('.sketch-dock [data-tool=sticker]');
  const stage = page.locator('.sketch-stage'), picker = page.locator('#stickerPicker');
  const hint = page.locator('.kit-hint'), piece = page.locator('.board-sticker');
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
  await picker.locator('.sticker-close').click();
  await drag(kit, 790, 320);
  assert.equal(await piece.count(), 1);
  await piece.click();
  assert.ok(await picker.isVisible());
  assert.deepEqual(await page.evaluate(() => writes), ['patch', 'place']);
  await picker.locator('.sticker-close').click();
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
  await kit.press('Enter');
  assert.equal(await piece.count(), 2);
  assert.deepEqual(await page.evaluate(() => writes), ['patch', 'place', 'move', 'move', 'place']);
  await picker.locator('.sticker-close').click();
  await stage.click();
  await dock.press('Space');
  assert.equal(await inner.count(), 2);
  assert.ok(await picker.isVisible());
  assert.deepEqual(errors, []);
});
