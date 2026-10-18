import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { defaultRoot, loadConfig } from './config.ts';
import { SiyuanClient } from './siyuan.ts';
import { dateKey, DayService } from './day.ts';

/**
 * M1 重启往返自验：分两半跑，中间重启思源内核。
 *   node src/selftest.ts capture   记录当天原稿 + 图片引用与位置
 *   node src/selftest.ts compare   重启后重新读，逐项比对
 */

const cfg = loadConfig();
const root = cfg.paths.root || defaultRoot();
const snapFile = join(root, 'logs', 'selftest.json');
const su = new SiyuanClient(cfg.siyuan.url, cfg.siyuan.token);
const mode = process.argv[2] ?? 'capture';

async function build() {
  const notebook = cfg.siyuan.notebook || (await su.ensureNotebook('DouBear'));
  return { notebook, day: new DayService(su, notebook) };
}

const { day } = await build();
const now = new Date();

if (mode === 'capture') {
  const doc = await day.ensureDay(now);
  const draftId = await day.saveDraft(doc.id, '重启前写的原稿：今天把面包店的记录整理了一半。');
  const asset = await su.uploadAsset(new URL('../../../assets/art/town-v1/frame-daisy.png', import.meta.url).pathname.slice(1));
  const img = await day.addImage(doc.id, asset, { order: 3 });
  const attrs = await day.getAttrsSafe(doc.id);
  const snap = {
    at: new Date().toISOString(),
    date: dateKey(now),
    docId: doc.id,
    draftId,
    draft: (await day.readDraft(doc.id))?.markdown,
    phase: attrs['custom-doubear-phase'],
    cards: await day.countCards(doc.id),
    image: { id: img.id, asset, pos: img.pos, order: img.order },
    placements: await day.imagePlacements(doc.id),
  };
  mkdirSync(dirname(snapFile), { recursive: true });
  writeFileSync(snapFile, JSON.stringify(snap, null, 2), 'utf8');
  console.log(JSON.stringify({ step: 'capture', file: snapFile, ...snap }, null, 2));
} else if (mode === 'compare') {
  const snap = JSON.parse(readFileSync(snapFile, 'utf8'));
  const attrs = await day.getAttrsSafe(snap.docId);
  const draft = (await day.readDraft(snap.docId))?.markdown;
  const cards = await day.countCards(snap.docId);
  const placements = await day.imagePlacements(snap.docId);
  const hit = placements.find((p: any) => p.id === snap.image.id);

  const checks: Array<[string, boolean, unknown, unknown]> = [
    ['相位仍可读', attrs['custom-doubear-phase'] === snap.phase, snap.phase, attrs['custom-doubear-phase']],
    ['原稿逐字一致', draft === snap.draft, snap.draft, draft],
    ['卡片数不变', cards === snap.cards, snap.cards, cards],
    ['图片引用一致', hit?.asset === snap.image.asset, snap.image.asset, hit?.asset],
    ['图片位置一致', hit?.pos === snap.image.pos && hit?.order === snap.image.order, snap.image, hit],
  ];
  const failed = checks.filter(([, ok]) => !ok);
  for (const [name, ok, want, got] of checks) {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n      want=${JSON.stringify(want)}\n      got =${JSON.stringify(got)}`}`);
  }
  console.log(failed.length === 0 ? '\n重启往返：全部一致' : `\n重启往返：${failed.length} 项不一致`);
  if (failed.length) process.exit(1);
} else {
  console.error('用法: node src/selftest.ts capture|compare');
  process.exit(2);
}
