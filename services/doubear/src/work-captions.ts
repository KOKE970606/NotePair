import type { DatabaseSync } from 'node:sqlite';
import { listAntigravityImages, listCodexImages, type CodexImage } from './codex-images.ts';
import type { NoteStore } from './notes.ts';
import { tagPhotos, validPhotoCaption } from './photo-wall.ts';
import { cleanWorkText } from './work-privacy.ts';
import type { WorkEvent } from './work-sources.ts';

export function createWorkCaptions(db: DatabaseSync, notes: NoteStore, user: string) {
  db.exec('CREATE TABLE IF NOT EXISTS work_captions (user_id TEXT NOT NULL, asset_id TEXT NOT NULL, PRIMARY KEY(user_id,asset_id))');
  const count = () => Number(db.prepare('SELECT COUNT(*) AS n FROM work_captions w JOIN note_assets a USING(user_id,asset_id) ' +
    "WHERE w.user_id=? AND a.deleted=0 AND a.purged=0 AND a.label_text<>''").get(user)!.n);

  // 只核对原先归档时留下的来源指纹。终答直接指向一张生成图且有唯一说明，才能给它的未动副本补空批注。
  // 与模型处理分开。先记手账、后归档的图片，下一轮也能补，不会为了补批注重发对话或读图片。
  async function fill(events: WorkEvent[], date: string, active: () => boolean,
      list: { codex: () => Promise<CodexImage[]>; antigravity: () => Promise<CodexImage[]> } =
        { codex: listCodexImages, antigravity: listAntigravityImages }) {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='codex_photo_results'").get()) return;
    for (const source of ['codex', 'antigravity'] as const) {
      const links = new Map<string, string>();
      for (const event of events) if (event.source === source) for (const { link, caption } of event.pictures ?? []) {
        if (link && validPhotoCaption(caption) && cleanWorkText(caption, 120) === caption)
          links.set(link, links.has(link) && links.get(link) !== caption ? '' : caption);
      }
      if (!links.size || !active()) continue;
      const found = await list[source]().catch(() => []);
      if (!active()) return;
      const match = db.prepare('SELECT digest FROM codex_photo_results WHERE user_id=? AND source=? AND kept=1');
      const tags = db.prepare('SELECT tag FROM note_photo_tags WHERE user_id=? AND asset_id=? ORDER BY tag');
      for (const file of found) {
        const caption = file.link && links.get(file.link);
        if (!caption) continue;
        const digest = match.get(user, file.key)?.digest;
        if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) continue;
        const id = 'ai-' + digest;
        const row = notes.getAsset(user, id);
        if (!row?.wall_only || row.note_id !== null || row.row_version !== 1 || row.label_text !== '' ||
            row.deleted || row.purged || row.work_date > date) continue;
        const out = tagPhotos(notes, user, date, [{
          id, date: row.work_date, noteId: null, rowVersion: 1, caption,
          tags: tags.all(user, id).map(t => t.tag), add: [], remove: [],
        }], true);
        if (out.status === 200) db.prepare('INSERT OR IGNORE INTO work_captions VALUES(?,?)').run(user, id);
      }
    }
  }
  return { fill, count };
}
