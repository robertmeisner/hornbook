// DH-2160: hb task ready --unless-held refuses, writing nothing, an approval of a task under a start hold in the ledger
// the write is built on, so a hold placed from another checkout before the pump's READY write lands still stops it.
// The pump passes the flag last and reads such a refusal as a hold. Throwaway ledgers; fake pump reads, no provider.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { clone, fixtures, ledgerTip, sharedSnapshot, task, writeJsonFile } from './backlog-helpers.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import * as pump from '../src/pump.mjs';

const COORD = 'claude:coord';
const PO = 'human:robert';
// DH-1 REFINING with a grill and its adjudication recorded: its READY gate misses only the PO approval.
const groomed = () => sharedSnapshot('dh-2160 groomed', () => {
  const p = fixtures.tasks(1);
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-r-'));
  task(p.project, ['record', 'DH-1', 'grill', '--file', writeJsonFile(dir, 'g.json', { findings: [{ id: 'F1', severity: 'blocker', text: 'tighten' }] })], { as: 'claude:reviewer', env: { HB_SESSION: 's-rev' } });
  const g = task(p.project, ['history', '--task', 'DH-1', '--json']).history.find((r) => r.type === 'grill').receipt;
  task(p.project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(dir, 'a.json', { subject: 'task', dispositions: [{ receipt: g, finding: 'F1', disposition: 'accepted', note: 'no change needed' }] })], { as: COORD });
  removeFolder(dir);
  return p;
});
// The same task, held from a second clone the first checkout has not fetched.
const heldElsewhere = () => {
  const p = groomed();
  const gate = task(p.project, ['status', 'DH-1', '--json']).gates.find((g) => g.into === 'READY');
  assert.deepEqual(gate.reasons, ['no PO approval for the current version']);
  const other = clone(p.root, p.remote, 'second');
  task(other, ['start-hold', 'DH-1', '--reason', 'R'], { as: COORD });
  return p;
};

test('a hold placed from a second checkout stops a flagged approval, writing nothing', () => {
  const { project, remote } = heldElsewhere();
  const tip = ledgerTip(remote);
  assert.match(task(project, ['ready', 'DH-1', '--channel', 'c', '--unless-held'], { as: PO, fail: true }), /DH-1 is held: R; nothing recorded/);
  assert.equal(ledgerTip(remote), tip);
  assert.equal(task(project, ['status', 'DH-1', '--json']).stage, 'REFINING');
});

test('an approval without --unless-held records READY on a held task', () => {
  const { project } = heldElsewhere();
  task(project, ['ready', 'DH-1', '--channel', 'c'], { as: PO });
  assert.equal(task(project, ['status', 'DH-1', '--json']).stage, 'READY');
});

test('the pump asks its READY write to refuse a hold, with the flag last', () => {
  assert.equal(typeof pump.readyArgs, 'function', 'src/pump.mjs exports readyArgs');
  const args = pump.readyArgs('DH-1', 'v1', 'approved', 'claude:po');
  assert.equal(args[0], 'ready');
  assert.equal(args[args.indexOf('--expect-version') + 1], 'v1');
  assert.equal(args.at(-1), '--unless-held');
});

test('a READY write refused for a hold reads as a hold in the pump line', async () => {
  const lines = [];
  const io = {
    status: () => ({ stage: 'REFINING', condition: null, gates: [{ into: 'READY', reasons: ['no PO approval for the current version'] }], open: { task: [] }, advice: [] }),
    roles: () => ({ po: 'claude:po', coordinator: 'claude:po', version: 'v1' }),
    brief: () => ({ claims: [], decisions: [{ kind: 'po-approval', task: 'DH-1' }], next: [], delegations: [], settings: { pumpConfirm: { value: true, source: 'default' } } }),
    ready: () => { throw new Error('task ready: task: DH-1 is held: R (until DH-2 is DONE); nothing recorded'); },
    runs: () => [], recorded: () => new Map(), refining: () => [], verifying: () => [], launches: () => ({ tasks: [], unnamed: [] }),
    running: () => [], outcomes: () => new Map(),
    lane: (sub) => { if (sub === 'status') return { lane: null, steps: [] }; throw new Error(`unexpected lane ${sub}`); },
    propose: () => ({ ids: [], free: 0 }), start: () => { throw new Error('unexpected launch'); }, claim: () => { throw new Error('unexpected claim'); },
  };
  await pump.pumpCycle({ actor: 'claude:po', builds: 0, grooms: 0, land: true, io, memo: { said: new Set(), tried: new Set() }, now: Date.parse('2026-12-14T12:00:00Z'), say: (l) => lines.push(l) });
  const approve = lines.filter((l) => l.startsWith('NEEDS COORDINATOR: approve READY for DH-1'));
  assert.equal(approve.length, 1, lines.join('\n'));
  assert.ok(approve[0].endsWith('(not approved by the pump: it is held: R)'), approve[0]);
});
