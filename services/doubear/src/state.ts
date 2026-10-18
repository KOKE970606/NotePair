import { mkdirSync, readFileSync, writeFileSync, existsSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { SiyuanClient } from './siyuan.ts';
import { systemClock, type Clock } from './clock.ts';
import { ATTRS, dateKey, hpath, type DayService, type Phase } from './day.ts';

export type Session = { date: string; docId: string; phase: Phase };

/** 指针只是缓存：丢了能从文档属性重建，所以放在 state/ 而不是当成真相。 */
export class SessionStore {
  file: string;
  constructor(root: string) {
    this.file = join(root, 'state', 'session.json');
  }
  load(): Session | null {
    if (!existsSync(this.file)) return null;
    try {
      const s = JSON.parse(readFileSync(this.file, 'utf8')) as Session;
      if (!s?.docId || !s?.date) return null;
      return s;
    } catch {
      return null;
    }
  }
  save(s: Session): void {
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify({ ...s, at: new Date().toISOString() }, null, 2), 'utf8');
  }
  clear(): void {
    if (existsSync(this.file)) unlinkSync(this.file);
  }
}

/** 用文档属性找“还没收尾的那一天”；不依赖 state/session.json。 */
export class SessionResolver {
  su: SiyuanClient;
  day: DayService;
  store: SessionStore;
  notebook: string;
  clock: Clock;
  constructor(su: SiyuanClient, day: DayService, store: SessionStore, notebook: string, clock: Clock = systemClock) {
    this.su = su;
    this.day = day;
    this.store = store;
    this.notebook = notebook;
    this.clock = clock;
  }

  async current(): Promise<Session | null> {
    const cached = this.store.load();
    if (cached) {
      try {
        const phase = await this.day.getPhase(cached.docId);
        const attrs = await this.su.getAttrs(cached.docId);
        const date = attrs[ATTRS.date] ?? cached.date;
        if (phase === cached.phase && date === cached.date) return { ...cached, phase, date };
      } catch {
        // 文档没了，往下重建
      }
    }
    return this.rebuild();
  }

  async rebuild(): Promise<Session | null> {
    // 不用 SQL：刚写进去的属性要等索引，会短暂查不到。
    // 直接按日期回看最近 45 天，读文档属性，稳定且不依赖 temp/ 索引。
    const today = this.clock.now();
    for (let i = 0; i <= 45; i++) {
      const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i, 12, 0, 0, 0);
      const ids = await this.su.idsByHPath(this.notebook, hpath(d));
      for (const id of ids) {
        const attrs = await this.su.getAttrs(id);
        const phase = attrs[ATTRS.phase] as Phase | undefined;
        if (phase === 'working' || phase === 'clocking_out' || phase === 'clockout_pending') {
          const s: Session = { date: attrs[ATTRS.date] ?? dateKey(d), docId: id, phase };
          this.store.save(s);
          return s;
        }
      }
    }
    return null;
  }

  /** 收尾之后仍留着指针，方便加班判断“今天是不是已经下过班”。 */
  async saveFromDoc(docId: string): Promise<Session> {
    const attrs = await this.su.getAttrs(docId);
    const s: Session = {
      date: attrs[ATTRS.date] ?? dateKey(new Date()),
      docId,
      phase: (attrs[ATTRS.phase] as Phase) ?? 'not_started',
    };
    this.store.save(s);
    return s;
  }
}
