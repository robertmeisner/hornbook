// hornbook-adjudicate: selection, the in-run proposal gate, the coordinator's digest confirmation, and deferred findings.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { TEST_TMP } from './temp-root.mjs';
import path from 'node:path';
import { builderIdentity } from '../src/build.mjs';
import { importHost } from '../src/host.mjs';
import { installWorkflows, ledgerFiles, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { clone, commitOnTaskBranch, fixtures, gate, git, refine, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { placeStandIn, standInBytes } from './stand-in-binary.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const GATE = path.join(ROOT, 'components/workflows/.shared/gate.mjs');
const sha = (b) => createHash('sha256').update(b).digest('hex');
const status = (p, id = 'DH-1') => task(p, ['status', id, '--json']);
const history = (p, id = 'DH-1') => task(p, ['history', '--task', id, '--json']).history;
const tip = (p) => git(p, 'ls-remote', 'origin', 'refs/heads/hb/backlog').split(/\s/)[0];
const blob = (p, ref) => spawnSync('git', ['cat-file', 'blob', ref], { cwd: p, windowsHide: true }).stdout;
const gateRun = (p, args, input) => spawnSync(process.execPath, [GATE, ...args], { cwd: p, encoding: 'utf8', input, windowsHide: true });
const accept = (f) => ({ disposition: 'accepted', reason: 'the finding is right', evidence: [`evidence/${f.receipt}`] });

function grill(p, findings, as = 'claude:reviewer') {
  task(p, ['record', 'DH-1', 'grill', '--file', writeJsonFile(tmp(), 'g.json', { findings })], { as, env: { HB_SESSION: `s-${as}` } });
  return history(p).filter((r) => r.type === 'grill').at(-1).receipt;
}

// The in-run part of the workflow without a provider: load-findings, then the proposer's output through save-adjudication.
function propose(p, subject, run, decide = accept, id = 'DH-1') {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'hb-adj-'));
  const art = path.join(root, 'artifacts/runs', run);
  fs.mkdirSync(art, { recursive: true });
  fs.writeFileSync(path.join(art, 'provenance.json'), JSON.stringify({ run }));
  const load = gateRun(p, ['load-findings', art, id, subject]);
  if (load.status !== 0) return { load };
  const selection = JSON.parse(fs.readFileSync(path.join(art, 'selection.json'), 'utf8'));
  return save(p, { run, root, art, selection }, { findings: selection.findings.map((f) => ({ receipt: f.receipt, finding: f.finding, ...decide(f) })) });
}

function save(p, prop, output) {
  const res = gateRun(p, ['save-adjudication', prop.art], typeof output === 'string' ? output : JSON.stringify(output));
  const file = path.join(prop.art, 'proposal.json');
  const bytes = fs.existsSync(file) ? fs.readFileSync(file) : null;
  return { ...prop, res, file, bytes, digest: bytes && sha(bytes) };
}

const confirm = (p, prop, as, { subject = 'task', digest = prop.digest, fail = false } = {}) => task(p,
  ['adjudicate', 'DH-1', '--run', prop.run, '--subject', subject, '--proposal', prop.file, '--digest', digest, '--artifacts', prop.art, '--json'], { as, fail });

// Claims DH-1 after a task adjudication and PO approval, commits once and records a batch review.
function toReview(p, findings) {
  const prop = propose(p, 'task', 'ready-run');
  confirm(p, prop, 'claude:coord');
  task(p, ['ready', 'DH-1', '--channel', 'chat: "Publish READY"'], { as: 'human:robert' });
  task(p, ['claim', 'DH-1'], { as: 'codex:w1' });
  const base = status(p).batchBaseline, head = commitOnTaskBranch(p, 'DH-1');
  git(p, 'push', '-q', 'origin', 'work-DH-1'); // a worktree run's base must be on origin, as a real launch needs (DH-1127)
  task(p, ['record', 'DH-1', 'review', '--file', writeJsonFile(tmp(), 'r.json', { base, head, findings })], { as: 'claude:reviewer' });
  return head;
}

describe('hornbook-adjudicate confirmation', () => {
  test('the digest, the coordinator, pauses and ledger changes are checked; retries are idempotent', () => {
    const { project: p } = fixtures.tasks(1);
    grill(p, [{ id: 'F1', severity: 'blocker', text: 'a' }, { id: 'F2', severity: 'blocker', text: 'b' }]);
    const a = propose(p, 'task', 'run-a');
    const before = tip(p);
    assert.match(confirm(p, a, 'claude:coord', { digest: 'abc', fail: true }), /64-character/);
    assert.match(confirm(p, a, 'claude:coord', { digest: sha('other'), fail: true }), /not the inspected/);
    assert.match(confirm(p, a, 'claude:coord', { subject: 'code', fail: true }), /subject task, expected code/);
    assert.match(confirm(p, a, 'codex:w1', { fail: true }), /codex:w1 is not the coordinator/);
    // A dry run of a valid confirmation reports the adjudication and writes nothing.
    const dryArgs = ['adjudicate', 'DH-1', '--run', a.run, '--subject', 'task', '--proposal', a.file, '--digest', a.digest, '--artifacts', a.art, '--dry-run'];
    assert.match(task(p, dryArgs, { as: 'claude:coord' }), /^dry run: would write/);
    const dry = task(p, [...dryArgs, '--json'], { as: 'claude:coord' });
    assert.equal(dry.command, 'adjudicate');
    assert.deepEqual(dry.receipts.map((r) => r.receipt.type), ['adjudication']);
    assert.equal(tip(p), before);
    assert.match(task(p, ['delegate', 'DH-1', '--role', 'coordinator', '--delegate', 'codex:d', '--channel', 'x'], { as: 'claude:coord', fail: true }), /would count on no task.*nothing recorded/);
    assert.match(confirm(p, a, 'codex:d', { fail: true }), /not the coordinator/, 'only a human coordinator can delegate');
    task(p, ['pause', 'DH-1', '--reason', 'hold'], { as: 'claude:coord' });
    assert.match(confirm(p, a, 'claude:coord', { fail: true }), /paused/);
    task(p, ['resume', 'DH-1', '--channel', 'chat: go'], { as: 'human:robert' });
    // A new review of the task adds a finding: the earlier proposal is stale.
    grill(p, [{ id: 'F9', severity: 'blocker', text: 'c' }], 'claude:reviewer2');
    assert.match(confirm(p, a, 'claude:coord', { fail: true }), /stale.*F9 has no disposition/);
    // A hand adjudication resolves a finding the proposal still weighs.
    const b = propose(p, 'task', 'run-b');
    const g2 = history(p).filter((r) => r.type === 'grill').at(-1).receipt;
    task(p, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(tmp(), 'h.json', { subject: 'task', dispositions: [{ receipt: g2, finding: 'F9', disposition: 'rejected', note: 'n/a' }] })], { as: 'claude:coord' });
    assert.match(confirm(p, b, 'claude:coord', { fail: true }), /stale.*F9 is not an open material finding/);
    // A new version and a new coordinator.
    const c = propose(p, 'task', 'run-c');
    refine(p, 'DH-1', 'claude:coord', { coordinator: 'human:lead', description: 'Do DH-1 well.' });
    assert.match(confirm(p, c, 'claude:coord', { fail: true }), /not the coordinator/);
    const d = propose(p, 'task', 'run-d');
    const e = propose(p, 'task', 'run-e');
    assert.match(confirm(p, d, 'claude:coord', { fail: true }), /not the coordinator \(human:lead\)/);
    task(p, ['delegate', 'DH-1', '--role', 'coordinator', '--delegate', 'claude:deputy', '--channel', 'chat: you weigh findings'], { as: 'human:lead' });
    const ok = confirm(p, d, 'claude:deputy');
    const r = JSON.parse(blob(p, `origin/hb/backlog:${ok.receipt}`));
    assert.equal(r.actor.id, 'claude:deputy');
    assert.equal(r.role, 'coordinator');
    assert.equal(r.run, 'run-d');
    assert.equal(r.subject, 'task');
    assert.equal(r.taskVersion, status(p).version);
    assert.equal(r.proposalDigest, d.digest);
    assert.deepEqual(r.sources, [...new Set(d.selection.findings.map((f) => f.receipt))].sort().map((receipt) => ({ receipt, hash: d.selection.findings.find((f) => f.receipt === receipt).hash })));
    assert.deepEqual(r.dispositions.map((x) => [x.finding, x.disposition, x.reason, x.evidence.length]), d.selection.findings.map((f) => [f.finding, 'accepted', 'the finding is right', 1]));
    // An identical retry returns the same receipt without writing, although the selection is now empty.
    const at = tip(p);
    const again = confirm(p, d, 'claude:deputy');
    assert.equal(again.receipt, ok.receipt);
    assert.equal(again.unchanged, true);
    assert.equal(tip(p), at);
    assert.match(confirm(p, d, 'human:lead', { fail: true }), /already adjudicated .* different/);
    const changed = save(p, d, { findings: d.selection.findings.map((f) => ({ receipt: f.receipt, finding: f.finding, ...accept(f), reason: 'another reason' })) });
    assert.match(confirm(p, changed, 'claude:deputy', { fail: true }), /already adjudicated .* different/);
    assert.match(confirm(p, e, 'claude:deputy', { fail: true }), /stale/, 'a second run over the consumed selection');
    assert.equal(tip(p), at);
  });

  test('two clones confirming over the same selection: exactly one adjudication is written', async () => {
    const p = fixtures.tasks(1);
    grill(p.project, [{ id: 'F1', severity: 'blocker', text: 'a' }]);
    const reject = () => ({ disposition: 'rejected', reason: 'not a defect', evidence: ['evidence/task.json'] });
    const a = propose(p.project, 'task', 'race-a', accept);
    const b = propose(p.project, 'task', 'race-b', reject);
    const second = clone(p.root, p.remote, 'second');
    // Processes: a confirmation race needs separate programs pushing at the same time.
    const run = (cwd, prop) => new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(cwd, '.harness/bin/task.mjs'), 'adjudicate', 'DH-1', '--run', prop.run, '--subject', 'task', '--proposal', prop.file, '--digest', prop.digest, '--artifacts', prop.art, '--as', 'claude:coord'], { cwd, env: { ...process.env, HB_ACTOR: '' }, windowsHide: true });
      let err = '';
      child.stderr.on('data', (x) => (err += x));
      child.on('close', (code) => resolve({ run: prop.run, code, err }));
    });
    const results = await Promise.all([run(p.project, a), run(second, b)]);
    assert.equal(results.filter((x) => x.code === 0).length, 1, JSON.stringify(results));
    assert.match(results.find((x) => x.code !== 0).err, /stale/);
    assert.equal(history(p.project).filter((r) => r.type === 'adjudication').length, 1);
  });
});

// The stand-in binary's lock asset, read and hashed once per test file.
let standin;
const standinAsset = () => (standin ??= { name: path.basename(process.execPath), sha256: sha(standInBytes()) });

// A linked node binary stands in for Archon: it prints the run detail and logs its arguments.
function fakeArchon(p, root, run, prop, subject) {
  const home = path.join(root, 'home');
  const plat = `${process.platform}-${process.arch}`;
  const archon = path.join(home, '.dev-harness/tools/archon/test', path.basename(process.execPath));
  fs.mkdirSync(path.dirname(archon), { recursive: true });
  // A hard link is the same executable without copying the whole binary; another filesystem falls back to a copy.
  placeStandIn(archon);
  const relDir = path.join(p, '.harness/releases/test');
  fs.mkdirSync(relDir, { recursive: true });
  const gates = { 'hornbook-adjudicate': ['provenance', 'final-gate'] };
  writeWorkflows(relDir, gates);
  // The stand-in's lock asset is the hardlinked node binary, hashed once per test file instead of once per fixture.
  const tools = { archon: { version: 'test', bin: { [plat]: path.basename(process.execPath) }, assets: { [plat]: standinAsset() } } };
  const lockFingerprint = writeLock(relDir, tools);
  const content = releaseContent(relDir);
  const builder = builderIdentity();
  fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify({ release: 'test', content, lockFingerprint, builder }));
  fs.writeFileSync(path.join(p, '.harness/ledger.json'), JSON.stringify({ release: 'test', files: ledgerFiles(relDir), preexisting: {}, reused: {} }));
  fs.writeFileSync(path.join(relDir, 'release.json'), JSON.stringify({ id: 'test', content, lockFingerprint, skills: {}, gates, tools }));
  // The project holds the workflow files its ledger names, committed: a run is refused when its tree lacks one (DH-829).
  installWorkflows(p, relDir);
  git(p, 'add', '-f', '.harness/active.json', '.harness/ledger.json', ...Object.keys(ledgerFiles(relDir)));
  git(p, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'release fixture');
  const baseline = git(p, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(prop.art, 'provenance.json'), JSON.stringify({ run, release: 'test', lockFingerprint, builder, baseline }));
  importHost(ROOT, builder, { HB_HOME: home });
  const wt = path.join(root, 'wt');
  fs.mkdirSync(wt);
  installWorkflows(wt, relDir);
  const fixture = path.join(root, 'detail.json');
  const detail = (over = {}) => fs.writeFileSync(fixture, JSON.stringify({ workflow_name: 'hornbook-adjudicate', status: 'completed', user_message: `DH-1 ${subject}`, working_path: wt, checkout_baseline: { commit: baseline },
    transcript_path: `${prop.root}/logs/${run}.jsonl`, runs: [], nodes: [{ nodeId: 'provenance', state: 'completed' }, { nodeId: 'final-gate', state: 'completed' }], ...over }));
  // Only the copied binary acts as Archon; every other node process is unaffected.
  const shim = path.join(root, 'archon-shim.cjs');
  const argv = path.join(root, 'archon-argv.jsonl');
  fs.writeFileSync(shim, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) { if (require('path').basename(process.argv[1] ?? '') === 'project') { process.stdout.write('{"projects":[]}'); process.exit(0); } const fs = require('fs'); fs.appendFileSync(${JSON.stringify(argv)}, JSON.stringify(process.argv.slice(2)) + '\\n'); process.stdout.write(fs.readFileSync(${JSON.stringify(fixture)}, 'utf8')); process.exit(0); }`);
  const env = { ...process.env, HB_HOME: home, HB_ACTOR: '', NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` };
  const hb = (...args) => spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'run', ...args, '--project', p], { encoding: 'buffer', env, windowsHide: true });
  detail();
  const started = () => fs.readFileSync(argv, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((a) => a[0] === 'run'); // argv[1] is the resolved 'workflow' path under node
  return { hb, detail, started };
}
const err = (r) => r.stderr.toString();

describe('hb run with hornbook-adjudicate', () => {
  test('a code run starts from the current branch, not the task branch, and is confirmed like a task run', () => {
    const { project: p, root } = fixtures.tasks(1);
    grill(p, [{ id: 'F1', severity: 'blocker', text: 'a' }]);
    const head = toReview(p, [{ id: 'R1', severity: 'blocker', text: 'breaks' }]);
    const run = '66666666-7777-8888-9999-000000000000';
    const prop = propose(p, 'code', run, () => ({ disposition: 'rejected', reason: 'x.txt is fine', evidence: [`${head}:src/x.txt:1`] }));
    assert.equal(prop.res.status, 0, prop.res.stderr);
    const { hb, started } = fakeArchon(p, root, run, prop, 'code');
    const r = hb('hornbook-adjudicate', '--task', 'DH-1', '--as', 'claude:coord');
    assert.equal(r.status, 0, err(r));
    assert.equal(JSON.parse(r.stdout.toString()).run, run);
    const proposal = hb('--check', run, '--as', 'claude:coord');
    assert.equal(proposal.status, 0, err(proposal));
    assert.ok(proposal.stdout.equals(prop.bytes));
    const [args] = started();
    assert.equal(args.at(-1), 'DH-1 code');
    assert.equal(args[args.indexOf('--base') + 1], git(p, 'branch', '--show-current').trim(), 'the base is the current branch');
    const ok = hb('--check', run, '--as', 'claude:coord', '--digest', prop.digest);
    assert.equal(ok.status, 0, err(ok));
    assert.deepEqual(task(p, ['findings', 'DH-1', '--subject', 'code', '--json']).findings, []);
  });
});


test('an owner-appointed coordinator confirms a code adjudication for another claimant', () => {
  const { project: p } = fixtures.tasks(1);
  grill(p, [{ id: 'F0', severity: 'blocker', text: 'scope' }]);
  toReview(p, [{ id: 'F1', severity: 'blocker', text: 'code defect' }]);
  const proposal = propose(p, 'code', 'appointed-code');
  const actor = 'codex:appointed';
  assert.match(confirm(p, proposal, actor, { subject: 'code', fail: true }), /not the coordinator/);
  task(p, ['delegate', 'DH-1', '--role', 'owner', '--delegate', actor, '--channel', 'chat: delegated'], { as: 'human:robert' });
  task(p, ['appoint-coordinator', 'DH-1', '--delegate', actor, '--channel', 'chat: appointed'], { as: actor });
  confirm(p, proposal, actor, { subject: 'code' });
  assert.equal(status(p).open.code.length, 0);
  assert.equal(status(p).claim.actor.id, 'codex:w1');
});
