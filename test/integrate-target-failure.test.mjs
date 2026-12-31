// DH-1420 (GitHub issue 115): when a failed host check's file also fails alone on the candidate, integrate runs it once
// alone at the pinned target and names it as a failure the target already has; the verdict stays check-failed. Fixture
// evidence only: the release check is a fake suite that reports the file failed, and the file, committed to main where a
// case needs it, writes its own results entry when singleTest runs it alone.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fixedFile, git } from './backlog-helpers.mjs';
import { COORD, fixture, integrate, journal, journalFiles, originMain, useArchon, verifies } from './integrate-helpers.mjs';

const FLAKY = 'test/flaky.test.mjs', OTHER = 'test/other.test.mjs';
const OWN = 'src/dh-1/DH-1.txt'; // the task's change: present at the candidate, absent at the target
delete process.env.HB_TEST_RESULTS;

// The fake suite reports FAKE_SUITE's results, with `live` only as the list from during the run, and writes each `flaky` file
// into the checked worktree, then ends with its `exit`, 1 by default.
const SUITE = `const fs = require('fs'), path = require('path');
const { results, live, flaky = [], exit = 1 } = JSON.parse(process.env.FAKE_SUITE || '{}');
for (const id of flaky) { fs.mkdirSync(path.dirname(id), { recursive: true }); fs.writeFileSync(id, process.env.FAKE_FLAKY_TEXT); }
if (results && process.env.HB_TEST_RESULTS) fs.writeFileSync(process.env.HB_TEST_RESULTS + (live ? '.live' : ''), JSON.stringify(results));
console.log('suite says: Error: the suite is red');
console.log('suite probe', Object.hasOwn(process.env, 'FAKE_CHECK_COUNTER'));
process.exit(exit);
`;
// A file that, run alone, logs its run and, where FAKE_TARGET_HANGS names a file and the task's change is absent, writes
// that file, which starts the time limit, and hangs; where FAKE_TARGET_CRASHES names it, it crashes there. Else it fails when FAKE_ALONE_FAIL is 1 or names it, or is any other text and the task's change is present.
const FLAKY_TEXT = `import fs from 'node:fs';
const id = process.argv[1].replaceAll('\\\\', '/').split('/').slice(-2).join('/'), mode = process.env.FAKE_ALONE_FAIL;
const status = mode === '1' || mode === id || (mode && fs.existsSync(${JSON.stringify(OWN)})) ? 'failed' : 'passed';
fs.appendFileSync(process.env.FAKE_ALONE_LOG, JSON.stringify({ id, cwd: process.cwd(), probe: Object.hasOwn(process.env, 'FAKE_CHECK_COUNTER') }) + '\\n');
if (process.env.FAKE_TARGET_CRASHES === id && !fs.existsSync(${JSON.stringify(OWN)})) process.kill(process.pid, 'SIGKILL');
const hangs = process.env.FAKE_TARGET_HANGS;
if (hangs && !fs.existsSync(${JSON.stringify(OWN)})) {
  fs.writeFileSync(hangs, '');
  await new Promise((resolve) => setTimeout(resolve, 20000));
}
fs.writeFileSync(process.env.HB_TEST_RESULTS, JSON.stringify([{ id, status }]));
process.exit(status === 'passed' ? 0 : 1);
`;
const hostCheck = `node "${fixedFile('target-suite.cjs', SUITE).replaceAll('\\', '/')}"`;
// A setup that passes at the candidate and fails at the target, where the task's change is absent.
const targetSetupFails = ['node', '-e', `process.exit(require('fs').existsSync(${JSON.stringify(OWN)}) ? 0 : 5)`];

function prepared({ checkSetup, onTarget = true, hostCheckOmitEnv, checkLimit } = {}) {
  const p = fixture({ hostCheck, tiers: true, hostCheckOmitEnv, checkLimit, ...(checkSetup && { checkSetup }) });
  const st = useArchon(p);
  Object.assign(process.env, { FAKE_ALONE_LOG: path.join(st.state, 'alone.jsonl'), FAKE_FLAKY_TEXT: FLAKY_TEXT });
  if (onTarget) {
    git(p.project, 'checkout', '-q', 'main');
    git(p.project, 'pull', '-q', 'origin', 'main');
    fs.mkdirSync(path.join(p.project, 'test'), { recursive: true });
    for (const file of [FLAKY, OTHER]) fs.writeFileSync(path.join(p.project, file), FLAKY_TEXT);
    git(p.project, 'add', FLAKY, OTHER);
    git(p.project, 'commit', '-qm', 'main holds the flaky test');
    git(p.project, 'push', '-q', 'origin', 'main');
  }
  return p;
}
const alone = () => (fs.existsSync(process.env.FAKE_ALONE_LOG) ? fs.readFileSync(process.env.FAKE_ALONE_LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
async function refused(p, mode, flaky = [], failed = [FLAKY], exit = 1, live = false) {
  const before = originMain(p);
  Object.assign(process.env, { FAKE_SUITE: JSON.stringify({ results: failed.map((id) => ({ id, status: 'failed' })), flaky, exit, live }), FAKE_ALONE_FAIL: mode });
  let said = '';
  try { await assert.rejects(integrate(p), (e) => { said = e.message; return e.code === 'check-failed'; }); } finally { delete process.env.FAKE_SUITE; delete process.env.FAKE_ALONE_FAIL; }
  const [name] = journalFiles(p);
  const j = journal(p, name.replace('.json', ''));
  assert.deepEqual([originMain(p), verifies(p).length], [before, 0]);
  return { j, target: before, record: j.hostChecks?.[0] ?? null, said };
}
// DH-1452: a check-failed refusal ends each failed check with the one-minute load its record holds, rounded to one decimal.
const atLoad = (n) => (Number.isFinite(n) ? ` at load ${Math.round(n * 10) / 10}` : '');
// DH-2875: what the printed refusal adds to the journal's text: the check's own line, its full output and the next step.
// The task's claimant is not the coordinator here, so the steps are the ones the coordinator runs by hand.
function speaks({ j, record, said }, line, p) {
  const outputs = (record.broken?.files ?? []).map((x) => `; output of ${x.file} alone: ${x.output}`).join('');
  assert.ok(said.startsWith(`integrate refused [check-failed]: ${j.refusal.message}${outputs}; `), said);
  assert.ok(said.includes(`; test says: ${line}; full output: ${record.output}; next: `), said);
  assert.ok(fs.readFileSync(path.join(p.project, record.output), 'utf8').includes(line));
  const afresh = `hb run --check ${j.run} --close --as ${COORD} and then hb run hornbook-integrate --task DH-1 --as ${COORD}`;
  assert.ok(said.includes(afresh), said);
  // A fault main shares has one step; otherwise a fault of the computer has a step of its own.
  assert.equal(said.includes(`hb run --check ${j.run} --as ${COORD}`), !record.targetFailure, said);
}
// The check worktrees (hb-integrate- folders under the system temporary folder) git still lists for the project.
const tmpWorktrees = (p) => git(p.project, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree '))
  .map((l) => l.slice(9)).filter((w) => path.basename(path.dirname(w)).startsWith('hb-integrate-'));

test('a file that fails alone on the candidate and on the target', async () => {
  const p = prepared({ hostCheckOmitEnv: { test: ['FAKE_CHECK_COUNTER'] } });
  const result = await refused(p, '1'), { j, target, record } = result;
  speaks(result, 'suite says: Error: the suite is red', p);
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
  const suite = fs.readFileSync(path.join(p.project, record.output), 'utf8').match(/suite probe (\w+)/);
  assert.ok(process.env.FAKE_CHECK_COUNTER);
  assert.deepEqual([suite?.[1], ...runs.map(x => x.probe)], ['false', false, false]);
});

test('a file that passes alone on the target, or that the target does not contain', async () => {
  // Fails alone only where the task's change is present: the candidate.
  const passing = prepared();
  const a = await refused(passing, 'candidate');
  assert.equal(a.j.refusal.message, `check test exited 1${atLoad(a.record.loadAverage)}; ${FLAKY} fails alone too`);
  assert.equal(a.record.targetFailure, undefined);
  speaks(a, 'suite says: Error: the suite is red', passing);
  // The file exists only in the candidate worktree, so it is never run at the target.
  const absent = prepared({ onTarget: false });
  const b = await refused(absent, '1', [FLAKY]);
  assert.equal(b.j.refusal.message, `check test exited 1${atLoad(b.record.loadAverage)}; ${FLAKY} fails alone too`);
  assert.equal(b.record.targetFailure, undefined);
  speaks(b, 'suite says: Error: the suite is red', absent);
  assert.equal(alone().length, 1, 'only the candidate ran the file alone');
});

// DH-3142: the target is to blame only for the file that fails there too, so the task still has a repair of its own.
test('two files that fail alone, one of them also on the target', async () => {
  const p = prepared();
  const result = await refused(p, OTHER, [], [FLAKY, OTHER]), { j, target, record } = result;
  assert.equal(j.refusal.message, `check test exited 1${atLoad(record.loadAverage)}; ${FLAKY} fails alone too; ${OTHER} also fails alone on main at ${target.slice(0, 12)}, so the target needs the fix`);
  assert.deepEqual(record.broken.files.map((x) => x.file), [FLAKY, OTHER]);
  assert.deepEqual(record.targetFailures.map((x) => x.id), [OTHER]);
  // Each ran once on the candidate and once at the target, in one worktree there.
  assert.deepEqual(alone().map((x) => x.id), [FLAKY, OTHER, FLAKY, OTHER]);
  assert.equal(new Set(alone().map((x) => x.cwd)).size, 2);
  assert.ok(result.said.includes(`hb run --check ${j.run} --as ${COORD}`), `a landing with a fault of its own is not sent to repair the target only: ${result.said}`);
  assert.ok(record.broken.files.every((x) => result.said.includes(x.output)), result.said);
  assert.deepEqual(tmpWorktrees(p), []);
});

// DH-3148: a crash is an answer, unlike a run that hb ended: the file fails there, and the next one is still asked.
test('a file that crashes on the target counts as failing there, and the next one still runs', async () => {
  const p = prepared();
  process.env.FAKE_TARGET_CRASHES = FLAKY;
  let result;
  try { result = await refused(p, '1', [], [FLAKY, OTHER]); } finally { delete process.env.FAKE_TARGET_CRASHES; }
  assert.deepEqual(alone().map((x) => x.id), [FLAKY, OTHER, FLAKY, OTHER]);
  const there = `also fails alone on main at ${result.target.slice(0, 12)}, so the target needs the fix`;
  assert.equal(result.j.refusal.message, `check test exited 1${atLoad(result.record.loadAverage)}; ${FLAKY} ${there}; ${OTHER} ${there}`);
});

// DH-3148: nothing watches this check, as on macOS and Windows: only its results list tells what `npm test | tee log` hides.
test('a check that reports success while its list names a failed file', async () => {
  const broken = prepared(), { j, record, said } = await refused(broken, 'candidate', [], [FLAKY], 0);
  assert.equal(j.refusal.message, `check test reported success (exit code 0) although ${FLAKY} failed in it (to accept a known failure: hb guide checks#accept-a-known-failure)${atLoad(record.loadAverage)}; ${FLAKY} fails alone too`);
  assert.deepEqual([record.exitCode, record.suiteExitCode], [1, 0]);
  assert.ok(said.includes(j.refusal.message), said);
  // A file that passes alone still lands, and is named.
  const steady = prepared();
  process.env.FAKE_SUITE = JSON.stringify({ results: [{ id: FLAKY, status: 'failed' }], exit: 0 });
  let r;
  try { r = await integrate(steady); } finally { delete process.env.FAKE_SUITE; }
  assert.deepEqual([r.verdict, r.recorded.loadSensitive], ['passed', [FLAKY]]);
  const [kept] = journal(steady, r.run).hostChecks;
  assert.deepEqual([kept.exitCode, kept.suiteExitCode, kept.loadSensitive.map((x) => x.id)], [0, 0, [FLAKY]]);
  // DH-3151: a command that ended before its final list was written. The list from during the run names the file and lets nothing recover.
  const cut = await refused(prepared(), '', [], [FLAKY], 0, true);
  assert.equal(cut.j.refusal.message, `check test reported success (exit code 0) although ${FLAKY} failed in it (to accept a known failure: hb guide checks#accept-a-known-failure)${atLoad(cut.record.loadAverage)}`);
  assert.deepEqual([cut.record.exitCode, cut.record.suiteExitCode, cut.record.loadSensitive, alone()], [1, 0, undefined, []]);
});

// DH-3142: each further file could take the whole time limit again. The limit starts with the ready file (Linux only).
test('the runs at the target end with the first that reaches the time limit', { skip: process.platform !== 'linux' && 'the ready file starts the limit on Linux only' }, async () => {
  const p = prepared({ checkLimit: 3 }), ready = path.join(path.dirname(process.env.FAKE_ALONE_LOG), 'target-hangs');
  Object.assign(process.env, { FAKE_TARGET_HANGS: ready, HB_TEST_READY_FILE: ready });
  let result;
  try { result = await refused(p, '1', [], [FLAKY, OTHER]); } finally { delete process.env.FAKE_TARGET_HANGS; delete process.env.HB_TEST_READY_FILE; }
  assert.deepEqual(result.record.broken.files.map((x) => x.file), [FLAKY, OTHER]);
  assert.deepEqual(alone().map((x) => x.id), [FLAKY, OTHER, FLAKY], 'the second file is not asked at the target');
  assert.equal(result.record.targetFailures, undefined);
  assert.equal(result.j.refusal.message, `check test exited 1${atLoad(result.record.loadAverage)}; ${FLAKY} fails alone too; ${OTHER} fails alone too`);
  assert.deepEqual(tmpWorktrees(p), []);
});

test('the target worktree cannot run it', async () => {
  const p = prepared({ checkSetup: targetSetupFails });
  const result = await refused(p, '1'), { j, record } = result;
  speaks(result, 'suite says: Error: the suite is red', p);
  assert.equal(j.refusal.message, `check test exited 1${atLoad(record.loadAverage)}; ${FLAKY} fails alone too`);
  assert.equal(record.targetFailure, undefined);
  assert.equal(j.hostSetup.exitCode, 0, 'the candidate setup stays the recorded one');
  assert.equal(alone().length, 1, 'the target never ran the file');
  // The setup did run at the target and failed there.
  const folder = path.join(p.project, '.harness/integration/host-checks', j.run);
  const setups = fs.readdirSync(folder).filter((f) => f.endsWith('.json') && !f.startsWith('results-')).map((f) => JSON.parse(fs.readFileSync(path.join(folder, f), 'utf8'))).filter((x) => 'cleanupConfirmed' in x);
  assert.deepEqual(setups.map((x) => [x.candidate === j.target, x.exitCode]).sort(), [[false, 0], [true, 5]]);
  assert.deepEqual(tmpWorktrees(p), []);
});

test('a check whose script is missing says so', async () => {
  const p = fixture({ hostCheck: 'node missing-script.mjs', tiers: true });
  useArchon(p);
  const result = await refused(p, '1');
  const line = fs.readFileSync(path.join(p.project, result.record.output), 'utf8').split(/\r?\n/).find((l) => l.startsWith('Error: Cannot find module'));
  assert.match(line, /missing-script\.mjs/);
  assert.match(result.j.refusal.message, /^check test exited 1( at load [\d.]+)?$/);
  speaks(result, line, p);
});
