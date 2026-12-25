// 只接收已核准的主题。原稿仍由 NoteStore 保存，索引不保存对话、标题、任务原文。
import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { isDrinkColor, isValidDateKey, NOTE_COLORS, parseNoteBody, SKETCH_COLOR, WATER_COLOR, type NoteStore } from './notes.ts';

export type WorkTopic = {
  title: string;
  text: string;
  tasks: { label: string; state: 'todo' | 'doing' | 'done' }[];
  diagram?: string[];
};

const marks = ['☐', '◐', '☑'];
const states = ['todo', 'doing', 'done'];
const line = (s: string) => s.replace(/\s+/gu, ' ').trim();
const normalized = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/gu, '').replace(/[。.!！?？,，;；]+$/u, '');
const key = (s: string) => createHash('sha256').update(normalized(s)).digest('hex');
const units = (s: string) => Array.from(s).reduce((n, c) => n + (c.charCodeAt(0) < 128 ? .56 : 1), 0);
export const specificTask = (label: string) => units(normalized(label).replace(/[^\p{L}\p{N}]/gu, '')) >= 6;
type Tasks = Map<string, { label: string; progress: number }>;
type Paper = { note_id: string; auto_rev: number; body: string | null; present: number };
type Box = { x: number; y: number; width: number; height: number };

function addTask(tasks: Tasks, raw: string, progress: number) {
  const label = line(raw).replace(/^[☐◐☑]\s*/u, '');
  if (!normalized(label) || progress < 0) return;
  const id = key(label);
  const old = tasks.get(id);
  if (!old) tasks.set(id, { label, progress });
  else old.progress = Math.max(old.progress, progress);
}

// 只解析自己写的 v2 版式。正文行固定带要点符号，不能从模型的散文中读出额外待办。
function unpack(body: string) {
  const [head, ...rows] = (JSON.parse(body).text as string).split('\n');
  const facts = new Map<string, string>(), tasks: Tasks = new Map();
  for (const row of rows) {
    if (row.startsWith('• ')) facts.set(key(row.slice(2)), row.slice(2));
    else addTask(tasks, row.slice(2), marks.indexOf(row[0]));
  }
  return { title: head.slice(1), facts, tasks };
}

export function diagram(title: string, steps: string[]) {
  // 普通可拖动的框和真正锚定在框上的箭头。编号、手绘种子固定，重放不会改变笔迹。
  const shapes = steps.map((text, i) => ({
    id: 's' + i, kind: 'rect', text, x: 54, y: 60 + i * 104, w: 352, h: 60,
    fill: i === 0 ? '#dcecf4' : i === steps.length - 1 ? '#dfead6' : '#fffefa',
    stroke: '#554534', textColor: '#3d3228', fontSize: 18, seed: 101 + i,
  }));
  const edges = shapes.slice(1).map((to, i) => ({
    id: 'e' + i, fromId: shapes[i].id, toId: to.id,
    fromPos: { x: 230, y: shapes[i].y + 30 }, toPos: { x: 230, y: to.y + 30 },
    bendX: i % 2 ? 6 : -6, bendY: 0, color: '#658095', label: '', labelSize: 16, labelColor: '#3d3228', seed: 211 + i,
  }));
  const canvasHeight = shapes.at(-1)!.y + 144;
  return { kind: 'sketch', v: 1, title: Array.from(title).slice(0, 24).join(''), canvasHeight, shapes, edges, strokes: [] };
}

// 主机看不到当前窗口。按默认画板宽度略留余量，从最靠上的空位开始找，只取其他原件的几何数据。
export function position(db: DatabaseSync, user: string, date: string, width: number, height: number) {
  const occupied = db.prepare(`SELECT x,y,width,height,color FROM notes WHERE user_id=? AND work_date=? AND deleted=0
    UNION ALL SELECT json_extract(body,'$.x'),json_extract(body,'$.y'),json_extract(body,'$.w'),json_extract(body,'$.h'),NULL
    FROM board_stickers WHERE user_id=? AND work_date=? AND body IS NOT NULL`).all(user, date, user, date) as (Box & { color?: string })[];
  for (const p of occupied) if (isDrinkColor(p.color)) p.width = p.color === WATER_COLOR ? 440 : 380;
  const photos = db.prepare(`SELECT x,y,width,height,size,rot,length(label_text) AS chars,
      length(label_text)-length(replace(label_text,char(10),'')) AS breaks FROM note_assets
    WHERE user_id=? AND work_date=? AND deleted=0 AND note_id IS NULL AND wall_only=0`).all(user, date) as
    (Box & { size: number; rot: number; chars: number; breaks: number })[];
  for (const p of photos) {
    const angle = p.rot * Math.PI / 180, scale = p.size / 100;
    const c = Math.abs(Math.cos(angle)) * scale, s = Math.abs(Math.sin(angle)) * scale;
    const extra = 20 * (p.breaks + Math.max(0, Math.ceil(p.chars / Math.max(1, Math.floor((p.width - 36) / 14))) - 1));
    const dx = Math.max(0, Math.ceil((p.width * c + (p.height + 2 * extra) * s - p.width) / 2));
    const dy = Math.max(0, Math.ceil((p.width * s + (p.height + 2 * extra) * c - p.height) / 2));
    occupied.push({ x: p.x - dx, y: p.y - dy, width: p.width + 2 * dx, height: p.height + Math.max(2 * dy, extra + dy) });
  }
  const gap = 24, room = Math.max(980, width + 40);
  for (const p of occupied) p.x = Math.min(p.x, Math.max(0, room - p.width));
  occupied.sort((a, b) => a.x - b.x);
  const rows = new Set([28, ...occupied.map(p => Math.ceil(p.y + p.height + gap))]);
  for (const y of [...rows].sort((a, b) => a - b)) {
    if (y < 0 || y > 20_000) continue;
    let x = 20;
    for (const p of occupied) {
      if (p.x >= x + width + gap) break;
      if (p.y + p.height + gap > y && p.y < y + height + gap) x = Math.max(x, Math.ceil(p.x + p.width + gap));
    }
    if (x + width <= room) return { x, y, width, height };
  }
  throw Error('当天画板已满');
}

// 自己只改正文，两种版本总是相等。原生接力不会改变原件版本，需另查，副本被撕掉也算接过。
const intact = `n.deleted=0 AND n.work_date=p.work_date AND n.row_version=p.auto_rev AND n.content_rev=p.auto_rev
  AND EXISTS (SELECT 1 FROM note_ops o WHERE o.user_id=p.user_id AND o.op_id=p.note_id AND o.note_id=p.note_id AND o.kind='create')
  AND NOT EXISTS (SELECT 1 FROM note_reuses r WHERE r.user_id=p.user_id AND r.source_id=p.note_id)`;
const papers = 'work_papers p JOIN notes n ON n.user_id=p.user_id AND n.note_id=p.note_id';
const tasks = papers + ' JOIN work_tasks t ON t.user_id=p.user_id AND t.note_id=p.note_id';
export { key as workKey, intact as workIntact };

export function createWorkPaper(db: DatabaseSync, notes: NoteStore, user: string) {
  if (!user || notes.db !== db) throw Error('手账账号或数据库不符');
  db.exec(`CREATE TABLE IF NOT EXISTS work_papers (
    user_id TEXT NOT NULL, scope TEXT NOT NULL, topic_id TEXT NOT NULL, work_date TEXT NOT NULL,
    kind TEXT NOT NULL, title_key TEXT NOT NULL, note_id TEXT NOT NULL, auto_rev INTEGER NOT NULL,
    PRIMARY KEY(user_id,scope,topic_id,work_date,kind), UNIQUE(user_id,note_id)
  );
  CREATE TABLE IF NOT EXISTS work_tasks (
    user_id TEXT NOT NULL, note_id TEXT NOT NULL, task_key TEXT NOT NULL, progress INTEGER NOT NULL,
    PRIMARY KEY(user_id,note_id,task_key)
  );
  CREATE INDEX IF NOT EXISTS idx_work_task_key ON work_tasks(user_id,task_key);`);

  function identify(scope: string, titleKey: string, incoming: Tasks) {
    const exact = db.prepare(`SELECT topic_id FROM work_papers WHERE user_id=? AND scope=?
      AND (topic_id=? OR title_key=?) ORDER BY topic_id=? DESC,work_date DESC LIMIT 1`)
      .get(user, scope, titleKey, titleKey, titleKey);
    if (exact) return String(exact.topic_id);
    // 标题有变时，须有足够具体的同名事项，且所有命中的事项都指向同一主题。
    const matches = new Set<string>();
    for (const [id, { label }] of incoming) {
      if (!specificTask(label)) continue;
      const found = db.prepare(`SELECT DISTINCT p.topic_id FROM ${tasks} WHERE p.user_id=? AND p.scope=? AND t.task_key=? LIMIT 2`)
        .all(user, scope, id);
      for (const row of found) matches.add(String(row.topic_id));
    }
    return matches.size === 1 ? [...matches][0] : titleKey;
  }

  function apply(date: string, scope: string, topic: WorkTopic, onPaper?: (noteId: string) => void): void {
    const title = line(topic.title).replace(/^[❖#]+\s*/u, '');
    if (!isValidDateKey(date) || !scope.trim() || !normalized(title)) throw Error('手账日期、来源或主题无效');
    const incoming: Tasks = new Map();
    for (const task of topic.tasks) addTask(incoming, task.label, states.indexOf(task.state));
    const titleKey = key(title), id = identify(scope, titleKey, incoming);
    const params = [user, scope, id, date];

    function lookup(kind: string): Paper | undefined {
      return db.prepare(`SELECT p.note_id,p.auto_rev,n.note_id IS NOT NULL AS present,
        CASE WHEN ${intact} THEN n.body END AS body FROM work_papers p
        LEFT JOIN notes n ON n.user_id=p.user_id AND n.note_id=p.note_id
        WHERE p.user_id=? AND p.scope=? AND p.topic_id=? AND p.work_date=? AND p.kind=?`).get(...params, kind) as Paper | undefined;
    }
    function protectedPaper(kind: string, paper?: Paper) {
      if (paper?.present && !paper.body) return true;
      if (paper && !paper.present && notes.getOp(user, paper.note_id)) return true;
      return !!db.prepare(`SELECT 1 FROM work_papers p JOIN note_reuses r ON r.user_id=p.user_id AND r.source_id=p.note_id
        JOIN notes n ON n.user_id=r.user_id AND n.note_id=r.note_id
        WHERE p.user_id=? AND p.scope=? AND p.topic_id=? AND n.work_date=? AND p.kind=? LIMIT 1`).get(...params, kind);
    }
    function save(paper: Paper | undefined, body: string, height: number, items?: Tasks) {
      const kind = items ? 'note' : 'board', formatVersion = items ? 2 : 1;
      const noteId = paper?.note_id ?? 'wj-' + randomUUID();
      if (!parseNoteBody(body, formatVersion)) throw Error('手账内容超出纸面限制');
      const index = () => {
        if (!items?.size) return;
        const put = db.prepare(`INSERT INTO work_tasks VALUES (?,?,?,?) ON CONFLICT(user_id,note_id,task_key)
          DO UPDATE SET progress=excluded.progress`);
        for (const [task, { progress }] of items) put.run(user, noteId, task, progress);
      };
      if (!paper?.present) {
        const placement = { ...position(db, user, date, items ? 420 : 460, height), color: items ? NOTE_COLORS[0] : SKETCH_COLOR };
        // create 自带事务且没有回调。先预约随机贴号和索引，原生创建回执与正文同一事务。
        // 中断后，只有未落纸且无回执的预约可重放；未落纸的索引不参与统计、匹配和提示。
        notes.tx(() => {
          if (!paper) db.prepare('INSERT INTO work_papers VALUES (?,?,?,?,?,?,?,1)').run(...params, kind, titleKey, noteId);
          else db.prepare('DELETE FROM work_tasks WHERE user_id=? AND note_id=?').run(user, noteId);
          index();
        });
        const result = notes.create(user, { noteId, opId: noteId, workDate: date, placement, body, formatVersion });
        if ('error' in result || !result.created) throw Error('手账原件创建失败');
      } else if (body !== paper.body) {
        // 已画过的整张旧流程随旧片段再次到达时，不拿旧图替换后来的补充。
        if (!items && db.prepare('SELECT 1 FROM note_revisions WHERE user_id=? AND note_id=? AND body=?')
          .get(user, noteId, body)) return;
        const result = notes.saveBody(user, { noteId, opId: randomUUID(), body, formatVersion, baseRev: paper.auto_rev }, () => {
          const changed = db.prepare(`UPDATE work_papers SET auto_rev=auto_rev+1,title_key=CASE WHEN topic_id=? THEN title_key ELSE ? END
            WHERE user_id=? AND note_id=? AND auto_rev=?`).run(titleKey, titleKey, user, noteId, paper.auto_rev);
          // 同一事务内再核对行版本，涵盖读取后到写入前发生的移位或接力。
          if (!changed.changes || lookup(kind)?.body !== body) throw Error('手账原件已更改');
          index();
        });
        if ('error' in result) throw Error('手账原件保存冲突');
      }
      if (items) onPaper?.(noteId);
    }

    const paper = lookup('note');
    if (protectedPaper('note', paper)) return;
    const current = paper?.body ? unpack(paper.body) : { title, facts: new Map<string, string>(), tasks: new Map() as Tasks };
    for (const raw of topic.text.split(/\r?\n|(?<=[。！？])|(?<=[.!?])\s+/u)) {
      const fact = line(raw).replace(/^(?:•|[-*])\s+/u, '');
      const factKey = key(fact);
      if (normalized(fact) && factKey !== titleKey && !current.facts.has(factKey)) current.facts.set(factKey, fact);
    }
    for (const [task, { label, progress }] of incoming) {
      // 只看该日及之前的确切同项。补记旧日不能偷看未来，也不能把已有进度清零或重开。
      const previous = db.prepare(`SELECT MAX(t.progress) AS progress,MIN(${intact}) AS untouched FROM ${tasks}
        WHERE p.user_id=? AND p.scope=? AND p.topic_id=? AND p.work_date<=? AND t.task_key=?`)
        .get(...params, task) as { progress: number | null; untouched: number | null };
      if (previous.progress === null || previous.untouched && progress > previous.progress) addTask(current.tasks, label, progress);
    }
    if (current.facts.size || current.tasks.size) {
      const rows = ['❖' + current.title, ...[...current.facts.values()].map(f => '• ' + f),
        ...[...current.tasks.values()].map(t => marks[t.progress] + ' ' + t.label)];
      const body = JSON.stringify({ version: 2, text: rows.join('\n'), marks: { v: 1, hl: {} }, images: [] });
      const height = rows.reduce((h, s) => h + 30 * Math.ceil(units(s) / 20), 96);
      save(paper, body, Math.min(940, Math.max(260, height)), current.tasks);
    }
    const steps = topic.diagram?.map(line);
    if (!steps || steps.length < 3 || steps.length > 5 || new Set(steps.map(key)).size !== steps.length ||
        steps.some(s => !/[\p{L}\p{N}]/u.test(s) || units(s) > 17 || /data:|[<>→]/i.test(s))) return;
    const board = lookup('board');
    if (protectedPaper('board', board)) return;
    const sheet = diagram(current.title, steps);
    save(board, JSON.stringify(sheet), sheet.canvasHeight);
  }

  function counts() {
    const totals = db.prepare(`SELECT COUNT(*) FILTER (WHERE p.kind='note') AS notes,
      COUNT(*) FILTER (WHERE p.kind='board') AS boards FROM ${papers} WHERE p.user_id=? AND n.deleted=0`)
      .get(user) as { notes: number; boards: number };
    const result = db.prepare(`SELECT COUNT(*) AS open FROM (SELECT 1 FROM ${tasks} WHERE p.user_id=?
      GROUP BY p.scope,p.topic_id,t.task_key HAVING MAX(t.progress)<2 AND MIN(${intact}))`).get(user);
    return { notes: totals.notes, boards: totals.boards, open: Number(result!.open) };
  }

  function hints(date: string, scope: string): { title: string; labels: string[] }[] {
    const recent = db.prepare(`SELECT p.topic_id,p.note_id,MAX(p.work_date) AS day FROM ${papers}
      WHERE p.user_id=? AND p.scope=? AND p.work_date<=? AND p.kind='note'
      GROUP BY p.topic_id ORDER BY day DESC,p.topic_id LIMIT 6`).all(user, scope, date);
    const read = db.prepare(`SELECT n.body FROM ${papers} WHERE p.user_id=? AND p.note_id=? AND ${intact}`);
    return recent.flatMap(({ topic_id, note_id }) => {
      const last = read.get(user, note_id);
      if (!last) return [];
      const pending = db.prepare(`SELECT t.task_key,p.note_id FROM ${tasks}
        WHERE p.user_id=? AND p.scope=? AND p.topic_id=? AND p.work_date<=? GROUP BY t.task_key
        HAVING MAX(t.progress)<2 AND MIN(${intact}) ORDER BY MAX(p.work_date) DESC,t.task_key LIMIT 8`)
        .all(user, scope, topic_id, date);
      const labels: string[] = [];
      for (const task of pending) {
        const source = read.get(user, task.note_id);
        const item = source && unpack(String(source.body)).tasks.get(String(task.task_key));
        if (item) labels.push(item.label);
      }
      return [{ title: unpack(String(last.body)).title, labels }];
    });
  }

  return { apply, counts, hints };
}
