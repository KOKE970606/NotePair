import type { Clock } from './clock.ts';
import { dateFromKey } from './clock.ts';
import { dateKey, type DayService } from './day.ts';
import type { Clockout, ClockoutResult } from './clockout.ts';
import type { Session, SessionResolver, SessionStore } from './state.ts';
import type { EventLog } from './events.ts';

export type TickAction = 'none' | 'waiting' | 'auto-clockout' | 'resume' | 'retry-pending';

export type TickResult = {
  action: TickAction;
  date?: string;
  clockout?: ClockoutResult;
  detail?: string;
};

/**
 * 一天的会话：上班 / 加班 / 午夜自动下班 / 崩溃恢复。
 * 唯一真相是当天文档的相位属性；state/session.json 只是指针，丢了能重建。
 */
export class SessionService {
  day: DayService;
  clock: Clock;
  store: SessionStore;
  resolver: SessionResolver;
  clockout: Clockout;
  log: EventLog;

  constructor(
    day: DayService,
    clock: Clock,
    store: SessionStore,
    resolver: SessionResolver,
    clockout: Clockout,
    log: EventLog,
  ) {
    this.day = day;
    this.clock = clock;
    this.store = store;
    this.resolver = resolver;
    this.clockout = clockout;
    this.log = log;
  }

  /** 上班：先把没结束的上一天收掉，再开今天。 */
  async start(): Promise<{ session: Session; recovered?: TickResult }> {
    const now = this.clock.now();
    const recovered = await this.tick();
    const doc = await this.day.ensureDay(now);
    const phase = await this.day.getPhase(doc.id);
    if (phase === 'done') {
      return {
        session: await this.resolver.saveFromDoc(doc.id),
        recovered: { action: 'waiting', date: doc.date, detail: 'already-done: 今天已下班，用加班取回' },
      };
    }
    await this.day.setPhase(doc.id, 'working');
    const session = await this.resolver.saveFromDoc(doc.id);
    await this.log.append('work.start', { docId: doc.id, date: session.date });
    return { session, recovered };
  }

  /** 加班：只对“今天已下班、还没跨日”有效。 */
  async overtime(): Promise<{ session: Session; docId: string }> {
    const now = this.clock.now();
    const s = await this.resolver.current();
    if (!s) throw new Error('overtime: 没有当天会话');
    if (s.date !== dateKey(now)) {
      throw new Error(`overtime: 已跨日（会话 ${s.date}，现在 ${dateKey(now)}），只能从仓库回看`);
    }
    if (s.phase !== 'done') throw new Error(`overtime: 当前相位是 ${s.phase}，不是已下班`);
    await this.day.setPhase(s.docId, 'working');
    const session = await this.resolver.saveFromDoc(s.docId);
    await this.log.append('work.start', { docId: s.docId, date: session.date, overtime: true });
    return { session, docId: s.docId };
  }

  /** 手动下班：有今天的上班会话就收那天，否则收今天。 */
  async clockOutNow(): Promise<ClockoutResult> {
    const now = this.clock.now();
    const today = dateKey(now);
    const s = await this.resolver.current();
    const date = s && s.date === today && (s.phase === 'working' || s.phase === 'clocking_out') ? s.date : today;
    const r = await this.clockout.clockOut(dateFromKey(date));
    await this.resolver.saveFromDoc(r.docId);
    return r;
  }

  /**
   * 一次检查：补算错过的午夜、续做中断的归档、重试待完成的总结。
   * 咖啡店没开、电脑休眠、进程被杀，都靠它补。
   */
  async tick(): Promise<TickResult> {
    const now = this.clock.now();
    const today = dateKey(now);
    const s = await this.resolver.current();
    if (!s) return { action: 'none' };

    if (s.phase === 'clocking_out') {
      const r = await this.clockout.clockOut(dateFromKey(s.date));
      await this.resolver.saveFromDoc(r.docId);
      return { action: 'resume', date: s.date, clockout: r, detail: '上次归档中断，已续做' };
    }

    if (s.date < today && s.phase === 'working') {
      const r = await this.clockout.clockOut(dateFromKey(s.date));
      await this.resolver.saveFromDoc(r.docId);
      await this.log.append('clockout.begin', {
        docId: r.docId,
        date: s.date,
        auto: true,
        reason: 'midnight-or-recovery',
      });
      return { action: 'auto-clockout', date: s.date, clockout: r, detail: `跨到 ${today}，补收 ${s.date}` };
    }

    if (s.date < today && s.phase === 'clockout_pending') {
      const r = await this.clockout.clockOut(dateFromKey(s.date));
      await this.resolver.saveFromDoc(r.docId);
      return { action: 'retry-pending', date: s.date, clockout: r };
    }

    return { action: 'waiting', date: s.date, detail: `相位 ${s.phase}，未跨日` };
  }

  /** 常驻：定时补算。界面起来之前，先让这一层自己会走。 */
  async serve(intervalMs = 15_000): Promise<void> {
    const one = async (label: string) => {
      try {
        const r = await this.tick();
        if (r.action !== 'none' && r.action !== 'waiting') {
          console.log(JSON.stringify({ at: new Date().toISOString(), label, ...r }));
        }
      } catch (e) {
        console.error(JSON.stringify({ at: new Date().toISOString(), error: (e as Error).message }));
      }
    };
    await one('boot');
    setInterval(() => void one('tick'), intervalMs);
  }
}
