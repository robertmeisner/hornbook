import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { takeActivationLock, takeTaskLaunchLock } from '../src/task-launch.mjs';
import { TEST_TMP } from './temp-root.mjs';

// The launch is held by this test process itself, so acquireDeliveryLock sees a live launch of another task (busy: 'launch').
function project(t) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'activation-wait-'));
  spawnSync('git', ['init', '-q', '-b', 'main', root], { windowsHide: true });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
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
