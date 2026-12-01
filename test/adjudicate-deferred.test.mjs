// hornbook-adjudicate: selection, the in-run proposal gate, the coordinator's digest confirmation, and deferred findings.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { TEST_TMP } from './temp-root.mjs';
import path from 'node:path';
import { builderIdentity } from '../src/build.mjs';
import { importHost } from '../src/host.mjs';
import { installWorkflows, ledgerFiles, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { commitOnTaskBranch, fixtures, gate, git, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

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
  const base = status(p).batchBaseline;
  const head = commitOnTaskBranch(p, 'DH-1');
  task(p, ['record', 'DH-1', 'review', '--file', writeJsonFile(tmp(), 'r.json', { base, head, findings })], { as: 'claude:reviewer' });
  return head;
}

describe('deferred findings', () => {
  test('stay blocking at READY, VERIFY and the integration recheck until accepted or rejected', () => {
    const { project: p } = fixtures.tasks(1);
    const defer = (f) => ({ disposition: 'deferred', reason: 'needs the owner', evidence: [`evidence/${f.receipt}`] });
    grill(p, [{ id: 'F1', severity: 'blocker', text: 'a' }]);
    confirm(p, propose(p, 'task', 'defer-task', defer), 'claude:coord');
    assert.match(task(p, ['ready', 'DH-1', '--channel', 'chat: go'], { as: 'human:robert', fail: true }), /DH-1 is not READY: unadjudicated material findings: .*#F1 \(deferred\)/);
    assert.match(gate(p, 'DH-1', 'READY').reasons.join(), /unadjudicated material findings: .*#F1 \(deferred\)/);
    assert.equal(task(p, ['findings', 'DH-1', '--json']).findings.length, 1, 'a deferred finding is selected again');
    const head = toReview(p, [{ id: 'R1', severity: 'blocker', text: 'breaks' }]);
    assert.equal(status(p).gates.find((g) => g.into === 'READY').ok, true);
    confirm(p, propose(p, 'code', 'defer-code', defer), 'claude:coord', { subject: 'code' });
    assert.match(gate(p, 'DH-1', 'VERIFY').reasons.join(), /#R1 \(deferred\)/);
    // A hand adjudication by someone other than the coordinator does not count.
    const review = history(p).find((r) => r.type === 'review').receipt;
    task(p, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(tmp(), 'x.json', { subject: 'code', dispositions: [{ receipt: review, finding: 'R1', disposition: 'rejected' }] })], { as: 'codex:w1' });
    assert.ok(status(p).ignored.some((x) => /codex:w1 is not the coordinator/.test(x.reason)));
    assert.match(gate(p, 'DH-1', 'VERIFY').reasons.join(), /#R1 \(deferred\)/);
    confirm(p, propose(p, 'code', 'reject-code', () => ({ disposition: 'rejected', reason: 'fine', evidence: [`${head}:src/x.txt`] })), 'claude:coord', { subject: 'code' });
    assert.equal(status(p).stage, 'VERIFY');
    // Integrate with a fixup and recheck the integrated head.
    git(p, 'checkout', '-q', 'main');
    git(p, 'pull', '-q', 'origin', 'main');
    const before = git(p, 'rev-parse', 'HEAD');
    git(p, 'merge', '-q', '--squash', 'origin/hb/task/DH-1');
    fs.writeFileSync(path.join(p, 'src/extra.txt'), 'fixup\n');
    git(p, 'add', '-A');
    git(p, 'commit', '-qm', 'integrate with a fixup');
    git(p, 'push', '-q', 'origin', 'main');
    const integrated = git(p, 'rev-parse', 'HEAD');
    task(p, ['record', 'DH-1', 'verify', '--file', writeJsonFile(tmp(), 'v.json', { integrated, integration: 'main', range: { base: before, head: integrated }, reviewedHead: head, checks: [] })], { as: 'claude:coord' });
    task(p, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(tmp(), 'c.json', { subject: 'code', head: integrated, findings: [{ id: 'I1', severity: 'blocker', text: 'fixup breaks x' }] })], { as: 'claude:reviewer' });
    assert.deepEqual(task(p, ['findings', 'DH-1', '--json']).findings.map((f) => [f.finding, f.head]), [['I1', integrated]]);
    confirm(p, propose(p, 'code', 'defer-int', defer), 'claude:coord', { subject: 'code' });
    assert.match(gate(p, 'DH-1', 'ACCEPTANCE').reasons.join(), /integration recheck: .*#I1 \(deferred\)/);
    confirm(p, propose(p, 'code', 'accept-int', (f) => ({ ...accept(f), evidence: [`${integrated}:src/extra.txt:1`] })), 'claude:coord', { subject: 'code' });
    assert.match(gate(p, 'DH-1', 'ACCEPTANCE').reasons.join(), /accepted integration findings need independent repair evidence/);
    const source = history(p).filter((r) => r.type === 'recheck').at(-1).receipt;
    fs.writeFileSync(path.join(p, 'src/extra.txt'), 'repaired\n');
    git(p, 'add', 'src/extra.txt');
    git(p, 'commit', '-qm', 'repair integration');
    git(p, 'push', '-q', 'origin', 'main');
    const repaired = git(p, 'rev-parse', 'HEAD');
    task(p, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(tmp(), 'repair.json', { subject: 'code', head: repaired, findings: [], coverage: [{ receipt: source, finding: 'I1', result: 'resolved' }] })], { as: 'claude:reviewer' });
    task(p, ['record', 'DH-1', 'verify', '--file', writeJsonFile(tmp(), 'v2.json', { integrated: repaired, integration: 'main', range: { base: before, head: repaired }, reviewedHead: head, checks: [] })], { as: 'claude:coord' });
    assert.equal(status(p).stage, 'ACCEPTANCE');
  });
});

// A linked node binary stands in for Archon: it prints the run detail and logs its arguments.
function fakeArchon(p, root, run, prop, subject) {
  const home = path.join(root, 'home');
  const plat = `${process.platform}-${process.arch}`;
  const archon = path.join(home, '.dev-harness/tools/archon/test', path.basename(process.execPath));
  fs.mkdirSync(path.dirname(archon), { recursive: true });
  placeStandIn(archon);
  const relDir = path.join(p, '.harness/releases/test');
  fs.mkdirSync(relDir, { recursive: true });
  const gates = { 'hornbook-adjudicate': ['provenance', 'final-gate'] };
  writeWorkflows(relDir, gates);
  const tools = { archon: { version: 'test', bin: { [plat]: path.basename(process.execPath) } } };
  const lockFingerprint = writeLock(relDir, tools);
  const content = releaseContent(relDir);
  const builder = builderIdentity();
  fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify({ release: 'test', content, lockFingerprint, builder }));
  fs.writeFileSync(path.join(p, '.harness/ledger.json'), JSON.stringify({ release: 'test', files: ledgerFiles(relDir), preexisting: {}, reused: {} }));
  fs.writeFileSync(path.join(relDir, 'release.json'), JSON.stringify({ id: 'test', content, lockFingerprint, skills: {}, gates, tools }));
  git(p, 'add', '-f', '.harness/active.json', '.harness/ledger.json');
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
