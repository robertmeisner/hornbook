import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { formatMetrics, metricsReport, metricWindows, readMetricSources } from '../src/metrics.mjs';
import { TEST_TMP } from './temp-root.mjs';

const workflow = 'hornbook-task';
// The selected window is 2026-11-02 UTC; the preceding one is 2026-11-01.
const windows = metricWindows({ since: '2026-11-02', until: '2026-11-03' });
const at = (time, day = '02') => `2026-11-${day}T${time}:00.000Z`;

function fixture(name, { journal = true } = {}) {
  const project = path.join(TEST_TMP, name);
  const state = path.join(project, '.hornbook');
  fs.mkdirSync(state, { recursive: true });
  const file = path.join(state, 'runs.jsonl');
  if (journal) fs.writeFileSync(file, '');
  const append = (...rows) => { for (const row of rows) fs.appendFileSync(file, `${JSON.stringify({ workflow, ...row })}\n`); };
  const record = (run, value) => {
    const artifacts = path.join(TEST_TMP, `${name}-${run}`);
    fs.mkdirSync(artifacts, { recursive: true });
    fs.writeFileSync(path.join(artifacts, 'run-record.json'), JSON.stringify({ run, workflow, ...value }));
    return artifacts;
  };
  return { project, append, record };
}
const report = (...projects) => metricsReport(projects.map(project => ({ project, sources: readMetricSources(project) })), windows);
const series = (window, id, key) => Object.fromEntries(window.rows.filter(row => row.measureId === id)
  .map(row => [row.dimensions[key] ?? 'total', row.value]));
const incidents = window => series(window, 'reliability.incidents', 'outcome');
const row = (window, id) => window.rows.find(r => r.measureId === id && !Object.keys(r.dimensions).length);

test('attempts fixture counts each failed attempt, pause and stop once by its event time', () => {
  const f = fixture('attempts');
  // Run A fails, a resume is refused, a stale verdict is replayed under the new attempt, and a later resume passes.
  const a = f.record('A', { attempt: 2, startedAt: at('10:00', '01'), completedAt: at('03:00'), status: 'completed', verdict: 'passed' });
  const failed = { run: 'A', verdict: 'blocked', artifacts: a, at: at('11:00', '01'), stopped: null };
  f.append({ launch: 'a', run: 'A', at: at('10:00', '01') }, failed, failed,
    { run: 'A', recovery: 'resume', attempt: 1, state: 'starting', at: at('01:00') },
    { run: 'A', recovery: 'resume', attempt: 1, state: 'failed', error: 'refused', at: at('01:01') },
    { ...failed, attempt: 1 },
    { run: 'A', recovery: 'resume', attempt: 2, state: 'starting', at: at('02:00') },
    { launch: 'a2', run: 'A', recovery: 'resume', attempt: 2, at: at('02:00') },
    { run: 'A', verdict: 'passed', attempt: 2, artifacts: a, at: at('03:00'), stopped: null });
  // Run B pauses, its check is repeated, and it pauses again after a resume.
  const paused = { run: 'B', verdict: 'paused', at: at('05:00') };
  f.append({ launch: 'b', run: 'B', at: at('04:00') }, paused, paused,
    { run: 'B', recovery: 'resume', attempt: 1, state: 'starting', at: at('06:00') },
    { run: 'B', verdict: 'paused', attempt: 1, at: at('07:00') });
  // Run C is stopped by a spend limit while it runs; its blocked verdict is checked twice.
  const stopped = { run: 'C', verdict: 'blocked', stopped: 'run limit reached', at: at('09:05') };
  f.append({ launch: 'c', run: 'C', at: at('08:00') }, { run: 'C', stopped: 'run limit reached', at: at('09:00') }, stopped, stopped);
  const [p] = report(f.project).projects;
  assert.deepEqual(incidents(p.previous), { failed: 1, paused: 0, stopped: 0 });
  assert.deepEqual(incidents(p.current), { failed: 1, paused: 2, stopped: 1 });
  assert.equal(p.current.rows.find(r => r.dimensions.outcome === 'paused').sourceCoverage, 'complete');
});

test('causes fixture gives each incident one recorded cause and keeps raw diagnostics out', () => {
  const f = fixture('causes');
  const provider = f.record('P', { startedAt: at('00:30'), completedAt: at('01:00'), status: 'failed', verdict: 'blocked',
    nodeErrors: { implement: "implement failed: the provider's usage or credit limit is used up. Resume the run once it reopens: PRIVATE_NODE" } });
  const coordinator = f.record('K', { startedAt: at('03:30'), completedAt: at('04:00'), status: 'failed', verdict: 'blocked',
    problems: ['review not started: coordinator: PRIVATE_ITEM'] });
  const blocked = (run, hour, nodeErrors) => ({ run, verdict: 'blocked', at: at(`${hour}:10`),
    artifacts: f.record(run, { startedAt: at(`${hour}:00`), completedAt: at(`${hour}:10`), status: 'failed', verdict: 'blocked', nodeErrors }) });
  const identity = (task) => ({ task, branch: `hb/task/${task}`, claimReceipt: `receipts/${task}/claim.json`, version: 'v1', release: 'r1' });
  f.append(
    { run: 'P', verdict: 'blocked', artifacts: provider, at: at('01:00') },
    { run: 'S', stopped: 'PRIVATE_SPEND run limit', at: at('02:00') },
    { run: 'S', verdict: 'blocked', stopped: 'PRIVATE_SPEND run limit', at: at('02:01') },
    { run: 'L', verdict: 'launch-failed', cause: 'PRIVATE_CAUSE', workspace: '/PRIVATE_WORKSPACE', by: 'host:fixture', at: at('03:00') },
    { run: 'K', verdict: 'blocked', artifacts: coordinator, at: at('04:00') },
    { run: 'O', task: 'APP-9', status: 'failed', verdict: 'blocked', at: at('05:00'), artifacts: '/PRIVATE_ARTIFACTS',
      operatorStop: { reason: 'outcome_unknown', occurrence: '["x",null]', cause: 'PRIVATE_OPERATOR', steps: ['implement'] } },
    { run: 'R', verdict: 'blocked', duplicateOf: 'P', at: at('06:00') },
    // DH-3016: none of these three is a lost network, whatever words their output holds.
    blocked('W1', '07', { verify: "Bash node 'verify' failed [exit 1] running 'bash': GATE FAILED: npm test: not ok 3 - retries: connect ETIMEDOUT, read ECONNRESET, the request timed out, Could not resolve host: api.example.invalid; expected 'Loop failed: provider reported transient: Connection error'" }),
    blocked('W2', '08', { 'final-gate': "Bash node 'final-gate' failed [exit 1] running 'bash': GATE FAILED: leftover conflict marker in docs/a.md:3" }),
    blocked('W3', '09', { implement: "Loop 'implement' iteration 1 failed: provider reported transient: You exceeded your current quota; Connection error." }),
    // A proven overlap: D2 starts on the same claim and version while D1 still runs.
    { launch: 'd1', run: 'D1', deliveryLaunch: identity('APP-1'), at: at('10:00') },
    { launch: 'd2', run: 'D2', deliveryLaunch: identity('APP-1'), at: at('10:10') },
    { run: 'D2', verdict: 'blocked', at: at('10:20') },
    { run: 'D1', verdict: 'passed', at: at('10:30') },
    // An ambiguous pair: equal launch times cannot say which run is the later one.
    { launch: 'e1', run: 'E1', deliveryLaunch: identity('APP-2'), at: at('11:00') },
    { launch: 'e2', run: 'E2', deliveryLaunch: identity('APP-2'), at: at('11:00') },
    { run: 'E2', verdict: 'blocked', at: at('11:20') },
    { run: 'E1', verdict: 'passed', at: at('11:30') },
    // A continuation of G1 is not a fresh duplicate.
    { launch: 'g1', run: 'G1', deliveryLaunch: identity('APP-3'), at: at('12:00') },
    { launch: 'g2', run: 'G2', recovery: 'adopt', attempt: 1, sourceRun: 'G1', deliveryLaunch: identity('APP-3'), at: at('12:10') },
    { run: 'G2', verdict: 'blocked', attempt: 1, at: at('12:20') },
    { run: 'G1', verdict: 'passed', at: at('12:30') });
  const result = report(f.project);
  const [p] = result.projects;
  assert.deepEqual(series(p.current, 'reliability.causes', 'cause'), {
    'provider-limit': 2, unreachable: 0, 'project-spend': 1, 'launch-failure': 1, 'coordinator-stop': 1, 'fast-lane-stop': 0, 'operator-stop': 1,
    'cancelled-by-caller': 0, 'cancelled-by-unknown': 0, duplicate: 2, unclassified: 4,
  });
  assert.deepEqual(incidents(p.current), { failed: 9, paused: 0, stopped: 3 });
  for (const output of [formatMetrics(result), JSON.stringify(result)]) assert.doesNotMatch(output, /PRIVATE_/);
  assert.match(formatMetrics(result), /^reliability\.causes \| Cause \| duplicate \| 2 \| 2 \| 2 \| complete$/m);
});

// DH-3016: the two texts are the ones hb recorded when the provider and the Git host could not be reached.
test('unreachable fixture names a lost provider or Git host, from the verdict row or a record that still matches it', () => {
  const f = fixture('unreachable');
  const provider = "Node 'review-r1' failed: provider reported transient: API Error: Can't reach the API server — check your internet or DNS (EAI_AGAIN)";
  const gitHost = "Bash node 'verify' failed [exit 1] running 'bash': GATE FAILED: git fetch exited 128: fatal: unable to access 'https://git.example.invalid/o/r/': Could not resolve host: git.example.invalid";
  const blocked = (run, hour, nodeErrors, extra = {}, record = {}) => f.append({ run, verdict: 'blocked', at: at(`${hour}:10`), ...extra,
    artifacts: f.record(run, { startedAt: at(`${hour}:00`), completedAt: at(`${hour}:10`), status: 'failed', verdict: 'blocked', nodeErrors, ...record }) });
  const resumed = { attempt: 1, completedAt: at('23:00'), status: 'completed', verdict: 'passed' };
  // Older rows hold no cause: the record proves it until a resume overwrites it.
  blocked('A', '01', { 'review-r1': provider });
  blocked('B', '02', { verify: gitHost });
  blocked('C', '03', {}, {}, resumed);
  blocked('D', '04', {}, { unreachable: true }, resumed);
  // A more certain cause goes first.
  blocked('E', '05', {}, { unreachable: true, stopped: 'run limit reached' }, resumed);
  blocked('F', '06', {}, { unreachable: true, cancelledBy: 'name not supplied' }, resumed);
  f.append({ run: 'G', verdict: 'blocked', unreachable: true, at: at('07:10'), operatorStop: { reason: 'outcome_unknown' } });
  const causes = series(report(f.project).projects[0].current, 'reliability.causes', 'cause');
  assert.deepEqual(['unreachable', 'unclassified', 'project-spend', 'cancelled-by-unknown', 'operator-stop'].map(cause => causes[cause]), [3, 1, 1, 1, 1]);
});

// DH-3016: a paused run has no completion time, and rows from before the change give no other time either.
test('undated-pauses fixture dates an older pause from its own run and never calls a count without one complete', () => {
  const f = fixture('undated-pauses');
  const measures = window => [['reliability.incidents', 'paused'], ['reliability.incidents', 'failed'], ['reliability.causes', 'unclassified'], ['reliability.causes', 'duplicate'],
    ['reliability.timeLost'], ['reliability.unknownDurations']].map(([id, dimension]) => {
    const found = window.rows.find(r => r.measureId === id && (!dimension || Object.values(r.dimensions).includes(dimension)));
    return [found.value, found.sourceCoverage];
  });
  const zero = Array(6).fill([0, 'complete']);
  // Run A waits half an hour for an answer; run Q waits an hour for its provider's limit.
  f.append({ launch: 'a', run: 'A', at: at('01:00') }, { run: 'A', verdict: 'paused', at: null }, { run: 'A', verdict: 'paused', at: null },
    { run: 'A', decisionWait: { node: 'implement-decision-wait', startedAt: at('02:00'), answeredAt: at('02:30') }, at: at('02:30') },
    { run: 'A', verdict: 'passed', at: at('03:00') });
  f.append({ launch: 'q', run: 'Q', at: at('04:00') }, { run: 'Q', quotaStop: { state: 'paused', pause: { waitingSince: at('05:00') } }, at: at('05:01') },
    { run: 'Q', verdict: 'paused', at: null }, { run: 'Q', recovery: 'resume', attempt: 1, state: 'starting', at: at('06:00') });
  const [dated] = report(f.project).projects;
  assert.deepEqual(measures(dated.current), [[2, 'complete'], [0, 'complete'], [2, 'complete'], [0, 'complete'], [90 * 60000, 'complete'], [0, 'complete']]);
  assert.deepEqual(measures(dated.previous), zero);
  // Nothing says when run U paused after its start.
  f.append({ launch: 'u', run: 'U', at: at('07:00') }, { run: 'U', verdict: 'paused', at: null });
  const [p] = report(f.project).projects;
  assert.deepEqual(measures(p.current), [[2, 'partial'], [0, 'complete'], [2, 'partial'], [0, 'complete'], [90 * 60000, 'partial'], [null, 'unavailable']]);
  assert.deepEqual(measures(p.previous), zero);
  // Alone in its period, and bounded by its run's next row: the count is unknown in the days between, not zero.
  const lone = fixture('undated-pause-alone');
  lone.append({ launch: 'u', run: 'U', at: at('07:00', '01') }, { run: 'U', verdict: 'paused', at: null }, { run: 'U', recovery: 'resume', attempt: 1, state: 'starting', at: at('08:00', '01') });
  const [alone] = report(lone.project).projects;
  assert.deepEqual(measures(alone.previous), [[null, 'unavailable'], [0, 'complete'], [null, 'unavailable'], [0, 'complete'], [null, 'unavailable'], [null, 'unavailable']]);
  assert.deepEqual(measures(alone.current), zero);
});

test('durations fixture sums clipped elapsed time per run and reports missing endpoints', () => {
  const f = fixture('durations');
  // F fails ten minutes after its start, across midnight, with a one-minute pause inside that time.
  const failure = f.record('F', { attempt: 1, startedAt: at('23:55', '01'), completedAt: at('00:05'), status: 'failed', verdict: 'blocked' });
  f.append({ launch: 'f', run: 'F', at: at('23:55', '01') }, { run: 'F', verdict: 'paused', at: at('00:01') },
    { run: 'F', recovery: 'resume', attempt: 1, state: 'starting', at: at('00:02') },
    { run: 'F', verdict: 'blocked', attempt: 1, artifacts: failure, at: at('00:05') });
  // Another run is stopped six minutes after its start, overlapping F.
  f.append({ launch: 's', run: 'S', at: at('00:00') }, { run: 'S', stopped: 'run limit', at: at('00:06') },
    { run: 'S', verdict: 'blocked', stopped: 'run limit', at: at('00:07') });
  // A separate two-minute pause ends when its run is started again.
  f.append({ launch: 'p', run: 'P', at: at('00:50') }, { run: 'P', verdict: 'paused', at: at('01:00') },
    { run: 'P', recovery: 'resume', attempt: 1, state: 'starting', at: at('01:02') },
    { run: 'P', verdict: 'passed', attempt: 1, at: at('01:10') });
  // A dated launch failure with no start, a dated pause with no end and an undated pause.
  f.append({ run: 'L', verdict: 'launch-failed', at: at('02:00') },
    { launch: 'q', run: 'Q', at: at('02:50') }, { run: 'Q', verdict: 'paused', at: at('03:00') },
    { launch: 'u', run: 'U', at: at('03:30') }, { run: 'U', verdict: 'paused', at: null });
  const result = report(f.project);
  const [p] = result.projects;
  const lost = window => [row(window, 'reliability.timeLost').value, row(window, 'reliability.timeLost').sampleSize];
  assert.deepEqual(lost(p.previous), [300000, 1]);
  assert.deepEqual(lost(p.current), [780000, 4]);
  assert.equal(row(p.current, 'reliability.unknownDurations').value, 2);
  assert.equal(row(p.previous, 'reliability.unknownDurations').value, 0);
  assert.equal(p.coverage.reliability.undated, 1);
  const text = formatMetrics(result);
  assert.match(text, /^reliability\.timeLost \| Total \| all runs \| 780000 \| 4 \| unknown \| partial$/m, 'the undated pause may have cost time too');
  assert.match(text, /^reliability\.timeLost \| Total \| all runs \| 300000 \| 1 \| 1 \| complete$/m);
  assert.match(text, /\| reliability 1 undated incidents$/m);
});

// DH-3102: a failed run of 605 minutes, 536 of them with the computer asleep, as its watching process wrote them.
test('sleep fixture leaves recorded sleep out of time lost and counts the runs whose sleep is not known', () => {
  const watched = (run, attempt, sleeps, [from, to], day) => [
    { run, ...(attempt && { attempt }), sleepWatch: 'started', sleeps: [], at: at(from, day) },
    ...sleeps.map(([start, end]) => ({ run, ...(attempt && { attempt }), sleepWatch: 'slept', sleeps: [{ start: at(start), end: at(end) }], at: at(end) })),
    { run, ...(attempt && { attempt }), sleepWatch: 'ended', sleeps: [], at: at(to) }];
  const night = [['11:58', '20:54']], span = ['11:30', '21:35'];
  const failed = (f, sleepRows, after = [], record = {}) => {
    const artifacts = f.record('F', { startedAt: at('11:30'), completedAt: at('21:35'), status: 'failed', verdict: 'blocked', ...record });
    f.append({ launch: 'f', run: 'F', at: at('11:30') }, ...sleepRows, { run: 'F', verdict: 'blocked', artifacts, at: at('21:35') }, ...after);
  };
  // A continuation overwrites the run's record, so the sleep of the attempt that failed stands only in the journal.
  const continued = [{ run: 'F', recovery: 'resume', attempt: 1, state: 'started', at: at('22:00') }];
  const overwritten = { attempt: 1, startedAt: at('22:00'), completedAt: at('23:00'), status: 'completed', verdict: 'passed', sleeps: [] };
  const cases = {
    slept: [4140000, 0, f => failed(f, watched('F', 0, night, span))],
    continued: [4140000, 0, f => failed(f, watched('F', 0, night, span), continued, overwritten)],
    awake: [36300000, 0, f => failed(f, watched('F', 0, [], span))],
    'no-field': [36300000, 1, f => failed(f, [])],
    // The process that watched the run ended before the run did.
    'half-watched': [4140000, 1, f => failed(f, watched('F', 0, night, span).slice(0, -1))],
  };
  for (const [name, [lost, unknown, fill]] of Object.entries(cases)) {
    const f = fixture(`sleep-${name}`);
    fill(f);
    const [p] = report(f.project).projects;
    assert.deepEqual([row(p.current, 'reliability.timeLost').value, row(p.current, 'reliability.timeLost').sampleSize], [lost, 1], name);
    assert.deepEqual([row(p.current, 'reliability.sleepUnknown')?.value, row(p.previous, 'reliability.sleepUnknown')?.value], [unknown, 0], name);
    assert.equal(p.coverage.journal.invalid, 0, name);
  }
});

// DH-1916: a selftest run blocked as designed is no interruption; one blocked any other way still is.
test('selftest fixture leaves a probe block out of incidents and time lost and keeps another selftest block', () => {
  const f = fixture('selftest');
  const selftest = 'hornbook-selftest';
  const gates = (extra = {}) => ({ provenance: 'completed', 'required-check': 'failed', 'verdict-gate': 'skipped', ...extra });
  const only = ['gate required-check is failed', 'gate final-gate is skipped'];
  const probe = f.record('PB', { workflow: selftest, startedAt: at('01:00'), completedAt: at('01:10'), status: 'failed', verdict: 'blocked', gates: gates(), problems: only });
  const broken = f.record('BR', { workflow: selftest, startedAt: at('02:00'), completedAt: at('02:10'), status: 'failed', verdict: 'blocked',
    gates: gates({ provenance: 'failed' }), problems: ['gate provenance is failed', ...only] });
  f.append({ launch: 'pb', run: 'PB', workflow: selftest, at: at('01:00') }, { run: 'PB', workflow: selftest, verdict: 'blocked', artifacts: probe, at: at('01:10') },
    { launch: 'br', run: 'BR', workflow: selftest, at: at('02:00') }, { run: 'BR', workflow: selftest, verdict: 'blocked', artifacts: broken, at: at('02:10') });
  const [p] = report(f.project).projects;
  assert.deepEqual(incidents(p.current), { failed: 1, paused: 0, stopped: 0 });
  assert.equal(series(p.current, 'reliability.causes', 'cause').unclassified, 1);
  assert.deepEqual([row(p.current, 'reliability.timeLost').value, row(p.current, 'reliability.timeLost').sampleSize], [600000, 1]);
});

test('coverage fixture shows unavailable counts without a journal and zero counts for an empty one', () => {
  // Exercise escaped separators on Windows and a literal backslash on POSIX.
  const prefix = process.platform === 'win32' ? 'project ' : 'project \\';
  const missing = fixture(prefix + 'no-journal', { journal: false });
  const empty = fixture(prefix + 'empty-journal');
  const result = report(missing.project, empty.project);
  const json = JSON.parse(JSON.stringify(result));
  const reliability = p => p.current.rows.filter(r => r.measureId.startsWith('reliability.'));
  const [gone, none] = json.projects;
  assert.equal(reliability(gone).length, 17);
  for (const r of reliability(gone)) assert.deepEqual([r.value, r.eligibleCount, r.sourceCoverage], [null, null, 'unavailable']);
  for (const r of reliability(none)) assert.deepEqual([r.value, r.eligibleCount, r.sourceCoverage], [0, 0, 'complete']);
  assert.equal(reliability(none).length, 17);
  const sections = formatMetrics(result).split('\n\n').slice(1).map(section => section.split('\n'));
  assert.deepEqual(sections.map(lines => lines[0]),
    [missing.project, empty.project].map(project => project.replaceAll('\\', '\\u{5c}')));
  const [unavailable, zero] = sections;
  for (const lines of sections) {
    assert.equal(lines.filter(line => line.startsWith('reliability.')).length, 34); // 17 per period
  }
  assert.ok(unavailable.includes('reliability.incidents | Outcome | failed | unavailable | 0 | unknown | unavailable'));
  assert.ok(zero.includes('reliability.incidents | Outcome | failed | 0 | 0 | 0 | complete'));
  assert.ok(zero.includes('reliability.causes | Cause | unclassified | 0 | 0 | 0 | complete'));
});

// DH-2939, DH-3016: the pump's notes that launches stop for a missing plugin and go on again have no run and make no count unknown.
test('missing-plugin fixture keeps every interruption count known', () => {
  const f = fixture('missing-plugin');
  f.append({ launchBlocked: 'workflow-plugins', text: 'a plugin is missing', task: 'APP-1', actor: 'claude:coord', at: at('01:00') },
    { launchResumed: 'workflow-plugins', task: 'APP-1', actor: 'claude:coord', at: at('02:00') });
  const [p] = report(f.project).projects;
  assert.equal(p.coverage.journal.invalid, 0);
  assert.deepEqual(incidents(p.current), { failed: 0, paused: 0, stopped: 0 });
  assert.ok(p.current.rows.filter(r => r.measureId.startsWith('reliability.')).every(r => r.sourceCoverage === 'complete'));
  f.append({ something: 'else', at: at('03:00') });
  assert.equal(report(f.project).projects[0].coverage.journal.invalid, 1, 'a row nobody knows still counts as invalid');
});

// A local ledger whose project default coordinator is claude:lead, and whose task APP-1 is coordinated by claude:coord.
function ledger(project) {
  const source = `${project}-ledger`;
  fs.mkdirSync(path.join(source, 'tasks'), { recursive: true });
  fs.writeFileSync(path.join(source, 'config.yml'), "role_defaults:\n  coordinator: 'claude:lead'\n");
  fs.writeFileSync(path.join(source, 'tasks', 'app-1 - One.md'),
    "---\nid: APP-1\ntitle: One\nstatus: IDEA\ncreated_date: '2026-11-01 00:00'\nlabels: []\ndependencies: []\ncoordinator: 'claude:coord'\n---\n\n## Description\n\nOne.\n");
  const env = { ...process.env, GIT_INDEX_FILE: `${project}-index`, GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid' };
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: project, encoding: 'utf8', env, windowsHide: true });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git('init', '-q');
  git('--work-tree', source, 'add', '-A');
  git('update-ref', 'refs/remotes/origin/hb/backlog', git('commit-tree', git('write-tree'), '-m', 'ledger'));
}
const cancelCauses = window => {
  const causes = series(window, 'reliability.causes', 'cause');
  return ['coordinator-stop', 'cancelled-by-caller', 'cancelled-by-unknown', 'provider-limit', 'unclassified'].map(cause => causes[cause]);
};

// DH-2939: a cancelled run is counted by who asked for it; the coordinator is the one the ledger names for the run's task.
test('cancelled fixture counts a run by who cancelled it: its coordinator, another caller or nobody named', () => {
  const f = fixture('cancelled');
  ledger(f.project);
  const cancelled = (run, hour, cancelledBy, { task, ...extra } = {}) => {
    const artifacts = f.record(run, { startedAt: at(`${hour}:00`), completedAt: at(`${hour}:10`), status: 'cancelled', verdict: 'blocked', ...extra });
    f.append({ launch: run, run, task, at: at(`${hour}:00`) }, { run, verdict: 'blocked', artifacts, at: at(`${hour}:10`), cancelledBy });
  };
  cancelled('C1', '01', 'claude:coord', { task: 'APP-1' });
  // A run without a task belongs to the project's coordinator, and a cancel ends a run that waits for the provider's limit.
  cancelled('C2', '02', 'claude:lead', { nodeErrors: { implement: "the provider's usage or credit limit is used up" } });
  cancelled('N1', '03', 'human:pat', { task: 'APP-1' });
  // hb writes these words when the caller gave no name; a run cancelled past hb has no caller at all.
  cancelled('U1', '04', 'name not supplied', { task: 'APP-1' });
  cancelled('U2', '05', undefined, { task: 'APP-1' });
  // A cancel recorded as an interruption is the same stop.
  f.append({ launch: 'I1', run: 'I1', task: 'APP-1', at: at('06:00') }, { run: 'I1', verdict: 'interrupted', cause: 'signal', cancelledBy: 'claude:coord', at: at('06:10') },
    { launch: 'I2', run: 'I2', task: 'APP-1', at: at('07:00') }, { run: 'I2', verdict: 'interrupted', cause: 'signal', at: at('07:10') });
  const result = report(f.project);
  const [p] = result.projects;
  assert.deepEqual(cancelCauses(p.current), [3, 1, 2, 0, 0]);
  assert.deepEqual(incidents(p.current), { failed: 0, paused: 0, stopped: 6 });
  assert.equal(row(p.current, 'reliability.timeLost').value, 6 * 600000);
  assert.doesNotMatch(JSON.stringify(p.current.rows), /human:pat|claude:coord/);
});

test('a named cancel without a readable ledger leaves the coordinator stops unknown, not zero', () => {
  const f = fixture('cancelled-no-ledger');
  f.append({ run: 'C1', verdict: 'blocked', at: at('01:10'), cancelledBy: 'claude:coord' });
  const [p] = report(f.project).projects;
  assert.deepEqual(cancelCauses(p.current), [null, 1, 0, 0, 0]);
  assert.deepEqual(cancelCauses(p.previous), [0, 0, 0, 0, 0]);
});
