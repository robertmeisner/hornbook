// DH-2373: hb start records that this chat knows the release before it prints anything, so a start that ends after
// its first printed line (killed, timed out, or read through `| head -1`) still counts and later writes are not refused.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { thisHb } from '../src/changes.mjs';
import { hashFile, walk } from '../src/util.mjs';
import { fixtures } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';

const HB = path.join(path.resolve(import.meta.dirname, '..'), 'bin/hb.mjs');
const tmp = (name) => fs.mkdtempSync(path.join(TEST_TMP, `hb-markfirst-${name}-`));
const NOTICE = /does not know this project's harness/;

// A Claude Code chat (pid 200) running hb through bash (pid 300) under a fake /proc; stat field 22 is the start time.
function fakeProc() {
  const root = tmp('proc');
  for (const [pid, ppid, argv, start] of [[300, 200, ['bash'], 9], [200, 1, ['claude'], 777]]) {
    fs.mkdirSync(path.join(root, String(pid)));
    fs.writeFileSync(path.join(root, String(pid), 'cmdline'), `${argv.join('\0')}\0`);
    fs.writeFileSync(path.join(root, String(pid), 'stat'), `${pid} (${argv[0]}) ${['S', String(ppid), ...Array(17).fill('0'), String(start)].join(' ')} 0 0\n`);
  }
  return root;
}

// The environment without the hb variables a workflow run or a shell may have set; the seams count under the test runner.
function seamEnv() {
  const env = { ...process.env };
  for (const name of ['HB_INTEGRATION_BRANCH', 'HB_ACTOR', 'HB_READONLY', 'HB_PASS_OLD_RELEASE', 'HB_PROJECT', 'HB_PROC_ROOT', 'HB_PROC_START']) delete env[name];
  return { ...env, NODE_TEST_CONTEXT: 'child', HB_PROC_ROOT: fakeProc(), HB_PROC_START: '300', HB_HOME: tmp('home'), ARCHON_HOME: tmp('archon') };
}

// The fixture project at a release this hb built and activated, so both gates pass after hb start.
function releasedProject() {
  const { project } = fixtures.ready();
  const me = thisHb();
  fs.mkdirSync(path.join(project, '.harness/releases/fx-1.0.0'), { recursive: true });
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'fx-1.0.0', builder: me, activatedBy: me }));
  const files = Object.fromEntries(walk(path.join(project, '.harness/bin')).map((f) => [`.harness/bin/${f}`, hashFile(path.join(project, '.harness/bin', f))]));
  fs.writeFileSync(path.join(project, '.harness/ledger.json'), JSON.stringify({ release: 'fx-1.0.0', files, preexisting: {}, reused: {} }));
  return project;
}

// hb start in the fake chat; `cut` runs on its first stdout data; resolves once the process has closed.
async function cutStart(project, env, cut) {
  const child = spawn(process.execPath, [HB, 'start', '--as', 'claude:coord', '--project', project], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  child.stderr.resume();
  child.stdout.once('data', (chunk) => cut(child, chunk));
  const [code, signal] = await once(child, 'close');
  return { code, signal };
}

// The release marks the chat's session record holds for the project.
const marks = (env) => {
  const file = path.join(env.HB_HOME, '.hornbook', 'sessions', '200-777.json');
  if (!fs.existsSync(file)) return [];
  return Object.values(JSON.parse(fs.readFileSync(file, 'utf8')).projects ?? {}).flatMap((p) => Object.keys(p));
};

test('a start killed at its first printed line still marks the chat as knowing the release', async () => {
  const project = releasedProject();
  const env = seamEnv();
  const end = await cutStart(project, env, (child) => child.kill('SIGKILL'));
  assert.equal(end.signal, 'SIGKILL', 'the start was killed before it finished');
  assert.deepEqual(marks(env), ['fx-1.0.0']);
});

test('a start read through `| head -1` leaves the chat reading and writing without the orientation notice', async () => {
  const project = releasedProject();
  const env = seamEnv();
  await cutStart(project, env, (child, chunk) => {
    assert.match(String(chunk), /\n/, 'the first chunk holds a whole line');
    child.stdout.destroy();
  });
  const list = spawnSync(process.execPath, [HB, 'task', 'list', '--project', project], { encoding: 'utf8', env, windowsHide: true, timeout: 60000 });
  assert.equal(list.status, 0, list.stderr);
  assert.doesNotMatch(list.stderr, NOTICE);
});
