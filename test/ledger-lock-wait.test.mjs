// DH-2776: a ledger write that finds a ref it pushes locked in the remote waits and is prepared again. The lock is a real
// lock file in the fixture's bare remote and real git refuses the push; only the waits are replaced.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { setGitSpawn } from '../components/backlog/lib/ledger.mjs';
import { clone, fixtures, git, ledgerTip, run } from './backlog-helpers.mjs';
import { ledgerPush, rivalWrite } from './lock-race.mjs';
import { privateRoute } from './private-route-fixture.mjs';

const LEDGER = 'refs/heads/hb/backlog';
const CLAIM = [['claim', 'DH-1'], { as: 'codex:w1' }];
const NEW = [['new', 'Another task'], { as: 'claude:coord' }];

function hold(remote, ref = LEDGER) {
  const file = path.join(remote, `${ref}.lock`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '', { flag: 'wx' });
  return file;
}

// Runs one hb task command, counts its ledger pushes and records its waits of a second or more, which onWait(n) stands
// in for; the shorter pauses of other retries are skipped.
function watched(project, [args, options], onWait = () => {}) {
  const waits = [];
  let pushes = 0;
  setGitSpawn({
    spawn: (command, argv, opts) => {
      if (ledgerPush(command, argv)) pushes++;
      return cp.spawnSync(command, argv, { ...opts, windowsHide: true });
    },
    sleep: (ms) => { if (ms >= 1000) onWait(waits.push(ms)); },
  });
  try { return { ...run(project, args, options), waits, pushes }; } finally { setGitSpawn(); }
}
const added = (remote, before) => git(remote, 'rev-list', `${before}..${LEDGER}`).split('\n').filter(Boolean);

for (const [name, fixture, command, ref] of [
  ['a claim', fixtures.ready, CLAIM, LEDGER],
  ['a new task', () => fixtures.tasks(1), NEW, LEDGER],
  ['a claim whose task branch is locked', fixtures.ready, CLAIM, 'refs/heads/hb/task/DH-1'],
]) {
  test(`${name} waits one second for a lock that goes, and is written once`, () => {
    const { remote, project } = fixture();
    const before = ledgerTip(remote);
    const lock = hold(remote, ref);
    const r = watched(project, command, () => fs.unlinkSync(lock));
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual([r.pushes, r.waits], [2, [1000]]);
    assert.equal(added(remote, before).length, 1);
  });
}

test('a write that lands during the wait stays, with the waiting write on top', () => {
  const { root, remote, project } = fixtures.ready();
  const other = clone(root, remote, 'other');
  const before = ledgerTip(remote);
  const lock = hold(remote);
  let rival;
  const r = watched(project, CLAIM, () => { fs.unlinkSync(lock); rival = rivalWrite(other).moved; });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual([r.pushes, r.waits], [2, [1000]]);
  assert.deepEqual(added(remote, before), [ledgerTip(remote), rival]);
});

test('a lock that stays ends after three waits with what happened and what to do', () => {
  const { remote, project } = fixtures.tasks(1);
  const before = ledgerTip(remote);
  const lock = hold(remote);
  const r = watched(project, NEW);
  assert.equal(r.status, 1);
  assert.deepEqual([r.pushes, r.waits], [4, [1000, 2000, 4000]]);
  assert.equal(ledgerTip(remote), before);
  assert.match(r.stderr, /push failed after 4 attempts: another hb or git process holds the lock on refs\/heads\/hb\/backlog/);
  assert.match(r.stderr, /nothing was written/);
  assert.match(r.stderr, /[Rr]un the command again in a minute/);
  assert.match(r.stderr, /no hb clean, hb run --check or other ledger write is running/);
  const named = r.stderr.match(/delete (.+\.lock)$/m)?.[1];
  assert.ok(named, r.stderr);
  assert.equal(fs.realpathSync(named), fs.realpathSync(lock));
});

test('on a private remote the refusal names the alias and the ref, never a path', () => {
  const p = fixtures.tasks(1);
  fs.writeFileSync(path.join(p.project, 'harness.json'), '{}\n');
  git(p.project, 'add', 'harness.json');
  git(p.project, 'commit', '-qm', 'manifest');
  const { root, project, privateRepo, route } = privateRoute(p);
  const before = ledgerTip(privateRepo);
  hold(privateRepo);
  const r = watched(project, NEW);
  assert.equal(r.status, 1);
  assert.deepEqual([r.pushes, r.waits], [4, [1000, 2000, 4000]]);
  assert.equal(ledgerTip(privateRepo), before);
  assert.match(r.stderr, /push failed after 4 attempts: another hb or git process holds the lock on refs\/heads\/hb\/backlog/);
  assert.ok(r.stderr.includes(route.alias), r.stderr);
  for (const secret of [path.basename(root), 'private.git']) assert.ok(!r.stderr.includes(secret), r.stderr);
});

test('a push a hook declines is refused at once, also when the hook met a lock of its own', { skip: process.platform === 'win32' }, () => {
  const { remote, project } = fixtures.tasks(1);
  const before = ledgerTip(remote);
  const text = `error: cannot lock ref '${LEDGER}': Unable to create '/mirror.git/${LEDGER}.lock': File exists.`;
  fs.writeFileSync(path.join(remote, 'hooks/pre-receive'), `#!/bin/sh\necho "${text}" >&2\nexit 1\n`, { mode: 0o755 });
  const r = watched(project, NEW);
  assert.equal(r.status, 1);
  assert.deepEqual([r.pushes, r.waits], [1, []]);
  assert.match(r.stderr, /push failed: [\s\S]*pre-receive hook declined/);
  assert.equal(ledgerTip(remote), before);
});
