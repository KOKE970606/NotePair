import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { photoAccess, subscriptionAccess } from '../src/codex-vision.ts';
import { NoteStore } from '../src/notes.ts';
import { loadSettings, saveAntigravityPhotos, saveCallModel, saveDailySummary, saveGateway,
  savePersonalModel, saveWorkJournal, SKETCH_ASSIST } from '../src/settings.ts';
import { DouBearStore } from '../src/store.ts';
import { createWorkJournal } from '../src/work-journal.ts';

// 只用虚构的订阅配置检查本机开关。扫描、飞书和模型请求全部使用替身。
const profile = { provider: 'compatible', baseUrl: 'https://api.minimax.cn/v1', apiKey: 'sk-cp-' + 'fixture', model: 'MiniMax-M3.1-Flash' };

async function temporary(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'np-settings-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('并发撤销照片和对话授权，后落盘的一项不能恢复另一项', async t => {
  const root = await temporary(t);
  await savePersonalModel(root, { ...profile, antigravityPhotos: true, codexPhotos: true });
  await saveWorkJournal(root, true, true);
  assert.equal(photoAccess(loadSettings(root), 'Antigravity'), 'ready');
  await Promise.all([saveAntigravityPhotos(root, false), saveWorkJournal(root, false, false)]);
  const current = loadSettings(root);
  assert.equal(subscriptionAccess(current), 'ready');
  assert.equal(photoAccess(current, 'Antigravity'), 'off');
  assert.equal(photoAccess(current, 'Codex'), 'ready');
  assert.ok(!current.workJournal && !current.workLark);
});

test('模型、网关和各调用按提交顺序合并，失败的表单不改变授权也不阻塞后续保存', async t => {
  const root = await temporary(t);
  await savePersonalModel(root, { ...profile, codexPhotos: true });
  const alias = root + '/.';
  await Promise.all([
    saveWorkJournal(root, true, true),
    saveAntigravityPhotos(alias, true),
    savePersonalModel(root, { ...profile, sketchModel: '独立接笔', codexPhotos: false }),
    assert.rejects(savePersonalModel(root, { provider: 'invalid', codexPhotos: true }), /整理方式/),
    saveGateway(root, { provider: 'mock' }),
    saveCallModel(alias, SKETCH_ASSIST, { maxTokens: 2100 }),
    saveDailySummary(root, { temperature: .1 }),
    saveWorkJournal(root, true, false),
    saveAntigravityPhotos(root, false),
  ]);
  const s = loadSettings(root);
  assert.equal(s.gateway.provider, 'mock');
  assert.equal(s.businesses[SKETCH_ASSIST].model, '独立接笔');
  assert.equal(s.businesses[SKETCH_ASSIST].maxTokens, 2100);
  assert.equal(s.businesses['daily-summary'].temperature, .1);
  assert.ok(s.workJournal && !s.workLark && !s.codexPhotos && !s.antigravityPhotos);
});

async function journal(t: TestContext, revoke?: 'all' | 'lark') {
  const root = await mkdtemp(join(tmpdir(), 'np-work-toggle-'));
  const store = new DouBearStore(root);
  const calls = { scan: 0, quota: 0, model: 0 };
  let pending: Promise<unknown> | undefined;
  const app = createWorkJournal({
    root, notes: new NoteStore(store.db), user: 'fixture', timezone: 'UTC', today: () => '2026-12-23',
    scan: async () => {
      calls.scan++;
      return { roots: [], events: [{ source: 'codex', project: '绘本', time: Date.parse('2026-12-23T08:00:00Z'),
        user: '能用水彩画夜景吗', reply: '画两版比较' }] };
    },
    git: async () => [], lark: async () => ({ events: [], issue: 'unavailable' }),
    request: async url => {
      if (!String(url).endsWith('/remains_percent')) { calls.model++; throw Error('不应发送'); }
      calls.quota++;
      // 刻意不等落盘，模拟撤销操作排在同一份配置的另一项保存之后。
      if (revoke) pending = Promise.all([saveDailySummary(root, { temperature: .2 }), app.setEnabled(revoke === 'lark', false)]);
      return Response.json({ base_resp: { status_code: 0 }, model_remains: [{
        model_name: 'general', current_interval_total_percent: '100%', current_interval_used_percent: revoke ? '1%' : '90%',
        current_weekly_total_percent: '100%', current_weekly_used_percent: '1%',
      }] });
    },
  });
  t.after(async () => { app.stop(); store.close(); await rm(root, { recursive: true, force: true }); });
  await savePersonalModel(root, profile);
  return { app, calls, settled: () => pending };
}

test('连开再关不能被同值短路，重复保存相同开关不重置等待进度', async t => {
  const { app, calls } = await journal(t);
  await Promise.all([app.setEnabled(true, true), app.setEnabled(false, false)]);
  await app.tick();
  assert.equal(app.read().status.enabled, false);
  assert.equal(calls.scan, 0);
  await app.setEnabled(true, false);
  await app.tick();
  const before = app.read().status;
  assert.equal(before.state, 'limited');
  assert.equal(before.pending, 1);
  await app.setEnabled(true, false);
  await app.tick();
  assert.deepEqual(app.read().status, before);
  assert.equal(calls.scan, 1);
});

test('关闭工作或飞书时，即使上一项设置尚在写入，当前批次也不再发送', async t => {
  for (const revoke of ['all', 'lark'] as const) {
    const { app, calls, settled } = await journal(t, revoke);
    await app.setEnabled(true, revoke === 'lark');
    await app.tick();
    await settled();
    assert.deepEqual(calls, { scan: 1, quota: 1, model: 0 });
    assert.equal(app.read().status.enabled, revoke === 'lark');
    assert.equal(app.read().status.lark, false);
    assert.equal(app.read().status.pending, 0);
  }
});
