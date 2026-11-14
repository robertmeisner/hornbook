// hb pump under the ledger setting pumpConfirm: run by the task's PO or a PO delegate, it confirms an adjudication that
// rejects every finding and records READY on the version it weighed; anything else stays a NEEDS COORDINATOR line.
import assert from 'node:assert/strict';
import test from 'node:test';
import { pumpCycle } from '../src/pump.mjs';
import { setup, task, writeJsonFile, tmp } from './backlog-helpers.mjs';

const NOW = Date.parse('2026-11-11T12:00:00Z');
const PO = 'claude:po';
const V = 'a'.repeat(64);
const run = (id, workflow, minutesAgo) => ({ id, workflow: `harness-${workflow}`, task: 'DH-1', status: 'completed', stale: false, live: false, started: NOW - minutesAgo * 60000, ended: NOW - minutesAgo * 60000 });
const HUMAN = [{ role: 'po', delegate: PO, scope: '*', actor: 'human:robert' }];

function project({ pumpConfirm = true, dispositions = ['rejected', 'rejected'], version = V, delegations = HUMAN, ready } = {}) {
  const calls = [], lines = [];
  const proposal = { run: 'adj', task: 'DH-1', subject: 'task', taskVersion: V, findings: dispositions.map((d, i) => ({ receipt: 'g', finding: `F${i}`, disposition: d })) };
  const io = {
    runs: () => [run('groom', 'groom', 60), run('adj', 'adjudicate', 5)],
    recorded: () => new Map([['groom', 'passed'], ['adj', 'passed']]),
    check(id) { calls.push(`check ${id}`); return { verdict: 'passed', proposal: { text: JSON.stringify(proposal), digest: 'd'.repeat(64) } }; },
    confirm(id, digest) { calls.push(`confirm ${id} ${digest.slice(0, 4)}`); return { recorded: { receipt: 'r' } }; },
    ready(id, v, channel) { calls.push(`ready ${id} ${v.slice(0, 4)}`); lines.push(`channel: ${channel}`); if (ready) throw ready; },
    start() { throw new Error('nothing starts here'); },
    propose: () => ({ ids: [], free: 0 }),
    claim() {},
    roles: () => ({ coordinator: PO, po: 'human:robert', version }),
    refining: () => [{ id: 'DH-1', condition: null }],
    brief: () => ({ claims: [], decisions: [], next: [], delegations, ...(pumpConfirm && { pumpConfirm: true }) }),
  };
  const memo = { said: new Set(), tried: new Set() };
  const cycle = () => pumpCycle({ actor: PO, builds: 0, grooms: 0, io, memo, now: NOW, say: (l) => lines.push(l) });
  return { calls, lines, cycle, needs: () => lines.filter((l) => l.startsWith('NEEDS COORDINATOR: ')) };
}
const left = (why) => `NEEDS COORDINATOR: the adjudication of DH-1 ended (run adj); hb run --check adj --as ${PO} prints the proposal and its digest, and --digest confirms it; then groom DH-1 again or approve READY${why ? ` (not confirmed by the pump: ${why})` : ''}`;

test('under pumpConfirm a PO delegate confirms an adjudication that rejects every finding and records READY, once', async () => {
  const p = project();
  await p.cycle();
  await p.cycle();
  assert.deepEqual(p.calls, ['check adj', 'confirm adj dddd', 'ready DH-1 aaaa']);
  assert.deepEqual(p.needs(), []);
  assert.ok(p.lines.includes('confirmed adjudication adj of DH-1 (2 findings rejected, none accepted or deferred) and recorded READY under pumpConfirm'), p.lines.join('\n'));
  assert.match(p.lines.find((l) => l.startsWith('channel: ')), /^channel: confirmed by hb pump under the ledger setting pumpConfirm: adjudication run adj rejects all 2 findings .* READY recorded by claude:po as the PO of DH-1 or a PO delegate it recorded$/);
});

test('without the setting, or for anything that needs judgement, the adjudication stays with the coordinator', async () => {
  const cases = [
    [{ pumpConfirm: false }, null, []],
    [{ dispositions: ['rejected', 'accepted'] }, 'it accepted 1 of 2 findings, which needs judgement', ['check adj']],
    [{ dispositions: ['deferred', 'rejected'] }, 'it deferred 1 of 2 findings, which needs judgement', ['check adj']],
    [{ version: 'b'.repeat(64) }, 'DH-1 changed since the adjudication weighed it', ['check adj']],
    [{ delegations: [] }, 'claude:po is neither the PO of DH-1 (human:robert) nor a PO delegate it recorded', []],
    // A delegation another agent wrote is not the PO's.
    [{ delegations: [{ ...HUMAN[0], actor: 'claude:other' }] }, 'claude:po is neither the PO of DH-1 (human:robert) nor a PO delegate it recorded', []],
    [{ ready: new Error('DH-1 is not READY: field paths is empty') }, 'the adjudication is confirmed, but READY was refused: DH-1 is not READY: field paths is empty', ['check adj', 'confirm adj dddd', 'ready DH-1 aaaa']],
  ];
  for (const [options, why, calls] of cases) {
    const p = project(options);
    await p.cycle();
    await p.cycle();
    assert.deepEqual(p.calls, calls, JSON.stringify(options));
    assert.deepEqual(p.needs(), [left(why)], JSON.stringify(options));
  }
});

test('pumpConfirm is off by default, set by a person or a ledger-wide PO delegate (with a channel), and ready can be bound to a version', () => {
  const { project } = setup(1);
  assert.equal(task(project, ['brief', '--json']).pumpConfirm, undefined);
  assert.match(task(project, ['set', 'pumpConfirm', 'true'], { as: 'claude:coord', fail: true }), /claude:coord may not change pumpConfirm: it is changed by a person, the owner \(none named\), a ledger-wide owner or PO delegate/);
  task(project, ['delegate', '*', '--role', 'po', '--delegate', PO, '--channel', 'chat: "you approve READY"'], { as: 'human:robert' });
  assert.match(task(project, ['set', 'pumpConfirm', '1', '--channel', 'chat: on'], { as: PO, fail: true }), /pumpConfirm needs true or false/);
  assert.match(task(project, ['set', 'pumpConfirm', 'true'], { as: PO, fail: true }), /gives its reason: add --channel/);
  assert.equal(task(project, ['set', 'pumpConfirm', 'true', '--channel', 'chat: on'], { as: PO }), 'set pumpConfirm to true\n');
  assert.equal(task(project, ['brief', '--json']).pumpConfirm, true);
  assert.equal(task(project, ['set', 'pumpConfirm', 'false'], { as: 'human:robert' }), 'set pumpConfirm to false\n');
  assert.equal(task(project, ['brief', '--json']).pumpConfirm, undefined);

  const dir = tmp();
  task(project, ['record', 'DH-1', 'grill', '--file', writeJsonFile(dir, 'g.json', { findings: [{ id: 'F1', severity: 'blocker', text: 'tighten' }] })], { as: 'claude:reviewer', env: { HB_SESSION: 's-rev' } });
  const g = task(project, ['history', '--task', 'DH-1', '--json']).history.find((r) => r.type === 'grill').receipt;
  // The PO's delegate weighs findings only under pumpConfirm, only task findings and only by rejecting every one.
  const adjudicate = (disposition, subject = 'task', receipt = g, finding = 'F1') => task(project, ['record', 'DH-1', 'adjudication', '--file',
    writeJsonFile(dir, `a-${subject}-${disposition}.json`, { subject, dispositions: [{ receipt, finding, disposition, note: 'weighed' }] })], { as: PO });
  const ignored = () => task(project, ['status', 'DH-1', '--json']).ignored.filter((i) => i.reason === `${PO} is not the coordinator or a delegate`).length;
  adjudicate('rejected');
  assert.equal(ignored(), 1, 'with pumpConfirm off a task adjudication by the PO does not count');
  assert.match(task(project, ['ready', 'DH-1', '--channel', 'chat'], { as: PO, fail: true }), /unadjudicated material findings/);
  task(project, ['set', 'pumpConfirm', 'true', '--channel', 'chat: on'], { as: PO });
  assert.equal(ignored(), 0);
  adjudicate('accepted');
  task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(dir, 'r.json', { base: 'a'.repeat(40), head: 'b'.repeat(40), findings: [{ id: 'B1', severity: 'blocker', text: 'breaks' }] })], { as: 'claude:reviewer' });
  const r = task(project, ['history', '--task', 'DH-1', '--json']).history.find((x) => x.type === 'review').receipt;
  adjudicate('rejected', 'code', r, 'B1');
  assert.equal(ignored(), 2, 'one that accepts a finding, and a code adjudication, do not count even with pumpConfirm on');
  const version = task(project, ['show', 'DH-1', '--json']).version;
  assert.match(task(project, ['ready', 'DH-1', '--channel', 'chat', '--expect-version', 'b'.repeat(64)], { as: PO, fail: true }), new RegExp(`DH-1 is at version ${version}, not the expected b{64}; nothing recorded`));
  task(project, ['ready', 'DH-1', '--channel', 'chat', '--expect-version', version], { as: PO });
  assert.equal(task(project, ['status', 'DH-1', '--json']).stage, 'READY');
});
