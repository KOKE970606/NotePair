// 只使用临时目录里的小文件，截取真实组装脚本的复制与校验段，不构建或运行安装器。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { brandedDownloads, programNames, buildNames } from './names.cjs';
import { verifiedDownloads } from './verify.mjs';
import { repo, run, sha } from './build.mjs';

function temp(t) {
  const dir = fs.mkdtempDisposableSync(path.join(os.tmpdir(), 'NotePair 包名 '));
  t.after(() => dir.remove());
  return dir.path;
}

test('公开下载名和内部构建名按数字版本分界，保持旧地址及单机、客户端、主机顺序', () => {
  const fixed = ['DouBear-Solo-win-x64.exe', 'DouBear-Client-win-x64.exe', 'DouBear-Host-win-x64.zip'];
  for (const version of ['0.6.72', '0.7.0', '0.7.1', '0.7.10', '0.10.0', '1.0.0']) {
    const extra = ['0.6.72', '0.7.0'].includes(version) ? [] : [
      'NotePair-' + version + '-Setup.exe', 'NotePair-' + version + '-Client.exe', 'NotePair-' + version + '-Host.zip',
    ];
    assert.deepEqual(brandedDownloads(version), extra);
    assert.deepEqual(programNames(version), [...fixed, ...extra]);
    assert.deepEqual(buildNames(version), [...fixed.map(name => name.replace('-win-', '-' + version + '-win-')), ...extra]);
  }
  for (const invalid of ['0.7.01', '0.7.1-preview', '0.7', '0.7.65536', '../0.7.1', null]) {
    for (const names of [brandedDownloads, programNames, buildNames]) assert.throws(() => names(invalid));
  }
});

test('Windows PowerShell 5.1 离线复制普通包与签名包，保留旧版和配对单机；已有同名件时不覆盖', {
  skip: process.platform !== 'win32',
}, t => {
  const root = temp(t);
  const source = fs.readFileSync(path.join(repo, 'scripts/build-public.ps1'), 'utf8').replaceAll('\r\n', '\n');
  assert.ok(source.startsWith('\uFEFF'));
  const copy = source.match(/function Copy-PublicDownloads[\s\S]*?\n\}/)[0];
  const finish = source.match(/if \(-not \$localSolo\) \{\n  Copy-PublicDownloads[\s\S]*?(?=\nif \(\$official\) \{)/)[0];
  const samples = [
    ['旧版', '0.7.0', false, true], ['公开', '0.7.1', false, false],
    ['官方', '0.7.1', false, true], ['配对', '0.7.1', true, false],
  ];
  const script = [
    "$ErrorActionPreference = 'Stop'",
    '$env:PSModulePath = [IO.Path]::Combine($PSHOME, "Modules")',
    '$node = $env:NP_TEST_NODE',
    copy,
    'function Test-PublicCopy($out, $Version, $localSolo, $official) {',
    finish, '}',
  ];
  for (const [name, version, local, official] of samples) {
    const folder = path.join(root, name);
    fs.mkdirSync(folder);
    for (const file of buildNames(version).slice(0, local ? 1 : 3)) fs.writeFileSync(path.join(folder, file), file);
    script.push('Test-PublicCopy "' + name + '" "' + version + '" $' + local + ' $' + official);
  }
  const conflict = path.join(root, '冲突');
  fs.mkdirSync(conflict);
  const files = buildNames('0.7.1');
  for (const name of [...files.slice(0, 3), files[5]]) fs.writeFileSync(path.join(conflict, name), name);
  script.push('try { Test-PublicCopy "冲突" "0.7.1" $false $true } catch { exit 0 }', 'exit 1');
  for (const file of ['scripts/public-release/names.cjs', 'desktop/official-feed.cjs']) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.copyFileSync(path.join(repo, file), path.join(root, file));
  }
  const runner = path.join(root, 'scripts/test.ps1');
  fs.writeFileSync(runner, '\uFEFF' + script.join('\n'));
  run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', runner],
    { cwd: root, env: { ...process.env, NP_TEST_NODE: process.execPath } });
  assert.equal(fs.readFileSync(path.join(conflict, files[5]), 'utf8'), files[5]);
  assert.equal(fs.readdirSync(conflict).length, 4);
  for (const [name, version, local] of samples) {
    const out = path.join(root, name);
    const expected = local ? [files[0]] : buildNames(version);
    const sums = fs.readFileSync(path.join(out, 'SHA256SUMS.txt'), 'ascii').trim().split(/\r?\n/);
    assert.deepEqual(sums.sort(), expected.map(file => sha(path.join(out, file)) + '  ' + file).sort());
    if (local) assert.equal(fs.readdirSync(out).length, 2);
    else assert.deepEqual(verifiedDownloads(out, version), expected.slice(-3).map(file => path.join(out, file)));
  }
});

test('解包前拒绝品牌副本缺失、同大小篡改、截断、空文件和错版', t => {
  const out = temp(t), version = '0.7.1';
  const files = buildNames(version).map(name => path.join(out, name));
  const check = () => verifiedDownloads(out, version);
  files.forEach((file, i) => fs.writeFileSync(file, '样例' + (i % 3)));
  assert.deepEqual(check(), files.slice(3));
  assert.throws(() => verifiedDownloads(out, '0.7.2'));
  for (const [i, file] of files.entries()) {
    for (const value of ['样例9', '短', '']) {
      fs.writeFileSync(file, value);
      assert.throws(check);
    }
    fs.unlinkSync(file);
    assert.throws(check);
    fs.writeFileSync(file, '样例' + (i % 3));
  }
});
