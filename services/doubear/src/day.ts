import { type DayRow, type ImageRow, type Phase, DouBearStore } from './store.ts';
import type { CardImage, CardStructure } from './card.ts';

export type { Phase };
export const CARD_TITLE = '今日归档';

const FRAMES = ['sage-tape', 'daisy', 'terracotta-tape'];

export function mmddyyyy(key: string): string {
  const [y, m, d] = key.split('-');
  return [m, d, y].join('/');
}

export function dateKey(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function dateFromKey(key: string): Date {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d, 12, 0, 0, 0);
}

export type DayDoc = { id: string; phase: Phase; date: string };

export type Placement = {
  id: string;
  pos: string;
  order: number;
  asset: string;
  frame: string;
  size: number;
  rot: number;
  x: number | null;
  y: number | null;
  labelDate: string;
  labelText: string;
  width: number | null;
  height: number | null;
  tapeLayout: string;
  tapeCount: number;
};

/**
 * 一天的规则（相位、原稿、卡片、图片摆放）。
 * 换库之后只读写豆豆熊自己的库，不再经过思源。
 * id 就是日期字符串：一天一条，重启也不会变成两份。
 */
export class DayService {
  store: DouBearStore;
  userId: string;

  constructor(store: DouBearStore, userId: string) {
    this.store = store;
    this.userId = userId;
  }

  async ensureDay(d: Date): Promise<DayDoc> {
    const row = this.store.ensureDay(this.userId, dateKey(d));
    return { id: row.date, phase: row.phase, date: row.date };
  }

  async getPhase(id: string): Promise<Phase> {
    return this.store.getDay(this.userId, id)?.phase ?? 'not_started';
  }

  async setPhase(id: string, phase: Phase): Promise<void> {
    this.store.setPhase(this.userId, id, phase);
  }

  async findDay(d: Date): Promise<{ id: string; phase: Phase } | null> {
    const row = this.store.getDay(this.userId, dateKey(d));
    return row ? { id: row.date, phase: row.phase } : null;
  }

  async saveDraft(id: string, markdown: string): Promise<string> {
    this.store.setDraft(this.userId, id, markdown);
    return id;
  }

  async readDraft(id: string): Promise<{ id: string; markdown: string } | null> {
    const row = this.store.getDay(this.userId, id);
    if (!row) return null;
    return { id: row.date, markdown: row.draft };
  }

  /** 卡片：一天一张，有就更新（版本 +1），没有才新建。 */
  async ensureCard(
    id: string,
    parts: { summary: string; carry: string; structure?: CardStructure | null },
  ): Promise<{ created: boolean; headingId: string }> {
    const r = this.store.setCard(this.userId, id, parts);
    return { created: r.created, headingId: `card:${id}` };
  }

  async countCards(id: string): Promise<number> {
    return (this.store.getDay(this.userId, id)?.card_version ?? 0) > 0 ? 1 : 0;
  }

  async cardCarry(id: string): Promise<string> {
    return this.store.getDay(this.userId, id)?.carry ?? '';
  }

  async cardText(
    id: string,
  ): Promise<{ summary: string; carry: string; structure: CardStructure | null; version: number } | null> {
    const row = this.store.getDay(this.userId, id);
    if (!row || row.card_version === 0) return null;
    return {
      summary: row.summary ?? '',
      carry: row.carry ?? '',
      structure: this.parseStructure(row.structure),
      version: row.card_version,
    };
  }

  private parseStructure(raw: string | null): CardStructure | null {
    if (!raw) return null;
    try {
      const s = JSON.parse(raw) as CardStructure;
      if (!s || typeof s !== 'object') return null;
      return s;
    } catch {
      return null;
    }
  }

  async cardStructure(id: string): Promise<CardStructure | null> {
    return this.parseStructure(this.store.getDay(this.userId, id)?.structure ?? null);
  }

  /** 相纸备注以库里的原文为准；模型看不到图，只能拿到日期和备注。 */
  async cardImages(id: string): Promise<CardImage[]> {
    return (await this.imagePlacements(id)).map((p) => ({ date: p.labelDate, note: p.labelText }));
  }

  /** 更早的卡（不含 beforeDate），给开场找重叠知识点用。 */
  async earlierStructures(beforeDate: string): Promise<Array<{ date: string; structure: CardStructure }>> {
    const out: Array<{ date: string; structure: CardStructure }> = [];
    for (const row of this.store.listCards(this.userId, 365)) {
      if (row.date >= beforeDate) continue;
      const structure = this.parseStructure(row.structure);
      if (structure) out.push({ date: row.date, structure });
    }
    return out;
  }

  /** 兼容旧调用：把库里的状态摊平成一份 attrs。 */
  async getAttrsSafe(id: string): Promise<Record<string, string>> {
    const row = this.store.getDay(this.userId, id);
    if (!row) return {};
    return {
      'custom-doubear-date': row.date,
      'custom-doubear-phase': row.phase,
      'custom-doubear-card-version': String(row.card_version),
      'custom-doubear-opened': row.opened ? '1' : '',
    };
  }

  async markOpened(id: string): Promise<void> {
    this.store.markOpened(this.userId, id);
  }

  async setMarks(id: string, marks: unknown): Promise<void> {
    this.store.setMarks(this.userId, id, marks === null || marks === undefined ? null : JSON.stringify(marks));
  }

  async getMarks(id: string): Promise<unknown> {
    const raw = this.store.getDay(this.userId, id)?.marks;
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  /** 图片：文件在 data/assets，摆放只在库里；拖进来随机给一个现有相框。 */
  async addImage(
    id: string,
    asset: string,
    opts: { x?: number | null; y?: number | null; frame?: string; labelDate?: string; labelText?: string; width?: number | null; height?: number | null } = {},
  ): Promise<Placement> {
    const frame = opts.frame ?? FRAMES[Math.floor(Math.random() * FRAMES.length)];
    const row = this.store.addImage(this.userId, id, {
      asset,
      x: opts.x ?? null,
      y: opts.y ?? null,
      frame,
      labelDate: opts.labelDate ?? mmddyyyy(id),
      labelText: opts.labelText ?? '',
      width: opts.width ?? null,
      height: opts.height ?? null,
    });
    return this.toPlacement(row);
  }

  async setImagePlacement(
    imageId: string,
    patch: { pos?: string; frame?: string; size?: number; rot?: number; width?: number; height?: number; tapeLayout?: string; tapeCount?: number },
  ): Promise<void> {
    const next: Parameters<DouBearStore['updateImage']>[1] = {};
    if (patch.frame !== undefined) next.frame = patch.frame;
    if (patch.size !== undefined) next.size = patch.size;
    if (patch.rot !== undefined) next.rot = patch.rot;
    if (patch.width !== undefined) next.width = patch.width;
    if (patch.height !== undefined) next.height = patch.height;
    if (patch.tapeLayout !== undefined) next.tape_layout = patch.tapeLayout;
    if (patch.tapeCount !== undefined) next.tape_count = patch.tapeCount;
    this.store.updateImage(this.userId, imageId, next);
  }

  async setImagePosition(imageId: string, x: number, y: number, order?: number): Promise<void> {
    const patch: { x: number; y: number; ord?: number } = { x: Math.round(x), y: Math.round(y) };
    if (order !== undefined) patch.ord = order;
    this.store.updateImage(this.userId, imageId, patch);
  }

  /** 拖一下就把这张放到最上面：ord 取当前最大 +1。 */
  async bringToFront(imageId: string): Promise<void> {
    const img = this.store.getImage(this.userId, imageId);
    if (!img) return;
    const top = this.store.listImages(this.userId, img.date).reduce((m, i) => Math.max(m, i.ord), 0);
    this.store.updateImage(this.userId, imageId, { ord: top + 1 });
  }

  /** 相纸上的日期与标注：只写库。 */
  async setImageLabel(imageId: string, patch: { labelDate?: string; labelText?: string }): Promise<void> {
    const next: { label_date?: string; label_text?: string } = {};
    if (patch.labelDate !== undefined) next.label_date = patch.labelDate.replace(/[\r\n]/g, '').trim().slice(0, 10);
    if (patch.labelText !== undefined) {
      const singleLine = patch.labelText.replace(/[\r\n]+/g, ' ');
      next.label_text = Array.from(new Intl.Segmenter('zh', { granularity: 'grapheme' }).segment(singleLine), (x) => x.segment).slice(0, 8).join('');
    }
    this.store.updateImage(this.userId, imageId, next);
  }

  async deleteImage(imageId: string): Promise<void> {
    this.store.deleteImage(this.userId, imageId);
  }

  async imagePlacements(id: string): Promise<Placement[]> {
    return this.store.listImages(this.userId, id).map((r) => this.toPlacement(r));
  }

  private toPlacement(r: ImageRow): Placement {
    return {
      id: r.id,
      pos: 'paper',
      order: r.ord,
      asset: r.asset,
      frame: r.frame ?? '',
      size: r.size,
      rot: r.rot,
      x: r.x,
      y: r.y,
      labelDate: r.label_date ?? mmddyyyy(r.date),
      labelText: r.label_text ?? '',
      width: r.width ?? null,
      height: r.height ?? null,
      tapeLayout: r.tape_layout ?? (r.frame === 'terracotta-tape' ? 'top-right' : 'top'),
      tapeCount: r.tape_count ?? 1,
    };
  }
}
