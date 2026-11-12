import { existsSync, readFileSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CardImage } from './card.ts';

const HERE = fileURLToPath(new URL('.', import.meta.url));

/** 仓库里的默认稿；管理页改了也只写数据根，这里不动。 */
export const DEFAULT_PROMPT_PATH = resolve(HERE, '..', 'prompts', 'daily-summary.md');
const NOTE_REVIEW_PROMPT = resolve(HERE, '..', 'prompts', 'note-review.md');

export function loadNoteReviewPrompt(): string {
  return readFileSync(NOTE_REVIEW_PROMPT, 'utf8');
}

const FALLBACK_PROMPT = `你是豆豆小镇的日记助手。只根据下面的当天原稿和相纸日期/备注，用中文整理成一份结构。

忠于原稿：保留具体的人、事、决定和未完成事项，不创造原因、情绪、结论、承诺或事实；不确定的地方保持不确定，不把猜测写成结论或决定。
按原稿实际主题和顺序组织，不强制凑栏目。overview 用 1–3 句概括；sections 用简短标题和自然段落；points 只收明确形成的结论或决定；memories 只收值得日后回看的具体信息；todos 只收明确还没做完或准备继续的事；没有就返回 []。flow 只在真有先后步骤时写，否则空字符串。tags 从真实主题提炼，不空泛。
相纸的日期和备注是程序从库里抄来的原文，不许改写；模型看不到图片，不得描述或猜测照片画面。
不写建议、评价或鼓励，不输出 Markdown 或额外说明。

只输出下面这个 JSON，不要代码块，不要多余文字：
{"overview":"1–3 句当天概览","sections":[{"title":"","text":""}],"points":[{"text":"","tags":[]}],"memories":[],"flow":"","todos":[],"tags":[]}

当天原稿：
{{draft}}

相纸（程序从库里抄来，备注不许改）：
{{images}}
`;

/** 旧版默认稿：数据根里如果还是它，就改用仓库新默认稿。 */
export const LEGACY_DEFAULT_PROMPT = `你是豆豆熊的日记助手。只根据下面的当天原稿，用中文写两段：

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
