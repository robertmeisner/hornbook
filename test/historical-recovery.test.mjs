import { historicalRevision, retainedHost } from './historical-revision.mjs';
import { OLD_WORKFLOW_LAYOUT } from '../src/names.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { verifyRun } from '../src/run-verify.mjs';
import { importHost } from '../src/host.mjs';
import { treeHash, walk } from '../src/util.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { git, makeReady, setup, task } from './backlog-helpers.mjs';
import { installWorkflows, ledgerFiles, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const root = fs.mkdtempSync(path.join(TEST_TMP, 'historical-recovery-'));
test.after(() => removeFolder(root));

test('current CLI records a historical failed task with committed and uncommitted activations', () => {
  const { project } = setup(1);
  const home = path.join(root, 'real-recovery-home');
  const platform = `${process.platform}-${process.arch}`;
  // The stand-in Archon answers for whichever run id a check asks about, from a file the test can extend.
  const detailsFile = path.join(root, 'real-archon-details.json');
  // On POSIX a small script stands in for Archon. hb hashes the engine path on every check to prove it did not change,
  // and the 126 MB node binary made each check read that copy; the script answers the same reads in a few milliseconds.
  // Windows keeps the node binary, which the shim below loads, because a shebang script is not a Windows executable.
  const standalone = process.platform !== 'win32';
  const binName = standalone ? 'archon-standin' : path.basename(process.execPath);
  const binary = path.join(home, '.dev-harness/tools/archon/0.14.0', binName);
  fs.mkdirSync(path.dirname(binary), { recursive: true });
  if (standalone) {
    fs.writeFileSync(binary, `#!/usr/bin/env node\nconst fs = require('fs');\nconst details = JSON.parse(fs.readFileSync(${JSON.stringify(detailsFile)}, 'utf8'));\nconst d = details[process.argv[process.argv.indexOf('get') + 1]] ?? Object.values(details)[0];\nprocess.stdout.write(JSON.stringify(process.argv.includes('runs') ? { runs: Object.values(details), total: Object.values(details).length } : d));\n`, { mode: 0o755 });
  } else {
    // Linked, not copied: this stand-in is only executed, so another 126 MB copy buys nothing.
    placeStandIn(binary);
  }
  const historical = path.join(root, 'historical-source');
  fs.mkdirSync(historical);
  const revision = historicalRevision(process.cwd(), retainedHost);
  const archive = spawnSync('git', ['archive', revision, 'bin', 'src', 'components/backlog/lib', 'package.json'], { cwd: process.cwd(), maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  assert.equal(archive.status, 0, String(archive.stderr));
  const unpack = spawnSync('tar', ['-xf', '-'], { cwd: historical, input: archive.stdout, windowsHide: true });
  assert.equal(unpack.status, 0, String(unpack.stderr));
  const builder = { revision, fingerprint: treeHash(historical, walk(historical).filter((f) => /^(bin|src)\/|^package\.json$/.test(f))) };
  importHost(process.cwd(), builder, { HB_HOME: home });
  const binSha = createHash('sha256').update(fs.readFileSync(binary)).digest('hex');
  const tools = { archon: { version: '0.14.0', bin: { [platform]: binName }, assets: { [platform]: { name: binName, sha256: binSha } } } };
  const oldPrefix = `${revision}:.harness/releases/hornbook-0.12.127`;
  const workflow = git(process.cwd(), 'show', `${oldPrefix}/archon/harness/harness-task/harness-task.yaml`) + '\n';
  const originalRelease = JSON.parse(git(process.cwd(), 'show', `${oldPrefix}/release.json`));
  const install = (id) => {
    const dir = path.join(project, '.harness/releases', id);
    fs.mkdirSync(dir, { recursive: true });
    const gates = { 'harness-task': ['provenance', 'verify', 'final-gate'] };
    const facts = writeWorkflows(dir, gates, { 'harness-task': workflow }, OLD_WORKFLOW_LAYOUT);
    const lockFingerprint = writeLock(dir, tools);
    const content = releaseContent(dir);
    fs.writeFileSync(path.join(dir, 'release.json'), JSON.stringify({ id, content, lockFingerprint, builder, skills: {}, ...facts, archon: { models: { 'harness-task': originalRelease.archon.models['harness-task'] } }, tools }));
    installWorkflows(project, dir);
    const active = { release: id, content, lockFingerprint, builder };
    fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify(active));
    fs.writeFileSync(path.join(project, '.harness/ledger.json'), JSON.stringify({ release: id, files: ledgerFiles(dir), preexisting: {}, reused: {} }));
    return active;
  };
  const old = install('old-real');
  git(project, 'add', '-f', '.harness/active.json', '.harness/ledger.json', '.archon/workflows/harness');
  git(project, 'commit', '-qm', 'old release');
  git(project, 'push', '-q', 'origin', 'main');
  makeReady(project, 'DH-1');
  task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
  const shown = task(project, ['show', 'DH-1', '--json']);
  const claim = task(project, ['status', 'DH-1', '--json']).claim;
  git(project, 'fetch', '-q', 'origin');
  const branch = 'hb/harness-task-759';
  const wt = path.join(root, 'historic-real-wt');
  git(project, 'worktree', 'add', '-q', '-b', branch, wt, 'origin/hb/task/DH-1');
  const baseline = git(wt, 'rev-parse', 'HEAD');
  const id = 'abcdef01-2345-4789-abcd-ef0123456789';
  const message = `Backlog task DH-1 (version ${shown.version.slice(0, 12)}): Task 1\nHost launch branch: ${branch}`;
  const pointer = `${message.split('\n')[0]}\nRun message: sha256 ${createHash('sha256').update(message).digest('hex')} at /tmp/hb-run-message-fixture/message.md`;
  const proof = { task: 'DH-1', branch, actor: 'codex:w1', baseline, release: old.release, claimBaseline: claim.baseline, version: shown.version, messageHash: createHash('sha256').update(message).digest('hex') };
  fs.writeFileSync(path.join(project, '.harness/runs.jsonl'), JSON.stringify({ run: id, workflow: 'harness-task', deliveryLaunch: proof }) + '\n');
  const art = path.join(root, 'real-archon/artifacts/runs', id);
  fs.mkdirSync(art, { recursive: true });
  fs.writeFileSync(path.join(art, 'message.md'), message);
  fs.mkdirSync(path.join(art, 'suggestions'));
  fs.writeFileSync(path.join(art, 'suggestions/implement.json'), JSON.stringify([{ kind: 'harness', change: 'Improve fixture guidance', evidence: 'fixture' }]));
  fs.mkdirSync(path.join(project, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(project, 'docs/costs.md'), '<!-- hb:costs:begin -->\nold\n<!-- hb:costs:end -->\n');
  fs.writeFileSync(path.join(art, 'provenance.json'), JSON.stringify({ run: id, workflow: 'harness-task', task: pointer, branch, baseline, release: old.release, lockFingerprint: old.lockFingerprint, builder, claimBaseline: claim.baseline, criteriaSnapshot: { id: 'DH-1', version: shown.version.slice(0, 12) } }));
  const detail = { id, workflow_name: 'harness-task', status: 'failed', user_message: pointer, working_path: wt, checkout_baseline: { commit: baseline }, transcript_path: path.join(root, 'real-archon/logs', `${id}.jsonl`), nodes: [{ nodeId: 'implement', state: 'failed' }], started_at: '2026-11-01T00:00:00Z', completed_at: '2026-11-01T00:01:00Z' };
  // The stand-in Archon answers for whichever run id a check asks about, from a file the test can extend.
  const details = { [id]: detail };
  const writeDetails = () => fs.writeFileSync(detailsFile, JSON.stringify(details));
  writeDetails();
  // Windows runs the node stand-in through this shim; POSIX runs the tiny script written above.
  const shim = path.join(root, 'real-archon-shim.cjs');
  if (!standalone) fs.writeFileSync(shim, `if (process.execPath === ${JSON.stringify(binary)}) { const fs = require('fs'); const details = JSON.parse(fs.readFileSync(${JSON.stringify(detailsFile)}, 'utf8')); const d = details[process.argv[process.argv.indexOf('get') + 1]] ?? Object.values(details)[0]; process.stdout.write(JSON.stringify(process.argv.includes('runs') ? { runs: Object.values(details), total: Object.values(details).length } : d)); process.exit(0); }`);
  const env = { ...process.env, HB_HOME: home, ARCHON_HOME: path.join(root, 'isolated-archon-home'), ...(standalone ? {} : { NODE_OPTIONS: `--require=${JSON.stringify(shim)}` }) };
  const hb = (extra = [], extraEnv = {}, run = id) => spawnSync(process.execPath, [path.resolve('bin/hb.mjs'), 'run', '--check', run, '--as', 'codex:w1', '--project', project, '--json', ...extra], { encoding: 'utf8', env: { ...env, ...extraEnv }, windowsHide: true });
  const current = install('current-real');
  git(project, 'add', '-f', '.harness/active.json', '.harness/ledger.json', '.archon/workflows/harness');
  git(project, 'commit', '-qm', 'new release');
  const before = fs.readFileSync(path.join(project, '.harness/runs.jsonl'), 'utf8');
  const provenanceFile = path.join(art, 'provenance.json');
  const saved = fs.readFileSync(provenanceFile);
  fs.rmSync(provenanceFile);
  const missing = JSON.parse(hb().stdout);
  assert.match(missing.problems.join(' '), /no readable provenance/);
  fs.writeFileSync(provenanceFile, saved);
  const mode = JSON.parse(hb(['--reverify']).stdout);
  assert.match(mode.problems.join(' '), /ordinary --check/);
  assert.equal(fs.readFileSync(path.join(project, '.harness/runs.jsonl'), 'utf8'), before);
  assert.equal(fs.existsSync(path.join(art, 'run-record.json')), false);
  const previousHome = process.env.HB_HOME;
  process.env.HB_HOME = home;
  try {
    const recovery = { verify() {}, read(args) {
      if (args.includes('--events')) throw Object.assign(new Error('binding invalidated'), { recoveryBinding: true });
      return detail;
    } };
    assert.throws(() => verifyRun(project, id, 'harness-task', { recovery }), /binding invalidated/);
    let boundaries = 0;
    const partial = { read: () => detail, verify() {
      if (++boundaries === 2) throw Object.assign(new Error('binding invalidated; inspect completed writes'), { recoveryBinding: true });
    } };
    assert.throws(() => verifyRun(project, id, 'harness-task', { recovery: partial }), /inspect completed writes/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(art, 'run-record.json'))).run, id);
    assert.equal(fs.readFileSync(path.join(project, '.harness/runs.jsonl'), 'utf8'), before);
    fs.rmSync(path.join(art, 'run-record.json'));
  } finally { if (previousHome === undefined) delete process.env.HB_HOME; else process.env.HB_HOME = previousHome; }
  assert.equal(fs.readFileSync(path.join(project, '.harness/runs.jsonl'), 'utf8'), before);
  assert.equal(fs.existsSync(path.join(art, 'run-record.json')), false);
  for (const which of ['committed', 'uncommitted']) {
    const active = which === 'committed' ? current : install('uncommitted-real');
    const result = hb();
    assert.equal(result.status, 1, result.stderr);
    const output = JSON.parse(result.stdout);
    assert.equal(output.status, 'failed');
    assert.equal(output.verdict, 'blocked');
    assert.equal(output.recorded.task, 'DH-1');
    assert.equal(JSON.parse(fs.readFileSync(path.join(project, '.harness/active.json'))).release, active.release);
    const record = JSON.parse(fs.readFileSync(path.join(art, 'run-record.json')));
    assert.equal(record.provenance.release, old.release);
    assert.equal(record.baseline, baseline);
    assert.equal(record.provenance.builder.revision, revision);
    assert.ok(fs.existsSync(path.join(art, 'receipts-batch.json')));
  }
  const suggestions = JSON.parse(fs.readFileSync(path.join(art, 'suggestions.json'), 'utf8'));
  assert.equal(suggestions['harness|Improve fixture guidance'].status, 'kept');
  assert.doesNotMatch(fs.readFileSync(path.join(project, 'docs/costs.md'), 'utf8'), /\nold\n/);
  const history = task(project, ['history', '--task', 'DH-1', '--json']);
  const entry = history.history.find((item) => item.type === 'run');
  assert.ok(entry);
  const receipt = JSON.parse(git(project, 'show', `${history.ledger}:${entry.receipt}`));
  assert.equal(receipt.run, id);
  assert.equal(receipt.verdict, 'blocked');
  assert.equal(receipt.release, old.release);
  assert.equal(receipt.checkout_baseline, baseline);
  const lines = fs.readFileSync(path.join(project, '.harness/runs.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.ok(lines.some((row) => row.run === id && row.verdict === 'blocked' && row.release === old.release));

  // An ended run of a newer release, with its own provenance and a launch proof, for the adoption and mismatch cases.
  const journal = path.join(project, '.harness/runs.jsonl');
  const startedRun = (runId, launchProof) => {
    const art = path.join(root, 'real-archon/artifacts/runs', runId);
    fs.mkdirSync(art, { recursive: true });
    fs.writeFileSync(path.join(art, 'message.md'), message);
    fs.writeFileSync(path.join(art, 'provenance.json'), JSON.stringify({ run: runId, workflow: 'harness-task', task: pointer, branch, baseline,
      release: old.release, lockFingerprint: old.lockFingerprint, builder, claimBaseline: claim.baseline, criteriaSnapshot: { id: 'DH-1', version: shown.version.slice(0, 12) } }));
    fs.appendFileSync(journal, JSON.stringify({ run: runId, workflow: 'harness-task', deliveryLaunch: launchProof }) + '\n');
    details[runId] = { ...detail, id: runId, transcript_path: path.join(root, 'real-archon/logs', `${runId}.jsonl`) };
    writeDetails();
    return art;
  };

  // AC #3: an adopted run's launch proof carries the source run's baseline; the adopted run records with its own
  // baseline and the original attribution.
  const adoptedId = 'fedcba98-7654-4321-fedc-ba9876543210';
  const sourceBaseline = '8679367c164d93ce43c3b6967ef600159a0a7f0d';
  const adoptedArt = startedRun(adoptedId, { ...proof, actor: 'codex:w2', originalActor: 'codex:w1', baseline: sourceBaseline, continuation: { mode: 'adopt', sourceRun: id } });
  fs.appendFileSync(journal, JSON.stringify({ run: adoptedId, workflow: 'harness-task', recovery: 'adopt', attempt: 1, state: 'started', actor: 'codex:w2', originalActor: 'codex:w1', sourceRun: id }) + '\n');
  const adopted = JSON.parse(hb([], {}, adoptedId).stdout);
  assert.equal(adopted.verdict, 'blocked', adopted.problems?.join('\n'));
  assert.equal(adopted.recorded.task, 'DH-1');
  const adoptedRecord = JSON.parse(fs.readFileSync(path.join(adoptedArt, 'run-record.json')));
  assert.equal(adoptedRecord.baseline, baseline, "the adopted run records its own start baseline");
  assert.equal(adoptedRecord.continuation?.originalActor, 'codex:w1', 'the original attribution is kept');

  // AC #4: a changed proof field is named with its recorded and proof values, and nothing is recorded.
  const changedId = '11111111-2222-4333-8444-555566667777';
  const changedArt = startedRun(changedId, { ...proof, branch: 'hb/other-branch' });
  const changed = JSON.parse(hb([], {}, changedId).stdout);
  assert.equal(changed.recorded, null);
  const branchProblem = (changed.problems ?? []).find((problem) => problem.includes('branch'));
  assert.ok(branchProblem && branchProblem.includes('hb/other-branch') && branchProblem.includes(branch), (changed.problems ?? []).join('\n'));
  assert.equal((changed.problems ?? []).length, 1, 'only the changed field is named');
  assert.equal(fs.existsSync(path.join(changedArt, 'run-record.json')), false, 'nothing was recorded');
});
