// hb runs recent: this project's ended runs by end time, newest first, each with the next step the coordinator owes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { recentRuns, recentText } from '../src/brief.mjs';
import { makeReady, setup, task } from './backlog-helpers.mjs';

process.env.HB_FETCH_WINDOW = '0';
const at = (min) => new Date(Date.UTC(2026, 10, 11, 10, min)).toISOString();
const row = (id, workflow, message, status, start, end) => ({ id, workflow_name: workflow, user_message: message, status, started_at: at(start), ...(end !== undefined && { completed_at: at(end) }) });

test('a long build that just ended comes first, and each ended run says what the coordinator owes', () => {
  const { project } = setup(3);
  makeReady(project, 'DH-2');
  const runs = [
    row('build-2', 'hornbook-task', 'Backlog task DH-2 Task 2', 'completed', 0, 130),
    row('groom-1', 'hornbook-groom', 'DH-1', 'completed', 60, 70),
    row('adjudicate-1', 'hornbook-adjudicate', 'DH-1 task', 'completed', 72, 75),
    row('groom-3', 'hornbook-groom', 'DH-3', 'failed', 80, 90),
    row('adjudicate-3', 'hornbook-adjudicate', 'DH-3 task', 'cancelled', 95, 100),
    row('groom-2', 'hornbook-groom', 'DH-2', 'running', 120),
  ];
  const verdict = (run, v) => JSON.stringify({ run, verdict: v, at: at(0) });
  fs.writeFileSync(path.join(project, '.harness/runs.jsonl'), [verdict('build-2', 'passed'), verdict('groom-1', 'passed'), verdict('adjudicate-1', 'passed'), ''].join('\n'));
  const archon = { runs: () => ({ runs }), get: () => ({}) };

  const { rows, unavailable } = recentRuns(project, { archon });
  assert.equal(unavailable, undefined);
  assert.deepEqual(rows.map((r) => [r.run, r.task, r.title, r.verdict, r.duration, r.next]), [
    // DH-2 has a groom going, so its own next step waits for that run.
    ['build-2', 'DH-2', 'Task 2', 'passed', '2h 10m', null],
    ['adjudicate-3', 'DH-3', 'Task 3', 'cancelled', '5m', null],
    ['groom-3', 'DH-3', 'Task 3', 'failed, not recorded', '10m', 'record: hb run --check groom-3 --as <you>'],
    ['adjudicate-1', 'DH-1', 'Task 1', 'passed', '3m', 'adjudicate: hb run --check adjudicate-1 --as <coordinator> prints the proposal and its digest; --digest <sha256> confirms it'],
    // An older run of a task owes nothing: its newest ended run carries the task's step.
    ['groom-1', 'DH-1', 'Task 1', 'passed', '10m', null],
  ]);
  assert.equal(rows[0].ended, at(130));

  // Without the running groom, the passed build carries DH-2's next step from the ledger; a passed groom of a task in
  // refining with no adjudication after it owes one.
  const ended = { runs: () => ({ runs: [runs[0], row('groom-9', 'hornbook-groom', 'DH-3', 'completed', 140, 150)] }), get: () => ({}) };
  fs.appendFileSync(path.join(project, '.harness/runs.jsonl'), `${verdict('groom-9', 'passed')}\n`);
  const next = task(project, ['brief', '--json']).next.find((n) => n.id === 'DH-2').action;
  const two = recentRuns(project, { archon: ended, limit: 5 }).rows;
  assert.deepEqual(two.map((r) => [r.run, r.next]), [['groom-9', 'adjudicate: hb run hornbook-adjudicate --task DH-3 --subject task --as <coordinator>'], ['build-2', next]]);
  assert.equal(recentRuns(project, { archon: ended, limit: 1 }).rows.length, 1);

  const text = recentText({ rows: two });
  assert.match(text, /^Ended \(UTC\) \| Task \| Title \| Workflow \| Verdict \| Duration \| Next\n2026-11-11 12:30 \| DH-3 \| Task 3 \| hornbook-groom \| passed \| 10m \| adjudicate: /);
  assert.equal(recentText({ rows: [] }).split('\n').pop(), 'no ended runs');
});

test('a retired run shows its reason and actor, and owes no check', () => {
  const { project } = setup(2);
  const runs = [row('retired-1', 'hornbook-task', 'Backlog task DH-1', 'completed', 0, 10)];
  fs.writeFileSync(path.join(project, '.harness/runs.jsonl'), `${JSON.stringify({ run: 'retired-1', workflow: 'hornbook-task', retired: true, reason: 'its run folder was deleted', by: 'claude:coordinator', retiredAt: at(5) })}\n`);
  const { rows } = recentRuns(project, { archon: { runs: () => ({ runs }), get: () => ({}) } });
  assert.deepEqual(rows.map((r) => [r.run, r.verdict, r.next, r.reason, r.by]), [
    ['retired-1', 'retired', null, 'its run folder was deleted', 'claude:coordinator'],
  ]);
  const text = recentText({ rows });
  assert.match(text, /retired by claude:coordinator: its run folder was deleted/);
  assert.ok(!text.includes('record: hb run --check'), 'no check is suggested');
});
