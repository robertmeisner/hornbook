// DH-1458: hornbook-retro's evidence step on a fixture journal and ledger over two periods, and its shape gate.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { evidence as buildEvidence, periodEvidence, periods } from '../components/workflows/.shared/retro-evidence.mjs';

const root = path.resolve(import.meta.dirname, '..');
const SCRIPT = path.join(root, 'components/workflows/.shared/retro-evidence.mjs');
const STUB = path.join(root, 'test/retro-hb-stub.mjs');
const write = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value)); };
const script = (args, { env = {}, input, cwd = TEST_TMP } = {}) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd, input, encoding: 'utf8', env: { ...process.env, ...env }, windowsHide: true });

// The period ending 2026-11-14 and the week before it.
const CUR = { since: '2026-11-08T00:00:00.000Z', until: '2026-11-15T00:00:00.000Z' };
const PREV = { since: '2026-11-01T00:00:00.000Z', until: '2026-11-08T00:00:00.000Z' };

// A project whose run journal holds runs in both periods and one before them, plus `more` runs: [id, workflow, startedAt, verdict, record fields].
function journal(more = []) {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'retro-project-'));
  const state = path.join(project, '.hornbook');
  write(path.join(state, 'active.json'), { release: 'rel-1', history: [] });
  const rows = [];
  const run = (id, workflow, task, startedAt, verdict, usd, fields = {}) => {
    const artifacts = path.join(project, 'artifacts', id);
    const completedAt = new Date(Date.parse(startedAt) + 600000).toISOString();
    write(path.join(artifacts, 'run-record.json'), { run: id, workflow, task, startedAt, completedAt, verdict, costUsd: usd, ...fields });
    rows.push(JSON.stringify({ run: id, workflow, task, artifacts, verdict }));
  };
  run('r1', 'hornbook-task', 'DH-1', '2026-11-09T10:00:00Z', 'blocked', 1);
  run('r2', 'hornbook-task', 'DH-1', '2026-11-10T10:00:00Z', 'passed', 2);
  run('r3', 'hornbook-groom', 'DH-2', '2026-11-11T10:00:00Z', 'passed', 0.5);
  run('r4', 'hornbook-conflict', 'DH-3', '2026-11-14T23:00:00Z', 'passed', 0.25);
  run('p1', 'hornbook-task', 'DH-4', '2026-11-02T10:00:00Z', 'passed', 3);
  run('p2', 'hornbook-task', 'DH-5', '2026-11-07T23:59:00Z', 'blocked', 1);
  run('old', 'hornbook-task', 'DH-9', '2026-10-20T10:00:00Z', 'passed', 9);
  for (const [id, workflow, startedAt, verdict, fields] of more) run(id, workflow, null, startedAt, verdict, 0, fields);
  write(path.join(state, 'runs.jsonl'), `${rows.join('\n')}\n`);
  return project;
}

// hb metrics' rows come one per model cohort and task size; the script sums a measure's rows with the same dimensions.
const row = (measureId, value, dimensions = {}, extra = {}) => ({ measureId, dimensions, value, sampleSize: value ?? 0, cohort: 'a', ...extra });
const ledger = {
  metrics: {
    schemaVersion: 2,
    projects: [{
      project: 'fixture',
      // DH-1921: the activations of both periods, oldest first; rel-3 starts the current period on its first instant and is rolled back to later.
      releases: [
        { release: 'rel-2', at: '2026-11-03T12:00:00.000Z' }, { release: 'rel-3', at: CUR.since },
        { release: 'rel-4', at: '2026-11-11T12:00:00.000Z' }, { release: 'rel-3', at: '2026-11-12T12:00:00.000Z' },
      ],
      current: { ...CUR, rows: [
        row('flow.throughput', 2, {}, { size: 'M', sourceCoverage: 'complete' }), row('flow.throughput', 1, {}, { size: 'S', cohort: 'b', sourceCoverage: 'partial' }),
        row('quality.owner_rejections', 1),
        row('reliability.incidents', 1, { outcome: 'failed' }), row('reliability.incidents', 1, { outcome: 'paused' }, { sourceCoverage: 'complete' }), row('reliability.incidents', null, { outcome: 'stopped' }),
        row('reliability.incidents', 1, { outcome: 'stopped' }, { cohort: 'b' }),
        row('reliability.causes', 1, { cause: 'coordinator-stop' }),
        row('quality.recheck_receipts', 2), row('quality.recheck_receipts', 5, { release: 'rel-1' }),
        row('flow.human_decision_wait', 3600000), row('reliability.timeLost', 60000),
        row('task.usd', 3.5), row('task.usd', 0.25, {}, { cohort: 'b' }),
        row('task.usd', 3, { task: 'DH-1' }, { sampleSize: 2 }), row('task.usd', 0.5, { task: 'DH-2' }, { sampleSize: 1 }),
        row('task.usd', 0.25, { task: 'DH-3' }, { sampleSize: 1, cohort: 'b' }),
      ] },
      previous: { ...PREV, rows: [
        row('flow.throughput', 1), row('quality.owner_rejections', 0),
        row('reliability.incidents', 1, { outcome: 'failed' }), row('reliability.incidents', null, { outcome: 'paused' }, { sourceCoverage: 'unavailable' }), row('reliability.incidents', null, { outcome: 'stopped' }),
        row('reliability.causes', null, { cause: 'coordinator-stop' }),
        row('quality.recheck_receipts', 0), row('flow.human_decision_wait', 0), row('reliability.timeLost', null),
        row('task.usd', 4), row('task.usd', 3, { task: 'DH-4' }, { sampleSize: 1 }), row('task.usd', 1, { task: 'DH-5' }, { sampleSize: 1 }),
      ] },
    }],
  },
  tasks: { tasks: [
    { id: 'DH-1', stage: 'IMPLEMENTING', condition: null },
    { id: 'DH-6', stage: 'REFINING', condition: 'PAUSED' },
    { id: 'DH-7', stage: 'REVIEW', condition: null },
    // DH-1490: a parent's stage follows its children and it is never worked, so it is not stalled.
    { id: 'DH-10', stage: 'IMPLEMENTING', condition: null, children: ['DH-11'] },
    { id: 'DH-11', stage: 'READY', condition: null, parent: 'DH-10' },
    { id: 'DH-8', stage: 'DONE', condition: null },
    // DH-3102: a pause left on a finished task holds nothing back any more.
    { id: 'DH-12', stage: 'DONE', condition: 'PAUSED' },
    { id: 'DH-13', stage: 'CLOSED', condition: 'PAUSED' },
  ] },
  // DH-1917: hb task history rows, ledger-wide; gather keeps owner rejections dated in each period and the latest pause of a paused task.
  history: { history: [
    { task: 'DH-9', type: 'owner-decision', outcome: 'reject', at: '2026-10-20T09:00:00.000Z', reason: 'too old', returnTo: 'VERIFY' },
    { task: 'DH-4', type: 'owner-decision', outcome: 'reject', at: '2026-11-03T09:00:00.000Z', reason: 'wrong outcome', returnTo: 'REFINING' },
    { task: 'DH-6', type: 'checkpoint', outcome: null, at: '2026-11-05T09:00:00.000Z', reason: 'first hold' },
    { task: 'DH-6', type: 'resume', outcome: null, at: '2026-11-06T09:00:00.000Z' },
    { task: 'DH-2', type: 'owner-decision', outcome: 'reject', at: '2026-11-10T09:00:00.000Z', reason: 'missing docs', returnTo: 'IMPLEMENTING' },
    // DH-3143: the same task sent back again is one rejected task and a second entry of the list.
    { task: 'DH-2', type: 'owner-decision', outcome: 'reject', at: '2026-11-11T08:00:00.000Z', reason: 'docs still wrong', returnTo: 'IMPLEMENTING' },
    { task: 'DH-8', type: 'owner-decision', outcome: 'accept', at: '2026-11-11T09:00:00.000Z' },
    { task: 'DH-6', type: 'checkpoint', outcome: null, at: '2026-11-12T09:00:00.000Z', reason: 'waiting on the owner' },
  ] },
};

function gather(fixture = ledger, extra = [], more = []) {
  const project = journal(more);
  const out = fs.mkdtempSync(path.join(TEST_TMP, 'retro-out-'));
  const log = path.join(out, 'hb-calls.jsonl');
  write(path.join(out, 'fixture.json'), fixture);
  const r = script(['gather', out, '--end', '2026-11-14', '--days', '7', '--project', project, ...extra],
    { env: { HB_CLI: STUB, RETRO_STUB_LOG: log, RETRO_STUB_FIXTURE: path.join(out, 'fixture.json') } });
  const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
  const evidence = fs.existsSync(path.join(out, 'evidence.json')) ? JSON.parse(fs.readFileSync(path.join(out, 'evidence.json'), 'utf8')) : null;
  return { r, out, project, calls, evidence };
}

test('gather writes the counts of both periods from the journal and the ledger, through read-only hb commands', () => {
  const { r, project, calls, evidence } = gather();
  assert.equal(r.status, 0, r.stderr);
  assert.ok(evidence, 'evidence.json written');
  const [cur, prev] = [evidence.current, evidence.previous];
  assert.deepEqual([cur.since, cur.until, prev.since, prev.until], [CUR.since, CUR.until, PREV.since, PREV.until]);

  assert.deepEqual(cur.tasks, { accepted: 3, rejected: 1, paused: 1, stalled: 1 });
  assert.deepEqual(prev.tasks, { accepted: 1, rejected: 0, paused: null, stalled: null });
  assert.deepEqual([cur.runs.total, cur.runs.passed, cur.runs.failed, cur.runs.repeated], [4, 3, 1, 1]);
  assert.deepEqual([prev.runs.total, prev.runs.passed, prev.runs.failed, prev.runs.repeated], [2, 1, 1, 0]);
  assert.deepEqual(cur.runs.mostRuns[0], { task: 'DH-1', runs: 2, usd: 3 });
  assert.deepEqual(cur.needsCoordinator, { decisionWaitMs: 3600000, coordinatorStops: 1 });
  assert.deepEqual(prev.needsCoordinator, { decisionWaitMs: 0, coordinatorStops: null });
  assert.deepEqual([cur.rechecks, prev.rechecks], [2, 0], 'a per-release row is not added to the total');
  assert.deepEqual([cur.conflictRepairs, prev.conflictRepairs], [1, 0]);
  assert.deepEqual([cur.time.timeLostMs, prev.time.timeLostMs], [60000, null]);
  assert.deepEqual([cur.cost.usd, prev.cost.usd], [3.75, 4]);
  assert.deepEqual(cur.runs.byWorkflow.map((w) => [w.workflow, w.runs, w.passed, w.usd]).sort(),
    [['hornbook-conflict', 1, 1, 0.25], ['hornbook-groom', 1, 1, 0.5], ['hornbook-task', 2, 1, 3]]);
  assert.deepEqual(evidence.now, { pausedTasks: [{ task: 'DH-6', reason: 'waiting on the owner', since: '2026-11-12T09:00:00.000Z' }], stalledNow: ['DH-7'] }, 'the parent DH-10 is not stalled');
  assert.deepEqual(cur.rejectedTasks, [{ task: 'DH-2', at: '2026-11-10T09:00:00.000Z', reason: 'missing docs', returnTo: 'IMPLEMENTING' },
    { task: 'DH-2', at: '2026-11-11T08:00:00.000Z', reason: 'docs still wrong', returnTo: 'IMPLEMENTING' }], 'every rejection is listed, while tasks.rejected counts the task once');
  assert.deepEqual(prev.rejectedTasks, [{ task: 'DH-4', at: '2026-11-03T09:00:00.000Z', reason: 'wrong outcome', returnTo: 'REFINING' }]);
  assert.ok(Object.values(evidence.sources).every((s) => s.read), JSON.stringify(evidence.sources));

  // Only read commands, each on the named project, as JSON.
  assert.deepEqual(calls.map((c) => c.slice(0, c[0] === 'task' ? 2 : 1).join(' ')).sort(), ['metrics', 'runs', 'runs', 'task history', 'task list']);
  for (const c of calls) assert.deepEqual(c.slice(-3), ['--json', '--project', project]);
  assert.deepEqual(calls.find((c) => c[0] === 'metrics').slice(1, 5), ['--since', CUR.since, '--until', CUR.until]);
  assert.deepEqual(calls.filter((c) => c[0] === 'runs').map((c) => c.slice(2, 6)), [['--days', '7', '--end', '2026-11-14'], ['--days', '7', '--end', '2026-11-07']]);
});

test('each period says how complete each hb metrics count is, and the definitions say what paused and the decision wait count (DH-1490)', () => {
  const { r, evidence } = gather();
  assert.equal(r.status, 0, r.stderr);
  const [cur, prev] = [evidence.current, evidence.previous];
  assert.deepEqual([prev.tasks.paused, cur.tasks.paused], [null, 1]);
  assert.deepEqual([prev.coverage?.paused, cur.coverage?.paused], ['unavailable', 'complete']);
  assert.equal(cur.coverage.accepted, 'partial', 'a sum of rows is as complete as its least complete row');
  const empty = gather({ ...ledger, metrics: { schemaVersion: 2, projects: [{ project: 'fixture', current: { ...CUR, rows: [] }, previous: { ...PREV, rows: [] } }] } }).evidence;
  assert.equal(empty.current.coverage.decisionWaitMs, 'unavailable', 'a measure with no row is unavailable');
  assert.match(evidence.definitions.paused, /run pauses/);
  assert.match(evidence.definitions.paused, /now\.pausedTasks/);
  assert.match(evidence.definitions.needsCoordinator, /person alone holds/);
});

test('a count summed from a partial row with a value and an empty unavailable cohort row is partial, not unavailable (DH-1917)', () => {
  const rows = [row('reliability.timeLost', 60000, {}, { sourceCoverage: 'partial' }), row('reliability.timeLost', null, {}, { cohort: 'b', sourceCoverage: 'unavailable' })];
  const { r, evidence } = gather({ ...ledger, metrics: { schemaVersion: 2, projects: [{ project: 'fixture', current: { ...CUR, rows }, previous: { ...PREV, rows: [] } }] } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(evidence.current.time.timeLostMs, 60000);
  assert.equal(evidence.current.coverage.timeLostMs, 'partial');
  assert.equal(evidence.previous.coverage.timeLostMs, 'unavailable');
});

test('a self-test run blocked as designed is a probe block, not a failed run; any other self-test block still fails (DH-1662)', () => {
  const gates = (extra = {}) => ({ provenance: 'completed', 'required-check': 'failed', 'verdict-gate': 'skipped', 'final-gate': 'skipped', ...extra });
  const only = ['gate required-check is failed', 'gate final-gate is skipped'];
  const { r, evidence } = gather(ledger, [], [
    ['probe', 'hornbook-selftest', '2026-11-12T10:00:00Z', 'blocked', { gates: gates(), problems: only }],
    ['no-provenance', 'hornbook-selftest', '2026-11-13T10:00:00Z', 'blocked', { gates: gates({ provenance: 'failed' }), problems: ['gate provenance is failed', ...only] }],
  ]);
  assert.equal(r.status, 0, r.stderr);
  const { runs } = evidence.current;
  assert.deepEqual([runs.total, runs.passed, runs.probeBlocks, runs.failed], [6, 3, 1, 2], 'the designed stop leaves failed; the provenance failure stays in it');
  assert.equal(runs.failed, runs.total - runs.passed - runs.probeBlocks);
  const selftest = runs.byWorkflow.find((w) => w.workflow === 'hornbook-selftest');
  assert.deepEqual([selftest.runs, selftest.passed, selftest.probeBlocks], [2, 0, 1]);
  assert.ok(runs.byWorkflow.filter((w) => w.workflow !== 'hornbook-selftest').every((w) => !('probeBlocks' in w)), 'other workflows are unchanged');
  assert.deepEqual([evidence.previous.runs.probeBlocks, evidence.previous.runs.failed], [0, 1]);
  assert.match(evidence.definitions.failed, /probe block/);
  assert.match(evidence.definitions.probeBlocks, /blocked as designed.*hb runs report/, 'says what a probe block is and where the count comes from');
});

// DH-1921: conflict runs on releases activated in each period, on rel-1 (activated before both) and, from the base journal, r4 with no release.
const CONFLICTS = [
  ['c1', 'hornbook-conflict', '2026-11-09T10:00:00Z', 'passed', { provenance: { release: 'rel-3' } }],
  ['c2', 'hornbook-conflict', '2026-11-12T13:00:00Z', 'blocked', { provenance: { release: 'rel-3' } }],
  ['c3', 'hornbook-conflict', '2026-11-13T10:00:00Z', 'passed', { provenance: { release: 'rel-4' } }],
  ['c4', 'hornbook-conflict', '2026-11-10T10:00:00Z', 'passed', { provenance: { release: 'rel-1' } }],
  ['c5', 'hornbook-conflict', '2026-11-04T10:00:00Z', 'passed', { provenance: { release: 'rel-2' } }],
  ['c6', 'hornbook-conflict', '2026-11-05T10:00:00Z', 'passed', { provenance: { release: 'rel-1' } }],
];

test('each period lists its release activations with the conflict repairs started on each, and the rest on other releases (DH-1921)', () => {
  const { r, evidence } = gather(ledger, [], CONFLICTS);
  assert.equal(r.status, 0, r.stderr);
  const [cur, prev] = [evidence.current, evidence.previous];
  // A release activated twice in one period keeps both entries; its repairs count once, on the first.
  assert.deepEqual(cur.releases, [
    { release: 'rel-3', at: CUR.since, conflictRepairs: 2 }, { release: 'rel-4', at: '2026-11-11T12:00:00.000Z', conflictRepairs: 1 },
    { release: 'rel-3', at: '2026-11-12T12:00:00.000Z', conflictRepairs: 0 },
  ]);
  assert.deepEqual(prev.releases, [{ release: 'rel-2', at: '2026-11-03T12:00:00.000Z', conflictRepairs: 1 }]);
  assert.deepEqual([cur.conflictRepairsOnOtherReleases, prev.conflictRepairsOnOtherReleases], [2, 1], 'rel-1 and (unrecorded) are other releases');
  for (const p of [cur, prev]) assert.equal(p.releases.reduce((a, x) => a + x.conflictRepairs, 0) + p.conflictRepairsOnOtherReleases, p.conflictRepairs);
  assert.deepEqual([cur.conflictRepairs, prev.conflictRepairs], [5, 2]);
  assert.match(evidence.definitions.releases, /activation/);
  assert.match(evidence.definitions.conflictRepairsOnOtherReleases, /not activated in the period/);
});

test('an unread hb metrics leaves the activations unknown, and an unread runs report the conflict counts (DH-1921)', () => {
  const noMetrics = gather({ ...ledger, metrics: null }, [], CONFLICTS).evidence;
  assert.equal(noMetrics.sources.metrics.read, false);
  for (const p of [noMetrics.current, noMetrics.previous]) assert.deepEqual([p.releases, p.conflictRepairsOnOtherReleases], [null, null]);

  const out = buildEvidence(periods('2026-11-14', 7), { metrics: ledger.metrics, reports: { current: null, previous: null }, tasks: ledger.tasks, history: ledger.history }, {});
  assert.deepEqual(out.current.releases.map((x) => [x.release, x.conflictRepairs]), [['rel-3', null], ['rel-4', null], ['rel-3', null]]);
  assert.deepEqual(out.previous.releases, [{ release: 'rel-2', at: '2026-11-03T12:00:00.000Z', conflictRepairs: null }]);
  assert.deepEqual([out.current.conflictRepairsOnOtherReleases, out.previous.conflictRepairsOnOtherReleases, out.current.conflictRepairs], [null, null, null]);
});

test('the metrics arguments gather passes are ones hb metrics accepts', () => {
  const { calls, project } = gather();
  const metrics = calls.find((c) => c[0] === 'metrics');
  const r = spawnSync(process.execPath, [path.join(root, 'bin/hb.mjs'), ...metrics], { encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.projects[0].current.since, CUR.since);
  assert.ok(fs.existsSync(project));
});

test('a source hb cannot read is named and leaves its fields empty; the step still writes evidence.json', () => {
  const { r, evidence } = gather({ ...ledger, tasks: null });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(evidence.sources.taskList.read, false);
  assert.match(r.stdout, /not read: taskList/);
  assert.deepEqual(evidence.now, { pausedTasks: null, stalledNow: null });
  assert.equal(evidence.current.tasks.accepted, 3);

  // DH-1917: without the history the rejections are unknown and a paused task's reason and start are null.
  const noHistory = gather({ ...ledger, history: null });
  assert.equal(noHistory.r.status, 0, noHistory.r.stderr);
  assert.equal(noHistory.evidence.sources.taskHistory.read, false);
  assert.deepEqual([noHistory.evidence.current.rejectedTasks, noHistory.evidence.previous.rejectedTasks], [null, null]);
  assert.deepEqual(noHistory.evidence.now.pausedTasks, [{ task: 'DH-6', reason: null, since: null }]);
});

test('gather refuses a missing or malformed period instead of reading a clock', () => {
  for (const [extra, message] of [[[], /--end must be a UTC date/], [['--end', '2026-02-30'], /--end must be a UTC date/], [['--end', '2026-11-14', '--days', '0'], /--days must be/]]) {
    const out = fs.mkdtempSync(path.join(TEST_TMP, 'retro-bad-'));
    const r = script(['gather', out, ...extra], { env: { HB_CLI: STUB } });
    assert.equal(r.status, 1);
    assert.match(r.stderr, message);
    assert.equal(fs.existsSync(path.join(out, 'evidence.json')), false);
  }
});

const REPORT = '# Retrospective\n\n## Delivered\n\nThree tasks.\n\n## Not delivered and why\n\nDH-7 stalled in review.\n\n## Time and money\n\n3.75 USD.\n';
const PROPOSALS = [
  { kind: 'optimisation', option: 'Lower the groom draft effort', evidence: ['groom cost 0.5 USD for one run'] },
  { kind: 'task', title: 'Explain the stall of DH-7', description: 'DH-7 sat in REVIEW with no run.' },
  { kind: 'bug', title: 'Conflict runs count twice', rootCause: 'src/runs.mjs counts both rows', reproduction: 'Run hb runs report on two rows', evidence: ['run r4'], release: 'hornbook-0.12.338' },
];
// The report step's output gives every field to every item; save keeps each kind's own.
const fullItem = (p) => ({ kind: p.kind, option: '', evidence: [], title: '', description: '', rootCause: '', reproduction: '', release: '', ...p });

function saved(report, proposals) {
  const out = fs.mkdtempSync(path.join(TEST_TMP, 'retro-shape-'));
  const r = script(['save', out], { input: JSON.stringify({ report, proposals: proposals.map(fullItem) }) });
  assert.equal(r.status, 0, r.stderr);
  return { out, check: script(['check', out]) };
}

test('save writes the report and the proposals, and the shape gate passes a matching pair', () => {
  const { out, check } = saved(REPORT, PROPOSALS);
  assert.equal(check.status, 0, check.stderr);
  assert.match(check.stdout, /3 proposals match the shape/);
  assert.equal(fs.readFileSync(path.join(out, 'retro-report.md'), 'utf8'), REPORT);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, 'proposals.json'), 'utf8')), PROPOSALS);
  assert.equal(saved(REPORT, []).check.status, 0, 'a retro may propose nothing');
});

test('the shape gate refuses a bug without a reproduction and a report missing a heading, naming the missing part', () => {
  const noRepro = saved(REPORT, PROPOSALS.map((p) => (p.kind === 'bug' ? { ...p, reproduction: ' ' } : p))).check;
  assert.equal(noRepro.status, 1);
  assert.match(noRepro.stderr, /proposals\.json item 3 \(bug\) has no reproduction/);

  const noHeading = saved(REPORT.replace('## Not delivered and why', '## Other'), PROPOSALS).check;
  assert.equal(noHeading.status, 1);
  assert.match(noHeading.stderr, /retro-report\.md has no "Not delivered and why" heading/);

  const noEvidence = saved(REPORT, [{ kind: 'optimisation', option: 'x', evidence: [] }]).check;
  assert.match(noEvidence.stderr, /item 1 \(optimisation\) has no evidence/);
  const badKind = saved(REPORT, [{ kind: 'idea', title: 'x' }]).check;
  assert.match(badKind.stderr, /item 1 has kind "idea"/);

  const empty = fs.mkdtempSync(path.join(TEST_TMP, 'retro-empty-'));
  const missing = script(['check', empty]);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /retro-report\.md is missing/);
  assert.match(missing.stderr, /proposals\.json is missing/);
});

// DH-2863: the release rows also count builds from receipts, which the day rows do not, so the stops come from the day rows.
test('planned fast-lane stops are counted from the same rows as the runs they are taken from', () => {
  const report = { rows: [{ day: '2026-11-09', workflow: 'hornbook-task', runs: 5, passed: 2, fastLaneStops: 1 }], releases: [{ release: 'rel-1', fastLaneStops: 2 }] };
  const { runs } = periodEvidence(CUR, [], report);
  assert.equal(runs.fastLaneStops, 1);
  assert.equal(runs.failed, 5 - 2 - 1);
});

// DH-2939: a week whose run records are on another computer is known only by the builds the ledger's receipts hold.
test('a period without a run here but with builds on the ledger has unknown runs, and one without either has none', () => {
  const report = (builds) => ({ rows: [], releases: [], conflictsByRelease: [], receipts: { builds } });
  const activations = [{ release: 'rel-1', at: '2026-11-09T10:00:00Z' }];
  const rows = [...['paused', 'stopped'].map((outcome) => row('reliability.incidents', 0, { outcome }, { sourceCoverage: 'complete' })),
    row('reliability.causes', 0, { cause: 'coordinator-stop' }, { sourceCoverage: 'complete' }), row('reliability.timeLost', 0, {}, { sourceCoverage: 'complete' }),
    row('flow.throughput', 3, {}, { sourceCoverage: 'complete' })];
  const of = (builds, measured = rows) => periodEvidence(CUR, measured, report(builds), null, activations);
  const counts = ({ runs, conflictRepairs, conflictRepairsOnOtherReleases, releases }) => [runs.total, runs.passed, runs.failed, runs.probeBlocks, runs.fastLaneStops,
    runs.repeated, conflictRepairs, conflictRepairsOnOtherReleases, releases[0].conflictRepairs];
  const stops = ({ tasks, needsCoordinator, time, coverage }) => [tasks.paused, tasks.stalled, needsCoordinator.coordinatorStops, time.timeLostMs, coverage.paused, coverage.coordinatorStops];
  const elsewhere = of(472), nothing = of(0);
  assert.deepEqual(counts(elsewhere), Array(9).fill(null));
  assert.equal(elsewhere.runs.buildsFromReceipts, 472);
  assert.deepEqual(stops(elsewhere), [null, null, null, null, 'unavailable', 'unavailable']);
  assert.equal(elsewhere.tasks.accepted, 3, 'what the ledger counts stays');
  assert.deepEqual(counts(nothing), Array(9).fill(0));
  assert.equal(nothing.runs.buildsFromReceipts, 0);
  assert.deepEqual(stops(nothing), [0, 0, 0, 0, 'complete', 'complete']);
  // An interruption the journal does hold is still told.
  assert.equal(of(472, [row('reliability.incidents', 2, { outcome: 'paused' })]).tasks.paused, 2);

  // DH-3016: one run read here beside 441 builds known only from receipts is a part of the week, and unread receipts leave open whether it is the whole.
  const marks = (receipts, measured = [...rows, row('task.usd', 2, {}, { sampleSize: 1, sourceCoverage: 'complete' })]) => {
    const p = periodEvidence(CUR, measured, { rows: [{ day: '2026-11-09', workflow: 'hornbook-task', runs: 1, passed: 1 }], releases: [], conflictsByRelease: [], receipts }, null, activations);
    assert.equal(p.runs.total, 1);
    return ['runs', 'paused', 'stalled', 'coordinatorStops', 'timeLostMs', 'usd', 'accepted'].map((name) => p.coverage[name]);
  };
  assert.deepEqual(marks({ builds: 441 }), [...Array(6).fill('partial'), 'complete'], 'what the ledger counts stays complete');
  assert.deepEqual(marks({ builds: 441 }, []), ['partial', ...Array(6).fill('unavailable')], 'an unknown count does not become a partial one');
  assert.deepEqual(marks({ builds: 0 }), Array(7).fill('complete'));
  for (const unread of [{ builds: 0, unavailable: 'ledger not read' }, undefined]) assert.deepEqual(marks(unread), ['partial', ...Array(6).fill('complete')]);
  assert.equal(elsewhere.coverage.runs, 'unavailable');
});

// DH-3016: a cost and a number of repeats stand beside the runs they cover and the ones they leave out.
test('the cost and the repeated runs say how many runs they cover and leave out, or that nobody knows', () => {
  const priced = [row('task.usd', 6, {}, { sampleSize: 3, eligibleCount: null, sourceCoverage: 'partial' }), row('task.usd', 1, {}, { cohort: 'b', sampleSize: 1 }),
    row('task.usd', 5, { task: 'DH-1' }, { sampleSize: 2, eligibleCount: null }), row('task.usd', 1, { task: 'DH-2' }, { cohort: 'b', sampleSize: 1 }), row('task.usd', 1, { task: null }, { sampleSize: 1 })];
  const of = (receipts, measured = priced, days = [['hornbook-task', 5], ['hornbook-groom', 2]]) => {
    const report = receipts && { rows: days.map(([workflow, runs]) => ({ day: '2026-11-09', workflow, runs, passed: runs, usd: { value: 4, count: runs - 1 } })), receipts };
    const { cost, runs } = periodEvidence(CUR, measured, report);
    return [cost.usd, cost.runsCovered, cost.runsLeftOut, runs.repeated, runs.repeatedRunsCovered, runs.repeatedRunsLeftOut];
  };
  // Seven runs are read here: four have a price, three of them a task; ten more builds are known only from receipts.
  assert.deepEqual(of({ builds: 10 }), [7, 4, 13, 1, 3, 14]);
  assert.deepEqual(of({ builds: 0 }), [7, 4, 3, 1, 3, 4]);
  assert.deepEqual(of({ builds: 0, unavailable: 'ledger not read' }), [7, 4, null, 1, 3, null], 'unread receipts');
  assert.deepEqual(of(null), [7, 4, null, 1, 3, null], 'an unread runs report');
  assert.deepEqual(of({ builds: 10 }, []), [8, 5, 12, null, null, null], 'without hb metrics the cost is the one of the runs report');
  assert.deepEqual(of({ builds: 10 }, priced, []), [7, 4, null, null, null, null], 'no run of the period is recorded here');

  // DH-3143: two builds of one task on a subscription without prices repeat the work all the same; only the cost leaves them out.
  const builds = (sampleSize, eligibleCount) => {
    const value = sampleSize ? 2 : null, extra = { sampleSize, eligibleCount, sourceCoverage: sampleSize ? 'partial' : 'unavailable' };
    const { cost, runs, coverage } = periodEvidence(CUR, [row('task.usd', value, {}, extra), row('task.usd', value, { task: 'DH-1' }, extra)],
      { rows: [{ day: '2026-11-09', workflow: 'hornbook-task', runs: 2, passed: 2, usd: { value, count: sampleSize } }], receipts: { builds: 0 } });
    return [cost.usd, cost.runsCovered, cost.runsLeftOut, runs.repeated, runs.repeatedRunsCovered, runs.repeatedRunsLeftOut, runs.mostRuns[0].runs, coverage.runs];
  };
  assert.deepEqual(builds(0, 2), [null, 0, 2, 1, 2, 0, 2, 'complete']);
  assert.deepEqual(builds(1, 2), [2, 1, 1, 1, 2, 0, 2, 'complete'], 'one of the two has a price');
  assert.deepEqual(builds(1, null), [2, 1, 1, 0, 1, 1, 1, 'partial'], 'where hb metrics does not know all runs, those with a price are a part');
});
