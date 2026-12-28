// hornbook-adjudicate: selection, the in-run proposal gate, the coordinator's digest confirmation, and deferred findings.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { TEST_TMP } from './temp-root.mjs';
import path from 'node:path';
import { checkProposal } from '../components/backlog/lib/adjudicate.mjs';
import { builderIdentity } from '../src/build.mjs';
import { hostPath, importHost } from '../src/host.mjs';
import { hbHere } from './hb-here.mjs';
import { installWorkflows, ledgerFiles, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { commitOnTaskBranch, fixtures, gate, git, importCommits, receiptFile, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { placeStandIn, standInBytes } from './stand-in-binary.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const GATE = path.join(ROOT, 'components/workflows/.shared/gate.mjs');
const sha = (b) => createHash('sha256').update(b).digest('hex');
const status = (p, id = 'DH-1') => task(p, ['status', id, '--json']);
const history = (p, id = 'DH-1') => task(p, ['history', '--task', id, '--json']).history;
const tip = (p) => git(p, 'ls-remote', 'origin', 'refs/heads/hb/backlog').split(/\s/)[0];
const blob = (p, ref) => spawnSync('git', ['cat-file', 'blob', ref], { cwd: p, windowsHide: true }).stdout;
const gateRun = (p, args, input) => spawnSync(process.execPath, [GATE, ...args], { cwd: p, encoding: 'utf8', input, windowsHide: true });
// load-findings copies the task file byte for byte from the ledger commit to evidence/<file>; returns <file>.
function taskCopy(p, prop) {
  const { file } = JSON.parse(fs.readFileSync(path.join(prop.art, 'evidence/task.json'), 'utf8'));
  assert.ok(blob(p, `${prop.selection.ledger}:${file}`).equals(fs.readFileSync(path.join(prop.art, 'evidence', file))), `evidence/${file} is the ledger blob`);
  return file;
}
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

describe('hornbook-adjudicate selection', () => {
  test('subjects default by stage, carry receipt hashes and heads, and an invalid subject is refused', () => {
    const { project: p, remote } = fixtures.tasks(2);
    const g = grill(p, [{ id: 'F1', severity: 'should', text: 'tighten' }, { id: 'F2', severity: 'blocker', text: 'wrong' }, { id: 'F3', severity: 'nit', text: 'typo' }]);
    const sel = task(p, ['findings', 'DH-1', '--json']);
    assert.equal(sel.stage, 'REFINING');
    assert.equal(sel.subject, 'task');
    assert.equal(sel.taskVersion, status(p).version);
    assert.deepEqual(sel.findings.map((f) => f.finding), ['F2'], 'only blockers of a task');
    assert.deepEqual(sel.advice.map((f) => f.id), ['F1'], 'a should finding of a task is advice');
    assert.ok(sel.findings.every((f) => f.receipt === g && f.hash === sha(blob(p, `${sel.ledger}:${g}`))), 'the hash is of the raw receipt blob');
    assert.deepEqual(task(p, ['findings', 'DH-1', '--subject', 'code', '--json']).findings, []);
    assert.match(task(p, ['findings', 'DH-1', '--subject', 'x'], { fail: true }), /must be task or code/);
    const head = toReview(p, [{ id: 'R1', severity: 'blocker', text: 'breaks' }]);
    const code = task(p, ['findings', 'DH-1', '--json']);
    assert.equal(code.stage, 'REVIEW');
    assert.equal(code.subject, 'code');
    assert.deepEqual(code.findings.map((f) => [f.finding, f.head]), [['R1', head]]);
    assert.deepEqual(task(p, ['findings', 'DH-1', '--subject', 'task', '--json']).findings, [], 'the task findings were adjudicated');
    const prop = propose(p, 'code', 'code-run', () => ({ disposition: 'rejected', reason: 'x.txt is fine', evidence: [`${head}:src/x.txt:1`] }));
    assert.equal(prop.res.status, 0, prop.res.stderr);
    assert.equal(JSON.parse(prop.bytes).findings[0].head, head);
    taskCopy(p, prop);
    confirm(p, prop, 'claude:coord', { subject: 'code' });
    assert.equal(status(p).stage, 'VERIFY');

    const receipt = receiptFile('DH-1', 'review', 'claude:reviewer', 1, {
      base: status(p).batchBaseline, head, findings: [{ id: 'old', severity: 'blocker', text: '  ' }],
    }, 'reviewer');
    importCommits(remote, 'refs/heads/hb/backlog', [{ files: Object.fromEntries([receipt]) }]);
    const legacy = propose(p, 'code', 'old-review', () => ({ disposition: 'rejected', reason: 'already covered', evidence: [`${head}:src/x.txt:1`] }));
    assert.equal(legacy.res.status, 0, legacy.res.stderr);
    const [saved] = JSON.parse(legacy.bytes).findings;
    assert.deepEqual([saved.receipt, saved.hash, saved.text], [receipt[0], sha(receipt[1]), '  ']);
    task(p, ['lesson', 'clarify the outline', '--task', 'DH-2'], { as: 'claude:coord' });
    assert.notEqual(tip(p), legacy.selection.ledger);
    const checked = gateRun(p, ['check-adjudication', legacy.art]);
    assert.equal(checked.status, 0, checked.stderr);
    confirm(p, legacy, 'claude:coord', { subject: 'code' });
    assert.equal(status(p).stage, 'VERIFY');
  });
});

describe('legacy code should findings (DH-726, DH-1282)', () => {
  test('a should finding of a code review is advice and does not block the review gate', () => {
    const { project: p } = fixtures.tasks(1);
    grill(p, [{ id: 'F1', severity: 'blocker', text: 'task blocker, adjudicated by toReview' }]);
    toReview(p, [{ id: 'R1', severity: 'should', text: 'legacy advice on code' }]);
    const selection = task(p, ['findings', 'DH-1', '--subject', 'code', '--json']);
    assert.deepEqual(selection.findings, []);
    assert.deepEqual(selection.advice.map((f) => [f.id, f.text]), [['R1', 'legacy advice on code']]);
    assert.doesNotMatch(gate(p, 'DH-1', 'VERIFY').reasons.join('\n'), /unadjudicated material findings/);
  });
});

describe('hornbook-adjudicate proposal gate', () => {
  test('the save gate reports unselected entries and fails closed on missing, duplicate, malformed and unresolvable selected entries', () => {
    const { project: p } = fixtures.tasks(1);
    grill(p, [{ id: 'F1', severity: 'blocker', text: 'a' }, { id: 'F2', severity: 'blocker', text: 'b' }]);
    const good = propose(p, 'task', 'run-1');
    assert.equal(good.res.status, 0, good.res.stderr);
    assert.match(good.res.stdout, new RegExp(`proposal sha256 ${good.digest}`));
    const proposal = JSON.parse(good.bytes);
    assert.deepEqual(Object.keys(proposal).sort(), ['findings', 'ledger', 'run', 'subject', 'task', 'taskVersion']);
    assert.deepEqual(Object.keys(proposal.findings[0]).sort(), ['disposition', 'evidence', 'finding', 'hash', 'head', 'reason', 'receipt', 'severity', 'text']);
    assert.equal(gateRun(p, ['check-adjudication', good.art]).status, 0);
    const [f1, f2] = good.selection.findings.map((f) => ({ receipt: f.receipt, finding: f.finding, ...accept(f) }));
    const main = git(p, 'rev-parse', 'origin/main');
    const bad = {
      missing: [f1], duplicate: [f1, f1, f2],
      disposition: [f1, { ...f2, disposition: 'maybe' }], reason: [f1, { ...f2, reason: ' ' }], 'no evidence': [f1, { ...f2, evidence: [] }],
      'missing file': [f1, { ...f2, evidence: ['evidence/nope.json'] }], 'outside evidence/': [f1, { ...f2, evidence: ['evidence/../provenance.json'] }],
      'unknown blob': [f1, { ...f2, evidence: [`${main}:nope.txt`] }], 'past the end': [f1, { ...f2, evidence: [`${main}:app.txt:99`] }], 'free text': [f1, { ...f2, evidence: ['I checked'] }],
    };
    for (const [name, findings] of Object.entries(bad)) {
      const r = save(p, good, { findings });
      assert.notEqual(r.res.status, 0, name);
      assert.match(r.res.stderr, /GATE FAILED/, name);
      assert.equal(r.bytes, null, `${name}: no proposal is left behind`);
    }
    assert.equal(save(p, good, 'not json').bytes, null);
    // The final gate checks the file on disk again: a proposal edited inside the run fails it.
    const edited = JSON.parse(good.bytes);
    edited.findings[0].hash = '0'.repeat(64);
    fs.writeFileSync(good.file, JSON.stringify(edited));
    assert.match(gateRun(p, ['check-adjudication', good.art]).stderr, /hash differs from the selection/);
    const wrong = checkProposal(good.bytes, { run: 'other', task: 'DH-1', subject: 'code', taskVersion: 'v', selection: good.selection.findings });
    assert.match(wrong.problems.join(), /run run-1, expected other.*subject task, expected code.*taskVersion/);
    const taskFile = taskCopy(p, good);
    const unselected = { ...f1, finding: 'Z9' };
    for (const entry of [unselected, { ...unselected, evidence: [`${main}:${taskFile}\0`] }]) {
      const extra = save(p, good, { findings: [f1, f2, entry] });
      assert.equal(extra.res.status, 0, extra.res.stderr);
      assert.deepEqual(JSON.parse(extra.bytes).findings, proposal.findings);
      assert.ok(extra.res.stdout.split('\n').includes(`dropped ${f1.receipt}#Z9: not selected`), extra.res.stdout);
    }
    // Load refuses an empty selection and a paused task.
    assert.match(propose(p, 'code', 'run-2').load.stderr, /no open material code findings/);
    task(p, ['pause', 'DH-1', '--reason', 'hold'], { as: 'claude:coord' });
    assert.match(propose(p, 'task', 'run-3').load.stderr, /paused/);
  });

  test('a ledger file is cited by the ledger commit or its evidence copy, never by a branch name', () => {
    const { project: p } = fixtures.tasks(1);
    grill(p, [{ id: 'F1', severity: 'blocker', text: 'b' }]);
    const good = propose(p, 'task', 'run-1');
    assert.equal(good.res.status, 0, good.res.stderr);
    const file = taskCopy(p, good);
    assert.ok(fs.existsSync(path.join(good.art, 'evidence/task.json')) && fs.existsSync(path.join(good.art, 'evidence', good.selection.findings[0].receipt)));
    assert.notEqual(git(p, 'rev-parse', '--verify', 'origin/hb/backlog'), '', 'git resolves the remote ref in this clone');
    const cite = (evidence) => save(p, good, { findings: good.selection.findings.map((f) => ({ receipt: f.receipt, finding: f.finding, ...accept(f), evidence: [evidence] })) });
    for (const ref of ['hb/backlog', 'origin/hb/backlog']) {
      const r = cite(`${ref}:${file}:1`);
      assert.notEqual(r.res.status, 0, ref);
      assert.match(r.res.stderr, /GATE FAILED: proposal refused:/, ref);
      assert.ok(r.res.stderr.includes('is neither evidence/<file> nor <commit>:<path>[:<line>]'), `${ref}: ${r.res.stderr}`);
      assert.equal(r.bytes, null, `${ref}: no proposal is left behind`);
    }
    for (const ref of [`${good.selection.ledger}:${file}:1`, `evidence/${file}`]) {
      const r = cite(ref);
      assert.equal(r.res.status, 0, `${ref}: ${r.res.stderr}`);
      assert.ok(r.bytes, ref);
      assert.equal(gateRun(p, ['check-adjudication', good.art]).status, 0, ref);
    }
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
  // An existing provenance is kept, so a case can record the run's provider profile before the fixture is built.
  const provenanceFile = path.join(prop.art, 'provenance.json');
  const provenance = fs.existsSync(provenanceFile) ? JSON.parse(fs.readFileSync(provenanceFile, 'utf8')) : { run };
  fs.writeFileSync(provenanceFile, JSON.stringify({ ...provenance, release: 'test', lockFingerprint, builder, baseline }));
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
  const caseEnv = { HB_HOME: home, HB_ACTOR: '', NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` };
  const hb = (...args) => spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'run', ...args, '--project', p], { encoding: 'buffer', env: { ...process.env, ...caseEnv }, windowsHide: true });
  // The same command in this process, by the retained host that a real start hands the check to.
  const here = (opts) => hbHere(hostPath(builder, { HB_HOME: home }), { opts, project: p, cwd: process.cwd(), env: caseEnv, encoding: 'buffer' });
  detail();
  const started = () => fs.readFileSync(argv, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((a) => a[0] === 'run'); // argv[1] is the resolved 'workflow' path under node
  return { hb, here, detail, started };
}
const err = (r) => r.stderr.toString();

describe('hb run with hornbook-adjudicate', () => {
  test('inspection prints the exact bytes and records nothing; only a matching digest from the coordinator confirms', async () => {
    const { project: p, root } = fixtures.tasks(1);
    grill(p, [{ id: 'F1', severity: 'blocker', text: 'a' }]);
    const run = '11111111-2222-3333-4444-555555555555';
    const prop = propose(p, 'task', run);
    const { hb, here, detail } = fakeArchon(p, root, run, prop, 'task');
    const before = tip(p);
    const inspect = hb('--check', run, '--as', 'claude:coord');
    assert.equal(inspect.status, 0, err(inspect));
    assert.ok(inspect.stdout.equals(prop.bytes), 'stdout is exactly the proposal bytes');
    assert.match(err(inspect), new RegExp(`sha256 ${prop.digest}\\nnothing recorded`));
    assert.equal(tip(p), before, 'inspection records nothing');
    const jsonInspect = hb('--check', run, '--as', 'claude:coord', '--json');
    const object = JSON.parse(jsonInspect.stdout);
    assert.equal(object.proposal.text, prop.bytes.toString());
    assert.equal(object.proposal.digest, prop.digest);
    assert.match(object.actionable.next_action, new RegExp(`--digest ${prop.digest}`));
    assert.equal(tip(p), before);
    // Launch confirms the run; a later check inspects it.
    const started = hb('hornbook-adjudicate', '--task', 'DH-1', '--as', 'claude:coord');
    assert.equal(started.status, 0, err(started));
    assert.equal(JSON.parse(started.stdout.toString()).run, run);
    const later = hb('--check', run, '--as', 'claude:coord');
    assert.ok(later.stdout.equals(prop.bytes));
    assert.equal(tip(p), before, 'the end of a run records nothing');
    const badJson = hb('--check', run, '--as', 'claude:coord', '--digest', 'xyz', '--json');
    assert.equal(badJson.status, 1);
    assert.deepEqual(JSON.parse(badJson.stdout).actionable.references, []);

    // Each refused confirmation: what changed after the inspection, the digest or actor given, and the reason.
    const forged = Buffer.from(prop.bytes.toString().replace('the finding is right', 'forged'));
    const refused = [
      ['a malformed digest', {}, { digest: 'xyz' }, /64-character/],
      ['another digest', {}, { digest: sha('x') }, /no longer has sha256/],
      // Both the proposal and a digest stored next to it are replaced after inspection.
      ['a replaced proposal', { proposal: forged }, {}, /no longer has sha256/],
      ['a failed run', { detail: { status: 'failed' } }, {}, /failed/],
      ['a paused run', { detail: { status: 'paused' } }, {}, /paused/],
      ['a failed final gate', { detail: { nodes: [{ nodeId: 'provenance', state: 'completed' }, { nodeId: 'final-gate', state: 'failed' }] } }, {}, /gate final-gate is failed/],
      ['another workflow', { detail: { workflow_name: 'hornbook-groom' } }, {}, /confirms only hornbook-adjudicate/],
      ['a message without a subject', { detail: { user_message: 'DH-1' } }, {}, /no "<task> <subject>" message/],
      ['another actor', {}, { as: 'codex:w1' }, /codex:w1 is not the coordinator/],
    ];
    for (const [name, changed, given, why] of refused) {
      fs.writeFileSync(prop.file, changed.proposal ?? prop.bytes);
      if (changed.proposal) fs.writeFileSync(path.join(prop.art, 'proposal.sha256'), sha(changed.proposal));
      detail(changed.detail);
      const r = await here({ check: run, as: 'claude:coord', digest: prop.digest, ...given });
      assert.equal(r.status, 1, name);
      assert.match(err(r), why, name);
    }
    fs.writeFileSync(prop.file, prop.bytes);
    detail();
    assert.equal(tip(p), before, 'no refusal wrote anything');
    const ok = hb('--check', run, '--as', 'claude:coord', '--digest', prop.digest);
    const confirmed = hb('--check', run, '--as', 'claude:coord', '--digest', prop.digest, '--json');
    assert.equal(JSON.parse(confirmed.stdout).actionable.next_action, null);
    assert.equal(ok.status, 0, err(ok));
    assert.match(JSON.parse(ok.stdout).recorded.receipt, /-adjudication-/);
    assert.equal(history(p).filter((r) => r.type === 'adjudication' && r.actor.id === 'claude:coord').length, 1);
    // Starting a run: invalid subjects, other workflows and an empty selection never reach Archon.
    assert.match(err(hb('hornbook-adjudicate', '--task', 'DH-1', '--subject', 'x', '--as', 'claude:coord')), /must be task or code/);
    assert.match(err(hb('hornbook-groom', '--task', 'DH-1', '--subject', 'task', '--as', 'claude:coord')), /only for hornbook-adjudicate/);
    assert.match(err(hb('--digest', prop.digest, '--as', 'claude:coord')), /--digest goes with --check/);
    assert.match(err(hb('--check', run, '--subject', 'code', '--as', 'claude:coord')), /--subject goes with a new run/);
    const none = hb('hornbook-adjudicate', '--task', 'DH-1', '--as', 'claude:coord');
    assert.equal(none.status, 0, err(none));
    assert.match(none.stdout.toString(), /no open material task findings; nothing to adjudicate/);
    task(p, ['pause', 'DH-1', '--reason', 'hold'], { as: 'claude:coord' });
    assert.match(err(hb('hornbook-adjudicate', '--task', 'DH-1', '--as', 'claude:coord')), /paused/);
  });

  test('a run launched with a provider profile is confirmed when its profile line names the recorded profile (DH-1574)', () => {
    const { project: p, root } = fixtures.tasks(1);
    grill(p, [{ id: 'F1', severity: 'blocker', text: 'a' }]);
    const run = '22222222-3333-4444-5555-666666666666';
    const prop = propose(p, 'task', run);
    const profile = { id: 'claude-subscription', variant: 'c'.repeat(64) };
    fs.writeFileSync(path.join(prop.art, 'provenance.json'), JSON.stringify({ run, profile }));
    const { hb, detail } = fakeArchon(p, root, run, prop, 'task');
    detail({ user_message: `DH-1 task\nProvider profile: ${profile.id} ${profile.variant}` });
    const ok = hb('--check', run, '--as', 'claude:coord', '--digest', prop.digest);
    assert.equal(ok.status, 0, err(ok));
    assert.match(JSON.parse(ok.stdout).recorded.receipt, /-adjudication-/);
    assert.equal(history(p).filter((r) => r.type === 'adjudication' && r.actor.id === 'claude:coord').length, 1);
  });
});
