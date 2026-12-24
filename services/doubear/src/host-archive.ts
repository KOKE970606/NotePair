// 官方主机 ZIP 只在全新的私有目录展开。绝不能把压缩包的路径拼到正在运行的主机或手账上。
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

// 只执行固定脚本。文件名经环境变量传入，解压前逐项限制目录、重解析点和展开总大小。
const script = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$prefix = [IO.Path]::GetFullPath($env:NP_STAGE) + '\'
$zip = [IO.Compression.ZipFile]::OpenRead($env:NP_ZIP)
try {
  if ($zip.Entries.Count -gt 50000) { throw 'Too many entries' }
  [long]$total = 0
  foreach ($entry in $zip.Entries) {
    $name = $entry.FullName.Replace('\','/')
    if (!$name.StartsWith('DouBear-Host/', [StringComparison]::Ordinal)) { throw 'Unexpected root' }
    $dir = $name.EndsWith('/')
    $name = $name.Substring('DouBear-Host/'.Length)
    if ($name -eq '') { continue }
    if ($dir) { $name = $name.Substring(0, $name.Length - 1) }
    foreach ($part in $name.Split('/')) {
      if (!$part -or $part -match '[\x00-\x1f:*?"<>|]|[. ]$|^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)') { throw 'Invalid path' }
    }
    $flags = $entry.ExternalAttributes
    if (($flags -band 1024) -or (($flags -shr 16) -band 0xf000) -eq 0xa000) { throw 'Link' }
    $dest = [IO.Path]::GetFullPath($prefix + $name)
    if (!$dest.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) { throw 'Invalid destination' }
    if ($dir) { continue }
    $total += $entry.Length
    if ($total -gt 2GB) { throw 'Archive too large' }
    [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($dest))
    [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $dest, $false)
  }
} finally { $zip.Dispose() }
`;

export async function extractHost(file: string, into: string) {
  const folder = await mkdtemp(join(into, 'run-'));
  try {
    const powershell = join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    await promisify(execFile)(powershell, [
      '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64'),
    ], { windowsHide: true, timeout: 180_000, env: { ...process.env, NP_ZIP: file, NP_STAGE: folder } });
    return folder;
  } catch (error) {
    await rm(folder, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    throw error;
  }
}
