// 来信：本机读过的记号、主机来信的清洗、取信与接线。真实窗口里的一摞和拆信由 scripts/verify-town.mjs --town 验证。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLetterReads, cleanLetters, hasUnread } = require('./letter-reads.cjs');
const { createNotesDesktop } = require('./notes-local.cjs');
const { readFeel } = require('./fx-layer.cjs');

const SENT = { key: '0.2.0@2026-11-18T03:00:00.000Z', number: '0.2.0', major: '0.2', series: '纸会回信', title: '熊开始写信了', opening: '以后有什么新变化，熊会写信告诉你。', changes: ['一', '二', '三'], date: '2026-11-18' };
const OLD = { ...SENT, key: '0.1.0@2026-11-10T03:00:00.000Z', number: '0.1.0', major: '0.1', series: '新的开始', title: '熊来了' };
const DRAFT = { ...SENT, key: '0.2.1@draft', number: '0.2.1', title: '草稿一封', draft: true };

test('来信清洗：只留信上要写的字段，长度封顶，坏条目丢掉', () => {
  const list = cleanLetters([
    { ...SENT, extra: '<script>', title: '很'.repeat(40), changes: ['a', 3, '', 'b'] },
    { number: 'x', key: 'k' },
    { number: '0.1.0' },
    null,
    { ...DRAFT, draft: 'yes' },
  ]);
  assert.equal(list.length, 2);
  assert.equal(list[0].extra, undefined);
  assert.equal([...list[0].title].length, 24);
  assert.deepEqual(list[0].changes, ['a', 'b']);
  assert.equal(list[1].draft, undefined, '只有 true 才算草稿');
  assert.deepEqual(cleanLetters('不是数组'), []);
});

test('读过只记在本机：打开过的已寄出来信算读过，草稿和不认识的 key 不记', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doubear-letters-'));
  const file = path.join(dir, 'letters-read.json');
  try {
    const reads = createLetterReads(file);
    const letters = [SENT, OLD, DRAFT];
    assert.deepEqual(reads.list(), []);
    assert.equal(hasUnread(letters, reads.list()), true);
    assert.deepEqual(reads.mark(DRAFT.key, letters), [], '草稿不记');
    assert.deepEqual(reads.mark('9.9.9@x', letters), [], '主机没给过的不记');
    reads.mark(SENT.key, letters);
    reads.mark(SENT.key, letters);
    assert.deepEqual(reads.list(), [SENT.key]);
    assert.equal(hasUnread(letters, reads.list()), true, '0.1.0 还没读');
    reads.mark(OLD.key, letters);
    assert.equal(hasUnread(letters, reads.list()), false, '草稿不点亮封蜡');
    // 收回后再寄出：key 变了，封蜡再亮一次。
    assert.equal(hasUnread([{ ...SENT, key: '0.2.0@2026-11-19T00:00:00.000Z' }], reads.list()), true);
    // 写坏的文件当没读过，不报错。
    fs.writeFileSync(file, '{坏了');
    assert.deepEqual(createLetterReads(file).list(), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('取信：登录后读主机的 /api/letters，没登录或主机拒绝时给 null', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'doubear-letters-m2-'));
  let signedIn = true;
  let letterStatus = 200;
  const calls = [];
  const reply = (status, body) => ({ status, json: async () => body });
  const fetchImpl = async (url) => {
    const u = new URL(url);
    calls.push(u.pathname);
    if (!signedIn) return reply(401, { needLogin: true });
    if (u.pathname === '/api/notes/status') return reply(200, { user: { id: 'u-a', name: 'a' }, timezone: 'Asia/Singapore', today: '2026-11-18' });
    if (u.pathname === '/api/notes/day') return reply(200, { date: u.searchParams.get('date'), today: '2026-11-18', notes: [] });
    if (u.pathname === '/api/letters') return reply(letterStatus, { letters: [SENT] });
    return reply(200, {});
  };
  const notes = createNotesDesktop({ root, serverUrl: 'http://host.test', fetchImpl, now: () => new Date('2026-11-18T04:00:00Z') });
  try {
    assert.equal(await notes.letters(), null, '还没确认身份时不去取');
    assert.ok(await notes.start());
    assert.deepEqual(await notes.letters(), [SENT]);
    letterStatus = 500;
    assert.equal(await notes.letters(), null);
    assert.ok(calls.includes('/api/letters'));
  } finally {
    await notes.shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('信封保留完整编号和标题，拆信后日戳按信上的日期显示，未填日期不盖戳', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'assets', 'looseleaf', 'letter.js'), 'utf8');
  const element = tag => ({
    tag, children: [], style: { setProperty() {} }, classList: { add() {} },
    setAttribute(name, value) { this[name] = value; },
    append(...nodes) { this.children.push(...nodes); },
    get childElementCount() { return this.children.length; },
  });
  const window = { NotePair: require('../assets/looseleaf/language.js').create('zh-CN') };
  const words = fs.readFileSync(path.join(__dirname, '..', 'assets', 'looseleaf', 'letter-words.js'), 'utf8');
  new Function('NotePair', words)(window.NotePair);
  new Function('window', 'document', source)(window, { createElement: element, createElementNS: (_, tag) => element(tag) });
  const { envelope, paper } = window.LetterPaper;
  const letter = { ...SENT, title: '桌上多了玻璃收纳盒' };
  const cover = envelope(letter);
  assert.equal(cover['aria-label'], '0.2.0 · 桌上多了玻璃收纳盒');
  const flap = cover.children.find(el => el.className === 'letter-flap');
  assert.equal(flap.children.find(el => el.className === 'letter-number').textContent, 'No. 0.2.0');
  assert.equal(flap.children.find(el => el.className === 'letter-subject').textContent, letter.title);
  const date = data => paper(data).children.find(el => el.tag === 'header').children.find(el => el.tag === 'time');
  const stamp = date(letter);
  assert.equal(stamp.dateTime, letter.date);
  assert.deepEqual(stamp.children.slice(1).map(el => el.textContent), ['NotePair', '2026.11.18', '寄出']);
  assert.equal(date({ ...DRAFT, date: '' }), undefined);
});

test('来信接线：只有小镇窗口能取信记读过；页面先载信纸再载一摞；手感有 letter 一组', () => {
  const core = fs.readFileSync(path.join(__dirname, 'town.cjs'), 'utf8');
  for (const channel of ['town:letters', 'town:letter-read']) {
    const at = core.indexOf(`'${channel}'`);
    assert.ok(at > 0, `缺 ${channel}`);
    assert.match(core.slice(at, at + 160), /!board \|\| ownWindow\(event\) !== board/);
  }
  const main = fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8');
  assert.match(main, /letterReads: createLetterReads\(path\.join\(app\.getPath\('userData'\), 'letters-read\.json'\)\)/);

  const html = fs.readFileSync(path.join(__dirname, 'town.html'), 'utf8');
  const order = [
    '../assets/looseleaf/letter.js', 'town.js', 'town-drinks.js', 'town-stamps.js', 'town-calendar.js',
    'town-kit.js', 'town-sheets.js', 'town-float.js', 'town-boot.js', 'letter-stack.js',
  ].map(src => html.indexOf(`<script src="${src}">`));
  assert.ok(order.every((at, i) => at > 0 && (i === 0 || order[i - 1] < at)));
  assert.match(html, /href="\.\.\/assets\/looseleaf\/letter\.css"/);
  // 入口在右上角一排：信封、门、「—」，不在文具角、也不在「⋯」里。
  const nav = html.slice(html.indexOf('<nav'), html.indexOf('</nav>'));
  assert.ok(nav.indexOf('id="letters"') < nav.indexOf('id="exit"') && nav.indexOf('id="exit"') < nav.indexOf('id="hide"'));
  const css = fs.readFileSync(path.join(__dirname, 'town.css'), 'utf8');
  assert.match(css, /^\.bar \{[^}]*justify-content: flex-end/m);
  const kit = html.slice(html.indexOf('<aside id="kit"'), html.indexOf('</aside>'));
  assert.doesNotMatch(kit, /letter/);

  const stack = fs.readFileSync(path.join(__dirname, 'letter-stack.js'), 'utf8');
  assert.match(stack, /prefers-reduced-motion: reduce/);
  assert.doesNotMatch(stack, /tear|撕掉|innerHTML/, '来信不能撕，也不拼 HTML');
  assert.doesNotMatch(stack, /Audio|audio|play\(/, '不做声音');
  const shared = fs.readFileSync(path.join(__dirname, '..', 'assets', 'looseleaf', 'letter.js'), 'utf8');
  assert.doesNotMatch(shared, /innerHTML/);

  const feel = readFeel();
  const file = JSON.parse(fs.readFileSync(path.join(__dirname, 'feel.json'), 'utf8'));
  assert.deepEqual(Object.keys(feel.letter).sort(), Object.keys(file.letter).sort());
  for (const key of ['flyMs', 'tenseMs', 'tension', 'popMs', 'slideMs', 'unfoldMs', 'foldMs', 'flipMs']) assert.ok(Number.isFinite(feel.letter[key]), key);

  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
  for (const name of ['letter-reads.cjs', 'letter-stack.js']) assert.ok(pkg.build.files.includes(name), `打包清单缺 ${name}`);
  assert.ok(pkg.build.extraResources.some(entry => entry.from === '../assets/looseleaf'), '共用信纸跟着 looseleaf 一起打包');
});
