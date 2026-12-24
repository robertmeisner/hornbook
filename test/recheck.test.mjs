// hornbook-recheck: selection and coverage, the in-run proposal, the coordinator's digest confirmation and freshness.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { buildProposal } from '../components/backlog/lib/recheck.mjs';
import { builderIdentity } from '../src/build.mjs';
import { importHost } from '../src/host.mjs';
import { loadManifest } from '../src/manifest.mjs';
import { applyModels, readModelSet, readModels, resolveModels } from '../src/models.mjs';
import { installWorkflows, ledgerFiles, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { commitOnTaskBranch, fixtures, gate, git, refine, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { placeStandIn, standInBytes } from './stand-in-binary.mjs';
import { fixture as laneFixture, originMain } from './lane-fixture.mjs';
import { laneCheck, laneLand, lanePrep } from '../src/lane.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const GATE = path.join(ROOT, 'components/workflows/.shared/gate.mjs');
const sha = (b) => createHash('sha256').update(b).digest('hex');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const status = (p) => task(p, ['status', 'DH-1', '--json']);
const history = (p) => task(p, ['history', '--task', 'DH-1', '--json']).history;
const tip = (p) => git(p, 'ls-remote', 'origin', 'refs/heads/hb/backlog').split(/\s/)[0];
const blob = (p, ref) => spawnSync('git', ['cat-file', 'blob', ref], { cwd: p, windowsHide: true }).stdout;
const gateRun = (p, args, input) => spawnSync(process.execPath, [GATE, ...args], { cwd: p, encoding: 'utf8', input, windowsHide: true });
const rechecks = (p) => history(p).filter((r) => r.type === 'recheck');
const receiptOf = (p, file) => JSON.parse(blob(p, `origin/hb/backlog:${file}`).toString('utf8'));

// Rewrites a ledger receipt in a new commit on the origin backlog branch, as a rewritten ledger would. The bare remote
// is read and extended in place (one fast-import), then one fetch brings the commit to the clone, where later reads look.
const remotes = new Map();
const remoteOf = (p) => {
  if (!remotes.has(p)) remotes.set(p, git(p, 'remote', 'get-url', 'origin'));
  return remotes.get(p);
};
const remoteGit = (remote, ...args) => {
  const r = spawnSync('git', ['--git-dir', remote, ...args], { encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
function rewriteReceipt(p, file, mutate) {
  const remote = remoteOf(p);
  const parent = remoteGit(remote, 'rev-parse', 'refs/heads/hb/backlog');
  const receipt = JSON.parse(remoteGit(remote, 'cat-file', 'blob', `${parent}:${file}`));
  mutate(receipt);
  const data = (bytes) => Buffer.concat([Buffer.from(`data ${bytes.length}\n`), bytes, Buffer.from('\n')]);
  const stream = Buffer.concat([
    Buffer.from('commit refs/heads/hb/backlog\nmark :1\ncommitter t <t@example.com> 1760000000 +0000\n'),
    data(Buffer.from('rewrite receipt\n')), Buffer.from(`from ${parent}\n`),
    Buffer.from(`M 100644 inline ${file}\n`), data(Buffer.from(JSON.stringify(receipt))),
    Buffer.from('get-mark :1\ndone\n'),
  ]);
  const res = spawnSync('git', ['--git-dir', remote, 'fast-import', '--quiet', '--done'], { input: stream, encoding: 'utf8', windowsHide: true });
  assert.equal(res.status, 0, res.stderr);
  git(p, 'fetch', '-q', 'origin');
  return res.stdout.trim().split('\n').find((line) => /^[0-9a-f]{40}$/.test(line));
}

function grill(p, findings, as = 'claude:reviewer') {
  task(p, ['record', 'DH-1', 'grill', '--file', writeJsonFile(tmp(), 'g.json', { findings })], { as, env: { HB_SESSION: `s-${as}` } });
  return history(p).filter((r) => r.type === 'grill').at(-1).receipt;
}

function adjudicate(p, subject, receipt, finding, disposition = 'accepted', as = 'claude:coord') {
  task(p, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(tmp(), 'a.json', { subject, dispositions: [{ receipt, finding, disposition, note: disposition }] })], { as });
}

const target = (p, subject, extra = [], opts = {}) => task(p, ['recheck-target', 'DH-1', '--subject', subject, ...extra, '--json'], opts);

// The artifacts folder of one run, with the provenance its first node writes.
function runFolder(run) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'hb-recheck-'));
  const art = path.join(root, 'artifacts/runs', run);
  fs.mkdirSync(art, { recursive: true });
  fs.writeFileSync(path.join(art, 'provenance.json'), JSON.stringify({ run, provider: 'codex', requestedModel: 'gpt-6.1-sol' }));
  return { root, art, run };
}

// The in-run part of the workflow without a provider: load-recheck, then the reviewer's output through save-recheck.
function load(p, subject, tgt, run, id = 'DH-1') {
  const { root, art } = runFolder(run);
  const res = gateRun(p, ['load-recheck', art, `${id} ${subject} ${tgt}`]);
  const selection = res.status === 0 ? JSON.parse(fs.readFileSync(path.join(art, 'selection.json'), 'utf8')) : null;
  return { root, art, run, target: tgt, selection, res };
}

function save(p, prop, output) {
  const res = gateRun(p, ['save-recheck', prop.art], typeof output === 'string' ? output : JSON.stringify(output));
  const file = path.join(prop.art, 'proposal.json');
  const bytes = fs.existsSync(file) ? fs.readFileSync(file) : null;
  return { ...prop, res, file, bytes, digest: bytes && sha(bytes) };
}

const fixed = () => ({ unresolved: false, note: 'fixed' });
const answered = (selection, decide, newFindings) => ({ selected: selection.findings.map((f) => ({ receipt: f.receipt, finding: f.finding, ...decide(f) })), newFindings });

// A proposal through the real load and save gates, for the cases about those gates.
function propose(p, subject, run, decide = fixed, newFindings = []) {
  const selection = target(p, subject);
  const prop = load(p, subject, selection.target, run);
  if (prop.res.status !== 0) return prop;
  assert.deepEqual(prop.selection, selection, 'the load gate captures the target command\'s own answer, as capture() writes it');
  return save(p, prop, answered(prop.selection, decide, newFindings));
}

const confirm = (p, prop, as, { subject = 'task', target: tgt = prop.target, digest = prop.digest, fail = false } = {}) => task(p,
  ['confirm-recheck', 'DH-1', '--run', prop.run, '--subject', subject, '--target', tgt, '--proposal', prop.file, '--digest', digest, '--artifacts', prop.art, '--json'], { as, fail });

// Cases that are not about the load and save gates start neither: the target command's answer is what the load gate
// writes as selection.json, and the proposal is built in this process with the library the save gate uses.
function capture(p, subject, run, tgt) {
  const selection = target(p, subject, tgt ? ['--head', tgt] : []);
  const folder = runFolder(run);
  fs.writeFileSync(path.join(folder.art, 'selection.json'), JSON.stringify(selection));
  return { ...folder, target: selection.target, selection };
}
const saveBuilt = (prop, output) => {
  const bytes = buildProposal(prop.selection, output, prop.run);
  const file = path.join(prop.art, 'proposal.json');
  fs.writeFileSync(file, bytes);
  return { ...prop, file, bytes, digest: sha(bytes) };
};
function draft(p, subject, run, decide = fixed, newFindings = []) {
  const prop = capture(p, subject, run);
  return saveBuilt(prop, answered(prop.selection, decide, newFindings));
}

// A confirmed code recheck of the task branch head with no selected finding, as DH-985's proof is recorded: its reviewer
// answers `whole` for wholeChangeRead (omitted when null). The head must still need a recheck.
function proven(p, run, whole = true, tgt = undefined) {
  const prop = capture(p, 'code', run, tgt);
  assert.equal(prop.selection.uncovered, true, 'the head still needs a recheck');
  const saved = saveBuilt(prop, { selected: [], newFindings: [], ...(whole === null ? {} : { wholeChangeRead: whole }) });
  return { ...saved, receipt: confirm(p, saved, 'claude:coord', { subject: 'code' }).receipt };
}

// Claims the READY fixture, commits on the task branch and records a batch review with these findings.
function codeAt(p, findings = [], file = 'src/x.txt') {
  task(p, ['claim', 'DH-1'], { as: 'codex:w1' });
  const head = commitOnTaskBranch(p, 'DH-1', file);
  task(p, ['record', 'DH-1', 'review', '--file', writeJsonFile(tmp(), 'r.json', { base: status(p).batchBaseline, head, findings })], { as: 'claude:reviewer' });
  return head;
}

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
  const gates = { 'hornbook-recheck': ['provenance', 'final-gate'] };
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
  const provenanceFile = path.join(prop.art, 'provenance.json');
  const provenance = fs.existsSync(provenanceFile) ? JSON.parse(fs.readFileSync(provenanceFile, 'utf8')) : { run };
  fs.writeFileSync(path.join(prop.art, 'provenance.json'), JSON.stringify({ ...provenance, release: 'test', lockFingerprint, builder, baseline }));
  importHost(ROOT, builder, { HB_HOME: home });
  const wt = path.join(root, 'wt');
  fs.mkdirSync(wt, { recursive: true });
  installWorkflows(wt, relDir);
  const fixture = path.join(root, 'detail.json');
  const detail = (over = {}) => fs.writeFileSync(fixture, JSON.stringify({ workflow_name: 'hornbook-recheck', status: 'completed', user_message: `DH-1 ${subject} ${prop.target}`, working_path: wt, checkout_baseline: { commit: baseline },
    transcript_path: `${prop.root}/logs/${run}.jsonl`, runs: [], nodes: [{ nodeId: 'provenance', state: 'completed' }, { nodeId: 'final-gate', state: 'completed' }], ...over }));
  // Only the copied binary acts as Archon; every other node process is unaffected.
  const shim = path.join(root, 'archon-shim.cjs');
  const argv = path.join(root, 'archon-argv.jsonl');
  fs.writeFileSync(argv, '');
  fs.writeFileSync(shim, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) { if (require('path').basename(process.argv[1] ?? '') === 'project') { process.stdout.write('{"projects":[]}'); process.exit(0); } const fs = require('fs'); fs.appendFileSync(${JSON.stringify(argv)}, JSON.stringify(process.argv.slice(2)) + '\\n'); process.stdout.write(fs.readFileSync(${JSON.stringify(fixture)}, 'utf8')); process.exit(0); }`);
  const env = { ...process.env, HB_HOME: home, HB_ACTOR: '', NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` };
  const hb = (...args) => spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'run', ...args, '--project', p], { encoding: 'buffer', env, windowsHide: true });
  detail();
  const started = () => fs.readFileSync(argv, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((a) => a[0] === 'run');
  return { hb, detail, started };
}
const err = (r) => r.stderr.toString();

describe('hornbook-recheck selection and coverage', () => {
  test('the task proposal selects material accepted findings by receipt and id, and drops those an earlier recheck consumed', () => {
    const { project: p } = fixtures.tasks(1);
    const first = grill(p, [
      { id: 'S1', severity: 'blocker', text: 'the scope is broad' },
      { id: 'S2', severity: 'blocker', text: 'the outcome is missing' },
      { id: 'S3', severity: 'blocker', text: 'a deferred point' },
      { id: 'S4', severity: 'blocker', text: 'a rejected point' },
      { id: 'N1', severity: 'nit', text: 'wording' },
    ]);
    const second = grill(p, [{ id: 'S1', severity: 'blocker', text: 'scope again' }], 'claude:reviewer2');
    for (const receipt of [first, second]) adjudicate(p, 'task', receipt, 'S1');
    adjudicate(p, 'task', first, 'S2');
    adjudicate(p, 'task', first, 'S3', 'deferred');
    adjudicate(p, 'task', first, 'S4', 'rejected');
    const sel = target(p, 'task');
    assert.equal(sel.subject, 'task');
    assert.equal(sel.taskVersion, status(p).version);
    assert.deepEqual(sel.findings.map((f) => [f.receipt, f.finding, f.severity, f.text]).sort(), [
      [first, 'S1', 'blocker', 'the scope is broad'],
      [first, 'S2', 'blocker', 'the outcome is missing'],
      [second, 'S1', 'blocker', 'scope again'],
    ].sort());
    assert.ok(sel.findings.every((f) => f.hash === sha(blob(p, `${sel.ledger}:${f.receipt}`))), 'the hash is of the raw source receipt');
    assert.ok(sel.findings.every((f) => f.disposition.receipt && f.disposition.hash), 'the latest disposition is named by receipt and hash');
    assert.equal(sel.work, true);
    // An independent recheck later than every disposition consumes the selection.
    task(p, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(tmp(), 'rc.json', { subject: 'task', findings: [] })], { as: 'claude:reviewer3' });
    const after = target(p, 'task');
    assert.deepEqual(after.findings, []);
    assert.equal(after.work, false);
    assert.match(after.reason, /is the grilled version|has an independent recheck/);
  });

  test('a task version needs a recheck when it differs from the grilled one, and a drafter-only recheck does not count', () => {
    const { project: p } = fixtures.tasks(1);
    let sel = target(p, 'task');
    assert.equal(sel.work, false);
    assert.equal(sel.uncovered, false);
    assert.match(sel.reason, /no independent grill names a version/);

    grill(p, [{ id: 'F1', severity: 'blocker', text: 'tighten' }]);
    sel = target(p, 'task');
    assert.equal(sel.uncovered, false);
    assert.equal(sel.work, false, 'an unaccepted finding is not selected and the grilled version is covered');
    assert.match(sel.reason, /is the grilled version/);

    refine(p, 'DH-1', 'claude:coord', { description: 'Do DH-1 well.' });
    sel = target(p, 'task');
    assert.equal(sel.uncovered, true);
    assert.equal(sel.work, true);
    assert.match(sel.reason, /differs from the grilled version/);

    task(p, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(tmp(), 'rc.json', { subject: 'task', findings: [] })], { as: 'claude:coord' });
    sel = target(p, 'task');
    assert.equal(sel.uncovered, true);
    assert.match(sel.reason, /written by its drafter; it does not count/);
    assert.match(gate(p, 'DH-1', 'READY').reasons.join('\n'), /no independent recheck: recheck by the drafter/);
  });

  test('a code target is the task branch head, an explicit full commit or a refusal before any run', () => {
    const { project: p } = fixtures.ready();
    task(p, ['claim', 'DH-1'], { as: 'codex:w1' });
    const first = commitOnTaskBranch(p, 'DH-1');
    const branchHead = git(p, 'rev-parse', 'origin/hb/task/DH-1');
    assert.equal(first, branchHead);
    let sel = target(p, 'code');
    assert.equal(sel.head, first);
    assert.equal(sel.target, first);
    const second = commitOnTaskBranch(p, 'DH-1', 'src/y.txt');
    sel = target(p, 'code', ['--head', first]);
    assert.equal(sel.head, first);
    assert.equal(sel.target, first);
    assert.notEqual(second, first);
    assert.match(target(p, 'task', ['--head', first], { fail: true }), /--head is only for --subject code/);
    assert.match(target(p, 'code', ['--head', 'abc123'], { fail: true }), /full commit id of 40 to 64 hexadecimal characters/);
    assert.match(target(p, 'code', ['--head', '0'.repeat(40)], { fail: true }), /is not a commit in this repository/);
  });

  test('code selection captures the batch baseline for a complete multi-commit merge review', () => {
    const { project: p } = fixtures.ready();
    task(p, ['claim', 'DH-1'], { as: 'codex:w1' });
    const baseline = status(p).batchBaseline;
    const first = commitOnTaskBranch(p, 'DH-1', 'src/first.txt');
    const second = commitOnTaskBranch(p, 'DH-1', 'src/second.txt');
    const tree = git(p, 'rev-parse', `${second}^{tree}`);
    const merge = git(p, 'commit-tree', tree, '-p', second, '-p', first, '-m', 'merge');
    const prop = load(p, 'code', merge, 'run-code-range');
    assert.equal(prop.res.status, 0, prop.res.stderr);
    assert.equal(prop.selection.batchBaseline, baseline);
    const diff = git(p, 'diff', '--name-only', prop.selection.batchBaseline, prop.selection.head);
    assert.match(diff, /src\/first\.txt/);
    assert.match(diff, /src\/second\.txt/);
    // DH-985: the target lists its merges, and no eligible proof means the whole change is reviewed as today.
    assert.deepEqual(prop.selection.merges, [merge]);
    assert.equal(prop.selection.covered, null);
    assert.match(prop.selection.coveredReason, /whole change from [0-9a-f]{12} to [0-9a-f]{12} is reviewed as today/);
    const workflow = fs.readFileSync(path.join(ROOT, 'components/workflows/hornbook-recheck/hornbook-recheck.yaml'), 'utf8');
    assert.match(workflow, /git diff <batchBaseline> <head>/);
    assert.match(workflow, /git show --remerge-diff/);
    // The code-subject prompt classifies new blockers against covered.head and names the other exclusions and duties.
    assert.match(workflow, /wholeChangeRead: \{ type: boolean \}/);
    assert.match(workflow, /required: \[selected, newFindings, wholeChangeRead\]/);
    assert.match(workflow, /git diff <covered\.head> <head>/);
    assert.match(workflow, /merge in "merges" that is not in covered\.merges, including a conflict resolution and including one that shows on an unchanged line/);
    assert.match(workflow, /irreversible data loss or security loss reachable from an input/);
    assert.match(workflow, /Any other new defect in covered code is a should finding: report it, never drop it/);
    assert.match(workflow, /inherited from an integration parent, not caused by the task or by the merge, is outside the review/);
    assert.match(workflow, /When "covered" is null, review the whole change for blockers/);
    assert.match(workflow, /return every selected finding exactly once/);
    assert.match(workflow, /for "subject": "task", answer false/);
  });

  test('a branch head is covered by an independent review, a new head needs a recheck, and an off-branch head needs an exact recheck', () => {
    const { project: p } = fixtures.ready();
    task(p, ['claim', 'DH-1'], { as: 'codex:w1' });
    const head = commitOnTaskBranch(p, 'DH-1');
    task(p, ['record', 'DH-1', 'review', '--file', writeJsonFile(tmp(), 'r.json', { base: status(p).batchBaseline, head, findings: [{ id: 'R1', severity: 'blocker', text: 'breaks' }] })], { as: 'claude:reviewer' });
    const review = history(p).filter((r) => r.type === 'review').at(-1).receipt;
    let sel = target(p, 'code');
    assert.deepEqual(sel.findings, [], 'a finding without an adjudication is not selected');
    assert.equal(sel.uncovered, false);
    assert.match(sel.reason, /covered by .*review/);

    adjudicate(p, 'code', review, 'R1');
    sel = target(p, 'code');
    assert.deepEqual(sel.findings.map((f) => f.finding), ['R1']);
    const next = commitOnTaskBranch(p, 'DH-1', 'src/y.txt');
    sel = target(p, 'code');
    assert.equal(sel.head, next);
    assert.equal(sel.uncovered, true);
    assert.equal(sel.work, true);
    assert.match(sel.reason, /not covered by an independent review or recheck/);

    // The task branch moved, so the earlier review no longer covers it; a code recheck at the new head does. One that
    // records no coverage leaves the accepted finding listed (DH-884), and one that records coverage for it consumes it.
    task(p, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(tmp(), 'c.json', { subject: 'code', head: next, findings: [] })], { as: 'claude:reviewer' });
    sel = target(p, 'code');
    assert.equal(sel.uncovered, false);
    assert.deepEqual(sel.findings.map((f) => f.finding), ['R1'], 'a recheck with no coverage does not consume the adjudication');
    assert.equal(sel.work, true);
    task(p, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(tmp(), 'c2.json', { subject: 'code', head: next, findings: [], coverage: [{ receipt: review, finding: 'R1', result: 'resolved' }] })], { as: 'claude:reviewer' });
    sel = target(p, 'code');
    assert.deepEqual(sel.findings, [], 'the recheck holding coverage consumed it');
    assert.equal(sel.work, false);

    // Off the task branch, only a code recheck of that exact commit covers it.
    const elsewhere = git(p, 'rev-parse', 'origin/hb/backlog');
    sel = target(p, 'code', ['--head', elsewhere]);
    assert.equal(sel.uncovered, true);
    assert.match(sel.reason, /has no independent code recheck/);
  });

  test('an accepted code finding stays selected until a later code recheck records coverage for it, resolved or not (DH-884)', () => {
    const { project: p } = fixtures.ready();
    const first = codeAt(p, [{ id: 'F1', severity: 'blocker', text: 'breaks' }, { id: 'F2', severity: 'blocker', text: 'still loose' }]);
    const review = history(p).filter((r) => r.type === 'review').at(-1).receipt;
    adjudicate(p, 'code', review, 'F1');
    adjudicate(p, 'code', review, 'F2');
    const listed = () => target(p, 'code').findings.map((f) => f.finding);
    const recheck = (name, head, coverage) => task(p, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(tmp(), `${name}.json`, { subject: 'code', head, findings: [], ...(coverage && { coverage }) })], { as: 'claude:reviewer' });
    assert.deepEqual(listed(), ['F1', 'F2']);
    // The recheck at the finding's own head records no coverage: this is the stranded shape of a ledger written before
    // DH-884, and the selection is computed from the receipts, so both findings are listed again.
    recheck('same', first);
    assert.deepEqual(listed(), ['F1', 'F2']);
    // A later recheck consumes only the findings it holds coverage for.
    const second = commitOnTaskBranch(p, 'DH-1', 'src/y.txt');
    recheck('none', second);
    assert.deepEqual(listed(), ['F1', 'F2']);
    recheck('resolved', second, [{ receipt: review, finding: 'F1', result: 'resolved' }]);
    assert.deepEqual(listed(), ['F2']);
    // An unresolved result is coverage too, so the finding is no longer selected; it stays owed, a resolved one does not.
    const third = commitOnTaskBranch(p, 'DH-1', 'src/z.txt');
    recheck('unresolved', third, [{ receipt: review, finding: 'F2', result: 'unresolved' }]);
    assert.deepEqual(listed(), []);
    assert.deepEqual(status(p).open.owed.map((f) => f.finding), ['F2']);
  });
});

describe('hornbook-recheck proposal gate', () => {
  test('load snapshots the target, the selected findings and every source receipt byte for byte', () => {
    const { project: p } = fixtures.tasks(1);
    const source = grill(p, [{ id: 'S1', severity: 'blocker', text: 'tighten' }]);
    adjudicate(p, 'task', source, 'S1');
    const tgt = target(p, 'task').target;
    const prop = load(p, 'task', tgt, 'run-load');
    assert.equal(prop.res.status, 0, prop.res.stderr);
    assert.equal(prop.selection.id, 'DH-1');
    assert.equal(prop.selection.subject, 'task');
    assert.equal(prop.selection.taskVersion, tgt);
    assert.deepEqual(prop.selection.findings.map((f) => [f.receipt, f.finding]), [[source, 'S1']]);
    assert.ok(blob(p, `${prop.selection.ledger}:${source}`).equals(fs.readFileSync(path.join(prop.art, 'evidence', source))), 'the source receipt is the ledger blob');
    const { file } = JSON.parse(fs.readFileSync(path.join(prop.art, 'evidence/task.json'), 'utf8'));
    assert.ok(blob(p, `${prop.selection.ledger}:${file}`).equals(fs.readFileSync(path.join(prop.art, 'evidence', file))), 'the task file is the ledger blob');
    const saved = save(p, prop, { selected: [{ receipt: source, finding: 'S1', unresolved: true, note: '  still broad  ' }], newFindings: [{ id: 'N1', severity: 'blocker', text: 'covers too much' }] });
    assert.equal(saved.res.status, 0, saved.res.stderr);
    assert.match(saved.res.stdout, new RegExp(`proposal sha256 ${saved.digest}`));
    assert.deepEqual(JSON.parse(saved.bytes), {
      run: 'run-load', task: 'DH-1', subject: 'task', taskVersion: tgt,
      selected: [{ receipt: source, finding: 'S1', hash: sha(blob(p, `${prop.selection.ledger}:${source}`)), severity: 'blocker', text: 'tighten', unresolved: true, note: 'still broad' }],
      newFindings: [{ id: 'N1', severity: 'blocker', text: 'covers too much' }],
    });
    assert.equal(gateRun(p, ['check-recheck', prop.art]).status, 0);
  });

  test('save refuses missing, duplicate, extra and malformed answers and leaves no proposal', () => {
    const { project: p } = fixtures.tasks(1);
    const source = grill(p, [{ id: 'S1', severity: 'blocker', text: 'a' }, { id: 'S2', severity: 'blocker', text: 'b' }]);
    adjudicate(p, 'task', source, 'S1');
    adjudicate(p, 'task', source, 'S2');
    const tgt = target(p, 'task').target;
    const prop = load(p, 'task', tgt, 'run-gate');
    assert.equal(prop.res.status, 0, prop.res.stderr);
    const [f1, f2] = prop.selection.findings.map((f) => ({ receipt: f.receipt, finding: f.finding, unresolved: false, note: 'fixed' }));
    const file = path.join(prop.art, 'proposal.json');
    const bad = {
      missing: { selected: [f1], newFindings: [] },
      duplicate: { selected: [f1, f1, f2], newFindings: [] },
      extra: { selected: [f1, f2, { ...f1, finding: 'Z9' }], newFindings: [] },
      boolean: { selected: [f1, { ...f2, unresolved: 'yes' }], newFindings: [] },
      'new severity': { selected: [f1, f2], newFindings: [{ id: 'N1', severity: 'nit', text: 'x' }] },
      'new duplicate': { selected: [f1, f2], newFindings: [{ id: 'N1', severity: 'blocker', text: 'x' }, { id: 'N1', severity: 'blocker', text: 'y' }] },
      'new repeats unresolved': { selected: [{ ...f1, unresolved: true }], newFindings: [{ id: 'S1', severity: 'blocker', text: 'x' }] },
      'new empty text': { selected: [f1, f2], newFindings: [{ id: 'N2', severity: 'blocker', text: ' ' }] },
      'not an object': null,
    };
    for (const [name, output] of Object.entries(bad)) {
      const r = save(p, prop, output);
      assert.notEqual(r.res.status, 0, name);
      assert.match(r.res.stderr, /GATE FAILED: proposal refused:/, name);
      assert.equal(r.bytes, null, `${name}: no proposal is left behind`);
    }
    assert.match(save(p, prop, 'not json').res.stderr, /not JSON/);
    // The reviewer can answer only unresolved and a note; every bound field is copied from the selection.
    const restated = save(p, prop, { selected: [{ ...f1, hash: '0'.repeat(64), severity: 'nit', text: 'changed' }, f2], newFindings: [] });
    assert.equal(restated.res.status, 0, restated.res.stderr);
    const got = JSON.parse(restated.bytes).selected[0];
    const want = prop.selection.findings.find((f) => f.finding === 'S1');
    assert.deepEqual([got.hash, got.severity, got.text], [want.hash, want.severity, want.text]);
    assert.equal(got.unresolved, false);
    assert.ok(fs.existsSync(file));
  });

  test('the final gate refuses a proposal whose task version, selection or disposition changed after load', () => {
    const { project: p } = fixtures.tasks(1);
    const source = grill(p, [{ id: 'S1', severity: 'blocker', text: 'a' }]);
    adjudicate(p, 'task', source, 'S1');
    const good = propose(p, 'task', 'run-final');
    assert.equal(good.res.status, 0, good.res.stderr);
    assert.equal(gateRun(p, ['check-recheck', good.art]).status, 0);
    // An edited proposal fails the file check.
    const edited = JSON.parse(good.bytes);
    edited.selected[0].hash = '0'.repeat(64);
    fs.writeFileSync(good.file, JSON.stringify(edited));
    const tampered = gateRun(p, ['check-recheck', good.art]);
    assert.notEqual(tampered.status, 0);
    assert.match(tampered.stderr, /hash differs from the selection/);
    const blank = JSON.parse(good.bytes);
    blank.selected[0].note = ' ';
    fs.writeFileSync(good.file, JSON.stringify(blank));
    const emptyNote = gateRun(p, ['check-recheck', good.art]);
    assert.notEqual(emptyNote.status, 0);
    assert.match(emptyNote.stderr, /the note is empty/);
    // A selected finding added after load fails the freshness check.
    fs.writeFileSync(good.file, good.bytes);
    const late = grill(p, [{ id: 'S9', severity: 'blocker', text: 'late' }], 'claude:reviewer2');
    adjudicate(p, 'task', late, 'S9');
    const stale = gateRun(p, ['check-recheck', good.art]);
    assert.notEqual(stale.status, 0);
    assert.match(stale.stderr, /findings changed since the run loaded them/);
    assert.match(stale.stderr, /S9/);
    // A changed task version fails with the rerun instruction.
    const other = propose(p, 'task', 'run-moved');
    assert.equal(other.res.status, 0, other.res.stderr);
    refine(p, 'DH-1', 'claude:coord', { description: 'Do DH-1, moved.' });
    const moved = gateRun(p, ['check-recheck', other.art]);
    assert.notEqual(moved.status, 0);
    assert.match(moved.stderr, /changed since the run captured it/);
    // A paused task fails.
    const third = propose(p, 'task', 'run-paused');
    task(p, ['pause', 'DH-1', '--reason', 'hold'], { as: 'claude:coord' });
    assert.match(gateRun(p, ['check-recheck', third.art]).stderr, /paused/);
  });

  test('load refuses nothing to recheck, a paused task and a malformed message', () => {
    const { project: p } = fixtures.tasks(1);
    const empty = load(p, 'task', status(p).version, 'run-none');
    assert.notEqual(empty.res.status, 0);
    assert.match(empty.res.stderr, /nothing to recheck/);
    assert.equal(empty.selection, null);
    const source = grill(p, [{ id: 'S1', severity: 'blocker', text: 'a' }]);
    adjudicate(p, 'task', source, 'S1');
    task(p, ['pause', 'DH-1', '--reason', 'hold'], { as: 'claude:coord' });
    const paused = load(p, 'task', status(p).version, 'run-paused');
    assert.notEqual(paused.res.status, 0);
    assert.match(paused.res.stderr, /paused/);
    assert.match(gateRun(p, ['load-recheck', path.join(paused.root, 'artifacts/runs/run-paused'), 'DH-1 task']).stderr, /message must be/);
  });
});

describe('hornbook-recheck confirmation', () => {
  test('nothing is recorded until the digest confirmation, which writes exactly one receipt naming reviewer and coordinator', () => {
    const { project: p } = fixtures.tasks(1);
    const source = grill(p, [{ id: 'S1', severity: 'blocker', text: 'the scope is broad' }, { id: 'S2', severity: 'blocker', text: 'missing outcome' }]);
    adjudicate(p, 'task', source, 'S1');
    adjudicate(p, 'task', source, 'S2');
    const prop = draft(p, 'task', 'run-1', (f) => (f.finding === 'S1' ? { unresolved: true, note: 'still broad' } : { unresolved: false, note: 'fixed' }), [{ id: 'N1', severity: 'blocker', text: 'a new problem' }]);
    assert.equal(rechecks(p).length, 0, 'the workflow records nothing');
    const before = tip(p);
    const out = confirm(p, prop, 'claude:coord');
    assert.equal(out.receipt.startsWith('receipts/DH-1/'), true);
    assert.notEqual(tip(p), before);
    assert.equal(rechecks(p).length, 1, 'exactly one recheck receipt');
    const receipt = receiptOf(p, out.receipt);
    assert.equal(receipt.type, 'recheck');
    assert.equal(receipt.subject, 'task');
    assert.equal(receipt.taskVersion, prop.target);
    assert.equal(receipt.run, 'run-1');
    assert.equal(receipt.proposalDigest, prop.digest);
    assert.equal(receipt.confirmedBy, 'claude:coord');
    assert.deepEqual(receipt.actor, { kind: 'workflow-node', id: 'archon:run-1:review', host: 'unknown', model: 'unknown', session: 'run-1:review' });
    assert.equal(receipt.role, 'reviewer');
    assert.deepEqual(receipt.findings.map((f) => [f.id, f.severity, f.text]), [
      ['S1', 'blocker', 'the scope is broad'],
      ['N1', 'blocker', 'a new problem'],
    ]);
    assert.deepEqual(receipt.findings[0].source, { receipt: source, finding: 'S1' }, 'an unresolved selected finding names its source');
    assert.deepEqual(receipt.sources, [{ receipt: source, hash: sha(blob(p, `${prop.selection.ledger}:${source}`)) }]);
    // The selection is consumed: another recheck of the same version has nothing to do.
    assert.equal(target(p, 'task').work, false);
    // A repeat is unchanged; the same run with another identity is refused.
    const after = tip(p);
    const again = confirm(p, prop, 'claude:coord');
    assert.equal(again.receipt, out.receipt);
    assert.equal(again.unchanged, true);
    assert.equal(tip(p), after);
    assert.match(confirm(p, prop, 'human:robert', { fail: true }), /already confirmed .* different/);
  });

  test('confirmation refuses a bad digest, a non-coordinator, a paused task, a moved version and a changed disposition', () => {
    const { project: p } = fixtures.tasks(1);
    const source = grill(p, [{ id: 'S1', severity: 'blocker', text: 'a' }]);
    adjudicate(p, 'task', source, 'S1');
    const prop = draft(p, 'task', 'run-refuse', () => ({ unresolved: true }));
    assert.match(confirm(p, prop, 'claude:coord', { digest: 'abc', fail: true }), /64-character/);
    assert.match(confirm(p, prop, 'claude:coord', { digest: sha('other'), fail: true }), /not the inspected/);
    assert.match(confirm(p, prop, 'codex:w1', { fail: true }), /is not the coordinator/);
    assert.match(confirm(p, prop, 'claude:coord', { subject: 'code', fail: true }), /the run captured DH-1 task/);
    task(p, ['pause', 'DH-1', '--reason', 'hold'], { as: 'claude:coord' });
    assert.match(confirm(p, prop, 'claude:coord', { fail: true }), /paused/);
    task(p, ['resume', 'DH-1', '--channel', 'chat: go'], { as: 'human:robert' });

    // A normative edit after the proposal moves the captured version.
    refine(p, 'DH-1', 'claude:coord', { description: 'Do DH-1 carefully.' });
    assert.match(confirm(p, prop, 'claude:coord', { fail: true }), /changed since the run captured it/);

    const second = draft(p, 'task', 'run-disposition', () => ({ unresolved: true }));
    adjudicate(p, 'task', source, 'S1', 'rejected');
    assert.match(confirm(p, second, 'claude:coord', { fail: true }), /stale recheck.*S1/);

    // A source receipt rewritten on the ledger also changes the selection the run loaded.
    adjudicate(p, 'task', source, 'S1', 'accepted');
    const third = draft(p, 'task', 'run-receipt', () => ({ unresolved: true }));
    rewriteReceipt(p, source, (r) => { r.findings[0].text = 'rewritten after the run loaded it'; });
    assert.match(confirm(p, third, 'claude:coord', { fail: true }), /stale recheck.*S1/);
    assert.equal(rechecks(p).length, 0);
  });

  test('a code confirmation refuses a captured commit that is gone, and a branch that moved after launch does not refuse', () => {
    const { project: p } = fixtures.ready();
    task(p, ['claim', 'DH-1'], { as: 'codex:w1' });
    const head = commitOnTaskBranch(p, 'DH-1');
    const prop = draft(p, 'code', 'run-code');
    assert.equal(prop.target, head);
    const next = commitOnTaskBranch(p, 'DH-1', 'src/y.txt');
    assert.notEqual(next, head);
    const out = confirm(p, prop, 'claude:coord', { subject: 'code' });
    const receipt = receiptOf(p, out.receipt);
    assert.equal(receipt.subject, 'code');
    assert.equal(receipt.head, head);
    assert.equal(receipt.branch, true, 'the captured commit is an ancestor of the moved task branch');
    assert.equal(target(p, 'code').head, next);
    assert.equal(target(p, 'code').uncovered, true, 'the moved head needs its own recheck');

    // A captured commit that no longer exists cannot be confirmed, even when its proposal is otherwise well formed.
    const run = 'run-gone';
    const root = fs.mkdtempSync(path.join(TEST_TMP, 'hb-recheck-'));
    const art = path.join(root, 'artifacts/runs', run);
    fs.mkdirSync(art, { recursive: true });
    fs.writeFileSync(path.join(art, 'provenance.json'), JSON.stringify({ run }));
    const gone = 'f'.repeat(40);
    const selection = { id: 'DH-1', subject: 'code', head: gone, findings: [] };
    fs.writeFileSync(path.join(art, 'selection.json'), JSON.stringify(selection));
    const bytes = buildProposal(selection, { selected: [], newFindings: [] }, run);
    fs.writeFileSync(path.join(art, 'proposal.json'), bytes);
    assert.match(task(p, ['confirm-recheck', 'DH-1', '--run', run, '--subject', 'code', '--target', gone, '--proposal', path.join(art, 'proposal.json'), '--digest', sha(bytes), '--artifacts', art], { as: 'claude:coord', fail: true }), /is not a commit in this repository/);
  });

  test('a code confirmation records the selected findings as repair coverage at the captured head', () => {
    const { project: p } = fixtures.ready();
    const first = codeAt(p, [{ id: 'F1', severity: 'blocker', text: 'breaks' }]);
    const review = history(p).filter((r) => r.type === 'review').at(-1).receipt;
    adjudicate(p, 'code', review, 'F1');
    assert.match(gate(p, 'DH-1', 'VERIFY').reasons.join('\n'), /accepted findings need independent repair evidence/);
    const second = commitOnTaskBranch(p, 'DH-1', 'src/y.txt');
    const prop = propose(p, 'code', 'run-coverage', () => ({ unresolved: false, note: 'fixed' }));
    assert.equal(prop.res.status, 0, prop.res.stderr);
    const out = confirm(p, prop, 'claude:coord', { subject: 'code' });
    const receipt = receiptOf(p, out.receipt);
    assert.deepEqual(receipt.findings, []);
    assert.deepEqual(receipt.coverage, [{ receipt: review, finding: 'F1', result: 'resolved', sourceHead: first, head: second, branch: true }]);
    assert.doesNotMatch(gate(p, 'DH-1', 'VERIFY').reasons.join('\n'), /accepted findings need independent repair evidence/);
  });

  test('a code confirmation closes a dropped lane candidate\'s accepted finding at a descendant of the reviewed head (DH-883)', () => {
    const { project: p } = fixtures.ready();
    codeAt(p);
    // A lane candidate: a merge of the lane base and the reviewed head, never pushed and left only in the object store.
    const wt = path.join(tmp(), 'lane');
    git(p, 'fetch', '-q', 'origin');
    git(p, 'worktree', 'add', '-q', '--detach', wt, 'origin/main');
    git(wt, 'merge', '-q', '--no-ff', '-m', 'lane candidate', 'origin/hb/task/DH-1');
    const merge = git(wt, 'rev-parse', 'HEAD');
    git(p, 'worktree', 'remove', '--force', wt);
    task(p, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(tmp(), 'm.json', { subject: 'code', head: merge, findings: [{ id: 'F1', severity: 'should', text: 'the merge composed a wrong line' }] })], { as: 'claude:reviewer' });
    const source = rechecks(p).at(-1).receipt;
    adjudicate(p, 'code', source, 'F1');
    const repaired = commitOnTaskBranch(p, 'DH-1', 'src/y.txt');
    const prop = draft(p, 'code', 'run-dropped', () => ({ unresolved: false, note: 'fixed' }));
    assert.deepEqual(prop.selection.findings.map((f) => [f.receipt, f.finding]), [[source, 'F1']]);
    const out = confirm(p, prop, 'claude:coord', { subject: 'code' });
    assert.deepEqual(receiptOf(p, out.receipt).coverage, [{ receipt: source, finding: 'F1', result: 'resolved', sourceHead: merge, head: repaired, branch: true }]);
    assert.deepEqual(status(p).open.owed, []);
  });

  test('a code confirmation records an unresolved finding as unresolved coverage and leaves it open', () => {
    const { project: p } = fixtures.ready();
    const first = codeAt(p, [{ id: 'F2', severity: 'blocker', text: 'still loose' }]);
    const review = history(p).filter((r) => r.type === 'review').at(-1).receipt;
    adjudicate(p, 'code', review, 'F2');
    const second = commitOnTaskBranch(p, 'DH-1', 'src/y.txt');
    const prop = draft(p, 'code', 'run-unresolved', () => ({ unresolved: true, note: 'still loose' }));
    const out = confirm(p, prop, 'claude:coord', { subject: 'code' });
    const receipt = receiptOf(p, out.receipt);
    assert.deepEqual(receipt.findings.map((f) => [f.id, f.severity, f.source]), [['F2', 'blocker', { receipt: review, finding: 'F2' }]]);
    assert.deepEqual(receipt.coverage, [{ receipt: review, finding: 'F2', result: 'unresolved', sourceHead: first, head: second, branch: true }]);
    assert.match(gate(p, 'DH-1', 'VERIFY').reasons.join('\n'), /unadjudicated material findings: .*F2/);
  });

  test('a finding the reviewer still finds unresolved stays open and withdraws READY until it is adjudicated', () => {
    const { project: p } = fixtures.ready();
    const source = history(p).find((r) => r.type === 'grill').receipt;
    const prop = draft(p, 'task', 'run-open', () => ({ unresolved: true, note: 'still broad' }));
    assert.deepEqual(prop.selection.findings.map((f) => f.finding), ['F1']);
    confirm(p, prop, 'claude:coord');
    const state = status(p);
    assert.equal(state.stage, 'REFINING');
    assert.match(state.gates.find((g) => g.into === 'READY').reasons.join('\n'), /unadjudicated material findings: .*F1/);
    const receipt = rechecks(p).at(-1).receipt;
    adjudicate(p, 'task', receipt, 'F1', 'rejected');
    assert.doesNotMatch(gate(p, 'DH-1', 'READY').reasons.join('\n'), /unadjudicated material findings/);
    assert.ok(source);
  });
});

// DH-985: a confirmed code recheck whose reviewer read the whole change is proof; a later one compares against the latest.
describe('hornbook-recheck proof of a full read', () => {
  const claimed = () => {
    const { project: p } = fixtures.ready();
    task(p, ['claim', 'DH-1'], { as: 'codex:w1' });
    let n = 0;
    return { p, baseline: status(p).batchBaseline, next: () => commitOnTaskBranch(p, 'DH-1', `src/p${n++}.txt`) };
  };
  const covered = (p, extra = []) => target(p, 'code', extra).covered;
  // A captured run with a proposal whose reviewer says it read the whole change; nothing is recorded until it is confirmed.
  const open = (p, head, run) => saveBuilt(capture(p, 'code', run, head), { selected: [], newFindings: [], wholeChangeRead: true });
  const runOf = (p, implementers) => task(p, ['record', 'DH-1', 'run', '--file', writeJsonFile(tmp(), 'run.json', { run: 'impl-run', head: target(p, 'code').head, verdict: 'pass', implementers })], { as: 'claude:coord' });

  test('a confirmed recheck whose reviewer read the whole change is proof, and the next load captures the latest one or null', () => {
    const { p, baseline, next } = claimed();
    const first = next();
    const sel = target(p, 'code');
    assert.equal(sel.covered, null);
    assert.deepEqual(sel.merges, []);
    assert.match(sel.coveredReason, /whole change from [0-9a-f]{12} to [0-9a-f]{12} is reviewed as today/);
    const one = proven(p, 'run-proof-1', true, first);
    assert.equal(JSON.parse(one.bytes).wholeChangeRead, true);
    assert.deepEqual(receiptOf(p, one.receipt).reviewedRange, { base: baseline, head: first, merges: [] });
    const second = next();
    const loaded = load(p, 'code', second, 'run-captures');
    assert.equal(loaded.res.status, 0, loaded.res.stderr);
    assert.deepEqual(loaded.selection.covered, { receipt: one.receipt, hash: sha(blob(p, `${loaded.selection.ledger}:${one.receipt}`)), head: first, base: baseline, merges: [] });
    assert.deepEqual(loaded.selection.merges, []);
    // The latest eligible proof wins, also when the target is further along.
    const two = proven(p, 'run-proof-2', true, second);
    next();
    assert.equal(covered(p).receipt, two.receipt);
    assert.equal(covered(p).head, second);
    assert.match(target(p, 'task', ['--covered', two.receipt], { fail: true }), /--covered is only for --subject code/);
  });

  test('a proof holds the merges it read, and a later head over the same merges keeps it', () => {
    const { p, baseline, next } = claimed();
    const [a, b] = [next(), next()];
    const tree = git(p, 'rev-parse', `${b}^{tree}`);
    const merge = git(p, 'commit-tree', tree, '-p', b, '-p', a, '-m', 'merge');
    const one = proven(p, 'run-merge', true, merge);
    assert.deepEqual(receiptOf(p, one.receipt).reviewedRange, { base: baseline, head: merge, merges: [merge] });
    const child = git(p, 'commit-tree', tree, '-p', merge, '-m', 'child');
    const sel = target(p, 'code', ['--head', child]);
    assert.deepEqual(sel.merges, [merge]);
    assert.deepEqual(sel.covered, { receipt: one.receipt, hash: sha(blob(p, `${sel.ledger}:${one.receipt}`)), head: merge, base: baseline, merges: [merge] });
  });

  test('confirmation records reviewedRange only for wholeChangeRead true; false, missing and non-boolean answers prove nothing', () => {
    const { p, next } = claimed();
    const no = proven(p, 'run-false', false, next());
    const missing = proven(p, 'run-missing', null, next());
    assert.equal('wholeChangeRead' in JSON.parse(missing.bytes), false, 'a code output without the field builds the proposal as before');
    for (const r of [no, missing]) assert.equal('reviewedRange' in receiptOf(p, r.receipt), false);
    const third = next();
    assert.equal(covered(p), null);
    const refused = save(p, load(p, 'code', third, 'run-bad'), { selected: [], newFindings: [], wholeChangeRead: 'yes' });
    assert.match(refused.res.stderr, /wholeChangeRead must be true or false/);
    assert.equal(refused.bytes, null);
    // A task proposal never carries it, even when the reviewer answers true.
    const asked = buildProposal({ id: 'DH-1', subject: 'task', taskVersion: 'v', findings: [] }, { selected: [], newFindings: [], wholeChangeRead: true }, 'run-task');
    assert.equal('wholeChangeRead' in JSON.parse(asked), false);
  });

  test('a candidate that fails an eligibility condition is skipped, and the latest eligible proof stays covered', () => {
    const { p, baseline, next } = claimed();
    const first = next();
    const good = proven(p, 'run-good', true, first);
    const second = next();
    // A hand-recorded recheck names every field of a proof but was not written by a hornbook-recheck confirmation.
    task(p, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(tmp(), 'h.json', { subject: 'code', head: second, findings: [], run: 'run-hand', proposalDigest: sha('x'), confirmedBy: 'claude:coord', reviewedRange: { base: baseline, head: second, merges: [] } })], { as: 'claude:reviewer' });
    assert.equal(covered(p).receipt, good.receipt, 'a hand-recorded receipt is skipped');
    // One newer proof, rewritten on the ledger one condition at a time; the last rewrite makes it eligible again.
    const third = next();
    const proof = proven(p, 'run-x', true, third);
    const range = { base: baseline, head: third, merges: [] };
    const asRange = (name, value, want = good.receipt) => {
      rewriteReceipt(p, proof.receipt, (r) => { if (value === undefined) delete r.reviewedRange; else r.reviewedRange = value; });
      assert.equal(covered(p).receipt, want, name);
    };
    asRange('no reviewedRange', undefined);
    asRange('another batch baseline', { ...range, base: 'a'.repeat(40) });
    asRange('a head that is not its own', { ...range, head: first });
    asRange('a differing merge list', { ...range, merges: ['b'.repeat(40)] });
    asRange('the eligible range', range, proof.receipt);
    // The same proof is skipped for a target it is not an ancestor of, and once an implementer is named as its author.
    const sibling = git(p, 'commit-tree', git(p, 'rev-parse', `${baseline}^{tree}`), '-p', baseline, '-m', 'sibling');
    assert.equal(covered(p, ['--head', sibling]), null);
    assert.match(target(p, 'code', ['--head', sibling]).coveredReason, /reviewed as today/);
    runOf(p, ['archon:run-x:review']);
    assert.equal(covered(p).receipt, good.receipt, 'an implementer wrote it');
  });

  test('a batch baseline or merge list that cannot be read stops the load with an error naming it', () => {
    const { project: p } = fixtures.ready();
    const base = git(p, 'rev-parse', 'origin/main');
    assert.match(target(p, 'code', ['--head', base], { fail: true }), /has no batch baseline/);
    const none = load(p, 'code', base, 'run-no-baseline');
    assert.notEqual(none.res.status, 0);
    assert.match(none.res.stderr, /has no batch baseline/);
    assert.equal(none.selection, null);
    // A baseline git cannot resolve stops it at the merge list.
    task(p, ['claim', 'DH-1'], { as: 'codex:w1' });
    const claim = history(p).find((r) => r.type === 'claim').receipt;
    const head = commitOnTaskBranch(p, 'DH-1');
    rewriteReceipt(p, claim, (r) => { r.baseline = '0'.repeat(40); });
    assert.match(target(p, 'code', [], { fail: true }), /cannot list the merges of 0{40}\.\.[0-9a-f]{40}/);
    const stopped = load(p, 'code', head, 'run-no-merges');
    assert.notEqual(stopped.res.status, 0);
    assert.match(stopped.res.stderr, /cannot list the merges of 0{40}\.\./);
    assert.equal(stopped.selection, null);
  });

  test('a newer proof recorded after load, or one that appears when none was captured, neither refuses nor replaces the captured basis', () => {
    const { p, next } = claimed();
    const first = next();
    const [n1, n2] = [open(p, first, 'run-n1'), open(p, first, 'run-n2')];
    assert.equal(n1.selection.covered, null);
    confirm(p, n2, 'claude:coord', { subject: 'code' });
    assert.equal(gateRun(p, ['check-recheck', n1.art]).status, 0, 'a proof that appeared after a null capture does not refuse');
    const r1 = confirm(p, n1, 'claude:coord', { subject: 'code' }).receipt;
    const second = next();
    const [a, b] = [open(p, second, 'run-a'), open(p, second, 'run-b')];
    assert.equal(a.selection.covered.receipt, r1);
    const newer = confirm(p, b, 'claude:coord', { subject: 'code' }).receipt;
    assert.equal(covered(p).receipt, newer, 'a fresh load would capture the newer proof');
    assert.equal(covered(p, ['--covered', r1]).receipt, r1, 'the captured proof is revalidated, not replaced');
    const gated = gateRun(p, ['check-recheck', a.art]);
    assert.equal(gated.status, 0, gated.stderr);
    const out = confirm(p, a, 'claude:coord', { subject: 'code' });
    assert.equal(receiptOf(p, out.receipt).reviewedRange.head, second);
  });

  test('the final gate and confirmation refuse a captured proof that stopped counting and a changed batch baseline', () => {
    const { p, next } = claimed();
    // Three proofs, each captured by the run opened after it, then each invalidated in another way.
    const cases = ['hash', 'merges', 'implementer'].map((name) => {
      const proof = proven(p, `run-${name}`, true, next());
      return { name, proof, run: open(p, next(), `open-${name}`) };
    });
    assert.ok(cases.every((c) => c.run.selection.covered.receipt === c.proof.receipt));
    const recorded = rechecks(p).length;
    runOf(p, ['archon:run-implementer:review']);
    rewriteReceipt(p, cases[0].proof.receipt, (r) => { r.note = 'edited after the run loaded it'; });
    rewriteReceipt(p, cases[1].proof.receipt, (r) => { r.reviewedRange.merges = ['d'.repeat(40)]; });
    const want = { hash: /captured proof \S+ changed since the run loaded it/, merges: /no longer counts: its recorded merges differ/, implementer: /no longer counts: an implementer wrote it/ };
    for (const { name, run } of cases) {
      const gated = gateRun(p, ['check-recheck', run.art]);
      assert.notEqual(gated.status, 0, name);
      assert.match(gated.stderr, want[name], name);
      assert.match(confirm(p, run, 'claude:coord', { subject: 'code', fail: true }), want[name], name);
    }
    // A batch baseline other than the captured one refuses at both.
    const moved = open(p, next(), 'open-baseline');
    const file = path.join(moved.art, 'selection.json');
    fs.writeFileSync(file, JSON.stringify({ ...moved.selection, batchBaseline: 'c'.repeat(40) }));
    assert.match(gateRun(p, ['check-recheck', moved.art]).stderr, /batch baseline changed since the run loaded it/);
    assert.match(confirm(p, moved, 'claude:coord', { subject: 'code', fail: true }), /stale recheck.*batch baseline changed since the run loaded it/);
    assert.equal(rechecks(p).length, recorded, 'nothing was recorded');
  });
});

// DH-1205: when only merges of the task's integration branch follow the last independent review or code recheck, the
// recheck reads those merges' own resolutions with `git show --remerge-diff` instead of the whole change again.
describe('hornbook-recheck merge scope (DH-1205)', () => {
  // Commits on local main by appending to `file`, pushes it, then merges origin/main into the task branch and pushes.
  // A conflicting merge is resolved with `resolve`, which is what changes the task's patch.
  function mergeMain(p, { file = 'app.txt', text = 'main edit', resolve } = {}) {
    git(p, 'fetch', '-q', 'origin');
    git(p, 'checkout', '-q', 'main');
    fs.appendFileSync(path.join(p, file), `${text}\n`);
    git(p, 'add', file);
    git(p, 'commit', '-qm', `main ${text}`);
    git(p, 'push', '-q', 'origin', 'main');
    git(p, 'fetch', '-q', 'origin');
    git(p, 'checkout', '-q', '-B', `resolve-${file.replace(/\W/g, '-')}`, 'origin/hb/task/DH-1');
    const merged = spawnSync('git', ['merge', '-q', '--no-commit', '--no-ff', 'origin/main'], { cwd: p, encoding: 'utf8', windowsHide: true });
    if (resolve === undefined) assert.equal(merged.status, 0, merged.stderr);
    else {
      assert.notEqual(merged.status, 0, 'the fixture merge conflicts');
      fs.writeFileSync(path.join(p, file), resolve);
    }
    git(p, 'add', '-A');
    git(p, 'commit', '-qm', `merge main into DH-1 (${text})`);
    git(p, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/task/DH-1');
    const merge = git(p, 'rev-parse', 'HEAD');
    git(p, 'checkout', '-q', 'main');
    git(p, 'fetch', '-q', 'origin');
    return merge;
  }

  // A merge of a side branch the integration branch does not hold, pushed to the task branch.
  function mergeSide(p) {
    git(p, 'fetch', '-q', 'origin');
    git(p, 'checkout', '-q', '-B', 'side', 'origin/main');
    fs.writeFileSync(path.join(p, 'side.txt'), 'side\n');
    git(p, 'add', 'side.txt');
    git(p, 'commit', '-qm', 'side work');
    const side = git(p, 'rev-parse', 'HEAD');
    git(p, 'checkout', '-q', '-B', 'side-merge', 'origin/hb/task/DH-1');
    git(p, 'merge', '-q', '--no-ff', '-m', 'merge side', side);
    git(p, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/task/DH-1');
    const merge = git(p, 'rev-parse', 'HEAD');
    git(p, 'checkout', '-q', 'main');
    git(p, 'fetch', '-q', 'origin');
    return merge;
  }

  const reviewAt = (p, head, findings = [], as = 'claude:reviewer') => task(p, ['record', 'DH-1', 'review', '--file', writeJsonFile(tmp(), 'r.json', { base: status(p).batchBaseline, head, findings })], { as });

  // An independent review of the branch head, then a conflicted merge of main that changes the task's patch.
  function reviewedMerge() {
    const { project: p } = fixtures.ready();
    task(p, ['claim', 'DH-1'], { as: 'codex:w1' });
    const reviewed = commitOnTaskBranch(p, 'DH-1', 'app.txt');
    reviewAt(p, reviewed);
    const merge = mergeMain(p, { resolve: 'v1\ntask resolution\n' });
    return { p, reviewed, merge };
  }

  test('a refresh merge whose resolution changes the patch is scoped to that merge', () => {
    const { p, reviewed, merge } = reviewedMerge();
    const sel = target(p, 'code');
    assert.equal(sel.head, merge);
    assert.equal(sel.uncovered, true);
    assert.deepEqual(sel.findings, []);
    assert.deepEqual(sel.mergeScope, { from: reviewed, merges: [merge] });
    const text = task(p, ['recheck-target', 'DH-1', '--subject', 'code']);
    assert.match(text, new RegExp(`merge scope: from ${reviewed}`));
    assert.match(text, new RegExp(merge));
    assert.match(text, /git show --remerge-diff <merge>/);
  });

  test('a plain commit after a merge, a merge of another branch and a selected finding carry no merge scope', () => {
    // A plain commit after the merge.
    const a = reviewedMerge();
    const plain = commitOnTaskBranch(a.p, 'DH-1', 'src/plain.txt');
    let sel = target(a.p, 'code');
    assert.equal(sel.head, plain);
    assert.equal(sel.uncovered, true);
    assert.equal(sel.mergeScope ?? null, null);
    assert.match(sel.reason, /not covered by an independent review or recheck/);

    // A merge whose second parent the integration branch does not hold.
    const b = reviewedMerge();
    const sideMerge = mergeSide(b.p);
    sel = target(b.p, 'code');
    assert.equal(sel.head, sideMerge);
    assert.equal(sel.uncovered, true);
    assert.equal(sel.mergeScope ?? null, null);

    // A target with a selected finding.
    const { project: p } = fixtures.ready();
    codeAt(p, [{ id: 'F1', severity: 'blocker', text: 'breaks' }], 'app.txt');
    const review = history(p).filter((r) => r.type === 'review').at(-1).receipt;
    adjudicate(p, 'code', review, 'F1');
    const merge = mergeMain(p, { resolve: 'v1\ntask resolution\n' });
    sel = target(p, 'code');
    assert.equal(sel.head, merge);
    assert.deepEqual(sel.findings.map((f) => f.finding), ['F1']);
    assert.equal(sel.uncovered, true);
    assert.equal(sel.mergeScope ?? null, null);
  });

  // A merge as a landing makes it (DH-2842): the first parent is the line of the landing, which starts at origin/main and
  // holds another task's change of the same paragraph; the second parent is `head`. Nothing is pushed.
  function landingMerge(p, head) {
    git(p, 'fetch', '-q', 'origin');
    git(p, 'checkout', '-q', '-B', 'landing', 'origin/main');
    fs.appendFileSync(path.join(p, 'app.txt'), 'another task\n');
    git(p, 'commit', '-qam', 'Integrate another task');
    const merged = spawnSync('git', ['merge', '-q', '--no-commit', '--no-ff', head], { cwd: p, encoding: 'utf8', windowsHide: true });
    assert.notEqual(merged.status, 0, 'the fixture merge conflicts');
    fs.writeFileSync(path.join(p, 'app.txt'), 'both tasks\n');
    git(p, 'commit', '-qam', 'Integrate DH-1');
    const merge = git(p, 'rev-parse', 'HEAD');
    git(p, 'checkout', '-q', 'main');
    return merge;
  }

  // The recheck target of a landing merge; the merge always needs its second look.
  const landingScope = (p, merge) => {
    const sel = target(p, 'code', ['--head', merge]);
    assert.deepEqual([sel.head, sel.uncovered], [merge, true]);
    return sel.mergeScope;
  };

  // DH-1 claimed, with one commit that `reviewer` reviewed.
  function reviewedBy(reviewer, findings = []) {
    const { project: p } = fixtures.ready();
    task(p, ['claim', 'DH-1'], { as: 'codex:w1' });
    const reviewed = commitOnTaskBranch(p, 'DH-1', 'app.txt');
    reviewAt(p, reviewed, findings, reviewer);
    return { p, reviewed };
  }

  test('a merge made by a landing is scoped to that merge, and to the integration-branch merges the task branch took in after its review', () => {
    const { p, reviewed } = reviewedBy('claude:reviewer');
    const merge = landingMerge(p, reviewed);
    assert.deepEqual(landingScope(p, merge), { from: reviewed, merges: [merge] });
    const refresh = mergeMain(p, { resolve: 'v1\ntask resolution\n' });
    const later = landingMerge(p, refresh);
    assert.deepEqual(landingScope(p, later), { from: reviewed, merges: [later, refresh] });
  });

  test('a landing merge of a head with a commit after its review carries no merge scope', () => {
    const { p } = reviewedBy('claude:reviewer');
    assert.equal(landingScope(p, landingMerge(p, commitOnTaskBranch(p, 'DH-1', 'src/plain.txt'))), null);
  });

  test('a landing merge whose first parent does not hold the head of the integration branch carries no merge scope', () => {
    const { p, reviewed } = reviewedBy('claude:reviewer');
    const merge = landingMerge(p, reviewed);
    assert.notEqual(landingScope(p, merge), null);
    fs.writeFileSync(path.join(p, 'moved.txt'), 'main moves\n');
    git(p, 'add', 'moved.txt');
    git(p, 'commit', '-qm', 'main moves');
    git(p, 'push', '-q', 'origin', 'main');
    assert.equal(landingScope(p, merge), null);
  });

  test('a landing merge of a head only its implementer reviewed carries no merge scope', () => {
    const { p, reviewed } = reviewedBy('codex:w1');
    assert.equal(landingScope(p, landingMerge(p, reviewed)), null);
  });

  test('a landing merge with a selected finding carries no merge scope', () => {
    const { p, reviewed } = reviewedBy('claude:reviewer', [{ id: 'F1', severity: 'blocker', text: 'breaks' }]);
    const merge = landingMerge(p, reviewed);
    assert.notEqual(landingScope(p, merge), null);
    adjudicate(p, 'code', history(p).filter((r) => r.type === 'review').at(-1).receipt, 'F1');
    assert.equal(landingScope(p, merge), null);
  });

  test('a merge of two lines of the task branch is no landing merge: the unreviewed commit on its first parent is read', () => {
    const { p, reviewed } = reviewedBy('claude:reviewer');
    commitOnTaskBranch(p, 'DH-1', 'src/plain.txt');
    const line = mergeMain(p, { resolve: 'v1\ntask resolution\n' });
    const other = git(p, 'commit-tree', `${line}^{tree}`, '-p', reviewed, '-p', 'origin/main', '-m', 'merge main elsewhere');
    const merge = git(p, 'commit-tree', `${line}^{tree}`, '-p', line, '-p', other, '-m', 'join both lines');
    assert.equal(landingScope(p, merge), null);
  });

  test('a confirmed look at a landing merge lets exactly that merge land', (t) => {
    const heavy = process.env.HB_HEAVY_CHECKS;
    process.env.HB_HEAVY_CHECKS = '0';
    t.after(() => { if (heavy === undefined) delete process.env.HB_HEAVY_CHECKS; else process.env.HB_HEAVY_CHECKS = heavy; });
    const lane = laneFixture({ file: 'guide.md' });
    const p = lane.project;
    const prep = lanePrep(p, ['DH-2', 'DH-1']);
    assert.equal(prep.ok, true, prep.lines.join('\n'));
    const { base, merge, reviewedHead } = prep.steps[1];
    const landing = (head) => task(p, ['integration-check', 'DH-1', '--base', base, '--head', head, '--json']);
    assert.match(landing(merge).problems.join('\n'), /has no recheck/);
    const prop = load(p, 'code', merge, 'run-landing');
    assert.equal(prop.res.status, 0, prop.res.stderr);
    assert.deepEqual(prop.selection.mergeScope, { from: reviewedHead, merges: [merge] });
    const saved = save(p, prop, { selected: [], newFindings: [], wholeChangeRead: false });
    assert.equal(saved.res.status, 0, saved.res.stderr);
    confirm(p, saved, 'claude:coord', { subject: 'code' });
    // The same parents with other content: the confirmed look says nothing about it.
    const other = git(p, 'commit-tree', `${base}^{tree}`, '-p', base, '-p', reviewedHead, '-m', 'other content');
    assert.match(landing(other).problems.join('\n'), /has no recheck/);
    const checked = laneCheck(p);
    assert.equal(checked.ok, true, checked.lines.join('\n'));
    assert.deepEqual(laneLand(p, { actor: 'claude:coord' }).stages, { 'DH-2': 'ACCEPTANCE', 'DH-1': 'ACCEPTANCE' });
    assert.equal(originMain(lane), merge);
  });

  test('a clean refresh merge that keeps the review needs no recheck and carries no merge scope', () => {
    const { project: p } = fixtures.ready();
    task(p, ['claim', 'DH-1'], { as: 'codex:w1' });
    const reviewed = commitOnTaskBranch(p, 'DH-1', 'app.txt');
    reviewAt(p, reviewed);
    const merge = mergeMain(p, { file: 'other.txt', text: 'unrelated' });
    const sel = target(p, 'code');
    assert.equal(sel.head, merge);
    assert.equal(sel.uncovered, false);
    assert.match(sel.reason, /covered by .*review/);
    assert.equal(sel.mergeScope ?? null, null);
  });

  test('an implementer-only recheck of a merge does not anchor the scope', () => {
    const { project: p } = fixtures.ready();
    task(p, ['claim', 'DH-1'], { as: 'codex:w1' });
    const reviewed = commitOnTaskBranch(p, 'DH-1', 'app.txt');
    reviewAt(p, reviewed);
    const first = mergeMain(p, { resolve: 'v1\ntask resolution\n' });
    task(p, ['record', 'DH-1', 'recheck', '--file', writeJsonFile(tmp(), 'c.json', { subject: 'code', head: first, findings: [] })], { as: 'codex:w1' });
    const second = mergeMain(p, { file: 'other.txt', text: 'main again' });
    const sel = target(p, 'code');
    assert.equal(sel.head, second);
    assert.deepEqual(sel.mergeScope, { from: reviewed, merges: [second, first] });
  });

  test('save refuses a scoped run that answers wholeChangeRead true, copies the scope, and a whole-change run carries none', () => {
    const { p, reviewed, merge } = reviewedMerge();
    const prop = load(p, 'code', merge, 'run-scope');
    assert.equal(prop.res.status, 0, prop.res.stderr);
    assert.deepEqual(prop.selection.mergeScope, { from: reviewed, merges: [merge] });
    const refused = save(p, prop, { selected: [], newFindings: [], wholeChangeRead: true });
    assert.notEqual(refused.res.status, 0);
    assert.match(refused.res.stderr, /GATE FAILED: proposal refused: wholeChangeRead is true, but this recheck is scoped to the merge scope from/);
    assert.equal(refused.bytes, null);
    const saved = save(p, prop, { selected: [], newFindings: [], wholeChangeRead: false });
    assert.equal(saved.res.status, 0, saved.res.stderr);
    assert.deepEqual(JSON.parse(saved.bytes).mergeScope, prop.selection.mergeScope);
    // A hand-edited scope differs from the captured one and is refused.
    const edited = JSON.parse(saved.bytes);
    edited.mergeScope = { ...edited.mergeScope, from: 'a'.repeat(40) };
    fs.writeFileSync(saved.file, JSON.stringify(edited));
    const tampered = gateRun(p, ['check-recheck', prop.art]);
    assert.notEqual(tampered.status, 0);
    assert.match(tampered.stderr, /mergeScope .* differs from the selection/);
    // A whole-change run carries no merge scope.
    const { project: q } = fixtures.ready();
    task(q, ['claim', 'DH-1'], { as: 'codex:w1' });
    const head = commitOnTaskBranch(q, 'DH-1', 'src/x.txt');
    const whole = load(q, 'code', head, 'run-whole');
    assert.equal(whole.res.status, 0, whole.res.stderr);
    assert.equal(whole.selection.mergeScope, null);
    const kept = save(q, whole, { selected: [], newFindings: [], wholeChangeRead: false });
    assert.equal(kept.res.status, 0, kept.res.stderr);
    assert.equal('mergeScope' in JSON.parse(kept.bytes), false);
  });

  test('a confirmed merge-scoped recheck records no reviewedRange and still covers the head', () => {
    const { p, merge } = reviewedMerge();
    const prop = load(p, 'code', merge, 'run-confirm-scope');
    const saved = save(p, prop, { selected: [], newFindings: [], wholeChangeRead: false });
    assert.equal(saved.res.status, 0, saved.res.stderr);
    const out = confirm(p, saved, 'claude:coord', { subject: 'code' });
    const receipt = receiptOf(p, out.receipt);
    assert.equal(receipt.head, merge);
    assert.equal('reviewedRange' in receipt, false);
    const after = target(p, 'code');
    assert.equal(after.head, merge);
    assert.equal(after.uncovered, false);
    assert.match(after.reason, /covered by .*recheck/);
    assert.equal(after.mergeScope, null);
  });

  test('the recheck prompt reads a scoped target with remerge diffs and requires wholeChangeRead false', () => {
    const workflow = fs.readFileSync(path.join(ROOT, 'components/workflows/hornbook-recheck/hornbook-recheck.yaml'), 'utf8');
    assert.match(workflow, /"mergeScope"/);
    assert.match(workflow, /git show --remerge-diff <merge>/);
    assert.match(workflow, /git diff <batchBaseline> <head>/);
    assert.match(workflow, /When "mergeScope" is set, answer "wholeChangeRead": false/);
    assert.match(workflow, /a new finding must be a defect in one of those conflict resolutions/);
  });
});

describe('hb run hornbook-recheck', () => {
  test('the launch starts one run and records nothing; inspection prints the proposal and its digest; the digest confirmation records the reviewer binding', async () => {
    const { project: p, root } = fixtures.tasks(1);
    const source = grill(p, [{ id: 'S1', severity: 'blocker', text: 'the scope is broad' }, { id: 'S2', severity: 'blocker', text: 'missing outcome' }]);
    adjudicate(p, 'task', source, 'S1');
    adjudicate(p, 'task', source, 'S2');
    const run = '11111111-2222-3333-4444-555555555555';
    const prop = draft(p, 'task', run, (f) => (f.finding === 'S1' ? { unresolved: true, note: 'still broad' } : { unresolved: false, note: 'fixed' }), [{ id: 'N1', severity: 'blocker', text: 'new issue' }]);
    const { hb, started } = fakeArchon(p, root, run, prop, 'task');
    const r = hb('hornbook-recheck', '--task', 'DH-1', '--subject', 'task', '--as', 'claude:coord');
    assert.equal(r.status, 0, err(r));
    assert.equal(JSON.parse(r.stdout.toString()).run, run, 'the launch names the run it started');
    const [args] = started();
    assert.equal(args.at(-1), `DH-1 task ${prop.target}`);
    assert.equal(rechecks(p).length, 0, 'the launch records nothing');
    // The supervisor finishes the run in the background; inspection prints exactly the proposal bytes and never records.
    let check;
    for (let i = 0; i < 100; i++) {
      check = hb('--check', run, '--as', 'claude:coord');
      if (check.status === 0 && check.stdout.equals(prop.bytes)) break;
      await sleep(100);
    }
    assert.equal(check.status, 0, err(check));
    assert.ok(check.stdout.equals(prop.bytes), 'stdout is exactly the proposal bytes');
    assert.match(err(check), new RegExp(`sha256 ${prop.digest}`));
    assert.match(err(check), /nothing recorded/);
    assert.equal(rechecks(p).length, 0);
    // The digest confirmation records one receipt from the reviewer node and the coordinator.
    const done = hb('--check', run, '--as', 'claude:coord', '--digest', prop.digest);
    assert.equal(done.status, 0, err(done));
    assert.equal(rechecks(p).length, 1);
    const receipt = receiptOf(p, rechecks(p)[0].receipt);
    assert.equal(receipt.actor.id, `archon:${run}:review`);
    assert.equal(receipt.actor.host, 'codex');
    assert.equal(receipt.actor.model, 'gpt-6.1-sol');
    assert.equal(receipt.confirmedBy, 'claude:coord');
    assert.deepEqual(receipt.findings.map((f) => [f.id, f.severity]), [['S1', 'blocker'], ['N1', 'blocker']]);
    const repeat = hb('--check', run, '--as', 'claude:coord', '--digest', prop.digest);
    assert.equal(repeat.status, 0, err(repeat));
    assert.equal(JSON.parse(repeat.stdout.toString()).recorded.unchanged, true);
    assert.equal(rechecks(p).length, 1);
  });

  test('a run launched with a provider profile is confirmed when its profile line names the recorded profile (DH-1574)', () => {
    const { project: p, root } = fixtures.tasks(1);
    const source = grill(p, [{ id: 'S1', severity: 'blocker', text: 'the scope is broad' }]);
    adjudicate(p, 'task', source, 'S1');
    const run = '22222222-3333-4444-5555-666666666666';
    const prop = draft(p, 'task', run);
    const profile = { id: 'claude-subscription', variant: 'c'.repeat(64) };
    const provenanceFile = path.join(prop.art, 'provenance.json');
    fs.writeFileSync(provenanceFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(provenanceFile, 'utf8')), profile }));
    const { hb, detail } = fakeArchon(p, root, run, prop, 'task');
    const before = tip(p);
    detail({ user_message: `DH-1 task ${prop.target}\nProvider profile: ${profile.id} ${'d'.repeat(64)}` });
    const other = hb('--check', run, '--as', 'claude:coord', '--digest', prop.digest);
    assert.equal(other.status, 1, 'a profile line naming another variant is refused');
    assert.match(err(other), /nothing recorded/);
    assert.equal(tip(p), before);
    detail({ user_message: `DH-1 task ${prop.target}\nProvider profile: ${profile.id} ${profile.variant}` });
    const done = hb('--check', run, '--as', 'claude:coord', '--digest', prop.digest);
    assert.equal(done.status, 0, err(done));
    assert.equal(rechecks(p).length, 1);
    const receipt = receiptOf(p, rechecks(p)[0].receipt);
    assert.equal(receipt.actor.id, `archon:${run}:review`);
    assert.equal(receipt.confirmedBy, 'claude:coord');
  });

  test('no selected finding and no uncovered target launches nothing and prints the reason', () => {
    const { project: p, root } = fixtures.tasks(1);
    const art = path.join(root, 'artifacts/runs/no-work');
    fs.mkdirSync(art, { recursive: true });
    const { hb, started } = fakeArchon(p, root, 'no-work', { root, art, run: 'no-work', target: status(p).version }, 'task');
    const r = hb('hornbook-recheck', '--task', 'DH-1', '--subject', 'task', '--as', 'claude:coord');
    assert.equal(r.status, 0, err(r));
    assert.equal(r.stdout.toString().trim(), 'DH-1 has no selected task finding and no uncovered task target; nothing to recheck (no independent grill names a version; groom the task before rechecking it)');
    assert.deepEqual(started(), [], 'Archon is never started');
    assert.equal(fs.existsSync(path.join(p, '.harness/runs.jsonl')), false);
    // --json returns the same no-work result as JSON, with the human message inside it.
    const json = hb('hornbook-recheck', '--task', 'DH-1', '--subject', 'task', '--as', 'claude:coord', '--json');
    assert.equal(json.status, 0, err(json));
    const out = JSON.parse(json.stdout.toString());
    assert.equal(out.status, 'no-work');
    assert.equal(out.verdict, 'no-work');
    assert.deepEqual(out.problems, []);
    assert.equal(out.recorded, null);
    assert.match(out.message, /nothing to recheck/);
    assert.deepEqual(started(), [], 'Archon is never started');
  });

  test('a head that is not a commit is refused before Archon starts', () => {
    const { project: p, root } = fixtures.ready();
    task(p, ['claim', 'DH-1'], { as: 'codex:w1' });
    const head = commitOnTaskBranch(p, 'DH-1');
    const run = '99999999-8888-7777-6666-555555555555';
    const prop = draft(p, 'code', run);
    const { hb, started } = fakeArchon(p, root, run, prop, 'code');
    const r = hb('hornbook-recheck', '--task', 'DH-1', '--subject', 'code', '--head', 'abc123', '--as', 'claude:coord');
    assert.notEqual(r.status, 0);
    assert.match(err(r), /full commit id of 40 to 64 hexadecimal characters/);
    assert.deepEqual(started(), []);
    assert.equal(rechecks(p).length, 0);
    assert.ok(head);
  });
});

describe('hornbook-recheck model configuration', () => {
  test('the mix set maps the review, the workflow names no provider, and workflow-models.yaml changes it without an edit', () => {
    const workflowsDir = path.join(ROOT, 'components/workflows');
    const workflows = Object.fromEntries(fs.readdirSync(workflowsDir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && fs.existsSync(path.join(workflowsDir, e.name, `${e.name}.yaml`)))
      .map((e) => [e.name, fs.readFileSync(path.join(workflowsDir, e.name, `${e.name}.yaml`), 'utf8')]));
    const text = workflows['hornbook-recheck'];
    for (const line of text.split('\n')) {
      const m = line.match(/^\s*(provider|model|effort):\s*(.*)$/);
      if (m) assert.equal(m[2], `{{${m[1]}}}`, `no literal provider, model or effort: ${line}`);
    }
    const manifest = loadManifest(ROOT);
    const mix = resolveModels(readModelSet('mix'), workflows, manifest.archon, manifest.agents);
    assert.deepEqual(mix['hornbook-recheck'], { review: { provider: 'codex', model: 'gpt-6.1-sol', effort: 'high' } });
    // The project mapping names the same node; the workflow file never changes.
    const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-recheck-models-'));
    const write = (review) => fs.writeFileSync(path.join(dir, 'workflow-models.yaml'), `default: claude/opus ${manifest.archon.effort}\nhornbook-recheck.review: ${review}\n`);
    const nodeOf = (rendered) => rendered.split(/\n(?=  - id: )/).find((b) => b.startsWith('  - id: review'));
    write('codex/gpt-6.1-sol high');
    const first = resolveModels(readModels(dir), workflows, manifest.archon, manifest.agents);
    assert.deepEqual(first['hornbook-recheck'], { review: { provider: 'codex', model: 'gpt-6.1-sol', effort: 'high' } });
    const codex = nodeOf(applyModels(text, first['hornbook-recheck'], manifest.archon.provider));
    assert.match(codex, /^    provider: codex$/m);
    assert.match(codex, /^    model: "gpt-6.1-sol"$/m);
    assert.match(codex, /^    effort: high$/m);
    write('claude/opus max');
    const second = resolveModels(readModels(dir), workflows, manifest.archon, manifest.agents);
    const claude = nodeOf(applyModels(text, second['hornbook-recheck'], manifest.archon.provider));
    assert.match(claude, /^    provider: claude$/m);
    assert.match(claude, /^    model: "opus"$/m);
    assert.match(claude, /^    effort: max$/m);
  });
});
