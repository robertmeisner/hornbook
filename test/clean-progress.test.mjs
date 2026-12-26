// hb clean decides reachability in a number of git processes that does not grow with the kept branches, and reports
// each phase and its time on stderr while stdout stays as it was (DH-1612, issue #129).
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { git, makeProject, setup } from './backlog-helpers.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { cleanPlan } from '../src/clean.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const EXE = path.basename(process.execPath);
const HOME = path.join(TEST_TMP, 'home');
const RUNS = path.join(TEST_TMP, 'runs.json');
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
// Baseline checkouts count only under the system temporary folder.
const TEMP = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-clean-progress-test-'));
after(() => removeFolder(TEMP));

// The fake Archon: a link to node under tools/archon that prints the run list of this test.
placeStandIn(path.join(HOME, '.dev-harness/tools/archon/test', EXE));
const SHIM = path.join(TEST_TMP, 'archon-shim.cjs');
fs.writeFileSync(SHIM, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) { process.stdout.write(require('fs').readFileSync(${JSON.stringify(RUNS)}, 'utf8')); process.exit(0); }\n`);
Object.assign(process.env, { HB_HOME: HOME, NODE_OPTIONS: `--require="${SHIM.replaceAll('\\', '/')}"` });
delete process.env.HB_READONLY;
delete process.env.HB_INTEGRATION_BRANCH;
fs.writeFileSync(RUNS, JSON.stringify({ runs: [1, 2, 3].map((n) => ({ id: id(n), workflow_name: 'hornbook-groom', status: 'completed' })), total: 3, scopeFallback: false }));

// main is A-B-C; `kept` hb/task/* branches on origin hold a side commit on A, so none contains B or C; two local run
// branches sit at C; a detached baseline checkout of completed run `run` sits at B, which no hb ref tip points at.
let made = 0;
function fixture(kept, run, { project } = makeProject()) {
  fs.mkdirSync(path.join(project, '.harness/releases/test'), { recursive: true });
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'test' }));
  fs.writeFileSync(path.join(project, '.harness/releases/test/release.json'), JSON.stringify({ id: 'test', tools: { archon: { version: 'test', bin: { [`${process.platform}-${process.arch}`]: EXE } } } }));
  const side = git(project, 'commit-tree', '-p', 'main', '-m', 'side', 'main^{tree}');
  git(project, 'commit', '-q', '--allow-empty', '-m', 'B');
  const b = git(project, 'rev-parse', 'HEAD');
  git(project, 'commit', '-q', '--allow-empty', '-m', 'C');
  const tasks = Array.from({ length: kept }, (_, i) => `${side}:refs/heads/hb/task/T-${String(i + 1).padStart(2, '0')}`);
  git(project, 'push', '-q', 'origin', 'main', ...tasks);
  for (const name of ['hb/hornbook-task-1001', 'hb/hornbook-task-1002']) git(project, 'branch', name, 'main');
  const checkout = path.join(TEMP, `hb-groom-baseline-${id(run)}-abc${String(++made).padStart(3, '0')}`, 'checkout');
  git(project, 'worktree', 'add', '-q', '--detach', checkout, b);
  return project;
}

// Every git process started while fn runs.
function gitCalls(fn) {
  const calls = [];
  const original = cp.spawnSync;
  cp.spawnSync = function spawnSync(command, args, options) {
    if (command === 'git') calls.push({ args, input: options.input });
    return original.call(this, command, args, options);
  };
  syncBuiltinESMExports();
  try { return { result: fn(), calls }; } finally { cp.spawnSync = original; syncBuiltinESMExports(); }
}

const hb = (project, ...args) => cp.spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'clean', ...args, '--project', project], { encoding: 'utf8', windowsHide: true });
const json = (r) => { try { return JSON.parse(r.stdout); } catch { assert.fail(`stdout is not JSON (status ${r.status}):\n${r.stdout}\n${r.stderr}`); } };
const KEYS = ['engines', 'estimates', 'failed', 'keep', 'remove', 'removed'];
const summary = (items) => items.map((i) => `${i.kind} ${path.basename(i.name)}: ${i.reason.replace(/[\d.]+ MB$/, 'n MB')}`);

test('the git processes a plan starts do not grow with the kept branches, and the plan stays the same', () => {
  const few = gitCalls(() => cleanPlan(fixture(3, 1)));
  const many = gitCalls(() => cleanPlan(fixture(30, 2)));
  assert.deepEqual(summary(few.result.remove), summary(many.result.remove));
  assert.deepEqual(summary(few.result.remove), [
    'baseline-checkout checkout: baseline checkout of a run that ended; n MB',
    'branch hornbook-task-1001: merged into main',
    'branch hornbook-task-1002: merged into main',
  ]);
  assert.equal(many.result.keep.filter((i) => i.kind === 'origin-branch' && i.reason === 'no backlog').length, 30);
  assert.equal(many.calls.length, few.calls.length, `3 kept branches: ${few.calls.length} git processes, 30: ${many.calls.length}`);
});

test('a plan requests receipt blobs by object id in one batch', () => {
  const project = fixture(3, 1, setup(2));
  const ids = git(project, 'ls-tree', '-r', '--format=%(objectname)', 'hb/backlog', '--', 'receipts/').split('\n');
  assert.ok(ids.length >= 2);
  const { calls } = gitCalls(() => cleanPlan(project));
  const batches = calls.filter(({ args }) => args.includes('cat-file') && args.includes('--batch'));
  assert.deepEqual(batches.map(({ input }) => input), [ids.join('\n') + '\n']);
});

test('hb clean --json writes one timed line per phase to stderr, and cleanPlan alone writes none', () => {
  const project = fixture(3, 1);
  const r = hb(project, '--json');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(Object.keys(json(r)).sort(), KEYS);
  for (const phase of ['fetch', 'runs', 'backlog', 'reachability', 'worktrees', 'branches']) {
    assert.match(r.stderr, new RegExp(`^clean: ${phase} \\d+\\.\\d+s`, 'm'), `phase ${phase}:\n${r.stderr}`);
  }
  const written = [];
  const write = process.stderr.write;
  process.stderr.write = (chunk) => { written.push(String(chunk)); return true; };
  try { cleanPlan(project); } finally { process.stderr.write = write; }
  assert.deepEqual(written, []);
});

test('hb clean --yes --json reports each removal and the remove phase on stderr', () => {
  const project = fixture(3, 3);
  const r = hb(project, '--yes', '--json');
  assert.equal(r.status, 0, r.stderr);
  const out = json(r);
  assert.deepEqual(Object.keys(out).sort(), KEYS);
  assert.equal(out.removed.length, 3, r.stdout);
  assert.match(r.stderr, /^clean: remove 3\/3 branch hb\/hornbook-task-1002$/m, r.stderr);
  assert.match(r.stderr, /^clean: remove \d+\.\d+s/m, r.stderr);
});
