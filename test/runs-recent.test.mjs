// hb runs recent: this project's ended runs by end time, newest first, each with the next step the coordinator owes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { recentRuns, recentText } from '../src/brief.mjs';
import { makeReady, setup, task, tmp } from './backlog-helpers.mjs';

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

// DH-1631: the backlog is read while Archon's run list is still being read, so the command waits for the slower read only.
test('the backlog is read before the run list is taken', () => {
  const log = [];
  const runs = [row('build-1', 'hornbook-task', 'Backlog task DH-1 Task 1', 'completed', 0, 10)];
  const archon = { runs: () => { log.push('runs'); return { runs }; }, get: () => ({}) };
  const read = (args) => { log.push(args.slice(0, 2).join(' ')); return args[0] === 'brief' ? { runs: [], next: [] } : { tasks: [{ id: 'DH-1', title: 'Task 1', stage: 'READY' }] }; };
  const { rows } = recentRuns(tmp(), { archon, read });
  assert.deepEqual(log, ['brief --json', 'list --all', 'runs']);
  assert.deepEqual(rows.map((r) => [r.run, r.task, r.title]), [['build-1', 'DH-1', 'Task 1']]);
});

// DH-2875: the run of a refused landing passed; hb's own refusal stands in the landing's journal.
test('a refused landing reads as refused', () => {
  const { project } = setup(1);
  const ids = ['landing-refused', 'landing-closed', 'landing-landed', 'landing-elsewhere'];
  const runs = ids.map((id, i) => row(id, 'hornbook-integrate', 'DH-1 target=a reviewed=b', 'completed', 0, 40 - i));
  fs.writeFileSync(path.join(project, '.harness/runs.jsonl'), `${ids.map((run) => JSON.stringify({ run, workflow: 'hornbook-integrate', verdict: 'passed', at: at(40) })).join('\n')}\n`);
  const folder = path.join(project, '.harness/integration');
  fs.mkdirSync(folder, { recursive: true });
  const journal = (run, fields) => fs.writeFileSync(path.join(folder, `${run}.json`), JSON.stringify({ v: 1, run, task: 'DH-1', ...fields }));
  const hostChecks = [{ name: 'test', exitCode: 1 }];
  journal(ids[0], { phase: 'refused', hostChecks, refusal: { code: 'check-failed', message: 'check test exited 1\nand more', kind: 'retry' } });
  journal(ids[1], { phase: 'refused', hostChecks, refusal: { code: 'closed', message: 'closed by claude:coord at checked', kind: 'final' } });
  journal(ids[2], { phase: 'done', hostChecks: [{ name: 'test', exitCode: 0 }], refusal: null });
  const { rows } = recentRuns(project, { archon: { runs: () => ({ runs }), get: () => ({}) } });
  assert.deepEqual(rows.map((r) => [r.run, r.verdict, r.reason]), [
    [ids[0], 'refused', 'check test exited 1 and more'],
    [ids[1], 'refused', 'check test exited 1; closed by claude:coord at checked'],
    [ids[2], 'passed', undefined],
    // A landing made on another computer has no journal here.
    [ids[3], 'passed', undefined],
  ]);
  assert.deepEqual(recentText({ rows }).split('\n').slice(1).map((l) => l.split(' | ')[4]),
    ['refused: check test exited 1 and more', 'refused: check test exited 1; closed by claude:coord at checked', 'passed', 'passed']);
});

test('an unreadable run list fails the command', () => {
  const archon = { runs: () => { throw new Error("Archon's run list is unreadable"); }, get: () => ({}) };
  const read = (args) => (args[0] === 'brief' ? { runs: [], next: [] } : { tasks: [] });
  assert.throws(() => recentRuns(tmp(), { archon, read }), { message: "Archon's run list is unreadable" });
});

// DH-2863: the word the journal line holds stands behind the verdict; an older line has none.
test('a blocked build says why in one word when its journal line holds it', () => {
  const { project } = setup(1);
  const ids = ['new-1', 'old-1', 'odd-1'];
  const runs = ids.map((id, i) => row(id, 'hornbook-task', 'Backlog task DH-1 Task 1', 'failed', 0, 30 - i));
  const line = (run, extra) => JSON.stringify({ run, workflow: 'hornbook-task', verdict: 'blocked', at: at(30), ...extra });
  fs.writeFileSync(path.join(project, '.harness/runs.jsonl'), `${[line('new-1', { stopCause: 'findings' }), line('old-1'), line('odd-1', { stopCause: 'weather' })].join('\n')}\n`);
  const { rows } = recentRuns(project, { archon: { runs: () => ({ runs }), get: () => ({}) } });
  assert.deepEqual(recentText({ rows }).split('\n').slice(1).map((l) => l.split(' | ')[4]), ['blocked (findings)', 'blocked', 'blocked']);
  assert.deepEqual(rows.map((r) => [r.verdict, r.stopCause]), [['blocked', 'findings'], ['blocked', undefined], ['blocked', undefined]]);
});
