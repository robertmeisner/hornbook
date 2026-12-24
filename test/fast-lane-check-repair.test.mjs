// DH-1805: a fast-lane build whose after-fix check fails only on its own change's regressions goes on to the next
// implement try; any other failed after-fix check, and a coordinator item, still stops it.
// DH-1984: a failed quick check goes to the next try too; when the tries run out the run names the full route.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { archonCommand } from './fixture-archon-command.mjs';
import { TEST_TMP } from './temp-root.mjs';

const gate = path.resolve('components/workflows/.shared/gate.mjs');
const dir = path.join(TEST_TMP, 'artifacts');
const repo = path.join(TEST_TMP, 'repo');
const shared = path.join(repo, '.archon/workflows/hornbook/.shared');
const failing = path.join(TEST_TMP, 'failing.json');
// The quick tier fails while this flag file exists, and prints what the file holds. Each run of it adds a mark to `ran`:
// the stop check starts the quick tier once per evaluation.
const quickFails = path.join(TEST_TMP, 'quick-fails');
const quickScript = path.join(TEST_TMP, 'quick.cjs');
const ran = path.join(TEST_TMP, 'ran');
fs.mkdirSync(dir);
fs.mkdirSync(shared, { recursive: true });
// No case reaches a real Archon: the run id and binary are cleared unless a case stubs them.
const { WORKFLOW_ID: _run, HB_ARCHON: _archon, HB_RESUME_ATTEMPT: _attempt, ...outer } = process.env;
const env = { ...outer, HB_INTEGRATION_BRANCH: 'main', HB_HEAVY_CHECKS: '0', HB_TEST_CHECK_GRACE_MS: '0' };
const git = (...args) => {
  const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
const write = (file, data) => fs.writeFileSync(file, data);
git('init', '-q');
git('config', 'user.name', 'Test');
git('config', 'user.email', 'test@example.invalid');
fs.appendFileSync(path.join(repo, '.git/info/exclude'), '\n.archon/\n.harness/\n.hornbook/\n');
// The suite fails the tests named in failing.json; one test run alone: `reg` passes only at the baseline, `base` always fails.
write(path.join(repo, 'state'), 'baseline');
write(path.join(repo, 'suite.cjs'), `const fs=require('fs'); const ids=JSON.parse(fs.readFileSync(${JSON.stringify(failing)},'utf8')); fs.writeFileSync(process.env.HB_TEST_RESULTS,JSON.stringify(ids.map((id)=>({id,status:'failed'})))); process.exit(ids.length?1:0);`);
write(path.join(repo, 'one.cjs'), `const fs=require('fs'); const id=process.argv[2]; const ok=id==='reg'&&fs.readFileSync('state','utf8')==='baseline'; fs.writeFileSync(process.env.HB_TEST_RESULTS,JSON.stringify([{id,status:ok?'passed':'failed'}])); process.exit(ok?0:1);`);
git('add', 'state', 'suite.cjs', 'one.cjs');
git('commit', '-qm', 'baseline');
const baseline = git('rev-parse', 'HEAD');
git('update-ref', 'refs/remotes/origin/main', baseline);
write(path.join(repo, 'state'), 'changed');
git('add', 'state');
git('commit', '-qm', 'work');
write(path.join(shared, 'checks.json'), '{}');
write(path.join(shared, 'identity.json'), '{"release":"r1"}');
write(quickScript, `const fs=require('fs'); fs.appendFileSync(${JSON.stringify(ran)}, 'x'); if (fs.existsSync(${JSON.stringify(quickFails)})) { console.error('QUICK-MARK missing option'); const told = fs.readFileSync(${JSON.stringify(quickFails)}, 'utf8'); console.log(told); process.exit(told === 'exit 127' ? 127 : 1); }`);
write(path.join(shared, 'check-tiers.json'), JSON.stringify({ quick: { quick: `node ${JSON.stringify(quickScript)}` }, full: { full: 'node suite.cjs' }, afterFix: { after: 'node suite.cjs' }, singleTest: ['node', 'one.cjs', '{test}'] }));
// The fast-lane task context, pinned by the provenance's Task context line as in test/implement-complete.test.mjs.
const context = JSON.stringify({ id: 'DH-1', derived: { fastLane: { selected: true } } });
const digest = createHash('sha256').update(context).digest('hex');
write(path.join(dir, 'task-context.json'), context);
const task = `Backlog task DH-1 (version abcdef012345): Example\n\nAcceptance criteria:\n1. Works\n\nDefinition of done:\n1. Done\n\nClaim baseline: ${baseline}\n\nTask context: source "/tmp/source.json" (SHA-256 ${digest}).`;
write(path.join(dir, 'provenance.json'), JSON.stringify({ run: 'run-1', baseline, claimBaseline: baseline, task, criteriaSnapshot: { id: 'DH-1', version: 'abcdef012345', criteria: [{ number: 1, text: 'Works' }] } }));

const evaluate = (status, ids = [], attempt) => {
  write(failing, JSON.stringify(ids));
  write(path.join(dir, 'implement-status.json'), JSON.stringify(status));
  const r = spawnSync(process.execPath, [gate, 'implement-complete', dir], { cwd: repo, env: { ...env, ...(attempt && { HB_RESUME_ATTEMPT: String(attempt) }) }, encoding: 'utf8', windowsHide: true });
  return { ...r, diagnostic: JSON.parse(fs.readFileSync(path.join(dir, 'implement-diagnostic.json'), 'utf8')) };
};
const labels = () => JSON.parse(fs.readFileSync(path.join(dir, 'classification/results.json'), 'utf8')).evidence.map((x) => [x.id, x.classification]);
const FULL_ROUTE = /^fast lane check failed; use hb task fast-lane DH-1 --full/;
const RESUME = /hb run --resume run-1 --as <claimant>/;
// DH-2875: one step per cause, each a command the claimant may run; hb deliver refuses one who is not the coordinator or PO.
const COMPUTER = /for a fault of this computer, fix it and run hb run --resume run-1 --as <claimant>, which runs the checks again/;
const PROJECT = /for a fault the project had before, repair it on the integration branch, then run hb task refresh DH-1 --drift --as <claimant> and hb run hornbook-task --task DH-1 --as <claimant>/;

test('a fast-lane failure caused by the change goes to the next try', () => {
  const r = evaluate({ complete: true, remaining: [] }, ['reg']);
  assert.deepEqual(labels(), [['reg', 'regression']], r.stdout + r.stderr);
  assert.equal(r.diagnostic.checks, 'failed');
  assert.equal(r.diagnostic.blocked, false, r.diagnostic.message);
  assert.doesNotMatch(r.diagnostic.message, /^fast lane check failed;/);
  assert.match(r.diagnostic.message, /run: afterFix checks failed.*regression[^;]*\breg\b/s);
  assert.notEqual(r.status, 0);
});

test('a fast-lane failure not caused by the change still stops', () => {
  for (const [ids, expected] of [
    [['base'], [['base', 'baseline']]],
    [['base', 'reg'], [['base', 'baseline'], ['reg', 'regression']]],
  ]) {
    const r = evaluate({ complete: true, remaining: [] }, ids);
    assert.deepEqual(labels(), expected, r.stdout + r.stderr);
    assert.equal(r.diagnostic.blocked, true);
    assert.equal(r.diagnostic.checks, 'failed');
    assert.match(r.diagnostic.message, FULL_ROUTE);
    assert.match(r.diagnostic.message, COMPUTER);
    assert.match(r.diagnostic.message, PROJECT);
    assert.doesNotMatch(r.diagnostic.message, /hb deliver DH-1 --as <claimant>/);
  }
});

test('a coordinator item stops a fast-lane build', () => {
  const r = evaluate({ complete: false, remaining: ['coordinator: decide whether the test is in scope'] });
  assert.equal(r.diagnostic.blocked, true);
  assert.match(r.diagnostic.message, /^coordinator-owned work stops retries/);
  assert.doesNotMatch(r.diagnostic.message, /fast lane check failed/);
});

test('a failed quick check goes to the next fast-lane try with its output', () => {
  write(quickFails, '');
  try {
    const r = evaluate({ complete: true, remaining: [] });
    assert.equal(r.diagnostic.checks, 'failed', r.stdout + r.stderr);
    assert.equal(r.diagnostic.blocked, false, r.diagnostic.message);
    assert.doesNotMatch(r.diagnostic.message, /fast lane check failed/);
    assert.match(r.diagnostic.message, /run: checks gate:[^;]*QUICK-MARK missing option/s);
    assert.match(r.stderr, /QUICK-MARK missing option/);
    assert.notEqual(r.status, 0);
  } finally { fs.rmSync(quickFails, { force: true }); }
});

// The final stop after the last try; with node states, a stand-in Archon answers them as test/implement-complete.test.mjs does.
// `attempt` is the attempt number hb run --resume hands a resumed run.
const finalStop = (nodes, attempt) => {
  const extra = { ...(nodes && archonCommand(TEST_TMP, { nodes })), ...(attempt && { HB_RESUME_ATTEMPT: String(attempt) }) };
  return spawnSync(process.execPath, [gate, 'implement-complete', dir, 'final', '5'], { cwd: repo, env: { ...env, ...extra }, encoding: 'utf8', windowsHide: true });
};

test('a quick check still failing when the tries run out names the full route', () => {
  write(quickFails, '');
  try {
    for (const nodes of [null, [{ nodeId: 'implement', state: 'failed', error: "Loop node 'implement' exceeded max iterations" }]]) {
      const last = evaluate({ complete: true, remaining: [] });
      assert.equal(last.diagnostic.blocked, false, last.diagnostic.message);
      const end = finalStop(nodes);
      assert.notEqual(end.status, 0);
      assert.match(end.stderr, /fast lane check failed; use hb task fast-lane DH-1 --full[\s\S]*QUICK-MARK missing option/);
      assert.doesNotMatch(end.stderr, /--resume/, 'more tries, not the same commit, are what this end needs');
      if (nodes) assert.match(end.stderr, /QUICK-MARK missing option[\s\S]*implement failed: Loop node 'implement' exceeded max iterations/);
    }
  } finally { fs.rmSync(quickFails, { force: true }); }
});

test('an implement node that failed for another reason names no route', () => {
  write(quickFails, '');
  try {
    const last = evaluate({ complete: true, remaining: [] });
    assert.equal(last.diagnostic.blocked, false, last.diagnostic.message);
    const end = finalStop([{ nodeId: 'implement', state: 'failed', error: 'provider reported unknown: API Error: 400 Content Exists Risk' }]);
    assert.notEqual(end.status, 0);
    assert.match(end.stderr, /implement failed: .*Content Exists Risk/);
    assert.doesNotMatch(end.stderr, /fast lane check failed/);
  } finally { fs.rmSync(quickFails, { force: true }); }
});

// DH-2739: after a check ended the build, hb run --resume runs implement-result again and not the finished implement step,
// so the build can only go on when that step repeats the checks on the unchanged commit.
const REPORT = { complete: true, remaining: ['verify: the Windows suite'] };
const verdict = () => JSON.parse(fs.readFileSync(path.join(dir, 'implement-diagnostic.json'), 'utf8'));
const runs = () => (fs.existsSync(ran) ? fs.readFileSync(ran, 'utf8').length : 0);
const newRun = () => { for (const f of ['implement-resume-judged.json', 'checks-blocked.json']) fs.rmSync(path.join(dir, f), { force: true }); };
const during = (fn) => { try { fn(); } finally { fs.rmSync(quickFails, { force: true }); } };

test('a resume repeats the checks of a stopped build and goes on when they pass', () => during(() => {
  for (const cause of ['a failed check', 'a check that cannot start']) {
    newRun();
    if (cause === 'a check that cannot start') write(quickFails, 'hb-cannot-start: the database is down');
    const stopped = evaluate(REPORT, cause === 'a failed check' ? ['base'] : []);
    assert.equal(stopped.status, 0, `${cause} ends the tries: ${stopped.stderr}`);
    const end = finalStop();
    assert.notEqual(end.status, 0);
    assert.match(end.stderr, cause === 'a failed check' ? /GATE FAILED: fast lane check failed;/ : /GATE FAILED: checks cannot start \(quick\): .*the database is down/);
    // The cause is gone; the commit and the last report are the same.
    fs.rmSync(quickFails, { force: true });
    write(failing, '[]');
    const resumed = finalStop(null, 1);
    assert.equal(resumed.status, 0, `${cause}: ${resumed.stderr}`);
    assert.deepEqual([verdict().ok, verdict().checks], [true, 'passed'], cause);
    assert.match(verdict().message, /verify: the Windows suite/, cause);
    assert.match(end.stderr, RESUME, cause);
  }
}));

test('a resume that still fails stops again and runs the checks once', () => during(() => {
  newRun();
  const spent = (attempt) => { const before = runs(), end = finalStop(null, attempt); return { ...end, checks: runs() - before }; };
  evaluate(REPORT, ['base']);
  assert.equal(spent().checks, 0, 'a call without a resume runs none');
  for (const attempt of [1, 2]) {
    const first = spent(attempt), second = spent(attempt);
    assert.deepEqual([first.checks, second.checks], [1, 0], `attempt ${attempt}: ${first.stdout}${first.stderr}`);
    for (const end of [first, second]) {
      assert.notEqual(end.status, 0);
      assert.match(end.stderr, /GATE FAILED: fast lane check failed; use hb task fast-lane DH-1 --full/);
      assert.match(end.stderr, RESUME);
    }
  }
  assert.equal(spent().checks, 0, 'a call without a resume runs none after a resume either');
  // A resume has no next try, so a check that fails for another reason ends it the same way and can be repeated too.
  write(quickFails, '');
  const other = spent(3);
  assert.equal(other.checks, 1);
  assert.match(other.stderr, /GATE FAILED: fast lane check failed;[\s\S]*QUICK-MARK missing option/);
  fs.rmSync(quickFails, { force: true });
  write(failing, '[]');
  assert.equal(spent(4).status, 0);
  // A build whose tries ran out needs more work, not the same checks again.
  newRun();
  write(quickFails, '');
  evaluate(REPORT);
  const out = spent(1);
  assert.equal(out.checks, 0);
  assert.match(out.stderr, /implement incomplete after 5 tries/);
}));

// When the implement step itself failed, for example at a lost login, a resume runs its loop again with a builder in it.
test('a try of the implement loop in a resumed run still goes to the next try after a failure of its own', () => during(() => {
  newRun();
  for (const cause of ['a regression', 'a failed quick check', 'a command that is missing']) {
    if (cause === 'a failed quick check') write(quickFails, '');
    if (cause === 'a command that is missing') write(quickFails, 'exit 127');
    const r = evaluate(REPORT, cause === 'a regression' ? ['reg'] : [], 1);
    assert.notEqual(r.status, 0, `${cause} leaves the builder its next try: ${r.diagnostic.message}`);
    assert.deepEqual([r.diagnostic.blocked, r.diagnostic.cannotStart], [false, undefined], cause);
    assert.doesNotMatch(r.diagnostic.message, /^fast lane check failed;/, cause);
  }
  fs.rmSync(quickFails, { force: true });
  // A check the change did not break ends that loop too; the same attempt has just run it, so only the next resume repeats it.
  assert.equal(evaluate(REPORT, ['base'], 1).diagnostic.blocked, true);
  const before = runs();
  assert.match(finalStop(null, 1).stderr, /GATE FAILED: fast lane check failed;/);
  assert.equal(runs(), before, 'the attempt that ran the checks does not run them twice');
  write(failing, '[]');
  assert.equal(finalStop(null, 2).status, 0);
}));
