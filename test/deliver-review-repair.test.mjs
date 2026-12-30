// A fast-lane task sent back to the full route with build commits is re-claimed at REVIEW with no batch review; hb deliver
// then starts the repair build itself, once, after admission (DH-1547, issue #148 part 2).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { commitOnTaskBranch, fixtures, refine, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { deliver } from '../src/deliver.mjs';

const AT = 'claude:coord';
const BASELINE = 'b'.repeat(40);
const GATES = [{ into: 'VERIFY', ok: false, reasons: [`no review covering the batch from ${BASELINE}`] }];

test('fast-lane-to-full leaves the re-claimed task at REVIEW', () => {
  const { project } = fixtures.tasks(1);
  task(project, ['set', 'fastLane', '{"enabled":true}'], { as: 'human:robert' });
  task(project, ['fast-lane', 'DH-1', '--attest', 'observable'], { as: AT });
  task(project, ['ready', 'DH-1', '--channel', 'approved'], { as: 'human:robert' });
  task(project, ['claim', 'DH-1'], { as: AT });
  commitOnTaskBranch(project, 'DH-1', 'docs/change.md');
  task(project, ['fast-lane', 'DH-1', '--full'], { as: AT });
  refine(project, 'DH-1', AT, { description: 'Do DH-1, on the full route.' });
  task(project, ['record', 'DH-1', 'grill', '--file', writeJsonFile(tmp(), 'g.json', { findings: [] })], { as: 'claude:reviewer', env: { HB_SESSION: 's-rev' } });
  task(project, ['ready', 'DH-1', '--channel', 'approved'], { as: 'human:robert' });
  task(project, ['claim', 'DH-1'], { as: AT });
  const status = task(project, ['status', 'DH-1', '--json']);
  assert.equal(status.stage, 'REVIEW');
  assert.ok(status.gates.find((g) => g.into === 'VERIFY').reasons.some((r) => r.startsWith('no review covering the batch')), JSON.stringify(status.gates));
});

// Injected delivery parts over a task at `stage`; a claim moves an unclaimed READY task to the re-claimed REVIEW state.
function deps({ stage = 'REVIEW', admission = 'the coordinator confirmed the instruction and the capacity', listing = [], gates = GATES, facts = {} } = {}) {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'deliver-repair-'));
  fs.mkdirSync(path.join(project, '.git'));
  const at = { stage, claim: stage === 'READY' ? null : { actor: { id: AT }, baseline: BASELINE }, gates: stage === 'READY' ? [] : gates };
  const calls = [];
  return {
    project, calls, listing,
    deps: {
      admission, recordAdmission: () => {}, sayAdmission: () => {}, now: () => '2026-01-01T00:00:00.000Z',
      task: (_project, args) => {
        if (args[0] === 'claim') return Object.assign(at, { stage: 'REVIEW', claim: { actor: { id: AT } }, gates: GATES });
        if (args[0] === 'show') return { ledger: 'l', version: 'v', meta: { coordinator: AT, po: 'human:po', owner: 'human:owner' }, sections: { acceptance: '- [ ] #1 criteria' } };
        if (args[0] === 'history') return { ledger: 'l', history: [] };
        return { ledger: 'l', version: 'v', stage: at.stage, fastLane: null, claim: at.claim, open: { task: [], code: [] }, children: [], gates: at.gates, batchBaseline: BASELINE, ...facts };
      },
      runs: () => ({ runs: listing, total: listing.length }),
      readJournals: () => [], readReceipt: () => { throw new Error('no receipt'); },
      continuation: () => null,
      launch: async (_project, workflow) => { calls.push(workflow); return { run: 'build-1', status: 'completed', verdict: 'blocked', recorded: null }; },
      resume: async () => { throw new Error('nothing to resume'); },
    },
  };
}

test('deliver claims and starts one repair build', async () => {
  const f = deps({ stage: 'READY' });
  const result = await deliver(f.project, 'DH-1', AT, f.deps);
  assert.deepEqual(f.calls, ['hornbook-task']);
  assert.equal(result.outcome, 'blocked');
  assert.match(result.reason, /source run did not produce a reviewed task ready for integration/);
});

test('a retry starts no second build', async () => {
  const f = deps();
  await deliver(f.project, 'DH-1', AT, f.deps);
  f.listing.push({ id: 'build-1', status: 'running', workflow_name: 'hornbook-task', user_message: 'Backlog task DH-1 (version v): task' });
  const retry = await deliver(f.project, 'DH-1', AT, f.deps);
  assert.deepEqual(f.calls, ['hornbook-task']);
  assert.equal(retry.outcome, 'blocked');
  assert.match(retry.reason, /build-1/);
});

test('no admission, no launch', async () => {
  const f = deps({ admission: null });
  const result = await deliver(f.project, 'DH-1', AT, f.deps);
  assert.deepEqual(f.calls, []);
  assert.equal(result.outcome, 'blocked');
  assert.match(result.reason, /needs --admission/);
});

// An accepted finding owed repair evidence: the VERIFY gate's one reason, as lib/state.mjs derives it (DH-1705).
const OWED = [{ into: 'VERIFY', ok: false, reasons: ['accepted findings need independent repair evidence: receipts/DH-1/review/01.json#F1; repair them with hb run hornbook-task --task DH-1 --as <claimant>, whose independent review gives the evidence; if the repair is not code, run hb run hornbook-adjudicate --task DH-1 --subject code --as <coordinator>'] }];

test('an accepted finding owed repair evidence gets its repair build', async () => {
  const f = deps({ gates: OWED });
  const result = await deliver(f.project, 'DH-1', AT, f.deps);
  assert.deepEqual(f.calls, ['hornbook-task']);
  assert.doesNotMatch(result.reason, /task needs a different action before delivery/);
});

// A claim of a landed task moves its branch to the head of main, which no review covers and no repair has touched yet.
test('an owed repair is built when the only other gap is the head at which the claim began', async () => {
  const gates = [{ ...OWED[0], reasons: [...OWED[0].reasons, `task branch head ${BASELINE.slice(0, 12)} is not covered by a review or recheck`] }];
  const facts = (head) => ({ inputs: { taskBranch: head }, open: { task: [], code: [], owed: [{ receipt: 'receipts/DH-1/review/01.json', finding: 'F1', kept: false }] } });
  const f = deps({ gates, facts: facts(BASELINE) });
  await deliver(f.project, 'DH-1', AT, f.deps);
  assert.deepEqual(f.calls, ['hornbook-task']);
  // Work after the claim is judged first, as before.
  const later = deps({ gates, facts: facts('c'.repeat(40)) });
  assert.match((await deliver(later.project, 'DH-1', AT, later.deps)).reason, /task needs a different action before delivery/);
  assert.deepEqual(later.calls, []);
});

test('owed repair evidence beside another VERIFY gap starts nothing', async () => {
  const f = deps({ gates: [{ ...OWED[0], reasons: [...OWED[0].reasons, 'task branch head abcdef012345 is not covered by a review or recheck'] }] });
  const result = await deliver(f.project, 'DH-1', AT, f.deps);
  assert.deepEqual(f.calls, []);
  assert.match(result.reason, /task needs a different action before delivery/);
});
