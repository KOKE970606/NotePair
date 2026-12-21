const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { create } = require('../assets/looseleaf/language.js');

const read = file => fs.readFileSync(path.join(__dirname, 'handbook', file), 'utf8');

test('使用手册的目录、场景和窗口文字有中英两份，参数一致', () => {
  const ui = create('zh-CN');
  vm.runInNewContext(read('words.js'), { NotePair: ui });
  ui.validate();
  const html = read('index.html');
  const keys = new Set([
    ...Array.from(read('guide.js').matchAll(/\bmsg\('([a-zA-Z]+)'/g), m => m[1]),
    ...Array.from(html.matchAll(/data-msg="([^"]+)"/g), m => m[1])
      .flatMap(value => value.split(' ').map(id => id.split(':')[0].slice('guide.'.length))),
  ]);
  const params = { bear: 'Bear', codex: 'Codex' };
  for (const key of keys) {
    ui.set('zh-CN');
    const zh = ui.t('guide.' + key, params);
    ui.set('en');
    const en = ui.t('guide.' + key, params);
    assert.notEqual(en, zh, key);
    assert.doesNotMatch(en, /[一-龥]/, key);
  }
});

test('随桌面端打包使用手册，所有英文演示画面都有对应中文画面', () => {
  const files = require('./package.json').build.files;
  assert.ok(files.includes('handbook-window.cjs') && files.includes('handbook/**'));
  const media = path.join(__dirname, 'handbook', 'media');
  const english = fs.readdirSync(path.join(media, 'en'));
  for (const name of ['plan', 'paper', 'cup', 'meeting', 'proposal', 'source', 'month', 'carry', 'quick']) {
    assert.ok(english.includes(name + '.webp'), name);
  }
  for (const name of english) assert.ok(fs.existsSync(path.join(media, name)), name);
});
