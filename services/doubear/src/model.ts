import { defaultRoot, loadConfig } from './config.ts';
import { chatComplete, type FetchLike } from './gateway.ts';
import { appendModelCall } from './ledger.ts';
import { loadNoteReviewPrompt, renderPrompt } from './prompt.ts';
import { DAILY_SUMMARY, isConfigured, loadSettings } from './settings.ts';
import {
  carryFromStructure,
  normalizeStructure,
  type CardImage,
  type CardStructure,
} from './card.ts';

/** 每日整理的结果：structure 是纪要（按主题分点），carry 是还要做的，summary 留空。 */
export type Summary = { summary: string; carry: string; structure?: CardStructure };

/** 模型薄壳：调用方只认「有没有整理出来」，不认厂商。 */
export type Summarizer = (input: { draft: string; date: string; images?: CardImage[] }) => Promise<Summary | null>;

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

function sanitizeReason(reason: unknown, apiKey: string): string {
  let s = String((reason as Error)?.message ?? reason ?? '').replace(/\s+/g, ' ').trim();
  if (apiKey) s = s.split(apiKey).join('••••');
  return s.slice(0, 300);
}

/**
 * 通用的一次模型调用：给提示词，拿回原样的文字；没配好、失败都返回 null。
 * business 是调用编号（见 settings.ts 的 MODULES）：用这个调用自己配的模型，账本里也按它记。
 * 模拟档不走网络，用调用方给的 mock 算出结果。
 */
export type Completer = (input: { business: string; prompt: string; mock: () => string; maxTokens?: number }) => Promise<string | null>;

export type ModelRuntime = {
  /** 不给编号就是每日整理。 */
  isConfigured(callId?: string): boolean;
  summarize: Summarizer;
  complete: Completer;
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

  function configured(callId: string = DAILY_SUMMARY): boolean {
    return isConfigured(loadSettings(settingsRoot), callId);
  }

  const summarize: Summarizer = async ({ draft, images = [] }) => {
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
      const prompt = renderPrompt(loadNoteReviewPrompt(), draft, images);
      let content = '';
      if (settings.gateway.provider === 'mock') {
        content = mockMinutes(draft);
      } else {
        const r = await chatComplete({
          gateway: settings.gateway,
          model: b.model,
          prompt,
          temperature: b.temperature,
          // 推理型模型会从同一预算扣推理 token。便签纪要要留出完整 JSON 的输出空间。
          maxTokens: Math.max(3000, b.maxTokens),
          timeoutMs: b.timeoutMs,
          fetchImpl,
          deepSeekJson: /^deepseek-(flash|v4-pro)$/i.test(b.model),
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

  const complete: Completer = async ({ business, prompt, mock, maxTokens }) => {
    const settings = loadSettings(settingsRoot);
    if (!isConfigured(settings, business)) return null;
    const b = settings.businesses[business];
    const started = Date.now();
    let promptTokens = 0;
    let completionTokens = 0;
    try {
      let content = '';
      if (settings.gateway.provider === 'mock') content = mock();
      else {
        const r = await chatComplete({
          gateway: settings.gateway, model: b.model, prompt, temperature: b.temperature,
          maxTokens: Math.max(2000, Math.min(b.maxTokens, maxTokens ?? b.maxTokens)), timeoutMs: b.timeoutMs, fetchImpl,
          deepSeekJson: /^deepseek-(flash|v4-pro)$/i.test(b.model),
        });
        content = r.content;
        promptTokens = r.promptTokens;
        completionTokens = r.completionTokens;
      }
      await appendModelCall(root, { business, model: b.model, ts: now().toISOString(), durationMs: Date.now() - started, promptTokens, completionTokens, ok: true });
      return content;
    } catch (e) {
      await appendModelCall(root, {
        business, model: b.model, ts: now().toISOString(), durationMs: Date.now() - started, promptTokens, completionTokens,
        ok: false, reason: sanitizeReason(e, settings.gateway.apiKey) || '调用失败',
      });
      return null;
    }
  };

  return { isConfigured: configured, summarize, complete };
}
