import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { TEST_TMP as project } from './temp-root.mjs';
import { statePath } from '../src/names.mjs';
import { appendEvent } from '../src/project-events.mjs';

execFileSync('git', ['init', '-q'], { cwd: project, windowsHide: true });
const thread = 'selected';
const needs = { kind: 'needs', detail: 'private' };
const cli = (verb, name = 'chat:desk') => {
  const r = spawnSync(process.execPath, [path.resolve(import.meta.dirname, '../bin/hb.mjs'),
    'events', 'listen', verb, '--as', name], { cwd: project, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  return JSON.parse(r.stdout);
};

test('lifecycle isolates one registration', () => {
  const pump = statePath(project, 'monitor', 'pump-status.json');
  fs.mkdirSync(path.dirname(pump), { recursive: true });
  fs.writeFileSync(pump, '{"cycle":7}');
  const peer = cli('start', 'chat:peer');
  const trace = ['start', 'start', 'status', 'stop', 'status'].map(v => cli(v));
  assert.deepEqual(trace.map(r => r.changed), [true, false, false, true, false]);
  assert.deepEqual(trace.map(r => r.state), ['disconnected', 'disconnected', 'disconnected', 'stopped', 'stopped']);
  assert.deepEqual(cli('status', 'chat:peer'), { ...peer, changed: false });
  assert.equal(fs.readFileSync(pump, 'utf8'), '{"cycle":7}');
  console.log('start/start/status/stop/status', trace.map(r => [r.state, r.changed]), 'peer and pump unchanged');
});

async function fixture(consumer) {
  const { listenerControl, attachListener } = await import('../src/event-listener.mjs');
  const request = { project, thread, consumer, optIn: true };
  const trace = [], seen = [];
  let time = 0;
  const host = {
    current: () => ({ project, thread, consumer, write: true, state: 'connected' }),
    queue(message) { trace.push(message); return { receipt: String(trace.length) }; },
    receive(events) { seen.push(...events.map(e => e.seq)); },
    now: () => time,
  };
  const control = verb => listenerControl(project, consumer, verb, host.now);
  await control('start');
  return { host, trace, seen, control, attach: () => attachListener(request, host),
    ack: () => ({ project, thread, receipt: String(trace.length) }), advance: ms => { time += ms; } };
}

test('cycles rearm after acknowledgment and stay silent while idle', async () => {
  const { attach, host, trace, ack, advance, control } = await fixture('chat:cycles');
  const listener = await attach();
  let tick = 0;
  host.sleep = async ms => {
    advance(ms);
    tick++;
    if (tick === 1) appendEvent(project, { kind: 'listener', state: 'started' });
    if (tick === 2 || tick === 4) appendEvent(project, needs);
    if (tick === 3 || tick === 5) assert.equal(await listener.acknowledge(ack()), true);
    if (tick === 6) await control('stop');
    assert.ok(tick <= 6);
  };
  await listener.run();
  assert.deepEqual(trace, Array(2).fill({ project, thread, text: 'Local work needs attention. Read project events.' }));
});

test('health reflects attachment, stale hosts and recovery', async () => {
  const { attach, control, advance, host } = await fixture('chat:health');
  const check = (state, action) => {
    const status = control('status');
    assert.equal(status.state, state);
    assert.match(status.action, action);
  };
  check('disconnected', /attach/);
  const current = host.current;
  for (const [state, action] of [['connected', /listen/], ['active-turn-only', /open/], ['unsupported', /read/]]) {
    host.current = () => ({ ...current(), state });
    await attach();
    check(state, action);
  }
  host.current = current;
  const listener = await attach();
  appendEvent(project, needs);
  host.current = () => ({ ...current(), thread: 'wrong' });
  assert.equal(await listener.poll(), 'disconnected');
  check('disconnected', /attach/);
  host.current = current;
  await attach();
  advance(60000);
  check('disconnected', /attach/);
  await control('stop');
  check('stopped', /start/);
});

test('recovery fences competing restarts before and after queue receipt', async () => {
  for (const queued of [true, false]) {
    const { attach, trace, seen, ack, host } = await fixture('chat:recover-' + queued);
    const first = await attach();
    const expected = Array.from({ length: 55 }, () => appendEvent(project, needs).seq);
    const queue = host.queue;
    if (!queued) host.queue = () => { throw Error('offline'); };
    assert.equal(await first.poll(), queued ? 'queued' : 'failed');
    const old = ack();
    host.queue = queue;
    const stale = await attach(), live = await attach();
    assert.equal(await first.acknowledge(old), false);
    await Promise.all([stale.poll(), live.poll()]);
    assert.equal(trace.length, queued ? 2 : 1);
    assert.equal(await live.acknowledge(old), false);
    assert.equal(await live.poll(), 'queued');
    assert.deepEqual(seen, []);
    assert.equal(await live.acknowledge(ack()), true);
    assert.equal(await live.acknowledge(ack()), false);
    assert.deepEqual(seen, expected);
    assert.equal(await (await attach()).poll(), 'idle');
  }
});

test('recovery rejects a late queue result and revoked permission between pages', async () => {
  const { host, attach, seen, ack, trace, control } = await fixture('chat:late');
  const first = await attach();
  const expected = Array.from({ length: 51 }, () => appendEvent(project, needs).seq);
  const queue = host.queue;
  const late = Promise.withResolvers();
  host.queue = message => {
    queue(message);
    return late.promise;
  };
  const inflight = first.poll();
  const old = ack();
  host.queue = queue;
  const [stale, live] = await Promise.all([attach(), attach()]);
  late.resolve({ receipt: old.receipt, ack: old });
  assert.equal(await inflight, 'stopped');
  assert.equal(await stale.poll(), 'stopped');
  assert.deepEqual(seen, []);
  const current = host.current;
  let write = true;
  host.current = () => ({ ...current(), write });
  const receive = host.receive;
  host.receive = events => { receive(events); write = false; };
  assert.equal(await live.poll(), 'queued');
  assert.equal(trace.length, 2);
  assert.equal(await live.acknowledge(ack()), false);
  assert.deepEqual(seen, expected.slice(0, 50));
  write = true;
  host.receive = receive;
  const replacement = await attach();
  assert.equal(await replacement.poll(), 'queued');
  assert.equal(await replacement.acknowledge(ack()), true);
  assert.deepEqual(seen, expected);
  appendEvent(project, needs);
  await control('stop');
  await control('start');
  assert.equal(await replacement.poll(), 'stopped');
  assert.equal(trace.length, 3);
});

test('cycles retry a refused acknowledged page before signaling later work', async () => {
  const { attach, host, ack, trace, seen } = await fixture('chat:retry');
  const { queue, receive } = host;
  host.queue = message => ({ ...queue(message), ack: ack() });
  host.receive = () => { host.receive = receive; return false; };
  const listener = await attach();
  const first = appendEvent(project, needs).seq;
  await listener.poll();
  assert.deepEqual(seen, []);
  const second = appendEvent(project, needs).seq;
  await listener.poll();
  assert.deepEqual(seen, [first]);
  assert.equal(trace.length, 1);
  assert.equal(await listener.poll(), 'confirmed');
  assert.deepEqual(seen, [first, second]);
  assert.equal(trace.length, 2);
});
