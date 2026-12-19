import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CardImage } from './card.ts';

const HERE = fileURLToPath(new URL('.', import.meta.url));
// 每日整理（纪要式）的提示词：跟着代码走，在仓库里改。
const NOTE_REVIEW_PROMPT = resolve(HERE, '..', 'prompts', 'note-review.md');

export function loadNoteReviewPrompt(): string {
  return readFileSync(NOTE_REVIEW_PROMPT, 'utf8');
}

export const SKETCH_ASSIST_FILE = 'sketch-assist.md';

export function loadSketchAssistPrompt(): string {
  return readFileSync(resolve(HERE, '..', 'prompts', SKETCH_ASSIST_FILE), 'utf8').replace(/\r\n?/g, '\n').trim();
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
