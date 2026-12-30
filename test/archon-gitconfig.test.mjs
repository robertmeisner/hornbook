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
import { harnessGitConfig, harnessPath, personalFiles, personalSources, precheck, staleSafeDirectories, valuesByOrigin, valuesOf } from '../src/archon-gitconfig.mjs';
import { gitConfigWarnings } from '../src/doctor.mjs';
import { guideText } from './guide-text.mjs';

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
  // The identity the isolation gives commits would win over the personal file's: these cases read identity from the file.
  for (const k of ['GIT_CONFIG_GLOBAL', 'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL']) delete env[k];
  return { dir, home, xdg, hb, env, gitconfig: path.join(home, '.gitconfig'), xdgConfig: path.join(xdg, 'git', 'config') };
}
const withHarness = (env) => ({ ...env, GIT_CONFIG_GLOBAL: harnessGitConfig(env) });
const includesOf = (file) => [...fs.readFileSync(file, 'utf8').matchAll(/^\s*path = (".*")$/gm)].map((m) => JSON.parse(m[1]));
const harnessValues = (file) => valuesOf(file, { includes: false }).map((e) => e.value);
const git = (cwd, env, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();
// Git for Windows' own bash, found from git's exec path (<root>/ucrt64/libexec/git-core): `bash` on PATH can be the WSL launcher.
const GIT_BASH = process.platform === 'win32' ? (() => {
  const bash = path.resolve(execFileSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true }).trim(), '..', '..', '..', 'bin', 'bash.exe');
  return fs.existsSync(bash) ? bash : null;
})() : null;
// A clock that moves only when the code sleeps: a rewrite that waits for a lock waits in this clock, not in wall-clock time.
function fakeClock() {
  const clock = { t: 0, now: () => clock.t, sleep: (ms) => { clock.t += ms; } };
  return clock;
}
// A clock at a fifth of real time, sleeping for real: its 10 000-unit budget is 50 s of wall time, enough for a loaded
// machine's Git writers to release the same lock, while it still waits for the real lock. The ten-second refusal stays
// covered by the fake-clock cases above, which need no real time.
function loadedClock() {
  return { now: () => performance.now() / 5, sleep: (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) };
}

describe('the harness file', () => {
  test('includes each existing personal file, XDG first, with forward slashes; a missing file gets no section', () => {
    const c = setup({ 'xdg/git/config': '[core]\n\teditor = x\n', 'home/.gitconfig': '[user]\n\tname = A\n' });
    const harness = harnessGitConfig(c.env);
    assert.deepEqual(includesOf(harness), [slash(c.xdgConfig), slash(c.gitconfig)]);
    assert.equal(fs.readFileSync(harness, 'utf8').match(/\[include\]/g).length, 2);
    assert.equal(harness, harnessPath(personalSources(c.env), c.env));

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

  test('a name or an address that a step sets does not sign its run\'s commits, and with a hooks folder is gone at the next start', () => {
    const c = setup({ 'home/.gitconfig': '[user]\n\tname = Person Name\n\temail = person@example.invalid\n' });
    const personal = hash(c.gitconfig);
    const first = withHarness(c.env);
    const set = (...args) => git(c.dir, first, 'config', '--global', ...args);
    set('--add', 'safe.directory', 'C:/entry/before');
    set('user.name', 'Invented Name');
    set('user.email', 'invented@example.invalid');
    set('core.hooksPath', slash(path.join(c.dir, 'invented-hooks')));
    set('safe.bareRepository', 'explicit');
    set('--add', 'safe.directory', 'C:/entry/after');

    const repo = path.join(c.dir, 'repo');
    fs.mkdirSync(repo);
    git(repo, first, 'init', '-q');
    const signedByPerson = (env, when) => {
      git(repo, env, 'commit', '-q', '--allow-empty', '-m', 'probe');
      assert.equal(git(repo, env, 'log', '-1', '--format=%an|%ae|%cn|%ce'), 'Person Name|person@example.invalid|Person Name|person@example.invalid', when);
    };
    signedByPerson(first, 'after a step set a name');
    // Git removes a section it empties, so the third name shows whether the section outlives the unset.
    set('--unset', 'user.name');
    set('--unset', 'user.email');
    set('user.name', 'Third Name');
    set('user.email', 'third@example.invalid');
    signedByPerson(first, 'after a step unset that name and set a third one');

    const next = withHarness(c.env);
    signedByPerson(next, 'at the next start');
    for (const key of ['core.hooksPath', 'safe.bareRepository']) assert.equal(git(repo, next, 'config', '--default', 'unset', '--get', key), 'unset', key);
    assert.deepEqual(harnessValues(next.GIT_CONFIG_GLOBAL), ['C:/entry/before', 'C:/entry/after']);
    assert.ok(fs.readFileSync(next.GIT_CONFIG_GLOBAL, 'utf8').endsWith('\n'));
    assert.equal(hash(c.gitconfig), personal);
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

  test('a second rewrite is skipped when nothing changed; a personal file appearing or going keeps the same harness and its entries', () => {
    const c = setup({ 'home/.gitconfig': '[user]\n\tname = A\n' });
    const harness = harnessGitConfig(c.env);
    git(c.dir, { ...c.env, GIT_CONFIG_GLOBAL: harness }, 'config', '--file', harness, '--add', 'safe.directory', 'C:/only/in/harness');
    fs.utimesSync(harness, 1000, 1000);
    assert.equal(harnessGitConfig(c.env), harness);
    assert.equal(fs.statSync(harness).mtimeMs, 1000000);
    assert.ok(harnessValues(harness).includes('C:/only/in/harness'));

    // The XDG file appears: its include section joins the same harness, and the next run still finds the entry there.
    fs.mkdirSync(path.dirname(c.xdgConfig), { recursive: true });
    fs.writeFileSync(c.xdgConfig, '[core]\n\teditor = x\n');
    assert.equal(harnessGitConfig(c.env), harness);
    assert.deepEqual(includesOf(harness), [slash(c.xdgConfig), slash(c.gitconfig)]);
    assert.ok(harnessValues(harness).includes('C:/only/in/harness'));

    // The XDG file goes: its section leaves the harness, and the entry stays.
    fs.rmSync(c.xdgConfig);
    assert.equal(harnessGitConfig(c.env), harness);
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

  test('a lock held by another process is never removed; a rewrite waits ten seconds of clock time, then refuses naming it', () => {
    const c = setup({ 'home/.gitconfig': '[user]\n\tname = A\n' });
    const harness = harnessPath(personalSources(c.env), c.env);
    const lock = `${harness}.lock`;
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    fs.writeFileSync(lock, 'held by someone else');
    const clock = fakeClock();
    assert.throws(() => harnessGitConfig(c.env, clock), (e) => e.message.includes(lock) && /held by another process/.test(e.message));
    assert.equal(clock.t, 10000, 'the default wait is ten seconds');
    assert.equal(fs.readFileSync(lock, 'utf8'), 'held by someone else');
    assert.equal(fs.existsSync(harness), false);
  });

  test('a refused rewrite leaves another writer\'s lock and the entries already written in place', () => {
    const c = setup({ 'home/.gitconfig': '[user]\n\tname = A\n' });
    const harness = harnessGitConfig(c.env);
    git(c.dir, { ...c.env, GIT_CONFIG_GLOBAL: harness }, 'config', '--file', harness, '--add', 'safe.directory', 'C:/written/by/other');
    const lock = `${harness}.lock`;
    fs.writeFileSync(lock, 'other writer');
    const clock = fakeClock();
    assert.throws(() => harnessGitConfig(c.env, clock), (e) => e.message.includes(lock));
    assert.equal(clock.t, 10000);
    assert.equal(fs.readFileSync(lock, 'utf8'), 'other writer');
    assert.ok(harnessValues(harness).includes('C:/written/by/other'));
  });

  test('rewrites that run while other processes add entries keep every add that reported success', async () => {
    const c = setup({ 'home/.gitconfig': '[user]\n\tname = A\n' });
    const harness = harnessPath(personalSources(c.env), c.env);
    // A writer prints ready, then appends one ok or fail line per add to its own progress file. The test reads those files:
    // its own callbacks cannot run while a synchronous rewrite holds the thread. While the test's turn file names a
    // rewrite, each writer makes one add during it and then waits for the next, so three writers that take Git's lock
    // in turn cannot keep it from a rewrite that waits for them. A loaded machine's writers can hold the lock longer
    // than the product's ten seconds, so each rewrite gets loadedClock, whose budget is 50 s of wall time.
    const WRITER = `const fs = require('fs'); const { spawnSync } = require('node:child_process');
const [file, tag, stop, progress, turn] = process.argv.slice(1);
const log = (line) => fs.appendFileSync(progress, line + '\\n');
const cell = new Int32Array(new SharedArrayBuffer(4));
const rewrite = () => { try { return fs.readFileSync(turn, 'utf8'); } catch { return null; } };
let addedIn = null;
console.log('ready');
for (let i = 0; i < 500 && !fs.existsSync(stop);) {
  const now = rewrite();
  if (now !== null && now === addedIn) { Atomics.wait(cell, 0, 0, 5); continue; }
  addedIn = now;
  const value = tag + '-' + i++;
  const r = spawnSync('git', ['config', '--file', file, '--add', 'safe.directory', value], { windowsHide: true });
  log((r.status === 0 ? 'ok ' : 'fail ') + value);
}
log('done');`;
    const progressLines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : []);
    // The writers add until the stop file exists, so none can finish before the test is done with the rewrites.
    const stop = path.join(c.dir, 'stop');
    const turn = path.join(c.dir, 'turn');
    const writers = ['w0', 'w1', 'w2'].map((tag) => {
      const progress = path.join(c.dir, `progress-${tag}.log`);
      const child = spawn(process.execPath, ['-e', WRITER, harness, tag, stop, progress, turn], { env: c.env, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
      return { progress, ready: new Promise((resolve) => child.stdout.once('data', resolve)), exited: new Promise((resolve) => child.on('close', resolve)) };
    });
    await Promise.all(writers.map((w) => w.ready));
    const attempts = () => writers.map((w) => progressLines(w.progress).filter((l) => /^(ok|fail) /.test(l)).length);
    const before = attempts();
    // Each rewrite changes the include sections (the XDG file comes and goes), so each one is a real rewrite. The loop runs
    // until every writer has added during the rewrites, with a cap that fails the test instead of looping on. The cap is
    // time on a monotonic clock, not a count of rewrites, which a loaded machine can finish before a writer is scheduled.
    let rewrites = 0;
    const cap = performance.now() + 60000;
    try {
      for (; performance.now() < cap && (rewrites < 2 || attempts().some((n, i) => n === before[i])); rewrites++) {
        if (rewrites % 2 === 0) {
          fs.mkdirSync(path.dirname(c.xdgConfig), { recursive: true });
          fs.writeFileSync(c.xdgConfig, '[core]\n\teditor = x\n');
        } else {
          fs.rmSync(c.xdgConfig, { force: true });
        }
        fs.writeFileSync(turn, String(rewrites));
        harnessGitConfig(c.env, loadedClock());
      }
    } finally {
      fs.writeFileSync(stop, '');
    }
    assert.ok(rewrites >= 2, 'two content-changing rewrites ran');
    assert.deepEqual(includesOf(harness), [c.xdgConfig, c.gitconfig].filter((f) => fs.existsSync(f)).map(slash));
    // Every writer made adds while the rewrites ran.
    assert.ok(attempts().every((n, i) => n > before[i]), 'every writer was still adding during the rewrites');
    await Promise.all(writers.map((w) => w.exited));
    const kept = new Set(harnessValues(harness));
    const lines = writers.flatMap((w) => progressLines(w.progress).filter((l) => /^(ok|fail) /.test(l)));
    const reported = lines.filter((l) => l.startsWith('ok ')).map((l) => l.slice(3));
    assert.ok(reported.length > 0);
    for (const value of reported) assert.ok(kept.has(value), `${value} reported success but is missing`);
    // A refused add (its lock was held by hb) wrote nothing, so its value is not in the harness.
    for (const value of lines.filter((l) => l.startsWith('fail ')).map((l) => l.slice(5))) assert.ok(!kept.has(value), `${value} failed but is in the harness`);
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

  test('refuses a folder listed in two personal files, naming both files and the value', () => {
    const c = setup({ 'xdg/git/config': '[safe]\n\tdirectory = C:/x/one\n', 'home/.gitconfig': '[safe]\n\tdirectory = C:/x/one\n' });
    assert.throws(() => precheck(personalFiles(c.env)), (e) => e.message.includes(slash(c.xdgConfig)) && e.message.includes(slash(c.gitconfig)) && e.message.includes('C:/x/one'));
  });

  test('refuses a folder that a personal file and a file it includes both list, naming both files', () => {
    const c = setup({ 'inc.gitconfig': '[safe]\n\tdirectory = C:/x/one\n' });
    const inc = path.join(c.dir, 'inc.gitconfig');
    fs.writeFileSync(c.gitconfig, `[safe]\n\tdirectory = C:/x/one\n[include]\n\tpath = "${slash(inc)}"\n`);
    assert.throws(() => precheck(personalFiles(c.env)), (e) => e.message.includes(slash(c.gitconfig)) && e.message.includes(slash(inc)) && e.message.includes('C:/x/one'));
  });

  test('accepts distinct folders listed in two personal files', () => {
    const c = setup({ 'xdg/git/config': '[safe]\n\tdirectory = C:/x/one\n', 'home/.gitconfig': '[safe]\n\tdirectory = C:/x/two\n' });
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

  test('a GIT_CONFIG_GLOBAL the person set stays the personal file inside a run: identity, stale entries and harness are the same', () => {
    const c = setup({ 'home/.gitconfig': '[user]\n\tname = Home\n' });
    const chosen = path.join(c.dir, 'chosen', 'gitconfig');
    fs.mkdirSync(path.dirname(chosen), { recursive: true });
    const stale = `${slash(ROOT_TMP)}/workspaces/_local/dev-harness/worktrees/hb/gone`;
    fs.writeFileSync(chosen, `[user]\n\tname = Chosen\n\temail = chosen@example.invalid\n[safe]\n\tdirectory = ${stale}\n`);
    const env = { ...c.env, GIT_CONFIG_GLOBAL: chosen };
    const harness = harnessGitConfig(env);
    // What an Archon child, or an hb run started inside one, sees: GIT_CONFIG_GLOBAL is the harness.
    const inside = { ...c.env, GIT_CONFIG_GLOBAL: harness };
    assert.deepEqual(personalFiles(inside), [slash(chosen)]);
    assert.equal(harnessPath(personalSources(inside), inside), harness);
    assert.deepEqual(staleSafeDirectories(personalFiles(inside)), staleSafeDirectories(personalFiles(env)));
    assert.deepEqual(staleSafeDirectories(personalFiles(inside)).map((r) => r.count), [1]);
    assert.equal(harnessGitConfig(inside), harness);
    const repo = path.join(c.dir, 'repo');
    fs.mkdirSync(repo);
    git(repo, inside, 'init', '-q');
    git(repo, inside, 'commit', '-q', '--allow-empty', '-m', 'inside a run');
    assert.equal(git(repo, inside, 'log', '-1', '--format=%an|%ae'), 'Chosen|chosen@example.invalid');
  });

  test('a personal file kept under the harness folder is read as the person\'s file: it is included, and its identity and entries still count', () => {
    const c = setup();
    const personal = path.join(c.hb, '.dev-harness', 'git', 'personal.gitconfig');
    fs.mkdirSync(path.dirname(personal), { recursive: true });
    const gone = `${slash(ROOT_TMP)}/workspaces/_local/dev-harness/worktrees/hb/gone-kept`;
    fs.writeFileSync(personal, `[user]\n\tname = Person\n[safe]\n\tdirectory = ${gone}\n`);
    const env = { ...c.env, GIT_CONFIG_GLOBAL: personal };
    assert.deepEqual(personalSources(env), [slash(personal)]);
    assert.deepEqual(staleSafeDirectories(personalFiles(env)).map((r) => r.count), [1]);
    const harness = harnessGitConfig(env);
    assert.deepEqual(includesOf(harness), [slash(personal)]);
    const inside = { ...c.env, GIT_CONFIG_GLOBAL: harness };
    assert.equal(git(c.dir, inside, 'config', '--global', '--includes', '--get', 'user.name'), 'Person');
  });

  test('a relative GIT_CONFIG_GLOBAL is resolved against the working folder: the harness includes the same file and identity still comes from it', () => {
    const c = setup({ 'chosen.gitconfig': '[user]\n\tname = Relative User\n' });
    const env = { ...c.env, GIT_CONFIG_GLOBAL: 'chosen.gitconfig' };
    const cwd = process.cwd();
    process.chdir(c.dir);
    try {
      const chosen = slash(path.join(c.dir, 'chosen.gitconfig'));
      assert.deepEqual(personalFiles(env), [chosen]);
      const harness = harnessGitConfig(env);
      assert.deepEqual(includesOf(harness), [chosen]);
      // Git reads the harness from any folder: the include must resolve to the file the person named.
      const inside = { ...c.env, GIT_CONFIG_GLOBAL: harness };
      assert.equal(git(c.dir, inside, 'config', '--global', '--includes', '--get', 'user.name'), 'Relative User');
    } finally {
      process.chdir(cwd);
    }
  });

  // Git reads HOME in /c/ form only from a Git Bash process (Node passes it through unconverted), so Git runs in bash here.
  test('HOME in Git Bash /c/ form names the same file as the drive-letter form', { skip: GIT_BASH ? false : 'no Git for Windows bash.exe under git --exec-path, so the /c/ form case does not run here' }, () => {
    const c = setup({ 'home/.gitconfig': '[safe]\n\tdirectory = C:/entry/bash\n' });
    const bashForm = `/${c.home.slice(0, 1).toLowerCase()}${slash(c.home).slice(2)}`;
    assert.deepEqual(personalFiles({ ...c.env, HOME: bashForm }), personalFiles(c.env));
    const origin = execFileSync(GIT_BASH, ['-c', 'git config --global --includes --show-origin --get-all safe.directory'], { env: { ...c.env, HOME: bashForm }, encoding: 'utf8', windowsHide: true }).split('\t')[0];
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

  test('a file included twice is read once: its stale entry counts once, and the repeat is not reported as a duplicate', () => {
    const c = setup();
    const gone = `${slash(ROOT_TMP)}/workspaces/_local/dev-harness/worktrees/hb/gone-twice`;
    const inc = path.join(c.dir, 'inc.gitconfig');
    fs.writeFileSync(inc, `[safe]\n\tdirectory = ${gone}\n`);
    fs.writeFileSync(c.gitconfig, `[include]\n\tpath = "${slash(inc)}"\n[include]\n\tpath = "${slash(inc)}"\n`);
    const files = personalFiles(c.env);
    assert.deepEqual(staleSafeDirectories(files).map((r) => [r.origin, r.count]), [[slash(inc), 1]]);
    assert.doesNotThrow(() => precheck(files));
  });

  test('a file included under two path spellings is one physical file: its stale entry counts once and the precheck accepts it', () => {
    const c = setup();
    const gone = `${slash(ROOT_TMP)}/workspaces/_local/dev-harness/worktrees/hb/gone-spelled`;
    const inc = path.join(c.dir, 'inc.gitconfig');
    fs.writeFileSync(inc, `[safe]\n\tdirectory = ${gone}\n`);
    // The same file through its absolute path and through a path relative to the personal file's folder. Git reports the two
    // spellings as two origins only when they differ as strings, so the relative one is written with its `..`.
    fs.writeFileSync(c.gitconfig, `[include]\n\tpath = "${slash(inc)}"\n[include]\n\tpath = "../inc.gitconfig"\n`);
    const files = personalFiles(c.env);
    const rows = staleSafeDirectories(files);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].count, 1);
    assert.deepEqual(gitConfigWarnings(rows, 'linux'), [`1 stale Archon worktree entry in ${rows[0].origin} (_local/dev-harness: 1); hb never edits this file; to back it up and remove just those, run: cp -p '${rows[0].origin}' '${rows[0].origin}'.hb-backup-"$(date +%Y%m%d%H%M%S)" && { git config --file '${rows[0].origin}' --fixed-value --unset-all safe.directory '${gone}'; }`]);
    assert.doesNotThrow(() => precheck(files));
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

  test('doctor prints one warning per file with a count, its projects and a removal command, and none when every count is zero', () => {
    const a = 'C:/w/workspaces/o/a/worktrees/hb/x';
    const b = 'C:\\w\\workspaces\\o\\b\\worktrees\\hb\\y';
    assert.deepEqual(gitConfigWarnings([{ origin: 'C:/a/.gitconfig', count: 0, stale: [] }], 'win32'), []);
    const rm = (f, v) => `git config --file '${f}' --fixed-value --unset-all safe.directory '${v}'`;
    const copy = (f) => `Copy-Item -LiteralPath '${f}' -Destination ('${f}' + '.hb-backup-' + (Get-Date -Format yyyyMMddHHmmss)); if ($?) `;
    assert.deepEqual(gitConfigWarnings([{ origin: 'C:/a/.gitconfig', count: 1, stale: [a] }, { origin: 'C:/a/inc', count: 2, stale: [b, a] }, { origin: 'C:/a/x', count: 0, stale: [] }], 'win32'), [
      `1 stale Archon worktree entry in C:/a/.gitconfig (o/a: 1); hb never edits this file; to back it up and remove just those, run: ${copy('C:/a/.gitconfig')}{ ${rm('C:/a/.gitconfig', a)} }`,
      `2 stale Archon worktree entries in C:/a/inc (o/a: 1, o/b: 1); hb never edits this file; to back it up and remove just those, run: ${copy('C:/a/inc')}{ ${rm('C:/a/inc', b)}; ${rm('C:/a/inc', a)} }`,
    ]);
  });
});

describe('the docs say what changed', () => {
  test('the testing, guide and README pages describe the harness, the refusal, the lock, the isolation and the --includes caveat', () => {
    const text = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
    const guide = guideText();
    assert.match(guide, /archon-<id>\.gitconfig|harness file/);
    assert.match(guide, /refus/i);
    assert.match(guide, /\.lock/);
    assert.match(guide, /--includes/);
    assert.match(guide, /Git 2\.\d+/);
    assert.match(text('docs/testing.md'), /HB_TEST_REAL_HOME/);
    assert.match(text('docs/testing.md'), /HB_TEST_TMP/);
    assert.match(text('docs/readme-reference.md'), /harness file|hb doctor/);
  });
});
