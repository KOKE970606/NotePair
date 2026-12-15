import test from 'node:test';
import assert from 'node:assert/strict';
import { cardBox, makeCardContent } from '../../../desktop/photo-card.js';
import { NOTE_BODY_MAX } from '../src/notes.ts';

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

test('相纸备注与正文共用容量，回车换行，长文和组合表情完整保存', t => {
  // 给相纸提供最小的元素替身，输入事件走实际的备注处理逻辑。
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else Reflect.deleteProperty(globalThis, 'document');
  });
  const caption = Object.assign(new EventTarget(), { value: '', maxLength: 0, setAttribute() {} });
  const element = () => ({ append() {}, setAttribute() {}, addEventListener() {} });
  Reflect.set(globalThis, 'document', {
    createElement: (tag: string) => tag === 'textarea' ? caption : element(),
  });
  const saved: unknown[] = [];
  makeCardContent(element(), { frame: 'sage-tape' }, () => 'photo', (patch: unknown) => saved.push(patch), () => {});
  assert.equal(caption.maxLength, NOTE_BODY_MAX);
  const enter = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Enter' });
  assert.equal(caption.dispatchEvent(enter), true, '回车交给备注框换行');
  const text = '👨‍👩‍👧‍👦河边的光很好看，一家人坐到太阳落山。\n'.repeat(12);
  caption.value = text;
  caption.dispatchEvent(new Event('input'));
  assert.equal(caption.value, text);
  assert.deepEqual(saved, [{ labelText: text }]);
});
