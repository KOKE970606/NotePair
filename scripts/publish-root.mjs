// 与主机共用解析器。相对路径会随发布脚本、主机各自的工作目录而变化。
import { isAbsolute, resolve } from 'node:path';
import { loadConfig } from '../services/doubear/src/config.ts';

const configured = loadConfig(process.env.DOUBEAR_ROOT).paths.root;
if (!isAbsolute(configured) || (process.env.DOUBEAR_ROOT && !isAbsolute(process.env.DOUBEAR_ROOT))) {
  throw new Error('发布前请把主机数据根设为绝对路径。');
}
// Windows PowerShell 5.1 读取子进程输出时可能使用系统代码页。
process.stdout.write(Buffer.from(resolve(configured)).toString('base64'));
