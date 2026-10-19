import { existsSync, readFileSync } from 'node:fs';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export type Provider = '' | 'compatible' | 'mock';

export type Gateway = {
  provider: Provider;
  baseUrl: string;
  apiKey: string;
};

export type DailySummaryModel = {
  model: string;
  temperature: number;
  maxTokens: number;
  timeoutMs: number;
};

export type Settings = {
  v: 1;
  gateway: Gateway;
  businesses: {
    'daily-summary': DailySummaryModel;
  };
};

export const DAILY_SUMMARY = 'daily-summary' as const;

export function defaultSettings(): Settings {
  return {
    v: 1,
    gateway: { provider: '', baseUrl: '', apiKey: '' },
    businesses: {
      'daily-summary': { model: '', temperature: 0.3, maxTokens: 100_000, timeoutMs: 60_000 },
    },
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
  const m = raw.businesses?.[DAILY_SUMMARY] ?? {};
  base.businesses[DAILY_SUMMARY] = {
    model: typeof m.model === 'string' ? m.model.trim() : '',
    temperature: clamp(m.temperature, 0, 2, 0.3),
    maxTokens: Math.round(clamp(m.maxTokens, 1, 393_216, 100_000)),
    timeoutMs: Math.round(clamp(m.timeoutMs, 1000, 600_000, 60_000)),
  };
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
  const file = settingsPath(root);
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(tmp, `${JSON.stringify(s, null, 2)}\n`, 'utf8');
  await rename(tmp, file);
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

export async function saveDailySummary(
  root: string,
  patch: Partial<DailySummaryModel>,
): Promise<Settings> {
  const s = loadSettings(root);
  const cur = s.businesses[DAILY_SUMMARY];
  if (patch.model !== undefined) cur.model = String(patch.model).trim();
  if (patch.temperature !== undefined) cur.temperature = clamp(patch.temperature, 0, 2, cur.temperature);
  if (patch.maxTokens !== undefined) cur.maxTokens = Math.round(clamp(patch.maxTokens, 1, 393_216, cur.maxTokens));
  if (patch.timeoutMs !== undefined) cur.timeoutMs = Math.round(clamp(patch.timeoutMs, 1000, 600_000, cur.timeoutMs));
  await writeSettings(root, s);
  return s;
}

/** 「配好」：模型名非空；兼容接口还要地址和密钥；模拟必须显式选中。 */
export function isConfigured(s: Settings): boolean {
  const m = s.businesses[DAILY_SUMMARY];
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
