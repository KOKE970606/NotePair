import { appendFile, mkdir, readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export type ModelCall = {
  ts: string;
  business: string;
  model: string;
  durationMs: number;
  promptTokens: number;
  completionTokens: number;
  ok: boolean;
  reason?: string;
  /** 失败时原稿仍然留着（下班不删原稿）。 */
  draftKept?: boolean;
};

export type BusinessStat = {
  business: string;
  count: number;
  ok: number;
  fail: number;
  durationMs: number;
  promptTokens: number;
  completionTokens: number;
};

function dayKey(d: Date): { yyyy: string; mm: string; dd: string } {
  return {
    yyyy: String(d.getFullYear()),
    mm: String(d.getMonth() + 1).padStart(2, '0'),
    dd: String(d.getDate()).padStart(2, '0'),
  };
}

export function modelCallPath(root: string, d: Date): string {
  const { yyyy, mm, dd } = dayKey(d);
  return join(root, 'model-calls', yyyy, mm, `${yyyy}-${mm}-${dd}.jsonl`);
}

/** 每次模型调用追加一行；只追加，不改旧行。 */
export async function appendModelCall(root: string, entry: ModelCall): Promise<void> {
  const file = modelCallPath(root, new Date(entry.ts));
  await mkdir(dirname(file), { recursive: true });
  await appendFile(file, `${JSON.stringify(entry)}\n`, 'utf8');
}

async function listFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await listFiles(full)));
    else if (e.name.endsWith('.jsonl')) out.push(full);
  }
  return out;
}

/** 读全部账本，按时间正序。 */
export async function readModelCalls(root: string): Promise<ModelCall[]> {
  const files = await listFiles(join(root, 'model-calls'));
  const rows: ModelCall[] = [];
  for (const f of files) {
    let text = '';
    try {
      text = await readFile(f, 'utf8');
    } catch {
      continue;
    }
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const r = JSON.parse(line);
        if (r && typeof r.ts === 'string') rows.push(r as ModelCall);
      } catch {
        /* 坏行跳过 */
      }
    }
  }
  return rows.sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
}

export function aggregateStats(calls: ModelCall[]): BusinessStat[] {
  const map = new Map<string, BusinessStat>();
  for (const c of calls) {
    const key = c.business || 'unknown';
    let s = map.get(key);
    if (!s) {
      s = { business: key, count: 0, ok: 0, fail: 0, durationMs: 0, promptTokens: 0, completionTokens: 0 };
      map.set(key, s);
    }
    s.count += 1;
    if (c.ok) s.ok += 1;
    else s.fail += 1;
    s.durationMs += Number(c.durationMs) || 0;
    s.promptTokens += Number(c.promptTokens) || 0;
    s.completionTokens += Number(c.completionTokens) || 0;
  }
  return [...map.values()];
}

export function failedCalls(calls: ModelCall[]): ModelCall[] {
  return calls.filter((c) => !c.ok).sort((a, b) => (a.ts < b.ts ? 1 : -1));
}
