// DH-1047: a save that changes only a task's four role fields records one new version and one role-change receipt
// joining it to the saved one, so a READY task keeps its grill, rechecks and READY approval, a claimed task keeps its
// claim and stage, and a REVIEW task stays REVIEW. Every other save keeps today's draft receipt and stage drop.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { canonical, normativeValues, parseTask, renderTask, setField, sha256, taskFileName, taskVersion } from '../components/backlog/lib/format.mjs';
import { ensureCheckout } from '../components/backlog/lib/ledger.mjs';
import { buildModel, deriveTask, ROLE_FIELDS } from '../components/backlog/lib/state.mjs';
import { fixtures, gate, git, importCommits, ledgerTip, run, sharedSnapshot, task, taskPath, tmp, writeJsonFile } from './backlog-helpers.mjs';

// A read reuses the clone's latest fetch: writes always fetch, so the origin refs are current without one per read.
const WINDOW = { HB_FETCH_WINDOW: '30' };
const history = (project, id, env = WINDOW) => task(project, ['history', '--task', id, '--json'], { env }).history;
const roleChanges = (project, id) => history(project, id).filter((r) => r.type === 'role-change');
const drafts = (project, id) => history(project, id).filter((r) => r.type === 'draft');
const receiptOf = (project, file) => JSON.parse(git(project, 'show', `origin/hb/backlog:${file}`));
const snapshotOf = (project, version) => JSON.parse(git(project, 'show', `origin/hb/backlog:versions/${version}.json`));
const status = (project, id) => task(project, ['status', id, '--json'], { env: WINDOW });
const refused = (project, args, opts) => { const res = run(project, args, opts); assert.equal(res.status, 1, res.stdout + res.stderr); return res.stderr; };

// A READY or migrated task, and the project owner default when a test needs one, written straight into the ledger so
// the state costs one fast-import and is built once for every test file that copies it.
const ROLE_SECTIONS = { description: 'Do it.', scope: 'The change.', excluded: 'Everything else.', acceptance: [{ checked: false, text: 'It works' }], dod: [{ checked: false, text: 'Tests pass' }], plan: '1. Build it', questions: '' };
const CONFIG = 'task_prefix: DH\nstatuses: [IDEA, REFINING, READY, IMPLEMENTING, REVIEW, VERIFY, ACCEPTANCE, DONE, CLOSED]\ndefault_status: IDEA\nremote_operations: false\ncheck_active_branches: false';
const taskMeta = (id, over = {}) => ({ id, title: `Task ${id.slice(3)}`, status: 'REFINING', created_date: '2026-01-01', labels: [], dependencies: [], ordinal: Number(id.slice(3)),
  po: 'human:robert', owner: 'human:robert', coordinator: 'claude:coord', implementer: 'pool:agents', baseline: 'main', integration: 'main', environment: 'local', permissions: 'none', paths: [`src/${id.toLowerCase()}`], ...over });
function written({ stage = 'READY', owner = 'human:robert', defaultOwner, legacy = false } = {}) {
  const p = fixtures.tasks(0);
  const text = renderTask(taskMeta('DH-1', { status: stage, owner, ...(legacy ? { labels: ['migrated'] } : {}) }), ROLE_SECTIONS);
  const V = taskVersion(parseTask(text));
  const at = new Date().toISOString();
  const actor = (id, session = 'unknown') => ({ kind: id.startsWith('human:') ? 'human' : 'agent', id, host: id.split(':')[0], model: 'unknown', session });
  const data = (type, who, role, fields, n) => JSON.stringify({ task: 'DH-1', type, at: new Date(Date.parse(at) + n * 1000).toISOString(), actor: actor(who, who === 'codex:rev' ? 'r' : 'unknown'), role, harness: { release: 'unknown', scriptHash: 'test' }, ...fields });
  const files = {
    [`tasks/${taskFileName('DH-1', 'Task 1')}`]: text,
    [`versions/${V}.json`]: JSON.stringify({ version: V, values: normativeValues(parseTask(text)) }),
    ...(defaultOwner ? { 'config.yml': `${CONFIG}\nrole_defaults:\n  owner: ${defaultOwner}\n` } : {}),
  };
  if (legacy) {
    files['receipts/DH-1/migrated.json'] = data('migrated', 'claude:coord', 'coordinator', { legacyStage: stage, history: 'backlog.md#DH-1', taskVersion: V }, 0);
  } else {
    files['receipts/DH-1/00-draft.json'] = data('draft', 'claude:coord', 'drafter', { taskVersion: V }, 0);
    files['receipts/DH-1/01-grill.json'] = data('grill', 'codex:rev', 'reviewer', { taskVersion: V, findings: [] }, 1);
    files['receipts/DH-1/02-po.json'] = data('po-decision', 'human:robert', 'po', { taskVersion: V, outcome: 'approve', channel: 'chat: approved' }, 2);
  }
  importCommits(p.remote, 'refs/heads/hb/backlog', [{ files, message: 'role fixture' }]);
  git(p.project, 'fetch', '-q', 'origin');
  ensureCheckout(p.project);
  return p;
}
const ownerDefaultEmpty = () => sharedSnapshot('roles owner default empty with task', () => written({ owner: '', defaultOwner: 'human:ann' }));
const ownerDefaultRobert = () => sharedSnapshot('roles owner default robert with task', () => written({ owner: 'human:robert', defaultOwner: 'human:ann' }));
const migratedIdea = () => sharedSnapshot('roles migrated idea with task', () => written({ stage: 'IDEA', legacy: true }));
const migratedReady = () => sharedSnapshot('roles migrated ready with task', () => written({ stage: 'READY', legacy: true }));

// Adds a task to a copied project's ledger with one fast-import: READY at `path` when asked, else a bare REFINING file.
function addTask({ project, remote }, id, { path, stage, parent } = {}) {
  const text = renderTask(taskMeta(id, { status: stage ?? 'REFINING', paths: [path ?? `src/${id.toLowerCase()}`], ...(parent ? { parent_task_id: parent } : {}) }), ROLE_SECTIONS);
  const V = taskVersion(parseTask(text));
  const at = new Date().toISOString();
  const actor = (who, session = 'unknown') => ({ kind: who.startsWith('human:') ? 'human' : 'agent', id: who, host: who.split(':')[0], model: 'unknown', session });
  const receipt = (type, who, role, fields, n) => JSON.stringify({ task: id, type, at: new Date(Date.parse(at) + n * 1000).toISOString(), actor: actor(who, who === 'codex:rev' ? 'r' : 'unknown'), role, harness: { release: 'unknown', scriptHash: 'test' }, ...fields });
  const files = {
    [`tasks/${taskFileName(id, `Task ${id.slice(3)}`)}`]: text,
    [`versions/${V}.json`]: JSON.stringify({ version: V, values: normativeValues(parseTask(text)) }),
  };
  if (stage === 'READY') {
    files[`receipts/${id}/00-draft.json`] = receipt('draft', 'claude:coord', 'drafter', { taskVersion: V }, 0);
    files[`receipts/${id}/01-grill.json`] = receipt('grill', 'codex:rev', 'reviewer', { taskVersion: V, findings: [] }, 1);
    files[`receipts/${id}/02-po.json`] = receipt('po-decision', 'human:robert', 'po', { taskVersion: V, outcome: 'approve', channel: 'chat: approved' }, 2);
  }
  importCommits(remote, 'refs/heads/hb/backlog', [{ files, message: `add ${id}` }]);
  git(project, 'fetch', '-q', 'origin');
  ensureCheckout(project);
}

// Edits one role field of the task file in backlog/ and saves it.
function setRole(project, id, field, value, as) {
  const file = taskPath(project, id);
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(new RegExp(`^${field}:.*$`, 'm'), `${field}: ${value}`));
  return task(project, ['save', id, '--json'], { as });
}

describe('backlog role changes', () => {
  test('a READY task keeps its stage, grill and READY approval, and records one role-change receipt', () => {
    const { project } = fixtures.ready();
    const before = status(project, 'DH-1');
    const saved = setRole(project, 'DH-1', 'po', 'human:alice', 'claude:coord');
    const after = status(project, 'DH-1');
    assert.equal(after.stage, 'READY');
    assert.notEqual(after.version, before.version);
    assert.equal(saved.version, after.version);
    assert.equal(after.gates.find((g) => g.into === 'READY').ok, true);
    assert.deepEqual(after.gates.find((g) => g.into === 'READY').reasons, []);
    // One new version and one role-change receipt, and no new draft receipt: the saver did not draft the new version.
    const h = history(project, 'DH-1');
    const changes = h.filter((r) => r.type === 'role-change');
    assert.equal(changes.length, 1);
    assert.equal(h.filter((r) => r.type === 'draft').length, 1);
    const receipt = receiptOf(project, changes[0].receipt);
    assert.deepEqual([receipt.from, receipt.to, receipt.attestation], [before.version, after.version, 'roles-only']);
    assert.deepEqual(receipt.roles, { po: 'human:alice', owner: 'human:robert', coordinator: 'claude:coord', implementer: 'pool:agents' });
    // The owner in force at the from version, and after the edit, is pinned, so a later default change cannot unseat it.
    assert.deepEqual([receipt.ownerInForce, receipt.ownerAfter], ['human:robert', 'human:robert']);
    // Both versions are on the ledger as snapshots that hash to their names, so the receipt can be verified later.
    for (const version of [receipt.from, receipt.to]) {
      const snapshot = snapshotOf(project, version);
      assert.equal(snapshot.version, version);
      assert.equal(sha256(canonical(snapshot.values)), version);
    }
    assert.ok(!task(project, ['groom', 'DH-1', '--json']).findings.some((f) => f.rule === 'ready-invalidated'));
  });

  test('a READY task keeps its stage when the implementer or the coordinator moves', () => {
    const { project } = fixtures.ready();
    setRole(project, 'DH-1', 'implementer', 'human:robert', 'claude:coord');
    assert.equal(status(project, 'DH-1').stage, 'READY');
    setRole(project, 'DH-1', 'coordinator', 'claude:other', 'claude:coord');
    const after = status(project, 'DH-1');
    assert.equal(after.stage, 'READY');
    assert.equal(roleChanges(project, 'DH-1').length, 2);
  });

  test('a claimed task keeps its claim and stays IMPLEMENTING when po, then implementer, move', () => {
    const { project } = fixtures.claimed();
    const claim = history(project, 'DH-1').find((r) => r.type === 'claim');
    assert.equal(status(project, 'DH-1').stage, 'IMPLEMENTING');
    setRole(project, 'DH-1', 'po', 'human:alice', 'claude:coord');
    let now = status(project, 'DH-1');
    assert.equal(now.stage, 'IMPLEMENTING');
    assert.equal(now.claim.actor.id, 'codex:w1');
    assert.equal(now.claim.receipt, claim.receipt);
    // The claim is judged by the implementer its own version named, so moving the field does not unseat it.
    setRole(project, 'DH-1', 'implementer', 'human:robert', 'claude:coord');
    now = status(project, 'DH-1');
    assert.equal(now.stage, 'IMPLEMENTING');
    assert.equal(now.claim.actor.id, 'codex:w1');
    assert.equal(roleChanges(project, 'DH-1').length, 2);
  });

  test('a claimed task\'s claim paths follow a path change recorded after a role-only save', () => {
    const p = fixtures.claimed();
    const { project } = p;
    setRole(project, 'DH-1', 'po', 'human:alice', 'claude:coord');
    task(project, ['paths', 'DH-1', 'src/moved'], { as: 'claude:coord' });
    const after = status(project, 'DH-1');
    assert.equal(after.stage, 'IMPLEMENTING');
    assert.deepEqual(after.claim.paths, ['src/moved']);
    // The path the claim now holds is what a second claim's overlap check reads.
    addTask(p, 'DH-2', { stage: 'READY', path: 'src/moved/file.mjs' });
    assert.match(refused(project, ['claim', 'DH-2'], { as: 'codex:w2' }), /DH-2 paths overlap DH-1/);
  });

  test('a role-only save on a migrated IDEA task keeps it at IDEA', () => {
    const { project } = migratedIdea();
    assert.equal(status(project, 'DH-1').stage, 'IDEA');
    setRole(project, 'DH-1', 'coordinator', 'claude:other', 'claude:coord');
    const after = status(project, 'DH-1');
    assert.equal(after.stage, 'IDEA');
    assert.equal(roleChanges(project, 'DH-1').length, 1);
  });

  test('a REVIEW task stays REVIEW when its coordinator moves', () => {
    const { project } = fixtures.at('REVIEW');
    assert.equal(status(project, 'DH-1').stage, 'REVIEW');
    setRole(project, 'DH-1', 'coordinator', 'claude:other', 'claude:coord');
    const after = status(project, 'DH-1');
    assert.equal(after.stage, 'REVIEW');
    assert.equal(roleChanges(project, 'DH-1').length, 1);
  });

  test('a save that also changes another field or section text keeps today\'s draft and drops the approval', () => {
    const { project } = fixtures.ready();
    const file = taskPath(project, 'DH-1');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^po:.*$/m, 'po: human:alice').replace('Do DH-1.', 'Do DH-1 and more.'));
    task(project, ['save', 'DH-1'], { as: 'claude:coord' });
    assert.equal(roleChanges(project, 'DH-1').length, 0);
    assert.equal(status(project, 'DH-1').stage, 'REFINING');
    assert.equal(drafts(project, 'DH-1').length, 2);
    assert.match(gate(project, 'DH-1', 'READY').reasons.join(), /differs from the grilled one|no PO approval/);
  });

  test('a role-only save by anyone else keeps the draft receipt and moves a READY task back to REFINING', () => {
    const { project } = fixtures.ready();
    setRole(project, 'DH-1', 'po', 'human:alice', 'codex:w1');
    assert.equal(roleChanges(project, 'DH-1').length, 0);
    assert.equal(drafts(project, 'DH-1').length, 2);
    assert.equal(status(project, 'DH-1').stage, 'REFINING');
    assert.match(gate(project, 'DH-1', 'READY').reasons.join(), /no PO approval for the current version/);
  });

  test('a delegate the PO recorded may record a role-only save', () => {
    const { project } = fixtures.ready();
    task(project, ['delegate', '*', '--role', 'po', '--delegate', 'claude:deputy', '--channel', 'chat: roles'], { as: 'human:robert' });
    setRole(project, 'DH-1', 'po', 'human:alice', 'claude:deputy');
    assert.equal(status(project, 'DH-1').stage, 'READY');
    assert.equal(roleChanges(project, 'DH-1').length, 1);
  });

  test('a role-only owner move after the owner accepted is refused with the gate reasons and writes nothing', () => {
    const { project, remote } = fixtures.at('DONE');
    assert.equal(status(project, 'DH-1').stage, 'DONE');
    const tip = ledgerTip(remote);
    const file = taskPath(project, 'DH-1');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^owner:.*$/m, 'owner: human:alice'));
    const stderr = refused(project, ['save', 'DH-1'], { as: 'human:robert' });
    assert.match(stderr, /^task: changing the roles of DH-1 would move it from DONE to ACCEPTANCE; DONE: .*not the owner/);
    assert.equal(ledgerTip(remote), tip);
    assert.equal(status(project, 'DH-1').stage, 'DONE');
    assert.equal(roleChanges(project, 'DH-1').length, 0);
  });

  test('a role-only save that would revive a scope-changed approval is refused', () => {
    const { project, remote } = fixtures.ready();
    task(project, ['scope-change', 'DH-1', '--reason', 'scope grew'], { as: 'human:robert' });
    assert.equal(status(project, 'DH-1').stage, 'REFINING');
    const tip = ledgerTip(remote);
    const file = taskPath(project, 'DH-1');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^po:.*$/m, 'po: human:alice'));
    // The moved po would stop the scope change counting, reviving the approval it invalidated: the save is refused.
    const stderr = refused(project, ['save', 'DH-1'], { as: 'claude:coord' });
    assert.match(stderr, /^task: changing the roles of DH-1 would move it from REFINING to READY;/);
    assert.equal(ledgerTip(remote), tip);
    assert.equal(status(project, 'DH-1').stage, 'REFINING');
    assert.equal(roleChanges(project, 'DH-1').length, 0);
  });

  test('a role-only save that would revive a released claim is refused', () => {
    const { project, remote } = fixtures.claimed();
    task(project, ['release', 'DH-1', '--reason', 'stale claim'], { as: 'claude:coord' });
    assert.equal(status(project, 'DH-1').stage, 'REFINING');
    const tip = ledgerTip(remote);
    const file = taskPath(project, 'DH-1');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^coordinator:.*$/m, 'coordinator: claude:other'));
    // The moved coordinator would stop the release counting and bring the released claim back: the save is refused.
    const stderr = refused(project, ['save', 'DH-1'], { as: 'claude:coord' });
    assert.match(stderr, /^task: changing the roles of DH-1 would move it from REFINING to IMPLEMENTING;/);
    assert.equal(ledgerTip(remote), tip);
    assert.equal(status(project, 'DH-1').stage, 'REFINING');
    assert.equal(roleChanges(project, 'DH-1').length, 0);
  });

  test('a DONE task whose po moves stays DONE instead of reopening', () => {
    const { project } = fixtures.at('DONE');
    setRole(project, 'DH-1', 'po', 'human:alice', 'claude:coord');
    const after = status(project, 'DH-1');
    assert.equal(after.stage, 'DONE');
    assert.equal(roleChanges(project, 'DH-1').length, 1);
  });

  test('a role-only save after a path change chains both receipts and keeps the READY stage', () => {
    const { project } = fixtures.ready();
    task(project, ['paths', 'DH-1', 'src/moved.mjs'], { as: 'claude:coord' });
    setRole(project, 'DH-1', 'po', 'human:alice', 'claude:coord');
    const after = status(project, 'DH-1');
    assert.equal(after.stage, 'READY');
    assert.equal(roleChanges(project, 'DH-1').length, 1);
    const change = roleChanges(project, 'DH-1')[0];
    const paths = history(project, 'DH-1').filter((r) => r.type === 'path-change');
    assert.equal(receiptOf(project, change.receipt).from, receiptOf(project, paths[0].receipt).to);
  });

  test('a migrated READY task keeps its imported stage across a role-only save', () => {
    const { project } = migratedReady();
    assert.equal(status(project, 'DH-1').stage, 'READY');
    setRole(project, 'DH-1', 'coordinator', 'claude:other', 'claude:coord');
    const after = status(project, 'DH-1');
    assert.equal(after.stage, 'READY');
    assert.equal(after.gates.find((g) => g.into === 'READY').legacy, true);
    assert.equal(roleChanges(project, 'DH-1').length, 1);
  });

  test('a role-only save refuses a from-version snapshot the ledger holds but cannot verify, writing nothing', () => {
    const { project, remote } = fixtures.ready();
    const version = status(project, 'DH-1').version;
    git(project, 'fetch', '-q', 'origin');
    importCommits(project, 'refs/remotes/origin/hb/backlog', [{ files: { [`versions/${version}.json`]: JSON.stringify({ version, values: {} }) } }]);
    git(project, 'push', '-q', 'origin', 'refs/remotes/origin/hb/backlog:refs/heads/hb/backlog');
    const tip = ledgerTip(remote);
    const file = taskPath(project, 'DH-1');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^po:.*$/m, 'po: human:alice'));
    const stderr = refused(project, ['save', 'DH-1'], { as: 'claude:coord' });
    assert.match(stderr, /has a version snapshot that does not verify; its history cannot be bridged/);
    assert.equal(ledgerTip(remote), tip);
    assert.equal(roleChanges(project, 'DH-1').length, 0);
  });

  test('a READY task keeps a task recheck recorded on the from version', () => {
    const { project } = fixtures.ready();
    task(project, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(tmp(), 'recheck.json', { subject: 'task', findings: [] })], { as: 'claude:reviewer2' });
    assert.equal(status(project, 'DH-1').stage, 'READY');
    setRole(project, 'DH-1', 'po', 'human:alice', 'claude:coord');
    const after = status(project, 'DH-1');
    assert.equal(after.stage, 'READY');
    assert.equal(status(project, 'DH-1').gates.find((g) => g.into === 'READY').ok, true);
    assert.equal(roleChanges(project, 'DH-1').length, 1);
  });

  test('a role-only save that renames the task file removes the old one', () => {
    const { project } = fixtures.ready();
    const old = taskPath(project, 'DH-1');
    const renamed = path.join(path.dirname(old), 'DH-1 - Renamed file.md');
    fs.renameSync(old, renamed);
    fs.writeFileSync(renamed, fs.readFileSync(renamed, 'utf8').replace(/^po:.*$/m, 'po: human:alice'));
    task(project, ['save', 'DH-1'], { as: 'claude:coord' });
    const files = git(project, 'ls-tree', '-r', '--name-only', 'origin/hb/backlog', '--', 'tasks/').split('\n').filter((f) => /dh-1 - /i.test(f));
    assert.deepEqual(files, ['tasks/DH-1 - Renamed file.md']);
    assert.equal(status(project, 'DH-1').stage, 'READY');
    assert.equal(roleChanges(project, 'DH-1').length, 1);
  });

  test('a role-only save cannot link a child to an accepted task', () => {
    const p = fixtures.at('DONE');
    const { project } = p;
    addTask(p, 'DH-2');
    const file = taskPath(project, 'DH-2');
    fs.writeFileSync(file, setField(fs.readFileSync(file, 'utf8'), 'parent_task_id', 'DH-1').replace(/^po:.*$/m, 'po: human:alice'));
    const stderr = refused(project, ['save', 'DH-2'], { as: 'claude:coord' });
    assert.match(stderr, /cannot link DH-2 to DH-1: accepted task DH-1 is protected; use a dependency or separate follow-up/);
  });

  test('the owner in force from the project default may move the owner', () => {
    const { project } = ownerDefaultEmpty();
    assert.equal(task(project, ['show', 'DH-1', '--json'], { env: WINDOW }).owner, 'human:ann');
    const file = taskPath(project, 'DH-1');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^owner:.*$/m, 'owner: human:alice'));
    task(project, ['save', 'DH-1'], { as: 'human:ann' });
    assert.equal(status(project, 'DH-1').stage, 'READY');
    assert.equal(roleChanges(project, 'DH-1').length, 1);
  });

  test('a later change of the project owner default leaves a role-only save in force', () => {
    const { project } = ownerDefaultEmpty();
    const file = taskPath(project, 'DH-1');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^owner:.*$/m, 'owner: human:alice'));
    task(project, ['save', 'DH-1'], { as: 'human:ann' });
    assert.equal(status(project, 'DH-1').stage, 'READY');
    // The receipt pins human:ann, the owner in force when it was recorded, so the new default does not unseat it.
    task(project, ['role-default', 'owner=human:bob', '--channel', 'chat: bob takes over'], { as: 'human:ann' });
    const after = status(project, 'DH-1');
    assert.equal(after.stage, 'READY');
    assert.equal(status(project, 'DH-1').gates.find((g) => g.into === 'READY').ok, true);
    assert.equal(roleChanges(project, 'DH-1').length, 1);
  });

  test('a cleared owner recorded by the default owner keeps its authority when the default later changes', () => {
    const { project } = ownerDefaultRobert();
    const file = taskPath(project, 'DH-1');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^owner:.*$/m, 'owner:'));
    task(project, ['save', 'DH-1'], { as: 'human:ann' });
    assert.equal(status(project, 'DH-1').stage, 'READY');
    // human:ann is the effective owner after the edit, so the receipt pins it and the new default does not unseat it.
    const receipt = receiptOf(project, roleChanges(project, 'DH-1')[0].receipt);
    assert.deepEqual([receipt.ownerInForce, receipt.ownerAfter], ['human:robert', 'human:ann']);
    task(project, ['role-default', 'owner=human:bob', '--channel', 'chat: bob takes over'], { as: 'human:ann' });
    const after = status(project, 'DH-1');
    assert.equal(after.stage, 'READY');
    assert.equal(status(project, 'DH-1').gates.find((g) => g.into === 'READY').ok, true);
    assert.equal(roleChanges(project, 'DH-1').length, 1);
  });

  test('a role-only save on a closed or paused task is refused before anything is written', () => {
    const closed = fixtures.ready();
    task(closed.project, ['close', 'DH-1', '--kind', 'obsolete', '--reason', 'no longer needed'], { as: 'human:robert' });
    assert.equal(status(closed.project, 'DH-1').stage, 'CLOSED');
    let file = taskPath(closed.project, 'DH-1');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^po:.*$/m, 'po: human:alice'));
    assert.match(refused(closed.project, ['save', 'DH-1'], { as: 'claude:coord' }), /is closed; reopen it with hb task reopen DH-1 .* before its roles change/);

    const paused = fixtures.ready();
    task(paused.project, ['pause', 'DH-1', '--reason', 'waiting for input'], { as: 'claude:coord' });
    assert.equal(status(paused.project, 'DH-1').condition, 'PAUSED');
    file = taskPath(paused.project, 'DH-1');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^po:.*$/m, 'po: human:alice'));
    assert.match(refused(paused.project, ['save', 'DH-1'], { as: 'claude:coord' }), /is paused; resume it before its roles change/);
  });

  test('hb task record refuses to write a role-change receipt by hand', () => {
    const { project } = fixtures.ready();
    const stderr = refused(project, ['record', 'DH-1', 'role-change', '--file', writeJsonFile(tmp(), 'role.json', {})], { as: 'claude:coord' });
    assert.match(stderr, /role-change has its own command: edit the role fields in the task file and run hb task save/);
  });

  test('a role-only save records a missing from-version snapshot so the change verifies', () => {
    const { project } = fixtures.ready();
    const version = status(project, 'DH-1').version;
    git(project, 'fetch', '-q', 'origin');
    importCommits(project, 'refs/remotes/origin/hb/backlog', [{ files: { [`versions/${version}.json`]: null } }]);
    git(project, 'push', '-q', 'origin', 'refs/remotes/origin/hb/backlog:refs/heads/hb/backlog');
    setRole(project, 'DH-1', 'po', 'human:alice', 'claude:coord');
    assert.equal(status(project, 'DH-1').stage, 'READY');
    const restored = snapshotOf(project, version);
    assert.equal(sha256(canonical(restored.values)), version);
    assert.equal(roleChanges(project, 'DH-1').length, 1);
  });
});

// --- the gate's own reading of a role-change receipt ---

const SECTIONS = { description: 'Do it.', scope: 'The change.', excluded: 'Nothing else.', acceptance: [{ checked: false, text: 'It works' }], dod: [{ checked: false, text: 'Tests pass' }], plan: '1. Build it', questions: '' };
const actor = (id) => ({ id, kind: id.startsWith('human:') ? 'human' : 'agent', host: id.split(':')[0], session: `s-${id}`, model: 'm' });

// A READY and claimed task at the `from` roles and a task file at the `to` roles, with the receipts that count for
// both and one role-change receipt bridging them. `receiptRoles` overrides the receipt's four values,
// `snapshotOld: false` leaves the old snapshot out, `describeNext` makes the versions differ in more than the roles,
// and `actorId` is who wrote the role change.
function roleModel({ fromRoles = {}, toRoles = {}, receiptRoles, actorId = 'claude:coord', snapshotOld = true, describeNext, claim = true } = {}) {
  const base = { id: 'DH-1', title: 'DH-1', status: 'IDEA', created_date: '2026-01-01', labels: [], dependencies: [], ordinal: 1,
    po: 'human:robert', owner: 'human:robert', coordinator: 'claude:coord', implementer: 'pool:agents', baseline: 'main', integration: 'main', environment: 'local', permissions: 'none', paths: ['src/a.mjs'] };
  const oldText = renderTask({ ...base, ...fromRoles }, SECTIONS);
  const newText = renderTask({ ...base, ...toRoles }, { ...SECTIONS, ...(describeNext ? { description: describeNext } : {}) });
  const oldVersion = taskVersion(parseTask(oldText)), newVersion = taskVersion(parseTask(newText));
  const files = new Map([['tasks/dh-1 - dh-1.md', newText]]);
  const order = new Map();
  let n = 0;
  const add = (name, data) => {
    files.set(name, JSON.stringify({ task: 'DH-1', at: `2026-01-01T00:00:0${n}.000Z`, role: 'r', harness: { release: 't', scriptHash: 'x' }, ...data }));
    order.set(name, { index: n++, commit: null });
  };
  add('receipts/DH-1/00-draft.json', { type: 'draft', actor: actor('claude:coord'), taskVersion: oldVersion });
  add('receipts/DH-1/01-grill.json', { type: 'grill', actor: actor('claude:reviewer'), taskVersion: oldVersion, findings: [] });
  add('receipts/DH-1/02-po.json', { type: 'po-decision', actor: actor('human:robert'), outcome: 'approve', taskVersion: oldVersion, channel: 'c' });
  if (claim) add('receipts/DH-1/03-claim.json', { type: 'claim', actor: actor('codex:w1'), taskVersion: oldVersion, branch: 'hb/task/DH-1', baseline: 'abc' });
  const to = parseTask(newText), toValues = normativeValues(to);
  add('receipts/DH-1/04-role.json', { type: 'role-change', actor: actor(actorId), from: oldVersion, to: newVersion,
    roles: receiptRoles ?? Object.fromEntries(ROLE_FIELDS.map((k) => [k, toValues[k]])), ownerInForce: parseTask(oldText).meta.owner ?? '',
    ownerAfter: to.meta.owner ?? '', attestation: 'roles-only' });
  if (snapshotOld) files.set(`versions/${oldVersion}.json`, JSON.stringify({ version: oldVersion, values: normativeValues(parseTask(oldText)) }));
  files.set(`versions/${newVersion}.json`, JSON.stringify({ version: newVersion, values: normativeValues(to) }));
  const model = buildModel(files, order);
  const d = deriveTask(model, 'DH-1', { repo: null, memo: new Map() });
  return { model, d, oldVersion, newVersion, receipt: 'receipts/DH-1/04-role.json' };
}

test('a verified role change keeps the READY approval and the claim counting', () => {
  const { d } = roleModel({ toRoles: { po: 'human:alice', implementer: 'human:alice' } });
  assert.equal(d.stage, 'IMPLEMENTING');
  assert.equal(d.gates.find((g) => g.into === 'READY').ok, true);
  assert.equal(d.gates.find((g) => g.into === 'IMPLEMENTING').ok, true);
  assert.equal(d.claim.actor.id, 'codex:w1');
});

test('a role change whose values differ from the new version, or whose versions differ in more, bridges nothing', () => {
  for (const options of [
    { receiptRoles: { po: 'human:wrong', owner: 'human:robert', coordinator: 'claude:coord', implementer: 'pool:agents' } },
    { describeNext: 'Something else entirely.' },
    { snapshotOld: false },
  ]) {
    const { d } = roleModel({ toRoles: { po: 'human:alice' }, ...options });
    assert.equal(d.stage, 'REFINING', JSON.stringify(options));
    assert.match(d.gates.find((g) => g.into === 'READY').reasons.join(), /no PO approval for the current version/);
  }
});

test('a role change by anyone but the coordinator, PO, owner or a delegate is ignored', () => {
  const { d, receipt } = roleModel({ toRoles: { po: 'human:alice' }, actorId: 'claude:someone' });
  assert.equal(d.stage, 'REFINING');
  assert.ok(d.ignored.some((x) => x.receipt === receipt && x.reason === 'claude:someone is not the coordinator, the PO, the owner or a delegate'));
});

test('the owner in force may move the owner, and a cleared role is a valid value', () => {
  const moved = roleModel({ toRoles: { owner: 'human:alice' }, actorId: 'human:robert' });
  assert.equal(moved.d.stage, 'IMPLEMENTING');
  assert.equal(moved.d.claim.actor.id, 'codex:w1');
  // The newly named owner may record the change too.
  const named = roleModel({ toRoles: { owner: 'human:alice' }, actorId: 'human:alice' });
  assert.equal(named.d.stage, 'IMPLEMENTING');
  // An empty role is a value like any other: clearing the owner keeps the bridge.
  const cleared = roleModel({ fromRoles: { owner: 'human:robert' }, toRoles: { owner: '' }, actorId: 'human:robert' });
  assert.equal(cleared.d.stage, 'IMPLEMENTING');
});

test('a role change is refused in the ledger when its roles or its owner pins are malformed', () => {
  const base = { id: 'DH-1', title: 'DH-1', status: 'IDEA', created_date: '2026-01-01', labels: [], dependencies: [], ordinal: 1,
    po: 'human:robert', owner: 'human:robert', coordinator: 'claude:coord', implementer: 'pool:agents', baseline: 'main', integration: 'main', environment: 'local', permissions: 'none', paths: ['src/a.mjs'] };
  const text = renderTask(base, SECTIONS);
  const version = taskVersion(parseTask(text));
  const fields = { at: '2026-01-01T00:00:00.000Z', role: 'r', harness: {}, task: 'DH-1', type: 'role-change', actor: actor('claude:coord'), from: version, to: 'f'.repeat(64), attestation: 'roles-only' };
  const roles = { po: 'a', owner: 'b', coordinator: 'c', implementer: 'd' };
  const pins = { ownerInForce: 'human:robert', ownerAfter: 'human:robert' };
  const cases = [
    [{ roles: { ...roles, implementer: 1 }, ...pins }, /roles must name po, owner, coordinator and implementer as text/],
    [{ roles: { po: 'a', owner: 'b', coordinator: 'c' }, ...pins }, /roles must name po, owner, coordinator and implementer as text/],
    [{ roles: 'roles', ...pins }, /roles must name po, owner, coordinator and implementer as text/],
    [{ roles, ownerAfter: 'human:robert', ownerInForce: 1 }, /ownerInForce must name the owner in force/],
    [{ roles, ownerInForce: 'human:robert', ownerAfter: 1 }, /ownerAfter must name the owner in force/],
  ];
  for (const [bad, expected] of cases) {
    const files = new Map([['tasks/dh-1 - dh-1.md', text], ['receipts/DH-1/00-role.json', JSON.stringify({ ...fields, ...bad })]]);
    const model = buildModel(files, new Map([['receipts/DH-1/00-role.json', { index: 0, commit: null }]]));
    assert.ok(model.errors.some((e) => expected.test(e)), JSON.stringify(bad));
  }
});
