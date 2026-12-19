import type { ModelRuntime } from './model.ts';
import type { ApiResult } from './notes.ts';
import { loadSketchAssistPrompt } from './prompt.ts';
import { SKETCH_ASSIST, SKETCH_MAX_TOKENS } from './settings.ts';

type Edge = { from: number | null; to: number | null; label: string };
type Material = { prompt: string; title: string; nodes: string[]; edges: Edge[] };

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// 只取约定的文字和连线。框编号换成数组下标，账号、笔迹、坐标和其他字段都不拼进提示。
function readRequest(body: unknown): Material | string {
  const invalid = '这张草图没有传完整，重新打开试试';
  if (!record(body) || !record(body.sketch)) return invalid;
  const { mode, prompt, sketch } = body;
  if (mode !== 'frame') return '小熊接笔只支持生成草图框架';
  if ([body.image, sketch.image].some(value => value != null && value !== '')) return '小熊接笔只接收文字、连线和说明';
  if (typeof prompt !== 'string') return invalid;
  if (prompt.length > 800) return '这次想说的话最多能写 800 字';
  if (typeof sketch.title !== 'string' || sketch.title.length > 24 || !Array.isArray(sketch.shapes) || !Array.isArray(sketch.edges)) return invalid;
  const tooLarge = '这张草图内容太多了，可以分成两张再理';
  if (sketch.shapes.length > 128 || sketch.edges.length > 256) return tooLarge;
  const title = sketch.title.trim() === '草图纸' ? '' : sketch.title.trim();
  const ids = new Map<string, number>();
  const nodes: string[] = [];
  const edges: Edge[] = [];
  let size = title.length;
  for (const shape of sketch.shapes) {
    if (!record(shape) || typeof shape.id !== 'string' || !shape.id.trim() || shape.id.length > 128 ||
        ids.has(shape.id) || typeof shape.text !== 'string') return invalid;
    ids.set(shape.id, nodes.length);
    nodes.push(shape.text.trim());
    size += shape.text.length;
  }
  const index = (id: unknown) => id === null || id === '' ? null : typeof id === 'string' ? ids.get(id) : undefined;
  for (const edge of sketch.edges) {
    if (!record(edge) || typeof edge.label !== 'string') return invalid;
    const from = index(edge.fromId);
    const to = index(edge.toId);
    if (from === undefined || to === undefined) return invalid;
    edges.push({ from, to, label: edge.label.trim() });
    size += edge.label.length;
  }
  if (size > 12_000) return tooLarge;
  if (!title && !nodes.some(Boolean) && !edges.some(edge => edge.label) && !prompt.trim()) return '写下想画的内容';
  return { prompt: prompt.trim(), title, nodes, edges };
}

function short(value: unknown, limit: number, empty = false): string {
  if (typeof value !== 'string' || value.trim().length > limit || !empty && !value.trim() || /[\u0000-\u001f]/.test(value)) {
    throw new Error('草图短句格式不对');
  }
  return value.trim();
}

// 只返回预览字段，模型不能指定落点、记录编号、样式或任何写操作。
function parsePreview(raw: string) {
  if (raw.length > 16_384) throw new Error('草图预览太长');
  const data: unknown = JSON.parse(raw.trim().replace(/^```(?:json)?\s*(\{[\s\S]*\})\s*```$/i, '$1'));
  if (!record(data)) throw new Error('草图预览格式不对');
  const title = short(data.title, 24);
  if (!Array.isArray(data.nodes) || data.nodes.length < 2 || data.nodes.length > 6 ||
      !Array.isArray(data.edges) || data.edges.length > 8) throw new Error('草图框架格式不对');
  const nodes = data.nodes.map(node => short(node, 18));
  const seen = new Set<string>();
  const valid = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < nodes.length;
  const edges = data.edges.map(edge => {
    if (!record(edge) || !valid(edge.from) || !valid(edge.to) || edge.from === edge.to) throw new Error('草图连线没有接好');
    const key = edge.from + '-' + edge.to;
    if (seen.has(key)) throw new Error('草图连线重复');
    seen.add(key);
    return { from: edge.from, to: edge.to, label: short(edge.label, 10, true) };
  });
  return { frame: { title, nodes, edges } };
}

function mockPreview({ title, nodes, edges, prompt }: Material): string {
  const source = nodes.some(Boolean) ? nodes : (prompt || title || edges.map(e => e.label).join('\n')).split(/[，,、。\n→]/);
  const items = source.slice(0, 6).map(s => s.trim().replace(/\s+/g, ' ').slice(0, 18) || '…');
  const arrows = edges.filter(({ from, to }) => from !== null && to !== null && from !== to && from < items.length && to < items.length)
    .slice(0, 8).map(e => ({ ...e, label: e.label.replace(/\s+/g, ' ').slice(0, 10) }));
  if (items.length === 1) items.push('…');
  return JSON.stringify({ title: title || items[0], nodes: items, edges: arrows });
}

/** 手动预览不接收手账存储对象，也不排队重试。 */
export function createSketchAssist(model: ModelRuntime) {
  const running = new Set<string>();
  return async (user: string, body: unknown): Promise<ApiResult> => {
    if (running.has(user) || running.size >= 4) return { status: 429, body: { error: '还有草图在整理，稍等一下' } };
    const material = readRequest(body);
    if (typeof material === 'string') return { status: 400, body: { error: material } };
    if (!model.isConfigured(SKETCH_ASSIST)) return { status: 503, body: { error: '还没有设置小熊接笔用的 AI' } };
    running.add(user);
    try {
      const result = await model.completeParsed({
        business: SKETCH_ASSIST, maxTokens: SKETCH_MAX_TOKENS,
        system: loadSketchAssistPrompt,
        prompt: JSON.stringify(material),
        mock: () => mockPreview(material),
        finish: parsePreview,
        failureReason: '草图预览未生成',
      });
      if (result) return { status: 200, body: { ok: true, ...result } };
      return { status: 502, body: { error: '这次没理出草图，稍后再试试' } };
    } finally {
      running.delete(user);
    }
  };
}
