// DH-820: an unknown hb command names itself in one line, and a reader that closes stdout early ends hb quietly.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { makeReady, setup } from './backlog-helpers.mjs';

const HB = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const env = { ...process.env, HB_HOME: path.join(TEST_TMP, 'home') };
delete env.HB_ACTOR;
delete env.HB_PROJECT;

test('an unknown command prints one line on stderr, no usage on stdout, and exits 2; a near match is named', () => {
  for (const [word, hint] of [['zzzz', ''], ['constructor', ''], ['toString', ''], ['hasOwnProperty', ''], ['tsk', '; did you mean task?'], ['brif', '; did you mean brief?']]) {
    const r = spawnSync(process.execPath, [HB, word], { cwd: TEST_TMP, encoding: 'utf8', env, windowsHide: true });
    assert.equal(r.status, 2, word);
    assert.equal(r.stdout, '', word);
    assert.equal(r.stderr, `hb: unknown command '${word}'${hint}; run: hb --help\n`);
  }
});

// The reader is a real pipe whose far end `true` has closed before hb writes, so the first write fails with EPIPE.
// (A child's piped stdout in Node is a socket pair, which does not raise it.) The status is hb's own.
const closedEarly = (args, script = HB) => {
  const r = spawnSync('bash', ['-c', '"$@" | true; exit ${PIPESTATUS[0]}', '_', process.execPath, script, ...args], { cwd: TEST_TMP, env, encoding: 'utf8', windowsHide: true });
  return { status: r.status, stderr: r.stderr };
};

// Start the source backlog script directly, as hb task does (stdout inherited).
const TASK = path.resolve(import.meta.dirname, '../components/backlog/task.mjs');
for (const [name, args, script] of [
  ['hb --help', ['--help']],
  ['the backlog script behind hb task', ['help'], TASK],
]) {
  test(`${name} with stdout closed early exits without a stack trace`, { skip: process.platform === 'win32' && 'needs bash' }, () => {
    const { status, stderr } = closedEarly(args, script);
    assert.doesNotMatch(stderr, /EPIPE|^\s+at\s|Unhandled 'error'/m, stderr);
    assert.equal(status, 0, stderr);
  });
}

let briefProject;
const briefFixture = () => {
  if (!briefProject) {
    briefProject = setup(1).project;
    makeReady(briefProject, 'DH-1');
  }
  return briefProject;
};

test('hb brief reads the READY task from the disposable backlog', () => {
  const r = spawnSync(process.execPath, [HB, 'brief', '--no-fetch', '--json', '--project', briefFixture()], {
    cwd: TEST_TMP, env, encoding: 'utf8', windowsHide: true,
  });
  assert.equal(r.status, 0, r.stderr);
  const backlog = JSON.parse(r.stdout).backlog;
  assert.equal(backlog.stages.READY, 1);
  assert.ok(backlog.next.some((item) => item.id === 'DH-1' && item.stage === 'READY'));
});

test('hb brief with stdout closed early exits without a stack trace', { skip: process.platform === 'win32' && 'needs bash' }, () => {
  const { status, stderr } = closedEarly(['brief', '--no-fetch', '--project', briefFixture()]);
  assert.doesNotMatch(stderr, /EPIPE|^\s+at\s|Unhandled 'error'/m, stderr);
  assert.equal(status, 0, stderr);
});

test('a closed stdout pipe preserves an already set failure status', { skip: process.platform === 'win32' && 'needs bash' }, () => {
  const script = `await import(${JSON.stringify(HB)}); process.exitCode = 7; process.stdout.write('more output');`;
  const r = spawnSync('bash', ['-c', '"$@" | true; exit ${PIPESTATUS[0]}', '_', process.execPath, '--input-type=module', '-e', script], { cwd: TEST_TMP, env, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 7, r.stderr);
  assert.doesNotMatch(r.stderr, /EPIPE|^\s+at\s|Unhandled 'error'/m);
});

// Under Bun hb exits 0 on /dev/full: making hb see the error is a change to hb, not to this test.
const fullSkip = process.platform !== 'linux' ? 'needs /dev/full'
  : process.versions.bun ? "Bun's console.log raises no stdout 'error' event on a write error, so hb cannot see it" : false;
test('a stdout write error reports one line and fails', { skip: fullSkip }, () => {
  const r = spawnSync('bash', ['-c', '"$@" > /dev/full', '_', process.execPath, HB, '--help'], { cwd: TEST_TMP, env, encoding: 'utf8', windowsHide: true });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /^hb: stdout: .*ENOSPC.*\n$/);
});
