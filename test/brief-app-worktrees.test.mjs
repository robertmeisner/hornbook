// DH-1771: hb brief folds more than three app worktrees behind the default into one line; one or a few keep their rows.
// One project per file: one app worktree behind origin/main first, then four more beside it.
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { git, makeProject } from './backlog-helpers.mjs';
import { brief, briefText } from '../src/brief.mjs';

process.env.HB_FETCH_WINDOW = '0';
const archon = { runs: () => ({ runs: [] }), get: () => ({}) };
const merge = (dir) => `git -C "${dir}" merge --ff-only origin/main`;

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
  const result = brief(p.project, { fetch: false, archon });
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
  const result = brief(p.project, { fetch: false, archon });
  assert.equal(result.appWorktrees.entries.length, 5);
  const [first, second] = briefText(result).split('\n');
  assert.match(first, /^app worktrees behind origin\/main: 5;/);
  assert.match(first, /hb doctor/);
  const named = result.appWorktrees.entries.filter((e) => first.includes(`${e.path} `)).map((e) => path.basename(e.path));
  assert.deepEqual(named.sort(), ['w1', 'w3', 'w5']);
  const at = (name) => first.indexOf(`${path.join(path.dirname(p.w1), name)} `);
  assert.ok(at('w3') < at('w1') && at('w1') < at('w5'), first);
  for (const e of result.appWorktrees.entries.filter((x) => named.includes(path.basename(x.path)))) assert.ok(first.includes(merge(e.path)), first);
  assert.doesNotMatch(second, /^ {2}\S/, 'no worktree row follows the folded line');
});
