const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { create } = require('../assets/looseleaf/language.js');

const read = file => fs.readFileSync(path.join(__dirname, 'handbook', file), 'utf8');

function checkBindings(source, script, html) {
  const ui = create('zh-CN');
  const registered = new Set();
  vm.runInNewContext(source, { NotePair: { add(group, rows) {
    assert.equal(group, 'guide');
    ui.add(group, rows);
    for (const key of Object.keys(rows)) registered.add(key);
  } } });
  ui.validate();
  const code = script.replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(code, /\p{Script=Han}/u, 'guide.js 的展示文字应使用 msg');
  assert.doesNotMatch(html.replace(/<!--[\s\S]*?-->/g, ''), /\p{Script=Han}/u, 'index.html 的展示文字应使用 data-msg');
  const keys = new Set([
    ...Array.from(code.matchAll(/\bmsg\(\s*['"]([\w-]+)['"]/g), m => m[1]),
    ...Array.from(html.matchAll(/data-msg=['"]([^'"]+)['"]/g), m => m[1])
      .flatMap(value => value.split(/\s+/).map(id => {
        assert.ok(id.startsWith('guide.'), id);
        return id.split(':')[0].slice('guide.'.length);
      })),
  ]);
  for (const id of registered) assert.ok(keys.has(id), '未绑定 guide.' + id);
  const params = { bear: 'Bear', ai: 'AI', label: 'Title', rate: 2 };
  for (const key of keys) {
    ui.set('zh-CN');
    const zh = ui.t('guide.' + key, params);
    ui.set('en');
    const en = ui.t('guide.' + key, params);
    assert.notEqual(en, zh, key);
    assert.doesNotMatch(en, /[一-龥]/, key);
  }
}

test('手册两套目录、手动演示和窗口文字有中英两份，参数一致', () => {
  checkBindings(read('words.js'), read('guide.js'), read('index.html'));
});

test('随桌面端打包使用手册，所有英文演示画面都有对应中文画面', () => {
  const files = require('./package.json').build.files;
  assert.ok(files.includes('handbook-window.cjs') && files.includes('handbook/**'));
  const media = path.join(__dirname, 'handbook', 'media');
  const english = fs.readdirSync(path.join(media, 'en'));
  for (const name of ['plan', 'paper', 'cup', 'meeting', 'proposal', 'source', 'month', 'carry', 'quick']) {
    assert.ok(english.includes(name + '.webp'), name);
  }
  for (const name of english) assert.ok(fs.existsSync(path.join(media, name)), name);
});

// 直接读取演示注册表。共用六张角色、手势和工具图，另存五张已停用的目录角标。
const media = path.join(__dirname, 'handbook', 'media');
function checkScenes(script, enFiles = fs.readdirSync(path.join(media, 'en'))) {
  const lists = {};
  for (const name of ['shared', 'localized', 'keySteps', 'guides', 'cards', 'aiCards', 'howCards']) {
    const decl = script.match(new RegExp('  const ' + name + ' =\\s*([^;]+);'));
    assert.ok(decl, '未找到手册声明 ' + name);
    lists[name] = vm.runInNewContext(decl[1], { msg: key => ({ key }), keySteps: lists.keySteps });
  }
  const { shared, localized, guides, aiCards, howCards, cards } = lists;
  assert.equal(shared, 'open closed pet pet-cue tray signs');
  assert.match(script, /assets\(localized, english \? 'media\/en\/' : 'media\/'\)/);
  const images = new Set(shared.split(' '));
  for (const name of localized.split(' ')) {
    assert.ok(!images.has(name), '重复演示图 ' + name);
    images.add(name);
    assert.ok(enFiles.includes(name + '.webp'), '缺少 media/en/' + name + '.webp');
  }
  const retired = ['bear-pencil', 'bear-sitting', 'stamp-bear', 'tape-bear', 'girl'];
  for (const name of retired) assert.ok(!images.has(name));
  assert.deepEqual([...images, ...retired].map(k => k + '.webp').sort(), fs.readdirSync(media).filter(k => k.endsWith('.webp')).sort());
  assert.deepEqual([...enFiles].sort(), localized.split(' ').map(k => k + '.webp').sort());
  assert.equal(cards.length, 8);
  for (const list of [guides, aiCards, howCards]) assert.equal(list.length, cards.length, '目录与场景不对应');
  const ref = name => assert.ok(images.has(name), '未登记演示图 ' + name);
  const translated = value => assert.ok(value && value.key, '场景必须引用译文 ' + value);
  assert.deepEqual(Array.from(aiCards, card => card[0]), ['08:30', '10:00', '12:00', '14:30', '16:40', '17:20', '18:30', '23:00']);
  for (const [, title, pic] of aiCards) {
    translated(title);
    ref(pic);
  }
  for (const [title, first, steps] of guides) {
    translated(title);
    if (first !== 'pocket') ref(first);
    for (const [pic, label, hint] of steps) {
      ref(pic);
      translated(label);
      translated(hint);
    }
  }
  for (const [verb, detail, pic] of howCards) {
    translated(verb);
    translated(detail);
    ref(pic);
  }
  for (const [, name] of script.matchAll(/\b(?:image|change)\('([\w-]+)'/g)) ref(name);
  for (const [, name] of script.matchAll(/\bimages\.(\w+)/g)) ref(name);
  return lists;
}

test('两套目录和手动步骤逐场核对演示图，不允许英文回退到中文图', () => {
  checkScenes(read('guide.js'));
});

test('反白页眉和整排目录用正式平面标识，关窗和演示片头不再挂旧角标', () => {
  const html = read('index.html'), css = read('guide.css');
  assert.match(html, /looseleaf\/brand\.css/);
  assert.match(html, /class="brand-mark" role="img" aria-label="NotePair"[^>]*>\s*<span class="brand-label">\s*<span>Notep<b>AI<\/b>r/);
  assert.match(html, /id="closeGuide"[^>]*>[\s\S]*?<svg/);
  assert.match(css, /\.bear-rack\{display:grid;grid-template-columns:repeat\(4,/);
  assert.match(css, /#closeGuide\{-webkit-app-region:no-drag/);
  assert.doesNotMatch(html + css + read('guide.js'), /db-bear|stamp-bear|bear-sitting|tape-bear|bear-pencil/);
  for (const action of ['pause', 'speed', 'again', 'next', 'back', 'pair']) {
    assert.equal(html.split('data-go="' + action + '"').length, 2);
  }
});

test('口袋、桌面贴和说明共用有熊收回图，折起、展开和更多与实际按钮一致', () => {
  const script = read('guide.js'), css = read('guide.css');
  const town = fs.readFileSync(path.join(__dirname, 'town.js'), 'utf8');
  const icons = vm.runInNewContext('(' + town.match(/const ICONS = (\{[\s\S]*?\n\});/)[1] + ')');
  const signs = vm.runInNewContext(script.slice(script.indexOf('  const noteIcons ='), script.indexOf('  const signs =')) + '\nmark');
  for (const [index, name] of [[0, 'more'], [6, 'fold'], [7, 'unfold'], [36, 'exportImage']]) {
    assert.equal(signs(index).match(/<svg[^>]*>(.*)<\/svg>/)[1], icons[name], name);
  }
  assert.doesNotMatch(script, /msg\('(?:saveSketchPhoto|insertImage)'\)/);
  assert.match(signs(11), /db-sign db-recall/);
  assert.match(signs(25), /--pos:/, '未替换的图标仍引用原图集');
  assert.match(script, /mark\(6\) \+ mark\(0\) \+ mark\(11\)/);
  assert.match(script, /instruction\(11, msg\('clickHead'\), msg\('returnToday'\)\)/);
  assert.match(script, /\[11, msg\('returnNote'\), msg\('returnHint'\)\]/);
  assert.doesNotMatch(script + css + read('words.js'), /db-smallbear|小熊头|little bear head/);
  const asset = '../../assets/looseleaf/you-bear-recall.svg';
  assert.ok(css.includes('url("' + asset + '")'));
  assert.ok(fs.existsSync(path.resolve(__dirname, 'handbook', asset)));
});

// 运行正式控制器。隔离场景绘制，记录焦点、播放时钟和导航目的地。
function controls() {
  const script = read('guide.js');
  const part = (first, end) => script.slice(script.indexOf(first), script.indexOf(end, script.indexOf(first)));
  const nodes = new Map(), root = {}, doc = {}, window = {};
  const el = key => {
    if (!nodes.has(key)) nodes.set(key, {
      setAttribute(k, v) { this[k] = v; },
      classList: { toggle() {} },
      focus() { doc.activeElement = key; },
    });
    return nodes.get(key);
  };
  const events = [];
  const dispatch = vm.runInNewContext(`
    let playing=true, done=false, current=0, rate=1, manual=false, frame, stamp;
    const guides=Array(8);
    window.handbookTour = { start(i, continuous) { events.push(['tour', i, continuous]); } };
    const pause=el('pause'), speedBtn=el('speed'), next=el('next');
    function show(n) { current=n; done=false; playing=true; events.push(['show', manual, n]); setControl(); }
    function catalog(mode) { manual=mode; current=-1; playing=false; done=false; events.push(['home', manual]); }
    function tick() {}
    ${part('  function setControl()', '  function show(')}
    ${part('  function toggle()', '  function interval(')}
    setControl();
    action => {
      if(action==='finish'){ done=true; playing=false; setControl(); }
      else root.onclick({target:{closest: s => s==='button' ? (action==='scene' ? null : {dataset:{go:action}}) : true}});
      return {current,manual,playing,rate};
    }
  `, { root, events, el, window, pen: () => '', msg: k => k, stage: { getAnimations: () => [] },
    document: doc, performance, requestAnimationFrame: () => events.push('start'), cancelAnimationFrame() {},
    shelf: { querySelectorAll: () => Array.from({ length: 8 }, (_, i) => el(i)), querySelector: el } });
  return { dispatch, el, doc, events, menu: window.handbookMenu };
}

test('画面只管暂停与继续，独立倍速不会自行恢复，下一场与重播各自生效', () => {
  const { dispatch, el, events, menu } = controls();
  menu('step', 0);
  events.length = 0;
  assert.equal(dispatch('scene').playing, false);
  assert.equal(el('pause').innerHTML, 'resume');
  assert.equal(dispatch('speed').playing, false);
  assert.equal(el('speed').textContent, '2×');
  assert.equal(events.length, 0);
  assert.equal(dispatch('scene').rate, 2);
  assert.deepEqual(events, ['start']);
  assert.equal(dispatch('speed').rate, 1);
  assert.equal(dispatch('next').current, 1);
  assert.equal(el('#scene-counter').textContent, '02 / 08');
  assert.equal(dispatch('again').current, 1);
  assert.equal(events.length, 3);
});

test('AI 目录区分逐幕播放和连播，自己动手保留桌面贴互跳、手动末场停留和焦点', () => {
  const { dispatch, el, doc, events, menu } = controls();
  menu('ai', 5);
  assert.equal(doc.activeElement, 5);
  for (let i = 0; i < 8; i++) {
    assert.equal(dispatch(String(i)).playing, false);
    assert.deepEqual([...events.pop()], ['tour', i, false]);
  }
  dispatch('start');
  assert.deepEqual([...events.pop()], ['tour', 0, true]);
  menu('step', 3);
  assert.equal(el('#scene-counter').textContent, '04 / 08');
  assert.equal(el('[data-go=pair]').hidden, true);
  dispatch('finish');
  assert.equal(el('[data-go=pair]').hidden, false);
  assert.equal(dispatch('scene').playing, false);
  assert.equal(dispatch('pair').manual, false);
  assert.deepEqual([...events.pop()], ['tour', 2, false]);
  menu('manual');
  assert.equal(dispatch('start').current, 0);
  assert.equal(dispatch('7').manual, true);
  assert.equal(el('next').textContent, 'back');
  assert.equal(dispatch('finish').playing, false);
  assert.equal(el('speed').hidden, true);
  assert.equal(dispatch('next').manual, true);
  assert.equal(doc.activeElement, 7);
  menu('step', 2);
  assert.equal(dispatch('back').manual, true);
  assert.equal(doc.activeElement, 2);
  menu('reset');
  assert.equal(doc.activeElement, 2);
  assert.equal(dispatch('ai').manual, false);
});

test('相纸与照片墙提示同步原位备注，并保留涂鸦板缩放说明', () => {
  const words = read('words.js');
  assert.match(words, /点照片下的备注，改好后点别处保存。只同步这张相纸。涂鸦板图片的备注只在照片墙显示/);
  assert.match(words, /Click a caption and edit it in place\. Click elsewhere to save\. Only that photo card changes\. Sketchboard captions appear only on Photo Wall/);
  assert.match(words, /先点一下板面，右上角的 − 和 ＋ 只缩放内容，外框不动/);
  assert.match(words, /Click the board first\. Use − and \+ at the top right to zoom inside the frame/);
  assert.match(words, /同一张原图只显示一次/);
});

test('抽出涂鸦板的双语提示区分普通滚轮、Ctrl 缩放与左键平移', () => {
  const ui = create('zh-CN');
  vm.runInNewContext(read('words.js'), { NotePair: ui });
  const zh = ui.t('guide.dropSketch');
  ui.set('en');
  const en = ui.t('guide.dropSketch');
  assert.match(zh, /滚轮上下翻看。按住 Ctrl，用滚轮或加减键缩放/);
  assert.match(en, /Scroll to browse\. Hold Ctrl to zoom with the wheel or \+\/−/);
  assert.match(zh, /按住 Ctrl 或空格，用鼠标左键拖动平移/);
  assert.match(en, /Hold Ctrl or Space and left-drag to pan/);
  assert.match(zh, /点百分比或按 Ctrl \+ 0 复原/);
  assert.match(en, /Drag out the pencil for a landscape board/);
  assert.match(en, /Click % or press Ctrl \+ 0 to reset/);
});

test('手册内存负例定位漏译、新场景、未绑定、硬编码及缺失的英文演示图', () => {
  const words = read('words.js'), script = read('guide.js'), html = read('index.html');
  const check = (w, s = script) => checkBindings(w, s, html);
  assert.throws(() => check(words.replace('"Board preview"', '""')), /guide.preview/);
  assert.throws(() => check(words, script + "\nmsg('nextScene2')"), /缺少文案 guide.nextScene2/);
  assert.throws(() => check(words.replace('title: [', "orphan: ['闲置','Unused'], title: [")), /未绑定 guide.orphan/);
  assert.throws(() => check(words, script + "\nlabel.textContent = '忘了翻译'"), /guide.js/);
  assert.throws(() => checkScenes(script.replace("msg('references')", "'New scene'")), /场景必须引用译文/);
  const files = fs.readdirSync(path.join(media, 'en'));
  assert.throws(() => checkScenes(script, files.filter(name => name !== 'loadmap.webp')), /media\/en\/loadmap.webp/);
  check(words);
  checkScenes(script);
});

test('两种语言共用正式桌宠侧袋坐标，纸角交接一次，减少动画时仍能看懂起点与落点', () => {
  const source = read('guide.js');
  const play = source.slice(source.indexOf('  function playPocket()'), source.indexOf('  // 按发生时间'));
  const rect = source.slice(source.indexOf('  function rect('), source.indexOf('  // 桌面与面板'));
  const ramp = source.slice(source.indexOf('  const cap ='), source.indexOf('  function intro()'));
  const css = fs.readFileSync(path.join(__dirname, 'pet.css'), 'utf8');
  const box = css.match(/\.note-cue \{\s*position: absolute; left:(\d+)px; top:(\d+)px; width:(\d+)px; height:(\d+)px/);
  assert.ok(box);
  const [, left, top, w, h] = box.map(Number);
  for (const matches of [true, false]) {
    const parts = Array.from({ length: 5 }, () => ({
      classList: { toggle(name, on) { this[name] = on; } },
      style: { setProperty(k, v) { this[k] = v; } },
    }));
    const [pet, slip, paper, ring] = parts;
    const tick = vm.runInNewContext(ramp + rect + play + '\nms => { elapsed = ms; playPocket(); }',
      { pocket: { t: 0, parts }, elapsed: 0, reduced: { matches }, images: {} });
    const x = node => parseFloat(node.style.left) * 8.1;
    const y = node => parseFloat(node.style.top) * 5.94;
    tick(2500);
    assert.ok(pet.classList['has-slip']);
    assert.equal(Number(slip.style.opacity), 0);
    const px = x(pet) + (left + w / 2) * 4, py = y(pet) + (top + h / 2) * 4;
    assert.ok(Math.abs(x(ring) - px) <= 4 && Math.abs(y(ring) - py) <= 4);
    tick(2810);
    assert.equal(pet.classList['has-slip'], false);
    assert.equal(Number(slip.style.opacity), 1);
    assert.ok(Math.abs(x(slip) + w * 2 - px) <= 4 && Math.abs(y(slip) + h * 2 - py) <= 4);
    tick(5500);
    assert.equal(Number(paper.style.opacity), 1);
    assert.equal(Number(slip.style.opacity), 0);
    tick(9400);
    assert.equal(Number(paper.style.opacity), 0);
  }
});

test('饮品原图只取左侧面板，目录局部和桌面贴不露右侧旧对话', () => {
  const css = read('guide.css');
  const panel = css.match(/#db-window img,#db-story #db-detail img\{[^}]*width:([\d.]+)%;[^}]*left:(-?[\d.]+)%/);
  assert.ok(panel);
  const right = (100 - Number(panel[2])) / Number(panel[1]);
  assert.ok(right > .63 && right < .65);
  for (const selector of ['.drinks span', '.drinks span+span', '.db-memo .db-note', '.db-task .db-note']) {
    const block = css.split('#db-story ' + selector + '{')[1].split('}')[0];
    const pos = Number(block.match(/background(?:-position:|:var\(--pic\) )([\d.]+)%/)[1]) / 100;
    const zoom = Number(block.match(/(?:background-size:|\/ )([\d.]+)%/)[1]) / 100;
    assert.ok(pos + (1 - pos) / zoom < .65, selector);
  }
  assert.match(css, /\.db-wall > img\{inset:0;width:100%;height:100%/);
  assert.match(read('guide.js'), /baseImage !== 'cup'/);
});

test('知识库特写同时留下 12 月 18 日日期、来源和回到原文的按钮', () => {
  const { guides } = checkScenes(read('guide.js'));
  const [, , steps] = guides.find(([title]) => title.key === 'sources');
  const i = steps.findIndex(([pic]) => pic === 'source');
  assert.ok(i >= 0);
  const [pic, , , [x, y], type, [cx, cy, zoom]] = steps[i + 1];
  assert.equal(pic, 'days-past');
  assert.equal(type, 'tap');
  // 正式知识库两种语言都以同一行的纸页图标为目标，右边紧邻撕掉按钮。
  assert.ok(Math.abs(x - 90.57) < 1 && Math.abs(y - 68.48) < 1);
  assert.ok(cx + (29 - cx) * zoom > 0 && cx + (x + 1 - cx) * zoom < 100);
  assert.ok(cy + (y - cy) * zoom > 5 && cy + (y - cy) * zoom < 95);
});

test('并排播放的收尾说明独立滚动，播放结束不会跳过首行或打断阅读', () => {
  const css = read('guide.css'), script = read('guide.js');
  assert.match(css, /\.db-right:has\(\.db-help\)\{[^}]*contain:size/);
  assert.match(css, /#db-lines:has\(\.db-help\)\{[^}]*overflow:auto/);
  const lines = {
    scrollTop: 60, scrollHeight: 420,
    replaceChildren(child) { this.child = child; },
    querySelector(s) { return s === '.db-help' && this.child; },
  };
  const body = (start, end) => script.slice(script.indexOf(start), script.indexOf(end));
  const { explain, draw } = vm.runInNewContext(
    body('  function explain(', '  function cue(') + body('  function draw()', '  function tick(') + '\n({explain, draw})',
    {
      lines, document: { createElement: () => ({}), activeElement: null }, panelInfo: { wall: ['title', [], 'end'] },
      present() {}, moveDesk() {}, playPocket() {}, gesture() {}, setControl() {}, cancelAnimationFrame() {},
      el: () => ({ style: {} }), detail: {}, reduced: { matches: true }, pause: {}, speedBtn: {},
      phase: 0, events: [], elapsed: 100, duration: 100, frame: 0,
    },
  );
  explain('wall');
  assert.equal(lines.scrollTop, 0);
  draw();
  assert.equal(lines.scrollTop, 0);
  lines.scrollTop = 33;
  draw();
  assert.equal(lines.scrollTop, 33);
  lines.replaceChildren(null);
  draw();
  assert.equal(lines.scrollTop, lines.scrollHeight, '普通操作提示追到最后一句');
});
