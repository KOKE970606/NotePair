import { appendFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';

export type EventKind =
  | 'draft.save'
  | 'draft.fail'
  | 'work.start'
  | 'clockout.begin'
  | 'clockout.pending'
  | 'clockout.done'
  | 'card.create'
  | 'card.update'
  | 'image.add'
  | 'note.create'
  | 'note.save'
  | 'note.delete'
  | 'note.restore'
  | 'error';

/** 追加式事件日志，按天分文件；只追加，不改旧行。 */
export class EventLog {
  root: string;
  constructor(root: string) {
    this.root = root;
  }

  async append(kind: EventKind, payload: Record<string, unknown> = {}): Promise<void> {
    const now = new Date();
    const yyyy = String(now.getFullYear());
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    const dir = join(this.root, 'events', yyyy, mm);
    await mkdir(dir, { recursive: true });
    const line =
      JSON.stringify({
        id: `${now.getTime()}-${Math.random().toString(36).slice(2, 8)}`,
        ts: now.toISOString(),
        actor: 'doubear',
        kind,
        ...payload,
      }) + '\n';
    await appendFile(join(dir, `${yyyy}-${mm}-${dd}.jsonl`), line, 'utf8');
  }
}
