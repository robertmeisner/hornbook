// DH-2316: hb brief names the ideas that wait for a goal-fit record, since no groom picks an IDEA up before one exists.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brief, briefText } from '../src/brief.mjs';
import { fixtures, snapshot, task } from './backlog-helpers.mjs';

const NOW = '2026-12-17T12:00:00.000Z';
const CO = 'claude:coord';
const emptyArchon = { runs: () => ({ runs: [] }), get: () => ({}) };
const CLOSE = '    or close one not worth doing: hb task close <id> --kind not-a-fit|obsolete --reason "<one sentence>" --as <po>';
const named = (id) => `    ${id} Idea ${id.slice(3)}: hb task goal-fit ${id} yes|partly|no "<reason>" --as <coordinator>`;

// A project whose only tasks are n ideas filed with hb task new (fixture tasks start at REFINING). Built once per n.
const ideas = (n) => snapshot(`dh-2316 ideas ${n}`, () => {
  const p = fixtures.tasks(0);
  for (let i = 1; i <= n; i++) task(p.project, ['new', `Idea ${i}`, '--coordinator', CO], { as: CO });
  return p;
});
const read = (project) => brief(project, { fetch: false, now: NOW, archon: emptyArchon });
// The goals part of the text: the last part, so everything after its heading.
const goalsText = (result) => briefText(result).split('\ngoals\n')[1].split('\n');

test('the brief counts the ideas without a goal-fit record and names each with its goal-fit command', () => {
  const { project } = ideas(2);
  const result = read(project);
  assert.deepEqual(result.goals.ideasWithoutFit, { count: 2, newest: [{ id: 'DH-2', title: 'Idea 2' }, { id: 'DH-1', title: 'Idea 1' }] });
  const lines = goalsText(result);
  const at = lines.indexOf('  tasks at REFINING or READY without a goal-fit record: 0');
  assert.deepEqual(lines.slice(at + 1, at + 5), ['  ideas no groom picks up until their goal fit is recorded: 2', named('DH-2'), named('DH-1'), CLOSE]);
});

test('more than five ideas: the five newest are named in order, then how many more and the close line', () => {
  const { project } = ideas(7);
  const result = read(project);
  assert.equal(result.goals.ideasWithoutFit.count, 7);
  assert.deepEqual(result.goals.ideasWithoutFit.newest.map((t) => t.id), ['DH-7', 'DH-6', 'DH-5', 'DH-4', 'DH-3']);
  const lines = goalsText(result);
  const at = lines.indexOf('  ideas no groom picks up until their goal fit is recorded: 7');
  assert.deepEqual(lines.slice(at + 1, at + 8), [...['DH-7', 'DH-6', 'DH-5', 'DH-4', 'DH-3'].map(named), '    and 2 more: hb task list', CLOSE]);
});

test('an idea under a groom hold is left out, and with no idea waiting the goals part has no idea lines', () => {
  const { project } = ideas(2);
  task(project, ['groom-hold', 'DH-1', '--reason', 'waits on the owner'], { as: CO });
  const held = read(project);
  assert.deepEqual(held.goals.ideasWithoutFit, { count: 1, newest: [{ id: 'DH-2', title: 'Idea 2' }] });
  assert.equal(goalsText(held).some((l) => l.includes('DH-1')), false);
  task(project, ['goal-fit', 'DH-2', 'yes', 'G1: builders wait less', '--now', NOW], { as: CO });
  const none = read(project);
  assert.deepEqual(none.goals.ideasWithoutFit, { count: 0, newest: [] });
  assert.equal(goalsText(none).some((l) => /ideas no groom|goal-fit DH-|hb task close/.test(l)), false);
});
