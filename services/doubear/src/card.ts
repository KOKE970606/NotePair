/** 一天一张卡的结构。相纸由程序从库里抄，模型不许改。 */
export type CardSection = { title: string; text: string };
export type CardPoint = { text: string; tags: string[] };
export type CardImage = { date: string; note: string };

export type CardStructure = {
  overview: string;
  sections: CardSection[];
  points: CardPoint[];
  memories: string[];
  flow: string;
  todos: string[];
  tags: string[];
  images: CardImage[];
  flows?: Array<{ title: string; steps: string[] }>;
  comparisons?: Array<{ title: string; columns: string[]; rows: string[][] }>;
};

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function list(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(text).filter(Boolean);
  if (typeof value === 'string') {
    return value
      .split(/\r?\n/)
      .map((x) => x.trim())
      .filter(Boolean);
  }
  return [];
}

function sections(value: unknown): CardSection[] {
  if (!Array.isArray(value)) return [];
  const out: CardSection[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const title = text((item as any).title);
    const body = text((item as any).text) || text((item as any).content);
    if (title || body) out.push({ title, text: body });
  }
  return out;
}

function points(value: unknown): CardPoint[] {
  if (!Array.isArray(value)) return [];
  const out: CardPoint[] = [];
  for (const item of value) {
    if (typeof item === 'string') {
      const body = text(item);
      if (body) out.push({ text: body, tags: [] });
      continue;
    }
    if (!item || typeof item !== 'object') continue;
    const body = text((item as any).text) || text((item as any).point);
    const tags = list((item as any).tags);
    if (body) out.push({ text: body, tags: [...new Set(tags)] });
  }
  return out;
}

/** 相纸只认库里读出来的；传进来的模型 images 一律忽略。 */
export function cardImages(images: Array<{ labelDate?: string; labelText?: string }>): CardImage[] {
  return images.map((x) => ({ date: x.labelDate ?? '', note: x.labelText ?? '' }));
}

export function normalizeStructure(input: unknown, images: CardImage[]): CardStructure | null {
  if (!input || typeof input !== 'object') return null;
  const j = input as Record<string, unknown>;
  const overview = text(j.overview);
  const flow = text(j.flow);
  const result: CardStructure = {
    overview,
    sections: sections(j.sections),
    points: points(j.points),
    memories: list(j.memories),
    flow,
    todos: list(j.todos),
    tags: [...new Set(list(j.tags))],
    images: images.map((x) => ({ date: x.date, note: x.note })),
  };
  if (Array.isArray(j.flows)) {
    result.flows = j.flows.slice(0, 6).flatMap(entry => {
      const title = text(entry?.title).slice(0, 120);
      const steps = Array.isArray(entry?.steps) ? list(entry.steps).slice(0, 12).map(step => step.slice(0, 400)) : [];
      return title && steps.length >= 2 ? [{ title, steps }] : [];
    });
  }
  if (Array.isArray(j.comparisons)) {
    result.comparisons = j.comparisons.slice(0, 4).flatMap(entry => {
      const title = text(entry?.title).slice(0, 120);
      const columns = Array.isArray(entry?.columns) ? entry.columns.map(value => text(value).slice(0, 120)) : [];
      if (!title || columns.length < 2 || columns.length > 6 || columns.some(value => !value) || !Array.isArray(entry?.rows)) return [];
      const rows = entry.rows.slice(0, 16).flatMap((row: unknown) =>
        Array.isArray(row) && row.length === columns.length && row.every(cell => typeof cell === 'string') && row.some(cell => cell.trim())
          ? [row.map(cell => text(cell).slice(0, 400))] : []);
      return rows.length ? [{ title, columns, rows }] : [];
    });
  }
  const hasContent =
    Boolean(result.overview) ||
    Boolean(result.flow) ||
    result.sections.length > 0 ||
    result.points.length > 0 ||
    result.memories.length > 0 ||
    result.todos.length > 0 ||
    result.tags.length > 0 || Boolean(result.flows?.length || result.comparisons?.length);
  return hasContent ? result : null;
}

export function carryFromStructure(s: CardStructure): string {
  return s.todos.join('；');
}

/** 开场里「嘱咐」用：昨天标签和更早知识点标签有重叠，最多带一条。 */
export function overlappingEarlierPoint(
  structures: Array<{ date: string; structure: CardStructure }>,
  yesterdayTags: string[],
  beforeDate: string,
): { date: string; point: CardPoint } | null {
  const tags = new Set(yesterdayTags.map((x) => x.trim()).filter(Boolean));
  if (tags.size === 0) return null;
  for (const item of structures) {
    if (item.date >= beforeDate) continue;
    for (const point of item.structure.points) {
      if (point.tags.some((t) => tags.has(t))) return { date: item.date, point };
    }
  }
  return null;
}
