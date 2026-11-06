// DH-139: next and next --parallel propose READY tasks by unblocks, priority, run-text size and id. The walk and the keys
// run in the test process on a small model; one CLI case checks the same order end to end, the proposal line and the
// override that changes the count.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { proposalOrder } from '../components/backlog/lib/groom.mjs';
import { setField } from '../components/backlog/lib/format.mjs';
import { makeReady, refine, setup, task, taskPath } from './backlog-helpers.mjs';

const COORD = 'claude:coord';
const PERSON = 'human:robert';
const AGENT = 'codex:w1';
const VERSION = 'e'.repeat(64);
const RUN = { description: 'The outcome.', scope: 'The change.', excluded: 'Nothing else.', acceptance: [{ checked: false, text: 'It works' }], dod: [{ checked: false, text: 'Tests pass' }], plan: '1. Build it' };

// A model of tasks with dependencies, parents, priorities and stages. Each spec: { id, title, deps, parent, stage = 'READY',
// priority (as the front matter parses it), description }. Every task has the same run text unless it gives a description
// or a title, so run-text sizes differ only where the spec makes them differ.
function stub(specs) {
  const tasks = new Map(), parents = new Map(), children = new Map();
  const byId = new Map(specs.map((s) => [s.id, s]));
  for (const s of specs) {
    const meta = { title: s.title ?? s.id, dependencies: s.deps ?? [] };
    if (s.priority !== undefined) meta.priority = s.priority;
    tasks.set(s.id, { id: s.id, version: VERSION, sections: { ...RUN, description: s.description ?? RUN.description }, meta });
    if (s.parent) {
      parents.set(s.id, s.parent);
      children.set(s.parent, [...(children.get(s.parent) ?? []), s.id]);
    }
  }
  return { tasks, parents, children, receipts: new Map(), derived: (id) => ({ stage: byId.get(id).stage ?? 'READY', claim: null }) };
}
const order = (m) => proposalOrder(m).filter((e) => m.derived(e.task.id).stage === 'READY').map((e) => e.task.id);
const entry = (m, id) => proposalOrder(m).find((e) => e.task.id === id);
const unblocks = (m, id) => entry(m, id).unblocks;

describe('the proposal order in process', () => {
  test('unblocks counts the not-DONE dependents through chains and stops at a DONE task', () => {
    const m = stub([
      { id: 'C1' }, { id: 'C2', deps: ['C1'] }, { id: 'C3', deps: ['C2'] },
      { id: 'D0' }, { id: 'D1', deps: ['D0'], stage: 'DONE' }, { id: 'D2', deps: ['D1'], stage: 'REFINING' },
    ]);
    assert.deepEqual([unblocks(m, 'C1'), unblocks(m, 'C2'), unblocks(m, 'C3')], [2, 1, 0]);
    assert.equal(unblocks(m, 'D0'), 0, 'D2 waits on D1, which is DONE, so it does not count for D0');
  });

  test('each task is counted once, the candidate and a parent are never counted, a parent is walked through, and a cycle ends', () => {
    const m = stub([
      { id: 'U0' }, { id: 'U1', deps: ['U0'], stage: 'REFINING' }, { id: 'U2', deps: ['U0', 'U1'], stage: 'REFINING' },
      { id: 'U3', deps: ['U1', 'U2'], stage: 'REFINING' },
      { id: 'P', deps: ['Q'] }, { id: 'P1', parent: 'P' }, { id: 'P2', parent: 'P' },
      { id: 'Q' }, { id: 'L', deps: ['P'], stage: 'REFINING' }, { id: 'L2', deps: ['P1'], stage: 'REFINING' },
      { id: 'Y1', deps: ['Y2'] }, { id: 'Y2', deps: ['Y1'] },
    ]);
    assert.equal(unblocks(m, 'U0'), 3, 'U1, U2 and U3 once each; U2 and U3 are reached twice');
    // A dependency on the parent P is a dependency on each child: L waits on P1 and on P2 through P.
    assert.deepEqual([unblocks(m, 'P1'), unblocks(m, 'P2')], [2, 1], 'P1 counts L (through P) and L2; P is not counted');
    assert.equal(unblocks(m, 'Q'), 0, 'the parent P lists Q as a dependency, which is ignored');
    assert.deepEqual([unblocks(m, 'Y1'), unblocks(m, 'Y2')], [1, 1], 'a cycle ends, and the candidate is not counted for itself');
  });

  test('each key decides when the ones before it tie, and a missing or other priority ranks as medium', () => {
    // Unblocks beats priority: X1 is low but blocks Y1; X2 is high and blocks nothing.
    assert.deepEqual(order(stub([{ id: 'X1', priority: 'low' }, { id: 'Y1', deps: ['X1'], stage: 'REFINING' }, { id: 'X2', priority: 'high' }])), ['X1', 'X2']);
    // Priority beats size: P1 is medium and has the longer title; P2 is high and has the shorter one.
    assert.deepEqual(order(stub([{ id: 'P1', priority: 'medium', title: 'A much longer title than the other task has' }, { id: 'P2', priority: 'high', title: 'Tiny' }])), ['P2', 'P1']);
    // Size beats id: S1 is the larger run text, S2 the smaller, and S1 has the lower id.
    const sized = stub([{ id: 'S1', title: 'A much longer title than the other task has' }, { id: 'S2', title: 'Tiny' }]);
    assert.deepEqual(order(sized), ['S2', 'S1']);
    assert.ok(entry(sized, 'S2').chars < entry(sized, 'S1').chars);
    // Priority ranks: high, then medium, then low; a missing value and another value rank with medium, ids decide inside a rank.
    const ranked = stub([{ id: 'L', priority: 'low' }, { id: 'U1', priority: ['urgent'] }, { id: 'N1' }, { id: 'M1', priority: 'medium' }, { id: 'H', priority: 'high' }]);
    assert.deepEqual(order(ranked), ['H', 'M1', 'N1', 'U1', 'L']);
    assert.deepEqual([entry(ranked, 'U1').priority, entry(ranked, 'N1').priority], ['urgent', null], 'a list priority reads as its text; a missing one is null');
  });

  test('ids compare as numbers, so DH-9 comes before DH-10 when the run texts are the same size', () => {
    const m = stub([{ id: 'DH-10', title: 'Ten' }, { id: 'DH-9', title: 'Nine' }]);
    assert.equal(entry(m, 'DH-9').chars, entry(m, 'DH-10').chars, 'the titles make the two run texts the same size');
    assert.deepEqual(order(m), ['DH-9', 'DH-10']);
  });
});

// A task with its priority and dependencies written into the file before refine saves it, so no extra save is needed.
// A READY task is made READY after its dependencies are set, since they are normative.
function add(project, title, { priority, deps, listPriority, description } = {}) {
  const { id } = task(project, ['new', title, '--json'], { as: COORD });
  const file = taskPath(project, id);
  let text = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  if (priority !== undefined) text = setField(text, 'priority', priority);
  if (listPriority) text = text.replace(/\n---\n/, `\npriority: [${listPriority}]\n---\n`);
  if (deps) text = text.replace('dependencies: []', `dependencies:\n${deps.map((d) => `  - ${d}`).join('\n')}`);
  fs.writeFileSync(file, text);
  refine(project, id, COORD, description ? { description } : {});
  return id;
}
// Reads that only compare results pass --no-fetch: they read the ledger this clone just wrote, which is much faster here.
const proposal = (project, n = 50) => task(project, ['next', '--parallel', String(n), '--json', '--no-fetch'], { as: AGENT });
const LONG = 'The outcome of this larger task, written out at some length so that its run text is clearly bigger than the others. '.repeat(3);

describe('the proposal order through the task script', () => {
  test('next --parallel gives the four keys, the proposal line and the override count, and next claims the same first task', () => {
    const { project } = setup(0);
    const big = add(project, 'A long title for the first task', { priority: 'high' }); // DH-1
    const blocker = add(project, 'Blocker', { priority: 'low' });                        // DH-2, one dependent below
    const waiting = add(project, 'Waiting', { deps: [blocker] });                        // DH-3, a draft
    const short = add(project, 'Short', { priority: 'high' });                           // DH-4
    const listed = add(project, 'Mid', { listPriority: 'urgent' });                       // DH-5
    const plain = add(project, 'Mid');                                                    // DH-6, no priority
    for (const id of [big, blocker, short, listed, plain]) makeReady(project, id);
    task(project, ['set', 'parallel.max', '50'], { as: PERSON });

    // Unblocks first (the low blocker), then high by size (short before the long title), then medium (urgent before none,
    // by id), then low. Written priorities are shown as written.
    const expected = [blocker, short, big, listed, plain];
    const p = proposal(project);
    assert.deepEqual(p.tasks.map((x) => x.id), expected);
    assert.deepEqual(p.tasks.map((x) => [x.unblocks, x.priority]), [[1, 'low'], [0, 'high'], [0, 'high'], [0, 'urgent'], [0, null]]);
    for (const x of p.tasks) {
      assert.equal(x.chars, task(project, ['show', x.id, '--json', '--no-fetch']).size.chars, `${x.id} run-text size is the one show reports`);
    }
    // The line gives why each task is there; k is the run-text size in thousands of characters.
    const k = (id) => (p.tasks.find((x) => x.id === id).chars / 1000).toFixed(1);
    const text = task(project, ['next', '--parallel', '5', '--no-fetch'], { as: AGENT });
    assert.equal(text, [
      `${blocker} Blocker (unblocks 1, low, ${k(blocker)}k)`,
      `${short} Short (unblocks 0, high, ${k(short)}k)`,
      `${big} A long title for the first task (unblocks 0, high, ${k(big)}k)`,
      `${listed} Mid (unblocks 0, urgent, ${k(listed)}k)`,
      `${plain} Mid (unblocks 0, no priority, ${k(plain)}k)`,
      'claim each task under its own --as name: hb task claim <id> --as <host>:<name>',
    ].join('\n') + '\n');

    // A counting override on the waiting task stops the blocker from unblocking anything, so the low task falls behind.
    task(project, ['override', waiting, '--dependency', blocker, '--reason', 'the wait is accepted'], { as: COORD });
    const after = proposal(project);
    assert.deepEqual(after.tasks.map((x) => [x.id, x.unblocks]), [[short, 0], [big, 0], [listed, 0], [plain, 0], [blocker, 0]]);
    // next claims the first task of the same order for the same actor.
    assert.equal(task(project, ['next', '--json'], { as: AGENT }).id, short);
  });
});
