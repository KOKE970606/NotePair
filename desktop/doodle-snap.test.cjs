const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const { snap, resize } = require('./doodle-snap.js');

const box = (id, x, y, w = 40, h = 30, kind = 'rect') => ({ id, x, y, w, h, kind });
const swap = s => ({ ...s, x: s.y, y: s.x, w: s.h, h: s.w });
const gaps = result => result.guides.filter(g => g.gap);

test('拖四角靠近同宽、同高会吸附，固定对角不漂移，Alt 取消吸附', () => {
  const moving = box('m', 110, 140, 100, 70);
  const others = [moving, box('a', 250, 250, 120, 80)];
  for (const dir of ['se', 'ne', 'nw', 'sw']) {
    const west = dir.includes('w'), north = dir.includes('n');
    const args = [moving, moving, dir, west ? -16 : 16, north ? -13 : 13, others];
    const result = resize(...args);
    assert.deepEqual([result.x, result.y, result.w, result.h], [west ? 90 : 110, north ? 130 : 140, 120, 80]);
    assert.equal(gaps(result).length, 4);
    const free = resize(...args, 0);
    assert.deepEqual([free.w, free.h, free.guides], [116, 83, []]);
  }
});

test('缩放对齐移动边，不吸附自身和不相干的分组，图片和贴纸保留比例', () => {
  const moving = box('m', 110, 140, 100, 70);
  const others = [moving, box('a', 166, 174, 75, 61), box('g', 0, 0, 240, 234, 'dashed')];
  const result = resize(moving, moving, 'se', 30, 24, others);
  assert.deepEqual([result.w, result.h], [131, 95]);
  assert.equal(result.guides.length, 2);
  for (const kind of ['image', 'sticker']) {
    const pic = box('pic', 200, 170, 100, 50, kind);
    const out = resize(pic, pic, 'nw', -17, -9, [box('b', 360, 100, 120, 83)]);
    assert.deepEqual([out.x, out.y, out.w, out.h], [180, 160, 120, 60]);
  }
});

test('两轴分别靠近同边，辅助线按最终位置计算，浏览器与 Node 一致', () => {
  const moving = Object.freeze(box('m', 103, 82, 31, 20, 'sticker'));
  const others = Object.freeze([moving, box('a', 100, 12, 52, 32, 'image'), box('b', 220, 77, 20, 60, 'text')]);
  const expected = { x: 100, y: 77, guides: [
    { x1: 100, y1: 12, x2: 100, y2: 97 },
    { x1: 100, y1: 77, x2: 240, y2: 77 },
  ] };
  assert.deepEqual(snap(moving, others), expected);
  const window = {};
  runInNewContext(readFileSync(require.resolve('./doodle-snap.js'), 'utf8'), { window });
  assert.deepEqual(structuredClone(window.DoodleSnap.snap(moving, others)), expected);
});

test('大小不同时能对齐右边、底边和中心，奇偶尺寸保留半像素', () => {
  for (const [key, turn] of [['x', s => s], ['y', swap]]) {
    const moving = turn(box('m', 113, 108, 40, 34, 'ellipse'));
    assert.equal(snap(moving, [turn(box('end', 55, 9, 102, 40))])[key], 117);
    const center = snap(moving, [turn(box('mid', 100, 9, 65, 40))]);
    assert.equal(center[key], 112.5);
    assert.equal(center.guides[0][key + '1'], 132.5);
    assert.equal(snap(moving, [turn(box('opposite', 72, 9, 40, 40))])[key], 113);
  }
});

test('三件宽高各异，横竖都能向两端延续间距，也能放在正中间', () => {
  const row = [box('a', 20, 106, 30, 28), box('b', 74, 102, 52, 36), box('c', 150, 99, 40, 42)];
  const marks = [[50, 74], [126, 150]];
  for (const vertical of [false, true]) {
    const others = vertical ? row.map(swap) : row;
    const expected = marks.map(([a, b]) => vertical
      ? { x1: 120, y1: a, x2: 120, y2: b, gap: true }
      : { x1: a, y1: 120, x2: b, y2: 120, gap: true });
    for (const s of others) {
      for (const offset of [-4, 4]) {
        const key = vertical ? 'y' : 'x';
        const result = snap({ ...s, [key]: s[key] + offset }, others);
        assert.equal(result.x, s.x);
        assert.equal(result.y, s.y);
        assert.deepEqual(gaps(result), expected);
        assert.equal(result.guides.length, 3);
      }
    }
  }
});

test('等距和对齐同时生效，标线落在两段真实空隙上', () => {
  const moving = box('m', 50, 14, 32, 20);
  const others = [box('a', 0, 10, 24, 20), box('b', 101, 10, 28, 20)];
  const result = snap(moving, others);
  assert.deepEqual(result, { x: 46.5, y: 10, guides: [
    { x1: 24, y1: 20, x2: 46.5, y2: 20, gap: true },
    { x1: 78.5, y1: 20, x2: 101, y2: 20, gap: true },
    { x1: 0, y1: 10, x2: 129, y2: 10 },
  ] });
  assert.deepEqual(snap({ ...moving, x: result.x, y: result.y }, others), result);
  const also = snap(moving, [...others, box('above', 46.5, -80, 32)]);
  assert.equal(also.guides.length, 4);
  assert.deepEqual(gaps(also), gaps(result));
  const closer = snap(moving, [...others, box('above', 46.5, -80, 40)]);
  assert.equal(closer.x, 50.5);
  assert.deepEqual(gaps(closer), []);
});

test('自己、添加按钮、分组框和远处物件都不牵动普通组件；分组之间仍能对齐', () => {
  const moving = box('m', 104, 80);
  const group = box('g', 101, 79, 555, 340, 'dashed');
  const others = [box('m', 103, 82), group, { ...box('add', 102, 79), tplRole: 'add' },
    box('down', 104, 900), box('right', 900, 80)];
  assert.deepEqual(snap(moving, others), { x: 104, y: 80, guides: [] });
  assert.equal(snap(box('second', 103, 442, 205, 136, 'dashed'), others).x, 101);
});

test('没有共同一行、紧邻间隔不同、位置差得太远，都不出现等距提示', () => {
  assert.deepEqual(gaps(snap(box('m', 42, 15, 30, 50), [box('a', 0, 5, 20), box('b', 100, 45, 20)])), []);
  const row = [box('a', 0, 100), box('b', 80, 100), box('c', 140, 100, 10)];
  const result = snap(box('m', 164, 100), row);
  assert.equal(result.x, 164);
  assert.deepEqual(gaps(result), []);
  assert.deepEqual(gaps(snap(box('m', 403, 0), [box('a', 0, 0), box('b', 800, 0)])), []);
});

test('只吸附阈值内最近的目标，相同偏差优先附近对象，阈值为零立即关闭', () => {
  const moving = box('m', 102, 20);
  const others = [box('far', 100, -120), box('near', 104, 94)];
  const result = snap(moving, others);
  assert.equal(result.x, 104);
  assert.deepEqual(snap(moving, [...others].reverse()), result);
  assert.deepEqual(snap(moving, others, 1), { x: 102, y: 20, guides: [] });
  assert.deepEqual(snap(moving, [box('a', 102, 20)], 0), { x: 102, y: 20, guides: [] });
  assert.deepEqual(snap(moving, [box('a', 96, 14)]), { x: 102, y: 20, guides: [] });
  assert.equal(snap(moving, [...others, box('closest', 101, 170)]).x, 101);
  const tied = [box('upper', 100, -80), box('lower', 104, 120)];
  assert.deepEqual(snap(moving, tied), snap(moving, [...tied].reverse()));
});

test('四周有邻居时连续经过中心，横竖等距与对齐线不闪换', () => {
  const others = [box('left', 20, 80), box('right', 140, 80), box('above', 80, 20), box('below', 80, 140)];
  const fixed = snap(box('m', 80, 80), others);
  assert.equal(gaps(fixed).length, 4);
  assert.equal(fixed.guides.length, 6);
  for (let i = -5; i <= 5; i++) {
    assert.deepEqual(snap(box('m', 80 + i, 80 - i), others), fixed);
  }
});
