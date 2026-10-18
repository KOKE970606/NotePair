import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

export type ModelSlot = { provider: string; model: string };
export type Config = {
  siyuan: { url: string; token: string; notebook: string };
  paths: { root: string };
  models: Record<string, ModelSlot>;
};

/** 数据根默认在用户目录，不进仓库。 */
export function defaultRoot(): string {
  return join(homedir(), 'DouBear');
}

/**
 * 极小的 TOML 子集解析：只支持 [section] / [section.sub] 与 key = "value" | 123 | true。
 * M1 只需要读配置，不引第三方依赖；真需要复杂 TOML 时再换解析器。
 */
export function parseToml(text: string): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  let cur: Record<string, unknown> = root;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = stripComment(rawLine).trim();
    if (!line) continue;
    const sec = line.match(/^\[([^\]]+)\]$/);
    if (sec) {
      const parts = sec[1].split('.').map((p) => p.trim()).filter(Boolean);
      let node = root;
      for (const p of parts) {
        if (typeof node[p] !== 'object' || node[p] === null) node[p] = {};
        node = node[p] as Record<string, unknown>;
      }
      cur = node;
      continue;
    }
    const kv = line.match(/^([A-Za-z0-9_-]+)\s*=\s*(.+)$/);
    if (!kv) continue;
    cur[kv[1]] = parseValue(kv[2].trim());
  }
  return root;
}

function stripComment(line: string): string {
  let inStr = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"' && line[i - 1] !== '\\') inStr = !inStr;
    if (!inStr && ch === '#') return line.slice(0, i);
  }
  return line;
}

function parseValue(v: string): unknown {
  if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) {
    return v.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  }
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (/^-?\d+$/.test(v)) return Number(v);
  return v;
}

export function loadConfig(root = defaultRoot()): Config {
  const file = join(root, 'config', 'doubear.toml');
  const cfg: Config = {
    siyuan: { url: 'http://127.0.0.1:6806', token: '', notebook: '' },
    paths: { root },
    models: {},
  };
  if (!existsSync(file)) return cfg;
  const parsed = parseToml(readFileSync(file, 'utf8')) as Record<string, any>;
  if (parsed.siyuan) Object.assign(cfg.siyuan, parsed.siyuan);
  if (parsed.paths?.root) cfg.paths.root = parsed.paths.root;
  if (parsed.models) {
    for (const [slot, v] of Object.entries(parsed.models as Record<string, any>)) {
      cfg.models[slot] = { provider: String(v?.provider ?? ''), model: String(v?.model ?? '') };
    }
  }
  return cfg;
}

/** 写一份默认配置（由 bootstrap 脚本调用），令牌只落在数据根，不进仓库。 */
export function renderConfig(c: Config): string {
  const lines = [
    '[siyuan]',
    `url = "${c.siyuan.url}"`,
    `token = "${c.siyuan.token}"`,
    `notebook = "${c.siyuan.notebook}"`,
    '',
    '[paths]',
    `root = "${c.paths.root.replace(/\\/g, '\\\\')}"`,
    '',
    '[models.high_frequency]',
    'provider = ""',
    'model = ""',
    '',
    '[models.mid_frequency]',
    'provider = ""',
    'model = ""',
    '',
    '[models.low_frequency]',
    'provider = ""',
    'model = ""',
    '',
  ];
  return lines.join('\n');
}
