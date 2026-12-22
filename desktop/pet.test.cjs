const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { petPx, petHeight } = require('./pet-size.cjs');
const read = file => fs.readFileSync(path.join(__dirname, file), 'utf8');
const feel = require('./feel.json');

// 在隔离页面替身里执行完整渲染脚本。定时器和动画仅在测试显式推进时运行。
function setup() {
  const nodes = {}, handlers = {}, events = [], timers = new Map(), raf = new Map(), motions = [];
  let now = 1000, id = 0;
  const listen = { addEventListener(type, fn) { this[type] = fn; } };
  const preference = { ...listen, matches: false };
  function element() {
    const classes = new Set();
    return {
      ...listen, children: [], dataset: {}, hidden: false, textContent: '',
      setAttribute(key, value) { this[key] = value; },
      classList: {
        add(...names) { names.forEach(n => classes.add(n)); },
        remove(...names) { names.forEach(n => classes.delete(n)); },
        toggle(n, on) { if (on) classes.add(n); else classes.delete(n); },
        contains: n => classes.has(n),
      },
      style: {
        setProperty(name, value) { this[name] = value; },
        removeProperty(name) { delete this[name]; },
      },
      setPointerCapture() {},
      getBoundingClientRect: () => ({ left: 50, top: 41, width: 14, height: 12 }),
      offsetWidth: 14, offsetHeight: 12,
      insertAdjacentHTML(where, html) {
        const mark = element();
        mark.classList.add(html.match(/mark--[a-z]+/)[0]);
        mark.remove = () => { this.children = this.children.filter(child => child !== mark); };
        this.children.push(mark);
        this.lastElementChild = mark;
      },
      animate(frames, options) {
        const gate = Promise.withResolvers();
        const motion = {
          frames, options, playState: 'running', finished: gate.promise,
          cancel() { this.playState = 'idle'; gate.reject(new Error('中断')); },
          finish() { this.playState = 'finished'; gate.resolve(); this.onfinish?.(); },
        };
        motion.finished.catch(() => {});
        motions.push(motion);
        return motion;
      },
    };
  }
  const document = { ...listen, body: element(), getElementById: name => nodes[name] ??= element() };
  const window = { ...listen, screenX: 20, screenY: 50, doubear: {
    onReact: f => handlers.react = f, onKeys: f => handlers.keys = f, onClearSelection: f => handlers.clear = f,
    onCueColor: f => handlers.color = f, feel: async () => feel, select() {},
    onUpdate: f => handlers.update = f, installUpdate: () => events.push('install'),
    noteStart: p => events.push(p), noteEnd: () => events.push('end'),
    dragStart() {}, dragEnd: v => events.push(v),
  } };
  const context = vm.createContext({
    document, window, matchMedia: () => preference,
    NotePair: require('../assets/looseleaf/language.js').create('zh-CN'),
    performance: { now: () => now },
    getComputedStyle: () => ({ getPropertyValue: () => '-7' }),
    setTimeout(fn, ms) { timers.set(++id, { fn, ms }); return id; }, clearTimeout: i => timers.delete(i),
    requestAnimationFrame(fn) { raf.set(++id, fn); return id; }, cancelAnimationFrame: i => raf.delete(i),
  });
  vm.runInContext(read('board-words.js'), context);
  vm.runInContext(read('pet.js'), context);
  nodes.bear.className = 'bear stand';
  nodes.noteCue.hidden = true;
  const run = code => vm.runInContext(code, context);
  return {
    nodes, handlers, events, motions, document, window, preference, raf, run,
    frame(ms) {
      now += ms;
      const pending = [...raf.values()];
      raf.clear();
      for (const fn of pending) fn(now);
    },
    timer(ms) {
      const [key, timer] = [...timers].find(([, t]) => t.ms === ms) || [];
      assert.ok(timer, '定时器 ' + ms);
      timers.delete(key); timer.fn();
    },
  };
}
const pointer = { pointerId: 3, button: 0, screenX: 101, screenY: 202, preventDefault() {}, stopPropagation() {} };

test('正式桌宠只用两张二维原画，正式打包包含两者，保留 90 × 110 窗口', () => {
  assert.equal(petPx, 90);
  assert.equal(petHeight(petPx), 110);
  const css = read('pet.css'), html = read('pet.html');
  const { files, extraResources } = require('./package.json').build;
  for (const [src, w, h] of [['../assets/looseleaf/board-bear-poses.png', 1983, 793], ['assets/bear/pose/journal.png', 1254, 1254]]) {
    assert.ok(html.includes(src), src);
    const image = fs.readFileSync(path.join(__dirname, src));
    assert.deepEqual([image.readUInt32BE(16), image.readUInt32BE(20)], [w, h]);
  }
  assert.ok(files.includes('assets/**'));
  assert.ok(extraResources.some(o => o.from === '../assets/looseleaf' && o.to === 'assets/looseleaf'));
  assert.doesNotMatch(html + read('pet.js') + css, /assets\/pet\.png|back-peek|bear\/face|rotateY|perspective/);
  assert.match(css, /transform-origin:\s*45px 81px/);
  for (const pose of ['stand', 'cue', 'read', 'back', 'peek']) assert.ok(css.includes('.bear.' + pose + ' .pose-' + pose));
});

test('有熊的更新包裹切换语言保留安装状态，失败退回后不会重复安装', () => {
  const { nodes, handlers, events, run } = setup();
  const ready = { phase: 'ready', version: '1.2.3' };
  handlers.update(ready);
  nodes.parcel.click(pointer);
  assert.equal(nodes.parcel['aria-label'], '正在安装新版 1.2.3');
  run("NotePair.set('en')");
  assert.equal(nodes.parcel.dataset.phase, 'installing');
  assert.equal(nodes.parcel['aria-label'], 'Installing version 1.2.3');
  handlers.update(ready);
  assert.equal(nodes.parcel['aria-label'], 'Install version 1.2.3');
  assert.ok(nodes.parcel.classList.contains('is-nope'));
  run("NotePair.set('zh-CN')");
  assert.equal(nodes.parcel['aria-label'], '新版 1.2.3，点开换上');
  assert.deepEqual(events, ['install']);
});

test('原画只在加载时补线和缩放，五种姿态切换与出场不重复绘图', () => {
  const { document, window, nodes, handlers, run } = setup();
  const draws = [];
  document.createElement = tag => {
    assert.equal(tag, 'canvas');
    const ctx = {
      beginPath() {}, rect() {}, clip() {}, clearRect() {},
      drawImage(source) { draws.push([source, this.globalCompositeOperation, this.imageSmoothingQuality]); },
    };
    return { getContext: () => ctx };
  };
  const stand = document.getElementById('standArt'), journal = document.getElementById('journalArt');
  Object.assign(stand, { naturalWidth: 1983, naturalHeight: 793 });
  Object.assign(journal, { naturalWidth: 1254, naturalHeight: 1254 });
  nodes.bear.append = (...layers) => nodes.bear.children.push(...layers);
  window.load();
  const poses = nodes.bear.children;
  assert.deepEqual(poses.map(c => c.className), ['pose-stand', 'pose-cue', 'pose-read', 'pose-back', 'pose-peek']);
  assert.ok(poses.every(c => c.width === 180 && c.height === 180));
  assert.equal(draws.filter(([source, op]) => (source === stand || source === journal) && op === 'darken').length, 25);
  assert.ok(draws.every(([, , quality]) => quality === 'high'));
  const count = draws.length;
  handlers.react('face');
  run('setSelected(true);setSelected(false);bearArrive()');
  assert.equal(draws.length, count);
});

test('出场途中连续舒展，经过中间帧保持速度，起跳和回落均不突变', () => {
  const { run } = setup();
  const { arrivalBeats, arrivalFrame } = run('({arrivalBeats,arrivalFrame})');
  const beats = arrivalBeats(feel.bear);
  for (const [t] of beats.slice(1, -1)) {
    const a = arrivalFrame(beats, t - .1), b = arrivalFrame(beats, t), c = arrivalFrame(beats, t + .1);
    for (const key of Object.keys(b)) assert.ok(Math.abs(c[key] - 2 * b[key] + a[key]) < .0002, t + ' ' + key);
  }
  const t = beats[3][0];
  assert.ok(arrivalFrame(beats, t + 1).sy - arrivalFrame(beats, t - 1).sy > .006);
});

// 保守包围侧站轮廓，包含鼻尖、耳朵和两只脚。沿脚底锚点验算，避免透明边被当成实体。
const outline = [[-23,-72],[10,-76],[-11,-76],[22,-45],[22,1],[-17,1],[-23,-65]];
function checkBounds(lift, sx, sy, angle) {
  const r = angle * Math.PI / 180, s = Math.sin(r), c = Math.cos(r);
  for (const [x, y] of outline) {
    const left = 45 + x * sx * c - y * sy * s;
    const top = 81 - lift + x * sx * s + y * sy * c;
    assert.ok(left >= 1 && left <= 89 && top >= 1 && top <= 89, JSON.stringify({ left, top, lift, sx, sy, angle }));
  }
}
test('出场逐毫秒检查；拖动、撞边与扯纸的极限形变不切耳朵或鼻尖', () => {
  const { run } = setup();
  const { arrivalBeats, arrivalFrame, sway } = run('({arrivalBeats,arrivalFrame,sway})');
  const beats = arrivalBeats(feel.bear);
  assert.equal(beats.at(-1)[0], 820);
  for (let i = 0; i <= 820; i++) {
    const { lift, sx, sy, angle } = arrivalFrame(beats, i);
    checkBounds(lift, sx, sy, angle);
  }
  for (let tilt = -24; tilt <= 24; tilt++) {
    for (const x of [.66, .95, 1, 1.1, 1.4]) for (const y of [.65, 1, 1.08, 1.35]) {
      const [dy, angle, sx, sy] = sway(tilt, x, y).match(/-?[\d.]+/g).map(Number);
      checkBounds(-dy, sx, sy, angle);
      assert.ok(81 + dy + Math.abs(18 * sx * Math.sin(angle * Math.PI / 180)) < 81.1, '脚尖不能被计数牌遮住');
    }
  }
});

test('出场收尾、回放和中途按下都可恢复侧站，不遗留纸洞、星芒和旧帧', () => {
  const { handlers, nodes, run, document, raf } = setup();
  const { pet, bear, bearPortal, bearMarks, keyCount } = nodes;
  handlers.react('arrive');
  const first = run('arriving');
  const frames = first.body.frames;
  assert.equal(frames[0].offset, 0);
  assert.equal(frames.at(-1).offset, 1);
  assert.ok(frames.every((f, i) => !i || f.offset > frames[i - 1].offset));
  assert.equal(first.shadow.options.pseudoElement, '::before');
  assert.equal(bearPortal.hidden, false);
  handlers.keys({ running: true, total: 12486, motion: 'nod' });
  assert.equal(first.landing.options.duration, 486);
  first.landing.finish();
  assert.ok(bearMarks.children.length && keyCount.classList.contains('is-pop'));
  first.body.finish();
  assert.equal(document.body.classList.contains('is-arriving'), false);
  assert.equal(raf.size, 0);
  handlers.react('arrive');
  const replay = run('arriving');
  pet.pointerdown(pointer);
  for (const a of [replay.body, replay.hole, replay.shadow, replay.landing]) assert.equal(a.playState, 'idle');
  assert.equal(run('arriving'), null);
  assert.equal(bearPortal.hidden, true);
  assert.equal(bearMarks.children.length, 0);
  assert.equal(bear.className, 'bear stand');
  assert.equal(bear.style.transform, '');
  assert.equal(raf.size, 0);
});

test('坐读由活动唤醒，单击露纸，真实抽贴只交接一次并收回画在袋里的纸角', () => {
  const { handlers, nodes, events, timer, window, run } = setup();
  const { bear, pet, newNote, noteCue } = nodes;
  handlers.react('face');
  assert.equal(bear.className, 'bear read');
  timer(12000);
  assert.equal(bear.className, 'bear stand');
  run("playFace('read', true)");
  handlers.keys({ running: true, total: 12, motion: 'tick' });
  assert.equal(bear.className, 'bear stand');
  pet.pointerdown(pointer); window.pointerup(); timer(320);
  assert.equal(bear.className, 'bear cue');
  handlers.color('#abcdef');
  assert.equal(newNote.style['--cue-paper'], '#abcdef');
  newNote.pointerdown(pointer);
  newNote.pointermove({ ...pointer, screenX: 135 });
  assert.equal(bear.className, 'bear stand');
  newNote.pointermove({ ...pointer, screenX: 201 });
  newNote.pointerup(pointer); newNote.lostpointercapture(pointer);
  assert.equal(noteCue.hidden, true);
  assert.deepEqual(JSON.parse(JSON.stringify(events)), [{ x: 70, y: 91, width: 14, height: 12, tilt: -7 }, 'end']);
});

test('开面板换背身和插袋，关窗打断后旧段不再切图；动态减少动画仍能单击抽纸', async () => {
  const { handlers, nodes, window, timer, motions, frame, preference, raf } = setup();
  const advance = async () => { motions.at(-1).finish(); await new Promise(resolve => setImmediate(resolve)); };
  handlers.react('board', 'open');
  await advance();
  assert.equal(nodes.bear.className, 'bear back');
  await advance(); await advance();
  assert.equal(nodes.bear.className, 'bear peek');
  handlers.react('board', 'close');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(nodes.bear.className, 'bear stand');
  handlers.react('arrive'); frame(250);
  preference.change({ matches: true });
  assert.equal(raf.size, 0);
  handlers.react('face'); handlers.react('board', 'open');
  assert.equal(nodes.bear.className, 'bear stand');
  nodes.pet.pointerdown(pointer); window.pointerup(); timer(320);
  assert.equal(nodes.bear.className, 'bear cue');
  handlers.clear();
  assert.equal(nodes.bear.className, 'bear stand');
});
