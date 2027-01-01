// DH-1960: the coordinator links a repair task to the accepted work it fixes; the receipt counts, the dated line shows it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixtures, git, ledgerTip, makeReady, refine, task } from './backlog-helpers.mjs';

const NOW = '2026-12-12T09:00:00.000Z';
const minute = (ms) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
const history = (project, id) => task(project, ['history', '--task', id, '--json']).history;
const notes = (project, id) => task(project, ['show', id, '--json']).sections.notes.split('\n').filter((l) => l.includes('Repair of'));
const status = (project, id) => task(project, ['status', id, '--json']);
const fixes = (project, args, opts = {}) => task(project, ['fixes', ...args, '--now', NOW, ...(opts.fail ? [] : ['--json'])], { as: 'claude:coord', ...opts });
// DH-2, a new task created at `created` (UTC minute), refined and made READY.
function repairTask(project, created, ready = true) {
  task(project, ['new', 'Repair'], { as: 'claude:coord' });
  refine(project, 'DH-2', 'claude:coord', { created_date: `'${created}'` });
  if (ready) makeReady(project, 'DH-2');
}
const acceptedAt = (project) => Date.parse(history(project, 'DH-1').find((r) => r.type === 'owner-decision' && r.outcome === 'accept').at);

test('AC1: fixes records a receipt and one dated line on a READY repair of DONE work, its version and approval kept', () => {
  const { project, remote } = fixtures.at('DONE');
  repairTask(project, minute(acceptedAt(project) + 86400000));
  const before = status(project, 'DH-2');
  assert.equal(before.stage, 'READY');
  const out = fixes(project, ['DH-2', 'DH-1', 'the', 'menu /shop/cart overlaps on a phone']);
  assert.deepEqual([out.id, out.repaired, out.version], ['DH-2', 'DH-1', before.version]);
  const receipt = history(project, 'DH-2').filter((r) => r.type === 'fixes');
  assert.equal(receipt.length, 1);
  const data = JSON.parse(git(remote, 'show', `refs/heads/hb/backlog:${receipt[0].receipt}`));
  assert.deepEqual([data.repaired, data.found, data.what, data.actor.id], ['DH-1', 'after', 'the menu <path> overlaps on a phone', 'claude:coord']);
  assert.deepEqual(notes(project, 'DH-2'), ['- 2026-12-12: Repair of DH-1 (found after acceptance): the menu <path> overlaps on a phone']);
  const after = status(project, 'DH-2');
  assert.deepEqual([after.version, after.stage, after.gates.find((g) => g.into === 'READY').ok], [before.version, 'READY', true]);
  // A second link of the same pair is refused, so the count holds one link per repair and repaired task.
  const tip = ledgerTip(remote);
  assert.match(fixes(project, ['DH-2', 'DH-1', 'again'], { fail: true }), /DH-2 is already linked as a repair of DH-1; nothing written/);
  assert.equal(ledgerTip(remote), tip);
});

test('AC2: a link to an unknown task, to itself or to work not yet at acceptance is refused and nothing is written', () => {
  const { project, remote } = fixtures.tasks(2);
  const tip = ledgerTip(remote);
  assert.match(fixes(project, ['DH-2', 'DH-9', 'x'], { fail: true }), /no task DH-9/);
  assert.match(fixes(project, ['DH-9', 'DH-1', 'x'], { fail: true }), /no task DH-9/);
  assert.match(fixes(project, ['DH-2', 'DH-2', 'x'], { fail: true }), /DH-2 cannot repair itself/);
  assert.match(fixes(project, ['DH-2', 'DH-1', 'x'], { fail: true }), /DH-1 is at REFINING; a repair links only to work at ACCEPTANCE or DONE; nothing written/);
  assert.equal(ledgerTip(remote), tip);
  assert.deepEqual(notes(project, 'DH-2'), []);
});

test('AC3: a repair created before the acceptance, or linked while the work waits at ACCEPTANCE, was found at acceptance', () => {
  const done = fixtures.at('DONE').project;
  repairTask(done, minute(acceptedAt(done) - 86400000), false);
  fixes(done, ['DH-2', 'DH-1', 'marks misplaced']);
  assert.deepEqual(notes(done, 'DH-2'), ['- 2026-12-12: Repair of DH-1 (found at acceptance): marks misplaced']);

  const waiting = fixtures.at('ACCEPTANCE').project;
  repairTask(waiting, '2099-01-01 00:00', false);
  fixes(waiting, ['DH-2', 'DH-1', 'label covers the banner']);
  assert.deepEqual(notes(waiting, 'DH-2'), ['- 2026-12-12: Repair of DH-1 (found at acceptance): label covers the banner']);
});

test('AC4: a repair line typed in as a lesson is refused, names hb task fixes, and writes nothing', () => {
  const { project, remote } = fixtures.tasks(2);
  const tip = ledgerTip(remote);
  const err = task(project, ['lesson', 'Repair of DH-1 (found after acceptance): x', '--task', 'DH-2'], { as: 'claude:coord', fail: true });
  assert.match(err, /hb task fixes DH-2 <repaired id> "<what was found>" --as <coordinator>/);
  assert.equal(ledgerTip(remote), tip);
});
