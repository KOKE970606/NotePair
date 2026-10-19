import { defaultRoot, loadConfig } from './config.ts';
import type { Summarizer, Summary } from './clockout.ts';
import { chatComplete, type FetchLike } from './gateway.ts';
import { appendModelCall } from './ledger.ts';
import { loadPrompt, renderPrompt } from './prompt.ts';
import { DAILY_SUMMARY, isConfigured, loadSettings } from './settings.ts';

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

/** 模拟档：只从原稿里摘，不编原稿没有的事。 */
export function mockAnswer(draft: string): string {
  const flat = draft.replace(/\s+/g, ' ').trim();
  const summary = flat.slice(0, 80);
  const carry = draft
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /待续|明天|未完成|还没|TODO/.test(l))
    .join('；')
    .slice(0, 120);
  return JSON.stringify({ summary, carry });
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
  fetchImpl?: FetchLike;
  now?: () => Date;
} = {}): ModelRuntime {
  const cfg = loadConfig();
  const root = opts.root ?? cfg.paths.root ?? defaultRoot();
  const fetchImpl = opts.fetchImpl ?? (fetch as FetchLike);
  const now = opts.now ?? (() => new Date());

  function configured(): boolean {
    return isConfigured(loadSettings(root));
  }

  const summarize: Summarizer = async ({ draft }) => {
    const settings = loadSettings(root);
    if (!isConfigured(settings)) return null; // 没配好：不调用、不记账

    const b = settings.businesses[DAILY_SUMMARY];
    const started = Date.now();
    const base = {
      business: DAILY_SUMMARY,
      model: b.model,
      draftKept: draft.trim().length > 0,
    };

    try {
      const prompt = renderPrompt(loadPrompt(root).text, draft);
      let content = '';
      let promptTokens = 0;
      let completionTokens = 0;
      if (settings.gateway.provider === 'mock') {
        content = mockAnswer(draft);
      } else {
        const r = await chatComplete({
          gateway: settings.gateway,
          model: b.model,
          prompt,
          temperature: b.temperature,
          maxTokens: b.maxTokens,
          timeoutMs: b.timeoutMs,
          fetchImpl,
        });
        content = r.content;
        promptTokens = r.promptTokens;
        completionTokens = r.completionTokens;
      }

      const parsed = parseSummary(content);
      if (!parsed) throw new Error('总结内容解析不出两段');

      await appendModelCall(root, {
        ...base,
        ts: now().toISOString(),
        durationMs: Date.now() - started,
        promptTokens,
        completionTokens,
        ok: true,
      });
      return parsed;
    } catch (e) {
      await appendModelCall(root, {
        ...base,
        ts: now().toISOString(),
        durationMs: Date.now() - started,
        promptTokens: 0,
        completionTokens: 0,
        ok: false,
        reason: sanitizeReason(e, settings.gateway.apiKey) || '调用失败',
      });
      return null;
    }
  };

  return { isConfigured: configured, summarize };
}
