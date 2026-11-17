import { defaultRoot, loadConfig } from './config.ts';
import type { Summarizer, Summary } from './clockout.ts';
import { chatComplete, type FetchLike } from './gateway.ts';
import { appendModelCall } from './ledger.ts';
import { loadNoteReviewPrompt, loadPrompt, renderPrompt } from './prompt.ts';
import { DAILY_SUMMARY, isConfigured, loadSettings } from './settings.ts';
import {
  carryFromStructure,
  normalizeStructure,
  type CardImage,
  type CardStructure,
} from './card.ts';

/** 从模型回复里认出两段；只接受 JSON 对象，两段都空当失败。 */
export function parseSummary(text: string): Summary | null {
  let t = String(text ?? '').trim();
  if (!t) return null;
  t = t.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const j = JSON.parse(t.slice(start, end + 1));
    const summary = String(j?.summary ?? '').trim();
    const carry = String(j?.carry ?? '').trim();
    if (!summary && !carry) return null;
    return { summary, carry };
  } catch {
    return null;
  }
}

/** 结构版：只收 JSON 对象；相纸一律用程序从库里读到的。 */
export function parseCard(text: string, images: CardImage[] = []): CardStructure | null {
  let t = String(text ?? '').trim();
  if (!t) return null;
  t = t.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return normalizeStructure(JSON.parse(t.slice(start, end + 1)), images);
  } catch {
    return null;
  }
}

function sentences(flat: string, count = 2): string {
  const parts = flat.split(/(?<=[。！？!?])/).map((x) => x.trim()).filter(Boolean);
  return parts.slice(0, count).join('') || flat.slice(0, 120);
}

function words(text: string): string[] {
  const found = [...text.matchAll(/#([^\s#，。；、]+)/g)].map((m) => m[1]);
  return [...new Set(found)].slice(0, 4);
}

/** 模拟档的主题词：先认 #词，没有就取几个字面词。 */
function mockTags(draft: string): string[] {
  const tags = words(draft);
  if (tags.length === 0) {
    const candidates = [...draft.matchAll(/[一-龥]{2,4}/g)]
      .map((m) => m[0])
      .filter((w) => !/今天|明天|一个|这个|那个|没有|已经|可以|自己|什么|因为|所以/.test(w));
    tags.push(...[...new Set(candidates)].slice(0, 3));
  }
  return tags;
}

/** 模拟档的纪要式整理：一段一个主题，一句一条，按字面词分 kind；不编原稿没有的事实。 */
export function mockMinutes(draft: string): string {
  const paras = draft.split(/\r?\n\s*\r?\n|\r?\n/).map((p) => p.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const kindOf = (s: string) => /明天|继续|还没|下一步|待续/.test(s) ? 'todo'
    : /决定|结论|定下/.test(s) ? 'decision' : /别忘|记住|记得/.test(s) ? 'memo' : /已经|做完|完成|已找到/.test(s) ? 'done' : 'fact';
  const topics = paras.slice(0, 6).map((p, i) => {
    const parts = p.split(/(?<=[。！？!?；;])/).map((x) => x.replace(/[。！？!?；;]$/, '').trim()).filter(Boolean);
    const steps = parts.flatMap((x) => x.split(/[，,]/)).map((x) => x.trim()).filter((x) => /^(先|再|然后|接着|最后)/.test(x));
    return {
      title: (parts[0] ?? '').replace(/^(今天|明天)/, '').slice(0, 6) || `第 ${i + 1} 段`,
      items: parts.map((x) => ({ kind: kindOf(x), text: x.slice(0, 28) })),
      ...(steps.length >= 2 ? { flow: steps.map((x) => x.slice(0, 12)) } : {}),
    };
  });
  return JSON.stringify({ topics, tags: mockTags(draft) });
}

/** 模拟档：从原稿里摘一份结构，不编原稿没有的事实。 */
export function mockAnswer(draft: string): string {
  const flat = draft.replace(/\s+/g, ' ').trim();
  const paras = draft
    .split(/\r?\n\s*\r?\n/)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const lines = draft
    .split(/\r?\n/)
    .map((l) => l.replace(/^[-*•\d.、)\s]+/, '').trim())
    .filter(Boolean);

  const sections = paras.slice(0, 4).map((p, i) => ({
    title: p.slice(0, 16) || `第 ${i + 1} 段`,
    text: p,
  }));
  const todos = lines.filter((l) => /待续|明天|还没|未完成|TODO|继续/.test(l)).slice(0, 5);
  const steps = lines.filter((l) => /^\d+[.、)]|^第[一二三四五]步|先|然后|接着|最后/.test(l));
  const stepLine = lines.find((l) => (l.match(/先|然后|接着|最后/g) ?? []).length >= 2) ?? '';
  const points = lines.filter((l) => /因为|所以|结论|发现|决定|要|需要/.test(l)).slice(0, 4);
  const memories = lines.filter((l) => /记得|记住|重要|别忘/.test(l)).slice(0, 3);
  const tags = mockTags(draft);

  return JSON.stringify({
    overview: sentences(flat),
    sections,
    points: points.map((p) => ({ text: p, tags: [] })),
    memories,
    flow: steps.length >= 2 ? steps.join(' → ') : stepLine,
    todos,
    tags,
  });
}

function sanitizeReason(reason: unknown, apiKey: string): string {
  let s = String((reason as Error)?.message ?? reason ?? '').replace(/\s+/g, ' ').trim();
  if (apiKey) s = s.split(apiKey).join('••••');
  return s.slice(0, 300);
}

export type ModelRuntime = {
  isConfigured(): boolean;
  summarize: Summarizer;
};

export function createModelRuntime(opts: {
  root?: string;
  settingsRoot?: string;
  fetchImpl?: FetchLike;
  now?: () => Date;
} = {}): ModelRuntime {
  const cfg = loadConfig();
  const root = opts.root ?? cfg.paths.root ?? defaultRoot();
  const settingsRoot = opts.settingsRoot ?? root;
  const fetchImpl = opts.fetchImpl ?? (fetch as FetchLike);
  const now = opts.now ?? (() => new Date());

  function configured(): boolean {
    return isConfigured(loadSettings(settingsRoot));
  }

  const summarize: Summarizer = async ({ draft, images = [], layout, day }) => {
    const settings = loadSettings(settingsRoot);
    if (!isConfigured(settings)) return null; // 没配好：不调用、不记账

    const b = settings.businesses[DAILY_SUMMARY];
    const started = Date.now();
    const base = {
      business: DAILY_SUMMARY,
      model: b.model,
      draftKept: draft.trim().length > 0,
    };
    let promptTokens = 0;
    let completionTokens = 0;

    try {
      const prompt = renderPrompt(layout === 'note-review' ? loadNoteReviewPrompt() : loadPrompt(root).text, draft, images)
        .split('{{day}}').join(day || '没有选');
      let content = '';
      if (settings.gateway.provider === 'mock') {
        content = layout === 'note-review' ? mockMinutes(draft) : mockAnswer(draft);
      } else {
        const r = await chatComplete({
          gateway: settings.gateway,
          model: b.model,
          prompt,
          temperature: b.temperature,
          // 推理型模型会从同一预算扣推理 token。便签纪要要留出完整 JSON 的输出空间。
          maxTokens: layout === 'note-review' ? Math.max(3000, b.maxTokens) : b.maxTokens,
          timeoutMs: b.timeoutMs,
          fetchImpl,
          deepSeekJson: layout === 'note-review' && /^deepseek-(flash|v4-pro)$/i.test(b.model),
        });
        content = r.content;
        promptTokens = r.promptTokens;
        completionTokens = r.completionTokens;
      }

      const parsed = parseCard(content, images);
      if (!parsed) throw new Error('总结内容解析不出结构');

      await appendModelCall(root, {
        ...base,
        ts: now().toISOString(),
        durationMs: Date.now() - started,
        promptTokens,
        completionTokens,
        ok: true,
      });
      return { summary: parsed.overview, carry: carryFromStructure(parsed), structure: parsed };
    } catch (e) {
      await appendModelCall(root, {
        ...base,
        ts: now().toISOString(),
        durationMs: Date.now() - started,
        promptTokens,
        completionTokens,
        ok: false,
        reason: sanitizeReason(e, settings.gateway.apiKey) || '调用失败',
      });
      return null;
    }
  };

  return { isConfigured: configured, summarize };
}
