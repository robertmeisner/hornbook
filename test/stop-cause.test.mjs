// DH-2863: why a build stopped, in one word: from its run record, in its receipt, and in a clone that holds only receipts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { runRoute } from '../src/task-branch.mjs';
import { buildBatch } from '../src/verdict-recording.mjs';
import { calculateReport, formatReport } from '../src/runs.mjs';
import { git, tmp } from './backlog-helpers.mjs';

const HB = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const HEADER = 'Release | Builds | Passed | Passed first time | Paused | Blocked | Interrupted | Fast-lane stops | Not applicable | Harness | Provider | Question | Checks | Findings | Unfinished | Limit | Unclassified | Not recorded';
const CAUSES = HEADER.split(' | ').slice(9);
const START = '2026-11-07T08:00:00.000Z';
const QUESTION = 'coordinator: which colour should the page have?', LOG = 'logs/unit-check-7.log', PROVIDER = 'Insufficient Balance on the account';
const GONE = 'worktree /tmp/w is gone; surfaces not verified';
const reviewed = { implement: 'completed', 'review-r1': 'completed' };

// The run record of one build for each reason it can stop for.
const STOPPED = {
  question: { problems: ['gate final-gate is failed', `review not started: coordinator-owned work stops retries; ${QUESTION}`], nodes: { implement: 'completed', 'implement-result': 'failed' } },
  checks: { problems: ['gate final-gate is failed'], failedChecks: [`check test failed: ${LOG}`], nodes: { ...reviewed, 'final-gate': 'failed' } },
  findings: { problems: ['gate final-gate is failed'], nodes: { ...reviewed, 'review-cycle': 'failed', 'final-gate': 'failed' } },
  unfinished: { problems: ['gate final-gate is failed'], nodes: { implement: 'failed', 'implement-result': 'failed' } },
  limit: { problems: ['spend limit: 30 USD'], stopped: 'spend limit: 30 USD', nodes: { implement: 'completed' } },
  provider: { nodeErrors: { implement: `Agent node 'implement' failed: provider reported unknown: ${PROVIDER}` }, nodes: { implement: 'failed' } },
};
const record = (run, extra = {}, verdict = 'blocked') => ({ run, workflow: 'hornbook-task', verdict, status: verdict === 'passed' ? 'completed' : 'failed', startedAt: START,
  provenance: { task: 'Backlog task DH-1 (version x): Task', release: 'rel-1' }, ...extra });
const cells = (text, release = 'rel-1') => {
  const lines = text.split('\n'), values = lines.slice(lines.indexOf(HEADER)).find((l) => l.startsWith(`${release} | `))?.split(' | ') ?? [];
  return Object.fromEntries(HEADER.split(' | ').map((name, i) => [name, Number(values[i])]));
};
const reportOf = (records) => calculateReport(records.map((r) => JSON.stringify({ run: r.run, workflow: r.workflow, verdict: r.verdict, release: 'rel-1' })).join('\n'),
  new Map(records.map((r) => [r.run, r])), { days: '1', end: '2026-11-07' });
// The one cause column a record is counted in.
const columnOf = (extra) => {
  const row = cells(formatReport(reportOf([record('one', extra)])));
  return row.Interrupted ? 'interrupted' : row['Fast-lane stops'] ? 'fast lane' : CAUSES.filter((c) => row[c]).join('+').toLowerCase();
};

test('a stopped build is counted under the cause its record shows', () => {
  const data = reportOf(Object.entries(STOPPED).map(([name, extra]) => record(name, extra)));
  const text = formatReport(data);
  assert.ok(text.split('\n').includes(HEADER), `the Builds table names every reason:\n${text}`);
  const row = cells(text);
  assert.equal(row.Blocked, 6);
  assert.deepEqual(CAUSES.map((c) => row[c]), [0, 1, 1, 1, 1, 1, 1, 0, 0]);
  assert.deepEqual(data.releases[0].causes, { harness: 0, provider: 1, task: 5, unclassified: 0 });
  assert.deepEqual(data.releases[0].taskCauses, { question: 1, checks: 1, findings: 1, unfinished: 1, limit: 1 });
});

test('the first reason in the order wins, and a removed worktree alone hides none', () => {
  const { question, checks, findings, unfinished } = STOPPED;
  const gone = (r) => ({ ...r, problems: [...r.problems, GONE] });
  assert.equal(columnOf({ ...unfinished, implementChecks: 'failed' }), 'checks', 'the last builder try ended on a failed check');
  assert.equal(columnOf({ ...unfinished, problems: ['checks cannot start at implement (check test): tool missing'] }), 'checks', 'a check that could not start');
  assert.equal(columnOf({ ...question, stopped: 'spend limit: 30 USD' }), 'question');
  assert.equal(columnOf({ ...checks, stopped: 'spend limit: 30 USD' }), 'limit');
  const declined = { problems: ['gate final-gate is failed'], nodes: { ...reviewed, 'fix-r1': 'completed', 'fix-check-r1': 'failed', 'review-cycle': 'failed', 'final-gate': 'failed' } };
  assert.equal(columnOf(declined), 'findings', 'a finding the builder declined');
  for (const [r, column] of [[declined, 'findings'], [question, 'question'], [findings, 'findings'], [unfinished, 'unfinished']]) assert.equal(columnOf(gone(r)), column, `${column} with the worktree removed`);
  assert.equal(columnOf(gone({ ...findings, problems: ['surface changed in run: .hornbook/x'] })), 'harness');
  assert.equal(columnOf(gone({ problems: [], nodes: { implement: 'completed' } })), 'harness', 'nothing else names a reason');
  assert.equal(columnOf({ status: 'cancelled', problems: ['gate final-gate is absent', GONE], nodes: { implement: 'running' } }), 'interrupted');
});

const receiptOf = (r) => buildBatch(r, { actor: 'claude:coord', artifacts: tmp(), status: { claim: null }, head: null, tree: null }).batch.receipts[0];
const FAST_CHECK = { problems: ['gate final-gate is failed', 'review not started: fast lane check failed; use the full route'], nodes: { implement: 'completed', 'implement-result': 'failed' } };
const FAST_REVIEW = { problems: ['gate final-gate is failed'], nodes: { ...reviewed, 'save-review-r1': 'failed', 'review-cycle': 'failed' }, nodeErrors: { 'save-review-r1': 'GATE FAILED: fast lane stopped by review, check failure or changed revision' } };

test('a run receipt names the cause in one word and the start, and nothing from a log', () => {
  for (const [word, extra] of Object.entries(STOPPED)) {
    const receipt = receiptOf(record('00000000-0000-4000-8000-000000000001', extra));
    assert.deepEqual([receipt.stopCause, receipt.startedAt, receipt.fastLaneStop], [word, START, undefined], word);
    // `stopped` is the limit's own field and was there before; every other text stays in the run's record.
    for (const text of [QUESTION, LOG, PROVIDER]) assert.ok(!JSON.stringify(receipt).includes(text), `${word}: ${text}`);
  }
  const passed = receiptOf(record('00000000-0000-4000-8000-000000000002', { nodes: reviewed }, 'passed'));
  assert.equal(passed.startedAt, START);
  for (const key of ['stopCause', 'fastLaneStop', 'checksNotApplicable']) assert.ok(!Object.hasOwn(passed, key), key);
  for (const [extra, word] of [[FAST_CHECK, 'checks'], [FAST_REVIEW, 'findings']]) {
    const planned = receiptOf(record('00000000-0000-4000-8000-000000000003', extra));
    assert.deepEqual([planned.stopCause, planned.fastLaneStop], [word, true]);
  }
  assert.equal(receiptOf(record('00000000-0000-4000-8000-000000000004', { nodes: reviewed, checksNotApplicable: { state: 'not-applicable', file: 'x', line: 'y' } }, 'passed')).checksNotApplicable, true);
});

const nodesOf = (states) => ({ nodes: Object.entries(states ?? {}).map(([node, state]) => ({ node, state })) });
// A project on a computer that ran its builds, with their receipts on the ledger of a bare remote.
function ledgerRemote(receipts, root = tmp()) {
  const remote = path.join(root, 'remote.git'), source = path.join(root, 'source');
  git(root, 'init', '-q', '--bare', '-b', 'main', remote);
  git(root, 'clone', '-q', remote, source);
  for (const [k, v] of [['user.name', 'tester'], ['user.email', 'tester@example.com'], ['maintenance.auto', 'false']]) git(source, 'config', k, v);
  fs.writeFileSync(path.join(source, 'app.txt'), 'v1\n');
  git(source, 'add', '-A'); git(source, 'commit', '-qm', 'app'); git(source, 'push', '-q', 'origin', 'HEAD:main');
  git(source, 'checkout', '-q', '-b', 'hb/backlog');
  fs.mkdirSync(path.join(source, 'receipts/DH-1'), { recursive: true });
  receipts.forEach((r, i) => {
    const at = r.at ?? '2026-11-07T09:00:00.000Z';
    fs.writeFileSync(path.join(source, 'receipts/DH-1', `${at.replace(/[-:.]/g, '')}-run-${String(i).padStart(8, '0')}.json`), JSON.stringify({ ...r, at }));
  });
  git(source, 'add', '-A'); git(source, 'commit', '-qm', 'receipts'); git(source, 'push', '-q', 'origin', 'hb/backlog');
  return { root, remote };
}
const cloneOf = ({ root, remote }, name) => { git(root, 'clone', '-q', remote, path.join(root, name)); return path.join(root, name); };
const printed = (project) => {
  const r = spawnSync(process.execPath, [HB, '--project', project, 'runs', 'report', '--days', '1', '--end', '2026-11-07'], { encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.split('\n'), at = lines.indexOf(HEADER);
  assert.ok(at > 0, `the Builds table names every reason:\n${r.stdout}`);
  return { first: lines[0], text: r.stdout, builds: lines.slice(at, lines.indexOf('', at)) };
};
const keepRecords = (project, records) => {
  const state = path.join(project, '.hornbook');
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(state, 'runs.jsonl'), records.map((r) => {
    const artifacts = path.join(state, 'records', r.run);
    fs.mkdirSync(artifacts, { recursive: true });
    fs.writeFileSync(path.join(artifacts, 'run-record.json'), JSON.stringify(r));
    return JSON.stringify({ run: r.run, workflow: r.workflow, verdict: r.verdict, release: r.provenance.release, artifacts });
  }).join('\n') + '\n');
};

test('a clone without run records prints the same Builds table from the receipts', () => {
  const twice = { ...reviewed, 'review-r2': 'completed' };
  const builds = [
    record('first', { nodes: reviewed }, 'passed'), record('second', { nodes: twice }, 'passed'),
    ...Object.entries(STOPPED).map(([name, extra]) => record(name, extra)),
    record('cut-off', { status: 'cancelled', problems: ['gate final-gate is absent'], nodes: { implement: 'running' } }),
    record('fast-check', FAST_CHECK), record('fast-review', FAST_REVIEW),
    record('no-checks', { nodes: reviewed, checksNotApplicable: { state: 'not-applicable' } }, 'passed'),
    { ...record('other-release', { nodes: reviewed }, 'passed'), provenance: { task: 'DH-1', release: 'rel-2' } },
    record('other-day', { nodes: reviewed, startedAt: '2026-11-06T23:59:00.000Z' }, 'passed'),
  ];
  const receipts = builds.map((r) => receiptOf({ ...r, tokens: nodesOf(r.nodes) }));
  // An earlier receipt of a run gives way to its newest one.
  receipts.unshift({ ...receipts[0], verdict: 'blocked', stopCause: 'unfinished', at: '2026-11-07T08:30:00.000Z' });
  const ledger = ledgerRemote(receipts);
  const counted = builds.length - 1;

  const plain = path.join(ledger.root, 'records-only');
  fs.mkdirSync(plain); keepRecords(plain, builds);
  const local = printed(plain);
  assert.deepEqual(CAUSES.map((c) => cells(local.text)[c]), [0, 1, 1, 1, 1, 1, 1, 0, 0]);
  assert.match(local.first, /ledger hb\/backlog not read/, 'an unreadable ledger is named');

  const clone = cloneOf(ledger, 'clone');
  const fromLedger = printed(clone);
  assert.deepEqual(fromLedger.builds, local.builds);
  assert.match(fromLedger.first, new RegExp(`; ${counted} builds from receipts`));

  const linked = path.join(ledger.root, 'linked');
  git(clone, 'worktree', 'add', '-q', '--detach', linked, 'origin/main');
  assert.deepEqual(printed(linked).builds, local.builds);

  // Records of some builds beside every receipt: no build counts twice.
  keepRecords(clone, builds.slice(0, 5));
  const both = printed(clone);
  assert.deepEqual(both.builds, local.builds);
  assert.match(both.first, new RegExp(`; ${counted - 5} builds from receipts`));

  // The ledger on a private workflow remote, with nothing of it on origin.
  const routed = cloneOf(ledger, 'routed');
  const publicRepo = path.join(ledger.root, 'public.git');
  git(ledger.root, 'init', '-q', '--bare', '-b', 'main', publicRepo);
  git(routed, 'push', '-q', publicRepo, 'main');
  git(routed, 'remote', 'rename', 'origin', 'hb-private');
  git(routed, 'remote', 'add', 'origin', publicRepo);
  fs.writeFileSync(path.join(routed, 'hornbook.json'), JSON.stringify({ name: 'shop', version: '1.0.0', workflowRemote: 'hb-private' }));
  git(routed, 'fetch', '-q', 'hb-private', `+refs/heads/hb/backlog:${runRoute(routed).ref('hb/backlog')}`);
  git(routed, 'update-ref', '-d', 'refs/remotes/hb-private/hb/backlog');
  const route = printed(routed);
  assert.deepEqual(route.builds, local.builds);
  assert.match(route.first, new RegExp(`; ${counted} builds from receipts`));
});

test('an older receipt counts only for what it can show, and an unknown word as not recorded', () => {
  const old = (run, states, extra = {}) => ({ task: 'DH-1', type: 'run', run, node: 'run', release: 'rel-1', verdict: 'blocked', stopped: null, tokens: nodesOf(states), ...extra });
  const cycle = { ...reviewed, 'review-cycle': 'failed', 'final-gate': 'failed' };
  const clone = cloneOf(ledgerRemote([
    old('limit', { implement: 'completed' }, { stopped: 'token limit' }),
    old('cut-off', { implement: 'running' }),
    old('findings', cycle),
    // Each of these leaves a doubt: a build step, a check after the review, a fix check, the fast lane's own review stop.
    old('build', { ...cycle, implement: 'failed' }), old('final', { ...reviewed, 'final-gate': 'failed' }), old('fix-check', { ...cycle, 'fix-check-r1': 'failed' }),
    old('fast-lane', { ...cycle, 'save-review-r1': 'failed' }), old('no-steps', {}, { tokens: undefined }),
    old('newer', cycle, { stopCause: 'weather', startedAt: START }),
    // Two written on the day after the window: without a start that day counts, with one the start does.
    old('later', cycle, { at: '2026-11-08T01:00:00.000Z' }), old('overnight', {}, { stopCause: 'checks', startedAt: START, at: '2026-11-08T01:00:00.000Z' }),
  ]), 'clone');
  const row = cells(printed(clone).text);
  assert.deepEqual([row.Builds, row.Blocked, row.Interrupted], [9, 9, 1]);
  assert.deepEqual(CAUSES.map((c) => row[c]), [0, 0, 0, 1, 1, 0, 1, 0, 6]);
  assert.equal(row.Blocked, CAUSES.reduce((sum, c) => sum + row[c], 0));
});
