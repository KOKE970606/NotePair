import { defaultRoot, loadConfig } from './config.ts';
import { planRoom, subscriptionAccess } from './codex-vision.ts';
import { ChatRequestError, chatComplete, type FetchLike } from './gateway.ts';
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

const reviewFailures = {
  quota: '未能确认订阅用量', limited: '订阅用量已到整理上限', unavailable: '每日整理订阅设置已变更',
  timeout: '每日整理请求超时', request: '每日整理请求未成功',
  format: '总结内容解析不出结构', length: '每日整理达到长度限制',
};
export type ReviewFailure = keyof typeof reviewFailures;

/** 模型薄壳：调用方只认「有没有整理出来」，不认厂商。 */
export type Summarizer = (input: {
  draft: string; date: string; images?: CardImage[]; language?: ReviewLanguage; journal?: boolean;
  onFailure?: (reason: ReviewFailure) => void;
}) => Promise<Summary | null>;

// 订阅回复可能把推理和正文放在一起。只能跳过开头完整的推理段，不能从推理中捞出示例 JSON。
function subscriptionCardText(content: string): string {
  let body = content.trim();
  while (/^<think\b/i.test(body)) {
    const block = /^<think\s*>([\s\S]*?)<\/think\s*>\s*/i.exec(body);
    if (!block || /<think\b/i.test(block[1])) return '';
    body = body.slice(block[0].length);
  }
  if (/<\/?think\b/i.test(body)) return '';
  if (body.startsWith('```') && body.endsWith('```')) body = body.slice(3, -3).replace(/^json\b/i, '').trim();
  return body.startsWith('{') && body.endsWith('}') ? body : '';
}

// 上游报文可能含手账原文，只将明确的错误映射成固定原因。短期限流不代表套餐用尽。
function requestFailure(error: unknown): ReviewFailure {
  if (error instanceof ChatRequestError) {
    if (error.status === 429) return 'request';
    if (error.status === 408 || error.code === 1001) return 'timeout';
    if (error.status === 413 || error.code === 1039) return 'length';
    if (['接口返回的不是 JSON', '接口没有返回 content'].includes(error.message)) return 'format';
  }
  if (error instanceof Error && (error.name === 'TimeoutError' || /^请求超时（\d+ ms）$/.test(error.message))) return 'timeout';
  return 'request';
}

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
type Completion = { business: string; prompt: string; mock: () => string; maxTokens?: number; journal?: boolean };
export type Completer = (input: Completion) => Promise<string | null>;
type ParsedCompletion<T> = Completion & {
  system?: () => string;
  finish: (content: string) => T;
  /** 上游报错可能回显私人材料，指定后只记这句。 */
  failureReason?: string;
};

export type ModelRuntime = {
  /** 不给编号就是每日整理。 */
  isConfigured(callId?: string, journal?: boolean): boolean;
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

  // 星标入库、标签汇总可以单独选模型。含对话来源时还要确认这次确实用同一个订阅模型。
  function allowsJournal(settings: ReturnType<typeof loadSettings>, callId: string) {
    return settings.gateway.provider === 'mock' || (subscriptionAccess(settings) === 'ready' &&
      settings.businesses[callId].model.toLowerCase() === settings.businesses[DAILY_SUMMARY].model.toLowerCase());
  }

  function configured(callId: string = DAILY_SUMMARY, journal = false): boolean {
    const settings = loadSettings(settingsRoot);
    return isConfigured(settings, callId) && (!journal || allowsJournal(settings, callId));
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
    onFailure?: (reason: ReviewFailure) => void;
    maxTokens: () => number;
    prompt: () => string;
  }): Promise<T | null> {
    const { settings } = input;
    // 排队期间可能换网关。按这次请求实际使用的设置再核对一次，不能转给新服务商。
    if (input.journal && !allowsJournal(settings, input.business)) {
      input.onFailure?.('unavailable');
      return null;
    }
    const b = settings.businesses[input.business];
    const subscribed = input.business === DAILY_SUMMARY && subscriptionAccess(settings) === 'ready';
    const started = Date.now();
    const base = {
      business: input.business,
      model: b.model,
      ...(input.draftKept === undefined ? {} : { draftKept: input.draftKept }),
    };
    let promptTokens = 0;
    let completionTokens = 0;
    const record = (reason?: string) => safeAppendModelCall({
      ...base,
      ts: now().toISOString(),
      durationMs: Date.now() - started,
      promptTokens,
      completionTokens,
      ok: reason === undefined,
      ...(reason && { reason }),
    });
    async function failReview(code: ReviewFailure) {
      await record(reviewFailures[code]);
      input.onFailure?.(code);
      return null;
    }
    let parsing = false;
    try {
      // 开启对话记手账后，自动、手动整理都与补历史共用订阅额度。查余量期间可能切换设置。
      if (subscribed && settings.workJournal) {
        const room = await planRoom(settings, fetchImpl, 'daily');
        if (room !== 'ready') return failReview(room === 'retry' ? 'quota' : room);
        const current = loadSettings(settingsRoot);
        if (!current.workJournal || subscriptionAccess(current) !== 'ready' ||
            current.gateway.apiKey !== settings.gateway.apiKey || current.gateway.baseUrl !== settings.gateway.baseUrl) {
          return failReview('unavailable');
        }
      }
      const prompt = input.prompt();
      let content = '';
      if (settings.gateway.provider === 'mock') content = input.mock();
      else {
        const maxTokens = subscribed ? Math.min(16_384, b.maxTokens) : input.maxTokens();
        const r = await chatComplete({
          gateway: settings.gateway,
          model: b.model,
          prompt,
          system: b.prompt || input.system?.(),
          temperature: b.temperature,
          maxTokens,
          timeoutMs: subscribed ? Math.max(180_000, b.timeoutMs) : b.timeoutMs,
          reasoningEffort: subscribed ? 'low' : undefined,
          fetchImpl: subscribed || input.journal ? (url, init) => fetchImpl(url, { ...init, redirect: 'error' }) : fetchImpl,
          deepSeekJson: /^deepseek-(flash|v4-pro)$/i.test(b.model),
        });
        promptTokens = r.promptTokens;
        completionTokens = r.completionTokens;
        content = subscribed ? subscriptionCardText(r.content) : r.content;
        if (subscribed && (r.truncated || (!content && completionTokens >= maxTokens))) return failReview('length');
      }
      parsing = true;
      const value = input.finish(content);
      await record();
      return value;
    } catch (e) {
      if (subscribed) return failReview(parsing ? 'format' : requestFailure(e));
      await record(input.failureReason || sanitizeReason(e, settings.gateway.apiKey) || '调用失败');
      return null;
    }
  }

  const summarize: Summarizer = async ({ draft, images = [], language = 'zh-CN', journal, onFailure }) => {
    const settings = loadSettings(settingsRoot);
    if (!isConfigured(settings)) return null; // 没配好：不调用、不记账
    const b = settings.businesses[DAILY_SUMMARY];
    return invoke({
      settings,
      business: DAILY_SUMMARY,
      journal,
      onFailure,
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
