import type { DayService } from './day.ts';
import type { EventLog } from './events.ts';
import type { CardImage, CardStructure } from './card.ts';

export type Summary = { summary: string; carry: string; structure?: CardStructure };

/** 模型薄壳的最小形态：调用方只认「有没有总结」，不认厂商。M1 不接任何模型。 */
export type Summarizer = (input: {
  draft: string;
  date: string;
  images?: CardImage[];
  layout?: 'note-review';
  /** 当天用户自己选的天气与心情，一句话；没选就不传。 */
  day?: string;
}) => Promise<Summary | null>;

export const unconfiguredSummarizer: Summarizer = async () => null;

export type ClockoutResult = {
  status: 'done' | 'pending';
  date: string;
  docId: string;
  created: boolean;
  version: number;
  reason?: string;
};

/** 同一天的下班操作串行化：连点、并发、自动与手动同时到达都走同一条队列。 */
export class DateQueue {
  private tails = new Map<string, Promise<unknown>>();

  run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.tails.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    this.tails.set(
      key,
      next.catch(() => undefined),
    );
    return next;
  }
}

export class Clockout {
  day: DayService;
  log: EventLog;
  summarize: Summarizer;
  queue: DateQueue;

  constructor(day: DayService, log: EventLog, summarize: Summarizer = unconfiguredSummarizer) {
    this.day = day;
    this.log = log;
    this.summarize = summarize;
    this.queue = new DateQueue();
  }

  async start(d: Date): Promise<{ docId: string; phase: string }> {
    const doc = await this.day.ensureDay(d);
    await this.day.setPhase(doc.id, 'working');
    await this.log.append('work.start', { docId: doc.id, date: doc.date });
    return { docId: doc.id, phase: 'working' };
  }

  async clockOut(d: Date): Promise<ClockoutResult> {
    const key = `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
    return this.queue.run(key, async () => {
      const doc = await this.day.ensureDay(d);
      // 1. 先保住原稿：读出当前原稿快照，读不到就按空稿处理，但绝不删块。
      const draft = (await this.day.readDraft(doc.id))?.markdown ?? '';
      await this.log.append('clockout.begin', { docId: doc.id, date: doc.date, draftLength: draft.length });
      await this.day.setPhase(doc.id, 'clocking_out');

      // 2. 再谈总结。模型失败/未配置：原稿保留、标待完成、不造卡。
      let summary: Summary | null = null;
      let reason: string | undefined;
      const images = await this.day.cardImages(doc.id);
      try {
        summary = await this.summarize({ draft, date: doc.date, images });
        if (!summary) reason = 'no-summarizer';
      } catch (e) {
        reason = `summarizer-error: ${(e as Error).message}`;
      }
      // 相纸只认库里的原文：模型（或调用方）带回来的 images 一律覆盖掉。
      if (summary && summary.structure) {
        summary.structure.images = images.map((x) => ({ date: x.date, note: x.note }));
        summary.summary = summary.structure.overview;
        summary.carry = summary.structure.todos.join('；');
      }
      if (!summary) {
        await this.day.setPhase(doc.id, 'clockout_pending');
        await this.log.append('clockout.pending', { docId: doc.id, date: doc.date, reason });
        return { status: 'pending', date: doc.date, docId: doc.id, created: false, version: 0, reason };
      }

      // 3. 一天只有一张卡：有就更新，没有才建。
      const before = await this.day.countCards(doc.id);
      const { created, headingId } = await this.day.ensureCard(doc.id, summary);
      const after = await this.day.countCards(doc.id);
      if (after !== 1) throw new Error(`card uniqueness violated: ${before} -> ${after}`);
      await this.day.setPhase(doc.id, 'done');
      const attrs = await this.day.getAttrsSafe(doc.id);
      const version = Number(attrs['custom-doubear-card-version'] ?? '1');
      await this.log.append(created ? 'card.create' : 'card.update', {
        docId: doc.id,
        date: doc.date,
        headingId,
        version,
      });
      await this.log.append('clockout.done', { docId: doc.id, date: doc.date, version });
      return { status: 'done', date: doc.date, docId: doc.id, created, version };
    });
  }
}
