const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { create } = require('../assets/looseleaf/language.js');

const read = file => fs.readFileSync(path.join(__dirname, file), 'utf8');
const web = '../services/doubear/web/';
const shared = '../assets/looseleaf/';

test('托盘和安装器共用墨蓝灰图标，七档均是独立透明 PNG', () => {
  const pkg = require('./package.json');
  const file = pkg.build.win.icon;
  assert.equal(file, 'assets/icon.ico');
  assert.match(read('main.cjs'), /path\.join\(__dirname, 'assets', 'icon\.ico'\)/);
  const ico = fs.readFileSync(path.join(__dirname, file));
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  assert.equal(ico.readUInt16LE(2), 1);
  assert.equal(ico.readUInt16LE(4), sizes.length);
  for (const [index, size] of sizes.entries()) {
    const entry = 6 + 16 * index;
    assert.equal(ico[entry] || 256, size);
    assert.equal(ico[entry + 1] || 256, size);
    const offset = ico.readUInt32LE(entry + 12);
    const length = ico.readUInt32LE(entry + 8);
    assert.ok(offset + length <= ico.length);
    assert.equal(ico.toString('hex', offset, offset + 8), '89504e470d0a1a0a');
    assert.deepEqual([ico.readUInt32BE(offset + 16), ico.readUInt32BE(offset + 20), ico[offset + 25]], [size, size, 6]);
  }
});

test('管理登录、单机设置和管理中心始终保留字标，仅更新右侧标题', () => {
  const html = read(web + 'admin.html');
  assert.match(html, /looseleaf\/brand\.css/);
  assert.match(html, /Notep<b>AI<\/b>r/);
  const script = read(web + 'admin.js');
  const { context, get, run, language } = page();
  run(shared + 'admin-words.js');
  context.window = { notePairLocale: {} };
  context.document.addEventListener = () => {};
  context.document.querySelectorAll = () => [];
  vm.runInContext(script.slice(script.indexOf('const t = '), script.indexOf('const PAGES')), context);
  context.$ = get;
  for (const [view, personal, title] of [['setup', false, '管理中心'], ['login', false, '管理登录'],
    ['panel', false, '管理中心'], ['panel', true, '我的设置']]) {
    context.personal = personal;
    context.show(view);
    assert.equal(context.document.body.dataset.view, view);
    assert.equal(get('adminTitle').textContent, title);
    assert.equal(context.document.title, 'NotePair · ' + title);
    language('en');
    const english = personal ? 'My settings' : view === 'login' ? 'Admin sign-in' : 'Admin center';
    assert.equal(get('adminTitle').textContent, english);
    assert.equal(context.document.title, 'NotePair · ' + english);
    language('zh-CN');
    assert.equal(get('adminTitle').textContent, title);
    assert.equal(get('logout').hidden, personal || view !== 'panel');
    for (const section of ['login', 'setup', 'panel']) assert.equal(get(section).hidden, section !== view);
  }
});

test('登录、管理和手册在字标下方显示本地化署名，产品名与角色名分开', () => {
  const css = read(shared + 'brand.css');
  assert.match(css, /\.brand-label\s*\{[^}]*flex-direction:\s*column;[^}]*align-items:\s*flex-start;/);
  for (const [file, key] of [[web + 'index.html', 'auth.bearName'], [web + 'admin.html', 'admin.bearName'],
    ['handbook/index.html', 'guide.bear']]) {
    const html = read(file);
    assert.equal(html.match(/id="brandName"/g)?.length, 1, file);
    assert.match(html, /aria-describedby="brandName"/);
    const label = html.match(/<span class="brand-label">\s*<span>Notep<b>AI<\/b>r<\/span>\s*<span class="brand-name" id="brandName" data-msg="([\w.]+)"><\/span>\s*<\/span>/);
    assert.equal(label?.[1], key, file);
    assert.ok(!html.includes(key + ':title'), file);
  }
});

test('登录与连接共用反白字标，图形拼写和可访问名称分开，随包只需公共资源', () => {
  for (const html of [read(web + 'index.html'), read('connect.html')]) {
    assert.match(html, /looseleaf\/brand\.css/);
    assert.match(html, /class="brand-band" data-msg="auth\.app:aria-label"/);
    assert.match(html, /class="brand-mark" aria-hidden="true"/);
    assert.match(html, /<span>Notep<b>AI<\/b>r<\/span>/);
    assert.doesNotMatch(html, /assets\/pet\.png|docs\/|file:\/\//);
  }
  assert.match(read('connect.html'), /data-msg="auth\.bearName:title"/);
  assert.doesNotMatch(read(web + 'page.css'), /bear-sitting\.png/);
  assert.doesNotMatch(read(web + 'index.html'), /id="authTitle"/);
  assert.doesNotMatch(read(web + 'page.css'), /auth__card::before|#stage::before/);
  assert.match(read(shared + 'brand.css'), /url\("\.\/brand-bear\.png"\)/);
  const png = fs.readFileSync(path.join(__dirname, shared, 'brand-bear.png'));
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20), png[25]], [192, 192, 6]);
  assert.ok(require('./package.json').build.extraResources.some(r =>
    r.from === '../assets/looseleaf' && r.to === 'assets/looseleaf' && !r.filter));
});

function page() {
  const nodes = new Map();
  const get = id => {
    if (!nodes.has(id)) nodes.set(id, {
      classList: { toggle() {} }, parentElement: {}, value: '',
      addEventListener(type, fn) { this[type] = fn; },
      setAttribute(key, value) { this[key] = value; },
      replaceChildren(child) { this.child = child; },
    });
    return nodes.get(id);
  };
  const NotePair = create('zh-CN');
  const document = { getElementById: get, querySelector: get, createElement: get, body: { dataset: {} } };
  const context = vm.createContext({ document, NotePair, URLSearchParams });
  const run = file => vm.runInContext(read(file), context, { filename: file });
  run(shared + 'auth-words.js');
  return { context, get, run, language: NotePair.set };
}

test('注册与登录切换时保留输入和错误，换语言不再次请求', async () => {
  const { context, get, run, language } = page();
  const calls = [];
  context.fetch = async url => {
    calls.push(url);
    return { ok: url.endsWith('/status'), json: async () => ({ hasUsers: true, error: '这个名字已经有人用了' }) };
  };
  run(web + 'page.js');
  await new Promise(resolve => setImmediate(resolve));
  get('authRegisterTab').click();
  get('authName').value = '晚风';
  get('authPw').value = 'test-only';
  await get('authForm').submit({ preventDefault() {} });
  assert.equal(get('authMsg').textContent, '这个名字已经有人用了');
  language('en');
  assert.equal(get('authRegisterTab')['aria-pressed'], 'true');
  assert.equal(get('authSubmit').textContent, 'Create account');
  assert.equal(get('authHint').textContent, 'Choose a name for your journal account.');
  assert.equal(get('authMsg').textContent, 'That name is taken.');
  assert.equal(get('authPw').autocomplete, 'new-password');
  get('authLoginTab').click();
  assert.equal(get('authSubmit').textContent, 'Sign in');
  assert.equal(get('authMsg').textContent, '');
  language('zh-CN');
  assert.equal(get('authSubmit').textContent, '登录');
  assert.equal(get('authLoginTab')['aria-pressed'], 'true');
  assert.equal(get('authName').value, '晚风');
  assert.equal(get('authPw').value, 'test-only');
  assert.deepEqual(calls, ['/api/auth/status', '/api/auth/register']);
});

test('浏览器已登录时，退出入口位于隐藏的登录表单之外，保留原账号名', async () => {
  assert.match(read(web + 'index.html'), /<\/form>\s*<p class="auth__msg" id="authMsg"/);
  const { context, get, run, language } = page();
  context.fetch = async () => ({ ok: true, json: async () => ({ user: { name: '微雨' } }) });
  run(web + 'page.js');
  await new Promise(resolve => setImmediate(resolve));
  language('en');
  assert.equal(get('authForm').hidden, true);
  assert.match(get('authHint').textContent, /微雨/);
  assert.equal(get('authMsg').child.textContent, 'Sign out');
});

test('连接中及失败后切换语言，不重复提交或覆盖手填地址', async () => {
  const { context, get, run, language } = page();
  const calls = [];
  let finish;
  context.location = { search: '' };
  context.window = { bearHost: { connect(value) {
    calls.push(value);
    return new Promise(resolve => { finish = resolve; });
  } } };
  run('connect.js');
  get('input').value = 'https://journal.example';
  const request = get('form').submit({ preventDefault() {} });
  language('en');
  assert.equal(get('#message').textContent, 'Connecting…');
  assert.equal(get('button').disabled, true);
  finish('没连上这台主机。看看地址和端口，确认主机已经启动。');
  await request;
  assert.equal(get('button').disabled, false);
  assert.match(get('#message').textContent, /address and port/);
  language('zh-CN');
  assert.match(get('#message').textContent, /没连上这台主机/);
  assert.equal(get('input').value, 'https://journal.example');
  assert.deepEqual(calls, ['https://journal.example']);
});
