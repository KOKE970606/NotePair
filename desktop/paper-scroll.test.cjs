// 滚动提示与涂鸦板缩放显隐：契约、隔离页面行为和可选无头截图。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const read = file => fs.readFileSync(path.join(__dirname, file), 'utf8');
const asset = file => fs.readFileSync(path.join(__dirname, '..', 'assets', 'looseleaf', file), 'utf8');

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

test('滚动提示沿用照片墙细墨滑块，页面接入且不改照片墙顶部横滑', () => {
  const css = asset('paper-scroll.css');
  const js = asset('paper-scroll.js');
  const wall = read('photo-wall.css');
  const pkg = JSON.parse(read('package.json'));
  const townHtml = read('town.html');
  const wallHtml = read('photo-wall.html');
  assert.match(css, /clip-path:\s*polygon\(22% 0, 10% 21%/);
  assert.match(css, /width:\s*3px/);
  assert.match(css, /width:\s*14px/);
  assert.match(css, /z-index:\s*var\(--paper-scroll-z,\s*3\)/);
  assert.match(css, /transition:\s*opacity \.17s ease/);
  assert.match(css, /\.paper-scroll-ready\s*\{\s*scrollbar-width:\s*none\s*!important;\s*\}/);
  assert.match(css, /\.paper-scroll-ready::-webkit-scrollbar\s*\{[^}]*display:\s*none\s*!important/);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
  const railBlock = css.match(/\.paper-scroll-rail\s*\{[^}]*\}/)?.[0] || '';
  assert.match(railBlock, /pointer-events:\s*none/);
  assert.doesNotMatch(css, /\.paper-scroll\.is-(?:live|dragging)[^{]*\.paper-scroll-rail/);
  assert.match(css, /\.paper-scroll\.is-live:not\(\.is-locked\) \.paper-scroll-thumb/);
  assert.match(js, /HIDE_MS = 740/);
  assert.match(js, /scrollTop/);
  assert.match(js, /requestAnimationFrame/);
  assert.match(js, /cancelAnimationFrame/);
  assert.match(js, /offsetParent === parent/);
  assert.match(js, /applyTheme/);
  assert.match(js, /options\.observe === 'children'/);
  assert.match(js, /thumb\.addEventListener\('wheel', onThumbWheel, \{ passive: false \}\)/);
  assert.match(js, /event\.ctrlKey \|\| event\.metaKey/);
  assert.match(js, /event\.deltaMode === 1/);
  assert.match(js, /overscrollBehaviorY/);
  assert.doesNotMatch(js, /subtree:\s*true/);
  assert.doesNotMatch(js, /setInterval/);
  assert.doesNotMatch(js, /underControl/);
  assert.match(townHtml, /paper-scroll\.css/);
  const psIdx = townHtml.indexOf('paper-scroll.js');
  assert.ok(psIdx > 0);
  for (const dep of ['town.js', 'town-review.js', 'letter-stack.js', 'town-stickers.js', 'town-sketch.js']) {
    const depIdx = townHtml.indexOf(dep);
    assert.ok(depIdx > psIdx, `${dep} 必须在 paper-scroll.js 之后加载`);
  }
  assert.match(read('town.js'), /PaperScroll\.mount\(viewport/);
  assert.match(read('town-review.js'), /PaperScroll\.mount\(reviewBody/);
  assert.doesNotMatch(read('town-boot.js'), /PaperScroll/);
  assert.ok(wallHtml.indexOf('paper-scroll.js') > 0 && wallHtml.indexOf('paper-scroll.js') < wallHtml.indexOf('photo-wall.js'));
  assert.match(wall, /#tagThumb::before/);
  assert.match(wall, /#tagStrip/);
  assert.ok(pkg.build.extraResources.some(r => r.from === '../assets/looseleaf' && r.to === 'assets/looseleaf'));
  assert.match(read('handbook/words.js'), /先点一下板面/);
  assert.match(read('handbook/words.js'), /Click the board first/);
});

test('涂鸦板未激活时缩放条不占位，激活后才可进入', () => {
  const css = read('town-sketch.css');
  const js = read('town-sketch.js');
  assert.match(css, /\.note\.is-sketch:not\(\.doodle-active\) \.sketch-zoom-bar \{ display: none; \}/);
  assert.match(css, /\.sketch-stage\s*\{[^}]*--paper-scroll-paper:\s*#ffffff/s);
  assert.match(js, /zoomBar\.inert = !on/);
  assert.match(js, /button\.tabIndex = on \? 0 : -1/);
  assert.match(js, /enabled: \(\) => node\.classList\.contains\('doodle-active'\)/);
  assert.match(js, /mode-shape/);
  assert.match(js, /pan-ready/);
  assert.match(js, /focusout/);
});

if (process.argv.includes('--browser')) test('无头页面核对滚动提示、拖滑块、激活缩放并留下截图', async t => {
  const playwright = loadPlaywright();
  if (!playwright) return t.skip('本机没有 Playwright');
  const shots = fs.mkdtempSync(path.join(os.tmpdir(), 'doubear-card16a-'));
  t.diagnostic('截图目录 ' + shots);
  const browser = await playwright.chromium.launch({
    channel: 'chrome', headless: true,
    ignoreDefaultArgs: ['--hide-scrollbars'],
    args: ['--allow-file-access-from-files'],
  });
  t.after(() => browser.close());

  async function measureTrack(page, selector) {
    return page.evaluate(sel => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const cs = getComputedStyle(el);
      const borderX = (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.borderRightWidth) || 0);
      const offsetMinusClient = el.offsetWidth - el.clientWidth;
      return {
        ready: el.classList.contains('paper-scroll-ready'),
        scrollbarWidth: cs.scrollbarWidth,
        borderX,
        offsetMinusClient,
        trackWidth: offsetMinusClient - borderX,
      };
    }, selector);
  }

  async function wheelOnThumb(page, scrollerSel, deltaY) {
    const sBox = await page.locator(scrollerSel).boundingBox();
    assert.ok(sBox, '找不到滚动容器 ' + scrollerSel);
    await page.mouse.move(sBox.x + sBox.width - 4, sBox.y + Math.min(40, sBox.height / 2));
    await page.waitForFunction(sel => {
      const el = document.querySelector(sel);
      return !!el?.nextElementSibling?.classList.contains('is-live');
    }, scrollerSel);
    const thumbSel = scrollerSel + ' + .paper-scroll .paper-scroll-thumb';
    const tBox = await page.locator(thumbSel).boundingBox();
    assert.ok(tBox, '找不到滑块 ' + thumbSel);
    const tx = tBox.x + tBox.width / 2;
    const ty = tBox.y + Math.min(20, tBox.height / 2);
    await page.mouse.move(tx, ty);
    const hitClass = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.className || '', [tx, ty]);
    assert.equal(hitClass, 'paper-scroll-thumb', '指针未命中滑块 ' + scrollerSel);
    const before = await page.evaluate(sel => document.querySelector(sel).scrollTop, scrollerSel);
    const seenPromise = page.evaluate(sel => new Promise(resolve => {
      const thumb = document.querySelector(sel + ' + .paper-scroll .paper-scroll-thumb');
      const once = e => { thumb.removeEventListener('wheel', once); resolve(e.deltaY); };
      thumb.addEventListener('wheel', once, { passive: true });
    }), scrollerSel);
    await page.mouse.wheel(0, deltaY);
    const eventDeltaY = await seenPromise;
    await waitFrames(page, 3);
    const after = await page.evaluate(sel => document.querySelector(sel).scrollTop, scrollerSel);
    return { hitClass, before, after, delta: after - before, eventDeltaY, tx, ty };
  }

  const townInit = ({ items, letters, review, locale, stickers, stickerLibrary }) => {
    window.notePairLocale = { initial: locale || 'zh-CN', onChange(fn) { window.changeLanguage = fn; } };
    const today = '2026-12-22';
    const sample = {
      accountName: 'Demo', today, viewDate: today, timezone: 'Asia/Shanghai',
      accountEditable: true, editable: true, items, stickers: stickers || [], detached: [],
      stickerLibrary: stickerLibrary || [],
    };
    window.__sample = sample;
    window.doubearTown = new Proxy({
      get: async () => sample,
      dayMeta: async () => ({}),
      onMotion: null,
      passThrough: null,
      onState(fn) { window.refresh = () => fn(sample); },
      readImage: async () => new URL('assets/sketch-icon.png', location.href).href,
      letters: async () => ({ letters, read: [] }),
      review: async () => window.__review ?? review,
      feel: async () => ({}),
    }, { get: (o, k) => k in o ? o[k] : () => Promise.resolve(null) });
  };

  async function openTown(page, payload) {
    await page.addInitScript(townInit, payload);
    await page.goto(pathToFileURL(path.join(__dirname, 'town.html')).href);
    await page.waitForSelector('#viewport');
    await page.waitForSelector('.note');
    await page.evaluate(() => document.fonts.ready);
  }

  async function waitFrames(page, n = 3) {
    await page.evaluate(count => new Promise(resolve => {
      let left = count;
      const step = () => (--left <= 0 ? resolve() : requestAnimationFrame(step));
      requestAnimationFrame(step);
    }), n);
  }

  async function checkBoardFades(page, before, after) {
    const fades = await page.locator('#viewport').evaluate(async view => {
      const area = view.getBoundingClientRect();
      const edges = [...view.nextElementSibling.querySelectorAll('.paper-scroll-fade')];
      await Promise.all(edges.flatMap(el => el.getAnimations().map(a => a.finished)));
      return edges.map(el => {
        const css = getComputedStyle(el), rect = el.getBoundingClientRect();
        const top = el.classList.contains('paper-scroll-fade-top');
        return {
          top, opacity: Number(css.opacity), gradient: css.maskImage, pointer: css.pointerEvents,
          sameGrain: css.backgroundImage === getComputedStyle(document.body).backgroundImage,
          left: rect.left - area.left, right: area.right - rect.right, depth: rect.height,
          inset: top ? rect.top - area.top : area.bottom - rect.bottom,
        };
      });
    });
    assert.deepEqual(fades.map(f => [f.top, f.opacity]), [[true, Number(before)], [false, Number(after)]]);
    for (const f of fades) {
      // 设备缩放会让 DOMRect 出现约 0.00001px 的浮点误差。
      assert.ok(Math.abs(f.left) < .01 && Math.abs(f.right) < .01, '渐隐应横跨面板 ' + JSON.stringify(f));
      assert.ok(f.inset <= 0 && f.inset >= -1.01 && f.depth === 20, '渐隐须盖住裁切线 ' + JSON.stringify(f));
      assert.ok(f.sameGrain, '渐隐层和顶栏应共用纸纹');
      assert.match(f.gradient, /linear-gradient/);
      assert.equal(f.pointer, 'none');
    }
  }

  // 150% 时裁切线会落在半个物理像素上。实测截图中纸贴与左侧留白同一行，防止布局对齐后仍透出细线。
  async function checkSeam(page, name) {
    const png = await page.screenshot({ path: path.join(shots, name + '.png') });
    const edges = await page.evaluate(async data => {
      const bytes = Uint8Array.from(atob(data), ch => ch.charCodeAt(0));
      const img = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const ctx = new OffscreenCanvas(img.width, img.height).getContext('2d');
      ctx.drawImage(img, 0, 0);
      img.close();
      const dpr = devicePixelRatio;
      const rect = document.getElementById('viewport').getBoundingClientRect();
      return [Math.floor(rect.top * dpr + .01), Math.ceil(rect.bottom * dpr - .01) - 1].map(y => {
        const row = ctx.getImageData(0, y, Math.round(350 * dpr), 1).data;
        const avg = x => {
          const rgb = [0, 0, 0], start = Math.round(x * dpr) * 4;
          for (let i = 0; i < 32; i++) for (let c = 0; c < 3; c++) rgb[c] += row[start + 4 * i + c] / 32;
          return rgb;
        };
        const blank = avg(20);
        const diff = Math.max(...[110, 160, 230, 290].flatMap(x => avg(x).map((v, c) => Math.abs(v - blank[c]))));
        return { y, diff };
      });
    }, png.toString('base64'));
    t.diagnostic(name + ' ' + JSON.stringify(edges));
    for (const { y, diff } of edges) assert.ok(diff < 4, name + ' 第 ' + y + ' 行露出接缝，色差 ' + diff);
  }

  const sketches = [1, 2].map(n => ({
    kind: 'note', id: 'sketch-00' + n, formal: true, color: '#ffffff', day: '2026-12-22', formatVersion: 1,
    width: 420, height: 280, x: 40 + n * 20, y: 40 + n * 320,
    body: JSON.stringify({
      kind: 'sketch', v: 1, title: '长板' + n, canvasHeight: n === 1 ? 20_000 : 2400, edges: [], strokes: [],
      shapes: [
        { id: 'top' + n, kind: 'rect', text: '首行' + n, x: 40, y: 76, h: 64, w: 125, fontSize: 16, seed: 5 },
        { id: 'mid' + n, kind: 'rect', text: '中段' + n, x: 40, y: n === 1 ? 9900 : 1100, h: 64, w: 125, fontSize: 16, seed: 8 },
        { id: 'end' + n, kind: 'rect', text: '末行' + n, x: 40, y: n === 1 ? 19_848 : 2200, h: 76, w: 125, fontSize: 16, seed: 11 },
      ],
    }),
  }));
  const notes = Array.from({ length: 8 }, (_, i) => ({
    kind: 'note', id: 'note-00' + i, formal: true, color: '#fff0ad', day: '2026-12-22', formatVersion: 1,
    width: 220, height: 160, x: 40, y: 40 + i * 180, body: '虚构便利贴 ' + i,
  }));
  const builtinArts = ['bear-pencil', 'stamp-bear', 'bird-1', 'cloud', 'sun-1', 'bear-sitting', 'tulip', 'daisy', 'smile-2', 'bird-2'];
  const stickerLibrary = Array.from({ length: 24 }, (_, i) => ({
    art: builtinArts[i % builtinArts.length],
    name: '虚构贴纸 ' + i,
  }));

  async function checkSketchViewport(options, tag) {
    const page = await browser.newPage(options);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route(/^https?:/, route => route.abort());
    page.setDefaultTimeout(5000);
    // 中心放一个已知图元，右上另一个撑开横向滚动。面板本身也停在非零位置。
    const target = { id: 'target', kind: 'rect', text: '周五', x: 360, y: 9950, w: 120, h: 60, fontSize: 16, seed: 15 };
    const paper = {
      ...sketches[0], width: 480, height: 300, x: 40, y: 160,
      body: JSON.stringify({ kind: 'sketch', v: 1, title: 'Friday', canvasHeight: 20_000, edges: [], strokes: [],
        shapes: [target, { ...target, id: 'right', x: 880, y: 40 }] }),
    };
    const photo = {
      kind: 'photo', id: 'free-photo', day: paper.day, formal: true, srcRev: 1, x: 90, y: 122, width: 140, height: 170,
      placement: { frame: 'sage-tape', tapeLayout: 'top', tapeCount: 1, rot: 0, size: 100, labelText: '相纸' },
    };
    const sticker = { id: 'free-sticker', art: 'bear-pencil', x: 340, y: 238, w: 72, h: 72, weight: 3, rim: '#ffffff' };
    await openTown(page, { items: [paper, photo, notes.at(-1)], stickers: [sticker], letters: [], locale: options.locale });
    await page.locator('.photo-image').evaluate(img => img.decode());
    await page.evaluate(() => {
      viewport.scrollTop = 90;
      window.changes = [];
      doubearTown.patch = patch => {
        window.changes.push(patch);
        Object.assign(window.__sample.items.find(item => item.id === patch.id), patch);
        window.refresh();
        return { ok: true };
      };
    });
    await waitFrames(page);
    const note = page.locator('.note.is-sketch');
    const stage = note.locator('.sketch-stage');
    const more = note.locator('.tools > .more');
    const hit = el => {
      const r = el.getBoundingClientRect();
      const node = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2).closest('.note, .board-sticker');
      return node.dataset.id || node.dataset.stickerId;
    };
    // 相纸上沿露在板外，点哪张哪张在前。独立贴纸一直盖在两张纸上。
    await page.locator('.photo').click({ position: { x: 40, y: 15 } });
    assert.equal(await page.locator('.photo.is-selected').count(), 1);
    async function checkOverlap(front) {
      assert.equal(await page.locator('.photo').evaluate(hit), front.id, '相纸与涂鸦板重叠处应点到最后激活的纸');
      assert.equal(await page.locator('.board-sticker').evaluate(hit), sticker.id, '贴纸重叠处应点到独立贴纸');
    }
    await checkOverlap(photo);
    await page.locator('.photo .more').click();
    await page.locator('.photo .more-menu .menu-item').last().click({ trial: true });
    await page.locator('.photo .more').click();
    await note.click({ position: { x: 248, y: 110 } });
    await checkOverlap(paper);
    const title = await note.locator('.sketch-title-corner').boundingBox();
    const bar = await note.locator('.sketch-zoom-bar').boundingBox();
    const menu = await more.boundingBox();
    const frame = await note.boundingBox();
    assert.ok(title.x - frame.x < 40 && title.x + title.width < bar.x);
    assert.ok(bar.x > frame.x + frame.width / 2 && bar.x + bar.width <= menu.x && Math.abs(bar.y - menu.y) < 8);
    assert.deepEqual(await note.locator('.sketch-zoom-bar').evaluate(el => {
      const s = getComputedStyle(el);
      return [s.backgroundColor, s.backgroundImage, s.boxShadow, s.borderWidth];
    }), ['rgba(0, 0, 0, 0)', 'none', 'none', '0px']);
    await more.click();
    await note.locator('.more-menu .menu-item').first().click({ trial: true });
    await more.click();

    // 直接用浏览器的 SVG 变换反求视口中心，不借用编辑器的坐标换算。
    await stage.evaluate((el, target) => {
      el.scrollLeft = target.x + target.w / 2 - el.clientWidth / 2;
      el.scrollTop = target.y + target.h / 2 - el.clientHeight / 2;
      const note = el.closest('.note');
      const svg = el.querySelector('.sketch-svg');
      const dock = note.querySelector('.sketch-dock');
      const rect = n => {
        const { x, y, width, height } = n.getBoundingClientRect();
        return [x, y, width, height];
      };
      window.measure = () => {
        const r = el.getBoundingClientRect(), m = svg.getScreenCTM();
        const p = new DOMPoint(r.x + r.width / 2, r.y + r.height / 2).matrixTransform(m.inverse());
        return {
          fixed: {
            frame: rect(note), stage: rect(el), toolbar: rect(dock), board: rect(board),
            top: viewport.scrollTop, left: viewport.scrollLeft, height: viewport.scrollHeight, width: viewport.scrollWidth,
            visible: [dock, svg].every(n => n.checkVisibility({ opacityProperty: true, visibilityProperty: true })),
          },
          zoom: [m.a, m.d], center: [p.x, p.y], scroll: [el.scrollLeft, el.scrollTop],
        };
      };
    }, target);
    await waitFrames(page);
    const base = await page.evaluate(() => window.measure());
    assert.deepEqual(base.center, [420, 9980]);
    assert.equal(base.fixed.top, 90);
    assert.ok(base.fixed.visible);
    const history = [];
    async function zoomTo(percent) {
      const prev = await page.evaluate(() => window.measure());
      const selector = percent === 100 ? '.sketch-zoom' : percent < prev.zoom[0] * 100 ? '.zoom-out' : '.zoom-in';
      const button = note.locator(selector);
      // 在真实点击的捕获阶段开始观察，核对首次绘制及随后五帧，防止先跳后回。
      await button.evaluate(el => el.addEventListener('click', () => {
        window.zoomFrames = new Promise(resolve => {
          const samples = [];
          function sample() {
            samples.push(window.measure());
            if (samples.length < 6) requestAnimationFrame(sample);
            else resolve(samples);
          }
          requestAnimationFrame(sample);
        });
      }, { capture: true, once: true }));
      await button.click();
      const frames = await page.evaluate(() => window.zoomFrames);
      assert.equal(await note.locator('.sketch-zoom').textContent(), percent + '%');
      for (const f of frames) {
        assert.deepEqual(f.fixed, base.fixed, '外框、文具条及面板在缩放期间保持原位');
        assert.deepEqual(f, frames[0], '连续帧不能跳动');
      }
      const first = frames[0];
      const popup = await note.locator('.sketch-ctx-pop').boundingBox();
      if (popup) assert.ok(popup.y + popup.height < first.fixed.toolbar[1], '选中图元的编辑条不能遮挡文具');
      for (let i = 0; i < 2; i++) {
        assert.ok(Math.abs(first.zoom[i] - percent / 100) < .001, JSON.stringify(first));
        assert.ok(Math.abs(first.center[i] - prev.center[i]) * percent / 100 <= 1, JSON.stringify({ prev, first }));
      }
      history.push({ percent, center: first.center, scroll: first.scroll });
      if ([75, 150].includes(percent)) {
        await page.screenshot({ path: path.join(shots, `sketch-${percent}-${tag}.png`) });
        const rect = await stage.boundingBox();
        await page.mouse.dblclick(rect.x + rect.width / 2, rect.y + rect.height / 2);
        const field = note.locator('.sketch-card-textarea');
        await field.waitFor({ state: 'visible' });
        assert.equal(await field.inputValue(), target.text, '缩放后双击应打开中心图元');
        await page.keyboard.press('Escape');
      }
    }
    for (const percent of [90, 75, 100, 110, 125, 150]) await zoomTo(percent);
    assert.deepEqual(await page.evaluate(() => changes), []);
    // 在放大状态下拖上沿和右下角。把抓点放在上下自动滚动区之间，单独核对像素和回写。
    for (const [selector, dx, dy] of [['.grip', 18, 12], ['.resize', 24, 18]]) {
      await page.evaluate(top => { viewport.scrollTop = top; }, selector === '.grip' ? 30 : 140);
      await waitFrames(page);
      const rect = await note.boundingBox();
      const box = await note.locator(':scope > ' + selector).boundingBox();
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx, y + dy, { steps: 3 });
      const moved = selector === '.grip' ? { ...rect, x: rect.x + dx, y: rect.y + dy }
        : { ...rect, width: rect.width + dx, height: rect.height + dy };
      assert.deepEqual(await note.boundingBox(), moved);
      await page.mouse.up();
      await waitFrames(page);
      assert.deepEqual(await note.boundingBox(), moved);
    }
    assert.deepEqual(await page.evaluate(() => changes), [
      { id: paper.id, x: paper.x + 18, y: paper.y + 12 },
      { id: paper.id, width: paper.width + 24, height: paper.height + 18 },
    ]);
    // 当前已在 150%，从左上角缩回 100%，原中心不可达时钳在原点。
    await stage.evaluate(el => el.scrollTo(0, 0));
    await note.locator('.sketch-zoom').click();
    await waitFrames(page);
    assert.deepEqual(await stage.evaluate(el => [el.scrollLeft, el.scrollTop]), [0, 0]);

    // 加高到外框上下沿都在窗外，用快捷键验证只取露出的这一段作为缩放中心。
    await note.focus();
    await stage.evaluate(el => {
      window.__sample.items[0].height = 1600;
      window.refresh();
      viewport.scrollTop = 530;
      el.scrollTop = 6250;
    });
    await waitFrames(page);
    const visibleCenter = () => stage.evaluate(el => {
      const area = viewport.getBoundingClientRect(), frame = el.getBoundingClientRect();
      const svg = el.querySelector('.sketch-svg');
      const y = (area.top + area.bottom) / 2;
      return {
        clipped: frame.top < area.top && frame.bottom > area.bottom,
        outer: viewport.scrollTop, inner: el.scrollTop,
        y: new DOMPoint(0, y).matrixTransform(svg.getScreenCTM().inverse()).y,
      };
    });
    const before = await visibleCenter();
    assert.ok(before.clipped && before.outer === 530 && before.inner === 6250, JSON.stringify(before));
    await page.keyboard.press('Control+=');
    await waitFrames(page);
    const after = await visibleCenter();
    assert.equal(await note.locator('.sketch-zoom').textContent(), '110%');
    assert.ok(after.clipped && after.outer === before.outer && Math.abs(after.y - before.y) <= 1,
      JSON.stringify({ before, after }));

    // 换短纸，缩小后在原宽度之外的新留白实际画一笔，查原稿中的起止坐标。
    const blank = { ...paper, id: 'blank-paper',
      body: JSON.stringify({ kind: 'sketch', v: 1, title: 'Blank', shapes: [], edges: [], strokes: [] }) };
    await page.evaluate(blank => {
      window.__sample.items[0] = blank;
      window.refresh();
      viewport.scrollTop = 90;
    }, blank);
    await note.click({ position: { x: 260, y: 170 } });
    const original = await stage.boundingBox();
    await note.locator('.zoom-out').click();
    await note.locator('.zoom-out').click();
    await waitFrames(page);
    assert.deepEqual(await stage.boundingBox(), original);
    assert.deepEqual(await note.locator('.sketch-svg').evaluate(svg => {
      const m = svg.getScreenCTM();
      return [m.a, m.d];
    }), [.75, .75]);
    assert.equal(await note.locator('.sketch-stage + .paper-scroll').isVisible(), false);
    await note.locator('.tool-item[data-tool="pen-fine"]').click();
    await page.mouse.move(original.x + 390, original.y + 90);
    await page.mouse.down();
    await page.mouse.move(original.x + 438, original.y + 120, { steps: 4 });
    await page.mouse.up();
    await page.waitForFunction(() => changes.some(p => p.body));
    const sheet = await page.evaluate(() => JSON.parse(changes.at(-1).body));
    assert.equal(sheet.canvasHeight, undefined);
    const [stroke] = sheet.strokes;
    for (const [point, x, y] of [[stroke.points[0], 520, 120], [stroke.points.at(-1), 584, 160]]) {
      assert.ok(Math.hypot(point[0] - x, point[1] - y) <= 2, JSON.stringify(stroke));
    }
    await page.screenshot({ path: path.join(shots, `sketch-pen-${tag}.png`) });
    await note.locator('.sketch-zoom').click();
    await stage.evaluate(el => { el.scrollLeft = el.scrollWidth; });
    await waitFrames(page);
    const line = await note.locator('.stroke-path').boundingBox();
    assert.ok(line.x > original.x && line.x + line.width <= original.x + original.width, JSON.stringify(line));
    t.diagnostic(`[${tag}] zoom=${JSON.stringify(history)}`);
    assert.deepEqual(errors, []);
    await page.close();
  }

  for (const [width, height, dpr, locale, motion] of [
    [1100, 790, 1, 'zh-CN', 'no-preference'],
    [720, 640, 1.5, 'en', 'reduce'],
  ]) {
    const tag = `${locale}-${width}`;
    const options = { viewport: { width, height }, deviceScaleFactor: dpr, reducedMotion: motion, locale };
    await checkSketchViewport(options, tag);
    const page = await browser.newPage(options);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route(/^https?:/, route => route.abort());
    await openTown(page, {
      locale,
      items: [...notes, ...sketches],
      stickers: [{ id: 'sticker-board-1', art: 'bear-pencil', x: 280, y: 40, w: 72, h: 72, weight: 3, rim: '#ffffff' }],
      stickerLibrary,
      letters: Array.from({ length: 12 }, (_, i) => ({
        key: '2026-12-' + String(10 + (i % 9)).padStart(2, '0') + '@' + i,
        title: (locale === 'en' ? 'Letter ' : '来信 ') + (i + 1),
        number: i + 1, date: '2026-12-10',
        opening: (locale === 'en' ? 'Line of text\n' : '正文一行\n').repeat(40),
        changes: Array.from({ length: 16 }, (_, j) => (locale === 'en' ? 'Item ' : '条目 ') + (j + 1)),
      })),
      review: {
        status: 'ready', capturedAt: '2026-12-19T13:36:00Z',
        result: {
          summary: '花市'.repeat(60),
          structure: {
            topics: [{
              title: '花市',
              items: Array.from({ length: 24 }, (_, i) => ({ kind: 'fact', text: '条目 ' + i })),
              table: {
                columns: ['项目', '数量', '备注', '地点', '时间', '负责人', '状态', '记录'],
                rows: [['雨棚', '2', '备用', '东门', '08:00', '有熊', '待办', '检查']],
              },
            }],
          },
        },
      },
    });
    await waitFrames(page, 4);

    // 1. 主面板 #viewport：无横向溢出、主题继承、顶/中/拖/取消、编辑输入法不闪、边界自动滚
    const viewportMetrics = await page.evaluate(() => {
      const view = document.getElementById('viewport');
      const ui = view.nextElementSibling;
      return {
        top: view.scrollTop, height: view.scrollHeight, client: view.clientHeight,
        scrollWidth: view.scrollWidth, clientWidth: view.clientWidth,
        overlays: document.querySelectorAll('#viewport + .paper-scroll').length,
        fadeWidth: getComputedStyle(ui.querySelector('.paper-scroll-fade-top')).width,
        paper: ui.style.getPropertyValue('--paper-scroll-paper'),
        zIndex: getComputedStyle(ui).zIndex,
      };
    });
    assert.ok(viewportMetrics.height > viewportMetrics.client, JSON.stringify(viewportMetrics));
    assert.ok(viewportMetrics.scrollWidth <= viewportMetrics.clientWidth + 1, '面板不得制造横滚: ' + JSON.stringify(viewportMetrics));
    assert.equal(viewportMetrics.overlays, 1);
    assert.ok(viewportMetrics.paper, 'overlay 必须继承纸面颜色');
    assert.equal(viewportMetrics.zIndex, '3');

    await page.locator('#viewport').evaluate(el => { el.scrollTop = 0; });
    await waitFrames(page, 2);
    await checkBoardFades(page, false, true);
    await page.screenshot({ path: path.join(shots, `board-top-${tag}.png`) });

    await page.locator('#viewport').evaluate(el => { el.scrollTop = Math.round((el.scrollHeight - el.clientHeight) / 2); });
    await waitFrames(page, 2);
    const mid = await page.evaluate(() => document.getElementById('viewport').scrollTop);
    assert.ok(mid > 0);
    await checkBoardFades(page, true, true);
    await checkSeam(page, `board-mid-${tag}`);
    await page.waitForSelector('#viewport + .paper-scroll.is-quiet');
    await checkBoardFades(page, true, true);
    await checkSeam(page, `board-rest-${tag}`);
    await page.locator('#drawerPull').click({ trial: true });
    await page.locator('#kitCalendar').click({ trial: true });

    await page.mouse.move(40, 240);
    await page.mouse.move(width - 6, Math.round(height / 2));
    await page.waitForFunction(() => document.querySelector('#viewport + .paper-scroll').classList.contains('is-live'));
    const thumb = page.locator('#viewport + .paper-scroll .paper-scroll-thumb');
    const rail = await page.locator('#viewport + .paper-scroll .paper-scroll-rail').boundingBox();
    const resizeCorner = await page.locator('.board-window-edge[data-edge="se"]').boundingBox();
    assert.ok(rail.y + rail.height <= resizeCorner.y, '滑块到底也要让开整个拉角');
    const box = await thumb.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + 120, { steps: 4 });
    await page.mouse.up();
    const dragged = await page.evaluate(() => document.getElementById('viewport').scrollTop);
    assert.notEqual(dragged, mid);
    await page.screenshot({ path: path.join(shots, `board-drag-${tag}.png`) });

    // 取消拖滑块
    await page.mouse.move(width - 6, Math.round(height / 2));
    await page.waitForFunction(() => document.querySelector('#viewport + .paper-scroll').classList.contains('is-live'));
    const cancelBox = await thumb.boundingBox();
    await page.mouse.move(cancelBox.x + cancelBox.width / 2, cancelBox.y + cancelBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(cancelBox.x + cancelBox.width / 2, cancelBox.y + 60, { steps: 2 });
    await page.evaluate(() => window.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true })));
    await page.mouse.up();
    assert.equal(await page.evaluate(() => document.querySelector('#viewport + .paper-scroll').classList.contains('is-dragging')), false);

    // 拖到头尾验证
    await page.mouse.move(cancelBox.x + cancelBox.width / 2, Math.max(120, (await thumb.boundingBox()).y + 5));
    await page.mouse.down();
    await page.mouse.move(width - 6, height - 4, { steps: 5 });
    await page.mouse.up();
    const boardMax = await page.evaluate(() => {
      const v = document.getElementById('viewport');
      return { top: v.scrollTop, max: v.scrollHeight - v.clientHeight };
    });
    assert.ok(boardMax.max - boardMax.top <= 2, '拖到底部应到达末尾: ' + JSON.stringify(boardMax));
    await waitFrames(page, 2);
    await checkBoardFades(page, true, false);

    // 便利贴内输入法与方向键不触发面板滑块
    await page.locator('#viewport').evaluate(el => { el.scrollTop = 0; });
    await page.waitForTimeout(820);
    const editor = page.locator('.note:not(.is-sketch) .editor').first();
    await editor.click();
    await editor.evaluate(el => {
      el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
      el.textContent = (el.textContent || '') + '拼';
      el.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: '拼' }));
      el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '拼' }));
    });
    assert.match(await editor.textContent(), /拼/);
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate(() => document.querySelector('#viewport + .paper-scroll').classList.contains('is-live')), false);

    // 2. 两块涂鸦板：悬停不激活、点击激活、切板保倍率、键盘聚焦切换、20,000 到末行、画笔锁定、IME、销毁重开
    const boards = page.locator('.note.is-sketch');
    assert.equal(await boards.count(), 2);
    await boards.nth(0).hover({ position: { x: 60, y: 60 } });
    assert.equal(await boards.nth(0).locator('.sketch-zoom-bar').isVisible(), false);
    assert.equal(await boards.nth(0).locator('.zoom-out').evaluate(el => el.tabIndex), -1);
    assert.equal(await boards.nth(0).locator('.sketch-stage + .paper-scroll').isVisible(), false);
    await page.screenshot({ path: path.join(shots, `sketch-idle-${tag}.png`) });

    await boards.nth(0).click({ position: { x: 60, y: 60 } });
    assert.equal(await boards.nth(0).evaluate(el => el.classList.contains('doodle-active')), true);
    assert.equal(await boards.nth(0).locator('.zoom-out').isVisible(), true);
    assert.equal(await boards.nth(0).locator('.zoom-out').evaluate(el => el.tabIndex), 0);
    await boards.nth(0).locator('.zoom-out').click();
    assert.equal(await boards.nth(0).locator('.sketch-zoom').textContent(), '90%');

    // 切到第二块，第一块失活但保留 90%
    await boards.nth(1).click({ position: { x: 60, y: 60 } });
    assert.equal(await boards.nth(0).evaluate(el => el.classList.contains('doodle-active')), false);
    assert.equal(await boards.nth(0).locator('.zoom-out').evaluate(el => el.tabIndex), -1);
    assert.equal(await boards.nth(0).locator('.sketch-zoom').textContent(), '90%');
    // 键盘 focus 切回第一块，Ctrl+0 复原再 Ctrl+- 回到 90%
    await boards.nth(0).focus();
    assert.equal(await boards.nth(0).evaluate(el => el.classList.contains('doodle-active')), true);
    assert.equal(await boards.nth(0).locator('.sketch-zoom').textContent(), '90%');
    await page.keyboard.press('Control+0');
    assert.equal(await boards.nth(0).locator('.sketch-zoom').textContent(), '100%');
    await page.keyboard.press('Control+-');
    assert.equal(await boards.nth(0).locator('.sketch-zoom').textContent(), '90%');

    // 长板滚到中段并截图（可见滑块）
    const stage = boards.nth(0).locator('.sketch-stage');
    await boards.nth(0).locator('.sketch-stage.has-template').waitFor();
    const stageMid = await stage.evaluate(el => {
      el.scrollTop = Math.round((el.scrollHeight - el.clientHeight) / 2);
      const ui = el.nextElementSibling;
      return { top: el.scrollTop, max: el.scrollHeight - el.clientHeight, paper: ui.style.getPropertyValue('--paper-scroll-paper') };
    });
    assert.ok(stageMid.max > 1000, JSON.stringify(stageMid));
    assert.equal(stageMid.paper, '#ffffff');
    const sketchSel = '.note.is-sketch.doodle-active .sketch-stage';
    const sketchTrack = await measureTrack(page, sketchSel);
    assert.equal(sketchTrack.ready, true, JSON.stringify(sketchTrack));
    assert.equal(sketchTrack.scrollbarWidth, 'none', JSON.stringify(sketchTrack));
    assert.equal(sketchTrack.trackWidth, 0, JSON.stringify(sketchTrack));
    const boardBeforeSketchWheel = await page.evaluate(() => document.getElementById('viewport').scrollTop);
    const sketchWheel = await wheelOnThumb(page, sketchSel, 90);
    assert.equal(sketchWheel.hitClass, 'paper-scroll-thumb', JSON.stringify(sketchWheel));
    assert.ok(Math.abs(sketchWheel.delta - sketchWheel.eventDeltaY) <= 2, JSON.stringify(sketchWheel));
    assert.equal(await page.evaluate(() => document.getElementById('viewport').scrollTop), boardBeforeSketchWheel, '长板滑块滚轮不得带动外层面板');
    await waitFrames(page, 3);
    await page.screenshot({ path: path.join(shots, `sketch-active-${tag}.png`) });

    // 长板滚到末行并核对可见性
    await stage.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await waitFrames(page, 2);
    const end = await stage.evaluate(el => {
      const mark = [...el.querySelectorAll('text, tspan, .shape-group')].find(node => (node.textContent || '').includes('末行1'));
      const box = mark?.getBoundingClientRect();
      const stageBox = el.getBoundingClientRect();
      return {
        top: el.scrollTop, max: el.scrollHeight - el.clientHeight,
        found: !!mark, visible: !!box && box.bottom > stageBox.top && box.top < stageBox.bottom,
        insetBottom: el.nextElementSibling.style.getPropertyValue('--paper-scroll-inset-bottom'),
        insetTop: el.nextElementSibling.style.getPropertyValue('--paper-scroll-inset-top'),
      };
    });
    assert.ok(end.max - end.top < 2, JSON.stringify(end));
    assert.equal(end.found, true, JSON.stringify(end));
    assert.equal(end.visible, true, JSON.stringify(end));
    await page.screenshot({ path: path.join(shots, `sketch-end-${tag}.png`) });

    // 画笔模式锁定滑块不拦笔
    await boards.nth(0).locator('.tool-item[data-tool="pen-fine"]').click();
    await waitFrames(page, 2);
    assert.equal(await boards.nth(0).locator('.sketch-stage + .paper-scroll').evaluate(el => el.classList.contains('is-locked')), true);
    await boards.nth(0).locator('.tool-item[data-tool="pen-fine"]').click();
    assert.equal(await boards.nth(0).locator('.sketch-stage + .paper-scroll').evaluate(el => el.classList.contains('is-locked')), false);

    // 退回空闲
    await page.locator('#viewport').click({ position: { x: 20, y: 20 } });
    assert.equal(await boards.nth(0).evaluate(el => el.classList.contains('doodle-active')), false);

    // 3. 每日整理：固定页眉、横向表格保留、滚动中段、无溢出隐藏
    await page.evaluate(async () => {
      window.__sample.viewDate = '2026-12-19';
      window.__sample.editable = false;
      window.refresh();
      await openDailyReview();
    });
    await page.waitForSelector('#dailyReview[open]');
    await page.evaluate(() => Promise.all(document.getElementById('dailyReview').getAnimations().map(a => a.finished.catch(() => {}))));
    await waitFrames(page, 2);
    const reviewHeadBefore = await page.evaluate(() => document.querySelector('.review-head').getBoundingClientRect().top);
    const reviewInfo = await page.evaluate(() => {
      const body = document.getElementById('dailyReviewBody');
      const ui = body.nextElementSibling;
      const tbl = body.querySelector('.review-table');
      return {
        max: body.scrollHeight - body.clientHeight,
        paper: ui.style.getPropertyValue('--paper-scroll-paper'),
        tblOverflow: tbl ? tbl.scrollWidth - tbl.clientWidth : 0,
      };
    });
    assert.equal(reviewInfo.paper, '#fffcf5');
    const reviewTrack = await measureTrack(page, '#dailyReviewBody');
    assert.equal(reviewTrack.ready, true, JSON.stringify(reviewTrack));
    assert.equal(reviewTrack.scrollbarWidth, 'none', JSON.stringify(reviewTrack));
    assert.equal(reviewTrack.trackWidth, 0, JSON.stringify(reviewTrack));
    const tableUntouched = await page.evaluate(() => {
      const tbl = document.querySelector('#dailyReviewBody .review-table');
      return tbl ? !tbl.classList.contains('paper-scroll-ready') : true;
    });
    assert.equal(tableUntouched, true, '正文横向表格不得被隐藏原生条');
    if (reviewInfo.max > 1) {
      await page.locator('#dailyReviewBody').evaluate(el => { el.scrollTop = Math.round((el.scrollHeight - el.clientHeight) / 2); });
      await waitFrames(page, 3);
      assert.ok(await page.evaluate(() => document.getElementById('dailyReviewBody').scrollTop > 0));
      assert.equal(await page.evaluate(() => document.querySelector('.review-head').getBoundingClientRect().top), reviewHeadBefore);
    }
    await page.screenshot({ path: path.join(shots, `review-${tag}.png`) });
    await page.click('.review-close');

    // 无溢出每日整理
    await page.evaluate(async () => {
      window.__review = { status: 'ready', capturedAt: '2026-12-19T13:36:00Z', result: { summary: '短', structure: { topics: [] } } };
      await openDailyReview();
    });
    await page.waitForSelector('#dailyReview[open]');
    await waitFrames(page, 3);
    assert.equal(await page.evaluate(() => document.querySelector('#dailyReviewBody + .paper-scroll').hidden), true);
    await page.click('.review-close');
    await page.evaluate(() => {
      window.__review = null;
      window.__sample.viewDate = window.__sample.today;
      window.__sample.editable = true;
      window.refresh();
    });

    // 4. 来信双列独立滚动 + 不同纸色
    await page.evaluate(() => { document.getElementById('letters').hidden = false; });
    await page.click('#letters');
    await page.waitForSelector('#letterStack:not([hidden])');
    await page.locator('#letterPile').evaluate(el => { el.scrollTop = 90; });
    await page.click('#letterPile .letter-card');
    await page.waitForSelector('#letterSheet[data-state="open"] .letter-sheet');
    await waitFrames(page, 3);
    const pileBeforeSheet = await page.evaluate(() => document.getElementById('letterPile').scrollTop);
    await page.locator('.letter-sheet').evaluate(el => { el.scrollTop = 120; });
    await waitFrames(page, 2);
    const letterState = await page.evaluate(() => {
      const pile = document.getElementById('letterPile');
      const sheet = document.querySelector('.letter-sheet');
      return {
        pileTop: pile.scrollTop, sheetTop: sheet.scrollTop,
        pilePaper: pile.nextElementSibling.style.getPropertyValue('--paper-scroll-paper'),
        sheetPaper: sheet.nextElementSibling.style.getPropertyValue('--paper-scroll-paper'),
      };
    });
    assert.equal(letterState.pileTop, pileBeforeSheet, '信纸滚动不得带动列表');
    assert.ok(letterState.sheetTop > 0);
    assert.equal(letterState.pilePaper, '#f2eee3');
    assert.equal(letterState.sheetPaper, '#fbf8f0');
    const pileTrack = await measureTrack(page, '#letterPile');
    const sheetTrack = await measureTrack(page, '#letterSheet .letter-sheet');
    assert.equal(pileTrack.ready, true, JSON.stringify(pileTrack));
    assert.equal(pileTrack.borderX, 1, JSON.stringify(pileTrack));
    assert.equal(pileTrack.scrollbarWidth, 'none', JSON.stringify(pileTrack));
    assert.equal(pileTrack.trackWidth, 0, JSON.stringify(pileTrack));
    assert.equal(sheetTrack.ready, true, JSON.stringify(sheetTrack));
    assert.equal(sheetTrack.borderX, 0, JSON.stringify(sheetTrack));
    assert.equal(sheetTrack.scrollbarWidth, 'none', JSON.stringify(sheetTrack));
    assert.equal(sheetTrack.trackWidth, 0, JSON.stringify(sheetTrack));
    // 真实滚轮停在两列各自滑块上：互不串滚且无双滚
    await page.locator('#letterPile').evaluate(el => { el.scrollTop = 0; });
    await page.locator('#letterSheet .letter-sheet').evaluate(el => { el.scrollTop = 0; });
    await waitFrames(page, 2);
    const sheetWheel = await wheelOnThumb(page, '#letterSheet .letter-sheet', 90);
    assert.equal(sheetWheel.hitClass, 'paper-scroll-thumb', JSON.stringify(sheetWheel));
    assert.ok(Math.abs(sheetWheel.delta - sheetWheel.eventDeltaY) <= 2, JSON.stringify(sheetWheel));
    assert.equal(await page.evaluate(() => document.getElementById('letterPile').scrollTop), 0, '信纸滑块滚轮不得带动列表');
    const pileWheel = await wheelOnThumb(page, '#letterPile', 60);
    assert.equal(pileWheel.hitClass, 'paper-scroll-thumb', JSON.stringify(pileWheel));
    assert.ok(Math.abs(pileWheel.delta - pileWheel.eventDeltaY) <= 2, JSON.stringify(pileWheel));
    assert.equal(await page.evaluate(() => document.querySelector('#letterSheet .letter-sheet').scrollTop), sheetWheel.after, '列表滑块滚轮不得带动信纸');
    const pileRestored = await page.evaluate(() => {
      const pile = document.getElementById('letterPile');
      PaperScroll.destroy(pile);
      const cs = getComputedStyle(pile);
      const bx = (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.borderRightWidth) || 0);
      const restored = { ready: pile.classList.contains('paper-scroll-ready'), sw: cs.scrollbarWidth, tw: pile.offsetWidth - pile.clientWidth - bx };
      PaperScroll.mount(pile, { fade: 16, minThumb: 28, observe: 'children' });
      return restored;
    });
    assert.equal(pileRestored.ready, false, JSON.stringify(pileRestored));
    assert.equal(pileRestored.sw, 'thin', JSON.stringify(pileRestored));
    assert.ok(pileRestored.tw > 0, JSON.stringify(pileRestored));
    await page.screenshot({ path: path.join(shots, `letters-${tag}.png`) });
    await page.keyboard.press('Escape');
    await page.waitForSelector('#letterStack', { state: 'hidden' });

    // 5. 贴纸选择器：等待所有可见贴纸解码完成再截图，检验紧凑滑块与无溢出页签
    await page.evaluate(() => {
      const el = document.querySelector('.board-sticker') || document.querySelector('.note');
      townStickers.open(el, () => ({ art: 'bear-pencil', weight: 3, rim: '#ffffff' }), async () => true);
    });
    await page.waitForSelector('#stickerPicker:not([hidden])');
    await page.click('#stickerPicker [data-page="arrows"]');
    await waitFrames(page, 2);
    assert.equal(await page.evaluate(() => {
      const g = document.querySelector('#stickerPicker [data-grid="arrows"]');
      return g.scrollHeight - g.clientHeight <= 1 ? g.nextElementSibling.hidden : true;
    }), true);
    await page.click('#stickerPicker [data-page="mine"]');
    const grid = page.locator('#stickerPicker [data-grid="mine"]');
    await waitFrames(page, 3);
    await page.waitForFunction(() => {
      const grid = document.querySelector('#stickerPicker [data-grid=mine]');
      const box = grid.getBoundingClientRect();
      const visible = [...grid.querySelectorAll('[data-art] img')].filter(img => {
        const r = img.getBoundingClientRect();
        return r.bottom > box.top && r.top < box.bottom;
      });
      return visible.length > 0 && visible.every(img => img.complete && img.naturalWidth > 0);
    });
    await grid.evaluate(el => { el.scrollTop = 48; });
    await waitFrames(page, 3);
    await page.waitForFunction(() => {
      const grid = document.querySelector('#stickerPicker [data-grid=mine]');
      const box = grid.getBoundingClientRect();
      const visible = [...grid.querySelectorAll('[data-art] img')].filter(img => {
        const r = img.getBoundingClientRect();
        return r.bottom > box.top && r.top < box.bottom;
      });
      return visible.length > 0 && visible.every(img => img.complete && img.naturalWidth > 0);
    });
    const stickerMeta = await page.evaluate(() => {
      const g = document.querySelector('#stickerPicker [data-grid="mine"]');
      const ui = g.nextElementSibling;
      return {
        compact: ui.classList.contains('is-compact'),
        thumbH: parseFloat(ui.querySelector('.paper-scroll-thumb').style.height),
        fadeH: parseFloat(ui.querySelector('.paper-scroll-fade-top').style.height),
        paper: ui.style.getPropertyValue('--paper-scroll-paper'),
      };
    });
    assert.equal(stickerMeta.compact, true);
    assert.ok(stickerMeta.thumbH >= 18, JSON.stringify(stickerMeta));
    assert.equal(stickerMeta.fadeH, 7);
    assert.equal(stickerMeta.paper, '#fffaf0');
    const stickerTrack = await measureTrack(page, '#stickerPicker [data-grid="mine"]');
    assert.equal(stickerTrack.ready, true, JSON.stringify(stickerTrack));
    assert.equal(stickerTrack.scrollbarWidth, 'none', JSON.stringify(stickerTrack));
    assert.equal(stickerTrack.trackWidth, 0, JSON.stringify(stickerTrack));
    await page.screenshot({ path: path.join(shots, `stickers-${tag}.png`) });
    const lastTile = grid.locator('[data-art]').last();
    await lastTile.scrollIntoViewIfNeeded();
    assert.equal(await lastTile.isVisible(), true);
    await page.keyboard.press('Escape');

    t.diagnostic(`[${tag}] tracks=${JSON.stringify({ sketchTrack, reviewTrack, pileTrack, sheetTrack, stickerTrack })} wheels=${JSON.stringify({ sketchWheel, sheetWheel, pileWheel })} pileRestored=${JSON.stringify(pileRestored)}`);
    t.diagnostic(`[${tag}] board=${JSON.stringify(viewportMetrics)} boardMax=${JSON.stringify(boardMax)} sketchEnd=${JSON.stringify(end)} letters=${JSON.stringify(letterState)} stickers=${JSON.stringify(stickerMeta)}`);
    assert.deepEqual(errors, []);
    await page.close();
  }

  // 无溢出主面板
  const short = await browser.newPage({ viewport: { width: 1100, height: 790 }, deviceScaleFactor: 1 });
  const shortErrors = [];
  short.on('pageerror', e => shortErrors.push(e.message));
  await short.route(/^https?:/, route => route.abort());
  await openTown(short, {
    locale: 'zh-CN',
    items: [{
      kind: 'note', id: 'note-short', formal: true, color: '#fff0ad', day: '2026-12-22', formatVersion: 1,
      width: 220, height: 160, x: 40, y: 40, body: '只有一张',
    }],
    letters: [],
    review: { status: 'ready', result: { summary: '短', structure: { topics: [] } } },
  });
  await waitFrames(short, 3);
  const idle = await short.evaluate(() => {
    const view = document.getElementById('viewport');
    const ui = view.nextElementSibling;
    return {
      overflow: view.scrollHeight - view.clientHeight,
      hidden: !ui || ui.hidden,
      ready: view.classList.contains('paper-scroll-ready'),
    };
  });
  if (idle.overflow <= 1) {
    assert.equal(idle.hidden, true);
    assert.equal(idle.ready, false);
  }
  await short.screenshot({ path: path.join(shots, 'board-no-overflow.png') });
  assert.deepEqual(shortErrors, []);
  await short.close();

  // 照片墙（1060×760，带真实系统滚动条）：12 个标签触发顶部横滚参照，再验证 16A-R1 两条复现点
  const wall = await browser.newPage({ viewport: { width: 1060, height: 760 }, deviceScaleFactor: 1 });
  const wallErrors = [];
  wall.on('pageerror', e => wallErrors.push(e.message));
  await wall.route(/^https?:/, route => route.abort());
  await wall.addInitScript(() => {
    window.notePairLocale = { initial: 'zh-CN', onChange() {} };
    const tagNames = ['花市', '海边', '咖啡', '植物', '旅行', '日落', '书店', '手账', '夜景', '猫猫', '雨天', '市集'];
    const items = Array.from({ length: 24 }, (_, i) => ({
      assetId: 'asset-' + String(i).padStart(3, '0'), workDate: '2026-12-19', title: '虚构相纸 ' + i,
      tags: [tagNames[i % tagNames.length]], width: 120, height: 90, rowVersion: 1, copies: 1,
    }));
    const tags = tagNames.map(name => ({ name, count: 2 }));
    window.doubearPhotos = new Proxy({
      list: async () => ({ status: 200, data: {
        items, tags, count: items.length, total: items.length, bytes: 8192, nextCursor: null, scope: 'wall', today: '2026-12-22',
      } }),
      image: async () => 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      onState() {},
      onChanged() {},
    }, { get: (o, k) => k in o ? o[k] : () => Promise.resolve(null) });
  });
  await wall.goto(pathToFileURL(path.join(__dirname, 'photo-wall.html')).href);
  await wall.waitForSelector('#scroll .card');
  await waitFrames(wall, 4);

  // 顶部横滚参照图：横滚到中段并悬停 #tagStrip 露出原生横向细线与边缘渐隐
  await wall.locator('#tags').evaluate(el => { el.scrollLeft = Math.round((el.scrollWidth - el.clientWidth) / 2); });
  await wall.locator('#tagStrip').hover();
  await waitFrames(wall, 3);
  await wall.screenshot({ path: path.join(shots, 'wall-top-reference.png') });

  const wallScroll = await wall.evaluate(() => {
    const el = document.getElementById('scroll');
    const ui = el.nextElementSibling;
    return {
      height: el.scrollHeight, client: el.clientHeight,
      overlay: !!ui?.classList.contains('paper-scroll'),
      paper: ui.style.getPropertyValue('--paper-scroll-paper'),
      zIndex: getComputedStyle(ui).zIndex,
      tagOverflow: document.getElementById('tags').scrollWidth - document.getElementById('tags').clientWidth,
    };
  });
  assert.equal(wallScroll.overlay, true);
  assert.ok(wallScroll.height > wallScroll.client, JSON.stringify(wallScroll));
  assert.ok(wallScroll.paper, '照片墙 overlay 必须继承纸色');
  assert.equal(wallScroll.zIndex, '3');

  const wallTrack = await measureTrack(wall, '#scroll');
  assert.equal(wallTrack.ready, true, JSON.stringify(wallTrack));
  assert.equal(wallTrack.scrollbarWidth, 'none', JSON.stringify(wallTrack));
  assert.equal(wallTrack.trackWidth, 0, JSON.stringify(wallTrack));
  assert.equal(await wall.evaluate(() => document.getElementById('tags').classList.contains('paper-scroll-ready')), false, '顶部横滚 #tags 不受影响');

  // 16A-R1 复现 2：指针停在滑块内与左侧 40px 处，真实滚轮均自然滚动且不双滚
  await wall.locator('#scroll').evaluate(el => { el.scrollTop = 0; });
  await waitFrames(wall, 2);
  const wThumb = await wheelOnThumb(wall, '#scroll', 90);
  assert.equal(wThumb.hitClass, 'paper-scroll-thumb', JSON.stringify(wThumb));
  assert.ok(Math.abs(wThumb.delta - wThumb.eventDeltaY) <= 2, JSON.stringify(wThumb));
  await wall.mouse.move(wThumb.tx - 40, wThumb.ty);
  await wall.mouse.wheel(0, 90);
  await waitFrames(wall, 3);
  const afterLeft40 = await wall.evaluate(() => document.getElementById('scroll').scrollTop);
  assert.ok(afterLeft40 - wThumb.after >= 80 && afterLeft40 - wThumb.after <= 100, `左侧 40px 应等量滚动: ${wThumb.after} -> ${afterLeft40}`);

  // 横滚、Ctrl 缩放、deltaMode=1/2、触控板细量与顶界 overscroll-behavior: contain
  const edgeWheelChecks = await wall.evaluate(() => {
    const scroller = document.getElementById('scroll');
    const thumb = scroller.nextElementSibling.querySelector('.paper-scroll-thumb');
    const fire = init => {
      const ev = new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init });
      thumb.dispatchEvent(ev);
      return ev.defaultPrevented;
    };
    const start = scroller.scrollTop;
    fire({ deltaX: 90, deltaY: 0 });
    const afterHoriz = scroller.scrollTop - start;
    const ctrlPrevented = fire({ deltaY: 90, ctrlKey: true });
    const afterCtrl = scroller.scrollTop - start;
    fire({ deltaY: 1, deltaMode: 1 });
    const afterLine = scroller.scrollTop - start;
    const beforePage = scroller.scrollTop;
    fire({ deltaY: 1, deltaMode: 2 });
    const afterPage = scroller.scrollTop - beforePage;
    scroller.scrollTop = 10;
    const beforeSub = scroller.scrollTop;
    for (let i = 0; i < 4; i++) fire({ deltaY: 0.4, deltaMode: 0 });
    const afterSub = scroller.scrollTop - beforeSub;
    scroller.scrollTop = 0;
    const topContained = fire({ deltaY: -90, deltaMode: 0 });
    return { afterHoriz, ctrlPrevented, afterCtrl, afterLine, afterPage, afterSub, topContained };
  });
  assert.equal(edgeWheelChecks.afterHoriz, 0, JSON.stringify(edgeWheelChecks));
  assert.equal(edgeWheelChecks.ctrlPrevented, false, JSON.stringify(edgeWheelChecks));
  assert.equal(edgeWheelChecks.afterCtrl, 0, JSON.stringify(edgeWheelChecks));
  assert.ok(edgeWheelChecks.afterLine >= 12, JSON.stringify(edgeWheelChecks));
  assert.ok(edgeWheelChecks.afterPage >= 400, JSON.stringify(edgeWheelChecks));
  assert.ok(edgeWheelChecks.afterSub >= 1, JSON.stringify(edgeWheelChecks));
  assert.equal(edgeWheelChecks.topContained, true, JSON.stringify(edgeWheelChecks));

  await wall.locator('#scroll').evaluate(el => { el.scrollTop = 0; });
  await waitFrames(wall, 2);
  await wall.screenshot({ path: path.join(shots, 'wall-top.png') });

  await wall.locator('#scroll').evaluate(el => { el.scrollTop = Math.round((el.scrollHeight - el.clientHeight) / 2); });
  await waitFrames(wall, 3);
  await wall.screenshot({ path: path.join(shots, 'wall-mid.png') });

  await wall.locator('#scroll').evaluate(el => { el.scrollTop = el.scrollHeight; });
  await waitFrames(wall, 2);
  await wall.screenshot({ path: path.join(shots, 'wall-right.png') });

  // 验证销毁恢复原生 thin 与宽差，重挂再次隐藏
  const remount = await wall.evaluate(() => {
    const el = document.getElementById('scroll');
    const measure = () => {
      const cs = getComputedStyle(el);
      const bx = (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.borderRightWidth) || 0);
      return { ready: el.classList.contains('paper-scroll-ready'), sw: cs.scrollbarWidth, tw: el.offsetWidth - el.clientWidth - bx };
    };
    PaperScroll.destroy(el);
    const removed = document.querySelectorAll('#scroll + .paper-scroll').length;
    const afterDestroy = measure();
    PaperScroll.mount(el, { fade: 16, minThumb: 28 });
    const restored = document.querySelectorAll('#scroll + .paper-scroll').length;
    const afterRemount = measure();
    return { removed, restored, afterDestroy, afterRemount };
  });
  assert.equal(remount.removed, 0);
  assert.equal(remount.restored, 1);
  assert.equal(remount.afterDestroy.ready, false, JSON.stringify(remount));
  assert.equal(remount.afterDestroy.sw, 'thin', JSON.stringify(remount));
  assert.ok(remount.afterDestroy.tw > 0, JSON.stringify(remount));
  assert.equal(remount.afterRemount.ready, true, JSON.stringify(remount));
  assert.equal(remount.afterRemount.sw, 'none', JSON.stringify(remount));
  assert.equal(remount.afterRemount.tw, 0, JSON.stringify(remount));
  assert.deepEqual(wallErrors, []);
  await wall.close();

  t.diagnostic(`[wall] ${JSON.stringify(wallScroll)} track=${JSON.stringify(wallTrack)} wheel=${JSON.stringify({ ...wThumb, afterLeft40 })} edge=${JSON.stringify(edgeWheelChecks)} remount=${JSON.stringify(remount)}`);
  t.diagnostic(fs.readdirSync(shots).join(', '));
});
