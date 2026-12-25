// 只和这个桌面实例说话。Windows 命名管道不占 TCP 端口，资料目录里的临时口令与登录凭据无关。
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');

const sessionFile = root => path.join(root, 'pen-session.json');
const socketPath = (root, id) => process.platform === 'win32'
  ? '\\\\.\\pipe\\doubear-' + id : path.join(root, 'pen-' + id + '.sock');
const MAX = 12 * 1024 * 1024;
const longCommands = new Set(['photo apply', 'photo duplicates', 'photo tags', 'photo organize', 'photo clean',
  'sticker delete', 'sketch export', 'quit']);

async function packet(stream) {
  const chunks = [];
  let size = 0;
  for await (const part of stream) {
    size += part.length;
    if (size > MAX) throw Error('一次内容太多，请分开读写');
    chunks.push(part);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function listen(root, handle) {
  const id = crypto.randomBytes(16).toString('hex');
  const key = crypto.randomBytes(32).toString('hex');
  const file = sessionFile(root);
  let queue = Promise.resolve();
  let closed = false;
  const server = http.createServer({ requestTimeout: 15000, headersTimeout: 5000 }, async (req, res) => {
    res.setHeader('Connection', 'close');
    if (closed || req.method !== 'POST' || req.url !== '/pen' || req.headers.authorization !== 'Bearer ' + key) {
      res.writeHead(404).end();
      return;
    }
    try {
      const input = await packet(req);
      // 包括等待用户确认、排队和退出前保存的时间。
      if (longCommands.has(input?.command)) res.setTimeout(95000);
      // 几个智能体同时落笔也按序找空位。某次失败不能堵住下一次。
      const work = queue.then(() => {
        if (closed || res.destroyed) throw Error('NotePair 已断开');
        return handle(input, () => !closed && !res.destroyed && !res.socket?.destroyed, afterReply => {
          if (res.closed) afterReply();
          else res.once('close', afterReply);
        });
      });
      queue = work.catch(() => {});
      const result = await work;
      // 长图直接沿当前认证管道返回，文件名只留在 CLI 进程。其它命令仍受 JSON 大小限制。
      if (input.command === 'sketch export' && Buffer.isBuffer(result?.png)) {
        res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': result.png.length });
        res.end(result.png);
        return;
      }
      const output = JSON.stringify({ ok: true, ...result });
      if (Buffer.byteLength(output) > MAX) throw Error('结果太长，请缩小读取范围');
      res.end(output);
    } catch (e) {
      res.end(JSON.stringify({ ok: false, error: e instanceof SyntaxError ? '请检查请求格式' : e.message }));
    }
  });
  server.maxConnections = 12;
  server.setTimeout(30000);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath(root, id), resolve);
  });
  try {
    fs.writeFileSync(file, JSON.stringify({ id, key }), { mode: 0o600 });
  } catch (e) {
    server.close();
    throw e;
  }
  return {
    settle: () => queue,
    close() {
      closed = true;
      server.close();
      try {
        if (JSON.parse(fs.readFileSync(file, 'utf8')).id === id) fs.unlinkSync(file);
      } catch { /* 管道已关，旧口令随实例失效。 */ }
    },
  };
}

function readSession(root) {
  let session;
  try { session = JSON.parse(fs.readFileSync(sessionFile(root), 'utf8')); } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw Error('无法读取 NotePair 会话，请确认目标版本或重新打开桌面端');
  }
  if (!/^[a-f0-9]{32}$/.test(session?.id) || !/^[a-f0-9]{64}$/.test(session?.key)) throw Error('NotePair 会话无效，请重开对应版本');
  return { socketPath: socketPath(root, session.id), key: session.key };
}

// 仅有多份会话文件时排除异常退出留下的旧管道。探测不发口令、请求或正文。
function reachable(session) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(session.socketPath);
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', error => {
      if (['ENOENT', 'ECONNREFUSED'].includes(error.code)) resolve(false);
      else reject(Error('无法确认正在运行的版本，请指定 --target 或 --check'));
    });
    socket.setTimeout(1500, () => socket.destroy(Error('连接超时')));
  });
}

async function sendToRunning(profiles, input) {
  const candidates = profiles.flatMap(({ root, target }) => {
    const session = root && readSession(root);
    return session ? [{ target, session }] : [];
  });
  const live = candidates.length > 1
    ? (await Promise.all(candidates.map(async c => await reachable(c.session) ? c : null))).filter(Boolean)
    : candidates;
  if (!live.length) throw Error('没有找到正在运行的 NotePair，请先打开支持 CLI 的桌面端');
  if (live.length > 1) throw Error('多个版本正在运行，请选一个目标：' +
    live.map(c => c.target === 'check' ? '--check' : '--target ' + c.target).join('、'));
  if (input.command === 'review status' && live[0].target !== 'solo') throw Error('每日整理进度仅限已安装的定制单机版');
  // 锁定选中的这次会话。即使桌面重开也不换目标、不重发。
  return exchange(live[0].session, input);
}

async function send(root, input) {
  const session = readSession(root);
  if (!session) throw Error('没有找到指定版本的 NotePair，请先打开对应桌面端并登录');
  return exchange(session, input);
}

async function exchange(session, input) {
  // 只读查重分段让出桌面队列，续查沿用同一管道和一次性游标，绝不重新挑选实例。
  let result = await requestOnce(session, input);
  if (input.command === 'quit' && result.ok) {
    if (result.quitting !== true || !Number.isSafeInteger(result.pid) || result.pid <= 0 || result.pid === process.pid)
      throw Error('没有收到有效的退出回执，请核对桌面端版本和运行状态');
    // 信号 0 只探测原主进程是否存在。管道关闭、会话文件消失都不能证明已退出。
    const until = performance.now() + 15000;
    while (performance.now() < until) {
      try { process.kill(result.pid, 0); }
      catch (error) {
        if (error.code === 'ESRCH') return { ok: true, quit: true };
        throw Error('无法确认目标进程是否已退出，请检查运行状态');
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw Error('等待退出超时，请检查运行状态，不要强制结束进程');
  }
  while (input.command === 'photo duplicates' && result.ok && result.nextCursor) {
    result = await requestOnce(session, { command: input.command, cursor: result.nextCursor });
  }
  return result;
}

async function requestOnce(session, input) {
  const body = JSON.stringify(input);
  const sync = typeof input.command === 'string' && input.command.startsWith('sync ');
  const syncError = '无法确认文件夹同步结果，请先运行 doubear --target solo sync status 核对';
  if (Buffer.byteLength(body) > MAX) throw Error('输入过长，请分开写入');
  return new Promise((resolve, reject) => {
    const req = http.request({
      socketPath: session.socketPath, method: 'POST', path: '/pen', agent: false,
      headers: { Authorization: 'Bearer ' + session.key, 'Content-Length': Buffer.byteLength(body) },
    }, res => {
      if (res.statusCode !== 200) { res.resume(); reject(Error('桌面端已更换，请重新连接')); return; }
      if (input.command === 'sketch export' && res.headers['content-type'] === 'image/png')
        receiveImage(res).then(resolve, reject);
      else packet(res).then(resolve, error => {
        if (sync) reject(Error(syncError));
        else reject(input.command === 'review status' ? Error('无法确认每日整理进度') : error);
      });
    });
    req.on('error', () => reject(Error(sync ? syncError : input.command === 'quit'
      ? '未收到退出回执，请先核对运行状态' : '未收到桌面端回执，请检查目标版本和今天的画板后再试')));
    req.setTimeout(longCommands.has(input.command) ? 90000 : 25000, () => req.destroy());
    req.end(body);
  });
}

async function receiveImage(stream) {
  const length = Number(stream.headers['content-length']);
  if (!Number.isSafeInteger(length) || length < 45 || length > 270000000) {
    stream.destroy();
    throw Error('导出文件尺寸异常');
  }
  const png = Buffer.allocUnsafe(length);
  let pos = 0;
  for await (const bytes of stream) {
    pos += bytes.copy(png, pos);
  }
  if (pos !== length || png.toString('hex', 0, 8) !== '89504e470d0a1a0a' ||
      png.toString('hex', length - 12) !== '0000000049454e44ae426082') throw Error('收到的涂鸦板长图不完整');
  return { ok: true, png, width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

module.exports = { listen, send, sendToRunning };
