const test = require('node:test');
const assert = require('node:assert/strict');
const { arrangeLoose, visibleBox, boxSlots } = require('./tray-layout.cjs');

const main = { x: 0, y: 0, width: 1200, height: 800 };
const left = { x: -1280, y: -180, width: 1280, height: 720 };
const box = { x: 580, y: 340, cols: 3, rows: 2, items: [{ key: 'a' }, { key: 'b' }] };

test('散放布局随安装包交付，多个屏幕取真实工作区，避开屏间空洞和任务栏', () => {
  assert.ok(require('./package.json').build.files.includes('tray-layout.cjs'));
  const items = [{ key: 'a', x: -1203, y: -140 }, { key: 'b', x: -500, y: 714 },
    { key: 'c', x: 1199, y: 799 }];
  const before = arrangeLoose(items, [box], [main, left], new Map());
  assert.equal(before.blocked, false);
  assert.deepEqual([...before.positions.values()], [{ x: -1203, y: -140 }, { x: -500, y: 448 }, { x: 1122, y: 708 }]);
  const after = arrangeLoose(items, [box], [main], before.positions);
  for (const p of after.positions.values()) assert.ok(p.x >= 0 && p.x <= 1122 && p.y >= 0 && p.y <= 708);
  const saved = { ...box, x: -900 };
  assert.equal(visibleBox(saved, [main]).x, 0);
  assert.equal(visibleBox(saved, [left, main]).x, -900);
});

test('优先保留旧位置，新图标同点或在盒下时逐项找空位，改变枚举顺序也不跳回', () => {
  const items = ['a', 'b', 'c', 'd'].map(key => ({ key, x: 583, y: 352 }));
  const old = new Map([['d', { x: 312, y: 368 }]]);
  const { positions, blocked } = arrangeLoose(items, [box], [main], old);
  assert.equal(blocked, false);
  assert.deepEqual(positions.get('d'), old.get('d'));
  for (const p of positions.values()) {
    assert.ok(p.x + 78 <= 580 || p.x >= 864 || p.y + 92 <= 298 || p.y >= 570);
    for (const q of positions.values()) {
      if (p !== q) assert.ok(Math.abs(p.x - q.x) >= 78 || Math.abs(p.y - q.y) >= 92);
    }
  }
  assert.deepEqual(arrangeLoose(items.reverse(), [box], [main], positions).positions, positions);
  assert.deepEqual([...boxSlots([box]).values()], [{ x: 598, y: 388 }, { x: 682, y: 388 }]);
});

test('满屏时错位排布，镜像显示器不产生重复位置，完全遮挡时报告无解', () => {
  const items = Array.from({ length: 2000 }, (_, i) => ({ key: String(i), x: 20, y: 20 }));
  const { blocked, positions } = arrangeLoose(items, [box], [main, main], new Map());
  assert.equal(blocked, false);
  assert.equal(new Set([...positions.values()].map(p => p.x + ',' + p.y)).size, items.length);
  assert.deepEqual(arrangeLoose(items, [box], [main], positions).positions, positions);
  assert.equal(arrangeLoose(items.slice(0, 1), [{ ...box, x: 0, y: 0, cols: 15, rows: 10 }], [main], new Map()).blocked, true);
});
