// 先写临时文件再改名。写到一半断电也不会留下半截文件。
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

let tmpSeq = 0;

function tempPath(target) {
  return `${target}.tmp-${process.pid}-${Date.now()}-${++tmpSeq}`;
}

function unlinkQuietSync(file) {
  try { fs.unlinkSync(file); } catch { /* 清理临时文件失败时保留原始错误 */ }
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

async function renameRetry(tmp, target) {
  for (let i = 0; ; i += 1) {
    try {
      await fsp.rename(tmp, target);
      return;
    } catch (error) {
      if ((error?.code !== 'EPERM' && error?.code !== 'EBUSY') || i >= 3) throw error;
      await new Promise((resolve) => setTimeout(resolve, 15 * (i + 1)));
    }
  }
}

function renameRetrySync(tmp, target) {
  for (let i = 0; ; i += 1) {
    try {
      fs.renameSync(tmp, target);
      return;
    } catch (error) {
      if ((error?.code !== 'EPERM' && error?.code !== 'EBUSY') || i >= 3) throw error;
      sleepSync(15 * (i + 1));
    }
  }
}

/**
 * 独占创建临时文件、写、刷盘、关、再改名。出错就清理本次创建的临时文件并原样抛出。
 * data 是字符串或字节；字符串按 utf8 写，字节原样写。
 */
async function writeDurable(target, data) {
  const tmp = tempPath(target);
  const handle = await fsp.open(tmp, 'wx');
  try {
    let closed = false;
    try {
      await handle.writeFile(data);
      await handle.sync();
      await handle.close();
      closed = true;
    } finally {
      if (!closed) await handle.close().catch(() => {});
    }
    await renameRetry(tmp, target);
  } catch (error) {
    await fsp.unlink(tmp).catch(() => {});
    throw error;
  }
}

/** 先建目录，独占写临时文件再改名。不刷盘。出错就清理临时文件并原样抛出。 */
function writeTextSync(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = tempPath(file);
  let created = false;
  try {
    const fd = fs.openSync(tmp, 'wx');
    created = true;
    try {
      fs.writeFileSync(fd, text, 'utf8');
    } finally {
      fs.closeSync(fd);
    }
    renameRetrySync(tmp, file);
  } catch (error) {
    if (created) unlinkQuietSync(tmp);
    throw error;
  }
}

module.exports = { writeDurable, writeTextSync, renameRetry };
