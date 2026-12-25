// 仅校对随包文字。命令行测试在加载传输模块之前就截断，绝不接入桌面会话。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { writePaper } = require('./pen-paper.mjs');
const { DRINK_KEYS } = require('./note-kinds.cjs');

const read = file => fs.readFileSync(path.join(__dirname, file), 'utf8');
const names = ['guide', 'reference', 'example'];
const docs = Object.fromEntries(names.flatMap(name => ['.md', '.en.md'].map(ext =>
  [name + ext, read('cli/' + name + ext)])));
const slug = text => text.toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replaceAll(' ', '-');
const digest = text => createHash('sha256').update(text).digest('hex').slice(0, 16);

// 四反引号包三反引号时，内部示例标题和链接也只属于示例。
function sections(file, text) {
  const parts = [];
  let fence = '', part;
  for (const line of text.replace(/\r\n?/g, '\n').trimEnd().split('\n')) {
    const code = line.match(/^ *(\x60{3,})(\w*)\s*$/);
    if (!fence && code) {
      fence = code[1];
      part.fences.push(code[2]);
    } else if (fence && code && !code[2] && code[1].length >= fence.length) {
      fence = '';
    } else if (!fence) {
      const heading = line.match(/^(#{1,6}) +(.+)$/);
      if (heading) {
        part = { title: heading[2], level: heading[1].length, body: '', links: [], fences: [], rows: 0 };
        parts.push(part);
      }
      assert.ok(part, file + ' 缺少开头标题');
      for (const [, link] of line.matchAll(/\[[^\]]+\]\(([^)]*)\)/g)) part.links.push(link);
      if (line.startsWith('|')) part.rows++;
    }
    part.body += line + '\n';
  }
  assert.ok(!fence, file + ' 代码块未闭合');
  assert.equal(parts[0].level, 1, file);
  return parts;
}

function codeIn(body) {
  return [...body.matchAll(/^\x60{3}(?:powershell|json)\n([\s\S]*?)^\x60{3}$|(?<!\x60)\x60([^\x60\n]+)\x60(?!\x60)/gm)]
    .map(m => m[1] || m[2]).join('\n');
}

const option = /--[a-z][\w-]*/g;
const command = /\b(?:sketch image|tray|photo|sketch|note|sticker|journal|kb|tape|day|board|work|review|sync) [a-z]+(?:-[a-z]+)*\b/g;
// 同节多次调用时，单看标记集合会漏掉把某一行的 --version 误写成 --id 的情况。
function invocations(body) {
  const calls = [];
  for (const [, block] of body.matchAll(/^\x60{3}powershell\n([\s\S]*?)^\x60{3}$/gm)) {
    for (const line of block.split('\n')) {
      const id = line.match(command) || line.match(/\b(?:status|stats|drink|jot|guide|reference)\b/);
      if (id) calls.push([id[0], ...(line.match(option) || []).sort()]);
    }
  }
  return calls;
}

function protocol(body) {
  // 只取代码中的稳定值。正文、用户样例和尖括号内的占位名可以翻译。
  const code = codeIn(body);
  const patterns = [
    command, option, /\bsearch:message\b/g, /--(?:side|lang|target|template|layout|state|art|tape-layout|frame) [a-z][-a-zA-Z]*\b/g,
    /\b(?:status|stats|drink|jot|guide|reference|personal|solo|client|todo|doing|done|auto|none|radial|LR|TD|coffee|milk|tea|plaintea|water|zh-CN)\b/g,
    /arrow-(?:up-|down-)?(?:up|down|left|right)\b|#[0-9a-f]{6}\b|\b(?:\d+,\d+|\d{2,})\b/g,
    /\b(?:week|quadrant|map|schedule|list|ledger|journal|cards|flow|goal|hub|balance|look|rain|porch|tree|toporch|totree|eat|main)\b/g,
    /\b(?:job|task|leaf|stage|todo|group|entry|moment|story|sense|idea|pack|cat)\d+[ab]?\b/g,
    /\b(?:top-left|top-right|sides|daisy|sage-tape|terracotta-tape|blue-tape|pink-tape|yellow-tape|top)\b/g,
    /"[a-zA-Z]\w*"(?=\s*:)|\b(?:sampleText|sampleLabel|kbState|autoCarry|skipReview|nextCursor|highlightColor)\b/g,
    /\b(?:updateShapes|updateEdges|addShapes|addEdges|removeShapes|note\.\w+|sketch\.\w+)\b/g,
    /\b(?:desktopPending|published|received|publishedTotal|receivedTotal|conflictTotal)\b/g,
  ];
  const tokens = patterns.flatMap(pattern => code.match(pattern) || []);
  return [...new Set(tokens)].sort();
}

// 两边同时漏写或误改，单靠中英互比发现不了。只读实际白名单和参数声明，不启动业务。
function checkInventory(source, ext) {
  const cli = read('cli/doubear.cjs'), pen = read('pen.cjs');
  for (const key of DRINK_KEYS)
    assert.ok(source['reference' + ext].includes('`' + key + '`'), ext + ' 命令参考缺少饮品 ' + key);
  const table = pen.match(/const commands = new Map\(\[([\s\S]*?)\]\);/)[1];
  const allowed = Array.from(table.matchAll(/^\s*\['([a-z -]+)', \[/gm), m => m[1]);
  assert.ok(allowed.includes('note create'));
  const fields = cli.match(/const fields = \[([^;]+)\]/)[1];
  const flags = [...Array.from(fields.matchAll(/'([\w-]+)'/g), m => m[1]),
    ...Array.from(cli.matchAll(/'?([\w-]+)'?: \{ type: '(?:boolean|string)'/g), m => m[1])];
  // 参考明确说明没有整板删除命令，仅移除这个否定句。
  const code = names.map(name => codeIn(source[name + ext].replace(/\r\n?/g, '\n')
    .replace(/不提供 `sketch delete`。|There is no `sketch delete`\./, ''))).join('\n');
  for (const id of allowed) assert.match(code, new RegExp('\\b' + id + '\\b'), ext + ' 没介绍命令 ' + id);
  for (const id of code.match(command) || []) assert.ok(allowed.includes(id), ext + ' 未定义命令 ' + id);
  const options = [...new Set(code.match(option))].sort();
  assert.deepEqual(options, flags.filter(k => k !== 'profile').map(k => '--' + k).sort(), ext + ' 对外选项与解析器不符');
}

function inspect(source) {
  const entries = Object.fromEntries(Object.entries(source).map(([file, text]) => [file, sections(file, text)]));
  const review = {};
  for (const name of names) {
    const zh = name + '.md', en = name + '.en.md';
    for (const [file, other] of [[zh, en], [en, zh]]) {
      const parts = entries[file];
      assert.ok(parts[0].links.includes(other), file + ' 缺少互链 ' + other);
      for (const part of parts) {
        for (const link of part.links) {
          const [to, anchor] = link.split('#');
          const target = to || file;
          const label = file + ' / ' + part.title + ' 坏链接 ' + link;
          assert.ok(Object.hasOwn(entries, target), label);
          if (link !== other || part !== parts[0]) assert.equal(target.endsWith('.en.md'), file.endsWith('.en.md'), label);
          if (link.includes('#')) assert.equal(entries[target].filter(p => slug(p.title) === anchor).length, 1, label);
        }
      }
    }
    assert.equal(entries[zh].length, entries[en].length, name + ' 中英章节数量不一');
    review[name] = entries[zh].map((a, i) => {
      const b = entries[en][i], where = name + ' / ' + a.title + ' ↔ ' + b.title;
      assert.equal(b.level, a.level, where + ' 标题层级');
      assert.equal(b.rows, a.rows, where + ' 表格行');
      assert.deepEqual(b.fences, a.fences, where + ' 示例代码块');
      assert.deepEqual(protocol(b.body), protocol(a.body), where + ' 命令或参数不一致');
      assert.deepEqual(invocations(b.body), invocations(a.body), where + ' 示例逐行命令或参数不一致');
      return [a.title, b.title, digest(a.body.trimEnd()), digest(b.body.trimEnd())];
    });
  }
  return review;
}

function verify(source) {
  const review = inspect(source);
  const saved = JSON.parse(read('bilingual-docs.json'));
  for (const [name, rows] of Object.entries(review)) {
    assert.equal(saved[name].length, rows.length, name + ' 章节变动待校对');
    rows.forEach(([zh, en, a, b], i) => {
      const [left, right, x, y] = saved[name][i];
      const where = name + ' / ' + zh + ' ↔ ' + en;
      assert.deepEqual([zh, en], [left, right], where + ' 标题对应关系待校对');
      assert.ok(a === x && b === y, where + (a === x ? ' 仅英文' : b === y ? ' 仅中文' : ' 双语') + '正文有改动，需复核');
    });
  }
}

// 打印候选行供人工复核。测试本身绝不写回清单。
if (require.main === module && process.argv[2] === '--review') {
  for (const [name, rows] of Object.entries(inspect(docs))) {
    console.log(name);
    for (const row of rows) console.log(JSON.stringify(row));
  }
  return;
}

test('白皮书、命令参考、示例按章配对，互链与锚点、协议、表格、代码块和校对记录一致', () => {
  verify(docs);
  verify(Object.fromEntries(Object.entries(docs).map(([file, text]) => [file, text.replace(/\r?\n/g, '\r\n')])));
  const files = require('./package.json').build.files;
  assert.ok(files.includes('cli/**'));
  for (const name of ['bilingual-docs.json', 'bilingual-docs.test.cjs', 'language.test.cjs', 'handbook.test.cjs'])
    assert.ok(!files.some(pattern => typeof pattern === 'string' && path.matchesGlob(name, pattern)), name);
});

test('每版分别对照命令白名单与解析器，双语一起写错也报错', () => {
  for (const ext of ['.md', '.en.md']) {
    checkInventory(docs, ext);
    const bad = Object.fromEntries(Object.entries(docs).map(([file, body]) =>
      [file, body.replaceAll('tray apply', 'tray erase')]));
    assert.throws(() => checkInventory(bad, ext), /没介绍命令 tray apply/);
    const file = 'reference' + ext;
    const noTea = { ...docs, [file]: docs[file].replaceAll('plaintea', 'tea') };
    assert.throws(() => checkInventory(noTea, ext), /命令参考缺少饮品 plaintea/);
  }
});

test('内存负例能定位缺章、坏链接、串版、单边改字和命令参数漂移', () => {
  for (const [file, from, to, error] of [
    ['example.en.md', '## A detail to keep', 'A detail to keep', /example 中英章节/],
    ['reference.en.md', 'guide.en.md#quick-entries', 'guide.en.md#missing', /坏链接 guide.en.md#missing/],
    ['guide.en.md', '(reference.en.md)', '(reference.md)', /坏链接 reference.md/],
    ['example.en.md', 'rain out', 'wind out', /A detail to keep 仅英文正文/],
    ['guide.md', '少用「今日总结」', '少写「总结」', /格式速查.*仅中文正文/],
    ['reference.en.md', 'tray apply --id', 'tray erase --id', /Desktop boxes 命令或参数/],
    ['reference.en.md', 'work clear-reports --days', 'work clear-reports --date', /Journal from chats 命令或参数/],
    ['reference.en.md', 'review status', 'review start', /Daily digest progress 命令或参数/],
    ['reference.en.md', 'sync enable --folder', 'sync enable --file', /Folder sync 命令或参数/],
    ['guide.en.md', 'search:message', 'search:other', /Journal from chats 命令或参数/],
    ['reference.en.md', '--tape-count 2', '--tape-size 2', /photo edits 命令或参数/],
    ['reference.en.md', 'guide --lang en', 'guide --lang fr', /command reference 命令或参数/],
    ['guide.en.md', /plaintea/g, 'tea', /Quick entries 命令或参数/],
    ['reference.en.md', 'note unstar --id $p.id --version', 'note unstar --id $p.id --id', /whole note 示例逐行命令或参数/],
    ['reference.en.md', '190,000', '191,000', /general commands 命令或参数/],
    ['reference.en.md', 'job0a', 'job9a', /templates 命令或参数/],
  ]) {
    assert.throws(() => verify({ ...docs, [file]: docs[file].replace(from, to) }), error, file + ' ' + from);
  }
  verify(docs);
});

test('中英雨衣示例仍能解析为标题、重点、分支图和尺寸表，JSON 示例语法有效', () => {
  for (const file of ['example.md', 'example.en.md']) {
    const { text, marks } = JSON.parse(writePaper(docs[file]));
    assert.match(text, /^❖/);
    assert.equal(text.match(/〓/g).length, 2);
    assert.ok(Object.keys(marks.hl).length);
    assert.ok(text.includes('```mermaid') && text.includes('```table'), file);
    assert.match(text, /8[\s\S]*10/);
  }
  for (const text of Object.values(docs))
    for (const m of text.matchAll(/^```json\r?\n([\s\S]*?)^```$|--json '([^']+)'/gm)) JSON.parse(m[1] || m[2]);
});

// 子进程执行真实入口。保留 Node 的参数和退出语义，禁止加载传输层，不继承任何目标目录。
const cli = path.join(__dirname, 'cli', 'doubear.cjs');
function offline(...args) {
  const isolate = [
    "const Module = require('node:module'), load = Module._load",
    "Module._load = function (id, ...rest) {",
    "  if (id.includes('transport')) process.exit(91)",
    "  return load.call(this, id, ...rest)",
    "}",
    "Module.runMain()",
  ].join('\n');
  const result = spawnSync(process.execPath, ['-e', isolate, cli, ...args], {
    windowsHide: true, encoding: 'utf8', env: {}, timeout: 10000,
  });
  if (result.error) throw result.error;
  assert.notEqual(result.status, 91, args.join(' ') + ' 不应加载传输层');
  return result;
}

test('离线入口只读四个固定文件，默认、帮助、显式中英输出逐字节一致', () => {
  const cases = [[[], 'guide.md'], [['-h'], 'guide.md'], [['--help'], 'guide.md']];
  for (const name of ['guide', 'reference']) {
    cases.push([[name], name + '.md'], [[name, '--lang', 'zh-CN'], name + '.md'],
      [[name, '--lang', 'en'], name + '.en.md'], [['--lang=en', name], name + '.en.md']);
  }
  for (const [args, file] of cases) {
    const result = offline(...args);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.equal(result.stdout, docs[file], args.join(' '));
  }
});

test('无效、空、缺失、重复和非文档 --lang 均在文件输入和业务传输前拒绝', () => {
  for (const args of [
    ['guide', '--lang', '../example'], ['reference', '--lang='], ['guide', '--lang'],
    ['reference', '--lang', 'en', '--lang=zh-CN'], ['guide', '--lang=en', '--lang', 'en'],
    ['--lang', 'en'], ['--help', '--lang', 'en'], ['status', '--lang', 'zh-CN'],
    ['jot', '--lang=en', '正文'], ['sketch', 'create', '--template', 'week', '--lang', 'en'],
    ['photo', 'add', '--file', 'missing', '--lang', 'en'], ['drink', 'water', '--lang=en', '--help'],
  ]) {
    const result = offline(...args);
    assert.equal(result.status, 1, args.join(' '));
    assert.equal(result.stdout, '');
    const error = JSON.parse(result.stderr);
    assert.equal(error.ok, false);
    assert.match(error.error, /--lang/);
  }
});

test('逐版走查雨衣贴、独立相纸、周计划增改与按日期查历史，只用内存替身', async () => {
  const { createPen } = require('./pen.cjs');
  for (const locale of ['zh-CN', 'en']) {
    const ext = locale === 'en' ? '.en.md' : '.md';
    const ref = docs['reference' + ext];
    const current = { date: '2026-12-21', notes: [], assets: [] };
    const past = { date: '2026-12-18', notes: [], assets: [] };
    const notes = {
      snapshot: () => ({ user: { id: 1 }, today: current.date }),
      penDay: date => date === past.date ? past : current,
      getNote: id => current.notes.find(n => n.noteId === id),
      add({ body, formatVersion, ...placement }) {
        const row = { noteId: 'sample-' + current.notes.length, body, formatVersion, placement, status: 'saved' };
        current.notes.push(row);
        return row;
      },
      edit(id, body) { notes.getNote(id).body = body; },
      flush: () => ({ unsaved: [] }),
      uploadImage(asset) { current.assets.push(asset); return { ok: true }; },
    };
    const pen = createPen({ notes, available: () => true, interfaceLanguage: () => locale,
      town: { paperWidth: () => 1080, footprint: p => p, canEditPaper: () => true } });
    const text = docs['example' + ext];
    const note = await pen({ command: 'note create', text });
    assert.match((await pen({ command: 'note read', id: note.id })).note.text, /```mermaid/);
    const caption = ref.match(/photo add --file desktop\/assets\/pet\.png --near \$p\.id --caption '([^']+)'/)[1];
    const photo = await pen({ command: 'photo add', name: 'sample.gif', near: note.id, caption,
      data: 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==' });
    assert.equal(current.assets[0].noteId, null);
    assert.equal(current.assets[0].placement.labelText, caption);
    assert.equal(photo.status, 'local');

    const [, title, data] = ref.match(/sketch create --template week --sections 3 --title '([^']+)' --json '([^']+)'/);
    const { id } = await pen({ command: 'sketch create', template: 'week', sections: 3, title, data });
    const readBoard = async () => (await pen({ command: 'sketch read', id })).sketch;
    const before = await readBoard();
    const patch = ref.match(/sketch patch .*?--json '([^']+)'/)[1];
    await pen({ command: 'sketch patch', id, version: before.version, data: patch });
    const after = await readBoard();
    const job = (board, key) => board.shapes.find(s => s.id === key);
    assert.equal(job(after, 'job0a').text, JSON.parse(data).edits.job0a);
    assert.equal(job(after, 'job0b').text, JSON.parse(patch).updateShapes[0].text);
    assert.equal(job(after, 'job0b').sampleText, job(before, 'job0b').sampleText);
    assert.equal(job(after, 'job0a').sampleText, locale === 'en' ? 'Book spot' : '确认摊位');
    await assert.rejects(pen({ command: 'sketch patch', id, version: before.version, data: patch }), /version/);
    past.notes.push(structuredClone(current.notes[0]));
    const day = await pen({ command: 'journal day', date: past.date });
    assert.equal(day.date, past.date);
    assert.equal(day.notes.length, 1);
    assert.equal(day.photos.length, 0);
    assert.equal(notes.snapshot().today, current.date);
  }
});

test('中英收纳方案用虚构快捷方式预览，取消时停在 plan，重新盘点仍在原处', async () => {
  const { trayPlanner } = require('./pen-tray.cjs');
  for (const file of ['reference.md', 'reference.en.md']) {
    const plan = JSON.parse(docs[file].match(/```json\r?\n([\s\S]*?)```/)[1]);
    const all = plan.move.flatMap(move => move.keys).map((key, n) =>
      ({ key, name: 'Sample ' + n, parsePath: 'sample-' + n + '.lnk', isVirtual: false }));
    const boxes = [plan.move[0].to, plan.dissolve[0]].map((id, i) => ({
      id, title: 'Box ' + i, items: i ? [all[1], all[5]] : [], x: i * 400, y: 60, cols: 3, rows: 2,
    }));
    const initial = structuredClone(boxes);
    const run = trayPlanner({
      store: { readable: true, listBoxes: () => structuredClone(boxes), looseDesktopItems: () => all.filter(i => !boxes[1].items.includes(i)),
        saveArrangement: () => assert.fail('预览不得保存') },
      enumerate: () => all, areas: () => [{ x: 0, y: 0, width: 1920, height: 1080 }], point: () => ({ x: 0, y: 0 }),
    });
    const list = () => run({ command: 'tray list' }, 'sample', () => {});
    const before = await list();
    const preview = await run({ command: 'tray plan', version: before.version, data: JSON.stringify(plan) }, 'sample', () => {});
    assert.equal(preview.preview, true);
    assert.equal(preview.changes.length, 6);
    assert.equal(preview.created[0].title, plan.create[0].title);
    assert.deepEqual(preview.dissolved, plan.dissolve);
    assert.deepEqual(await list(), before);
    assert.deepEqual(boxes, initial);
  }
});
