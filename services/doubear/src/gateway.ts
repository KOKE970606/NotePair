import type { Gateway } from './settings.ts';

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

function endpoint(baseUrl: string, path: string): string {
  return `${baseUrl.trim().replace(/\/+$/, '')}${path}`;
}

async function request(
  fetchImpl: FetchLike,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<{ res: Response; text: string }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { ...init, signal: ctrl.signal });
    // 读完正文才算结束，避免只拿到响应头就一直占着预览名额。
    return { res, text: await res.text() };
  } catch (e) {
    if ((e as { name?: string })?.name === 'AbortError') throw new Error(`请求超时（${timeoutMs} ms）`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

function snippet(text: string, max = 160): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, max);
}

/** 测试连接 / 取模型列表。模拟档不联网。 */
export async function listModels(g: Gateway, fetchImpl: FetchLike, timeoutMs = 10_000): Promise<string[]> {
  if (g.provider === 'mock') return ['mock'];
  if (g.provider !== 'compatible') throw new Error('先选接口类型');
  if (!g.baseUrl.trim()) throw new Error('地址还没填');
  const { res, text } = await request(
    fetchImpl,
    endpoint(g.baseUrl, '/models'),
    { method: 'GET', headers: { Authorization: `Bearer ${g.apiKey}` } },
    timeoutMs,
  );
  if (!res.ok) throw new Error(`获取模型列表失败：HTTP ${res.status}${text ? ` ${snippet(text)}` : ''}`);
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error('模型列表不是 JSON');
  }
  const arr = Array.isArray(json?.data) ? json.data : Array.isArray(json?.models) ? json.models : [];
  return arr
    .map((x: any) => (typeof x === 'string' ? x : x?.id))
    .filter((x: any) => typeof x === 'string' && x.length > 0);
}

export type ChatResult = { content: string; promptTokens: number; completionTokens: number; truncated?: boolean };

/** 只给业务层做错误分类。模型返回的文字可能含原文，不要当成诊断信息转发。 */
export class ChatRequestError extends Error {
  readonly status: number;
  readonly code?: number;
  readonly filtered: boolean;
  constructor(status: number, payload: any, message: string) {
    super(message);
    this.status = status;
    this.filtered = payload?.choices?.[0]?.finish_reason === 'content_filter';
    const code = payload?.base_resp?.status_code ?? payload?.error?.code;
    // 兼容接口的部分响应只在错误末尾附数字编号，不保留任意厂商字段。
    const value = (typeof code === 'number' || typeof code === 'string') && /^\d{4}$/.test(String(code)) ? code :
      typeof payload?.error?.message === 'string' ? payload.error.message.match(/\((\d{4})\)\s*$/)?.[1] : null;
    if (value) this.code = Number(value);
  }
}

/** 兼容 chat-completions 的接口。厂商名不进代码。 */
export async function chatComplete(args: {
  gateway: Gateway;
  model: string;
  prompt: string;
  /** 仅供单机版照片墙发送重新编码后的缩略图。 */
  thumbnails?: readonly Buffer[];
  system?: string;
  temperature: number;
  maxTokens: number;
  timeoutMs: number;
  fetchImpl: FetchLike;
  deepSeekJson?: boolean;
  /** 仅在调用方明确支持时调低推理深度，其余业务保持原请求。 */
  reasoningEffort?: 'low';
}): Promise<ChatResult> {
  const g = args.gateway;
  if (g.provider === 'mock') throw new Error('模拟接口不走网络');
  if (g.provider !== 'compatible') throw new Error('还没选接口类型');
  if (!g.baseUrl.trim()) throw new Error('地址还没填');
  const { res, text } = await request(
    args.fetchImpl,
    endpoint(g.baseUrl, '/chat/completions'),
    {
      method: 'POST',
      ...(args.thumbnails && { redirect: 'error' as const }),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${g.apiKey}` },
      body: JSON.stringify({
        model: args.model,
        messages: [
          ...(args.system ? [{ role: 'system', content: args.system }] : []),
          { role: 'user', content: args.thumbnails ? [
            { type: 'text', text: args.prompt },
            ...args.thumbnails.map(image => ({
              type: 'image_url', image_url: { url: 'data:image/jpeg;base64,' + image.toString('base64'), detail: 'low' },
            })),
          ] : args.prompt },
        ],
        temperature: args.temperature,
        max_tokens: args.maxTokens,
        stream: false,
        ...(args.reasoningEffort && { reasoning_effort: args.reasoningEffort }),
        ...(args.deepSeekJson ? { response_format: { type: 'json_object' }, thinking: { type: 'disabled' } } : {}),
      }),
    },
    args.timeoutMs,
  );
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    if (res.ok) throw new ChatRequestError(res.status, null, '接口返回的不是 JSON');
  }
  if (!res.ok) throw new ChatRequestError(res.status, json, `接口返回 HTTP ${res.status}${args.reasoningEffort || !text ? '' : `：${snippet(text)}`}`);
  if (json?.error || Number(json?.base_resp?.status_code) > 0)
    throw new ChatRequestError(res.status, json, '接口拒绝了本次请求');
  const choice = json?.choices?.[0];
  if (choice?.finish_reason === 'content_filter') throw new ChatRequestError(res.status, json, '模型未返回可用的内容');
  // 推理可能用完整个输出预算，正文仍为空。保留截断标记与用量，不读取或返回推理内容。
  const truncated = choice?.finish_reason === 'length';
  const content = choice?.message?.content ?? (truncated && args.reasoningEffort ? '' : undefined);
  if (typeof content !== 'string') throw new ChatRequestError(res.status, json, '接口没有返回 content');
  const usage = json?.usage ?? {};
  return {
    content,
    ...(truncated && { truncated: true }),
    promptTokens: Number(usage.prompt_tokens ?? usage.input_tokens ?? 0) || 0,
    completionTokens: Number(usage.completion_tokens ?? usage.output_tokens ?? 0) || 0,
  };
}
