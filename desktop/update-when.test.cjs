const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { autoWaitSeconds, retryAfterMs, LAUNCH_WINDOW_MS } = require('./update-when.cjs');

test('新版下好后多久没碰键盘鼠标就自己装（11-27）', () => {
  assert.equal(autoWaitSeconds({ forced: true, sinceStartMs: 10 * LAUNCH_WINDOW_MS, front: true }), 0, '旧版配不上主机：下好就装');
  assert.equal(autoWaitSeconds({ sinceStartMs: 30 * 1000 }), 10, '刚打开：手停 10 秒就装');
  assert.equal(autoWaitSeconds({ sinceStartMs: LAUNCH_WINDOW_MS }), 180, '平时：3 分钟');
  assert.equal(autoWaitSeconds({ sinceStartMs: LAUNCH_WINDOW_MS, front: true }), 900, '小镇、知识库在前面：15 分钟');
  assert.equal(autoWaitSeconds(), 180);
  assert.ok(retryAfterMs(true) < retryAfterMs(false), '强制的没装成隔得短');
});

test('更新器接上了自动装、强制线；新文件进了打包清单；构建把强制线写进签名清单', () => {
  const updater = fs.readFileSync(path.join(__dirname, 'updater.cjs'), 'utf8');
  assert.match(updater, /require\('\.\/update-when\.cjs'\)/);
  assert.match(updater, /forceUpdateBelow/);
  assert.match(updater, /setInterval\(tryAutoInstall/);
  const main = fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8');
  assert.match(main, /idleSeconds: \(\) => powerMonitor\.getSystemIdleTime\(\)/);
  assert.match(main, /inFront: \(\) => town\.isFront\(\)/);
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
  assert.ok(pkg.build.files.includes('update-when.cjs'));
  assert.equal(typeof pkg.forceUpdateBelow, 'string');
  const build = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'build-desktop.ps1'), 'utf8');
  assert.match(build, /\$manifest\.forceUpdateBelow = \$floor/);
});
