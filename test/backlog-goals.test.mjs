// DH-1299: goal questions in docs/goals.md and hb task goals show|review, one test per acceptance criterion, in throwaway
// ledgers. Clock values are passed in (--now), never read.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parseQuestions } from '../components/backlog/lib/goals.mjs';
import { parseTaskArgs, taskWritesWorkflowRefs } from '../components/backlog/lib/task-args.mjs';
import { git, ledgerTip, run, setup, snapshot, task } from './backlog-helpers.mjs';
import { NOW, repoRoot, tipOf } from './backlog-optimisation-helpers.mjs';

const GOALS = [
  '# Goals', '', '**The goal: ship.**', '', '1. **G1 Speed.** Fast.', '2. **G2 Quality.** Holds.', '',
  '## Goal questions', '',
  '- Q0.1 Does it ship? (check: `hb metrics`)',
  '- Q1.1 Is it fast? (check: `hb runs report`)',
  '- Q2.1 Does it hold? (check: a stated inspection of the release notes)',
  '',
].join('\n');

// A ledger holding one open task, DH-1, with the questions above and a manifest at version 1.4.7.
function fresh() {
  const p = snapshot('goals', () => setup(1));
  fs.mkdirSync(path.join(p.project, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(p.project, 'docs/goals.md'), GOALS);
  fs.writeFileSync(path.join(p.project, 'hornbook.json'), JSON.stringify({ name: 'demo', version: '1.4.7' }));
  return p;
}

const answers = (map) => Object.entries(map).flatMap(([id, a]) => ['--answer', `${id}=${a}`]);
const review = (p, args) => run(p.project, ['goals', 'review', ...args, '--now', NOW, '--json'], { as: 'claude:coord' });
const show = (p) => task(p.project, ['goals', 'show', '--json', '--now', NOW], { env: { HB_FETCH_WINDOW: '0' } });
const lines = (p) => {
  const tip = ledgerTip(p.remote);
  if (!git(p.remote, 'ls-tree', '--name-only', tip, 'goal-reviews.jsonl')) return [];
  return git(p.remote, 'show', `${tip}:goal-reviews.jsonl`).split('\n').filter(Boolean).map((l) => JSON.parse(l));
};
const taskFile = (p, id) => {
  const tip = ledgerTip(p.remote);
  const file = git(p.remote, 'ls-tree', '--name-only', tip, 'tasks/').split('\n').find((f) => f.startsWith(`tasks/${id.toLowerCase()} - `));
  return file ? git(p.remote, 'show', `${tip}:${file}`) : null;
};
const ALL_YES = { 'Q0.1': 'yes:ok', 'Q1.1': 'yes:ok', 'Q2.1': 'yes:ok' };

test('docs/goals.md carries the questions', () => {
  const qs = parseQuestions(fs.readFileSync(path.join(repoRoot, 'docs/goals.md'), 'utf8'));
  assert.deepEqual(qs.filter((q) => q.goal === 0).map((q) => q.question), [
    'Can a mid-level agent at medium reasoning effort coordinate a project with hb?',
    'Does hb keep unnecessary human intervention to a minimum?',
    'Can a person reach their objective without excessive complexity or training?',
    'Are the current workflows still aligned with the original product goals?',
    "Has any new feature added friction that conflicts with hb's core principles?",
  ]);
  for (const g of [1, 2, 3, 4, 5, 6]) assert.ok(qs.some((q) => q.goal === g), `no question under G${g}`);
  for (const q of qs) assert.ok(q.check, `${q.id} has no check`);
  assert.throws(() => parseQuestions('## Goal questions\n- Q1.1 no check here\n'), /not a goal question line/);
  assert.throws(() => parseQuestions('## Goal questions\n- Q7.1 Is there a seventh goal? (check: a look)\n'), /not a goal question line/);
});

test('show lists answers', () => {
  const p = fresh();
  const before = show(p);
  assert.equal(before.cycle, '1.4');
  assert.equal(before.lastReview, null);
  assert.deepEqual(before.questions.map((q) => [q.id, q.answer, q.date, q.evidence]), [['Q0.1', null, null, null], ['Q1.1', null, null, null], ['Q2.1', null, null, null]]);
  const r = review(p, answers({ 'Q0.1': 'yes:DH-9 shipped', 'Q1.1': 'yes:lead time 2 days', 'Q2.1': 'yes:pass rate 96%' }));
  assert.equal(r.status, 0, r.stderr);
  const after = show(p);
  assert.deepEqual(after.lastReview, { id: 'GR1', time: '2026-11-06T12:00:00.000Z', actor: 'claude:coord', cycle: '1.4' });
  assert.equal(after.cycle, '1.4');
  assert.deepEqual(after.questions.map((q) => [q.id, q.answer, q.date, q.evidence, q.check]), [
    ['Q0.1', 'yes', '2026-11-06', 'DH-9 shipped', '`hb metrics`'],
    ['Q1.1', 'yes', '2026-11-06', 'lead time 2 days', '`hb runs report`'],
    ['Q2.1', 'yes', '2026-11-06', 'pass rate 96%', 'a stated inspection of the release notes'],
  ]);
});

test('review records one event', () => {
  const p = fresh();
  const refusedWith = (args, pattern) => {
    const before = tipOf(p.remote);
    const r = review(p, args);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, pattern);
    assert.equal(tipOf(p.remote), before, 'a refused review moved the ledger');
  };
  refusedWith(answers({ ...ALL_YES, 'Q9.1': 'yes:x' }), /unknown question Q9\.1/);
  refusedWith(answers({ 'Q0.1': 'yes:ok', 'Q1.1': 'yes:ok' }), /unanswered: Q2\.1/);
  refusedWith(answers({ ...ALL_YES, 'Q1.1': 'maybe:ok' }), /must be yes, partly, no/);
  refusedWith(answers({ ...ALL_YES, 'Q1.1': 'yes:' }), /needs evidence/);
  assert.deepEqual(lines(p), []);
  const r = review(p, answers(ALL_YES));
  assert.equal(r.status, 0, r.stderr);
  const written = lines(p);
  assert.equal(written.length, 1);
  assert.deepEqual(written[0].answers.map((a) => a.id), ['Q0.1', 'Q1.1', 'Q2.1']);
  assert.match(git(p.remote, 'log', '-1', '--format=%B', ledgerTip(p.remote)), /^Hb-Actor: claude:coord$/m);
  assert.equal(taskWritesWorkflowRefs(['goals', 'review', '--answer', 'Q0.1=yes:x', '--as', 'claude:coord']), true);
  assert.equal(taskWritesWorkflowRefs(['goals', 'show']), false);
});

test('a path directly behind the answer stays out of the review', () => {
  const p = fresh();
  const r = review(p, answers({ ...ALL_YES, 'Q0.1': 'yes:/srv/anna-nowak/report.md shows it' }));
  assert.equal(r.status, 0, r.stderr);
  assert.equal(lines(p)[0].answers[0].evidence, '<path> shows it');
  assert.match(r.stderr, /^note: hb saved --answer as: Q0\.1=yes:<path> shows it$/m);
});

test('weak answers are filed', () => {
  const p = fresh();
  const r = review(p, [...answers({ 'Q0.1': 'partly:two of five builds passed', 'Q1.1': 'no:lead time doubled', 'Q2.1': 'yes:ok' }), '--add-to', 'Q1.1=DH-1']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout).results, [
    { question: 'Q0.1', answer: 'partly', filed: true, task: 'DH-2', ledger: JSON.parse(r.stdout).results[0].ledger },
    { question: 'Q1.1', answer: 'no', filed: true, lesson: true, task: 'DH-1' },
  ]);
  const idea = taskFile(p, 'DH-2');
  assert.match(idea, /^title: 'Goal review Q0\.1: Does it ship\?'$/m);
  assert.match(idea, /Goal review GR1 /);
  assert.match(idea, /^Cause: goal-review:Q0\.1$/m);
  assert.match(idea, /two of five builds passed/);
  assert.match(taskFile(p, 'DH-1'), /^- 2026-11-06: Goal review GR1: Q1\.1 no, Is it fast\? Evidence: lead time doubled$/m);
  assert.equal(taskFile(p, 'DH-3'), null, 'the yes answer filed something');
});

test('a failed filing keeps the review', () => {
  const p = fresh();
  assert.equal(review(p, answers({ ...ALL_YES, 'Q0.1': 'partly:first' })).status, 0);
  const r = review(p, [...answers({ ...ALL_YES, 'Q0.1': 'partly:second' }), '--add-to', 'Q2.1=DH-1']);
  assert.equal(r.status, 1, r.stderr);
  assert.deepEqual(lines(p).map((l) => l.id), ['GR1', 'GR2']);
  assert.deepEqual(JSON.parse(r.stdout).results, [
    { question: 'Q0.1', answer: 'partly', filed: false, reason: 'duplicate', task: 'DH-2' },
    { question: 'Q2.1', answer: 'yes', filed: false, reason: 'answered yes', task: 'DH-1' },
  ]);
  const text = run(p.project, ['goals', 'review', ...answers({ ...ALL_YES, 'Q0.1': 'no:third' }), '--now', NOW], { as: 'claude:coord' });
  assert.equal(text.status, 1);
  assert.match(text.stdout, /^Q0\.1 no: not filed \(duplicate, DH-2\)$/m);
  assert.equal(lines(p).length, 3);
  assert.equal(taskFile(p, 'DH-3'), null);
});

test('other commands are unaffected', () => {
  assert.deepEqual(parseTaskArgs(['interpret', 'DH-1', '--answer', 'A']).answer, ['A']);
  assert.deepEqual(parseTaskArgs(['goals', 'review', '--answer', 'Q0.1=yes:a', '--answer', 'Q1.1=no:b', '--add-to', 'Q1.1=DH-1']).answer, ['Q0.1=yes:a', 'Q1.1=no:b']);
  const p = fresh();
  assert.equal(review(p, answers(ALL_YES)).status, 0);
  assert.equal(task(p.project, ['list', '--json'], { env: { HB_FETCH_WINDOW: '0' } }).tasks.length, 1);
  assert.equal(task(p.project, ['status', 'DH-1', '--json'], { env: { HB_FETCH_WINDOW: '0' } }).id, 'DH-1');
});
