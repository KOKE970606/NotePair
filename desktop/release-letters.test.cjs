const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { releaseLetters } = require('./release-letters.cjs');
const { createLetterInbox, createLetterReads } = require('./letter-reads.cjs');

test('随包来信按运行中的桌面版本选取。小版本可以不寄，换系列仍保留原信', () => {
  const pkg = require('./package.json');
  for (const file of ['release-letters.cjs', 'official-feed.cjs']) assert.ok(pkg.build.files.includes(file));
  assert.equal(releaseLetters().version, pkg.version);
  assert.deepEqual(releaseLetters('0.7.1').letters, []);
  const box = releaseLetters('0.7.2');
  assert.deepEqual(box.theme, { zh: '寄到你手边', en: 'Delivered to You' });
  assert.equal(box.letters.length, 1);
  const [parcel] = box.letters;
  assert.equal(parcel.number, '0.7.2');
  assert.equal(parcel.series, box.theme.zh);
  assert.equal(parcel.en.series, box.theme.en);
  assert.equal(parcel.title, '有熊的小包裹');
  assert.equal(parcel.en.title, 'YouBear’s parcel');
  assert.deepEqual(releaseLetters('0.7.10').letters.find(row => row.key === parcel.key), parcel);
  assert.deepEqual(releaseLetters('0.8.0').letters.find(row => row.key === parcel.key), parcel);
});

test('每封随包信都有独立已读标记，中英文信纸可以原位切换', () => {
  const { letters } = releaseLetters('65535.65535.65535');
  assert.equal(new Set(letters.map(row => row.key)).size, letters.length);
  for (const row of letters) {
    assert.ok(row.title && row.en.title && row.series && row.en.series);
    assert.equal(Boolean(row.opening), Boolean(row.en.opening));
    assert.equal(row.changes.length, row.en.changes.length);
  }
});

test('离线可拆随包信，重启和升级不重新亮封蜡。同号的管理员信独立收回重寄', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notepair-mail-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'letters-read.json');
  let host = null;
  const store = { snapshot: () => ({ templateScope: 'a' }), letters: async () => host };
  const inbox = createLetterInbox(store, createLetterReads(file), '0.7.2');
  const offline = await inbox.list();
  assert.equal(offline.unread, true);
  assert.equal(fs.existsSync(file), false);
  const [parcel] = offline.letters;
  assert.deepEqual(inbox.mark(parcel.key), { read: [parcel.key], unread: false });
  assert.deepEqual(inbox.mark(parcel.key).read, [parcel.key]);
  const reopened = createLetterInbox(store, createLetterReads(file), '0.7.3');
  assert.ok((await reopened.list()).read.includes(parcel.key));
  const admin = { number: '0.7.2', title: '主机来信', key: '0.7.2@1', en: { title: '假翻译' } };
  host = [admin, { ...admin, key: parcel.key }];
  const merged = await inbox.list();
  assert.equal(merged.letters.length, 2);
  assert.deepEqual(merged.letters[0], parcel);
  assert.equal(merged.letters[1].title, admin.title);
  assert.equal(merged.letters[1].en, undefined);
  assert.equal(merged.unread, true);
  host = null;
  assert.deepEqual(await inbox.list(), merged);
  assert.equal(inbox.mark(admin.key).unread, false);
  host = [];
  assert.deepEqual((await inbox.list()).letters, [parcel]);
  host = [{ ...admin, key: '0.7.2@2' }];
  assert.equal((await inbox.list()).unread, true);
});

test('换账号后不沿用旧主机信，不接受过期取信和读信请求', async () => {
  const state = { templateScope: 'a' };
  const store = { snapshot: () => state, letters: async () => [{ number: '0.7.0', key: '0.7.0@1' }] };
  const inbox = createLetterInbox(store, null, '0.7.2');
  assert.equal((await inbox.list()).letters.length, 2);
  const stale = inbox.list();
  state.templateScope = 'b';
  assert.equal(await stale, null);
  assert.equal(inbox.mark('0.7.0@1'), null);
  store.letters = async () => null;
  assert.deepEqual((await inbox.list()).letters, releaseLetters('0.7.2').letters);
  state.needsLogin = true;
  assert.equal(await inbox.list(), null);
});
