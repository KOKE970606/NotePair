const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const physics = require('./tray-box-physics.cjs');
const { boxSize } = require('./desktop-tray.cjs');

const ART_DIR = path.join(__dirname, '..', 'assets', 'art', 'desktop-tray');

test('格子尺寸与 72px 大图标及两排十色、深色自适应校准同步', () => {
  const glass = physics.glassSize({ cols: 3, rows: 2 });
  const win = physics.windowSize({ cols: 3, rows: 2 });
  assert.equal(glass.width, 16 * 2 + 84 * 3);
  assert.equal(glass.height, 40 + 88 * 2 + 14);
  assert.deepEqual(boxSize({ cols: 3, rows: 2 }), win);
  assert.equal(physics.COLORS.length, 10);
  assert.equal(physics.colorTone('obsidian'), 'dark');
  assert.equal(physics.colorTone('rose'), 'light');
  assert.equal(physics.COLORS.find((c) => c.id === 'obsidian').ink, '#f3f6fb');
  assert.equal(physics.COLORS.some((c) => c.id === 'emerald'), false);
  assert.equal(physics.colorTone('butter'), 'light');
  assert.equal(physics.colorTone('frost'), 'light');
  assert.equal(physics.PANEL.height, 448);
  const stageCss = fs.readFileSync(path.join(__dirname, 'tray-stage.css'), 'utf8');
  assert.match(stageCss, /\.box-big-ico\s*\{[^}]*width:\s*72px;\s*height:\s*72px/);
  assert.match(stageCss, /\[data-tone="dark"\]/);
  assert.match(stageCss, /\[data-color="rose"\]/);
  const space = { x: 0, y: 0, width: 1400, height: 900 };
  assert.equal(physics.pickPanelSide({ x: 500, y: 200, width: 284, height: 230 }, space).side, 'left');
  assert.equal(physics.pickPanelSide({ x: 20, y: 200, width: 284, height: 230 }, space).side, 'right');
  assert.equal(physics.pickPanelSide({ x: 20, y: 80, width: 1200, height: 230 }, space).side, 'bottom');
  assert.equal(physics.pickPanelSide({ x: 20, y: 400, width: 1200, height: 420 }, space).side, 'top');
});

test('四排面板在副屏底部向上收齐，高度不足时缩到工作区内', () => {
  for (const height of [1040, 440]) {
    const area = { x: -1920, y: 120, width: 1920, height };
    const box = { x: -370, y: area.y + height - 245, width: 284, height: 230 };
    const panel = physics.pickPanelSide(box, area);
    assert.equal(panel.side, 'left');
    assert.ok(panel.x >= area.x && panel.y >= area.y);
    assert.ok(panel.y + panel.height <= area.y + height - 44);
    assert.equal(panel.height < physics.PANEL.height, height === 440);
  }
});

test('十二枚主题图标共用十张原稿，最后三枚按左中右取图，拖动与盒顶共用地址', () => {
  const base = 'file:///D:/doubear/assets/art/desktop-tray';
  const icons = physics.THEME_ICONS;
  assert.equal(icons.length, 12);
  assert.deepEqual(icons.slice(-3).map(icon => physics.iconHref(base, icon)),
    ['left', 'center', 'right'].map(cell => base + '/tray-topics.webp#tray-' + cell));
  assert.equal(physics.iconHref(base, icons[1]), base + '/tray-work.png');
  assert.equal(physics.iconHref('', icons.at(-1)), '');
  const sheet = fs.readFileSync(path.join(ART_DIR, 'tray-topics.png'));
  assert.equal(sheet.readUInt32BE(16), sheet.readUInt32BE(20) * 3);
  assert.equal(sheet[25], 6, '透明底 RGBA');
  const webp = fs.readFileSync(path.join(ART_DIR, 'tray-topics.webp'));
  assert.deepEqual(require('./image-format.cjs').imageInfo(webp), { mime: 'image/webp', width: 768, height: 256 });
});

test('23 张运行素材与打包清单一致，保留图集母版但不重复打包', () => {
  const names = physics.artFiles();
  assert.equal(names.length, 23);
  const packed = require('./package.json').build.extraResources.find(e => e.to === 'assets/art/desktop-tray').filter;
  assert.deepEqual(packed.slice().sort(), names.slice().sort());
  assert.ok(!packed.includes('tray-topics.png'));
  for (const file of names) assert.ok(fs.existsSync(path.join(ART_DIR, file)), file);
  const href = physics.artHref('file:///D:/doubear/assets/art/desktop-tray', 'tray-work.png');
  assert.ok(href.endsWith('/tray-work.png'));
  assert.equal(physics.artHref('', 'tray-work.png'), '');
});

test('单窗舞台无白框图标、清理 Entering 类并带回弹关闭动画', () => {
  const stageJs = fs.readFileSync(path.join(__dirname, 'tray-stage.js'), 'utf8');
  const stageCss = fs.readFileSync(path.join(__dirname, 'tray-stage.css'), 'utf8');
  assert.match(stageJs, /ico-clean/);
  assert.match(stageJs, /classList\.remove\('is-entering'\)/);
  assert.match(stageCss, /panel-pop-out/);
  assert.match(stageCss, /--ll-reading-font:\s*"Yozai"/);
  assert.match(stageCss, /\.desk-icon\s*\{[^}]*background:\s*transparent/);
  const preload = fs.readFileSync(path.join(__dirname, 'tray-stage-preload.cjs'), 'utf8');
  assert.match(preload, /exposeInMainWorld\(\s*'trayStageApi'/);
});

test('格子不够时先换另一边，两边都不够就退回并报最少格数', () => {
  const grown = physics.snapSize(
    { cols: 3, rows: 2 },
    { width: 16 * 2 + 84 * 2, height: 40 + 88 * 2 + 14 },
    { maxCols: 8, maxRows: 8 },
    5,
  );
  assert.deepEqual({ ok: grown.ok, cols: grown.cols, rows: grown.rows }, { ok: true, cols: 2, rows: 3 });
  const blocked = physics.snapSize(
    { cols: 3, rows: 2 },
    { width: 16 * 2 + 84 * 2, height: 40 + 88 * 2 + 14 },
    { maxCols: 2, maxRows: 2 },
    5,
  );
  assert.deepEqual(blocked, { ok: false, cols: 3, rows: 2, minSlots: 5 });
});

test('图标弹簧往格子靠，减少动效时一步贴住', () => {
  const slot = physics.slotCoords(0, 3);
  const world = {
    chaos: 0,
    dragging: false,
    calm: false,
    items: [physics.createItem('a', 0, 3)],
    order: ['a'],
    heldKey: null,
    previewSlot: null,
    area: { width: 250, height: 160 },
    crest: physics.createCrest('办公'),
  };
  world.items[0].x = slot.x + 40;
  const before = Math.abs(world.items[0].x - slot.x);
  for (let i = 0; i < 12; i += 1) physics.stepWorld(world, { cols: 3, rows: 2 });
  assert.ok(Math.abs(world.items[0].x - slot.x) < before);
  world.calm = true;
  world.items[0].x = slot.x + 40;
  physics.stepWorld(world, { cols: 3, rows: 2 });
  assert.equal(world.items[0].x, slot.x);
  assert.equal(world.items[0].vx, 0);
});

test('挤在一起并且冲得够快时记下碰撞点', () => {
  const world = {
    chaos: 1,
    dragging: false,
    calm: false,
    items: [
      { key: 'a', x: 20, y: 20, vx: 8, vy: 0, rot: 0, vrot: 0, sx: 1, sy: 1 },
      { key: 'b', x: 40, y: 20, vx: -8, vy: 0, rot: 0, vrot: 0, sx: 1, sy: 1 },
    ],
    order: ['a', 'b'],
    heldKey: null,
    previewSlot: null,
    area: { width: 300, height: 220 },
    crest: physics.createCrest('盒'),
  };
  const result = physics.stepWorld(world, { cols: 3, rows: 2 });
  assert.equal(result.bonks.length, 1);
  const [a, b] = world.items;
  assert.ok(a.vx < 0 && b.vx > 0);
  assert.ok(a.sx < 1 && b.sy < 1);
  assert.ok(b.x - a.x > 20);
});

test('同一帧多处相撞只报告最重的一处，轻碰不冒图案', () => {
  const box = { cols: 4, rows: 1 };
  function collide(speeds) {
    const items = speeds.map((vx, i) => ({
      ...physics.createItem(String(i), i, box.cols), x: [30, 80, 210, 260][i], vx,
    }));
    return physics.stepWorld({
      chaos: 1, items, order: items.map((p) => p.key), area: { width: 380, height: 110 },
    }, box).bonks;
  }
  const hits = collide([5, -5, 12, -12]);
  assert.equal(hits.length, 1);
  assert.ok(hits[0].x > 200);
  assert.deepEqual(collide([1, -1, 1, -1]), []);
});

test('甩动会抬高混乱，慢划不推动图标', () => {
  const world = {
    chaos: 0,
    dragging: true,
    calm: false,
    items: [physics.createItem('a', 0, 3)],
    order: ['a'],
    heldKey: null,
    previewSlot: null,
    area: { width: 250, height: 160 },
    crest: physics.createCrest('办公盒子'),
  };
  physics.injectImpulse(world, 20, 0);
  assert.ok(world.chaos > 0);
  assert.ok(world.crest.ico.vx < 0);
  const before = world.items[0].vx;
  physics.swipeAt(world.items, 500, 500, 1, 0, 40);
  assert.equal(world.items[0].vx, before);
});

test('标题字划过有冷却，手绘按钮沿用小镇那一套', () => {
  const crest = physics.createCrest('盒');
  assert.equal(physics.crestWave(crest, 'ico', 2, 1000), true);
  assert.equal(physics.crestWave(crest, 'ico', 2, 1100), false);
  assert.equal(crest.ico.vy, -5.6);
  const town = fs.readFileSync(path.join(__dirname, 'town.js'), 'utf8');
  assert.ok(town.includes(physics.MARKS.more));
  assert.ok(town.includes(physics.MARKS.tear));
  assert.ok(town.includes(physics.MARKS.resize));
});

test('桌面舞台预加载只暴露固定通道，打包清单带着舞台与物理模块', () => {
  const preload = fs.readFileSync(path.join(__dirname, 'tray-stage-preload.cjs'), 'utf8');
  assert.match(preload, /exposeInMainWorld\(\s*'trayStageApi'/);
  assert.doesNotMatch(preload, /ipcRenderer\.(send|invoke)\(\s*[a-zA-Z]/);
  const stageJs = fs.readFileSync(path.join(__dirname, 'tray-stage.js'), 'utf8');
  const stageCss = fs.readFileSync(path.join(__dirname, 'tray-stage.css'), 'utf8');
  assert.match(stageJs, /api\.contextMenu/);
  assert.match(stageJs, /api\.deleteItem/);
  assert.match(stageJs, /e\.key === 'Escape'/);
  assert.match(stageJs, /e\.key === 'Delete'/);
  assert.doesNotMatch(stageCss, /ico-badge/);
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
  for (const file of ['tray-box-physics.cjs', 'tray-stage.html', 'tray-stage.css', 'tray-stage.js', 'tray-stage-fx.js', 'tray-stage-panel.js', 'tray-stage-preload.cjs']) {
    assert.ok(pkg.build.files.includes(file), file);
    assert.ok(fs.existsSync(path.join(__dirname, file)), file);
  }
});

test('未归位时物理保持醒着，收敛或减少动效后休眠', () => {
  const slot = physics.slotCoords(0, 3);
  const world = {
    chaos: 0,
    dragging: false,
    calm: false,
    items: [physics.createItem('a', 0, 3)],
    order: ['a'],
    heldKey: null,
    previewSlot: null,
    area: { width: 280, height: 180 },
    crest: physics.createCrest('办公'),
  };
  world.items[0].x = slot.x + 30;
  const box = { cols: 3, rows: 2 };
  const first = physics.stepWorld(world, box);
  assert.equal(first.active, true);
  let last = first;
  for (let i = 1; i < 400 && last.active; i += 1) last = physics.stepWorld(world, box);
  assert.equal(last.active, false);
  assert.equal(world.items[0].x, slot.x);
  assert.equal(world.items[0].vx, 0);
  world.calm = true;
  world.items[0].x = slot.x + 40;
  world.items[0].vx = 3;
  const calm = physics.stepWorld(world, box);
  assert.equal(calm.active, false);
  assert.deepEqual(calm.bonks, []);
  assert.equal(world.items[0].x, slot.x);
  assert.equal(world.items[0].vx, 0);
});
