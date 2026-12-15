// DH-2205: a READY build start refused once because the Archon run list could not be read keeps its claim and is started
// again in the pump's next cycle; only a second such refusal of the same start stops claiming. taskLaunchInventory reads
// the run list once more before it refuses. Fake reads only; the refusal is read back through pumpStartResult as the
// pump reads hb run.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pumpCycle, pumpStartResult } from '../src/pump.mjs';
import { taskLaunchInventory } from '../src/task-launch.mjs';
import { TEST_TMP } from './temp-root.mjs';

const NOW = Date.parse('2026-12-15T12:00:00Z');
const ACTOR = 'claude:coordinator';
const NEEDS = 'NEEDS COORDINATOR: ';
const REFUSAL = 'cannot establish complete Archon run inventory; nothing launched';
const HINT = `${REFUSAL}; Archon does not list this project yet; any first run registers it, for a task still being refined: hb run hornbook-groom --task DH-1`;
const refused = (text = REFUSAL) => pumpStartResult({ ok: false, status: 1, stdout: '', stderr: `hb: ${text}\nRun hb brief to see the current claims, runs and next steps.\n` });
const startedRun = (task) => pumpStartResult({ ok: true, status: 0, stderr: '', stdout: JSON.stringify({ run: `run-${task}` }) });

function fake({ ready = [], answer = () => refused() } = {}) {
  const calls = [], lines = [], rows = [], claimed = new Set();
  const state = { answer };
  const io = {
    journal: () => {},
    runs: () => [],
    recorded: () => new Map(),
    start(workflow, task, receipt) {
      calls.push(`start ${workflow} ${task}${receipt ? ` ${receipt}` : ''}`);
      return state.answer(task);
    },
    propose: (n) => ({ ids: ready.filter((id) => !claimed.has(id)).slice(0, n), free: n }),
    claim(id) { calls.push(`claim ${id}`); claimed.add(id); return `receipt-${id}`; },
    release(id) { calls.push(`release ${id}`); },
    refresh(id) { calls.push(`refresh ${id}`); return { outcome: 'no-op' }; },
    roles: () => ({ coordinator: ACTOR, po: 'human:po' }),
    refining: () => [],
    status: (id) => claimed.has(id)
      ? { stage: 'IMPLEMENTING', condition: null, claim: { receipt: `receipt-${id}`, actor: { id: ACTOR }, at: new Date(NOW).toISOString() } }
      : { stage: 'READY', condition: null, fastLane: null },
    brief: () => ({
      claims: [...claimed].map((task) => ({ task, actor: { id: ACTOR }, since: new Date(NOW).toISOString() })),
      decisions: [],
      next: [...claimed].map((id) => ({ id, stage: 'IMPLEMENTING', action: `run: hb run hornbook-task --task ${id}` })),
    }),
    running: () => [],
    launches: () => ({ tasks: [], unnamed: [] }),
    recordOutcome: (row) => rows.push(row),
  };
  const memo = { said: new Set(), tried: new Set(), refused: new Map() };
  const cycle = async ({ builds = 1 } = {}) => {
    const from = lines.length, at = calls.length;
    await pumpCycle({ actor: ACTOR, builds, grooms: 0, io, memo, now: NOW, say: (line) => lines.push(line) });
    return { lines: lines.slice(from), calls: calls.slice(at) };
  };
  return { calls, lines, rows, cycle, state };
}

const needs = (lines) => lines.filter((l) => l.startsWith(NEEDS));
const stopLine = (id) => `${NEEDS}${id} stays claimed by ${ACTOR} without a build, and this pump claims no further task; start the build with hb run hornbook-task --task ${id} --as ${ACTOR}, then start the pump again`;

test('the first run-list refusal keeps the claim and says once that the build is tried again', async () => {
  const p = fake({ ready: ['DH-1', 'DH-2'] });
  const first = await p.cycle();
  assert.deepEqual(first.calls, ['claim DH-1', 'start hornbook-task DH-1'], first.lines.join('\n'));
  assert.deepEqual(needs(first.lines), [], first.lines.join('\n'));
  const told = first.lines.filter((l) => l.includes('DH-1'));
  assert.equal(told.length, 1, first.lines.join('\n'));
  assert.match(told[0], /next cycle/);
  // No deferred row: a restarted pump finds the claim through its idle-claim path, as before.
  assert.deepEqual(p.rows, []);
});

test('a group of starts refused on the run list is deferred and no later task is claimed', async () => {
  const p = fake({ ready: ['DH-1', 'DH-2', 'DH-3', 'DH-4', 'DH-5'] });
  const first = await p.cycle({ builds: 5 });
  // Four starts fill the group; the refusals read when it drains stop the fifth claim.
  assert.ok(!first.calls.includes('claim DH-5'), first.calls.join('\n'));
  assert.ok(!first.calls.some((c) => c.startsWith('refresh ')), first.calls.join('\n'));
  assert.deepEqual(needs(first.lines), [], first.lines.join('\n'));
  assert.equal(first.lines.filter((l) => /next cycle/.test(l)).length, 4, first.lines.join('\n'));
});

test('the next cycle starts that build under the same claim receipt and claims the next READY task', async () => {
  const p = fake({ ready: ['DH-1', 'DH-2'] });
  await p.cycle();
  p.state.answer = (task) => startedRun(task);
  const second = await p.cycle({ builds: 2 });
  assert.deepEqual(second.calls, ['start hornbook-task DH-1 receipt-DH-1', 'claim DH-2', 'start hornbook-task DH-2'], second.lines.join('\n'));
  assert.deepEqual(needs(second.lines), [], second.lines.join('\n'));
});

test('a second run-list refusal of the same start stops claiming with the usual line', async () => {
  const p = fake({ ready: ['DH-1', 'DH-2'] });
  const first = await p.cycle();
  assert.deepEqual(needs(first.lines), [], first.lines.join('\n'));
  const second = await p.cycle({ builds: 2 });
  assert.equal(second.calls[0], 'start hornbook-task DH-1 receipt-DH-1', second.calls.join('\n'));
  assert.ok(second.lines.includes(stopLine('DH-1')), second.lines.join('\n'));
  assert.ok(!second.calls.includes('claim DH-2'), second.calls.join('\n'));
  const third = await p.cycle({ builds: 2 });
  assert.ok(!third.calls.some((c) => c.startsWith('claim ') || c.startsWith('start ')), third.calls.join('\n'));
});

test('the refusal with the register hint stops claiming at once', async () => {
  const p = fake({ ready: ['DH-1', 'DH-2'], answer: () => refused(HINT) });
  const first = await p.cycle();
  assert.ok(first.lines.includes(stopLine('DH-1')), first.lines.join('\n'));
  const second = await p.cycle({ builds: 2 });
  assert.ok(!second.calls.some((c) => c.startsWith('claim ')), second.calls.join('\n'));
});

// taskLaunchInventory on a temporary Git project, as test/dh-1326-unregistered-inventory.test.mjs does.
const project = fs.mkdtempSync(path.join(TEST_TMP, 'inventory-retry-'));
test.after(() => fs.rmSync(project, { recursive: true, force: true }));
assert.equal(spawnSync('git', ['init', '-q', project], { windowsHide: true }).status, 0);
const row = { id: 'run-1', workflow_name: 'hornbook-task', status: 'completed', working_path: project };

test('a run-list read that fails once and then succeeds is not refused', () => {
  let reads = 0;
  const read = () => { if (reads++ === 0) throw new Error('timed out'); return { runs: [row], total: 1 }; };
  assert.deepEqual(taskLaunchInventory(project, 'DH-1', read).map((r) => r.id), ['run-1']);
});

test('run-list reads that keep failing are refused with the same text', () => {
  const read = () => { throw new Error('timed out'); };
  assert.throws(() => taskLaunchInventory(project, 'DH-1', read), { message: REFUSAL });
});
