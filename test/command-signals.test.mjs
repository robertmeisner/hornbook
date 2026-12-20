import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { TEST_TMP as project } from './temp-root.mjs';
import { attachListener, listenerControl } from '../src/event-listener.mjs';
import { appendEvent } from '../src/project-events.mjs';

execFileSync('git', ['init', '-q'], { cwd: project, windowsHide: true });
const thread = 'selected';
const notice = { project, thread, text: 'Supervised command activity. Check pending commands.' };

async function fixture(consumer) {
  const request = { project, thread, consumer, optIn: true };
  const current = { project, thread, consumer, write: true, state: 'connected', commands: new Set(['a', 'b']) };
  const trace = [], seen = [];
  let time = 0;
  const host = {
    now: () => time,
    current: () => current,
    queue(message) { trace.push(message); return { receipt: String(trace.length) }; },
    receive(events) { seen.push(...events.map(e => e.seq)); },
    receiveCommand(signal) { seen.push(signal); },
  };
  const control = verb => listenerControl(project, consumer, verb, host.now);
  await control('start');
  return { trace, seen, control, current, host, advance: ms => { time += ms; },
    attach: () => attachListener(request, host),
    ack: () => ({ project, thread, receipt: String(trace.length) }) };
}

test('cycles coalesce output and preserve both exit statuses on an idle feed', async () => {
  const { attach, trace, seen, advance, current, ack, host } = await fixture('chat:cycles');
  const listener = await attach();
  assert.equal(await listener.poll(), 'idle');
  assert.equal(await listener.output?.('a', 'private'), true, 'supervised output accepted');
  const queue = host.queue;
  host.queue = message => ({ ...queue(message), ack: ack() });
  assert.equal(await listener.poll(), 'confirmed');
  advance(500);
  await listener.output('a');
  assert.equal(await listener.output('listener'), false);
  current.write = false;
  assert.equal(await listener.exit('b', 1), false);
  current.write = true;
  assert.equal(await listener.poll(), 'idle');
  advance(1000);
  await listener.output('a');
  await listener.output('b');
  await listener.exit('a', 0);
  await listener.exit('b', 7);
  for (let i = 0; i < 4; i++) assert.equal(await listener.poll(), 'confirmed');
  assert.equal(await listener.poll(), 'idle');
  assert.deepEqual(trace, Array(5).fill(notice));
  assert.deepEqual(seen.map(s => [s.command, s.kind, s.status]), [
    ['a', 'output', undefined], ['a', 'output', undefined], ['b', 'output', undefined],
    ['a', 'exit', 0], ['b', 'exit', 7],
  ]);
  assert.doesNotMatch(JSON.stringify(seen), /private/);
});

test('recovery fences competing reconnects with empty and mixed feeds', async () => {
  for (const mixed of [false, true]) {
    const { attach, trace, seen, control, ack } = await fixture('chat:recover-' + mixed);
    const first = await attach();
    const accepted = mixed ? await first.output?.('a') : await first.exit?.('a', 3);
    assert.equal(accepted, true, 'command saved before dispatch');
    assert.equal(await first.poll(), 'queued');
    const old = ack();
    const [signal] = control('status').commands;
    assert.equal(signal.kind, mixed ? 'output' : 'exit');
    const seq = mixed && appendEvent(project, { kind: 'needs' }).seq;
    const [stale, live] = await Promise.all([attach(), attach()]);
    assert.equal(await first.acknowledge(old), false);
    assert.equal(await stale.output('b'), false);
    assert.equal(await stale.poll(), 'stopped');
    assert.equal(await live.poll(), 'queued');
    assert.equal(await live.acknowledge(old), false);
    assert.deepEqual(seen, []);
    assert.equal(await live.acknowledge(ack()), true);
    assert.deepEqual(seen, [signal]);
    assert.deepEqual(trace, [notice, notice]);
    if (mixed) {
      assert.equal(await live.poll(), 'queued');
      assert.equal(await live.acknowledge(ack()), true);
      assert.deepEqual(seen, [signal, seq]);
      assert.equal(trace[2].text, 'Local work needs attention. Read project events.');
    }
    assert.equal(await (await attach()).poll(), 'idle');
  }
});

test('recovery keeps revoked commands pending without blocking project events', async () => {
  const { attach, current, trace, seen, control, ack, host } = await fixture('chat:binding');
  const listener = await attach();
  assert.equal(await listener.exit('a', 'private'), false);
  assert.equal(await listener.exit('a', 1), true);
  assert.equal(await listener.output('a'), false);
  assert.equal(await listener.poll(), 'queued');
  current.commands.delete('a');
  assert.equal(await listener.acknowledge(ack()), false);
  const seq = appendEvent(project, { kind: 'needs' }).seq;
  assert.equal(await listener.poll(), 'queued');
  assert.equal(trace.length, 2);
  assert.equal(await listener.acknowledge(ack()), true);
  assert.deepEqual(seen, [seq]);
  const [signal] = control('status').commands;
  current.commands.add('a');
  assert.equal(await listener.poll(), 'queued');
  const receive = host.receiveCommand;
  host.receiveCommand = () => false;
  assert.equal(await listener.acknowledge(ack()), false);
  host.receiveCommand = receive;
  assert.equal(await listener.poll(), 'confirmed');
  assert.deepEqual(seen, [seq, signal]);
  assert.equal(trace.length, 3);
});
