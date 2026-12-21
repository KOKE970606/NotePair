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
  const params = { bear: 'Bear', codex: 'Codex', label: 'Title', rate: 2 };
  for (const key of keys) {
    ui.set('zh-CN');
    const zh = ui.t('guide.' + key, params);
    ui.set('en');
    const en = ui.t('guide.' + key, params);
    assert.notEqual(en, zh, key);
    assert.doesNotMatch(en, /[一-龥]/, key);
  }
}

test('使用手册的目录、场景和窗口文字有中英两份，参数一致', () => {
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

// 直接读取演示注册表。只允许这十一个无语言差异的形象、手势、抽屉及图标资源共用。
const media = path.join(__dirname, 'handbook', 'media');
function checkScenes(script, enFiles = fs.readdirSync(path.join(media, 'en'))) {
  const lists = {};
  for (const name of ['shared', 'localized', 'stories', 'keySteps', 'guides', 'deckPos', 'aiCards', 'howCards']) {
    const decl = script.match(new RegExp('  const ' + name + ' =\\s*([^;]+);'));
    assert.ok(decl, '未找到手册声明 ' + name);
    lists[name] = vm.runInNewContext(decl[1], { msg: key => ({ key }), keySteps: lists.keySteps });
  }
  const { shared, localized, stories, guides, aiCards, howCards, deckPos } = lists;
  assert.equal(shared, 'bear-pencil bear-sitting stamp-bear tape-bear open closed pet pet-cue girl tray signs');
  assert.match(script, /assets\(localized, english \? 'media\/en\/' : 'media\/'\)/);
  const images = new Set(shared.split(' '));
  for (const name of localized.split(' ')) {
    assert.ok(!images.has(name), '重复演示图 ' + name);
    images.add(name);
    assert.ok(enFiles.includes(name + '.webp'), '缺少 media/en/' + name + '.webp');
  }
  assert.deepEqual([...images].map(k => k + '.webp').sort(), fs.readdirSync(media).filter(k => k.endsWith('.webp')).sort());
  assert.deepEqual([...enFiles].sort(), localized.split(' ').map(k => k + '.webp').sort());
  for (const list of [stories, guides, aiCards, howCards]) assert.equal(list.length, deckPos.length, '目录与场景不对应');
  const ref = name => assert.ok(images.has(name), '未登记演示图 ' + name);
  const translated = value => assert.ok(value && value.key, '场景必须引用译文 ' + value);
  for (const [, title, first, steps] of stories) {
    translated(title);
    ref(first);
    for (const [ask, action, reply] of steps) {
      translated(ask);
      translated(reply);
      if (!['out', 'shut', 'ai-history'].includes(action)) ref(action);
    }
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
  for (const [pic] of aiCards) ref(pic);
  for (const [verb, detail, pic, pet] of howCards) {
    translated(verb);
    translated(detail);
    ref(pic);
    ref(pet);
  }
  for (const [, name] of script.matchAll(/\b(?:image|change)\('([\w-]+)'/g)) ref(name);
  for (const [, name] of script.matchAll(/\bimages\.(\w+)/g)) ref(name);
}

test('两套目录、对白和手动步骤逐场核对演示图，不允许英文回退到中文图', () => {
  checkScenes(read('guide.js'));
});

test('手册内存负例定位漏译、新场景、未绑定、硬编码及缺失的英文演示图', () => {
  const words = read('words.js'), script = read('guide.js'), html = read('index.html');
  const check = (w, s = script) => checkBindings(w, s, html);
  assert.throws(() => check(words.replace('"Board preview"', '""')), /guide.preview/);
  assert.throws(() => check(words, script.replace("msg('plan')", "msg('nextScene2')")), /缺少文案 guide.nextScene2/);
  assert.throws(() => check(words.replace('title: [', "orphan: ['闲置','Unused'], title: [")), /未绑定 guide.orphan/);
  assert.throws(() => check(words, script + "\nlabel.textContent = '忘了翻译'"), /guide.js/);
  assert.throws(() => checkScenes(script.replace("msg('planAsk')", "'New scene'")), /场景必须引用译文/);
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
