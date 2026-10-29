const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const {
  CALENDAR_PADDING,
  calendarWindowSize,
  calendarBounds,
  calendarBookSize,
  calendarWindowOptions,
  registerCalendarControls,
} = require('./calendar-window.cjs');

test('日历窗口约 700px 本子，随屏幕收窄且不超出工作区', () => {
  const normal = calendarWindowSize({ x: 0, y: 0, width: 1920, height: 1040 });
  assert.deepEqual(normal, { width: 700, height: 520 });
  assert.deepEqual(calendarBookSize(normal), { width: 700, height: 520 });

  for (const area of [
    { x: 0, y: 0, width: 1366, height: 728 },
    { x: 0, y: 0, width: 800, height: 560 },
    { x: 0, y: 0, width: 420, height: 700 },
  ]) {
    const size = calendarWindowSize(area);
    assert.ok(size.width <= area.width && size.height <= area.height, `${area.width}x${area.height}`);
    assert.ok(size.width - CALENDAR_PADDING * 2 >= 340, `book too narrow: ${size.width}`);
  }
});

test('日历以信纸中心展开，并向屏幕内夹回', () => {
  const area = { x: 0, y: 0, width: 1920, height: 1040 };
  const size = { width: 700, height: 520 };
  const paper = { x: 676, y: 73, width: 568, height: 894 };
  assert.deepEqual(calendarBounds(area, paper, size), { x: 610, y: 260, width: 700, height: 520 });

  const left = calendarBounds(area, { x: 0, y: 0, width: 568, height: 894 }, size);
  assert.equal(left.x, 12);
  const right = calendarBounds(area, { x: 1352, y: 73, width: 568, height: 894 }, size);
  assert.equal(right.x, 1920 - 700 - 12);
});

test('日历窗口透明、无边框、无阴影、不可拖动，仍用隔离预加载', () => {
  const o = calendarWindowOptions('calendar-preload.cjs');
  assert.equal(o.transparent, true);
  assert.equal(o.backgroundColor, '#00000000');
  assert.equal(o.frame, false);
  assert.equal(o.hasShadow, false);
  assert.equal(o.thickFrame, false);
  assert.equal(o.movable, false);
  assert.equal(o.skipTaskbar, true);
  assert.equal(o.show, false);
  assert.equal(o.webPreferences.nodeIntegration, false);
  assert.equal(o.webPreferences.contextIsolation, true);
});

test('日历 IPC 只接受当前信纸/当前日历主框架', () => {
  const ipc = new EventEmitter();
  const workFrame = {};
  const workSender = { mainFrame: workFrame };
  const calendarFrame = {};
  const calendarSender = { mainFrame: calendarFrame };
  const work = { isDestroyed: () => false, webContents: workSender, mainFrame: workFrame };
  const calendar = { isDestroyed: () => false, webContents: calendarSender };
  let opened = 0;
  let closed = 0;
  let focusPaper = null;
  registerCalendarControls(ipc, {
    getWorkWindow: () => work,
    getCalendarWindow: () => calendar,
    open: () => {
      opened += 1;
    },
    close: (opts) => {
      closed += 1;
      focusPaper = opts.focusPaper;
    },
  });

  ipc.emit('calendar:open', { sender: {}, senderFrame: workFrame });
  assert.equal(opened, 0);
  ipc.emit('calendar:open', { sender: workSender, senderFrame: workFrame });
  assert.equal(opened, 1);

  ipc.emit('calendar:close', { sender: {}, senderFrame: workFrame });
  assert.equal(closed, 0);
  // 信纸自己按 Esc 也能收起浮层，并回到信纸。
  ipc.emit('calendar:close', { sender: workSender, senderFrame: workFrame });
  assert.equal(closed, 1);
  assert.equal(focusPaper, true);
  // 日历窗口自己的关闭 IPC 同样有效。
  ipc.emit('calendar:close', { sender: calendarSender, senderFrame: calendarFrame });
  assert.equal(closed, 2);
  assert.equal(focusPaper, true);
});
