import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { writeTextAtomic } from './atomic-file.ts';
import { loadSketchAssistPrompt, SKETCH_ASSIST_FILE } from './prompt.ts';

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
  /** 仅小熊接笔可覆盖系统提示词。未覆盖时随版本使用默认稿。 */
  prompt?: string;
  /** 单机版明确指定独立模型时记为 false，即使当下与共用模型同名。 */
  followsPersonal?: boolean;
};

export type Settings = {
  v: 1;
  gateway: Gateway;
  /** 单机版各来源分别授权，不沿用另一来源的许可。 */
  codexPhotos?: boolean;
  antigravityPhotos?: boolean;
  /** 工作对话片段的发送许可独立于照片归档。 */
  workJournal?: boolean;
  workLark?: boolean;
  /** 按调用编号存；编号见 MODULES。 */
  businesses: Record<string, CallModel>;
};

export const DAILY_SUMMARY = 'daily-summary' as const;
export const SKETCH_ASSIST = 'sketch-assist' as const;
export const SKETCH_MAX_TOKENS = 3000;
const SKETCH_PROMPT_LIMIT = 12_000;

/**
 * 业务模块 → 它下面的 AI 调用。管理页按这张清单画；以后加一个调用，只在这里加一行。
 * prompt 是 prompts/ 下的默认稿文件名。除小熊接笔之外，管理页只读。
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
  {
    id: 'sketch',
    name: '小熊接笔',
    hint: '从草图纸上手动发起。只发送这张纸的标题、框中文字、连线和这次的说明。',
    calls: [{ id: SKETCH_ASSIST, name: '草图框架', hint: '先预览，确认后才放到画板上。', prompt: SKETCH_ASSIST_FILE }],
  },
];

export const CALL_IDS: readonly string[] = MODULES.flatMap((m) => m.calls.map((c) => c.id));

function defaultCall(id?: string): CallModel {
  return { model: '', temperature: 0.3, maxTokens: id === SKETCH_ASSIST ? SKETCH_MAX_TOKENS : 100_000, timeoutMs: 60_000 };
}

export function defaultSettings(): Settings {
  return {
    v: 1,
    gateway: { provider: '', baseUrl: '', apiKey: '' },
    businesses: Object.fromEntries(CALL_IDS.map((id) => [id, defaultCall(id)])),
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

// 接笔只生成短框架，配置页和实际请求遵守同样的输出范围。
function sketchTokens(value: number) {
  return clamp(value, 2000, SKETCH_MAX_TOKENS, SKETCH_MAX_TOKENS);
}

function mergeSettings(raw: any): Settings {
  const base = defaultSettings();
  if (!raw || typeof raw !== 'object') return base;
  if (raw.codexPhotos === true) base.codexPhotos = true;
  if (raw.antigravityPhotos === true) base.antigravityPhotos = true;
  // 日报的旧开关不授予写入手账或读取飞书的权限。
  if (raw.workJournal === true) {
    base.workJournal = true;
    if (raw.workLark === true) base.workLark = true;
  }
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
  const saved = raw.businesses?.[SKETCH_ASSIST];
  const sketch = base.businesses[SKETCH_ASSIST];
  sketch.maxTokens = sketchTokens(sketch.maxTokens);
  if (saved?.followsPersonal === false) sketch.followsPersonal = false;
  if (typeof saved?.prompt === 'string') {
    const prompt = saved.prompt.replace(/\r\n?/g, '\n').trim();
    if (prompt && prompt.length <= SKETCH_PROMPT_LIMIT) sketch.prompt = prompt;
  }
  return base;
}

function loadSettingsStrict(root: string): Settings {
  const file = settingsPath(root);
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return defaultSettings();
    throw new Error('模型配置文件无法读取，已保留原件，请检查权限或磁盘后重试');
  }
  try {
    return mergeSettings(JSON.parse(text));
  } catch {
    throw new Error('模型配置文件已损坏，已保留原件，请修复或移开后重试');
  }
}

export function loadSettings(root: string): Settings {
  try {
    return loadSettingsStrict(root);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code || (error as Error)?.name || 'error';
    console.error('模型配置读取异常，已保留原件', code);
    return defaultSettings();
  }
}

async function writeSettings(root: string, s: Settings): Promise<void> {
  await writeTextAtomic(settingsPath(root), `${JSON.stringify(s, null, 2)}\n`);
}

// 原子替换只能保证文件完整。同一主机的各入口还要等上次保存结束，再读最新授权并修改。
const saves = new Map<string, Promise<unknown>>();
function inOrder<Args extends unknown[], T>(save: (root: string, ...args: Args) => Promise<T>) {
  return async (root: string, ...args: Args) => {
    const file = resolve(settingsPath(root));
    const key = process.platform === 'win32' ? file.toLowerCase() : file;
    const run = () => save(root, ...args);
    const previous = saves.get(key);
    const task = previous ? previous.then(run, run) : run();
    saves.set(key, task);
    try { return await task; }
    finally { if (saves.get(key) === task) saves.delete(key); }
  };
}

function setSketchPrompt(sketch: CallModel, value: unknown) {
  if (value === undefined) return;
  if (typeof value !== 'string') throw new Error('小熊接笔的提示词需要是文字');
  const prompt = value.replace(/\r\n?/g, '\n').trim();
  if (prompt.length > SKETCH_PROMPT_LIMIT) throw new Error(`小熊接笔的提示词最多能写 ${SKETCH_PROMPT_LIMIT} 字`);
  if (!prompt || prompt === loadSketchAssistPrompt()) delete sketch.prompt;
  else sketch.prompt = prompt;
}

// 与 gateway.ts 拼接请求路径的规则一致。只忽略两端空白和末尾斜杠，路径和端口也参与比较。
export function gatewayCredentials(saved: Gateway, address: string, entered: unknown) {
  const clean = (value: string) => value.trim().replace(/\/+$/, '');
  const baseUrl = clean(address);
  const key = typeof entered === 'string' ? entered.trim() : '';
  const same = baseUrl !== '' && baseUrl === clean(saved.baseUrl);
  return { baseUrl, apiKey: key || (same ? saved.apiKey.trim() : '') };
}

function setPhotoSources(s: Settings, input: Record<string, unknown>) {
  // 旧设置页不带这个字段，保存模型时不应改变授权。
  for (const key of ['codexPhotos', 'antigravityPhotos'] as const) {
    if (input[key] === true) s[key] = true;
    else if (input[key] === false) delete s[key];
    else if (input[key] !== undefined) throw new Error('图片归档设置无效');
  }
}

/** 单机命令只准改这一个开关，不接收网关、模型或路径。 */
export const saveAntigravityPhotos = inOrder(async (root: string, enabled: boolean) => {
  const s = loadSettingsStrict(root);
  if (!!s.antigravityPhotos === enabled) return;
  setPhotoSources(s, { antigravityPhotos: enabled });
  await writeSettings(root, s);
});

export const saveWorkJournal = inOrder(async (root: string, enabled: boolean, lark: boolean) => {
  if (typeof enabled !== 'boolean' || typeof lark !== 'boolean' || (!enabled && lark)) throw Error('对话记手账设置无效');
  const s = loadSettingsStrict(root);
  if (!!s.workJournal === enabled && !!s.workLark === lark) return false;
  if (enabled) s.workJournal = true;
  else delete s.workJournal;
  if (lark) s.workLark = true;
  else delete s.workLark;
  await writeSettings(root, s);
  return true;
});

/** 单机版一个表单管共用模型和小熊接笔，整份验证通过后只写一次。 */
export const savePersonalModel = inOrder(async (root: string, input: Record<string, unknown>) => {
  const s = loadSettingsStrict(root);
  setPhotoSources(s, input);
  const provider = input.provider;
  let model = String(input.model ?? '').trim();
  if (provider === 'compatible') {
    const { baseUrl, apiKey } = gatewayCredentials(s.gateway, String(input.baseUrl ?? ''), input.apiKey);
    let url: URL;
    try { url = new URL(baseUrl); } catch { throw new Error('填入模型接口的完整地址'); }
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw new Error('接口地址只填网址，密钥单独填在下面');
    }
    if (!apiKey) throw new Error('为这个接口填入密钥');
    if (!model) throw new Error('再填一下模型名称');
    s.gateway = { provider, baseUrl, apiKey };
  } else if (provider === 'mock' || provider === '') {
    s.gateway = { provider, baseUrl: '', apiKey: '' };
    model = provider ? 'mock' : '';
  } else throw new Error('选一下整理方式');
  const sketch = s.businesses[SKETCH_ASSIST];
  setSketchPrompt(sketch, input.sketchPrompt);
  if (input.sketchModel !== undefined) {
    if (typeof input.sketchModel !== 'string') throw new Error('小熊接笔的模型名称需要是文字');
    sketch.model = input.sketchModel.trim();
    if (sketch.model) sketch.followsPersonal = false;
    else delete sketch.followsPersonal;
  }
  for (const id of CALL_IDS) {
    if (id === SKETCH_ASSIST && sketch.followsPersonal === false) continue;
    s.businesses[id].model = model;
  }
  await writeSettings(root, s);
});

export const saveGateway = inOrder(async (
  root: string,
  patch: { provider?: Provider; baseUrl?: string; apiKey?: string },
): Promise<Settings> => {
  const s = loadSettingsStrict(root);
  const provider = patch.provider ?? s.gateway.provider;
  if (!['', 'compatible', 'mock'].includes(provider)) throw new Error('接口类型不对');
  const { baseUrl, apiKey } = gatewayCredentials(s.gateway, patch.baseUrl ?? s.gateway.baseUrl, patch.apiKey);
  if (provider === 'compatible' && !baseUrl) throw new Error('填入模型接口的完整地址');
  if (baseUrl) {
    // 未配过密钥的旧草稿仍可改为离线模拟。已有密钥时，切模式也不能把旧密钥带到新地址。
    if (!apiKey && (provider === 'compatible' || s.gateway.apiKey.trim())) throw new Error('为这个接口填入密钥');
    s.gateway = { provider, baseUrl, apiKey };
  } else {
    // 普通管理页仅停用或切换模拟时，不拆开已存地址与密钥。
    s.gateway.provider = provider;
  }
  await writeSettings(root, s);
  return s;
});

/** 存一个调用的模型设置。 */
export const saveCallModel = inOrder(async (root: string, callId: string, patch: Partial<CallModel>): Promise<Settings> => {
  if (!CALL_IDS.includes(callId)) throw new Error('没有这个调用');
  const s = loadSettingsStrict(root);
  const cur = s.businesses[callId];
  const sketch = s.businesses[SKETCH_ASSIST];
  const firstDaily = callId === DAILY_SUMMARY && !cur.model && !sketch.model && sketch.followsPersonal !== false;
  if (patch.prompt !== undefined && callId !== SKETCH_ASSIST) throw new Error('只有小熊接笔能调整提示词');
  if (callId === SKETCH_ASSIST) {
    setSketchPrompt(sketch, patch.prompt);
    if (patch.model !== undefined) sketch.followsPersonal = false;
  }
  if (patch.model !== undefined) cur.model = String(patch.model).trim();
  if (patch.temperature !== undefined) cur.temperature = clamp(patch.temperature, 0, 2, cur.temperature);
  if (patch.maxTokens !== undefined) cur.maxTokens = Math.round(clamp(patch.maxTokens, 1, 393_216, cur.maxTokens));
  if (patch.timeoutMs !== undefined) cur.timeoutMs = Math.round(clamp(patch.timeoutMs, 1000, 600_000, cur.timeoutMs));
  // 新主机可能先保存网关，此时接笔已写入空配置。首次配好每日整理时补一次，以后两者独立。
  if (firstDaily && cur.model) Object.assign(sketch, cur);
  sketch.maxTokens = sketchTokens(sketch.maxTokens);
  await writeSettings(root, s);
  return s;
});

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
  if (apiKey.length <= 4) return '••••';
  const tail = apiKey.slice(-4);
  return `••••${tail}`;
}
