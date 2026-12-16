// 粘贴生成独立的桌面副本。用系统文件接口处理 .asar 等普通文件，不解析它们。
const fs = process.versions.electron ? require('original-fs') : require('node:fs');
const path = require('node:path');
const disk = fs.promises;

function contains(parent, child) {
  const rel = path.relative(parent, child);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
}

async function copyTree(source, dest) {
  const dir = await disk.opendir(source);
  for await (const entry of dir) {
    const from = path.join(source, entry.name);
    const to = path.join(dest, entry.name);
    // 不沿目录联接或符号链接跑出被复制的目录。Windows 快捷方式本身是普通文件。
    if (entry.isDirectory()) {
      await disk.mkdir(to);
      await copyTree(from, to);
    } else if (entry.isFile()) {
      await disk.copyFile(from, to, fs.constants.COPYFILE_EXCL);
    } else {
      throw new Error('目录含链接或特殊项目');
    }
  }
}

async function copyOne(source, desktop) {
  if (typeof source !== 'string' || !path.isAbsolute(source) || !path.basename(source)
      || /[\0*?]/.test(source) || /^\\\\[.?]\\/.test(source)) throw new Error('无效的文件路径');
  const info = await disk.lstat(source);
  const folder = info.isDirectory();
  if (!folder && !info.isFile()) throw new Error('不支持的项目');
  if (folder && contains(await disk.realpath(source), desktop)) throw new Error('不能把目录复制进自身');
  const name = path.basename(source);
  const ext = folder ? '' : path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let n = 0; ; n++) {
    const suffix = n === 0 ? '' : n === 1 ? ' - 副本' : ' - 副本 (' + n + ')';
    const dest = path.join(desktop, stem + suffix + ext);
    if (path.relative(source, dest) === '') continue;
    // 直接独占创建，即使资源管理器同时粘贴同名项目也不会覆盖。
    try {
      if (folder) await disk.mkdir(dest);
      else await disk.copyFile(source, dest, fs.constants.COPYFILE_EXCL);
    } catch (error) {
      // 复制自己时 Windows 可能返回 EBUSY，已有同名目录时也可能返回 EISDIR。
      if (error.code === 'EEXIST' || (['EISDIR', 'EBUSY', 'EPERM', 'EACCES'].includes(error.code)
        && await disk.lstat(dest).then(() => true, () => false))) continue;
      throw error;
    }
    if (folder) await copyTree(source, dest);
    return dest;
  }
}

async function pasteFiles(files, desktopDir) {
  const desktop = await disk.realpath(desktopDir);
  const copied = [];
  let failed = 0;
  for (const source of new Set(files)) {
    try {
      const target = await copyOne(source, desktop);
      copied.push(path.join(desktopDir, path.basename(target)));
    } catch {
      // 已写出的内容留在桌面供用户核对，失败的目录不收进盒里。
      failed++;
    }
  }
  return { copied, failed };
}

module.exports = { pasteFiles };
