import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { resumeDecision } from '../src/run-resume.mjs';
import { fixtures, run, task, taskPath } from './backlog-helpers.mjs';

const question = 'coordinator: Which interpretation?';
const action = 'coordinator: Complete the action';

// A task with four criteria whose run r1 stopped on `question` and `action`, as backlog-decision.test.mjs builds a stop.
function stopped() {
  const { project } = fixtures.tasks(1);
  const file = taskPath(project, 'DH-1');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('- [ ] #1 It works', [1, 2, 3, 4].map((n) => `- [ ] #${n} Part ${n} works`).join('\n')));
  task(project, ['save', 'DH-1', '--json'], { as: 'claude:coord' });
  const env = { HB_FETCH_WINDOW: '0' };
  const show = () => task(project, ['show', 'DH-1', '--json'], { env });
  const { version } = show();
  const artifacts = path.join(project, 'stop-artifacts');
  fs.mkdirSync(artifacts);
  fs.mkdirSync(path.join(project, '.harness'), { recursive: true });
  fs.writeFileSync(path.join(project, '.harness/runs.jsonl'), JSON.stringify({ run: 'r1', workflow: 'hornbook-task', artifacts }) + '\n');
  fs.writeFileSync(path.join(artifacts, 'run-record.json'), JSON.stringify({ run: 'r1', status: 'failed', completedAt: '2026-01-01T00:00:00Z', provenance: { criteriaSnapshot: { id: 'DH-1', version: version.slice(0, 12) } } }));
  fs.writeFileSync(path.join(artifacts, 'task-context.json'), JSON.stringify({ id: 'DH-1', version }));
  fs.writeFileSync(path.join(artifacts, 'implement-diagnostic.json'), JSON.stringify({ blocked: true, coordinatorItems: [question, action] }));
  const interpret = (item, ...args) => run(project, ['interpret', 'DH-1', '--run', 'r1', '--question', item, ...args], { as: 'human:robert', env });
  const kept = () => (show().interpretations ?? []).map((d) => [d.question, d.criterion ?? null, d.answer ?? d.done]).sort();
  return { interpret, kept };
}

test('one call answers an item for two criteria and keeps both answers', () => {
  const { interpret, kept } = stopped();
  const r = interpret(question, '--criterion', '1', '--answer', 'A', '--criterion', '3', '--answer', 'B', '--widen-scope', 'no');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(kept(), [[question, 1, 'A'], [question, 3, 'B']]);
});

test('a later call adds an answer for another criterion of an answered item', () => {
  const { interpret, kept } = stopped();
  const first = interpret(question, '--criterion', '1', '--answer', 'A', '--widen-scope', 'no');
  assert.equal(first.status, 0, first.stderr);
  const later = interpret(question, '--criterion', '4', '--answer', 'D', '--widen-scope', 'no');
  assert.equal(later.status, 0, later.stderr);
  assert.deepEqual(kept(), [[question, 1, 'A'], [question, 4, 'D']]);
});

test('a malformed multi-answer call records nothing', () => {
  const { interpret, kept } = stopped();
  const refused = (pairs) => {
    const before = kept();
    assert.notEqual(interpret(question, ...pairs, '--widen-scope', 'no').status, 0, pairs.join(' '));
    assert.deepEqual(kept(), before, pairs.join(' '));
  };
  refused(['--criterion', '1', '--criterion', '3', '--answer', 'A']); // counts differ
  refused(['--criterion', '1', '--answer', 'A', '--criterion', '1', '--answer', 'B']); // a criterion repeats
  refused(['--criterion', '1', '--answer', 'A', '--criterion', '9', '--answer', 'B']); // criterion 9 does not exist
  assert.equal(interpret(question, '--criterion', '2', '--answer', 'B', '--widen-scope', 'no').status, 0);
  refused(['--criterion', '1', '--answer', 'A', '--criterion', '2', '--answer', 'B']); // criterion 2 already has a decision
});

test('a repeated answer and a mix of done and criterion answers stay refused', () => {
  const { interpret, kept } = stopped();
  assert.equal(interpret(question, '--criterion', '1', '--answer', 'A', '--widen-scope', 'no').status, 0);
  assert.match(interpret(question, '--criterion', '1', '--answer', 'Again', '--widen-scope', 'no').stderr, /already has a decision/);
  assert.match(interpret(question, '--done', 'Completed').stderr, /already has a decision/);
  assert.equal(interpret(action, '--done', 'Completed').status, 0);
  assert.match(interpret(action, '--criterion', '2', '--answer', 'B', '--widen-scope', 'no').stderr, /already has a decision/);
  assert.deepEqual(kept(), [[action, null, 'Completed'], [question, 1, 'A']]);
});

test('a decision hb would save in other words is refused with those words, and recorded once it is reworded', () => {
  const { interpret, kept } = stopped();
  for (const [option, item, args] of [['--answer', question, (text) => ['--criterion', '1', '--answer', text, '--widen-scope', 'no']], ['--done', action, (text) => ['--done', text]]]) {
    const before = kept();
    const r = interpret(item, ...args('the page /shop/cart shows it'));
    assert.notEqual(r.status, 0, `${option} was recorded`);
    assert.match(r.stderr, new RegExp(`${option}[^\\n]*: the page <path> shows it`));
    assert.doesNotMatch(r.stderr, /shop/);
    assert.deepEqual(kept(), before, `${option} wrote something`);
    const again = interpret(item, ...args('the cart page shows it'));
    assert.equal(again.status, 0, again.stderr);
  }
  assert.deepEqual(kept(), [[action, null, 'the cart page shows it'], [question, 1, 'the cart page shows it']]);
});

test('a stop whose one item has two criterion answers is not blocked', () => {
  const version = 'a'.repeat(64);
  const record = { run: 'r1', status: 'failed', artifacts: '/r1', completedAt: '2026-01-01T00:00:00Z', provenance: { criteriaSnapshot: { id: 'DH-1', version: version.slice(0, 12) } } };
  const options = { task: 'DH-1', version, branch: 'hb/task/DH-1', lines: [{ run: 'r1', workflow: 'hornbook-task', at: '2026-01-01T00:00:00Z', artifacts: '/r1' }], readRecord: () => record, readDiagnostic: () => ({ blocked: true, message: `coordinator-owned work stops retries; ${question}`, coordinatorItems: [question] }) };
  const decision = (criterion, answer) => ({ run: 'r1', taskVersion: version, question, criterion, answer, at: '2026-01-02T00:00:00Z' });
  assert.notEqual(resumeDecision({ ...options, decisions: [decision(1, 'A'), decision(3, 'B')] }).action, 'blocked');
});
