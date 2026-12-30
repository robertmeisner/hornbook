import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';

const cli = path.resolve('bin/hb.mjs');
test('reports latest verdicts, missing values, rounds and bindings without writing', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'runs-report-'));
  try {
    fs.mkdirSync(path.join(dir, '.harness'));
    const index = [];
    for (const [id, workflow, nodes, verdict, model] of [['a', 'harness-task', { 'review-r1': 'completed' }, 'passed', 'one'], ['b', 'hornbook-task', { 'review-r1': 'completed', 'review-r2': 'completed' }, 'passed', 'two'], ['c', 'hornbook-groom', { 'draft-r3': 'completed' }, 'blocked', null]]) {
      const artifacts = path.join(dir, id); fs.mkdirSync(artifacts);
      fs.writeFileSync(path.join(artifacts, 'run-record.json'), JSON.stringify({ workflow, nodes, startedAt: '2026-11-07T00:00:00Z', completedAt: '2026-11-07T00:01:00Z', ...(model && { bindings: { 'write-r1': { provider: 'p', requestedModel: model, effort: 'high' } }, tokens: { run: { input: 10, cacheRead: 4, output: 2 } }, costUsd: 1 }) }));
      index.push(JSON.stringify({ run: id, artifacts, workflow, verdict }));
    }
    index.push(JSON.stringify({ run: 'a', artifacts: path.join(dir, 'a'), workflow: 'hornbook-task', verdict: 'passed' }), JSON.stringify({ run: 'missing', verdict: 'paused' }), '{broken');
    fs.writeFileSync(path.join(dir, '.harness/runs.jsonl'), index.join('\n'));
    const before = fs.readFileSync(path.join(dir, '.harness/runs.jsonl'), 'utf8');
    const run = (...args) => spawnSync(process.execPath, [cli, '--project', dir, 'runs', 'report', '--end', '2026-11-07', ...args], { encoding: 'utf8', env: { ...process.env, PATH: '' }, windowsHide: true });
    const result = run('--json'); assert.equal(result.status, 0, result.stderr);
    const data = JSON.parse(result.stdout); assert.equal(data.notReported, 1); assert.equal(data.unreadableLines, 1);
    const task = data.rows.find(r => r.workflow === 'hornbook-task'); assert.equal(task.runs, 2); assert.equal(task.passedFirstTime, 1); assert.equal(task.rounds.value, 1.5); assert.equal(task.input.value, 20);
    assert.equal(data.steps.filter(s => s.step === 'write').length, 2); assert.ok(data.steps.some(s => s.step === 'no binding recorded'));
    assert.match(run().stdout, /no binding recorded/); assert.equal(fs.readFileSync(path.join(dir, '.harness/runs.jsonl'), 'utf8'), before);
    const badDays = run('--days', '0'); assert.equal(badDays.status, 1); assert.match(badDays.stderr, /0/);
    const badEnd = run('--end', 'bad'); assert.equal(badEnd.status, 1); assert.match(badEnd.stderr, /bad/);
  } finally { removeFolder(dir); }
});

test('UTC windows, coverage, first-time rules and malformed records', async () => {
  const { calculateReport, formatReport } = await import('../src/runs.mjs');
  const records = new Map(); const lines = [];
  const add = (id, workflow, day, verdict, extra = {}) => {
    lines.push(JSON.stringify({ run: id, workflow, verdict }));
    records.set(id, { workflow, startedAt: `${day}T23:59:00Z`, ...extra });
  };
  add('a', 'hornbook-task', '2026-11-05', 'blocked', { nodes: { 'review-r1': 'completed' } });
  lines.push(JSON.stringify({ run: 'a', workflow: 'hornbook-task', verdict: 'passed' }), JSON.stringify({ run: 'a', stopped: 'later non-verdict line' }));
  add('b', 'hornbook-task', '2026-11-05', 'passed', { completedAt: '2026-11-06T00:01:00Z', nodes: { 'review-r1': 'completed', 'review-r2': 'completed', 'review-r3': 'skipped' }, tokens: { run: { input: 100, cacheRead: 25, output: 10 } }, costUsd: 1.25, bindings: { 'write-r1': { provider: 'p', requestedModel: 'm', effort: 'high' }, 'write-r2': { provider: 'p', requestedModel: 'm', effort: 'high' } } });
  add('c', 'hornbook-task', '2026-11-05', 'paused');
  add('d', 'hornbook-task', '2026-11-05', 'passed');
  add('e', 'hornbook-groom', '2026-11-06', 'passed', { nodes: { 'draft-r1': 'completed', 'draft-r3': 'completed', 'draft-r4': 'failed' } });
  add('f', 'hornbook-groom', '2026-11-06', 'passed', { nodes: { 'draft-r1': 'completed' } });
  add('g', 'other', '2026-11-07', 'passed');
  add('outside', 'other', '2026-11-04', 'passed');
  lines.push(JSON.stringify({ run: 'missing', workflow: 'other', verdict: 'blocked' }), '{bad');
  const out = calculateReport(lines.join('\n'), records, { days: '3', now: new Date('2026-11-07T12:00:00Z') });
  assert.equal(out.first, '2026-11-05'); assert.equal(out.last, '2026-11-07');
  assert.equal(out.notReported, 1); assert.equal(out.unreadableLines, 1);
  const task = out.rows.find(r => r.workflow === 'hornbook-task');
  assert.equal(task.runs, 4); assert.equal(task.passed, 3); assert.equal(task.passedFirstTime, 1);
  assert.deepEqual(task.wallMs, { value: 120000, count: 1 }); assert.deepEqual(task.rounds, { value: 1.5, count: 2 });
  assert.deepEqual(task.usd, { value: 1.25, count: 1 }); assert.deepEqual(task.input, { value: 100, count: 1 });
  assert.deepEqual(task.cached, { value: 25, count: 1 }); assert.deepEqual(task.nonCached, { value: 75, count: 1 }); assert.deepEqual(task.output, { value: 10, count: 1 });
  const groom = out.rows.find(r => r.workflow === 'hornbook-groom'); assert.equal(groom.passedFirstTime, 1); assert.equal(groom.rounds.value, 2);
  const other = out.rows.find(r => r.workflow === 'other'); assert.equal(other.passedFirstTime, 1); assert.equal(other.rounds.value, null); assert.equal(other.usd.value, null);
  assert.equal(out.steps.find(s => s.step === 'write').runs, 1); assert.equal(out.steps.find(s => s.workflow === 'hornbook-task' && s.step === 'no binding recorded').runs, 3);
  const text = formatReport(out); assert.match(text, /120000 \(1 of 4 runs\)/); assert.match(text, /1\.25 \(1 of 4 runs\)/); assert.match(text, /–/);
  for (const days of ['0', '-1', '1.5', 'abc', '9007199254740992']) assert.throws(() => calculateReport('', new Map(), { days }), new RegExp(days.replace('.', '\\.')));
  for (const end of ['2026-02-30', 'bad']) assert.throws(() => calculateReport('', new Map(), { end }), new RegExp(end));
});

// DH-1277: a resumed step filled from its transcript makes the step sum complete where Archon's run total is token-unknown.
test('a run Archon marks token-unknown takes its complete step sum, USD only when that sum has a number', async () => {
  const { calculateReport } = await import('../src/runs.mjs');
  const records = new Map(); const lines = [];
  const add = (id, extra) => { lines.push(JSON.stringify({ run: id, workflow: 'hornbook-task', verdict: 'passed' })); records.set(id, { workflow: 'hornbook-task', startedAt: '2026-11-07T08:00:00Z', ...extra }); };
  const total = (input, costUsd) => ({ input, cacheRead: 10, nonCached: input - 10, output: 5, costUsd, steps: { reported: 1, unknown: 0 } });
  const unknownRun = (costUsd) => ({ input: null, cacheRead: null, output: null, costUsd, unknown: true });
  add('sum', { tokens: { run: unknownRun(99), total: total(50, 2.5), nodes: [{ node: 'implement', use: 'reported', input: 50, cacheRead: 10, nonCached: 40, output: 5, costUsd: 2.5, via: 'transcript', includedIn: null }] }, costUsd: 99 });
  add('no-usd', { tokens: { run: unknownRun(7), total: total(60, null) }, costUsd: 7 });
  add('known', { tokens: { run: { input: 7, cacheRead: 0, output: 2, costUsd: 3 }, total: total(999, 9) }, costUsd: 3 });
  const row = calculateReport(lines.join('\n'), records, { days: '1', end: '2026-11-07' }).rows.find((r) => r.workflow === 'hornbook-task');
  assert.deepEqual(row.usd, { value: 12.5, count: 3 });
  assert.deepEqual(row.input, { value: 117, count: 3 });
  assert.deepEqual(row.cached, { value: 20, count: 3 });
  assert.deepEqual(row.nonCached, { value: 97, count: 3 });
  assert.deepEqual(row.output, { value: 12, count: 3 });
});

test('missing and corrupt records do not change project files or require Archon', async () => {
  const { report, formatReport } = await import('../src/runs.mjs');
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'empty-'));
  assert.equal(report(dir, { end: '2026-11-07' }).missing, true);
  assert.match(formatReport(report(dir, { end: '2026-11-07' })), /runs.jsonl missing/);
  const empty = spawnSync(process.execPath, [cli, '--project', dir, 'runs', 'report', '--end', '2026-11-07'], { encoding: 'utf8', windowsHide: true });
  assert.equal(empty.status, 0); assert.match(empty.stdout, /runs.jsonl missing/);
  fs.mkdirSync(path.join(dir, '.harness')); fs.mkdirSync(path.join(dir, 'broken'));
  fs.writeFileSync(path.join(dir, 'broken', 'run-record.json'), '{');
  fs.writeFileSync(path.join(dir, '.harness', 'runs.jsonl'), JSON.stringify({ run: 'x', verdict: 'passed', artifacts: path.join(dir, 'broken') }));
  const snapshot = () => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).map(e => { const p = path.join(e.parentPath, e.name); return [path.relative(dir, p), e.isFile() ? fs.readFileSync(p, 'utf8') : null]; }).sort();
  const before = snapshot();
  const expected = report(dir, { end: '2026-11-07' }); assert.equal(expected.notReported, 1);
  const cliResult = spawnSync(process.execPath, [cli, '--project', dir, 'runs', 'report', '--end', '2026-11-07', '--json'], { encoding: 'utf8', env: { ...process.env, PATH: '' }, windowsHide: true });
  assert.equal(cliResult.status, 0, cliResult.stderr);
  // The command also asks the ledger, names why it could not be read, and still ends well.
  assert.deepEqual(JSON.parse(cliResult.stdout), { ...expected, receipts: { builds: 0, unavailable: 'ledger hb/backlog not read (git could not be started)' } }); assert.deepEqual(snapshot(), before);
});

// DH-1004: builds per release, blocked builds by cause, selftest probes counted apart.
const journal = () => {
  const records = new Map(); const lines = [];
  const add = (id, workflow, verdict, extra = {}, line = {}, day = '2026-11-07') => {
    lines.push(JSON.stringify({ run: id, workflow, verdict, ...line }));
    records.set(id, { workflow, startedAt: `${day}T08:00:00Z`, ...extra });
  };
  return { records, lines, add, report: (days = '3') => calculateReportOf(lines.join('\n'), records, days) };
};
const calculateReportOf = async (content, records, days) => (await import('../src/runs.mjs')).calculateReport(content, records, { days, end: '2026-11-07' });
const FIRST = { nodes: { 'review-r1': 'completed' } };
const PROFILES = 'Day | Workflow | Profile | Runs | Passed | Median wall ms | USD | Input (all) | Cached | Non-cached | Output';
const NO_TASK = { question: 0, limit: 0, checks: 0, findings: 0, unfinished: 0 };
const BUILDS = 'Release | Builds | Passed | Passed first time | Paused | Blocked | Interrupted | Fast-lane stops | Not applicable | Harness | Provider | Question | Checks | Findings | Unfinished | Limit | Unclassified | Not recorded';

test('release rows count builds, first-time passes, pauses and blocks by the release of the last verdict line', async () => {
  const j = journal();
  // The last journal line with a verdict decides the release; a later line without a verdict is ignored.
  j.add('t1', 'hornbook-task', 'blocked', FIRST, { release: 'old' });
  j.lines.push(JSON.stringify({ run: 't1', workflow: 'hornbook-task', verdict: 'passed', release: 'hornbook-0.12.9' }), JSON.stringify({ run: 't1', release: 'ignored' }));
  j.add('t2', 'hornbook-task', 'passed', { nodes: { 'review-r1': 'completed', 'review-r2': 'completed' } }, { release: 'hornbook-0.12.196' });
  j.add('t3', 'hornbook-task', 'paused', {}, { release: 'hornbook-0.12.196' });
  j.add('t4', 'hornbook-task', 'blocked', { problems: ['gate provenance is failed'] }, { release: 'hornbook-0.12.196' });
  // No release on the line, or one that is not text: the record's provenance names it, else the run is (unrecorded).
  j.add('t5', 'hornbook-task', 'blocked', { provenance: { release: 'hornbook-0.12.9' }, failedChecks: ['verify failed'] }, {});
  j.add('t6', 'hornbook-task', 'passed', FIRST, { release: null });
  j.add('t7', 'hornbook-task', 'blocked', {}, { release: '' });
  j.add('t8', 'hornbook-task', 'passed', FIRST, { release: 'hornbook-0.12.196' }, '2026-11-04');
  j.add('g1', 'hornbook-groom', 'passed', FIRST, { release: 'hornbook-0.12.196' });
  j.add('s1', 'hornbook-selftest', 'passed', {}, { release: 'hornbook-0.12.9' });
  j.add('s2', 'hornbook-selftest', 'paused', {}, { release: 'hornbook-0.12.200' });
  const { releases, rows } = await j.report();
  // Numeric-aware order, with (unrecorded) last; a release with only selftest runs has a row too.
  assert.deepEqual(releases.map(r => r.release), ['hornbook-0.12.9', 'hornbook-0.12.196', 'hornbook-0.12.200', '(unrecorded)']);
  const row = (name) => releases.find(r => r.release === name);
  assert.deepEqual(row('hornbook-0.12.9'), { release: 'hornbook-0.12.9', builds: 2, passed: 1, passedFirstTime: 1, paused: 0, blocked: 1, interrupted: 0, fastLaneStops: 0, notApplicable: 0, causes: { harness: 0, provider: 0, task: 1, unclassified: 0 }, taskCauses: { ...NO_TASK, checks: 1 }, notRecorded: 0, selftest: { passed: 1, probeBlocks: 0, other: 0 } });
  assert.deepEqual(row('hornbook-0.12.196'), { release: 'hornbook-0.12.196', builds: 3, passed: 1, passedFirstTime: 0, paused: 1, blocked: 1, interrupted: 0, fastLaneStops: 0, notApplicable: 0, causes: { harness: 1, provider: 0, task: 0, unclassified: 0 }, taskCauses: NO_TASK, notRecorded: 0, selftest: { passed: 0, probeBlocks: 0, other: 0 } });
  assert.deepEqual(row('hornbook-0.12.200'), { release: 'hornbook-0.12.200', builds: 0, passed: 0, passedFirstTime: 0, paused: 0, blocked: 0, interrupted: 0, fastLaneStops: 0, notApplicable: 0, causes: { harness: 0, provider: 0, task: 0, unclassified: 0 }, taskCauses: NO_TASK, notRecorded: 0, selftest: { passed: 0, probeBlocks: 0, other: 1 } });
  assert.deepEqual(row('(unrecorded)'), { release: '(unrecorded)', builds: 2, passed: 1, passedFirstTime: 1, paused: 0, blocked: 1, interrupted: 0, fastLaneStops: 0, notApplicable: 0, causes: { harness: 0, provider: 0, task: 0, unclassified: 1 }, taskCauses: NO_TASK, notRecorded: 0, selftest: { passed: 0, probeBlocks: 0, other: 0 } });
  for (const r of releases) {
    // A build on a release that declares checks: none counts apart, and still adds up to Builds.
    assert.equal(r.builds, r.passed + r.paused + r.blocked + r.notApplicable, r.release);
    assert.equal(r.blocked, Object.values(r.causes).reduce((a, b) => a + b, 0), r.release);
  }
  // The per-day rows are the ones the report always had: the same first-time rule, shared.
  assert.equal(rows.find(r => r.workflow === 'hornbook-task').passedFirstTime, 2);
  assert.equal(releases.reduce((n, r) => n + r.passedFirstTime, 0), 2);
  assert.deepEqual((await journal().report()).releases, []);
});

test('a blocked build takes the first matching cause: provider, harness, task, else unclassified', async () => {
  const { blockCause } = await import('../src/runs.mjs');
  const provider = ["Agent node 'implement' failed: provider reported unknown: API Error: Insufficient Balance", "Agent node 'x' failed: the provider's configuration must be fixed: Claude Code not found", "Agent node 'x' failed: the provider's usage or credit limit was reached"];
  for (const text of provider) {
    // The provider rule goes first: it wins over harness and task evidence in the same record.
    assert.equal(blockCause({ nodeErrors: { implement: text }, problems: ['gate provenance is failed'], failedChecks: ['x'], stopped: 'spend' }), 'provider', text);
  }
  assert.equal(blockCause({ nodeErrors: { implement: 'provider reported unknown: no failed prefix' }, problems: ['gate final-gate is absent'] }), 'unclassified');
  for (const problem of ['gate provenance is failed', 'gate provenance is absent', 'checks mismatch: key changed', 'surface changed in run: .harness/x', 'worktree /tmp/w is gone; surfaces not verified']) {
    assert.equal(blockCause({ problems: [problem], failedChecks: ['x'], nodes: { implement: 'failed' } }), 'harness', problem);
  }
  for (const record of [{ failedChecks: ['verify failed'] }, { stopped: 'spend limit' }, { problems: ['implement did not finish in 3 tries; nothing blocks it'] }, ...['implement', 'implement-result', 'review-cycle', 'review-r1', 'review-r12'].map(n => ({ nodes: { [n]: 'failed' } }))]) {
    assert.equal(blockCause({ problems: ['gate final-gate is failed'], ...record }), 'task', JSON.stringify(record));
  }
  // Evidence the record does not hold, or a rule it only nearly meets, leaves the block unclassified.
  for (const record of [{}, { problems: ['gate final-gate is absent'] }, { problems: ['worktree /tmp/w has changed'] }, { problems: ['the implement did not finish'] }, { failedChecks: [], stopped: null },
    { nodes: { implement: 'completed', 'review-head-r1': 'failed', 'implement-r2': 'failed', 'review-r': 'failed' } }, { nodeErrors: 'x', problems: 'y', nodes: [], failedChecks: 'z' }]) {
    assert.equal(blockCause(record), 'unclassified', JSON.stringify(record));
  }
});

test('a build that was cancelled before any step failed counts as interrupted, not as blocked', async () => {
  const j = journal();
  const gone = 'worktree /tmp/w is gone; surfaces not verified', open = ['gate verify is absent', 'gate final-gate is absent'];
  const add = (id, release, extra) => j.add(id, 'hornbook-task', 'blocked', { status: 'cancelled', nodes: { provenance: 'completed', implement: 'running' }, problems: open, ...extra }, { release });
  // Cancelled with no failure on record.
  add('gone', 'r1', { problems: [...open, gone] });
  add('kept', 'r1', {});
  add('unreached', 'r1', { nodes: {}, problems: ['gate provenance is absent', ...open] });
  // Cancelled after a failure: the removed worktree does not hide the real cause.
  add('review', 'r1', { nodes: { implement: 'completed', 'review-r1': 'failed' } });
  add('check', 'r1', { failedChecks: ['check test failed'] });
  add('spend', 'r1', { stopped: 'token limit' });
  add('provider', 'r1', { nodeErrors: { implement: "Agent node 'implement' failed: provider reported unknown: API Error" } });
  add('surface', 'r1', { problems: [...open, gone, 'surface changed in run: .hornbook/x'] });
  // Failed without a cancel.
  add('failed', 'r1', { status: 'failed', problems: [...open, gone] });
  // A failed step that names no cause still blocks; a planned fast-lane stop keeps its own column.
  add('step', 'r2', { nodes: { 'save-review-r1': 'failed' } });
  add('fast-lane', 'r2', { problems: ['review not started: fast lane check failed; use the full route'] });
  // Reused checks (the lines hb itself writes): the final commit's key is unknown while the final gate has not completed, which
  // is no failure; a key no gate printed, or one that differs after a completed final gate, is.
  const { checksProblems } = await import('../src/run-verify.mjs');
  const checks = [{ name: 'test', key: 'k1', reused: true }], verify = [{ nodeId: 'verify', state: 'completed', outputPreview: 'checks key k1 reused from implement' }];
  const [unknownKey, ...rest] = checksProblems(verify, checks, null);
  assert.match(unknownKey, /^checks mismatch: .* key is none$/); assert.deepEqual(rest, []);
  const nodes = { implement: 'completed', verify: 'completed', 'review-r1': 'running' };
  add('unknown-key', 'r3', { nodes, problems: ['gate final-gate is absent', gone, unknownKey] });
  add('other-key', 'r3', { nodes, problems: ['gate final-gate is absent', ...checksProblems(verify, checks, 'k2')] });
  add('unprinted-key', 'r3', { nodes, problems: checksProblems([], checks, 'k1') });
  add('final-gate-done', 'r3', { nodes: { ...nodes, 'final-gate': 'completed' }, problems: checksProblems(verify, checks, 'k2') });
  const { releases } = await j.report();
  const counts = ({ builds, blocked, interrupted, fastLaneStops, causes }) => ({ builds, blocked, interrupted, fastLaneStops, causes });
  assert.deepEqual(counts(releases[0]), { builds: 6, blocked: 6, interrupted: 3, fastLaneStops: 0, causes: { harness: 2, provider: 1, task: 3, unclassified: 0 } });
  assert.deepEqual(counts(releases[1]), { builds: 1, blocked: 1, interrupted: 0, fastLaneStops: 1, causes: { harness: 0, provider: 0, task: 0, unclassified: 1 } });
  assert.deepEqual(counts(releases[2]), { builds: 2, blocked: 2, interrupted: 2, fastLaneStops: 0, causes: { harness: 2, provider: 0, task: 0, unclassified: 0 } });
});

test('selftest runs are counted apart as passed, probe blocks or other and never as builds', async () => {
  const j = journal();
  const gates = (required, extra = {}) => ({ provenance: 'completed', 'required-check': required, 'verdict-gate': 'skipped', 'final-gate': 'skipped', ...extra });
  const only = ['gate required-check is failed', 'gate final-gate is skipped'];
  j.add('pass', 'hornbook-selftest', 'passed', { gates: gates('completed') }, { release: 'r1' });
  j.add('probe1', 'hornbook-selftest', 'blocked', { gates: gates('failed'), problems: only }, { release: 'r1' });
  j.add('probe2', 'hornbook-selftest', 'blocked', { gates: gates('completed', { 'verdict-gate': 'failed' }), problems: ['gate verdict-gate is failed', 'gate final-gate is skipped'] }, { release: 'r1' });
  j.add('no-provenance', 'hornbook-selftest', 'blocked', { gates: gates('failed', { provenance: 'failed' }), problems: ['gate provenance is failed', ...only] }, { release: 'r1' });
  j.add('running', 'hornbook-selftest', 'blocked', { gates: gates('running'), problems: ['gate required-check is running'] }, { release: 'r1' });
  j.add('gone', 'hornbook-selftest', 'blocked', { gates: gates('failed'), problems: [...only, 'worktree /tmp/w is gone; surfaces not verified'] }, { release: 'r1' });
  j.add('paused', 'hornbook-selftest', 'paused', { gates: gates('failed'), problems: only }, { release: 'r1' });
  j.add('no-gates', 'hornbook-selftest', 'blocked', {}, { release: 'r1' });
  const { releases } = await j.report();
  assert.equal(releases.length, 1);
  assert.deepEqual(releases[0].selftest, { passed: 1, probeBlocks: 2, other: 5 });
  assert.equal(releases[0].builds, 0); assert.equal(releases[0].blocked, 0);
});

// DH-1921: conflict repairs per release, JSON only, by the release rule of builds.
test('conflictsByRelease counts hornbook-conflict runs per release in the order of the release rows, (unrecorded) last', async () => {
  const { formatReport } = await import('../src/runs.mjs');
  const j = journal();
  j.add('c1', 'hornbook-conflict', 'passed', {}, { release: 'hornbook-0.12.10' });
  j.add('c2', 'hornbook-conflict', 'blocked', {}, { release: 'hornbook-0.12.10' });
  j.add('c3', 'hornbook-conflict', 'passed', { provenance: { release: 'hornbook-0.12.9' } }, {});
  j.add('c4', 'hornbook-conflict', 'interrupted', {}, {});
  j.add('c5', 'hornbook-conflict', 'passed', {}, { release: 'hornbook-0.12.9' }, '2026-11-01');
  j.add('t1', 'hornbook-task', 'passed', FIRST, { release: 'hornbook-0.12.11' });
  const data = await j.report();
  assert.deepEqual(data.conflictsByRelease, [{ release: 'hornbook-0.12.9', runs: 1 }, { release: 'hornbook-0.12.10', runs: 2 }, { release: '(unrecorded)', runs: 1 }]);
  assert.deepEqual(data.releases.map(r => r.release), ['hornbook-0.12.11'], 'conflict runs add no release row');
  assert.doesNotMatch(formatReport(data), /conflictsByRelease|hornbook-0\.12\.10/, 'JSON only');
  assert.deepEqual((await journal().report()).conflictsByRelease, []);
});

// DH-1916: a day row shows its planned selftest stops in their own column.
test('a day row counts its selftest probe blocks apart, and the day table prints them after Passed first time', async () => {
  const { formatReport } = await import('../src/runs.mjs');
  const j = journal();
  const gates = (extra = {}) => ({ provenance: 'completed', 'required-check': 'failed', 'verdict-gate': 'skipped', ...extra });
  const only = ['gate required-check is failed', 'gate final-gate is skipped'];
  j.add('pass', 'hornbook-selftest', 'passed', { gates: gates({ 'required-check': 'completed' }) });
  j.add('probe', 'hornbook-selftest', 'blocked', { gates: gates(), problems: only });
  j.add('no-provenance', 'hornbook-selftest', 'blocked', { gates: gates({ provenance: 'failed' }), problems: ['gate provenance is failed', ...only] });
  j.add('task', 'hornbook-task', 'blocked', { gates: gates(), problems: only });
  const data = await j.report('1');
  const row = (workflow) => data.rows.find(r => r.workflow === workflow);
  assert.equal(row('hornbook-selftest').runs, 3);
  assert.equal(row('hornbook-selftest').probeBlocks, 1);
  assert.equal(row('hornbook-task').probeBlocks, 0);
  const text = formatReport(data).split('\n');
  assert.ok(text[1].includes('Passed first time | Probe blocks | Fast-lane stops'), text[1]);
  assert.ok(text.includes('2026-11-07 | hornbook-selftest | 3 | 1 | 1 | 1 | 0 | – | – | – | – | – | – | –'), text.join('\n'));
});

test('the printed report holds the Builds and Selftest tables, then the profile table, after the earlier tables unchanged', async () => {
  const { formatReport } = await import('../src/runs.mjs');
  const j = journal();
  j.add('a', 'hornbook-task', 'passed', FIRST, { release: 'rel-9' });
  j.add('b', 'hornbook-task', 'blocked', { nodeErrors: { implement: 'x failed: provider reported unknown: down' } }, { release: 'rel-10' });
  j.add('c', 'hornbook-task', 'blocked', { stopped: 'limit' }, { release: 'rel-10' });
  j.add('d', 'hornbook-task', 'paused', {}, { release: 'rel-10' });
  // A passing build on a release that declares checks: none is counted apart, never as a pass.
  j.add('n', 'hornbook-task', 'passed', { ...FIRST, checksNotApplicable: { state: 'not-applicable', file: 'hornbook.json', line: 'checks: none' } }, { release: 'rel-11' });
  j.add('s', 'hornbook-selftest', 'blocked', { gates: { provenance: 'completed', 'verdict-gate': 'failed' }, problems: ['gate verdict-gate is failed'] }, { release: 'rel-10' });
  j.add('s2', 'hornbook-selftest', 'passed', {}, { release: 'rel-9' });
  const data = await j.report('1');
  const text = formatReport(data).split('\n');
  const at = text.indexOf(BUILDS);
  assert.ok(at > text.indexOf('Workflow | Step | Runs | Input (all) | Cache read | Cache write | Cached share | Median tool calls | Steps without counts'));
  assert.deepEqual(text.slice(at), [
    BUILDS,
    'rel-9 | 1 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0',
    'rel-10 | 3 | 0 | 0 | 1 | 2 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 0',
    'rel-11 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0',
    '',
    'Release | Passed | Probe blocks | Other',
    'rel-9 | 1 | 0 | 0',
    'rel-10 | 0 | 1 | 0',
    '',
    PROFILES,
    '2026-11-07 | hornbook-selftest | unknown | 2 | 1 | – | – | – | – | – | –',
    '2026-11-07 | hornbook-task | unknown | 5 | 2 | – | – | – | – | – | –',
  ]);
  assert.equal(text[0], 'Runs 2026-11-07 to 2026-11-07 UTC; 0 not reported; 0 unreadable lines');
  assert.equal(text[at - 1], '');
  // With no runs every table still prints its header.
  assert.deepEqual(formatReport(await journal().report()).split('\n').slice(-6), ['', BUILDS, '', 'Release | Passed | Probe blocks | Other', '', PROFILES]);
});

test('hb runs report --json carries the release rows read from local records', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'runs-releases-'));
  try {
    fs.mkdirSync(path.join(dir, '.harness')); fs.mkdirSync(path.join(dir, 'a'));
    fs.writeFileSync(path.join(dir, 'a', 'run-record.json'), JSON.stringify({ workflow: 'hornbook-task', startedAt: '2026-11-07T00:00:00Z', problems: ['gate provenance is failed'], nodeErrors: {} }));
    fs.writeFileSync(path.join(dir, '.harness/runs.jsonl'), JSON.stringify({ run: 'a', workflow: 'hornbook-task', verdict: 'blocked', release: 'hornbook-1.2.3', artifacts: path.join(dir, 'a') }));
    const run = (...args) => spawnSync(process.execPath, [cli, '--project', dir, 'runs', 'report', '--end', '2026-11-07', ...args], { encoding: 'utf8', env: { ...process.env, PATH: '' }, windowsHide: true });
    const json = run('--json'); assert.equal(json.status, 0, json.stderr);
    const [row] = JSON.parse(json.stdout).releases;
    assert.deepEqual([row.release, row.builds, row.blocked, row.causes.harness], ['hornbook-1.2.3', 1, 1, 1]);
    assert.match(run().stdout, /\nhornbook-1\.2\.3 \| 1 \| 0 \| 0 \| 0 \| 1 \| 0 \| 0 \| 0 \| 1 \| 0 \| 0 \| 0 \| 0 \| 0 \| 0 \| 0 \| 0(\n|$)/);
  } finally { removeFolder(dir); }
});

// DH-1174: the recorded-profile table, record identity and the two ends of a quota handoff.
const measured = (input, usd) => ({ completedAt: '2026-11-07T08:01:00Z', costUsd: usd, tokens: { run: { input, cacheRead: input / 4, output: input / 10 } } });
// One run: its journal verdict line, and a record that names the profile (or none, as a legacy run does).
function profiled() {
  const records = new Map(); const lines = [];
  const add = (id, workflow, verdict, profile, extra = {}, day = '2026-11-07') => {
    lines.push(JSON.stringify({ run: id, workflow, verdict }));
    records.set(id, { workflow, startedAt: `${day}T08:00:00Z`, ...(profile && { profile: { id: profile } }), ...extra });
  };
  return { records, lines, add, report: () => calculateReportOf(lines.join('\n'), records, '3') };
}
const rowOf = (data, day, workflow, profile) => data.profiles.find((p) => p.day === day && p.workflow === workflow && p.profile === profile);

test('runs by recorded profile: separate profiles by UTC day and workflow, legacy and conflicting evidence as unknown', async () => {
  const { formatReport } = await import('../src/runs.mjs');
  const j = profiled();
  j.add('a1', 'hornbook-task', 'passed', 'sub', measured(100, 2));
  j.add('a2', 'hornbook-task', 'passed', 'sub', measured(200, 1.5));
  j.add('b1', 'hornbook-task', 'blocked', 'work', measured(40, 0.5));
  j.add('l1', 'hornbook-task', 'passed', null, measured(60, 1));
  j.add('g1', 'hornbook-groom', 'passed', 'sub', {}, '2026-11-06');
  // Host launch evidence and the record disagree: the run is unknown, never one of the two.
  j.add('x1', 'hornbook-task', 'passed', 'sub', measured(10, 1));
  j.lines.push(JSON.stringify({ run: 'x1', profile: { id: 'work' } }));
  // Evidence only in the host launch line counts for its full run id; another run's prefix does not.
  j.add('h1', 'hornbook-task', 'passed', null, measured(20, 1));
  j.lines.push(JSON.stringify({ run: 'h1', profile: { id: 'work' } }), JSON.stringify({ run: 'h', profile: { id: 'sub' } }));
  const data = await j.report();
  assert.deepEqual(data.profiles.map((p) => [p.day, p.workflow, p.profile, p.runs]), [
    ['2026-11-06', 'hornbook-groom', 'sub', 1],
    ['2026-11-07', 'hornbook-task', 'sub', 2],
    ['2026-11-07', 'hornbook-task', 'unknown', 2],
    ['2026-11-07', 'hornbook-task', 'work', 2],
  ]);
  const sub = rowOf(data, '2026-11-07', 'hornbook-task', 'sub');
  assert.equal(sub.passed, 2); assert.deepEqual(sub.usd, { value: 3.5, count: 2 }); assert.deepEqual(sub.input, { value: 300, count: 2 });
  assert.deepEqual(sub.cached, { value: 75, count: 2 }); assert.deepEqual(sub.nonCached, { value: 225, count: 2 }); assert.deepEqual(sub.output, { value: 30, count: 2 });
  assert.deepEqual(rowOf(data, '2026-11-07', 'hornbook-task', 'unknown').input, { value: 70, count: 2 });
  const work = rowOf(data, '2026-11-07', 'hornbook-task', 'work');
  assert.equal(work.passed, 1); assert.deepEqual(work.input, { value: 60, count: 2 });
  // The earlier tables keep their totals and coverage: every run is still in them once.
  assert.equal(data.rows.find((r) => r.workflow === 'hornbook-task').runs, 6);
  const text = formatReport(data).split('\n');
  assert.equal(text.filter((l) => l === PROFILES).length, 1);
  const at = text.indexOf(PROFILES);
  assert.ok(at > text.indexOf('Release | Passed | Probe blocks | Other'));
  assert.equal(text[at + 1], '2026-11-06 | hornbook-groom | sub | 1 | 1 | – | – | – | – | – | –');
  assert.equal(text.length, at + 5);
});

test('runs by recorded profile: a handoff successor shows alone until its source is report eligible, then each run once under its own profile', async () => {
  const j = profiled();
  // The source's verdict line is not written yet: only the successor is a report row.
  j.records.set('src', { workflow: 'hornbook-task', startedAt: '2026-11-07T07:00:00Z', profile: { id: 'sub' }, ...measured(100, 2) });
  j.add('succ', 'hornbook-task', 'passed', 'work', { ...measured(300, 1), continuation: { mode: 'handoff', sourceRun: 'src' } });
  let data = await j.report();
  assert.deepEqual(data.profiles.map((p) => [p.profile, p.runs]), [['work', 1]]);
  assert.equal(data.notReported, 0);
  // Once the source has its verdict line and its record, each end counts independently, once.
  j.lines.unshift(JSON.stringify({ run: 'src', workflow: 'hornbook-task', verdict: 'paused' }));
  data = await j.report();
  assert.deepEqual(data.profiles.map((p) => [p.profile, p.runs, p.input.value, p.usd.value]), [['sub', 1, 100, 2], ['work', 1, 300, 1]]);
  assert.equal(data.rows[0].runs, 2); assert.equal(data.rows[0].input.value, 400);
});

test('runs by recorded profile: a record naming another run, or no string, is only not reported with no measurements', async () => {
  const { formatReport } = await import('../src/runs.mjs');
  const j = profiled();
  j.add('b', 'hornbook-task', 'passed', 'sub', { run: 'b', ...measured(100, 3) });
  // Journal ids A and C both read B's record; a record whose run is not a string is no record of that run either.
  j.lines.push(JSON.stringify({ run: 'A', workflow: 'hornbook-task', verdict: 'passed' }), JSON.stringify({ run: 'C', workflow: 'hornbook-task', verdict: 'passed' }));
  j.records.set('A', j.records.get('b'));
  j.records.set('C', { ...j.records.get('b'), run: 7 });
  j.add('legacy', 'hornbook-task', 'passed', null, measured(60, 1));
  j.add('same', 'hornbook-task', 'passed', 'work', { run: 'same', ...measured(40, 1) });
  const data = await j.report();
  assert.equal(data.notReported, 2);
  const [row] = data.rows;
  assert.equal(row.runs, 3); assert.deepEqual(row.input, { value: 200, count: 3 }); assert.deepEqual(row.usd, { value: 5, count: 3 });
  assert.deepEqual(data.profiles.map((p) => [p.profile, p.runs, p.input.value]), [['sub', 1, 100], ['unknown', 1, 60], ['work', 1, 40]]);
  assert.equal(data.steps.reduce((sum, s) => sum + s.runs, 0), 3);
  assert.match(formatReport(data), /^Runs 2026-11-05 to 2026-11-07 UTC; 2 not reported;/);
});

test('runs by recorded profile: a journal alias of another run record on disk is counted only as not reported', async () => {
  const { report } = await import('../src/runs.mjs');
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'runs-alias-'));
  try {
    fs.mkdirSync(path.join(dir, '.harness')); fs.mkdirSync(path.join(dir, 'b'));
    fs.writeFileSync(path.join(dir, 'b', 'run-record.json'), JSON.stringify({ run: 'b', workflow: 'hornbook-task', startedAt: '2026-11-07T08:00:00Z', profile: { id: 'sub' }, costUsd: 3, tokens: { run: { input: 100, cacheRead: 0, output: 10 } } }));
    fs.writeFileSync(path.join(dir, '.harness/runs.jsonl'), ['b', 'a'].map((run) => JSON.stringify({ run, workflow: 'hornbook-task', verdict: 'passed', artifacts: path.join(dir, 'b') })).join('\n'));
    const data = report(dir, { end: '2026-11-07', days: '1' });
    assert.equal(data.notReported, 1);
    assert.deepEqual([data.rows[0].runs, data.rows[0].input.value, data.rows[0].usd.value], [1, 100, 3]);
    assert.deepEqual(data.profiles.map((p) => [p.profile, p.runs, p.input.value]), [['sub', 1, 100]]);
  } finally { removeFolder(dir); }
});

// DH-1908: a run that waited days for a usage limit to reset counts only its working time.
const QUOTA_RUN = {
  workflow: 'hornbook-task', startedAt: '2026-11-07T00:00:00Z', completedAt: '2026-11-10T00:02:00Z',
  quotaStops: [{ state: 'paused', pause: { waitingSince: '2026-11-07T00:05:00Z', resumeAt: '2026-11-09T23:59:00Z' } }],
  stepTimings: [{ node: 'implement', startedAt: '2026-11-07T00:00:00Z', durationMs: 300000, state: 'completed' }, { node: 'review-r1', startedAt: '2026-11-10T00:00:00Z', durationMs: 120000, state: 'completed' }],
};
const quotaRow = async (record) => {
  const { calculateReport } = await import('../src/runs.mjs');
  const content = JSON.stringify({ run: 'q', workflow: 'hornbook-task', verdict: 'passed' });
  return calculateReport(content, new Map([['q', record]]), { days: '1', end: '2026-11-07' }).rows.find((r) => r.workflow === 'hornbook-task');
};

test('hb runs report leaves a recorded usage-limit wait out of wall time', async () => {
  assert.deepEqual((await quotaRow(QUOTA_RUN)).wallMs, { value: 420000, count: 1 });
});

test('a failed-state stop and a run without stops keep their full wall time', async () => {
  const failed = { ...QUOTA_RUN, quotaStops: [{ state: 'failed', pause: null }] };
  assert.deepEqual((await quotaRow(failed)).wallMs, { value: 259320000, count: 1 });
  const { quotaStops, ...none } = QUOTA_RUN;
  assert.deepEqual((await quotaRow(none)).wallMs, { value: 259320000, count: 1 });
});

// DH-3102: 605 minutes from start to end, 536 of them with the computer asleep.
const SLEEP_RUN = { workflow: 'hornbook-task', startedAt: '2026-11-07T11:30:00Z', completedAt: '2026-11-07T21:35:00Z',
  sleeps: [{ start: '2026-11-07T11:58:00Z', end: '2026-11-07T20:54:00Z' }] };

test('hb runs report leaves recorded sleep out of wall time, each hour once beside a usage-limit wait', async () => {
  assert.deepEqual((await quotaRow(SLEEP_RUN)).wallMs, { value: 4140000, count: 1 });
  const waited = { ...SLEEP_RUN, quotaStops: [{ state: 'paused', pause: { waitingSince: '2026-11-07T12:58:00Z', resumeAt: '2026-11-07T21:04:00Z' } }] };
  assert.deepEqual((await quotaRow(waited)).wallMs, { value: 3540000, count: 1 });
});

test('hb runs report keeps the wall time of a run whose sleep is not known, and says for how many runs that is', async () => {
  const { calculateReport, formatReport } = await import('../src/runs.mjs');
  const { sleeps, ...unknown } = SLEEP_RUN;
  const report = (record) => calculateReport(JSON.stringify({ run: 'q', workflow: 'hornbook-task', verdict: 'passed' }), new Map([['q', record]]), { days: '1', end: '2026-11-07' });
  for (const [record, count] of [[unknown, 1], [{ ...unknown, sleeps: [] }, 0]]) {
    const data = report(record);
    assert.deepEqual(data.rows[0].wallMs, { value: 36300000, count: 1 });
    assert.equal(data.sleepUnknown, count);
    assert.equal(/^Sleep not known for 1 of 1 runs/m.test(formatReport(data)), count === 1);
  }
});

// DH-2897: a run record keeps 1,000 characters of a step's error, enough for the cause at its end (the record hb writes is
// checked in test/run-settled-check.test.mjs), and the report reads such a record as it reads an older one.
test('a new run record keeps 1,000 characters of an error of 1,200, and hb runs report reads it as before', async () => {
  const { nodeErrorsOf } = await import('../src/run-verify.mjs');
  const { calculateReport } = await import('../src/runs.mjs');
  const said = 'the lock file names a package nobody installed; '.repeat(25).slice(0, 1200);
  const nodeErrors = nodeErrorsOf?.([{ nodeId: 'verify', state: 'failed', error: said }, { nodeId: 'implement', state: 'completed', error: 'no failure' }]);
  assert.deepEqual(nodeErrors, { verify: said.slice(0, 1000) });
  const report = (errors) => calculateReport(JSON.stringify({ run: 'r', workflow: 'hornbook-task', verdict: 'blocked' }),
    new Map([['r', { ...QUOTA_RUN, nodes: { verify: 'failed' }, nodeErrors: errors }]]), { days: '1', end: '2026-11-07' });
  assert.equal(report(nodeErrors).releases[0].builds, 1);
  assert.deepEqual(report(nodeErrors), report({ verify: said.slice(0, 300) }));
});
