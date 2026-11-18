// 本机寄信：在主机那台电脑上直接读写主机库，不经过网页、不需要管理密码。AI 起草来信也用它。
// 数据根的找法和主机一样：DOUBEAR_ROOT，否则 %USERPROFILE%\DouBear（数据根里的 config/doubear.toml 可以再挪）。
//
// 用法：
//   node scripts/letter.mjs list
//   node scripts/letter.mjs draft 信.json                    从一个 JSON 写草稿：{ number, series, title, opening, changes: [] }
//   node scripts/letter.mjs draft --number 0.2.0 --series 纸会回信 --title 熊开始写信了 --opening "…" --change "…" --change "…"
//   以上两种加 --send 才直接寄出；默认只写草稿。
//   node scripts/letter.mjs send 0.2.0
//   node scripts/letter.mjs recall 0.2.0
//
// 写信的规矩：只写用户能感觉到的变化，相近的细节合并，3 到 5 条；不催、不夸、不评价。
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { defaultRoot, loadConfig } from '../services/doubear/src/config.ts';
import { LetterError, LetterStore, letterAdvice } from '../services/doubear/src/letters.ts';

function fail(text) {
  console.error(text);
  process.exit(1);
}

function parseArgs(argv) {
  const out = { _: [], change: [], send: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--send') out.send = true;
    else if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const value = argv[++i];
      if (value === undefined) fail(`${arg} 后面要跟内容`);
      if (key === 'change') out.change.push(value);
      else out[key] = value;
    } else out._.push(arg);
  }
  return out;
}

function show(letter) {
  const state = letter.status === 'sent' ? `已寄出 ${letter.sentAt?.slice(0, 10) ?? ''}` : '草稿';
  console.log(`${letter.number} · ${letter.series || '（没写系列名）'} ·「${letter.title || '（没写标题）'}」 ${state}`);
  if (letter.opening) console.log(`  ${letter.opening}`);
  for (const row of letter.changes) console.log(`  - ${row}`);
  for (const tip of letterAdvice(letter)) console.log(`  （提醒）${tip}`);
}

const args = parseArgs(process.argv.slice(2));
const [command, target] = args._;
if (!command || !['list', 'draft', 'send', 'recall'].includes(command)) {
  fail('用法：node scripts/letter.mjs list | draft <信.json 或 --number …> [--send] | send <编号> | recall <编号>');
}

const root = loadConfig(process.env.DOUBEAR_ROOT || defaultRoot()).paths.root;
const file = join(root, 'data', 'doubear.sqlite');
if (!existsSync(file)) fail(`没找到主机库：${file}\n先在这台电脑上启动一次主机，或用 DOUBEAR_ROOT 指到数据根。`);
console.log(`主机库：${file}`);

const db = new DatabaseSync(file);
db.exec('PRAGMA busy_timeout = 5000;');
const letters = new LetterStore(db, { timezone: process.env.DOUBEAR_TIMEZONE || 'Asia/Singapore' });

try {
  if (command === 'list') {
    const all = letters.list();
    if (!all.length) console.log('还没有来信。');
    for (const letter of all) show(letter);
  } else if (command === 'draft') {
    let input;
    if (target) {
      try { input = JSON.parse(readFileSync(target, 'utf8').replace(/^﻿/, '')); }
      catch (error) { fail(`读不了 ${target}：${error.message}`); }
    } else {
      input = { number: args.number, series: args.series, title: args.title, opening: args.opening, changes: args.change };
    }
    const existing = letters.byNumber(input.number);
    if (existing?.status === 'sent') fail(`${existing.number} 已经寄出了。要改先收回：node scripts/letter.mjs recall ${existing.number}`);
    let letter = letters.save({ ...input, id: existing?.id ?? null });
    if (args.send) letter = letters.send(letter.id);
    console.log(existing ? '改好了：' : args.send ? '寄出了：' : '写好草稿：');
    show(letter);
  } else {
    const letter = letters.byNumber(target);
    if (!letter) fail(`没有编号 ${target ?? ''} 的信`);
    const done = command === 'send' ? letters.send(letter.id) : letters.recall(letter.id);
    console.log(command === 'send' ? '寄出了：' : '收回成草稿：');
    show(done);
  }
} catch (error) {
  if (error instanceof LetterError) fail(error.message);
  throw error;
} finally {
  db.close();
}
