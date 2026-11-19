// 键盘和鼠标计数：启动计数小助手，按本机的日期和小时攒次数，定时补交主机，给小熊送今天的数字和手感。
// 只有次数，永远不知道按的是哪个键。小助手起不来就什么都不显示，也不报错。
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const childProcess = require('node:child_process');

/** 停这么久再打字，那一下小熊点头。 */
const NOD_AFTER_MS = 8000;
/** 本机只留最近这么多天，旧的已经交给主机了。 */
const KEEP_DAYS = 40;
/** 小助手意外退出后，隔多久再拉起来；连续失败这么多次就不再试。 */
const RESTART_MS = 30_000;
const RESTART_LIMIT = 5;

const pad = (n) => String(n).padStart(2, '0');
/** 本机时间的日期和小时；和便利贴一样，过了零点就是新的一天。 */
function dayHour(date) {
  return { date: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`, hour: date.getHours() };
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function createKeyCount(opts) {
  const now = opts.now ?? (() => new Date());
  const spawn = opts.spawn ?? childProcess.spawn;
  const file = opts.file;
  const onPress = typeof opts.onPress === 'function' ? opts.onPress : () => {};
  const timers = opts.timers ?? { setInterval, clearInterval, setTimeout, clearTimeout };

  const saved = readJson(file) || {};
  const state = {
    device: /^[a-z0-9-]{8,64}$/.test(saved.device || '') ? saved.device : `pc-${crypto.randomBytes(6).toString('hex')}`,
    // { 'YYYY-MM-DD': { '9': [键盘, 鼠标] } }
    days: saved.days && typeof saved.days === 'object' ? saved.days : {},
    // 已经交给主机的：{ 'YYYY-MM-DD|9': '键盘,鼠标' }
    sent: saved.sent && typeof saved.sent === 'object' ? saved.sent : {},
  };
  let dirty = !saved.device;
  let child = null;
  let running = false;
  let stopped = true;
  let failures = 0;
  let lastKeyAt = 0;
  let saveTimer = null;
  let syncTimer = null;
  let restartTimer = null;
  let syncing = false;
  let buffer = '';

  function save() {
    if (!dirty) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(state));
      fs.renameSync(`${file}.tmp`, file);
      dirty = false;
    } catch { /* 写不了下次再写 */ }
  }

  function todayTotal() {
    const hours = state.days[dayHour(now()).date] || {};
    return Object.values(hours).reduce((sum, [k, m]) => sum + k + m, 0);
  }

  function prune() {
    const cutoff = dayHour(new Date(now().getTime() - KEEP_DAYS * 86_400_000)).date;
    for (const date of Object.keys(state.days)) if (date < cutoff) { delete state.days[date]; dirty = true; }
    for (const key of Object.keys(state.sent)) if (key.slice(0, 10) < cutoff) { delete state.sent[key]; dirty = true; }
  }

  /** 小助手送来 0.2 秒里新增的次数。每一批就是小熊的一下：停够 8 秒后再打字是点头，否则是轻轻一颤。 */
  function record(keys, clicks) {
    if (!(keys >= 0 && clicks >= 0) || keys + clicks === 0) return;
    const at = now();
    const { date, hour } = dayHour(at);
    const hours = (state.days[date] ||= {});
    const cell = (hours[hour] ||= [0, 0]);
    cell[0] += keys;
    cell[1] += clicks;
    dirty = true;
    let motion = 'tick';
    if (keys > 0) {
      if (lastKeyAt && at.getTime() - lastKeyAt >= NOD_AFTER_MS) motion = 'nod';
      lastKeyAt = at.getTime();
    }
    onPress({ total: todayTotal(), motion, running: true });
  }

  function onLine(line) {
    const text = line.trim();
    if (text === 'ready') { running = true; failures = 0; onPress({ total: todayTotal(), motion: null, running: true }); return; }
    const match = /^(\d+) (\d+)$/.exec(text);
    if (match) record(Number(match[1]), Number(match[2]));
  }

  function launch() {
    if (stopped || child || !opts.exe || !fs.existsSync(opts.exe)) return;
    try {
      child = spawn(opts.exe, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    } catch {
      child = null;
      return;
    }
    const mine = child;
    mine.stdout.setEncoding('utf8');
    mine.stdout.on('data', (chunk) => {
      buffer += chunk;
      let at;
      while ((at = buffer.indexOf('\n')) >= 0) { onLine(buffer.slice(0, at)); buffer = buffer.slice(at + 1); }
    });
    mine.on('error', () => {});
    mine.on('exit', () => {
      if (child !== mine) return;
      child = null;
      buffer = '';
      if (running) { running = false; onPress({ total: todayTotal(), motion: null, running: false }); }
      if (stopped || ++failures > RESTART_LIMIT) return;
      restartTimer = timers.setTimeout(launch, RESTART_MS);
    });
  }

  /** 把变过的小时交给主机：交的是「这个小时一共多少下」，主机取大的，交几次都一样。 */
  async function sync() {
    if (syncing || !opts.fetchImpl || !opts.serverUrl) return false;
    const rows = [];
    for (const [date, hours] of Object.entries(state.days)) {
      for (const [hour, [keys, clicks]] of Object.entries(hours)) {
        if (state.sent[`${date}|${hour}`] !== `${keys},${clicks}`) rows.push({ date, hour: Number(hour), keys, clicks });
      }
    }
    if (!rows.length) return true;
    syncing = true;
    try {
      const res = await opts.fetchImpl(`${opts.serverUrl.replace(/\/+$/, '')}/api/notes/keys`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device: state.device, rows }),
      });
      if (!res.ok) return false;
      for (const row of rows) state.sent[`${row.date}|${row.hour}`] = `${row.keys},${row.clicks}`;
      dirty = true;
      save();
      return true;
    } catch {
      return false; // 离线先攒在本机，下次再交
    } finally {
      syncing = false;
    }
  }

  function start() {
    if (!stopped) return;
    stopped = false;
    prune();
    launch();
    saveTimer = timers.setInterval(save, 5000);
    // 每分钟交一次；顺带让小熊下面的数字在过了零点时归零。
    syncTimer = timers.setInterval(() => {
      prune();
      void sync();
      if (running) onPress({ total: todayTotal(), motion: null, running: true });
    }, 60_000);
  }

  /** 退出时：关掉小助手（它看到输入关了自己会走），存盘，再交一次。 */
  async function stop() {
    stopped = true;
    for (const timer of [saveTimer, syncTimer]) if (timer) timers.clearInterval(timer);
    if (restartTimer) timers.clearTimeout(restartTimer);
    saveTimer = syncTimer = restartTimer = null;
    if (child) {
      const old = child;
      child = null;
      try { old.stdin.end(); } catch { /* 已经关了 */ }
      try { old.kill(); } catch { /* 已经走了 */ }
    }
    running = false;
    save();
    await Promise.race([sync(), new Promise((done) => timers.setTimeout(done, 3000))]);
  }

  return {
    start,
    stop,
    sync,
    status: () => ({ total: todayTotal(), motion: null, running }),
    // 测试用：直接喂小助手的一行。
    _line: onLine,
    _state: state,
  };
}

module.exports = { createKeyCount, dayHour, NOD_AFTER_MS };
