// DH-815: hb run prints the shipped estimate by itself, on stderr before Archon starts, for a project's first run and for a
// run whose estimated cost reaches half of limits.runUsd. It never refuses a run.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { launchEstimateLines, prepareRun } from '../src/archon.mjs';
import { builderIdentity } from '../src/build.mjs';
import { importHost } from '../src/host.mjs';
import { releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { standInSource } from './archon-stand-in.mjs';
import { makeReady, setup, task } from './backlog-helpers.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const root = fs.mkdtempSync(path.join(TEST_TMP, 'run-estimate-'));
after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 10 }));
const home = path.join(root, 'home');
const STATE = path.join(root, 'state');
const bin = path.join(home, '.dev-harness/tools/archon/test', path.basename(process.execPath));
const plat = `${process.platform}-${process.arch}`;
const WORKFLOW = 'hornbook-selftest';

const { project: p } = setup(1);
makeReady(p, 'DH-1');
fs.mkdirSync(path.dirname(bin), { recursive: true });
placeStandIn(bin);
const relDir = path.join(p, '.harness/releases/test');
fs.mkdirSync(relDir, { recursive: true });
const facts = writeWorkflows(relDir, { [WORKFLOW]: ['x'] });
const tools = { archon: { version: 'test', bin: { [plat]: path.basename(process.execPath) } } };
const lockFingerprint = writeLock(relDir, tools);
const content = releaseContent(relDir);
const builder = builderIdentity();
const writeRelease = (estimate) => fs.writeFileSync(path.join(relDir, 'release.json'), JSON.stringify({ id: 'test', skills: {}, content, lockFingerprint, gates: facts.gates, sessions: facts.sessions, tools, archon: { provider: 'claude' }, ...(estimate && { estimate }) }));
fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify({ release: 'test', content, lockFingerprint, builder }));
fs.writeFileSync(path.join(p, '.harness/ledger.json'), JSON.stringify({ release: 'test', files: {}, preexisting: {}, reused: {} }));
importHost(ROOT, builder, { HB_HOME: home });
fs.mkdirSync(STATE);
const shim = path.join(root, 'shim.cjs');
fs.writeFileSync(shim, standInSource({ STATE, PIPE: path.join(root, 'ipc'), UUID: 'abcdef01-2345-4789-abcd-ef0123456789', HELLO_GRANDCHILD: '' }));
fs.writeFileSync(path.join(STATE, 'state.json'), JSON.stringify({ runs: [] }));

const journal = path.join(p, '.harness/runs.jsonl');
const estimate = (usd, classes = {}) => ({ label: 'estimate', source: 'docs/costs.md', workflows: { [WORKFLOW]: { runs: 3, seconds: 600, usd } }, classes });

// Launches with the stand-in Archon in place, as the CLI does, and returns the stderr lines and the preparation.
function launch(lines = [], est = estimate(1)) {
  writeRelease(est);
  fs.rmSync(journal, { force: true });
  if (lines.length) fs.writeFileSync(journal, lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
  const saved = { HB_HOME: process.env.HB_HOME, NODE_OPTIONS: process.env.NODE_OPTIONS, error: console.error };
  const errs = [];
  Object.assign(process.env, { HB_HOME: home, NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` });
  console.error = (...a) => errs.push(a.join(' '));
  try {
    const prep = prepareRun(p, WORKFLOW, 'x', { noWorktree: true });
    return { errs, prep };
  } finally {
    console.error = saved.error;
    for (const k of ['HB_HOME', 'NODE_OPTIONS']) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  }
}
const estimates = (errs) => errs.filter((l) => l.startsWith('estimate:'));
const EARLIER = { run: 'r1', workflow: WORKFLOW };

test('the first launch of a project prints the estimate lines and still starts', () => {
  const { errs, prep } = launch();
  assert.deepEqual(estimates(errs), [`estimate: ${WORKFLOW} about 10m per run, about $1.00 per run (sample: 3 completed runs; source: docs/costs.md)`]);
  assert.equal(prep.where[0], '--no-worktree');
});

test('a launch after an earlier run, below half of the run limit, prints no estimate line', () => {
  const { errs, prep } = launch([EARLIER], estimate(14.99));
  assert.deepEqual(estimates(errs), []);
  assert.ok(prep.where);
});

test('a launch-only journal line is not an earlier run', () => {
  const { errs } = launch([{ workflow: WORKFLOW, deliveryLaunch: { branch: 'hb/x' } }]);
  assert.equal(estimates(errs).length, 1);
});

test('a launch that reaches half of limits.runUsd prints the estimate lines and one line naming estimate, share and limit', () => {
  const { errs, prep } = launch([EARLIER], estimate(15));
  const lines = estimates(errs);
  assert.equal(lines.length, 2, errs.join('\n'));
  assert.match(lines[0], /about \$15\.00 per run/);
  assert.match(lines[1], /estimated at about \$15\.00, 50% of the \$30 run limit \(limits\.runUsd\)/);
  assert.ok(prep.where);
});

test('the first launch of a project that is also heavy prints the estimate once and the share line once', () => {
  assert.equal(estimates(launch([], estimate(20)).errs).length, 2);
});

test('a release with no estimate says so only for the first launch, and the run starts either way', () => {
  const first = launch([], null);
  assert.deepEqual(estimates(first.errs), ['estimate: no estimate is available for this release; original evidence is unavailable']);
  const later = launch([EARLIER], null);
  assert.deepEqual(estimates(later.errs), []);
  assert.ok(first.prep.where && later.prep.where);
});

test('the larger of the workflow and task class mean decides, and a DeepSeek release never reaches the share', () => {
  const est = estimate(1, Object.fromEntries(['XS', 'S', 'M', 'L', 'XL'].map((c) => [c, { tasks: 2, seconds: 60, usd: 20 }])));
  fs.writeFileSync(journal, `${JSON.stringify(EARLIER)}\n`);
  const limits = { runUsd: 30 };
  assert.equal(task(p, ['show', 'DH-1', '--json']).size.class.length > 0, true);
  const withTask = launchEstimateLines(p, { estimate: est }, WORKFLOW, { task: 'DH-1', deepseek: false, limits });
  assert.equal(withTask.length, 3, withTask.join('\n'));
  assert.match(withTask[2], /about \$20\.00, 67% of the \$30 run limit/);
  assert.deepEqual(launchEstimateLines(p, { estimate: est }, WORKFLOW, { deepseek: false, limits }), []);
  assert.deepEqual(launchEstimateLines(p, { estimate: est }, WORKFLOW, { task: 'DH-1', deepseek: true, limits }), []);
});
