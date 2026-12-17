// DH-44: a task with children is a parent. Its stage follows its children, it is never claimed and it is not work.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseTask, renderTask, setField, taskFileName, taskVersion } from '../components/backlog/lib/format.mjs';
import { BUILTIN, leaseOf } from '../components/backlog/lib/groom.mjs';
import { buildModel, countedReceipts, deriveTask } from '../components/backlog/lib/state.mjs';
import { advance, git, link, makeProject, run, snapshot, task, taskPath } from './backlog-helpers.mjs';

// --- derivation and groom rules on in-memory ledgers ---

const at = (n) => new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString();
const actor = (id) => ({ id, kind: id.startsWith('human:') ? 'human' : 'agent', host: id.split(':')[0], session: `s-${id}`, model: 'm' });
const ROLES = { po: 'human:robert', owner: 'human:robert', coordinator: 'claude:coord', implementer: 'pool:agents', baseline: 'main', integration: 'main', environment: 'local', permissions: 'none' };

// Each spec { id, title, stage, parent, deps, acceptance, questions, empty, claim, verified } becomes a task file plus the
// receipts that give it `stage` (IDEA, REFINING, READY or DONE) as a leaf; `empty` leaves the normative sections empty,
// `claim` adds a claim by that actor and `verified: { base, head }` a review and a verify of base..head, integrated as head.
// Returns the ledger files and their receipt order.
function ledgerFiles(specs) {
  const files = new Map(), order = new Map();
  let n = 0;
  const add = (task, type, who, fields) => {
    const name = `receipts/${task}/${String(n).padStart(4, '0')}-${type}.json`;
    files.set(name, JSON.stringify({ task, type, at: at(n), actor: actor(who), role: 'r', harness: { release: 't', scriptHash: 'x' }, ...fields }));
    order.set(name, { index: n++, commit: null });
  };
  specs.forEach((s, i) => {
    const title = s.title ?? s.id;
    const meta = { id: s.id, ...(s.parent ? { parent_task_id: s.parent } : {}), title, status: s.stage ?? 'IDEA', created_date: '2026-01-01', labels: [], dependencies: s.deps ?? [], ordinal: i + 1, ...ROLES, paths: [`src/${s.id}`] };
    const text = renderTask(meta, s.empty ? { questions: s.questions ?? '' } : { description: `Do ${s.id}.`, scope: 'The change.', excluded: 'Nothing else.', acceptance: (s.acceptance ?? ['It works']).map((t) => ({ checked: false, text: t })),
      dod: [{ checked: false, text: 'Tests pass' }], plan: '1. Build it', questions: s.questions ?? '' });
    files.set(`tasks/${taskFileName(s.id, title)}`, text);
    const V = taskVersion(parseTask(text));
    if (s.stage === 'DONE') add(s.id, 'migrated', 'claude:coord', { legacyStage: 'DONE', history: 'x', taskVersion: V });
    if (s.stage === 'REFINING' || s.stage === 'READY') add(s.id, 'draft', 'claude:coord', { taskVersion: V });
    if (s.stage === 'READY') {
      add(s.id, 'grill', 'claude:reviewer', { taskVersion: V, findings: [] });
      add(s.id, 'po-decision', 'human:robert', { outcome: 'approve', taskVersion: V, channel: 'c' });
    }
    if (s.claim) add(s.id, 'claim', s.claim, { taskVersion: V, branch: `hb/task/${s.id}`, baseline: s.verified?.base ?? 'abc', paths: [] });
    if (s.verified) {
      const { base, head } = s.verified;
      add(s.id, 'review', 'claude:reviewer', { base, head, findings: [] });
      add(s.id, 'verify', 'claude:coord', { integrated: head, integration: 'main', range: { base, head }, reviewedHead: head, checks: [{ name: 'test', exitCode: 0 }] });
    }
  });
  return { files, order };
}

function ledger(specs) {
  const { files, order } = ledgerFiles(specs);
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
      batchBaseline: null, reviewedHead: null, inputs: {}, open: { task: [], code: [], owed: [] }, parent: null,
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
// Reads skip the fetch: each test's clone is the only writer of its ledger.
const read = (p, args) => task(p, [...args, '--no-fetch']);
const status = (p, id, args = ['--json']) => read(p, ['status', id, ...args]);
// The status copy in the task's file on the remote ledger.
const ledgerStatus = ({ project, remote }, id) => git(remote, 'show', `hb/backlog:tasks/${path.basename(taskPath(project, id))}`).match(/^status: (\S+)$/m)[1];
const drafts = (p, id) => read(p, ['history', '--task', id, '--json']).history.filter((r) => r.type === 'draft').length;

// One ledger commit, built from the same receipts as the in-memory ledgers, with every status copy equal to its stage:
// DH-1 (empty sections, an open material question, claimed by codex:w1 before its split) is the parent of DH-2 (DONE)
// and DH-3 (READY); DH-4 is a DONE leaf; DH-5 is the DONE parent of DH-6; DH-7 is an unlinked IDEA task; DH-9 is the
// parent of DH-10, the parent of DH-8, which depends on DH-6 and is claimed by codex:w1, so all three are IMPLEMENTING;
// DH-11 is the parent of DH-12, verified on main and waiting for its owner acceptance, and of DH-13 (DONE).
const specs = (base, head) => [
  { id: 'DH-1', title: 'Parent', empty: true, questions: '- [ ] material: which child owns the guard?', claim: 'codex:w1' },
  { id: 'DH-2', title: 'Child one', stage: 'DONE', parent: 'DH-1' },
  { id: 'DH-3', title: 'Child two', stage: 'READY', parent: 'DH-1' },
  { id: 'DH-4', title: 'Other', stage: 'DONE' },
  { id: 'DH-5', title: 'Done parent', stage: 'DONE' },
  { id: 'DH-6', title: 'Done child', stage: 'DONE', parent: 'DH-5' },
  { id: 'DH-7', title: 'Late child' },
  { id: 'DH-8', title: 'Dependent child', stage: 'READY', parent: 'DH-10', deps: ['DH-6'], claim: 'codex:w1' },
  { id: 'DH-9', title: 'Grandparent' },
  { id: 'DH-10', title: 'Middle parent', parent: 'DH-9' },
  { id: 'DH-11', title: 'Closing parent' },
  { id: 'DH-12', title: 'Verified child', stage: 'READY', parent: 'DH-11', claim: 'codex:w1', verified: { base, head } },
  { id: 'DH-13', title: 'Closed child', stage: 'DONE', parent: 'DH-11' },
];
const family = () => snapshot('family', () => {
  const p = makeProject();
  // DH-12's work: one commit on main and on its task branch.
  const base = git(p.project, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(p.project, 'app.txt'), 'v2\n');
  git(p.project, 'commit', '-qam', 'DH-12');
  const head = git(p.project, 'rev-parse', 'HEAD');
  git(p.project, 'push', '-q', 'origin', 'HEAD:refs/heads/main', 'HEAD:refs/heads/hb/task/DH-12');
  const { files, order } = ledgerFiles(specs(base, head));
  const model = buildModel(files, order);
  model.refs = new Map([['refs/remotes/origin/hb/task/DH-12', head], ['refs/remotes/origin/main', head]]);
  const src = path.join(p.root, 'ledger-src');
  for (const [f, c] of files) {
    const id = f.startsWith('tasks/') ? parseTask(c).meta.id : null;
    fs.mkdirSync(path.join(src, path.dirname(f)), { recursive: true });
    fs.writeFileSync(path.join(src, f), id ? setField(c, 'status', deriveTask(model, id, { repo: p.project }).stage) : c);
  }
  fs.writeFileSync(path.join(src, 'config.yml'), 'task_prefix: DH\n');
  fs.writeFileSync(path.join(src, 'hb.json'), `${JSON.stringify({ leaseHours: 24, staleDays: 14, maxCriteria: 15, maxPlanSteps: 20, maxRunChars: 20000 })}\n`);
  git(p.root, 'init', '-q', src);
  git(src, 'add', '-A');
  git(src, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'fixture ledger');
  git(src, 'push', '-q', p.remote, 'HEAD:refs/heads/hb/backlog');
  fs.rmSync(src, { recursive: true, force: true });
  task(p.project, ['init'], { as: COORD });
  return p;
});

describe('parent commands', () => {
  test('status and show give the parent and child links; a parent is never claimed (AC 1, 6)', () => {
    const { project } = family();
    const p = status(project, 'DH-1');
    assert.deepEqual(Object.keys(p), ['ledger', 'now', ...PARENT_FIELDS, 'priority', 'fastLaneProposal', 'dependencyWaits', 'lease', 'actionable', 'admission', 'parallelMax', 'goalFit', 'goalFitRecorded']);
    assert.equal(p.fastLaneProposal, null);
    // A parent's own dependencies are ignored, so it waits for none (DH-1307).
    assert.deepEqual(p.dependencyWaits, []);
    assert.deepEqual([p.stage, p.parent, p.children, p.gates, p.claim, p.superseded, p.inputs, p.open, Array.isArray(p.ignored), 'cycle' in p],
      ['READY', null, [{ id: 'DH-2', stage: 'DONE' }, { id: 'DH-3', stage: 'READY' }], [], null, [], {}, { task: [], code: [], owed: [] }, true, false]);
    const c = status(project, 'DH-3');
    assert.deepEqual([c.parent, c.children], ['DH-1', []]);
    assert.match(status(project, 'DH-1', []), /^DH-1 READY\npriority: none\nparent of DH-2 DONE, DH-3 READY; its stage follows its children\n/);
    assert.match(read(project, ['show', 'DH-3']), /\nDH-3 READY\nchild of DH-1\n/);

    assert.match(task(project, ['claim', 'DH-1'], { as: 'codex:w1', fail: true }), /DH-1 is a parent task; claim one of its children: DH-2, DH-3/);
    assert.equal(task(project, ['next'], { as: 'codex:w1' }).split('\n')[0], 'codex:w1 claimed DH-3');
    // DH-1's claim from before its split no longer counts.
    assert.deepEqual(read(project, ['who', '--json']).claims.map((x) => x.task).sort(), ['DH-12', 'DH-3', 'DH-8']);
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
    const rows = read(project, ['list']).trimEnd().split('\n').map((l) => [l.match(/^ */)[0], ...l.trim().split(/ +/).slice(0, 2), l.match(/\(parent, (\d+\/\d+) children DONE\)$/)?.[1]]);
    assert.deepEqual(rows, [
      ['', 'DH-4', 'READY', '0/1'], ['  ', 'DH-1', 'READY', '1/2'], ['    ', 'DH-2', 'DONE', undefined], ['    ', 'DH-3', 'READY', undefined],
      ['', 'DH-5', 'DONE', '1/1'], ['  ', 'DH-6', 'DONE', undefined], ['', 'DH-7', 'IDEA', undefined],
      ['', 'DH-9', 'IMPLEMENTING', '0/1'], ['  ', 'DH-10', 'IMPLEMENTING', '0/1'], ['    ', 'DH-8', 'IMPLEMENTING', undefined],
      ['', 'DH-11', 'ACCEPTANCE', '1/2'], ['  ', 'DH-12', 'ACCEPTANCE', undefined], ['  ', 'DH-13', 'DONE', undefined],
    ]);
    assert.deepEqual(read(project, ['list', '--status', 'READY', '--json']).tasks.map((r) => r.id), ['DH-3']);
    // A stage may be typed in any case and several given with commas; one that does not exist is refused (DH-2291).
    assert.deepEqual(read(project, ['list', '--status', 'ready', '--json']).tasks.map((r) => r.id), ['DH-3']);
    assert.deepEqual(read(project, ['list', '--status', 'READY,idea', '--json']).tasks.map((r) => r.id), ['DH-3', 'DH-7']);
    assert.match(task(project, ['list', '--status', 'NOPE', '--no-fetch'], { fail: true }), /--status NOPE is not a stage; use one or more of IDEA, .*READY.*, CLOSED/);
    assert.deepEqual(read(project, ['list', '--json']).tasks.slice(0, 4).map((r) => [r.id, r.parent, r.children]),
      [['DH-4', null, ['DH-1']], ['DH-1', 'DH-4', ['DH-2', 'DH-3']], ['DH-2', 'DH-1', []], ['DH-3', 'DH-1', []]]);
  });

  test('save writes only an out-of-date status copy of an unchanged file (AC 12)', () => {
    const p = family();
    const dir = path.join(p.project, 'backlog');
    const file = taskPath(p.project, 'DH-1');
    const before = status(p.project, 'DH-1');
    const n = drafts(p.project, 'DH-1');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^status: .*$/m, 'status: IDEA'));
    git(dir, 'commit', '-qam', 'an older release left the status copy behind');
    git(dir, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/backlog');
    assert.equal(ledgerStatus(p, 'DH-1'), 'IDEA');
    assert.equal(task(p.project, ['save', 'DH-1'], { as: COORD }).split('\n')[0], 'saved DH-1');
    assert.equal(ledgerStatus(p, 'DH-1'), 'READY');
    assert.deepEqual([status(p.project, 'DH-1').version, drafts(p.project, 'DH-1')], [before.version, n]);
    assert.equal(task(p.project, ['save', 'DH-1'], { as: COORD }).trim(), 'DH-1 unchanged');
  });

  test('groom skips leaf rules on parents and reports a claim kept from before the split (AC 11)', () => {
    const { project } = family();
    const groom = () => read(project, ['groom', 'DH-1', '--json', '--now', '2030-01-01T00:00:00Z']).findings;
    const found = groom();
    const leafOnly = ['missing-ready-items', 'material-questions', 'stale', 'blocked-without-next', 'oversized', 'overlap', 'ready-invalidated', 'unadjudicated-findings', 'expired-lease', 'superseded-claim', 'claim-without-activity'];
    assert.deepEqual(found.filter((f) => leafOnly.includes(f.rule)), []);
    assert.deepEqual(found.filter((f) => f.rule.startsWith('parent-')).map((f) => `${f.task} ${f.rule}: ${f.message}`), [
      'DH-1 parent-link: claimed by codex:w1 before it became a parent; release the claim',
      'DH-1 parent-coverage: no acceptance criteria: list each promise as a criterion naming the child that delivers it',
    ]);
    task(project, ['release', 'DH-1', '--reason', 'split'], { as: 'codex:w1' });
    assert.ok(!groom().some((f) => f.rule === 'parent-link'));
  });

  test('a parent is DONE once every child is, and its status copy follows (AC 2)', () => {
    const p = family();
    assert.deepEqual(status(p.project, 'DH-11').children, [{ id: 'DH-12', stage: 'ACCEPTANCE' }, { id: 'DH-13', stage: 'DONE' }]);
    advance(p.project, 'DH-12', 'DONE');
    assert.equal(status(p.project, 'DH-11').stage, 'DONE');
    assert.equal(ledgerStatus(p, 'DH-11'), 'DONE');
  });

  test('a newly linked child cannot disturb an owner acceptance', () => {
    const p = family();
    advance(p.project, 'DH-12', 'DONE');
    const before = git(p.project, 'rev-parse', 'origin/hb/backlog');
    const file = taskPath(p.project, 'DH-7');
    fs.writeFileSync(file, setField(fs.readFileSync(file, 'utf8'), 'parent_task_id', 'DH-12'));
    const dry = run(p.project, ['save', 'DH-7', '--dry-run'], { as: COORD });
    assert.notEqual(dry.status, 0);
    assert.match(dry.stderr, /DH-7.*DH-12.*accepted task DH-12/);
    const result = link(p.project, 'DH-7', 'DH-12');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /DH-7.*DH-12.*accepted task DH-12.*dependency or separate follow-up/);
    assert.equal(git(p.project, 'rev-parse', 'origin/hb/backlog'), before);
    assert.equal(status(p.project, 'DH-12').stage, 'DONE');
  });

  test('reparenting a DONE child to an accepted task is refused without changing the ledger', () => {
    const p = family();
    advance(p.project, 'DH-12', 'DONE');
    const before = git(p.remote, 'rev-parse', 'hb/backlog');
    const accepted = git(p.remote, 'show', `hb/backlog:tasks/${path.basename(taskPath(p.project, 'DH-12'))}`);
    assert.match(accepted, /```hb-acceptance/);
    assert.match(accepted, /- \[x\]/);
    const result = link(p.project, 'DH-2', 'DH-12');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /DH-2.*DH-12.*accepted task DH-12/);
    assert.equal(git(p.remote, 'rev-parse', 'hb/backlog'), before);
    assert.equal(git(p.remote, 'show', `hb/backlog:tasks/${path.basename(taskPath(p.project, 'DH-12'))}`), accepted);
    assert.equal(status(p.project, 'DH-2').parent, 'DH-1');
  });

  test('a new link cannot invalidate an accepted ancestor above an unaccepted DONE target', () => {
    const p = family();
    advance(p.project, 'DH-12', 'DONE');
    // Construct historical links directly: this situation predates the save guard.
    const file = taskPath(p.project, 'DH-13');
    fs.writeFileSync(file, setField(fs.readFileSync(file, 'utf8'), 'parent_task_id', 'DH-12'));
    const dir = path.join(p.project, 'backlog');
    git(dir, 'commit', '-qam', 'historical link');
    git(dir, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/backlog');
    assert.equal(task(p.project, ['save', 'DH-13'], { as: COORD }).trim(), 'DH-13 unchanged');
    const before = git(p.remote, 'rev-parse', 'hb/backlog');
    const result = link(p.project, 'DH-7', 'DH-13');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /DH-7.*DH-13.*accepted task DH-12/);
    assert.equal(git(p.remote, 'rev-parse', 'hb/backlog'), before);
    ok(run(p.project, ['reject', 'DH-13', '--to', 'IMPLEMENTING', '--reason', 'reopen', '--channel', 'c'], { as: 'human:robert' }));
    assert.notEqual(status(p.project, 'DH-12').stage, 'DONE');
  });

  test('unlinking a cycle cannot activate a link to an accepted task', () => {
    const p = family();
    advance(p.project, 'DH-12', 'DONE');
    const dir = path.join(p.project, 'backlog');
    for (const [id, parent] of [['DH-12', 'DH-7'], ['DH-7', 'DH-12']]) {
      const file = taskPath(p.project, id);
      fs.writeFileSync(file, setField(fs.readFileSync(file, 'utf8'), 'parent_task_id', parent));
    }
    git(dir, 'commit', '-qam', 'historical cycle');
    git(dir, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/backlog');
    const before = git(p.remote, 'rev-parse', 'hb/backlog');
    const result = link(p.project, 'DH-12', null);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /DH-7.*DH-12.*accepted task DH-12/);
    assert.equal(git(p.remote, 'rev-parse', 'hb/backlog'), before);
  });

  test('a new child reopens a DONE parent (AC 4)', () => {
    const p = family();
    assert.match(ok(link(p.project, 'DH-7', 'DH-5')).stderr, /note: DH-5 moved from DONE to IDEA \(children changed\)/);
    assert.equal(status(p.project, 'DH-5').stage, 'IDEA');
    assert.equal(ledgerStatus(p, 'DH-5'), 'IDEA');
  });

  test('an owner reject of a DONE child reopens its parent, and the parents of its dependents follow (AC 4)', () => {
    const p = family();
    const res = ok(run(p.project, ['reject', 'DH-6', '--to', 'IMPLEMENTING', '--reason', 'no', '--channel', 'c'], { as: 'human:robert' }));
    for (const note of ['DH-6 moved from DONE to READY (owner reject)', 'DH-5 moved from DONE to READY (child reopened)', 'DH-8 moved from IMPLEMENTING to READY (dependency reopened)',
      'DH-10 moved from IMPLEMENTING to READY (child reopened)', 'DH-9 moved from IMPLEMENTING to READY (child reopened)']) assert.ok(res.stderr.includes(`note: ${note}\n`), `${note}\n${res.stderr}`);
    for (const id of ['DH-5', 'DH-6', 'DH-8', 'DH-9', 'DH-10']) assert.deepEqual([id, ledgerStatus(p, id)], [id, 'READY']);
  });
});
