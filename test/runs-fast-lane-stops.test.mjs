// DH-2218: planned fast-lane stops are counted apart from real build failures in the runs report, hb metrics and the retrospective.
import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateReport, formatReport } from '../src/runs.mjs';
import { readReliability } from '../src/metrics-reliability.mjs';
import { timestamp } from '../src/metrics.mjs';
import { evidence, periodEvidence } from '../components/workflows/.shared/retro-evidence.mjs';

const at = '2026-11-07T09:00:00.000Z';
const CHECK_STOP = { problems: ['gate final-gate is failed', 'review not started: fast lane check failed; use hb task fast-lane APP-1 --full --as <coordinator-or-po>, then hb deliver APP-1 for full route repair'] };
const REVIEW_STOP = { nodeErrors: { 'save-review-r1': "Bash node 'save-review-r1' failed [exit 1]: review 1: changes, 1 finding(s) GATE FAILED: fast lane stopped by review, check failure or changed revision; use hb task fast-lane APP-2 --full" } };
// An ordinary block whose record only mentions the fast lane elsewhere: a quoted message in another node and a problem line that
// does not start with the stop text.
const LOOKALIKE = { nodeErrors: { 'review-cycle': 'GATE FAILED: fast lane stopped by review (quoted)', 'save-review-r1': 'fast lane blocked at once with the full-route message' },
  problems: ['gate final-gate is failed', 'note: review not started: fast lane check failed; quoted'] };

const journal = (runs) => {
  const records = new Map(), lines = [];
  for (const [run, workflow, verdict, extra] of runs) {
    lines.push(JSON.stringify({ run, workflow, verdict, release: 'rel-1', at, artifacts: run }));
    records.set(run, { run, workflow, startedAt: '2026-11-07T08:00:00.000Z', completedAt: at, ...extra });
  }
  return { content: lines.join('\n') + '\n', records };
};
const builds = () => journal([
  ['check', 'hornbook-task', 'blocked', CHECK_STOP],
  ['review', 'hornbook-task', 'blocked', REVIEW_STOP],
  ['other', 'hornbook-task', 'blocked', LOOKALIKE],
  ['groom', 'hornbook-groom', 'blocked', CHECK_STOP],
]);
const report = ({ content, records }) => calculateReport(content, records, { days: '1', end: '2026-11-07' });

test('isFastLaneStop accepts only a blocked run with one of the two stop messages in its own place', async () => {
  const { isFastLaneStop } = await import('../src/runs.mjs');
  assert.equal(isFastLaneStop(CHECK_STOP, 'blocked'), true);
  assert.equal(isFastLaneStop(REVIEW_STOP, 'blocked'), true);
  assert.equal(isFastLaneStop({ nodeErrors: { 'save-review-r12': REVIEW_STOP.nodeErrors['save-review-r1'] } }, 'blocked'), true);
  for (const verdict of ['passed', 'paused', 'interrupted']) assert.equal(isFastLaneStop(CHECK_STOP, verdict), false, verdict);
  for (const record of [LOOKALIKE, {}, null, { problems: 'review not started: fast lane check failed;', nodeErrors: [] }]) assert.equal(isFastLaneStop(record, 'blocked'), false, JSON.stringify(record));
});

test('the Builds table counts fast-lane stops in their own column, apart from blocked builds', () => {
  const data = report(builds());
  const [row] = data.releases;
  assert.deepEqual([row.release, row.fastLaneStops, row.blocked, row.builds, row.interrupted], ['rel-1', 2, 1, 1, 0]);
  assert.equal(row.builds, row.passed + row.paused + row.blocked + row.notApplicable);
  const text = formatReport(data).split('\n');
  const header = text.indexOf('Release | Builds | Passed | Passed first time | Paused | Blocked | Interrupted | Fast-lane stops | Not applicable | Harness | Provider | Question | Checks | Findings | Unfinished | Limit | Unclassified | Not recorded');
  assert.ok(header > 0, text.join('\n'));
  assert.equal(text[header + 1], 'rel-1 | 1 | 0 | 0 | 0 | 1 | 0 | 2 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 | 0');
  // A release that holds only fast-lane stops still prints its row.
  const only = report(journal([['check', 'hornbook-task', 'blocked', CHECK_STOP]]));
  assert.ok(formatReport(only).split('\n').includes('rel-1 | 0 | 0 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0'));
});

test('the day table shows the day\'s fast-lane stops after its probe blocks, 0 for other workflows', () => {
  const data = report(builds());
  const row = (workflow) => data.rows.find((r) => r.workflow === workflow);
  assert.equal(row('hornbook-task').fastLaneStops, 2);
  assert.equal(row('hornbook-groom').fastLaneStops, 0);
  const text = formatReport(data).split('\n');
  assert.ok(text[1].includes('| Probe blocks | Fast-lane stops | Median wall ms |'), text[1]);
  assert.ok(text.includes('2026-11-07 | hornbook-task | 3 | 0 | 0 | 0 | 2 | 3600000 | – | – | – | – | – | –'), text.join('\n'));
});

test('hb metrics lists fast-lane stops as stopped incidents of their own cause, never as failures', () => {
  const { content, records } = builds();
  const { incidents } = readReliability(content, { timestamp, readRecord: (artifacts) => ({ record: records.get(artifacts) ?? null }) });
  const of = (run) => incidents.find((i) => i.run === run);
  for (const run of ['check', 'review']) assert.deepEqual([of(run).outcome, of(run).cause], ['stopped', 'fast-lane-stop'], run);
  assert.equal(incidents.filter((i) => i.cause === 'fast-lane-stop').length, 2);
  // Their time is still counted: the record's start to the verdict.
  assert.deepEqual([of('check').start, of('check').end], [timestamp('2026-11-07T08:00:00.000Z'), timestamp(at)]);
  assert.equal(of('other').outcome, 'failed');
  // Only a hornbook-task run is a fast-lane stop; a recorded reason still wins.
  assert.equal(of('groom').cause, 'coordinator-stop');
  const spend = journal([['spend', 'hornbook-task', 'blocked', { ...CHECK_STOP, stopped: 'spend limit' }]]);
  assert.equal(readReliability(spend.content, { timestamp, readRecord: (a) => ({ record: spend.records.get(a) ?? null }) }).incidents[0].cause, 'project-spend');
});

test('the retrospective counts fast-lane stops apart and leaves them out of failed runs', () => {
  const day = { day: '2026-11-07', usd: { value: null } };
  const runs = { rows: [{ ...day, workflow: 'hornbook-task', runs: 6, passed: 2, fastLaneStops: 2 }, { ...day, workflow: 'hornbook-selftest', runs: 2, passed: 1 }],
    releases: [{ release: 'a', fastLaneStops: 2, selftest: { probeBlocks: 1 } }, { release: 'b', fastLaneStops: 1, selftest: { probeBlocks: 0 } }] };
  const window = { since: '2026-11-01T00:00:00Z', until: '2026-11-08T00:00:00Z' };
  const p = periodEvidence(window, [], runs).runs;
  assert.deepEqual([p.total, p.passed, p.probeBlocks, p.fastLaneStops], [8, 3, 1, 2]);
  assert.equal(p.failed, p.total - p.passed - p.probeBlocks - 2);
  assert.equal(periodEvidence(window, [], null).runs.fastLaneStops, null);
  const { definitions } = evidence({ days: 7, current: window, previous: window }, { reports: { current: runs, previous: runs } }, {});
  assert.match(definitions.fastLaneStops, /fast lane/);
  assert.match(definitions.failed, /fastLaneStops/);
});
