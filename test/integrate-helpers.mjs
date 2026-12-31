// Fixtures for hornbook-integrate: a real backlog with DH-1 at VERIFY, a local bare origin, an installed test release,
// and the stand-in Archon of fixtures/integrate/fake-archon.cjs. Fixture runs prove the host flow locally only.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import diagnostics from 'node:diagnostics_channel';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { TEST_TMP } from './temp-root.mjs';
import { advance, commitOnTaskBranch, fixedFile, git, makeReady, setup, sharedSnapshot, task, taskPath, writeJsonFile } from './backlog-helpers.mjs';
import { runWorkflow } from '../src/run-start.mjs';
import { checkRun } from '../src/verdict-recording.mjs';
import { builderIdentity } from '../src/build.mjs';
import { hashFile } from '../src/util.mjs';
import './archon-stand-in.mjs'; // Under Bun, makes hb's supervisor load the shim below (DH-1911).
import { endTree } from '../components/backlog/lib/process-tree.mjs';
import { endRecordedPid, startTimeOf } from './started-pid.mjs';
import { installWorkflows, ledgerFiles, legacyWorkflow, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

export const COORD = 'claude:coord';
export const ROOT = path.resolve(import.meta.dirname, '..');
// The fixture release's check limit, recorded with every host check (DH-678).
export const CHECK_LIMIT_SECONDS = 300;
// The runtime version a host check records (DH-678): this Node, or under Bun the `node` on PATH that runs the gate and the
// checks (DH-1119, DH-1911).
export const GATE_NODE = process.versions.bun ? spawnSync('node', ['--version'], { encoding: 'utf8', windowsHide: true }).stdout.trim() : process.version;
const GATES = ['provenance', 'candidate', 'final-gate'];
const plat = `${process.platform}-${process.arch}`;

// One linked node binary per test-file process serves as Archon.
const home = fs.mkdtempSync(path.join(TEST_TMP, 'hb-integrate-home-'));
export const archon = path.join(home, '.dev-harness/tools/archon/test', path.basename(process.execPath));
fs.mkdirSync(path.dirname(archon), { recursive: true });
placeStandIn(archon);
const shim = path.join(home, 'shim.cjs');
// hb's detached supervisor loads the shim too: it records itself before it runs, and a hold file keeps it at its exit
// (DH-2610). Windows starts it as the test's own child, so no start time is read there (that costs a PowerShell start).
// Its last act here is a sign that it ended, so running() can tell it from a program that got its number (DH-2787).
fs.writeFileSync(shim, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) require(${JSON.stringify(path.join(ROOT, 'test/fixtures/integrate/fake-archon.cjs'))});
else if (process.argv.includes('--supervise')) {
  const fs = require('fs'), path = require('path'), state = process.env.FAKE_ARCHON_STATE, hold = path.join(state, 'supervisor.hold');
  const startTime = process.platform === 'win32' ? null : require(${JSON.stringify(path.join(ROOT, 'test/started-pid.mjs'))}).startTimeOf(process.pid);
  const sign = path.join(state, 'supervisor-' + process.pid + '.ended');
  fs.rmSync(sign, { force: true });
  fs.writeFileSync(path.join(state, 'supervisor-' + process.pid + '.json'), JSON.stringify({ pid: process.pid, startTime }));
  process.on('exit', () => {
    for (let i = 0; i < 1200 && fs.existsSync(hold); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    try { fs.writeFileSync(sign, ''); } catch { /* the test has removed its state folder */ }
  });
}
`);

// The traits of the DH-2 batch, not its content: a task branch with several commits, a merge of a sibling task branch
// (DH-2 merged its sibling branches four times) and an activation-style change to a root file (its release commits).
// Returns the reviewed head.
function dh2Batch(project) {
  const first = commitOnTaskBranch(project, 'DH-1', 'src/dh-1/DH-1.txt');
  git(project, 'checkout', '-q', '-B', 'sibling', git(project, 'rev-parse', `${first}~1`));
  fs.mkdirSync(path.join(project, 'src/sibling'), { recursive: true });
  fs.writeFileSync(path.join(project, 'src/sibling/S.txt'), 'sibling\n');
  git(project, 'add', 'src/sibling/S.txt');
  git(project, 'commit', '-qm', 'sibling work');
  git(project, 'checkout', '-q', 'work-DH-1');
  git(project, 'merge', '-q', '--no-ff', '-m', 'merge sibling', 'sibling');
  fs.writeFileSync(path.join(project, 'VERSION'), '0.1.1\n');
  git(project, 'add', 'VERSION');
  git(project, 'commit', '-qm', 'activate 0.1.1');
  git(project, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/task/DH-1');
  return git(project, 'rev-parse', 'HEAD');
}

// allow: the integration.allow list committed in harness.json on main; null leaves it out.
// suffix: the integration.mergeMessageSuffix committed there; undefined leaves it out.
// lines: DH-1 changes lines.txt instead of its own file, so a later change on main makes the merged patch differ.
// batch: DH-1's batch has the DH-2 traits (dh2Batch), so the merged patch can match the reviewed one.
// lfs: the release's lfs setting (DH-1137), written before the release content is hashed.
// second: with delivery, DH-2 stands at VERIFY beside the claimed DH-1 (DH-2738).
function build({ allow = [{ target: 'main', actors: [COORD] }], lines = false, batch = false, suffix, fastLane = false, delivery = false, checkSetup, hostCheck, hostCheckOmitEnv, checkLimit, checkQuiet, tiers = false, lfs, second = false } = {}) {
  const p = setup(second ? 2 : 1);
  const { project } = p;
  if (delivery) {
    const file = taskPath(project, 'DH-1');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('It works', 'The documentation contains the small change; check docs/change.md.'));
    task(project, ['save', 'DH-1'], { as: COORD });
  }
  fs.writeFileSync(path.join(project, 'harness.json'), `${JSON.stringify({ name: 'fixture', ...(allow && { integration: { allow, ...(suffix !== undefined && { mergeMessageSuffix: suffix }) } }) }, null, 2)}\n`);
  fs.writeFileSync(path.join(project, 'lines.txt'), Array.from({ length: 10 }, (_, i) => `line ${i + 1}\n`).join(''));
  const preexisting = Object.fromEntries(git(project, 'ls-files', '.harness/bin').split('\n').map((f) => [f, hashFile(path.join(project, f))]));
  const rel = path.join(project, '.harness/releases/test');
  fs.mkdirSync(path.join(rel, 'archon/hornbook/.shared'), { recursive: true });
  // The release records the rendered workflow its ledger installs, so the host entry point can prove its gate facts.
  const facts = writeWorkflows(rel, { 'hornbook-integrate': GATES, ...(delivery && { 'hornbook-task': ['provenance', 'verify', 'final-gate'] }) }, delivery ? { 'hornbook-task': legacyWorkflow(['provenance', 'verify', 'final-gate']) } : {});
  const tools = { archon: { version: 'test', bin: { [plat]: path.basename(process.execPath) } } };
  const lockFingerprint = writeLock(rel, tools);
  // The check fails without the task's change, so it proves it ran at the candidate; FAKE_CHECK_FAIL fails it on demand.
  const checkText = `const fs = require('fs');
if (process.env.FAKE_CHECK_COUNTER) fs.appendFileSync(process.env.FAKE_CHECK_COUNTER, 'x');
process.exit(!fs.existsSync(${JSON.stringify(delivery ? 'docs/change.md' : lines ? 'lines.txt' : 'src/dh-1/DH-1.txt')}) ? 3 : process.env.FAKE_CHECK_FAIL ? 4 : 0);
`;
  // The stand-in Archon runs the release's own copy. checks.json (inside the release content hash) names the same text at
  // one fixed place in the shared fixtures root, so it holds one path in every copy and no copy is edited after the build.
  fs.writeFileSync(path.join(rel, 'check.cjs'), checkText);
  fs.writeFileSync(path.join(rel, 'archon/hornbook/.shared/checks.json'), JSON.stringify({ test: `node "${fixedFile('check.cjs', checkText).replaceAll('\\', '/')}"` }));
  if (tiers) {
    const checks = JSON.parse(fs.readFileSync(path.join(rel, 'archon/hornbook/.shared/checks.json'), 'utf8'));
    fs.writeFileSync(path.join(rel, 'archon/hornbook/.shared/check-tiers.json'), JSON.stringify({ quick: checks, full: checks, singleTest: ['node', '{test}'] }));
  }
  fs.writeFileSync(path.join(rel, 'archon/hornbook/.shared/check-limit.json'), JSON.stringify({ seconds: CHECK_LIMIT_SECONDS }));
  if (checkSetup !== undefined) fs.writeFileSync(path.join(rel, 'archon/hornbook/.shared/check-setup.json'), JSON.stringify(checkSetup));
  if (hostCheckOmitEnv) fs.writeFileSync(path.join(rel, 'archon/hornbook/.shared/host-check-omit-env.json'), JSON.stringify(hostCheckOmitEnv));
  if (checkLimit !== undefined) fs.writeFileSync(path.join(rel, 'archon/hornbook/.shared/check-limit.json'), JSON.stringify({ seconds: checkLimit, quiet: checkQuiet }));
  if (lfs !== undefined) fs.writeFileSync(path.join(rel, 'archon/hornbook/.shared/lfs.json'), JSON.stringify(lfs));
  if (hostCheck) fs.writeFileSync(path.join(rel, 'archon/hornbook/.shared/checks.json'), JSON.stringify(typeof hostCheck === 'string' ? { test: hostCheck } : hostCheck));
  fs.cpSync(path.join(project, '.harness/bin'), path.join(rel, 'bin'), { recursive: true });
  installWorkflows(project, rel);
  const content = releaseContent(rel);
  const builder = builderIdentity();
  fs.writeFileSync(path.join(rel, 'release.json'), JSON.stringify({ id: 'test', skills: {}, content, lockFingerprint, gates: facts.gates, sessions: facts.sessions, tools }));
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'test', content, lockFingerprint, builder }));
  fs.writeFileSync(path.join(project, '.harness/ledger.json'), JSON.stringify({ release: 'test', files: ledgerFiles(rel), reused: {}, preexisting }));
  git(project, 'add', '-f', 'harness.json', 'lines.txt', '.harness/ledger.json', '.harness/active.json', '.archon/workflows/hornbook');
  git(project, 'commit', '-qm', 'fixture release');
  git(project, 'push', '-q', 'origin', 'main');
  if (fastLane) {
    task(project, ['set', 'fastLane', '{"enabled":true}'], { as: 'human:robert' });
    task(project, ['fast-lane', 'DH-1', '--attest', 'observable'], { as: COORD });
  }
  makeReady(project, 'DH-1');
  task(project, ['claim', 'DH-1'], { as: delivery ? COORD : 'codex:w1' });
  if (second) {
    makeReady(project, 'DH-2');
    task(project, ['claim', 'DH-2'], { as: 'codex:w1' });
    advance(project, 'DH-2', 'VERIFY');
    git(project, 'checkout', '-q', 'main');
  }
  if (delivery) return p;
  if (lines || batch) {
    const head = batch ? dh2Batch(project) : commitOnTaskBranch(project, 'DH-1', 'lines.txt');
    task(project, ['record', 'DH-1', 'run', '--file', writeJsonFile(p.root, 'run.json', { run: `run-${batch ? 'batch' : 'lines'}`, head, verdict: 'pass', claimant: 'codex:w1', role: 'implementer' })], { as: 'codex:w1' });
  }
  advance(project, 'DH-1', 'VERIFY');
  git(project, 'checkout', '-q', 'main');
  return p;
}

// A shared template named by the hash of the options, keyed by the files and values the build reads.
const KEY_SOURCES = () => [import.meta.filename, path.join(ROOT, 'test/release-fixture.mjs'), path.join(ROOT, 'test/fixtures/legacy-review-workflow.yaml'), { text: JSON.stringify(builderIdentity()) }];
export const fixture = (opts = {}) => sharedSnapshot(`integrate ${createHash('sha256').update(JSON.stringify(opts)).digest('hex').slice(0, 12)}`, () => build(opts), KEY_SOURCES());

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; } };

// hb's own exit work comes after the sign, so a supervisor counts as ended only once its sign is this old. It stays below
// the 60 s of untilSupervisorsEnd.
const SIGN_MS = 30000;

// Each test gets its own Archon state; the environment points hb at the stand-in Archon.
export function useArchon(p, mode = 'merge') {
  const state = fs.mkdtempSync(path.join(TEST_TMP, 'archon-'));
  fs.writeFileSync(path.join(state, 'mode.json'), JSON.stringify(mode));
  Object.assign(process.env, { HB_HOME: home, FAKE_ARCHON_STATE: state, FAKE_CHECK_COUNTER: path.join(state, 'checks.count'), NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` });
  delete process.env.FAKE_CHECK_FAIL;
  const lines = (f) => (fs.existsSync(path.join(state, f)) ? fs.readFileSync(path.join(state, f), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const supervisors = () => fs.readdirSync(state).filter((f) => /^supervisor-\d+\.json$/.test(f)).map((f) => JSON.parse(fs.readFileSync(path.join(state, f), 'utf8')));
  const signedOff = (pid) => Date.now() - (fs.statSync(path.join(state, `supervisor-${pid}.ended`), { throwIfNoEntry: false })?.mtimeMs ?? Infinity) > SIGN_MS;
  return {
    state,
    supervisors,
    // The recorded supervisors still running, proven by start time where they recorded one. Without one, a living number
    // whose supervisor signed off a while ago belongs to another program. It only reads.
    running: () => supervisors().filter(({ pid, startTime }) => (startTime ? startTimeOf(pid) === startTime : alive(pid) && !signedOff(pid))),
    hold: () => fs.writeFileSync(path.join(state, 'supervisor.hold'), ''),
    release: () => fs.rmSync(path.join(state, 'supervisor.hold'), { force: true }),
    mode: (m) => fs.writeFileSync(path.join(state, 'mode.json'), JSON.stringify(m)),
    argv: () => lines('argv.jsonl'),
    seen: () => lines('seen.jsonl'),
    checksRun: () => (fs.existsSync(path.join(state, 'checks.count')) ? fs.readFileSync(path.join(state, 'checks.count'), 'utf8').length : 0),
  };
}

// Runs `launch`, which starts work under hb's detached supervisor in this process, and whether it passes or throws, returns
// only once every process it started has ended (DH-2610): the run's result is in before the supervisor exits, and the leak
// guard reads the test's children right after the last test. A child counts as ended by its own exit event, a supervisor
// started through the POSIX stager by the start time it recorded. One still running at the limit is ended and fails the call.
export async function untilSupervisorsEnd(archon, launch, { limitMs = 60000 } = {}) {
  const children = [];
  const started = ({ process: child }) => children.push(child);
  // The test's children, then the supervisors a stager started: each stager exits only after its supervisor recorded itself.
  const left = () => [...children.filter((c) => c.pid && c.exitCode === null && c.signalCode === null),
    ...archon.running().filter(({ pid }) => !children.some((c) => c.pid === pid))];
  const settle = async (ms) => { for (const end = performance.now() + ms; left().length && performance.now() < end;) await delay(20); return left(); };
  let result, failure;
  diagnostics.subscribe('child_process', started);
  try { result = await launch(); } catch (error) { failure = { error }; } finally { diagnostics.unsubscribe('child_process', started); }
  archon.release();
  const late = await settle(limitMs);
  if (late.length) {
    for (const p of late) await (children.includes(p) ? endTree(p, { graceMs: 0 }) : endRecordedPid(p.pid, p.startTime, { graceMs: 0 }));
    const stuck = await settle(limitMs);
    throw new Error(`pid ${late.map((p) => p.pid).join(', ')} still ran ${limitMs} ms after the launch; ${stuck.length ? 'it could not be stopped' : 'stopped now'}`, { cause: failure?.error });
  }
  if (failure) throw failure.error;
  if (!archon.supervisors().length) throw new Error('the launch started no supervisor that recorded itself');
  return result;
}

const quiet = { on() {}, off() {} };
export const integrate = (p, actor = COORD, opts = {}) => runWorkflow(p.project, 'hornbook-integrate', '', { task: 'DH-1', actor, signals: quiet, queryTimeout: 30000, pollMs: 600000, ...opts });
export const check = (p, run, actor = COORD, opts = {}) => checkRun(p.project, run, actor, opts);

// The refusal code of a rejected call.
export async function refusal(promise) {
  try { await promise; } catch (e) { return e.code ?? e.message; }
  throw new Error('expected a refusal');
}

// Another clone of the same origin, the way a second person works: its changes reach this project only by a fetch.
export function otherClone(p) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'other-clone-'));
  git(dir, 'clone', '-q', p.remote, 'clone');
  const c = path.join(dir, 'clone');
  git(c, 'config', 'user.name', 'tester');
  git(c, 'config', 'user.email', 'tester@example.com');
  return c;
}
// The backlog hook that moves DH-1 (test/fixtures/integrate/move-task.mjs), run on another clone.
export const moveTaskIn = (dir) => spawnSync(process.execPath, [path.join(ROOT, 'test/fixtures/integrate/move-task.mjs'), dir], { encoding: 'utf8', windowsHide: true });

export const journalDir = (p) => path.join(p.project, '.harness/integration');
export const journalFiles = (p) => (fs.existsSync(journalDir(p)) ? fs.readdirSync(journalDir(p)).filter((f) => /^[\w-]+\.json$/.test(f)) : []);
export const journal = (p, name) => JSON.parse(fs.readFileSync(path.join(journalDir(p), `${name}.json`), 'utf8'));
export const originMain = (p) => git(p.remote, 'rev-parse', 'refs/heads/main');
export const runs = (st) => JSON.parse(fs.readFileSync(path.join(st.state, 'db.json'), 'utf8')).runs;

// Every verify receipt on the ledger, read raw.
export function verifies(p) {
  const { ledger, history } = task(p.project, ['history', '--task', 'DH-1', '--json']);
  return history.filter((h) => h.type === 'verify').map((h) => JSON.parse(git(p.project, 'show', `${ledger}:${h.receipt}`)));
}

// hb itself, in a child process, for exit codes and process termination.
export function hb(p, args, env = {}) {
  return spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), ...args, '--project', p.project], { encoding: 'utf8', env: { ...process.env, ...env }, windowsHide: true });
}
