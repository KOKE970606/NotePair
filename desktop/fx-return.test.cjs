// 只跑渲染脚本。解码、帧和屏幕范围都由测试推进，不创建原生窗口。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function setup(reduce = false) {
  const callbacks = {}, nodes = [], events = [], timers = new Set(), frames = [], images = [];
  let now = 0;
  const fx = new Proxy({
    flight(id, stage) { events.push([id, stage]); },
  }, { get: (obj, name) => obj[name] || (fn => { callbacks[name] = fn; }) });
  const document = {
    getElementById() {},
    body: { append(el) { el.isConnected = true; nodes.push(el); } },
    createElement() {
      return {
        style: { setProperty(name, value) { this[name] = value; } },
        append(el) { this.image = el; },
        remove() { this.isConnected = false; nodes.splice(nodes.indexOf(this), 1); },
      };
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'fx.js'), 'utf8'), {
    document, window: { fx }, NotePair: { onChange() {} }, matchMedia: () => ({ matches: reduce }),
    performance: { now: () => now }, requestAnimationFrame: fn => frames.push(fn),
    setTimeout(fn, delay) { const timer = { fn, delay }; timers.add(timer); return timer; },
    clearTimeout(timer) { timers.delete(timer); },
    Image: class {
      constructor() { this.style = {}; this.pending = Promise.withResolvers(); images.push(this); }
      decode() { return this.pending.promise; }
    },
  });
  function fly(id, image = 'data:image/png;base64,AA==', drawerReturn = true) {
    callbacks.onFly({
      id, image, drawerReturn, rect: { x: 100, y: 60, width: 820, height: 600 }, to: { x: 60, y: 80 },
      feel: { flyMinMs: 500, flyMaxMs: 500, flyMsPerPx: 0, arc: .28, liftMs: 90, spin: -16, endScale: .1 },
    });
  }
  function tick(at) { now = at; for (const fn of frames.splice(0)) fn(now); }
  return { nodes, events, frames, images, timers, fly, tick, shift: callbacks.onShift };
}
const settle = () => new Promise(resolve => setImmediate(resolve));

test('抽屉窗各自等截图解码，跨屏后原位绘制一帧再交接，等待时间不扣飞行时长', async () => {
  const h = setup();
  h.fly(1);
  h.fly(2);
  h.shift({ dx: 200, dy: 10 });
  h.images[1].pending.resolve();
  await settle();
  h.tick(200);
  assert.equal(h.nodes.length, 1);
  assert.equal(h.nodes[0].image, h.images[1]);
  assert.equal(h.nodes[0].style.transform, 'translate(300px, 70px)');
  h.shift({ dx: -100, dy: -30 });
  h.tick(216);
  assert.deepEqual(h.events, []);
  assert.equal(h.nodes[0].style.transform, 'translate(200px, 40px)');
  h.tick(232);
  assert.deepEqual(h.events, [[2, 'shown']]);
  h.images[0].pending.resolve();
  await settle();
  h.tick(248);
  assert.equal(h.nodes[1].image, h.images[0]);
  assert.equal(h.nodes[1].style.transform, 'translate(200px, 40px)');
  assert.deepEqual(h.events, [[2, 'shown']]);
  h.tick(264);
  h.tick(740);
  assert.deepEqual(h.events, [[2, 'shown'], [1, 'shown']]);
  h.tick(760);
  h.tick(830);
  h.tick(870);
  assert.deepEqual(h.events.slice(2), [[2, 'arrived'], [1, 'arrived'], [2, 'done'], [1, 'done']]);
  assert.equal(h.timers.size + h.nodes.length + h.frames.length, 0);
});

test('空图、损坏、解码超时均用纸色收回，迟到的图不闪回；减少动画从交接起算 160 毫秒', async () => {
  const h = setup(true);
  h.fly(1, '');
  h.fly(2);
  h.fly(3);
  h.images[0].pending.reject(new Error('坏图'));
  await settle();
  const [timer] = h.timers;
  assert.ok(timer.delay > 0 && timer.delay < 850);
  timer.fn();
  await settle();
  h.tick(410);
  assert.equal(h.nodes.length, 3);
  assert.deepEqual(h.events, []);
  h.tick(426);
  assert.deepEqual(h.events, [[1, 'shown'], [2, 'shown'], [3, 'shown']]);
  h.images[1].pending.resolve();
  await settle();
  assert.ok(h.nodes.every(n => !n.image && n.style['--paper'] && !n.style.backgroundImage));
  h.tick(585);
  assert.equal(h.nodes.length, 3);
  h.tick(586);
  for (const id of [1, 2, 3]) {
    assert.deepEqual(h.events.filter(e => e[0] === id).map(e => e[1]), ['shown', 'arrived', 'done']);
  }
  assert.equal(h.timers.size + h.nodes.length + h.frames.length, 0);
});

test('桌面浮贴仍在第一帧交接，不等抽屉窗解码', () => {
  const h = setup();
  h.fly(1);
  h.fly(2, 'data:image/png;base64,AA==', false);
  assert.equal(h.images.length, 1);
  assert.match(h.nodes[0].style.backgroundImage, /data:image/);
  h.tick(16);
  assert.deepEqual(h.events, [[2, 'shown']]);
  h.tick(590);
  assert.deepEqual(h.events, [[2, 'shown'], [2, 'arrived'], [2, 'done']]);
});
