import type { Clock } from './clock.ts';
import { dateFromKey } from './clock.ts';
import { dateKey, type DayService } from './day.ts';
import type { Clockout, ClockoutResult } from './clockout.ts';
import type { Session, SessionResolver, SessionStore } from './state.ts';
import type { EventLog } from './events.ts';
import { overlappingEarlierPoint } from './card.ts';

export type TickAction = 'none' | 'waiting' | 'auto-clockout' | 'resume' | 'retry-pending';

const WEEK = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

/** 开场只带昨天明确留下的条目：去重、去空，避免把同一句重复写进正文。 */
function carriedList(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    if (typeof raw !== 'string') continue;
    const item = raw.replace(/\s+/g, ' ').trim();
    if (!item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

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
  /** 配了模型才值得再试“总结待完成”；没配就让它停着，别每轮空转。 */
  retryPending: boolean | (() => boolean);

  constructor(
    day: DayService,
    clock: Clock,
    store: SessionStore,
    resolver: SessionResolver,
    clockout: Clockout,
    log: EventLog,
    opts: { retryPending?: boolean | (() => boolean) } = {},
  ) {
    this.day = day;
    this.clock = clock;
    this.store = store;
    this.resolver = resolver;
    this.clockout = clockout;
    this.log = log;
    this.retryPending = opts.retryPending ?? false;
  }

  private retryEnabled(): boolean {
    return typeof this.retryPending === 'function' ? this.retryPending() : this.retryPending;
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
    await this.writeOpening(doc.id, now);
    const session = await this.resolver.saveFromDoc(doc.id);
    await this.log.append('work.start', { docId: doc.id, date: session.date });
    return { session, recovered };
  }

  /**
   * 上班开场：只在第一次上班时往原稿开头写一次三段（今天想做 / 嘱咐 / 提醒），全部可编辑。
   * 只承接昨天同一用户“已成功归档”的结果；待整理、未归档、无卡都不编内容。
   */
  private async writeOpening(docId: string, now: Date): Promise<void> {
    const attrs = await this.day.getAttrsSafe(docId);
    if (attrs['custom-doubear-opened']) return;

    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12, 0, 0, 0);
    const yDoc = await this.day.findDay(yesterday);
    const archived = yDoc?.phase === 'done';
    const structure = archived && yDoc ? await this.day.cardStructure(yDoc.id) : null;

    let todos: string[] = [];
    let memories: string[] = [];
    let earlier = '';
    if (structure) {
      todos = carriedList(structure.todos);
      memories = carriedList(structure.memories);
      // 更早的卡里，标签和昨天重叠的知识点最多带一条；重叠不上就不塞。
      const old = await this.day.earlierStructures(dateKey(yesterday));
      const hit = overlappingEarlierPoint(old, structure.tags, dateKey(yesterday));
      if (hit) earlier = `- 知识点：${hit.point.text}`;
    } else if (archived && yDoc) {
      // 旧卡没有结构：只用原来的待续文字。
      const carry = (await this.day.cardCarry(yDoc.id)).replace(/\s+/g, ' ').trim();
      if (carry) todos = [carry];
    }

    // 有承接内容时明确写出“昨天”，避免用户误以为来自今天或更早的旧卡。
    const source = `${yesterday.getMonth() + 1}月${yesterday.getDate()}日 ${WEEK[yesterday.getDay()]}`;
    const sourceLine = todos.length || memories.length || earlier ? `承接昨天（${source}）的整理。` : '';
    const blocks = [
      sourceLine,
      ['今天想做：', ...todos.map((x) => `- ${x}`)].join('\n'),
      ['嘱咐：', ...memories.map((x) => `- ${x}`), earlier].filter(Boolean).join('\n'),
      '提醒：',
    ].filter((block) => block !== '');

    const opening = blocks.join('\n\n');
    const existing = (await this.day.readDraft(docId))?.markdown ?? '';

    // 保存成功但“已开启”标记失败时，下一次不重复插入同一段开场。
    if (existing.trim() && (existing === opening || existing.startsWith(`${opening}\n\n`))) {
      await this.day.markOpened(docId);
      return;
    }

    const text = existing.trim() ? `${opening}\n\n${existing}` : opening;
    await this.day.saveDraft(docId, text);
    await this.day.markOpened(docId);
  }

  /** 指定某一天上班（页面 ?date= 用）；非今天不走午夜补算，也不动今天的会话指针。 */
  async startDay(d: Date): Promise<Session> {
    const today = dateKey(this.clock.now());
    if (dateKey(d) === today) return (await this.start()).session;
    const doc = await this.day.ensureDay(d);
    if ((await this.day.getPhase(doc.id)) === 'done') {
      throw new Error(`start: ${dateKey(d)} 已归档，不能重新上班`);
    }
    await this.day.setPhase(doc.id, 'working');
    await this.log.append('work.start', { docId: doc.id, date: dateKey(d), via: 'page', otherDay: true });
    // 只返回那一天的会话，不写指针：看别的日子不能把“今天”挪走
    return { date: dateKey(d), docId: doc.id, phase: 'working' };
  }

  /**
   * 加班：认“今天这篇文档”，不认会话指针。
   * 指针可能丢了、也可能因为今天已经做成卡片而重建不出来，都不该挡加班。
   */
  async overtime(): Promise<{ session: Session; docId: string }> {
    const now = this.clock.now();
    const today = dateKey(now);
    const found = await this.day.findDay(now);
    if (!found) {
      const s = await this.resolver.current();
      if (s && s.date !== today) {
        throw new Error(`overtime: 已跨日（会话 ${s.date}，现在 ${today}），只能从仓库回看`);
      }
      throw new Error('overtime: 今天还没开始，先点上班');
    }
    if (found.phase !== 'done' && found.phase !== 'clockout_pending') {
      throw new Error(`overtime: 今天现在是 ${found.phase}，不能加班`);
    }
    await this.day.setPhase(found.id, 'working');
    const session = await this.resolver.saveFromDoc(found.id); // 今天 → 会写指针
    await this.log.append('work.start', { docId: found.id, date: today, overtime: true });
    return { session, docId: found.id };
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
      if (s.date !== today) this.store.clear(); // 不是今天，指针不该留着指它
      return { action: 'resume', date: s.date, clockout: r, detail: '上次归档中断，已续做' };
    }

    if (s.date < today && s.phase === 'working') {
      const r = await this.clockout.clockOut(dateFromKey(s.date));
      await this.resolver.saveFromDoc(r.docId);
      this.store.clear(); // 收的是过去的某天，今天的指针不该停在它身上
      await this.log.append('clockout.begin', {
        docId: r.docId,
        date: s.date,
        auto: true,
        reason: 'midnight-or-recovery',
      });
      return { action: 'auto-clockout', date: s.date, clockout: r, detail: `跨到 ${today}，补收 ${s.date}` };
    }

    if (s.date < today && s.phase === 'clockout_pending' && this.retryEnabled()) {
      const r = await this.clockout.clockOut(dateFromKey(s.date));
      await this.resolver.saveFromDoc(r.docId);
      this.store.clear();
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
