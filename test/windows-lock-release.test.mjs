import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { acquireDeliveryLock, lockRecord } from '../src/task-launch.mjs';
import { TEST_TMP } from './temp-root.mjs';

const windows = () => ({ platform: 'win32', state: 'live', identity: '2026-12-07T12:34:56.1234567Z' });
const unknown = { platform: 'win32', state: 'unknown' };

function fixture(t, name) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-win-release-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, name);
  const held = lockRecord(file, 'DH-1', 'codex:w1', windows, name === 'admission.lock' ? 'admission' : 'launch');
  const next = lockRecord(file, 'DH-2', 'codex:w2', windows);
  fs.writeFileSync(file, held.body);
  const take = probe => {
    const calls = [];
    let takeover = false;
    const result = acquireDeliveryLock(file, 'DH-2', 'codex:w2', next.body, {
      current: next.current,
      readProcess(pid) { calls.push(pid); return probe(); },
      beforeTakeover() { takeover = true; },
    });
    assert.deepEqual(calls, [process.pid]);
    assert.equal(takeover, false);
    return result;
  };
  return { dir, file, held, next, take };
}

for (const name of ['start-DH-1.lock', 'admission.lock']) {
  for (const proof of [unknown, { platform: 'win32', state: 'live' }]) {
    test(`released owner during ${proof.state} Windows lookup of ${name}`, t => {
      const { dir, file, held, next, take } = fixture(t, name);
      const result = take(() => { held.release(file); return proof; });
      assert.deepEqual(result, { tookOver: null });
      assert.equal(fs.readFileSync(file, 'utf8'), next.body);
      next.release(file);
      assert.deepEqual(fs.readdirSync(dir), []);
    });
  }
}

for (const scenario of ['unchanged', 'unreadable', 'replacement', 'winner', 'recovery']) {
  test(`publication guard protects ${scenario}`, t => {
    const { dir, file, held, take } = fixture(t, 'admission.lock');
    const marker = path.join(dir, 'delivery.lock.recovery');
    const other = lockRecord(file, 'DH-3', 'codex:w3', windows, 'admission').body;
    const race = scenario === 'winner' || scenario === 'recovery';
    const target = scenario === 'recovery' ? marker : file;
    const lstat = fs.lstatSync;
    let inspected = false;
    t.mock.method(fs, 'lstatSync', (entry, options) => {
      if (entry !== file) return lstat(entry, options);
      inspected = true;
      if (scenario === 'unreadable') throw Object.assign(new Error('denied'), { code: 'EACCES' });
      const stat = lstat(entry, options);
      if (race && !stat) fs.writeFileSync(target, other, { flag: 'wx' });
      return stat;
    });
    const result = take(() => {
      if (race) held.release(file);
      if (scenario === 'replacement') fs.writeFileSync(file, other);
      return unknown;
    });
    assert.equal(result.blocked?.outcome, 'blocked');
    // Before the fix the original refusal precedes the publication race.
    if (race && !inspected) return assert.deepEqual(fs.readdirSync(dir), []);
    assert.deepEqual(fs.readdirSync(dir), [path.basename(target)]);
    assert.equal(fs.readFileSync(target, 'utf8'), race || scenario === 'replacement' ? other : held.body);
  });
}
