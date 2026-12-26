// DH-2978: the brief names each paused or held task whose reason nobody checked for a week, and hb task still-waits
// records such a check. The records are written with dates of their own and the brief is read at a named time, so no case
// depends on the clock.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixtures, importCommits, ledgerTip, receiptFile, task } from './backlog-helpers.mjs';
// Cases here write the ledger on the remote outside the project and read it at once, so no read may reuse a fetch.
process.env.HB_FETCH_WINDOW = '0';

const COORD = 'claude:coord', PO = 'human:robert';
const DAY = 86400; // receiptFile counts seconds from 2026-11-01
const at = (day) => new Date(Date.UTC(2026, 10, 1 + day)).toISOString();
const record = (p, ...rows) => importCommits(p.remote, 'refs/heads/hb/backlog',
  rows.map(([day, id, type, fields, actor = COORD]) => ({ files: Object.fromEntries([receiptFile(id, type, actor, day * DAY, fields)]) })));
const pause = (reason) => ['checkpoint', { condition: 'PAUSED', reason }];
const brief = (p, now) => task(p.project, ['brief', '--json', '--now', now]);
const list = (p, day) => brief(p, at(day)).longWaits ?? [];
// The dates and reasons of the list: [task, days, start, [kind, start, reason]...].
const seen = (p, day) => list(p, day).map((w) => [w.task, w.days, w.since, ...w.waits.map((x) => [x.kind, x.since, x.reason])]);

test('a paused task is named after a week, with its reason, the check and who may resume it', () => {
  const p = fixtures.tasks(1);
  record(p, [0, 'DH-1', ...pause('waits for the new API')]);
  const early = brief(p, at(6));
  assert.equal('longWaits' in early, false);
  assert.doesNotMatch(early.text, /still-waits/);
  assert.deepEqual(seen(p, 7), [['DH-1', 7, at(0), ['pause', at(0), 'waits for the new API']]]);
  const late = brief(p, at(8));
  assert.equal(late.longWaits[0].days, 8);
  assert.equal(late.longWaits[0].title, 'Task 1');
  for (const text of ['DH-1 Task 1: paused for 8 days, since 2026-11-01: waits for the new API', 'hb task still-waits DH-1 --reason "',
    `only a person resumes it: its PO (${PO}), its owner (${PO}) or a human delegate of the PO`, 'hb task resume DH-1 --person human:robert']) assert.ok(late.text.includes(text), `${text}\n${late.text}`);
  assert.match(late.short, /^waiting a week or longer: 1 — DH-1 8 days$/m);
});

test('tasks held from grooming and from starting are named too, the longest wait first and each task once', () => {
  const p = fixtures.tasks(4);
  record(p, [1, 'DH-2', 'groom-hold', { reason: 'compare first' }], [2, 'DH-3', ...pause(null)], [3, 'DH-1', 'start-hold', { reason: 'guidance follows', until: 'DH-2' }],
    [4, 'DH-4', 'groom-hold', { reason: 'other project' }], [5, 'DH-4', ...pause('owner decides')]);
  assert.deepEqual(seen(p, 20), [
    ['DH-2', 19, at(1), ['groom-hold', at(1), 'compare first']],
    ['DH-3', 18, at(2), ['pause', at(2), null]],
    ['DH-1', 17, at(3), ['start-hold', at(3), 'guidance follows']],
    ['DH-4', 16, at(4), ['pause', at(5), 'owner decides'], ['groom-hold', at(4), 'other project']],
  ]);
  const { text } = brief(p, at(20));
  for (const part of ['DH-3 Task 3: paused for 18 days, since 2026-11-03: no reason is written down', 'hb task groom-hold DH-2 --clear --reason "',
    'held from starting until DH-2 is DONE for 17 days', 'hb task start-hold DH-1 --clear --reason "']) assert.ok(text.includes(part), `${part}\n${text}`);
});

test('a check, a second pause and a second hold with a new reason each hide the task for a week and keep its first date', () => {
  const p = fixtures.tasks(4);
  record(p, [0, 'DH-1', ...pause('first')], [0, 'DH-2', ...pause('first')], [0, 'DH-3', 'groom-hold', { reason: 'first' }], [0, 'DH-4', 'start-hold', { reason: 'first' }]);
  assert.equal(list(p, 10).length, 4);
  record(p, [10, 'DH-1', 'still-waits', { reason: 'asked, no answer yet' }], [10, 'DH-2', ...pause('second')], [10, 'DH-3', 'groom-hold', { reason: 'second' }], [10, 'DH-4', 'start-hold', { reason: 'second' }]);
  assert.deepEqual(list(p, 10), []);
  assert.deepEqual(list(p, 16), []);
  assert.deepEqual(seen(p, 17), [
    ['DH-1', 17, at(0), ['pause', at(0), 'first']],
    ['DH-2', 17, at(0), ['pause', at(0), 'second']],
    ['DH-3', 17, at(0), ['groom-hold', at(0), 'second']],
    ['DH-4', 17, at(0), ['start-hold', at(0), 'second']],
  ]);
  // A later pause that names no reason tells nobody anything new.
  record(p, [18, 'DH-2', ...pause(null)]);
  assert.deepEqual(seen(p, 18)[1], ['DH-2', 18, at(0), ['pause', at(0), 'second']]);
});

test('a resume, a cleared hold and the end of the task a hold waits for each end the wait', () => {
  const p = fixtures.tasks(4);
  record(p, [0, 'DH-1', ...pause('old')], [0, 'DH-2', 'groom-hold', { reason: 'old' }], [0, 'DH-3', 'start-hold', { reason: 'old', until: 'DH-4' }],
    [5, 'DH-1', 'resume', { channel: 'chat: go on' }, PO], [5, 'DH-2', 'groom-hold', { reason: 'done', cleared: true }], [5, 'DH-4', 'close', { kind: 'obsolete', reason: 'not needed' }, PO]);
  assert.deepEqual(list(p, 20), []);
  record(p, [20, 'DH-1', ...pause('new')], [20, 'DH-2', 'groom-hold', { reason: 'new' }], [20, 'DH-3', 'start-hold', { reason: 'new' }]);
  assert.deepEqual(list(p, 26), []);
  assert.deepEqual(seen(p, 27), [
    ['DH-1', 7, at(20), ['pause', at(20), 'new']],
    ['DH-2', 7, at(20), ['groom-hold', at(20), 'new']],
    ['DH-3', 7, at(20), ['start-hold', at(20), 'new']],
  ]);
});

test('hb task still-waits records the check and changes nothing else', () => {
  const p = fixtures.tasks(2);
  task(p.project, ['new', 'Task 3', '--coordinator', COORD], { as: COORD });
  record(p, [0, 'DH-1', ...pause('first')], [0, 'DH-2', 'start-hold', { reason: 'first' }], [0, 'DH-3', 'groom-hold', { reason: 'first' }]);
  const ids = ['DH-1', 'DH-2', 'DH-3'];
  const state = () => ids.map((id) => {
    const { stage, version, condition, paused, groomHold, startHold } = task(p.project, ['status', id, '--json']);
    return { stage, version, condition, paused, groomHold, startHold, next: task(p.project, ['next-step', id], { as: COORD }) };
  });
  const before = state();
  assert.deepEqual(before.map((s) => [s.stage, s.condition]), [['REFINING', 'PAUSED'], ['REFINING', null], ['IDEA', null]]);
  assert.equal(list(p, 30).length, 3);
  for (const id of ids) task(p.project, ['still-waits', id, '--reason', 'the answer is still open'], { as: id === 'DH-2' ? PO : COORD });
  assert.deepEqual(state(), before);
  const checks = ids.map((id) => task(p.project, ['history', id, '--json']).history.filter((r) => r.type === 'still-waits'));
  assert.deepEqual(checks.map((rows) => rows.map((r) => r.reason)), ids.map(() => ['the answer is still open']));
  const checked = Date.parse(checks[2][0].at);
  assert.equal('longWaits' in brief(p, new Date(checked).toISOString()), false);
  assert.equal(brief(p, new Date(checked + 7 * DAY * 1000).toISOString()).longWaits.length, 3);
});

test('hb task still-waits is refused for an actor without a role and for a task that does not wait', () => {
  const p = fixtures.tasks(2);
  record(p, [0, 'DH-1', ...pause('first')]);
  const tip = ledgerTip(p.remote);
  const refused = (id, as) => task(p.project, ['still-waits', id, '--reason', 'still open'], { as, fail: true });
  assert.match(refused('DH-1', 'codex:someone'), /codex:someone may not .*DH-1; only the coordinator \(claude:coord\) or the PO \(human:robert\)/);
  assert.match(refused('DH-2', COORD), /DH-2 is neither paused nor held/);
  assert.match(task(p.project, ['still-waits', 'DH-1'], { as: COORD, fail: true }), /usage: still-waits/);
  assert.match(task(p.project, ['record', 'DH-1', 'still-waits', '--file', 'x.json'], { as: COORD, fail: true }), /still-waits has its own command/);
  assert.equal(ledgerTip(p.remote), tip);
  // Written by other means, a check by an actor without a role does not count.
  record(p, [6, 'DH-1', 'still-waits', { reason: 'no role' }, 'codex:someone']);
  assert.equal(list(p, 8).length, 1);
});
