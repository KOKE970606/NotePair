import { existsSync, readFileSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CardImage } from './card.ts';

const HERE = fileURLToPath(new URL('.', import.meta.url));

/** 仓库里的默认稿；管理页改了也只写数据根，这里不动。 */
export const DEFAULT_PROMPT_PATH = resolve(HERE, '..', 'prompts', 'daily-summary.md');

const FALLBACK_PROMPT = `你是豆豆熊的日记助手。只根据下面的当天原稿和相纸日期/备注，用中文整理成一份结构。

相纸的日期和备注是程序从库里抄来的原文，不许改写；模型看不到图片。
不要编造原稿里没有的事实，不要写评价、鼓励或建议，不要提到“原稿”这个词。

只输出下面这个 JSON，不要代码块，不要多余文字：
{"overview":"今天在写什么，两三句","sections":[{"title":"","text":""}],"points":[{"text":"","tags":[]}],"memories":[""],"flow":"","todos":[""],"tags":[""]}

sections 按原稿顺序；没有内容就用 []。flow 只有原稿里真有先后步骤时才写一段，否则写空字符串。没有的数组都写 []。

当天原稿：
{{draft}}

相纸（程序从库里抄来，备注不许改）：
{{images}}
`;

/** 旧版默认稿：数据根里如果还是它，就改用仓库新默认稿。 */
const LEGACY_DEFAULT_PROMPT = `你是豆豆熊的日记助手。只根据下面的当天原稿，用中文写两段：

1. 总结：今天做了什么、想了什么、发生了什么。
2. 待续项：原稿里明确还没做完、准备以后接着做的事；没有就留空字符串。

不要编造原稿里没有的事实，不要写评价、鼓励或建议，不要提到“原稿”这个词。

只输出下面这个 JSON，不要代码块，不要多余文字：

{"summary":"…","carry":"…"}

当天原稿：
{{draft}}`;

export function promptOverridePath(root: string): string {
  return join(root, 'config', 'prompt-daily-summary.md');
}

export function loadPrompt(root: string): { text: string; source: 'root' | 'repo' } {
  const override = promptOverridePath(root);
  try {
    if (existsSync(override)) {
      const text = readFileSync(override, 'utf8');
      if (text.trim() && text.trim() !== LEGACY_DEFAULT_PROMPT.trim()) return { text, source: 'root' };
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

function imagesText(images: CardImage[]): string {
  if (!images.length) return '（今天没有相纸）';
  return images
    .map((x, i) => `${i + 1}. 日期：${x.date || '（空）'}；备注：${x.note || '（空）'}`)
    .join('\n');
}

/** 把原稿和相纸放进提示词；没有占位就接在末尾。 */
export function renderPrompt(template: string, draft: string, images: CardImage[] = []): string {
  let out = String(template);
  if (out.includes('{{draft}}')) out = out.split('{{draft}}').join(draft);
  else out = `${out.trimEnd()}\n\n${draft}`;
  if (out.includes('{{images}}')) out = out.split('{{images}}').join(imagesText(images));
  else if (images.length) out = `${out.trimEnd()}\n\n相纸（备注不许改）：\n${imagesText(images)}`;
  return out;
}
