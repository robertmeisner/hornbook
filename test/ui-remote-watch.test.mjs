import assert from 'node:assert/strict';
import cp from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { watchRemoteBacklog } from '../src/ui-remote-watch.mjs';
import { sha256 } from '../src/util.mjs';
import { gitRun, makeLedgerFixture } from './ledger-history-fixture.mjs';
import { syncBuiltins } from './runtime-fakes.cjs';

const minute = 60000;
const stores = () => fs.readdirSync(os.tmpdir()).filter(name => name.startsWith('hb-ui-backlog-'));

test('only a complete pushed revision replaces the last readable list and details', { timeout: 120000 }, async t => {
  const { root, project, ledger, ledgerRef } = makeLedgerFixture('watch');
  const remote = path.join(root, 'origin.git');
  const address = pathToFileURL(remote).href;
  const push = () => {
    gitRun(project, ['push', '-q', address, ledgerRef + ':refs/heads/hb/backlog']);
    return ledger.tip();
  };
  const events = new EventEmitter();
  let time = 0;
  let watch;
  t.after(() => watch?.stop());
  async function update(status, revision) {
    const change = once(events, 'update', { signal: AbortSignal.timeout(60000) });
    // Both the transport (including its config probe) and the bundled interpreter start Git.
    // Deny those starts on this thread while the worker runs.
    const spawn = cp.spawn;
    const spawnSync = cp.spawnSync;
    let starts = 0;
    cp.spawn = cp.spawnSync = () => { starts++; throw new Error('Git on the server thread'); };
    syncBuiltins();
    try {
      if (!watch) {
        watch = watchRemoteBacklog(address, { now: () => time, onUpdate: state => events.emit('update', state) });
        assert.equal(watch.state.status, 'loading');
      } else {
        watch.look();
        time += minute;
        watch.tick();
      }
      const [state] = await change.catch(() => assert.fail(`missing ${status} update at minute ${time / minute}`));
      assert.equal(starts, 0);
      assert.equal(state, watch.state);
      assert.equal(state.status, status);
      assert.equal(state.snapshot?.ledger, revision);
      assert.ok(!JSON.stringify(state).includes(address));
      t.diagnostic(`minute ${time / minute} ${state.status} ${state.snapshot?.ledger.slice(0, 12) ?? 'no revision'}`);
      return state.snapshot;
    } finally {
      cp.spawn = spawn;
      cp.spawnSync = spawnSync;
      syncBuiltins();
    }
  }

  assert.equal(await update('unavailable'), null, 'missing branch');
  ledger.init('2026-11-01T00:00:00Z');
  assert.deepEqual((await update('current', push())).tasks, []);
  const store = stores();
  assert.equal(store.length, 1);
  const card = ledger.taskSpec('APP-1', { title: 'Initial' });
  const later = ledger.taskSpec(card.id, { title: 'Revised' });
  ledger.commit('2026-11-02T00:00:00Z', [[card.file, card.raw]]);
  const good = await update('current', push());
  assert.equal(good.tasks[0].title, 'Initial');
  assert.equal(good.show(card.id).meta.title, 'Initial');
  const broken = 'tasks/APP-2 - private-marker.md';
  ledger.commit('2026-11-03T00:00:00Z', [[card.file, null], [later.file, later.raw], [broken, 'no front matter']]);
  push();
  assert.equal(await update('stale', good.ledger), good);
  assert.ok(!JSON.stringify(watch.state).includes('private-marker'));
  assert.equal(watch.state.snapshot.tasks[0].title, 'Initial');
  assert.equal(watch.state.snapshot.show(card.id).meta.title, 'Initial');
  ledger.commit('2026-11-04T00:00:00Z', [[broken, null]]);
  const fixed = push();
  assert.equal(watch.state.snapshot, good);
  const current = await update('current', fixed);
  assert.equal(current.tasks[0].title, 'Revised');
  assert.equal(current.show(card.id).meta.title, 'Revised');
  assert.equal(current.show(card.id).ledger, fixed);
  fs.renameSync(remote, remote + '.offline');
  assert.equal(await update('stale', fixed), current);
  fs.renameSync(remote + '.offline', remote);
  assert.equal(await update('current', fixed), current, 'recovery at the same pin reuses the snapshot');
  assert.deepEqual(stores(), store);
  const last = watch.state;
  time += minute;
  watch.tick();
  await watch.stop();
  assert.equal(watch.state, last);
  assert.deepEqual(stores(), []);
});

// Hold requests until the test sends the corresponding reply or acknowledges shutdown.
function controlled(name, now) {
  const address = `https://example.invalid/${name}`;
  const id = sha256(address);
  const source = { id, label: `HTTPS backlog ${id.slice(0, 10)}` };
  const worker = new EventEmitter();
  const requests = [];
  const updates = [];
  worker.postMessage = request => requests.push(request);
  const watch = watchRemoteBacklog(address, {
    now, onUpdate: state => updates.push(state),
    startWorker(url) { assert.equal(url, address); return worker; },
  });
  function answer(ledger) {
    const data = { ledger, tasks: [], details: new Map(), newer: [], incompleteHistory: false };
    worker.emit('message', { source, data });
  }
  return { watch, worker, requests, updates, answer };
}

test('active minute ticks include minute five, then only a returning look restarts reads', async () => {
  let time = 0;
  const { watch, worker, requests, answer } = controlled('clock', () => time);
  assert.deepEqual(requests, [{ ledger: null }]);
  const pin = 'a'.repeat(40);
  answer(pin);
  for (let i = 1; i <= 7; i++) {
    time += minute;
    watch.tick();
    assert.equal(requests.length, 1 + Math.min(i, 5));
    if (i <= 5) {
      assert.deepEqual(requests.at(-1), { ledger: pin });
      worker.emit('message', { source: watch.state.source, data: null });
    }
  }
  watch.look();
  watch.look();
  assert.equal(requests.length, 7);
  answer('b'.repeat(40));
  time += minute;
  watch.tick();
  assert.equal(requests.length, 8);
  const stopped = watch.stop();
  worker.emit('exit', 0);
  await stopped;
});

test('a held read neither piles up nor delays a peer, and stop drains it without publication', { timeout: 60000 }, async () => {
  let time = 0;
  const slow = controlled('slow', () => time);
  const fast = controlled('fast', () => time);
  const first = 'a'.repeat(40);
  const next = 'b'.repeat(40);
  slow.answer(first);
  fast.answer(first);
  for (let i = 0; i < 2; i++) {
    time += minute;
    slow.watch.tick();
    fast.watch.tick();
    assert.equal(fast.requests.length, i + 2);
    fast.answer(i ? 'c'.repeat(40) : next);
  }
  assert.deepEqual(slow.requests, [{ ledger: null }, { ledger: first }]);
  assert.equal(slow.watch.state.snapshot.ledger, first);
  assert.equal(fast.watch.state.snapshot.ledger, 'c'.repeat(40));
  let drained = false;
  const stopped = slow.watch.stop().then(() => { drained = true; });
  assert.deepEqual(slow.requests.at(-1), { stop: true });
  slow.answer(next);
  await Promise.resolve();
  assert.equal(drained, false);
  slow.worker.emit('exit', 0);
  await stopped;
  time += 6 * minute;
  slow.watch.look();
  slow.watch.tick();
  assert.equal(slow.requests.length, 3);
  assert.equal(slow.updates.length, 1);
  assert.equal(slow.watch.state.snapshot.ledger, first);
  const done = fast.watch.stop();
  fast.worker.emit('exit', 0);
  await done;
});
