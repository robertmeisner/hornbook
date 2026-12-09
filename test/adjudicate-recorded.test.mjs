// hb run --check of a hornbook-adjudicate run a receipt already names (DH-1632, issue #175): stdout stays the exact
// proposal bytes, and stderr says where it is recorded instead of offering a --digest that would be refused.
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
import { commitOnTaskBranch, fixtures, git, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const GATE = path.join(ROOT, 'components/workflows/.shared/gate.mjs');
const sha = (b) => createHash('sha256').update(b).digest('hex');
const status = (p, id = 'DH-1') => task(p, ['status', id, '--json']);
const history = (p, id = 'DH-1') => task(p, ['history', '--task', id, '--json']).history;
const gateRun = (p, args, input) => spawnSync(process.execPath, [GATE, ...args], { cwd: p, encoding: 'utf8', input, windowsHide: true });
const accept = (f) => ({ disposition: 'accepted', reason: 'the finding is right', evidence: [`evidence/${f.receipt}`] });
const err = (r) => r.stderr.toString();

function grill(p, findings, as = 'claude:reviewer') {
  task(p, ['record', 'DH-1', 'grill', '--file', writeJsonFile(tmp(), 'g.json', { findings })], { as, env: { HB_SESSION: `s-${as}` } });
}

// The in-run part of the workflow without a provider: load-findings, then the proposer's output through save-adjudication.
function propose(p, subject, run, decide = accept) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'hb-adj-'));
  const art = path.join(root, 'artifacts/runs', run);
  fs.mkdirSync(art, { recursive: true });
  fs.writeFileSync(path.join(art, 'provenance.json'), JSON.stringify({ run }));
  const load = gateRun(p, ['load-findings', art, 'DH-1', subject]);
  assert.equal(load.status, 0, load.stderr);
  const selection = JSON.parse(fs.readFileSync(path.join(art, 'selection.json'), 'utf8'));
  const res = gateRun(p, ['save-adjudication', art], JSON.stringify({ findings: selection.findings.map((f) => ({ receipt: f.receipt, finding: f.finding, ...decide(f) })) }));
  assert.equal(res.status, 0, res.stderr);
  const file = path.join(art, 'proposal.json');
  const bytes = fs.readFileSync(file);
  return { run, root, art, file, bytes, digest: sha(bytes) };
}

let standin;
const standinAsset = () => (standin ??= { name: path.basename(process.execPath), sha256: sha(fs.readFileSync(process.execPath)) });

// A linked node binary stands in for Archon: it prints the run detail of one adjudication run.
function fakeArchon(p, root, prop, subject) {
  const home = path.join(root, 'home');
  const plat = `${process.platform}-${process.arch}`;
  const archon = path.join(home, '.dev-harness/tools/archon/test', path.basename(process.execPath));
  fs.mkdirSync(path.dirname(archon), { recursive: true });
  placeStandIn(archon);
  const relDir = path.join(p, '.harness/releases/test');
  fs.mkdirSync(relDir, { recursive: true });
  const gates = { 'hornbook-adjudicate': ['provenance', 'final-gate'] };
  writeWorkflows(relDir, gates);
  const tools = { archon: { version: 'test', bin: { [plat]: path.basename(process.execPath) }, assets: { [plat]: standinAsset() } } };
  const lockFingerprint = writeLock(relDir, tools);
  const content = releaseContent(relDir);
  const builder = builderIdentity();
  fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify({ release: 'test', content, lockFingerprint, builder }));
  fs.writeFileSync(path.join(p, '.harness/ledger.json'), JSON.stringify({ release: 'test', files: ledgerFiles(relDir), preexisting: {}, reused: {} }));
  fs.writeFileSync(path.join(relDir, 'release.json'), JSON.stringify({ id: 'test', content, lockFingerprint, skills: {}, gates, tools }));
  installWorkflows(p, relDir);
  git(p, 'add', '-f', '.harness/active.json', '.harness/ledger.json', ...Object.keys(ledgerFiles(relDir)));
  git(p, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'release fixture');
  const baseline = git(p, 'rev-parse', 'HEAD');
  const provenanceFile = path.join(prop.art, 'provenance.json');
  fs.writeFileSync(provenanceFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(provenanceFile, 'utf8')), release: 'test', lockFingerprint, builder, baseline }));
  importHost(ROOT, builder, { HB_HOME: home });
  const wt = path.join(root, 'wt');
  fs.mkdirSync(wt);
  installWorkflows(wt, relDir);
  const fixture = path.join(root, 'detail.json');
  fs.writeFileSync(fixture, JSON.stringify({ workflow_name: 'hornbook-adjudicate', status: 'completed', user_message: `DH-1 ${subject}`, working_path: wt, checkout_baseline: { commit: baseline },
    transcript_path: `${prop.root}/logs/${prop.run}.jsonl`, runs: [], nodes: [{ nodeId: 'provenance', state: 'completed' }, { nodeId: 'final-gate', state: 'completed' }] }));
  const shim = path.join(root, 'archon-shim.cjs');
  fs.writeFileSync(shim, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) { if (require('path').basename(process.argv[1] ?? '') === 'project') { process.stdout.write('{"projects":[]}'); process.exit(0); } process.stdout.write(require('fs').readFileSync(${JSON.stringify(fixture)}, 'utf8')); process.exit(0); }`);
  const env = { ...process.env, HB_HOME: home, HB_ACTOR: '', NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` };
  return (...args) => spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'run', ...args, '--project', p], { encoding: 'buffer', env, windowsHide: true });
}

// Confirms the run by its digest through hb run --check, as a coordinator does, and returns the receipt.
function confirmed(hb, prop) {
  const ok = hb('--check', prop.run, '--as', 'claude:coord', '--digest', prop.digest, '--json');
  assert.equal(ok.status, 0, err(ok));
  return JSON.parse(ok.stdout).recorded.receipt;
}

describe('inspecting an adjudication a receipt already names', () => {
  test('after a confirmed code adjudication and a reject, the inspection says where it is recorded and that a new --digest is refused', () => {
    const { project: p, root } = fixtures.tasks(1);
    grill(p, [{ id: 'F1', severity: 'blocker', text: 'a' }]);
    const ready = propose(p, 'task', 'ready-run');
    task(p, ['adjudicate', 'DH-1', '--run', ready.run, '--subject', 'task', '--proposal', ready.file, '--digest', ready.digest, '--artifacts', ready.art, '--json'], { as: 'claude:coord' });
    task(p, ['ready', 'DH-1', '--channel', 'chat: "Publish READY"'], { as: 'human:robert' });
    task(p, ['claim', 'DH-1'], { as: 'codex:w1' });
    const base = status(p).batchBaseline;
    const head = commitOnTaskBranch(p, 'DH-1');
    task(p, ['record', 'DH-1', 'review', '--file', writeJsonFile(tmp(), 'r.json', { base, head, findings: [{ id: 'R1', severity: 'blocker', text: 'breaks' }] })], { as: 'claude:reviewer' });
    const run = '33333333-4444-5555-6666-777777777777';
    const prop = propose(p, 'code', run, () => ({ disposition: 'rejected', reason: 'x.txt is fine', evidence: [`${head}:src/x.txt:1`] }));
    const hb = fakeArchon(p, root, prop, 'code');
    const receipt = confirmed(hb, prop);
    assert.equal(status(p).stage, 'VERIFY');
    task(p, ['reject', 'DH-1', '--to', 'REFINING', '--reason', 'rework', '--channel', 'chat: no'], { as: 'human:robert' });
    const inspect = hb('--check', run, '--as', 'claude:coord');
    assert.equal(inspect.status, 0, err(inspect));
    assert.ok(inspect.stdout.equals(prop.bytes), 'stdout is exactly the proposal bytes');
    assert.ok(err(inspect).includes(`already recorded in ${receipt}`), err(inspect));
    assert.match(err(inspect), /a new --digest is refused as stale: groom DH-1 again/);
    assert.ok(!err(inspect).includes('nothing recorded; to confirm'), err(inspect));
    assert.equal(history(p).find((r) => r.receipt === receipt)?.counted, false, 'the reject set the receipt aside');
  });

  test('a confirmed task adjudication that still counts is reported recorded, with no refusal note and no --digest action', () => {
    const { project: p, root } = fixtures.tasks(1);
    grill(p, [{ id: 'F1', severity: 'blocker', text: 'a' }]);
    const run = '44444444-5555-6666-7777-888888888888';
    const prop = propose(p, 'task', run);
    const hb = fakeArchon(p, root, prop, 'task');
    const receipt = confirmed(hb, prop);
    const inspect = hb('--check', run, '--as', 'claude:coord');
    assert.equal(inspect.status, 0, err(inspect));
    assert.ok(inspect.stdout.equals(prop.bytes), 'stdout is exactly the proposal bytes');
    assert.ok(err(inspect).includes(`already recorded in ${receipt}`), err(inspect));
    assert.doesNotMatch(err(inspect), /refused|nothing recorded; to confirm/);
    const json = JSON.parse(hb('--check', run, '--as', 'claude:coord', '--json').stdout);
    assert.ok(json.actionable.next_action.includes(`already recorded in ${receipt}`), json.actionable.next_action);
    assert.doesNotMatch(json.actionable.next_action, /--digest/);
    assert.equal(history(p).find((r) => r.receipt === receipt)?.run, run);
  });
});
