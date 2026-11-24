import { mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

/** 先建目录，写临时文件再改名。不刷盘。出错就抛。 */
export async function writeTextAtomic(file: string, text: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(tmp, text, 'utf8');
  await rename(tmp, file);
}
