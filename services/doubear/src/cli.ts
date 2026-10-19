import { defaultRoot, loadConfig } from './config.ts';
import { clockFromString, systemClock, type Clock } from './clock.ts';
import { SiyuanClient } from './siyuan.ts';
import { CARD_TITLE, dateKey, DayService, hpath } from './day.ts';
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
const su = new SiyuanClient(cfg.siyuan.url, cfg.siyuan.token);

async function main() {
  const notebook = process.env.DOUBEAR_NOTEBOOK
    ? await su.ensureNotebook(process.env.DOUBEAR_NOTEBOOK)
    : cfg.siyuan.notebook || (await su.ensureNotebook('DouBear'));
  const day = new DayService(su, notebook);
  const log = new EventLog(root);

  const s = arg('summary');
  const model = createModelRuntime({ root });
  // --summary 是人手写的句子，不调用模型、不记模型账
  const summarizer: Summarizer = s
    ? async () => ({ summary: s, carry: arg('carry') ?? '' })
    : model.summarize;
  const clockout = new Clockout(day, log, summarizer);

  const store = new SessionStore(root, notebook);
  const resolver = new SessionResolver(su, day, store, notebook);
  const session = new SessionService(day, clock, store, resolver, clockout, log, {
    retryPending: () => model.isConfigured(),
  });

  const now = clock.now();

  if (cmd === 'status') {
    const version = await su.version();
    const sessionNow = await resolver.current();
    const ids = await su.idsByHPath(notebook, hpath(now));
    const docId = ids[0];
    const out: Record<string, unknown> = {
      siyuan: version,
      notebook,
      now: now.toISOString(),
      today: dateKey(now),
      session: sessionNow,
      docId: docId ?? null,
    };
    if (docId) {
      const attrs = await day.getAttrsSafe(docId);
      out.phase = attrs['custom-doubear-phase'] ?? 'not_started';
      out.cards = await day.countCards(docId);
      out.cardTitle = CARD_TITLE;
      out.draft = (await day.readDraft(docId))?.markdown ?? null;
      out.images = await day.imagePlacements(docId);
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
    const id = await day.saveDraft(doc.id, text);
    if ((await day.getPhase(doc.id)) !== 'done') await day.setPhase(doc.id, 'working');
    await resolver.saveFromDoc(doc.id);
    console.log(JSON.stringify({ docId: doc.id, draftBlockId: id, length: text.length }, null, 2));
  } else if (cmd === 'image') {
    const file = arg('file');
    if (!file) throw new Error('missing --file');
    const doc = await day.ensureDay(now);
    const asset = await su.uploadAsset(file);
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
