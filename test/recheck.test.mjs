// harness-recheck: selection and coverage, the in-run proposal, the coordinator's digest confirmation and freshness.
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

// Rewrites a ledger receipt in a new commit on the origin backlog branch, as a rewritten ledger would.
function rewriteReceipt(p, file, mutate) {
  git(p, 'fetch', '-q', 'origin');
  const parent = git(p, 'rev-parse', 'origin/hb/backlog');
  const receipt = JSON.parse(blob(p, `${parent}:${file}`).toString('utf8'));
  mutate(receipt);
  const env = { ...process.env, GIT_INDEX_FILE: path.join(fs.mkdtempSync(path.join(TEST_TMP, 'hb-index-')), 'index') };
  const plumbing = (args, input) => {
    const r = spawnSync('git', args, { cwd: p, env, input, encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  plumbing(['read-tree', parent]);
  const object = plumbing(['hash-object', '-w', '--stdin'], JSON.stringify(receipt));
  plumbing(['update-index', '--add', '--cacheinfo', `100644,${object},${file}`]);
  const tree = plumbing(['write-tree']);
  const commit = plumbing(['commit-tree', tree, '-p', parent, '-m', 'rewrite receipt']);
  plumbing(['push', '-q', 'origin', `${commit}:refs/heads/hb/backlog`]);
}

function grill(p, findings, as = 'claude:reviewer') {
  task(p, ['record', 'DH-1', 'grill', '--file', writeJsonFile(tmp(), 'g.json', { findings })], { as, env: { HB_SESSION: `s-${as}` } });
  return history(p).filter((r) => r.type === 'grill').at(-1).receipt;
}

function adjudicate(p, subject, receipt, finding, disposition = 'accepted', as = 'claude:coord') {
  task(p, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(tmp(), 'a.json', { subject, dispositions: [{ receipt, finding, disposition, note: disposition }] })], { as });
}

const target = (p, subject, extra = [], opts = {}) => task(p, ['recheck-target', 'DH-1', '--subject', subject, ...extra, '--json'], opts);

// The in-run part of the workflow without a provider: load-recheck, then the reviewer's output through save-recheck.
function load(p, subject, tgt, run, id = 'DH-1') {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'hb-recheck-'));
  const art = path.join(root, 'artifacts/runs', run);
  fs.mkdirSync(art, { recursive: true });
  fs.writeFileSync(path.join(art, 'provenance.json'), JSON.stringify({ run, provider: 'codex', requestedModel: 'gpt-6.1-sol' }));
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

function propose(p, subject, run, decide = () => ({ unresolved: false, note: 'fixed' }), newFindings = []) {
  const tgt = target(p, subject).target;
  const prop = load(p, subject, tgt, run);
  if (prop.res.status !== 0) return prop;
  return save(p, prop, { selected: prop.selection.findings.map((f) => ({ receipt: f.receipt, finding: f.finding, ...decide(f) })), newFindings });
}

const confirm = (p, prop, as, { subject = 'task', target: tgt = prop.target, digest = prop.digest, fail = false } = {}) => task(p,
  ['confirm-recheck', 'DH-1', '--run', prop.run, '--subject', subject, '--target', tgt, '--proposal', prop.file, '--digest', digest, '--artifacts', prop.art, '--json'], { as, fail });

// Claims the READY fixture, commits on the task branch and records a batch review with these findings.
function codeAt(p, findings = [], file = 'src/x.txt') {
  task(p, ['claim', 'DH-1'], { as: 'codex:w1' });
  const head = commitOnTaskBranch(p, 'DH-1', file);
  task(p, ['record', 'DH-1', 'review', '--file', writeJsonFile(tmp(), 'r.json', { base: status(p).batchBaseline, head, findings })], { as: 'claude:reviewer' });
  return head;
}

// A copied node binary stands in for Archon: it prints the run detail and logs its arguments.
function fakeArchon(p, root, run, prop, subject) {
  const home = path.join(root, 'home');
  const plat = `${process.platform}-${process.arch}`;
  const archon = path.join(home, '.dev-harness/tools/archon/test', path.basename(process.execPath));
  fs.mkdirSync(path.dirname(archon), { recursive: true });
  fs.copyFileSync(process.execPath, archon);
  const relDir = path.join(p, '.harness/releases/test');
  fs.mkdirSync(relDir, { recursive: true });
  const gates = { 'harness-recheck': ['provenance', 'final-gate'] };
  writeWorkflows(relDir, gates);
  const tools = { archon: { version: 'test', bin: { [plat]: path.basename(process.execPath) } } };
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
  const detail = (over = {}) => fs.writeFileSync(fixture, JSON.stringify({ workflow_name: 'harness-recheck', status: 'completed', user_message: `DH-1 ${subject} ${prop.target}`, working_path: wt, checkout_baseline: { commit: baseline },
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

describe('harness-recheck selection and coverage', () => {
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
    const workflow = fs.readFileSync(path.join(ROOT, 'components/workflows/harness-recheck/harness-recheck.yaml'), 'utf8');
    assert.match(workflow, /git diff <batchBaseline> <head>/);
    assert.match(workflow, /git show --remerge-diff/);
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

describe('harness-recheck proposal gate', () => {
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

describe('harness-recheck confirmation', () => {
  test('nothing is recorded until the digest confirmation, which writes exactly one receipt naming reviewer and coordinator', () => {
    const { project: p } = fixtures.tasks(1);
    const source = grill(p, [{ id: 'S1', severity: 'blocker', text: 'the scope is broad' }, { id: 'S2', severity: 'blocker', text: 'missing outcome' }]);
    adjudicate(p, 'task', source, 'S1');
    adjudicate(p, 'task', source, 'S2');
    const prop = propose(p, 'task', 'run-1', (f) => (f.finding === 'S1' ? { unresolved: true, note: 'still broad' } : { unresolved: false, note: 'fixed' }), [{ id: 'N1', severity: 'blocker', text: 'a new problem' }]);
    assert.equal(prop.res.status, 0, prop.res.stderr);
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
    const prop = propose(p, 'task', 'run-refuse', () => ({ unresolved: true }));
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

    const second = propose(p, 'task', 'run-disposition', () => ({ unresolved: true }));
    adjudicate(p, 'task', source, 'S1', 'rejected');
    assert.match(confirm(p, second, 'claude:coord', { fail: true }), /stale recheck.*S1/);

    // A source receipt rewritten on the ledger also changes the selection the run loaded.
    adjudicate(p, 'task', source, 'S1', 'accepted');
    const third = propose(p, 'task', 'run-receipt', () => ({ unresolved: true }));
    assert.equal(third.res.status, 0, third.res.stderr);
    rewriteReceipt(p, source, (r) => { r.findings[0].text = 'rewritten after the run loaded it'; });
    assert.match(confirm(p, third, 'claude:coord', { fail: true }), /stale recheck.*S1/);
    assert.equal(rechecks(p).length, 0);
  });

  test('a code confirmation refuses a captured commit that is gone, and a branch that moved after launch does not refuse', () => {
    const { project: p } = fixtures.ready();
    task(p, ['claim', 'DH-1'], { as: 'codex:w1' });
    const head = commitOnTaskBranch(p, 'DH-1');
    const prop = propose(p, 'code', 'run-code');
    assert.equal(prop.res.status, 0, prop.res.stderr);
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
    const prop = propose(p, 'code', 'run-dropped', () => ({ unresolved: false, note: 'fixed' }));
    assert.equal(prop.res.status, 0, prop.res.stderr);
    assert.deepEqual(prop.selection.findings.map((f) => [f.receipt, f.finding]), [[source, 'F1']]);
    const out = confirm(p, prop, 'claude:coord', { subject: 'code' });
    assert.deepEqual(receiptOf(p, out.receipt).coverage, [{ receipt: source, finding: 'F1', result: 'resolved', sourceHead: merge, head: repaired, branch: true }]);
    assert.deepEqual(status(p).open.owed, []);
  });

  test('a code confirmation records an unresolved finding as unresolved coverage and leaves it open', () => {
    const { project: p } = fixtures.ready();
    const first = codeAt(p, [{ id: 'F2', severity: 'should', text: 'still loose' }]);
    const review = history(p).filter((r) => r.type === 'review').at(-1).receipt;
    adjudicate(p, 'code', review, 'F2');
    const second = commitOnTaskBranch(p, 'DH-1', 'src/y.txt');
    const prop = propose(p, 'code', 'run-unresolved', () => ({ unresolved: true, note: 'still loose' }));
    assert.equal(prop.res.status, 0, prop.res.stderr);
    const out = confirm(p, prop, 'claude:coord', { subject: 'code' });
    const receipt = receiptOf(p, out.receipt);
    assert.deepEqual(receipt.findings.map((f) => [f.id, f.severity, f.source]), [['F2', 'should', { receipt: review, finding: 'F2' }]]);
    assert.deepEqual(receipt.coverage, [{ receipt: review, finding: 'F2', result: 'unresolved', sourceHead: first, head: second, branch: true }]);
    assert.match(gate(p, 'DH-1', 'VERIFY').reasons.join('\n'), /unadjudicated material findings: .*F2/);
  });

  test('a finding the reviewer still finds unresolved stays open and withdraws READY until it is adjudicated', () => {
    const { project: p } = fixtures.ready();
    const source = history(p).find((r) => r.type === 'grill').receipt;
    const prop = propose(p, 'task', 'run-open', () => ({ unresolved: true, note: 'still broad' }));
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

describe('hb run harness-recheck', () => {
  test('the launch starts one run and records nothing; inspection prints the proposal and its digest; the digest confirmation records the reviewer binding', async () => {
    const { project: p, root } = fixtures.tasks(1);
    const source = grill(p, [{ id: 'S1', severity: 'blocker', text: 'the scope is broad' }, { id: 'S2', severity: 'blocker', text: 'missing outcome' }]);
    adjudicate(p, 'task', source, 'S1');
    adjudicate(p, 'task', source, 'S2');
    const run = '11111111-2222-3333-4444-555555555555';
    const prop = propose(p, 'task', run, (f) => (f.finding === 'S1' ? { unresolved: true, note: 'still broad' } : { unresolved: false, note: 'fixed' }), [{ id: 'N1', severity: 'blocker', text: 'new issue' }]);
    assert.equal(prop.res.status, 0, prop.res.stderr);
    const { hb, started } = fakeArchon(p, root, run, prop, 'task');
    const r = hb('harness-recheck', '--task', 'DH-1', '--subject', 'task', '--as', 'claude:coord');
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

  test('no selected finding and no uncovered target launches nothing and prints the reason', () => {
    const { project: p, root } = fixtures.tasks(1);
    const art = path.join(root, 'artifacts/runs/no-work');
    fs.mkdirSync(art, { recursive: true });
    const { hb, started } = fakeArchon(p, root, 'no-work', { root, art, run: 'no-work', target: status(p).version }, 'task');
    const r = hb('harness-recheck', '--task', 'DH-1', '--subject', 'task', '--as', 'claude:coord');
    assert.equal(r.status, 0, err(r));
    assert.equal(r.stdout.toString().trim(), 'DH-1 has no selected task finding and no uncovered task target; nothing to recheck (no independent grill names a version; groom the task before rechecking it)');
    assert.deepEqual(started(), [], 'Archon is never started');
    assert.equal(fs.existsSync(path.join(p, '.harness/runs.jsonl')), false);
  });

  test('a head that is not a commit is refused before Archon starts', () => {
    const { project: p, root } = fixtures.ready();
    task(p, ['claim', 'DH-1'], { as: 'codex:w1' });
    const head = commitOnTaskBranch(p, 'DH-1');
    const run = '99999999-8888-7777-6666-555555555555';
    const prop = propose(p, 'code', run);
    const { hb, started } = fakeArchon(p, root, run, prop, 'code');
    const r = hb('harness-recheck', '--task', 'DH-1', '--subject', 'code', '--head', 'abc123', '--as', 'claude:coord');
    assert.notEqual(r.status, 0);
    assert.match(err(r), /full commit id of 40 to 64 hexadecimal characters/);
    assert.deepEqual(started(), []);
    assert.equal(rechecks(p).length, 0);
    assert.ok(head);
  });
});

describe('harness-recheck model configuration', () => {
  test('the mix set maps the review, the workflow names no provider, and workflow-models.yaml changes it without an edit', () => {
    const workflowsDir = path.join(ROOT, 'components/workflows');
    const workflows = Object.fromEntries(fs.readdirSync(workflowsDir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && fs.existsSync(path.join(workflowsDir, e.name, `${e.name}.yaml`)))
      .map((e) => [e.name, fs.readFileSync(path.join(workflowsDir, e.name, `${e.name}.yaml`), 'utf8')]));
    const text = workflows['harness-recheck'];
    for (const line of text.split('\n')) {
      const m = line.match(/^\s*(provider|model|effort):\s*(.*)$/);
      if (m) assert.equal(m[2], `{{${m[1]}}}`, `no literal provider, model or effort: ${line}`);
    }
    const manifest = loadManifest(ROOT);
    const mix = resolveModels(readModelSet('mix'), workflows, manifest.archon, manifest.agents);
    assert.deepEqual(mix['harness-recheck'], { review: { provider: 'codex', model: 'gpt-6.1-sol', effort: 'high' } });
    // The project mapping names the same node; the workflow file never changes.
    const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-recheck-models-'));
    const write = (review) => fs.writeFileSync(path.join(dir, 'workflow-models.yaml'), `default: claude/opus ${manifest.archon.effort}\nharness-recheck.review: ${review}\n`);
    const nodeOf = (rendered) => rendered.split(/\n(?=  - id: )/).find((b) => b.startsWith('  - id: review'));
    write('codex/gpt-6.1-sol high');
    const first = resolveModels(readModels(dir), workflows, manifest.archon, manifest.agents);
    assert.deepEqual(first['harness-recheck'], { review: { provider: 'codex', model: 'gpt-6.1-sol', effort: 'high' } });
    const codex = nodeOf(applyModels(text, first['harness-recheck'], manifest.archon.provider));
    assert.match(codex, /^    provider: codex$/m);
    assert.match(codex, /^    model: "gpt-6.1-sol"$/m);
    assert.match(codex, /^    effort: high$/m);
    write('claude/opus max');
    const second = resolveModels(readModels(dir), workflows, manifest.archon, manifest.agents);
    const claude = nodeOf(applyModels(text, second['harness-recheck'], manifest.archon.provider));
    assert.match(claude, /^    provider: claude$/m);
    assert.match(claude, /^    model: "opus"$/m);
    assert.match(claude, /^    effort: max$/m);
  });
});
