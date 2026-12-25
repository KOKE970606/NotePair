const { test } = require('node:test');
const assert = require('node:assert/strict');
const L = require('./town-clip-layout.js');
const markers = [{ id: 'blue', y: 200 }, { id: 'green', y: 600 }];
const papers = [{ id: 'a', y: 8, top: 8, bottom: 180 }, { id: 'b', y: 320, top: 300, bottom: 520 },
  { id: 'c', y: 710, top: 710, bottom: 850, sticker: true }];

test('回形针按抓点分区，夹口不能投放，跨区拖一张长纸只把上一分区撑开一次', () => {
  assert.deepEqual([199, 200, 283, 284, 500, 600, 684].map(y => L.zone(markers, y)), [-1,null,null,0,0,null,1]);
  assert.equal(L.drop(markers, papers, papers[1], 234), null);
  assert.deepEqual(L.drop(markers, papers, papers[1], 80), { y: 320, moves: [
    { id: 'blue', y: 534 }, { id: 'green', y: 934 }, { id: 'c', y: 1044, sticker: true },
  ] });
  assert.deepEqual(L.drop(markers, papers, papers[1], 751), { y: 718, moves: [] });
  assert.equal(L.drop(markers, papers, { y: 9, bottom: 20100, top: 9 }, 10), null);
});
test('分区插入避开纸面，空区保留投放空间，夹子上移不能越过前一张纸或上一枚夹子', () => {
  assert.deepEqual(L.cut(markers, papers, 418), { y: 534, moves: [
    { id: 'green', y: 762 }, { id: 'c', y: 872, sticker: true },
  ] });
  assert.equal(L.cut(markers, papers, 105).y, 194);
  assert.equal(L.slide(markers, papers, 'green', -500).delta, -66);
  assert.equal(L.slide(markers, [], 'green', -500).delta, -172);
  assert.equal(L.slide(markers, papers, 'blue', 99999).moves.at(-1).y, 20000);
  assert.deepEqual(L.slide(markers, papers, 'blue', -8).moves.map(p => p.y), [194,594,314,704]);
  assert.equal(L.cut(markers, papers, 20001), null);
});
test('窄窗折行和相纸增高按原区扩展，下方整体平移；移出内容不自动收起', () => {
  assert.deepEqual(L.fit(markers, papers), []);
  assert.deepEqual(L.fit(markers, [papers[0], { ...papers[1], wrap: 180 }, papers[2]]), [
    { id: 'b', y: 500 }, { id: 'green', y: 714 }, { id: 'c', y: 824, sticker: true },
  ]);
  assert.deepEqual(L.fit(markers, []), []);
  assert.deepEqual(L.fit(markers, [{ ...papers[1], top: 270 }]), [{ id: 'b', y: 348 }]);
});
