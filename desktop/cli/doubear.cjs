#!/usr/bin/env node
// 使用现有桌面会话。输入文件只在调用端读取。仅 sync enable 将授权的目录交给本机服务。
const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');

const SYNC_ERRORS = {
  400: '请核对参数。请选择已有的私人空文件夹，或此前专用于 NotePair 同步的文件夹',
  404: '文件夹同步仅限已安装且支持这项功能的个人定制单机版',
  409: '同步开关或目录与请求不符，请先运行 doubear --target solo sync status 核对',
  503: '文件夹同步暂不可用，请稍后运行 doubear --target solo sync status 核对',
  unknown: '无法确认文件夹同步结果，请先运行 doubear --target solo sync status 核对',
};

// 只核对路径形式，不在 CLI 扫盘。真实路径、文件夹用途及资料区边界由本机服务复核。
function syncRequest({ command, folder, confirm }) {
  if (command === 'sync status') return;
  if (command === 'sync now') return { action: 'now' };
  if (command === 'sync disable') {
    if (confirm !== true) throw Error('请先确认停止本机同步，再用 --confirm 确认');
    return { action: 'disable', confirm };
  }
  if (command !== 'sync enable' || typeof folder !== 'string' || folder.length > 1024 ||
      !/^[A-Za-z]:[\\/][^\\/]/.test(folder) || /[<>:"|?*\x00-\x1f]/.test(folder.slice(2)) ||
      folder.slice(3).split(/[\\/]/).some(part => /[. ]$/.test(part)))
    throw Error('请用 --folder 指定本机已有专用文件夹的绝对路径');
  if (confirm !== true)
    throw Error('先确认私人目录及新旧手账、任务、涂鸦板和照片原图副本（含完整元数据）等将以明文交换，再用 --confirm 确认');
  return { action: 'enable', folder, confirm };
}

// 主机与命令行管道都只转述状态、日期和固定分类计数。路径、正文、账号及诊断原文留在本机。
function syncReceipt(value, command, desktopPending = value?.desktopPending) {
  const { enabled, state, lastRun, published, received, conflicts, skipped, pending, invalid, issue, reasons } = value ?? {};
  const { publishedTotal, receivedTotal, conflictTotal } = value ?? {};
  const count = n => Number.isSafeInteger(n) && n >= 0;
  if (typeof desktopPending !== 'boolean' || enabled !== (state !== 'off') || !['off', 'running', 'idle', 'error'].includes(state) ||
      (command === 'sync disable' && enabled) || (['sync enable', 'sync now'].includes(command) && !enabled) ||
      (lastRun !== null && !(typeof lastRun === 'string' && Number.isFinite(Date.parse(lastRun)) &&
        new Date(lastRun).toISOString() === lastRun)) ||
      ![published, received, conflicts, skipped, pending, invalid, publishedTotal, receivedTotal, conflictTotal].every(count) ||
      published > publishedTotal || received > receivedTotal || conflicts > received ||
      conflicts > conflictTotal || conflictTotal > receivedTotal ||
      ![null, 'folder', 'storage', 'limit', 'incomplete'].includes(issue) ||
      !reasons || typeof reasons !== 'object' || Array.isArray(reasons))
    throw Error(SYNC_ERRORS.unknown);
  const counts = {};
  for (const key of ['privacy', 'unsupported', 'unavailable', 'protected', 'deleted', 'conflict', 'malformed', 'missing', 'limit']) {
    if (!Object.hasOwn(reasons, key)) continue;
    if (!count(reasons[key])) throw Error(SYNC_ERRORS.unknown);
    counts[key] = reasons[key];
  }
  const details = {};
  if (value.details !== undefined) {
    if (!value.details || typeof value.details !== 'object' || Array.isArray(value.details)) throw Error(SYNC_ERRORS.unknown);
    for (const key of ['credential', 'path', 'conversation', 'code', 'drink', 'decoration', 'automatic', 'ownership', 'image', 'format']) {
      if (!Object.hasOwn(value.details, key)) continue;
      if (!count(value.details[key])) throw Error(SYNC_ERRORS.unknown);
      details[key] = value.details[key];
    }
  }
  return { enabled, state, lastRun, published, received, conflicts, skipped, pending, invalid, issue,
    publishedTotal, receivedTotal, conflictTotal, reasons: counts, ...(value.details && { details }), desktopPending };
}

// 管道两端都只返回开关和计数。即使主机以后扩充设置，也不把别的字段带给调用者。
function archiveReceipt(value, antigravity) {
  const { codexPhotos, antigravityPhotos, codexProgress } = value ?? {};
  const { state, archived, skipped, pending } = codexProgress ?? {};
  if (typeof codexPhotos !== 'boolean' || typeof antigravityPhotos !== 'boolean' ||
      (antigravity !== undefined && antigravityPhotos !== (antigravity === 'on')) ||
      !['off', 'unavailable', 'limited', 'retry', 'idle', 'running', 'missing'].includes(state) ||
      ![archived, skipped, pending].every(n => Number.isSafeInteger(n) && n >= 0))
    throw Error('未能确认照片归档状态，请先用 photo archive 核对');
  return { codexPhotos, antigravityPhotos, codexProgress: { state, archived, skipped, pending } };
}

const WORK_COUNTS_CHANGED = '旧报告数量已变化，请重新运行 work status 核对';
// 管道两端只转述开关、状态、计数和固定错误类别，不转发对话、手账或上游诊断。
function workReceipt(value, input) {
  const { enabled, lark, state, pending, notes, boards, open, captions, issue, larkIssue } = value?.status ?? {};
  const { days, weeks } = value?.legacy ?? {};
  if (typeof enabled !== 'boolean' || typeof lark !== 'boolean' || (!enabled && lark) || enabled !== (state !== 'off') ||
      ![pending, notes, boards, open, captions, days, weeks].every(n => Number.isSafeInteger(n) && n >= 0) ||
      !['off', 'unavailable', 'limited', 'retry', 'idle', 'running', 'missing'].includes(state))
    throw Error('对话记手账回执不完整，请用配套的单机版运行 work status 核对');
  if ((input.command === 'work start' && (!enabled || lark !== !!input.lark)) ||
      (input.command === 'work clear-reports' && (days || weeks)))
    throw Error('无法确认操作结果，请先运行 work status 核对');
  const status = { enabled, lark, state, pending, notes, boards, open, captions };
  if (enabled && ['quota', 'request', 'timeout', 'length', 'format', 'filtered', 'local', 'rejected', 'rate', 'auth'].includes(issue))
    status.issue = issue;
  if (lark && ['unavailable', 'retry', 'partial'].includes(larkIssue)) status.larkIssue = larkIssue;
  return { status, legacy: { days, weeks } };
}

// 后台还包含账号、错误记录和其他任务。管道两端都按字段和值重建每日整理回执。
function reviewReceipt(value, retryField = 'nextAt') {
  const { today, configured, days, counts } = value ?? {};
  const invalid = Error('无法确认每日整理进度，请核对单机版和连接');
  const timestamp = s => typeof s === 'string' && Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s;
  const calendarDay = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && timestamp(s + 'T00:00:00.000Z');
  const count = n => Number.isSafeInteger(n) && n >= 0;
  if (!calendarDay(today) || typeof configured !== 'boolean' || !Array.isArray(days)) throw invalid;
  const totals = {};
  for (const key of ['ready', 'empty', 'running', 'waiting', 'stopped', 'queued']) {
    if (!count(counts?.[key])) throw invalid;
    totals[key] = counts[key];
  }
  const recent = [], seen = new Set();
  for (const day of days) {
    const { date, status, attempts } = day ?? {};
    if (!calendarDay(date)) throw invalid;
    if (date === today) continue;
    if (date > today || Date.parse(today) - Date.parse(date) > 7 * 86400000 || seen.has(date) ||
        !['ready', 'empty', 'running', 'failed', 'stopped', 'queued'].includes(status)) throw invalid;
    seen.add(date);
    const row = { date, status };
    if (status === 'failed' || status === 'stopped') {
      if (!count(attempts)) throw invalid;
      row.attempts = attempts;
    }
    if (status === 'failed') {
      if (!timestamp(day[retryField])) throw invalid;
      row.nextAt = day[retryField];
    }
    recent.push(row);
  }
  return { today, configured, days: recent, counts: totals };
}

function profile(options) {
  const { APPDATA, LOCALAPPDATA, DOUBEAR_CHECK_HOME } = process.env;
  if (options.profile !== undefined) {
    if (!options.profile.trim()) throw Error('请给出资料目录');
    return path.resolve(options.profile);
  }
  switch (options.check ? 'check' : options.target) {
    case 'check': return (DOUBEAR_CHECK_HOME || LOCALAPPDATA) && path.join(DOUBEAR_CHECK_HOME || path.join(LOCALAPPDATA, 'DouBear-check'), 'profile');
    case 'personal': return APPDATA && path.join(APPDATA, 'doubear-desktop');
    case 'solo': return LOCALAPPDATA && path.join(LOCALAPPDATA, 'DouBearSolo', 'desktop');
    case 'client': return LOCALAPPDATA && path.join(LOCALAPPDATA, 'DouBearClient', 'desktop');
    default: throw Error('不认识这个目标，请运行 guide');
  }
}

const fields = ['target', 'profile', 'id', 'date', 'text', 'file', 'width', 'height', 'x', 'y', 'color',
  'version', 'near', 'caption', 'year', 'query', 'title', 'layout', 'template', 'sections', 'json', 'weather', 'mood',
  'frame', 'tape-layout', 'tape-count', 'rot', 'line', 'state', 'side',
  'cursor', 'tag', 'sketch', 'shape', 'art', 'name', 'size', 'key', 'from', 'to', 'output', 'scale', 'antigravity',
  'days', 'weeks', 'folder'];
async function main(args) {
  // Markdown 的第一行经常就是「- 要点」，不要把正文当成命令行选项；负角度 --rot -12 也要原样接收。
  args = [...args];
  for (let i = 0; i < args.length - 1; i++) {
    if (args[i] === '--') break;
    if (['--text', '--caption', '--rot'].includes(args[i]) && /^-(?:\d|\s|--)/.test(args[i + 1])) {
      args.splice(i, 2, args[i] + '=' + args[i + 1]);
    }
  }
  // jot 的每行都可能是「- 要点」。解析时遮住行首短横，取正文时用原参数，不改字和缩进。
  const { values, tokens } = parseArgs({
    args: args.map(s => /^-\s/.test(s) ? ' ' + s : s),
    allowPositionals: true, tokens: true,
    options: {
      ...Object.fromEntries(fields.map(name => [name, { type: 'string' }])),
      lang: { type: 'string' },
      lark: { type: 'boolean' }, confirm: { type: 'boolean' },
      similar: { type: 'boolean' },
      'fit-height': { type: 'boolean' },
      'auto-carry': { type: 'boolean' },
      'no-auto-carry': { type: 'boolean' },
      'skip-review': { type: 'boolean' },
      'no-skip-review': { type: 'boolean' },
      urgent: { type: 'boolean' }, 'no-urgent': { type: 'boolean' },
      check: { type: 'boolean' }, stdin: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    },
  });
  const positionals = tokens.filter(t => t.kind === 'positional').map(t => args[t.index]);
  // 随手记只缩短调用，仍是一张普通贴。逐行传参，中文多行不用写临时文件或经过管道转码。
  const jot = positionals[0] === 'jot';
  const drink = positionals[0] === 'drink';
  const command = jot ? 'note create' : drink ? 'drink' : positionals.join(' ');
  const document = command === 'guide' || command === 'reference';
  const sync = command === 'sync' || command.startsWith('sync ');
  if (sync) {
    const allowed = command === 'sync enable' ? ['target', 'folder', 'confirm']
      : command === 'sync disable' ? ['target', 'confirm']
      : ['sync now', 'sync status'].includes(command) ? ['target'] : null;
    const keys = Object.keys(values);
    if (!allowed || values.target !== 'solo' || keys.some(k => !allowed.includes(k)) ||
        keys.length !== tokens.filter(t => t.kind === 'option').length)
      throw Error('sync 命令须指定 --target solo，请核对参数，每个选项只能用一次');
    syncRequest({ command, ...values });
  } else if (values.folder !== undefined) throw Error('--folder 仅用于 sync enable');
  if (command === 'review' || command.startsWith('review ')) {
    if (command !== 'review status' || Object.keys(values).some(k => k !== 'target') ||
        (values.target !== undefined && values.target !== 'solo') || tokens.filter(t => t.kind === 'option').length > 1)
      throw Error('review status 只接受 --target solo');
  }
  if (command === 'work' || command.startsWith('work ')) {
    const allowed = command === 'work status' ? ['target']
      : command === 'work start' ? ['target', 'lark', 'confirm']
      : command === 'work clear-reports' ? ['target', 'days', 'weeks', 'confirm'] : null;
    const keys = Object.keys(values);
    if (!allowed || keys.some(k => !allowed.includes(k)) || (values.target !== undefined && values.target !== 'solo') ||
        keys.length !== tokens.filter(t => t.kind === 'option').length)
      throw Error('请核对单机版 work 命令和参数，每个选项只能用一次');
    if (command !== 'work status' && !values.confirm)
      throw Error('请先征得用户明确授权，再用 --confirm 确认');
    if (command === 'work clear-reports') {
      for (const key of ['days', 'weeks']) {
        if (!/^(0|[1-9]\d*)$/.test(values[key]) || !Number.isSafeInteger(Number(values[key])))
          throw Error('请先运行 work status 核对旧报告数量，再指定 --days 和 --weeks');
        values[key] = Number(values[key]);
      }
    }
  } else if (!sync && ['lark', 'confirm', 'days', 'weeks'].some(k => values[k] !== undefined))
    throw Error('--lark、--days 和 --weeks 仅用于对应的 work 命令，--confirm 仅用于指定的 work 与 sync 命令');
  if (command === 'photo archive' || command.startsWith('photo archive ')) {
    if (command !== 'photo archive' || Object.keys(values).some(k => !['antigravity', 'target'].includes(k)) ||
        (values.target !== undefined && values.target !== 'solo'))
      throw Error('photo archive 只接受 --target solo 和 --antigravity on|off');
    if (tokens.filter(t => t.kind === 'option' && t.name === 'antigravity').length > 1 ||
        (values.antigravity !== undefined && !['on', 'off'].includes(values.antigravity)))
      throw Error('--antigravity 只能指定一次，值为 on 或 off');
  } else if (values.antigravity !== undefined) throw Error('--antigravity 仅用于 photo archive');
  // 语言选项只选择随包文档。先校验，再处理帮助、文件输入和业务会话。
  if (values.lang !== undefined) {
    if (!document) throw Error('--lang 仅用于 guide 或 reference');
    if (tokens.filter(t => t.kind === 'option' && t.name === 'lang').length !== 1)
      throw Error('--lang 只能指定一次');
    if (!['en', 'zh-CN'].includes(values.lang)) throw Error('--lang 仅支持 en 或 zh-CN');
  }
  if (!command || values.help || document) {
    const english = values.lang === 'en';
    const fileName = command === 'reference'
      ? (english ? 'reference.en.md' : 'reference.md')
      : (english ? 'guide.en.md' : 'guide.md');
    process.stdout.write(fs.readFileSync(path.join(__dirname, fileName), 'utf8'));
    return;
  }
  const { send, sendToRunning } = require('./transport.cjs');
  if (tokens.filter(t => t.kind === 'option' && ['profile', 'target', 'check'].includes(t.name)).length > 1)
    throw Error('只能选一个目标，请运行 guide');
  if (command === 'quit' && Object.keys(values).some(k => !['profile', 'target', 'check'].includes(k)))
    throw Error('quit 只接受目标选项');
  const {
    target, profile: dir, check, file, stdin, json, output,
    'tape-layout': tapeLayout, 'tape-count': tapeCount,
    'fit-height': fitHeight,
    'auto-carry': autoCarryOn, 'no-auto-carry': autoCarryOff,
    'skip-review': skipReviewOn, 'no-skip-review': skipReviewOff,
    urgent, 'no-urgent': noUrgent,
    ...options
  } = values;
  if (command === 'sketch export' && !output) throw Error('请用 --output 指定新的 .png 文件');
  if (output !== undefined && (!['photo preview', 'sketch export'].includes(command) || !/\.png$/i.test(output)))
    throw Error('--output 只用于 photo preview 或 sketch export，请指定新的 .png 文件');
  if (command === 'sketch export' && fs.existsSync(output)) throw Error('目标文件已存在，请指定新的 .png 文件');
  if (command === 'photo duplicates' && options.cursor !== undefined) throw Error('查重会自动翻页，无需 --cursor');
  if (fitHeight) {
    if (command !== 'sketch update') throw Error('--fit-height 仅用于 sketch update');
    if (options.height !== undefined) throw Error('--fit-height 与 --height 只能选一个');
    options.fitHeight = true;
  }
  if (autoCarryOn && autoCarryOff) throw Error('不能同时传 --auto-carry 和 --no-auto-carry');
  if (skipReviewOn && skipReviewOff) throw Error('不能同时传 --skip-review 和 --no-skip-review');
  if (autoCarryOn || autoCarryOff) options.autoCarry = !!autoCarryOn;
  if (skipReviewOn || skipReviewOff) options.skipReview = !!skipReviewOn;
  if (urgent && noUrgent) throw Error('不能同时传 --urgent 和 --no-urgent');
  if (urgent || noUrgent) options.urgent = !!urgent;
  if (options.line !== undefined) {
    if (!/^[1-9]\d{0,5}$/.test(options.line)) throw Error('请使用从 1 开始的待办行号');
    options.line = Number(options.line);
  }
  if (tapeLayout !== undefined) options.tapeLayout = tapeLayout;
  if (tapeCount !== undefined) {
    if (!/^\d{1,3}$/.test(tapeCount)) throw Error('tape-count 应为整数');
    options.tapeCount = Number(tapeCount);
  }
  if (options.rot !== undefined) {
    if (!/^-?\d{1,4}$/.test(options.rot)) throw Error('rot 应为整数角度');
    options.rot = Number(options.rot);
  }
  if (options.sections !== undefined) {
    if (!/^[1-4]$/.test(options.sections)) throw Error('--sections 应为 1 到 4 的整数');
    options.sections = Number(options.sections);
  }
  const explicit = check || target !== undefined || dir !== undefined;
  const root = explicit ? profile(values) : null;
  if (explicit && !root) throw Error('没有找到指定版本的资料目录');
  if (drink) {
    if (file !== undefined || stdin || json !== undefined || Object.keys(options).length)
      throw Error('drink 只接受饮品名，例如 drink water coffee');
    options.items = positionals.slice(1);
  }
  if (jot && positionals.length > 1) {
    if (options.text !== undefined) throw Error('文字输入方式只能选一种');
    options.text = positionals.slice(1).join('\n');
  }
  for (const key of ['x', 'y', 'width', 'height', 'size', 'scale']) {
    if (options[key] === undefined) continue;
    if (!/^\d{1,5}$/.test(options[key])) throw Error(key + ' 应为非负整数');
    options[key] = Number(options[key]);
  }
  const sketchWrite = ['sketch create', 'sketch update', 'sketch patch'].includes(command);
  if (options.name !== undefined && command !== 'sticker import') throw Error('--name 只用于 sticker import');
  if (command === 'photo add' || command === 'sketch image add' || command === 'sticker import') {
    if (!file || stdin || json !== undefined) throw Error('请用 --file 指定图片文件');
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > 8 * 1024 * 1024) throw Error('请使用 8 MB 以内的图片文件');
    options.name ??= path.basename(file);
    options.data = fs.readFileSync(file).toString('base64');
  } else if (sketchWrite || ['tray plan', 'kb plan', 'kb remove', 'board arrange', 'photo tags', 'photo organize', 'photo clean'].includes(command)) {
    const sources = [json !== undefined, file !== undefined, !!stdin].filter(Boolean).length;
    if (sources > 1) throw Error('内容只能从 --json、--file 或 --stdin 中选一种传入');
    if (json !== undefined) {
      options.data = json;
    } else if (file !== undefined || stdin) {
      if (stdin && process.stdin.isTTY) throw Error('请通过管道传入 UTF-8 JSON');
      if (file && fs.statSync(file).size > 800000) throw Error('文件太大，请分开写入');
      options.data = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(stdin ? 0 : file));
    }
  } else if (json !== undefined) {
    throw Error('只有 sketch create/update/patch、board arrange、kb plan、kb remove、photo tags、photo organize、photo clean 和 tray plan 接受 --json');
  } else if (file !== undefined || stdin) {
    if ((file !== undefined && stdin) || options.text !== undefined) throw Error('文字输入方式只能选一种');
    if (stdin && process.stdin.isTTY) throw Error('请通过管道传入 UTF-8 文字');
    if (file && fs.statSync(file).size > 800000) throw Error('文件太大，请分开写入');
    options.text = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(stdin ? 0 : file));
  }
  const input = { command, ...options };
  const result = explicit ? await send(root, input) : await sendToRunning(
    ['personal', 'solo', 'client', 'check'].map(target => ({ target, root: profile({ target }) })), input);
  if (sync) {
    if (result?.ok !== true)
      throw Error(Object.values(SYNC_ERRORS).includes(result?.error) ? result.error : SYNC_ERRORS.unknown);
    process.stdout.write(JSON.stringify({ ok: true, ...syncReceipt(result, command) }) + '\n');
    return;
  }
  if (command === 'review status') {
    if (result?.ok !== true) throw Error('无法确认每日整理进度，请核对单机版和连接');
    process.stdout.write(JSON.stringify({ ok: true, ...reviewReceipt(result) }) + '\n');
    return;
  }
  if (command.startsWith('work ')) {
    if (result?.ok !== true) {
      if (command === 'work clear-reports' && result?.error === WORK_COUNTS_CHANGED) throw Error(WORK_COUNTS_CHANGED);
      throw Error('无法确认对话记手账状态，请核对单机版和连接，先用 work status 查验结果');
    }
    process.stdout.write(JSON.stringify({ ok: true, ...workReceipt(result, input) }) + '\n');
    return;
  }
  if (command === 'photo archive') {
    if (result?.ok !== true) throw Error('无法确认归档状态，请核对正式单机版及连接后用 photo archive 查询');
    process.stdout.write(JSON.stringify({ ok: true, ...archiveReceipt(result, options.antigravity) }) + '\n');
    return;
  }
  if (!result.ok) {
    if (command === 'photo apply' && Array.isArray(result.removed)) {
      process.stderr.write(JSON.stringify(result) + '\n');
      process.exitCode = 1;
      return;
    }
    // 旧桌面端把断线和登录失效合并成同一条回执，不能推断用户需要重新登录。
    if (result.error === '请确认桌面端已登录且能连接主机')
      throw Error('已连接桌面端，但旧版未能核对账号。先检查主机是否运行及网络连接，再看桌面登录状态，恢复后用 status 核对');
    throw Error(result.error);
  }
  if (command === 'sketch export') {
    if (!Buffer.isBuffer(result.png)) throw Error('没有收到涂鸦板长图');
    fs.writeFileSync(output, result.png, { flag: 'wx', mode: 0o600 });
    delete result.png;
    result.output = path.resolve(output);
  } else if (output !== undefined) {
    if (typeof result.thumbnail !== 'string' || !result.thumbnail.startsWith('data:image/png;base64,'))
      throw Error('没有收到缩略图');
    const png = Buffer.from(result.thumbnail.slice(22), 'base64');
    if (png.toString('hex', 0, 8) !== '89504e470d0a1a0a') throw Error('缩略图格式不正确');
    fs.writeFileSync(output, png, { flag: 'wx', mode: 0o600 });
    delete result.thumbnail;
    result.output = path.resolve(output);
  }
  // 只给随手记回一张小回执，避免模型再读一遍自己刚写的内容。
  const { ok, id, status, location } = result;
  process.stdout.write(JSON.stringify(jot ? { ok, id, status, location } : result) + '\n');
}

module.exports = { archiveReceipt, workReceipt, reviewReceipt, WORK_COUNTS_CHANGED, syncRequest, syncReceipt, SYNC_ERRORS };
if (require.main === module) main(process.argv.slice(2)).catch(error => {
  process.stderr.write(JSON.stringify({ ok: false, error: error.message }) + '\n');
  process.exitCode = 1;
});
