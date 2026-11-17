/** 一天一张卡的结构。相纸由程序从库里抄，模型不许改。 */
export type CardSection = { title: string; text: string };
export type CardPoint = { text: string; tags: string[] };
export type CardImage = { date: string; note: string };

/**
 * 纪要式整理的一条：todo 还要做、done 做完了、decision 定下来的结论、memo 想记住的、fact 其他事实。
 * 每条只写一件事，很短；同一信息全页只出现一次。
 */
export type TopicItemKind = 'todo' | 'done' | 'decision' | 'memo' | 'fact';
export type CardTable = { columns: string[]; rows: string[][] };
export type CardTopic = { title: string; items: Array<{ kind: TopicItemKind; text: string }>; flow?: string[]; table?: CardTable };

export type CardStructure = {
  /** 纪要式整理：按主题分点。有它时，下面的旧字段都由它推出来，供起始贴线头、找相关沿用。 */
  topics?: CardTopic[];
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

/** 对比表：列 2–6 个且都有名字，每行单元格与列一一对应；不合规返回 null。 */
function table(entry: any): CardTable | null {
  const columns = Array.isArray(entry?.columns) ? entry.columns.map((value: unknown) => text(value).slice(0, 120)) : [];
  if (columns.length < 2 || columns.length > 6 || columns.some((value: string) => !value) || !Array.isArray(entry?.rows)) return null;
  const rows = entry.rows.slice(0, 16).flatMap((row: unknown) =>
    Array.isArray(row) && row.length === columns.length && row.every(cell => typeof cell === 'string') && row.some(cell => cell.trim())
      ? [row.map(cell => text(cell).slice(0, 400))] : []);
  return rows.length ? { columns, rows } : null;
}

const KINDS = new Set<TopicItemKind>(['todo', 'done', 'decision', 'memo', 'fact']);

function topics(value: unknown): CardTopic[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 12).flatMap((entry: any) => {
    if (!entry || typeof entry !== 'object') return [];
    const title = text(entry.title).slice(0, 40);
    const items = Array.isArray(entry.items) ? entry.items.slice(0, 16).flatMap((item: any) => {
      const body = typeof item === 'string' ? text(item) : text(item?.text);
      const kind: TopicItemKind = KINDS.has(item?.kind) ? item.kind : 'fact';
      return body ? [{ kind, text: body.slice(0, 200) }] : [];
    }) : [];
    const flow = Array.isArray(entry.flow) ? list(entry.flow).slice(0, 8).map(step => step.slice(0, 80)) : [];
    const grid = table(entry.table);
    if (!items.length && flow.length < 2 && !grid) return [];
    return [{ title, items, ...(flow.length >= 2 ? { flow } : {}), ...(grid ? { table: grid } : {}) }];
  });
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
      const grid = title ? table(entry) : null;
      return grid ? [{ title, ...grid }] : [];
    });
  }
  const minutes = topics(j.topics);
  if (minutes.length) {
    // 纪要式整理：旧字段全部由主题推出来，免得同一条在几处各写一遍。
    result.topics = minutes;
    const items = minutes.flatMap(topic => topic.items.map(item => ({ ...item, topic: topic.title })));
    const of = (kind: TopicItemKind) => items.filter(item => item.kind === kind);
    result.todos = of('todo').map(item => item.text);
    result.points = of('decision').map(item => ({ text: item.text, tags: item.topic ? [item.topic] : [] }));
    result.memories = of('memo').map(item => item.text);
    result.sections = minutes.map(topic => ({ title: topic.title, text: topic.items.map(item => item.text).join('；') }));
    result.tags = [...new Set([...minutes.map(topic => topic.title).filter(Boolean), ...result.tags])];
    const flows = minutes.filter(topic => topic.flow).map(topic => ({ title: topic.title || '步骤', steps: topic.flow! }));
    const grids = minutes.filter(topic => topic.table).map(topic => ({ title: topic.title || '对比', ...topic.table! }));
    if (flows.length) result.flows = flows; else delete result.flows;
    if (grids.length) result.comparisons = grids; else delete result.comparisons;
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
