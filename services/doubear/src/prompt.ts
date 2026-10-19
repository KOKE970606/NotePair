import { existsSync, readFileSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = fileURLToPath(new URL('.', import.meta.url));

/** 仓库里的默认稿；管理页改了也只写数据根，这里不动。 */
export const DEFAULT_PROMPT_PATH = resolve(HERE, '..', 'prompts', 'daily-summary.md');

const FALLBACK_PROMPT = `你是豆豆熊的日记助手。只根据当天的原稿写两段中文：
1. 总结：今天做了什么、想了什么。
2. 待续项：原稿里明确还没做完的事；没有就留空。

不要编造原稿里没有的事实，不要写评价和鼓励。只输出 JSON，不要代码块：
{"summary":"…","carry":"…"}

原稿：
{{draft}}
`;

export function promptOverridePath(root: string): string {
  return join(root, 'config', 'prompt-daily-summary.md');
}

export function loadPrompt(root: string): { text: string; source: 'root' | 'repo' } {
  const override = promptOverridePath(root);
  try {
    if (existsSync(override)) {
      const text = readFileSync(override, 'utf8');
      if (text.trim()) return { text, source: 'root' };
    }
  } catch {
    /* 读不到改稿就退回默认稿 */
  }
  try {
    return { text: readFileSync(DEFAULT_PROMPT_PATH, 'utf8'), source: 'repo' };
  } catch {
    return { text: FALLBACK_PROMPT, source: 'repo' };
  }
}

export async function savePrompt(root: string, text: string): Promise<void> {
  if (!String(text).trim()) throw new Error('提示词不能为空');
  const file = promptOverridePath(root);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, text, 'utf8');
}

export async function resetPrompt(root: string): Promise<void> {
  await rm(promptOverridePath(root), { force: true });
}

/** 把原稿放进提示词的占位处；没有占位就接在末尾。 */
export function renderPrompt(template: string, draft: string): string {
  if (template.includes('{{draft}}')) return template.split('{{draft}}').join(draft);
  return `${template.trimEnd()}\n\n${draft}`;
}
