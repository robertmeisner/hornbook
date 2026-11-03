// harness-adjudicate: selection, the in-run proposal gate, the coordinator's digest confirmation, and deferred findings.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkProposal } from '../components/backlog/lib/adjudicate.mjs';
import { clone, commitOnTaskBranch, gate, git, refine, setup, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const GATE = path.join(ROOT, 'components/workflows/.shared/gate.mjs');
const sha = (b) => createHash('sha256').update(b).digest('hex');
const status = (p, id = 'DH-1') => task(p, ['status', id, '--json']);
const history = (p, id = 'DH-1') => task(p, ['history', '--task', id, '--json']).history;
const tip = (p) => git(p, 'ls-remote', 'origin', 'refs/heads/hb/backlog').split(/\s/)[0];
const blob = (p, ref) => spawnSync('git', ['cat-file', 'blob', ref], { cwd: p }).stdout;
const gateRun = (p, args, input) => spawnSync(process.execPath, [GATE, ...args], { cwd: p, encoding: 'utf8', input });
const accept = (f) => ({ disposition: 'accepted', reason: 'the finding is right', evidence: [`evidence/${f.receipt}`] });

function grill(p, findings, as = 'claude:reviewer') {
  task(p, ['record', 'DH-1', 'grill', '--file', writeJsonFile(tmp(), 'g.json', { findings })], { as, env: { HB_SESSION: `s-${as}` } });
  return history(p).filter((r) => r.type === 'grill').at(-1).receipt;
}

// The in-run part of the workflow without a provider: load-findings, then the proposer's output through save-adjudication.
function propose(p, subject, run, decide = accept, id = 'DH-1') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-adj-'));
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
    const { project: p } = setup();
    const g = grill(p, [{ id: 'F1', severity: 'should', text: 'tighten' }, { id: 'F2', severity: 'blocker', text: 'wrong' }, { id: 'F3', severity: 'nit', text: 'typo' }]);
    const sel = task(p, ['findings', 'DH-1', '--json']);
    assert.equal(sel.stage, 'REFINING');
    assert.equal(sel.subject, 'task');
    assert.equal(sel.taskVersion, status(p).version);
    assert.deepEqual(sel.findings.map((f) => f.finding), ['F1', 'F2'], 'only material findings');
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
    confirm(p, prop, 'claude:coord', { subject: 'code' });
    assert.equal(status(p).stage, 'VERIFY');
  });
});

describe('harness-adjudicate proposal gate', () => {
  test('missing, duplicate, extra, malformed and unresolvable entries fail closed without a proposal', () => {
    const { project: p } = setup();
    grill(p, [{ id: 'F1', severity: 'should', text: 'a' }, { id: 'F2', severity: 'blocker', text: 'b' }]);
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
});

describe('harness-adjudicate confirmation', () => {
  test('the digest, the coordinator, pauses and ledger changes are checked; retries are idempotent', () => {
    const { project: p } = setup();
    grill(p, [{ id: 'F1', severity: 'should', text: 'a' }, { id: 'F2', severity: 'blocker', text: 'b' }]);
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
    task(p, ['delegate', 'DH-1', '--role', 'coordinator', '--delegate', 'codex:d', '--channel', 'x'], { as: 'claude:coord' });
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
    const p = setup();
    grill(p.project, [{ id: 'F1', severity: 'should', text: 'a' }]);
    const reject = () => ({ disposition: 'rejected', reason: 'not a defect', evidence: ['evidence/task.json'] });
    const a = propose(p.project, 'task', 'race-a', accept);
    const b = propose(p.project, 'task', 'race-b', reject);
    const second = clone(p.root, p.remote, 'second');
    const run = (cwd, prop) => new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(cwd, '.harness/bin/task.mjs'), 'adjudicate', 'DH-1', '--run', prop.run, '--subject', 'task', '--proposal', prop.file, '--digest', prop.digest, '--artifacts', prop.art, '--as', 'claude:coord'], { cwd, env: { ...process.env, HB_ACTOR: '' } });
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

describe('deferred findings', () => {
  test('stay blocking at READY, VERIFY and the integration recheck until accepted or rejected', () => {
    const { project: p } = setup();
    const defer = (f) => ({ disposition: 'deferred', reason: 'needs the owner', evidence: [`evidence/${f.receipt}`] });
    grill(p, [{ id: 'F1', severity: 'should', text: 'a' }]);
    confirm(p, propose(p, 'task', 'defer-task', defer), 'claude:coord');
    task(p, ['ready', 'DH-1', '--channel', 'chat: go'], { as: 'human:robert' });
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
    assert.equal(status(p).stage, 'ACCEPTANCE');
  });
});

// A copied node binary stands in for Archon: it prints the run detail and logs its arguments.
function fakeArchon(p, root, run, prop, subject) {
  const home = path.join(root, 'home');
  const plat = `${process.platform}-${process.arch}`;
  const archon = path.join(home, '.dev-harness/tools/archon/test', path.basename(process.execPath));
  fs.mkdirSync(path.dirname(archon), { recursive: true });
  fs.copyFileSync(process.execPath, archon);
  fs.mkdirSync(path.join(p, '.harness/releases/test'), { recursive: true });
  fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify({ release: 'test' }));
  fs.writeFileSync(path.join(p, '.harness/ledger.json'), JSON.stringify({ files: {}, preexisting: {}, reused: {} }));
  fs.writeFileSync(path.join(p, '.harness/releases/test/release.json'), JSON.stringify({ id: 'test', gates: { 'harness-adjudicate': ['provenance', 'final-gate'] }, tools: { archon: { version: 'test', bin: { [plat]: path.basename(process.execPath) } } } }));
  const wt = path.join(root, 'wt');
  fs.mkdirSync(wt);
  const fixture = path.join(root, 'detail.json');
  const detail = (over = {}) => fs.writeFileSync(fixture, JSON.stringify({ workflow_name: 'harness-adjudicate', status: 'completed', user_message: `DH-1 ${subject}`, working_path: wt,
    transcript_path: `${prop.root}/logs/${run}.jsonl`, runs: [], nodes: [{ nodeId: 'provenance', state: 'completed' }, { nodeId: 'final-gate', state: 'completed' }], ...over }));
  // Only the copied binary acts as Archon; every other node process is unaffected.
  const shim = path.join(root, 'archon-shim.cjs');
  const argv = path.join(root, 'archon-argv.jsonl');
  fs.writeFileSync(shim, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) { const fs = require('fs'); fs.appendFileSync(${JSON.stringify(argv)}, JSON.stringify(process.argv.slice(2)) + '\\n'); process.stdout.write(fs.readFileSync(${JSON.stringify(fixture)}, 'utf8')); process.exit(0); }`);
  const env = { ...process.env, HB_HOME: home, HB_ACTOR: '', NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` };
  const hb = (...args) => spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'run', ...args, '--project', p], { encoding: 'buffer', env });
  detail();
  const started = () => fs.readFileSync(argv, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((a) => a[0] === 'run'); // argv[1] is the resolved 'workflow' path under node
  return { hb, detail, started };
}
const err = (r) => r.stderr.toString();

describe('hb run with harness-adjudicate', () => {
  test('inspection prints the exact bytes and records nothing; only a matching digest from the coordinator confirms', () => {
    const { project: p, root } = setup();
    grill(p, [{ id: 'F1', severity: 'should', text: 'a' }]);
    const run = '11111111-2222-3333-4444-555555555555';
    const prop = propose(p, 'task', run);
    const { hb, detail } = fakeArchon(p, root, run, prop, 'task');
    const before = tip(p);
    const inspect = hb('--check', run, '--as', 'claude:coord');
    assert.equal(inspect.status, 0, err(inspect));
    assert.ok(inspect.stdout.equals(prop.bytes), 'stdout is exactly the proposal bytes');
    assert.match(err(inspect), new RegExp(`sha256 ${prop.digest}\\nnothing recorded`));
    assert.equal(tip(p), before, 'inspection records nothing');
    // The end of hb run --task only inspects, too.
    const started = hb('harness-adjudicate', '--task', 'DH-1', '--as', 'claude:coord');
    assert.equal(started.status, 0, err(started));
    assert.ok(started.stdout.equals(prop.bytes));
    assert.equal(tip(p), before, 'the end of a run records nothing');
    assert.match(err(hb('--check', run, '--as', 'claude:coord', '--digest', 'xyz')), /64-character/);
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

  test('a code run starts from the current branch, not the task branch, and is confirmed like a task run', () => {
    const { project: p, root } = setup();
    grill(p, [{ id: 'F1', severity: 'should', text: 'a' }]);
    const head = toReview(p, [{ id: 'R1', severity: 'blocker', text: 'breaks' }]);
    const run = '66666666-7777-8888-9999-000000000000';
    const prop = propose(p, 'code', run, () => ({ disposition: 'rejected', reason: 'x.txt is fine', evidence: [`${head}:src/x.txt:1`] }));
    assert.equal(prop.res.status, 0, prop.res.stderr);
    const { hb, started } = fakeArchon(p, root, run, prop, 'code');
    const r = hb('harness-adjudicate', '--task', 'DH-1', '--as', 'claude:coord');
    assert.equal(r.status, 0, err(r));
    assert.ok(r.stdout.equals(prop.bytes));
    const [args] = started();
    assert.equal(args.at(-1), 'DH-1 code');
    assert.equal(args[args.indexOf('--base') + 1], git(p, 'branch', '--show-current').trim(), 'the base is the current branch');
    const ok = hb('--check', run, '--as', 'claude:coord', '--digest', prop.digest);
    assert.equal(ok.status, 0, err(ok));
    assert.deepEqual(task(p, ['findings', 'DH-1', '--subject', 'code', '--json']).findings, []);
  });
});
