import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { beginTaskAttempt, handoffTaskAttempt, takeActivationLock, takeTaskLaunchLock } from '../src/task-launch.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';

// The launch is held by this test process itself, so acquireDeliveryLock sees a live launch of another task (busy: 'launch').
function project(t) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'activation-wait-'));
  spawnSync('git', ['init', '-q', '-b', 'main', root], { windowsHide: true });
  t.after(() => removeFolder(root));
  return root;
}
const holdLaunch = (root) => takeTaskLaunchLock(root, 'DH-1', 'claude:launch', 'launch');

test('activation waits for a launch to be named and then takes the reservation', (t) => {
  const root = project(t);
  const launch = holdLaunch(root);
  let pauses = 0;
  const release = takeActivationLock(root, 'host:activate', { pause: () => { if (++pauses === 1) launch(); }, say: () => {} });
  assert.equal(typeof release, 'function');
  assert.equal(pauses, 1);
  release();
});

test('the wait is announced once, naming the launch', (t) => {
  const root = project(t);
  const launch = holdLaunch(root);
  const lines = [];
  let pauses = 0;
  takeActivationLock(root, 'host:activate', { pause: () => { if (++pauses === 3) launch(); }, say: (line) => lines.push(line) })();
  assert.equal(pauses, 3);
  assert.equal(lines.length, 1, lines.join('\n'));
  for (const part of ['DH-1', String(process.pid), '300']) assert.ok(lines[0].includes(part), `${part} in ${lines[0]}`);
});

test('a launch held past the bound is refused with the reservation phrase', (t) => {
  const root = project(t);
  const launch = holdLaunch(root);
  let pauses = 0;
  try {
    assert.throws(() => takeActivationLock(root, 'host:activate', { waitMs: 3000, pollMs: 1000, pause: () => { pauses++; }, say: () => {} }),
      (e) => /activation refused, nothing written/.test(e.message) && /holds the project launch reservation/.test(e.message) && /waited/.test(e.message));
    assert.equal(pauses, 3);
  } finally { launch(); }
});

test('another activation or a quota successor is refused at once', (t) => {
  const root = project(t);
  let pauses = 0;
  const opts = { pause: () => { pauses++; }, say: () => {} };
  for (const hold of [() => takeActivationLock(root, 'host:first'), () => takeTaskLaunchLock(root, 'DH-1', 'claude:successor')]) {
    const held = hold();
    try { assert.throws(() => takeActivationLock(root, 'host:activate', opts), /activation refused, nothing written/); } finally { held(); }
  }
  assert.equal(pauses, 0);
});

test('activation waits for a verified handoff without a launcher and bounds each inventory read', t => {
  const root = project(t);
  const release = holdLaunch(root);
  const attempt = beginTaskAttempt(root, 'DH-1', 'hornbook-task', 'DH-1', [], path.join(root, 'log'));
  handoffTaskAttempt(attempt, process.pid);
  release();
  let pauses = 0;
  const timeouts = [];
  const options = {
    waitMs: 3000, say() {},
    read(dir, args, timeout) {
      assert.equal(dir, root);
      assert.deepEqual(args, ['workflow', 'runs', ...(args.includes('--all') ? ['--all'] : []), '--limit', '1000']);
      timeouts.push(timeout);
      const runs = pauses < 2 ? [] : [{ id: 'listed', workflow_name: attempt.workflow, status: 'running',
        user_message: attempt.task, metadata: { execution_owner: { pid: process.pid, host: attempt.owner.host } } }];
      return { runs, total: runs.length };
    },
    pause() {
      assert.ok(fs.existsSync(path.join(root, '.git/hb/delivery.lock')));
      if (++pauses === 1) handoffTaskAttempt(attempt, process.pid, true);
    },
  };
  takeActivationLock(root, 'host:activate', options)();
  assert.equal(pauses, 2);
  assert.ok(timeouts.length && timeouts.every(ms => ms > 0 && ms <= 3000));
  assert.ok(timeouts.at(-1) <= 1000);
  assert.ok(!fs.existsSync(attempt.file));

  fs.writeFileSync(attempt.file, JSON.stringify({ ...attempt, owner: { ...attempt.owner, host: 'unknown-host' } }));
  assert.throws(() => takeActivationLock(root, 'host:activate', options), /may still register/);
  assert.equal(pauses, 2);
});

test('activation stops reading an unlisted live attempt at the shared deadline', t => {
  const root = project(t);
  const release = holdLaunch(root);
  const attempt = beginTaskAttempt(root, 'DH-1', 'hornbook-task', 'DH-1', [], path.join(root, 'log'));
  handoffTaskAttempt(attempt, process.pid, true);
  release();
  let waited = 0;
  let lateRead = false;
  assert.throws(() => takeActivationLock(root, 'host:activate', {
    waitMs: 2500, say() {}, pause(ms) { waited += ms; },
    read(dir, args, timeout) {
      assert.equal(dir, root);
      assert.deepEqual(args, ['workflow', 'runs', ...(args.includes('--all') ? ['--all'] : []), '--limit', '1000']);
      if (waited >= 2500 || timeout > 2500 - waited) lateRead = true;
      return { runs: [], total: 0 };
    },
  }), /activation refused.*waited/);
  assert.equal(waited, 2500);
  assert.equal(lateRead, false);
  assert.ok(fs.existsSync(attempt.file));
  holdLaunch(root)();
});
