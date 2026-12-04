// DH-1420 (GitHub issue 115): when a failed host check's file also fails alone on the candidate, integrate runs it once
// alone at the pinned target and names it as a failure the target already has; the verdict stays check-failed. Fixture
// evidence only: the release check is a fake suite that reports the file failed, and the file, committed to main where a
// case needs it, writes its own results entry when singleTest runs it alone.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fixedFile, git } from './backlog-helpers.mjs';
import { fixture, integrate, journal, journalFiles, originMain, refusal, useArchon, verifies } from './integrate-helpers.mjs';

const FLAKY = 'test/flaky.test.mjs';
const OWN = 'src/dh-1/DH-1.txt'; // the task's change: present at the candidate, absent at the target
delete process.env.HB_TEST_RESULTS;

// The fake suite reports FAKE_SUITE's results and writes each `flaky` file into the checked worktree, then exits 1.
const SUITE = `const fs = require('fs'), path = require('path');
const { results, flaky = [] } = JSON.parse(process.env.FAKE_SUITE || '{}');
for (const id of flaky) { fs.mkdirSync(path.dirname(id), { recursive: true }); fs.writeFileSync(id, process.env.FAKE_FLAKY_TEXT); }
if (results && process.env.HB_TEST_RESULTS) fs.writeFileSync(process.env.HB_TEST_RESULTS, JSON.stringify(results));
process.exit(1);
`;
// A file that, run alone, logs its run and fails when FAKE_ALONE_FAIL is 1, or is 'candidate' and the task's change is present.
const FLAKY_TEXT = `import fs from 'node:fs';
const id = ${JSON.stringify(FLAKY)}, mode = process.env.FAKE_ALONE_FAIL;
const status = mode === '1' || (mode === 'candidate' && fs.existsSync(${JSON.stringify(OWN)})) ? 'failed' : 'passed';
fs.appendFileSync(process.env.FAKE_ALONE_LOG, JSON.stringify({ id, cwd: process.cwd() }) + '\\n');
fs.writeFileSync(process.env.HB_TEST_RESULTS, JSON.stringify([{ id, status }]));
process.exit(status === 'passed' ? 0 : 1);
`;
const hostCheck = `node "${fixedFile('target-suite.cjs', SUITE).replaceAll('\\', '/')}"`;
// A setup that passes at the candidate and fails at the target, where the task's change is absent.
const targetSetupFails = ['node', '-e', `process.exit(require('fs').existsSync(${JSON.stringify(OWN)}) ? 0 : 5)`];

function prepared({ checkSetup, onTarget = true } = {}) {
  const p = fixture({ hostCheck, tiers: true, ...(checkSetup && { checkSetup }) });
  const st = useArchon(p);
  Object.assign(process.env, { FAKE_ALONE_LOG: path.join(st.state, 'alone.jsonl'), FAKE_FLAKY_TEXT: FLAKY_TEXT });
  if (onTarget) {
    git(p.project, 'checkout', '-q', 'main');
    git(p.project, 'pull', '-q', 'origin', 'main');
    fs.mkdirSync(path.join(p.project, 'test'), { recursive: true });
    fs.writeFileSync(path.join(p.project, FLAKY), FLAKY_TEXT);
    git(p.project, 'add', FLAKY);
    git(p.project, 'commit', '-qm', 'main holds the flaky test');
    git(p.project, 'push', '-q', 'origin', 'main');
  }
  return p;
}
const alone = () => (fs.existsSync(process.env.FAKE_ALONE_LOG) ? fs.readFileSync(process.env.FAKE_ALONE_LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
async function refused(p, mode, flaky = []) {
  const before = originMain(p);
  Object.assign(process.env, { FAKE_SUITE: JSON.stringify({ results: [{ id: FLAKY, status: 'failed' }], flaky }), FAKE_ALONE_FAIL: mode });
  try { assert.equal(await refusal(integrate(p)), 'check-failed'); } finally { delete process.env.FAKE_SUITE; delete process.env.FAKE_ALONE_FAIL; }
  const [name] = journalFiles(p);
  const j = journal(p, name.replace('.json', ''));
  assert.deepEqual([originMain(p), verifies(p).length], [before, 0]);
  return { j, target: before, record: j.hostChecks?.[0] ?? null };
}
// DH-1452: a check-failed refusal ends each failed check with the one-minute load its record holds, rounded to one decimal.
const atLoad = (n) => (Number.isFinite(n) ? ` at load ${Math.round(n * 10) / 10}` : '');
// The check worktrees (hb-integrate- folders under the system temporary folder) git still lists for the project.
const tmpWorktrees = (p) => git(p.project, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree '))
  .map((l) => l.slice(9)).filter((w) => path.basename(path.dirname(w)).startsWith('hb-integrate-'));

test('a file that fails alone on the candidate and on the target', async () => {
  const p = prepared();
  const { j, target, record } = await refused(p, '1');
  assert.equal(j.target, target);
  assert.equal(j.refusal.message, `check test exited 1${atLoad(record.loadAverage)}; ${FLAKY} also fails alone on main at ${target.slice(0, 12)}, so the target needs the fix`);
  assert.deepEqual([record.targetFailure.id, record.targetFailure.target], [FLAKY, target]);
  assert.ok(Number.isFinite(record.targetFailure.durationMs));
  assert.match(record.targetFailure.outputSha256, /^[0-9a-f]{64}$/);
  assert.ok(fs.existsSync(path.join(p.project, record.targetFailure.output)), 'the target rerun output is kept');
  // One run alone on the candidate, one at the target, each in its own worktree.
  const runs = alone();
  assert.deepEqual(runs.map((x) => x.id), [FLAKY, FLAKY]);
  assert.notEqual(runs[0].cwd, runs[1].cwd);
  assert.deepEqual(tmpWorktrees(p), []);
});

test('a file that passes alone on the target, or that the target does not contain', async () => {
  // Fails alone only where the task's change is present: the candidate.
  const passing = prepared();
  const a = await refused(passing, 'candidate');
  assert.equal(a.j.refusal.message, `check test exited 1${atLoad(a.record.loadAverage)}`);
  assert.equal(a.record.targetFailure, undefined);
  // The file exists only in the candidate worktree, so it is never run at the target.
  const absent = prepared({ onTarget: false });
  const b = await refused(absent, '1', [FLAKY]);
  assert.equal(b.j.refusal.message, `check test exited 1${atLoad(b.record.loadAverage)}`);
  assert.equal(b.record.targetFailure, undefined);
  assert.equal(alone().length, 1, 'only the candidate ran the file alone');
});

test('the target worktree cannot run it', async () => {
  const p = prepared({ checkSetup: targetSetupFails });
  const { j, record } = await refused(p, '1');
  assert.equal(j.refusal.message, `check test exited 1${atLoad(record.loadAverage)}`);
  assert.equal(record.targetFailure, undefined);
  assert.equal(j.hostSetup.exitCode, 0, 'the candidate setup stays the recorded one');
  assert.equal(alone().length, 1, 'the target never ran the file');
  // The setup did run at the target and failed there.
  const folder = path.join(p.project, '.harness/integration/host-checks', j.run);
  const setups = fs.readdirSync(folder).filter((f) => f.endsWith('.json') && !f.startsWith('results-')).map((f) => JSON.parse(fs.readFileSync(path.join(folder, f), 'utf8'))).filter((x) => 'cleanupConfirmed' in x);
  assert.deepEqual(setups.map((x) => [x.candidate === j.target, x.exitCode]).sort(), [[false, 0], [true, 5]]);
  assert.deepEqual(tmpWorktrees(p), []);
});
