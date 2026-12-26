import { historicalRevision, retainedHost } from './historical-revision.mjs';
import { OLD_WORKFLOW_LAYOUT } from '../src/names.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { importHost } from '../src/host.mjs';
import { treeHash, walk } from '../src/util.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { git, makeReady, setup, task } from './backlog-helpers.mjs';
import { installWorkflows, ledgerFiles, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

// DH-1712: a completed hornbook-task run of an older release whose retained host refuses the active release's tools
// (a wrapper-folder bin such as pi/pi) is recorded by the current hb through the historical-recovery route.
// DH-2152: a failed or cancelled one is too, with a plain --wait or --check.
const root = fs.mkdtempSync(path.join(TEST_TMP, 'older-host-tools-'));
test.after(() => removeFolder(root));

const platform = `${process.platform}-${process.arch}`;
const home = path.join(root, 'home');
const detailsFile = path.join(root, 'archon-details.json');
// On POSIX a small script stands in for the recovery-engine Archon; Windows keeps the node binary behind a shim.
const standalone = process.platform !== 'win32';
const binName = standalone ? 'archon-standin' : path.basename(process.execPath);
const binary = path.join(home, '.dev-harness/tools/archon/0.14.0', binName);
fs.mkdirSync(path.dirname(binary), { recursive: true });
const answer = `const details = JSON.parse(require('fs').readFileSync(${JSON.stringify(detailsFile)}, 'utf8')); const d = details[process.argv[process.argv.indexOf('get') + 1]] ?? Object.values(details)[0]; process.stdout.write(JSON.stringify(process.argv.includes('runs') ? { runs: Object.values(details), total: Object.values(details).length } : d));`;
if (standalone) fs.writeFileSync(binary, `#!/usr/bin/env node\n${answer}\n`, { mode: 0o755 });
else placeStandIn(binary);
const shim = path.join(root, 'archon-shim.cjs');
if (!standalone) fs.writeFileSync(shim, `if (process.execPath === ${JSON.stringify(binary)}) { ${answer} process.exit(0); }`);

// The retained host: a pre-DH-1563 releaseTools that refuses any '/' in an executable name, unless the accepting
// variant is selected. Its CLI checks the project's active release with that rule, as an older host's hostForRun does.
const source = path.join(root, 'old host source');
const files = {
  'package.json': '{"type":"module"}\n',
  'src/archon.mjs': 'export {};\n',
  'src/util.mjs': 'export {};\n',
  'components/backlog/lib/process-tree.mjs': 'export {};\n',
  // The workflow parsers stay the current ones, so the release facts read the same through the retained host.
  'src/build.mjs': `export { checkGateRules, checkSessionRules } from ${JSON.stringify(pathToFileURL(path.resolve('src/build.mjs')).href)};\n`,
  'src/models.mjs': `export { parseNodes } from ${JSON.stringify(pathToFileURL(path.resolve('src/models.mjs')).href)};\n`,
  'src/host.mjs': `export function releaseTools(release) {
  if (process.env.HB_TEST_RETAINED_ACCEPTS) return release.tools ?? {};
  for (const [name, tool] of Object.entries(release?.tools ?? {})) for (const [platform, file] of Object.entries(tool.bin ?? {})) {
    if (String(file).includes('/')) throw new Error(\`release \${release.id} tools cannot be verified from its pinned lock (\${name} records an unsafe executable name for \${platform})\`);
  }
  return release.tools ?? {};
}
`,
  'bin/hb.mjs': `import fs from 'node:fs';
import path from 'node:path';
import { releaseTools } from '../src/host.mjs';
const argv = process.argv;
const project = argv[argv.indexOf('--project') + 1];
const active = JSON.parse(fs.readFileSync(path.join(project, '.harness/active.json'), 'utf8'));
const dir = path.join(project, '.harness/releases', active.release);
try { releaseTools(JSON.parse(fs.readFileSync(path.join(dir, 'release.json'), 'utf8')), dir); }
catch (e) { console.error(e.message); process.exit(1); }
console.log('retained host checked ' + argv[argv.indexOf(argv.includes('--wait') ? '--wait' : '--check') + 1]);
`,
};
for (const [file, text] of Object.entries(files)) {
  fs.mkdirSync(path.dirname(path.join(source, file)), { recursive: true });
  fs.writeFileSync(path.join(source, file), text);
}
const builder = { hostFingerprint: treeHash(source, walk(source)) };
importHost(source, builder, { HB_HOME: home });

const { project } = setup(1);
const binSha = createHash('sha256').update(fs.readFileSync(binary)).digest('hex');
const archon = { version: '0.14.0', bin: { [platform]: binName }, assets: { [platform]: { name: binName, sha256: binSha } } };
// A workflow whose review contract the recovery route can verify, as test/historical-recovery.test.mjs reads it.
const revision = historicalRevision(process.cwd(), retainedHost);
const oldPrefix = `${revision}:.harness/releases/hornbook-0.12.127`;
const workflow = git(process.cwd(), 'show', `${oldPrefix}/archon/harness/harness-task/harness-task.yaml`) + '\n';
const models = JSON.parse(git(process.cwd(), 'show', `${oldPrefix}/release.json`)).archon.models['harness-task'];
const install = (id, tools) => {
  const dir = path.join(project, '.harness/releases', id);
  fs.mkdirSync(dir, { recursive: true });
  const facts = writeWorkflows(dir, { 'harness-task': ['provenance', 'verify', 'final-gate'] }, { 'harness-task': workflow }, OLD_WORKFLOW_LAYOUT);
  const lockFingerprint = writeLock(dir, tools);
  const content = releaseContent(dir);
  fs.writeFileSync(path.join(dir, 'release.json'), JSON.stringify({ id, content, lockFingerprint, builder, skills: {}, ...facts, archon: { models: { 'harness-task': models } }, tools }));
  installWorkflows(project, dir);
  const active = { release: id, content, lockFingerprint, builder };
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify(active));
  fs.writeFileSync(path.join(project, '.harness/ledger.json'), JSON.stringify({ release: id, files: ledgerFiles(dir), preexisting: {}, reused: {} }));
  git(project, 'add', '-f', '.harness/active.json', '.harness/ledger.json', '.archon/workflows/harness');
  git(project, 'commit', '-qm', id);
  return active;
};
const old = install('old', { archon });
git(project, 'push', '-q', 'origin', 'main');
makeReady(project, 'DH-1');
task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
const shown = task(project, ['show', 'DH-1', '--json']);
const claim = task(project, ['status', 'DH-1', '--json']).claim;
git(project, 'fetch', '-q', 'origin');
const branch = 'hb/harness-task-1712';
const wt = path.join(root, 'task-wt');
git(project, 'worktree', 'add', '-q', '-b', branch, wt, 'origin/hb/task/DH-1');
const baseline = git(wt, 'rev-parse', 'HEAD');
// The active release, committed: it pins a tool whose executable sits in a wrapper folder.
install('current', { archon, pi: { version: '1.0.0', bin: { [platform]: 'pi/pi' } } });

const message = `Backlog task DH-1 (version ${shown.version.slice(0, 12)}): Task 1\nHost launch branch: ${branch}`;
const messageHash = createHash('sha256').update(message).digest('hex');
const pointer = `${message.split('\n')[0]}\nRun message: sha256 ${messageHash} at /tmp/hb-run-message-fixture/message.md`;
const proof = { task: 'DH-1', branch, actor: 'codex:w1', baseline, release: old.release, claimBaseline: claim.baseline, version: shown.version, messageHash };
const journal = path.join(project, '.harness/runs.jsonl');
const details = {};
// A run of the old release, completed unless another Archon status is named, with its provenance, message and launch proof.
const completedRun = (id, launchProof, status = 'completed') => {
  const art = path.join(root, 'archon/artifacts/runs', id);
  fs.mkdirSync(art, { recursive: true });
  fs.writeFileSync(path.join(art, 'message.md'), message);
  fs.writeFileSync(path.join(art, 'provenance.json'), JSON.stringify({ run: id, workflow: 'harness-task', task: pointer, branch, baseline, release: old.release, lockFingerprint: old.lockFingerprint, builder, claimBaseline: claim.baseline, criteriaSnapshot: { id: 'DH-1', version: shown.version.slice(0, 12) } }));
  fs.appendFileSync(journal, JSON.stringify({ run: id, workflow: 'harness-task', deliveryLaunch: launchProof }) + '\n');
  details[id] = { id, workflow_name: 'harness-task', status, user_message: pointer, working_path: wt, checkout_baseline: { commit: baseline }, transcript_path: path.join(root, 'archon/logs', `${id}.jsonl`), nodes: [{ nodeId: 'implement', state: 'completed' }], started_at: '2026-11-01T00:00:00Z', completed_at: '2026-11-01T00:01:00Z' };
  fs.writeFileSync(detailsFile, JSON.stringify(details));
  return path.join(art, 'run-record.json');
};
const runId = 'abcdef01-2345-4789-abcd-ef0123456789';
const record = completedRun(runId, proof);
const changedId = '11111111-2222-4333-8444-555566667777';
const changedRecord = completedRun(changedId, { ...proof, version: 'f'.repeat(64) });
const cancelledId = '22222222-3333-4444-8555-666677778888';
const cancelledRecord = completedRun(cancelledId, proof, 'cancelled');
const checkedCancelledId = '33333333-4444-4555-8666-777788889999';
const checkedCancelledRecord = completedRun(checkedCancelledId, proof, 'cancelled');
const failedId = '44444444-5555-4666-8777-88889999aaaa';
const failedRecord = completedRun(failedId, proof, 'failed');
const acceptedId = '55555555-6666-4777-8888-9999aaaabbbb';
const acceptedRecord = completedRun(acceptedId, proof, 'cancelled');
const changedCancelledId = '66666666-7777-4888-8999-aaaabbbbcccc';
const changedCancelledRecord = completedRun(changedCancelledId, { ...proof, version: 'f'.repeat(64) }, 'cancelled');

const env = { ...process.env, HB_HOME: home, ARCHON_HOME: path.join(root, 'isolated-archon-home'), ...(standalone ? {} : { NODE_OPTIONS: `--require=${JSON.stringify(shim)}` }) };
delete env.HB_TEST_RETAINED_ACCEPTS;
const hbRun = (args, extraEnv = {}) => spawnSync(process.execPath, [path.resolve('bin/hb.mjs'), 'run', ...args, '--as', 'test:me', '--project', project], { encoding: 'utf8', env: { ...env, ...extraEnv }, windowsHide: true });
const hb = (id, extraEnv = {}) => hbRun(['--check', id, '--json'], extraEnv);
const wait = (id, extra = [], extraEnv = {}) => hbRun(['--wait', id, ...extra], extraEnv);

test('delegates: a completed older run whose retained host accepts the active tools is handed to that host', () => {
  const result = hb(runId, { HB_TEST_RETAINED_ACCEPTS: '1' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`retained host checked ${runId}`));
  assert.equal(fs.existsSync(record), false);
});

test('evidence: a changed launch proof is refused before anything is recorded', () => {
  const result = hb(changedId);
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stderr, /unsafe executable name/);
  assert.match(result.stdout + result.stderr, /historical recovery requires matching original task and project launch evidence/);
  assert.match(result.stdout + result.stderr, /task version/);
  assert.equal(fs.existsSync(changedRecord), false);
});

test('records: the current hb records a completed older run its retained host cannot check', () => {
  const result = hb(runId);
  assert.doesNotMatch(result.stderr, /unsafe executable name/);
  const output = JSON.parse(result.stdout);
  assert.equal(output.status, 'completed');
  assert.equal(output.verdict, 'blocked', (output.problems ?? []).join('\n'));
  assert.equal(result.status, 1);
  assert.equal(output.recorded.task, 'DH-1');
  const written = JSON.parse(fs.readFileSync(record, 'utf8'));
  assert.equal(written.provenance.release, old.release);
  assert.equal(written.baseline, baseline);
});

test('waits: an older hb that accepts the active tools still handles the wait of a cancelled run', () => {
  const result = wait(acceptedId, [], { HB_TEST_RETAINED_ACCEPTS: '1' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`retained host checked ${acceptedId}`));
  assert.equal(fs.existsSync(acceptedRecord), false);
});

test('waits: a cancelled run with a changed launch proof is refused before anything is recorded', () => {
  const result = wait(changedCancelledId);
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stderr, /unsafe executable name/);
  assert.match(result.stdout + result.stderr, /historical recovery requires matching original task and project launch evidence/);
  assert.match(result.stdout + result.stderr, /task version/);
  assert.equal(fs.existsSync(changedCancelledRecord), false);
});

test('waits: the current hb records a cancelled older run its retained host cannot check', () => {
  const result = wait(cancelledId, ['--json']);
  assert.doesNotMatch(result.stderr, /unsafe executable name/);
  assert.equal(JSON.parse(result.stdout).status, 'cancelled');
  const written = JSON.parse(fs.readFileSync(cancelledRecord, 'utf8'));
  assert.equal(written.provenance.release, old.release);
  const lines = fs.readFileSync(journal, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const verdict = lines.find((row) => row.run === cancelledId && row.verdict);
  assert.equal(verdict?.verdict, 'blocked', 'runs.jsonl holds a blocked verdict line for the cancelled run');
  assert.equal(verdict.artifacts, path.dirname(cancelledRecord));
});

test('checks: the current hb records a cancelled older run its retained host cannot check', () => {
  const result = hb(checkedCancelledId);
  assert.doesNotMatch(result.stderr, /unsafe executable name/);
  const output = JSON.parse(result.stdout);
  assert.equal(output.status, 'cancelled');
  assert.equal(output.recorded.task, 'DH-1');
  assert.equal(fs.existsSync(checkedCancelledRecord), true);
});

test('waits: the current hb records a failed older run its retained host cannot check', () => {
  const result = wait(failedId);
  assert.doesNotMatch(result.stderr, /unsafe executable name/);
  const written = JSON.parse(fs.readFileSync(failedRecord, 'utf8'));
  assert.equal(written.provenance.release, old.release);
});
