import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { cleanWorkText } from './work-privacy.ts';
import type { WorkEvent } from './work-sources.ts';

type Active = () => boolean;
type Run = (args: string[], input: string, active: Active, profile?: string, retryFeishu?: boolean) => Promise<unknown>;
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
const transport = 'search-transport';

// 仅飞书搜索直连中断时读取当前用户的手动代理。只接受一个明确的回环地址，
// 再由 Windows 确认该网址没有被排除。脚本不接收参数，也不读取飞书资料。
const proxyCheck = String.raw`$ErrorActionPreference='Stop'
$p=Get-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'
if($p.ProxyEnable -ne 1 -or $p.AutoConfigURL -or $p.ProxyServer -notmatch '^(?:http://)?127\.0\.0\.1:([1-9][0-9]{0,4})$'){exit 0}
$port=[int]$Matches[1]
if($port -gt 65535){exit 0}
$target=[Uri]'https://open.feishu.cn/open-apis/im/v1/messages/search'
$proxy=[Net.WebRequest]::GetSystemWebProxy()
if(!$proxy.IsBypassed($target) -and $proxy.GetProxy($target).AbsoluteUri -eq "http://127.0.0.1:$port/"){[Console]::Write($port)}`;

export function loopbackProxy(port: string) {
  if (!/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65535) return;
  return 'http://127.0.0.1:' + port;
}

function searchProxy() {
  const { SystemRoot, USERPROFILE, APPDATA, LOCALAPPDATA, TEMP, TMP } = process.env;
  if (!SystemRoot || process.platform !== 'win32') return;
  const ps = join(SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return new Promise<string | undefined>(resolve => {
    execFile(ps, ['-NoLogo', '-NonInteractive', '-NoProfile', '-Command', proxyCheck], {
      env: { SystemRoot, USERPROFILE, APPDATA, LOCALAPPDATA, TEMP, TMP }, cwd: dirname(ps),
      windowsHide: true, shell: false, encoding: 'utf8', timeout: 2500, maxBuffer: 4096,
    }, (err, port) => resolve(err ? undefined : loopbackProxy(port)));
  }).catch(() => undefined);
}

// 个人版只认本机 npm 官方包中的原生程序。绕过 cmd、PATH、自动安装和自动恢复脚本。
const runCli: Run = async (args, input, active, profile, retryFeishu) => {
  const { APPDATA, USERPROFILE, LOCALAPPDATA, SystemRoot, TEMP, TMP } = process.env;
  if (process.platform !== 'win32' || !APPDATA || !/^[a-z]:[\\/]/i.test(APPDATA)) return unavailable();
  const exe = join(APPDATA, 'npm', 'node_modules', '@larksuite', 'cli', 'bin', 'lark-cli.exe');
  if (!(await lstat(exe).catch(() => null))?.isFile() ||
      (await realpath(exe)).toLowerCase() !== exe.toLowerCase()) return unavailable();
  const env: NodeJS.ProcessEnv = {
    APPDATA, USERPROFILE, LOCALAPPDATA, SystemRoot, TEMP, TMP,
    LARKSUITE_CLI_PROFILE: profile ?? process.env.LARKSUITE_CLI_PROFILE,
    LARKSUITE_CLI_NO_UPDATE_NOTIFIER: '1', LARKSUITE_CLI_NO_SKILLS_NOTIFIER: '1',
  };
  if (retryFeishu && active()) {
    const proxy = await searchProxy();
    if (proxy) env.HTTPS_PROXY = proxy;
  }
  if (!active()) return retry();
  return new Promise((resolve, reject) => {
    const child = execFile(exe, args, {
      env, cwd: dirname(exe), windowsHide: true, shell: false, encoding: 'utf8',
      timeout: 12_000, maxBuffer: 4 * 1024 * 1024,
    }, (error, output) => {
      clearInterval(timer);
      // 原始异常、stderr 和命令行可能含个人信息，全部在此丢弃。
      if (error && (error.killed || error.code === 4)) return reject(Error(transport));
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
  return { id, profile: raw.profile, feishu: raw.brand === 'feishu', name: raw.onBehalfOf.userName, account: digest(raw.brand, raw.appId, raw.profile, id) };
}
type Self = ReturnType<typeof identity>;

// 实际搜索卡片为“会话名换行本人名: 正文”。群名可能也含本人名，只认发送人行，不把头部当正文。
// undefined 表示卡片格式无法核对，空串表示认识格式但内容应被隐私筛选剔除。
function preview(raw: string, self: Self) {
  if (raw.length > 32_768) return '';
  const name = typeof self.name === 'string' ? self.name.trim() : '';
  const fragment = raw.replace(/<\/?h>/g, '').replace(/\r\n?/g, '\n').trim();
  const line = fragment.indexOf('\n');
  function withoutSender(value: string) {
    if (!name || !value.startsWith(name)) return;
    const rest = value.slice(name.length);
    if (/^[ \t]*[:：]/.test(rest)) return rest.replace(/^[ \t]*[:：]\s*/, '');
  }
  // 优先取第二行的发送人，避免同名会话头部混入。单行也兼容没有标题、没有发送人的纯片段。
  const text = line >= 0 ? withoutSender(fragment.slice(line + 1)) :
    withoutSender(fragment) ?? (/^[^:：]{1,80}[:：]/.test(fragment) ? undefined : fragment);
  if (text === undefined) return;
  const check = text.normalize('NFKC').replace(/\p{Cf}/gu, '').toLowerCase();
  if (/[<>@]|&(?:#\w+|lt|gt|commat);|^\s*(?:引用|回复|转发|quote|forward)\s*:|(?:ou|oc|om|omt|cli|on)_[\w-]+/m.test(check)) return '';
  if (/\n[^\n:]{1,64}:/.test(check) || (name && check.includes(name.normalize('NFKC').toLowerCase()))) return '';
  return cleanWorkText(text, 180);
}

// 仅用 search:message。快捷搜索会继续拉取明细，这里直连搜索接口，严格复核每条命中的发送人。
export async function readWorkLark({ start, end, active, account, run = runCli }: Options): Promise<Result> {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= end) return { events: [], issue: 'retry' };
  const deadline = Date.now() + 60_000;
  const running = () => {
    try { return active() && Date.now() < deadline; } catch { return false; }
  };
  async function call(args: string[], input = '', profile?: string, retryFeishu = false) {
    if (!running()) return retry();
    const raw = await run([...args, '--as', 'user'], input, running, profile, retryFeishu);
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
      const search = (retryFeishu = false) => call(['api', 'POST', '/open-apis/im/v1/messages/search', '--params', JSON.stringify(params),
        '--data', '-', '--jq', '.'], input, self.profile, retryFeishu);
      // 网络偶尔会在响应前断开。只对这页只读搜索重试一次，不重放已成功的页面。
      let raw: unknown;
      try { raw = await search(); }
      catch (error) {
        if (!(error instanceof Error) || error.message !== transport || !running()) throw error;
        await verify();
        try { raw = await search(self.feishu); }
        catch (second) {
          // 首次连接就失败时按断网退避。翻页才连续断开时，下一轮改查较小的时间段，
          // 整段重新核对，不能把前几页写入或把整段标为已完成。
          if (page === 1 || !(second instanceof Error) || second.message !== transport || !running()) throw second;
          await verify();
          return { events: [], issue: 'partial', account: self.account };
        }
      }
      if (!row(raw) || raw.ok !== true || raw.identity !== 'user' || !row(raw.data)) return retry();
      const data = raw.data;
      const items = data.items ?? (data.total === 0 ? [] : undefined);
      if (typeof data.has_more !== 'boolean' || !Array.isArray(items) || items.length > PAGE || !items.every(row)) return retry();
      count += items.length;
      // 给下一页两次 12 秒请求和账号核验留出时间，避免每轮都在同一页到期。
      if (data.notice || (data.has_more && (page >= PAGES || deadline - Date.now() < 28_000)) ||
          (!data.has_more && typeof data.total === 'number' && data.total > count)) {
        await verify();
        return { events: [], issue: 'partial', account: self.account };
      }
      for (const item of items) {
        const m = item.meta_data;
        if (!row(m) || typeof m.type !== 'string') return retry();
        if (m.type.toLowerCase() !== 'text' || m.from_id !== self.id || m.deleted || m.parent_id || m.root_id) continue;
        if (typeof m.message_id !== 'string' || !/^om_[\w-]{1,128}$/.test(m.message_id) ||
            typeof m.chat_id !== 'string' || !/^oc_[\w-]{1,128}$/.test(m.chat_id) ||
            typeof m.create_time !== 'string') return retry();
        if (item.id !== undefined && item.id !== m.message_id) continue;
        const time = Date.parse(m.create_time);
        if (!Number.isFinite(time)) return retry();
        if (time < start || time >= end || seen.has(m.message_id)) continue;
        if (typeof item.display_info !== 'string' || !item.display_info.trim()) { missing = true; continue; }
        const user = preview(item.display_info, self);
        if (user === undefined) { missing = true; continue; }
        received = true;
        seen.add(m.message_id);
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
