import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { cleanWorkText } from './work-privacy.ts';
import type { WorkEvent } from './work-sources.ts';

type Active = () => boolean;
type Run = (args: string[], input: string, active: Active, profile?: string) => Promise<unknown>;
type Options = { start: number; end: number; active: Active; account?: string; run?: Run };
type Result = { events: WorkEvent[]; issue?: 'unavailable' | 'retry' | 'partial'; account?: string };
type Row = Record<string, unknown>;
const row = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);
const userId = (v: unknown): v is string => typeof v === 'string' && /^ou_[\w-]{1,128}$/.test(v);
// 飞书标识区分大小写，不能用会在 Windows 上折叠大小写的路径指纹。
const digest = (...ids: string[]) => createHash('sha256').update(JSON.stringify(ids)).digest('hex');
const unavailable = (): never => { throw Error('unavailable'); };
const retry = (): never => { throw Error('retry'); };
const PAGE = 30, PAGES = 4;

// 个人版只认本机 npm 官方包中的原生程序。绕过 cmd、PATH、自动安装和自动恢复脚本。
const runCli: Run = async (args, input, active, profile) => {
  const { APPDATA, USERPROFILE, LOCALAPPDATA, SystemRoot, TEMP, TMP } = process.env;
  if (process.platform !== 'win32' || !APPDATA || !/^[a-z]:[\\/]/i.test(APPDATA)) return unavailable();
  const exe = join(APPDATA, 'npm', 'node_modules', '@larksuite', 'cli', 'bin', 'lark-cli.exe');
  if (!(await lstat(exe).catch(() => null))?.isFile() ||
      (await realpath(exe)).toLowerCase() !== exe.toLowerCase()) return unavailable();
  const env = {
    APPDATA, USERPROFILE, LOCALAPPDATA, SystemRoot, TEMP, TMP,
    LARKSUITE_CLI_PROFILE: profile ?? process.env.LARKSUITE_CLI_PROFILE,
    LARKSUITE_CLI_NO_UPDATE_NOTIFIER: '1', LARKSUITE_CLI_NO_SKILLS_NOTIFIER: '1',
  };
  if (!active()) return retry();
  return new Promise((resolve, reject) => {
    const child = execFile(exe, args, {
      env, cwd: dirname(exe), windowsHide: true, shell: false, encoding: 'utf8',
      timeout: 12_000, maxBuffer: 4 * 1024 * 1024,
    }, (error, output) => {
      clearInterval(timer);
      // 原始异常、stderr 和命令行可能含个人信息，全部在此丢弃。
      if (error) return reject(Error([2, 3, 6, 10, 'ENOENT', 'EACCES'].includes(error.code ?? '') ? 'unavailable' : 'retry'));
      try { resolve(JSON.parse(output)); } catch { reject(Error('retry')); }
    });
    const timer = setInterval(() => { if (!active()) child.kill(); }, 150);
    child.stdin?.on('error', () => child.kill());
    child.stdin?.end(input);
  });
};

function identity(raw: unknown) {
  if (!row(raw) || raw.ok === false || raw.identity !== 'user' || raw.available !== true ||
      typeof raw.profile !== 'string' || !raw.profile || raw.profile.length > 128 || /[\p{Cc}\p{Cf}]/u.test(raw.profile) ||
      typeof raw.appId !== 'string' || !/^cli_[\w-]{1,128}$/.test(raw.appId) ||
      (raw.brand !== 'feishu' && raw.brand !== 'lark') ||
      !row(raw.onBehalfOf) || !userId(raw.onBehalfOf.openId)) return unavailable();
  const id = raw.onBehalfOf.openId;
  return { id, profile: raw.profile, name: raw.onBehalfOf.userName, account: digest(raw.brand, raw.appId, raw.profile, id) };
}
type Self = ReturnType<typeof identity>;

// 搜索片段可能截断。只去除官方高亮标记，不猜测提及对象，也不尝试展开引用、附件或消息卡片。
function preview(raw: string, self: Self) {
  if (raw.length > 32_768) return '';
  const text = raw.replace(/<\/?h>/g, '');
  const check = text.normalize('NFKC').replace(/\p{Cf}/gu, '').toLowerCase();
  if (/[<>@]|&(?:#\w+|lt|gt|commat);|^\s*(?:引用|回复|转发|quote|forward)\s*:|(?:ou|oc|om|omt|cli|on)_[\w-]+/m.test(check)) return '';
  if (typeof self.name === 'string' && self.name.trim() &&
      check.includes(self.name.trim().normalize('NFKC').toLowerCase())) return '';
  return cleanWorkText(text, 180);
}

// 仅用 search:message。快捷搜索会继续拉取明细，这里直连搜索接口，严格复核每条命中的发送人。
export async function readWorkLark({ start, end, active, account, run = runCli }: Options): Promise<Result> {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= end) return { events: [], issue: 'retry' };
  const deadline = Date.now() + 60_000;
  const running = () => {
    try { return active() && Date.now() < deadline; } catch { return false; }
  };
  async function call(args: string[], input = '', profile?: string) {
    if (!running()) return retry();
    const raw = await run([...args, '--as', 'user'], input, running, profile);
    if (!running()) return retry();
    return raw;
  }
  try {
    const self = identity(await call(['whoami']));
    if (account !== undefined && account !== self.account) return unavailable();
    async function verify() {
      if (identity(await call(['whoami'])).account !== self.account) return unavailable();
    }
    // 搜索区间只接受整秒。向外取整后按返回的创建时间复核半开区间。
    const iso = (seconds: number) => new Date(seconds * 1000).toISOString().replace('.000Z', 'Z');
    const time_range = { start_time: iso(Math.floor(start / 1000)), end_time: iso(Math.ceil(end / 1000)) };
    const input = JSON.stringify({ query: '', filter: { time_range, from_types: ['user'], from_ids: [self.id] } });
    const cursors = new Set<string>(), seen = new Set<string>();
    const events: WorkEvent[] = [];
    let token: string | undefined;
    let count = 0, missing = false, received = false;
    for (let page = 1; ; page++) {
      const params = { user_id_type: 'open_id', page_size: PAGE, page_token: token };
      // jq 限定 JSON 响应，防止 CLI 自动另存文件。发送者筛选经标准输入传入。
      const raw = await call(['api', 'POST', '/open-apis/im/v1/messages/search', '--params', JSON.stringify(params),
        '--data', '-', '--jq', '.'], input, self.profile);
      if (!row(raw) || raw.ok !== true || raw.identity !== 'user' || !row(raw.data)) return retry();
      const data = raw.data;
      const items = data.items ?? (data.total === 0 ? [] : undefined);
      if (typeof data.has_more !== 'boolean' || !Array.isArray(items) || items.length > PAGE || !items.every(row)) return retry();
      count += items.length;
      if (data.notice || (data.has_more && page >= PAGES) ||
          (!data.has_more && typeof data.total === 'number' && data.total > count)) {
        await verify();
        return { events: [], issue: 'partial', account: self.account };
      }
      for (const item of items) {
        const m = item.meta_data;
        if (!row(m) || typeof m.type !== 'string') return retry();
        if (m.type !== 'text' || m.from_id !== self.id || m.deleted || m.parent_id || m.root_id) continue;
        if (typeof m.message_id !== 'string' || !/^om_[\w-]{1,128}$/.test(m.message_id) ||
            typeof m.chat_id !== 'string' || !/^oc_[\w-]{1,128}$/.test(m.chat_id) ||
            typeof m.create_time !== 'string') return retry();
        if (item.id !== undefined && item.id !== m.message_id) continue;
        const time = Date.parse(m.create_time);
        if (!Number.isFinite(time)) return retry();
        if (time < start || time >= end || seen.has(m.message_id)) continue;
        if (typeof item.display_info !== 'string' || !item.display_info.trim()) { missing = true; continue; }
        received = true;
        seen.add(m.message_id);
        const user = preview(item.display_info, self);
        if (user) events.push({ source: 'lark', selfSent: true, project: '飞书', time, user, scope: digest(self.account, m.chat_id) });
      }
      if (!data.has_more) break;
      if (typeof data.page_token !== 'string' || !data.page_token || data.page_token.length > 4096 ||
          cursors.has(data.page_token)) return retry();
      token = data.page_token;
      cursors.add(token);
    }
    await verify();
    // 若搜索响应整体不再提供片段，保留进度等待重试，绝不改查详情。
    if (missing && !received) return retry();
    return { events: events.sort((a, b) => a.time - b.time), account: self.account };
  } catch (error) {
    return { events: [], issue: error instanceof Error && error.message === 'unavailable' ? 'unavailable' : 'retry' };
  }
}
