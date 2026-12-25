const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { create, resolve } = require('../assets/looseleaf/language.js');
const { languageMenu } = require('./language-menu.cjs');
const read = file => fs.readFileSync(path.join(__dirname, file), 'utf8');
const packs = ['board-words.js', 'photo-words.js', 'doodle-words.js', 'tray-words.js', 'kb-words.js',
  '../assets/looseleaf/auth-words.js', '../assets/looseleaf/letter-words.js', '../assets/looseleaf/admin-words.js', 'handbook/words.js',
  'handbook/tour/tour-words.js', 'handbook/tour/photos-words.js', 'handbook/tour/scenes-words.js'];

test('界面按设备选择。系统语言可回退，手动选择优先，参数调换顺序不解释原文', () => {
  assert.equal(resolve('system', 'zh-Hans-CN'), 'zh-CN');
  assert.equal(resolve('system', 'en-US'), 'en');
  assert.equal(resolve('system', 'de'), 'en');
  assert.equal(resolve('zh-CN', 'en-US'), 'zh-CN');
  const ui = create('en');
  ui.add('sample', { entry: ['{name}：{day}', '{day} · {name}'] });
  assert.equal(ui.t('sample.entry', { name: '原文 {day}', day: 'Tue' }), 'Tue · 原文 {day}');
  assert.throws(() => ui.t('sample.entry', {}), /缺少参数/);
  ui.validate();
  ui.add('wrong', { blank: ['保留', ''] });
  assert.equal(ui.t('wrong.blank'), '保留');
  assert.throws(() => ui.validate(), /wrong.blank/);
  const bad = create('zh-CN');
  bad.add('params', { item: ['{name}', '{other}'] });
  assert.throws(() => bad.validate(), /params.item/);
});

test('面板、登录、知识库、照片、模板译文无空项，参数相同，页面声明的编号都有译文', () => {
  const ui = create('zh-CN');
  for (const file of packs) {
    vm.runInNewContext(read(file), { NotePair: ui, window: {} });
  }
  ui.validate();
  const pkg = JSON.parse(read('package.json'));
  assert.ok(pkg.build.files.includes('photo-words.js'), 'build.files 应包含 photo-words.js');
  assert.ok(pkg.build.files.includes('doodle-words.js'), 'build.files 应包含 doodle-words.js');
  assert.ok(pkg.build.files.includes('tray-words.js'), 'build.files 应包含 tray-words.js');
  const words = ['move', 'carry', 'stop', 'tear', 'favorite', 'carried', 'done'];
  assert.deepEqual(words.map(key => ui.t('action.' + key)), ['从这里拖动，移出窗口可放到桌面', '自动带到明天', '不用带到明天', '撕掉', '收藏为模板', '已带去今天', '熊叼去今天啦～']);
  for (const locale of ['en', 'zh-CN']) {
    ui.set(locale);
    for (const id of ['board.app', 'auth.app', 'admin.app', 'kb.brand', 'letter.sender']) {
      assert.equal(ui.t(id), 'NotePair', id);
    }
    for (const id of ['board.bearName', 'auth.bearName', 'admin.bearName', 'guide.bear']) {
      assert.equal(ui.t(id), locale === 'en' ? 'YouBear' : '有熊', id);
    }
    for (const file of ['pet.html', 'town.html', 'photo-wall.html', 'tray-stage.html', 'fx.html', 'kb.html', 'connect.html', '../services/doubear/web/index.html', '../services/doubear/web/admin.html']) {
      const html = read(file);
      assert.doesNotMatch(html, /\bdata-msg\s*=[^>]*\bdata-msg\s*=/);
      for (const [, , list] of html.matchAll(/\bdata-msg\s*=\s*(["'])(.*?)\1/g)) {
        for (const part of list.split(' ')) assert.ok(ui.t(part.split(':')[0]).trim());
      }
    }
  }
  ui.set('en');
  assert.equal(ui.t('board.board'), 'NotePair · Board');
  assert.equal(ui.authError('名字或密码不对', 'loginFailed'), 'Incorrect name or password.');
  assert.equal(ui.t('review.day', { date: 'Dec 1' }), 'Daily digest · Dec 1');
  assert.equal(ui.t('doodle.title'), 'YouBear’s templates');
  for (const file of ['town-review.js', 'town-drinks.js', 'town-sheets.js', 'photo-card.js', 'tray-stage.html', 'tray-stage.js', 'tray-stage-panel.js', 'fx.html', 'fx.js', 'kb.js', 'connect.js', '../services/doubear/web/page.js',
    '../services/doubear/web/desktop-shell.js', '../services/doubear/web/admin.js', 'town-calendar.js', 'handbook/guide.js', 'handbook/index.html',
    'handbook/step-copy.js', 'handbook/wall-step.js',
    ...fs.readdirSync(path.join(__dirname, 'handbook/tour')).filter(name => name.endsWith('.js') && !name.endsWith('-words.js'))
      .map(name => 'handbook/tour/' + name)]) {
    checkVisible(file, read(file));
  }
  const assistCode = read('town-sketch-assist.js')
    .replace("spec.title === '涂鸦板'", '')
    .replace("sheet.title = value || '涂鸦板'", '');
  checkVisible('town-sketch-assist.js', assistCode);
  // 仅保留原有的模板校验错误、日期算法和存储缺省名。
  const cardsCode = read('doodle-cards.js')
    .replace(/throw Error\('(?:暂不支持该模板语言|请提供有效的手账日期|没有找到这个涂鸦板模板|分区数量为 1 到 4|模板改字需要按组件编号提供文字|请用简短的文字改写模板|模板内容不符合涂鸦板格式)'\)/g, '')
    .replace("throw Error('模板里没有可改的文字组件 ' + id)", '')
    .replace("heading.slice(0, 24) : '涂鸦板'", '')
    .replace("1 + '月' + d.getUTCDate() + '日'", '');
  checkVisible('doodle-cards.js', cardsCode);
  // 标签图标按用户原文匹配，保留字用于输入校验。
  const wallCode = read('photo-wall.js')
    .replace('/熊|bear/i.test(name)', '')
    .replace('/配色|颜色|色彩/.test(name)', '').replace('/猫|角色|宠物|动物/.test(name)', '')
    .replace('/插画|画风|设计|绘/.test(name)', '').replace('/山|风景|场景/.test(name)', '')
    .replace("name === '全部'", '');
  checkVisible('photo-wall.js', wallCode);
});

test('公共提示、断线信纸、浮贴与编辑器不得硬编码中文，原始错误必须有返回来源', () => {
  for (const file of ['town-opening.js','town-boot.js','town-kit.js','town-float.js','workspace-window.cjs','pet.js','note-editor.js']) {
    checkVisible(file, read(file));
  }
  const ui = create('zh-CN');
  vm.runInNewContext(read('board-words.js'), { NotePair: ui });
  // 旧图章数据以中文名和图形成对保存，仅允许与词典相符的旧名称。
  const stamps = read('town-stamps.js').replace(/^    (\w+): \['([^']+)',/gm, (_, key, name) => {
    assert.equal(name, ui.t('stamp.' + key));
    return '';
  });
  checkVisible('town-stamps.js', stamps);
  checkVisible('note-editor/block-view.js', read('note-editor/block-view.js').replace("measure.measureText('水')", ''));
  checkVisible('note-editor/write.js', read('note-editor/write.js')
    .replace(/const SLASH_WORDS = \{[\s\S]*?\n  \};/, ''));
  // 带到今天的 409 错误由主机产生，桌面原样转交给已知错误映射。
  const inputs = ['notes-local.cjs','sticky-notes-adapter.cjs','town.cjs','main.cjs','../services/doubear/src/notes.ts'].map(read).join('\n');
  const verify = source => {
    const code = source
      .replace(/^  (?:\[)?'([^'\n]*\p{Script=Han}[^'\n]*)'[,:] '\w+'\]?,\r?$/gmu, (_, key) => {
        assert.ok(inputs.includes(key), '未找到原始错误 ' + key);
        return '';
      })
      .replace('^正文超过 (\\d{1,9}) 字，请缩短后再保存$', '')
      .replace("message === '退出登录失败，请确认主机连接后再试'", '')
      .replace("result?.error === '暂时连不上主机，过一会儿再点'", '');
    checkVisible('town.js', code);
  };
  const source = read('town.js');
  verify(source);
  assert.throws(() => verify(source + "\ntell('漏翻');"), /town.js:\d+/);
  assert.throws(() => verify(source + "\n  ['不存在的错误', 'syncFailed'],"), /未找到原始错误/);
});

test('小熊与托盘只提供一个语言菜单，系统与手动选项都同步实际界面语言', () => {
  let saved, current;
  const menu = languageMenu({
    system: 'zh-CN', initial: 'system',
    save: mode => { saved = mode; }, notify: locale => { current = locale; },
    dialog: { showErrorBox() { assert.fail('不应出错'); } },
  });
  menu.validate();
  assert.equal(menu.entries().length, 1);
  assert.deepEqual(menu.entries()[0].submenu.map(item => item.label), ['跟随系统', '简体中文', 'English']);
  menu.entries()[0].submenu.at(-1).click();
  assert.deepEqual([saved, current, menu.text('open')], ['en', 'en', 'Open Board']);
  menu.entries()[0].submenu[0].click();
  assert.deepEqual([saved, current, menu.locale], ['system', 'zh-CN', 'zh-CN']);
  assert.doesNotMatch(read('main.cjs'), /AI summary language|AI 整理语言|cyclePetSize/);
});

function fakeAttrNode(tag, attrs = {}) {
  const classes = new Set();
  const children = [];
  const listeners = new Map();
  const dataset = {};
  const styleProps = new Map();
  const node = {
    tagName: tag.toUpperCase(),
    dataset,
    hidden: false,
    disabled: false,
    title: '',
    textContent: '',
    _innerHTML: '',
    children,
    classList: {
      add(...names) { for (const n of names) if (n) classes.add(n); },
      remove(...names) { for (const n of names) classes.delete(n); },
      toggle(name, force) {
        const next = force === undefined ? !classes.has(name) : !!force;
        if (next) classes.add(name); else classes.delete(name);
        return next;
      },
      contains(name) { return classes.has(name); },
    },
    style: {
      setProperty(k, v) { styleProps.set(k, v); },
      getPropertyValue(k) { return styleProps.get(k) || ''; },
    },
    attrs: { ...attrs },
    setAttribute(name, value) {
      const s = String(value);
      node.attrs[name] = s;
      if (name === 'title') node.title = s;
      if (name.startsWith('data-')) {
        const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        dataset[camel] = s;
      }
    },
    getAttribute(name) { return Object.hasOwn(node.attrs, name) ? node.attrs[name] : null; },
    getBoundingClientRect() { return { left: 0, top: 0, right: 760, bottom: 420, width: 760, height: 420 }; },
    closest(selector) {
      if (selector === '[data-range]' && node.dataset.range) return node;
      return null;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch(type, event = {}) {
      for (const fn of listeners.get(type) || []) fn({ target: node, ...event });
    },
    append(...nodes) { children.push(...nodes); },
    querySelector(selector) { return node.querySelectorAll(selector)[0] || null; },
    querySelectorAll(selector) {
      if (selector === '.grip') return node._grip ? [node._grip] : [];
      if (selector === '.drink-face') return node._face ? [node._face] : [];
      if (selector === '.drink-sum') return node._sum ? [node._sum] : [];
      if (selector === '.sip') return node._sip ? [node._sip] : [];
      if (selector === 'button.bottle.is-full') return node._bottles || [];
      if (selector === '[data-range]') return node._rangeButtons || [];
      if (selector === 'button.year-toggle') return node._yearToggles || [];
      if (selector === '.sheet-paper') return node._paper ? [node._paper] : [];
      return [];
    },
    get innerHTML() { return node._innerHTML; },
    set innerHTML(html) {
      node._innerHTML = String(html);
      node._sum = null;
      node._sip = null;
      node._bottles = [];
      const sumMatch = node._innerHTML.match(/<span class="drink-sum">([^<]*)<\/span>/);
      if (sumMatch) {
        node._sum = fakeAttrNode('span');
        node._sum.textContent = sumMatch[1];
      }
      const sipMatch = node._innerHTML.match(/<button type="button" class="sip" title="([^"]*)" aria-label="([^"]*)">/);
      if (sipMatch) {
        node._sip = fakeAttrNode('button', { title: sipMatch[1], 'aria-label': sipMatch[2] });
      }
      for (const m of node._innerHTML.matchAll(/<button type="button" class="([^"]*)" data-time="([^"]*)" aria-label="([^"]*)">/g)) {
        const btn = fakeAttrNode('button', { 'data-time': m[2], 'aria-label': m[3] });
        btn.dataset.time = m[2];
        node._bottles.push(btn);
      }
    },
  };
  return node;
}

function loadDrinksAndSheetsContext({ locale = 'zh-CN', floatId = null, today = '2026-01-05', items = [], drinksByYear = {}, keysByYear = {}, keysLocal = 0, hiddenList = [] } = {}) {
  const ui = create(locale);
  vm.runInNewContext(read('board-words.js'), { NotePair: ui });
  const patches = [];
  const hiddenCalls = [];
  const drinkFetches = [];
  const keyFetches = [];
  const rafCalls = [];
  const foldCalls = [];
  const rangeButtons = ['day', 'month', 'year'].map(range => {
    const svg = fakeAttrNode('svg');
    const span = fakeAttrNode('span');
    span.dataset.msg = 'sheets.' + range;
    span.textContent = ui.t('sheets.' + range);
    const btn = fakeAttrNode('button', { 'data-range': range, 'aria-pressed': String(range === 'day') });
    btn.dataset.range = range;
    btn.children.push(svg, span);
    btn._svg = svg;
    btn._span = span;
    return btn;
  });
  const drinkSheet = fakeAttrNode('section', { 'aria-label': ui.t('sheets.drinks') });
  drinkSheet.dataset.msg = 'sheets.drinks:aria-label';
  drinkSheet.hidden = true;
  drinkSheet._rangeButtons = rangeButtons;
  drinkSheet._paper = fakeAttrNode('div');
  const sheetRangeNav = fakeAttrNode('nav', { 'aria-label': ui.t('sheets.range') });
  sheetRangeNav.dataset.msg = 'sheets.range:aria-label';
  const sheetPrev = fakeAttrNode('button', { 'aria-label': ui.t('sheets.prevYear') });
  sheetPrev.dataset.msg = 'sheets.prevYear:aria-label';
  const sheetNext = fakeAttrNode('button', { 'aria-label': ui.t('sheets.nextYear') });
  sheetNext.dataset.msg = 'sheets.nextYear:aria-label';
  const sheetSum = fakeAttrNode('p');
  const sheetChart = fakeAttrNode('div');
  const drinkVeil = fakeAttrNode('div');
  drinkVeil.hidden = true;
  const shelfStats = fakeAttrNode('button');
  shelfStats.hidden = true;
  const shelfKeys = fakeAttrNode('button');
  shelfKeys.hidden = true;
  const elements = { drinkSheet, drinkVeil, shelfStats, shelfKeys, sheetChart, sheetSum, sheetPrev, sheetNext };
  const staticNodes = [drinkSheet, sheetRangeNav, sheetPrev, sheetNext, ...rangeButtons.map(b => b._span)];
  const applyStatic = () => {
    for (const node of staticNodes) {
      for (const part of node.dataset.msg.split(' ')) {
        const [id, attr] = part.split(':');
        if (attr) node.setAttribute(attr, ui.t(id));
        else node.textContent = ui.t(id);
      }
    }
  };
  ui.onChange(applyStatic);
  const state = {
    today,
    viewDate: today,
    editable: true,
    items,
    detached: [],
  };
  const ctx = {
    NotePair: ui,
    Intl,
    Math,
    Date,
    String,
    Number,
    Array,
    Object,
    Map,
    Set,
    Promise,
    JSON,
    RegExp,
    WATER_COLOR: '#cfe8f4',
    COFFEE_COLOR: '#e6d3bf',
    MILK_COLOR: '#f4efe4',
    TEA_COLOR: '#ecd9bd',
    PLAIN_TEA_COLOR: '#d8e9bd',
    PLAIN_TEA_ML: 300,
    DRINK_COLORS: ['#cfe8f4', '#e6d3bf', '#f4efe4', '#ecd9bd', '#d8e9bd'],
    WATER: { cupMl: 200, goal: 10, softFrom: 12 },
    COFFEE_MG: 100,
    TEA_SUGAR_G: 30,
    SUGAR_CUBE_G: 4,
    TAPE_COLORS: [],
    SKETCH_COLOR: '#ffffff',
    floatId,
    noMotion: true,
    kit: null,
    drawer: null,
    state,
    isDrink: item => !!item && ['#cfe8f4', '#e6d3bf', '#f4efe4', '#ecd9bd', '#d8e9bd'].includes(item.color),
    isHistory: () => state.viewDate !== state.today,
    actionWord: (key, params) => ui.t('action.' + key, params),
    dayFormat: (day, options) => new Intl.DateTimeFormat(ui.locale, { timeZone: 'UTC', ...options }).format(day),
    dayLabel: day => new Intl.DateTimeFormat(ui.locale, { timeZone: 'UTC', month: 'short', day: 'numeric' }).format(day),
    matchMedia: () => ({ matches: true }),
    requestAnimationFrame: fn => { rafCalls.push(fn); return rafCalls.length; },
    setTimeout: () => 0,
    performance: { now: () => 0 },
    document: {
      getElementById: id => elements[id] || null,
      addEventListener() {},
      createElement: tag => fakeAttrNode(tag),
      body: { insertAdjacentHTML() {} },
    },
    api: {
      patch: payload => patches.push(payload),
      fold: payload => foldCalls.push(payload),
      drinks: async year => {
        drinkFetches.push(year);
        return drinksByYear[year] || { days: [], years: Object.keys(drinksByYear).sort() };
      },
      keys: async year => {
        keyFetches.push(year);
        return keysByYear[year] || { days: [], years: Object.keys(keysByYear).sort() };
      },
      keysStatus: async () => ({ total: keysLocal }),
      hiddenDrinks: async next => {
        hiddenCalls.push(next);
        if (Array.isArray(next)) { hiddenList = [...next]; return hiddenList; }
        return [...hiddenList];
      },
    },
  };
  vm.createContext(ctx);
  vm.runInContext(read('town-drinks.js'), ctx);
  vm.runInContext(read('town-sheets.js'), ctx);
  const helpers = vm.runInContext('({ drinkOf, drinkName, drinkWord, renderDrink, drinkStat, openDrinkSheet, fillDrinkSheet, shiftSheetMonth, toggleDrink })', ctx);
  Object.assign(ctx, helpers);
  return {
    ui, ctx, state, elements, rangeButtons, patches, hiddenCalls, drinkFetches, keyFetches, rafCalls, foldCalls,
    makeDrinkNode(item) {
      const node = fakeAttrNode('section');
      const grip = fakeAttrNode('div');
      const face = fakeAttrNode('div');
      const drink = ctx.drinkOf(item);
      const name = ctx.drinkName(drink);
      grip.setAttribute('aria-label', ctx.drinkWord('move', { name }));
      if (!floatId) grip.title = ctx.actionWord('move');
      face.setAttribute('role', 'group');
      face.setAttribute('aria-label', name);
      node._grip = grip;
      node._face = face;
      return node;
    },
  };
}

test('饮品条双语：五种饮品 0/1/2/多杯单复数、换算与咖啡豆/方糖数量保持不变', () => {
  const env = loadDrinksAndSheetsContext({ locale: 'zh-CN' });
  const cases = [
    ['water', '#cfe8f4', 0, [], null, null],
    ['water', '#cfe8f4', 1, ['08:00'], ['1 瓶', '0.2L'], ['1 bottle', '0.2L']],
    ['water', '#cfe8f4', 2, ['08:00', '09:00'], ['2 瓶', '0.4L'], ['2 bottles', '0.4L']],
    ['water', '#cfe8f4', 5, ['08:00', '09:00', '10:00', '11:00', '12:00'], ['5 瓶', '1L'], ['5 bottles', '1L']],
    ['water', '#cfe8f4', 20, Array.from({ length: 20 }, (_, i) => `08:${String(i).padStart(2, '0')}`), ['20 瓶', '4L'], ['20 bottles', '4L']],
    ['coffee', '#e6d3bf', 1, ['09:00'], ['1 杯', '约 100mg 咖啡因'], ['1 cup', '≈ 100 mg caffeine']],
    ['coffee', '#e6d3bf', 2, ['09:00', '14:00'], ['2 杯', '约 200mg 咖啡因'], ['2 cups', '≈ 200 mg caffeine']],
    ['coffee', '#e6d3bf', 10, Array.from({ length: 10 }, () => '09:00'), ['10 杯', '约 1g 咖啡因'], ['10 cups', '≈ 1 g caffeine']],
    ['coffee', '#e6d3bf', 12, Array.from({ length: 12 }, () => '09:00'), ['12 杯', '约 1.2g 咖啡因'], ['12 cups', '≈ 1.2 g caffeine']],
    ['milk', '#f4efe4', 1, ['08:30'], ['1 杯', ''], ['1 cup', '']],
    ['milk', '#f4efe4', 2, ['08:30', '21:00'], ['2 杯', ''], ['2 cups', '']],
    ['tea', '#ecd9bd', 1, ['15:00'], ['1 杯', '约 30g 糖'], ['1 cup', '≈ 30 g sugar']],
    ['tea', '#ecd9bd', 34, Array.from({ length: 34 }, () => '15:00'), ['34 杯', '约 1kg 糖'], ['34 cups', '≈ 1 kg sugar']],
    ['tea', '#ecd9bd', 40, Array.from({ length: 40 }, () => '15:00'), ['40 杯', '约 1.2kg 糖'], ['40 cups', '≈ 1.2 kg sugar']],
    ['plaintea', '#d8e9bd', 0, [], null, null],
    ['plaintea', '#d8e9bd', 1, ['07:20'], ['1 杯', '0.3L'], ['1 cup', '0.3L']],
    ['plaintea', '#d8e9bd', 2, ['07:20', '09:12'], ['2 杯', '0.6L'], ['2 cups', '0.6L']],
    ['plaintea', '#d8e9bd', 10, Array.from({ length: 10 }, () => '08:30'), ['10 杯', '3L'], ['10 cups', '3L']],
  ];
  for (const [key, color, n, times, zhStat, enStat] of cases) {
    const item = { id: `${key}-${n}`, color, day: env.state.today, body: times.join('\n') };
    const node = env.makeDrinkNode(item);
    env.ui.set('zh-CN');
    env.ctx.renderDrink(item, node);
    if (key === 'plaintea') {
      assert.equal((node._face.innerHTML.match(/<span class="bottle cup-plaintea"/g) || []).length, 1, '只留一个下一杯的空位');
      assert.match(node._face.innerHTML, /喝一杯茶（300 mL）/);
      assert.doesNotMatch(node._face.innerHTML, /drink-pile|is-soft|奶茶/);
    }
    if (n === 0) {
      assert.equal(node._face._sum, null, `${key} 0 杯不显示总结/引导`);
      assert.equal((node._face.innerHTML.match(/drink-pile/g) || []).length, 0);
      continue;
    }
    const drink = env.ctx.drinkOf(item);
    assert.deepEqual([...env.ctx.drinkStat(drink, n)], zhStat, `${key} ${n} 中文统计`);
    const zhPileCount = (node._face.innerHTML.match(/<i(?: class="[^"]*")?><\/i>/g) || []).length;
    env.ui.set('en');
    env.ctx.renderDrink(item, node);
    assert.deepEqual([...env.ctx.drinkStat(drink, n)], enStat, `${key} ${n} 英文统计`);
    const enPileCount = (node._face.innerHTML.match(/<i(?: class="[^"]*")?><\/i>/g) || []).length;
    assert.equal(enPileCount, zhPileCount, `${key} ${n} 豆子/方糖数量不变`);
    if (key === 'coffee') assert.equal(node._face._sum.textContent, `≈ ${n * 100} mg`);
    if (key === 'tea') assert.equal(node._face._sum.textContent, `≈ ${n * 30} g sugar`);
    if (key === 'plaintea') assert.equal(node._face._sum.textContent, enStat[1]);
    if (key === 'milk') assert.equal(node._face._sum.textContent, `${n} ${n === 1 ? 'cup' : 'cups'}`);
    if (key === 'water') assert.equal(node._face._sum.textContent, `${(n * 0.2).toFixed(1).replace(/\.0$/, '')}L`);
  }
});

test('喝茶沿用原 milk 的杯数与时间，切换语言不改记录，奶茶仍单独统计', () => {
  const item = { id: 'test-cup', color: '#f4efe4', day: '2026-01-05', body: '08:15\n11:20' };
  const env = loadDrinksAndSheetsContext({ locale: 'zh-CN', items: [item] });
  const node = env.makeDrinkNode(item);
  env.ctx.renderDrink(item, node);
  assert.equal(env.ctx.drinkOf(item).key, 'milk');
  assert.equal(node._face.getAttribute('aria-label'), '喝茶');
  assert.equal(node._face._sip.title, '喝一杯茶');
  assert.equal(node._face._sum.textContent, '2 杯');
  assert.equal(node._face._bottles[1].dataset.time, '11:20');
  assert.equal(env.ctx.drinkName(env.ctx.drinkOf({ color: '#ecd9bd' })), '奶茶');
  env.ui.set('en');
  env.ctx.renderDrink(item, node);
  assert.equal(node._face.getAttribute('aria-label'), 'Tea');
  assert.equal(node._face._sip.title, 'Log a cup of tea');
  assert.equal(env.ctx.drinkName(env.ctx.drinkOf({ color: '#ecd9bd' })), 'Milk tea');
  assert.equal(item.body, '08:15\n11:20');
  assert.equal(env.patches.length, 0);
});

test('饮品条往返切换：不重写 DOM/不重放动画/不触发写入，历史与占位仍不可喝', () => {
  const item = { id: 'coffee-1', color: '#e6d3bf', day: '2026-01-05', body: '09:15\n14:20' };
  const env = loadDrinksAndSheetsContext({ locale: 'zh-CN', items: [item] });
  const node = env.makeDrinkNode(item);
  env.ctx.renderDrink(item, node);
  const sipRef = node._face._sip;
  const bottleRef = node._face._bottles[0];
  const initialHtml = node._face.innerHTML;
  assert.equal(node._face._sum.textContent, '约 200mg');
  assert.equal(bottleRef.getAttribute('aria-label'), '第 1 杯，09:15');
  assert.equal(node._grip.getAttribute('aria-label'), '移动咖啡一排');

  env.ui.set('en');
  env.ctx.renderDrink(item, node);
  assert.equal(node._face._sip, sipRef, '保留喝按钮节点与键盘焦点');
  assert.equal(node._face._bottles[0], bottleRef, '保留已喝杯子按钮节点与键盘焦点');
  assert.equal(node._face.innerHTML, initialHtml, '不重写 innerHTML、不重放新杯或豆子动画');
  assert.equal(node._face._sum.textContent, '≈ 200 mg');
  assert.equal(node._face._sip.getAttribute('aria-label'), 'Log a cup of coffee');
  assert.equal(node._face._sip.title, 'Log a cup of coffee');
  assert.equal(node._face._bottles[0].dataset.time, '09:15');
  assert.equal(node._face._bottles[0].getAttribute('aria-label'), 'Cup 1, 09:15');
  assert.equal(node._face._bottles[1].getAttribute('aria-label'), 'Cup 2, 14:20');
  assert.equal(node._grip.getAttribute('aria-label'), 'Move Coffee row');
  assert.equal(node._face.getAttribute('aria-label'), 'Coffee');

  env.ui.set('zh-CN');
  env.ctx.renderDrink(item, node);
  assert.equal(node._face._sum.textContent, '约 200mg');
  assert.equal(node._face._bottles[0].getAttribute('aria-label'), '第 1 杯，09:15');
  assert.equal(node._face._sip.getAttribute('aria-label'), '喝一杯咖啡');
  assert.equal(node._grip.getAttribute('aria-label'), '移动咖啡一排');
  assert.equal(item.body, '09:15\n14:20');
  assert.equal(env.patches.length, 0);

  // 桌面浮条切换语言后重新测宽
  const floatEnv = loadDrinksAndSheetsContext({ locale: 'zh-CN', floatId: item.id, items: [item] });
  const floatNode = floatEnv.makeDrinkNode(item);
  floatEnv.ctx.renderDrink(item, floatNode);
  const rafBefore = floatEnv.rafCalls.length;
  floatEnv.ui.set('en');
  floatEnv.ctx.renderDrink(item, floatNode);
  assert.equal(floatEnv.rafCalls.length, rafBefore + 1);
  assert.equal(floatNode._grip.title, '', '桌面浮条不挂小镇拖出提示');

  // 历史日期和桌面占位状态仍不可喝，切换语言仍更新文案
  const histEnv = loadDrinksAndSheetsContext({ locale: 'zh-CN', items: [item] });
  histEnv.state.viewDate = '2026-01-04';
  const histNode = histEnv.makeDrinkNode(item);
  histEnv.ctx.renderDrink(item, histNode);
  assert.equal(histNode.classList.contains('is-closed'), true);
  assert.equal(histNode._face._sip, null);
  histEnv.ui.set('en');
  histEnv.ctx.renderDrink(item, histNode);
  assert.equal(histNode._face._sum.textContent, '≈ 200 mg');
  assert.equal(histNode._face._bottles[0].getAttribute('aria-label'), 'Cup 1, 09:15');

  const detachedEnv = loadDrinksAndSheetsContext({ locale: 'zh-CN', items: [item] });
  detachedEnv.state.detached = [item.id];
  const detachedNode = detachedEnv.makeDrinkNode(item);
  detachedEnv.ctx.renderDrink(item, detachedNode);
  assert.equal(detachedNode.classList.contains('is-closed'), true);
  assert.equal(detachedNode._face._sip, null);
});

test('饮品与键鼠统计纸双语：日/月/年、空态、跨年翻月、隐藏恢复与切换保持状态', async () => {
  const drinksByYear = {
    '2026': {
      years: ['2025', '2026'],
      days: [{ date: '2026-01-02', water: 20, coffee: 10, milk: 10, tea: 10, plaintea: 9 }],
    },
    '2025': {
      years: ['2025', '2026'],
      days: [{ date: '2025-12-20', water: 2, coffee: 1, milk: 0, tea: 0 }],
    },
  };
  const keysByYear = {
    '2026': {
      years: ['2025', '2026'],
      days: [{ date: '2026-01-02', keys: 120000, clicks: 5000 }],
    },
    '2025': {
      years: ['2025', '2026'],
      days: [{ date: '2025-12-20', keys: 800, clicks: 200 }],
    },
  };
  const env = loadDrinksAndSheetsContext({
    locale: 'zh-CN',
    today: '2026-01-05',
    items: [{ id: 'w1', color: '#cfe8f4', day: '2026-01-05', body: '09:00' },
      { id: 't1', color: '#d8e9bd', day: '2026-01-05', body: '09:06' }],
    drinksByYear,
    keysByYear,
    keysLocal: 1500,
    hiddenList: ['milk'],
  });
  const { drinkSheet, sheetPrev, sheetNext, sheetSum, sheetChart } = env.elements;

  // 打开饮品统计纸（日）
  await env.ctx.openDrinkSheet({ clientX: 0, clientY: 0 }, 'drinks');
  assert.equal(drinkSheet.getAttribute('aria-label'), '饮品统计');
  assert.equal(sheetSum.textContent, '1月5日');
  assert.match(sheetChart.innerHTML, /1 瓶/);
  assert.match(sheetChart.innerHTML, /0\.2L/);
  assert.match(sheetChart.innerHTML, /0\.3L/);
  assert.equal(env.rangeButtons[0]._svg.tagName, 'SVG');

  // 切本月 -> 跨年翻到 2025-12 -> 切语言为英文，确认留在 2025-12、不重拉缓存
  drinkSheet.dispatch('click', { target: env.rangeButtons[1] });
  assert.match(sheetChart.innerHTML, /jugWater/, '本月满 20 瓶使用大桶装水');
  assert.match(sheetChart.innerHTML, /jugCoffee/, '本月满 10 杯使用大咖啡壶');
  assert.match(sheetChart.innerHTML, /jugMilk/, '本月满 10 杯茶使用茶壶');
  assert.match(sheetChart.innerHTML, /jugTea/, '本月满 10 杯使用分享桶奶茶');
  assert.match(sheetChart.innerHTML, /jugPlainTea/, '本月九杯加今天一杯，画成一壶茶');
  assert.match(sheetChart.innerHTML, /<small>3L<\/small>/);
  await env.ctx.shiftSheetMonth(-1);
  assert.equal(sheetSum.textContent, '2025年12月');
  assert.equal(sheetPrev.disabled, true);
  assert.equal(sheetNext.disabled, false);
  const fetchesBefore = env.drinkFetches.length;

  env.ui.set('en');
  assert.equal(drinkSheet.getAttribute('aria-label'), 'Drink stats');
  assert.deepEqual(env.rangeButtons.map(b => b._span.textContent), ['Today', 'Month', 'Year']);
  assert.equal(env.rangeButtons[1].getAttribute('aria-pressed'), 'true');
  assert.equal(sheetSum.textContent, 'Dec 2025');
  assert.equal(sheetPrev.getAttribute('aria-label'), 'Previous month');
  assert.equal(sheetNext.getAttribute('aria-label'), 'Next month');
  assert.equal(sheetPrev.disabled, true);
  assert.equal(sheetNext.disabled, false);
  assert.match(sheetChart.innerHTML, /2 bottles/);
  assert.match(sheetChart.innerHTML, /1 cup/);
  assert.match(sheetChart.innerHTML, /≈ 100 mg caffeine/);
  assert.doesNotMatch(sheetChart.innerHTML, /[\u4e00-\u9fff]/);
  assert.equal(env.drinkFetches.length, fetchesBefore, '切换语言不清缓存、不重拉数据');

  // 饮品年度：验证隐藏态（milk 已隐藏）、恢复与零残留异语
  drinkSheet.dispatch('click', { target: env.rangeButtons[2] });
  assert.equal(sheetSum.textContent, '2026');
  assert.match(sheetChart.innerHTML, /aria-label="Show Tea"/);
  assert.match(sheetChart.innerHTML, /aria-label="Hide Water"/);
  assert.match(sheetChart.innerHTML, /<small>Total<\/small>/);
  assert.match(sheetChart.innerHTML, /aria-label="January, Water, 21 bottles"/);
  assert.match(sheetChart.innerHTML, /aria-label="January, Tea, 10 cups"/);
  assert.match(sheetChart.innerHTML, /aria-label="January, Milk tea, 10 cups"/);
  assert.equal(sheetPrev.getAttribute('aria-label'), 'Previous year');
  assert.equal(sheetNext.getAttribute('aria-label'), 'Next year');
  assert.doesNotMatch(sheetChart.innerHTML, /[\u4e00-\u9fff]/);

  // 恢复 milk -> 切回简中
  env.ctx.toggleDrink('milk');
  assert.match(sheetChart.innerHTML, /aria-label="Hide Tea"/);
  assert.match(sheetChart.innerHTML, /aria-label="January, Tea, 10 cups"/);
  assert.match(sheetChart.innerHTML, /aria-label="January, Milk tea, 10 cups"/);
  env.ui.set('zh-CN');
  assert.match(sheetChart.innerHTML, /aria-label="先把喝茶藏起来"/);
  assert.match(sheetChart.innerHTML, /<small>全年<\/small>/);
  assert.match(sheetChart.innerHTML, /aria-label="1月 喝水 21 瓶"/);

  // 键鼠统计纸：日/月（含钻石手指）/年与切换保持 kind
  drinkSheet.hidden = true;
  await env.ctx.openDrinkSheet({ clientX: 0, clientY: 0 }, 'keys');
  env.ui.set('en');
  assert.equal(drinkSheet.getAttribute('aria-label'), 'Keyboard and mouse stats', '动态 kind 覆盖静态 data-msg');
  assert.equal(sheetSum.textContent, 'Jan 5');
  assert.match(sheetChart.innerHTML, /1 500/);
  drinkSheet.dispatch('click', { target: env.rangeButtons[1] });
  assert.match(sheetChart.innerHTML, /keyFingerDiamond/, '本月满 10 万使用大钻石手指');
  assert.match(sheetChart.innerHTML, /126 500/);
  drinkSheet.dispatch('click', { target: env.rangeButtons[2] });
  assert.match(sheetChart.innerHTML, /aria-label="Keyboard and mouse"/);
  assert.match(sheetChart.innerHTML, /<small>Total<\/small>/);
  assert.match(sheetChart.innerHTML, /aria-label="January, 126 500"/);
  assert.doesNotMatch(sheetChart.innerHTML, /[\u4e00-\u9fff]/);

  // 空态：日/月/年
  const emptyEnv = loadDrinksAndSheetsContext({ locale: 'en', today: '2026-01-05', items: [], drinksByYear: { '2026': { days: [], years: [] } } });
  await emptyEnv.ctx.openDrinkSheet({ clientX: 0, clientY: 0 }, 'drinks');
  assert.match(emptyEnv.elements.sheetChart.innerHTML, /No records today/);
  emptyEnv.elements.drinkSheet.dispatch('click', { target: emptyEnv.rangeButtons[1] });
  assert.match(emptyEnv.elements.sheetChart.innerHTML, /No records this month/);
  emptyEnv.elements.drinkSheet.dispatch('click', { target: emptyEnv.rangeButtons[2] });
  assert.match(emptyEnv.elements.sheetChart.innerHTML, /No records in 2026/);
  emptyEnv.ui.set('zh-CN');
  assert.match(emptyEnv.elements.sheetChart.innerHTML, /2026年还没有记录/);
});

test('面板独立相纸双语：photo-card 独立运行、切换语言不重建输入框、不丢中文草稿且不重读原图', async () => {
  const { makeCardContent, decoratePhoto } = await import('./photo-card.js');
  const ui = create('en');
  vm.runInNewContext(read('board-words.js'), { NotePair: ui });
  vm.runInNewContext(read('photo-words.js'), { NotePair: ui });

  // 旧 daisy 记录不画雏菊贴花
  const daisyKids = [];
  decoratePhoto({ append: el => daisyKids.push(el) }, { frame: 'daisy' });
  assert.equal(daisyKids.length, 0);

  // 模拟独立相纸节点与 localizePhotoNode + renderPhoto 同样式快路径
  const dateInput = fakeAttrNode('input');
  const captionInput = fakeAttrNode('textarea');
  const photoImage = fakeAttrNode('img');
  const grip = fakeAttrNode('div');
  const handles = {
    '.resize.resize-x': fakeAttrNode('button'),
    '.resize.resize-y': fakeAttrNode('button'),
    '.resize.resize': fakeAttrNode('button'),
    '.photo-rotate': fakeAttrNode('button'),
  };
  const face = fakeAttrNode('div');
  face.dataset.style = JSON.stringify(['sage-tape', 'top', 1]);
  const node = fakeAttrNode('section');
  node.dataset.photoLocale = 'en';
  const map = {
    '.grip': grip,
    '.photo-image': photoImage,
    '.polaroid__date': dateInput,
    '.polaroid__caption': captionInput,
    ...handles,
  };
  node.querySelector = sel => map[sel] || null;
  face.querySelector = sel => map[sel] || null;

  // 在无全局 NotePair 的情况下也应可独立生成（回退英文）
  const prevNotePair = globalThis.NotePair;
  const prevDocument = globalThis.document;
  try {
    delete globalThis.NotePair;
    const created = [];
    globalThis.document = {
      createElement: tag => {
        const el = fakeAttrNode(tag);
        created.push(el);
        return el;
      },
    };
    const root = fakeAttrNode('div');
    makeCardContent(root, { frame: 'sage-tape', labelDate: '2026-12-21', labelText: '雨后的花市' }, () => 'blob://x', () => {}, () => {});
    const createdDate = created.find(el => el.className === 'polaroid__date');
    const createdCap = created.find(el => el.className === 'polaroid__caption');
    assert.equal(createdDate.getAttribute('aria-label'), 'Photo date');
    assert.equal(createdCap.getAttribute('aria-label'), 'Photo caption');
    assert.equal(createdCap.placeholder, 'Caption');
    assert.equal(createdCap.value, '雨后的花市');
  } finally {
    globalThis.NotePair = prevNotePair;
    globalThis.document = prevDocument;
  }

  // 验证 town.js 的 localizePhotoNode 与 PHOTO_UPLOAD_ERRORS
  const townSrc = read('town.js');
  const snippet = townSrc.slice(
    townSrc.indexOf('const photoWord ='),
    townSrc.indexOf('if (typeof NotePair !== \'undefined\' && NotePair.onChange)'),
  );
  const helpers = vm.runInNewContext(
    `${snippet}\n({ localizePhotoNode, photoUploadError })`,
    { NotePair: ui, actionWord: (k, p) => ui.t('action.' + k, p) },
  );

  captionInput.value = '雨后的花市';
  helpers.localizePhotoNode(node);
  assert.equal(grip.title, 'Move photo');
  assert.equal(handles['.photo-rotate'].title, 'Rotate photo');
  assert.equal(photoImage.alt, 'Photo');
  assert.equal(dateInput.getAttribute('aria-label'), 'Photo date');
  assert.equal(captionInput.getAttribute('aria-label'), 'Photo caption');
  assert.equal(captionInput.placeholder, 'Caption');
  assert.equal(captionInput.value, '雨后的花市');
  assert.equal(helpers.photoUploadError('图片超过 8 MB'), 'This image is over 8 MB and wasn’t added.');
  assert.equal(helpers.photoUploadError('未知原因'), 'Couldn’t add photo. Try again later.');

  // 切回简中：输入框仍为原引用，中文草稿不变，样式键不含语言
  ui.set('zh-CN');
  helpers.localizePhotoNode(node);
  assert.equal(grip.title, '拖动相纸');
  assert.equal(handles['.photo-rotate'].title, '旋转相纸');
  assert.equal(photoImage.alt, '独立相纸');
  assert.equal(dateInput.getAttribute('aria-label'), '照片日期');
  assert.equal(captionInput.getAttribute('aria-label'), '照片备注');
  assert.equal(captionInput.placeholder, '备注');
  assert.equal(captionInput.value, '雨后的花市');
  assert.equal(face.dataset.style, JSON.stringify(['sage-tape', 'top', 1]));
});

test('统计纸切语言时保留当前按钮、浮出的数字与图形，正常翻页仍可重绘', () => {
  const { ctx } = loadDrinksAndSheetsContext();
  const bubble = { textContent: '2 瓶' };
  function bar(count, label) {
    const item = fakeAttrNode('button', { class: 'year-bar', 'aria-label': label });
    item.setAttribute('data-count', count);
    item.hasAttribute = name => Object.hasOwn(item.attrs, name);
    item.matches = () => false;
    item.querySelector = () => bubble;
    return item;
  }
  const focused = bar('2 瓶', '1月 喝水 2 瓶');
  const next = bar('2 bottles', 'January, Water, 2 bottles');
  const chart = { querySelectorAll: () => [focused] };
  ctx.document.createElement = () => ({ querySelectorAll: () => [next] });
  assert.equal(ctx.translateSheetChart(chart, '<button></button>'), true);
  assert.equal(focused.getAttribute('aria-label'), 'January, Water, 2 bottles');
  assert.equal(focused.dataset.count, '2 bottles');
  assert.equal(bubble.textContent, '2 bottles');
  ctx.document.createElement = () => ({ querySelectorAll: () => [] });
  assert.equal(ctx.translateSheetChart(chart, ''), false);
});

test('矮窗口的杯子命中框随统计纸缩放，换回正常高度后恢复', () => {
  const { ctx } = loadDrinksAndSheetsContext();
  const cup = { style: { left: '20px', bottom: '40px', width: '25px', height: '50px' } };
  const pile = { left: 10, bottom: 300 };
  const coords = scale => {
    const { left, top, right, bottom } = ctx.strumRect(cup, pile, scale);
    return [left, top, right, bottom];
  };
  assert.deepEqual(coords(.8), [26, 228, 46, 268]);
  assert.deepEqual(coords(1), [30, 210, 55, 260]);
});

test('涂鸦与贴纸只保留兼容字段、上传文件名与实际错误输入，动态编号有双语译文', () => {
  const ui = create('zh-CN');
  const { groups, register } = require('./doodle-words.js');
  register(ui);
  ui.validate();
  const inputs = ['town.cjs', 'notes-local.cjs', 'sticky-notes-adapter.cjs'].map(read).join('\n');
  for (const [file, group, getter] of [
    ['town-sketch.js', 'sketchTools', 'sketchWord'], ['town-stickers.js', 'stickers', 'stickerWord'],
  ]) {
    let code = read(file).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    // 只放行主进程或本机适配器中确实存在的输入字符串，映射目标仍须有译文。
    code = code.replace(/^\s*'([^'\n]*[\u4e00-\u9fff][^'\n]*)': '(\w+)',\s*$/gm, (_, message, key) => {
      assert.ok(inputs.includes("'" + message + "'"), message);
      assert.ok(groups[group][key], key);
      return '';
    });
    if (group === 'sketchTools') {
      code = code
        .replace(/title === '涂鸦板' \|\| title === '草图纸'/g, '') // 旧默认标题，只用于识别
        .replace(/title: '涂鸦板'|parsed.title.trim\(\) !== '草图纸'|slice\(0, 24\) : '涂鸦板'/g, '') // 解析空板
        .replace(/sheet.title \|\| '涂鸦板'|sheet.title = '涂鸦板'|raw \|\| '涂鸦板'/g, '') // 序列化、删除示例与清空标题
        .replace(/'涂鸦板\.' \+ header\[1\]\.slice\(6\)/g, ''); // 图片上传默认文件名
    }
    assert.doesNotMatch(code, /[\u4e00-\u9fff]/, file);
    for (const [, key] of code.matchAll(new RegExp(getter + "\\('([\\w]+)'\\)", 'g'))) assert.ok(groups[group][key], key);
    for (const locale of ['zh-CN', 'en']) {
      ui.set(locale);
      for (const key of Object.keys(groups[group])) {
        const value = ui.t(group + '.' + key, { group: 'Friday', percent: 125, name: 'Friday.png' });
        if (key === 'zoomHint') assert.match(value, /125%/);
        if (locale === 'en') assert.doesNotMatch(value, /[\u4e00-\u9fff]/, key);
      }
    }
  }
  for (const [prefix, count] of Object.entries({ ink: 6, textColor: 7, fill: 7, ribbon: 6, rim: 7 })) {
    const group = prefix === 'rim' ? 'stickers' : 'sketchTools';
    for (let i = 0; i < count; i++) assert.ok(ui.t(group + '.' + prefix + i));
  }
});

// 预先枚举代码目录，只找语言包文件。构建产物、依赖和本地资料不是源文件。
function findPacks(dir = '.') {
  const files = [];
  for (const entry of fs.readdirSync(path.join(__dirname, dir), { withFileTypes: true })) {
    const file = (dir === '.' ? '' : dir + '/') + entry.name;
    if (entry.isDirectory() && !['node_modules', 'dist', 'build', '.local', 'vendor'].includes(entry.name))
      files.push(...findPacks(file));
    if (entry.isFile() && /(?:^|-)words\.[cm]?js$/.test(entry.name)) files.push(file);
  }
  return files;
}
function checkPacks(files) {
  for (const file of files) assert.ok(packs.includes(file), '新语言包尚未接入检查 ' + file);
  assert.deepEqual(files.sort(), [...packs].sort());
}

function checkVisible(file, source) {
  // 保留引号内的 URL 和其后的文案，只跳过注释。
  const code = source.replace(/(['"\x60])(?:\\.|(?!\1)[^\\\n])*\1|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,
    match => match.startsWith('/') ? match.replace(/[^\n]/g, ' ') : match);
  code.split('\n').forEach((line, i) => assert.doesNotMatch(line, /\p{Script=Han}/u,
    file + ':' + (i + 1) + ' 的新增文案应放入语言包'));
}

// JS 对象中重名行会静默覆盖。用源文件行键与实际注册的行键逐项核销，允许不同组同名。
function collect(file, source, ui) {
  const groups = {};
  if (file === 'language-menu.cjs') {
    const block = source.match(/ui\.add\('menu', \{[\s\S]*?\n  \}\);/);
    assert.ok(block, file);
    source = block[0];
  }
  const declared = [...source.matchAll(/(?:^|[,{])\s*['"]?([\w-]+)['"]?\s*:\s*\[/gm)].map(m => m[1]);
  const NotePair = { add(group, rows) {
    ui.add(group, rows);
    groups[group] = rows;
    for (const key of Object.keys(rows)) {
      const index = declared.indexOf(key);
      assert.ok(index >= 0, file + ' 找不到行声明 ' + group + '.' + key);
      declared.splice(index, 1);
    }
  } };
  vm.runInNewContext(source, { NotePair, ui: NotePair, window: {} }, { filename: file });
  assert.ok(Object.keys(groups).length, file + ' 没有注册文案');
  assert.equal(declared.length, 0, file + ' 重复或未注册的行 ' + declared.join(', '));
  ui.validate();
  return groups;
}

test('枚举桌面、共享资源及网页登录的语言包，校验源文件重复键和注册行', () => {
  const files = [...findPacks(), ...findPacks('../assets/looseleaf'), ...findPacks('../services/doubear/web')];
  checkPacks(files);
  const ui = create('en');
  for (const file of [...packs, 'language-menu.cjs']) collect(file, read(file), ui);
  assert.throws(() => checkPacks([...files, 'new-words.js']), /新语言包.*new-words.js/);
});

test('语言包内存负例能识别缺列、空白、同组覆盖、参数漂移和新增中文', () => {
  const file = 'board-words.js', source = read(file);
  const verify = text => collect(file, text, create('zh-CN'));
  for (const [row, error] of [
    ["newRow: ['文字']", /board.newRow/],
    ["newRow: ['文字','  ']", /board.newRow/],
    ["newRow: ['{name}','{other}']", /board.newRow/],
    ["app: ['重复','Duplicate']", /重复.*app/],
  ]) assert.throws(() => verify(source.replace('app: [', row + ', app: [')), error);
  assert.throws(() => verify(source + "\nNotePair.add('board', { app: ['重复','Duplicate'] });"), /重复文案 board.app/);
  const script = read('town-review.js');
  assert.throws(() => checkVisible('town-review.js', script + '\nel.title = "https://example.invalid/硬编码";'), /town-review.js:\d+/);
  checkVisible('town-review.js', script);
  verify(source);
});

// 按每个文案组的实际消费者检索字面编号。拼接编号从本机枚举及模板生成器取值。
const consumers = {
  tour: 'handbook/tour/player.js',
  photos: 'handbook/tour/chat.js handbook/tour/photos.js',
  scenes: 'handbook/tour/story.js handbook/tour/art.js handbook/tour/day.js handbook/tour/desk.js',
  admin: '../services/doubear/web/admin.js ../services/doubear/web/admin.html ../assets/looseleaf/admin-words.js public-edition.cjs',
  board: 'town.html town.js town-paper-clipboard.js town-opening.js town-boot.js town-calendar.js town-kit.js town-review.js town-float.js letter-stack.js pet.html',
  letter: '../assets/looseleaf/letter.js letter-stack.js',
  review: 'town-review.js town.html town.js',
  action: 'town.html town.js town-sketch.js town-float.js town-boot.js',
  slip: 'note-editor/write.js town.js town.html town-float.js pet.js board-words.js',
  stamp: 'town-stamps.js town-calendar.js',
  drinks: 'town-drinks.js town-sheets.js',
  sheets: 'town-sheets.js town.html',
  kb: 'kb.js kb.html',
  photo: 'photo-card.js town.js town.html town-boot.js photo-wall.js photo-wall.html',
  photoWall: 'photo-wall.html photo-wall.js photo-window.cjs',
  photoNative: 'photo-window.cjs town.cjs pen-photo.cjs',
  doodle: 'town-sketch.js town-sketch-assist.js town.js town.cjs town.html',
  stickers: 'town-stickers.js town-sketch.js town.js',
  sketchTools: 'town-sketch.js town.js town.cjs town.html',
  drawerPull: 'fx.js fx.html',
  tray: 'tray-stage-panel.js tray-stage.js tray-stage.html desktop-tray.cjs tray-copy.cjs',
  menu: 'main.cjs language-menu.cjs workspace-window.cjs',
  notice: 'town.js town-boot.js town-kit.js town-drinks.js town-float.js pet.js',
  block: 'note-editor/write.js note-editor/block-view.js',
  trayNotice: 'desktop-tray.cjs',
  auth: 'connect.html connect.js ../services/doubear/web/index.html ../services/doubear/web/page.js ../services/doubear/web/desktop-shell.js ../assets/looseleaf/auth-words.js',
};

function dynamicIds() {
  const ids = new Set();
  const add = (group, names) => {
    for (const key of names) ids.add(group + '.' + key);
  };
  const { TRAY_COLORS, TRAY_ICONS } = require('./tray-store.cjs');
  add('trayIcon', TRAY_ICONS);
  add('trayColor', TRAY_COLORS);
  add('trayDefault', TRAY_ICONS);
  const { noticeId, groups } = require('./tray-words.js');
  for (const row of Object.values(groups.trayNotice)) ids.add(noticeId(row[0]));
  ids.add(noticeId(''));
  const words = require('./doodle-words.js');
  const window = { DoodleTemplates: require('./doodle-templates.js') };
  vm.runInNewContext(read('doodle-cards.js'), { window, DoodleWords: {
    locales: words.locales,
    text(locale, id, params) {
      ids.add(id);
      return words.text(locale, id, params);
    },
  } });
  for (const { kind } of window.DoodleCards.catalog)
    for (const n of [1, 2, 3, 4]) window.DoodleCards.makeCard({ kind, n, day: '2026-12-21', locale: 'en' });
  for (const [group, prefix, start, end] of [
    ['action', 'color', 0, 12], ['doodle', 'layoutGrid', 1, 4], ['stickers', 'rim', 0, 6],
    ['sketchTools', 'ink', 0, 5], ['sketchTools', 'textColor', 0, 6], ['sketchTools', 'ribbon', 0, 5], ['sketchTools', 'fill', 0, 6],
  ]) {
    for (let i = start; i <= end; i++) ids.add(group + '.' + prefix + i);
  }
  for (const name of require('./doodle-templates.js').stickerArt)
    ids.add('stickers.art_' + name.replaceAll('-', '_'));
  add('review', JSON.parse(read('town-review.js').match(/const PAST_WORDS = (\[.*\])/)[1]).map(k => k + 'Past'));
  add('slip', ['checkOn', 'olOn', 'ulOn', 'headOn', 'tapeOn', 'starOn', 'priOn']);
  add('stamp', ['sun', 'cloud', 'rain', 'snow', 'wind', 'great', 'good', 'okay', 'low', 'bad']);
  for (const suffix of ['One', 'Many']) {
    add('drinks', ['cup' + suffix, 'bottle' + suffix]);
    add('photoWall', ['photoCount', 'tagDialogTitle', 'tagsPartialFailed', 'deleted'].map(k => k + suffix));
  }
  add('drinks', ['bottleAt', 'cupAt']);
  return ids;
}

function unused(groups) {
  const dynamic = dynamicIds();
  const missing = [];
  for (const [group, rows] of Object.entries(groups)) {
    const files = consumers[group] || '';
    const code = files.split(' ').filter(Boolean).map(read).join('\n')
      .replace(/^\s*\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
    // 按钮图标名与 action 的旧编号重名，只认实际的调用。
    const pattern = group === 'action' ? /\bactionWord\(\s*['"]([\w-]+)['"]/g : /['"]([\w-]+)['"]/g;
    const literal = new Set(Array.from(code.matchAll(pattern), m => m[1]));
    for (const key of Object.keys(rows)) {
      const id = group + '.' + key;
      if (dynamic.has(id) || literal.has(key) || new RegExp('\\b' + group + '\\.' + key + '\\b').test(code)) continue;
      missing.push(id);
    }
  }
  return missing.sort();
}

test('来信两端的脚本与词包逐条对应，缺译、缺参数、漏绑或写死中文都报错', () => {
  const file = '../assets/looseleaf/letter-words.js';
  const ui = create('en');
  const { letter } = collect(file, read(file), ui);
  const ids = new Set();
  for (const script of consumers.letter.split(' ')) {
    const code = read(script);
    checkVisible(script, code);
    assert.throws(() => checkVisible(script, code + "\nnode.textContent = '寄出';"), /新增文案/);
    for (const [, key] of code.matchAll(/['"]letter\.(\w+)['"]/g)) ids.add(key);
  }
  assert.deepEqual([...ids].sort(), Object.keys(letter).sort());
  for (const [key, pair] of Object.entries(letter)) {
    const id = 'letter.' + key;
    for (const [, param] of pair[0].matchAll(/\{(\w+)\}/g))
      assert.throws(() => ui.t(id), { message: '文案缺少参数 ' + id + '.' + param });
  }
  for (const row of ["['{label}', '']", "['{label}', '{name}']"])
    assert.throws(() => collect(file, "NotePair.add('letter', { open: " + row + " });", create('en')), /letter\.open/);
  assert.deepEqual(unused({ letter: { ...letter, unboundLetter: ['漏绑', 'Unbound'] } }), ['letter.unboundLetter']);
});

test('管理页校验覆盖正文、属性、脚本、样式、参数和未使用编号', () => {
  const web = '../services/doubear/web/admin';
  const file = '../assets/looseleaf/admin-words.js';
  const source = read(file);
  const ui = create('en');
  const { admin } = collect(file, source, ui);
  assert.throws(() => checkPage(web + '.html', read(web + '.html').replace(' data-msg="admin.address"', '')), /缺少绑定/);
  assert.throws(() => checkPage(web + '.html', read(web + '.html').replace(' data-msg="admin.seriesPh:placeholder"', '')), /缺少绑定/);
  assert.throws(() => checkVisible(web + '.js', read(web + '.js') + "\nmsg(out, '没保存上');"), /新增文案/);
  assert.throws(() => checkStyles(web + '.css', read(web + '.css').replace('attr(data-empty)', '"还没有信。"')), /样式文案/);
  assert.throws(() => collect(file, source.replace('HTTP {code}', 'HTTP {status}'), create('en')), /admin.listHttp/);
  assert.throws(() => collect(file, source.replace("'Admin center'", "''"), create('en')), /admin.center/);
  assert.deepEqual(unused({ admin: { ...admin, unboundAdmin: ['漏绑', 'Unbound'] } }), ['admin.unboundAdmin']);
  for (const [key, pair] of Object.entries(admin)) {
    const params = Object.fromEntries([...pair[0].matchAll(/\{(\w+)\}/g)].map(m => [m[1], 'test']));
    for (const slot of Object.keys(params)) {
      const partial = { ...params };
      delete partial[slot];
      assert.throws(() => ui.t('admin.' + key, partial), { message: '文案缺少参数 admin.' + key + '.' + slot });
    }
  }
});

test('现有语言包逐组反查使用处，新增未绑定词条必须报告', () => {
  const groups = {}, ui = create('zh-CN');
  // 手册单独按 msg 和 data-msg 做双向精确检查。
  for (const file of [...packs, 'language-menu.cjs']) Object.assign(groups, collect(file, read(file), ui));
  delete groups.guide;
  // 接手时已存在且无直接引用的旧词条，限这些具体编号。重新绑定或下线时同步移出。
  const legacy = ['action.close', 'action.expand', 'action.fold', 'board.app', 'photo.rotationLabel'];
  assert.deepEqual(unused(groups), legacy);
  groups.board.newUnbound = ['未使用', 'Unused'];
  assert.deepEqual(unused(groups), [...legacy, 'board.newUnbound'].sort());
});

// 已迁移页面里的简中首屏占位必须有对应绑定。下列具体片段由脚本按运行状态重写。
const dynamicHtml = {
  '../services/doubear/web/admin.html': [],
  'town.html': [
    'id="dayWeather" aria-label="今天的天气"', 'id="dayMood" aria-label="今天的心情"',
    'id="exit" title="登录"><span class="bar-text">登录</span>',
    'id="bookMonth"></span><small>月</small>',
    'class="book-week" aria-hidden="true"><i>一</i><i>二</i><i>三</i><i>四</i><i>五</i><i>六</i><i>日</i>',
    'id="dailyReviewTitle">每日整理',
  ],
  'photo-wall.html': ['id="hint">正在翻相纸…', 'id="label"><span>贴标签</span>', 'class="save">贴好了'],
  '../services/doubear/web/index.html': ['id="authHint">登录后回到手账', 'id="authSubmit">登录'],
  'kb.html': [], 'connect.html': [], 'pet.html': [],
};

function checkPage(file, html) {
  let source = html.replace(/<!--[\s\S]*?-->/g, '');
  for (const part of dynamicHtml[file]) source = source.replace(part, part.replace(/\p{Script=Han}/gu, ''));
  for (const [whole, tag, text] of source.matchAll(/<([^>]+)>([^<]*)/g)) {
    const binding = /\bdata-msg\s*=\s*(["'])(.*?)\1/.exec(tag);
    const slots = new Set(binding ? binding[2].split(/\s+/).map(k => k.split(':')[1] || 'text') : []);
    const label = file + ' 缺少绑定 ' + whole.slice(0, 120);
    if (/\p{Script=Han}/u.test(text)) assert.ok(slots.has('text'), label);
    for (const [, attr, , value] of tag.matchAll(/([\w-]+)\s*=\s*(["'])(.*?)\2/g)) {
      if (/\p{Script=Han}/u.test(value)) assert.ok(slots.has(attr), label);
    }
  }
}

test('已迁移页面的汉字正文与属性各有绑定，不能借用同一标签的其他绑定', () => {
  for (const file of Object.keys(dynamicHtml)) checkPage(file, read(file));
  for (const html of ['<button>漏译</button>', '<span data-msg="kb.title" title="漏译"></span>', "<span aria-label = '漏译'></span>"])
    assert.throws(() => checkPage('kb.html', html), /kb.html 缺少绑定/);
});

// 伪元素生成的文字不经过页面的 data-msg 扫描。检查第一方样式及文案变量。
function checkStyles(file, css) {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, part => part.replace(/[^\n]/g, ' '));
  for (const match of source.matchAll(/(?:^|[;{])\s*(?:content|--[\w-]+)\s*:\s*([^;}]+)/gim)) {
    const value = match[1].replace(/url\([^)]*\)/gi, '');
    assert.doesNotMatch(value, /\p{Script=Han}/u, file + ':' + source.slice(0, match.index + match[0].length).split('\n').length + ' 样式文案应来自语言包');
  }
}

test('历史日期、书写提示和其他样式生成的文字随语言切换', () => {
  checkStyles('admin.css', read('../services/doubear/web/admin.css'));
  for (const dir of ['.', 'handbook', 'handbook/tour', 'note-editor', '../assets/looseleaf']) {
    for (const name of fs.readdirSync(path.join(__dirname, dir))) {
      if (name.endsWith('.css')) checkStyles(dir + '/' + name, read(dir + '/' + name));
    }
  }
  for (const rule of ['content:"过去的一天"', '--label: "历史"', 'content:var(--hint, "写点什么")'])
    assert.throws(() => checkStyles('sample.css', '.date::after{' + rule + '}'), /sample.css:1/);
  const ui = create('zh-CN');
  vm.runInNewContext(read('board-words.js'), { NotePair: ui });
  assert.match(read('town.html'), /class="day-month" data-msg="board.pastDay:data-history"/);
  assert.match(read('../assets/looseleaf/theme.css'), /body\.is-history[^{]*\.day-month::after\s*\{[^}]*attr\(data-history\)/);
  for (const [lang, past] of [['zh-CN', '过去的一天'], ['en', 'Past day']]) {
    ui.set(lang);
    assert.equal(ui.t('board.pastDay'), past);
    assert.ok(ui.t('board.prompt').trim());
  }
});
