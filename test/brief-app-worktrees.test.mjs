// DH-1771: hb brief folds more than three app worktrees behind the default into one line; one or a few keep their rows.
// One project per file: one app worktree behind origin/main first, then four more beside it.
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { git, makeProject } from './backlog-helpers.mjs';
import { appWorktrees, recentFirst } from '../src/app-worktrees.mjs';
import { brief, briefText } from '../src/brief.mjs';

process.env.HB_FETCH_WINDOW = '0';
const archon = { runs: () => ({ runs: [] }), get: () => ({}) };
const merge = (dir) => `git -C "${dir}" merge --ff-only origin/main`;

// The brief with its worktrees read again without a tight time limit, so a busy machine still learns their changes.
function patientBrief() {
  const result = brief(p.project, { fetch: false, archon });
  const apps = recentFirst(appWorktrees(p.project, { statusMs: 60000, statusTotalMs: 240000 }));
  assert.deepEqual(result.appWorktrees.entries.map((e) => e.path), apps.entries.map((e) => e.path), 'brief lists the same copies in the same order');
  return { ...result, appWorktrees: apps };
}

let p;
before(() => {
  const { root, project } = makeProject();
  const base = git(project, 'rev-parse', 'HEAD');
  const add = (name) => { const dir = path.join(root, name); git(project, 'worktree', 'add', '-q', '-b', `app/${name}`, dir, base); return dir; };
  const w1 = add('w1');
  fs.writeFileSync(path.join(project, 'one.txt'), 'one\n');
  git(project, 'add', 'one.txt');
  git(project, 'commit', '-qm', 'one');
  git(project, 'push', '-q', 'origin', 'main');
  p = { project, add, w1 };
});

test('one worktree behind keeps its row', () => {
  const result = patientBrief();
  const [entry] = result.appWorktrees.entries;
  assert.equal(result.appWorktrees.entries.length, 1);
  assert.ok(entry.line.includes(merge(entry.path)), entry.line);
  assert.ok(briefText(result).startsWith(`app worktrees behind origin/main\n  ${entry.line}\n`), briefText(result).slice(0, 400));
});

test('five worktrees behind fold into one line, the most recently changed first', () => {
  const dirs = [p.w1, ...['w2', 'w3', 'w4', 'w5'].map(p.add)];
  // Index change times, in seconds: w3 newest, then w1, then w5; w2 and w4 older.
  const times = { w1: 4000, w2: 1000, w3: 5000, w4: 2000, w5: 3000 };
  for (const dir of dirs) {
    const index = path.resolve(dir, git(dir, 'rev-parse', '--git-path', 'index'));
    fs.utimesSync(index, times[path.basename(dir)], times[path.basename(dir)]);
  }
  const result = patientBrief();
  assert.equal(result.appWorktrees.entries.length, 5);
  const [first, second] = briefText(result).split('\n');
  const recent = ['w3', 'w1', 'w5'].map((name) => {
    const dir = git(path.join(path.dirname(p.w1), name), 'rev-parse', '--show-toplevel');
    return `${dir} (app/${name}): ${merge(dir)}`;
  });
  assert.equal(first, `app worktrees behind origin/main: 5; the most recently changed: ${recent.join('; ')}; all 5 with their state: hb doctor`);
  assert.doesNotMatch(second, /^ {2}\S/, 'no worktree row follows the folded line');
});
