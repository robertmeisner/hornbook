// DH-642: a path-only change keeps a groomed, READY or claimed task's evidence counting across the versions it
// records, refuses an overlapping active claim without writing, and stays within the coordinator's or PO's authority.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { canonical, normativeValues, parseTask, renderTask, sha256, taskFileName, taskVersion } from '../components/backlog/lib/format.mjs';
import { buildModel, deriveTask } from '../components/backlog/lib/state.mjs';
import { clone, commitOnTaskBranch, fixtures, gate, git, importCommits, ledgerTip, run, task, taskPath } from './backlog-helpers.mjs';

// A read reuses the clone's latest fetch: writes always fetch, so the origin refs are current without one per read.
const WINDOW = { HB_FETCH_WINDOW: '30' };
const history = (project, id, env = WINDOW) => task(project, ['history', '--task', id, '--json'], { env }).history;
const pathChanges = (project, id, env = WINDOW) => history(project, id, env).filter((r) => r.type === 'path-change');
const drafts = (project, id) => history(project, id).filter((r) => r.type === 'draft');
const receiptOf = (project, file) => JSON.parse(git(project, 'show', `origin/hb/backlog:${file}`));
const snapshotOf = (project, version) => JSON.parse(git(project, 'show', `origin/hb/backlog:versions/${version}.json`));
const status = (project, id, env = WINDOW) => task(project, ['status', id, '--json'], { env });
const gateOf = (project, id, into) => status(project, id).gates.find((g) => g.into === into);
const claimOf = (project, id, env = WINDOW) => task(project, ['who', '--json'], { env }).claims.find((c) => c.task === id);
const refused = (project, args, opts) => { const res = run(project, args, opts); assert.equal(res.status, 1, res.stdout + res.stderr); return res.stderr; };

// READY or claimed tasks written straight into origin's ledger with the receipts the commands write, so a state costs
// one fast-import instead of a save per task.
const STATE_SECTIONS = { description: 'Do it.', scope: 'The change.', excluded: 'Everything else.', acceptance: [{ checked: false, text: 'It works' }], dod: [{ checked: false, text: 'Tests pass' }], plan: '1. Build it', questions: '' };
const taskMeta = (id, over = {}) => ({ id, title: `Task ${id.slice(3)}`, status: 'REFINING', created_date: '2026-01-01', labels: [], dependencies: [], ordinal: Number(id.slice(3)),
  po: 'human:robert', owner: 'human:robert', coordinator: 'claude:coord', implementer: 'pool:agents', baseline: 'main', integration: 'main', environment: 'local', permissions: 'none', paths: [`src/${id.toLowerCase()}`], ...over });
function ledgerState(tasks) {
  const p = fixtures.tasks(0);
  const files = {};
  const base = Date.now();
  let n = 0;
  const receipt = (id, type, actor, fields, role) => {
    const at = new Date(base + n++ * 1000).toISOString();
    const data = { task: id, type, at, actor: { kind: actor.startsWith('human:') ? 'human' : 'agent', id: actor, host: actor.split(':')[0], model: 'unknown', session: actor === 'codex:rev' ? 'r' : 'unknown' }, role, harness: { release: 'unknown', scriptHash: 'test' }, ...fields };
    files[`receipts/${id}/${at.replace(/[-:]/g, '').replace('.', '')}-${type}-${String(n).padStart(6, '0')}.json`] = JSON.stringify(data);
  };
  for (const t of tasks) {
    const text = renderTask(taskMeta(t.id, t.meta), STATE_SECTIONS);
    const V = taskVersion(parseTask(text));
    files[`tasks/${taskFileName(t.id, `Task ${t.id.slice(3)}`)}`] = text;
    files[`versions/${V}.json`] = JSON.stringify({ version: V, values: normativeValues(parseTask(text)) });
    receipt(t.id, 'draft', 'claude:coord', { taskVersion: V }, 'drafter');
    receipt(t.id, 'grill', 'codex:rev', { taskVersion: V, findings: [] }, 'reviewer');
    receipt(t.id, 'po-decision', 'human:robert', { taskVersion: V, outcome: 'approve', channel: 'chat: approved' }, 'po');
    if (t.claim) receipt(t.id, 'claim', t.claim, { taskVersion: V, branch: `hb/task/${t.id}`, baseline: 'a'.repeat(40), paths: t.meta?.paths ?? [`src/${t.id.toLowerCase()}`] }, 'implementer');
  }
  importCommits(p.remote, 'refs/heads/hb/backlog', [{ files, message: 'path fixture' }]);
  git(p.project, 'fetch', '-q', 'origin');
  return p;
}
// A READY task on the fast lane as an older release filed it: complete from the start, so no draft and no grill receipt.
function fastLaneReady() {
  const p = fixtures.tasks(0);
  const text = renderTask(taskMeta('DH-1', { status: 'READY' }), STATE_SECTIONS);
  const V = taskVersion(parseTask(text));
  const at = new Date().toISOString();
  const actor = (id) => ({ kind: id.startsWith('human:') ? 'human' : 'agent', id, host: id.split(':')[0], model: 'unknown', session: 'unknown' });
  const data = (type, who, role, fields) => JSON.stringify({ task: 'DH-1', type, at, actor: actor(who), role, harness: { release: 'unknown', scriptHash: 'test' }, ...fields });
  const files = {
    [`tasks/${taskFileName('DH-1', 'Task 1')}`]: text,
    [`versions/${V}.json`]: JSON.stringify({ version: V, values: normativeValues(parseTask(text)) }),
    'hb.json': JSON.stringify({ leaseHours: 24, staleDays: 14, maxRunChars: 40000, integration: 'main', fastLane: { enabled: true } }),
    'receipts/DH-1/02-po.json': data('po-decision', 'human:robert', 'po', { taskVersion: V, outcome: 'approve', channel: 'chat: approved' }),
    'receipts/DH-1/03-fast-lane.json': data('fast-lane', 'claude:coord', 'coordinator', { taskVersion: V, attestation: 'observable' }),
  };
  importCommits(p.remote, 'refs/heads/hb/backlog', [{ files, message: 'fast lane fixture' }]);
  git(p.project, 'fetch', '-q', 'origin');
  return p;
}
// A task migrated READY as a legacy import writes it.
function migratedReady(fields = {}) {
  const p = fixtures.tasks(0);
  const text = renderTask(taskMeta('DH-1', { status: 'READY', labels: ['migrated'], ...fields }), STATE_SECTIONS);
  const V = taskVersion(parseTask(text));
  const file = `tasks/${taskFileName('DH-1', 'Task 1')}`;
  const files = {
    [file]: text,
    [`versions/${V}.json`]: JSON.stringify({ version: V, values: normativeValues(parseTask(text)) }),
    'receipts/DH-1/migrated.json': JSON.stringify({ task: 'DH-1', type: 'migrated', at: new Date().toISOString(), actor: { kind: 'agent', id: 'claude:coord', host: 'claude', model: 'unknown', session: 'unknown' }, role: 'coordinator', harness: { release: 'unknown', scriptHash: 'test' }, legacyStage: 'READY', history: `backlog.md#DH-1`, taskVersion: V }),
  };
  importCommits(p.remote, 'refs/heads/hb/backlog', [{ files, message: 'migrated fixture' }]);
  git(p.project, 'fetch', '-q', 'origin');
  return p;
}

describe('backlog path changes', () => {
  test('replaces only the paths of a READY task and records the two computed versions with a paths-only attestation', () => {
    const { project } = fixtures.ready();
    const before = status(project, 'DH-1');
    assert.equal(before.stage, 'READY');
    assert.match(task(project, ['paths', 'DH-1', 'src/new-a.mjs', 'src/new-b.mjs'], { as: 'claude:coord' }),
      /^DH-1 paths changed: [0-9a-f]{64} -> [0-9a-f]{64}\n$/);
    const after = status(project, 'DH-1');
    assert.equal(after.stage, 'READY');
    assert.notEqual(after.version, before.version);
    assert.deepEqual(task(project, ['show', 'DH-1', '--json'], { env: WINDOW }).meta.paths, ['src/new-a.mjs', 'src/new-b.mjs']);
    const [change] = pathChanges(project, 'DH-1');
    assert.equal(change.actor.id, 'claude:coord');
    const receipt = receiptOf(project, change.receipt);
    assert.deepEqual([receipt.from, receipt.to, receipt.paths, receipt.attestation], [before.version, after.version, ['src/new-a.mjs', 'src/new-b.mjs'], 'paths-only']);
    // Both versions are on the ledger as snapshots that hash to their names, so the receipt can be verified later.
    for (const version of [receipt.from, receipt.to]) {
      const snapshot = snapshotOf(project, version);
      assert.equal(snapshot.version, version);
      assert.equal(sha256(canonical(snapshot.values)), version);
    }
    // A second change starts from the first one's result; the PO may make it, and the task stays READY.
    task(project, ['paths', 'DH-1', 'src/third.mjs'], { as: 'human:robert' });
    const changes = pathChanges(project, 'DH-1');
    assert.equal(changes.length, 2);
    assert.equal(receiptOf(project, changes[1].receipt).from, after.version);
    assert.equal(receiptOf(project, changes[1].receipt).to, status(project, 'DH-1').version);
    assert.equal(status(project, 'DH-1').stage, 'READY');
    assert.ok(!task(project, ['groom', 'DH-1', '--json']).findings.some((f) => f.rule === 'ready-invalidated'));
  });

  test('an unrelated edit after a path change breaks continuity, as a hand edit of the paths already does', () => {
    const { project } = fixtures.ready();
    task(project, ['paths', 'DH-1', 'src/moved.mjs'], { as: 'claude:coord' });
    assert.equal(status(project, 'DH-1').stage, 'READY');
    const file = taskPath(project, 'DH-1');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('Do DH-1.', 'Do DH-1 and more.'));
    task(project, ['save', 'DH-1'], { as: 'claude:coord' });
    assert.notEqual(status(project, 'DH-1').stage, 'READY');
    assert.match(gate(project, 'DH-1', 'READY').reasons.join(), /the current version differs from the grilled one and has no recheck/);
    assert.ok(task(project, ['groom', 'DH-1', '--json']).findings.some((f) => f.rule === 'ready-invalidated'));
  });

  test('a hand edit of the paths through save keeps the current behaviour: no path-change receipt and no continuity', () => {
    const { project } = fixtures.ready();
    const file = taskPath(project, 'DH-1');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^paths:.*$/m, 'paths:\n  - src/by-hand.mjs'));
    task(project, ['save', 'DH-1'], { as: 'claude:coord' });
    assert.equal(pathChanges(project, 'DH-1').length, 0);
    assert.notEqual(status(project, 'DH-1').stage, 'READY');
    assert.match(gate(project, 'DH-1', 'READY').reasons.join(), /no recheck/);
  });

  test('only the coordinator, the PO or a recorded delegate may change paths; a refused change writes nothing', () => {
    const { project, remote } = fixtures.ready();
    const tip = ledgerTip(remote);
    assert.match(refused(project, ['paths', 'DH-1', 'src/x.mjs'], { as: 'codex:w1' }),
      /^task: codex:w1 may not change the paths of DH-1; only the coordinator \(claude:coord\), the PO \(human:robert\) or a delegate they recorded may\n$/);
    assert.equal(ledgerTip(remote), tip);
    task(project, ['delegate', '*', '--role', 'po', '--delegate', 'claude:deputy', '--channel', 'chat: paths'], { as: 'human:robert' });
    task(project, ['paths', 'DH-1', 'src/by-deputy.mjs'], { as: 'claude:deputy' });
    assert.equal(status(project, 'DH-1').stage, 'READY');
  });

  test('a fast-lane task keeps its lane, stage and claim across path changes', () => {
    const { project } = fastLaneReady();
    assert.equal(status(project, 'DH-1').stage, 'READY');
    assert.equal(status(project, 'DH-1').fastLane.selected, true);
    task(project, ['paths', 'DH-1', 'src/fast-a.mjs'], { as: 'claude:coord' });
    const ready = status(project, 'DH-1');
    assert.equal(ready.stage, 'READY');
    assert.equal(ready.fastLane.selected, true);
    task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
    assert.equal(status(project, 'DH-1').stage, 'IMPLEMENTING');
    task(project, ['paths', 'DH-1', 'src/fast-b.mjs'], { as: 'human:robert' });
    const claimed = status(project, 'DH-1');
    assert.equal(claimed.stage, 'IMPLEMENTING');
    assert.equal(claimed.fastLane.selected, true);
    assert.deepEqual(claimOf(project, 'DH-1').paths, ['src/fast-b.mjs']);
    assert.equal(pathChanges(project, 'DH-1').length, 2);
    assert.equal(drafts(project, 'DH-1').length, 0);
  });

  test('a fast-lane task without a draft record keeps its approval and claim when only a role changes', () => {
    const { project } = fastLaneReady();
    task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
    const file = taskPath(project, 'DH-1');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^implementer:.*$/m, "implementer: 'human:robert'"));
    task(project, ['save', 'DH-1'], { as: 'claude:coord' });
    const after = status(project, 'DH-1');
    assert.equal(after.stage, 'IMPLEMENTING');
    assert.equal(after.fastLane.selected, true);
    assert.equal(claimOf(project, 'DH-1').actor.id, 'codex:w1');
    assert.equal(drafts(project, 'DH-1').length, 0);
    assert.equal(history(project, 'DH-1').filter((r) => r.type === 'role-change').length, 1);
  });

  test('a closed task without a draft record still gets the ordinary draft when only a role changes', () => {
    const { project } = fastLaneReady();
    task(project, ['close', 'DH-1', '--kind', 'declined', '--reason', 'Not needed'], { as: 'human:robert' });
    const file = taskPath(project, 'DH-1');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^implementer:.*$/m, "implementer: 'codex:w1'"));
    task(project, ['save', 'DH-1'], { as: 'claude:coord' });
    assert.equal(status(project, 'DH-1').stage, 'CLOSED');
    assert.deepEqual(history(project, 'DH-1').map((r) => r.type).filter((t) => t === 'draft' || t === 'role-change'), ['draft']);
  });

  test('an idea is refused as an idea, and nothing is written', () => {
    const { project, remote } = fixtures.tasks(0);
    task(project, ['new', 'An idea'], { as: 'claude:coord' });
    const tip = ledgerTip(remote);
    assert.equal(refused(project, ['paths', 'DH-1', 'src/x.mjs'], { as: 'claude:coord' }), 'task: DH-1 is IDEA; groom it before changing its paths\n');
    assert.equal(ledgerTip(remote), tip);
  });

  test('a migrated READY task keeps its imported stage and admission through a path change', () => {
    const { project } = migratedReady();
    const before = status(project, 'DH-1');
    assert.equal(before.stage, 'READY');
    task(project, ['paths', 'DH-1', 'src/legacy.mjs'], { as: 'claude:coord' });
    const after = status(project, 'DH-1');
    assert.equal(after.stage, 'READY');
    assert.equal(after.gates.find((g) => g.into === 'READY').legacy, true);
    const [change] = pathChanges(project, 'DH-1');
    assert.deepEqual(receiptOf(project, change.receipt).paths, ['src/legacy.mjs']);
    assert.equal(receiptOf(project, change.receipt).from, before.version);
    assert.equal(receiptOf(project, change.receipt).to, after.version);
  });

  test('a fast-lane task keeps its lane but must attest the diff again for the version a path change creates', () => {
    const p = fastLaneReady();
    const { project } = p;
    task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
    const head = commitOnTaskBranch(project, 'DH-1', 'docs/change.md');
    const base = status(project, 'DH-1').batchBaseline;
    // The run and review that bring the claimed task to VERIFY, in one fast-import; the attestations below are the test.
    const at = new Date().toISOString();
    const receipt = (type, who, role, fields) => JSON.stringify({ task: 'DH-1', type, at, actor: { kind: 'agent', id: who, host: who.split(':')[0], model: 'unknown', session: 'unknown' }, role, harness: { release: 'unknown', scriptHash: 'test' }, ...fields });
    importCommits(p.remote, 'refs/heads/hb/backlog', [{ message: 'fast lane verify', files: {
      'receipts/DH-1/run.json': receipt('run', 'codex:w1', 'implementer', { run: 'example', head, verdict: 'pass', claimant: 'codex:w1' }),
      'receipts/DH-1/review.json': receipt('review', 'claude:reviewer', 'reviewer', { base, head, findings: [] }),
    } }]);
    git(project, 'fetch', '-q', 'origin');
    assert.equal(status(project, 'DH-1').stage, 'VERIFY');
    const digest = task(project, ['fast-lane-diff', 'DH-1', '--json']).digest;
    task(project, ['fast-lane-diff', 'DH-1', '--attest', 'eligible', '--digest', digest], { as: 'claude:coord' });
    assert.equal(status(project, 'DH-1').fastLane.eligible, true);
    task(project, ['paths', 'DH-1', 'docs/moved.md'], { as: 'claude:coord' });
    const moved = status(project, 'DH-1');
    assert.equal(moved.stage, 'VERIFY');
    assert.equal(moved.fastLane.selected, true);
    assert.equal(moved.fastLane.eligible, false);
    const again = task(project, ['fast-lane-diff', 'DH-1', '--json']).digest;
    task(project, ['fast-lane-diff', 'DH-1', '--attest', 'eligible', '--digest', again], { as: 'human:robert' });
    assert.equal(status(project, 'DH-1').fastLane.eligible, true);
    assert.equal(pathChanges(project, 'DH-1').length, 1);
    assert.equal(drafts(project, 'DH-1').length, 0);
  });

  test('a claimed task keeps its claim across repeated changes, and the claim reports the new path snapshot', () => {
    const { project } = fixtures.claimed();
    const claim = history(project, 'DH-1').find((r) => r.type === 'claim');
    const claimedVersion = receiptOf(project, claim.receipt).taskVersion;
    assert.deepEqual(claimOf(project, 'DH-1').paths, ['src/dh-1']);
    task(project, ['paths', 'DH-1', 'src/step-1.mjs', 'src/step-2.mjs'], { as: 'claude:coord' });
    assert.equal(status(project, 'DH-1').stage, 'IMPLEMENTING');
    assert.deepEqual(claimOf(project, 'DH-1').paths, ['src/step-1.mjs', 'src/step-2.mjs']);
    assert.deepEqual(task(project, ['path-ownership', 'DH-1', 'src/step-1.mjs', '--json']).paths.map(({ path, status: s }) => [path, s]), [['src/step-1.mjs', 'clear']]);
    const first = pathChanges(project, 'DH-1')[0];
    task(project, ['paths', 'DH-1', 'src/step-3.mjs'], { as: 'human:robert' });
    assert.equal(status(project, 'DH-1').stage, 'IMPLEMENTING');
    assert.deepEqual(claimOf(project, 'DH-1').paths, ['src/step-3.mjs']);
    const changes = pathChanges(project, 'DH-1');
    assert.equal(changes.length, 2);
    assert.equal(receiptOf(project, changes[1].receipt).from, receiptOf(project, first.receipt).to);
    // The claim receipt itself is untouched and still names the first version; the chain carries it to the current one.
    assert.equal(receiptOf(project, claim.receipt).taskVersion, claimedVersion);
    assert.equal(status(project, 'DH-1').gates.find((g) => g.into === 'IMPLEMENTING').ok, true);
  });

  test('a claimed change onto another claim is refused without writes, naming every blocking task', () => {
    // Three claimed tasks, written straight into the ledger; the change below is the behaviour under test.
    const { project, remote } = ledgerState([
      { id: 'DH-1', meta: { status: 'READY', paths: ['src/one.mjs'] }, claim: 'codex:a' },
      { id: 'DH-2', meta: { status: 'READY', paths: ['package-lock.json'] }, claim: 'codex:b' },
      { id: 'DH-3', meta: { status: 'READY', paths: ['package.json'] }, claim: 'codex:c' },
    ]);
    const tip = ledgerTip(remote);
    const held = claimOf(project, 'DH-1').paths;
    const stderr = refused(project, ['paths', 'DH-1', 'src/ok.mjs', 'package-lock.json', 'package.json'], { as: 'claude:coord' });
    assert.match(stderr, /^task: DH-1 paths overlap DH-2, claimed by codex:b: package-lock\.json \(DH-1\) and package-lock\.json \(DH-2\); also DH-3, claimed by codex:c: package\.json \(DH-1\) and package\.json \(DH-3\)\n$/);
    assert.equal(ledgerTip(remote), tip);
    assert.deepEqual(claimOf(project, 'DH-1').paths, held);
  });

  test('a claimed change onto a shared documentation file is allowed and reported, and onto a held source file refused', () => {
    const { project, remote } = ledgerState([
      { id: 'DH-1', meta: { status: 'READY', paths: ['src/one.mjs'] }, claim: 'codex:a' },
      { id: 'DH-2', meta: { status: 'READY', paths: ['docs/shared.md', 'src/shared.mjs'] }, claim: 'codex:b' },
    ]);
    // DH-1356: the same source file as another claim blocks.
    const tip = ledgerTip(remote);
    assert.match(refused(project, ['paths', 'DH-1', 'src/shared.mjs', 'src/own.mjs'], { as: 'claude:coord' }),
      /^task: DH-1 paths overlap DH-2, claimed by codex:b: src\/shared\.mjs \(DH-1\) and src\/shared\.mjs \(DH-2\)\n$/);
    assert.equal(ledgerTip(remote), tip);
    const res = run(project, ['paths', 'DH-1', 'docs/shared.md', 'src/own.mjs'], { as: 'claude:coord' });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stderr, 'note: DH-1 shares docs/shared.md with DH-2; integration lands them one at a time and merges the files\n');
    assert.equal(status(project, 'DH-1').stage, 'IMPLEMENTING');
    assert.deepEqual(claimOf(project, 'DH-1').paths, ['docs/shared.md', 'src/own.mjs']);
  });

  test('changes written from two clones build on each other and leave the claim usable in both', () => {
    const { root, remote, project } = fixtures.claimed();
    const other = clone(root, remote, `clone-${Date.now()}`);
    const first = task(project, ['paths', 'DH-1', 'src/from-one.mjs'], { as: 'claude:coord' });
    assert.match(first, /paths changed/);
    task(other, ['paths', 'DH-1', 'src/from-two.mjs'], { as: 'human:robert' });
    // Another clone pushed after this one's last fetch, so these reads fetch again.
    const fresh = { HB_FETCH_WINDOW: '0' };
    const changes = pathChanges(project, 'DH-1', fresh);
    assert.equal(changes.length, 2);
    assert.equal(receiptOf(project, changes[1].receipt).from, receiptOf(project, changes[0].receipt).to);
    for (const clone of [project, other]) {
      assert.equal(status(clone, 'DH-1', clone === project ? fresh : WINDOW).stage, 'IMPLEMENTING');
      assert.deepEqual(claimOf(clone, 'DH-1', clone === project ? fresh : WINDOW).paths, ['src/from-two.mjs']);
    }
  });

  test('two concurrent changes both land, chained, and the claim stays usable', async () => {
    const { project } = fixtures.claimed();
    const change = (paths, as) => new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(project, '.harness/bin/task.mjs'), 'paths', 'DH-1', ...paths, '--as', as],
        { cwd: project, env: { ...process.env, HB_ACTOR: '', HB_SESSION: '', HB_FETCH_WINDOW: '0' }, windowsHide: true });
      let stdout = '', stderr = '';
      child.stdout.on('data', (d) => { stdout += d; });
      child.stderr.on('data', (d) => { stderr += d; });
      child.on('close', (code) => resolve({ code, stdout, stderr }));
    });
    const results = await Promise.all([change(['src/one.mjs'], 'claude:coord'), change(['src/two.mjs'], 'human:robert')]);
    assert.deepEqual(results.map((r) => r.code), [0, 0], results.map((r) => r.stderr).join(''));
    const changes = pathChanges(project, 'DH-1');
    assert.equal(changes.length, 2);
    assert.equal(receiptOf(project, changes[1].receipt).from, receiptOf(project, changes[0].receipt).to);
    assert.equal(status(project, 'DH-1').stage, 'IMPLEMENTING');
    assert.deepEqual(claimOf(project, 'DH-1').paths, receiptOf(project, changes[1].receipt).paths);
  });
});

// --- the gate's own reading of a path-change receipt ---

const actor = (id) => ({ id, kind: id.startsWith('human:') ? 'human' : 'agent', host: id.split(':')[0], session: `s-${id}`, model: 'm' });
const SECTIONS = { description: 'Do it.', scope: 'The change.', excluded: 'Nothing else.', acceptance: [{ checked: false, text: 'It works' }], dod: [{ checked: false, text: 'Tests pass' }], plan: '1. Build it', questions: '' };

// A READY and claimed task at `old`, and a task file at `next`, with the receipts that count for both and one
// path-change receipt bridging them. `describeNext` makes the snapshots differ in more than paths; `snapshotOld: false`
// leaves the old snapshot out; `actorId` is who wrote the path change.
function continuityModel({ actorId = 'claude:coord', describeNext, snapshotOld = true, receiptPaths = ['src/new.mjs'] } = {}) {
  const meta = (paths) => ({ id: 'DH-1', title: 'DH-1', status: 'IDEA', created_date: '2026-01-01', labels: [], dependencies: [], ordinal: 1,
    po: 'human:robert', owner: 'human:robert', coordinator: 'claude:coord', implementer: 'pool:agents', baseline: 'main', integration: 'main', environment: 'local', permissions: 'none', paths });
  const oldText = renderTask(meta(['src/old.mjs']), SECTIONS);
  const newText = renderTask(meta(['src/new.mjs']), { ...SECTIONS, ...(describeNext ? { description: describeNext } : {}) });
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
  add('receipts/DH-1/02-adjudication.json', { type: 'adjudication', actor: actor('claude:coord'), subject: 'task', dispositions: [] });
  add('receipts/DH-1/03-po.json', { type: 'po-decision', actor: actor('human:robert'), outcome: 'approve', taskVersion: oldVersion, channel: 'c' });
  add('receipts/DH-1/04-claim.json', { type: 'claim', actor: actor('codex:w1'), taskVersion: oldVersion, branch: 'hb/task/DH-1', baseline: 'abc', paths: ['src/old.mjs'] });
  add('receipts/DH-1/05-path.json', { type: 'path-change', actor: actor(actorId), from: oldVersion, to: newVersion, paths: receiptPaths, attestation: 'paths-only' });
  if (snapshotOld) files.set(`versions/${oldVersion}.json`, JSON.stringify({ version: oldVersion, values: normativeValues(parseTask(oldText)) }));
  files.set(`versions/${newVersion}.json`, JSON.stringify({ version: newVersion, values: normativeValues(parseTask(newText)) }));
  const model = buildModel(files, order);
  const d = deriveTask(model, 'DH-1', { repo: null, memo: new Map() });
  return { model, d, oldVersion, newVersion, pathReceipt: 'receipts/DH-1/05-path.json' };
}

test('a verified path change keeps the READY approval and the claim counting, and the claim reports the new paths', () => {
  const { d } = continuityModel();
  assert.equal(d.stage, 'IMPLEMENTING');
  assert.equal(d.gates.find((g) => g.into === 'READY').ok, true);
  assert.equal(d.gates.find((g) => g.into === 'IMPLEMENTING').ok, true);
  assert.deepEqual(d.claim.paths, ['src/new.mjs']);
});

test('a path change by anyone else is ignored, so the old evidence no longer counts for the new version', () => {
  const { d, pathReceipt } = continuityModel({ actorId: 'claude:someone' });
  assert.equal(d.stage, 'REFINING');
  assert.ok(d.ignored.some((x) => x.receipt === pathReceipt && x.reason === 'claude:someone is not the coordinator or PO'));
  assert.match(d.gates.find((g) => g.into === 'READY').reasons.join(), /no PO approval for the current version/);
});

test('a receipt whose snapshots differ in more than paths, whose paths it misnames, or whose old snapshot is missing, bridges nothing', () => {
  for (const options of [{ describeNext: 'Something else entirely.' }, { receiptPaths: ['src/elsewhere.mjs'] }, { snapshotOld: false }]) {
    const { d } = continuityModel(options);
    assert.equal(d.stage, 'REFINING', JSON.stringify(options));
    assert.match(d.gates.find((g) => g.into === 'READY').reasons.join(), /no PO approval for the current version/);
  }
});
