import { mkdir, open, rename, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';

let tmpSeq = 0;

async function renameRetry(tmp: string, target: string): Promise<void> {
  for (let i = 0; ; i += 1) {
    try {
      await rename(tmp, target);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if ((code !== 'EPERM' && code !== 'EBUSY') || i >= 3) throw error;
      await new Promise((resolve) => setTimeout(resolve, 15 * (i + 1)));
    }
  }
}

/** 先建目录，独占创建临时文件再改名。不刷盘。出错就清理本次创建的临时文件并原样抛出。 */
export async function writeTextAtomic(file: string, text: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${++tmpSeq}`;
  const handle = await open(tmp, 'wx');
  try {
    let closed = false;
    try {
      await handle.writeFile(text, 'utf8');
      await handle.close();
      closed = true;
    } finally {
      if (!closed) await handle.close().catch(() => {});
    }
    await renameRetry(tmp, file);
  } catch (error) {
    await unlink(tmp).catch(() => {});
    throw error;
  }
}
