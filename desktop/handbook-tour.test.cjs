// 从实际手册入口装入双语演示，测试不启动窗口，不连接真实手账。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { create } = require('../assets/looseleaf/language.js');

const dir = path.join(__dirname, 'handbook');
const read = file => fs.readFileSync(path.join(dir, file), 'utf8');
const html = read('index.html');
const scripts = Array.from(html.matchAll(/<script src="(tour\/[^"]+)"/g), m => m[1]);

function load(locale) {
  const NotePair = create(locale);
  const window = {};
  for (const file of scripts) {
    if (file !== 'tour/player.js') vm.runInNewContext(read(file), { NotePair, window }, { filename: file });
  }
  NotePair.validate();
  return window.handbookChapters;
}

test('手册按入口顺序注册八幕，双语对白、动作和停留时长一一对应', () => {
  assert.equal(scripts.at(-1), 'tour/player.js');
  const zh = load('zh-CN'), en = load('en');
  const expected = [11, 24, 15, 16, 15, 18, 16, 14];
  for (const chapters of [zh, en]) assert.equal(Object.keys(chapters).length, expected.length);
  for (const [i, seconds] of expected.entries()) {
    const a = zh[i](false), b = en[i](true);
    assert.equal(a.duration, seconds);
    assert.equal(b.duration, seconds);
    assert.equal(typeof a.mount, 'function');
    assert.notEqual(a.title, b.title);
    assert.equal(a.turns.length, b.turns.length);
    assert.ok(a.turns.length >= 2);
    let last = 0;
    for (const [j, turn] of a.turns.entries()) {
      const [from, sent, end] = turn;
      assert.ok(from >= last && sent >= from && end > sent && end < seconds, i + '/' + j);
      if (!j) assert.equal(sent, 0, '开场就能看到第一条指令');
      assert.deepEqual([...turn].slice(0, 3), [...b.turns[j]].slice(0, 3));
      for (let k = 3; k < 7; k++) {
        assert.ok(turn[k].trim() && b.turns[j][k].trim());
        assert.doesNotMatch(b.turns[j][k], /\p{Script=Han}/u);
      }
      last = end;
    }
  }
  assert.match(zh[1](false).turns[1][3], /先让我看看/);
  assert.match(zh[4](false).turns[0][3], /先给我看方案/);
});

test('封面动图、静帧和手册样式全部随包，路径相对各自引用文件解析', () => {
  for (const lang of ['zh', 'en']) {
    const gif = fs.readFileSync(path.join(dir, 'tour/media/travel-' + lang + '.gif'));
    assert.equal(gif.toString('ascii', 0, 6), 'GIF89a');
    assert.equal(gif.readUInt16LE(6), 1280);
    assert.equal(gif.readUInt16LE(8), 720);
    assert.equal(read('tour/media/still-' + lang + '.webp').slice(8, 12), 'WEBP');
  }
  assert.equal(read('tour/media/layout.webp').slice(8, 12), 'WEBP');
  for (const [, file] of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
    assert.ok(fs.statSync(path.resolve(dir, file)).isFile(), file);
    if (!file.endsWith('.css')) continue;
    for (const [, ref] of read(file).matchAll(/url\(['"]?([^'")]+)['"]?\)/g)) {
      if (ref.startsWith('data:')) continue;
      const target = path.resolve(dir, path.dirname(file), ref);
      assert.ok(fs.statSync(target).isFile(), file + ' → ' + ref);
    }
  }
  const player = read('tour/player.js');
  assert.match(player, /prefers-reduced-motion/);
  assert.match(player, /tour\/media\/still-/);
  assert.match(player, /tour\/media\/travel-/);
});
