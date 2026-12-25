import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { appendFile, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localFingerprint } from '../src/work-privacy.ts';
import test, { type TestContext } from 'node:test';
import { promisify } from 'node:util';
import { listWorkGit } from '../src/work-git.ts';

const mine = 'alice@example.invalid', other = 'other@example.invalid';
const when = '2014-01-05T17:30:00+08:00';

// 全局身份也只来自测试目录。关闭系统配置和协议，测试仓库没有任何远端。
async function fixture(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), 'work-git-test-'));
  const repo = join(home, 'Sample Project'), config = join(home, '.gitconfig');
  const previous = process.env;
  const env = {
    PATH: previous.PATH, SystemRoot: previous.SystemRoot, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home,
    GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: '', GIT_COMMITTER_NAME: 'Alice Smith', GIT_COMMITTER_EMAIL: mine,
    GIT_AUTHOR_NAME: 'Alice Smith', GIT_AUTHOR_EMAIL: mine, GIT_AUTHOR_DATE: when,
  };
  process.env = { ...previous, ...env, GIT_DIR: join(home, 'wrong'), GIT_CONFIG_GLOBAL: join(home, 'wrong') };
  t.after(async () => {
    process.env = previous;
    await rm(home, { recursive: true, force: true, maxRetries: 3 });
  });
  await mkdir(repo);
  const git = async (...args: string[]) => (await promisify(execFile)('git', args, {
    cwd: repo, env, windowsHide: true, timeout: 8000,
  })).stdout.trim();
  await writeFile(config, '[user]\nname = Alice Smith\nemail = ' + mine + '\n');
  await git('init', '-q', '-b', 'main');
  const commit = (title: string, email = mine, name = 'Alice Smith') =>
    git('commit', '--allow-empty', '--author', name + ' <' + email + '>', '-m', title, '-m', '正文含私密数据，不得返回');
  return { home, config, repo, git, commit };
}

test('只取本人在本地分支及合并历史的标题，按作者时间归日，按目录和提交去重', async t => {
  const { home, repo, git, commit } = await fixture(t);
  await commit('首次交付');
  await git('checkout', '-qb', 'topic/local');
  await commit('完善细节', '123+Alice@users.noreply.github.com', 'alice');
  await commit('别人的修改', other);
  await git('checkout', '-q', 'main');
  await git('merge', '--no-ff', 'topic/local', '-m', '合入改动');
  await git('branch', '-d', 'topic/local');
  await git('checkout', '-qb', 'remote');
  await commit('只有远程引用');
  await git('update-ref', 'refs/remotes/origin/remote', 'HEAD');
  await git('checkout', '-q', 'main');
  await git('branch', '-D', 'remote');
  await git('pack-refs', '--all');
  await git('repack', '-ad');
  await git('checkout', '-qb', 'other/branch');
  await commit('分支成果');
  await git('checkout', '-q', 'main');
  const linked = join(home, 'Linked');
  await git('worktree', 'add', '-q', '--detach', linked, 'HEAD');
  const sub = join(repo, 'src');
  await mkdir(sub);
  const earlier = Array.from({ length: 270 }, (_, i) => 'relative-' + i);
  const result = await listWorkGit([...earlier, sub, sub, repo, linked]);
  assert.deepEqual(result.map(row => row.subject).sort(), ['首次交付', '完善细节', '合入改动', '分支成果'].sort());
  for (const row of result) assert.deepEqual(row, {
    scope: localFingerprint(repo),
    source: 'git', time: Date.parse(when), subject: row.subject, project: 'Sample Project',
  });
  const onlyLinked = await listWorkGit([linked]);
  assert.equal(onlyLinked.length, 4);
  assert.ok(onlyLinked.every(row => row.project === 'Linked'));
});

test('仓库配置、同名作者和伪装邮箱不能冒认，标题去秘，缺少全局身份时跳过', async t => {
  const { config, repo, git, commit } = await fixture(t);
  await commit('同名他人', other);
  await commit('错误前缀', '1+other@users.noreply.github.com', 'other');
  await commit('署名不符', '1+alice@users.noreply.github.com', 'Alice Smith');
  await commit('域名不符', '1+alice@users.noreply.github.com.invalid', 'alice');
  await commit('私密内容 token=example');
  await commit('保留标题' + '好'.repeat(150));
  await git('config', 'user.email', other);
  await writeFile(join(repo, '.git', 'broken'), '无效配置。\n');
  await appendFile(join(repo, '.git', 'config'), '[include]\npath = broken\n');
  await appendFile(config, '[include]\npath = Sample Project/.git/broken\n');
  assert.deepEqual((await listWorkGit([repo])).map(e => e.subject), ['保留标题' + '好'.repeat(116)]);
  await writeFile(config, '[user]\nname = alice\n');
  assert.deepEqual(await listWorkGit([repo]), []);
});

test('不横扫子目录，不跟随目录联接、伪造工作树指针或外部对象库', async t => {
  const { home, repo, commit } = await fixture(t);
  await commit('合法项目');
  const alias = join(home, 'Alias'), fake = join(home, 'Fake');
  await writeFile(join(home, '.git'), '无效指针，不向临时目录之外查找');
  await symlink(repo, alias, process.platform === 'win32' ? 'junction' : 'dir');
  await mkdir(fake);
  await writeFile(join(fake, '.git'), 'gitdir: ' + join(repo, '.git') + '\n');
  await mkdir(join(repo, 'Sub'));
  assert.deepEqual(await listWorkGit([home, fake, join(alias, 'Sub'), '.', 'https://example.invalid', '//server/share']), []);
  assert.equal((await listWorkGit([repo])).length, 1);
  await writeFile(join(repo, '.git', 'objects', 'info', 'alternates'), join(home, 'other'));
  assert.deepEqual(await listWorkGit([repo]), []);
});

test('仅显式请求时归一 Git 项目身份，HTTPS 和 SSH 同源可接续，不跟随配置或保留账号地址', async t => {
  const { home, repo, git, commit } = await fixture(t);
  const sub = join(repo, 'Sub');
  await mkdir(sub);
  await commit('完成检票');
  const remote = new URL('https://github.com/Fixture/Tickets.git');
  remote.username = 'alice';
  remote.password = 'private';
  await git('remote', 'add', 'origin', remote.href);
  await writeFile(join(repo, '.git', 'foreign'), '[remote "origin"]\nurl = https://github.com/other/wrong.git\n');
  await appendFile(join(repo, '.git', 'config'), '[include]\npath = foreign\n');
  const first = new Map<string, string>();
  const events = await listWorkGit([sub], first);
  const project = first.get(localFingerprint(repo));
  assert.match(project!, /^[0-9a-f]{64}$/);
  assert.equal(first.get(localFingerprint(sub)), project);
  assert.doesNotMatch(JSON.stringify([events, ...first]), /alice|private|github|fixture|tickets/i);
  const id = async (value: string) => {
    await git('config', '--local', '--replace-all', 'remote.origin.url', value);
    const projects = new Map<string, string>();
    await listWorkGit([repo], projects);
    return projects.get(localFingerprint(repo));
  };
  assert.equal(await id('git@github.com:fixture/Tickets.git'), project);
  assert.equal(await id('ssh://git@github.com:22/fixture/tickets'), project);
  assert.notEqual(await id('https://github.com/another/Tickets'), project);
  assert.equal(await id('file:///' + home), undefined);
  assert.equal(await id('ext::echo private'), undefined);
  assert.equal(await id('https://github.com/fixture/tickets?token=private'), undefined);
});
