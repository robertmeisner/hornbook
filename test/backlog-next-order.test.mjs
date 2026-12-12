// DH-139: next and next --parallel propose READY tasks by unblocks, priority, run-text size and id. The walk and the keys
// run in the test process on a small model; one CLI case checks the same order end to end, the proposal line, the skip
// reason and the override that changes the count.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { proposalOrder } from '../components/backlog/lib/groom.mjs';
import { parseTask, setField } from '../components/backlog/lib/format.mjs';
import { makeReady, refine, setup, task, taskPath } from './backlog-helpers.mjs';

const COORD = 'claude:coord';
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
    // Unblocks beats priority between equally urgent tasks: X1 is low but blocks the high Y1; X2 is high and blocks nothing.
    assert.deepEqual(order(stub([{ id: 'X1', priority: 'low' }, { id: 'Y1', deps: ['X1'], stage: 'REFINING', priority: 'high' }, { id: 'X2', priority: 'high' }])), ['X1', 'X2']);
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

  test('urgency comes first: a task ranks as the most urgent of itself and the tasks it unblocks', () => {
    // DH-1978: H is high and unblocks nothing; L is low and unblocks only the low W, so H goes first.
    assert.deepEqual(order(stub([{ id: 'L', priority: 'low' }, { id: 'W', deps: ['L'], stage: 'REFINING', priority: 'low' }, { id: 'H', priority: 'high' }])), ['H', 'L']);
    // L is low but the high W waits for it, so it ranks as high and stands before the medium M and the high H, which unblock nothing.
    assert.deepEqual(order(stub([{ id: 'M', priority: 'medium' }, { id: 'H', priority: 'high' }, { id: 'L', priority: 'low' }, { id: 'W', deps: ['L'], stage: 'REFINING', priority: 'high' }])), ['L', 'H', 'M']);
    // The urgency travels through a chain, and a DONE dependent lends none: L2 unblocks the high W2 through V2; L3's high W3 is DONE.
    assert.deepEqual(order(stub([
      { id: 'M', priority: 'medium' },
      { id: 'L2', priority: 'low' }, { id: 'V2', deps: ['L2'], stage: 'REFINING', priority: 'low' }, { id: 'W2', deps: ['V2'], stage: 'REFINING', priority: 'high' },
      { id: 'L3', priority: 'low' }, { id: 'W3', deps: ['L3'], stage: 'DONE', priority: 'high' },
    ])), ['L2', 'M', 'L3']);
  });

  test('ids compare as numbers, so DH-9 comes before DH-10 when the run texts are the same size', () => {
    const m = stub([{ id: 'DH-10', title: 'Ten' }, { id: 'DH-9', title: 'Nine' }]);
    assert.equal(entry(m, 'DH-9').chars, entry(m, 'DH-10').chars, 'the titles make the two run texts the same size');
    assert.deepEqual(order(m), ['DH-9', 'DH-10']);
  });
});

describe('the file parser reads a list priority as its items', () => {
  test('priority: [urgent] parses to a list, and the proposal reads it as urgent', () => {
    const meta = parseTask('---\nid: DH-1\npriority: [urgent]\n---\n').meta;
    assert.deepEqual(meta.priority, ['urgent']);
    assert.equal(entry(stub([{ id: 'DH-1', priority: meta.priority }]), 'DH-1').priority, 'urgent');
  });
});

// A task with its priority and dependencies written into the file before refine saves it, so no extra save is needed.
// A READY task is made READY after its dependencies are set, since they are normative.
function add(project, title, { priority, listPriority, deps } = {}) {
  const { id } = task(project, ['new', title, '--json'], { as: COORD });
  const file = taskPath(project, id);
  let text = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  if (priority !== undefined) text = setField(text, 'priority', priority);
  // A priority written as a list, as a person may write it: it reads as its items.
  if (listPriority) text = text.replace(/\n---\n/, `\npriority: [${listPriority}]\n---\n`);
  if (deps) text = text.replace('dependencies: []', `dependencies:\n${deps.map((d) => `  - ${d}`).join('\n')}`);
  fs.writeFileSync(file, text);
  refine(project, id, COORD);
  return id;
}
// Reads that only compare results pass --no-fetch: they read the ledger this clone just wrote, which is much faster here.
const proposal = (project, n = 50) => task(project, ['next', '--parallel', String(n), '--json', '--no-fetch'], { as: AGENT });

describe('the proposal order through the task script', () => {
  // Four READY tasks, the fewest that show every key end to end: each write costs seconds here. Blocker (DH-1, low) unblocks
  // Waiting (DH-2, high), which is READY but skipped until its dependency is overridden. Tiny (DH-4) and Long (DH-3) are
  // both medium, the written list priority [urgent] being an unrecognised value that ranks as medium; Long has the lower id
  // and the larger run text, so the size key puts Tiny first. Defaults: parallel.max 3, enough for the proposals below.
  test('next --parallel orders by the four keys end to end, prints the line, gives the skip reason and the override, and next claims the same first task', () => {
    const { project } = setup(0);
    const blocker = add(project, 'Blocker', { priority: 'low' });                       // DH-1
    const waiting = add(project, 'Waiting', { priority: 'high', deps: [blocker] });     // DH-2
    const long = add(project, 'Long title for the medium task', { listPriority: 'urgent' }); // DH-3
    const tiny = add(project, 'Tiny');                                                  // DH-4, no priority
    for (const id of [blocker, waiting, long, tiny]) makeReady(project, id);

    // Before the override: the blocker unblocks Waiting, so it comes first although it is low; Waiting is skipped with the
    // dependency reason; Tiny comes before Long on size, and the written list priority reads as urgent.
    const before = proposal(project);
    assert.deepEqual(before.tasks.map((x) => [x.id, x.unblocks, x.priority]), [[blocker, 1, 'low'], [tiny, 0, null], [long, 0, 'urgent']]);
    assert.match(before.skipped.find((s) => s.id === waiting).reason, new RegExp(`dependency ${blocker}`));
    for (const x of before.tasks) {
      assert.equal(x.chars, task(project, ['show', x.id, '--json', '--no-fetch']).size.chars, `${x.id} run-text size is the one show reports`);
    }
    assert.ok(before.tasks.find((x) => x.id === tiny).chars < before.tasks.find((x) => x.id === long).chars, 'Tiny has the smaller run text');
    const k = (p, id) => (p.tasks.find((x) => x.id === id).chars / 1000).toFixed(1);
    assert.equal(task(project, ['next', '--parallel', '3', '--no-fetch'], { as: AGENT }), [
      `${blocker} Blocker (unblocks 1, low, ${k(before, blocker)}k)`,
      `${tiny} Tiny (unblocks 0, no priority, ${k(before, tiny)}k)`,
      `${long} Long title for the medium task (unblocks 0, urgent, ${k(before, long)}k)`,
      'claim each task under its own --as name: hb task claim <id> --as <host>:<name>',
    ].join('\n') + '\n');

    // A counting override on Waiting: the blocker unblocks nothing, so the high task comes first and the low one last.
    // Four candidates against three free slots: the blocker passes every check and gets "no free slot".
    task(project, ['override', waiting, '--dependency', blocker, '--reason', 'the wait is accepted'], { as: COORD });
    const after = proposal(project, 4);
    assert.deepEqual(after.tasks.map((x) => [x.id, x.unblocks, x.priority]), [[waiting, 0, 'high'], [tiny, 0, null], [long, 0, 'urgent']]);
    assert.deepEqual(after.skipped, [{ id: blocker, reason: 'no free slot' }]);
    // next claims the first task of the same order for the same actor.
    assert.equal(task(project, ['next', '--json'], { as: AGENT }).id, waiting);
  });
});
