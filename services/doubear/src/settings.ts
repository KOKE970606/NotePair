import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeTextAtomic } from './atomic-file.ts';

export type Provider = '' | 'compatible' | 'mock';

export type Gateway = {
  provider: Provider;
  baseUrl: string;
  apiKey: string;
};

/** 一个 AI 调用的模型设置：每个调用各配各的（价钱不同，可能会换）。 */
export type CallModel = {
  model: string;
  temperature: number;
  maxTokens: number;
  timeoutMs: number;
};

export type Settings = {
  v: 1;
  gateway: Gateway;
  /** 按调用编号存；编号见 MODULES。 */
  businesses: Record<string, CallModel>;
};

export const DAILY_SUMMARY = 'daily-summary' as const;

/**
 * 业务模块 → 它下面的 AI 调用。管理页按这张清单画；以后加一个调用，只在这里加一行。
 * prompt 是 prompts/ 下的文件名：提示词随主机版本发布，管理页只看不改，要改就改代码、过测试和检核。
 */
export const MODULES: ReadonlyArray<{
  id: string;
  name: string;
  hint: string;
  calls: ReadonlyArray<{ id: string; name: string; hint: string; prompt: string }>;
}> = [
  {
    id: 'daily',
    name: '每日整理',
    hint: '跨日后把前一天的便利贴理成整理卡。',
    calls: [{ id: DAILY_SUMMARY, name: '纪要', hint: '把一天的便利贴理成纪要。', prompt: 'note-review.md' }],
  },
  {
    id: 'stars',
    name: '星标整理',
    hint: '打了星的攒进知识库：和每日整理一起在跨日后自动跑，也能在知识库窗口里「现在就理」。',
    calls: [
      { id: 'kb-ingest', name: '入库', hint: '打了星的一行一行归到标签下，清理成条目。', prompt: 'kb-ingest.md' },
      { id: 'kb-summary', name: '汇总', hint: '一个标签下两条起，总结、简化、梳理成主次两层。', prompt: 'kb-summary.md' },
    ],
  },
];

export const CALL_IDS: readonly string[] = MODULES.flatMap((m) => m.calls.map((c) => c.id));

function defaultCall(): CallModel {
  return { model: '', temperature: 0.3, maxTokens: 100_000, timeoutMs: 60_000 };
}

export function defaultSettings(): Settings {
  return {
    v: 1,
    gateway: { provider: '', baseUrl: '', apiKey: '' },
    businesses: Object.fromEntries(CALL_IDS.map((id) => [id, defaultCall()])),
  };
}

/** 模型配置只落在数据根，不进仓库。 */
export function settingsPath(root: string): string {
  return join(root, 'config', 'models.json');
}

function clamp(n: number, min: number, max: number, fallback: number): number {
  const v = Number(n);
  if (!Number.isFinite(v)) return fallback;
  return Math.min(max, Math.max(min, v));
}

function mergeCall(m: any, base: CallModel): CallModel {
  return {
    model: typeof m?.model === 'string' ? m.model.trim() : base.model,
    temperature: clamp(m?.temperature, 0, 2, base.temperature),
    maxTokens: Math.round(clamp(m?.maxTokens, 1, 393_216, base.maxTokens)),
    timeoutMs: Math.round(clamp(m?.timeoutMs, 1000, 600_000, base.timeoutMs)),
  };
}

function mergeSettings(raw: any): Settings {
  const base = defaultSettings();
  if (!raw || typeof raw !== 'object') return base;
  const g = raw.gateway ?? {};
  const provider: Provider = g.provider === 'compatible' || g.provider === 'mock' ? g.provider : '';
  base.gateway = {
    provider,
    baseUrl: typeof g.baseUrl === 'string' ? g.baseUrl.trim() : '',
    apiKey: typeof g.apiKey === 'string' ? g.apiKey : '',
  };
  const daily = mergeCall(raw.businesses?.[DAILY_SUMMARY], defaultCall());
  for (const id of CALL_IDS) {
    // 新加的调用第一次出现：先照抄每日整理当时的设置，一开始就能用；以后各管各的。
    const saved = raw.businesses?.[id];
    base.businesses[id] = id === DAILY_SUMMARY ? daily : saved ? mergeCall(saved, defaultCall()) : { ...daily };
  }
  return base;
}

export function loadSettings(root: string): Settings {
  const file = settingsPath(root);
  if (!existsSync(file)) return defaultSettings();
  try {
    return mergeSettings(JSON.parse(readFileSync(file, 'utf8')));
  } catch {
    return defaultSettings();
  }
}

async function writeSettings(root: string, s: Settings): Promise<void> {
  await writeTextAtomic(settingsPath(root), `${JSON.stringify(s, null, 2)}\n`);
}

/** 单机版一个表单管三处整理，整份验证通过后只写一次。 */
export async function savePersonalModel(root: string, input: Record<string, unknown>) {
  const s = loadSettings(root);
  const baseUrl = String(input.baseUrl ?? '').trim().replace(/\/+$/, '');
  const provider = input.provider;
  let model = String(input.model ?? '').trim();
  if (provider === 'compatible') {
    let url: URL;
    try { url = new URL(baseUrl); } catch { throw new Error('填入模型接口的完整地址'); }
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw new Error('接口地址只填网址，密钥单独填在下面');
    }
    const apiKey = String(input.apiKey ?? '').trim() || (baseUrl === s.gateway.baseUrl ? s.gateway.apiKey : '');
    if (!apiKey) throw new Error('为这个接口填入密钥');
    if (!model) throw new Error('再填一下模型名称');
    s.gateway = { provider, baseUrl, apiKey };
  } else if (provider === 'mock' || provider === '') {
    s.gateway = { provider, baseUrl: '', apiKey: '' };
    model = provider ? 'mock' : '';
  } else throw new Error('选一下整理方式');
  for (const id of CALL_IDS) s.businesses[id].model = model;
  await writeSettings(root, s);
}

export async function saveGateway(
  root: string,
  patch: { provider?: Provider; baseUrl?: string; apiKey?: string },
): Promise<Settings> {
  const s = loadSettings(root);
  if (patch.provider !== undefined) {
    if (!['', 'compatible', 'mock'].includes(patch.provider)) throw new Error('接口类型不对');
    s.gateway.provider = patch.provider;
  }
  if (patch.baseUrl !== undefined) s.gateway.baseUrl = String(patch.baseUrl).trim();
  // 留空表示不改：管理页不会拿到已存的密钥
  if (patch.apiKey !== undefined && String(patch.apiKey) !== '') s.gateway.apiKey = String(patch.apiKey);
  await writeSettings(root, s);
  return s;
}

/** 存一个调用的模型设置。 */
export async function saveCallModel(root: string, callId: string, patch: Partial<CallModel>): Promise<Settings> {
  if (!CALL_IDS.includes(callId)) throw new Error('没有这个调用');
  const s = loadSettings(root);
  const cur = s.businesses[callId];
  if (patch.model !== undefined) cur.model = String(patch.model).trim();
  if (patch.temperature !== undefined) cur.temperature = clamp(patch.temperature, 0, 2, cur.temperature);
  if (patch.maxTokens !== undefined) cur.maxTokens = Math.round(clamp(patch.maxTokens, 1, 393_216, cur.maxTokens));
  if (patch.timeoutMs !== undefined) cur.timeoutMs = Math.round(clamp(patch.timeoutMs, 1000, 600_000, cur.timeoutMs));
  await writeSettings(root, s);
  return s;
}

export function saveDailySummary(root: string, patch: Partial<CallModel>): Promise<Settings> {
  return saveCallModel(root, DAILY_SUMMARY, patch);
}

/** 「配好」：这个调用的模型名非空；兼容接口还要地址和密钥；模拟必须显式选中。 */
export function isConfigured(s: Settings, callId: string = DAILY_SUMMARY): boolean {
  const m = s.businesses[callId];
  if (!m?.model || !m.model.trim()) return false;
  if (s.gateway.provider === 'mock') return true;
  if (s.gateway.provider === 'compatible') {
    return Boolean(s.gateway.baseUrl.trim() && s.gateway.apiKey.trim());
  }
  return false;
}

/** 页面上只给打码后的样子；永远不返回明文。 */
export function maskKey(apiKey: string): string {
  if (!apiKey) return '';
  const tail = apiKey.slice(-4);
  return `••••${tail}`;
}
