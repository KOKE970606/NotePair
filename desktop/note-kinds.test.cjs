// 便利贴的几样固定值：桌面主进程只认 note-kinds.cjs；页面和主机各留一份，这里读它们的源码逐项对比。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const kinds = require('./note-kinds.cjs');

const PAGE = path.join(__dirname, 'town.js');
const HOST = path.join(__dirname, '..', 'services', 'doubear', 'src', 'notes.ts');

/**
 * 从源码里取出顶层的 `const 名字 = 值;`（可带 export、as const），按顺序算出值。
 * 后面的值可以引用前面取过的（比如 DRINK_COLORS 引用 WATER_COLOR）。
 */
function readConsts(file, names) {
  const source = fs.readFileSync(file, 'utf8');
  const context = vm.createContext({});
  const values = {};
  for (const name of names) {
    const match = source.match(new RegExp(`^(?:export\\s+)?const\\s+${name}\\s*=\\s*(.+?)(?:\\s+as\\s+const)?;\\s*$`, 'm'));
    assert.ok(match, `${path.basename(file)} 里找不到 const ${name}`);
    values[name] = vm.runInContext(`var ${name} = ${match[1]}; ${name}`, context);
  }
  return values;
}

// vm 里造的数组、正则原型不同，deepEqual 会嫌：正则按 source 和 flags 比，别的按 JSON 比。
const plain = value => Object.prototype.toString.call(value) === '[object RegExp]'
  ? { regex: value.source, flags: value.flags }
  : JSON.parse(JSON.stringify(value));

/** pairs：[那边的名字, note-kinds.cjs 里的名字]；后者为 null 的只取出来给后面的值引用。 */
function assertSame(file, pairs) {
  const values = readConsts(file, pairs.map(([theirs]) => theirs));
  for (const [theirs, ours] of pairs) {
    if (!ours) continue;
    assert.deepEqual(plain(values[theirs]), plain(kinds[ours]), `${path.basename(file)} 的 ${theirs} 和 note-kinds.cjs 的 ${ours} 不一样`);
  }
  return values;
}

test('note-kinds.cjs：几样固定值齐全，颜色互不重复', () => {
  assert.deepEqual(Object.keys(kinds).sort(), ['BODY_MAX', 'CLIP_COLOR', 'COLORS', 'DRINK_COLORS', 'DRINK_KEYS', 'NOTE_ID', 'PLAIN_TEA_COLOR', 'SKETCH_COLOR', 'STAR_KEY', 'TAPE_COLORS', 'WATER_COLOR']);
  assert.deepEqual(kinds.DRINK_KEYS, ['water', 'coffee', 'milk', 'tea', 'plaintea']);
  assert.equal(kinds.DRINK_COLORS[0], kinds.WATER_COLOR, '饮品第一种是喝水');
  assert.equal(kinds.DRINK_COLORS[kinds.DRINK_KEYS.indexOf('tea')], '#ecd9bd', '原有奶茶颜色不变');
  assert.equal(kinds.DRINK_COLORS[kinds.DRINK_KEYS.indexOf('plaintea')], kinds.PLAIN_TEA_COLOR, '普通茶独立记');
  const all = [...kinds.COLORS, ...kinds.TAPE_COLORS, ...kinds.DRINK_COLORS, kinds.SKETCH_COLOR, kinds.CLIP_COLOR];
  assert.equal(new Set(all).size, all.length, '纸色、胶带色、饮品色、草图纸色互不重复：记录靠颜色认种类');
});

test('桌面主进程三份都从 note-kinds.cjs 取，不再自己写', () => {
  for (const name of ['notes-local.cjs', 'town.cjs', 'sticky-notes-adapter.cjs']) {
    const source = fs.readFileSync(path.join(__dirname, name), 'utf8');
    assert.match(source, /require\('\.\/note-kinds\.cjs'\)/, `${name} 没从 note-kinds.cjs 取`);
    for (const key of Object.keys(kinds)) assert.doesNotMatch(source, new RegExp(`^const ${key}\\s*=`, 'm'), `${name} 又自己写了 ${key}`);
  }
  const notes = require('./notes-local.cjs');
  const prototype = require('./town.cjs');
  for (const key of ['COLORS', 'DRINK_COLORS', 'WATER_COLOR', 'PLAIN_TEA_COLOR', 'BODY_MAX']) assert.equal(notes[key], kinds[key], `notes-local.cjs 导出的 ${key}`);
  for (const key of ['COLORS', 'TAPE_COLORS', 'DRINK_COLORS', 'WATER_COLOR', 'SKETCH_COLOR']) assert.equal(prototype[key], kinds[key], `town.cjs 导出的 ${key}`);
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
  assert.ok(pkg.build.files.includes('note-kinds.cjs'), '打包清单缺 note-kinds.cjs');
});

test('页面 town.js 那一份和 note-kinds.cjs 一样', () => {
  // 页面不校验编号、不限正文长度，没有 NOTE_ID、BODY_MAX。
  const values = assertSame(PAGE, [
    ['CLIP_COLOR', 'CLIP_COLOR'],
    ['COLORS', 'COLORS'],
    ['TAPE_COLORS', 'TAPE_COLORS'],
    ['WATER_COLOR', 'WATER_COLOR'],
    ['COFFEE_COLOR', null],
    ['MILK_COLOR', null],
    ['TEA_COLOR', null],
    ['PLAIN_TEA_COLOR', 'PLAIN_TEA_COLOR'],
    ['DRINK_COLORS', 'DRINK_COLORS'],
    ['SKETCH_COLOR', 'SKETCH_COLOR'],
    ['STAR_KEY', 'STAR_KEY'],
  ]);
  assert.deepEqual([values.COFFEE_COLOR, values.MILK_COLOR, values.TEA_COLOR, values.PLAIN_TEA_COLOR], kinds.DRINK_COLORS.slice(1), '咖啡、牛奶、奶茶、普通茶依次排');
  const literal = `/${kinds.STAR_KEY.source}/`;
  assert.equal(fs.readFileSync(PAGE, 'utf8').split(literal).length - 1, 1, '页面里星的编号只写在 STAR_KEY 一处');
});

test('主机 notes.ts 那一份和 note-kinds.cjs 一样', () => {
  const values = assertSame(HOST, [
    ['CLIP_COLOR', 'CLIP_COLOR'],
    ['NOTE_COLORS', 'COLORS'],
    ['TAPE_COLORS', 'TAPE_COLORS'],
    ['WATER_COLOR', 'WATER_COLOR'],
    ['COFFEE_COLOR', null],
    ['MILK_COLOR', null],
    ['TEA_COLOR', null],
    ['PLAIN_TEA_COLOR', 'PLAIN_TEA_COLOR'],
    ['DRINK_COLORS', 'DRINK_COLORS'],
    ['SKETCH_COLOR', 'SKETCH_COLOR'],
    ['ID', 'NOTE_ID'],
    ['STAR_KEY', 'STAR_KEY'],
    ['NOTE_BODY_MAX', 'BODY_MAX'],
  ]);
  assert.deepEqual([values.COFFEE_COLOR, values.MILK_COLOR, values.TEA_COLOR, values.PLAIN_TEA_COLOR], kinds.DRINK_COLORS.slice(1), '咖啡、牛奶、奶茶、普通茶依次排');
});
