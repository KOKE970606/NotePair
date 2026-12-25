// 只交换自动原件、项目/主题/事项指纹、完成状态和少量已处理片段指纹。
// 本机路径、账号、原始会话、扫描游标、模型设置及调用权限不参与。
import { createHash } from 'node:crypto';
import { isSketchColor, isValidDateKey, type NoteStore } from './notes.ts';
import { createWorkPaper, diagram, specificTask, workIntact, workKey } from './work-paper.ts';

export type FolderWork = {
  project: string; topic: string; title: string; kind: 'note' | 'board'; manual: boolean;
  tasks: [string, number][]; seen: string[];
};

const id = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const hash = (...values: unknown[]) => createHash('sha256').update(JSON.stringify(values)).digest('hex');
const LIMIT = 128;
const fields = ['project', 'topic', 'title', 'kind', 'manual', 'tasks', 'seen'];

export function validFolderWork(value: unknown): value is FolderWork {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== fields.length ||
      fields.some(k => !Object.hasOwn(value, k))) return false;
  const m = value as FolderWork;
  return id(m.project) && id(m.topic) && id(m.title) && typeof m.manual === 'boolean' &&
    Array.isArray(m.tasks) && m.tasks.length <= 512 && (m.kind === 'note' || m.kind === 'board' && !m.tasks.length) &&
    m.tasks.every((t, i) => Array.isArray(t) && t.length === 2 && id(t[0]) && [0, 1, 2].includes(t[1]) &&
      (!i || m.tasks[i - 1][0] < t[0])) && Array.isArray(m.seen) && m.seen.length <= LIMIT &&
    m.seen.every((v, i) => id(v) && (!i || m.seen[i - 1] < v));
}

export function folderWorkKey(date: string, meta: FolderWork) {
  return hash('work-v1', date, meta.project, meta.topic, meta.kind);
}

// 人改过的永远停写。只有原生版式、正文与索引相符时，才允许后续自动跟进。
export function validFolderWorkBody(meta: FolderWork, body: string, formatVersion: number) {
  if (!validFolderWork(meta) || formatVersion !== (meta.kind === 'board' ? 1 : 2)) return false;
  if (meta.manual) return true; // 正文与附件另由通用导入校验。
  try {
    const data = JSON.parse(body);
    if (meta.kind === 'board') {
      if (!Array.isArray(data.shapes) || data.shapes.length < 3 || data.shapes.length > 5 ||
          typeof data.title !== 'string' || data.shapes.some((s: any) => typeof s.text !== 'string')) return false;
      return body === JSON.stringify(diagram(data.title, data.shapes.map((s: any) => s.text)));
    }
    if (typeof data.text !== 'string' || body !== JSON.stringify({
      version: 2, text: data.text, marks: { v: 1, hl: {} }, images: [],
    })) return false;
    const [head, ...rows] = data.text.split('\n') as string[];
    if (!/^❖.+$/.test(head) || !rows.length) return false;
    const tasks = new Map(meta.tasks);
    for (const line of rows) {
      if (/^• .+$/.test(line)) continue;
      if (!/^[☐◐☑] .+$/.test(line)) return false;
      const key = workKey(line.slice(2));
      if (tasks.get(key) !== '☐◐☑'.indexOf(line[0])) return false;
      tasks.delete(key);
    }
    return !tasks.size;
  } catch { return false; }
}

export function createFolderWork(notes: NoteStore, user: string) {
  const db = notes.db;
  createWorkPaper(db, notes, user);
  db.exec(`CREATE TABLE IF NOT EXISTS work_folder_projects (
    user_id TEXT NOT NULL, scope TEXT NOT NULL, project TEXT NOT NULL, PRIMARY KEY(user_id,scope)
  );
  CREATE INDEX IF NOT EXISTS idx_work_folder_project ON work_folder_projects(user_id,project);
  CREATE TABLE IF NOT EXISTS work_folder_seen (
    user_id TEXT NOT NULL, note_id TEXT NOT NULL, digest TEXT NOT NULL, PRIMARY KEY(user_id,note_id,digest)
  );
  CREATE INDEX IF NOT EXISTS idx_work_folder_digest ON work_folder_seen(user_id,digest);`);

  const register = db.prepare('INSERT OR IGNORE INTO work_folder_projects VALUES (?,?,?)');
  const bound = db.prepare('SELECT project FROM work_folder_projects WHERE user_id=? AND scope=?');
  const active = db.prepare(`SELECT w.scope FROM work_folder_projects m JOIN work_papers w
    ON m.user_id=w.user_id AND m.scope=w.scope WHERE m.user_id=? AND m.project=?
    ORDER BY w.scope=? DESC, w.work_date DESC, w.scope LIMIT 1`);
  const first = db.prepare('SELECT scope FROM work_folder_projects WHERE user_id=? AND project=? ORDER BY rowid LIMIT 1');
  function preferred(project: string, local: string) {
    return String(active.get(user, project, local)?.scope ?? first.get(user, project)?.scope ?? local);
  }
  function unbound() {
    return !!db.prepare(`SELECT 1 FROM work_papers p WHERE p.user_id=? AND NOT EXISTS (
      SELECT 1 FROM work_folder_projects m WHERE m.user_id=p.user_id AND m.scope=p.scope) LIMIT 1`).get(user);
  }
  function projectOf(scope: string) {
    return String(bound.get(user, scope)?.project ?? hash('unbound-v1', user, scope));
  }
  // 旧 scope 不改名，旧 work_seen 仍用原摘要。先收到外机原件时，后续首次扫描沿用已登记的项目域。
  function link(local: string, project?: string) {
    if (id(project) && register.run(user, local, project).changes) {
      // 未授权扫描期间已各自记过的原件，直到此刻才能确认同一项目。
      // 纸面全部保留，只让重复的导入索引停写，避免另一份还挂着旧待办。
      db.prepare(`UPDATE work_papers AS w SET auto_rev=0 WHERE w.user_id=? AND w.scope=? AND EXISTS (
        SELECT 1 FROM work_papers m WHERE m.user_id=w.user_id AND m.scope=? AND m.work_date=w.work_date
          AND m.kind=w.kind AND (m.topic_id=w.topic_id OR m.title_key=w.title_key))`)
        .run(user, 'folder:' + project, local);
    }
    const known = projectOf(local);
    if (project && project !== known) {
      // 同一路径后来改接别的仓库，不能借改名把旧历史送到新项目。
      local = 'folder:' + project;
      register.run(user, local, project);
    }
    project ??= known;
    return { project, scope: preferred(project, local) };
  }

  const saveSeen = db.prepare('INSERT OR IGNORE INTO work_folder_seen VALUES (?,?,?)');
  const knownSeen = db.prepare(`SELECT 1 FROM work_folder_seen s JOIN work_papers w
    ON w.user_id=s.user_id AND w.note_id=s.note_id
    WHERE s.user_id=? AND s.digest=? AND w.scope=? AND w.work_date=? LIMIT 1`);
  function knows(scope: string, date: string, digest: string) {
    return !!knownSeen.get(user, digest, scope, date);
  }
  function remember(noteId: string, digests: string[]) {
    for (const digest of digests) saveSeen.run(user, noteId, digest);
  }
  // 老版本的 work_seen 只有摘要，无法还原多主题之间的归属。只给当日唯一原件补登记。
  function backfill(scope: string, date: string, digests: string[]) {
    const items = db.prepare(`SELECT note_id FROM work_papers WHERE user_id=? AND scope=? AND work_date=?
      AND kind='note' LIMIT 2`).all(user, scope, date);
    if (items.length === 1) remember(String(items[0].note_id), digests.slice(-LIMIT));
  }

  function describe(noteId: string): FolderWork | undefined {
    const row = db.prepare(`SELECT p.*, (${workIntact}) AS untouched FROM work_papers p
      JOIN notes n ON n.user_id=p.user_id AND n.note_id=p.note_id WHERE p.user_id=? AND p.note_id=?`).get(user, noteId);
    if (!row) return;
    const tasks = db.prepare('SELECT task_key,progress FROM work_tasks WHERE user_id=? AND note_id=? ORDER BY task_key')
      .all(user, noteId).map(t => [String(t.task_key), Number(t.progress)] as [string, number]);
    const seen = db.prepare('SELECT digest FROM work_folder_seen WHERE user_id=? AND note_id=? ORDER BY rowid DESC LIMIT ?')
      .all(user, noteId, LIMIT).map(t => String(t.digest)).sort();
    return { project: projectOf(String(row.scope)), topic: String(row.topic_id), title: String(row.title_key),
      kind: row.kind as FolderWork['kind'], manual: !row.untouched, tasks, seen };
  }

  function find(date: string, meta: FolderWork): string | undefined {
    if (!isValidDateKey(date) || !validFolderWork(meta)) return;
    const rows = db.prepare(`SELECT p.scope,p.topic_id,p.title_key,p.note_id FROM work_papers p JOIN notes n
      ON n.user_id=p.user_id AND n.note_id=p.note_id WHERE p.user_id=? AND p.work_date=? AND p.kind=?`)
      .all(user, date, meta.kind).filter(r => projectOf(String(r.scope)) === meta.project);
    const direct = rows.filter(r => r.topic_id === meta.topic);
    const exact = direct.length ? direct : rows.filter(r => r.title_key === meta.title || r.topic_id === meta.title);
    if (exact.length) return exact.length === 1 ? String(exact[0].note_id) : undefined;
    if (!meta.tasks.length) return;
    // 只凭同一个具体事项匹配时，候选必须唯一。短事项如「测试」不足以证明是同一件事。
    const keys = new Set(meta.tasks.map(([k]) => k));
    const taskRows = db.prepare(`SELECT r.body FROM note_revisions r JOIN work_papers w
      ON w.user_id=r.user_id AND w.note_id=r.note_id AND r.rev=w.auto_rev WHERE r.user_id=? AND r.note_id=?`);
    const matches = rows.filter(r => {
      const item = taskRows.get(user, r.note_id);
      if (!item) return false;
      try {
        return JSON.parse(String(item.body)).text.split('\n').some((s: string) =>
          /^[☐◐☑] /.test(s) && specificTask(s.slice(2)) && keys.has(workKey(s.slice(2))));
      } catch { return false; }
    });
    if (matches.length === 1) return String(matches[0].note_id);
  }

  // 跟本机原件在同一事务内调用。更新前先 describe，不能把用户的 +1 修订当成本次接收。
  function record(noteId: string, meta: FolderWork, before?: FolderWork) {
    const row = notes.get(user, noteId);
    if (!row || row.deleted || !noteId.startsWith('wj-') || !validFolderWorkBody(meta, row.body, row.format_version) ||
        isSketchColor(row.color) !== (meta.kind === 'board') ||
        !db.prepare("SELECT 1 FROM note_ops WHERE user_id=? AND note_id=? AND op_id=? AND kind='create'").get(user, noteId, noteId))
      throw Error('自动原件或回执不符');
    const existing = db.prepare('SELECT * FROM work_papers WHERE user_id=? AND note_id=?').get(user, noteId);
    const date = row.work_date;
    const foreign = 'folder:' + meta.project;
    let scope = String(existing?.scope ?? preferred(meta.project, foreign));
    let duplicate = false;
    if (existing) {
      if (existing.kind !== meta.kind || existing.work_date !== date) throw Error('自动原件类型或日期不符');
      if (projectOf(scope) !== meta.project) {
        if (!scope.startsWith('folder:') || existing.topic_id !== meta.topic) throw Error('不能重指本机项目');
        duplicate = !!find(date, meta);
        scope = foreign;
      }
      if (existing.topic_id !== meta.topic) {
        // 同内容但两边独立命名的原件，保留本机主题与版本，只接上处理回执和停写标记。
        if (meta.manual) db.prepare('UPDATE work_papers SET auto_rev=0 WHERE user_id=? AND note_id=?').run(user, noteId);
        remember(noteId, meta.seen);
        return;
      }
    } else if (row.content_rev !== 1 || row.row_version !== 1) throw Error('不能接管已有原件');
    if (scope.startsWith('folder:')) register.run(user, scope, meta.project);
    const prior = existing && Number(existing.auto_rev);
    const manual = meta.manual || duplicate || row.content_rev !== row.row_version || !!existing &&
      (before?.manual || !prior || prior !== row.content_rev && !(before && prior === row.content_rev - 1));
    const values = [scope, meta.topic, date, meta.kind, meta.title, manual ? 0 : row.content_rev, user, noteId];
    if (existing) db.prepare(`UPDATE work_papers SET scope=?,topic_id=?,work_date=?,kind=?,title_key=?,auto_rev=?
      WHERE user_id=? AND note_id=?`).run(...values);
    else db.prepare(`INSERT INTO work_papers (scope,topic_id,work_date,kind,title_key,auto_rev,user_id,note_id)
      VALUES (?,?,?,?,?,?,?,?)`).run(...values);
    const task = db.prepare(`INSERT INTO work_tasks VALUES (?,?,?,?) ON CONFLICT(user_id,note_id,task_key)
      DO UPDATE SET progress=MAX(progress,excluded.progress)`);
    for (const [key, progress] of meta.tasks) task.run(user, noteId, key, progress);
    remember(noteId, meta.seen);
  }

  return { describe, find, record, link, knows, remember, backfill, unbound };
}
