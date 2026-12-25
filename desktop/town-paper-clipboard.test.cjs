// node desktop/town-paper-clipboard.test.cjs --browser
// 用手账页面的真实命中、键盘路由和重绘。剪贴事件与主进程桥留在页面内存，不接触系统剪贴板。
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

async function openBoard(t, browser) {
  const page = await browser.newPage({ viewport: { width: 1360, height: 992 }, deviceScaleFactor: 1.5, reducedMotion: 'reduce' });
  page.setDefaultTimeout(4500);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  await page.route(/^https?:/, route => route.abort());
  await page.addInitScript(() => {
    window.notePairLocale = { initial: 'zh-CN', onChange() {} };
    const day = '2026-12-25';
    const note = { kind: 'note', formal: true, formatVersion: 1, color: '#fff0ad', day, width: 306, height: 220 };
    const box = { kind: 'rect', x: 100, y: 95, w: 140, h: 80, fontSize: 18, seed: 10, id: 'shape-one', text: '行李' };
    const sample = {
      today: day, viewDate: day, accountName: 'Demo', templateScope: 'demo-local', editable: true, accountEditable: true,
      detached: [], stickers: [], items: [
        { ...note, id: 'memo-0001', x: 24, y: 75, body: '旅行清单' },
        { ...note, id: 'draw-0001', x: 30, y: 390, width: 560, height: 340, color: '#ffffff',
          body: JSON.stringify({ kind: 'sketch', v: 1, title: '准备', shapes: [box], edges: [], strokes: [] }) },
        { id: 'photo-001', kind: 'photo', day, formal: true, x: 388, y: 73, width: 240, height: 260,
          srcRev: 1, placement: { frame: 'sage-tape', tapeLayout: 'top', tapeCount: 1, rot: 0, size: 100, labelText: '合影' } },
        { ...note, id: 'bottom-01', x: 40, y: 2700, body: '远处' },
      ],
    };
    const item = id => sample.items.find(row => row.id === id);
    let clip, component, undo, seq = 0;
    window.calls = { copy: [], paste: [], undo: [], cancel: [], parts: [], events: [] };
    window.doubearTown = new Proxy({
      get: async () => structuredClone(sample), onMotion: null, passThrough: null, dayMeta: async () => ({}),
      onState(fn) { window.push = change => { Object.assign(sample, change); fn(structuredClone(sample)); }; },
      readImage: async () => new URL('assets/sketch-icon.png', location.href).href,
      patch({ id, ...changes }) { Object.assign(item(id), changes); },
      paperCopy(data) { calls.copy.push(data); clip = data; },
      paperCancel(token) { calls.cancel.push(token); if (clip?.token === token) clip = null; },
      async paperPaste(data) {
        calls.paste.push(data);
        if (window.blockPaste) await new Promise(resolve => { window.resumePaste = resolve; });
        if (!clip || data.token !== clip.token || window.failPaste) return { ok: false };
        const source = item(clip.id);
        const { cut } = clip;
        const id = cut ? source.id : 'copy-000' + (++seq);
        undo = { id, cut, x: source.x, y: source.y };
        if (!cut) sample.items.push({ ...structuredClone(source), id });
        Object.assign(item(id), { x: data.x, y: data.y });
        if (cut) clip = null;
        return { ok: true, id, cut };
      },
      async paperUndo(data) {
        calls.undo.push(data);
        if (!undo || data.id !== undo.id) return { ok: false };
        const { id, cut, x, y } = undo;
        if (cut) Object.assign(item(id), { x, y });
        else sample.items = sample.items.filter(row => row.id !== id);
        undo = null;
        return { ok: true, id, cut };
      },
      doodleCopy(data) { calls.parts.push(data.partId); component = data; },
      async doodlePaste({ token }) {
        if (token === component?.token) return { part: structuredClone(box), same: true };
      },
    }, { get: (o, k) => k in o ? o[k] : () => Promise.resolve(null) });

    // 浏览器对非编辑区的 Ctrl+X 可能没有 cut 事件。同步模拟页面主动触发的 copy。
    let memory = new DataTransfer();
    const dispatch = (type, source) => {
      calls.events.push(source + '/' + type);
      const clipboardData = new DataTransfer();
      if (type === 'paste') for (const key of memory.types) clipboardData.setData(key, memory.getData(key));
      const handled = !document.activeElement.dispatchEvent(new ClipboardEvent(type, { bubbles: true, cancelable: true, clipboardData }));
      if (type !== 'paste' && handled) memory = clipboardData;
      return handled;
    };
    document.execCommand = type => ['copy', 'cut', 'paste'].includes(type) && dispatch(type, 'command');
    window.cutEvent = () => dispatch('cut', 'menu');
    window.shortcut = key => {
      const init = { key, ctrlKey: true, code: 'Key' + key.toUpperCase(), bubbles: true, cancelable: true };
      if (document.activeElement.dispatchEvent(new KeyboardEvent('keydown', init))) {
        dispatch({ x: 'cut', c: 'copy', v: 'paste' }[key], 'default');
      }
      document.activeElement.dispatchEvent(new KeyboardEvent('keyup', init));
      return memory.getData('text/plain');
    };
  });
  await page.goto(pathToFileURL(path.join(__dirname, 'town.html')).href);
  const paper = id => page.locator('#board > [data-id="' + id + '"]');
  const editor = paper('memo-0001').locator('.editor[contenteditable=true]');
  await editor.waitFor();
  await paper('photo-001').locator('.photo-image').evaluate(img => img.decode());
  const key = k => page.evaluate(k => shortcut(k), k);
  const select = async id => {
    if (id === 'draw-0001') await paper(id).locator('.sketch-stage').click({ position: { x: 360, y: 160 } });
    else await paper(id).locator(id === 'photo-001' ? '.photo-card-face' : ':scope > .grip').click();
    assert.equal(await paper(id).evaluate(el => el.classList.contains('is-selected')), true);
  };
  const paste = async (x, y) => { await page.mouse.move(x, y); await key('v'); };
  return { page, paper, editor, key, select, paste };
}

async function centered(el, x, y) {
  await el.waitFor();
  const rect = await el.boundingBox();
  assert.ok(Math.abs(rect.x + rect.width / 2 - x) <= 1 && Math.abs(rect.y + rect.height / 2 - y) <= 1,
    '纸张中心与鼠标应重合 ' + JSON.stringify({ rect, x, y }));
  assert.ok(await el.evaluate((node, [x, y]) => node.contains(document.elementFromPoint(x, y)), [x, y]), '粘贴后应位于最上方');
}

if (process.argv.includes('--browser')) test('今日面板整张剪切、复制和排版撤销', async t => {
  const browser = await require('playwright').chromium.launch({
    channel: 'chrome', headless: true, args: ['--allow-file-access-from-files', '--disable-background-networking'],
  });
  t.after(() => browser.close());

  for (const [name, id] of [['便利贴', 'memo-0001'], ['相纸', 'photo-001'], ['涂鸦板', 'draw-0001']]) {
    await t.test(name + '剪切后原件留在原位，跨屏粘贴后可撤销移动', async t => {
      const { page, paper, key, select, paste } = await openBoard(t, browser);
      await select(id);
      const source = paper(id);
      const original = await source.boundingBox();
      await key('x');
      assert.deepEqual(await page.evaluate(() => calls.events), ['command/copy']);
      assert.equal(await source.evaluate(el => el.classList.contains('is-cut')), true);
      assert.equal(await source.evaluate(el => Number(getComputedStyle(el).opacity) < 1), true);
      assert.deepEqual(await source.boundingBox(), original);
      const { token, ...data } = await page.evaluate(() => calls.copy[0]);
      assert.ok(token);
      assert.equal(data.id, id);
      assert.equal(data.owner, 'Demo');
      assert.equal(data.workDate, '2026-12-25');
      assert.equal(data.cut, true);
      await page.evaluate(() => { document.querySelector('#viewport').scrollTop = 1300; window.blockPaste = true; });
      await paste(804, 470);
      await page.waitForFunction(() => window.resumePaste);
      assert.equal(await page.locator('.is-cut').count(), 1);
      await page.mouse.move(200, 630);
      await page.evaluate(() => resumePaste());
      await page.waitForFunction(() => !document.querySelector('.is-cut'));
      await centered(source, 804, 470);
      assert.equal(await page.locator('#board > .note').count(), 4);
      await page.keyboard.press('Control+z');
      await page.waitForFunction(() => calls.undo.length === 1);
      await page.locator('#viewport').evaluate(v => { v.scrollTop = 0; });
      assert.deepEqual(await source.boundingBox(), original);
    });
    await t.test(name + '连续复制粘贴，不覆盖原件，撤销只移除最后一份', async t => {
      const { page, paper, key, select, paste } = await openBoard(t, browser);
      await select(id);
      const original = await paper(id).boundingBox();
      await key('c');
      assert.deepEqual(await page.evaluate(() => calls.events), ['default/copy']);
      assert.equal(await page.evaluate(() => calls.copy[0]?.cut), false);
      assert.equal(await page.locator('.is-cut').count(), 0);
      await paste(920, 535);
      await centered(paper('copy-0001'), 920, 535);
      await paste(950, 565);
      await centered(paper('copy-0002'), 950, 565);
      assert.deepEqual(await paper(id).boundingBox(), original);
      await page.keyboard.press('Control+z');
      await paper('copy-0002').waitFor({ state: 'detached' });
      await centered(paper('copy-0001'), 920, 535);
      assert.deepEqual(await paper(id).boundingBox(), original);
    });
  }

  await t.test('剪切后重选不换原件，再复制才取消剪切；原处连贴错开，移开后重新居中', async t => {
    const { page, paper, key, select, paste } = await openBoard(t, browser);
    await select('memo-0001');
    await key('x');
    await select('photo-001');
    const original = await paper('photo-001').boundingBox();
    await paste(945, 580);
    await centered(paper('memo-0001'), 945, 580);
    assert.deepEqual(await paper('photo-001').boundingBox(), original);
    await select('photo-001');
    await key('x');
    await select('draw-0001');
    await key('c');
    assert.equal(await page.locator('.is-cut').count(), 0);
    assert.deepEqual(await page.evaluate(() => calls.cancel), [await page.evaluate(() => calls.copy[1].token)]);
    await paste(915, 600);
    await centered(paper('copy-0001'), 915, 600);
    await key('v');
    await centered(paper('copy-0002'), 933, 618);
    await paste(830, 480);
    await centered(paper('copy-0003'), 830, 480);
    await paste(1310, 960);
    const edge = await paper('copy-0004').boundingBox();
    await key('v');
    const inward = await paper('copy-0005').boundingBox();
    assert.deepEqual(inward, { ...edge, x: edge.x - 18, y: edge.y - 18 });
    assert.deepEqual(await paper('photo-001').boundingBox(), original);
  });

  await t.test('粘贴失败不移原件，Esc 可取消，翻日再返回不重用旧剪切', async t => {
    const { page, paper, key, select, paste } = await openBoard(t, browser);
    const id = 'memo-0001';
    await select(id);
    const original = await paper(id).boundingBox();
    await key('x');
    await page.evaluate(() => { window.failPaste = true; });
    await paste(905, 565);
    await page.waitForFunction(() => calls.paste.length === 1);
    assert.deepEqual(await paper(id).boundingBox(), original);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.is-cut').count(), 0);
    await page.evaluate(() => { window.failPaste = false; });
    await paste(905, 565);
    assert.deepEqual(await paper(id).boundingBox(), original);
    await select(id);
    await key('x');
    await page.evaluate(() => push({ viewDate: '2026-12-24', editable: false }));
    await paste(900, 600);
    await page.evaluate(() => push({ viewDate: '2026-12-25', editable: true }));
    await paste(900, 600);
    assert.equal(await page.locator('.is-cut').count(), 0);
    assert.deepEqual(await paper(id).boundingBox(), original);
    assert.equal(await page.evaluate(() => calls.paste.length), 1);
    assert.deepEqual(await page.evaluate(() => calls.cancel), await page.evaluate(() => calls.copy.map(c => c.token)));
  });

  await t.test('编辑正文只复制选区，随后点上沿可以复制整张，备注输入框也不误剪', async t => {
    const { page, editor, paper, key, select } = await openBoard(t, browser);
    await editor.click();
    await page.keyboard.press('Control+Home');
    await page.keyboard.press('Shift+ArrowRight');
    assert.equal(await key('c'), '旅');
    await key('x');
    assert.equal(await page.evaluate(() => calls.copy.length), 0);
    assert.deepEqual(await page.evaluate(() => calls.events), ['default/copy', 'default/cut']);
    await select('memo-0001');
    await key('c');
    assert.deepEqual(await page.evaluate(() => calls.copy.map(c => c.id)), ['memo-0001']);
    assert.equal(await page.evaluate(() => cutEvent()), true);
    assert.deepEqual(await page.evaluate(() => calls.copy.map(c => c.cut)), [false, true]);
    await page.keyboard.press('Escape');
    await paper('photo-001').locator('textarea').click();
    await key('x');
    assert.equal(await page.evaluate(() => calls.copy.length), 2);
  });

  await t.test('板内组件优先复制、粘贴和撤销，选中组件时 Ctrl+X 不剪走整板', async t => {
    const { page, paper, key } = await openBoard(t, browser);
    const stage = paper('draw-0001').locator('.sketch-stage');
    await stage.click({ position: { x: 170, y: 135 } });
    await stage.locator('.ui-hit-port').first().waitFor();
    await key('c');
    assert.deepEqual(await page.evaluate(() => calls.parts), ['shape-one']);
    await key('v');
    await page.waitForFunction(() => document.querySelectorAll('[data-shape-id]').length === 2);
    await page.keyboard.press('Control+z');
    assert.equal(await stage.locator('[data-shape-id]').count(), 1);
    await stage.click({ position: { x: 170, y: 135 } });
    await key('x');
    assert.deepEqual(await page.evaluate(() => [calls.copy.length, calls.paste.length, calls.undo.length]), [0, 0, 0]);
    assert.equal(await page.locator('.is-cut').count(), 0);
    await paper('draw-0001').locator(':scope > .grip').click();
    await key('c');
    assert.deepEqual(await page.evaluate(() => calls.copy.map(c => c.id)), ['draw-0001']);
    assert.deepEqual(await page.evaluate(() => calls.parts), ['shape-one']);
  });
});
