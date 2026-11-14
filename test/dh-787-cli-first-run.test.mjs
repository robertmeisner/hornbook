// DH-820: an unknown hb command names itself in one line, and a reader that closes stdout early ends hb quietly.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';

const HB = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const env = { ...process.env, HB_HOME: path.join(TEST_TMP, 'home') };
delete env.HB_ACTOR;
delete env.HB_PROJECT;

test('an unknown command prints one line on stderr, no usage on stdout, and exits 2; a near match is named', () => {
  for (const [word, hint] of [['nope', ''], ['tsk', '; did you mean task?'], ['brif', '; did you mean brief?']]) {
    const r = spawnSync(process.execPath, [HB, word], { cwd: TEST_TMP, encoding: 'utf8', env, windowsHide: true });
    assert.equal(r.status, 2, word);
    assert.equal(r.stdout, '', word);
    assert.equal(r.stderr, `hb: unknown command '${word}'${hint}; run: hb --help\n`);
  }
});

// The reader closes before the child writes, so the first write fails with EPIPE whatever the output size.
const closedEarly = (args, script = HB) => new Promise((resolve) => {
  const child = spawn(process.execPath, [script, ...args], { cwd: TEST_TMP, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d; });
  child.stdout.destroy();
  child.on('close', (status) => resolve({ status, stderr }));
});

// This checkout is itself a harness project. hb task runs the project's generated copy of the backlog script, which
// only a new release carries, so the source script is started directly, as hb task does (stdout inherited).
const project = path.resolve(import.meta.dirname, '..');
const TASK = path.join(project, 'components/backlog/task.mjs');
for (const [name, args, script] of [
  ['hb --help', ['--help']],
  ['the backlog script behind hb task', ['help'], TASK],
  ['hb brief', ['brief', '--no-fetch', '--project', project]],
]) {
  test(`${name} with stdout closed early exits without a stack trace`, async () => {
    const { status, stderr } = await closedEarly(args, script);
    assert.doesNotMatch(stderr, /EPIPE|^\s+at\s|Unhandled 'error'/m, stderr);
    assert.equal(status, 0, stderr);
  });
}
