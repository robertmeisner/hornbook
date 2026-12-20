// DH-2246: the pump starts a run with hb run <workflow> --json and reads its exit-0 reply as a started run, a proven
// no-start (`noWork` with `status: 'no-work'`) or an unreadable reply (`error` with `unreadable: true`), which it never
// starts again in the same cycle (docs/guide/pump-start-result.md). The real launch runs bin/hb.mjs on a fixture ledger
// with a stand-in Archon; the rest is fake io. No provider or network.
import assert from 'node:assert/strict';
import test from 'node:test';
import { lateClose } from './late-close.mjs';
import * as pump from '../src/pump.mjs';
import { fixtures } from './backlog-helpers.mjs';
import { COORD, launcher } from './run-launcher.mjs';

const { pumpCycle, pumpStartEnv, pumpStartResult } = pump;
const NOW = Date.parse('2026-12-16T12:00:00Z');
const NEEDS = 'NEEDS COORDINATOR: ';
const exit0 = (stdout) => pumpStartResult({ ok: true, status: 0, stderr: '', stdout });

test("a real groom launch that starts nothing reads as a proven no-start with hb's sentence", () => {
  const l = launcher(fixtures.ready());
  // The pump's own launch arguments and environment; the launcher adds `run` and its own --as and --project.
  const [, ...args] = pump.pumpLaunchArgs('hornbook-groom', 'DH-1', COORD);
  const r = l.run(pumpStartEnv('hornbook-groom', undefined, {}), ...args);
  assert.equal(r.status, 0, r.stderr);
  const read = pumpStartResult({ ok: true, status: r.status, stdout: r.stdout, stderr: r.stderr });
  assert.equal(read.status, 'no-work', r.stdout);
  assert.equal(read.noWork, 'DH-1 no longer waits for a groom: it is READY; nothing launched');
  assert.equal(read.run, undefined);
  assert.deepEqual(l.started(), [], 'Archon is never started');
});

test('an exit-0 reply the pump cannot read is an error, never no work, and a started run still reads as a run', () => {
  const run = JSON.stringify({ run: 'run-1', workflow: 'hornbook-task' }, null, 2);
  for (const stdout of ['DH-1 no longer waits for a groom: it is READY; nothing launched\n', `a stray line\n${run}\n`]) {
    const read = exit0(stdout);
    assert.equal(read.unreadable, true, stdout);
    assert.equal(read.noWork, undefined, stdout);
    assert.equal(read.error, `hb run printed output the pump cannot read: ${stdout.split('\n')[0]}`);
  }
  assert.equal(exit0(`${'x'.repeat(300)}\nmore`).error, `hb run printed output the pump cannot read: ${'x'.repeat(200)}`);
  assert.deepEqual(exit0('{"run":"run-1"}'), { run: 'run-1' });
});

async function buildCycle(reply, deferred = false) {
  const calls = [], lines = [], claimed = new Set();
  const outcomes = new Map();
  if (deferred) {
    claimed.add('DH-1');
    outcomes.set('DH-1', { task: 'DH-1', actor: COORD, receipt: 'receipt-DH-1', deferred: 'delivery lock held', at: new Date(NOW).toISOString() });
  }
  const io = {
    journal: () => {},
    runs: () => [],
    recorded: () => new Map(),
    start(workflow, task) {
      calls.push(`start ${workflow} ${task}`);
      return reply;
    },
    propose: (n) => ({ ids: ['DH-1'].filter((id) => !claimed.has(id)).slice(0, n), free: n }),
    claim(id) { calls.push(`claim ${id}`); claimed.add(id); return `receipt-${id}`; },
    release(id) { calls.push(`release ${id}`); },
    // A refresh that would push: before DH-2246 the unreadable start was refreshed and started a second time.
    refresh(id) { calls.push(`refresh ${id}`); return { outcome: 'pushed', release: { from: 'a', to: 'b' } }; },
    roles: () => ({ coordinator: COORD, po: 'human:po' }),
    refining: () => [],
    status: (id) => claimed.has(id)
      ? { stage: 'IMPLEMENTING', condition: null, claim: { receipt: `receipt-${id}`, actor: { id: COORD }, at: new Date(NOW).toISOString() } }
      : { stage: 'READY', condition: null, fastLane: null },
    brief: () => ({ claims: [...claimed].map((task) => ({ task, actor: { id: COORD }, since: new Date(NOW).toISOString() })), decisions: [], next: deferred ? [{ id: 'DH-1', stage: 'IMPLEMENTING', action: 'run: build' }] : [] }),
    running: () => [],
    launches: () => ({ tasks: [], unnamed: [] }),
    outcomes: () => outcomes,
    recordOutcome: row => outcomes.set(row.task, row),
  };
  const memo = { said: new Set(), tried: new Set(), refused: new Map() };
  const cycle = () => pumpCycle({ actor: COORD, builds: 1, grooms: 0, io, memo, now: NOW, say: (line) => lines.push(line) });
  await cycle();
  if (deferred) {
    assert.match(lines.join('\n'), /NEEDS COORDINATOR: .*inspect run run-1/);
    await cycle();
    assert.equal(outcomes.get('DH-1').possibleRun, 'run-1');
    assert.equal(outcomes.get('DH-1').launchRefused, undefined);
    assert.deepEqual(calls, ['start hornbook-task DH-1'], lines.join('\n'));
  } else assert.deepEqual(calls, ['claim DH-1', 'start hornbook-task DH-1'], lines.join('\n'));
  return lines;
}

test('a late run ID prompts inspection without refresh or a second start', async (t) => {
  const reply = pumpStartResult(await lateClose(t));
  const lines = await buildCycle(reply);
  assert.equal(reply.run, undefined);
  assert.equal(reply.possibleRun, 'run-1');
  assert.match(reply.error, /timed out.*run-1/);
  assert.ok(lines.some(line => line.startsWith(NEEDS) && /inspect.*run-1/i.test(line)), lines.join('\n'));
  assert.doesNotMatch(lines.join('\n'), /start the build with|started: run/);
});

test('after an unreadable reply the pump asks the coordinator and does not refresh or start that build again', async () => {
  const lines = await buildCycle({ error: 'hb run printed output the pump cannot read: Started something, perhaps', unreadable: true });
  const asked = lines.filter((l) => l.startsWith(`${NEEDS}the build of DH-1 did not start: hb run printed output the pump cannot read`));
  assert.equal(asked.length, 1, lines.join('\n'));
});

test('a deferred retry reports a late ID immediately and never advises a restart next cycle', async (t) => {
  const lines = await buildCycle(pumpStartResult(await lateClose(t)), true);
  assert.doesNotMatch(lines.join('\n'), /was refused|start it with|start the build with/);
});
