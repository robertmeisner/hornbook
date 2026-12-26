// DH-2157: while the run journal is refused, as every build launch is, the pump claims no READY task, says once that
// builds wait for its recovery, and grooms go on; once it reads again the next cycle claims. Fake reads for the cycles,
// and a scratch project for the real read; no ledger, provider or Archon.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { readRunJournal } from '../components/backlog/lib/run-journal.mjs';
import { projectIo, pumpCycle } from '../src/pump.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';

const NOW = Date.parse('2026-12-14T12:00:00Z');
const ACTOR = 'claude:coordinator';
const REFUSAL = 'Damaged .hornbook/runs.jsonl line 2 (12 bytes). Ask the coordinator to inspect';
const WAIT = 'NEEDS COORDINATOR: builds wait for the run journal recovery:';

function fake({ ready = ['DH-1'], refining = [] } = {}) {
  const calls = [], lines = [], runs = [];
  let refusal = REFUSAL;
  const io = {
    journal: () => { if (refusal) throw new Error(refusal); },
    runs: () => runs.map((r) => ({ ...r })),
    recorded: () => new Map(),
    start(workflow, task) {
      calls.push(`start ${workflow} ${task}`);
      const id = `run-${runs.length + 1}`;
      runs.push({ id, workflow, task, status: 'running', stale: false, live: true, started: NOW, ended: NOW });
      return { run: id };
    },
    propose: (count) => { calls.push('propose'); return { ids: ready.slice(0, count), free: count }; },
    claim(id) { calls.push(`claim ${id}`); ready.splice(ready.indexOf(id), 1); },
    refresh: () => ({ outcome: 'no-op' }),
    roles: () => ({ coordinator: ACTOR, po: 'human:po' }),
    refining: () => refining.map((id) => ({ id, condition: null })),
    status: () => ({ stage: 'REFINING', condition: null }),
    brief: () => ({ claims: [], decisions: [], next: [] }),
    running: () => [],
    launches: () => ({ tasks: [], unnamed: [] }),
  };
  const memo = { said: new Set(), tried: new Set(), refused: new Map() };
  const cycle = (builds, grooms) => pumpCycle({ actor: ACTOR, builds, grooms, io, memo, now: NOW, say: (line) => lines.push(line) });
  return { calls, lines, cycle, readable: () => { refusal = null; } };
}

test('claims nothing while the journal is refused', async () => {
  const p = fake();
  await p.cycle(1, 0);
  await p.cycle(1, 0);
  assert.deepEqual(p.calls, []);
  const waits = p.lines.filter((l) => l.startsWith(WAIT));
  assert.equal(waits.length, 1, p.lines.join('\n'));
  assert.ok(waits[0].includes(REFUSAL), waits[0]);
});

test('grooms go on', async () => {
  const p = fake({ refining: ['DH-5'] });
  await p.cycle(1, 1);
  assert.deepEqual(p.calls, ['start hornbook-groom DH-5']);
});

test('claims again once readable', async () => {
  const p = fake();
  await p.cycle(1, 0);
  assert.deepEqual(p.calls, []);
  p.readable();
  await p.cycle(1, 0);
  assert.ok(p.calls.includes('claim DH-1'), p.calls.join('\n'));
});

test('real journal read', (t) => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-journal-'));
  t.after(() => removeFolder(dir));
  const file = path.join(dir, '.hornbook', 'runs.jsonl');
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, '{"run":"a"}\n{damaged\n');
  const io = projectIo(dir, ACTOR);
  const expected = (() => { try { readRunJournal(dir); } catch (e) { return e.message; } })();
  assert.match(expected, /^Damaged \.hornbook\/runs\.jsonl line 2 /);
  assert.throws(() => io.journal(), { message: expected });
  fs.writeFileSync(file, '{"run":"a"}\n');
  io.journal();
});
