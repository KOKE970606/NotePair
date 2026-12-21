import type { DatabaseSync } from 'node:sqlite';

export type ReviewLanguage = 'zh-CN' | 'en';
export function validLanguage(value: unknown): value is ReviewLanguage {
  return value === 'zh-CN' || value === 'en';
}

// 只记住账号最近同步的界面语言，供离线后的后台任务使用。旧设备未同步时沿用简中。
export function reviewLanguage(db: DatabaseSync, user: string): ReviewLanguage {
  const value = db.prepare('SELECT language FROM review_languages WHERE user_id = ?').get(user)?.language;
  return validLanguage(value) ? value : 'zh-CN';
}

export function saveReviewLanguage(db: DatabaseSync, user: string, language: ReviewLanguage) {
  if (!validLanguage(language)) throw Error('不支持的界面语言');
  db.prepare(`INSERT INTO review_languages(user_id, language) VALUES (?, ?)
    ON CONFLICT(user_id) DO UPDATE SET language = excluded.language WHERE language <> excluded.language`).run(user, language);
}

export function languageRule(language: ReviewLanguage, target: 'daily' | 'ingest' | 'summary') {
  const scope = { daily: '整份每日纪要统一', ingest: '每份来源分别', summary: '整篇知识库汇总统一' }[target];
  const instruction = language === 'en' ? '使用英文输出，即使原稿是其他语言。' : '使用简体中文输出，即使原稿是其他语言。';
  const tags = target === 'ingest' ? '已有标签照抄原名，不另起译名。新标签与条目同语种。' : '';
  return '输出语言：' + scope + instruction + tags + '保留专有名词和直接引用的原文。JSON 键、枚举、编号与数据格式不变。\n\n';
}
