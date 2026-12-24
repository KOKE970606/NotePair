import { defaultRoot, loadConfig } from './config.ts';
import { subscriptionAccess } from './codex-vision.ts';
import { chatComplete, type FetchLike } from './gateway.ts';
import { appendModelCall } from './ledger.ts';
import { languageRule, type ReviewLanguage } from './review-language.ts';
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
export type Summarizer = (input: { draft: string; date: string; images?: CardImage[]; language?: ReviewLanguage; journal?: boolean }) => Promise<Summary | null>;

/** 结构版：只收 JSON 对象；相纸一律用程序从库里读到的。 */
export function parseCard(text: string, images: CardImage[] = [], language: ReviewLanguage = 'zh-CN'): CardStructure | null {
  let t = String(text ?? '').trim();
  if (!t) return null;
  t = t.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return normalizeStructure(JSON.parse(t.slice(start, end + 1)), images, language);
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
export function mockMinutes(draft: string, language: ReviewLanguage = 'zh-CN'): string {
  const paras = draft.split(/\r?\n\s*\r?\n|\r?\n/).map((p) => p.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const kindOf = (s: string) => /明天|继续|还没|下一步|待续/.test(s) ? 'todo'
    : /决定|结论|定下/.test(s) ? 'decision' : /别忘|记住|记得/.test(s) ? 'memo' : /已经|做完|完成|已找到/.test(s) ? 'done' : 'fact';
  const topics = paras.slice(0, 6).map((p, i) => {
    const parts = p.split(/(?<=[。！？!?；;])/).map((x) => x.replace(/[。！？!?；;]$/, '').trim()).filter(Boolean);
    const steps = parts.flatMap((x) => x.split(/[，,]/)).map((x) => x.trim()).filter((x) => /^(先|再|然后|接着|最后)/.test(x));
    return {
      title: (parts[0] ?? '').replace(/^(今天|明天)/, '').slice(0, 6) || (language === 'en' ? `Section ${i + 1}` : `第 ${i + 1} 段`),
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
type Completion = { business: string; prompt: string; mock: () => string; maxTokens?: number };
export type Completer = (input: Completion) => Promise<string | null>;
type ParsedCompletion<T> = Completion & {
  system?: () => string;
  finish: (content: string) => T;
  /** 上游报错可能回显私人材料，指定后只记这句。 */
  failureReason?: string;
};

export type ModelRuntime = {
  /** 不给编号就是每日整理。 */
  isConfigured(callId?: string): boolean;
  summarize: Summarizer;
  complete: Completer;
  completeParsed<T>(input: ParsedCompletion<T>): Promise<T | null>;
};

export function createModelRuntime(opts: {
  root?: string;
  settingsRoot?: string;
  fetchImpl?: FetchLike;
  now?: () => Date;
} = {}): ModelRuntime {
  const root = opts.root ?? loadConfig().paths.root ?? defaultRoot();
  const settingsRoot = opts.settingsRoot ?? root;
  const fetchImpl = opts.fetchImpl ?? (fetch as FetchLike);
  const now = opts.now ?? (() => new Date());

  function configured(callId: string = DAILY_SUMMARY): boolean {
    return isConfigured(loadSettings(settingsRoot), callId);
  }

  /**
   * 看配好没有由调用方先做。这里统一：模拟档或调网关、计时、拿 token、记账。
   * 失败时密钥打码。draftKept 只在传入时写入账本（每日整理有，知识库没有）。
   */
  async function safeAppendModelCall(entry: Parameters<typeof appendModelCall>[1]): Promise<void> {
    try {
      await appendModelCall(root, entry);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code || (error as Error)?.name || 'error';
      console.error('模型调用账本写入失败', code);
    }
  }

  async function invoke<T>(input: Omit<ParsedCompletion<T>, 'maxTokens' | 'prompt'> & {
    settings: ReturnType<typeof loadSettings>;
    draftKept?: boolean;
    journal?: boolean;
    maxTokens: () => number;
    prompt: () => string;
  }): Promise<T | null> {
    const b = input.settings.businesses[input.business];
    const started = Date.now();
    const base = {
      business: input.business,
      model: b.model,
      ...(input.draftKept === undefined ? {} : { draftKept: input.draftKept }),
    };
    let promptTokens = 0;
    let completionTokens = 0;
    try {
      const prompt = input.prompt();
      let content = '';
      if (input.settings.gateway.provider === 'mock') content = input.mock();
      else {
        const r = await chatComplete({
          gateway: input.settings.gateway,
          model: b.model,
          prompt,
          system: b.prompt || input.system?.(),
          temperature: b.temperature,
          maxTokens: input.maxTokens(),
          timeoutMs: b.timeoutMs,
          fetchImpl: input.journal ? (url, init) => fetchImpl(url, { ...init, redirect: 'error' }) : fetchImpl,
          deepSeekJson: /^deepseek-(flash|v4-pro)$/i.test(b.model),
        });
        content = r.content;
        promptTokens = r.promptTokens;
        completionTokens = r.completionTokens;
      }
      const value = input.finish(content);
      await safeAppendModelCall({
        ...base,
        ts: now().toISOString(),
        durationMs: Date.now() - started,
        promptTokens,
        completionTokens,
        ok: true,
      });
      return value;
    } catch (e) {
      await safeAppendModelCall({
        ...base,
        ts: now().toISOString(),
        durationMs: Date.now() - started,
        promptTokens,
        completionTokens,
        ok: false,
        reason: input.failureReason || sanitizeReason(e, input.settings.gateway.apiKey) || '调用失败',
      });
      return null;
    }
  }

  const summarize: Summarizer = async ({ draft, images = [], language = 'zh-CN', journal }) => {
    const settings = loadSettings(settingsRoot);
    if (!isConfigured(settings)) return null; // 没配好：不调用、不记账
    // 对话贴也会进日历整理，后来换成其他网关时不能把这一页转给新服务商。
    if (journal && settings.gateway.provider !== 'mock' && subscriptionAccess(settings) !== 'ready') return null;
    const b = settings.businesses[DAILY_SUMMARY];
    return invoke({
      settings,
      business: DAILY_SUMMARY,
      journal,
      draftKept: draft.trim().length > 0,
      // 推理型模型会从同一预算扣推理 token。便签纪要要留出完整 JSON 的输出空间。
      maxTokens: () => Math.max(3000, b.maxTokens),
      prompt: () => languageRule(language, 'daily') + renderPrompt(loadNoteReviewPrompt(), draft, images),
      mock: () => mockMinutes(draft, language),
      finish: (content) => {
        const parsed = parseCard(content, images, language);
        if (!parsed) throw new Error('总结内容解析不出结构');
        return { summary: parsed.overview, carry: carryFromStructure(parsed), structure: parsed };
      },
    });
  };

  async function completeParsed<T>(input: ParsedCompletion<T>): Promise<T | null> {
    const { business, prompt, maxTokens } = input;
    const settings = loadSettings(settingsRoot);
    if (!isConfigured(settings, business)) return null;
    const b = settings.businesses[business];
    return invoke({
      settings,
      ...input,
      maxTokens: () => Math.max(2000, Math.min(b.maxTokens, maxTokens ?? b.maxTokens)),
      prompt: () => prompt,
    });
  }

  const complete: Completer = (input) => completeParsed({ ...input, finish: (content) => content });
  return { isConfigured: configured, summarize, complete, completeParsed };
}
