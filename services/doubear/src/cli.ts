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

const cfg = loadConfig(process.env.DOUBEAR_ROOT);
const root = cfg.paths.root || defaultRoot();

// 日记只走数据根里的库；命令行不再连思源
const db = new DouBearStore(root);
const log = new EventLog(root);
const model = createModelRuntime({ root });

const s = arg('summary');
// --summary 是人手写的句子：不调用模型，也不记成模型调用
const summarizer: Summarizer = s
  ? async () => ({ summary: s, carry: arg('carry') ?? '' })
  : model.summarize;

function servicesFor(userId: string) {
  const day = new DayService(db, userId);
  const store = new SessionStore(root, `user-${userId}`);
  const resolver = new SessionResolver(day, store, clock);
  const clockout = new Clockout(day, log, summarizer);
  const session = new SessionService(day, clock, store, resolver, clockout, log, {
    retryPending: () => model.isConfigured(),
  });
  return { day, resolver, session };
}

/** 已经有用户之后，命令行只操作第一个注册的人。 */
function owner() {
  return db.firstUser();
}

function requireOwner() {
  const user = owner();
  if (!user) throw new Error('还没有注册用户，请先在小镇页面注册');
  return user;
}

async function main() {
  const now = clock.now();
  const first = owner();
  const ownerId = first?.id ?? '';

  if (cmd === 'status') {
    const today = dateKey(now);
    const row = db.getDay(ownerId, today);
    const { day, resolver } = servicesFor(ownerId);
    const out: Record<string, unknown> = {
      db: db.file,
      user: first ? { id: first.id, name: first.name } : null,
      now: now.toISOString(),
      today,
      session: first ? await resolver.current() : null,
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
    const u = requireOwner();
    console.log(JSON.stringify(await servicesFor(u.id).session.start(), null, 2));
  } else if (cmd === 'overtime') {
    const u = requireOwner();
    console.log(JSON.stringify(await servicesFor(u.id).session.overtime(), null, 2));
  } else if (cmd === 'clockout') {
    const u = requireOwner();
    console.log(JSON.stringify(await servicesFor(u.id).session.clockOutNow(), null, 2));
  } else if (cmd === 'recover' || cmd === 'tick') {
    const u = requireOwner();
    console.log(JSON.stringify(await servicesFor(u.id).session.tick(), null, 2));
  } else if (cmd === 'serve') {
    requireOwner();
    const interval = Number(arg('interval') ?? '15000');
    const one = async () => {
      for (const userId of db.openDayOwners()) {
        try {
          const r = await servicesFor(userId).session.tick();
          if (r.action !== 'none' && r.action !== 'waiting') {
            console.log(JSON.stringify({ at: new Date().toISOString(), user: userId, ...r }));
          }
        } catch (e) {
          console.error(JSON.stringify({ at: new Date().toISOString(), error: (e as Error).message }));
        }
      }
    };
    await one();
    setInterval(() => void one(), interval);
    console.log(JSON.stringify({ serving: true, intervalMs: interval }));
  } else if (cmd === 'save') {
    const u = requireOwner();
    const { day, resolver } = servicesFor(u.id);
    const doc = await day.ensureDay(now);
    const text = arg('text') ?? '';
    await day.saveDraft(doc.id, text);
    if ((await day.getPhase(doc.id)) !== 'done') await day.setPhase(doc.id, 'working');
    await resolver.saveFromDoc(doc.id);
    console.log(JSON.stringify({ docId: doc.id, user: u.name, length: text.length }, null, 2));
  } else if (cmd === 'image') {
    const u = requireOwner();
    const file = arg('file');
    if (!file) throw new Error('missing --file');
    const { day } = servicesFor(u.id);
    const doc = await day.ensureDay(now);
    // 复制进数据根的 data/assets，再写自己的库；不上传思源
    const asset = `${Date.now().toString(36)}-${basename(file)}`;
    await copyFile(file, join(db.assetsDir, asset));
    const placed = await day.addImage(doc.id, asset);
    console.log(JSON.stringify({ docId: doc.id, user: u.name, asset, ...placed }, null, 2));
  } else if (cmd === 'placements') {
    const u = requireOwner();
    const { day } = servicesFor(u.id);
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
