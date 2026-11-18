import test from 'node:test';
import assert from 'node:assert/strict';
import { cardBox, captionText } from '../../../desktop/photo-card.js';

test('941×1672 竖图初始照片区按原比例，上限 248×390，不按原图像素铺开', () => {
  const b = cardBox({ frame: 'daisy', size: 100 }, 632, 941 / 1672);
  assert.ok(b.w <= 280 && b.h <= 480);
  assert.equal(b.h - 90, 390);
  assert.ok(Math.abs((b.w - 32) / (b.h - 90) - 941 / 1672) < 0.00001);
});

test('纸卡宽高独立持久化，横图、超长图和旋转图都限制在纸页内', () => {
  const b = cardBox({ frame: 'sage-tape', width: 341, height: 226, size: 100 }, 632, 941 / 1672);
  assert.equal(b.w, 341);
  assert.equal(b.h, 226);
  for (const aspect of [4 / 3, 941 / 16720, 30]) {
    const box = cardBox({ frame: 'daisy', size: 170, rot: 75 }, 280, aspect);
    assert.ok(box.aabbW <= 280.001);
    assert.ok(box.h <= 1600);
  }
});

test('标注只一行、八个完整字符，组合 emoji 不拆开', () => {
  assert.equal(captionText('👨‍👩‍👧‍👦河边的光很好看多余'), '👨‍👩‍👧‍👦河边的光很好看');
  assert.equal(captionText('河边\n的光'), '河边 的光');
});
