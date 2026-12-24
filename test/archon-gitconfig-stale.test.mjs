// DH-172: the harness Git config stops growing. A start that finds the harness quiet for a minute removes the Archon
// worktree entries whose folder is gone, from the harness only; the person's files keep theirs, and doctor reports the
// harness entry and stale counts. Real Git config files; the writers that race a rewrite are child processes.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { folderGone, harnessEntries, harnessGitConfig, harnessPath, personalFiles, personalSources, staleEntry, staleSafeDirectories, valuesOf } from '../src/archon-gitconfig.mjs';
import { doctor, doctorProbe, printDoctor } from '../src/doctor.mjs';
import { guideText } from './guide-text.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const ROOT_TMP = fs.mkdtempSync(path.join(TEST_TMP, 'gitconfig-stale-'));
const hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const slash = (p) => p.replaceAll('\\', '/');

// A personal configuration in a folder of its own, as test/archon-gitconfig.test.mjs sets one up.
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
  for (const k of ['GIT_CONFIG_GLOBAL', 'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL']) delete env[k];
  return { dir, home, xdg, hb, env, gitconfig: path.join(home, '.gitconfig'), xdgConfig: path.join(xdg, 'git', 'config') };
}
const git = (cwd, env, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();
const addEntry = (cwd, env, harness, value) => git(cwd, env, 'config', '--file', harness, '--add', 'safe.directory', value);
const harnessValues = (file) => valuesOf(file, { includes: false }).map((e) => e.value);
// A worktree-shaped entry in this case's folder; its folder is made only when a case wants it to exist.
const worktree = (c, ...rest) => slash(path.join(c.dir, 'workspaces', '_local', 'repo', 'worktrees', 'hb', ...rest));
const twoMinutesAgo = () => new Date(Date.now() - 120000);
const makeQuiet = (file) => fs.utimesSync(file, twoMinutesAgo(), twoMinutesAgo());
function fakeClock() {
  const clock = { t: 0, now: () => clock.t, sleep: (ms) => { clock.t += ms; } };
  return clock;
}
function captured(fn) {
  const lines = [];
  const log = console.log;
  console.log = (s) => lines.push(String(s));
  try { fn(); } finally { console.log = log; }
  return lines;
}
const spend = { usd: 0, tokens: 0, runs: 0, dayUsd: 0, dayTokens: 0 };
const external = { spend: () => spend, projects: () => [] };
// The hb on PATH may be an older release whose version check creates the legacy store in this fresh home.
const doctorReport = (project, env) => doctor(project, { env, external, probe: { ...doctorProbe(project, env), cli: () => ({ state: 'absent' }) } });

describe('removal from the harness', () => {
  test('removes the stale Archon worktree entries, quoted or with backslashes, and leaves every other line but a run\'s own settings byte for byte', () => {
    const c = setup({ 'home/.gitconfig': '[user]\n\tname = A\n' });
    const harness = harnessGitConfig(c.env);
    const live = path.join(c.dir, 'workspaces', '_local', 'repo', 'worktrees', 'hb', 'live');
    fs.mkdirSync(live, { recursive: true });
    const entries = {
      quoted: worktree(c, 'gone # quoted'),
      backslashed: worktree(c, 'gone-back').replaceAll('/', '\\'),
      plain: worktree(c, 'gone-plain'),
      live: slash(live),
    };
    for (const value of Object.values(entries)) addEntry(c.dir, c.env, harness, value);
    addEntry(c.dir, c.env, harness, 'C:/only/in/harness');
    addEntry(c.dir, c.env, harness, '*');
    addEntry(c.dir, c.env, harness, '');
    fs.appendFileSync(harness, '# a hand-written comment\n[user]\n\tname = set by a run\n');
    const before = fs.readFileSync(harness, 'utf8');
    // Git writes a value with a `#` quoted, and one with backslashes escaped.
    assert.match(before, /directory = ".*gone # quoted"/);
    assert.match(before, /directory = .*gone-back/);
    const personal = hash(c.gitconfig);
    makeQuiet(harness);
    harnessGitConfig(c.env);
    assert.deepEqual(harnessValues(harness), [entries.live, 'C:/only/in/harness', '*', '']);
    assert.equal(hash(c.gitconfig), personal);
    // Every kept line is the line it was, in the same order: exactly the three stale lines
    // and the [user] section a run left there went.
    const afterLines = fs.readFileSync(harness, 'utf8').split('\n');
    let at = 0;
    const removed = [];
    for (const line of before.split('\n')) {
      if (afterLines[at] === line) at++;
      else removed.push(line);
    }
    assert.equal(at, afterLines.length);
    assert.equal(removed.length, 5);
    assert.deepEqual(removed.slice(3), ['[user]', '\tname = set by a run']);
    assert.ok(afterLines.includes('# a hand-written comment'));
  });

  test('keeps an entry whose folder exists, a value that is not an Archon worktree entry, and an entry whose lookup fails for another reason', () => {
    const c = setup({ 'home/.gitconfig': '[user]\n\tname = A\n' });
    const harness = harnessGitConfig(c.env);
    const live = path.join(c.dir, 'workspaces', '_local', 'repo', 'worktrees', 'hb', 'live');
    fs.mkdirSync(live, { recursive: true });
    for (const value of [slash(live), 'C:/only/in/harness', '*', '']) addEntry(c.dir, c.env, harness, value);
    makeQuiet(harness);
    harnessGitConfig(c.env);
    assert.deepEqual(harnessValues(harness), [slash(live), 'C:/only/in/harness', '*', '']);
    // Only a lookup that says not found means the folder is gone; any other failure keeps the entry.
    const missing = () => { const e = new Error('no such file'); e.code = 'ENOENT'; throw e; };
    const denied = () => { const e = new Error('permission denied'); e.code = 'EACCES'; throw e; };
    const gone = 'C:/workspaces/_local/repo/worktrees/hb/gone';
    assert.equal(folderGone(gone, missing), true);
    assert.equal(folderGone(gone, denied), false);
    assert.equal(folderGone(gone, () => {}), false);
    assert.equal(staleEntry(gone, denied), false);
    assert.equal(staleEntry(gone, missing), true);
    assert.equal(staleEntry('C:/only/in/harness', missing), false);
    assert.equal(staleEntry('*', missing), false);
    assert.equal(staleEntry('', missing), false);
    // The personal-file count follows the same rule.
    fs.writeFileSync(c.gitconfig, `[user]\n\tname = A\n[safe]\n\tdirectory = ${gone}\n`);
    assert.deepEqual(staleSafeDirectories(personalFiles(c.env), denied).map((r) => r.count), [0]);
    assert.deepEqual(staleSafeDirectories(personalFiles(c.env), missing).map((r) => r.count), [1]);
  });

  test('removes stale entries only when the harness was last written at least 60 seconds before the call', () => {
    const c = setup({ 'home/.gitconfig': '[user]\n\tname = A\n' });
    const harness = harnessGitConfig(c.env);
    const recent = worktree(c, 'recent');
    addEntry(c.dir, c.env, harness, recent);
    // Ten seconds old: nothing is removed and the file is not rewritten.
    const ten = new Date(Date.now() - 10000);
    fs.utimesSync(harness, ten, ten);
    const before = hash(harness);
    const mtime = fs.statSync(harness).mtimeMs;
    harnessGitConfig(c.env);
    assert.equal(hash(harness), before);
    assert.equal(fs.statSync(harness).mtimeMs, mtime);
    assert.deepEqual(harnessValues(harness), [recent]);
    // Two minutes old: the stale entry goes.
    makeQuiet(harness);
    harnessGitConfig(c.env);
    assert.deepEqual(harnessValues(harness), []);
  });

  test('an entry written just before its folder is created survives the folder\'s creation; one still missing goes once quiet', () => {
    const c = setup({ 'home/.gitconfig': '[user]\n\tname = A\n' });
    const harness = harnessGitConfig(c.env);
    const folder = path.join(c.dir, 'workspaces', '_local', 'repo', 'worktrees', 'hb', 'fresh');
    const kept = slash(folder);
    const lost = worktree(c, 'lost');
    addEntry(c.dir, c.env, harness, kept);
    addEntry(c.dir, c.env, harness, lost);
    // A real rewrite at once (the XDG file appears): the file is fresh, so both entries stay.
    fs.mkdirSync(path.dirname(c.xdgConfig), { recursive: true });
    fs.writeFileSync(c.xdgConfig, '[core]\n\teditor = x\n');
    harnessGitConfig(c.env);
    assert.deepEqual(harnessValues(harness), [kept, lost]);
    // The folder now exists: its entry survives the quiet rewrite; the one still missing goes.
    fs.mkdirSync(folder, { recursive: true });
    makeQuiet(harness);
    harnessGitConfig(c.env);
    assert.deepEqual(harnessValues(harness), [kept]);
  });

  test('never edits a personal file: its stale entries stay and its SHA-256 is unchanged, also when GIT_CONFIG_GLOBAL names it', () => {
    const c = setup({ 'xdg/git/config': '[core]\n\teditor = x\n', 'home/.gitconfig': '[user]\n\tname = A\n' });
    fs.appendFileSync(c.xdgConfig, `[safe]\n\tdirectory = ${worktree(c, 'xdg-gone')}\n`);
    fs.appendFileSync(c.gitconfig, `[safe]\n\tdirectory = ${worktree(c, 'home-gone')}\n`);
    const harness = harnessGitConfig(c.env);
    addEntry(c.dir, c.env, harness, worktree(c, 'harness-gone'));
    const personal = [c.xdgConfig, c.gitconfig].map(hash);
    makeQuiet(harness);
    harnessGitConfig(c.env);
    assert.deepEqual([c.xdgConfig, c.gitconfig].map(hash), personal);
    assert.deepEqual(harnessValues(harness), []);
    assert.deepEqual(staleSafeDirectories(personalFiles(c.env)).map((r) => r.count).sort(), [1, 1]);

    // A file GIT_CONFIG_GLOBAL names is the person's file too: the harness includes it, and neither it nor its entry change.
    const chosen = path.join(c.dir, 'chosen', 'gitconfig');
    fs.mkdirSync(path.dirname(chosen), { recursive: true });
    fs.writeFileSync(chosen, `[user]\n\tname = Chosen\n[safe]\n\tdirectory = ${worktree(c, 'chosen-gone')}\n`);
    const env = { ...c.env, GIT_CONFIG_GLOBAL: chosen };
    const other = harnessGitConfig(env);
    addEntry(c.dir, env, other, worktree(c, 'other-gone'));
    const chosenHash = hash(chosen);
    makeQuiet(other);
    harnessGitConfig(env);
    assert.equal(hash(chosen), chosenHash);
    assert.deepEqual(harnessValues(other), []);
    assert.ok(harnessValues(chosen).includes(worktree(c, 'chosen-gone')));
  });

  test('a value a personal file also lists and a stale entry are both removed in one quiet rewrite', () => {
    const c = setup({ 'home/.gitconfig': '[user]\n\tname = A\n' });
    const shared = worktree(c, 'shared');
    fs.appendFileSync(c.gitconfig, `[safe]\n\tdirectory = ${shared}\n`);
    const harness = harnessGitConfig(c.env);
    const live = path.join(c.dir, 'workspaces', '_local', 'repo', 'worktrees', 'hb', 'live');
    fs.mkdirSync(live, { recursive: true });
    for (const value of [shared, worktree(c, 'gone'), slash(live)]) addEntry(c.dir, c.env, harness, value);
    const personal = hash(c.gitconfig);
    makeQuiet(harness);
    harnessGitConfig(c.env);
    assert.deepEqual(harnessValues(harness), [slash(live)]);
    assert.equal(hash(c.gitconfig), personal);
    assert.ok(harnessValues(c.gitconfig).includes(shared));
  });

  test('a lock held by another process is never removed or written over, and the start refuses', () => {
    const c = setup({ 'home/.gitconfig': '[user]\n\tname = A\n' });
    const harness = harnessGitConfig(c.env);
    const gone = worktree(c, 'lock-gone');
    addEntry(c.dir, c.env, harness, gone);
    makeQuiet(harness);
    const before = hash(harness);
    const lock = `${harness}.lock`;
    fs.writeFileSync(lock, 'held by someone else');
    const clock = fakeClock();
    assert.throws(() => harnessGitConfig(c.env, clock), (e) => e.message.includes(lock) && /held by another process/.test(e.message));
    assert.equal(clock.t, 10000, 'the default wait is ten seconds');
    assert.equal(fs.readFileSync(lock, 'utf8'), 'held by someone else');
    assert.equal(hash(harness), before);
    assert.deepEqual(harnessValues(harness), [gone]);
  });

  test('rewrites that remove stale entries keep every add that reported success', async () => {
    const c = setup({ 'home/.gitconfig': '[user]\n\tname = A\n' });
    const harness = harnessGitConfig(c.env);
    // A seeded stale entry makes each quiet rewrite run the removal and its read-back while the writers add.
    addEntry(c.dir, c.env, harness, worktree(c, 'seed-gone'));
    // Each writer prints ready, then adds one entry per turn. Half are worktree entries in a folder it creates first, half
    // are values that are not worktree entries; the writers add no stale entry, so every add that reports success must
    // survive. While the test's turn file names a rewrite, each writer makes one add during it and then waits for the
    // next, so three writers taking Git's lock in turn cannot keep it from the rewrite for its ten-second wait under load.
    const WRITER = `const fs = require('fs'); const path = require('path'); const { spawnSync } = require('node:child_process');
const [file, tag, stop, progress, turn, root] = process.argv.slice(1);
const log = (line) => fs.appendFileSync(progress, line + '\\n');
const cell = new Int32Array(new SharedArrayBuffer(4));
const rewrite = () => { try { return fs.readFileSync(turn, 'utf8'); } catch { return null; } };
let addedIn = null;
console.log('ready');
for (let i = 0; i < 500 && !fs.existsSync(stop);) {
  const now = rewrite();
  if (now !== null && now === addedIn) { Atomics.wait(cell, 0, 0, 5); continue; }
  addedIn = now;
  const n = i++;
  const folder = path.join(root, 'workspaces', '_local', 'repo', 'worktrees', tag, String(n));
  const value = n % 2 ? 'C:/not/a/worktree/' + tag + '-' + n : folder;
  if (n % 2 === 0) fs.mkdirSync(folder, { recursive: true });
  const r = spawnSync('git', ['config', '--file', file, '--add', 'safe.directory', value], { windowsHide: true });
  log((r.status === 0 ? 'ok ' : 'fail ') + value);
}
log('done');`;
    const progressLines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : []);
    const stop = path.join(c.dir, 'stop');
    const turn = path.join(c.dir, 'turn');
    const writers = ['w0', 'w1', 'w2'].map((tag) => {
      const progress = path.join(c.dir, `progress-${tag}.log`);
      const child = spawn(process.execPath, ['-e', WRITER, harness, tag, stop, progress, turn, c.dir], { env: c.env, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
      return { progress, ready: new Promise((resolve) => child.stdout.once('data', resolve)), exited: new Promise((resolve) => child.on('close', resolve)) };
    });
    await Promise.all(writers.map((w) => w.ready));
    const attempts = () => writers.map((w) => progressLines(w.progress).filter((l) => /^(ok|fail) /.test(l)).length);
    const before = attempts();
    // Each rewrite changes the include sections (the XDG file comes and goes), so each one is a real rewrite, and each
    // finds the harness two minutes old so the removal runs too. A writer may replace the file in between (making it
    // fresh, which only skips the removal) or block the touch on Windows; the adds this test checks are kept either way.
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
        try { makeQuiet(harness); } catch { /* a writer holds it; this rewrite skips the removal */ }
        harnessGitConfig(c.env);
      }
    } finally {
      fs.writeFileSync(stop, '');
    }
    assert.ok(rewrites >= 2, 'two content-changing rewrites ran');
    assert.ok(attempts().every((n, i) => n > before[i]), 'every writer was still adding during the rewrites');
    await Promise.all(writers.map((w) => w.exited));
    const kept = new Set(harnessValues(harness));
    const lines = writers.flatMap((w) => progressLines(w.progress).filter((l) => /^(ok|fail) /.test(l)));
    const reported = lines.filter((l) => l.startsWith('ok ')).map((l) => l.slice(3));
    assert.ok(reported.length > 0);
    for (const value of reported) assert.ok(kept.has(value), `${value} reported success but is missing`);
    for (const value of lines.filter((l) => l.startsWith('fail ')).map((l) => l.slice(5))) assert.ok(!kept.has(value), `${value} failed but is in the harness`);
  });

  test('5,000 stale entries are removed by the next quiet start within 30 seconds', () => {
    const c = setup({ 'home/.gitconfig': '[user]\n\tname = A\n' });
    const harness = harnessGitConfig(c.env);
    const base = worktree(c);
    fs.appendFileSync(harness, `[safe]\n${Array.from({ length: 5000 }, (_, i) => `\tdirectory = ${base}/gone-${i}\n`).join('')}`);
    makeQuiet(harness);
    const started = performance.now();
    const file = harnessGitConfig(c.env);
    const elapsed = performance.now() - started;
    assert.equal(file, harness);
    assert.ok(elapsed < 30000, `the cleanup took ${Math.round(elapsed)} ms`);
    assert.deepEqual(harnessValues(harness), []);
    assert.match(fs.readFileSync(harness, 'utf8'), /^\# dev-harness Archon Git config; sources: /);
  });

  test('a folder created after its entry was removed works with Git and no entry', (t) => {
    const c = setup({ 'home/.gitconfig': '[user]\n\tname = A\n' });
    const harness = harnessGitConfig(c.env);
    const env = { ...c.env, GIT_CONFIG_GLOBAL: harness };
    const folder = path.join(c.dir, 'workspaces', '_local', 'repo', 'worktrees', 'hb', 'later');
    addEntry(c.dir, env, harness, slash(folder));
    makeQuiet(harness);
    harnessGitConfig(c.env);
    assert.deepEqual(harnessValues(harness), []);
    fs.mkdirSync(folder, { recursive: true });
    git(folder, env, 'init', '-q');
    assert.equal(git(folder, env, 'status', '--porcelain'), '');
    t.diagnostic(git(c.dir, env, '--version'));
  });
});

describe('doctor', () => {
  test('prints one harness line with its path, entry count and stale count, and the report carries them', () => {
    const c = setup({ 'home/.gitconfig': '[user]\n\tname = A\n[safe]\n\tdirectory = ./gone\n' });
    const harness = harnessGitConfig(c.env);
    const live = path.join(c.dir, 'workspaces', '_local', 'repo', 'worktrees', 'hb', 'live');
    fs.mkdirSync(live, { recursive: true });
    for (const value of [worktree(c, 'gone-1'), slash(live), worktree(c, 'gone-2'), 'C:/only/in/harness', worktree(c, 'gone-3'), '*']) {
      addEntry(c.dir, c.env, harness, value);
    }
    const before = hash(harness);
    const report = doctorReport(c.dir, c.env);
    assert.deepEqual(report.harnessGitConfig, { file: harness, entries: 6, stale: 3 });
    const lines = captured(() => printDoctor(report));
    assert.ok(lines.includes(`harness git config ${harness} entries 6 stale 3`), lines.join('\n'));
    assert.equal(hash(harness), before);
  });

  test('reports zeros for a missing harness, the same counts when GIT_CONFIG_GLOBAL is the harness, and unavailable with a reason', () => {
    const c = setup({ 'home/.gitconfig': '[user]\n\tname = A\n' });
    const harness = harnessPath(personalSources(c.env), c.env);
    assert.equal(harness, slash(path.join(c.hb, '.hornbook', 'git', path.basename(harness))));
    const zero = doctorReport(c.dir, c.env);
    assert.equal(fs.existsSync(path.join(c.hb, '.dev-harness')), false);
    assert.deepEqual(zero.harnessGitConfig, { file: harness, entries: 0, stale: 0 });
    assert.deepEqual(JSON.parse(JSON.stringify(zero)).harnessGitConfig, { file: harness, entries: 0, stale: 0 });
    const zeroLines = captured(() => printDoctor(zero));
    assert.ok(zeroLines.includes(`harness git config ${harness} entries 0 stale 0`), zeroLines.join('\n'));
    harnessGitConfig(c.env);
    addEntry(c.dir, c.env, harness, worktree(c, 'gone'));
    const live = path.join(c.dir, 'workspaces', '_local', 'repo', 'worktrees', 'hb', 'live');
    fs.mkdirSync(live, { recursive: true });
    addEntry(c.dir, c.env, harness, slash(live));
    // Inside a run GIT_CONFIG_GLOBAL names the harness; the same file and counts are reported.
    assert.deepEqual(doctorReport(c.dir, { ...c.env, GIT_CONFIG_GLOBAL: harness }).harnessGitConfig, { file: harness, entries: 2, stale: 1 });
    // A harness that cannot be read is unavailable, with the reason.
    fs.rmSync(harness);
    fs.mkdirSync(harness);
    const broken = doctorReport(c.dir, c.env);
    assert.equal(typeof broken.harnessGitConfig.unavailable, 'string');
    assert.ok(broken.harnessGitConfig.unavailable.length > 0);
    const lines = captured(() => printDoctor(broken));
    assert.ok(lines.some((l) => l.startsWith('harness git config unavailable: ')), lines.join('\n'));
  });

  test('leaves the harness file byte-identical', () => {
    const c = setup({ 'home/.gitconfig': '[user]\n\tname = A\n' });
    const harness = harnessGitConfig(c.env);
    addEntry(c.dir, c.env, harness, worktree(c, 'gone'));
    const before = hash(harness);
    doctorReport(c.dir, c.env);
    assert.equal(hash(harness), before);
  });
});

describe('the docs say what changed', () => {
  test('the guide and README say what is removed and when, what is never touched, the doctor line and the limit', () => {
    const text = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
    const guide = guideText();
    assert.match(guide, /Archon worktree entries in your Git settings/);
    assert.match(guide, /has not been written for a minute/);
    assert.match(guide, /never edits your own Git files/);
    assert.match(guide, /60 seconds after its entry was written/);
    assert.match(guide, /how many of them are stale/);
    const readme = text('docs/readme-reference.md');
    assert.match(readme, /unwritten for a minute/);
    assert.match(readme, /entry count and stale count/);
    assert.match(readme, /never from your files/);
    assert.match(readme, /60 seconds after its entry was written/);
  });
});
