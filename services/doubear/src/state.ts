import { mkdirSync, readFileSync, writeFileSync, existsSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { systemClock, type Clock } from './clock.ts';
import { dateKey, type DayService, type Phase } from './day.ts';

export type Session = { date: string; docId: string; phase: Phase };

/** 指针只是缓存：丢了能从日记库重建，所以放在 state/ 而不是当成真相。 */
export class SessionStore {
  file: string;
  constructor(root: string, scope = '') {
    this.file = join(root, 'state', scope ? `session-${scope}.json` : 'session.json');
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

/** 找“还没收尾的那一天”：直接问日记库，不看思源。 */
export class SessionResolver {
  day: DayService;
  store: SessionStore;
  clock: Clock;

  constructor(day: DayService, store: SessionStore, clock: Clock = systemClock) {
    this.day = day;
    this.store = store;
    this.clock = clock;
  }

  async current(): Promise<Session | null> {
    const cached = this.store.load();
    if (cached) {
      const phase = await this.day.getPhase(cached.docId);
      if (phase === cached.phase) return { ...cached, phase };
    }
    return this.rebuild();
  }

  /** 库里还没收尾的日子；取最近的一天。 */
  async rebuild(): Promise<Session | null> {
    const row = this.day.store.openDays(this.day.userId)[0];
    if (!row) return null;
    const s: Session = { date: row.date, docId: row.date, phase: row.phase };
    this.store.save(s);
    return s;
  }

  /** 只允许“今天”写指针：看别的日子不能把今天的会话带走。 */
  async saveFromDoc(docId: string): Promise<Session> {
    const phase = await this.day.getPhase(docId);
    const s: Session = { date: docId, docId, phase };
    if (docId === dateKey(this.clock.now())) this.store.save(s);
    return s;
  }
}
