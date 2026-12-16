import assert from 'node:assert/strict';
import { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import { PassThrough } from 'node:stream';
import { setImmediate as turn } from 'node:timers/promises';
import test from 'node:test';
import { projectIo, pumpCycle } from '../src/pump.mjs';
import { TEST_TMP } from './temp-root.mjs';

const actor = 'claude:po';
const ids = Array.from({ length: 10 }, (_, i) => 'DH-' + (i + 1));
function fixture(builds, grooms = 0, total) {
  const claims = [], starts = [], pending = new Map(), lines = [];
  const memo = { said: new Set(), tried: new Set() };
  const io = {
    runs: () => [], recorded: () => new Map(), brief: () => ({ claims: [], next: [] }),
    launches: () => ({ tasks: [...pending.keys()] }),
    roles: () => ({ coordinator: actor }), status: () => ({ stage: 'REFINING' }),
    refining: () => ids.slice(builds, builds + grooms).map(id => ({ id })),
    propose: n => ({ ids: ids.slice(0, Math.min(n, builds)), free: n }),
    claim(id) { claims.push(id); return 'receipt-' + id; },
    start(workflow, id) {
      starts.push([workflow, id]);
      return new Promise(resolve => pending.set(id, (answer = { run: 'run-' + id }) => {
        pending.delete(id);
        resolve(answer);
      }));
    },
  };
  const cycle = () => pumpCycle({ actor, builds, grooms, total, io, memo, now: 1, say: line => lines.push(line) });
  return { cycle, io, memo, claims, starts, pending, lines };
}

for (const [name, builds, grooms] of [['ten builds', 10, 0], ['groom starts', 0, 5], ['mixed starts', 2, 2]]) {
  test(name, async () => {
    const p = fixture(builds, grooms);
    const cycle = p.cycle();
    await turn();
    const first = p.pending.size;
    let seconds = 0, peak = 0;
    while (p.pending.size) {
      peak = Math.max(peak, p.pending.size);
      seconds += 2;
      for (const finish of [...p.pending.values()].reverse()) finish();
      await turn();
    }
    assert.deepEqual(await cycle, { builds, grooms });
    assert.deepEqual(p.claims, ids.slice(0, builds));
    assert.deepEqual(p.starts, ids.slice(0, builds + grooms).map((id, i) => [i < builds ? 'hornbook-task' : 'hornbook-groom', id]));
    assert.equal(first, 4, seconds + ' simulated seconds');
    assert.equal(peak, 4);
    assert.ok(seconds <= 10);
  });
}

test('two places hold two hb children and prevent a third claim', async t => {
  const p = fixture(5, 0, 2);
  p.io.start = projectIo(TEST_TMP, actor).start;
  const firstPid = 10000000; // Outside the Linux pid range, even if cleanup runs after a failed assertion.
  p.io.launches = () => ({
    tasks: [...p.pending.keys()],
    unnamed: [...p.pending.keys()].map((_, i) => ({ name: 'last-run-1797139329515-' + (firstPid + i) + '-abcdef12.log', pid: 200 + i })),
  });
  t.mock.method(ChildProcess.prototype, 'spawn', function ({ args }) {
    const id = args[5];
    assert.deepEqual(args.slice(2), ['run', 'hornbook-task', '--task', id, '--as', actor, '--json', '--project', TEST_TMP]);
    this.stdout = new PassThrough();
    this.stderr = new PassThrough();
    this.pid = firstPid + p.pending.size;
    p.pending.set(id, () => {
      p.pending.delete(id);
      this.stdout.end(JSON.stringify({ run: 'run-' + id }));
      this.stderr.end();
      this.exitCode = 0;
      this.emit('exit', 0, null);
      this.emit('close', 0, null);
    });
    return 0;
  });
  const cycle = p.cycle();
  await turn();
  const first = [...p.pending.keys()];
  while (p.pending.size) {
    for (const finish of p.pending.values()) finish();
    await turn();
  }
  assert.deepEqual(await cycle, { builds: 2, grooms: 0 });
  assert.deepEqual(p.claims, ids.slice(0, 2));
  assert.deepEqual(first, p.claims);
});

test('retained host groom launches share four places until an unknown launch appears', async t => {
  const p = fixture(0, 5);
  const logs = [];
  const read = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (file, ...args) => {
    const host = /^\/proc\/(1000000[0-3])\/status$/.exec(file);
    if (host) return 'PPid:\t' + (Number(host[1]) + 10) + '\n';
    return read(file, ...args);
  });
  const start = p.io.start;
  p.io.start = (workflow, id, receipt, profile, subject, spawned) => {
    const host = 10000000 + logs.length;
    spawned(host + 10);
    logs.push({ name: 'last-run-1797139329515-' + host + '-abcd1234.log', pid: host + 20 });
    return start(workflow, id);
  };
  p.io.launches = () => ({ unnamed: logs });
  const cycle = p.cycle();
  await turn();
  const first = [...p.pending.keys()];
  logs.splice(0, logs.length, { name: 'last-run-1797139329516-10000099-abcdef12.log', pid: 10000100 });
  for (const finish of p.pending.values()) finish();
  assert.deepEqual(await cycle, { builds: 0, grooms: 4 });
  assert.deepEqual(first, ids.slice(0, 4));
  assert.match(p.lines.join('\n'), /10000099-abcdef12.log.*no groom/);
});

test('contended refresh waits for siblings and stops claims through the next cycle', async () => {
  const p = fixture(5);
  const refresh = [];
  p.io.refresh = id => {
    refresh.push([id, p.pending.size]);
    if (p.pending.size) throw Object.assign(new Error('busy'), { launchDeferred: true });
    return { outcome: 'no-op' };
  };
  const cycle = p.cycle();
  await turn();
  p.pending.get(ids[0])({ error: 'failed first' });
  await turn();
  for (const finish of [...p.pending.values()].reverse()) finish();
  assert.deepEqual(await cycle, { builds: 3, grooms: 0 });
  await p.cycle();
  assert.deepEqual(refresh, [[ids[0], 0]]);
  assert.deepEqual(p.claims, ids.slice(0, 4));
  for (const id of ids.slice(1, 4)) assert.ok(p.lines.includes('build of ' + id + ' started: run run-' + id));
  assert.match(p.lines.join('\n'), /DH-1 did not start: failed first/);
  assert.match(p.lines.join('\n'), /DH-1 stays claimed.*claims no further task/);
});

for (const classified of [false, true]) {
  test((classified ? 'classified retry' : 'adjudication') + ' waits another cycle when a repair takes the last place', async () => {
    const p = fixture(1, 0, 1);
    const task = ids[0], since = new Date(0).toISOString();
    const workflow = classified ? 'hornbook-task' : 'hornbook-groom';
    p.io.runs = () => [{ task, workflow, id: 'old', started: 1, ended: 1, status: classified ? 'failed' : 'completed' }];
    p.io.recorded = () => new Map([['old', classified ? 'blocked' : 'passed']]);
    p.io.propose = () => ({ ids: [], free: 1 });
    if (classified) {
      p.memo.classified = new Map([['old', { evidence: [{ classification: 'known' }] }]]);
      p.io.brief = () => ({ claims: [{ task, actor: { id: actor }, since }], next: [{ id: task, stage: 'IMPLEMENTING', action: 'run: hb run hornbook-task --task DH-1 --as claude:po' }] });
      p.io.status = () => ({ stage: 'IMPLEMENTING', claim: { receipt: 'rc', actor: { id: actor }, at: since } });
    } else p.io.refining = () => [{ id: task }];
    const repair = Promise.withResolvers();
    p.memo.launch = repair.promise;
    const first = p.cycle();
    await turn();
    p.io.launches = () => ({ tasks: ['repair'] });
    repair.resolve();
    await first;
    assert.deepEqual(p.starts, []);
    assert.match(p.lines.join('\n'), /no place is free/);
    p.io.launches = () => ({ tasks: [] });
    const next = p.cycle();
    await turn();
    p.pending.get(task)?.();
    await next;
    assert.deepEqual(p.starts, [[classified ? workflow : 'hornbook-adjudicate', task]]);
  });
}
