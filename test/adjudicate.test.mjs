// harness-adjudicate: selection, the in-run proposal gate, the coordinator's digest confirmation, and deferred findings.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { TEST_TMP } from './temp-root.mjs';
import path from 'node:path';
import { checkProposal } from '../components/backlog/lib/adjudicate.mjs';
import { pumpCycle } from '../src/pump.mjs';
import { builderIdentity } from '../src/build.mjs';
import { importHost } from '../src/host.mjs';
import { installWorkflows, ledgerFiles, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { commitOnTaskBranch, fixtures, gate, git, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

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

describe('harness-adjudicate selection', () => {
  test('subjects default by stage, carry receipt hashes and heads, and an invalid subject is refused', () => {
    const { project: p } = fixtures.tasks(1);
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
  });
});

describe('legacy code should findings (DH-726)', () => {
  test('a should finding of a code review still blocks the review gate until it is adjudicated', () => {
    const { project: p } = fixtures.tasks(1);
    grill(p, [{ id: 'F1', severity: 'blocker', text: 'task blocker, adjudicated by toReview' }]);
    toReview(p, [{ id: 'R1', severity: 'should', text: 'legacy advice on code' }]);
    assert.deepEqual(task(p, ['findings', 'DH-1', '--subject', 'code', '--json']).findings.map((f) => [f.finding, f.severity]), [['R1', 'should']]);
    assert.match(gate(p, 'DH-1', 'VERIFY').reasons.join('\n'), /unadjudicated material findings: .*R1/);
  });
});

describe('harness-adjudicate proposal gate', () => {
  test('missing, duplicate, extra, malformed and unresolvable entries fail closed without a proposal', () => {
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
      missing: [f1], duplicate: [f1, f1, f2], extra: [f1, f2, { ...f1, finding: 'Z9' }],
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

// A copied node binary stands in for Archon: it prints the run detail and logs its arguments.
function fakeArchon(p, root, run, prop, subject) {
  const home = path.join(root, 'home');
  const plat = `${process.platform}-${process.arch}`;
  const archon = path.join(home, '.dev-harness/tools/archon/test', path.basename(process.execPath));
  fs.mkdirSync(path.dirname(archon), { recursive: true });
  fs.copyFileSync(process.execPath, archon);
  const relDir = path.join(p, '.harness/releases/test');
  fs.mkdirSync(relDir, { recursive: true });
  const gates = { 'harness-adjudicate': ['provenance', 'final-gate'] };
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
  fs.writeFileSync(path.join(prop.art, 'provenance.json'), JSON.stringify({ run, release: 'test', lockFingerprint, builder, baseline }));
  importHost(ROOT, builder, { HB_HOME: home });
  const wt = path.join(root, 'wt');
  fs.mkdirSync(wt);
  installWorkflows(wt, relDir);
  const fixture = path.join(root, 'detail.json');
  const detail = (over = {}) => fs.writeFileSync(fixture, JSON.stringify({ workflow_name: 'harness-adjudicate', status: 'completed', user_message: `DH-1 ${subject}`, working_path: wt, checkout_baseline: { commit: baseline },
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

describe('hb run with harness-adjudicate', () => {
  test('the pump uses the real run check and digest confirmation as a distinct PO on an unset ledger', async () => {
    const { project: p, root } = fixtures.tasks(1);
    grill(p, [{ id: 'F1', severity: 'blocker', text: 'a' }]);
    const id = '11111111-2222-3333-4444-555555555555';
    const prop = propose(p, 'task', id, () => ({ disposition: 'rejected', reason: 'already addressed', evidence: ['evidence/task.json'] }));
    assert.equal(prop.res.status, 0, prop.res.stderr);
    const { hb } = fakeArchon(p, root, id, prop, 'task');
    const actor = 'human:robert', now = Date.parse('2026-11-11T12:00:00Z');
    const ended = (run, workflow, age) => ({ id: run, workflow: `harness-${workflow}`, task: 'DH-1', status: 'completed', stale: false, live: false, started: now - age, ended: now - age });
    const check = (...args) => {
      const result = hb('--check', id, '--as', actor, '--json', ...args);
      assert.equal(result.status, 0, err(result));
      return JSON.parse(result.stdout);
    };
    const lines = [];
    const io = {
      runs: () => [ended('groom', 'groom', 60000), ended(id, 'adjudicate', 1000)],
      recorded: () => new Map([['groom', 'passed'], [id, 'passed']]),
      check: () => check(), confirm: (_id, digest) => check('--digest', digest),
      brief: () => task(p, ['brief', '--json']),
      refining: () => task(p, ['list', '--status', 'REFINING', '--json']).tasks,
      roles: () => { const t = task(p, ['show', 'DH-1', '--json']); return { ...t.meta, version: t.version }; },
      ready: (taskId, version, channel) => task(p, ['ready', taskId, '--expect-version', version, '--channel', channel], { as: actor }),
      propose: () => ({ ids: [], free: 0 }), start: () => { throw new Error('unexpected launch'); }, claim: () => {},
    };
    await pumpCycle({ actor, builds: 0, grooms: 0, io, memo: { said: new Set(), tried: new Set() }, now, say: (line) => lines.push(line) });
    assert.ok(lines.some((line) => line.startsWith('confirmed adjudication')), lines.join('\n'));
    assert.equal(status(p).stage, 'READY');
    const row = history(p).find((r) => r.type === 'adjudication');
    const receipt = JSON.parse(blob(p, `origin/hb/backlog:${row.receipt}`));
    assert.equal(receipt.actor.id, actor);
    assert.equal(receipt.proposalDigest, prop.digest);
    assert.equal(receipt.taskVersion, prop.selection.taskVersion);
    assert.ok(!status(p).ignored.some((r) => r.receipt === row.receipt));
  });

  test('inspection prints the exact bytes and records nothing; only a matching digest from the coordinator confirms', () => {
    const { project: p, root } = fixtures.tasks(1);
    grill(p, [{ id: 'F1', severity: 'blocker', text: 'a' }]);
    const run = '11111111-2222-3333-4444-555555555555';
    const prop = propose(p, 'task', run);
    const { hb, detail } = fakeArchon(p, root, run, prop, 'task');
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
    const started = hb('harness-adjudicate', '--task', 'DH-1', '--as', 'claude:coord');
    assert.equal(started.status, 0, err(started));
    assert.equal(JSON.parse(started.stdout.toString()).run, run);
    const later = hb('--check', run, '--as', 'claude:coord');
    assert.ok(later.stdout.equals(prop.bytes));
    assert.equal(tip(p), before, 'the end of a run records nothing');
    assert.match(err(hb('--check', run, '--as', 'claude:coord', '--digest', 'xyz')), /64-character/);
    const badJson = hb('--check', run, '--as', 'claude:coord', '--digest', 'xyz', '--json');
    assert.equal(badJson.status, 1);
    assert.deepEqual(JSON.parse(badJson.stdout).actionable.references, []);

    assert.match(err(hb('--check', run, '--as', 'claude:coord', '--digest', sha('x'))), /no longer has sha256/);
    // Both the proposal and a digest stored next to it are replaced after inspection.
    const forged = Buffer.from(prop.bytes.toString().replace('the finding is right', 'forged'));
    fs.writeFileSync(prop.file, forged);
    fs.writeFileSync(path.join(prop.art, 'proposal.sha256'), sha(forged));
    assert.match(err(hb('--check', run, '--as', 'claude:coord', '--digest', prop.digest)), /no longer has sha256/);
    fs.writeFileSync(prop.file, prop.bytes);
    for (const [over, why] of [[{ status: 'failed' }, /failed/], [{ status: 'paused' }, /paused/], [{ nodes: [{ nodeId: 'provenance', state: 'completed' }, { nodeId: 'final-gate', state: 'failed' }] }, /gate final-gate is failed/], [{ workflow_name: 'harness-groom' }, /confirms only harness-adjudicate/], [{ user_message: 'DH-1' }, /no "<task> <subject>" message/]]) {
      detail(over);
      const r = hb('--check', run, '--as', 'claude:coord', '--digest', prop.digest);
      assert.equal(r.status, 1);
      assert.match(err(r), why);
    }
    detail();
    assert.match(err(hb('--check', run, '--as', 'codex:w1', '--digest', prop.digest)), /codex:w1 is not the coordinator/);
    assert.equal(tip(p), before, 'no refusal wrote anything');
    const ok = hb('--check', run, '--as', 'claude:coord', '--digest', prop.digest);
    const confirmed = hb('--check', run, '--as', 'claude:coord', '--digest', prop.digest, '--json');
    assert.equal(JSON.parse(confirmed.stdout).actionable.next_action, null);
    assert.equal(ok.status, 0, err(ok));
    assert.match(JSON.parse(ok.stdout).recorded.receipt, /-adjudication-/);
    assert.equal(history(p).filter((r) => r.type === 'adjudication' && r.actor.id === 'claude:coord').length, 1);
    // Starting a run: invalid subjects, other workflows and an empty selection never reach Archon.
    assert.match(err(hb('harness-adjudicate', '--task', 'DH-1', '--subject', 'x', '--as', 'claude:coord')), /must be task or code/);
    assert.match(err(hb('harness-groom', '--task', 'DH-1', '--subject', 'task', '--as', 'claude:coord')), /only for harness-adjudicate/);
    assert.match(err(hb('--digest', prop.digest, '--as', 'claude:coord')), /--digest goes with --check/);
    assert.match(err(hb('--check', run, '--subject', 'code', '--as', 'claude:coord')), /--subject goes with a new run/);
    const none = hb('harness-adjudicate', '--task', 'DH-1', '--as', 'claude:coord');
    assert.equal(none.status, 0, err(none));
    assert.match(none.stdout.toString(), /no open material task findings; nothing to adjudicate/);
    task(p, ['pause', 'DH-1', '--reason', 'hold'], { as: 'claude:coord' });
    assert.match(err(hb('harness-adjudicate', '--task', 'DH-1', '--as', 'claude:coord')), /paused/);
  });
});
