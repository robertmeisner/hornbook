// DH-969: the stop check's verify phase and the first verify run a project's afterFix tier, owe the whole suite to the lane check,
// and the final gate accepts that evidence. Its own file, so the fixtures are built once per concern and the time stays within budget.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { checksExpected, checksKey, checksProblems } from '../src/run-verify.mjs';
import { integrationReuse } from '../src/integrate.mjs';
import { EXECUTION, GATE, SHARED, postFixAt, tieredRepo } from './check-reuse-fixture.mjs';

test('afterFix: the stop check\'s verify phase and the first verify run that tier, owe the whole suite and take no full-tier result (DH-969)', () => {
  const r = tieredRepo();
  assert.equal(r.gate('implement').status, 0);
  fs.rmSync(path.join(r.out, 'checks.json'));
  const stop = r.gate('verify');
  assert.equal(stop.status, 0, stop.stderr);
  assert.equal(r.letters(), 'QA', 'the full tier ran at the stop check');
  const [entry] = r.entries();
  assert.deepEqual([entry.step, entry.reused, entry.exitCode, entry.key, entry.wholeSuiteOwed], ['verify', false, 0, r.key('afterFix'), true]);
  assert.notEqual(entry.key, r.key('full'));
  // The first verify reuses the stop check's passing result (its command wrote a valid results report) and keeps the debt.
  const res = r.gate('verify', '--reuse');
  assert.equal(res.status, 0, res.stderr);
  assert.equal(r.letters(), 'QA', 'verify ran a tier again');
  assert.match(res.stdout, new RegExp(`^checks key ${r.key('afterFix')} reused from verify$`, 'm'));
  const entries = r.entries();
  assert.deepEqual(entries.map((e) => [e.reused, e.wholeSuiteOwed, e.step]), [[true, true, 'verify']]);
  // The host reports no mismatch for this record, which is for the afterFix key and not the final commit's full key.
  const nodes = [{ nodeId: 'verify', state: 'completed', outputPreview: res.stdout.slice(0, 200) }];
  assert.notEqual(checksExpected(r.repo, 'r1', r.repo), r.key('afterFix'));
  assert.deepEqual(checksProblems(nodes, entries, checksExpected(r.repo, 'r1', r.repo)), []);
  assert.equal(checksProblems(nodes, entries.map(({ wholeSuiteOwed, ...e }) => e), checksExpected(r.repo, 'r1', r.repo)).length, 1, 'without the debt the same entry is a reused full result for the wrong key');
  // Landing takes it for no full-check proof, even when its key, output line and every other field look like a full result's.
  const tree = r.git('rev-parse', 'HEAD^{tree}'), head = r.git('rev-parse', 'HEAD');
  const options = { tree, head, release: 'r1', checks: r.tiers.full, tiers: r.tiers, execution: EXECUTION, readable: () => true };
  const full = { name: 'test', command: r.tiers.full.test, exitCode: 0, reused: true, head, tree, key: r.key('full'), execution: EXECUTION, log: 'readable' };
  const record = (c) => ({ verdict: 'passed', provenance: { release: 'r1' }, nodes: { 'final-gate': 'completed' }, outputs: { 'final-gate': `checks key ${r.key('full')} reused from verify` }, checks: [c] });
  assert.equal(integrationReuse(record(full), options)?.length, 1);
  assert.equal(integrationReuse(record({ ...full, wholeSuiteOwed: true }), options), null);
  assert.equal(integrationReuse(record(entries[0]), options), null);
});

test('each actual check execution keeps one timing observation, and a reused result adds none (DH-1167)', () => {
  const r = tieredRepo();
  const stop = (...a) => spawnSync(process.execPath, [GATE, 'checks', r.out, ...a], { cwd: r.repo, encoding: 'utf8', env: { ...r.env, HB_CHECK_CALLER: 'stop' }, windowsHide: true });
  const timing = () => fs.readFileSync(path.join(r.out, 'timing.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(stop('implement').status, 0);
  fs.rmSync(path.join(r.out, 'checks.json'));
  assert.equal(stop('verify').status, 0);
  const first = timing();
  assert.deepEqual(first.map((x) => [x.kind, x.phase, x.tier, x.owesSuite === true]), [['check', 'stop-quick', 'quick', false], ['check', 'stop-verify', 'afterFix', true]]);
  assert.ok(first.every((x) => Number.isFinite(x.durationMs) && x.durationMs >= 0 && x.exitCode === 0 && x.run === 'run'));
  assert.equal(new Set(first.map((x) => x.id)).size, 2);
  // The saved entry names the execution it came from, and the later verify copies that result without running anything.
  assert.equal(r.entries()[0].executionId, first[1].id);
  assert.equal(r.gate('verify', '--reuse').status, 0);
  assert.equal(r.letters(), 'QA');
  assert.deepEqual(timing(), first);
  assert.equal(r.entries()[0].executionId, first[1].id, 'the copy keeps the id of its source execution');
});

test('afterFix: the final gate accepts the first verify\'s passing result for the exact clean commit and runs the full tier for any other (DH-969)', () => {
  const r = tieredRepo({ second: true });
  assert.equal(r.gate('implement').status, 0);
  assert.equal(r.gate('verify').status, 0);
  assert.equal(r.gate('verify', '--reuse').status, 0);
  const res = r.gate('final-gate', '--reuse');
  assert.equal(res.status, 0, res.stderr);
  assert.equal(r.letters(), 'QA', 'the full tier ran at the final gate');
  assert.match(res.stdout, new RegExp(`^checks key ${r.key('afterFix')} accepted from verify \\(afterFix tier\\): the whole suite is owed to the lane check$`, 'm'));
  const entries = r.entries();
  assert.equal(entries.length, 2);
  assert.ok(entries.every((e) => e.wholeSuiteOwed === true && e.exitCode === 0 && fs.existsSync(e.log)));
  // The record the host reads for the finished run holds no false mismatch.
  const nodes = [{ nodeId: 'final-gate', state: 'completed', outputPreview: res.stdout.slice(0, 200) }];
  assert.deepEqual(checksProblems(nodes, entries, checksExpected(r.repo, 'r1', r.repo)), []);
  // Another commit, with or without the same tree, a dirty tree, a failed entry and a partial list each leave it nothing to accept.
  // Each case starts from the first verify's saved result, so only the final gate runs in it.
  const saved = fs.readFileSync(path.join(r.out, 'checks.json'), 'utf8');
  const ranFull = (label, prepare, undo) => {
    fs.writeFileSync(path.join(r.out, 'checks.json'), saved);
    prepare();
    const before = r.letters();
    const got = r.gate('final-gate', '--reuse');
    assert.equal(got.status, 0, `${label}: ${got.stderr}`);
    assert.equal(r.letters(), `${before}F`, `${label}: the full tier did not run`);
    assert.doesNotMatch(got.stdout, /owed to the lane check/, label);
    assert.ok(r.entries().every((e) => e.wholeSuiteOwed === undefined && e.reused === false && e.step === 'final-gate'), label);
    undo?.();
  };
  ranFull('another HEAD, same tree', () => r.git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'same tree'), () => r.git('reset', '-q', '--hard', 'HEAD~1'));
  ranFull('another tree', () => r.commit('later.txt'), () => r.git('reset', '-q', '--hard', 'HEAD~1'));
  ranFull('dirty tree', () => fs.writeFileSync(path.join(r.repo, 'scratch.txt'), 'x'), () => fs.rmSync(path.join(r.repo, 'scratch.txt')));
  ranFull('failed entry', () => fs.writeFileSync(path.join(r.out, 'checks.json'), JSON.stringify(JSON.parse(saved).map((e, i) => ({ ...e, exitCode: i ? 1 : 0 })))));
  ranFull('partial list', () => fs.writeFileSync(path.join(r.out, 'checks.json'), JSON.stringify(JSON.parse(saved).slice(0, 1))));
});

test('afterFix: a passing result whose command wrote no results report is not reusable: verify runs the tier again and the final gate runs the full tier (DH-969)', () => {
  const r = tieredRepo({ report: false });
  assert.equal(r.gate('implement').status, 0);
  const stop = r.gate('verify');
  assert.equal(stop.status, 0, stop.stderr);
  assert.match(stop.stdout, /test evidence unavailable for test/);
  assert.deepEqual([r.entries()[0].exitCode, r.entries()[0].testEvidenceAvailable, r.entries()[0].wholeSuiteOwed], [0, false, true]);
  const again = r.gate('verify', '--reuse');
  assert.equal(again.status, 0, again.stderr);
  assert.equal(r.letters(), 'QAA', 'verify did not run the tier again');
  assert.doesNotMatch(again.stdout, /reused from/);
  const final = r.gate('final-gate', '--reuse');
  assert.equal(final.status, 0, final.stderr);
  assert.equal(r.letters(), 'QAAF', 'the final gate did not run the full tier');
  assert.doesNotMatch(final.stdout, /owed to the lane check/);
  assert.ok(r.entries().every((e) => e.wholeSuiteOwed === undefined && e.step === 'final-gate'));
});

test('afterFix: a failing afterFix result at verify fails the gate and is not owed (DH-969)', () => {
  const r = tieredRepo({ exit: 3 });
  const res = r.gate('verify');
  assert.equal(res.status, 1, res.stderr);
  assert.match(res.stdout, /FAIL test/);
  assert.deepEqual([r.entries()[0].exitCode, r.entries()[0].wholeSuiteOwed], [3, undefined]);
  assert.equal(r.letters(), 'A', 'the full tier stood in for the failing afterFix tier');
  // A failed result is never reused, and nothing at the final gate accepts it.
  assert.equal(r.gate('verify', '--reuse').status, 1);
  assert.equal(r.gate('final-gate', '--reuse').status, 0);
  assert.equal(r.letters(), 'AAF');
});

// AC2 of DH-969 on the gate's side, DH-1239: what the changed tier is told to start from.
test('afterFix: the changed base is the claim baseline only where provenance and the host\'s launch record agree on an ancestor, and never a value the caller gave (DH-969)', () => {
  const r = tieredRepo();
  const claim = r.git('rev-parse', 'HEAD');
  r.commit('work.txt');
  const stray = { HB_CHANGED_BASE: 'stray', HB_FULL_PASS_HEAD: 'stray' };
  const verifyWith = (extra = {}) => {
    // A passing verify result from an earlier call outranks the claim baseline (DH-1239); each case reads the claim input alone.
    fs.rmSync(path.join(r.out, 'checks.json'), { force: true });
    const env = { ...process.env, WORKFLOW_ID: 'run', HB_HEAVY_CHECKS: '0', HB_TEST_CHECK_GRACE_MS: '0', ...extra };
    delete env.ARCHON_NODE_EXECUTION;
    delete env.HB_INTEGRATION_BRANCH;
    const res = spawnSync(process.execPath, [GATE, 'checks', r.out, 'verify'], { cwd: r.repo, env, encoding: 'utf8', windowsHide: true });
    assert.equal(res.status, 0, res.stderr);
    return [r.base(), r.seen()];
  };
  const head = r.git('rev-parse', 'HEAD'), elsewhere = r.git('commit-tree', 'HEAD^{tree}', '-m', 'elsewhere');
  for (const [label, pin, expected] of [
    ['provenance and launch record agree', { base: claim }, claim],
    ['no launch record row for this run', { base: claim, row: 'another-run' }, 'unset'],
    ['the launch record names another commit', { base: claim, recorded: head }, 'unset'],
    ['provenance belongs to another run', { base: claim, run: 'another-run' }, 'unset'],
    ['not a commit of this repository', { base: 'f'.repeat(40) }, 'unset'],
    ['not 40 hex characters', { base: claim.slice(0, 12) }, 'unset'],
    ['a commit that is not an ancestor of HEAD', { base: elsewhere }, 'unset'],
  ]) {
    r.pin(pin);
    assert.deepEqual(verifyWith(stray), [expected, 'unset'], label);
  }
  fs.rmSync(path.join(r.out, 'provenance.json'));
  fs.rmSync(path.join(r.repo, '.harness/runs.jsonl'));
  assert.deepEqual(verifyWith(stray), ['unset', 'unset'], 'no provenance and no launch record');
  // The base is the verify's own head at the first fix, then the previous fix's head, so each earlier round's work counts (DH-1239).
  r.pin({ base: claim });
  const verified = r.git('rev-parse', 'HEAD');
  r.commit('fix1.txt');
  postFixAt(r, 1, stray);
  assert.deepEqual([r.base(), r.seen()], [verified, 'unset']);
  const firstFix = r.git('rev-parse', 'HEAD');
  r.commit('fix2.txt');
  postFixAt(r, 2);
  assert.deepEqual([r.base(), r.seen()], [firstFix, 'unset']);
  // A later proven whole-suite pass is the base instead, and no changed-tier head is offered beside it.
  assert.equal(r.gate('final-gate').status, 0);
  const pass = r.git('rev-parse', 'HEAD');
  r.commit('fix3.txt');
  postFixAt(r, 3, stray);
  assert.deepEqual([r.base(), r.seen()], ['unset', pass]);
});

// DH-1239: an integration branch merged into the task branch is not re-tested: the base is its newest merged commit.
test('the changed base is the newest integration commit merged into HEAD', () => {
  const r = tieredRepo();
  const claim = r.git('rev-parse', 'HEAD');
  r.pin({ base: claim });
  const branch = r.git('rev-parse', '--abbrev-ref', 'HEAD');
  r.git('checkout', '-q', '-b', 'integration-work');
  fs.writeFileSync(path.join(r.repo, 'm1.txt'), 'x'); r.git('add', 'm1.txt'); r.git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'm1');
  fs.writeFileSync(path.join(r.repo, 'm2.txt'), 'x'); r.git('add', 'm2.txt'); r.git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'm2');
  const merged = r.git('rev-parse', 'HEAD');
  r.git('checkout', '-q', branch);
  r.git('-c', 'user.name=t', '-c', 'user.email=t@t', 'merge', '-q', '--no-ff', '-m', 'merge integration', 'integration-work');
  r.git('update-ref', 'refs/remotes/origin/integration-work', merged);
  const baseWith = (extra) => {
    fs.rmSync(path.join(r.out, 'checks.json'), { force: true });
    const env = { ...process.env, WORKFLOW_ID: 'run', HB_HEAVY_CHECKS: '0', HB_TEST_CHECK_GRACE_MS: '0', ...extra };
    delete env.ARCHON_NODE_EXECUTION;
    const res = spawnSync(process.execPath, [GATE, 'checks', r.out, 'verify'], { cwd: r.repo, env, encoding: 'utf8', windowsHide: true });
    assert.equal(res.status, 0, res.stderr);
    return r.base();
  };
  assert.equal(baseWith({ HB_INTEGRATION_BRANCH: 'integration-work' }), merged);
  assert.equal(baseWith({}), claim, 'no integration ref named');
  // A merge base that does not descend from the claim baseline, and a ref that does not resolve, keep the claim baseline.
  const orphan = r.git('commit-tree', 'HEAD^{tree}', '-m', 'orphan');
  r.git('update-ref', 'refs/remotes/origin/integration-work', orphan);
  assert.equal(baseWith({ HB_INTEGRATION_BRANCH: 'integration-work' }), claim);
  assert.equal(baseWith({ HB_INTEGRATION_BRANCH: 'no-such-branch' }), claim);
});

// DH-1239: every post-fix check starts from the run's last passing afterFix head, so earlier rounds are not re-tested.
test('post-fix starts from the run\'s last passing afterFix head', () => {
  const r = tieredRepo();
  const claim = r.git('rev-parse', 'HEAD');
  r.pin({ base: claim });
  assert.equal(r.gate('verify').status, 0);
  const verified = r.git('rev-parse', 'HEAD');
  r.commit('fix1.txt');
  postFixAt(r, 1);
  assert.deepEqual([r.base(), r.seen()], [verified, 'unset']);
  const firstFix = r.git('rev-parse', 'HEAD');
  r.commit('fix2.txt');
  postFixAt(r, 2);
  assert.deepEqual([r.base(), r.seen()], [firstFix, 'unset']);
  const secondFix = r.git('rev-parse', 'HEAD');
  // A failed or incomplete round is passed over, so the last passing head stays the base.
  r.commit('fix3.txt');
  const thirdFix = r.git('rev-parse', 'HEAD');
  const third = path.join(r.out, 'post-fix', '3');
  fs.mkdirSync(third, { recursive: true });
  fs.writeFileSync(path.join(third, 'checks.json'), JSON.stringify([{ name: 'test', command: r.tiers.afterFix.test, exitCode: 1, head: thirdFix, tree: r.git('rev-parse', 'HEAD^{tree}'), key: r.key('afterFix'), execution: EXECUTION, log: 'unreadable' }]));
  r.commit('fix4.txt');
  postFixAt(r, 4);
  assert.deepEqual([r.base(), r.seen()], [secondFix, 'unset']);
});

// DH-1239: the stop check's quick pass is handed to the afterFix commands for that exact tree only.
test('the afterFix commands at verify learn the quick tree that already passed', () => {
  const r = tieredRepo();
  const tree = r.git('rev-parse', 'HEAD^{tree}');
  const verify = (extra = {}) => {
    fs.rmSync(path.join(r.out, 'checks.json'), { force: true });
    const env = { ...process.env, WORKFLOW_ID: 'run', HB_HEAVY_CHECKS: '0', HB_TEST_CHECK_GRACE_MS: '0', ...extra };
    delete env.ARCHON_NODE_EXECUTION;
    const res = spawnSync(process.execPath, [GATE, 'checks', r.out, 'verify'], { cwd: r.repo, env, encoding: 'utf8', windowsHide: true });
    assert.equal(res.status, 0, res.stderr);
    return res;
  };
  // No quick result: none is given, and the caller's value is no evidence.
  verify({ HB_QUICK_PASS_TREE: 'stray' });
  assert.equal(r.tree(), 'unset');
  // The stop check's quick tier passed on this tree, so the verify's afterFix command learns it.
  assert.equal(r.gate('implement').status, 0);
  verify();
  assert.equal(r.tree(), tree);
  // Another tree is not covered by that pass.
  r.commit('later.txt');
  verify();
  assert.equal(r.tree(), 'unset');
});

// DH-2846: the sign for the shorter check. A failed check of the run takes it away for good, also after a later pass.
test('the sign that no check has failed is given at the first check and stays away after a failed one, although a later one passed', () => {
  const r = tieredRepo();
  r.pin();
  r.commit('work.txt');
  assert.equal(r.gate('implement').status, 0);
  assert.equal(r.sign(), 'unset', 'the quick tier gets no sign');
  r.failing(true);
  assert.equal(r.gate('verify').status, 1);
  assert.equal(r.sign(), '1');
  r.failing(false);
  r.commit('repair.txt');
  assert.equal(r.gate('verify').status, 0);
  assert.equal(r.sign(), 'unset', 'the check after the failed one');
  r.commit('fix1.txt');
  postFixAt(r, 1);
  assert.equal(r.sign(), 'unset', 'the check after a passed one that follows a failed one');
});

test('the sign stays after a passed check, and is absent in a run that began past its claim baseline or whose records cannot prove it', () => {
  const r = tieredRepo();
  const claim = r.pin();
  r.commit('work.txt');
  assert.equal(r.gate('implement').status, 0);
  assert.equal(r.gate('verify').status, 0);
  assert.equal(r.sign(), '1');
  r.commit('fix1.txt');
  postFixAt(r, 1);
  assert.equal(r.sign(), '1', 'the check after a passed one');
  // The caller's own value is no evidence, at any step.
  r.env.HB_NO_FAILED_CHECK = '1';
  const signWith = (pin) => { r.pin({ base: claim, ...pin }); assert.equal(r.gate('verify').status, 0); return r.sign(); };
  assert.equal(signWith({ start: r.git('rev-parse', 'HEAD') }), 'unset', 'the run began past the claim baseline');
  assert.equal(signWith({ recorded: r.git('rev-parse', 'HEAD') }), 'unset', 'the launch record names another commit');
  assert.equal(signWith({}), '1', 'the same run with its records in order');
  const timing = path.join(r.out, 'timing.jsonl');
  fs.appendFileSync(timing, '{"partial\n');
  assert.equal(signWith({}), 'unset', 'an unreadable line in the record of checks');
  fs.rmSync(timing);
  assert.equal(signWith({}), 'unset', 'no record of checks');
  assert.equal(r.gate('final-gate').status, 0);
  assert.equal(r.sign(), 'unset', 'the full tier');
});

test('without an afterFix tier the stop check\'s verify phase and the first verify run the full tier and owe nothing (DH-969)', () => {
  const r = tieredRepo();
  const tiers = { ...r.tiers };
  delete tiers.afterFix;
  r.write(`${SHARED}/check-tiers.json`, tiers);
  assert.equal(r.gate('implement').status, 0);
  fs.rmSync(path.join(r.out, 'checks.json'));
  assert.equal(r.gate('verify').status, 0);
  assert.equal(r.letters(), 'QF');
  const res = r.gate('verify', '--reuse');
  assert.equal(res.status, 0, res.stderr);
  assert.equal(r.letters(), 'QF');
  assert.match(res.stdout, /reused from verify/);
  const [entry] = r.entries();
  assert.deepEqual([entry.key, entry.reused, entry.wholeSuiteOwed], [checksKey(r.git('rev-parse', 'HEAD^{tree}'), { tier: 'full', contract: tiers }, 'r1'), true, undefined]);
  assert.equal(r.gate('final-gate', '--reuse').status, 0);
  assert.equal(r.letters(), 'QF');
});
// The YAML runs rounds-ok before the final check, so a malformed post-fix record stops there and the fallback below is only reached by
// a record that cleared it: a passing one without a usable results report is no evidence for the final gate, which then runs the full tier.
test('afterFix: a malformed post-fix record stops rounds-ok before the final check; one without a results report clears it and the final gate runs the full tier (DH-969)', () => {
  const r = tieredRepo({ second: true });
  const env = { ...process.env, WORKFLOW_ID: 'run', HB_HEAVY_CHECKS: '0', HB_TEST_CHECK_GRACE_MS: '0', ARCHON_NODE_EXECUTION: JSON.stringify({ runId: 'run', path: 'fix-check-r1' }) };
  const gate = (...args) => spawnSync(process.execPath, [GATE, ...args], { cwd: r.repo, env, encoding: 'utf8', windowsHide: true });
  const receipt = (dir, n, data) => { fs.mkdirSync(path.join(r.out, dir), { recursive: true }); fs.writeFileSync(path.join(r.out, dir, `${String(n).padStart(2, '0')}.json`), JSON.stringify({ n, ...data })); };
  const at = () => ({ head: r.git('rev-parse', 'HEAD'), tree: r.git('rev-parse', 'HEAD^{tree}') });
  const first = at();
  receipt('reviews', 1, { ...first, verdict: 'changes', findings: [] });
  receipt('review-heads', 1, first);
  r.commit('fix1.txt');
  const fixed = at();
  receipt('fixes', 1, { reviewed: first.head, ...fixed });
  receipt('reviews', 2, { ...fixed, verdict: 'approve', findings: [] });
  receipt('review-heads', 2, fixed);
  const post = gate('post-fix', r.out, '1', '1');
  assert.equal(post.status, 0, post.stderr);
  const file = path.join(r.out, 'post-fix', '1', 'checks.json');
  const saved = fs.readFileSync(file, 'utf8');
  assert.equal(gate('rounds-ok', r.out).status, 0);
  const accepted = gate('checks', r.out, 'final-gate', '--reuse');
  assert.match(accepted.stdout, /accepted from post-fix \(afterFix tier\): the whole suite is owed to the lane check/);
  assert.equal(r.letters(), 'A', 'the final gate ran a tier');
  // A partial record stops the gate before any final check.
  fs.writeFileSync(file, JSON.stringify(JSON.parse(saved).slice(0, 1)));
  const stopped = gate('rounds-ok', r.out);
  assert.equal(stopped.status, 1);
  assert.match(stopped.stderr, /post-fix 1: invalid check evidence/);
  // A passing record whose results report is gone clears rounds-ok, but cannot be accepted: the full tier runs.
  fs.writeFileSync(file, JSON.stringify(JSON.parse(saved).map((e) => ({ ...e, testResults: path.join(r.out, 'missing-results.json') }))));
  assert.equal(gate('rounds-ok', r.out).status, 0);
  fs.rmSync(path.join(r.out, 'checks.json'));
  const full = gate('checks', r.out, 'final-gate', '--reuse');
  assert.equal(full.status, 0, full.stderr);
  assert.equal(r.letters(), 'AF', 'the final gate did not run the full tier');
  assert.doesNotMatch(full.stdout, /owed to the lane check/);
});
