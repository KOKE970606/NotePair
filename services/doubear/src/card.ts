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
  const hasContent =
    Boolean(result.overview) ||
    Boolean(result.flow) ||
    result.sections.length > 0 ||
    result.points.length > 0 ||
    result.memories.length > 0 ||
    result.todos.length > 0 ||
    result.tags.length > 0;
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
