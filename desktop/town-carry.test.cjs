const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, mkdir, writeFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');
const { startSolo } = require('./public-edition.cjs');
const { buildSketch } = require('./pen-sketch.cjs');
const { createNotesDesktop } = require('./notes-local.cjs');
const { createStickyNotesAdapter } = require('./sticky-notes-adapter.cjs');

// 临时单机主机和桌面缓存。原板在昨天页面下方，今天另有一张更靠下的纸。
async function openJournal(t, water) {
  const { DatabaseSync } = require('node:sqlite');
  const { NoteStore } = require('../services/doubear/src/notes.ts');
  const root = await mkdtemp(join(tmpdir(), 'notepair-carry-'));
  const journal = join(root, 'journal');
  let host, notes;
  t.after(async () => {
    await notes?.shutdown();
    await host?.stop();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  host = await startSolo({ base: join(__dirname, '..'), runtime: process.execPath, root: journal });
  const { today, user } = await (await host.fetch(host.url + '/api/notes/status')).json();
  const yesterday = new Date(Date.parse(today) - 86400000).toISOString().slice(0, 10);
  const source = 'board-from-yesterday';
  const body = buildSketch({ title: '跨日样本', autoCarry: true, shapes: [{ id: 'first', text: '看见板头' }] }).body;
  const db = new DatabaseSync(join(journal, 'data', 'doubear.sqlite'));
  try {
    const seed = new NoteStore(db);
    assert.ok(seed.create(user.id, { opId: 'op-carry-sketch', noteId: source, workDate: yesterday,
      formatVersion: 1, body, placement: { x: 55, y: 4897, width: 862, height: 1264, color: '#ffffff', z: 0 } }).created);
    assert.ok(seed.create(user.id, { opId: 'op-carry-note', noteId: 'note-far-below', workDate: today,
      formatVersion: 1, body: '已放在今天的纸', placement: { x: 10, y: 7879, width: 320, height: 350, color: '#fff0ad', z: 1 } }).created);
  } finally { db.close(); }
  const profile = join(root, 'profile');
  if (water) {
    await mkdir(join(profile, 'sticky-m2'), { recursive: true });
    await writeFile(join(profile, 'sticky-m2', 'tools.json'), JSON.stringify({ [user.id]: { water } }));
  }
  notes = createNotesDesktop({ root: profile, serverUrl: host.url, fetchImpl: host.fetch });
  const store = createStickyNotesAdapter({ notes });
  await store.start();
  const automatic = store.snapshot().items.find(item => item.source?.noteId === source);
  assert.ok(automatic && JSON.parse(automatic.body).autoCarry);
  return { store, today, yesterday, source, automatic };
}

test('真实单机启动时顶部给喝水一排留位，自动副本紧随其后，不会因刷新重复带入', async t => {
  const { store, today, yesterday, automatic } = await openJournal(t, { x: 29, y: 28 });
  const water = store.snapshot().items.find(p => p.color === '#cfe8f4');
  assert.deepEqual([water.x, water.y, automatic.x, automatic.y], [29, 28, 40, 146]);
  await store.view(yesterday);
  await store.view(today);
  assert.deepEqual(store.snapshot().items.filter(p => p.source).map(p => p.id), [automatic.id]);
});

// 真正的画板页面，只替换 Electron 窗口和 IPC。
if (process.argv.includes('--browser')) test('长页上的涂鸦板自动带入和手动带回，回到今天能看见板头', async t => {
  const { store, yesterday, source, automatic } = await openJournal(t);
  const browser = await require('playwright').chromium.launch({
    channel: 'chrome', headless: true, args: ['--allow-file-access-from-files'],
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1100, height: 790 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route(/^https?:/, route => route.abort());
  await page.exposeFunction('readState', () => store.snapshot());
  await page.exposeFunction('bring', ({ id }) => store.reuseHistory(id));
  await page.exposeFunction('viewDay', async date => {
    await store.view(date);
    return store.snapshot();
  });
  await page.addInitScript(() => {
    window.notePairLocale = { initial: 'zh-CN', onChange() {} };
    window.doubearTown = new Proxy({
      get: window.readState, reuseHistory: window.bring, dayMeta: async () => ({}),
      onMotion: null, passThrough: null, onState(fn) { window.refresh = fn; },
      view: async date => window.refresh(await window.viewDay(date)),
    }, { get: (o, k) => k in o ? o[k] : () => Promise.resolve(null) });
  });
  await page.goto(pathToFileURL(join(__dirname, 'town.html')).href);
  const paper = id => page.locator('.is-sketch[data-id="' + id + '"]');
  const top = async id => {
    await paper(id).waitFor();
    return paper(id).evaluate(el => el.getBoundingClientRect().top - document.querySelector('#viewport').getBoundingClientRect().top);
  };
  const first = await top(automatic.id);
  await page.evaluate(date => window.doubearTown.view(date), yesterday);
  await paper(source).evaluate(el => el.scrollIntoView({ block: 'start' }));
  await paper(source).click({ position: { x: 100, y: 56 } });
  await paper(source).locator('.more').click();
  await paper(source).locator('[data-menu-icon="reuse"]').click();
  await page.waitForSelector('#backToToday .carry-badge');
  assert.equal(store.snapshot().viewDate, yesterday);
  await page.locator('#backToToday').click();
  await page.locator('#board > .is-sketch').nth(1).waitFor();
  const manual = store.snapshot().items.find(item => item.source?.noteId === source && item.id !== automatic.id);
  assert.ok(manual && !JSON.parse(manual.body).autoCarry);
  const second = await top(manual.id);
  assert.deepEqual([automatic.y, manual.y], [38, 38 + 1264 + 22]);
  assert.ok(first >= 0 && first < 100 && second >= 0 && second < 100, '板头距可视区顶部（自动、手动）' + [first, second]);
  // 换日后可能连续收到缓存、主机和窗口宽度刷新，只定位一次。
  await page.evaluate(async () => {
    document.querySelector('#viewport').scrollTop = 130;
    window.refresh(await window.readState());
  });
  assert.equal(await page.locator('#viewport').evaluate(el => el.scrollTop), 130);
  // 复现桌面上方一排两张贴，下一排有长板。只在窄窗口临时折行。
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.evaluate(async () => {
    const snapshot = await window.readState();
    const old = snapshot.items.find(p => p.color !== '#ffffff');
    const left = { ...old, id: 'carry-left', x: 38, y: 38, width: 520, height: 656, source: { noteId: 'prev-left' } };
    const right = { ...left, id: 'carry-right', x: 580, width: 454, height: 654, source: { noteId: 'prev-right' } };
    const board = snapshot.items.find(p => p.color === '#ffffff');
    window.refresh({ ...snapshot, items: [right, { ...board, x: 40, y: 716 }, left] });
  });
  const positions = () => page.evaluate(() => ['[data-id="carry-left"]', '[data-id="carry-right"]', '.note.is-sketch']
    .map(q => document.querySelector(q).offsetTop));
  assert.deepEqual(await positions(), [38, 38, 716]);
  await page.setViewportSize({ width: 810, height: 800 });
  await page.waitForFunction(() => document.querySelector('[data-id="carry-right"]').offsetTop > 38);
  assert.deepEqual(await positions(), [38, 716, 1392]);
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.waitForFunction(() => document.querySelector('[data-id="carry-right"]').offsetTop === 38);
  assert.deepEqual(await positions(), [38, 38, 716]);
  assert.deepEqual(errors, []);
});
