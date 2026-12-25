import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, normalize, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanProject, cleanWorkText, localFingerprint } from './work-privacy.ts';

export type WorkEvent = {
  source: 'codex' | 'antigravity' | 'git' | 'lark';
  time: number;
  project: string;
  user?: string;
  reply?: string;
  subject?: string;
  selfSent?: true;
  scope?: string;
  pictures?: { link: string; caption: string }[];
};
type Source = 'codex' | 'antigravity';
type Selection = { events: WorkEvent[]; roots: string[] };
type Options = { codexHome?: string; antigravityHomes?: string[] };
type RecordData = Record<string, unknown>;
const record = (value: unknown): value is RecordData => !!value && typeof value === 'object' && !Array.isArray(value);
const UUID = '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
const THREAD = new RegExp('^' + UUID + '$', 'i');
const ROLLOUT = new RegExp('^rollout-\\d{4}-\\d\\d-\\d\\dT\\d\\d-\\d\\d-\\d\\d(?:\\.\\d+)?Z?-' + UUID + '\\.jsonl$', 'i');

function localPath(value: unknown): string {
  if (typeof value !== 'string' || !isAbsolute(value) || /^[\\/]{2}|[\p{Cc}\p{Cf}]|[\\/]\.\.[\\/]/u.test(value)) return '';
  return normalize(value);
}

// 只认明确的工作目录字段，绝不从聊天、当前打开的文件或终端命令猜 Git 目录。
function workspace(text: string) {
  const meta = /^\s*<ADDITIONAL_METADATA>([\s\S]*?)<\/ADDITIONAL_METADATA>/.exec(text)?.[1].trim();
  if (!meta) return '';
  if (meta.startsWith('{')) {
    try {
      const item = JSON.parse(meta);
      return localPath(item.cwd ?? item.workspace ?? item.workspace_root);
    } catch { return ''; }
  }
  return localPath(/^\s*(?:cwd|current working directory|workspace(?:[ _](?:path|root|directory))?)\s*[:=][ \t]*(.+)$/im.exec(meta)?.[1].trim());
}

function delegated(meta: RecordData) {
  const source = meta.source;
  return !!(meta.agent_nickname || meta.agent_role || meta.forked_from_id || meta.parent_thread_id ||
    (typeof source === 'string' && /^(?:subagent|agent|fork)$/i.test(source)) ||
    (record(source) && ('subagent' in source || 'agent' in source || 'fork' in source)));
}

// 每份会话自己配对。先保留未答的原问，只有真正的终答出现才补 reply，并按终答时间跨日归属。
function links(value: string, thread: string) {
  const pictures: NonNullable<WorkEvent['pictures']> = [];
  // 只取终答的可见图片说明。严格限定为当前会话，后续还要核对自动归档来源指纹。
  if (!THREAD.test(thread) || value.length > 256 * 1024 || /<|~~~|\x60{3}/.test(value)) return pictures;
  for (const m of value.matchAll(/!\[([^\]\n]{2,120})\]\(([^()\n]{1,1024})\)/g)) {
    let path = '';
    try {
      const raw = m[2].trim();
      path = localPath(/^file:\/\/\//i.test(raw) ? fileURLToPath(raw) :
        decodeURIComponent(raw).replace(/^\/(?=[a-z]:[\\/])/i, ''));
    } catch { continue; }
    const caption = cleanWorkText(m[1], 120);
    if (path && basename(dirname(path)).toLowerCase() === thread.toLowerCase() && caption === m[1].trim() &&
        !/^(?:图片|配图|图像|示例|预览|截图|效果图|image|preview|generated image|photo|result)[\s\d]*$/i.test(caption)) {
      pictures.push({ link: localFingerprint(path), caption });
    }
    if (pictures.length >= 8) break;
  }
  return pictures;
}

function conversation(source: Source, thread: string) {
  const roots = new Set<string>(), events: WorkEvent[] = [];
  let cwd = '', excluded = false, current: WorkEvent | undefined;
  let lastQuestion = '', askedAt = 0, primary = false, final = false;
  function flush() {
    if (current) events.push(current);
    current = undefined;
  }
  function ask(value: string, time: number, fromMessage = false) {
    const user = cleanWorkText(value, 180);
    if (!user) { flush(); return; }
    const name = cleanProject(cwd);
    if (name) roots.add(cwd);
    const project = name || (source === 'codex' ? 'Codex' : 'Antigravity');
    // 新版会同时写 response_item 和 event_msg，两份相同输入不能算成两次追问。
    if (current && !current.reply && lastQuestion === user && primary !== fromMessage && Math.abs(time - askedAt) < 60_000) {
      primary = true;
      return;
    }
    const prior = current ?? events.at(-1);
    const follow = prior?.project === project && time >= prior.time && time - prior.time < 86_400_000 &&
      (value.includes('send_user_message_question_reply') ||
        /^(?:不对|不是|应该|改为|改成|继续|再|另外|刚才|上面|这个|这样|那|还有|确认|按你|直接|不要|不用|我说|actually\b|instead\b|continue\b|also\b)/i.test(user));
    const prefix = follow && prior?.user && user.length < 160 ? prior.user.slice(0, Math.min(68, 176 - user.length)) : '';
    if (!follow || current?.reply) flush();
    current = { source, time, project, scope: localFingerprint(name ? resolve(cwd) : source + ':' + thread),
      user: prefix ? prefix + ' → ' + user : user };
    lastQuestion = user;
    askedAt = time;
    primary = fromMessage;
    final = false;
  }
  function answer(value: unknown, time: number, explicit: boolean) {
    if (!current || time < askedAt || (!explicit && (primary || final))) return;
    const reply = cleanWorkText(value, 240);
    const pictures = explicit && typeof value === 'string' ? links(value, thread) : [];
    if (!reply && !pictures.length) return;
    if (pictures.length) current.pictures = pictures;
    if (reply) current.reply = reply;
    current.time = time;
    final = explicit;
  }
  function codex(row: RecordData) {
    const p = row.payload;
    if (!record(p)) return;
    if (row.type === 'session_meta' || row.type === 'turn_context') {
      if (row.type === 'session_meta' && delegated(p)) excluded = true;
      if (p.cwd !== undefined) cwd = localPath(p.cwd);
      return;
    }
    const time = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : NaN;
    if (!Number.isFinite(time)) return;
    if (row.type === 'response_item' && p.type === 'message' && Array.isArray(p.content)) {
      const user = p.role === 'user';
      if (!user && !(p.role === 'assistant' && p.phase === 'final_answer')) return;
      const text = p.content.filter(item => item?.type === (user ? 'input_text' : 'output_text') &&
        typeof item.text === 'string').map(item => item.text).join('\n');
      if (user) ask(text, time, true);
      else answer(text, time, true);
    } else if (row.type === 'event_msg') {
      if (p.type === 'user_message' && typeof p.message === 'string') ask(p.message, time);
      if (p.type === 'agent_message' && (!p.phase || p.phase === 'final_answer')) answer(p.message, time, !!p.phase);
      if (p.type === 'turn_aborted' && current && !final) {
        delete current.reply;
        current.time = askedAt;
      }
      if (p.type === 'turn_aborted' || p.type === 'task_started' || p.type === 'task_complete') flush();
    }
  }
  function antigravity(row: RecordData) {
    if (row.status !== 'DONE' || typeof row.content !== 'string' || typeof row.created_at !== 'string') return;
    const time = Date.parse(row.created_at);
    if (!Number.isFinite(time)) return;
    if (row.type === 'USER_INPUT') {
      const match = /^\s*<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/.exec(row.content);
      if (!match || row.source !== 'USER_EXPLICIT') { flush(); return; }
      cwd = workspace(row.content.slice(match[0].length)) || cwd;
      ask(match[1], time);
    } else if (row.type === 'PLANNER_RESPONSE' && row.source === 'MODEL' && !row.tool_call &&
        (!row.tool_calls || (Array.isArray(row.tool_calls) && !row.tool_calls.length))) {
      answer(row.content, time, true);
    }
  }
  return {
    feed(line: string) {
      if (excluded) return;
      let row;
      try { row = JSON.parse(line); } catch { return; }
      if (record(row)) (source === 'codex' ? codex : antigravity)(row);
    },
    skip(prefix: string) {
      // 超长工具结果不截断当前问答，超长用户消息则切断配对，避免把后一轮终答记在前一个问题上。
      if (/"(?:user_message|USER_INPUT)"|"role"\s*:\s*"user"/.test(prefix)) flush();
    },
    result(): Selection {
      flush();
      return excluded ? { events: [], roots: [] } : { events, roots: [...roots] };
    },
  };
}

// 只枚举固定层级。符号链接、目录联接、指向其它地方的父目录及多硬链文件一概跳过。
async function direct(path: string) {
  return (await lstat(path)).isDirectory() && relative(path, await realpath(path)) === '';
}

async function children(path: string, pattern: RegExp, files = false): Promise<string[]> {
  try {
    if (!await direct(path)) return [];
    return (await readdir(path, { withFileTypes: true }))
      .filter(e => (files ? e.isFile() : e.isDirectory()) && pattern.test(e.name)).map(e => join(path, e.name));
  } catch { return []; }
}

async function* transcripts(options: Options): AsyncGenerator<[Source, string]> {
  const home = localPath(options.codexHome);
  if (home) for (const folder of ['sessions', 'archived_sessions']) {
    const base = resolve(home, folder);
    if (folder === 'archived_sessions') for (const path of await children(base, ROLLOUT, true)) yield ['codex', path];
    for (const y of await children(base, /^20\d\d$/))
      for (const m of await children(y, /^(?:0[1-9]|1[0-2])$/))
        for (const d of await children(m, /^(?:0[1-9]|[12]\d|3[01])$/))
          for (const path of await children(d, ROLLOUT, true)) yield ['codex', path];
  }
  for (const ag of options.antigravityHomes ?? []) {
    if (!localPath(ag)) continue;
    for (const thread of await children(join(ag, 'brain'), THREAD)) {
      const generated = join(thread, '.system_generated'), logs = join(generated, 'logs');
      if (await direct(generated).catch(() => false) && await direct(logs).catch(() => false))
        yield ['antigravity', join(logs, 'transcript.jsonl')];
    }
  }
}

function version(stat: BigIntStats) {
  return stat.isFile() && stat.nlink === 1n && stat.size > 0n
    ? [stat.dev, stat.ino, stat.birthtimeNs, stat.mtimeNs, stat.ctimeNs, stat.size].join(':') : '';
}

async function select(path: string, source: Source, expected: string, continuing: () => boolean) {
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await file.stat({ bigint: true });
    if (version(stat) !== expected) return;
    const reader = conversation(source, source === 'codex' ? basename(path).slice(-42, -6) : basename(dirname(dirname(dirname(path)))));
    // 超过上限的整行通常是工具回传的图片或长日志，直接跳到换行符，绝不拼成大字符串。
    const stream = file.createReadStream({ autoClose: false, end: Number(stat.size) - 1, highWaterMark: 128 * 1024 });
    let carry = '', skipping = false;
    for await (const part of stream.setEncoding('utf8')) {
      if (!continuing()) return;
      const pieces = part.split('\n');
      for (let i = 0; i < pieces.length; i++) {
        if (!skipping && carry.length + pieces[i].length > 512 * 1024) {
          reader.skip(carry.slice(0, 2048));
          skipping = true;
        }
        if (!skipping) carry += pieces[i];
        if (i === pieces.length - 1) continue;
        if (carry && !skipping) reader.feed(carry);
        carry = '';
        skipping = false;
      }
    }
    if (carry && !skipping) reader.feed(carry);
    const after = await file.stat({ bigint: true });
    // 正在使用的日志会继续追加。只取打开时的长度，新增尾部下一轮再读，避免一次追加使整段历史缺席。
    if (version(after) === expected || (after.size > stat.size && after.nlink === 1n && after.ino === stat.ino &&
        after.dev === stat.dev && after.birthtimeNs === stat.birthtimeNs)) return reader.result();
  } finally { await file.close(); }
}

// 自定义来源时绝不回落到其它真实目录。缓存只驻留本机内存，仅含已清理的片段和本地 Git 候选目录。
export function createWorkSources(options: Options = {
  codexHome: process.env.CODEX_HOME || join(homedir(), '.codex'),
  antigravityHomes: ['antigravity', 'antigravity-cli'].map(name => join(homedir(), '.gemini', name)),
}) {
  const cache = new Map<string, { version: string; data: Selection }>();
  return async (continuing = () => true): Promise<Selection> => {
    const active = new Set<string>(), roots = new Set<string>(), events: WorkEvent[] = [];
    for await (const [source, path] of transcripts(options)) {
      if (!continuing()) return { roots: [], events: [] };
      try {
        if (active.has(path)) continue;
        const key = version(await lstat(path, { bigint: true }));
        if (!key || relative(path, await realpath(path))) continue;
        active.add(path);
        const previous = cache.get(path);
        const data = previous?.version === key ? previous.data : await select(path, source, key, continuing);
        if (!data) continue;
        cache.set(path, { version: key, data });
        for (const event of data.events) events.push({ ...event });
        for (const dir of data.roots) roots.add(dir);
      } catch { /* 会话轮转或被占用，下一轮再看，不记录文件位置或异常原文。 */ }
    }
    for (const path of cache.keys()) if (!active.has(path)) cache.delete(path);
    return { events: events.sort((a, b) => a.time - b.time), roots: [...roots] };
  };
}
