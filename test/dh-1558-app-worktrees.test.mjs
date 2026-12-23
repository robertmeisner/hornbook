// DH-1558: hb brief and hb doctor name each linked app worktree behind the project's default branch, read only.
// One project is built per file: origin/main two commits ahead of the app worktrees, with hb's own checkouts beside them.
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { git, makeProject } from './backlog-helpers.mjs';
import { appWorktrees } from '../src/app-worktrees.mjs';
import { brief, briefText } from '../src/brief.mjs';
import { doctor } from '../src/doctor.mjs';

process.env.HB_FETCH_WINDOW = '0';
const archon = { runs: () => ({ runs: [] }), get: () => ({}) };
const TMP = path.join(TEST_TMP, 'injected-tmp');
fs.mkdirSync(TMP, { recursive: true });
// Time enough for a busy machine, where the limits are not the subject.
const PATIENT = { tmpdir: TMP, statusMs: 60000, statusTotalMs: 240000 };
const real = (p) => fs.realpathSync(p);
const byPath = (entries, dir) => entries.find((e) => real(e.path) === real(dir));

let p;
before(() => {
  const { root, project } = makeProject();
  const base = git(project, 'rev-parse', 'HEAD');
  const wt = {};
  const add = (name, ...args) => { wt[name] = path.join(root, name); git(project, 'worktree', 'add', '-q', ...args); return wt[name]; };
  const commit = (dir, file) => { fs.writeFileSync(path.join(dir, file), `${file}\n`); git(dir, 'add', file); git(dir, 'commit', '-qm', file); };
  for (const name of ['clean', 'dirty', 'split']) add(name, '-b', `app/${name}`, path.join(root, name), base);
  add('detached', '--detach', path.join(root, 'detached'), base);
  fs.writeFileSync(path.join(wt.dirty, 'app.txt'), 'changed\n');
  commit(wt.split, 'own.txt');
  // hb's own checkouts: a run branch, a folder in the Archon base and a detached hb-* folder under the temp folder.
  wt.run = path.join(root, 'run'); git(project, 'worktree', 'add', '-q', '-b', 'hb/task/DH-1', wt.run, base);
  wt.archon = path.join(process.env.ARCHON_HOME, 'workspaces', 'run'); git(project, 'worktree', 'add', '-q', '-b', 'app/run', wt.archon, base);
  wt.lane = path.join(TMP, 'hb-x'); git(project, 'worktree', 'add', '-q', '--detach', wt.lane, base);
  commit(project, 'one.txt');
  commit(project, 'two.txt');
  git(project, 'push', '-q', 'origin', 'main');
  add('ahead', '-b', 'app/ahead', path.join(root, 'ahead'), 'origin/main');
  commit(wt.ahead, 'mine.txt');
  add('same', '-b', 'app/same', path.join(root, 'same'), 'origin/main');
  p = { project, wt };
});

test('states', () => {
  const result = appWorktrees(p.project, PATIENT);
  assert.equal(result.ref, 'origin/main');
  const shape = result.entries.map((e) => [e.branch ?? 'detached', e.state, e.ahead, e.behind, e.dirty ?? null]).sort((a, b) => a[0].localeCompare(b[0]));
  assert.deepEqual(shape, [
    ['app/clean', 'behind', 0, 2, false],
    ['app/dirty', 'behind', 0, 2, true],
    ['app/split', 'divergent', 1, 2, null],
    ['detached', 'behind', 0, 2, false],
  ]);
  assert.equal(real(byPath(result.entries, p.wt.detached).path), real(p.wt.detached));
});

test('guidance', () => {
  const { entries } = appWorktrees(p.project, PATIENT);
  const [clean, dirty, split] = ['clean', 'dirty', 'split'].map((n) => byPath(entries, p.wt[n]));
  for (const e of [clean, dirty]) assert.ok(e.line.includes(`git -C "${e.path}" merge --ff-only origin/main`), e.line);
  assert.ok(dirty.line.endsWith(`main checkout at ${git(p.project, 'rev-parse', '--show-toplevel')}`), dirty.line);
  assert.ok(split.line.includes(`git -C "${split.path}" merge origin/main`), split.line);
  assert.doesNotMatch(split.line, /--ff-only/);
  for (const e of entries) assert.doesNotMatch(e.line, /reset|--force|stash drop|checkout --/);
});

test('run-owned', () => {
  const { entries } = appWorktrees(p.project, PATIENT);
  for (const dir of [p.wt.run, p.wt.archon, p.wt.lane, p.project]) assert.equal(byPath(entries, dir), undefined, dir);
  assert.ok(entries.every((e) => !e.branch?.startsWith('hb/') && e.branch !== 'app/run'));
});

test('read-only', () => {
  const linked = Object.values(p.wt);
  const snapshot = () => ({
    refs: git(p.project, 'for-each-ref'),
    worktrees: linked.map((dir) => ({
      head: git(dir, 'rev-parse', 'HEAD'),
      index: fs.readFileSync(path.resolve(dir, git(dir, 'rev-parse', '--git-path', 'index'))).toString('base64'),
      status: git(dir, '--no-optional-locks', 'status', '--porcelain'),
    })),
  });
  const before = snapshot();
  appWorktrees(p.project, PATIENT);
  brief(p.project, { fetch: false, archon });
  doctor(p.project);
  assert.deepEqual(snapshot(), before);
});

test('surfaces', () => {
  const result = brief(p.project, { fetch: false, archon });
  assert.ok(Array.isArray(result.appWorktrees.entries));
  const text = briefText(result);
  // Five entries here, so the section folds into one line (DH-1771); it still comes first.
  assert.match(text, /^app worktrees behind origin\/main: 5; /, text.slice(0, 200));
  const own = byPath(appWorktrees(p.wt.clean, PATIENT).entries, p.wt.clean);
  assert.ok(own.current);
  assert.match(own.line, /\(this checkout\)/);
  const clean = byPath(result.appWorktrees.entries, p.wt.clean);
  assert.doesNotMatch(clean.line, /\(this checkout\)/);
  const report = doctor(p.project);
  // Doctor's own entry: brief read the copy at another moment, and only one of the two may have been in time.
  const listed = byPath(report.appWorktrees.entries, p.wt.clean);
  assert.ok(listed);
  assert.ok(report.warnings.some((w) => w.includes(listed.line)), report.warnings.join('\n'));

  // No linked worktree and a detached main worktree: no default can be read, and none is needed.
  const { project: bare } = makeProject();
  git(bare, 'checkout', '-q', '--detach');
  const quiet = brief(bare, { fetch: false, archon });
  assert.deepEqual(quiet.appWorktrees, { ref: null, entries: [] });
  assert.doesNotMatch(briefText(quiet), /app worktrees behind/);
  assert.ok(!doctor(bare).warnings.some((w) => /app worktree/.test(w)));
});

test('used-up shared time leaves the changes unknown', () => {
  const { entries } = appWorktrees(p.project, { tmpdir: TMP, statusTotalMs: 0 });
  const behind = entries.filter((e) => e.state === 'behind');
  assert.equal(behind.length, 3);
  for (const e of behind) {
    assert.equal(e.dirty, null, e.line);
    assert.match(e.line, /changes unknown \(status time limit reached\)$/);
    assert.doesNotMatch(e.line, /merge/);
  }
});

test('slow linked status stops with its helper and never gets merge advice', { skip: process.platform !== 'linux' }, (t) => {
  const bin = fs.mkdtempSync(path.join(TEST_TMP, 'slow-'));
  const original = process.env.PATH;
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh
if [ "$PWD" = "$SLOW_DIR" ] && [ "$*" = "--no-optional-locks status --porcelain" ]; then
  if [ -f /proc/$$/fd/1 ] || [ -f /proc/$$/fd/2 ]; then touch "$SLOW_PIDS.file"; fi
  sleep 12 &
  echo "$$ $!" > "$SLOW_PIDS"
  wait
  exit 0
fi
PATH=\${PATH#*:} exec git "$@"
`, { mode: 0o755 });
  const pids = path.join(bin, 'pids');
  const start = performance.now();
  let apps;
  try {
    Object.assign(process.env, { PATH: bin + ':' + original, SLOW_DIR: real(p.wt.clean), SLOW_PIDS: pids });
    // Time for the helper to start and for the other copies, well below the 12 seconds the helper sleeps.
    apps = appWorktrees(p.project, { ...PATIENT, statusMs: 5000 });
  } finally {
    process.env.PATH = original;
    delete process.env.SLOW_DIR;
    delete process.env.SLOW_PIDS;
  }
  t.diagnostic(`linked scan took ${Math.round(performance.now() - start)} ms`);
  const slow = byPath(apps.entries, p.wt.clean);
  const ids = fs.readFileSync(pids, 'utf8').trim().split(' ');
  assert.equal(ids.length, 2);
  assert.ok(!fs.existsSync(pids + '.file'), 'status output stays off disk');
  assert.equal(slow.dirty, null);
  assert.equal(byPath(apps.entries, p.wt.dirty).dirty, true);
  for (const pid of ids) {
    try { assert.match(fs.readFileSync(`/proc/${pid}/status`, 'utf8'), /^State:\s+Z/m); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  const result = brief(p.project, { fetch: false, archon });
  const rest = apps.entries.filter((e) => e !== slow);
  for (const entries of [[slow], [slow, ...rest], [...rest, slow]]) {
    const text = briefText({ ...result, appWorktrees: { ...apps, entries } });
    assert.match(text, /changes unknown/);
    assert.ok(!text.includes(`git -C "${slow.path}" merge`));
  }
  assert.match(slow.line, /changes unknown/);
  assert.doesNotMatch(slow.line, /merge|, clean/);
});
