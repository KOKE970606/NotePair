const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// 只接真实照片墙的标签栏逻辑，不启动窗口，也不提供照片或主机 API。
function setup() {
  const events = {}, visible = new Set();
  const strip = {
    classList: { add: name => visible.add(name), remove: name => visible.delete(name) },
    setPointerCapture(id) { this.capture = id; },
    hasPointerCapture(id) { return this.capture === id; },
  };
  const thumb = { style: {}, get offsetWidth() { return parseFloat(this.style.width); }, closest: () => null };
  const track = { clientWidth: 300 };
  const controls = { tagStrip: strip, tagThumb: thumb, tagTrack: track, tagLeft: {}, tagRight: {} };
  const rail = {
    clientWidth: 320, scrollWidth: 960, scrollLeft: 0,
    addEventListener(type, fn) { events[type] = fn; },
    scrollBy({ left, behavior }) { this.scrollLeft += left; this.behavior = behavior; },
    contains(node) { return this.children.includes(node); },
    children: Array.from({ length: 6 }, () => ({ closest: () => null, focus() { rail.focused = this; } })),
  };
  const env = {
    rail, $: id => controls[id], currentTape: () => rail.children[0],
    bubble: '', iconTarget: null, calm: false, reducedMotion: () => env.calm,
    window: { addEventListener(type, fn) { events[type] = fn; } },
    ResizeObserver: class { constructor(fn) { events.resize = fn; } observe() {} disconnect() {} },
    clearTimeout() {}, setTimeout(fn) { events.idle = fn; },
  };
  const js = readFileSync(path.join(__dirname, 'photo-wall.js'), 'utf8');
  const code = js.slice(js.indexOf('function bindTagStrip()'), js.indexOf('const observeTagStrip ='));
  vm.runInNewContext(code + '\nbindTagStrip()();', env);
  return { env, rail, events, strip, track, thumb, visible, left: controls.tagLeft, right: controls.tagRight };
}

test('折角与纸痕按可滚宽度计算，首尾、换语言、空标签和减少动画', () => {
  const { env, rail, events, thumb, track, visible, left, right } = setup();
  assert.ok(left.disabled && !right.disabled && !track.hidden);
  assert.equal(thumb.style.width, '100px');
  right.onclick();
  assert.equal(rail.behavior, 'smooth');
  env.calm = true;
  left.onclick();
  assert.equal(rail.behavior, 'instant');
  assert.equal(rail.scrollLeft, 0);
  rail.scrollLeft = 640;
  events.scroll();
  assert.ok(!left.disabled && right.disabled && visible.has('is-scrolling'));
  assert.equal(thumb.style.transform, 'translateX(200px)');
  events.idle();
  assert.ok(!visible.has('is-scrolling'));
  rail.scrollWidth = 1280;
  events.resize();
  assert.equal(thumb.style.width, '75px');
  assert.ok(!right.disabled);
  rail.scrollWidth = rail.clientWidth;
  rail.scrollLeft = 0;
  events.resize();
  assert.ok(left.disabled && right.disabled && track.hidden);
});

test('原生触控板横滚、纵向滚轮、短按、横拖、拖纸痕与中断互不串用', () => {
  const { strip, thumb, rail, events, visible } = setup();
  let prevented = 0;
  const e = { isPrimary: true, pointerId: 7, buttons: 1, target: rail.children[0], clientX: 160, preventDefault() { prevented++; } };
  strip.onwheel({ ...e, deltaX: 90, deltaY: 1 });
  strip.onwheel({ ...e, deltaX: 0, deltaY: 80, ctrlKey: true });
  assert.equal(prevented, 0);
  strip.onwheel({ ...e, deltaX: 0, deltaY: 80 });
  assert.equal(rail.scrollLeft, 80);
  assert.equal(prevented, 1);
  strip.onpointerdown(e);
  strip.onpointermove({ ...e, clientX: 156 });
  assert.equal(strip.capture, undefined);
  strip.onpointermove({ ...e, clientX: 110 });
  assert.equal(rail.scrollLeft, 130);
  assert.equal(strip.capture, 7);
  events.pointercancel(e);
  strip.onpointermove(e);
  assert.equal(rail.scrollLeft, 130);
  strip.onpointerdown({ ...e, target: thumb });
  strip.onpointermove({ ...e, clientX: 260 });
  assert.equal(rail.scrollLeft, 450);
  events.blur({});
  assert.ok(!visible.has('is-dragging'));
});

test('方向键只移动焦点，气泡翻页、图标选择和输入法组合不被拦截', () => {
  const { env, rail } = setup();
  const key = (key, extra) => rail.onkeydown({ target: rail.children[2], key, preventDefault() {}, ...extra });
  key('ArrowRight');
  assert.equal(rail.focused, rail.children[3]);
  key('End');
  assert.equal(rail.focused, rail.children[5]);
  key('Home');
  assert.equal(rail.focused, rail.children[0]);
  key('ArrowLeft', { isComposing: true });
  env.bubble = 'related';
  key('ArrowRight');
  env.bubble = '';
  env.iconTarget = rail.children[1];
  key('ArrowLeft');
  assert.equal(rail.focused, rail.children[0]);
});
