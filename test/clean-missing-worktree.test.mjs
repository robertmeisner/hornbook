// DH-2404: a run's worktree whose folder is already gone is reported as gone, not kept with the empty reason
// 'git status failed:'; a git status that fails with no output still names its exit code or error.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { git, makeProject } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { cleanPlan, dirty, retireRun } from '../src/clean.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const EXE = path.basename(process.execPath);
const HOME = path.join(TEST_TMP, 'home');
const RUNS = path.join(TEST_TMP, 'runs.json');
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// The fake Archon: a link to node under tools/archon that prints this test's run list.
fs.mkdirSync(path.join(HOME, '.dev-harness/tools/archon/test'), { recursive: true });
placeStandIn(path.join(HOME, '.dev-harness/tools/archon/test', EXE));
const SHIM = path.join(TEST_TMP, 'archon-shim.cjs');
fs.writeFileSync(SHIM, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  process.stdout.write(require('fs').readFileSync(${JSON.stringify(RUNS)}, 'utf8'));
  process.exit(0);
}\n`);
Object.assign(process.env, { HB_HOME: HOME, NODE_OPTIONS: `--require="${SHIM.replaceAll('\\', '/')}"` });
delete process.env.HB_READONLY;

test('gone: a passed run whose worktree folder was deleted is reported as gone and is not in the kept list', () => {
  const { project } = makeProject();
  fs.mkdirSync(path.join(project, '.harness/releases/test'), { recursive: true });
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'test' }));
  fs.writeFileSync(path.join(project, '.harness/releases/test/release.json'), JSON.stringify({ id: 'test', tools: { archon: { version: 'test', bin: { [`${process.platform}-${process.arch}`]: EXE } } } }));
  git(project, 'worktree', 'add', '-q', '-b', 'hb/hornbook-task-1', path.join(TEST_TMP, 'run-1'), 'main');
  const wt = git(project, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).at(-1).slice(9);
  fs.writeFileSync(RUNS, JSON.stringify({ runs: [{ id: id(1), workflow_name: 'hornbook-task', status: 'completed', working_path: wt }], total: 1, scopeFallback: false }));
  fs.writeFileSync(path.join(project, '.harness/runs.jsonl'), `${JSON.stringify({ run: id(1), verdict: 'passed', at: '2026-12-19T10:00:00Z' })}\n`);
  fs.rmSync(wt, { recursive: true, force: true });
  const worktreeIn = (items = []) => items.find((i) => i.kind === 'worktree' && path.resolve(i.path) === path.resolve(wt));

  const plan = cleanPlan(project);
  assert.equal(worktreeIn(plan.keep), undefined, 'a gone worktree is not kept');
  assert.equal(worktreeIn(plan.remove), undefined, 'hb removes nothing for it');
  assert.match(worktreeIn(plan.gone)?.reason ?? '', /folder is gone/);
  const lines = retireRun(project, id(1), wt);
  assert.ok(lines.includes(`gone worktree ${wt}: ${worktreeIn(plan.gone).reason}`), lines.join('\n'));
  assert.ok(!lines.some((l) => l.startsWith('kept worktree') || /git status failed/.test(l)), lines.join('\n'));
  assert.ok(lines.includes(`kept branch hb/hornbook-task-1: checked out by worktree ${wt}, whose folder is gone`), lines.join('\n'));
  // The registration stays: pruning it is not hb clean's job here.
  assert.match(git(project, 'worktree', 'list', '--porcelain'), /hb\/hornbook-task-1/);
});

test('empty tail: a git status that fails with no output names its error', () => {
  // A path that exists but is no folder: git cannot start there and prints nothing.
  const file = path.join(TEST_TMP, 'not-a-folder');
  fs.writeFileSync(file, '');
  const reason = dirty(file);
  assert.match(reason, /^git status failed: \S/);
  assert.match(reason, /ENOTDIR|exit code|ENOENT/);
});
