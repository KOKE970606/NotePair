// 先写临时文件再改名。写到一半断电也不会留下半截文件。
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

/**
 * 打开、写、刷盘、关、再改名。出错就抛。
 * data 是字符串或字节；字符串按 utf8 写，字节原样写。
 */
async function writeDurable(target, data) {
  const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
  const handle = await fsp.open(tmp, 'w');
  try {
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await fsp.rename(tmp, target);
}

/** 先建目录，写 ${file}.tmp 再改名。不刷盘。出错就抛。 */
function writeTextSync(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
}

module.exports = { writeDurable, writeTextSync };
