// DH-163: a PO decision is refused, and writes nothing, when the actor, a pause, a parent or the READY requirements forbid
// it; next and next --parallel say why each unfinished task was passed over.
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseTask, renderTask, setField, taskFileName, taskVersion, normativeValues } from '../components/backlog/lib/format.mjs';
import { PARALLEL_DEFAULTS, passedOver } from '../components/backlog/lib/groom.mjs';
import { buildModel, deriveTask } from '../components/backlog/lib/state.mjs';
import { fixtures, git, importCommits, ledgerTip, run, setup, snapshot, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

const CH = ['--channel', 'chat: "Publish READY"'];
const grillBy = (project, id, findings = []) => task(project, ['record', id, 'grill', '--file', writeJsonFile(tmp(), 'g.json', { findings })], { as: 'codex:rev', env: { HB_SESSION: 'r' } });
const approve = (project, id) => task(project, ['ready', id, ...CH], { as: 'human:robert' });
// A refusal exits 1 and says why on stderr; any other status fails the test.
const refused = (project, args, opts) => { const res = run(project, args, opts); assert.equal(res.status, 1, res.stdout + res.stderr); return res.stderr; };
// Edits a task's file before its first refine, so the save that refine makes records the edit in the same commit.
const edit = (project, id, change) => { const file = taskPath(project, id); fs.writeFileSync(file, change(fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n'))); };

// The states the command needs, built once for the file. A state is written straight into origin's ledger with one
// fast-import, the receipts the commands would write, so the fixture costs no write per case.
//   DH-1 REFINING, no Grill, a child of the parent DH-4         DH-2 READY and paused
//   DH-3 READY, its paths overlap the claim on DH-9             DH-5 parent of DH-6
//   DH-6 READY, implementer codex:w9, a child of DH-5           DH-7 REFINING, two requirements unmet by an approval
//   DH-8 READY, depends on DH-1 (REFINING)                      DH-9 READY and claimed by codex:w2, on src/shared
//   DH-10 READY for agents, a path nothing else holds           DH-11 IDEA
const BLANK = { description: '', scope: '', excluded: '', acceptance: [], dod: [], plan: '', questions: '' };
const FILLED = { description: 'Do it.', scope: 'The change.', excluded: 'Everything else.', acceptance: [{ checked: false, text: 'It works' }], dod: [{ checked: false, text: 'Tests pass' }], plan: '1. Build it', questions: '' };
const taskMeta = (id, over = {}) => ({ id, title: `Task ${id.slice(3)}`, status: 'REFINING', created_date: '2026-01-01 00:00', labels: [], dependencies: [], ordinal: Number(id.slice(3)),
  po: 'human:robert', owner: 'human:robert', coordinator: 'claude:coord', implementer: 'pool:agents', baseline: 'main', integration: 'main', environment: 'local', permissions: 'none', paths: [`src/${id.toLowerCase()}`], ...over });
function build() {
  const p = fixtures.tasks(0);
  const files = {};
  let n = 0;
  // A recent `at`, as the commands write it: the claim's 24-hour lease must still run when `next` reads it.
  const base = Date.now();
  const taskFile = (id, over = {}, sections = FILLED) => {
    const text = renderTask(taskMeta(id, over), sections);
    files[`tasks/${taskFileName(id, `Task ${id.slice(3)}`)}`] = text;
    const version = taskVersion(parseTask(text));
    files[`versions/${version}.json`] = JSON.stringify({ version, values: normativeValues(parseTask(text)) });
    return version;
  };
  const receipt = (id, type, actor, fields, role) => {
    const at = new Date(base + n++ * 1000).toISOString();
    const data = { task: id, type, at, actor: { kind: actor.startsWith('human:') ? 'human' : 'agent', id: actor, host: actor.split(':')[0], model: 'unknown', session: actor === 'codex:rev' ? 'r' : 'unknown' }, role, harness: { release: 'unknown', scriptHash: 'test' }, ...fields };
    files[`receipts/${id}/${at.replace(/[-:]/g, '').replace('.', '')}-${type}-${String(n).padStart(6, '0')}.json`] = JSON.stringify(data);
  };
  const ready = (id, over = {}, findings = []) => {
    const version = taskFile(id, over);
    receipt(id, 'draft', 'claude:coord', { taskVersion: version }, 'drafter');
    receipt(id, 'grill', 'codex:rev', { taskVersion: version, findings }, 'reviewer');
    receipt(id, 'po-decision', 'human:robert', { taskVersion: version, outcome: 'approve', channel: 'chat: "Publish READY"' }, 'po');
    return version;
  };
  const d1 = taskFile('DH-1', { parent_task_id: 'DH-4' });
  receipt('DH-1', 'draft', 'claude:coord', { taskVersion: d1 }, 'drafter');
  ready('DH-2', { status: 'READY' });
  receipt('DH-2', 'checkpoint', 'claude:coord', { condition: 'PAUSED', reason: 'hold' }, 'coordinator');
  ready('DH-3', { status: 'READY', paths: ['src/shared/a.mjs'] });
  taskFile('DH-4', { status: 'IDEA' });
  taskFile('DH-5', { status: 'IDEA' });
  ready('DH-6', { status: 'READY', parent_task_id: 'DH-5', implementer: 'codex:w9' });
  ready('DH-8', { status: 'READY', dependencies: ['DH-1'] });
  const grilled7 = taskFile('DH-7');
  receipt('DH-7', 'draft', 'claude:coord', { taskVersion: grilled7 }, 'drafter');
  receipt('DH-7', 'grill', 'codex:rev', { taskVersion: grilled7, findings: [{ id: 'F1', severity: 'blocker', text: 'tighten' }] }, 'reviewer');
  const changed7 = taskFile('DH-7', {}, { ...FILLED, description: 'Changed after the Grill.' });
  receipt('DH-7', 'draft', 'claude:coord', { taskVersion: changed7 }, 'drafter');
  const d9 = ready('DH-9', { status: 'READY', paths: ['src/shared'] });
  receipt('DH-9', 'claim', 'codex:w2', { taskVersion: d9, branch: 'hb/task/DH-9', baseline: 'a'.repeat(40), paths: ['src/shared'] }, 'implementer');
  ready('DH-10', { status: 'READY' });
  // DH-11: a new IDEA task, with its roles and paths still empty.
  files[`tasks/${taskFileName('DH-11', 'Task 11')}`] = renderTask(taskMeta('DH-11', { status: 'IDEA', po: '', owner: '', coordinator: '', implementer: '', environment: '', permissions: '', paths: [] }), BLANK);
  importCommits(p.remote, 'refs/heads/hb/backlog', [{ files, message: 'refusal fixture' }]);
  git(p.project, 'fetch', '-q', 'origin');
  return p;
}
const fresh = () => snapshot('refusals', build);

describe('backlog refusals', () => {
  // The tests that only read or are refused share one copy: none of them writes to the ledger.
  let ro;
  before(() => { ro = fresh(); });

  test('a person who is neither the PO nor a recorded delegate is refused, with or without --decline, and the ledger does not move', () => {
    const { project, remote } = ro;
    const tip = ledgerTip(remote);
    for (const extra of [[], ['--decline']]) {
      assert.equal(refused(project, ['ready', 'DH-1', ...CH, ...extra], { as: 'claude:someone' }), 'task: claude:someone may not decide DH-1; only the PO (human:robert) or a delegate it recorded may\n');
    }
    assert.equal(ledgerTip(remote), tip);
  });

  test('a ready refusal on a task with an empty PO field says how to set it, with or without --decline', () => {
    const { project, remote } = ro;
    const tip = ledgerTip(remote);
    for (const extra of [[], ['--decline']]) {
      const text = refused(project, ['ready', 'DH-11', ...CH, ...extra], { as: 'claude:someone' });
      // The person sets it, as themselves; the agent shows the line and writes no person's name. The other empty fields follow (DH-821).
      assert.ok(text.startsWith("task: claude:someone may not decide DH-11; the PO field is empty: its product owner (by default the agent that set the harness up) sets po in the task file and saves it under its own name: hb task save DH-11 --as <the product owner>; an agent never writes a person's name into a role; the task also still needs:\n"), text);
      assert.match(text, /\n {2}- field po is empty; write e\.g\. po: 'claude:me'\n/);
      assert.match(text, /\n {2}- field paths is empty; write e\.g\. paths: /);
    }
    assert.equal(ledgerTip(remote), tip);
  });

  test('an approval is refused with each unmet requirement while the task would not be READY, and the ledger does not move', () => {
    const { project, remote } = ro;
    const tip = ledgerTip(remote);
    assert.equal(refused(project, ['ready', 'DH-1', ...CH], { as: 'human:robert' }), 'task: DH-1 is not READY: no grill receipt\n');
    // DH-7 has two requirements unmet by the approval: its Grill's material finding is open and the task changed after the Grill.
    const two = refused(project, ['ready', 'DH-7', ...CH], { as: 'human:robert' });
    assert.match(two, /^task: DH-7 is not READY: /);
    assert.match(two, /the current version differs from the grilled one and has no recheck/);
    assert.match(two, /unadjudicated material findings: .*#F1/);
    assert.equal(ledgerTip(remote), tip);
  });

  test('a paused task and a parent task refuse both decisions, a parent naming its children, and write nothing', () => {
    const { project, remote } = ro;
    const tip = ledgerTip(remote);
    for (const [id, msg] of [
      ['DH-2', 'DH-2 is paused; a PO decision counts only after the task is resumed'],
      ['DH-4', 'DH-4 is a parent task; decide one of its children instead: DH-1'],
      ['DH-5', 'DH-5 is a parent task; decide one of its children instead: DH-6'],
    ]) {
      for (const extra of [[], ['--decline']]) assert.equal(refused(project, ['ready', id, ...CH, ...extra], { as: 'human:robert' }), `task: ${msg}\n`, id);
    }
    assert.equal(ledgerTip(remote), tip);
  });

  test('next with nothing to claim exits 1, says so first, and gives one line per unfinished task that starts with its id', () => {
    const { project, remote } = ro;
    const tip = ledgerTip(remote);
    const res = run(project, ['next'], { as: 'human:robert' });
    assert.equal(res.status, 1);
    const [head, ...details] = res.stderr.split('\n').filter(Boolean);
    assert.equal(head, 'no task is available for this actor');
    // The last line points at the state a session reads first; the reasons above it are the per-task lines.
    assert.equal(details.pop(), 'task: hb brief shows the current claims, runs and next steps');
    const lines = details;
    const byId = new Map(lines.map((l) => [l.split(/[ :]/)[0], l]));
    for (const l of lines) assert.match(l, /^DH-\d+[ :]/);
    const expected = {
      'DH-1': 'DH-1 is REFINING, not READY: no grill receipt',
      'DH-2': 'DH-2 is paused',
      'DH-3': 'DH-3 paths overlap DH-9, claimed by codex:w2: src/shared/a.mjs (DH-3) and src/shared (DH-9)',
      'DH-4': 'DH-4 is a parent task; claim one of its children: DH-1',
      'DH-5': 'DH-5 is a parent task; claim one of its children: DH-6',
      'DH-6': 'DH-6: human:robert does not match implementer codex:w9',
      'DH-7': /^DH-7 is REFINING, not READY: the current version differs from the grilled one and has no recheck, and 2 more$/,
      'DH-8': 'DH-8: dependency DH-1 is REFINING',
      'DH-9': /^DH-9 is claimed by codex:w2 since /,
      'DH-10': 'DH-10: this task is for agents',
      'DH-11': /^DH-11 is IDEA, not READY: /,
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
    assert.equal(res.stderr, 'no task is available for this actor\nno unfinished task\ntask: hb brief shows the current claims, runs and next steps\n');
    const par = run(project, ['next', '--parallel', '1']);
    assert.deepEqual([par.status, par.stdout], [0, 'no task qualifies\n']);
  });

  test('next --parallel with a proposal keeps its text and prints the claim hint', () => {
    const { project } = ro;
    const [line, hint, extra] = task(project, ['next', '--parallel', '2']).trimEnd().split('\n');
    assert.match(line, /^DH-10 Task 10 \(unblocks 0, no priority, \d+\.\dk\)$/);
    assert.equal(hint, 'claim each task under its own --as name: hb task claim <id> --as <host>:<name>');
    assert.equal(extra, undefined);
    // Beside a proposal, skipped keeps the claim check's own text; the id prefix is for claim and the no-task reasons only.
    const json = task(project, ['next', '--parallel', '2', '--json']);
    assert.equal(json.skipped.find((s) => s.id === 'DH-6').reason, 'a pool agent does not match implementer codex:w9');
  });

  test('a claim refused for the implementer or for agents names its task', () => {
    const { project } = ro;
    assert.equal(refused(project, ['claim', 'DH-6'], { as: 'human:robert' }), 'task: DH-6: human:robert does not match implementer codex:w9\n');
    assert.equal(refused(project, ['claim', 'DH-10'], { as: 'human:robert' }), 'task: DH-10: this task is for agents\n');
  });

  test('a PO decline is recorded whatever the requirements state; a later approval, once they are met, makes the task READY', () => {
    const { project } = fresh();
    // DH-1 has no Grill: the decline is recorded anyway.
    task(project, ['ready', 'DH-1', '--channel', 'chat: no', '--decline'], { as: 'human:robert' });
    assert.deepEqual(task(project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'po-decision').map((r) => r.outcome), ['decline']);
    grillBy(project, 'DH-1');
    approve(project, 'DH-1');
    assert.equal(task(project, ['status', 'DH-1', '--json']).stage, 'READY');
  });

  test('a delegate the PO recorded approves a task whose requirements are met, and it becomes READY', () => {
    const { project } = fresh();
    grillBy(project, 'DH-1');
    task(project, ['delegate', '*', '--role', 'po', '--delegate', 'claude:deputy', '--channel', 'chat: you may approve'], { as: 'human:robert' });
    task(project, ['ready', 'DH-1', ...CH], { as: 'claude:deputy' });
    assert.equal(task(project, ['status', 'DH-1', '--json']).stage, 'READY');
  });

  test('next --parallel with nothing proposed gives the reason and each line; a task that only missed the cap reads "has no free slot"', () => {
    // DH-9 is claimed (unrelated to the parent DH-5), so at parallel.max 1 the cap is full and DH-10, READY for agents with a
    // free path, is passed over only for the cap. The READY parent DH-5 keeps its claim refusal.
    const { project } = fresh();
    task(project, ['set', 'parallel.max', '1'], { as: 'human:robert' });
    const res = run(project, ['next', '--parallel', '1']);
    assert.equal(res.status, 0, res.stderr);
    const [reason, ...lines] = res.stdout.trim().split('\n');
    assert.equal(reason, 'parallel.max 1 reached; in flight: DH-9');
    assert.ok(lines.includes('DH-10 has no free slot'));
    assert.ok(lines.includes('DH-4 is a parent task; claim one of its children: DH-1'));
    assert.ok(lines.includes('DH-5 is a parent task; claim one of its children: DH-6'));
    assert.ok(!res.stdout.includes('claim each task'));
    for (const l of lines) assert.match(l, /^DH-\d+[ :]/);
    const json = task(project, ['next', '--parallel', '1', '--json']);
    assert.deepEqual(json.tasks, []);
    assert.deepEqual(json.skipped.find((s) => s.id === 'DH-10'), { id: 'DH-10', reason: 'no free slot' });
  });
});

// The reason lines for the states the command fixture does not build: a claim, a dependency, an overlap and an IDEA task.
// They come from the same passedOver that next prints, on a ledger built in memory the way backlog-parents.test.mjs does,
// so no write runs. The command fixture above covers the printed lines.
const actor = (id) => ({ id, kind: id.startsWith('human:') ? 'human' : 'agent', host: id.split(':')[0], session: `s-${id}`, model: 'm' });
const SECTIONS = { description: 'Do it.', scope: 'The change.', excluded: 'Nothing else.', acceptance: [{ checked: false, text: 'It works' }], dod: [{ checked: false, text: 'Tests pass' }], plan: '1. Build it', questions: '' };

// The model of tasks, each { stage, deps, paths, claim, paused }; a stage other than IDEA gets a draft, READY also a Grill and the PO's approval.
function memoryModel(specs) {
  const files = new Map(), order = new Map();
  let n = 0;
  const add = (id, type, who, fields) => {
    const name = `receipts/${id}/${String(n).padStart(4, '0')}-${type}.json`;
    files.set(name, JSON.stringify({ task: id, type, at: `2026-01-01T00:${String(n).padStart(2, '0')}:00.000Z`, actor: actor(who), role: 'r', harness: { release: 't', scriptHash: 'x' }, ...fields }));
    order.set(name, { index: n++, commit: null });
  };
  for (const [id, s] of Object.entries(specs)) {
    const meta = { id, title: id, status: 'IDEA', created_date: '2026-01-01', labels: [], dependencies: s.deps ?? [], ordinal: Number(id.slice(3)), po: 'human:robert', owner: 'human:robert', coordinator: 'claude:coord', implementer: 'pool:agents', baseline: 'main', integration: 'main', environment: 'local', permissions: 'none', paths: s.paths };
    const text = renderTask(meta, SECTIONS);
    files.set(`tasks/${taskFileName(id, id)}`, text);
    const V = taskVersion(parseTask(text));
    if (s.stage !== 'IDEA') add(id, 'draft', 'claude:coord', { taskVersion: V });
    if (s.stage === 'READY' || s.claim) add(id, 'grill', 'claude:reviewer', { taskVersion: V, findings: [] });
    if (s.stage === 'READY') add(id, 'po-decision', 'human:robert', { outcome: 'approve', taskVersion: V, channel: 'c' });
    if (s.claim) add(id, 'claim', s.claim, { taskVersion: V, branch: `hb/task/${id}`, baseline: 'abc', paths: s.paths });
    if (s.paused) add(id, 'checkpoint', 'claude:coord', { condition: 'PAUSED', reason: 'hold' });
  }
  const model = buildModel(files, order);
  const memo = new Map();
  model.derived = (id) => deriveTask(model, id, { repo: null, memo });
  return model;
}

test('next names why each unfinished task was passed over, for a claim, a dependency, an overlap and an IDEA task', () => {
  const model = memoryModel({
    'DH-1': { stage: 'REFINING', paths: ['src/dh-1'] },
    'DH-2': { stage: 'READY', paths: ['src/shared'], claim: 'codex:w2' },
    'DH-4': { stage: 'READY', deps: ['DH-1'], paths: ['src/dh-4'] },
    'DH-5': { stage: 'READY', paths: ['src/shared/a.mjs'] },
    'DH-10': { stage: 'IDEA', paths: ['src/dh-10'] },
  });
  const lines = new Map(passedOver(model, actor('human:robert'), PARALLEL_DEFAULTS.exclusive).map((l) => [l.id, l.reason]));
  assert.equal(lines.get('DH-1'), 'DH-1 is REFINING, not READY: no grill receipt');
  assert.match(lines.get('DH-2'), /^DH-2 is claimed by codex:w2 since /);
  assert.equal(lines.get('DH-4'), 'DH-4: dependency DH-1 is REFINING');
  assert.equal(lines.get('DH-5'), 'DH-5 paths overlap DH-2, claimed by codex:w2: src/shared/a.mjs (DH-5) and src/shared (DH-2)');
  assert.equal(lines.get('DH-10'), 'DH-10 is IDEA, not READY: no grill receipt');
  assert.equal(lines.size, 5);
});

// migrate cannot reach VERIFY (a legacy VERIFY derives READY), so the stage is set on the model: the same READY task
// gets a line, and at VERIFY it gets none.
test('a task at VERIFY or later gets no line from passedOver', () => {
  const model = memoryModel({ 'DH-1': { stage: 'READY', paths: ['src/dh-1'] } });
  assert.deepEqual(passedOver(model, actor('human:robert'), PARALLEL_DEFAULTS.exclusive).map((l) => l.id), ['DH-1']);
  const derived = model.derived;
  model.derived = (id) => ({ ...derived(id), stage: 'VERIFY' });
  assert.deepEqual(passedOver(model, actor('human:robert'), PARALLEL_DEFAULTS.exclusive), []);
});

// The predates case and a PO approval by someone else cannot be reached through the command: the stage guard refuses the
// backward move and the approval is refused. So the gate reads them on a ledger built here, as backlog-parents.test.mjs does.
const ID = 'DH-1';
const TASK = renderTask({ id: ID, title: ID, status: 'IDEA', created_date: '2026-01-01', labels: [], dependencies: [], ordinal: 1, po: 'human:robert', owner: 'human:robert', coordinator: 'claude:coord', implementer: 'pool:agents', baseline: 'main', integration: 'main', environment: 'local', permissions: 'none', paths: ['src/dh-1'] }, SECTIONS);
const V = taskVersion(parseTask(TASK));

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
