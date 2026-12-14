// DH-2167: when hb clean abandons a failed run that hb run --retire settled with Archon's status, and Archon answers
// that it cancelled the run, hb restates the retirement as cancelled with the status it came from, so the run-history
// review accepts the run. Any other last line, or a retirement whose status is not the failed one clean acts on, gets none.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { git, makeProject } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { cleanRemove } from '../src/clean.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const EXE = path.basename(process.execPath);
const HOME = path.join(TEST_TMP, 'home');
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const retirement = { retired: true, reason: 'November run, superseded', by: 'claude:coord', retiredAt: '2026-12-04T22:47:00Z' };

// The stand-in Archon, a link to node under tools/archon: `workflow runs` prints <CLEAN_FIXTURE>/runs.json, and
// `workflow abandon <id> --json` records its arguments and answers cancelled, releasing the run's worktree like Archon
// does, or without releasing anything when <CLEAN_FIXTURE>/abandon-retains exists.
fs.mkdirSync(path.join(HOME, '.dev-harness/tools/archon/test'), { recursive: true });
placeStandIn(path.join(HOME, '.dev-harness/tools/archon/test', EXE));
const SHIM = path.join(TEST_TMP, 'archon-shim.cjs');
fs.writeFileSync(SHIM, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
  const root = process.env.CLEAN_FIXTURE;
  const args = [path.basename(process.argv[1]), ...process.argv.slice(2)];
  const runs = JSON.parse(fs.readFileSync(path.join(root, 'runs.json'), 'utf8'));
  if (args[0] === 'workflow' && args[1] === 'runs') { process.stdout.write(JSON.stringify(runs)); process.exit(0); }
  if (args[0] !== 'workflow' || args[1] !== 'abandon' || args[3] !== '--json') process.exit(2);
  fs.appendFileSync(path.join(root, 'calls.jsonl'), JSON.stringify(args) + '\\n');
  const run = runs.runs.find((r) => r.id === args[2]);
  if (!run) { process.stderr.write('no such run\\n'); process.exit(1); }
  if (fs.existsSync(path.join(root, 'abandon-retains'))) {
    process.stdout.write(JSON.stringify({ ok: true, runId: args[2], action: 'abandon', status: 'cancelled', cleanupWarnings: ['the owner could not be proven'] }) + '\\n');
    process.exit(0);
  }
  execFileSync('git', ['worktree', 'remove', run.working_path], { windowsHide: true });
  process.stdout.write(JSON.stringify({ ok: true, runId: args[2], action: 'abandon', status: 'cancelled', releasedWorktrees: [{ path: run.working_path }] }) + '\\n');
  process.exit(0);
}\n`);
Object.assign(process.env, { HB_HOME: HOME, NODE_OPTIONS: `--require="${SHIM.replaceAll('\\', '/')}"` });
delete process.env.HB_READONLY;

// A project pinning the stand-in, with one failed run per entry, each in its own worktree, and each entry's journal
// lines in runs.jsonl. Returns the project, its journal and the worktree paths.
function fixture(lastLines) {
  const { root, project } = makeProject();
  process.env.CLEAN_FIXTURE = root;
  fs.mkdirSync(path.join(project, '.harness/releases/test'), { recursive: true });
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'test' }));
  fs.writeFileSync(path.join(project, '.harness/releases/test/release.json'), JSON.stringify({ id: 'test', tools: { archon: { version: 'test', bin: { [`${process.platform}-${process.arch}`]: EXE } } } }));
  const dirs = lastLines.map((_, n) => {
    git(project, 'worktree', 'add', '-q', '-b', `hb/hornbook-task-${n}`, path.join(root, `run-${n}`), 'main');
    return git(project, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).at(-1).slice(9);
  });
  fs.writeFileSync(path.join(root, 'runs.json'), JSON.stringify({ runs: dirs.map((dir, n) => ({ id: id(n), workflow_name: 'hornbook-task', status: 'failed', working_path: dir })), total: dirs.length, scopeFallback: false }));
  const journal = path.join(project, '.harness/runs.jsonl');
  fs.writeFileSync(journal, lastLines.map((line, n) => `${JSON.stringify({ run: id(n), workflow: 'hornbook-task', verdict: 'blocked', at: '2026-12-01T00:00:00Z' })}\n${JSON.stringify({ run: id(n), workflow: 'hornbook-task', ...line })}\n`).join(''));
  return { root, project, journal, dirs };
}
const lines = (file) => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const abandoned = (root) => fs.readFileSync(path.join(root, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)[2]);
const worktreeIn = (items, dir) => items.find((i) => i.kind === 'worktree' && path.resolve(i.path) === path.resolve(dir));
const moved = { run: id(0), workflow: 'hornbook-task', ...retirement, archonStatus: 'cancelled', archonStatusFrom: 'failed', abandonedBy: 'hb clean' };

test('AC1: abandoning a run retired as failed restates the retirement as cancelled, from failed', () => {
  const { root, project, journal, dirs } = fixture([{ ...retirement, archonStatus: 'failed' }]);
  const before = lines(journal);
  const r = cleanRemove(project);
  assert.deepEqual(r.failed, []);
  assert.ok(worktreeIn(r.removed, dirs[0]) && !fs.existsSync(dirs[0]));
  assert.deepEqual(abandoned(root), [id(0)]);
  const after = lines(journal);
  assert.deepEqual(after.slice(0, before.length), before);
  assert.equal(after.length, before.length + 1);
  const { abandonedAt, ...line } = after.at(-1);
  assert.deepEqual(line, moved);
  assert.ok(Number.isFinite(Date.parse(abandonedAt)), abandonedAt);
});

test('AC2: the move is recorded when Archon cancels the run without confirming its worktree was released', () => {
  const { root, project, journal, dirs } = fixture([{ ...retirement, archonStatus: 'failed' }]);
  fs.writeFileSync(path.join(root, 'abandon-retains'), '');
  const before = lines(journal).length;
  const r = cleanRemove(project);
  assert.equal(worktreeIn(r.failed, dirs[0])?.reason, `archon workflow abandon ${id(0)} did not confirm retiring the worktree`);
  assert.ok(fs.existsSync(dirs[0]));
  const after = lines(journal);
  assert.equal(after.length, before + 1);
  const { abandonedAt, ...line } = after.at(-1);
  assert.deepEqual(line, moved);
});

test('AC3: a blocked verdict, a retirement without a status, or one recorded completed gets no line', () => {
  const { root, project, journal, dirs } = fixture([
    { verdict: 'blocked', at: '2026-12-02T00:00:00Z' },
    retirement,
    // Archon lists the run failed while the retirement said completed: a change hb did not make, which the review keeps refusing.
    { ...retirement, archonStatus: 'completed' },
  ]);
  const before = fs.readFileSync(journal, 'utf8');
  const r = cleanRemove(project);
  assert.deepEqual(r.failed, []);
  for (const dir of dirs) assert.ok(worktreeIn(r.removed, dir) && !fs.existsSync(dir));
  assert.deepEqual(abandoned(root).sort(), [id(0), id(1), id(2)]);
  assert.equal(fs.readFileSync(journal, 'utf8'), before);
});

test('a journal that refuses the append reports the worktree failed, naming the run and the unrecorded move',
  { skip: process.platform === 'win32' || process.getuid?.() === 0 ? 'a read-only file does not refuse this user' : false }, () => {
    const { project, journal, dirs } = fixture([{ ...retirement, archonStatus: 'failed' }]);
    const before = fs.readFileSync(journal, 'utf8');
    fs.chmodSync(journal, 0o444);
    try {
      const r = cleanRemove(project);
      assert.match(worktreeIn(r.failed, dirs[0])?.reason ?? '', new RegExp(`^archon workflow abandon cancelled run ${id(0)}, but the move to cancelled was not recorded in the run journal: Cannot append`));
    } finally { fs.chmodSync(journal, 0o644); }
    assert.equal(fs.readFileSync(journal, 'utf8'), before);
  });
