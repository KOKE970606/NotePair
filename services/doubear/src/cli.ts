import { copyFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

import { defaultRoot, loadConfig } from './config.ts';
import { clockFromString, systemClock, type Clock } from './clock.ts';
import { CARD_TITLE, dateKey, DayService } from './day.ts';
import { DouBearStore } from './store.ts';
import { Clockout, type Summarizer } from './clockout.ts';
import { createModelRuntime } from './model.ts';
import { EventLog } from './events.ts';
import { SessionResolver, SessionStore } from './state.ts';
import { SessionService } from './session.ts';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const cmd = process.argv[2] ?? 'status';
const nowArg = arg('now');
const clock: Clock = nowArg ? clockFromString(nowArg) : systemClock;

const cfg = loadConfig();
const root = cfg.paths.root || defaultRoot();

// 日记只走数据根里的库；命令行不再连思源
const db = new DouBearStore(root);
const day = new DayService(db);
const log = new EventLog(root);

const s = arg('summary');
const model = createModelRuntime({ root });
// --summary 是人手写的句子：不调用模型，也不记成模型调用
const summarizer: Summarizer = s
  ? async () => ({ summary: s, carry: arg('carry') ?? '' })
  : model.summarize;

const clockout = new Clockout(day, log, summarizer);
const store = new SessionStore(root, 'doubear');
const resolver = new SessionResolver(day, store, clock);
const session = new SessionService(day, clock, store, resolver, clockout, log, {
  retryPending: () => model.isConfigured(),
});

async function main() {
  const now = clock.now();

  if (cmd === 'status') {
    const today = dateKey(now);
    const row = db.getDay(today);
    const out: Record<string, unknown> = {
      db: db.file,
      now: now.toISOString(),
      today,
      session: await resolver.current(),
    };
    if (!row) {
      out.phase = null;
      out.cardVersion = 0;
      out.draft = null;
      out.images = [];
      out.marks = null;
    } else {
      out.phase = row.phase;
      out.cardTitle = CARD_TITLE;
      out.cardVersion = row.card_version;
      out.draft = row.draft;
      out.images = await day.imagePlacements(today);
      out.marks = await day.getMarks(today);
    }
    console.log(JSON.stringify(out, null, 2));
  } else if (cmd === 'start') {
    console.log(JSON.stringify(await session.start(), null, 2));
  } else if (cmd === 'overtime') {
    console.log(JSON.stringify(await session.overtime(), null, 2));
  } else if (cmd === 'clockout') {
    console.log(JSON.stringify(await session.clockOutNow(), null, 2));
  } else if (cmd === 'recover' || cmd === 'tick') {
    console.log(JSON.stringify(await session.tick(), null, 2));
  } else if (cmd === 'serve') {
    const interval = Number(arg('interval') ?? '15000');
    await session.serve(interval);
    console.log(JSON.stringify({ serving: true, intervalMs: interval }));
  } else if (cmd === 'save') {
    const doc = await day.ensureDay(now);
    const text = arg('text') ?? '';
    await day.saveDraft(doc.id, text);
    if ((await day.getPhase(doc.id)) !== 'done') await day.setPhase(doc.id, 'working');
    await resolver.saveFromDoc(doc.id);
    console.log(JSON.stringify({ docId: doc.id, length: text.length }, null, 2));
  } else if (cmd === 'image') {
    const file = arg('file');
    if (!file) throw new Error('missing --file');
    const doc = await day.ensureDay(now);
    // 复制进数据根的 data/assets，再写自己的库；不上传思源
    const asset = `${Date.now().toString(36)}-${basename(file)}`;
    await copyFile(file, join(db.assetsDir, asset));
    const placed = await day.addImage(doc.id, asset);
    console.log(JSON.stringify({ docId: doc.id, asset, ...placed }, null, 2));
  } else if (cmd === 'placements') {
    const doc = await day.ensureDay(now);
    console.log(JSON.stringify(await day.imagePlacements(doc.id), null, 2));
  } else {
    console.error(`unknown command: ${cmd}`);
    process.exitCode = 2;
  }
}

try {
  await main();
} catch (e) {
  console.error(JSON.stringify({ error: (e as Error).message }, null, 2));
  process.exitCode = 1;
}
