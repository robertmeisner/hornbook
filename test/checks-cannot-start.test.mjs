// DH-689: a run stops at the first checks step that cannot start for a cause outside the change, and names the cause.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { TEST_TMP } from './temp-root.mjs';
import { checksBlockedProblem } from '../src/run-verify.mjs';

const gate = path.resolve(process.env.HB_TEST_GATE ?? 'components/workflows/.shared/gate.mjs');
const dir = path.join(TEST_TMP, 'artifacts');
const repo = path.join(TEST_TMP, 'repo');
const shared = path.join(repo, '.archon/workflows/hornbook/.shared');
fs.mkdirSync(dir);
fs.mkdirSync(shared, { recursive: true });
const git = (...args) => {
  const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
git('init', '-q');
git('config', 'user.name', 'Test');
git('config', 'user.email', 'test@example.invalid');
// The gate's shared files and the files the fixture checks write are not the implementer's uncommitted work.
fs.appendFileSync(path.join(repo, '.git/info/exclude'), '\n.archon/\n.harness/\nran-*\n');
git('commit', '--allow-empty', '-qm', 'baseline');
const baseline = git('rev-parse', 'HEAD');
git('update-ref', 'refs/remotes/origin/main', baseline);
fs.writeFileSync(path.join(repo, 'source.txt'), 'implemented');
git('add', 'source.txt');
git('commit', '-qm', 'work');
const head = git('rev-parse', 'HEAD');
const task = 'Backlog task DH-1 (version abcdef012345): Example\n\nAcceptance criteria:\n1. Works\n\nDefinition of done:\n1. Done';
fs.writeFileSync(path.join(dir, 'provenance.json'), JSON.stringify({ baseline, task, criteriaSnapshot: { id: 'DH-1', version: 'abcdef012345', criteria: [{ number: 1, text: 'Works' }] } }));

// Fixture checks: each is one command of the Node that runs this test, so the result is the same on every platform
// and does not depend on a `node` on PATH.
const node = (code) => `"${process.execPath}" -e "${code}"`;
const MISSING = node('process.exit(127)');
const WORDY = node("console.error('write ENOSPC: no space left on device'); process.exit(1)");
const DECLARED = node("console.log('hb-cannot-start: more than 4 worktrees exist'); process.exit(1)");
const FAILING = node('process.exit(1)');
const PASSING = node('process.exit(0)');
const touch = (name) => node(`require('fs').writeFileSync('${name}', '')`);
const config = (checks) => fs.writeFileSync(path.join(shared, 'checks.json'), JSON.stringify(checks));
const env = { ...process.env, HB_INTEGRATION_BRANCH: 'main' };
const run = (...args) => spawnSync(process.execPath, [gate, ...args], { cwd: repo, env, encoding: 'utf8', windowsHide: true });
const checks = (step, flag, out = dir) => run('checks', out, step, ...(flag ? [flag] : []));
const marker = (root = dir) => { try { return JSON.parse(fs.readFileSync(path.join(root, 'checks-blocked.json'), 'utf8')); } catch { return null; } };
const ran = (name) => fs.existsSync(path.join(repo, name));
const reset = () => {
  for (const f of ['checks-blocked.json', 'checks-passed.json', 'checks.json', 'implement-diagnostic.json', 'implement-status.json']) fs.rmSync(path.join(dir, f), { force: true });
  for (const f of fs.readdirSync(repo)) if (f.startsWith('ran-')) fs.rmSync(path.join(repo, f));
};

test('a check whose command is missing stops the step at once, runs no later check and records the cause', () => {
  reset();
  config({ first: MISSING, second: touch('ran-second') });
  const res = checks('verify');
  assert.equal(res.status, 1);
  assert.match(res.stderr, /GATE FAILED: checks cannot start \(first\): a command of the check is missing or cannot be run \(exit code 127\)\. This is not a result about the change/);
  assert.equal(ran('ran-second'), false, 'the second check must not run');
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'checks.json'), 'utf8'));
  assert.deepEqual(saved.map((r) => [r.name, r.exitCode, r.cannotStart]), [['first', 127, 'a command of the check is missing or cannot be run (exit code 127)']]);
  const stop = marker();
  assert.deepEqual([stop.step, stop.check, stop.declared, stop.head], ['verify', 'first', false, head]);
  // The host names the same cause as one problem of the run.
  assert.equal(checksBlockedProblem(dir), 'checks cannot start at verify (check first): a command of the check is missing or cannot be run (exit code 127)');
});

test('a command that cannot be executed (exit code 126) and a process that cannot be started are recognised', () => {
  reset();
  config({ test: node('process.exit(126)') });
  assert.match(checks('verify').stderr, /GATE FAILED: checks cannot start \(test\): a command of the check is missing or cannot be run \(exit code 126\)/);
  // A command given without a shell that does not exist: starting the process itself fails, and the cause names the error.
  reset();
  config({ test: ['hb-no-such-command-for-this-test'] });
  const res = checks('verify');
  assert.equal(res.status, 1);
  assert.match(res.stderr, /GATE FAILED: checks cannot start \(test\): the check process did not start \(ENOENT\)/);
  const [entry] = JSON.parse(fs.readFileSync(path.join(dir, 'checks.json'), 'utf8'));
  assert.deepEqual([entry.exitCode, entry.cannotStart], [null, 'the check process did not start (ENOENT)']);
  assert.equal(marker().step, 'verify');
});

test('another step of the same commit runs nothing and names the cause; the recording step may try again', () => {
  reset();
  config({ only: MISSING });
  assert.equal(checks('verify').status, 1);
  config({ only: touch('ran-final') });
  const final = checks('final-gate', '--reuse');
  assert.equal(final.status, 1);
  assert.match(final.stderr, /GATE FAILED: checks cannot start \(only\): .*recorded at the verify step for this commit, so no check was run again/);
  assert.equal(ran('ran-final'), false);
  // The cause is fixed and the verify step runs again, as a resumed run does: it passes and the record is gone.
  const again = checks('verify');
  assert.equal(again.status, 0, again.stderr);
  assert.equal(ran('ran-final'), true);
  assert.equal(marker(), null);
  assert.equal(checksBlockedProblem(dir), null);
  assert.equal(checks('final-gate', '--reuse').status, 0);
});

test('a cause the project check declares is recognised; an ordinary failure, whatever it prints, and a pass are not', () => {
  // Words in a failing check's output are never read as a cause: a suite may print anything, a disk-full test included.
  reset();
  config({ test: WORDY });
  const wordy = checks('verify');
  assert.equal(wordy.status, 1);
  assert.doesNotMatch(wordy.stderr, /cannot start/);
  assert.equal(marker(), null);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'checks.json'), 'utf8'))[0].cannotStart, undefined);
  for (const [command, cause] of [
    [DECLARED, /the project's check says so: more than 4 worktrees exist/],
    // A declared reason that is not plain text is not repeated: check output may hold a secret.
    [node("console.log('hb-cannot-start: TOKEN=$abc'); process.exit(1)"), /the project's check says so: read its log for the reason/],
  ]) {
    reset();
    config({ test: command });
    const res = checks('verify');
    assert.equal(res.status, 1);
    assert.match(res.stderr, /GATE FAILED: checks cannot start \(test\): /);
    assert.match(marker().cause, cause);
  }
  reset();
  config({ test: FAILING });
  const failed = checks('verify');
  assert.equal(failed.status, 1);
  assert.doesNotMatch(failed.stderr, /cannot start/);
  assert.equal(marker(), null);
  // The declaring line starts its line: an indented one, as inside a test's quoted output, declares nothing.
  reset();
  config({ test: node("console.log('  hb-cannot-start: only quoted'); process.exit(1)") });
  assert.doesNotMatch(checks('verify').stderr, /cannot start/);
  assert.equal(marker(), null);
  // The declaring line counts only with a failing exit code.
  reset();
  config({ test: node("console.log('hb-cannot-start: only a note')") });
  assert.equal(checks('verify').status, 0);
  assert.equal(marker(), null);
});

test('post-fix checks that cannot start fail the step, where an ordinary failing check goes on to the next review', () => {
  reset();
  const post = path.join(dir, 'post-fix', '1');
  fs.mkdirSync(post, { recursive: true });
  config({ test: FAILING });
  assert.equal(checks('post-fix', null, post).status, 0, 'an ordinary failure is left to the next review');
  assert.equal(marker(), null);
  fs.rmSync(post, { recursive: true });
  fs.mkdirSync(post, { recursive: true });
  config({ test: DECLARED });
  const res = checks('post-fix', null, post);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /GATE FAILED: checks cannot start \(test\): the project's check says so: more than 4 worktrees exist/);
  // The record lies in the run's artifacts, not in the round's folder, so the final gate finds it.
  assert.equal(marker().step, 'post-fix');
  config({ test: touch('ran-final') });
  assert.match(checks('final-gate', '--reuse').stderr, /recorded at the post-fix step/);
  assert.equal(ran('ran-final'), false);
  fs.rmSync(path.join(dir, 'post-fix'), { recursive: true });
});

test('a command that passed earlier in the run and is missing after a fix is an ordinary failure for the next review', () => {
  reset();
  // One command for the whole run: it exits 0 until the marker file exists, then 127, as after a fix that broke it.
  const command = node("process.exit(require('fs').existsSync('ran-broken') ? 127 : 0)");
  config({ test: command });
  assert.equal(checks('verify').status, 0);
  fs.writeFileSync(path.join(repo, 'ran-broken'), '');
  const post = path.join(dir, 'post-fix', '1');
  fs.mkdirSync(post, { recursive: true });
  const res = checks('post-fix', null, post);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(marker(), null);
  const [entry] = JSON.parse(fs.readFileSync(path.join(post, 'checks.json'), 'utf8'));
  assert.deepEqual([entry.exitCode, entry.cannotStart], [127, undefined]);
  fs.rmSync(path.join(dir, 'post-fix'), { recursive: true });
  // The same exit code from a command that never exited 0 in the run still stops it.
  reset();
  fs.writeFileSync(path.join(repo, 'ran-broken'), '');
  const never = checks('verify');
  assert.equal(never.status, 1);
  assert.match(never.stderr, /GATE FAILED: checks cannot start \(test\): a command of the check is missing or cannot be run \(exit code 127\)/);
});

test('the implement step ends its tries at once for a declared cause, and the run fails naming it', () => {
  reset();
  config({ test: DECLARED });
  fs.writeFileSync(path.join(dir, 'implement-status.json'), '{"complete":true,"remaining":[]}');
  const res = run('implement-complete', dir);
  // Exit 0 ends the implement loop; implement-result then fails the run with the same message.
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /^checks cannot start \(test\): the project's check says so: more than 4 worktrees exist; this is not a result about the change/);
  const diagnostic = JSON.parse(fs.readFileSync(path.join(dir, 'implement-diagnostic.json'), 'utf8'));
  // Not a coordinator stop: the next run needs no answer from the coordinator.
  assert.deepEqual([diagnostic.ok, diagnostic.blocked, diagnostic.cannotStart, diagnostic.checks], [false, false, "the project's check says so: more than 4 worktrees exist", 'failed']);
  const final = run('implement-complete', dir, 'final', '20');
  assert.equal(final.status, 1);
  assert.match(final.stderr, /^GATE FAILED: checks cannot start \(test\): /);
  assert.doesNotMatch(final.stderr, /implement incomplete after/);
});

test('the implement step hands a missing command back once, then stops when it comes back', () => {
  reset();
  config({ test: MISSING });
  const complete = () => fs.writeFileSync(path.join(dir, 'implement-status.json'), '{"complete":true,"remaining":[]}');
  complete();
  const first = run('implement-complete', dir);
  assert.equal(first.status, 1, 'the first result goes back to the implementer');
  assert.match(first.stderr, /run: checks cannot start \(test\): a command of the check is missing or cannot be run \(exit code 127\)\. If your change caused this/);
  assert.match(first.stderr, /Then report complete again: the same result a second time stops the run and names this cause/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'implement-diagnostic.json'), 'utf8')).cannotStart, undefined);
  complete();
  const second = run('implement-complete', dir);
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /^checks cannot start \(test\): a command of the check is missing/);
  assert.match(run('implement-complete', dir, 'final', '20').stderr, /^GATE FAILED: checks cannot start \(test\): /);
  // A repaired command passes on the next report and leaves no record behind.
  config({ test: PASSING });
  complete();
  assert.equal(run('implement-complete', dir).status, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'implement-diagnostic.json'), 'utf8')).ok, true);
  assert.equal(marker(), null);
});
