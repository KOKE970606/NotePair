#!/usr/bin/env node
// 使用现有桌面会话。文件只在调用端读取，不把路径交给桌面程序。
const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');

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

// 默认进度查询不回传任何对话摘要。指定日报或周报时也不透传设置、调试字段和原始素材。
function workReceipt(value, command) {
  const { enabled, state, pending, days, weeks, issue } = value?.status ?? {};
  const count = n => Number.isSafeInteger(n) && n >= 0;
  const fail = () => { throw Error('每日成果回执不完整，请确认使用配套的单机版'); };
  if (typeof enabled !== 'boolean' || ![pending, days, weeks].every(count) ||
      !['off', 'unavailable', 'limited', 'retry', 'idle', 'running', 'missing'].includes(state)) fail();
  const status = { enabled, state, pending, days, weeks };
  // 只转述已知分类，不回传真实报文或未知的上游诊断。
  if (enabled && ['quota', 'request', 'timeout', 'length', 'format', 'filtered', 'local'].includes(issue))
    status.issue = issue;
  if (command === 'work status') return { status };
  if (value.report === null) return { status, report: null };
  const { kind, date, end, summary, projects, sources, updatedAt } = value.report ?? {};
  const { codex, antigravity, git } = sources ?? {};
  if (kind !== command.slice(5) || ![date, end].every(s => typeof s === 'string' && /^\d{4}-\d\d-\d\d$/.test(s)) ||
      typeof summary !== 'string' || !Array.isArray(projects) || typeof updatedAt !== 'string' ||
      !Number.isFinite(Date.parse(updatedAt)) || ![codex, antigravity, git].every(count)) fail();
  return { status, report: { kind, date, end, summary, updatedAt, sources: { codex, antigravity, git },
    projects: projects.map(item => {
      const { name, story, result, next } = item ?? {};
      if (![name, story, result, next].every(s => typeof s === 'string')) fail();
      return { name, story, result, next };
    }) } };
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
  'cursor', 'tag', 'sketch', 'shape', 'art', 'name', 'size', 'key', 'from', 'to', 'output', 'scale', 'antigravity'];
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
  if (command.startsWith('work ')) {
    if (!['work status', 'work day', 'work week'].includes(command) ||
        Object.keys(values).some(k => k !== 'target' && !(command !== 'work status' && k === 'date')) ||
        (values.target !== undefined && values.target !== 'solo') ||
        tokens.filter(t => t.kind === 'option' && t.name === 'date').length > 1)
      throw Error('每日成果只支持单机版，日报或周报可用 --date 指定日期');
  }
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
  if (command.startsWith('work ')) {
    if (result?.ok !== true) throw Error('无法读取每日成果，请核对单机版、连接和日期');
    process.stdout.write(JSON.stringify({ ok: true, ...workReceipt(result, command) }) + '\n');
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

module.exports = { archiveReceipt, workReceipt };
if (require.main === module) main(process.argv.slice(2)).catch(error => {
  process.stderr.write(JSON.stringify({ ok: false, error: error.message }) + '\n');
  process.exitCode = 1;
});
