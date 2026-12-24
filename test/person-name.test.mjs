// A command from an agent session under a person's name is refused before anything runs (personNameRefusal in
// src/session.mjs, called first by orientationGate in bin/hb.mjs); where hb finds no session nothing changes.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { personNameRefusal } from '../src/agent-session.mjs';
import { thisHb } from '../src/changes.mjs';
import { hashFile, walk } from '../src/util.mjs';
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
  const trailingTask = hb(env('agent'), 'start', '--as', 'human:pat', 'task');
  assert.equal(trailingTask.status, 1, trailingTask.stderr);
  assert.match(trailingTask.stderr, REFUSED);
  const eq = hb(env('agent'), 'task', 'list', '--as=human:pat');
  assert.equal(eq.status, 1, eq.stderr);
  assert.match(eq.stderr, REFUSED);
  const viaEnv = hb(env('agent', { HB_ACTOR: 'human:pat' }), 'task', 'list');
  assert.equal(viaEnv.status, 1, viaEnv.stderr);
  assert.match(viaEnv.stderr, /^hb: an agent session cannot act under a person's name; show the person this line to type: hb task list --project \S+ --as human:pat\n$/);
  assert.equal(tip(), before, 'the ledger is unchanged');
});

// The fixture project with a release record and a ledger of the task script, as hb apply leaves them, so the task script
// passes the drift check and a write reaches the ledger.
function releasedProject() {
  const { project, remote } = fixtures.ready();
  const me = thisHb();
  fs.mkdirSync(path.join(project, '.harness/releases/fx-1.0.0'), { recursive: true });
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'fx-1.0.0', builder: me, activatedBy: me }));
  const files = Object.fromEntries(walk(path.join(project, '.harness/bin')).map((f) => [`.harness/bin/${f}`, hashFile(path.join(project, '.harness/bin', f))]));
  fs.writeFileSync(path.join(project, '.harness/ledger.json'), JSON.stringify({ release: 'fx-1.0.0', files, preexisting: {}, reused: {} }));
  return { project, remote };
}

test('a write under an agent name goes through and changes the ledger, with or without a person in HB_ACTOR; --as wins over HB_ACTOR', () => {
  const { project, remote } = releasedProject();
  const run = (e, ...args) => spawnSync(process.execPath, [HB, ...args, '--project', project], { encoding: 'utf8', env: e, windowsHide: true, timeout: 60000 });
  const heads = () => spawnSync('git', ['rev-parse', 'refs/heads/hb/backlog'], { cwd: remote, encoding: 'utf8', windowsHide: true }).stdout.trim();
  const agent = env('agent'); // one hb home, so the mark hb start records is the one the writes read
  assert.equal(run(agent, 'start', '--as', 'claude:x').status, 0, 'the session reads how the harness works first');
  for (const [name, extra] of [['plain', {}], ['HB_ACTOR=human:pat', { HB_ACTOR: 'human:pat' }]]) {
    const before = heads();
    const res = run({ ...agent, ...extra }, 'task', 'new', `Written as an agent, ${name}`, '--as', 'claude:x');
    assert.equal(res.status, 0, res.stderr);
    assert.doesNotMatch(res.stderr, REFUSED);
    assert.notEqual(heads(), before, `${name}: the ledger changed`);
  }
  const repeated = run(agent, 'task', 'new', 'Last actor wins', '--as', 'human:pat', '--as', 'claude:x');
  assert.equal(repeated.status, 0, repeated.stderr);
  const beforeConsumed = heads();
  const consumed = run({ ...agent, HB_ACTOR: 'human:pat' }, 'task', 'new', 'Consumed option', '--channel', '--as', 'claude:x');
  assert.equal(consumed.status, 1, consumed.stderr);
  assert.match(consumed.stderr, REFUSED);
  assert.equal(heads(), beforeConsumed);
  // the same write under the person is refused and writes nothing
  const before = heads();
  const refused = run(agent, 'task', 'new', 'Written as a person', '--as', 'human:pat');
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, REFUSED);
  assert.equal(heads(), before);
  assert.doesNotMatch(run({ ...agent, HB_ACTOR: 'human:pat' }, 'start', '--as=claude:x').stderr, REFUSED);
});

test('a repeated, empty or = form actor option cannot hide a person from the check', () => {
  const agent = (e, ...a) => hb(env('agent', e), ...a).stderr;
  // either position of a repeated --as, whichever parser reads it
  assert.doesNotMatch(agent({}, 'task', 'list', '--as', 'human:pat', '--as', 'claude:x'), REFUSED);
  assert.match(agent({}, 'task', 'list', '--as', 'claude:x', '--as', 'human:pat'), REFUSED);
  // an empty --as falls back to HB_ACTOR in the task script
  assert.match(agent({ HB_ACTOR: 'human:pat' }, 'task', 'list', '--as', ''), /show the person this line to type: hb task list --as '' --project \S+ --as human:pat\n$/);
  // a task script from before DH-2700 does not read --as=<v>, so HB_ACTOR is the actor there
  assert.match(agent({ HB_ACTOR: 'human:pat' }, 'task', 'list', '--as=claude:x'), REFUSED);
});

test('the check reads the actor of a backlog command as the task script does', () => {
  const refusal = (actor, ...words) => personNameRefusal({ actor, command: ['task', ...words], name: 'task', session: { pid: 1 }, project, env: {} });
  assert.match(refusal(undefined, 'accept', 'DH-1', '--channel=ok', '--as', 'human:pat') ?? 'not refused', REFUSED);
  assert.match(refusal('claude:me', 'accept', 'DH-1', '--channel', 'ok', '--as=human:pat') ?? 'not refused', REFUSED);
  assert.match(refusal('claude:me', 'ready', 'DH-1', '--unless-held', '--as', 'human:pat') ?? 'not refused', REFUSED);
  assert.equal(refusal(undefined, 'accept', 'DH-1', '--channel=ok', '--as=claude:me'), null);
  assert.equal(refusal(undefined, 'lesson', '--as', 'claude:me', '--', '--as human:pat is a text here'), null);
  // the actor from HB_ACTOR goes before a separate --, after which it would be text
  assert.match(refusal('human:pat', 'lesson', '--task=DH-1', '--', 'text'), /: hb task lesson --task=DH-1 --as human:pat -- text$/);
});

test('a relay-only session is refused; no session, an unreadable tree and a workflow step are not', () => {
  assert.match(hb(env('relay'), 'task', 'list', '--as', 'human:pat').stderr, REFUSED);
  assert.doesNotMatch(hb(env('script'), 'task', 'list', '--as', 'human:pat').stderr, REFUSED);
  assert.doesNotMatch(hb(env('agent', { HB_PROC_START: '404' }), 'task', 'list', '--as', 'human:pat').stderr, REFUSED);
  assert.doesNotMatch(hb(env('agent', { HB_READONLY: remote }), 'task', 'list', '--as', 'human:pat').stderr, REFUSED);
});

 test('fresh projects and version or help refuse a person before any writes', () => {
  const fresh = tmp('fresh');
  const run = (e, ...args) => spawnSync(process.execPath, [HB, ...args, '--project', fresh], { encoding: 'utf8', env: e, windowsHide: true, timeout: 60000 });
  for (const args of [['start'], ['init'], ['task', 'list'], ['--version'], ['--help'], ['help']]) {
    const result = run(env('agent'), ...args, '--as', 'human:pat');
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, REFUSED);
    assert.deepEqual(fs.readdirSync(fresh), []);
  }
  assert.doesNotMatch(run(env('agent'), '--version', '--as', 'claude:x').stderr, REFUSED);
  assert.doesNotMatch(run(env('script'), 'start', '--as', 'human:pat').stderr, REFUSED);
  assert.doesNotMatch(run(env('agent', { HB_PROC_START: '404' }), 'start', '--as', 'human:pat').stderr, REFUSED);
 });
