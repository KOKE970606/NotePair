const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createKeyCount, NOD_AFTER_MS } = require('./keycount.cjs');

function setup(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doubear-keys-'));
  const exe = path.join(dir, 'keycount.exe');
  fs.writeFileSync(exe, '');
  let clock = new Date(2026, 10, 19, 9, 30, 0);
  const presses = [];
  const posts = [];
  const children = [];
  const spawn = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stdout.setEncoding = () => {};
    child.stdin = { end: () => { child.ended = true; } };
    child.kill = () => { child.killed = true; };
    children.push(child);
    return child;
  };
  const noop = () => 0;
  const keys = createKeyCount({
    exe,
    file: path.join(dir, 'keycount.json'),
    serverUrl: 'http://host',
    fetchImpl: async (url, init) => { posts.push({ url, body: JSON.parse(init.body) }); return { ok: extra.ok ?? true }; },
    onPress: (press) => presses.push(press),
    now: () => clock,
    spawn,
    timers: { setInterval: noop, clearInterval: noop, setTimeout: noop, clearTimeout: noop },
  });
  return { dir, keys, presses, posts, children, at: (date) => { clock = date; }, clock: () => clock };
}

test('按小时攒次数；今天的数字是键盘加鼠标；每一批是一颤，停够 8 秒再打字是点头', () => {
  const { keys, presses, children, at, clock } = setup();
  keys.start();
  const line = (text) => children[0].stdout.emit('data', `${text}\n`);
  line('ready');
  assert.deepEqual(presses.at(-1), { total: 0, motion: null, running: true });
  line('3 1');
  assert.deepEqual(presses.at(-1), { total: 4, motion: 'tick', running: true });
  at(new Date(clock().getTime() + NOD_AFTER_MS - 1));
  line('2 0');
  assert.equal(presses.at(-1).motion, 'tick');
  at(new Date(clock().getTime() + NOD_AFTER_MS));
  children[0].stdout.emit('data', '1 0\n0 2');
  children[0].stdout.emit('data', '\n');
  assert.deepEqual(presses.slice(-2).map((p) => [p.total, p.motion]), [[7, 'nod'], [9, 'tick']], '只点鼠标不算重新开始打字');
  at(new Date(2026, 10, 19, 10, 5));
  line('1 0');
  assert.deepEqual(keys._state.days['2026-11-19'], { 9: [6, 3], 10: [1, 0] });
  // 过了零点就是新的一天，数字从头数。
  at(new Date(2026, 10, 20, 0, 1));
  line('2 0');
  assert.equal(presses.at(-1).total, 2);
  assert.equal(keys.status().running, true);
});

test('只交变过的小时；交的是总数；没交上就留着下次再交', async () => {
  const { keys, posts, children } = setup();
  keys.start();
  children[0].stdout.emit('data', 'ready\n5 2\n');
  assert.equal(await keys.sync(), true);
  assert.deepEqual(posts[0].body.rows, [{ date: '2026-11-19', hour: 9, keys: 5, clicks: 2 }]);
  assert.match(posts[0].body.device, /^pc-[a-f0-9]{12}$/);
  assert.equal(posts[0].url, 'http://host/api/notes/keys');
  await keys.sync();
  assert.equal(posts.length, 1, '没变就不交');
  children[0].stdout.emit('data', '1 0\n');
  await keys.sync();
  assert.deepEqual(posts[1].body.rows, [{ date: '2026-11-19', hour: 9, keys: 6, clicks: 2 }]);

  const offline = setup({ ok: false });
  offline.keys.start();
  offline.children[0].stdout.emit('data', 'ready\n4 0\n');
  assert.equal(await offline.keys.sync(), false);
  assert.equal(await offline.keys.sync(), false);
  assert.equal(offline.posts.length, 2, '没交上下次还交');
});

test('退出时关掉小助手、存盘；重开后本机标识和次数都在；小助手不在就不显示数字', async () => {
  const { dir, keys, children, presses } = setup();
  keys.start();
  children[0].stdout.emit('data', 'ready\n2 1\n');
  const device = keys._state.device;
  await keys.stop();
  assert.ok(children[0].ended && children[0].killed);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'keycount.json'), 'utf8'));
  assert.equal(saved.device, device);
  assert.deepEqual(saved.days['2026-11-19'], { 9: [2, 1] });
  assert.ok(!JSON.stringify(saved).match(/vk|key[A-Z]/), '只有次数');

  // 小助手意外退出：数字收起来。
  const other = setup();
  other.keys.start();
  other.children[0].stdout.emit('data', 'ready\n');
  other.children[0].emit('exit', 1);
  assert.equal(other.presses.at(-1).running, false);
  assert.ok(presses.length);

  // 小助手的程序不在：不启动，也不报错。
  fs.rmSync(path.join(other.dir, 'keycount.exe'));
  const missing = createKeyCount({ exe: path.join(other.dir, 'keycount.exe'), file: path.join(other.dir, 'k2.json'), timers: { setInterval: () => 0, clearInterval() {}, setTimeout: () => 0, clearTimeout() {} } });
  missing.start();
  assert.equal(missing.status().running, false);
});

test('旧档位不影响启动时的 50% 熊，保存位置保留语言和面板尺寸', () => {
  const main = fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8');
  const entry = main.slice(main.indexOf('function workAreaForSavedRect'), main.indexOf('function showWork('));
  for (const size of [undefined, 50, 75, 100]) {
    let saved = { x: 30, y: 40, size, language: 'en', town: { width: 960 } };
    const fake = {
      ...require('./pet-size.cjs'), path, __dirname,
      screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1600, height: 900 } }) },
      petStateFile: () => 'test', readJson: () => saved, writeJson: (_, value) => { saved = value; },
      languages: { text: () => 'NotePair' },
      BrowserWindow: class extends EventEmitter {
        constructor(options) { super(); this.bounds = options; }
        isDestroyed() { return false; }
        getBounds() { return this.bounds; }
        loadFile() {}
        setAlwaysOnTop() {}
      },
    };
    const bounds = require('node:vm').runInNewContext(entry + '\nlet petWin; createPet(); savePetPosition(); petWin.getBounds()', fake);
    assert.deepEqual([bounds.x, bounds.y, bounds.width, bounds.height, bounds.resizable], [30, 40, 90, 110, false]);
    assert.deepEqual(JSON.parse(JSON.stringify(saved)), { x: 30, y: 40, language: 'en', town: { width: 960 } });
  }
});

test('计数牌在熊脚下：窗口比熊高出一条，飞回小熊和安装小纸仍对着熊本身', () => {
  const { petHeight, footPx, petPx } = require('./pet-size.cjs');
  assert.equal(petPx, 90);
  assert.equal(footPx(petPx), 20);
  assert.equal(petHeight(petPx), 110);
  const main = fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8');
  assert.doesNotMatch(main, /saved\.size|cyclePetSize|petScale|nextSize/);
  assert.match(main, /width: petPx,\s*height: petHeight\(petPx\)/);
  assert.match(main, /bounds: bearBounds,/);
  assert.match(main, /petBounds: bearBounds,/);
  const pet = fs.readFileSync(path.join(__dirname, 'pet.js'), 'utf8');
  assert.match(pet, /\\u202f/, '三位一空');
});

test('键鼠统计纸：抽屉第二排单独一样；今天、本月各堆一堆手指只写一个数，不分小时、不分天；今年和饮品一样 12 根条', () => {
  const html = fs.readFileSync(path.join(__dirname, 'town.html'), 'utf8');
  const rows = html.slice(html.indexOf('id="toolShelf"')).split('class="shelf-row"');
  assert.match(rows[1], /data-drink="#cfe8f4"/, '第一排是喝的');
  assert.match(rows[2], /id="shelfStats"[\s\S]*id="shelfKeys"/, '第二排是两张统计纸');
  const js = fs.readFileSync(path.join(__dirname, 'town-sheets.js'), 'utf8');
  assert.match(js, /const KEYS_PER_FINGER = \{ day: 100, month: 1000 \}/);
  assert.match(js, /fingerHeapHtml\(rangeKeys\('day'\)/);
  assert.match(js, /fingerHeapHtml\(rangeKeys\('month', month\), KEYS_PER_FINGER\.month, sheetWord\('emptyMonth'\), 'keyFingerGold'\)/, '本月一根一千下，是金手指');
  assert.match(js, /keys \? keyYearHtml\(data, year\)/);
  const sheet = js.slice(js.indexOf('/* ---- 键鼠统计纸的数 ---- */'), js.indexOf('/** 统计纸现在是哪一种'));
  assert.doesNotMatch(sheet, /hours|hour\b|心疼/, '不按小时、不写深夜那句');
  const preload = fs.readFileSync(path.join(__dirname, 'town-preload.cjs'), 'utf8');
  assert.match(preload, /keysStatus: \(\) => ipcRenderer\.invoke\('town:keys-status'\)/);
  const main = fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8');
  assert.match(main, /'town:keys-status', event => \(fromBoard\(event\)/, '只有小镇窗口能问今天的数');
});

test('统计纸放大（11-30）：纸 760 宽、图表 420 高；分页是三张彩色索引贴，字前一个手画小图，没有随机贴纸', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'assets', 'looseleaf', 'theme.css'), 'utf8');
  assert.match(css, /width: min\(760px, calc\(100vw - 40px\)\)/);
  assert.match(css, /#drinkSheet \.sheet-chart \{ min-height: 420px;/);
  assert.match(css, /button\[data-range="month"\] \{ --flag: #f2a98f;/);
  assert.match(css, /button\[data-range="year"\] \{ --flag: #9db9dc;/);
  const html = fs.readFileSync(path.join(__dirname, 'town.html'), 'utf8');
  const nav = html.slice(html.indexOf('class="sheet-range"'), html.indexOf('</nav>', html.indexOf('class="sheet-range"')));
  for (const [range, label] of [['day', '今天'], ['month', '本月'], ['year', '今年']]) {
    assert.match(nav, new RegExp(`data-range="${range}"><svg viewBox="0 0 20 20" aria-hidden="true">[\\s\\S]*?</svg><span data-msg="sheets\\.${range}">${label}</span></button>`), `${label}前面有手画小图`);
  }
  assert.doesNotMatch(nav, /<img|doodle\//, '不用软陶贴纸');
});

test('月历（11-30）：760 宽居中；标题只说一遍月份；手画格线不描框；写过的天有蜡笔底色；月份标签按季节上色', () => {
  const html = fs.readFileSync(path.join(__dirname, 'town.html'), 'utf8');
  assert.match(html, /<div class="book-title"><b><span id="bookMonth"><\/span><small>月<\/small><\/b><i id="bookYear" class="book-year"><\/i><\/div>/);
  assert.doesNotMatch(html, /bookMonthName/, '旁边不再写一遍「11月」');
  const js = fs.readFileSync(path.join(__dirname, 'town-calendar.js'), 'utf8');
  assert.doesNotMatch(js, /bookMonthName/);
  assert.match(js, /const wash = mostColor\(info\.colors\);\n\s*if \(wash\) \{ cell\.classList\.add\('has-wash'\); cell\.style\.setProperty\('--wash', wash\); \}/);
  const css = fs.readFileSync(path.join(__dirname, '..', 'assets', 'looseleaf', 'theme.css'), 'utf8');
  assert.match(css, /#monthBook \{\n\s*--season: #f2a98f;\n\s*position: fixed; z-index: 150; inset: 0; margin: auto;\n\s*width: min\(760px, calc\(100vw - 40px\)\);/);
  assert.match(css, /#monthBook \.book-grid \{ gap: 0; background: url\("data:image\/svg\+xml,/);
  assert.doesNotMatch(css, /box-shadow: inset 0 0 0 1px rgb\(var\(--ll-shade\) \/ \.09\);/, '日格不再描框');
  for (const [months, color] of [['3), :nth-child(4), :nth-child(5', '#9cc5a1'], ['6), :nth-child(7), :nth-child(8', '#f3cf6b'], ['9), :nth-child(10), :nth-child(11', '#f2a98f']]) {
    assert.ok(css.includes(`#monthBook .book-tabs button:is(:nth-child(${months})) { --flag: ${color}; }`), months);
  }
  assert.match(css, /#monthBook \.book-tabs button \{\n\s*--flag: #9db9dc;/, '冬天（12、1、2 月）是蓝');
  // 封面不再是棕色牛皮纸板：跟着翻到的季节换淡色。
  assert.match(js, /book\.dataset\.season = seasonOf\(mm\);/);
  assert.match(css, /background-color: color-mix\(in srgb, var\(--season\) 42%, #fbf6ea\);/);
  for (const [season, color] of [['spring', '#9cc5a1'], ['summer', '#f3cf6b'], ['winter', '#9db9dc']]) {
    assert.ok(css.includes(`#monthBook[data-season="${season}"] { --season: ${color}; }`), season);
  }
  // 封面四季印花：标签下面淡淡三个，冬雪花、秋落叶、春小花、夏小太阳；盖在标签底下。
  assert.match(html, /<div class="book-prints" aria-hidden="true"><\/div>/);
  assert.match(css, /#monthBook \.book-prints \{[^}]*opacity: \.42; \}/);
  for (const season of ['winter', 'spring', 'summer']) assert.ok(css.includes(`#monthBook[data-season="${season}"] .book-prints { background-image: url("data:image/svg+xml,`), season);
  assert.match(css, /#monthBook \.book-tabs \{ position: absolute; z-index: 1;/);
  const seasonOf = new Function(`${js.match(/const seasonOf = [^\n]+/)[0]}; return seasonOf;`)();
  assert.deepEqual([1, 2, 3, 5, 6, 8, 9, 11, 12].map(seasonOf), ['winter', 'winter', 'spring', 'spring', 'summer', 'summer', 'autumn', 'autumn', 'winter']);
});

test('文具里的台历（11-30）：数字跟着画板正在看的那天；过去的一天是铅笔灰', () => {
  const kit = fs.readFileSync(path.join(__dirname, 'town-kit.js'), 'utf8');
  assert.match(kit, /kitDay\.textContent = String\(Number\(\(next\.viewDate \|\| next\.today \|\| ''\)\.slice\(8, 10\)\) \|\| ''\)/);
  const css = fs.readFileSync(path.join(__dirname, '..', 'assets', 'looseleaf', 'theme.css'), 'utf8');
  assert.match(css, /body\.is-history #kitCalendar \.kit-day \{ fill: var\(--ll-pencil\); \}/);
});

test('新抽出的空贴（11-30）：光标在第一行开头，第一行淡淡一句水印，打字就没了', () => {
  const js = fs.readFileSync(path.join(__dirname, 'town.js'), 'utf8');
  assert.match(js, /if \(line && isBlankDraft\(editor\)\) \{\n\s*if \(!line\.firstChild \|\| !line\.textContent\) line\.replaceChildren\(document\.createElement\('br'\)\);\n\s*getSelection\(\)\?\.collapse\(line, 0\);/);
  assert.match(js, /entry\.instance = instance;\n\s*watchBlank\(editor\);/);
  const css = fs.readFileSync(path.join(__dirname, 'town.css'), 'utf8');
  assert.match(css, /\.note \.draft\.is-blank\[contenteditable='true'\] > p\[data-line='0'\]::before \{ content: var\(--writing-hint, ''\); position: absolute;/);
});

test('主进程和桌宠接上计数：只给桌宠发，退出时先停计数', () => {
  const main = fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8');
  assert.match(main, /exe: path\.join\(__dirname, 'keycount', 'keycount\.exe'\)/);
  assert.match(main, /'pet:keys-status', event => \(fromPet\(event\)/);
  assert.match(main, /await keyCount\?\.stop\(\);[\s\S]{0,200}installOnQuit/, '停了计数小助手才安装，不占着文件');
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
  assert.deepEqual(pkg.build.files.filter(name => name.startsWith('keycount/')), ['keycount/keycount.exe'], '只带计数程序');
  const source = fs.readFileSync(path.join(__dirname, 'keycount', 'KeyCount.cs'), 'utf8');
  assert.match(source, /LLKHF_INJECTED/, '软件模拟的按键不算');
  assert.match(source, /!held\[vk\]/, '按住不放的连发不算');
  assert.doesNotMatch(source, /File\.|StreamWriter|vkCode \+|WriteLine\(vk/, '永远不记按的是哪个键');
});

test('统计纸大形象与往月翻页（12-04）：本月 10 万合大钻石手指（8 倍面积、纯上下叠），今天敲爆溢出纸外；饮品本月四种大容器；支持翻往月', () => {
  const js = fs.readFileSync(path.join(__dirname, 'town-sheets.js'), 'utf8');
  assert.match(js, /const KEYS_PER_DIAMOND = 100000;/);
  assert.match(js, /const DIAMOND_RATIO = 2\.85;/, '面积约 8 倍');
  assert.match(js, /symbol === 'keyFingerGold' && total >= KEYS_PER_DIAMOND[\s\S]{0,60}diamondHeapHtml/);
  assert.match(js, /id="keyFingerDiamond"/);
  assert.match(js, /const overflow = symbol === 'keyFinger' && best\.h < 32;/, '今天保持慢堆底线并允许溢出');
  assert.match(js, /const DRINK_BIG = \{\s*water: \{ unit: 20, sym: 'jugWater' \},\s*coffee: \{ unit: 10, sym: 'jugCoffee' \},\s*milk: \{ unit: 10, sym: 'jugMilk' \},\s*tea: \{ unit: 10, sym: 'jugTea' \},/);
  assert.match(js, /prev\.hidden = next\.hidden = sheetRange === 'day';/, '本月和今年显示翻页箭头');
  assert.match(js, /sheetRange === 'month' \? shiftSheetMonth\(-1\) : shiftSheetYear\(-1\)/);

  // 检验键鼠本月大钻石手指重力落堆（186768：地面有大钻石也有金手指，不悬空、无前后遮挡、面积 8 倍）
  const fnSrc = [
    'const KEY_INK = "#7f9fd6";',
    'const KEYS_PER_DIAMOND = 100000;',
    'const DIAMOND_RATIO = 2.85;',
    'const GLINT = "<g";',
    'const DIAMOND_GLINT = "<g";',
    'const fmtKeys = n => String(n);',
    js.match(/function diamondHeapHtml\([\s\S]*?\n\}/)[0],
    'return diamondHeapHtml;',
  ].join('\n');
  const diamondHeapHtml = new Function(fnSrc)();
  const boxOf = s => ({
    left: Number(s.match(/left:([-\d.]+)px/)[1]),
    bottom: Number(s.match(/bottom:([-\d.]+)px/)[1]),
    width: Number(s.match(/width:([-\d.]+)px/)[1]),
    height: Number(s.match(/height:([-\d.]+)px/)[1]),
  });
  for (const [sample, expBig, expGold] of [[186768, 1, 87], [105000, 1, 5], [348200, 3, 49]]) {
    const out = diamondHeapHtml(sample, 1000);
    const svgs = [...out.matchAll(/<svg([^>]*)>/g)].map(m => m[1]);
    const bigs = svgs.filter(s => s.includes('is-big')).map(boxOf);
    const golds = svgs.filter(s => !s.includes('is-big')).map(boxOf);
    assert.equal(bigs.length, expBig, `${sample} 应有 ${expBig} 根大钻石手指`);
    assert.equal(golds.length, expGold, `${sample} 应有 ${expGold} 根金手指`);
    const minGoldBottom = Math.min(...golds.map(g => g.bottom));
    assert.ok(minGoldBottom < 1, `${sample} 应有金手指直接落到地面(${minGoldBottom})，不再整堆悬空`);
    const ratio = bigs[0].height / golds[0].height;
    assert.ok(Math.abs(ratio - 2.85) < 0.01, `线性比应保持 2.85（面积约 8 倍），实得 ${ratio}`);
    for (const b of bigs) for (const g of golds) {
      const overlapX = Math.min(b.left + b.width, g.left + g.width) - Math.max(b.left, g.left);
      const overlapY = Math.min(b.bottom + b.height, g.bottom + g.height) - Math.max(b.bottom, g.bottom);
      assert.ok(overlapX <= 2 || overlapY <= 2, `金手指与大钻石不应前后遮挡: overlap=(${overlapX}, ${overlapY})`);
    }
  }

  // 检验本月翻月跨年逻辑
  const navSrc = [
    'let sheetKind = "keys";',
    'const state = { today: "2026-01-05" };',
    'const anyDrink = () => false;',
    'const keyCache = new Map([["2026", { days: new Map([["2026-01-05", 100]]), years: ["2025", "2026"] }], ["2025", { days: new Map([["2025-11-18", 500], ["2025-12-20", 800]]), years: ["2025", "2026"] }]]);',
    'const sheetCache = new Map();',
    'const yearCache = () => (sheetKind === "keys" ? keyCache : sheetCache);',
    js.match(/function knownYears\(\)[\s\S]*?\n\}/)[0],
    js.match(/function monthsInYear\([\s\S]*?\n\}/)[0],
    'return { knownYears, monthsInYear };',
  ].join('\n');
  const { knownYears, monthsInYear } = new Function(navSrc)();
  assert.deepEqual(knownYears(), ['2025', '2026']);
  assert.deepEqual(monthsInYear('2025'), ['2025-11', '2025-12']);
  assert.deepEqual(monthsInYear('2026'), ['2026-01']);

  const css = fs.readFileSync(path.join(__dirname, '..', 'assets', 'looseleaf', 'theme.css'), 'utf8');
  assert.match(css, /#drinkSheet \.sheet-paper \{[^}]*overflow: visible;/);
  assert.match(css, /@keyframes big-fall/);
});

test('知识库左侧竖排主题和零散小签，右页标题旁盖条数戳，窄窗显示简短条数', () => {
  const html = fs.readFileSync(path.join(__dirname, 'kb.html'), 'utf8');
  assert.match(html, /class="kb-cover"/);
  const js = fs.readFileSync(path.join(__dirname, 'kb.js'), 'utf8');
  assert.doesNotMatch(js, /stamp-bear\.png/);
  assert.match(js, /head\.append\(title, stamp\)/);
  assert.doesNotMatch(js, /攒起来的主题/);
  assert.match(js, /kbWord\('single'\)/);
  assert.match(js, /row\.classList\.toggle\('is-single'/);
  assert.match(js, /kb-page-doodle/);
  const css = fs.readFileSync(path.join(__dirname, 'kb.css'), 'utf8');
  assert.match(css, /\bbody \{ padding: 0;/, '知识库纸面铺满窗口，四周不露底色');
  assert.doesNotMatch(css, /\.kb-cover \{[^}]*box-shadow/);
  assert.match(css, /\.kb-cover \{[^}]*var\(--ll-album-dots\)/);
  assert.match(css, /\.kb-tags \{[^}]*flex-direction: column;[^}]*overflow: hidden auto;/);
  assert.match(css, /\.kb-page \{[^}]*overflow: auto;/);
  const empty = css.match(/\.kb-empty::before\s*\{([^}]+)\}/)?.[1] || '';
  assert.match(empty, /url\("\.\/assets\/bear\/pose\/journal\.png"\)/, '空白页沿用有熊坐读姿态');
  assert.match(empty, /pointer-events: none/, '空白页插画不接管点击');
  assert.doesNotMatch(css, /bear-sitting\.png/, '旧熊只保留为用户贴纸');
  assert.match(html, /ll-imprint kb-page-stamp/);
  assert.match(css, /#kbCompactCount \{ display: inline;/);
  assert.match(css, /\.kb-tagrow\.is-single \.kb-tape/);
  assert.match(css, /\.kb-points > li::before \{[^}]*background: #f1d072;/);
  assert.match(css, /\.kb-points \.kb-sub li::before \{[^}]*background: #769ec9;/);
});

test('知识库的抽屉和拖动预览沿用卡片盒，独立窗口用品牌顶栏', () => {
  const read = name => fs.readFileSync(path.join(__dirname, name), 'utf8');
  assert.match(read('town.html'), /id="shelfKb"[^>]*><img src="kb-lens\.svg"[^>]*draggable="false"/);
  assert.match(read('fx.js'), /kind === 'kb'.*'kb-lens\.svg'/);
  assert.match(read('kb.html'), /class="kb-bar brand-band brand-window"/);
});

test('白熊二维出场：纸洞、变速腾空、落地收身、灰尘和星芒', () => {
  const feel = JSON.parse(fs.readFileSync(path.join(__dirname, 'feel.json'), 'utf8'));
  const fx = fs.readFileSync(path.join(__dirname, 'fx-layer.cjs'), 'utf8');
  for (const key of ['arriveAirMs', 'arriveLandMs', 'arriveSquash']) {
    assert.ok(Number.isFinite(feel.bear[key]), `feel.json bear.${key}`);
    assert.match(fx, new RegExp(`\\b${key}:`), `fx-layer DEFAULT_FEEL.${key}`);
  }
  const main = fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8');
  assert.match(main, /ready-to-show[\s\S]{0,120}petWin\.webContents\.send\('pet:react', 'arrive'\)/);
  assert.match(main, /DOUBEAR_CHECK[\s\S]{0,400}languages\.text\('checkArrival'\)/);
  const { languageMenu } = require('./language-menu.cjs');
  assert.match(languageMenu({ initial: 'zh-CN' }).text('checkArrival'), /再来一遍出场/);
  assert.match(languageMenu({ initial: 'en' }).text('checkArrival'), /Replay entrance/);
  const html = fs.readFileSync(path.join(__dirname, 'pet.html'), 'utf8');
  assert.match(html, /id="bearPortal"/);
  const css = fs.readFileSync(path.join(__dirname, 'pet.css'), 'utf8');
  assert.match(css, /body\.is-arriving \.bear/);
  assert.match(css, /\.bear-portal/);
  assert.doesNotMatch(css, /rotateY|perspective|is-shaking/);
  assert.match(css, /\.mark--dust/);
  assert.match(css, /\.mark--ring/);
  assert.match(css, /\.mark--sparkle/);
  assert.match(css, /\.key-count\.is-pop/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.bear-portal/);
  const pet = fs.readFileSync(path.join(__dirname, 'pet.js'), 'utf8');
  assert.match(pet, /function bearArrive\(/);
  assert.doesNotMatch(pet, /rotateY|perspective|arriveSpins/);
  assert.match(pet, /function endArrive\(/);
  assert.match(pet, /if \(kind === 'arrive'\)/);
  assert.match(pet, /showMark\('dust'/);
  assert.match(pet, /showMark\('ring'/);
  assert.match(pet, /showMark\('sparkle'/);
});
