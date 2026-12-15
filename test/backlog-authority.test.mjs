import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { normativeValues, parseTask, renderTask, taskFileName, taskVersion } from '../components/backlog/lib/format.mjs';
import { fixtures, git, importCommits, refine, sharedSnapshot, task, tmp, viaProgram, writeJsonFile } from './backlog-helpers.mjs';

// A read reuses the clone's latest fetch: writes always fetch, so the origin refs are current without one per read.
const WINDOW = { HB_FETCH_WINDOW: '30' };
const status = (p, id) => task(p, ['status', id, '--json'], { env: WINDOW });
const read = (p, args) => task(p, args, { env: WINDOW });
const list = (p) => task(p, ['list', '--json'], { env: WINDOW });

// Two REFINING tasks, DH-1 with the coordinator human:lead, written straight into the ledger once and copied.
const SECTIONS = { description: 'Do it.', scope: 'The change.', excluded: 'Everything else.', acceptance: [{ checked: false, text: 'It works' }], dod: [{ checked: false, text: 'Tests pass' }], plan: '1. Build it', questions: '' };
const taskMeta = (id, over = {}) => ({ id, title: `Task ${id.slice(3)}`, status: 'REFINING', created_date: '2026-01-01', labels: [], dependencies: [], ordinal: Number(id.slice(3)),
  po: 'human:robert', owner: 'human:robert', coordinator: 'claude:coord', implementer: 'pool:agents', baseline: 'main', integration: 'main', environment: 'local', permissions: 'none', paths: [`src/${id.toLowerCase()}`], ...over });
function state(tasks) {
  const p = fixtures.tasks(0);
  const files = {};
  for (const t of tasks) files[`tasks/${taskFileName(t.id, `Task ${t.id.slice(3)}`)}`] = renderTask(taskMeta(t.id, t.meta), SECTIONS);
  importCommits(p.remote, 'refs/heads/hb/backlog', [{ files, message: 'authority fixture' }]);
  git(p.project, 'fetch', '-q', 'origin');
  return p;
}
// Adds a REFINING task with a draft and, when asked, an independent Grill, in one fast-import.
function addTask({ project, remote }, id, { grill = false, meta = {} } = {}) {
  const text = renderTask(taskMeta(id, meta), SECTIONS);
  const V = taskVersion(parseTask(text));
  const at = new Date().toISOString();
  const receipt = (type, who, role, fields, n) => JSON.stringify({ task: id, type, at: new Date(Date.parse(at) + n * 1000).toISOString(), actor: { kind: who.startsWith('human:') ? 'human' : 'agent', id: who, host: who.split(':')[0], model: 'unknown', session: who === 'codex:rev' ? 'r' : 'unknown' }, role, harness: { release: 'unknown', scriptHash: 'test' }, ...fields });
  const files = {
    [`tasks/${taskFileName(id, `Task ${id.slice(3)}`)}`]: text,
    [`versions/${V}.json`]: JSON.stringify({ version: V, values: normativeValues(parseTask(text)) }),
    [`receipts/${id}/00-draft.json`]: receipt('draft', 'claude:coord', 'drafter', { taskVersion: V }, 0),
    ...(grill ? { [`receipts/${id}/01-grill.json`]: receipt('grill', 'codex:rev', 'reviewer', { taskVersion: V, findings: [] }, 1) } : {}),
  };
  importCommits(remote, 'refs/heads/hb/backlog', [{ files, message: `add ${id}` }]);
  git(project, 'fetch', '-q', 'origin');
}

describe('backlog authority and pauses', () => {
  test('a release recorded while the task is paused ends the claim, and the pause stays', () => {
    const { project } = fixtures.claimed();
    assert.ok(status(project, 'DH-1').claim);
    task(project, ['pause', 'DH-1', '--reason', 'hold'], { as: 'claude:coord' });
    task(project, ['release', 'DH-1', '--reason', 'the claimant stopped'], { as: 'claude:coord' });
    const s = status(project, 'DH-1');
    assert.equal(s.claim, null);
    assert.equal(s.condition, 'PAUSED');
    assert.ok(!s.ignored.some((x) => /release/.test(x.receipt)));
  });

  test('only the role holder may reject, change scope, resume or delegate; a decision from anyone else is refused', () => {
    const p = fixtures.ready();
    const { project } = p;
    // DH-1006: an actor without the role is refused at once, writes nothing, and leaves no receipt to be ignored.
    const tip = git(project, 'rev-parse', 'origin/hb/backlog');
    const refused = (args) => task(project, args, { as: 'codex:w1', fail: true });
    assert.match(refused(['reject', 'DH-1', '--to', 'REFINING', '--reason', 'no', '--channel', 'x']), /codex:w1 may not reject DH-1; only the owner \(human:robert\) or a delegate it recorded may/);
    assert.match(refused(['scope-change', 'DH-1', '--reason', 'wider', '--channel', 'x']), /codex:w1 may not change the scope of DH-1; only the PO \(human:robert\) or a delegate it recorded may/);
    assert.match(refused(['override', 'DH-1', '--dependency', 'DH-2', '--reason', 'r', '--channel', 'x']), /codex:w1 may not override DH-1; only the coordinator \(claude:coord\) or the PO \(human:robert\) or a delegate either recorded may/);
    // record is no way round the matching command's check.
    assert.match(refused(['record', 'DH-1', 'scope-change', '--file', writeJsonFile(tmp(), 'sc.json', { reason: 'wider' })]), /codex:w1 may not change the scope of DH-1/);
    assert.match(refused(['record', 'DH-1', 'dependency-override', '--file', writeJsonFile(tmp(), 'do.json', { dependency: 'DH-2', reason: 'r' })]), /codex:w1 may not override DH-1/);
    // A dry run goes through the same check.
    assert.match(refused(['reject', 'DH-1', '--to', 'REFINING', '--reason', 'no', '--channel', 'x', '--dry-run']), /codex:w1 may not reject DH-1/);
    let s = status(project, 'DH-1');
    assert.equal(s.stage, 'READY');
    assert.equal(s.ignored.length, 0);
    assert.equal(git(project, 'rev-parse', 'origin/hb/backlog'), tip, 'a refusal writes nothing');
    task(project, ['pause', 'DH-1', '--reason', 'hold'], { as: 'claude:coord' });
    assert.match(task(project, ['claim', 'DH-1'], { as: 'codex:w1', fail: true }), /paused/);
    // DH-433: a resume that does not count is refused with its reason and exit 1, and writes nothing.
    const pausedTip = git(project, 'rev-parse', 'origin/hb/backlog');
    for (const who of ['codex:w1', 'claude:coord', 'human:mallory']) {
      assert.match(task(project, ['resume', 'DH-1', '--channel', 'x'], { as: who, fail: true }), new RegExp(`${who} may not resume DH-1: .*nothing recorded`));
    }
    assert.equal(git(project, 'rev-parse', 'origin/hb/backlog'), pausedTip, 'a refused resume writes nothing');
    assert.equal(status(project, 'DH-1').condition, 'PAUSED', 'an agent, the coordinator agent and an unrelated person cannot resume');
    task(project, ['resume', 'DH-1', '--channel', 'chat: go'], { as: 'human:robert' });
    s = status(project, 'DH-1');
    assert.equal(s.condition, null);
    // A delegation counts only from the role holder, here the PO human:robert.
    // DH-2200: one from someone else would count on no task, so it is refused and writes nothing.
    const beforeMallory = git(project, 'rev-parse', 'origin/hb/backlog');
    assert.match(task(project, ['delegate', 'DH-1', '--role', 'owner', '--delegate', 'claude:x', '--channel', 'x'], { as: 'human:mallory', fail: true }), /would count on no task.*human:robert holds it.*nothing recorded/);
    assert.equal(git(project, 'rev-parse', 'origin/hb/backlog'), beforeMallory);
    task(project, ['delegate', '*', '--role', 'po', '--delegate', 'claude:deputy', '--channel', 'chat: you may approve'], { as: 'human:robert' });
    addTask(p, 'DH-2', { grill: true });
    task(project, ['ready', 'DH-2', '--channel', 'deputy approval'], { as: 'claude:deputy' });
    assert.equal(status(project, 'DH-2').stage, 'READY', 'a ledger-wide delegation from the PO counts');
    // DH-1006: a PO delegate changes scope as the PO does.
    task(project, ['scope-change', 'DH-2', '--reason', 'the delegate widens it', '--channel', 'chat: yes'], { as: 'claude:deputy' });
    s = status(project, 'DH-2');
    assert.equal(s.stage, 'REFINING', 'a PO delegate changes scope');
    assert.equal(s.ignored.length, 0);
  });

  test('a reject on a task with no owner says what accept says, whoever asks, and writes nothing', () => {
    // The set-up test/next-step.test.mjs builds: an agent coordinates and is PO, and no owner is named yet.
    const p = fixtures.tasks(0);
    const { project } = p;
    addTask(p, 'DH-1', { meta: { po: 'claude:coord', owner: '', coordinator: 'claude:coord', implementer: 'pool:agents' } });
    const tip = git(project, 'rev-parse', 'origin/hb/backlog');
    assert.match(task(project, ['reject', 'DH-1', '--to', 'REFINING', '--reason', 'no', '--channel', 'x'], { as: 'claude:coord', fail: true }), /DH-1 has no owner yet: no owner is named yet/);
    assert.equal(git(project, 'rev-parse', 'origin/hb/backlog'), tip);
  });

  test('a paused task does not advance on receipts recorded while paused', () => {
    const p = fixtures.tasks(1);
    const { project } = p;
    // The Grill and its adjudication, as makeReady records them, without the PO's approval: written in one fast-import.
    let round = 0;
    const review = () => {
      const V = status(project, 'DH-1').version;
      const at = new Date().toISOString();
      const base = String(round++ * 2).padStart(2, '0');
      const actor = (who, session) => ({ kind: who.startsWith('human:') ? 'human' : 'agent', id: who, host: who.split(':')[0], model: 'unknown', session });
      const common = { task: 'DH-1', harness: { release: 'unknown', scriptHash: 'test' } };
      const grill = `receipts/DH-1/${base}-grill.json`;
      importCommits(p.remote, 'refs/heads/hb/backlog', [{ message: 'paused review', files: {
        [grill]: JSON.stringify({ ...common, type: 'grill', at, actor: actor('claude:reviewer', 's-rev'), role: 'reviewer', taskVersion: V, findings: [{ id: 'F1', severity: 'should', text: 'tighten' }] }),
        [`receipts/DH-1/${base}-adjudication.json`]: JSON.stringify({ ...common, type: 'adjudication', at: new Date(Date.parse(at) + 1000).toISOString(), actor: actor('claude:coord', 'unknown'), role: 'coordinator', subject: 'task', dispositions: [{ receipt: grill, finding: 'F1', disposition: 'accepted', note: 'no change needed' }] }),
      } }]);
      git(project, 'fetch', '-q', 'origin');
    };
    task(project, ['pause', 'DH-1', '--reason', 'hold'], { as: 'claude:coord' });
    review();
    assert.match(task(project, ['ready', 'DH-1', '--channel', 'chat: "Publish READY"'], { as: 'human:robert', fail: true }), /DH-1 is paused; a PO decision counts only after the task is resumed/);
    assert.match(task(project, ['ready', 'DH-1', '--channel', 'chat: hold', '--decline'], { as: 'human:robert', fail: true }), /DH-1 is paused; a PO decision counts only after the task is resumed/);
    let s = status(project, 'DH-1');
    assert.equal(s.stage, 'REFINING');
    assert.ok(s.ignored.some((x) => /paused/.test(x.reason)));
    task(project, ['resume', 'DH-1', '--channel', 'chat: go'], { as: 'human:robert' });
    // The Grill and adjudication are recorded again after the resume; the newest Grill is the one adjudicated.
    review();
    task(project, ['ready', 'DH-1', '--channel', 'chat: "Publish READY"'], { as: 'human:robert' });
    s = status(project, 'DH-1');
    assert.equal(s.stage, 'READY');
  });

  test('a regrill scope change drops the Grill too, and its time is on the list row until a later scope change without --regrill', () => {
    const { project } = fixtures.ready();
    const regrill = () => list(project).tasks.find((t) => t.id === 'DH-1').regrill;
    const scopeChange = () => git(project, 'ls-tree', '--name-only', 'origin/hb/backlog', 'receipts/DH-1/').split('\n').filter((f) => f.includes('-scope-change-')).at(-1);
    assert.equal(regrill(), null);
    // A scope change from an actor who is not the PO is refused and writes nothing, so it asks for no regrill.
    assert.match(task(project, ['scope-change', 'DH-1', '--reason', 'rethink', '--regrill', '--channel', 'x'], { as: 'codex:w1', fail: true }), /codex:w1 may not change the scope of DH-1; only the PO \(human:robert\)/);
    assert.equal(regrill(), null);
    task(project, ['scope-change', 'DH-1', '--reason', 'rethink', '--regrill', '--channel', 'x'], { as: 'human:robert' });
    assert.match(status(project, 'DH-1').gates.find((g) => g.into === 'READY').reasons.join(), /no grill receipt/);
    assert.equal(regrill(), JSON.parse(git(project, 'show', `origin/hb/backlog:${scopeChange()}`)).at);
    task(project, ['scope-change', 'DH-1', '--reason', 'wider', '--channel', 'x'], { as: 'human:robert' });
    assert.equal(regrill(), null);
  });

  test('a PO decline of the current version puts its time on the list row until the task is redrafted', () => {
    const { project } = fixtures.tasks(1);
    const declined = () => list(project).tasks.find((t) => t.id === 'DH-1').declined ?? null;
    const decision = () => git(project, 'ls-tree', '--name-only', 'origin/hb/backlog', 'receipts/DH-1/').split('\n').filter((f) => f.includes('-po-decision-')).at(-1);
    assert.equal(declined(), null);
    task(project, ['ready', 'DH-1', '--decline', '--channel', 'chat: redraft it'], { as: 'human:robert' });
    assert.equal(declined(), JSON.parse(git(project, 'show', `origin/hb/backlog:${decision()}`)).at);
    // A redraft is a new version the decline does not reach.
    refine(project, 'DH-1', 'claude:coord', { description: 'Do it another way.' });
    assert.equal(declined(), null);
  });

  // A process: the read-only guard and the script-differs check are the program's own, on its .harness/bin copy.
  test('writes are refused under HB_READONLY and when the script differs from the active release', () => viaProgram(() => {
    const { project } = fixtures.tasks(1);
    assert.match(task(project, ['new', 'x'], { as: 'claude:coord', env: { HB_READONLY: '1' }, fail: true }), /only read/);
    const origin = git(project, 'remote', 'get-url', 'origin');
    assert.match(task(project, ['new', 'x'], { as: 'claude:coord', env: { HB_READONLY: origin }, fail: true }), /only read/, "the run's own ledger is read-only");
    task(project, ['new', 'Other ledger'], { as: 'claude:coord', env: { HB_READONLY: 'C:/somewhere/else.git' } });
    assert.ok(task(project, ['list', '--json'], { env: { HB_READONLY: '1' } }).tasks.length);
    fs.writeFileSync(path.join(project, '.harness/ledger.json'), JSON.stringify({ files: { '.harness/bin/task.mjs': '0'.repeat(64) } }));
    assert.match(task(project, ['new', 'x'], { as: 'claude:coord', fail: true }), /differs from the active release/);
  }));

  test('save follows a renamed task file', () => {
    const { project } = fixtures.tasks(1);
    const dir = path.join(project, 'backlog/tasks');
    const old = fs.readdirSync(dir).find((f) => f.startsWith('dh-1'));
    fs.renameSync(path.join(dir, old), path.join(dir, 'dh-1 - Renamed.md'));
    task(project, ['save', 'DH-1'], { as: 'claude:coord' });
    const files = git(project, 'ls-tree', '--name-only', 'origin/hb/backlog', 'tasks/').split('\n');
    assert.ok(files.includes('tasks/dh-1 - Renamed.md'));
    assert.ok(!files.includes(`tasks/${old}`));
  });

  describe('delegation feedback and coordinators', () => {
    const delegate = (project, scope, who, as) => task(project, ['delegate', scope, '--role', 'coordinator', '--delegate', who, '--channel', 'chat: delegate', '--json'], { as });
    // DH-2200: a delegation that would count on no task is refused, writes nothing and names no --as human: route.
    const refusedDelegate = (project, scope, who, as, role = 'coordinator') => {
      const before = git(project, 'rev-parse', 'origin/hb/backlog');
      const text = task(project, ['delegate', scope, ...(role ? ['--role', role] : []), '--delegate', who, '--channel', 'chat: delegate', '--json'], { as, fail: true });
      assert.equal(git(project, 'rev-parse', 'origin/hb/backlog'), before, 'a refused delegation writes nothing');
      assert.doesNotMatch(text, /--as human:|undefined/);
      return text;
    };
    const coordinators = (project, id) => read(project, ['show', id, '--json']).coordinators;
    const twoTasks = () => sharedSnapshot('authority two tasks', () => state([{ id: 'DH-1', meta: { coordinator: 'human:lead' } }, { id: 'DH-2' }])).project;

    test('an agent delegation is refused, names the holder, the words form and the appointment, and lists no coordinator', () => {
      const project = twoTasks();
      const text = refusedDelegate(project, 'DH-1', 'codex:deputy', 'claude:coord');
      assert.match(text, /would count on no task.*human:lead holds it.*hb task delegate DH-1 --role coordinator --delegate codex:deputy --person human:lead --words .*appoint-coordinator.*nothing recorded/);
      assert.deepEqual(coordinators(project, 'DH-1'), []);
    });

    test('the coordinator person delegating for a task or for * lists the delegate for that task only', () => {
      const project = twoTasks();
      const r = delegate(project, 'DH-1', 'codex:deputy', 'human:lead');
      assert.deepEqual([r.effective, r.tasks], [true, ['DH-1']]);
      assert.deepEqual(coordinators(project, 'DH-1'), ['codex:deputy']);
      assert.deepEqual(coordinators(project, 'DH-2'), [], 'a delegation for another task adds nothing');
      const wide = delegate(project, '*', 'codex:wide', 'human:lead');
      assert.deepEqual([wide.effective, wide.tasks], [true, ['DH-1']], 'only the task whose coordinator is the delegating person');
      assert.match(task(project, ['delegate', '*', '--role', 'coordinator', '--delegate', 'codex:wide', '--channel', 'x'], { as: 'human:lead' }), /effective.*DH-1.*applies only to the tasks where the delegating person holds the role/);
      assert.deepEqual(coordinators(project, 'DH-1').sort(), ['codex:deputy', 'codex:wide']);
      assert.deepEqual(coordinators(project, 'DH-2'), []);
    });

    test('a delegation by a person who does not hold the role is refused for a task, recorded ineffective for *, and lists nothing', () => {
      const project = twoTasks();
      assert.match(refusedDelegate(project, 'DH-1', 'codex:deputy', 'human:mallory'), /human:mallory does not hold the coordinator role of DH-1/);
      const wide = delegate(project, '*', 'codex:deputy', 'human:mallory');
      assert.deepEqual([wide.effective, wide.tasks], [false, []]);
      assert.equal(wide.route, undefined);
      assert.deepEqual(coordinators(project, 'DH-1'), []);
    });

    test('an owner-backed appointment still appears in coordinators', () => {
      const project = twoTasks();
      task(project, ['delegate', 'DH-1', '--role', 'owner', '--delegate', 'codex:deputy', '--channel', 'chat: delegated'], { as: 'human:robert' });
      task(project, ['appoint-coordinator', 'DH-1', '--delegate', 'codex:deputy', '--channel', 'chat: appointed'], { as: 'codex:deputy' });
      assert.deepEqual(coordinators(project, 'DH-1'), ['codex:deputy']);
      assert.deepEqual(coordinators(project, 'DH-2'), []);
    });

    test('an omitted --role is judged as the coordinator role it is recorded with', () => {
      const project = twoTasks();
      const run = (as, who) => task(project, ['delegate', 'DH-1', '--delegate', who, '--channel', 'chat: delegate', '--json'], { as });
      const ok = run('human:lead', 'codex:deputy');
      assert.deepEqual([ok.effective, ok.tasks], [true, ['DH-1']]);
      assert.deepEqual(coordinators(project, 'DH-1'), ['codex:deputy']);
      assert.match(refusedDelegate(project, 'DH-1', 'codex:other', 'claude:coord', null), /the coordinator role of DH-1.*--role coordinator .*appoint-coordinator/);
    });

    test('an agent that holds the role itself cannot delegate it; an appointee who is also the coordinator field stays listed', () => {
      const project = twoTasks();
      refusedDelegate(project, 'DH-2', 'codex:x', 'claude:coord'); // the agent holds the coordinator role of DH-2, but only a person delegates
      // The refusal writes nothing, so the owner's delegation is the write that checks out backlog/ for refine.
      task(project, ['delegate', 'DH-2', '--role', 'owner', '--delegate', 'codex:deputy', '--channel', 'chat: delegated'], { as: 'human:robert' });
      refine(project, 'DH-2', 'claude:coord', { coordinator: 'codex:deputy' });
      task(project, ['appoint-coordinator', 'DH-2', '--delegate', 'codex:deputy', '--channel', 'chat: appointed'], { as: 'codex:deputy' });
      assert.deepEqual(coordinators(project, 'DH-2'), ['codex:deputy']);
    });

    test('the effect of a po or owner delegation is reported too', () => {
      const { project } = fixtures.tasks(1);
      const r = task(project, ['delegate', 'DH-1', '--role', 'owner', '--delegate', 'codex:x', '--channel', 'c', '--json'], { as: 'human:robert' });
      assert.deepEqual([r.effective, r.tasks], [true, ['DH-1']]);
      assert.match(refusedDelegate(project, 'DH-1', 'codex:x', 'claude:coord', 'po'), /would count on no task.*--person human:robert/);
    });
  });
});
