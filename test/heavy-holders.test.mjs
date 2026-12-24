// DH-2304: a slot marker names the kind of work that holds it and the main checkout it works in; a waiter keeps who held
// the slots when it first found none free; and a machine snapshot counts the other test runs once per process tree. All
// projects and processes here are made up: project folders under the test folder and a made-up process folder.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { acquireHeavyCheck, checkoutOf, lockDirectory, machineSnapshot, processStart, slotName } from '../components/workflows/.shared/heavy-checks.mjs';

const folder = (name) => fs.mkdtempSync(path.join(TEST_TMP, `${name}-`));
// A made-up project: a main checkout with a `.git` folder.
const project = (name) => { const dir = folder(name); fs.mkdirSync(path.join(dir, '.git')); return fs.realpathSync(dir); };

function setup(name) {
  const home = folder(`hb-holders-${name}`);
  const procs = path.join(home, 'proc');
  fs.mkdirSync(procs);
  const dir = lockDirectory({ HB_HOME: home });
  fs.mkdirSync(dir, { recursive: true });
  const env = { HB_HOME: home, HB_HEAVY_CHECKS: '1', HB_TEST_PROC_ROOT: procs, HB_TEST_HEAVY_CHECK_STOP_WAIT_MS: '10000' };
  return { home, dir, env };
}

// Waits on the acquire with a timer that frees the slot right after the waiter's first blocked pass reports it waits.
function waitThenFree(env, options, free) {
  const log = [];
  return acquireHeavyCheck({ env, pollMs: 20, ...options, log: (text) => {
    log.push(text);
    if (log.length === 1) { assert.match(text, /^waiting for a slot; held by /); setTimeout(free, 0); }
  } }).then((holder) => ({ holder, log }));
}

test('a lane holder of another project is remembered as { lane, other } by the build that waited for it, and its marker names kind and checkout', async () => {
  const s = setup('lane');
  const lane = project('lane-project'), build = project('build-project');
  const held = await acquireHeavyCheck({ project: lane, run: 'lane-1', env: s.env, kind: 'lane', log: () => {} });
  assert.equal(held.slot, 1);
  const marker = JSON.parse(fs.readFileSync(path.join(s.dir, slotName(1)), 'utf8'));
  assert.deepEqual([marker.kind, marker.checkout, marker.project, marker.run], ['lane', lane, lane, 'lane-1']);
  const { holder, log } = await waitThenFree(s.env, { project: build, run: 'build-1', kind: 'build' }, () => assert.equal(held.releaseSync(), true));
  assert.equal(holder.slot, 1);
  assert.deepEqual(holder.heldBy, [{ kind: 'lane', project: 'other' }]);
  assert.match(log.at(-1), /^slot 1 admitted after /);
  assert.equal(holder.releaseSync(), true);
});

test('a marker written without kind or checkout, as older releases write it, reads as an unknown holder', async () => {
  const s = setup('old');
  const file = path.join(s.dir, slotName(1));
  fs.writeFileSync(file, JSON.stringify({ version: 1, slot: 1, pid: process.pid, start: processStart(process.pid), project: '/work/old', run: 'old-1', at: new Date().toISOString() }));
  const { holder } = await waitThenFree(s.env, { project: project('waiter'), run: 'w-1', kind: 'build' }, () => fs.rmSync(file));
  assert.deepEqual(holder.heldBy, [{ kind: 'unknown', project: 'unknown' }]);
  assert.equal(holder.releaseSync(), true);
});

test('a holder admitted without waiting carries no heldBy', async () => {
  const s = setup('free');
  const holder = await acquireHeavyCheck({ project: project('alone'), run: 'a-1', env: s.env, kind: 'build', log: () => {} });
  assert.equal(holder.slot, 1);
  assert.equal('heldBy' in holder, false);
  assert.equal(holder.releaseSync(), true);
});

test('the main checkout comes from .git alone: a folder is the project, a worktree file leads through commondir, anything else is null', () => {
  const main = project('main');
  const own = path.join(main, '.git', 'worktrees', 'wt');
  fs.mkdirSync(own, { recursive: true });
  fs.writeFileSync(path.join(own, 'commondir'), '../..\n');
  const worktree = folder('wt');
  fs.writeFileSync(path.join(worktree, '.git'), `gitdir: ${own}\n`);
  const submodule = folder('sub');
  fs.mkdirSync(path.join(main, '.git', 'modules', 'sub'), { recursive: true });
  fs.writeFileSync(path.join(submodule, '.git'), `gitdir: ${path.join(main, '.git', 'modules', 'sub')}\n`);
  const garbage = folder('garbage');
  fs.writeFileSync(path.join(garbage, '.git'), 'not a pointer\n');
  assert.deepEqual([main, worktree, submodule, garbage, folder('none')].map(checkoutOf), [main, main, null, null, null]);
});

// A made-up process: its command line, parent and environment; `environ: false` makes the environment unreadable.
function proc(root, pid, { args, parent = 1, environ = '' }) {
  const dir = path.join(root, String(pid));
  fs.mkdirSync(dir, { recursive: true });
  if (args) fs.writeFileSync(path.join(dir, 'cmdline'), `${args.join('\0')}\0`);
  fs.writeFileSync(path.join(dir, 'stat'), `${pid} (x) S ${parent} ${pid} ${pid} 0 -1 4194560 0 0 0 0 0 0 0 0 20 0 1 0 100 0 0`);
  if (environ === false) fs.mkdirSync(path.join(dir, 'environ'));
  else fs.writeFileSync(path.join(dir, 'environ'), environ);
}

test('a busy process list counts each test run once per tree, by whether it runs under a slot; an unlistable list gives null', () => {
  const s = setup('procs');
  const root = s.env.HB_TEST_PROC_ROOT;
  proc(root, 100, { args: ['/usr/bin/node', '--test', 'test/a.test.mjs'], environ: 'PATH=/bin\0HB_HEAVY_ADMITTED=1\0' });
  proc(root, 101, { args: ['/usr/bin/node', '--test', 'test/a.test.mjs'], parent: 100, environ: 'HB_HEAVY_ADMITTED=1\0' });
  proc(root, 200, { args: ['python3', '-m', 'pytest', 'tests'], environ: 'PATH=/bin\0' });
  proc(root, 300, { args: ['node', '/w/node_modules/.bin/vitest', 'run'], environ: false });
  proc(root, 400, {});
  proc(root, 500, { args: ['bash', '-l'], environ: 'HB_HEAVY_ADMITTED=1\0' });
  // Another project's lane holds a slot; the snapshot names it only as a kind and `other`.
  fs.writeFileSync(path.join(s.dir, slotName(1)), JSON.stringify({ version: 1, slot: 1, pid: process.pid, start: processStart(process.pid), project: '/work/x', run: 'x', kind: 'lane', checkout: '/work/x' }));
  const snapshot = machineSnapshot({ env: s.env, project: project('me'), pid: 999 });
  assert.deepEqual(snapshot, { holders: [{ kind: 'lane', project: 'other' }], suites: { inSlots: 1, outside: 2 } });
  assert.equal(JSON.stringify(snapshot).includes('/work/x'), false);
  // The snapshot's own process is never one of the others; its slot is its own.
  assert.deepEqual(machineSnapshot({ env: s.env, project: project('me'), pid: process.pid }).holders, []);
  const file = path.join(s.home, 'not-a-folder');
  fs.writeFileSync(file, '');
  assert.equal(machineSnapshot({ env: { ...s.env, HB_TEST_PROC_ROOT: file } }), null);
});

// DH-2867: `hb slot` in front of a test run is not one itself.
test('hb slot counts as no test run while it waits, and its command once, as holding a place, while it runs', () => {
  const s = setup('slot-command');
  const root = s.env.HB_TEST_PROC_ROOT;
  const wait = ['/usr/bin/node', '/w/bin/hb.mjs', 'slot', '--', 'npx', 'vitest'];
  proc(root, 100, { args: ['/usr/bin/node', '/usr/bin/hb', 'slot', '--short', 'npx', 'vitest'], environ: 'PATH=/bin\0' });
  proc(root, 200, { args: ['/bin/bash', '-c', 'hb slot -- node_modules/.bin/vitest'], environ: 'PATH=/bin\0' });
  proc(root, 201, { args: wait, parent: 200, environ: 'PATH=/bin\0' });
  const suites = () => machineSnapshot({ env: s.env, project: project('me'), pid: 999 }).suites;
  assert.deepEqual(suites(), { inSlots: 0, outside: 0 });
  proc(root, 202, { args: ['npm', 'exec', 'vitest'], parent: 201, environ: 'HB_HEAVY_ADMITTED=1\0' });
  proc(root, 203, { args: ['node', '/w/node_modules/.bin/vitest'], parent: 202, environ: 'HB_HEAVY_ADMITTED=1\0' });
  assert.deepEqual(suites(), { inSlots: 1, outside: 0 });
});

test('macOS ps counts runner trees and reports only admission counts', () => {
  const { home } = setup('ps');
  const ps = (args) => {
    assert.deepEqual(args, ['-A', '-ww', '-o', 'pid=', '-o', 'ppid=', '-o', 'command=']);
    return ' 100 1 node --test\n 101 100 pytest\n 200 1 go test\n 300 1 node --test\n';
  };
  const environment = (pid) => pid === 100 ? 'node --test HB_HEAVY_ADMITTED=1 OTHER=2' : null;
  const options = { env: { HB_HOME: home }, pid: 300, ps, environment };
  assert.deepEqual(machineSnapshot(options), { holders: [], suites: { inSlots: 1, outside: 1 } });
  assert.equal(machineSnapshot({ ...options, ps: () => null }), null);
});
