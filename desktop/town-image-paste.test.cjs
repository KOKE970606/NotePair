// node desktop/town-image-paste.test.cjs --browser
// 用真实面板和内存桥。合成事件派发给当前焦点，不让浏览器读写系统剪贴板。
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

async function openTown(t, browser) {
  const page = await browser.newPage({ viewport: { width: 1240, height: 920 }, deviceScaleFactor: 1.5, reducedMotion: 'reduce' });
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  await page.route(/^https?:/, route => route.abort());
  await page.addInitScript(() => {
    window.notePairLocale = { initial: 'zh-CN', onChange() {} };
    const today = '2026-12-24';
    const note = { kind: 'note', formal: true, day: today, formatVersion: 1 };
    const sketch = { ...note, x: 30, width: 540, height: 390, color: '#ffffff',
      body: JSON.stringify({ kind: 'sketch', v: 1, canvasHeight: 2200, shapes: [], edges: [], strokes: [] }) };
    const sample = { today, viewDate: today, accountName: 'Demo', editable: true, accountEditable: true,
      stickers: [], detached: [], items: [
        { ...sketch, id: 'first', y: 260 },
        { ...sketch, id: 'second', y: 1280 },
        { ...note, id: 'text', x: 690, y: 300, width: 320, height: 240, color: '#fff0ad', body: '原文' },
      ] };
    const item = id => sample.items.find(row => row.id === id);
    const urls = new Map();
    let copied;
    window.uploads = [];
    window.pastes = [];
    window.shapes = id => JSON.parse(item(id).body).shapes;
    window.doubearTown = new Proxy({
      get: async () => structuredClone(sample), dayMeta: async () => ({}), onMotion: null, passThrough: null,
      patch(change) {
        Object.assign(item(change.id), change);
        if (change.id === 'text' && change.body) item('text').formatVersion = 2;
      },
      async uploadImage({ noteId, assetId = crypto.randomUUID(), mime, data, placement }) {
        uploads.push({ noteId, assetId, placement });
        urls.set(assetId, 'data:' + mime + ';base64,' + data);
        if (!noteId) sample.items.push({ id: assetId, kind: 'photo', formal: true, day: today, srcRev: 1,
          ...placement, placement: { rot: 0, size: 100, ...placement } });
        return { ok: true, assetId };
      },
      readImage: async id => urls.get(id),
      doodleCopy({ token, id, partId }) { copied = { token, id, part: shapes(id).find(s => s.id === partId) }; },
      async doodlePaste({ token, id, owner, workDate }) {
        pastes.push({ id, owner, workDate });
        if (token !== copied?.token) return null;
        return { part: structuredClone(copied.part), same: copied.id === id, url: urls.get(copied.part.assetId) };
      },
    }, { get: (o, k) => k in o ? o[k] : () => Promise.resolve(null) });
    const canvas = document.createElement('canvas');
    canvas.width = 96;
    canvas.height = 60;
    canvas.getContext('2d').fillRect(0, 0, 96, 60);
    const bytes = Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), ch => ch.charCodeAt(0));
    window.sendClip = (type, clipboardData) => {
      // 也走页面的快捷键监听。未受信任的按键没有系统默认操作，粘贴数据只来自此处。
      const key = type === 'paste' ? 'v' : 'c';
      const options = { bubbles: true, cancelable: true, ctrlKey: true, key, code: 'Key' + key.toUpperCase() };
      if (!document.activeElement.dispatchEvent(new KeyboardEvent('keydown', options))) throw new Error('快捷键被截走 ' + key);
      const handled = !document.activeElement.dispatchEvent(new ClipboardEvent(type, { clipboardData, bubbles: true, cancelable: true }));
      document.activeElement.dispatchEvent(new KeyboardEvent('keyup', options));
      return handled;
    };
    window.pasteImage = text => {
      const data = new DataTransfer();
      if (text) data.setData('text/plain', text);
      data.items.add(new File([bytes], 'test.png', { type: 'image/png' }));
      return sendClip('paste', data);
    };
  });
  await page.goto(pathToFileURL(path.join(__dirname, 'town.html')).href);
  const stage = page.locator('[data-id="first"] .sketch-stage');
  const editor = page.locator('.editor[contenteditable=true]');
  await stage.waitFor();
  await editor.waitFor();
  const view = await page.locator('#viewport').boundingBox();
  await page.locator('#viewport').evaluate(el => { el.scrollTop = 210; });
  const paper = await stage.boundingBox();
  const photos = page.locator('#board > .photo');
  return { page, editor, stage, paper, view, photos };
}

async function paste(page, x, y, internal = false) {
  await page.mouse.move(x, y);
  const handled = await page.evaluate(internal => internal ? sendClip('paste', window.copiedData) : pasteImage(), internal);
  assert.equal(handled, true, '未接住图片粘贴');
}

// 在获取文件内容前停住，确保移动鼠标或滚动发生在异步读图期间。
async function pasteWhileReading(page, x, y, move) {
  await page.evaluate(() => {
    const read = FileReader.prototype.readAsDataURL;
    FileReader.prototype.readAsDataURL = function (file) {
      FileReader.prototype.readAsDataURL = read;
      window.resumeRead = () => read.call(this, file);
    };
  });
  await paste(page, x, y);
  await page.waitForFunction(() => window.resumeRead);
  await move();
  await page.evaluate(() => resumeRead());
}

async function centered(locator, x, y) {
  await locator.waitFor();
  const box = await locator.boundingBox();
  const dx = box.x + box.width / 2 - x;
  const dy = box.y + box.height / 2 - y;
  assert.ok(Math.abs(dx) <= 1 && Math.abs(dy) <= 1, '中心偏差 ' + JSON.stringify({ dx, dy }));
}

if (process.argv.includes('--browser')) test('图片跟随粘贴瞬间的鼠标位置', async t => {
  const browser = await require('playwright').chromium.launch({
    channel: 'chrome', headless: true, args: ['--allow-file-access-from-files'],
  });
  t.after(() => browser.close());

  await t.test('激活涂鸦板后在板外粘贴，滚过的面板按鼠标居中，新相纸盖在板上', async t => {
    const { page, stage, paper, photos } = await openTown(t, browser);
    await stage.click();
    await page.locator('.is-sketch.is-selected').waitFor();
    const x = paper.x + paper.width + 32, y = paper.y + 234;
    assert.equal(await page.evaluate(([x, y]) => document.elementFromPoint(x, y).id, [x, y]), 'board');
    await pasteWhileReading(page, x, y, () => page.mouse.move(x - 100, y));
    await centered(photos, x, y);
    assert.deepEqual(await page.evaluate(() => uploads.map(u => u.noteId)), [null]);
    assert.equal(await photos.evaluate((el, [x, y]) => el.contains(document.elementFromPoint(x, y)),
      [x - 100, y]), true, '重叠区域应命中新相纸');
  });

  await t.test('正文照常粘贴文字，贴上和相纸上粘贴图片各新增一张独立相纸', async t => {
    const { page, editor, paper, photos } = await openTown(t, browser);
    await editor.click();
    await page.keyboard.press('End');
    await page.mouse.move(paper.x + 150, paper.y + 150);
    await page.evaluate(() => {
      const data = new DataTransfer();
      data.setData('text/plain', '新字');
      sendClip('paste', data);
    });
    assert.equal(await editor.textContent(), '原文新字');
    const box = await editor.boundingBox();
    const x = box.x + 105, y = box.y + 96;
    await page.mouse.move(x, y);
    assert.equal(await page.evaluate(() => pasteImage('图片附带的文字')), true);
    await centered(photos.first(), x, y);
    await photos.first().locator('.photo-image').evaluate(img => img.decode());
    await page.mouse.click(x, y);
    assert.equal(await photos.first().evaluate(el => el.classList.contains('is-selected')), true);
    await paste(page, x + 28, y - 13);
    await centered(photos.nth(1), x + 28, y - 13);
    assert.deepEqual(await page.evaluate(() => uploads.map(u => u.noteId)), [null, null]);
    assert.equal(await editor.textContent(), '原文新字');
    assert.equal(await editor.locator('img').count(), 0);
    assert.equal(await photos.nth(1).evaluate((el, [x, y]) => el.contains(document.elementFromPoint(x, y)),
      [x + 28, y - 13]), true, '新相纸应露在原相纸上面');
    // 相纸备注里的文本走浏览器原生粘贴。合成事件没有默认写入，只核对未被截走。
    await photos.nth(1).locator('textarea').click();
    await page.mouse.move(paper.x + 200, paper.y + 180);
    assert.equal(await page.evaluate(() => {
      const data = new DataTransfer();
      data.setData('text/plain', '备注');
      return sendClip('paste', data);
    }), false);
  });

  await t.test('正文仍有焦点，未选中的板按缩放平移后的原稿坐标接图', async t => {
    const { page, editor, stage, paper, photos } = await openTown(t, browser);
    const x = paper.x + 182, y = paper.y + 187;
    await page.mouse.move(x, y);
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -120);
    await page.waitForFunction(() => document.querySelector('.sketch-zoom').textContent === '110%');
    await page.mouse.down();
    await page.mouse.move(x - 24, y - 107, { steps: 3 });
    await page.mouse.up();
    await page.keyboard.up('Control');
    await editor.click();
    assert.ok(await stage.evaluate(el => el.scrollLeft > 20 && el.scrollTop > 100));
    assert.equal(await page.locator('.is-sketch.is-selected').count(), 0);
    assert.equal(await editor.evaluate(el => document.activeElement === el), true);
    const origin = await stage.evaluate((el, [x, y]) => {
      const p = new DOMPoint(x, y).matrixTransform(el.querySelector('svg').getScreenCTM().inverse());
      return { x: p.x, y: p.y };
    }, [x, y]);
    await pasteWhileReading(page, x, y, async () => {
      await page.mouse.move(850, y);
      await stage.evaluate(el => { el.scrollTop += 60; });
    });
    await centered(stage.locator('.sketch-layer-media image'), x, y - 60);
    const [s] = await page.evaluate(() => shapes('first'));
    assert.ok(Math.abs(s.x + s.w / 2 - origin.x) <= 1 && Math.abs(s.y + s.h / 2 - origin.y) <= 1);
    assert.deepEqual(await page.evaluate(() => uploads.map(u => u.noteId)), ['first']);
    assert.equal(await photos.count(), 0);
    assert.equal(await editor.textContent(), '原文');
  });

  await t.test('板内粘贴收起右键菜单，可撤销重做，鼠标不动滚到板外后改贴相纸', async t => {
    const { page, stage, paper, photos } = await openTown(t, browser);
    const x = paper.x + 221, y = paper.y + 161;
    await page.mouse.click(x, y, { button: 'right' });
    const menu = page.locator('[data-id="first"] .sketch-rclick-slip');
    await menu.waitFor();
    await paste(page, x, y);
    const image = stage.locator('.sketch-layer-media image');
    await centered(image, x, y);
    assert.equal(await menu.isVisible(), false);
    await page.keyboard.press('Control+z');
    assert.equal(await image.count(), 0);
    await page.keyboard.press('Control+y');
    await centered(image, x, y);
    await page.locator('#viewport').evaluate(el => { el.scrollTop += 330; });
    assert.equal(await page.evaluate(([x, y]) => document.elementFromPoint(x, y).id, [x, y]), 'board');
    assert.equal(await page.evaluate(() => pasteImage()), true);
    await centered(photos, x, y);
    assert.deepEqual(await page.evaluate(() => uploads.map(u => u.noteId)), ['first', null]);
  });

  await t.test('靠近可视边界时收回图片，面板与板内都看得全', async t => {
    const { page, view, stage, paper, photos } = await openTown(t, browser);
    const board = await page.locator('#board').boundingBox();
    await paste(page, board.x + board.width - 8, view.y + view.height - 10);
    await photos.waitFor();
    const box = await photos.boundingBox();
    const gapX = board.x + board.width - (box.x + box.width);
    const gapY = view.y + view.height - (box.y + box.height);
    assert.ok(gapX >= -1 && gapX <= 32 && gapY >= -1 && gapY <= 32, '相纸靠近右下角且不越界');
    assert.equal(await page.locator('#viewport').evaluate(el => el.scrollTop), 210);
    await stage.evaluate(el => { el.scrollTop = 330; });
    await paste(page, paper.x + 9, paper.y + 12);
    const image = stage.locator('.sketch-layer-media image');
    await image.waitFor();
    const inner = await image.boundingBox();
    assert.ok(inner.x >= paper.x && inner.x <= paper.x + 32 && inner.y >= paper.y && inner.y <= paper.y + 64,
      '板内图片靠近左上角且不越界');
    assert.equal(await stage.evaluate(el => el.scrollTop), 330);
  });

  await t.test('板底只露一条时，保留图片比例和尺寸，仍落在板内', async t => {
    const { page, stage, view } = await openTown(t, browser);
    await stage.evaluate(el => {
      const viewport = document.getElementById('viewport');
      viewport.scrollTop += el.getBoundingClientRect().bottom - viewport.getBoundingClientRect().top - 79;
    });
    const box = await stage.boundingBox();
    await paste(page, box.x + 200, view.y + 12);
    const image = stage.locator('.sketch-layer-media image');
    await image.waitFor({ state: 'attached' });
    const inner = await image.boundingBox();
    assert.equal(inner.width, 96);
    assert.equal(inner.height, 60);
    assert.ok(inner.y >= box.y && inner.y + inner.height <= box.y + box.height);
  });

  await t.test('板内复制只传图片令牌，指向面板或另一张未选中的板都能粘贴', async t => {
    const { page, stage, paper, photos, view } = await openTown(t, browser);
    await stage.click();
    await paste(page, paper.x + 222, paper.y + 146);
    await stage.locator('.sketch-layer-media image').waitFor();
    const tokenOnly = await page.evaluate(() => {
      const data = new DataTransfer();
      const handled = sendClip('copy', data);
      const token = data.getData('application/x-doubear-doodle-image');
      window.copiedData = new DataTransfer();
      for (const type of data.types) copiedData.setData(type, data.getData(type));
      return handled && !!token && token === data.getData('application/x-doubear-doodle') &&
        !data.files.length && data.types.every(kind => data.getData(kind) === token);
    });
    assert.equal(tokenOnly, true);
    const x = 856, y = view.y + 557;
    await paste(page, x, y, true);
    await centered(photos, x, y);
    await photos.locator('.photo-image').evaluate(img => img.decode());
    // 切到面板后，旧板的选区不能再接走删除或撤销。
    await page.keyboard.press('Delete');
    assert.equal(await stage.locator('.sketch-layer-media image').count(), 1);
    await page.keyboard.press('Control+z');
    assert.equal(await stage.locator('.sketch-layer-media image').count(), 1);
    assert.equal(await page.locator('.is-sketch.doodle-active, .is-sketch.is-selected').count(), 0);
    await page.mouse.click(620, view.y + 570);
    await page.locator('#viewport').evaluate(el => { el.scrollTop = el.scrollHeight; });
    const second = page.locator('[data-id="second"] .sketch-stage');
    const box = await second.boundingBox();
    assert.equal(await page.locator('.is-sketch.is-selected').count(), 0);
    await paste(page, box.x + 163, box.y + 149, true);
    await centered(second.locator('.sketch-layer-media image'), box.x + 163, box.y + 149);
    assert.deepEqual(await page.evaluate(() => pastes), [null, 'second'].map(id => ({ id, owner: 'Demo', workDate: '2026-12-24' })));
    assert.deepEqual(await page.evaluate(() => uploads.map(u => u.noteId)), ['first', null, 'second']);
  });
});
