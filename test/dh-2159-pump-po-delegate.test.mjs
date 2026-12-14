// DH-2159: the pump counts a recorded coordinator or PO delegate as the task's coordinator or PO, as hb deliver does,
// so an agent that holds PO by delegation builds its READY task.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixtures, refine, task, run } from './backlog-helpers.mjs';
import { projectIo, pumpCycle } from '../src/pump.mjs';
// Cases read the ledger right after a write made by the task script, so no read may reuse a fetch.
process.env.HB_FETCH_WINDOW = '0';

const PERSON = 'human:robert', DELEGATE = 'codex:builder', OTHER = 'claude:stranger';
const WARNING = 'warning: no actor is both coordinator or PO and implementer of';

// DH-1 with PO and coordinator PERSON and implementer DELEGATE, whose PO role PERSON delegated to DELEGATE.
function delegated() {
  const { project } = fixtures.tasks(1);
  refine(project, 'DH-1', 'claude:coord', { po: PERSON, owner: PERSON, coordinator: PERSON, implementer: DELEGATE });
  task(project, ['delegate', 'DH-1', '--role', 'po', '--delegate', DELEGATE, '--channel', 'chat: build it'], { as: PERSON });
  return project;
}

// One pump cycle as `actor` that may build DH-1 as READY, with the task's roles as the pump's own reader gives them.
async function buildCycle(actor, roles) {
  const starts = [], lines = [];
  const io = {
    runs: () => [], recorded: () => new Map(), running: () => [], launches: () => ({}),
    brief: () => ({ claims: [], decisions: [], next: [] }),
    refining: () => [],
    propose: () => ({ ids: ['DH-1'], free: 1 }),
    claim: (id) => `receipt-${id}`,
    roles: () => roles,
    rolesBatch: (ids) => ids.map(() => roles),
    status: () => ({ stage: 'READY' }),
    start(workflow, id) { starts.push([workflow, id]); return { run: `run-${id}` }; },
  };
  await pumpCycle({ actor, builds: 1, grooms: 0, io, now: 1, memo: { said: new Set(), tried: new Set() }, say: (line) => lines.push(line) });
  return { starts, lines };
}

test('a pump running as the PO delegate starts the READY task build', async () => {
  const project = delegated();
  const { starts, lines } = await buildCycle(DELEGATE, projectIo(project, DELEGATE).roles('DH-1'));
  assert.deepEqual(starts, [['hornbook-task', 'DH-1']], lines.join('\n'));
  assert.ok(!lines.some((line) => line.includes('is neither')), lines.join('\n'));
});

test('a pump running as an agent with no role or delegation leaves the task alone', async () => {
  const project = delegated();
  const { starts, lines } = await buildCycle(OTHER, projectIo(project, OTHER).roles('DH-1'));
  assert.deepEqual(starts, []);
  assert.ok(lines.some((line) => line.includes(`DH-1 has coordinator ${PERSON} and PO ${PERSON}; ${OTHER} is neither`)), lines.join('\n'));
});

test('a role default whose coordinator person delegated ledger-wide to the implementer agent prints no build-split warning', () => {
  const { project } = fixtures.tasks(1);
  refine(project, 'DH-1', 'claude:coord', { po: PERSON, owner: PERSON, coordinator: PERSON, implementer: DELEGATE });
  task(project, ['delegate', '*', '--role', 'coordinator', '--delegate', DELEGATE, '--channel', 'chat: coordinate all'], { as: PERSON });
  const r = run(project, ['role-default', `coordinator=${PERSON}`, `po=${PERSON}`, `implementer=${DELEGATE}`], { as: PERSON });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stderr.split('\n').filter((l) => l.startsWith(WARNING)), [], r.stderr);
});
