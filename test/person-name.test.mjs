// A command from an agent session under a person's name is refused before anything runs (personNameRefusal in
// src/session.mjs, called first by orientationGate in bin/hb.mjs); where hb finds no session nothing changes.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fixtures } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';

const HB = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const tmp = (name) => fs.mkdtempSync(path.join(TEST_TMP, `hb-person-${name}-`));

// A process tree under a fake /proc: each entry [pid, ppid, argv, start time, name].
function fakeProc(chain) {
  const root = tmp('proc');
  for (const [pid, ppid, argv, start, name = path.basename(argv[0])] of chain) {
    fs.mkdirSync(path.join(root, String(pid)));
    fs.writeFileSync(path.join(root, String(pid), 'cmdline'), `${argv.join('\0')}\0`);
    fs.writeFileSync(path.join(root, String(pid), 'stat'), `${pid} (${name}) ${['S', String(ppid), ...Array(17).fill('0'), String(start)].join(' ')} 0 0\n`);
  }
  return root;
}
const seam = (root, extra = {}) => ({ NODE_TEST_CONTEXT: 'child', HB_PROC_ROOT: root, HB_PROC_START: '300', ...extra });
const WSL = [[100, 50, ['/init'], 5, 'Relay(300)'], [50, 2, ['/init'], 4, 'SessionLeader'], [2, 1, ['/init'], 2, 'init-systemd(Ub']];
const TREES = {
  agent: fakeProc([[300, 200, ['bash', '-c', 'hb x'], 9], [200, 1, ['claude'], 777]]),
  relay: fakeProc([[300, 100, ['bash', '-l', 'script.sh'], 9], ...WSL]),
  script: fakeProc([[300, 250, ['bash'], 9], [250, 1, ['node', 'script.mjs'], 8]]),
};
const env = (tree, extra = {}) => {
  const e = { ...process.env, HB_HOME: tmp('home'), ...seam(TREES[tree], extra) };
  for (const name of ['HB_ACTOR', 'HB_READONLY', 'HB_PROJECT', 'HB_PASS_OLD_RELEASE', 'HB_INTEGRATION_BRANCH']) if (!(name in extra)) delete e[name];
  return e;
};
const { project, remote } = fixtures.ready();
const hb = (e, ...args) => spawnSync(process.execPath, [HB, ...args, '--project', project], { encoding: 'utf8', env: e, windowsHide: true, timeout: 60000 });
const tip = () => spawnSync('git', ['rev-parse', 'refs/heads/hb/backlog'], { cwd: remote, encoding: 'utf8', windowsHide: true }).stdout.trim();
const REFUSED = /^hb: an agent session cannot act under a person's name; show the person this line to type: (.*)$/m;

test('an agent session: a dry run, a read and a write under a person are refused with the command to type, and nothing is written', () => {
  const before = tip();
  const dry = hb(env('agent'), 'task', 'set', 'DH-1', 'x', '--as', 'human:pat', '--dry-run');
  assert.equal(dry.status, 1, dry.stderr);
  assert.equal(dry.stderr.trimEnd().split('\n').length, 1, dry.stderr);
  assert.match(dry.stderr, REFUSED);
  assert.match(dry.stderr.match(REFUSED)[1], /^hb task set DH-1 x --as human:pat --dry-run --project /);
  const start = hb(env('agent'), 'start', '--as', 'human:pat');
  assert.equal(start.status, 1, start.stderr);
  assert.match(start.stderr, REFUSED);
  const eq = hb(env('agent'), 'task', 'list', '--as=human:pat');
  assert.equal(eq.status, 1, eq.stderr);
  assert.match(eq.stderr, REFUSED);
  const viaEnv = hb(env('agent', { HB_ACTOR: 'human:pat' }), 'task', 'list');
  assert.equal(viaEnv.status, 1, viaEnv.stderr);
  assert.match(viaEnv.stderr, /^hb: an agent session cannot act under a person's name; show the person this line to type: hb task list --project \S+ --as human:pat\n$/);
  assert.equal(tip(), before, 'the ledger is unchanged');
});

test('an agent name is not refused, and --as wins over HB_ACTOR', () => {
  assert.doesNotMatch(hb(env('agent'), 'task', 'list', '--as', 'claude:x').stderr, REFUSED);
  assert.doesNotMatch(hb(env('agent', { HB_ACTOR: 'human:pat' }), 'task', 'list', '--as', 'claude:x').stderr, REFUSED);
  assert.doesNotMatch(hb(env('agent', { HB_ACTOR: 'human:pat' }), 'start', '--as=claude:x').stderr, REFUSED);
  // a write under an agent name, with and without a person in HB_ACTOR
  assert.doesNotMatch(hb(env('agent'), 'task', 'set', 'DH-1', 'x', '--as', 'claude:x', '--dry-run').stderr, REFUSED);
  assert.doesNotMatch(hb(env('agent', { HB_ACTOR: 'human:pat' }), 'task', 'set', 'DH-1', 'x', '--as', 'claude:x', '--dry-run').stderr, REFUSED);
});

test('a repeated, empty or = form actor option cannot hide a person from the check', () => {
  const agent = (e, ...a) => hb(env('agent', e), ...a).stderr;
  // either position of a repeated --as, whichever parser reads it
  assert.match(agent({}, 'task', 'list', '--as', 'human:pat', '--as', 'claude:x'), REFUSED);
  assert.match(agent({}, 'task', 'list', '--as', 'claude:x', '--as', 'human:pat'), REFUSED);
  // an empty --as falls back to HB_ACTOR in the task script
  assert.match(agent({ HB_ACTOR: 'human:pat' }, 'task', 'list', '--as', ''), /show the person this line to type: hb task list --as '' --project \S+ --as human:pat\n$/);
  // the task script does not read --as=<v>, so HB_ACTOR is the actor there
  assert.match(agent({ HB_ACTOR: 'human:pat' }, 'task', 'list', '--as=claude:x'), REFUSED);
});

test('a relay-only session is refused; no session, an unreadable tree and a workflow step are not', () => {
  assert.match(hb(env('relay'), 'task', 'list', '--as', 'human:pat').stderr, REFUSED);
  assert.doesNotMatch(hb(env('script'), 'task', 'list', '--as', 'human:pat').stderr, REFUSED);
  assert.doesNotMatch(hb(env('agent', { HB_PROC_START: '404' }), 'task', 'list', '--as', 'human:pat').stderr, REFUSED);
  assert.doesNotMatch(hb(env('agent', { HB_READONLY: remote }), 'task', 'list', '--as', 'human:pat').stderr, REFUSED);
});
