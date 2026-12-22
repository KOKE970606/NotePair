const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { startSolo } = require('./public-edition.cjs');
const { createNotesDesktop } = require('./notes-local.cjs');

test('单机版桌面到本机主机：同步尚未到达时，三种主动整理分别带当前语言，切换保留原稿与已有结果', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'doubear-solo-language-'));
  const host = await startSolo({ runtime: process.execPath, base: path.resolve(__dirname, '..'), root });
  let language = 'zh-CN';
  const desktop = createNotesDesktop({
    root: path.join(root, 'desktop'), serverUrl: host.url, storeKey: 'doubear-solo',
    fetchImpl: host.fetch, interfaceLanguage: () => language,
  });
  t.after(async () => {
    await desktop.shutdown();
    await host.stop();
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  });
  const api = async (route, body) => {
    const response = await host.fetch(host.url + '/api/' + route, body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    assert.equal(response.status, 200, route);
    return response.json();
  };
  const { user, today } = await api('notes/status');
  const checkLanguage = async () => assert.deepEqual(await api('notes/interface-language'), {
    ownerId: user.id, language,
  });
  await api('admin/personal-model', { provider: 'mock' });
  const body = JSON.stringify({
    version: 2, text: '去湖边散步 #Walk', marks: { v: 1, hl: {}, starNote: 'whole1' }, images: [],
  });
  await api('notes/create', {
    opId: 'op-solo-language', noteId: 'note-solo-language', workDate: today, body, formatVersion: 2, placement: {},
  });
  assert.equal(await desktop.start(), true);
  await desktop.syncInterfaceLanguage();
  await checkLanguage();

  // 故意不先同步偏好。每个动作都面对主机上的另一种语言。
  language = 'en';
  const preview = await desktop.readReview(today, true);
  assert.equal(preview.status, 'ready');
  await checkLanguage();
  language = 'zh-CN';
  const run = await desktop.kb('POST', '/api/notes/kb/run');
  assert.equal(run.data.sent, 1);
  await checkLanguage();
  const { tags } = await api('notes/kb/overview');
  assert.equal(tags[0].name, 'Walk');
  const tagId = tags[0].id;
  language = 'en';
  const summary = await desktop.kb('POST', '/api/notes/kb/summary', { tagId });
  assert.equal(summary.data.status, 'ready');
  await checkLanguage();

  language = 'zh-CN';
  await desktop.syncInterfaceLanguage();
  await checkLanguage();
  assert.deepEqual(await desktop.readReview(today), preview);
  assert.deepEqual((await api('notes/kb/tag?id=' + tagId)).summary, summary.data.summary);
  assert.equal((await api('notes/day?date=' + today)).notes[0].body, body);
});
