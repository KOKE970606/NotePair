// 用主进程和预加载替身点菜单、收发纸条。不会创建真实桌面窗口。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { languageMenu } = require('./language-menu.cjs');
const source = fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8');
const menu = source.slice(source.indexOf('let checkPaperTimer;'), source.indexOf("ipcMain.on('pet:drag-start'"));

function fixture(locale) {
  const listeners = {}, paper = [], times = new Map();
  const pet = {}, rect = { x: -120, y: 0, width: 90, height: 90 };
  const info = { started: true, busy: false, enabled: true, at: Date.now() };
  let current = { phase: 'idle' }, checks = 0, items, id = 0;
  const ctx = vm.createContext({
    ipcMain: { on(name, fn) { listeners[name] = fn; } },
    fxLayer: { parcelTip: (data, bounds) => paper.push({ data, bounds }) },
    fromPet: e => e === pet, petWin: pet, bearBounds: () => rect, quitting: false, quitSettled: false,
    parcelUpdater: () => ctx.updater,
    app: { getVersion: () => '0.7.2', isPackaged: true }, localUpdate: null,
    updater: {
      inspection: () => info, status: () => current,
      manualCheck() { ++checks; info.busy = true; },
    },
    setTimeout(fn, ms) { times.set(++id, { fn, ms }); return id; },
    clearTimeout(i) { times.delete(i); },
    languages: languageMenu({ initial: locale }),
    Menu: { buildFromTemplate: rows => ({ popup() { items = rows; } }) }, quitFromMenu() {},
  });
  vm.runInContext(menu, ctx);
  listeners['pet:menu']({});
  assert.equal(items, undefined);
  listeners['pet:menu'](pet);
  const item = items.find(entry => entry.label === (locale === 'en' ? 'Check for updates' : '检查更新'));
  assert.ok(item);
  return {
    info, times, paper, rect, item, checks: () => checks, ctx,
    tip: (data, e = pet) => listeners['pet:parcel-tip'](e, data),
    status(value) { current = value; },
    tick() {
      assert.equal(times.size, 1);
      const [[key, { fn, ms }]] = times;
      times.delete(key);
      fn();
      return ms;
    },
  };
}

test('只允许有熊主框架显示限长纯文本，菜单与悬停互不抢收起时机', () => {
  const f = fixture('zh-CN');
  const data = { title: '正在准备恢复包', lines: ['GitHub'], progress: 0.25, url: '丢弃' };
  f.tip(data, {});
  f.tip({ ...data, lines: Array(6).fill('长') });
  f.tip({ ...data, lines: ['x\nx'] });
  f.tip({ ...data, title: 'x'.repeat(97) });
  assert.equal(f.paper.length, 0);
  f.item.click();
  assert.equal(f.checks(), 1);
  assert.equal(f.paper.at(-1).data.title, '正在检查更新…');
  f.tip(null);
  assert.equal(f.paper.length, 1);
  f.tip(data);
  const last = f.paper.at(-1);
  assert.equal(last.bounds, f.rect);
  assert.equal(last.data.url, undefined);
  assert.equal(last.data.progress, 0.25);
  assert.equal(f.times.size, 0);
  f.tip(null);
  assert.equal(f.paper.at(-1).data, null);
  f.ctx.quitting = true;
  f.item.click();
  assert.equal(f.checks(), 1);
});

test('进入更新退出流程后包裹仍能显示保存、备份和安装，普通退出和销毁后不唤起动画层', () => {
  const f = fixture('zh-CN');
  f.ctx.quitting = true;
  f.tip({ title: '普通退出', lines: [] });
  assert.equal(f.paper.length, 0);
  for (const stage of ['verifying', 'saving', 'backup', 'installing']) {
    f.status({ phase: 'installing', version: '0.7.3', detail: { stage } });
    f.tip({ title: stage, lines: [] });
    assert.equal(f.paper.at(-1).data.title, stage);
  }
  f.ctx.quitSettled = true;
  f.tip({ title: '迟到的消息', lines: [] });
  f.item.click();
  assert.equal(f.paper.length, 4);
  assert.equal(f.checks(), 0);
});

test('主动检查反馈版本、检查时间、结果和中英失败提示，下载中不重复查新', () => {
  for (const locale of ['zh-CN', 'en']) {
    const f = fixture(locale);
    f.item.click();
    f.item.click();
    assert.equal(f.checks(), 1);
    f.info.busy = false;
    f.info.enabled = false;
    f.info.version = '0.7.3';
    assert.equal(f.tick(), 300);
    const result = f.paper.at(-1).data;
    assert.match(result.title, /0\.7\.3/);
    assert.match(result.lines[0], /0\.7\.2/);
    assert.match(result.lines[1], /上次检查|Last checked/);
    assert.match(result.lines[2], /已关闭|are off/);
    assert.ok(f.tick() >= 4900);
    assert.equal(f.paper.at(-1).data, null);
    delete f.info.version;
    const title = (reason, phase) => f.ctx.updatePaper({ ...f.info, reason }, { phase }, false).title;
    assert.match(title(), /暂时没有新版|No new version/);
    assert.match(title('network'), /更新源|update source/);
    assert.match(title('verify'), /校验|Verification/);
    assert.match(title('disk'), /磁盘|space/);
    assert.match(title('failed'), /安装失败|Installation failed/);
    f.info.busy = true;
    f.status({ phase: 'downloading', version: '0.7.3', progress: 0.4 });
    f.item.click();
    assert.equal(f.checks(), 1);
    assert.equal(f.paper.at(-1).data.progress, 0.4);
    f.info.busy = false;
    f.status({ phase: 'ready', version: '0.7.3' });
    f.tick();
    assert.match(f.paper.at(-1).data.title, /点包裹|Click the parcel/);
  }
});

test('自用主机按实际字节显示速度和剩余时间，下载失败只使用原有渠道', async () => {
  const code = fs.readFileSync(path.join(__dirname, 'updater.cjs'), 'utf8');
  const events = [], urls = [];
  const body = Buffer.alloc(16000, 64);
  const crypto = require('node:crypto');
  const manifest = { version: '0.7.3', file: 'setup.exe', size: body.length,
    sha256: crypto.createHash('sha256').update(body).digest('hex') };
  let time = 1000;
  const ctx = vm.createContext({
    setTimeout, clearTimeout, crypto, Buffer, path, AbortController, Date: { now: () => time },
    serverUrl: 'https://sample.invalid', updatesDir: 'sample', lastCheck: {}, pinnedCert: 'test-only',
    validFile: () => false, signatureOk: () => true, setStatus: status => events.push(status),
    fsp: { mkdir() {}, writeFile(_file, data) { assert.deepEqual(data, body); }, rename() {} },
    async fetch(url) {
      urls.push(url);
      return new Response(new ReadableStream({
        pull(c) { time += 1000; c.enqueue(body.subarray(0, 8000)); if (this.got) c.close(); this.got = true; },
      }, { highWaterMark: 0 }));
    },
  });
  vm.runInContext(code.slice(code.indexOf('  async function download('), code.indexOf('  function askReady(')), ctx);
  assert.ok(await ctx.download(manifest));
  assert.equal(events[0].progress, 0);
  const { detail } = events[1];
  assert.equal(detail.source, 'private');
  assert.equal(detail.bytes, 8000);
  assert.equal(detail.speed, 8000);
  assert.equal(detail.eta, 1);
  assert.equal(events.at(-1).detail.stage, 'verifying');
  assert.equal(await ctx.download({ ...manifest, sha256: '0'.repeat(64) }), null);
  assert.equal(ctx.lastCheck.reason, 'verify');
  assert.deepEqual(urls, Array(2).fill('https://sample.invalid/desktop/setup.exe'));
});
