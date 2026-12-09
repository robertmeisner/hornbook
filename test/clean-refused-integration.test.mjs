// DH-1575: hb clean retires the clean worktree of an integration run that was refused for good before it chose a
// candidate, and keeps its run branch and journal as records; any other refused journal, a shared, dirty or held
// worktree, and evidence that moved before the removal keep the worktree with a reason.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { git, makeProject } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { cleanPlan, cleanRemove } from '../src/clean.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const EXE = path.basename(process.execPath);
const HOME = path.join(TEST_TMP, 'home');
const RUNS = path.join(TEST_TMP, 'runs.json');
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// The fake Archon: a link to node under tools/archon that prints this test's run list. Nothing here retires through
// Archon, so any other command fails.
fs.mkdirSync(path.join(HOME, '.dev-harness/tools/archon/test'), { recursive: true });
placeStandIn(path.join(HOME, '.dev-harness/tools/archon/test', EXE));
const SHIM = path.join(TEST_TMP, 'archon-shim.cjs');
fs.writeFileSync(SHIM, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  if (require('path').basename(process.argv[1] ?? '') !== 'workflow') process.exit(2);
  process.stdout.write(require('fs').readFileSync(${JSON.stringify(RUNS)}, 'utf8'));
  process.exit(0);
}\n`);
Object.assign(process.env, { HB_HOME: HOME, NODE_OPTIONS: `--require="${SHIM.replaceAll('\\', '/')}"` });
delete process.env.HB_READONLY;

// A project with an active release pinning the fake Archon and no fetched backlog.
function setup() {
  const { project } = makeProject();
  fs.mkdirSync(path.join(project, '.harness/releases/test'), { recursive: true });
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'test' }));
  fs.writeFileSync(path.join(project, '.harness/releases/test/release.json'), JSON.stringify({ id: 'test', tools: { archon: { version: 'test', bin: { [`${process.platform}-${process.arch}`]: EXE } } } }));
  fs.mkdirSync(path.join(project, '.harness/integration'), { recursive: true });
  return { project, runs: [], lines: [] };
}

// An integrate run n: a clean worktree on hb/hornbook-integrate-<launch> at main, Archon reporting it `status`, a
// blocked verdict as hb run --check records it, and its journal refused for good with run-failed and no candidate;
// `journal` overrides journal fields.
let count = 0;
function integration(f, { status = 'failed', journal = {} } = {}) {
  const n = ++count;
  const launch = `l${n}-abcdef0${n}`;
  const branch = `hb/hornbook-integrate-${launch}`;
  git(f.project, 'worktree', 'add', '-q', '-b', branch, path.join(TEST_TMP, `integrate-${n}`), 'main');
  const wt = git(f.project, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9)).find((w) => path.basename(w) === `integrate-${n}`);
  const run = id(n);
  const target = git(f.project, 'rev-parse', 'main');
  const j = { v: 1, workflow: 'hornbook-integrate', launch, run, task: 'DH-2', integration: 'main', target, candidate: null, phase: 'refused',
    refusal: { code: 'run-failed', message: `run ${run} failed`, kind: 'final', from: 'running', at: '2026-12-01T10:00:00.000Z' }, ...journal };
  const file = path.join(f.project, '.harness/integration', `${run}.json`);
  fs.writeFileSync(file, JSON.stringify(j));
  f.runs.push({ id: run, workflow_name: 'hornbook-integrate', status, working_path: wt });
  f.lines.push({ run, verdict: 'blocked', at: '2026-12-01T10:00:00Z' });
  return { n, launch, branch, run, wt, file, j };
}
function write(f) {
  fs.writeFileSync(RUNS, JSON.stringify({ runs: f.runs, total: f.runs.length, scopeFallback: false }));
  fs.writeFileSync(path.join(f.project, '.harness/runs.jsonl'), f.lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
}
const worktreeIn = (items, wt) => items.find((i) => i.kind === 'worktree' && path.resolve(i.path) === path.resolve(wt));
const hasBranch = (f, name) => git(f.project, 'branch', '--list', name) !== '';

test('retire: a finally refused, candidate-less integration run gives back its clean worktree', () => {
  const f = setup();
  const i = integration(f);
  write(f);
  const listed = cleanPlan(f.project);
  assert.equal(worktreeIn(listed.keep, i.wt), undefined, worktreeIn(listed.keep, i.wt)?.reason);
  assert.equal(worktreeIn(listed.remove, i.wt)?.branch, i.branch);
  const r = cleanRemove(f.project);
  assert.deepEqual(r.failed, []);
  assert.deepEqual(r.removed.map((x) => `${x.kind} ${path.resolve(x.name)}`), [`worktree ${path.resolve(i.wt)}`]);
  assert.ok(!fs.existsSync(i.wt));
});

test('records stay: the run branch is listed as kept naming the refused run, and it and the journal outlive the removal', () => {
  const f = setup();
  const i = integration(f);
  write(f);
  const listed = cleanPlan(f.project);
  const branch = listed.keep.find((x) => x.kind === 'branch' && x.name === i.branch);
  assert.ok(branch, 'the run branch is listed as kept');
  assert.match(branch.reason, new RegExp(`refused integration run ${i.run}`));
  assert.ok(!listed.remove.some((x) => x.name === i.branch));
  const r = cleanRemove(f.project);
  assert.ok(worktreeIn(r.removed, i.wt), 'the worktree went');
  assert.ok(hasBranch(f, i.branch), 'the run branch stays');
  assert.ok(fs.existsSync(i.file), 'the journal stays');
});

test('evidence refusals: a refused journal that is not final, disagrees, holds a candidate or names another launch keeps the worktree', () => {
  const f = setup();
  const main = git(f.project, 'rev-parse', 'main');
  const cases = {
    retry: integration(f, { journal: { refusal: { code: 'check-failed', message: 'a check failed', kind: 'retry', from: 'checked', at: '2026-12-01T10:00:00.000Z' } } }),
    hold: integration(f, { journal: { refusal: { code: 'ambiguous-update', message: 'ambiguous', kind: 'hold', from: 'pushed', at: '2026-12-01T10:00:00.000Z' } } }),
    disagreeing: integration(f, { journal: { refusal: { code: 'check-failed', message: 'a check failed', kind: 'final', from: 'checked', at: '2026-12-01T10:00:00.000Z' } } }),
    candidate: integration(f, { journal: { candidate: main } }),
    otherLaunch: integration(f, { journal: { launch: 'other-launch' } }),
  };
  write(f);
  const listed = cleanPlan(f.project);
  for (const [name, i] of Object.entries(cases)) {
    assert.equal(worktreeIn(listed.remove, i.wt), undefined, name);
    assert.ok(worktreeIn(listed.keep, i.wt)?.reason, name);
  }
  assert.match(worktreeIn(listed.keep, cases.candidate.wt).reason, /is not done \(phase refused\)$/);
  const r = cleanRemove(f.project);
  assert.deepEqual(r.removed.filter((x) => x.kind === 'worktree'), []);
  for (const [name, i] of Object.entries(cases)) assert.ok(fs.existsSync(i.wt) && hasBranch(f, i.branch), name);
});

test('state refusals: a shared, dirty or held worktree stays, and a journal that moved before the removal fails it', () => {
  const f = setup();
  const shared = integration(f);
  f.runs.push({ id: id(900), workflow_name: 'hornbook-task', status: 'completed', working_path: shared.wt });
  f.lines.push({ run: id(900), verdict: 'passed', at: '2026-12-01T11:00:00Z' });
  const untracked = integration(f);
  fs.writeFileSync(path.join(untracked.wt, 'left.txt'), 'untracked\n');
  const held = integration(f);
  f.lines.push({ run: held.run, workflow: 'hornbook-integrate', workingPath: held.wt, branch: held.branch, occurrence: 1,
    operatorStop: { reason: 'outcome_unknown', occurrence: 1, cause: 'operator', steps: [] } });
  write(f);
  const listed = cleanPlan(f.project);
  for (const i of [shared, untracked, held]) assert.equal(worktreeIn(listed.remove, i.wt), undefined, i.wt);
  assert.match(worktreeIn(listed.keep, shared.wt)?.reason ?? '', new RegExp(`share the worktree of refused integration run ${shared.run}`));
  assert.equal(worktreeIn(listed.keep, untracked.wt)?.reason, 'has uncommitted changes');
  assert.equal(worktreeIn(listed.keep, held.wt)?.reason, `run ${held.run} has an unresolved operator stop; inspect it with hb run --check ${held.run}`);

  // The journal turns into a retry refusal between the listing and the removal.
  const g = setup();
  const moved = integration(g);
  write(g);
  let planned = null;
  const r = cleanRemove(g.project, {
    beforeRemove: ({ remove }) => {
      planned = worktreeIn(remove, moved.wt);
      fs.writeFileSync(moved.file, JSON.stringify({ ...moved.j, refusal: { ...moved.j.refusal, code: 'check-failed', kind: 'retry' } }));
    },
  });
  assert.ok(planned, 'the worktree was planned for removal');
  assert.ok(worktreeIn(r.failed, moved.wt)?.reason, 'the removal is reported failed with a reason');
  assert.equal(worktreeIn(r.removed, moved.wt), undefined);
  assert.ok(fs.existsSync(moved.wt) && hasBranch(g, moved.branch));
});
