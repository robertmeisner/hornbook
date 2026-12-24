// DH-2879: the one sentence that says what comes next for an open task and who does it (src/ui-next.mjs), which the
// task's page shows whole and its cards on the Board, the List and Links show short. One case per kind of wait.
import assert from 'node:assert/strict';
import { test } from 'node:test';

// The module is new with this file; without it every case fails on its own assertion.
const { nextStep, showRow } = await import('../src/ui-next.mjs').catch((error) => {
  if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
  return { nextStep: () => ({ line: '(no line)', short: '(no line)' }), showRow: () => ({}) };
});

const NOW = Date.parse('2026-12-24T07:10:00.000Z');
const row = (over) => ({ id: 'DH-5', title: 'Print labels', stage: 'READY', condition: null, claimant: null, coordinator: 'claude:coord', dependencies: [], children: [], ...over });
const next = (over, options = {}) => nextStep(row(over), { now: NOW, ...options });
const line = (over, options) => next(over, options)?.line;
const stages = (o) => new Map(Object.entries(o));

test('not refined: an idea and a task in refinement wait on their coordinator, again after a decline', () => {
  assert.equal(line({ stage: 'IDEA' }), 'waits on claude:coord for its refinement');
  assert.equal(line({ stage: 'REFINING' }), 'waits on claude:coord for its refinement');
  assert.equal(line({ stage: 'REFINING', declined: '2026-12-23T00:00:00.000Z' }), 'waits on claude:coord for a new refinement');
  assert.equal(line({ stage: 'REFINING', regrill: '2026-12-23T00:00:00.000Z' }), 'waits on claude:coord for a new refinement');
  assert.equal(line({ stage: 'IDEA', groomHold: { reason: 'the budget comes first', by: 'human:robert', at: '2026-12-23T00:00:00.000Z' } }), 'refinement held by human:robert: the budget comes first');
});

test('approval: a task a person has to decide names them and the decision, without repeating its title', () => {
  const approval = { id: 'DH-5', outcome: 'PO approval', result: 'Print labels', waitsOn: 'human:robert' };
  const decision = { id: 'DH-5', outcome: 'Decision', result: 'Which paper?', waitsOn: 'human:robert' };
  assert.equal(line({ stage: 'REFINING' }, { waiting: [approval] }), 'waits on human:robert for PO approval');
  const both = next({ stage: 'REFINING' }, { waiting: [approval, decision] });
  assert.equal(both.line, 'waits on human:robert for PO approval; waits on human:robert for a decision: Which paper?', 'the page names every decision');
  assert.equal(both.short, 'waits on human:robert for PO approval', 'a card names the first');
  assert.equal(line({ stage: 'ACCEPTANCE' }), 'waits for acceptance by the owner', 'also before the report of waiting items is in');
});

test('another task: a ready task names the tasks that still have to land, else who starts it; a held start names its hold', () => {
  const dependencies = ['DH-1', 'DH-2', 'DH-3', 'DH-4', 'DH-9'];
  const known = stages({ 'DH-1': 'IMPLEMENTING', 'DH-2': 'DONE', 'DH-3': 'IDEA', 'DH-4': 'ACCEPTANCE' });
  assert.equal(line({ dependencies }, { stages: known }), 'waits for DH-1 and DH-3 to land', 'landed ones and one this list does not hold are left out');
  assert.equal(line({ dependencies: ['DH-2'] }, { stages: known }), 'waits on claude:coord to start it');
  assert.equal(line({ startHold: { reason: 'one at a time', until: 'DH-1', by: 'claude:coord', at: '2026-12-23T00:00:00.000Z' } }), 'start held by claude:coord until DH-1 is done: one at a time');
  assert.equal(line({ children: ['DH-6', 'DH-7', 'DH-8'] }, { stages: stages({ 'DH-6': 'DONE', 'DH-7': 'READY', 'DH-8': 'REVIEW' }) }), 'waits for 2 of its 3 children', 'a parent waits for its children');
});

test('being built and what follows: the builder, the reviewer\'s turn and the landing each name who acts', () => {
  assert.equal(line({ stage: 'IMPLEMENTING', claimant: 'codex:w1' }), 'being built by codex:w1');
  assert.equal(line({ stage: 'REVIEW', claimant: 'codex:w1' }), 'waits on codex:w1 for its review');
  assert.equal(line({ stage: 'VERIFY', claimant: 'codex:w1' }), 'waits on claude:coord to land it');
  for (const stage of ['DONE', 'CLOSED']) assert.equal(next({ stage, claimant: 'codex:w1' }), null, `${stage}: nothing comes next`);
});

test('paused: the page says since when, who resumes it and the whole reason; a card cuts the reason with an ellipsis', () => {
  const reason = `The print shop is closed.\n${'We go on after the holidays. '.repeat(8)}Reason-End`;
  const paused = next({ stage: 'IMPLEMENTING', condition: 'PAUSED', claimant: 'codex:w1', po: 'human:robert', paused: { at: '2026-12-24T04:10:00.000Z', reason } });
  assert.ok(paused.line.startsWith('paused since 24 Dec 2026, 04:10 UTC (3 h ago), until human:robert resumes it: The print shop is closed. We go on'), paused.line);
  assert.ok(paused.line.endsWith('Reason-End'), 'the whole reason, on one line');
  assert.ok(paused.short.startsWith('paused 3 h ago: The print shop is closed. We'), paused.short);
  assert.ok(paused.short.endsWith('…') && paused.short.length <= 100, `${paused.short.length}: ${paused.short}`);
  const waiting = [{ id: 'DH-5', outcome: 'Decision', result: 'Which paper?', waitsOn: 'human:robert' }];
  assert.ok(next({ condition: 'PAUSED', paused: { at: null, reason: 'hold' } }, { waiting }).line.startsWith('paused'), 'the pause comes before everything else');
});

test('a row without the new fields leaves the words out and guesses nothing', () => {
  assert.deepEqual(next({ condition: 'PAUSED' }), { line: 'paused', short: 'paused' }, 'no time and no reason');
  assert.equal(next({ condition: 'PAUSED', paused: { at: null, reason: 'hold' } }).short, 'paused: hold');
  assert.equal(next({ condition: 'PAUSED', paused: { at: 'no time', reason: null } }).short, 'paused');
  assert.equal(line({ stage: 'READY', coordinator: undefined }), 'waits to be started');
  assert.equal(line({ stage: 'IDEA', coordinator: undefined }), 'waits for its refinement');
  assert.equal(line({ stage: 'IMPLEMENTING' }), 'being built');
  assert.equal(line({ stage: 'REVIEW', coordinator: undefined }), 'waits for its review');
  assert.equal(line({ stage: 'VERIFY', coordinator: undefined }), 'waits to be landed');
  assert.equal(line({ children: ['DH-6'] }), 'waits for its children', 'a parent whose children this list does not hold');
  assert.equal(next({ stage: 'PARKED' }), null, 'a stage this release does not know');
  assert.equal(nextStep({ id: 'DH-5', stage: 'READY' }, {}).line, 'waits to be started', 'a bare row');
});

test('the task\'s page builds the same row from its own read as the list gives', () => {
  const show = { id: 'DH-5', meta: { title: 'Print labels', dependencies: ['DH-1'] },
    derived: { stage: 'READY', condition: 'PAUSED', paused: { at: '2026-12-24T04:10:00.000Z', reason: 'hold' }, children: [], roles: { coordinator: { holder: 'claude:coord' }, po: { holder: 'human:robert' } } } };
  assert.equal(nextStep(showRow(show), { now: NOW }).line, 'paused since 24 Dec 2026, 04:10 UTC (3 h ago), until human:robert resumes it: hold');
  const ready = { ...show, derived: { ...show.derived, condition: null, paused: undefined } };
  assert.equal(nextStep(showRow(ready), { now: NOW, stages: stages({ 'DH-1': 'READY' }) }).line, 'waits for DH-1 to land');
  assert.equal(nextStep(showRow(ready), { now: NOW }).line, 'waits on claude:coord to start it');
  const parent = { ...show, derived: { stage: 'READY', condition: null, children: [{ id: 'DH-6', stage: 'READY' }, { id: 'DH-7', stage: 'DONE' }] } };
  assert.equal(nextStep(showRow(parent), { now: NOW }).line, 'waits for 1 of its 2 children', 'its children carry their own stages');
  assert.equal(nextStep(showRow({ id: 'DH-5' }), { now: NOW }), null, 'a read that gave nothing says nothing');
});
