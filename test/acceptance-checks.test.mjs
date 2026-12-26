// DH-2212: hb acceptance prints the acceptance packet's test commands for a delivered task, and never a command without
// a file; it reads the ledger only and works while a landing holds the delivery lock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { acceptanceLookup, acceptanceOutput } from '../src/acceptance-checks.mjs';
import { releasePath } from '../src/project.mjs';
import { sharedWorkflowFile } from '../src/names.mjs';
import { readsOnly } from '../src/session.mjs';
import { acquireDeliveryLock, lockProcess, lockRecord } from '../src/task-launch.mjs';
import { writeJson } from '../src/util.mjs';

const VERIFY = 'receipts/DH-1/verify/01.json';
const git = (cwd, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'maintenance.auto=false', '-c', 'gc.auto=0', ...args], { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

// One repository for the file: r1 configures singleTest, r0 does not. A run of test/x.test.mjs would leave a marker.
const project = fs.mkdtempSync(path.join(TEST_TMP, 'acceptance-'));
const marker = path.join(project, 'ran');
git(project, 'init', '-q');
for (const [file, body] of Object.entries({ 'test/x.test.mjs': `import fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(marker)}, '');\n`, 'test/sub/y.test.mjs': '' })) {
  fs.mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
  fs.writeFileSync(path.join(project, file), body);
}
git(project, 'add', '-A');
git(project, 'commit', '-q', '-m', 'head');
const head = git(project, 'rev-parse', 'HEAD');
writeJson(sharedWorkflowFile(releasePath(project, 'r1'), 'check-tiers.json'), { full: { test: 'npm test' }, singleTest: ['npm', 'test', '--', '{test}'] });
writeJson(sharedWorkflowFile(releasePath(project, 'r0'), 'check-tiers.json'), { full: { test: 'npm test' } });

const criteria = (...texts) => texts.map((text) => ({ checked: false, text }));
const NAMED = criteria('`node --test test/x.test.mjs`: red before, green after.', 'The bare file `y.test.mjs` passes.', 'The guide names the option.');

// The ledger reads are stubbed; every task-script call is kept.
function lookup({ acceptance = NAMED, receipts = {}, history = [{ task: 'DH-1', type: 'verify', receipt: VERIFY }], ignored = [], release = 'r1' } = {}) {
  const calls = [];
  const deps = {
    task: (_p, args) => {
      calls.push(args);
      if (args[0] === 'show') return { ledger: 'l', version: 'v', meta: { title: 't' }, sections: { acceptance } };
      if (args[0] === 'status') return { ledger: 'l', version: 'v', stage: 'ACCEPTANCE', ignored };
      if (args[0] === 'history') return { ledger: 'l', history };
      throw new Error(`unexpected task call ${args.join(' ')}`);
    },
    readReceipt: (_p, _l, file) => (file === VERIFY ? { task: 'DH-1', type: 'verify', integrated: head, reviewedHead: head } : receipts[file] ?? null),
    active: () => ({ release }),
  };
  return { result: acceptanceLookup(project, 'DH-1', deps), calls };
}

test('a delivered task prints one ready command per named test file, a bare name resolved at the integrated commit', () => {
  const { result } = lookup();
  const out = acceptanceOutput(result);
  assert.equal(out.code, 0, out.stderr);
  assert.equal(out.stdout, 'npm test -- test/x.test.mjs\nnpm test -- test/sub/y.test.mjs\n');
  assert.match(out.stderr, new RegExp(`integrated commit: ${head}`));
  assert.match(out.stderr, /never run the whole suite again/);
  const json = acceptanceOutput(result, { json: true });
  assert.equal(json.code, 0);
  assert.deepEqual(JSON.parse(json.stdout), {
    task: 'DH-1', version: 'v', stage: 'ACCEPTANCE', verify: VERIFY, integrated: head, files: ['test/x.test.mjs', 'test/sub/y.test.mjs'],
    unresolved: [], commands: ['npm test -- test/x.test.mjs', 'npm test -- test/sub/y.test.mjs'], note: result.note, reviewAnswers: null,
  });
});

test('with no command to print it exits 1 with the reason on standard error and nothing on standard output', () => {
  const cases = [
    // The only verify receipt is one the ledger ignored, so none counts.
    ['no counted verify receipt', { history: [{ task: 'DH-1', type: 'verify', receipt: VERIFY }], ignored: [{ receipt: VERIFY }] }, /no counted verify receipt/],
    ['no verify receipt at all', { history: [] }, /no counted verify receipt/],
    ['criteria naming no test file', { acceptance: criteria('The guide names the option.') }, /name no test file/],
    ['no singleTest in the release', { release: 'r0' }, /configures no singleTest/],
    ['an unresolved bare name only', { acceptance: criteria('`z.test.mjs` passes.') }, /no named test file resolves/],
  ];
  for (const [what, opts, reason] of cases) {
    const out = acceptanceOutput(lookup(opts).result);
    assert.equal(out.code, 1, what);
    assert.equal(out.stdout, '', what);
    assert.match(out.stderr, reason, what);
  }
  assert.match(acceptanceOutput(lookup({ acceptance: criteria('`z.test.mjs` passes.') }).result).stderr, /unresolved: z\.test\.mjs: no tracked file has this name/);
  const json = acceptanceOutput(lookup({ acceptance: criteria('The guide names the option.') }).result, { json: true });
  assert.equal(json.code, 1);
  const body = JSON.parse(json.stdout);
  assert.deepEqual(body.commands, []);
  assert.ok(typeof body.reason === 'string' && body.reason.length > 0, json.stdout);
  // A field it could not read is null.
  assert.equal(JSON.parse(acceptanceOutput(lookup({ history: [] }).result, { json: true }).stdout).integrated, null);
});

// The reviews of two builds and one repair round, as the ledger lists them: a build's first round is a review, a later one a recheck.
const round = (run, type, commit, answers) => ({ type, subject: type === 'recheck' ? 'code' : undefined, run, head: commit.repeat(40),
  ...(answers && { criteria: answers.map(([criterion, answer, place]) => ({ criterion, answer, place })) }) });
const reviewed = (...rounds) => ({
  history: [...rounds.map((r, i) => ({ task: 'DH-1', type: r.type, receipt: `r${i}`, subject: r.subject })), { task: 'DH-1', type: 'verify', receipt: VERIFY }],
  receipts: Object.fromEntries(rounds.map((r, i) => [`r${i}`, r])),
});

test('the answers of the build review stand in the output, the open ones first', () => {
  const acceptance = criteria('The page names the option.', '`node --test test/x.test.mjs` passes.', 'The page opens on Windows.', 'The list is short.',
    'The colour stays.', 'after-landing: the next run holds a list.');
  const builds = [
    round('old', 'review', 'a', [[4, 'not met', 'docs/old.md:1']]),
    round('new', 'review', 'b', [[1, 'not met', 'docs/a.md:1'], [2, 'met', 'ignored'], [3, 'cannot tell from here', 'no Windows here'], [9, 'not met', 'unknown']]),
    round('new', 'recheck', 'c', [[1, 'met', 'docs/a.md:2']]),
  ];
  const { result } = lookup({ acceptance, ...reviewed(...builds) });
  assert.deepEqual(result.reviewAnswers, [
    { criterion: 3, answer: 'cannot tell from here', place: 'no Windows here', commit: 'b'.repeat(40) },
    { criterion: 4, answer: 'no answer', place: null, commit: 'c'.repeat(40) },
    { criterion: 5, answer: 'no answer', place: null, commit: 'c'.repeat(40) },
    { criterion: 1, answer: 'met', place: 'docs/a.md:2', commit: 'c'.repeat(40) },
  ]);
  const out = acceptanceOutput(result);
  assert.equal(out.code, 0, out.stderr);
  assert.equal(out.stdout, 'npm test -- test/x.test.mjs\n');
  assert.match(out.stderr, /#3 cannot tell from here: no Windows here \(reviewed b{12}\)\n.*#4 no answer \(reviewed c{12}\)\n.*#5 no answer .*\n.*#1 met: docs\/a\.md:2 \(reviewed c{12}\)\n/);

  // No criterion names a test file: the list is there, and there is still no command to run.
  const untested = acceptanceOutput(lookup({ acceptance: criteria('The page names the option.'), ...reviewed(round('new', 'review', 'b', [[1, 'met', 'docs/a.md:1']])) }).result);
  assert.deepEqual([untested.code, untested.stdout], [1, '']);
  assert.match(untested.stderr, /#1 met: docs\/a\.md:1/);
  assert.match(untested.stderr, /name no test file/);

  // The last review was not asked, or every criterion names a test file: no list, not a row of missing answers.
  const unasked = lookup({ acceptance, ...reviewed(builds[1], round(undefined, 'review', 'd')) }).result;
  assert.equal(unasked.reviewAnswers, null);
  const tested = lookup({ acceptance: criteria('`node --test test/x.test.mjs` passes.'), ...reviewed(round('new', 'review', 'b', [])) }).result;
  assert.deepEqual(tested.reviewAnswers, []);
  for (const r of [unasked, tested]) assert.doesNotMatch(acceptanceOutput(r).stderr, /answer/);

  // A review receipt that cannot be read takes the list away and nothing else.
  const unreadable = lookup({ acceptance, history: reviewed(...builds).history }).result;
  assert.equal(unreadable.reviewAnswers, null);
  assert.deepEqual(unreadable.commands, result.commands);
});

// DH-2984: a line marked right behind its own `Check:` is asked of nobody before the landing; one that mentions the marker is.
test('a criterion marked behind its Check: is not asked of a reviewer', () => {
  const acceptance = criteria('The export opens. Check: after-landing: walk it on staging', 'The guide says that a line with after-landing: waits.');
  const { result } = lookup({ acceptance, ...reviewed(round('new', 'review', 'b', [[2, 'met', 'docs/a.md:1']])) });
  assert.deepEqual(result.reviewAnswers, [{ criterion: 2, answer: 'met', place: 'docs/a.md:1', commit: 'b'.repeat(40) }]);
});

test('it reads only the ledger, runs no test and works while a landing holds the delivery lock', () => {
  const lock = path.join(project, '.git/hb/delivery.lock');
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  const other = lockRecord(lock, 'DH-2', 'codex:lander');
  const held = acquireDeliveryLock(lock, 'DH-2', 'codex:lander', other.body, { current: other.current, readProcess: lockProcess });
  assert.equal(held.blocked, undefined, JSON.stringify(held.blocked));
  try {
    const { result, calls } = lookup();
    assert.equal(acceptanceOutput(result).code, 0, result.reason);
    assert.deepEqual([...new Set(calls.map((c) => c[0]))].sort(), ['history', 'show', 'status']);
    assert.equal(fs.existsSync(marker), false, 'no test ran');
    assert.equal(fs.readFileSync(lock, 'utf8'), other.body, 'the landing keeps its lock');
  } finally {
    other.release(lock);
  }
  assert.equal(readsOnly('acceptance', ['DH-1']), true);
});
