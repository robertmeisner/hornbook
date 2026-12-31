// rerunAlone in-process (DH-1000, DH-1666): each failed file runs once alone through singleTest with the environment the
// caller gives, so a host check's settle can name its reruns admitted under the slot its suite held. The singleTest is a
// stand-in that logs the marker it was given and passes or fails the file as told. The rules on which files run alone are
// tables here (DH-3005); test/lane-rerun.test.mjs and test/integrate-load-sensitive.test.mjs show that a real check obeys them.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { singleTestOf } from '../src/integrate.mjs';
import { rerunAlone, soloAttempt, soloRun, soloRunAsync } from '../src/rerun-alone.mjs';
import { TEST_TMP } from './temp-root.mjs';

// `list`: the results the check wrote, null for none; a text is written as it is.
function setup(fail = [], plan, list = [{ id: 'test/a.test.mjs', status: 'failed' }, { id: 'test/b.test.mjs', status: 'passed' }]) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'rerun-alone-'));
  const results = path.join(dir, 'results.json'), seen = path.join(dir, 'seen.jsonl'), single = path.join(dir, 'single.cjs');
  if (list !== null) fs.writeFileSync(results, typeof list === 'string' ? list : JSON.stringify(list));
  if (plan) fs.writeFileSync(`${results}.expected`, plan);
  fs.writeFileSync(single, `const fs = require('fs'), id = process.argv[2], failed = ${JSON.stringify(fail)}.includes(id);
fs.appendFileSync(${JSON.stringify(seen)}, JSON.stringify({ id, admitted: process.env.HB_HEAVY_ADMITTED ?? null }) + '\\n');
fs.writeFileSync(process.env.HB_TEST_RESULTS, JSON.stringify([{ id, status: failed ? 'failed' : 'passed' }]));
process.exit(failed ? 1 : 0);
`);
  let n = 0;
  const keepOutput = (project, run, bytes) => { const output = path.join(dir, `out-${n++}.log`); fs.writeFileSync(output, bytes); return { output }; };
  const opts = { results, singleTest: [process.execPath, single, '{test}'], cwd: dir, execution: { limitSeconds: 60 }, notes: [], log: '', keepOutput, env: { ...process.env, HB_HEAVY_ADMITTED: '1' } };
  const runs = () => (fs.existsSync(seen) ? fs.readFileSync(seen, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  return { dir, opts, runs };
}

test('a failed file that passes alone counts the check as passed, and its run carries the environment given', () => {
  const { dir, opts, runs } = setup();
  const out = rerunAlone(dir, 'run', { exitCode: 1 }, opts);
  assert.deepEqual([out.exitCode, out.suiteExitCode, out.loadSensitive.map((x) => x.id)], [0, 1, ['test/a.test.mjs']]);
  assert.deepEqual(runs(), [{ id: 'test/a.test.mjs', admitted: '1' }]);
});

test('a file that fails alone keeps the check failed and is named', () => {
  const { dir, opts, runs } = setup(['test/a.test.mjs']);
  const out = rerunAlone(dir, 'run', { exitCode: 1 }, opts);
  assert.deepEqual([out.exitCode, out.failedAlone, out.reruns.map((r) => r.outcome)], [1, 'test/a.test.mjs', ['failed']]);
  assert.deepEqual(runs(), [{ id: 'test/a.test.mjs', admitted: '1' }]);
});

// DH-2676: the failed entries are the whole reason for a failure only when the check ended by itself and its plan, if any, is covered.
const LISTED = ['test/a.test.mjs', 'test/b.test.mjs'];

test('a killed check stays failed and runs nothing alone, unless the lane stopped it on a confirmed failure', () => {
  const { dir, opts, runs } = setup();
  const out = rerunAlone(dir, 'run', { exitCode: 137 }, opts);
  assert.deepEqual([out.exitCode, out.loadSensitive, runs()], [137, undefined, []]);
  assert.match(opts.notes.join('\n'), /killed.*137/);
  const confirmed = rerunAlone(dir, 'run', { exitCode: 143 }, { ...opts, progress: { confirmed: 'test/a.test.mjs' } });
  assert.deepEqual([confirmed.exitCode, confirmed.failedAlone], [143, 'test/a.test.mjs']);
  // DH-3148: 255 stands for no signal, so its failed files run alone; passing there still does not make the check pass.
  const own = setup(), high = rerunAlone(own.dir, 'run', { exitCode: 255 }, own.opts);
  assert.deepEqual([high.exitCode, high.loadSensitive, own.runs().map((x) => x.id)], [255, undefined, ['test/a.test.mjs']]);
  assert.match(own.opts.notes.join('\n'), /ended with exit code 255.*stays failed/);
});

test('a planned test without a result keeps the check failed and is named, and a file that also fails alone still is', () => {
  const plan = JSON.stringify([...LISTED, ...Array.from({ length: 7 }, (_, i) => `test/lost-${i}.test.mjs`)]);
  const { dir, opts } = setup([], plan);
  const out = rerunAlone(dir, 'run', { exitCode: 1 }, opts);
  assert.deepEqual([out.exitCode, out.loadSensitive, out.failedAlone, out.reruns.map((r) => r.outcome)], [1, undefined, undefined, ['passed']]);
  assert.match(opts.notes.join('\n'), /7 planned tests have no result: test\/lost-0\.test\.mjs, .* and 2 more/);
  const broken = setup(['test/a.test.mjs'], plan);
  assert.equal(rerunAlone(broken.dir, 'run', { exitCode: 1 }, broken.opts).failedAlone, 'test/a.test.mjs');
});

test('a plan that is no nonempty array of unique names keeps the check failed; a complete one recovers', () => {
  for (const plan of ['not json', '{}', '[]', JSON.stringify([...LISTED, LISTED[0]]), JSON.stringify([...LISTED, 1]), JSON.stringify([...LISTED, ' '])]) {
    const { dir, opts } = setup([], plan);
    assert.equal(rerunAlone(dir, 'run', { exitCode: 1 }, opts).exitCode, 1, plan);
    assert.match(opts.notes.join('\n'), /plan .*is not a nonempty JSON array of unique names/, plan);
  }
  const { dir, opts } = setup([], JSON.stringify(LISTED));
  assert.equal(rerunAlone(dir, 'run', { exitCode: 1 }, opts).exitCode, 0);
});

const A = 'test/a.test.mjs', ORDINARY = 'test/ordinary.test.mjs';
const failing = (...ids) => ids.map((id) => ({ id, status: 'failed' }));
const files = (n) => Array.from({ length: n }, (_, i) => `test/f${i}.test.mjs`);
const ids = (runs) => runs().map((r) => r.id);

test('no file runs alone without singleTest, without a valid list of 1 to 20 failed files, or for an id that is no path inside the checkout (DH-1000)', () => {
  for (const [what, list, more] of [
    ['no singleTest', failing(A), { singleTest: null }],
    ['no results list', null],
    ['an empty list', []],
    ['only passed entries', [{ id: A, status: 'passed' }]],
    ['text that is no list', 'not json'],
    ['a duplicate id', failing(A, A)],
    ['an unknown status', [...failing(A), { id: ORDINARY, status: 'skipped' }]],
    ['an entry without a status', [...failing(A), { id: ORDINARY }]],
    ['an extra key', [{ id: A, status: 'failed', note: 'x' }]],
    ['21 failed files', failing(...files(21))],
    ['a path that climbs out', failing(A, '../x.test.mjs')],
    ['a path that climbs out after normalising', failing(A, 'test/../../x.test.mjs')],
    ['an id that starts with -', failing(A, '-x.test.mjs')],
    ['an absolute id', failing(A, path.resolve('/x.test.mjs'))],
  ]) {
    const { dir, opts, runs } = setup([], undefined, list), record = { exitCode: 1 };
    assert.deepEqual([rerunAlone(dir, 'run', record, { ...opts, ...more }), runs()], [record, []], what);
  }
});

test('20 failed files are the most that run alone: each runs once, in the order of the list (DH-1000)', () => {
  const { dir, opts, runs } = setup([], undefined, failing(...files(20)));
  const out = rerunAlone(dir, 'run', { exitCode: 1 }, opts);
  assert.deepEqual([out.exitCode, out.loadSensitive.map((x) => x.id), ids(runs)], [0, files(20), files(20)]);
  // A file the lane already ran alone while the suite went on counts once against the limit and does not run again.
  const early = files(20)[3], lane = setup([], undefined, failing(...files(20)));
  const retries = [[early, { passed: true, listed: 'passed', exitCode: 0, timedOut: false, durationMs: 1, output: 'early.log', outputSha256: 'early' }]];
  const settled = rerunAlone(lane.dir, 'run', { exitCode: 1 }, { ...lane.opts, progress: { retries } });
  assert.deepEqual([settled.exitCode, settled.loadSensitive?.map((x) => x.id), ids(lane.runs)], [0, files(20), files(20).filter((id) => id !== early)]);
});

// DH-3142: a check that ended by itself names every file that fails alone too, up to five, and says how many did not run.
test('files that fail alone too are all named up to five, and one whose run is unclear or passes is not', () => {
  const six = files(6), hopeless = setup(six, undefined, failing(...six));
  const out = rerunAlone(hopeless.dir, 'run', { exitCode: 1 }, hopeless.opts);
  assert.deepEqual([out.exitCode, out.failedAlone, out.broken.files.map((x) => x.file), out.broken.limit, ids(hopeless.runs)], [1, six[0], six.slice(0, 5), { left: 1 }, six.slice(0, 5)]);
  assert.ok(out.broken.files.every((x) => x.output) && out.failedOutput === out.broken.files[0].output);
  // Beside a check that a lane watched: two files ran while it went on, one of them without an answer, and the rest run now.
  const four = files(4), watched = setup([four[3]], undefined, failing(...four));
  const early = (more) => ({ passed: false, listed: null, exitCode: 1, timedOut: false, durationMs: 1, output: 'early.log', outputSha256: 'early', ...more });
  const retries = [[four[0], early()], [four[1], early({ listed: 'failed' })]];
  const later = rerunAlone(watched.dir, 'run', { exitCode: 1 }, { ...watched.opts, progress: { retries, confirmed: four[1], cleanupConfirmed: true } });
  assert.deepEqual([later.exitCode, later.broken.files.map((x) => x.file), later.broken.limit, ids(watched.runs)], [1, [four[1], four[3]], undefined, [four[2], four[3]]]);
  // DH-3148: a file whose run gave no answer still counts when the final list leaves it out and the one it names passes alone.
  const left = setup([], undefined, failing(four[1]));
  const kept = rerunAlone(left.dir, 'run', { exitCode: 1 }, { ...left.opts, progress: { retries: [[four[0], early()]], cleanupConfirmed: true } });
  assert.deepEqual([kept.exitCode, kept.loadSensitive, kept.broken, ids(left.runs)], [1, undefined, undefined, [four[1]]]);
  // DH-3151: runs that crash name no file, and five of them end the check all the same, which says how many files are left.
  const eight = files(8), crashing = setup([], undefined, failing(...eight)), single = crashing.opts.singleTest[1];
  fs.writeFileSync(single, fs.readFileSync(single, 'utf8').replace("fs.writeFileSync(process.env", "process.kill(process.pid, 'SIGKILL');\nfs.writeFileSync(process.env"));
  const crashed = rerunAlone(crashing.dir, 'run', { exitCode: 1 }, { ...crashing.opts, progress: { retries: [[eight[0], early()]], cleanupConfirmed: true } });
  assert.deepEqual([crashed.exitCode, crashed.failedAlone, crashed.broken, ids(crashing.runs)], [1, undefined, { files: [], limit: { left: 3 } }, eight.slice(1, 5)]);
  // A run that hb ended says nothing about the file, so its line does not call it failed.
  const ended = setup([], undefined, failing(four[0]));
  rerunAlone(ended.dir, 'run', { exitCode: 1 }, { ...ended.opts, progress: { retries: [[four[0], early({ exitCode: null, timedOut: true, durationMs: 2000 })]], cleanupConfirmed: true } });
  assert.match(ended.opts.notes.join('\n'), /f0\.test\.mjs: ended by hb after 2 s; output early\.log/);
  assert.doesNotMatch(ended.opts.notes.join('\n'), /failed alone in/);
});

// DH-3148: how a run alone ended, for the form that waits and the one that stays responsive.
test('a run alone that crashed, one that hb ended and one that could not start are told apart', async () => {
  const { dir, opts } = setup();
  for (const [what, argv, more, expected] of [
    ['crashed', ['-e', "process.kill(process.pid, 'SIGKILL')", '{test}'], {}, [false, false, process.platform === 'win32' ? 1 : null]], // Windows has no signals
    ['ended by hb', ['-e', 'setTimeout(() => {}, 15000)', '{test}'], { execution: { limitSeconds: 0.2 } }, [true, false, null]],
    ['could not start', null, { singleTest: [path.join(dir, 'no-such-program'), '{test}'] }, [false, true, null]],
  ]) {
    const settings = { ...opts, ...(argv && { singleTest: [process.execPath, ...argv] }), ...more };
    const state = {}, forms = [soloRun(dir, 'run', A, settings), await soloRunAsync(soloAttempt(dir, 'run', A, settings), new AbortController().signal, state)];
    for (const r of forms) assert.deepEqual([r.timedOut, !!r.notStarted, r.exitCode, r.passed], [...expected, false], what);
  }
  // After a crash the later files still run.
  const two = setup([], undefined, failing(A, ORDINARY)), single = two.opts.singleTest[1];
  fs.writeFileSync(single, fs.readFileSync(single, 'utf8').replace("fs.writeFileSync(process.env", `if (id === '${A}') process.kill(process.pid, 'SIGKILL');\nfs.writeFileSync(process.env`));
  const out = rerunAlone(two.dir, 'run', { exitCode: 1 }, two.opts);
  assert.deepEqual([out.exitCode, out.broken.files.map((x) => x.file), ids(two.runs)], [1, [A], [A, ORDINARY]]);
});

// DH-1079: a failed leak guard is no test to run alone; the files its hook failures name are. The log is what the spec reporter
// prints for the guard's hook: `owners` as the outer suite prints them, after the summary of a suite a test ran itself.
const GUARD = 'test/process-leaks.mjs';
const summary = (cwd, owners) => ['✖ failing tests:', '', ...owners.flatMap((owner) => [
  `test at ${GUARD}:63:5`, `✖ ${path.resolve(cwd, GUARD)} (6.475465ms)`, `  Error: leaked child process from ${owner} (pid 123, 456)`,
  `      at TestContext.<anonymous> (file://${path.resolve(cwd, GUARD)}:78:13)`, ''])].join('\n');
const passing = (...names) => names.map((id) => ({ id, status: 'passed' }));

test('a failed leak guard runs the files it names alone, and what it cannot attribute keeps the check failed (DH-1079)', () => {
  const other = 'test/other owner.test.mjs', helper = 'test/other-helper.mjs', linked = 'test/escape/a.test.mjs', outside = '../outside.test.mjs';
  const many = files(21), incomplete = /direct-child leak attribution is incomplete/, descendant = /an after-suite descendant leak keeps this check failed/;
  for (const [what, { failed = [], passed = [], owners = [], relative = [], nested, extra = '', fail, link }, ran, passes, note] of [
    ['two owners, one of them a relative path, and an ordinary failure', { failed: [A, ORDINARY], passed: [other], owners: [A], relative: [other] }, [A, other, ORDINARY], true],
    ['an owner that fails alone', { passed: [A], owners: [A], fail: [A] }, [A], false],
    ['an owner beside the summary of a suite that a test ran', { passed: [A], owners: [A], nested: ['test/nested-owner.test.mjs'] }, [A], true],
    ['an owner reached through a link outside the checkout', { failed: [linked, ORDINARY], owners: [linked], link: true }, [ORDINARY], false, incomplete],
    ['an owner outside the checkout', { passed: [outside], owners: [outside] }, [], false, incomplete],
    ['an owner outside the checkout and an ordinary failure', { failed: [ORDINARY], passed: [outside], owners: [outside] }, [ORDINARY], false, incomplete],
    ['a usable owner and one outside the checkout', { passed: [A, outside], owners: [A, outside] }, [A], false, incomplete],
    ['an owner without a result', { owners: [A] }, [], false, incomplete],
    ['an owner that is a helper', { passed: [helper], owners: [helper] }, [], false, incomplete],
    ['only an error line that no hook printed', { failed: [A], extra: `  Error: leaked child process from ${A} (pid 123)` }, [A], false, incomplete],
    ['a process that a descendant left after the suite', { passed: [A], owners: [A], extra: `leaked Node process from ${path.resolve(A)} (pid 789, could not stop safely)` }, [], false, descendant],
    ['more than 20 owners', { passed: many, owners: many }, [], false],
  ]) {
    const { dir, opts, runs } = setup(fail, undefined, [...failing(GUARD, ...failed), ...passing(...passed)]);
    fs.mkdirSync(path.join(dir, 'test'));
    if (link) {
      const target = fs.mkdtempSync(path.join(TEST_TMP, 'rerun-outside-'));
      fs.writeFileSync(path.join(target, 'a.test.mjs'), '');
      fs.symlinkSync(target, path.join(dir, 'test/escape'), 'junction');
    }
    for (const id of owners) if (!link && id !== outside) fs.writeFileSync(path.join(dir, id), '');
    for (const id of relative) fs.writeFileSync(path.join(dir, id), '');
    const named = [...owners.map((id) => path.resolve(dir, id)), ...relative];
    const log = [...(nested ? [summary(path.join(dir, 'nested-suite'), nested)] : []), ...(named.length ? [summary(dir, named)] : []), extra, ''].join('\n');
    const out = rerunAlone(dir, 'run', { exitCode: 1 }, { ...opts, log });
    assert.deepEqual([out.exitCode, out.suiteExitCode, out.loadSensitive?.map((x) => x.id), ids(runs)], passes ? [0, 1, ran, ran] : [1, undefined, undefined, ran], what);
    if (note) assert.match(opts.notes.join('\n'), note, what);
    else assert.doesNotMatch(opts.notes.join('\n'), /stays failed|keeps this check failed/, what);
  }
});

test('a singleTest that is not an argv array with exactly one whole-argument {test} is no rerun command (DH-1000)', () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'single-test-')), shared = path.join(project, '.harness/releases/test/archon/hornbook/.shared');
  fs.mkdirSync(shared, { recursive: true });
  const valid = ['node', 'alone.cjs', '{test}'];
  assert.equal(singleTestOf(project, 'test'), null, 'no check-tiers.json');
  for (const [singleTest, expected] of [[valid, valid], [['node', 'x'], null], [['node', '{test}', '{test}'], null], [['a-{test}'], null], [['node', '{test}', 'x{test}'], null],
    [['node', ' ', '{test}'], null], [['node', 1, '{test}'], null], ['node {test}', null], [[], null], [undefined, null]]) {
    fs.writeFileSync(path.join(shared, 'check-tiers.json'), JSON.stringify({ singleTest }));
    assert.deepEqual(singleTestOf(project, 'test'), expected, JSON.stringify(singleTest));
  }
  fs.writeFileSync(path.join(shared, 'check-tiers.json'), '{');
  assert.equal(singleTestOf(project, 'test'), null, 'broken JSON');
});
