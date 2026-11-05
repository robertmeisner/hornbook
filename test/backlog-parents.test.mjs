// DH-44: a task with children is a parent. Its stage follows its children, it is never claimed and it is not work.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseTask, renderTask, taskVersion } from '../components/backlog/lib/format.mjs';
import { BUILTIN, leaseOf } from '../components/backlog/lib/groom.mjs';
import { buildModel, countedReceipts, deriveTask } from '../components/backlog/lib/state.mjs';
import { advance, git, link, makeProject, makeReady, refine, run, snapshot, task, taskPath } from './backlog-helpers.mjs';

// --- derivation and groom rules on in-memory ledgers ---

const at = (n) => new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString();
const actor = (id) => ({ id, kind: id.startsWith('human:') ? 'human' : 'agent', host: id.split(':')[0], session: `s-${id}`, model: 'm' });
const ROLES = { po: 'human:robert', owner: 'human:robert', coordinator: 'claude:coord', implementer: 'pool:agents', baseline: 'main', integration: 'main', environment: 'local', permissions: 'none' };

// Each spec { id, stage, parent, deps, acceptance, claim } becomes a task file plus the receipts that give it `stage`
// (IDEA, REFINING, READY or DONE) as a leaf; `claim` adds a claim by that actor.
function ledger(specs) {
  const files = new Map(), order = new Map();
  let n = 0;
  const add = (task, type, who, fields) => {
    const name = `receipts/${task}/${String(n).padStart(4, '0')}-${type}.json`;
    files.set(name, JSON.stringify({ task, type, at: at(n), actor: actor(who), role: 'r', harness: { release: 't', scriptHash: 'x' }, ...fields }));
    order.set(name, { index: n++, commit: null });
  };
  specs.forEach((s, i) => {
    const meta = { id: s.id, ...(s.parent ? { parent_task_id: s.parent } : {}), title: s.id, status: s.stage ?? 'IDEA', created_date: '2026-01-01', labels: [], dependencies: s.deps ?? [], ordinal: i + 1, ...ROLES, paths: [`src/${s.id}`] };
    const text = renderTask(meta, { description: `Do ${s.id}.`, scope: 'The change.', excluded: 'Nothing else.', acceptance: (s.acceptance ?? ['It works']).map((t) => ({ checked: false, text: t })),
      dod: [{ checked: false, text: 'Tests pass' }], plan: '1. Build it' });
    files.set(`tasks/${s.id}.md`, text);
    const V = taskVersion(parseTask(text));
    if (s.stage === 'DONE') add(s.id, 'migrated', 'claude:coord', { legacyStage: 'DONE', history: 'x', taskVersion: V });
    if (s.stage === 'REFINING' || s.stage === 'READY') add(s.id, 'draft', 'claude:coord', { taskVersion: V });
    if (s.stage === 'READY') {
      add(s.id, 'grill', 'claude:reviewer', { taskVersion: V, findings: [] });
      add(s.id, 'po-decision', 'human:robert', { outcome: 'approve', taskVersion: V, channel: 'c' });
    }
    if (s.claim) add(s.id, 'claim', s.claim, { taskVersion: V, branch: `hb/task/${s.id}`, baseline: 'abc', paths: [] });
  });
  const model = buildModel(files, order);
  const memo = new Map();
  model.now = at(60);
  model.derived = (id) => deriveTask(model, id, { repo: null, memo });
  model.lease = (id) => { const { valid, legacy } = countedReceipts(model, id); return leaseOf(model.receipts.get(id) ?? [], valid, legacy, model.hb, model.now); };
  return model;
}

const rule = (id) => BUILTIN.find((r) => r.id === id);
const findings = (model, id, ruleId) => rule(ruleId).check(model.tasks.get(id), model, {});
const reasons = (d, into) => d.gates.find((g) => g.into === into)?.reasons ?? [];
const PARENT_FIELDS = ['id', 'stage', 'condition', 'version', 'gates', 'claim', 'released', 'superseded', 'ignored', 'batchBaseline', 'reviewedHead', 'inputs', 'open', 'parent', 'children'];

describe('parent derivation', () => {
  test('a parent has the earliest stage of its children; its own receipts and dependencies do not move it (AC 1, 2)', () => {
    // DH-1 is READY by its own receipts and depends on DH-4, which is not DONE.
    const specs = [{ id: 'DH-1', stage: 'READY', deps: ['DH-4'] }, { id: 'DH-2', stage: 'REFINING', parent: 'DH-1' }, { id: 'DH-3', stage: 'READY', parent: 'DH-1' }, { id: 'DH-4' }];
    const asLeaf = ledger(specs.map(({ parent, ...s }) => s)).derived('DH-1');
    assert.equal(asLeaf.stage, 'READY');
    assert.ok(reasons(asLeaf, 'IMPLEMENTING').includes('dependency DH-4 is IDEA'));

    const model = ledger(specs);
    const p = model.derived('DH-1');
    assert.deepEqual(Object.keys(p), PARENT_FIELDS);
    assert.deepEqual({ ...p, version: null }, {
      id: 'DH-1', stage: 'REFINING', condition: null, version: null, gates: [], claim: null, released: null, superseded: [], ignored: [],
      batchBaseline: null, reviewedHead: null, inputs: {}, open: { task: [], code: [] }, parent: null,
      children: [{ id: 'DH-2', stage: 'REFINING' }, { id: 'DH-3', stage: 'READY' }],
    });
    const child = model.derived('DH-2');
    assert.equal(child.parent, 'DH-1');
    assert.deepEqual(child.children, []);
    assert.equal(model.derived('DH-4').parent, null);
  });

  test('a grandparent follows its only child, a parent (AC 3)', () => {
    for (const [stage, expected] of [['REFINING', 'REFINING'], ['READY', 'READY']]) {
      const model = ledger([{ id: 'DH-1' }, { id: 'DH-2', parent: 'DH-1' }, { id: 'DH-3', stage: 'READY', parent: 'DH-2' }, { id: 'DH-4', stage, parent: 'DH-2' }]);
      assert.equal(model.derived('DH-2').stage, expected);
      assert.deepEqual(model.derived('DH-1').children, [{ id: 'DH-2', stage: expected }]);
      assert.equal(model.derived('DH-1').stage, expected);
    }
    const done = ledger([{ id: 'DH-1' }, { id: 'DH-2', parent: 'DH-1' }, { id: 'DH-3', stage: 'DONE', parent: 'DH-2' }]);
    assert.equal(done.derived('DH-1').stage, 'DONE');
  });

  test('links to missing tasks, parent loops and links into a loop are ignored and reported (AC 7)', () => {
    const model = ledger([
      { id: 'DH-1', parent: 'DH-99' }, { id: 'DH-2', parent: 'DH-2' },
      { id: 'DH-3', stage: 'REFINING', parent: 'DH-4' }, { id: 'DH-4', parent: 'DH-3' },
      { id: 'DH-5', parent: 'DH-6' }, { id: 'DH-6', parent: 'DH-7' }, { id: 'DH-7', parent: 'DH-5' },
      { id: 'DH-8', stage: 'READY', parent: 'DH-3' },
    ]);
    const own = { 'DH-3': 'REFINING', 'DH-4': 'IDEA', 'DH-8': 'READY' };
    for (const id of model.tasks.keys()) {
      const d = model.derived(id);
      assert.deepEqual([d.parent, d.children, d.gates.length > 0], [null, [], true], id);
      assert.equal(d.stage, own[id] ?? 'IDEA', id);
    }
    const all = [...model.tasks.keys()].flatMap((id) => findings(model, id, 'parent-link').map((m) => `${id}: ${m}`));
    assert.deepEqual(all, [
      'DH-1: parent DH-99 does not exist',
      'DH-2: parent cycle: DH-2 -> DH-2',
      'DH-3: parent cycle: DH-3 -> DH-4 -> DH-3',
      'DH-4: parent cycle: DH-4 -> DH-3 -> DH-4',
      'DH-5: parent cycle: DH-5 -> DH-6 -> DH-7 -> DH-5',
      'DH-6: parent cycle: DH-6 -> DH-7 -> DH-5 -> DH-6',
      'DH-7: parent cycle: DH-7 -> DH-5 -> DH-6 -> DH-7',
      'DH-8: parent DH-3 is in a parent cycle; the link is ignored',
    ]);
  });

  test('a dependency that loops through parent links is a cycle, whatever task derivation starts from (AC 8)', () => {
    // DH-2 depends on its parent; DH-3 depends on DH-4, which depends on their parent.
    const specs = [{ id: 'DH-1' }, { id: 'DH-2', stage: 'READY', parent: 'DH-1', deps: ['DH-1'] }, { id: 'DH-3', stage: 'READY', parent: 'DH-1', deps: ['DH-4'] }, { id: 'DH-4', stage: 'REFINING', deps: ['DH-1'] }];
    const model = ledger(specs);
    assert.ok(reasons(model.derived('DH-2'), 'IMPLEMENTING').includes('dependency DH-1 is in a cycle'));
    assert.ok(reasons(model.derived('DH-3'), 'IMPLEMENTING').includes('dependency DH-4 is in a cycle'));
    assert.deepEqual(findings(model, 'DH-2', 'parent-link'), ['dependency DH-1 forms a loop with parent links (DH-1, DH-2, DH-3, DH-4); it is treated as a cycle']);
    assert.deepEqual(findings(model, 'DH-3', 'parent-link'), ['dependency DH-4 forms a loop with parent links (DH-1, DH-2, DH-3, DH-4); it is treated as a cycle']);
    const ids = [...model.tasks.keys()];
    const stages = ids.map((start) => {
      const memo = new Map();
      deriveTask(model, start, { repo: null, memo });
      return ids.map((id) => {
        const d = deriveTask(model, id, { repo: null, memo });
        assert.equal(d.cycle, undefined, `${id} from ${start}`);
        return `${id} ${d.stage}`;
      });
    });
    for (const s of stages) assert.deepEqual(s, ['DH-1 READY', 'DH-2 READY', 'DH-3 READY', 'DH-4 REFINING']);
  });

  test('parent-coverage and parent-link name what a split may lose (AC 11)', () => {
    const coverage = (acceptance) => findings(ledger([{ id: 'DH-1', acceptance }, { id: 'DH-2', parent: 'DH-1' }, { id: 'DH-3' }]), 'DH-1', 'parent-coverage');
    assert.deepEqual(coverage([]), ['no acceptance criteria: list each promise as a criterion naming the child that delivers it']);
    const long = `Model tiers per node, which no child of this task delivers yet, ${'x'.repeat(40)}`;
    assert.deepEqual(coverage(['DH-2 ships the guard', long, 'DH-20 or DH-3 or XDH-2 ship it']), [`criterion #2 names no child: ${long.slice(0, 80)}`, 'criterion #3 names no child: DH-20 or DH-3 or XDH-2 ship it']);
    assert.deepEqual(coverage(['DH-2 ships the guard', 'the rest (DH-2)']), []);
    // A leaf has no coverage findings.
    assert.deepEqual(findings(ledger([{ id: 'DH-1', acceptance: [] }]), 'DH-1', 'parent-coverage'), []);

    const model = ledger([{ id: 'DH-1', stage: 'READY', deps: ['DH-3'], claim: 'codex:w1' }, { id: 'DH-2', parent: 'DH-1' }, { id: 'DH-3' }]);
    assert.equal(model.derived('DH-1').claim, null);
    assert.deepEqual(findings(model, 'DH-1', 'parent-link'), [
      'dependencies of a parent are ignored; move them to its children: DH-3',
      'claimed by codex:w1 before it became a parent; release the claim',
    ]);
  });
});

// --- commands on a real ledger ---

const COORD = 'claude:coord';
const ok = (res) => { assert.equal(res.status, 0, `${res.stderr}${res.stdout}`); return res; };
const status = (p, id, args = ['--json']) => task(p, ['status', id, ...args]);
// The status copy in the task's file on the remote ledger.
const ledgerStatus = ({ project, remote }, id) => git(remote, 'show', `hb/backlog:tasks/${path.basename(taskPath(project, id))}`).match(/^status: (\S+)$/m)[1];
const drafts = (p, id) => task(p, ['history', '--task', id, '--json']).history.filter((r) => r.type === 'draft').length;

// DH-1 is the parent of DH-2 (DONE, migrated) and DH-3 (READY); DH-4 (DONE) is a separate leaf.
const family = () => snapshot('family', () => {
  const p = makeProject();
  task(p.project, ['init', '--prefix', 'DH'], { as: COORD });
  const file = path.join(p.root, 'legacy.md');
  fs.writeFileSync(file, '## DH-1: Parent\n\n## DH-2: Child one\n\n## DH-3: Child two\n\n## DH-4: Other\n');
  task(p.project, ['migrate', file, '--stage', 'DH-1=REFINING', '--stage', 'DH-2=DONE', '--stage', 'DH-3=REFINING', '--stage', 'DH-4=DONE', '--po', 'human:robert', '--coordinator', COORD], { as: COORD });
  refine(p.project, 'DH-3', COORD);
  for (const id of ['DH-2', 'DH-3']) ok(link(p.project, id, 'DH-1'));
  makeReady(p.project, 'DH-3');
  return p;
});
// The same with DH-3 taken to DONE, so DH-1 is DONE.
const done = () => snapshot('done', () => {
  const p = family();
  task(p.project, ['claim', 'DH-3'], { as: 'codex:w1' });
  advance(p.project, 'DH-3', 'DONE');
  return p;
});

describe('parent commands', () => {
  test('status shows the parent and child links (AC 1)', () => {
    const { project } = family();
    const p = status(project, 'DH-1');
    assert.deepEqual(Object.keys(p), ['ledger', 'now', ...PARENT_FIELDS, 'lease']);
    assert.deepEqual([p.stage, p.parent, p.children, p.gates, p.claim, p.superseded, p.inputs, p.open, Array.isArray(p.ignored), 'cycle' in p],
      ['READY', null, [{ id: 'DH-2', stage: 'DONE' }, { id: 'DH-3', stage: 'READY' }], [], null, [], {}, { task: [], code: [] }, true, false]);
    const c = status(project, 'DH-3');
    assert.deepEqual([c.parent, c.children], ['DH-1', []]);
    assert.match(status(project, 'DH-1', []), /^DH-1 READY\nparent of DH-2 DONE, DH-3 READY; its stage follows its children\n/);
    assert.match(task(project, ['show', 'DH-3']), /\nDH-3 READY\nchild of DH-1\n/);
  });

  test('a parent is never claimed: claim refuses it, next takes a child, who lists no parent (AC 6)', () => {
    const { project } = family();
    assert.match(task(project, ['claim', 'DH-1'], { as: 'codex:w1', fail: true }), /DH-1 is a parent task; claim one of its children: DH-2, DH-3/);
    assert.equal(task(project, ['next'], { as: 'codex:w1' }).trim(), 'codex:w1 claimed DH-3');
    assert.deepEqual(task(project, ['who', '--json']).claims.map((c) => c.task), ['DH-3']);
  });

  test('linking and unlinking a READY task keeps its version and stage (AC 5)', () => {
    const { project } = family();
    const before = status(project, 'DH-3');
    const n = drafts(project, 'DH-3');
    ok(link(project, 'DH-3', null));
    assert.deepEqual([status(project, 'DH-3').version, status(project, 'DH-3').stage], [before.version, 'READY']);
    assert.match(ok(link(project, 'DH-3', 'DH-1')).stderr, /note: DH-1 moved from DONE to READY \(children changed\)/);
    assert.deepEqual([status(project, 'DH-3').version, status(project, 'DH-3').stage, drafts(project, 'DH-3')], [before.version, 'READY', n]);
  });

  test('a grandparent follows its child and list shows the tree (AC 3, 9)', () => {
    const { project } = family();
    assert.match(ok(link(project, 'DH-1', 'DH-4')).stderr, /note: DH-4 moved from DONE to READY \(children changed\)/);
    const lines = task(project, ['list']).trimEnd().split('\n');
    assert.equal(lines.length, 4);
    assert.match(lines[0], /^DH-4 +READY .*\(parent, 0\/1 children DONE\)$/);
    assert.match(lines[1], /^ {2}DH-1 +READY .*\(parent, 1\/2 children DONE\)$/);
    assert.match(lines[2], /^ {4}DH-2 +DONE +Child one$/);
    assert.match(lines[3], /^ {4}DH-3 +READY +Child two$/);
    assert.deepEqual(task(project, ['list', '--status', 'READY', '--json']).tasks.map((r) => r.id), ['DH-3']);
    assert.deepEqual(task(project, ['list', '--json']).tasks.map((r) => [r.id, r.parent, r.children]),
      [['DH-4', null, ['DH-1']], ['DH-1', 'DH-4', ['DH-2', 'DH-3']], ['DH-2', 'DH-1', []], ['DH-3', 'DH-1', []]]);
  });

  test('save writes only an out-of-date status copy of an unchanged file (AC 12)', () => {
    const p = family();
    const dir = path.join(p.project, 'backlog');
    const file = taskPath(p.project, 'DH-1');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^status: .*$/m, 'status: IDEA'));
    git(dir, 'commit', '-qam', 'an older release left the status copy behind');
    git(dir, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/backlog');
    const before = status(p.project, 'DH-1');
    const n = drafts(p.project, 'DH-1');
    assert.equal(ledgerStatus(p, 'DH-1'), 'IDEA');
    assert.equal(task(p.project, ['save', 'DH-1'], { as: COORD }).trim(), 'saved DH-1');
    assert.equal(ledgerStatus(p, 'DH-1'), 'READY');
    assert.deepEqual([status(p.project, 'DH-1').version, drafts(p.project, 'DH-1')], [before.version, n]);
    assert.equal(task(p.project, ['save', 'DH-1'], { as: COORD }).trim(), 'DH-1 unchanged');
  });

  test('groom skips leaf rules on parents and reports a claim kept from before the split (AC 11, 4, 6)', () => {
    const { project } = family();
    task(project, ['claim', 'DH-3'], { as: 'codex:w1' });
    task(project, ['new', 'Grandchild'], { as: COORD });
    const notes = ok(link(project, 'DH-5', 'DH-3')).stderr;
    assert.match(notes, /note: DH-3 moved from IMPLEMENTING to IDEA \(children changed\)/);
    assert.match(notes, /note: DH-1 moved from IMPLEMENTING to IDEA \(child reopened\)/);
    // DH-1, migrated, has empty sections; an open material question is added to it.
    const file = taskPath(project, 'DH-1');
    const t = parseTask(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, renderTask(t.meta, { ...t.sections, questions: '- [ ] material: which child owns the guard?' }));
    task(project, ['save', 'DH-1'], { as: COORD });
    const groom = () => task(project, ['groom', 'DH-1', 'DH-3', '--json', '--now', '2030-01-01T00:00:00Z']).findings;
    const found = groom();
    const leafOnly = ['missing-ready-items', 'material-questions', 'stale', 'blocked-without-next', 'oversized', 'overlap', 'ready-invalidated', 'unadjudicated-findings', 'expired-lease', 'superseded-claim', 'claim-without-activity'];
    assert.deepEqual(found.filter((f) => leafOnly.includes(f.rule)), []);
    assert.ok(found.some((f) => f.task === 'DH-1' && f.rule === 'parent-coverage' && f.message.startsWith('no acceptance criteria')));
    const claimed = { task: 'DH-3', rule: 'parent-link', message: 'claimed by codex:w1 before it became a parent; release the claim' };
    assert.ok(found.some((f) => JSON.stringify(f) === JSON.stringify(claimed)));
    assert.deepEqual(task(project, ['who', '--json']).claims, []);
    task(project, ['release', 'DH-3', '--reason', 'split'], { as: 'codex:w1' });
    assert.ok(!groom().some((f) => f.rule === 'parent-link' && f.task === 'DH-3'));
  });

  test('a parent\'s status copy follows a child moved back by its dependency (AC 2, 4)', () => {
    // DH-5, a claimed child of DH-2, depends on DH-4 (DONE); rejecting DH-4 moves DH-5, DH-2 and DH-1 back to READY.
    const p = family();
    task(p.project, ['new', 'Dependent child'], { as: COORD });
    refine(p.project, 'DH-5', COORD, { dependencies: '[DH-4]' });
    makeReady(p.project, 'DH-5');
    task(p.project, ['claim', 'DH-5'], { as: 'codex:w1' });
    ok(link(p.project, 'DH-5', 'DH-2'));
    assert.deepEqual(['DH-5', 'DH-2', 'DH-1'].map((id) => ledgerStatus(p, id)), ['IMPLEMENTING', 'IMPLEMENTING', 'READY']);
    const res = ok(run(p.project, ['reject', 'DH-4', '--to', 'IMPLEMENTING', '--reason', 'no', '--channel', 'c'], { as: 'human:robert' }));
    assert.match(res.stderr, /note: DH-2 moved from IMPLEMENTING to READY \(child reopened\)/);
    for (const id of ['DH-5', 'DH-2', 'DH-1']) assert.deepEqual([id, ledgerStatus(p, id)], [id, status(p.project, id).stage]);
    assert.equal(ledgerStatus(p, 'DH-2'), 'READY');
  });

  test('a parent is DONE once every child is, and its status copy follows (AC 2)', () => {
    const p = done();
    assert.equal(status(p.project, 'DH-1').stage, 'DONE');
    assert.equal(ledgerStatus(p, 'DH-1'), 'DONE');
  });

  test('a new child reopens a DONE parent (AC 4)', () => {
    const p = done();
    task(p.project, ['new', 'Late child'], { as: COORD });
    assert.match(ok(link(p.project, 'DH-5', 'DH-1')).stderr, /note: DH-1 moved from DONE to IDEA \(children changed\)/);
    assert.equal(status(p.project, 'DH-1').stage, 'IDEA');
    assert.equal(ledgerStatus(p, 'DH-1'), 'IDEA');
  });

  test('an owner reject of a DONE child reopens its DONE parent (AC 4)', () => {
    const p = done();
    const res = ok(run(p.project, ['reject', 'DH-2', '--to', 'IMPLEMENTING', '--reason', 'no', '--channel', 'c'], { as: 'human:robert' }));
    assert.match(res.stderr, /note: DH-2 moved from DONE to READY \(owner reject\)/);
    assert.match(res.stderr, /note: DH-1 moved from DONE to READY \(child reopened\)/);
    assert.equal(ledgerStatus(p, 'DH-1'), 'READY');
  });
});
