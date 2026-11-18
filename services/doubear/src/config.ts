import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

export type Config = { paths: { root: string } };

/** 数据根默认在用户目录，不进仓库。 */
export function defaultRoot(): string {
  return join(homedir(), 'DouBear');
}

/**
 * 数据根里的 config/doubear.toml 只认一项：[paths] 下的 root，用来把数据根挪到别处。
 * 别的段落（早年的 [siyuan]、[models.*]）留着也不影响，直接忽略。
 */
export function loadConfig(root = defaultRoot()): Config {
  const cfg: Config = { paths: { root } };
  const file = join(root, 'config', 'doubear.toml');
  if (!existsSync(file)) return cfg;
  let section = '';
  for (const raw of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    const head = line.match(/^\[([^\]]+)\]$/);
    if (head) { section = head[1].trim(); continue; }
    const value = section === 'paths' && line.match(/^root\s*=\s*"(.*)"\s*(#.*)?$/);
    if (value) cfg.paths.root = value[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  }
  return cfg;
}
