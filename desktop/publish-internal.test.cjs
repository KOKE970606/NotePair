const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// 只在临时目录运行发布流程副本。这里没有真实仓库、证书、主机、安装包或网络请求。
function fixture(t, scenario) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'notepair-publish-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const at = (...parts) => path.join(root, ...parts);
  const feed = at('隔离 手账', 'desktop-updates');
  const put = (name, value) => {
    fs.mkdirSync(path.dirname(at(name)), { recursive: true });
    fs.writeFileSync(at(name), name.endsWith('.ps1') ? '\uFEFF' + value : value);
  };
  for (const file of ['scripts/publish.ps1', 'scripts/publish-feed.ps1', 'scripts/publish-root.mjs',
    'scripts/desktop-package.ps1', 'services/doubear/src/config.ts']) {
    fs.mkdirSync(path.dirname(at(file)), { recursive: true });
    fs.copyFileSync(path.join(__dirname, '..', file), at(file));
  }
  put('release/.git', 'fixture');
  put('bootstrap/config/doubear.toml', '[paths]\nroot = ' + JSON.stringify(at('隔离 手账')));
  put('隔离 手账/desktop-updates/latest.json', '{"version":"1.0.0"}');
  put('隔离 手账/desktop-updates/latest.json.sig', 'old-sig');
  put('desktop/app-config.json', '{"publisherCert":"fixture"}');
  put('scripts/backup.mjs', `
    import { appendFileSync } from 'node:fs';
    if (process.argv.slice(2).join('|') !== '--kind|release|--note|1.0.1|--root|' + process.env.TEST_DATA) process.exit(2);
    appendFileSync(process.env.TRACE, 'backup\\n');
    if (process.env.SCENARIO === 'backup') process.exit(1);
  `);
  put('scripts/test.ps1', 'Trace tests; exit 0');
  put('scripts/stop.ps1', `
    Trace "stop-$global:running"
    if ($global:running -eq 'B' -and $env:SCENARIO -eq 'busy') { exit 1 }
    exit 0
  `);
  put('scripts/build-desktop.ps1', String.raw`
    param($Version, $FeedDir)
    Trace build
    if ($env:SCENARIO -eq 'build') { throw '模拟打包失败' }
    if ($env:SCENARIO -eq 'changed') {
      [IO.File]::WriteAllText("$env:DOUBEAR_ROOT\config\doubear.toml", '')
    }
    $null = [IO.Directory]::CreateDirectory($FeedDir)
    $name = "DouBear Setup $Version.exe"
    [IO.File]::WriteAllText("$FeedDir\$name", 'fixture')
    $manifest = @{ version=$Version; file=$name; size=7; sha256=(Get-FileHash -LiteralPath "$FeedDir\$name").Hash.ToLowerInvariant() }
    [IO.File]::WriteAllText("$FeedDir\latest.json", ($manifest | ConvertTo-Json))
    [IO.File]::WriteAllText("$FeedDir\latest.json.sig", 'AQ==')
  `);
  // 只替换 PE 资源和签名边界，保留清单原文、哈希、大小和签名传递检查。
  fs.appendFileSync(at('scripts/desktop-package.ps1'), String.raw`
    function Get-DouBearInstaller($Folder, $Version) { Get-Item -LiteralPath "$Folder\DouBear Setup $Version.exe" }
    function Assert-DouBearSignatures($Installer, $Cert, $Bytes, $Sig) {
      if ($Cert -ne 'fixture' -or $Sig[0] -ne 1) { throw '未传测试证书和签名' }
      Trace verified
    }
  `);
  put('run.ps1', String.raw`
    $ErrorActionPreference = 'Stop'
    $env:PSModulePath = Join-Path $PSHOME 'Modules'
    [Console]::OutputEncoding = [Text.Encoding]::UTF8
    function Trace([string]$s) { [IO.File]::AppendAllText($env:TRACE, $s + [Environment]::NewLine) }
    $global:running = 'A'
    function cmd {
      $line = $args -join ' '
      $global:LASTEXITCODE = 0
      if ($line -match 'verify refs/tags/') { $global:LASTEXITCODE = 1 }
      elseif ($line -match 'rev-parse HEAD') { 'abcdef' }
      elseif ($line -match 'checkout .* v1\.0\.1 ') { Trace switch; $global:running = 'B' }
      elseif ($line -match 'checkout .* abcdef ') { Trace rollback; $global:running = 'A' }
      elseif ($line -notmatch 'status --porcelain|git add |git commit |git tag ') { throw "未识别的命令 $line" }
    }
    function Start-Sleep { }
    function Start-Process {
      Trace "start-$global:running"
      if ($global:running -eq 'B' -and $env:SCENARIO -eq 'start') { throw '模拟未能启动' }
    }
    function Invoke-WebRequest {
      $url = $args[0]
      if ($url -eq 'http://127.0.0.1:49178/api/version') {
        if ($global:running -eq 'B') { return @{ Content='{"version":"1.0.1"}' } }
        return @{ Content='{"version":"1.0.0"}' }
      }
      if ($url -ne 'http://127.0.0.1:49178/api/auth/status') { throw '意外请求' }
      if ($global:running -eq 'B' -and $env:SCENARIO -in 'health','busy') { return @{ Content='{}' } }
      if ([IO.File]::ReadAllText("$env:TEST_DATA\desktop-updates\latest.json.sig") -ne 'old-sig' -or
          (Test-Path -LiteralPath "$env:TEST_DATA\desktop-updates\DouBear Setup 1.0.1.exe")) { throw '健康检查前就放出了更新' }
      Trace "healthy-$global:running"
      return @{ Content='{"hasUsers":false}' }
    }
    if ($env:SCENARIO -eq 'locked') {
      # 先复现上轮停在签名切换后的状态。恢复时应当找回原清单和原签名。
      . "$PSScriptRoot\scripts\publish-feed.ps1"
      $dir = "$env:TEST_DATA\desktop-updates"
      $pending = "$dir\.doubear-publish"
      $null = [IO.Directory]::CreateDirectory($pending)
      [IO.File]::Move("$dir\latest.json.sig", "$pending\before.sig")
      [IO.File]::Move("$dir\latest.json", "$pending\before.json")
      [IO.File]::WriteAllText("$dir\latest.json.sig", 'aborted-sig')
      [IO.File]::WriteAllText("$pending\next.json", 'aborted-manifest')
      Restore-DouBearFeedPair $pending "$dir\latest.json.sig" "$dir\latest.json"
      $locked = [IO.File]::OpenRead("$dir\latest.json")
    }
    try { & "$PSScriptRoot\scripts\publish.ps1" -Version 1.0.1; exit $LASTEXITCODE }
    finally { if ($locked) { $locked.Dispose() } }
  `);
  const result = spawnSync(path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', at('run.ps1')], {
      cwd: root, windowsHide: true, encoding: 'utf8', timeout: 25000,
      env: {
        SystemRoot: process.env.SystemRoot, PATH: path.dirname(process.execPath), PATHEXT: '.EXE', TEMP: root, TMP: root,
        USERPROFILE: root, DOUBEAR_WEB_PORT: '49178', DOUBEAR_ROOT: at('bootstrap'), DOUBEAR_RELEASE_DIR: at('release'),
        TEST_DATA: at('隔离 手账'), SCENARIO: scenario, TRACE: at('trace'),
      },
    });
  assert.ifError(result.error);
  const log = result.stdout + result.stderr;
  assert.equal(result.status, scenario === 'success' ? 0 : 1, log);
  assert.ok(!fs.existsSync(at('bootstrap', 'desktop-updates')), log);
  const events = fs.existsSync(at('trace')) && fs.readFileSync(at('trace'), 'utf8').trim().split(/\r?\n/);
  const published = JSON.parse(fs.readFileSync(path.join(feed, 'latest.json'), 'utf8'));
  const sig = fs.readFileSync(path.join(feed, 'latest.json.sig'), 'utf8');
  if (scenario === 'success') {
    assert.equal(published.version, '1.0.1', log);
    assert.equal(sig, 'AQ==', log);
    assert.equal(fs.readFileSync(path.join(feed, published.file), 'utf8'), 'fixture');
  } else {
    assert.equal(published.version, '1.0.0', log);
    assert.equal(sig, 'old-sig', log);
    if (scenario === 'locked') {
      assert.ok(fs.existsSync(path.join(feed, 'DouBear Setup 1.0.1.exe')), log);
      assert.deepEqual(fs.readdirSync(path.join(feed, '.doubear-publish')), [], log);
    }
  }
  return { events, log };
}

const verified = ['backup', 'tests', 'build', 'verified'];
const switched = [...verified, 'verified', 'stop-A', 'switch', 'start-B'];
const rollback = [...switched, 'stop-B', 'rollback', 'start-A', 'healthy-A'];
const healthy = [...switched, 'healthy-B', 'verified'];
for (const [scenario, title, expected, message] of [
  ['backup', '备份失败立即停止', ['backup'], /数据没备份成功/],
  ['build', '打包失败不切换', ['backup', 'tests', 'build'], /打包失败/],
  ['changed', '备份后数据根改变不切换', [...verified, 'verified'], /数据根发生变化/],
  ['start', '启动命令抛错时恢复旧版', rollback, /已换回上一版/],
  ['health', '版本匹配但数据库未就绪时回退', rollback, /已换回上一版/],
  ['busy', '停机未确认时保留现场', [...switched, 'stop-B'], /未回退文件/],
  ['locked', '替换清单失败后还原旧签名', healthy, /放出安装包失败/],
  ['success', '主机通过健康检查后才向重定向目录放出更新', healthy, /发布好了/],
]) {
  test('自用发布隔离副本 · ' + title, { skip: process.platform !== 'win32' }, t => {
    const { events, log } = fixture(t, scenario);
    assert.deepEqual(events, expected, log);
    assert.match(log, message);
  });
}
