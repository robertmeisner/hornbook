// DH-1191: a run Archon stopped from outside (metadata.stop_reason.reason process_terminated) is recorded once in
// runs.jsonl as `interrupted`, with the signal and Archon's error text, and the release report counts it apart from
// builds and blocked so it does not lower the pass rate.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { appendRunsLine, checkRun, journalLines } from '../src/verdict-recording.mjs';
import { calculateReport, formatReport, report } from '../src/runs.mjs';
import { deliverProject } from './deliver-fixture.mjs';

const R = '00000000-0000-4000-8000-000000000191';
const OTHER = '00000000-0000-4000-8000-000000000192';
const SPENT = '00000000-0000-4000-8000-000000000193';
const SOURCE = '00000000-0000-4000-8000-000000000194';
const ADOPTER = '00000000-0000-4000-8000-000000000195';
const CANCELLED = '00000000-0000-4000-8000-000000000196';
const ACTOR = 'claude:coord';
const originalEnv = Object.fromEntries(['HB_HOME', 'ARCHON_HOME', 'NODE_OPTIONS', 'HB_READONLY'].map((k) => [k, process.env[k]]));
afterEach(() => {
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

// A project whose fake Archon answers with the run detail hb is asked about.
function project(run, metadata, workflow = 'hornbook-groom') {
  const { root, project: p, home } = deliverProject();
  const detail = {
    id: run, workflow_name: workflow, status: 'failed', user_message: 'DH-1',
    completed_at: '2026-11-29T10:00:00Z', transcript_path: path.join(root, 'archon/logs', `${run}.jsonl`), metadata,
  };
  const source = path.join(root, 'detail.json');
  fs.writeFileSync(source, JSON.stringify(detail));
  const shim = path.join(root, 'archon-shim.cjs');
  fs.writeFileSync(shim, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
    const fs = require('fs'), path = require('path'), argv = process.argv.slice(1);
    const command = path.basename(argv[0] ?? ''), sub = argv[1];
    if (command === 'project') { process.stdout.write('{"projects":[]}'); process.exit(0); }
    if (command === 'workflow' && sub === 'runs') { process.stdout.write('{"runs":[],"total":0}'); process.exit(0); }
    process.stdout.write(fs.readFileSync(${JSON.stringify(source)}, 'utf8'));
    process.exit(0);
  }`);
  Object.assign(process.env, { HB_HOME: home, NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` });
  delete process.env.HB_READONLY;
  const lines = () => journalLines(p).filter((row) => row.run === run && row.verdict);
  return { project: p, lines };
}

const terminated = { stop_reason: { reason: 'process_terminated', signal: 'SIGTERM' }, error: 'Process terminated (SIGTERM)' };

test('a process_terminated run is recorded once as interrupted with Archon cause and signal', async () => {
  const { project: p, lines } = project(R, terminated);
  const first = await checkRun(p, R, ACTOR);
  assert.equal(first.verdict, 'interrupted');
  // DH-2165: with no cancel-request line in the journal the reason keeps naming an outside stop.
  assert.equal(first.reason, `run ${R} was stopped from outside (SIGTERM): Process terminated (SIGTERM)`);
  const once = lines();
  assert.equal(once.length, 1, JSON.stringify(once));
  assert.equal(once[0].verdict, 'interrupted');
  assert.equal(once[0].signal, 'SIGTERM');
  assert.match(once[0].cause, /Process terminated \(SIGTERM\)/);
  assert.equal(once[0].by, ACTOR);
  // The line names its release and artifacts, so the report reads the run instead of calling it unreported.
  assert.equal(once[0].release, 'test');
  assert.ok(fs.existsSync(path.join(once[0].artifacts, 'run-record.json')));
  assert.equal(report(p, { end: '2026-11-29' }).notReported, 0);
  // A second check of the same run adds no line.
  assert.equal((await checkRun(p, R, ACTOR)).verdict, 'interrupted');
  assert.equal(lines().length, 1, JSON.stringify(lines()));
});

// DH-2165: a run whose journal holds the cancel-request line for its launch was stopped by hb run --cancel, and the
// recorded reason names it and its requester; the journal line keeps its fields.
test('a process_terminated run its own cancel request stopped is recorded as stopped by hb run --cancel', async () => {
  const { project: p, lines } = project(CANCELLED, terminated);
  appendRunsLine(p, { launch: 'cancelled-launch', run: CANCELLED, at: '2026-11-29T09:58:00Z' });
  appendRunsLine(p, { run: CANCELLED, cancelLaunch: 'cancelled-launch', cancelledBy: 'human:pat', at: '2026-11-29T09:59:00Z' });
  const result = await checkRun(p, CANCELLED, ACTOR);
  assert.equal(result.verdict, 'interrupted', JSON.stringify(result));
  assert.equal(result.reason, `run ${CANCELLED} was stopped by hb run --cancel, requested by human:pat (SIGTERM): Process terminated (SIGTERM)`);
  assert.ok(!result.message.includes('stopped from outside'), result.message);
  assert.deepEqual(lines().map((row) => [row.verdict, row.signal, row.cancelledBy]), [['interrupted', 'SIGTERM', 'human:pat']]);
});

test('a detail with another stop reason is not recorded by the interrupted path', async () => {
  const { project: p, lines } = project(OTHER, { stop_reason: { reason: 'outcome_unknown' }, error: 'the outcome is unknown' });
  await checkRun(p, OTHER, ACTOR).catch(() => {});
  assert.equal(lines().filter((row) => row.verdict === 'interrupted').length, 0, JSON.stringify(lines()));
});

// DH-1201 A1: hb's spend guard wrote its own stop row, so the check takes the spend-stop path, not the interrupted one.
test('a process_terminated run hb stopped for spend is not recorded interrupted and keeps its stop row', async () => {
  const { project: p, lines } = project(SPENT, terminated);
  appendRunsLine(p, { run: SPENT, workflow: 'hornbook-groom', stopped: 'run spend $5.00 reached the run limit $5.00', at: '2026-11-29T09:59:00Z' });
  const stop = 'run spend $5.00 reached the run limit $5.00';
  const result = await checkRun(p, SPENT, ACTOR).catch((e) => e);
  assert.notEqual(result.verdict, 'interrupted', JSON.stringify(result));
  assert.equal(lines().filter((row) => row.verdict === 'interrupted').length, 0, JSON.stringify(lines()));
  // It is verified as a build hb stopped: blocked, with the spend stop as a problem and on its verdict line.
  assert.equal(result.verdict, 'blocked', JSON.stringify(result));
  assert.ok(result.problems.includes(`spend limit: ${stop}`), JSON.stringify(result.problems));
  assert.equal(lines().at(-1).stopped, stop, JSON.stringify(lines()));
  assert.ok(journalLines(p).some((row) => row.run === SPENT && !row.verdict && row.stopped === stop));
});

// DH-1201 A5: an ownerless source run a later run adopted is history; its continuation is checked instead.
test('a process_terminated hornbook-task run a later run adopted reads continued and appends no line', async () => {
  const { project: p } = project(SOURCE, terminated, 'hornbook-task');
  appendRunsLine(p, { run: SOURCE, workflow: 'hornbook-task', recovery: 'adopt', attempt: 2, state: 'started', continuedBy: ADOPTER, at: '2026-11-29T10:05:00Z' });
  const before = journalLines(p).length;
  const result = await checkRun(p, SOURCE, ACTOR);
  assert.equal(result.verdict, 'continued', JSON.stringify(result));
  assert.equal(result.continuedBy, ADOPTER);
  assert.equal(journalLines(p).length, before, JSON.stringify(journalLines(p)));
});

test('the release report counts interrupted runs apart and leaves them out of builds and blocked', () => {
  const at = '2026-11-29T09:00:00Z';
  const records = new Map(['i', 'b', 'p'].map((run) => [run, { workflow: 'hornbook-task', startedAt: at, completedAt: at, problems: run === 'b' ? ['gate final-gate is absent'] : [], nodes: run === 'p' ? { 'review-r1': 'completed' } : {} }]));
  const content = [
    { run: 'i', workflow: 'hornbook-task', verdict: 'interrupted', release: 'rel-1', at },
    { run: 'b', workflow: 'hornbook-task', verdict: 'blocked', release: 'rel-1', at },
    { run: 'p', workflow: 'hornbook-task', verdict: 'passed', release: 'rel-1', at },
  ].map((row) => JSON.stringify(row)).join('\n') + '\n';
  const report = calculateReport(content, records, { days: '7', end: '2026-11-29' });
  const rel = report.releases.find((row) => row.release === 'rel-1');
  assert.deepEqual({ builds: rel.builds, passed: rel.passed, blocked: rel.blocked, interrupted: rel.interrupted },
    { builds: 2, passed: 1, blocked: 1, interrupted: 1 });
  const text = formatReport(report);
  assert.ok(text.includes('Release | Builds | Passed | Passed first time | Paused | Blocked | Interrupted | Fast-lane stops | Not applicable | Harness | Provider | Question | Checks | Findings | Unfinished | Limit | Unclassified | Not recorded'), text);
  assert.ok(text.split('\n').some((line) => line.startsWith('rel-1 | 2 | 1 |')), text);
});
