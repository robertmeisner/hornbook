// DH-1715 (issue #188): the stdout of every hb deliver call, single or --batch, is its one result document; whatever the
// call writes on the way (progress, run notices, node lines of an in-process integration) goes to stderr.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import { builderIdentity } from '../src/build.mjs';
import { importHost } from '../src/host.mjs';
import { hashFile, treeHash } from '../src/util.mjs';
import { publishStandInState, standInSource } from './archon-stand-in.mjs';
import { git, setup } from './backlog-helpers.mjs';
import { installWorkflows, ledgerFiles, PLATFORM, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const NODE_LINE = '[integrate-merge] Started';
const GROOM_RUN = 'abcdef01-2345-4789-abcd-ef0123456789';

// The stub task script of test/delivery-entry.test.mjs: every task it is asked about waits for acceptance.
const TASK_STUB = `const kind = process.argv[2];
if (kind === 'show') console.log(JSON.stringify({ ledger: 'HEAD', version: 'v', meta: { coordinator: 'codex:worker', po: 'human:po', owner: 'human:owner' }, sections: { acceptance: 'criteria' } }));
else if (kind === 'history') console.log(JSON.stringify({ ledger: 'HEAD', history: process.argv.includes('*') ? [] : [{ type: 'verify', receipt: 'receipts/DH-1/verify/01.json' }] }));
else console.log(JSON.stringify({ ledger: 'HEAD', version: 'v', stage: 'ACCEPTANCE', claim: { actor: { id: 'codex:worker' } }, open: { task: [], code: [] }, children: [] }));
`;

// A step of the delivery that writes a line to stdout through console.log, as runWorkflow writes an in-process
// integration's node lines: preloaded into hb, it writes NODE_LINE whenever the delivery asks the task script for a status.
const CHATTY = `import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
const original = cp.spawnSync;
cp.spawnSync = function spawnSync(c, a, o) {
  if (String(a?.[0]).endsWith('task.mjs') && a[1] === 'status') console.log(${JSON.stringify(NODE_LINE)});
  return original.call(this, c, a, o);
};
syncBuiltinESMExports();
`;

// A project the real CLI accepts before delivery runs (cliDeliveryProject in test/delivery-entry.test.mjs): an installed
// release with the stub task script, its ledger and the retained host the command verifies.
function cliDeliveryProject() {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'deliver-one-'));
  const home = path.join(project, 'home');
  const rel = path.join(project, '.harness/releases/test');
  fs.mkdirSync(path.join(rel, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(rel, 'bin/task.mjs'), TASK_STUB);
  fs.mkdirSync(path.join(project, '.harness/bin'), { recursive: true });
  fs.copyFileSync(path.join(rel, 'bin/task.mjs'), path.join(project, '.harness/bin/task.mjs'));
  const content = treeHash(rel);
  fs.writeFileSync(path.join(rel, 'release.json'), JSON.stringify({ id: 'test', content, lockFingerprint: 'lock', skills: {}, gates: {} }));
  const receipt = 'receipts/DH-1/verify/01.json';
  fs.mkdirSync(path.join(project, path.dirname(receipt)), { recursive: true });
  fs.writeFileSync(path.join(project, receipt), JSON.stringify({ task: 'DH-1', type: 'verify', run: 'source-1', integration: 'main', integrated: 'i'.repeat(40),
    reviewedHead: 'r'.repeat(40), range: { base: 'b'.repeat(40), head: 'i'.repeat(40) }, checks: [{ name: 'test', command: 'node test', exitCode: 0 }], launch: 'l1' }));
  const builder = builderIdentity();
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'test', content, lockFingerprint: 'lock', builder }));
  fs.writeFileSync(path.join(project, '.harness/ledger.json'), JSON.stringify({ release: 'test',
    files: { '.harness/bin/task.mjs': hashFile(path.join(project, '.harness/bin/task.mjs')) }, preexisting: {}, reused: {} }));
  const git = (...args) => {
    const r = spawnSync('git', ['-C', project, ...args], { encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, r.stderr);
  };
  git('init', '-q');
  git('add', '-f', '.harness/active.json', '.harness/ledger.json', '.harness/bin/task.mjs', receipt);
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'installed release');
  importHost(ROOT, builder, { HB_HOME: home });
  const chatty = path.join(project, 'chatty #1.mjs');
  fs.writeFileSync(chatty, CHATTY);
  return { project, home, chatty };
}

const chattyCli = (f, args) => spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), ...args, '--project', f.project], {
  encoding: 'utf8', windowsHide: true,
  env: { ...process.env, HB_HOME: f.home, NODE_OPTIONS: `--import=${pathToFileURL(f.chatty).href}` },
});

// The one document stdout holds; a second document or a stray line fails here with the whole output.
const oneDocument = (r) => {
  try { return JSON.parse(r.stdout); } catch (e) {
    throw new Error(`stdout is not one JSON document (${e.message}): status ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
  }
};

test('criterion 1: a single delivery whose step writes to stdout prints one JSON document and the line on stderr', () => {
  const f = cliDeliveryProject();
  const r = chattyCli(f, ['deliver', 'DH-1', '--json', '--as', 'codex:worker']);
  assert.equal(oneDocument(r).outcome, 'acceptance-required', r.stderr);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stderr.split(/\r?\n/).includes(NODE_LINE), r.stderr);
});

test('criterion 3: a batch delivery whose step writes to stdout prints one JSON document', () => {
  const f = cliDeliveryProject();
  const r = chattyCli(f, ['deliver', '--batch', 'DH-1', 'DH-2', '--json', '--as', 'codex:worker']);
  const batch = oneDocument(r);
  assert.equal(batch.outcome, 'blocked', r.stderr);
  assert.deepEqual(batch.left.map((l) => l.task), ['DH-1', 'DH-2']);
  assert.ok(r.stderr.split(/\r?\n/).includes(NODE_LINE), r.stderr);
  assert.match(r.stderr.trimEnd().split(/\r?\n/).at(-1), /^hb: blocked: /);
});

// The groom path of issue #188: a real backlog whose DH-1 is REFINING and unclaimed, an installed release with
// hornbook-groom, and the stand-in Archon of test/archon-stand-in.mjs, whose groom run completes as it starts (run.completes).
function groomProject() {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'deliver-groom-'));
  const home = path.join(root, 'home');
  const STATE = path.join(root, 'state');
  fs.mkdirSync(STATE);
  const bin = path.join(home, '.dev-harness/tools/archon/test', path.basename(process.execPath));
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  placeStandIn(bin);
  publishStandInState(fs, STATE, { runs: [] });
  fs.writeFileSync(path.join(STATE, 'run.completes'), '');
  const shim = path.join(root, 'shim.cjs');
  fs.writeFileSync(shim, standInSource({ STATE, PIPE: path.join(root, 'ipc'), UUID: GROOM_RUN, HELLO_GRANDCHILD: '' }));
  const { project } = setup();
  const rel = path.join(project, '.harness/releases/test');
  fs.mkdirSync(rel, { recursive: true });
  const facts = writeWorkflows(rel, { 'hornbook-groom': ['x'] });
  const tools = { archon: { version: 'test', bin: { [PLATFORM]: path.basename(process.execPath) } } };
  const lockFingerprint = writeLock(rel, tools);
  fs.cpSync(path.join(project, '.harness/bin'), path.join(rel, 'bin'), { recursive: true });
  installWorkflows(project, rel);
  const content = releaseContent(rel);
  const builder = builderIdentity();
  const preexisting = Object.fromEntries(git(project, 'ls-files', '.harness/bin').split('\n').map((f) => [f, hashFile(path.join(project, f))]));
  fs.writeFileSync(path.join(rel, 'release.json'), JSON.stringify({ id: 'test', content, lockFingerprint, skills: {}, gates: facts.gates, sessions: facts.sessions, tools }));
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'test', content, lockFingerprint, builder }));
  fs.writeFileSync(path.join(project, '.harness/ledger.json'), JSON.stringify({ release: 'test', files: ledgerFiles(rel), reused: {}, preexisting }));
  git(project, 'add', '-f', '.harness/active.json', '.harness/ledger.json', '.harness/bin', '.archon/workflows/hornbook');
  git(project, 'commit', '-qm', 'activate test release');
  git(project, 'push', '-q', 'origin', 'main');
  importHost(ROOT, builder, { HB_HOME: home });
  return { project, home, STATE, shim };
}

test('criterion 2: a delivery that runs a groom prints one JSON document and its run notice on stderr only', () => {
  const f = groomProject();
  const r = spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'deliver', 'DH-1', '--json', '--as', 'claude:coord', '--project', f.project], {
    encoding: 'utf8', windowsHide: true,
    env: { ...process.env, HB_HOME: f.home, NODE_OPTIONS: `--require=${JSON.stringify(f.shim.replaceAll('\\', '/'))}` },
  });
  const answer = oneDocument(r);
  assert.equal(typeof answer.outcome, 'string', r.stdout);
  const notice = new RegExp(`^hb: run ${GROOM_RUN} keeps going if this command ends`, 'm');
  assert.match(r.stderr, notice);
  assert.doesNotMatch(r.stdout, /keeps going/);
});
