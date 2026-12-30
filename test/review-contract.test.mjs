import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { expandRounds } from '../src/build.mjs';
import * as runVerify from '../src/run-verify.mjs';
import * as verdictRecording from '../src/verdict-recording.mjs';

const archon = { ...runVerify, ...verdictRecording };
const { buildBatch, reviewContract, reviewProblems } = archon;

const yaml = fs.readFileSync('components/workflows/hornbook-task/hornbook-task.yaml', 'utf8');
const expanded = expandRounds(yaml, 'hornbook-task.yaml');
const output = { policy: 'defects-only-v1', blockers: [], advice: [{ id: 'A', text: 'Consider this.' }], coverage: [] };
const run = 'r1';
const node = { nodeId: 'review-r1', state: 'completed', execution: { attempt: { id: 'a' } } };
const events = (o) => [
  { workflow_run_id: run, event_type: 'node_started', step_name: 'review-r1', data: { attempt: { id: 'a' } } },
  { workflow_run_id: run, event_type: 'node_completed', step_name: 'review-r1', data: { attempt: { id: 'a' }, node_output: JSON.stringify(o) } },
];
const saved = (o) => ({ n: 1, head: 'h', tree: 't', policy: o.policy, verdict: o.blockers.length ? 'changes' : 'approve', findings: o.blockers.map((f) => ({ ...f, severity: 'blocker' })), advice: o.advice, coverage: o.coverage });

test('the pinned workflow identifies the output contract', () => {
  assert.equal(reviewContract(expanded), 'defects-only-v1');
  assert.equal(reviewContract(expanded.replace('defects-only-v1', 'unknown')), null);
  // A build that started before the reviewer was asked per criterion ran on the form without `criteria`.
  const unasked = expanded.replace(/\n +criteria:\n[\s\S]*?(?=\n +required: \[policy)/g, '').replaceAll('coverage, criteria]', 'coverage]');
  assert.notEqual(unasked, expanded, 'the form has the field');
  assert.equal(reviewContract(unasked), 'defects-only-v1');
  const old = fs.readFileSync('test/fixtures/legacy-review-workflow.yaml', 'utf8');
  assert.equal(reviewContract(old), 'legacy');
  assert.equal(reviewContract(old.replace('    prompt:', '    maxBudgetUsd: 10\n    prompt:')), 'legacy');
  assert.equal(reviewContract(old.replace('type: array', 'type: string')), null);
  assert.equal(reviewContract(old.replace('[approve, changes]', '[approve, reject]')), null);
  assert.equal(reviewContract(old.replace('required: [verdict, findings]', 'required: [verdict]')), null);
});

test('node output, blockers, advice and coverage must match the saved evidence', () => {
  assert.deepEqual(reviewProblems([node], [saved(output)], events(output), run, output.policy), []);
  const changed = saved(output); changed.advice = [];
  assert.match(reviewProblems([node], [changed], events(output), run, output.policy).join(), /review mismatch/);
  const malformed = { ...output, policy: 'unknown' };
  assert.match(reviewProblems([node], [saved(output)], events(malformed), run, output.policy).join(), /unconfirmed/);
  const duplicate = events(output);
  duplicate[1].data.node_output = '{"policy":"defects-only-v1","blockers":[],"advice":[{"id":"A","id":"A","text":"Consider this."}],"coverage":[]}';
  assert.match(reviewProblems([node], [saved(output)], duplicate, run, output.policy).join(), /unconfirmed/);
  const truncated = events(output); truncated[1].data.node_output_truncated = true;
  assert.match(reviewProblems([node], [saved(output)], truncated, run, output.policy).join(), /unconfirmed/);
  const old = [{ n: 1, verdict: 'approve' }];
  assert.deepEqual(reviewProblems([node], old, events({ verdict: 'approve' }), run, 'legacy'), []);
});

test('coverage accepts the separate fields and an exact joined reference, and refuses a mismatch or ambiguity', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'review-coverage-'));
  try {
    const git = (...args) => { const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8', windowsHide: true }); assert.equal(r.status, 0, r.stderr); };
    git('init', '-q'); git('config', 'user.name', 'Test'); git('config', 'user.email', 'test@example.invalid'); git('commit', '--allow-empty', '-qm', 'base');
    const gate = path.resolve('components/workflows/.shared/gate.mjs');
    const call = (cmd, n, payload) => spawnSync(process.execPath, [gate, cmd, 'art', String(n), ...(cmd === 'save-review' ? ['defects-only-v1'] : [])], {
      cwd: dir, input: payload === undefined ? '' : JSON.stringify(payload), encoding: 'utf8', windowsHide: true,
      env: { ...process.env, WORKFLOW_ID: run, ARCHON_NODE_EXECUTION: JSON.stringify({ runId: run, path: (cmd === 'head' ? 'review-head' : cmd) + '-r' + n }) },
    });
    const coverage = [
      { receipt: 'receipts/DH-1/source.json', finding: 'F1', result: 'resolved' },
      { receipt: 'run:r1:review-r1#F2', finding: 'F2', result: 'unresolved' },
    ];
    assert.equal(call('head', 1).status, 0);
    const accepted = call('save-review', 1, { ...output, coverage });
    assert.equal(accepted.status, 0, accepted.stderr);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'art/reviews/01.json'))).coverage, coverage);
    for (const entry of [
      { receipt: 'receipts/DH-1/source.json#other', finding: 'F1', result: 'resolved' },
      { receipt: 'run:r1:review-r1#F2#F3', finding: 'F2', result: 'resolved' },
      { receipt: '#F1', finding: 'F1', result: 'resolved' },
    ]) {
      fs.rmSync(path.join(dir, 'art'), { recursive: true });
      assert.equal(call('head', 1).status, 0);
      const refused = call('save-review', 1, { ...output, coverage: [entry] });
      assert.notEqual(refused.status, 0, `${entry.receipt} is refused`);
      assert.match(refused.stderr, /malformed coverage/);
      assert.equal(fs.existsSync(path.join(dir, 'art/reviews/01.json')), false, 'nothing is saved');
    }
  } finally { removeFolder(dir); }
});

test('answers per criterion are saved, recorded and compared, and never stop a build', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'review-criteria-'));
  try {
    const git = (...args) => { const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8', windowsHide: true }); assert.equal(r.status, 0, r.stderr); };
    git('init', '-q'); git('config', 'user.name', 'Test'); git('config', 'user.email', 'test@example.invalid'); git('commit', '--allow-empty', '-qm', 'base');
    const gate = path.resolve('components/workflows/.shared/gate.mjs');
    const call = (cmd, payload) => {
      const r = spawnSync(process.execPath, [gate, cmd, 'art', '1', ...(cmd === 'save-review' ? ['defects-only-v1'] : [])], {
        cwd: dir, input: payload === undefined ? '' : JSON.stringify(payload), encoding: 'utf8', windowsHide: true,
        env: { ...process.env, WORKFLOW_ID: run, ARCHON_NODE_EXECUTION: JSON.stringify({ runId: run, path: (cmd === 'head' ? 'review-head' : cmd) + '-r1' }) },
      });
      assert.equal(r.status, 0, r.stderr);
    };
    const receiptOf = (review) => buildBatch({ workflow: 'hornbook-task', run, provenance: { task: 'DH-1' }, nodes: {} },
      { actor: 'claude:coord', artifacts: path.join(dir, 'art'), status: { batchBaseline: 'base' }, head: review.head, tree: review.tree }).batch.receipts[1];
    const save = (o) => {
      fs.rmSync(path.join(dir, 'art'), { recursive: true, force: true });
      call('head'); call('save-review', o);
      return JSON.parse(fs.readFileSync(path.join(dir, 'art/reviews/01.json')));
    };
    const unknown = { criterion: 99, answer: 'met', place: 'docs/a.md:3' };
    for (const criteria of [[{ criterion: 1, answer: 'not met', place: 'src/a.mjs:1' }], [], [unknown, unknown]]) {
      const o = { ...output, criteria };
      const review = save(o);
      assert.equal(review.verdict, 'approve');
      assert.deepEqual(reviewProblems([node], [review], events(o), run, output.policy), []);
      assert.deepEqual(receiptOf(review).criteria, criteria);
      const changed = { ...review, criteria: [{ criterion: 1, answer: 'met', place: 'elsewhere' }] };
      assert.match(reviewProblems([node], [changed], events(o), run, output.policy).join(), /saved review content differs/);
    }
    // Joined here, so that no home folder stands in this file.
    const home = ['', 'home', 'someone', 'notes.md'].join('/');
    const [answer] = receiptOf(save({ ...output, criteria: [{ criterion: 1, answer: 'met', place: `src/a.mjs:1 and ${home}` }] })).criteria;
    assert.equal(answer.place, 'src/a.mjs:1 and <path>');
    // A review that was not asked passes as before and records no list.
    const review = save(output);
    assert.deepEqual(reviewProblems([node], [review], events(output), run, output.policy), []);
    assert.equal('criteria' in receiptOf(review), false);
  } finally { removeFolder(dir); }
});

test('a gate routes advice-only forward and a blocker to repair', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'review-contract-'));
  const git = (...args) => { const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8', windowsHide: true }); assert.equal(r.status, 0, r.stderr); };
  git('init', '-q'); git('config', 'user.name', 'Test'); git('config', 'user.email', 'test@example.invalid'); git('commit', '--allow-empty', '-qm', 'base');
  const gate = path.resolve('components/workflows/.shared/gate.mjs');
  const call = (cmd, n, payload) => spawnSync(process.execPath, [gate, cmd, 'art', String(n), ...(cmd === 'save-review' ? ['defects-only-v1'] : [])], {
    cwd: dir, input: payload === undefined ? '' : JSON.stringify(payload), encoding: 'utf8', windowsHide: true,
    env: { ...process.env, WORKFLOW_ID: run, ARCHON_NODE_EXECUTION: JSON.stringify({ runId: run, path: (cmd === 'head' ? 'review-head' : cmd) + '-r' + n }) },
  });
  assert.equal(call('head', 1).status, 0);
  assert.equal(call('save-review', 1, output).status, 0);
  assert.equal(call('fix-route', 1).stdout.trim(), 'skip');
  const review = JSON.parse(fs.readFileSync(path.join(dir, 'art/reviews/01.json')));
  assert.deepEqual(review.findings, []); assert.deepEqual(review.advice, output.advice);
  const { batch } = buildBatch({ workflow: 'hornbook-task', run, provenance: { task: 'DH-1' }, nodes: {} },
    { actor: 'claude:coord', artifacts: path.join(dir, 'art'), status: { batchBaseline: 'base' }, head: review.head, tree: review.tree });
  assert.deepEqual(batch.receipts[1].advice, output.advice);
  assert.equal(batch.receipts[1].policy, output.policy);

  fs.rmSync(path.join(dir, 'art'), { recursive: true });
  assert.equal(call('head', 1).status, 0);
  const blocked = { ...output, blockers: [{ id: 'B', text: 'Broken.' }] };
  assert.equal(call('save-review', 1, blocked).status, 0);
  assert.equal(call('fix-route', 1).stdout.trim(), 'fix');
  fs.rmSync(path.join(dir, 'art'), { recursive: true });
  assert.equal(call('head', 1).status, 0);
  assert.notEqual(call('save-review', 1, { verdict: 'approve', findings: [] }).status, 0);
});

const failed = (data) => ({ workflow_run_id: run, event_type: 'node_failed', step_name: 'review-r1', data });
const resumed = (failure) => [
  { workflow_run_id: run, event_type: 'node_started', step_name: 'review-r1', data: { attempt: { id: 'x' } } },
  failure,
  ...events(output),
];

test('a review that failed at a usage limit and completed after the resume is confirmed', () => {
  assert.deepEqual(reviewProblems([node], [saved(output)], resumed(failed({ attempt: { id: 'x' }, error: 'usage limit' })), run, output.policy), []);
});

test('review output that cannot be tied to one completed attempt is still refused', () => {
  assert.match(reviewProblems([node], [saved(output)], resumed(failed({ attempt: { id: 'a' } })), run, output.policy).join(), /review unconfirmed/);
  assert.match(reviewProblems([node], [saved(output)], resumed(failed({ error: 'usage limit' })), run, output.policy).join(), /review unconfirmed/);
  const twice = resumed(failed({ attempt: { id: 'x' } })); twice.push(twice.at(-1));
  assert.match(reviewProblems([node], [saved(output)], twice, run, output.policy).join(), /review unconfirmed/);
});
