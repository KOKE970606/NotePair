import type { BlockRef, SiyuanClient } from './siyuan.ts';

export type Phase = 'not_started' | 'working' | 'clocking_out' | 'clockout_pending' | 'done';

export const CARD_TITLE = '今日归档';
const A = {
  date: 'custom-doubear-date',
  phase: 'custom-doubear-phase',
  draft: 'custom-doubear-draft',
  card: 'custom-doubear-card',
  cardSummary: 'custom-doubear-card-summary',
  cardCarry: 'custom-doubear-card-carry',
  cardVersion: 'custom-doubear-card-version',
  pos: 'custom-doubear-pos',
  order: 'custom-doubear-order',
} as const;

const WEEK = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

export function dateKey(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function hpath(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `/${d.getFullYear()}/${p(d.getMonth() + 1)}/${dateKey(d)}`;
}

export function dateHeading(d: Date): string {
  return `# ${d.getMonth() + 1}月${d.getDate()}日 ${WEEK[d.getDay()]}`;
}

export type DayDoc = { id: string; phase: Phase; date: string };

/** 一天一篇日记；相位与卡片位置都写在当天文档的块属性里，删掉 .index 也能读出来。 */
export class DayService {
  su: SiyuanClient;
  notebook: string;
  constructor(su: SiyuanClient, notebook: string) {
    this.su = su;
    this.notebook = notebook;
  }

  async ensureDay(d: Date): Promise<DayDoc> {
    const key = dateKey(d);
    const path = hpath(d);
    let ids = await this.su.idsByHPath(this.notebook, path);
    let id = ids[0];
    if (!id) {
      id = await this.su.createDoc(this.notebook, path, `${dateHeading(d)}\n`);
      await this.su.setAttrs(id, { [A.date]: key, [A.phase]: 'not_started' });
    }
    const attrs = await this.su.getAttrs(id);
    if (attrs[A.date] !== key) await this.su.setAttrs(id, { [A.date]: key });
    const phase = (attrs[A.phase] as Phase) ?? 'not_started';
    return { id, phase, date: key };
  }

  async getPhase(docId: string): Promise<Phase> {
    const attrs = await this.su.getAttrs(docId);
    return (attrs[A.phase] as Phase) ?? 'not_started';
  }

  async setPhase(docId: string, phase: Phase): Promise<void> {
    await this.su.setAttrs(docId, { [A.phase]: phase });
  }

  /** 只读地找某一天的文档；没有就返回 null，不创建。 */
  async findDay(d: Date): Promise<{ id: string; phase: Phase } | null> {
    const ids = await this.su.idsByHPath(this.notebook, hpath(d));
    if (!ids[0]) return null;
    return { id: ids[0], phase: await this.getPhase(ids[0]) };
  }

  async children(docId: string): Promise<BlockRef[]> {
    return this.su.children(docId);
  }

  getAttrsSafe(docId: string): Promise<Record<string, string>> {
    return this.su.getAttrs(docId);
  }

  /**
   * 原稿：一个正文块。没有就建，有就改；从不删除。
   * 注意：思源 updateBlock 会清掉该块的自定义属性（已实测），所以原稿块 id 记在**文档**属性上。
   */
  async saveDraft(docId: string, markdown: string): Promise<string> {
    const parts = splitParagraphs(markdown);
    const existing = await this.draftBlocks(docId);

    // 先改/补，再删多余的：任何一步失败，用户的字都还在。
    const ids: string[] = [];
    for (let i = 0; i < parts.length; i++) {
      const cur = existing[i];
      if (cur) {
        await this.su.updateParagraph(cur, parts[i]);
        await this.su.setAttrs(cur, { [A.draft]: '1' }); // updateBlock 会清属性，得补回
        ids.push(cur);
      } else {
        const id = await this.su.appendParagraph(docId, parts[i]);
        await this.su.setAttrs(id, { [A.draft]: '1' });
        ids.push(id);
      }
    }
    for (let i = parts.length; i < existing.length; i++) {
      await this.su.deleteBlock(existing[i]);
    }
    // 文档属性里留一份顺序表，方便排查；读取以块属性为准
    await this.su.setAttrs(docId, { [A.draft]: ids.join(',') });
    return ids[0] ?? '';
  }

  /** 原稿是若干段：空行分段，段内单换行保留在同一块里。 */
  async draftBlocks(docId: string): Promise<string[]> {
    const kids = await this.children(docId);
    const ids: string[] = [];
    for (const k of kids) {
      if (k.type !== 'p') continue;
      const attrs = await this.su.getAttrs(k.id);
      if (attrs[A.draft]) ids.push(k.id);
    }
    return ids;
  }

  async readDraft(docId: string): Promise<{ id: string; markdown: string } | null> {
    // 读纯文本 content，不读 kramdown：kramdown 会把 "-- " 之类还原成列表/标题语法
    const runs = await this.draftRuns(docId);
    if (runs.length === 0) return null;
    return { id: runs[0].id, markdown: runs.map((r) => r.text).join('\n\n') };
  }

  async draftRuns(docId: string): Promise<Array<{ id: string; text: string }>> {
    const kids = await this.children(docId);
    const out: Array<{ id: string; text: string }> = [];
    for (const k of kids) {
      const attrs = await this.su.getAttrs(k.id);
      if (attrs[A.draft]) out.push({ id: k.id, text: k.content ?? '' });
    }
    return out;
  }

  /** 卡片：标题「今日归档」+ 总结、待续项两段。返回是否新建。 */
  async ensureCard(
    docId: string,
    parts: { summary: string; carry: string },
  ): Promise<{ created: boolean; headingId: string }> {
    const attrs = await this.su.getAttrs(docId);
    const existing = attrs[A.card];
    if (existing) {
      try {
        await this.su.kramdown(existing);
        await this.su.update(attrs[A.cardSummary], parts.summary);
        await this.su.update(attrs[A.cardCarry], parts.carry);
        const v = Number(attrs[A.cardVersion] ?? '1') + 1;
        await this.su.setAttrs(docId, { [A.cardVersion]: String(v) });
        return { created: false, headingId: existing };
      } catch {
        // 卡片块被删掉了，按新建处理
      }
    }
    const headingId = await this.su.append(docId, `## ${CARD_TITLE}`);
    const summaryId = await this.su.insertAfter(headingId, parts.summary);
    const carryId = await this.su.insertAfter(summaryId, parts.carry);
    await this.su.setAttrs(docId, {
      [A.card]: headingId,
      [A.cardSummary]: summaryId,
      [A.cardCarry]: carryId,
      [A.cardVersion]: '1',
    });
    return { created: true, headingId };
  }

  /** 唯一性校验用：当天文档里标题为「今日归档」的块数。 */
  async countCards(docId: string): Promise<number> {
    const kids = await this.children(docId);
    return kids.filter((k) => k.type === 'h' && (k.content ?? '').includes(CARD_TITLE)).length;
  }

  /**
   * 图片：引用 + 位置（位置记在块属性上，重启后仍可读回）。
   * pos 形如 "p:2;side:right"：放在第 2 段旁边、靠右。
   */
  async addImage(
    docId: string,
    assetPath: string,
    opts: { para?: number; side?: 'left' | 'right'; order?: number; frame?: string } = {},
  ): Promise<{ id: string; pos: string; order: number; frame: string; size: number; rot: number }> {
    const kids = await this.children(docId);
    const last = kids.filter((k) => k.type !== 'd').at(-1)?.id;
    const md = `![image](${assetPath})`;
    const id = last ? await this.su.insertAfter(last, md) : await this.su.append(docId, md);
    const pos = `p:${opts.para ?? 0};side:${opts.side ?? 'right'}`;
    const order = opts.order ?? kids.length + 1;
    // 拖进来就随机套一张现有相框（三选一）
    const frames = ['sage-tape', 'daisy', 'terracotta-tape'];
    const frame = opts.frame ?? frames[Math.floor(Math.random() * frames.length)];
    const size = 100;
    const rot = 0;
    // 只写属性，不用 updateBlock 改这个块（会清掉自定义属性）
    await this.su.setAttrs(id, {
      [A.pos]: pos,
      [A.order]: String(order),
      'custom-doubear-alt': assetPath,
      'custom-doubear-frame': frame,
      'custom-doubear-size': String(size),
      'custom-doubear-rot': String(rot),
    });
    return { id, pos, order, frame, size, rot };
  }

  /** 挪位置/换相框：只改属性，绝不 updateBlock 这张图。 */
  async setImagePlacement(
    blockId: string,
    patch: { pos?: string; frame?: string; size?: number; rot?: number },
  ): Promise<void> {
    const attrs: Record<string, string> = {};
    if (patch.pos !== undefined) attrs[A.pos] = patch.pos;
    if (patch.frame !== undefined) attrs['custom-doubear-frame'] = patch.frame;
    if (patch.size !== undefined) attrs['custom-doubear-size'] = String(patch.size);
    if (patch.rot !== undefined) attrs['custom-doubear-rot'] = String(patch.rot);
    if (Object.keys(attrs).length) await this.su.setAttrs(blockId, attrs);
  }

  /** 图片坐标：只写属性（x/y 从纸页内容区左上角起算，单位像素）。 */
  async setImagePosition(blockId: string, x: number, y: number, order?: number): Promise<void> {
    const attrs: Record<string, string> = {
      'custom-doubear-x': String(Math.round(x)),
      'custom-doubear-y': String(Math.round(y)),
    };
    if (order !== undefined && Number.isFinite(order)) attrs[A.order] = String(Math.round(order));
    await this.su.setAttrs(blockId, attrs);
  }

  /** 行内标记：勾选/标题用文本前缀，高亮用字符范围；整篇存一个 JSON 属性。 */
  async setMarks(docId: string, marks: unknown): Promise<void> {
    await this.su.setAttrs(docId, { 'custom-doubear-marks': JSON.stringify(marks) });
  }

  async getMarks(docId: string): Promise<unknown> {
    const attrs = await this.su.getAttrs(docId);
    const raw = attrs['custom-doubear-marks'];
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  /** 读某一天卡片的“待续项”原文；没有就返回空串。 */
  async cardCarry(docId: string): Promise<string> {
    const attrs = await this.su.getAttrs(docId);
    const id = attrs['custom-doubear-card-carry'];
    if (!id) return '';
    try {
      return stripIdLine(await this.su.kramdown(id)).trim();
    } catch {
      return '';
    }
  }

  async imagePlacements(
    docId: string,
  ): Promise<
    Array<{ id: string; pos: string; order: number; asset: string; frame: string; size: number; rot: number; x: number | null; y: number | null }>
  > {
    const kids = await this.children(docId);
    const out: Array<{
      id: string;
      pos: string;
      order: number;
      asset: string;
      frame: string;
      size: number;
      rot: number;
      x: number | null;
      y: number | null;
    }> = [];
    for (const k of kids) {
      if (k.type !== 'p') continue;
      const md = k.markdown ?? '';
      if (!md.includes('![')) continue;
      const attrs = await this.su.getAttrs(k.id);
      if (!attrs[A.pos]) continue;
      const m = md.match(/!\[[^\]]*\]\(([^)]+)\)/);
      out.push({
        id: k.id,
        pos: attrs[A.pos],
        order: Number(attrs[A.order] ?? '0'),
        asset: m?.[1] ?? '',
        frame: attrs['custom-doubear-frame'] ?? '',
        x: attrs['custom-doubear-x'] === undefined ? null : Number(attrs['custom-doubear-x']),
        y: attrs['custom-doubear-y'] === undefined ? null : Number(attrs['custom-doubear-y']),
        size: Number(attrs['custom-doubear-size'] ?? '100'),
        rot: Number(attrs['custom-doubear-rot'] ?? '0'),
      });
    }
    return out;
  }
}

export function splitParagraphs(text: string): string[] {
  const norm = text.replace(/\r\n/g, '\n').trimEnd();
  if (norm.trim() === '') return [];
  return norm
    .split(/\n[ \t]*\n+/)
    .map((s) => s.trimEnd())
    .filter((s) => s !== '');
}

export function stripIdLine(kramdown: string): string {
  return kramdown
    .split(/\r?\n/)
    .filter((l) => !/^\{:\s*id=/.test(l.trim()))
    .join('\n')
    .trim();
}

export const ATTRS = A;
