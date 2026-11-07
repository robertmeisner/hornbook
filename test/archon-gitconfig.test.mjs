// DH-156: the harness Git config that Archon runs read. It includes the person's files and takes Archon's new worktree
// entries, the personal files are never written, duplicates and empty entries refuse a run, and hb doctor counts stale
// entries. Real repositories and Git config files; the writers that race a rewrite are child processes.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { harnessGitConfig, harnessPath, personalFiles, precheck, staleSafeDirectories, valuesByOrigin, valuesOf } from '../src/archon-gitconfig.mjs';
import { gitConfigWarnings } from '../src/doctor.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const ROOT_TMP = fs.mkdtempSync(path.join(TEST_TMP, 'gitconfig-'));
const hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const slash = (p) => p.replaceAll('\\', '/');

// A personal configuration in a folder of its own: the files are written under it, and the environment is what hb's
// processes would see, with no GIT_CONFIG_GLOBAL of the runner.
let cases = 0;
function setup(files = {}) {
  const dir = path.join(ROOT_TMP, `case-${cases++}`);
  const home = path.join(dir, 'home');
  const xdg = path.join(dir, 'xdg');
  const hb = path.join(dir, 'hb-home');
  for (const d of [home, xdg, hb]) fs.mkdirSync(d, { recursive: true });
  for (const [rel, text] of Object.entries(files)) {
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: xdg, HB_HOME: hb };
  delete env.GIT_CONFIG_GLOBAL;
  return { dir, home, xdg, hb, env, gitconfig: path.join(home, '.gitconfig'), xdgConfig: path.join(xdg, 'git', 'config') };
}
const withHarness = (env) => ({ ...env, GIT_CONFIG_GLOBAL: harnessGitConfig(env) });
const includesOf = (file) => [...fs.readFileSync(file, 'utf8').matchAll(/^\s*path = (".*")$/gm)].map((m) => JSON.parse(m[1]));
const harnessValues = (file) => valuesOf(file, { includes: false }).map((e) => e.value);
const git = (cwd, env, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

describe('the harness file', () => {
  test('includes each existing personal file, XDG first, with forward slashes; a missing file gets no section', () => {
    const c = setup({ 'xdg/git/config': '[core]\n\teditor = x\n', 'home/.gitconfig': '[user]\n\tname = A\n' });
    const harness = harnessGitConfig(c.env);
    assert.deepEqual(includesOf(harness), [slash(c.xdgConfig), slash(c.gitconfig)]);
    assert.equal(fs.readFileSync(harness, 'utf8').match(/\[include\]/g).length, 2);
    assert.equal(harness, harnessPath(personalFiles(c.env), c.env));

    const only = setup({ 'home/.gitconfig': '[user]\n\tname = B\n' });
    assert.deepEqual(includesOf(harnessGitConfig(only.env)), [slash(only.gitconfig)]);
  });

  test('a commit made under the harness takes its name and email from the personal file', () => {
    const c = setup({ 'home/.gitconfig': '[user]\n\tname = Person Name\n\temail = person@example.invalid\n' });
    const env = withHarness(c.env);
    const repo = path.join(c.dir, 'repo');
    fs.mkdirSync(repo);
    git(repo, env, 'init', '-q');
    git(repo, env, 'commit', '-q', '--allow-empty', '-m', 'probe');
    assert.equal(git(repo, env, 'log', '-1', '--format=%an|%ae'), 'Person Name|person@example.invalid');
  });

  test('git config --global writes a worktree entry to the harness and leaves the personal files byte-identical', () => {
    const c = setup({ 'xdg/git/config': '[core]\n\teditor = x\n', 'home/.gitconfig': '[user]\n\tname = A\n' });
    const before = [c.xdgConfig, c.gitconfig].map(hash);
    const env = withHarness(c.env);
    const worktree = slash(path.join(c.dir, 'workspaces', 'hb', 'probe'));
    git(c.dir, env, 'config', '--global', '--fixed-value', '--replace-all', 'safe.directory', worktree, worktree);
    assert.deepEqual([c.xdgConfig, c.gitconfig].map(hash), before);
    assert.ok(harnessValues(env.GIT_CONFIG_GLOBAL).includes(worktree));
  });

  test('a second rewrite keeps entries no personal file lists and is skipped when nothing changed; a new personal file gets its own harness', () => {
    const c = setup({ 'home/.gitconfig': '[user]\n\tname = A\n' });
    const harness = harnessGitConfig(c.env);
    git(c.dir, { ...c.env, GIT_CONFIG_GLOBAL: harness }, 'config', '--file', harness, '--add', 'safe.directory', 'C:/only/in/harness');
    fs.utimesSync(harness, 1000, 1000);
    assert.equal(harnessGitConfig(c.env), harness);
    assert.equal(fs.statSync(harness).mtimeMs, 1000000);
    assert.ok(harnessValues(harness).includes('C:/only/in/harness'));

    // A personal file added is another personal configuration, so another harness; the first one is left as it was.
    fs.mkdirSync(path.dirname(c.xdgConfig), { recursive: true });
    fs.writeFileSync(c.xdgConfig, '[core]\n\teditor = x\n');
    const second = harnessGitConfig(c.env);
    assert.notEqual(second, harness);
    assert.deepEqual(includesOf(second), [slash(c.xdgConfig), slash(c.gitconfig)]);
    assert.deepEqual(includesOf(harness), [slash(c.gitconfig)]);
    assert.ok(harnessValues(harness).includes('C:/only/in/harness'));
  });

  test('a harness entry that a personal file also lists is removed, and no other entry is', () => {
    const shared = 'C:/shared/worktree';
    const c = setup({ 'home/.gitconfig': `[user]\n\tname = A\n[safe]\n\tdirectory = ${shared}\n` });
    const harness = harnessGitConfig(c.env);
    git(c.dir, { ...c.env, GIT_CONFIG_GLOBAL: harness }, 'config', '--file', harness, '--add', 'safe.directory', shared);
    git(c.dir, { ...c.env, GIT_CONFIG_GLOBAL: harness }, 'config', '--file', harness, '--add', 'safe.directory', 'C:/only/in/harness');
    const before = hash(c.gitconfig);
    harnessGitConfig(c.env);
    assert.deepEqual(harnessValues(harness), ['C:/only/in/harness']);
    assert.deepEqual(includesOf(harness), [slash(c.gitconfig)]);
    assert.equal(hash(c.gitconfig), before);
  });

  test('a lock held by another process is never removed, and a rewrite refuses with its name after the wait', () => {
    const c = setup({ 'home/.gitconfig': '[user]\n\tname = A\n' });
    const harness = harnessPath(personalFiles(c.env), c.env);
    const lock = `${harness}.lock`;
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    fs.writeFileSync(lock, 'held by someone else');
    assert.throws(() => harnessGitConfig(c.env, { waitMs: 0 }), (e) => e.message.includes(lock) && /held by another process/.test(e.message));
    assert.equal(fs.readFileSync(lock, 'utf8'), 'held by someone else');
    assert.equal(fs.existsSync(harness), false);
  });

  test('a refused rewrite leaves another writer\'s lock and the entries already written in place', () => {
    const c = setup({ 'home/.gitconfig': '[user]\n\tname = A\n' });
    const harness = harnessGitConfig(c.env);
    git(c.dir, { ...c.env, GIT_CONFIG_GLOBAL: harness }, 'config', '--file', harness, '--add', 'safe.directory', 'C:/written/by/other');
    const lock = `${harness}.lock`;
    fs.writeFileSync(lock, 'other writer');
    assert.throws(() => harnessGitConfig(c.env, { waitMs: 0 }), (e) => e.message.includes(lock));
    assert.equal(fs.readFileSync(lock, 'utf8'), 'other writer');
    assert.ok(harnessValues(harness).includes('C:/written/by/other'));
  });

  test('rewrites that run while other processes add entries keep every add that reported success', async () => {
    const c = setup({ 'home/.gitconfig': '[user]\n\tname = A\n' });
    const harness = harnessPath(personalFiles(c.env), c.env);
    // Each writer reports ready once it runs, and ok or fail for each add; the rewrites run while the writers are still adding.
    const WRITER = `const { spawnSync } = require('node:child_process');
const [file, tag, count] = process.argv.slice(1);
console.log('ready');
for (let i = 0; i < Number(count); i++) {
  const value = tag + '-' + i;
  const r = spawnSync('git', ['config', '--file', file, '--add', 'safe.directory', value]);
  console.log((r.status === 0 ? 'ok ' : 'fail ') + value);
}
console.log('done');`;
    const writers = ['w0', 'w1', 'w2'].map((tag) => {
      const w = { lines: [], done: false };
      w.child = spawn(process.execPath, ['-e', WRITER, harness, tag, '15'], { env: c.env, stdio: ['ignore', 'pipe', 'inherit'] });
      let text = '';
      w.ready = new Promise((resolve) => {
        w.child.stdout.on('data', (d) => {
          const lines = (text + d).split('\n');
          text = lines.pop();
          for (const l of lines) {
            if (l === 'ready') resolve();
            if (l === 'done') w.done = true;
            w.lines.push(l);
          }
        });
      });
      w.exited = new Promise((resolve) => w.child.on('close', resolve));
      return w;
    });
    await Promise.all(writers.map((w) => w.ready));
    const turn = () => new Promise((resolve) => setImmediate(resolve));
    // A second personal configuration rewrites its own harness meanwhile; the first one's adds must not depend on it.
    const other = setup({ 'home/.gitconfig': '[user]\n\tname = B\n' });
    await turn();
    harnessGitConfig(c.env);
    harnessGitConfig(other.env);
    await turn();
    harnessGitConfig(c.env);
    assert.notEqual(harnessPath(personalFiles(other.env), other.env), harness);
    assert.ok(writers.some((w) => !w.done), 'at least one writer was still adding when the rewrites ran');
    await Promise.all(writers.map((w) => w.exited));
    const kept = new Set(harnessValues(harness));
    const reported = writers.flatMap((w) => w.lines.filter((l) => l.startsWith('ok ')).map((l) => l.slice(3)));
    assert.ok(reported.length > 0);
    for (const value of reported) assert.ok(kept.has(value), `${value} reported success but is missing`);
  });
});

describe('precheck', () => {
  test('refuses a file that lists one folder twice, naming the file and the value', () => {
    const c = setup({ 'home/.gitconfig': '[safe]\n\tdirectory = C:/x/dup\n\tdirectory = C:/x/dup\n' });
    assert.throws(() => precheck(personalFiles(c.env)), (e) => e.message.includes(slash(c.gitconfig)) && e.message.includes('C:/x/dup'));
  });

  test('refuses a file that an included file makes list a folder twice, naming the included file', () => {
    const c = setup({ 'inc.gitconfig': '[safe]\n\tdirectory = C:/x/dup\n\tdirectory = C:/x/dup\n' });
    const inc = path.join(c.dir, 'inc.gitconfig');
    fs.writeFileSync(c.gitconfig, `[include]\n\tpath = "${slash(inc)}"\n`);
    assert.throws(() => precheck(personalFiles(c.env)), (e) => e.message.includes(slash(inc)) && e.message.includes('C:/x/dup'));
  });

  test('refuses an empty safe.directory line', () => {
    const c = setup({ 'home/.gitconfig': '[safe]\n\tdirectory =\n' });
    assert.throws(() => precheck(personalFiles(c.env)), (e) => e.message.includes(slash(c.gitconfig)) && /empty safe\.directory line/.test(e.message));
  });

  test('accepts one listing in each of two files, which Git reads without complaint', () => {
    const c = setup({ 'xdg/git/config': '[safe]\n\tdirectory = C:/x/one\n', 'home/.gitconfig': '[safe]\n\tdirectory = C:/x/one\n' });
    assert.doesNotThrow(() => precheck(personalFiles(c.env)));
  });
});

describe('the personal files hb reads', () => {
  // HOMEDRIVE and HOMEPATH exist on Windows only; the HOME case of this order is covered by the other tests.
  test('HOME, HOMEDRIVE and HOMEPATH, then USERPROFILE: each names the file git config --global reads', { skip: process.platform !== 'win32' }, () => {
    const c = setup();
    const folders = ['home-a', 'home-b', 'home-c'].map((n) => path.join(c.dir, n));
    folders.forEach((f, i) => {
      fs.mkdirSync(f, { recursive: true });
      fs.writeFileSync(path.join(f, '.gitconfig'), `[safe]\n\tdirectory = C:/entry/${i}\n`);
    });
    const env = (vars) => {
      const e = { ...process.env, XDG_CONFIG_HOME: c.xdg, HB_HOME: c.hb };
      for (const k of ['HOME', 'HOMEDRIVE', 'HOMEPATH', 'USERPROFILE', 'GIT_CONFIG_GLOBAL']) delete e[k];
      return { ...e, ...vars };
    };
    const drive = path.parse(folders[1]).root.replace(/[\\/]$/, '');
    // The third case is checked against hb's rule only: Git spawned from Node ignores USERPROFILE when HOME and
    // HOMEDRIVE/HOMEPATH are both unset (it reads the account's profile), and Windows always sets the latter two.
    const cases = [
      [env({ HOME: folders[0], HOMEDRIVE: drive, HOMEPATH: folders[1].slice(drive.length), USERPROFILE: folders[2] }), folders[0], true],
      [env({ HOMEDRIVE: drive, HOMEPATH: folders[1].slice(drive.length), USERPROFILE: folders[2] }), folders[1], true],
      [env({ USERPROFILE: folders[2] }), folders[2], false],
    ];
    for (const [e, expected, checkedByGit] of cases) {
      const files = personalFiles(e);
      assert.deepEqual(files, [slash(path.join(expected, '.gitconfig'))]);
      if (!checkedByGit) continue;
      const origin = git(c.dir, e, 'config', '--global', '--includes', '--show-origin', '--get-all', 'safe.directory').split('\t')[0].replace(/^file:/, '');
      assert.equal(slash(origin), files[0]);
    }
  });

  // Git reads HOME in /c/ form only from a Git Bash process (Node passes it through unconverted), so Git runs in bash here.
  test('HOME in Git Bash /c/ form names the same file as the drive-letter form', { skip: process.platform !== 'win32' || !process.env.MSYSTEM }, () => {
    const c = setup({ 'home/.gitconfig': '[safe]\n\tdirectory = C:/entry/bash\n' });
    const bashForm = `/${c.home.slice(0, 1).toLowerCase()}${slash(c.home).slice(2)}`;
    assert.deepEqual(personalFiles({ ...c.env, HOME: bashForm }), personalFiles(c.env));
    const origin = execFileSync('bash', ['-c', 'git config --global --includes --show-origin --get-all safe.directory'], { env: { ...c.env, HOME: bashForm }, encoding: 'utf8' }).split('\t')[0];
    assert.equal(slash(origin.replace(/^file:/, '')), slash(c.gitconfig));
  });
});

describe('stale entries', () => {
  test('counts Archon worktree entries whose folder is gone, once per file they are written in, and reads through includes', () => {
    const c = setup();
    const live = path.join(c.dir, 'workspaces', '_local', 'dev-harness', 'worktrees', 'hb', 'live');
    fs.mkdirSync(live, { recursive: true });
    const gone = (n) => slash(path.join(c.dir, 'workspaces', '_local', 'dev-harness', 'worktrees', 'hb', n));
    const inc = path.join(c.dir, 'inc.gitconfig');
    fs.writeFileSync(inc, `[safe]\n\tdirectory = ${gone('gone2')}\n\tdirectory = ${gone('gone3')}\n\tdirectory = ${slash(live)}\n`);
    fs.writeFileSync(c.gitconfig, `[safe]\n\tdirectory = ${gone('gone1')}\n\tdirectory = ${slash(live)}\n[include]\n\tpath = "${slash(inc)}"\n`);
    const files = personalFiles(c.env);
    const counts = Object.fromEntries(staleSafeDirectories(files).map((r) => [r.origin, r.count]));
    assert.deepEqual(counts, { [slash(c.gitconfig)]: 1, [slash(inc)]: 2 });
    // Listing the included file as well does not count its entries twice.
    assert.deepEqual(Object.fromEntries([...valuesByOrigin([...files, inc])].map(([o, v]) => [o, v.length])), { [slash(c.gitconfig)]: 2, [slash(inc)]: 3 });
    assert.deepEqual(staleSafeDirectories([...files, inc]).map((r) => r.count).sort(), [1, 2]);
  });

  test('the answer is the same when GIT_CONFIG_GLOBAL is the harness, and the harness is never counted', () => {
    const missing = `${slash(ROOT_TMP)}/workspaces/_local/dev-harness/worktrees/hb/gone`;
    const c = setup({ 'home/.gitconfig': `[safe]\n\tdirectory = ${missing}\n` });
    const harness = harnessGitConfig(c.env);
    git(c.dir, { ...c.env, GIT_CONFIG_GLOBAL: harness }, 'config', '--file', harness, '--add', 'safe.directory', 'C:/workspaces/_local/x/worktrees/y');
    const plain = staleSafeDirectories(personalFiles(c.env));
    const underHarness = staleSafeDirectories(personalFiles({ ...c.env, GIT_CONFIG_GLOBAL: harness }));
    assert.deepEqual(underHarness, plain);
    assert.ok(plain.every((r) => !r.origin.includes('/git/archon-')));
  });

  test('doctor prints one warning per file with a count, and none when every count is zero', () => {
    assert.deepEqual(gitConfigWarnings([{ origin: 'C:/a/.gitconfig', count: 0 }]), []);
    assert.deepEqual(gitConfigWarnings([{ origin: 'C:/a/.gitconfig', count: 1 }, { origin: 'C:/a/inc', count: 2 }, { origin: 'C:/a/x', count: 0 }]), [
      '1 stale Archon worktree entry in C:/a/.gitconfig; hb never edits this file, remove those lines yourself',
      '2 stale Archon worktree entries in C:/a/inc; hb never edits this file, remove those lines yourself',
    ]);
  });
});

describe('the docs say what changed', () => {
  test('the testing, guide and README pages describe the harness, the refusal, the lock, the isolation and the --includes caveat', () => {
    const text = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
    const guide = text('docs/guide.md');
    assert.match(guide, /archon-<id>\.gitconfig|harness file/);
    assert.match(guide, /refus/i);
    assert.match(guide, /\.lock/);
    assert.match(guide, /--includes/);
    assert.match(guide, /Git 2\.\d+/);
    assert.match(text('docs/testing.md'), /HB_TEST_REAL_HOME/);
    assert.match(text('docs/testing.md'), /HB_TEST_TMP/);
    assert.match(text('README.md'), /harness file|hb doctor/);
  });
});
