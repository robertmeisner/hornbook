// DH-1742: hb optimise review, one group per acceptance criterion, in throwaway ledgers with an injected clock and an
// injected before-and-after comparison; the task script runs in this process. No network.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { task } from './backlog-helpers.mjs';
import { events, fresh, optimise } from './backlog-optimisation-helpers.mjs';
import { optimiseReview, reviewText, settle } from '../src/optimise-review.mjs';
import { projectIo } from '../src/pump.mjs';
import { checkPublic } from '../src/public-text.mjs';
import { statePath } from '../src/names.mjs';
import { HARNESS_GITIGNORE } from '../src/util.mjs';

const CLI = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const HOUR = 3600000;
const at = (iso) => () => Date.parse(iso);
// One whole-window comparison row as compareReport's pair() gives it.
const row = (measureId, before, after, { n = 5, eligible, dimensions = {}, cohort } = {}) => {
  const side = (value) => ({ value, sampleSize: n, ...(eligible !== undefined && { eligibleCount: eligible }) });
  return { measureId, dimensions, ...(cohort && { cohort }), before: side(before), after: side(after), difference: after - before, reason: null };
};
const report = (...comparisons) => () => ({ projects: [{ comparisons }] });
const runTask = (project, args) => task(project, args);
const add = (p, option, extra = []) => optimise(p, ['add', '--option', option, '--effect', 'faster builds', '--evidence', 'first look', '--status', 'unclear', ...extra]);
const review = (p, opts) => optimiseReview(p.project, { actor: 'claude:coord', env: {}, task: runTask, own: () => false, ...opts });
const gitStatus = (dir) => spawnSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: dir, encoding: 'utf8', windowsHide: true }).stdout;
const improvements = (p) => task(p.project, ['list', '--all', '--json']).tasks.filter((t) => t.title.startsWith('Optimisation O1'));

test('1: only the due entry gets one confirmation, with one a -> b per counted comparison', () => {
  const p = fresh();
  add(p, 'Batch the builds', ['--date', '2026-11-01']);
  add(p, 'Cut suite time', ['--now', '2026-11-15T09:00:00Z']);
  const before = events(p.remote).length;
  const r = review(p, {
    now: at('2026-11-15T12:00:00Z'),
    compare: report(row('quality.first_pass_builds', 0.5, 0.75), row('flow.cycle_time', 30 * HOUR, 22.5 * HOUR),
      row('flow.cycle_time', 1, 2, { dimensions: { release: 'r1' } }), row('quality.first_pass_builds', 0.9, 0.1, { n: 2, cohort: 'x' })),
  });
  const added = events(p.remote).slice(before);
  assert.deepEqual(added.map((e) => [e.event, e.id, e.status, e.date]), [['confirm', 'O1', 'works', '2026-11-15']]);
  assert.equal(added[0].evidence, 'review 2026-11-15: first-pass rate 0.50 -> 0.75; cycle time 30.0h -> 22.5h (14 days each side)');
  assert.deepEqual(r.counts, { measured: 1, kept: 1, dropped: 0, stillMeasuring: 0, notMeasured: 0, improvementsFiled: 0, draftsWritten: 0 });
  assert.match(reviewText(r), /measured 1, kept 1, dropped 0, still measuring 0, not measured 0, improvements filed 0, hb drafts written 0$/);
});

test('1: an entry last measured on its full 28-day windows is not measured again', () => {
  const p = fresh();
  add(p, 'Batch the builds', ['--date', '2026-10-01']);
  optimise(p, ['confirm', 'O1', '--evidence', 'review 2026-10-29: first-pass rate n/a; cycle time 30.0h -> 22.5h (28 days each side)']);
  const before = events(p.remote).length;
  assert.equal(review(p, { now: at('2026-11-30T12:00:00Z'), compare: () => assert.fail('not due') }).counts.measured, 0);
  assert.equal(events(p.remote).length, before);
});

// DH-3017: a review that could compare nothing.
const side = (value, n = 5) => ({ value, sampleSize: n });
const noDifference = (measureId, reason) => ({ measureId, dimensions: {}, before: side(null, 0), after: side(null, 0), difference: null, reason });

test('a review with nothing comparable says why, records nothing and leaves the entry due, also on its full 28 days', () => {
  const p = fresh();
  add(p, 'Batch the builds', ['--date', '2026-10-01', '--status', 'works']);
  // Reviews that measured nothing, one of them on the full windows, count as no review.
  for (const [day, days] of [['2026-10-15', 14], ['2026-10-29', 28]]) optimise(p, ['confirm', 'O1', '--status', 'unclear', '--date', day, '--evidence', `review ${day}: first-pass rate n/a; cycle time n/a (${days} days each side)`]);
  const before = events(p.remote).length;
  const why = (projects) => {
    const r = review(p, { now: at('2026-11-30T12:00:00Z'), compare: () => ({ projects: [projects] }) });
    assert.deepEqual(r.counts, { measured: 0, kept: 0, dropped: 0, stillMeasuring: 0, notMeasured: 1, improvementsFiled: 0, draftsWritten: 0 });
    assert.deepEqual([r.entries[0].id, r.entries[0].before, r.entries[0].status], ['O1', 'works', 'not measured']);
    assert.ok(reviewText(r).startsWith(`O1 not measured: ${r.entries[0].reason}\nmeasured 0, `), reviewText(r));
    return r.entries[0].reason;
  };
  assert.equal(why({ anchor: { status: 'unavailable', reason: 'no change of that name' } }), 'no change of that name');
  // Each reason once, from the whole-window rows of the two measures only.
  assert.equal(why({ comparisons: [noDifference('quality.first_pass_builds', 'mixed cohort'), noDifference('flow.cycle_time', 'mixed cohort'),
    row('flow.cycle_time', 1, 2, { n: 2 }), noDifference('task.usd', 'not read here')] }), 'mixed cohort; fewer than 3 builds or tasks on a side');
  assert.equal(why({ comparisons: [] }), 'no build or task was recorded around the change');
  assert.equal(events(p.remote).length, before, 'a review that measured nothing wrote the log');
  // One figure settles it as it always did.
  const real = review(p, { now: at('2026-11-30T12:00:00Z'), compare: report(row('flow.cycle_time', 30 * HOUR, 22.5 * HOUR)) });
  assert.deepEqual([real.counts.measured, real.counts.stillMeasuring, real.counts.notMeasured, real.entries[0].status], [1, 1, 0, 'unclear']);
  assert.equal(events(p.remote).at(-1).evidence, 'review 2026-11-30: first-pass rate n/a; cycle time 30.0h -> 22.5h (28 days each side)');
});

test('an entry found not measured earlier the same day is not compared again, and each new one is told as it is found', () => {
  const p = fresh();
  for (const option of ['Batch the builds', 'Cut suite time', 'Run fewer reviews']) add(p, option, ['--date', '2026-11-01']);
  const compared = [], found = [];
  const r = review(p, {
    now: at('2026-11-15T12:00:00Z'), skip: ['O2'], found: (id) => found.push(id),
    compare(_project, id) { compared.push(id); assert.equal(found.length, compared.length - 1, 'an id was told late'); return { projects: [{ comparisons: [] }] }; },
  });
  assert.deepEqual([compared, found], [['O1', 'O3'], ['O1', 'O3']]);
  assert.equal(r.counts.notMeasured, 3);
  assert.equal(r.entries.find((e) => e.id === 'O2').reason, 'found earlier today; looked at again tomorrow');
});

test('the pump\'s own review process takes the ids of that day and tells each new one', async () => {
  // The real child process: the ids cross to hb optimise review and back.
  const p = fresh();
  for (const option of ['Batch the builds', 'Cut suite time']) add(p, option, ['--date', '2026-11-01']);
  const found = [];
  const r = await projectIo(p.project, 'claude:coord').optimiseReview(undefined, { skip: ['O1'], found: (id) => found.push(id) });
  assert.deepEqual(found, ['O2']);
  assert.deepEqual([r.counts.measured, r.counts.notMeasured], [0, 2]);
  assert.match(r.entries.find((e) => e.id === 'O1').reason, /earlier today/);
});

test('2: comparisons settle as works, fails or unclear', () => {
  const fp = (b, a, o) => row('quality.first_pass_builds', b, a, o);
  const ct = (b, a, o) => row('flow.cycle_time', b * HOUR, a * HOUR, o);
  assert.equal(settle([ct(100, 90), fp(0.5, 0.5)], '2026-11-15', 7).status, 'unclear');
  assert.equal(settle([fp(0.5, 0.45)], '2026-11-15', 7).status, 'fails');
  const two = settle([fp(0.5, 0.6, { cohort: 'hornbook-task.implement=claude/opus high' }), fp(0.5, 0.4, { cohort: 'hornbook-task.implement=codex/gpt high' })], '2026-11-15', 7);
  assert.equal(two.status, 'unclear');
  assert.equal(two.line, 'review 2026-11-15: first-pass rate hornbook-task.implement=claude opus high 0.50 -> 0.60, hornbook-task.implement=codex gpt high 0.50 -> 0.40; cycle time n/a (7 days each side)');
  const few = settle([fp(0.5, 0.9, { n: 2 }), ct(100, 50, { n: 2 })], '2026-11-15', 7);
  assert.deepEqual([few.status, few.line], ['unclear', 'review 2026-11-15: first-pass rate n/a; cycle time n/a (7 days each side)']);
  // A rate's sample is the builds it stands on (eligibleCount), not its passes.
  assert.equal(settle([fp(0.2, 0.1, { n: 1, eligible: 10 })], '2026-11-15', 7).status, 'fails');
});

test('cycle time alone settles nothing', () => {
  // DH-1874: cycle time moves with how much work is in flight, so a slower period must not fail an option.
  const r = settle([row('flow.cycle_time', 10 * HOUR, 15 * HOUR)], '2026-12-11', 14);
  assert.equal(r.status, 'unclear');
  assert.equal(r.line, 'review 2026-12-11: first-pass rate n/a; cycle time 10.0h -> 15.0h (14 days each side)');
});

test('first-pass rate settles beside cycle time', () => {
  const ct = (b, a) => row('flow.cycle_time', b * HOUR, a * HOUR);
  assert.equal(settle([row('quality.first_pass_builds', 0.5, 0.4), ct(10, 7)], '2026-12-11', 14).status, 'fails');
  assert.equal(settle([row('quality.first_pass_builds', 0.5, 0.6), ct(10, 13)], '2026-12-11', 14).status, 'works');
});

test('3: a new drop files one improvement, and a later drop of the same entry files nothing more', () => {
  const p = fresh();
  add(p, 'Run the suite twice', ['--date', '2026-11-01']);
  const worse = report(row('quality.first_pass_builds', 0.8, 0.4));
  const clean = gitStatus(p.project);
  const first = review(p, { now: at('2026-11-15T12:00:00Z'), compare: worse });
  assert.equal(first.counts.improvementsFiled, 1);
  // The improvement's body file leaves nothing in the checkout: a dirty checkout refuses protected launches.
  assert.equal(gitStatus(p.project), clean);
  const [filed] = improvements(p);
  assert.match(task(p.project, ['show', filed.id, '--json']).sections.description, /^Cause: optimisation:O1$/m);
  const again = review(p, { now: at('2026-11-22T12:00:00Z'), compare: worse });
  assert.deepEqual([again.entries[0].before, again.entries[0].status, again.counts.improvementsFiled], ['fails', 'fails', 0]);
  assert.deepEqual(improvements(p).map((t) => t.id), [filed.id]);
});

test('4: a new drop naming a hornbook workflow writes one public draft outside hb; in hb it files an improvement', () => {
  const option = 'Send docs tasks through hornbook-fast instead';
  const worse = report(row('quality.first_pass_builds', 0.8, 0.4), row('flow.cycle_time', 20 * HOUR, 40 * HOUR));
  const p = fresh();
  add(p, option, ['--date', '2026-11-01']);
  // As an installed project has it: the state folder's .gitignore ignores upstream/, where drafts go.
  fs.writeFileSync(statePath(p.project, '.gitignore'), HARNESS_GITIGNORE);
  const clean = gitStatus(p.project);
  const r = review(p, { now: at('2026-11-15T12:00:00Z'), compare: worse });
  assert.equal(gitStatus(p.project), clean);
  const draft = statePath(p.project, 'upstream', 'optimisation-O1.md');
  const text = fs.readFileSync(draft, 'utf8');
  assert.match(text, /^# hornbook-fast: an experiment with it made delivery worse$/m);
  assert.match(text, /^first-pass rate 0\.80 -> 0\.40; cycle time 20\.0h -> 40\.0h \(14 days each side\)$/m);
  assert.equal(checkPublic({ change: text }).public, true);
  assert.deepEqual([r.counts.draftsWritten, r.counts.improvementsFiled], [1, 0]);
  assert.equal(r.needsCoordinator.length, 1);
  assert.match(r.needsCoordinator[0], /^NEEDS COORDINATOR: .*optimisation-O1\.md/);

  const own = fresh();
  add(own, option, ['--date', '2026-11-01']);
  const ownClean = gitStatus(own.project);
  const mine = review(own, { now: at('2026-11-15T12:00:00Z'), compare: worse, own: () => true });
  assert.equal(gitStatus(own.project), ownClean);
  assert.deepEqual([mine.counts.draftsWritten, mine.counts.improvementsFiled, mine.needsCoordinator.length], [0, 1, 0]);
  assert.equal(fs.existsSync(statePath(own.project, 'upstream', 'optimisation-O1.md')), false);
});

test('the records are read once per review', (t) => {
  // DH-1878: the default comparison measured every due entry on its own read of the project's records (358 s each here).
  const p = fresh();
  for (const option of ['Batch the builds', 'Cut suite time', 'Run fewer reviews']) add(p, option, ['--date', '2026-11-01']);
  const journal = statePath(p.project, 'runs.jsonl');
  const read = t.mock.method(fs, 'readFileSync');
  const r = review(p, { now: at('2026-11-15T12:00:00Z') });
  assert.deepEqual(r.entries.map((e) => [e.id, e.status]), [['O1', 'not measured'], ['O2', 'not measured'], ['O3', 'not measured']]);
  assert.equal(read.mock.calls.filter((c) => c.arguments[0] === journal).length, 1);
});

test('hb help optimise names the review command', () => {
  const res = spawnSync(process.execPath, [CLI, 'help', 'optimise'], { cwd: TEST_TMP, encoding: 'utf8', windowsHide: true });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /^usage: hb optimise review --as host:name \[--json\]$/m);
});

test('an interrupted review retries the entry without filing a second improvement', () => {
  const p = fresh();
  add(p, 'Run the suite twice', ['--date', '2026-11-01']);
  const opts = { now: at('2026-11-15T12:00:00Z'), compare: report(row('quality.first_pass_builds', 0.8, 0.4)) };
  assert.throws(() => review(p, { ...opts, task(project, args) {
    const result = runTask(project, args);
    if (args[0] === 'improvement') throw new Error('interrupted after filing');
    return result;
  } }), /interrupted after filing/);
  const [filed] = improvements(p);
  const retry = review(p, opts);
  assert.deepEqual(retry.entries.map((e) => [e.before, e.status]), [['unclear', 'fails']]);
  assert.equal(retry.counts.improvementsFiled, 0);
  assert.deepEqual(improvements(p).map((t) => t.id), [filed.id]);
  assert.equal(review(p, opts).counts.measured, 0);
});
