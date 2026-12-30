// Fixture and builders shared by test/groom-baseline.test.mjs, test/groom-reuse.test.mjs and
// test/groom-siblings.test.mjs. Each test process gets its own repo, runs folder, shared folder and counter, so the split
// files share no state. The gate is started as a process, exactly as a workflow step starts it.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after } from 'node:test';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { importCommits } from './backlog-helpers.mjs';
import * as archon from '../src/run-verify.mjs';
import { hostCheckRecord } from '../src/integrate.mjs';

export const gate = path.resolve('components/workflows/.shared/gate.mjs');
export const hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
export const write = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value)); };
export const json = (file) => JSON.parse(fs.readFileSync(file));
export const tmp = fs.mkdtempSync(path.join(TEST_TMP, 'hb-groom-base-'));
export const repo = path.join(tmp, 'repo'), runs = path.join(tmp, 'artifacts/runs');
fs.mkdirSync(repo); fs.mkdirSync(runs, { recursive: true });
export const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim();
git('init', '-q', '-b', 'main'); git('config', 'user.name', 'Test'); git('config', 'user.email', 'test@example.test');
fs.writeFileSync(path.join(repo, 'tracked'), 'baseline'); git('add', 'tracked'); git('commit', '-qm', 'baseline');
export const baseline = git('rev-parse', 'HEAD');
export const sharedRel = '.archon/workflows/hornbook/.shared';
export const shared = path.join(repo, sharedRel);
export const counter = path.join(tmp, 'count');
export const command = [process.execPath, '-e', `require("fs").appendFileSync(${JSON.stringify(counter)}, "x")`];
let seq = 0;
export const nextId = (prefix) => `${prefix}${++seq}`;
export const count = () => (fs.existsSync(counter) ? fs.readFileSync(counter, 'utf8').length : 0);

// Writes one groom's inputs; the gate runs on them synchronously (run) or in the background (start).
export function prepare(config, { notes = [], release = 'release', ref = baseline, sharedDir = shared, tiers, seconds = 30, checkSetup = null } = {}) {
  const setupFile = path.join(sharedDir, 'check-setup.json');
  if (checkSetup !== null) write(setupFile, checkSetup); else fs.rmSync(setupFile, { force: true });
  write(path.join(sharedDir, 'checks.json'), config);
  write(path.join(sharedDir, 'check-limit.json'), { seconds });
  const tierFile = path.join(sharedDir, 'check-tiers.json');
  if (tiers) write(tierFile, tiers); else fs.rmSync(tierFile, { force: true });
  const id = nextId('run'), art = path.join(runs, id);
  write(path.join(art, 'task.json'), { id: 'T-1', meta: { baseline: ref } });
  write(path.join(art, 'provenance.json'), { release });
  write(path.join(art, 'run-input.json'), notes);
  return { id, art, file: path.join(art, 'groom-baseline/results.json') };
}
// The shared result is kept for no time here, so a rerun of the same contract runs fresh checks, as these tests expect.
export const groomEnv = (id, env) => ({ ...process.env, HB_HEAVY_CHECKS: '0', WORKFLOW_ID: id, HB_TEST_GROOM_RETENTION_MS: '0', ...env });
export function run(config, { cwd = repo, ...options } = {}) {
  const r = prepare(config, options);
  const proc = spawnSync(process.execPath, [gate, 'groom-baseline', r.art], { cwd, encoding: 'utf8', env: groomEnv(r.id), windowsHide: true });
  return { ...r, proc, result: fs.existsSync(r.file) ? json(r.file) : null };
}
// The run record the host writes: the baseline-check node and its evidence digest bind the manifest; the run's own
// final status and verdict do not (DH-678).
export function record(r, nodeState = 'completed') {
  const output = r.proc.stdout.trim();
  const node = { nodeId: 'baseline-check', state: nodeState, outputPreview: output };
  const proof = nodeState === 'completed' ? archon.groomBaselineEvidence([node], r.art) : null;
  write(path.join(r.art, 'run-record.json'), {
    run: r.id, workflow: 'hornbook-groom', status: nodeState === 'completed' ? 'completed' : 'failed',
    verdict: nodeState === 'completed' ? 'passed' : 'blocked', artifacts: r.art,
    nodes: { 'baseline-check': node.state }, outputs: { 'baseline-check': output },
    ...(proof && { baselineEvidence: proof.digest }),
  });
  return proof;
}
export const recordFile = (r) => path.join(r.art, 'run-record.json');
export function outcome(r, status, verdict) {
  write(recordFile(r), { ...json(recordFile(r)), status, verdict });
}

// --- integration fixture: a finished journal, its retained logs and the ledger receipt ---
export const integrationDir = path.join(repo, '.harness/integration');
export const execution = () => ({ node: process.version, platform: process.platform, arch: process.arch, limitSeconds: 30 });
export const journalFile = (run) => path.join(integrationDir, `${run}.json`);
export const gitTry = (...args) => spawnSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true });
// A step by default: the next step needs the records gone. A finally block passes { step: false } (test/remove-folder.mjs).
export function clearIntegration({ step = true } = {}) {
  removeFolder(integrationDir, { step });
  execFileSync('git', ['update-ref', '--stdin'], { cwd: repo, input: 'delete refs/heads/hb/backlog\ndelete refs/remotes/origin/hb/backlog\n', windowsHide: true });
}
// The ledger receipt files, written with one git fast-import as the backlog helpers build a synthetic history.
export function ledgerCommit(entries) {
  return importCommits(repo, 'refs/heads/hb/backlog', [{ files: Object.fromEntries(Object.entries(entries).map(([file, value]) => [file, JSON.stringify(value)])), message: 'ledger' }]).at(-1);
}
export function integrationJournal({ checks, run = nextId('int'), release = 'release', candidate = baseline, execution: ex = execution(), phase = 'done', task = 'T-1', durationMs = 100 } = {}) {
  fs.mkdirSync(path.join(integrationDir, 'host-checks', run), { recursive: true });
  const hostChecks = Object.entries(checks).map(([name, cmd], i) => {
    const output = `.harness/integration/host-checks/${run}/${String(i).padStart(32, '0')}.log`;
    fs.writeFileSync(path.join(repo, output), `host check ${name} of ${run}\n`);
    return hostCheckRecord({ name, command: cmd, candidate, execution: ex, exitCode: 0, durationMs: durationMs + i, loadAverage: null, outputSha256: hash(path.join(repo, output)), output });
  });
  const j = { v: 1, run, task, phase, candidate, release, checks, hostChecks };
  write(journalFile(run), j);
  return j;
}
export const saveJournal = (j) => write(journalFile(j.run), j);
export const receiptOf = (j, overrides = {}) => ({ task: j.task, type: 'verify', node: 'host', run: j.run, integrated: j.candidate, checks: j.hostChecks, ...overrides });
export const saveLedger = (receipt) => ledgerCommit({ [`receipts/${receipt.task}/${receipt.run}-verify-0000000000000000.json`]: receipt });

// --- lane fixture: a closed lane's record, its retained logs (as integrationJournal keeps them) and its receipts ---
export function laneRecord({ checks, id = nextId('lane'), steps = [{ task: 'T-1' }], release = 'release', head = baseline, ...extra } = {}) {
  const j = integrationJournal({ checks, run: id, release, candidate: head });
  fs.rmSync(journalFile(id));
  const lane = { v: 1, id, steps, result: { head, release, checks, records: j.hostChecks, at: 'now' }, outcome: 'landed', ...extra };
  write(path.join(integrationDir, 'lane', id, 'lane.json'), lane);
  return { lane, j };
}
export const saveLedgers = (receipts) => ledgerCommit(Object.fromEntries(receipts.map((r, i) => [`receipts/${r.task}/${r.run}-verify-000000000000000${i}.json`, r])));
export const laneReceipt = ({ j }, task = 'T-1', overrides = {}) => receiptOf(j, { task, ...overrides });

// --- DH-722: grooms that need the baseline of one contract at the same time run its checks once ---
const sha = (text) => createHash('sha256').update(text).digest('hex');
export const sharedFolder = path.join(tmp, 'artifacts/groom-shared');
// The folder entry of a contract: the SHA-256 of the contract the gate builds for a project without check tiers.
export const keyOf = (config, { release = 'release', seconds = 30 } = {}) => sha(JSON.stringify({
  project: fs.realpathSync(runs), checks: config, tiers: null,
  execution: { node: process.version, platform: process.platform, arch: process.arch, limitSeconds: seconds }, release, baseline,
}));
export const lockOf = (config, options) => path.join(sharedFolder, `${keyOf(config, options)}.lock`);
export const resultOf = (config, options) => path.join(sharedFolder, `${keyOf(config, options)}.result`);

// A groom started in the background; the shared result is kept for the default window and the notes come every 100 ms.
export function start(config, { env = {}, prepared, ...options } = {}) {
  const r = prepared ?? prepare(config, options);
  let stderr = '', stdout = '';
  const child = spawn(process.execPath, [gate, 'groom-baseline', r.art], { cwd: repo, windowsHide: true, env: groomEnv(r.id, { HB_TEST_GROOM_RETENTION_MS: '600000', HB_TEST_GROOM_POLL_MS: '20', HB_TEST_GROOM_NOTE_MS: '100', ...env }) });
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  const done = new Promise((resolve) => child.on('close', (status) => resolve({ status, stdout, stderr })));
  return { ...r, child, done, stderr: () => stderr, output: () => ({ status: child.exitCode, signal: child.signalCode, stdout, stderr }) };
}
export async function groom(config, options) {
  const g = start(config, options);
  const proc = await g.done;
  return { ...g, proc, result: fs.existsSync(g.file) ? json(g.file) : null };
}
export const settled = async (g) => ({ ...g, proc: await g.done, result: fs.existsSync(g.file) ? json(g.file) : null });

after(() => removeFolder(tmp));
