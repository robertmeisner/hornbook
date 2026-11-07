// DH-163: a PO decision is refused, and writes nothing, when the actor, a pause, a parent or the READY requirements forbid
// it; next and next --parallel say why each unfinished task was passed over.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseTask, renderTask, taskFileName, taskVersion } from '../components/backlog/lib/format.mjs';
import { buildModel, deriveTask } from '../components/backlog/lib/state.mjs';
import { ledgerTip, link, refine, run, setup, snapshot, task, taskPath, tmp, writeJsonFile } from './backlog-helpers.mjs';

const CH = ['--channel', 'chat: "Publish READY"'];

// The states the refusals need, built once for the file; each test works on its own copy.
function build() {
  const p = setup(0);
  const { project } = p;
  const grill = (id, findings = []) => task(project, ['record', id, 'grill', '--file', writeJsonFile(tmp(), 'g.json', { findings })], { as: 'codex:rev', env: { HB_SESSION: 'r' } });
  const approve = (id) => task(project, ['ready', id, ...CH], { as: 'human:robert' });
  const dependsOn = (id, deps) => {
    const file = taskPath(project, id);
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('dependencies: []', `dependencies:\n${deps.map((d) => `  - ${d}`).join('\n')}`));
    task(project, ['save', id], { as: 'claude:coord' });
  };
  for (let i = 1; i <= 12; i++) task(project, ['new', `Task ${i}`], { as: 'claude:coord' });
  refine(project, 'DH-1', 'claude:coord');
  refine(project, 'DH-2', 'claude:coord', { path: 'src/shared' });
  grill('DH-2'); approve('DH-2');
  task(project, ['claim', 'DH-2'], { as: 'codex:w2' });
  refine(project, 'DH-3', 'claude:coord');
  grill('DH-3'); approve('DH-3');
  task(project, ['pause', 'DH-3', '--reason', 'hold'], { as: 'claude:coord' });
  refine(project, 'DH-4', 'claude:coord', { path: 'src/dh-4' });
  dependsOn('DH-4', ['DH-1']);
  grill('DH-4'); approve('DH-4');
  refine(project, 'DH-5', 'claude:coord', { path: 'src/shared/a.mjs' });
  grill('DH-5'); approve('DH-5');
  refine(project, 'DH-6', 'claude:coord', { implementer: 'codex:w9' });
  grill('DH-6'); approve('DH-6');
  refine(project, 'DH-7', 'claude:coord');
  grill('DH-7'); approve('DH-7');
  for (const id of ['DH-9', 'DH-10']) { refine(project, id, 'claude:coord'); link(project, id, 'DH-8'); }
  refine(project, 'DH-12', 'claude:coord', { implementer: 'codex:w9' });
  link(project, 'DH-12', 'DH-11');
  grill('DH-12'); approve('DH-12');
  for (let i = 13; i <= 18; i++) task(project, ['new', `Task ${i}`], { as: 'claude:coord' });
  refine(project, 'DH-14', 'claude:coord');
  refine(project, 'DH-15', 'claude:coord');
  refine(project, 'DH-16', 'claude:coord');
  grill('DH-16', [{ id: 'F1', severity: 'should', text: 'tighten' }]);
  refine(project, 'DH-16', 'claude:coord', { description: 'Changed after the Grill.' });
  refine(project, 'DH-17', 'claude:coord');
  grill('DH-17');
  refine(project, 'DH-18', 'claude:coord');
  grill('DH-18');
  return p;
}
const fresh = () => snapshot('refusals', build);

describe('backlog refusals', () => {
  test('a person who is neither the PO nor a recorded delegate is refused, with or without --decline, and the ledger does not move', () => {
    const { project, remote } = fresh();
    const tip = ledgerTip(remote);
    for (const extra of [[], ['--decline']]) {
      assert.equal(task(project, ['ready', 'DH-1', ...CH, ...extra], { as: 'claude:someone', fail: true }), 'task: claude:someone may not decide DH-1; only the PO (human:robert) or a delegate it recorded may\n');
    }
    assert.equal(ledgerTip(remote), tip);
  });

  test('an approval is refused with each unmet requirement while the task would not be READY, and the ledger does not move', () => {
    const { project, remote } = fresh();
    const tip = ledgerTip(remote);
    assert.equal(task(project, ['ready', 'DH-1', ...CH], { as: 'human:robert', fail: true }), 'task: DH-1 is not READY: no grill receipt\n');
    // DH-16 has two requirements unmet by the approval: its Grill's material finding is open and the task changed after the Grill.
    const two = task(project, ['ready', 'DH-16', ...CH], { as: 'human:robert', fail: true });
    assert.match(two, /^task: DH-16 is not READY: /);
    assert.match(two, /the current version differs from the grilled one and has no recheck/);
    assert.match(two, /unadjudicated material findings: .*#F1/);
    assert.equal(ledgerTip(remote), tip);
  });

  test('the PO, or a delegate the PO recorded, approves a task whose requirements are met, and it becomes READY', () => {
    const { project } = fresh();
    task(project, ['ready', 'DH-17', ...CH], { as: 'human:robert' });
    assert.equal(task(project, ['status', 'DH-17', '--json']).stage, 'READY');
    task(project, ['delegate', '*', '--role', 'po', '--delegate', 'claude:deputy', '--channel', 'chat: you may approve'], { as: 'human:robert' });
    task(project, ['ready', 'DH-18', ...CH], { as: 'claude:deputy' });
    assert.equal(task(project, ['status', 'DH-18', '--json']).stage, 'READY');
  });

  test('a PO decline is recorded whatever the requirements state', () => {
    const { project } = fresh();
    task(project, ['ready', 'DH-15', '--channel', 'chat: no', '--decline'], { as: 'human:robert' });
    assert.deepEqual(task(project, ['history', '--task', 'DH-15', '--json']).history.filter((r) => r.type === 'po-decision').map((r) => r.outcome), ['decline']);
  });

  test('a paused task and a parent task refuse both decisions, a parent naming its children, and write nothing', () => {
    const { project, remote } = fresh();
    const tip = ledgerTip(remote);
    for (const [id, msg] of [
      ['DH-3', 'DH-3 is paused; a PO decision counts only after the task is resumed'],
      ['DH-8', 'DH-8 is a parent task; decide one of its children instead: DH-9, DH-10'],
      ['DH-11', 'DH-11 is a parent task; decide one of its children instead: DH-12'],
    ]) {
      for (const extra of [[], ['--decline']]) assert.equal(task(project, ['ready', id, ...CH, ...extra], { as: 'human:robert', fail: true }), `task: ${msg}\n`, id);
    }
    assert.equal(ledgerTip(remote), tip);
  });

  test('next with nothing to claim exits 1, says so first, and gives one line per unfinished task that starts with its id', () => {
    const { project, remote } = fresh();
    const tip = ledgerTip(remote);
    const res = run(project, ['next'], { as: 'human:robert' });
    assert.equal(res.status, 1);
    const [head, ...lines] = res.stderr.split('\n').filter(Boolean);
    assert.equal(head, 'no task is available for this actor');
    const byId = new Map(lines.map((l) => [l.split(/[ :]/)[0], l]));
    for (const l of lines) assert.match(l, /^DH-\d+[ :]/);
    const expected = {
      'DH-1': 'DH-1 is REFINING, not READY: no grill receipt',
      'DH-2': /^DH-2 is claimed by codex:w2 since /,
      'DH-3': 'DH-3 is paused',
      'DH-4': 'DH-4: dependency DH-1 is REFINING',
      'DH-5': 'DH-5 paths overlap DH-2, claimed by codex:w2',
      'DH-6': 'DH-6: human:robert does not match implementer codex:w9',
      'DH-7': 'DH-7: this task is for agents',
      'DH-8': 'DH-8 is a parent task; claim one of its children: DH-9, DH-10',
      'DH-9': 'DH-9 is REFINING, not READY: no grill receipt',
      'DH-10': 'DH-10 is REFINING, not READY: no grill receipt',
      'DH-11': 'DH-11 is a parent task; claim one of its children: DH-12',
      'DH-12': 'DH-12: human:robert does not match implementer codex:w9',
      'DH-13': /^DH-13 is IDEA, not READY: /,
      'DH-14': 'DH-14 is REFINING, not READY: no grill receipt',
      'DH-15': 'DH-15 is REFINING, not READY: no grill receipt',
      'DH-16': /^DH-16 is REFINING, not READY: the current version differs from the grilled one and has no recheck, and 2 more$/,
      'DH-17': 'DH-17 is REFINING, not READY: no PO approval for the current version',
      'DH-18': 'DH-18 is REFINING, not READY: no PO approval for the current version',
    };
    assert.deepEqual([...byId.keys()].sort(), Object.keys(expected).sort());
    for (const [id, want] of Object.entries(expected)) {
      if (want instanceof RegExp) assert.match(byId.get(id), want, id);
      else assert.equal(byId.get(id), want, id);
    }
    assert.equal(ledgerTip(remote), tip);
  });

  test('next says there is no unfinished task when the only task is finished, and next --parallel gives that reason', () => {
    const { project } = setup(0);
    const md = path.join(tmp(), 'b.md');
    fs.writeFileSync(md, '# B\n\n## DH-1: Old\n\n- **Outcome:** x.\n');
    task(project, ['migrate', md, '--stage', 'DH-1=DONE', '--po', 'human:robert', '--coordinator', 'claude:coord'], { as: 'claude:coord' });
    const res = run(project, ['next'], { as: 'human:robert' });
    assert.equal(res.stderr, 'no task is available for this actor\nno unfinished task\n');
    const par = run(project, ['next', '--parallel', '1']);
    assert.deepEqual([par.status, par.stdout], [0, 'no task qualifies\n']);
  });

  test('next --parallel with a proposal keeps its text and prints the claim hint', () => {
    const { project } = fresh();
    const [line, hint, extra] = task(project, ['next', '--parallel', '2']).trimEnd().split('\n');
    assert.match(line, /^DH-7 Task 7 \(unblocks 0, no priority, \d+\.\dk\)$/);
    assert.equal(hint, 'claim each task under its own --as name: hb task claim <id> --as <host>:<name>');
    assert.equal(extra, undefined);
    // Beside a proposal, skipped keeps the claim check's own text; the id prefix is for claim and the no-task reasons only.
    const json = task(project, ['next', '--parallel', '2', '--json']);
    assert.equal(json.skipped.find((s) => s.id === 'DH-6').reason, 'a pool agent does not match implementer codex:w9');
  });

  test('next --parallel with nothing proposed gives the reason and each line; a task that only missed the cap reads "has no free slot"', () => {
    const { project } = fresh();
    task(project, ['set', 'parallel.max', '1'], { as: 'human:robert' });
    const res = run(project, ['next', '--parallel', '1']);
    assert.equal(res.status, 0, res.stderr);
    const [reason, ...lines] = res.stdout.trim().split('\n');
    assert.equal(reason, 'parallel.max 1 reached; in flight: DH-2');
    assert.ok(lines.includes('DH-7 has no free slot'));
    assert.ok(lines.includes('DH-8 is a parent task; claim one of its children: DH-9, DH-10'));
    assert.ok(lines.includes('DH-11 is a parent task; claim one of its children: DH-12'));
    assert.ok(!res.stdout.includes('claim each task'));
    for (const l of lines) assert.match(l, /^DH-\d+[ :]/);
    const json = task(project, ['next', '--parallel', '1', '--json']);
    assert.deepEqual(json.tasks, []);
    assert.deepEqual(json.skipped.find((s) => s.id === 'DH-7'), { id: 'DH-7', reason: 'no free slot' });
  });

  test('a claim refused for the implementer or for agents names its task', () => {
    const { project } = fresh();
    assert.equal(task(project, ['claim', 'DH-6'], { as: 'human:robert', fail: true }), 'task: DH-6: human:robert does not match implementer codex:w9\n');
    assert.equal(task(project, ['claim', 'DH-7'], { as: 'human:robert', fail: true }), 'task: DH-7: this task is for agents\n');
  });
});

// The predates case and a PO approval by someone else cannot be reached through the command: the stage guard refuses the
// backward move and the approval is refused. So the gate reads them on a ledger built here, as backlog-parents.test.mjs does.
const ID = 'DH-1';
const TASK = renderTask({ id: ID, title: ID, status: 'IDEA', created_date: '2026-01-01', labels: [], dependencies: [], ordinal: 1, po: 'human:robert', owner: 'human:robert', coordinator: 'claude:coord', implementer: 'pool:agents', baseline: 'main', integration: 'main', environment: 'local', permissions: 'none', paths: ['src/dh-1'] },
  { description: 'Do DH-1.', scope: 'The change.', excluded: 'Nothing else.', acceptance: [{ checked: false, text: 'It works' }], dod: [{ checked: false, text: 'Tests pass' }], plan: '1. Build it', questions: '' });
const V = taskVersion(parseTask(TASK));
const actor = (id) => ({ id, kind: id.startsWith('human:') ? 'human' : 'agent', host: id.split(':')[0], session: `s-${id}`, model: 'm' });

// The READY gate of the task on a ledger of receipts, given in order as [type, actor, fields].
function readyGate(list) {
  const files = new Map([[`tasks/${taskFileName(ID, ID)}`, TASK]]);
  const order = new Map();
  list.forEach(([type, who, fields], n) => {
    const name = `receipts/${ID}/${String(n).padStart(4, '0')}-${type}.json`;
    files.set(name, JSON.stringify({ task: ID, type, at: `2026-01-01T00:${String(n).padStart(2, '0')}:00.000Z`, actor: actor(who), role: 'r', harness: { release: 't', scriptHash: 'x' }, ...fields }));
    order.set(name, { index: n, commit: null });
  });
  const d = deriveTask(buildModel(files, order), ID, { repo: null, memo: new Map() });
  return { stage: d.stage, reasons: d.gates.find((g) => g.into === 'READY').reasons.join('; ') };
}

test('a PO approval that predates the last adjudication, or that someone else gave, does not make the task READY', () => {
  const draft = ['draft', 'claude:coord', { taskVersion: V }];
  const grill = ['grill', 'claude:reviewer', { taskVersion: V, findings: [] }];
  const adjudication = ['adjudication', 'claude:coord', { subject: 'task', dispositions: [] }];
  const approve = (who) => ['po-decision', who, { outcome: 'approve', taskVersion: V, channel: 'c' }];
  const early = readyGate([draft, grill, approve('human:robert'), adjudication]);
  assert.equal(early.stage, 'REFINING');
  assert.match(early.reasons, /the PO approval predates the last adjudication/);
  assert.equal(readyGate([draft, grill, approve('human:robert'), adjudication, approve('human:robert')]).stage, 'READY');
  const other = readyGate([draft, grill, adjudication, approve('claude:someone')]);
  assert.equal(other.stage, 'REFINING');
  assert.match(other.reasons, /claude:someone is not the PO \(human:robert\) or a delegate/);
});
