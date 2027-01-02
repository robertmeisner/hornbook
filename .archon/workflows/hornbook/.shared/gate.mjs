// Deterministic gate for Archon bash nodes. Runs inside the run's worktree; uses Node built-ins only.
import { createHash, randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { acquireHeavyCheck, ADMITTED_ENV, CUSTODY_ENV, groupGone, heavyCheckSettings, heavyWorkers, identityGone, loadAverage, machineSnapshot, processIdentity, WORKERS_ENV } from './heavy-checks.mjs';
import { DETACHED, STOP_SIGNALS, endTree, outsideGroup, psGroupMembers, whenReady } from './process-tree.mjs';
import { quietPicture, stoodStill, stoodStillSeen } from './quiet-picture.mjs';
import { reproductionFault } from './reproduction.mjs';
import { isTestPath } from './test-changes.mjs';
import { workspaceLfs } from './lfs-bytes.mjs';
import { wordMergeFile } from './wordmerge.mjs';
import writes from './test-writes.cjs';
import { windowsSetupLeft } from './windows-setup.mjs';
import { LEAK_GUARD, leakOwners, partialFailure, planOf } from './leak-owners.mjs';
import { failureLine, fingerprintOf, readRecord, recoverable, WINDOW_DAYS, writeRecord } from './fingerprints.mjs';
import { assertStoreSeparate, DIGEST_STATE, manifestName, showState, STATE_DIRS, stateName, statePath, stateRel, currentWorkflow } from './names.mjs';

const SHARED = '.archon/workflows/hornbook/.shared';
// Every process the gate starts hides its console window on Windows (DH-152); the caller's options pass through unchanged.
const spawnHidden = (command, args, options) => spawnSync(command, args, { ...options, windowsHide: true });
const sha256 = (d) => createHash('sha256').update(d).digest('hex');
const hashFile = (f) => sha256(fs.readFileSync(f).toString('latin1').replace(/\r\n/g, '\n'));
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const die = (msg) => { console.error(`GATE FAILED: ${msg}`); process.exit(1); };
// DH-1074: a run on a private workflow route reads the ledger, task and integration branches under the route's tracking
// refs, which hb run names in HB_WORKFLOW_REFS and only the task script fetches, through the verified destination.
// Without it the run is on origin and reads refs/remotes/origin as before.
const routeRefs = () => {
  const value = process.env.HB_WORKFLOW_REFS;
  if (value === undefined || value === '') return null;
  if (!/^refs\/hb\/workflow\/[0-9a-f]{64}$/.test(value)) die(`HB_WORKFLOW_REFS is not a workflow route prefix: ${JSON.stringify(value)}`);
  return value;
};
const routeRef = (branch) => `${routeRefs() ?? 'refs/remotes/origin'}/${branch}`;
const ledgerRef = () => (routeRefs() ? routeRef('hb/backlog') : 'origin/hb/backlog');
// hb hands a long run message through a file: the last line of the short message names the file and its sha256. null when
// no line starts with the label (the message itself is the run message); undefined when the pointer does not parse.
const RUN_MESSAGE_LABEL = 'Run message:';
const RUN_MESSAGE_POINTER = /^Run message: sha256 ([0-9a-f]{64}) at (.+)$/;
function messagePointer(message) {
  const lines = String(message ?? '').trimEnd().split('\n');
  const named = lines.filter((line) => line.startsWith(RUN_MESSAGE_LABEL));
  if (!named.length) return null;
  const match = lines.at(-1).match(RUN_MESSAGE_POINTER);
  return named.length === 1 && match ? { sha256: match[1], file: match[2] } : undefined;
}

// The full run message the pointer names, checked against its sha256, as { text }, or { fault } when it is lost. Without a
// pointer the message is the run message. A step after the first gate names its artifacts folder: the copy that gate left
// there serves when the file is gone, because the file can go before the run ends (DH-3140). A changed file is a fault
// whatever the copy holds. No step can repair the message, so that fault names the fresh run as the way on.
function readMessage(message, outDir) {
  const text = String(message ?? '');
  const pointer = messagePointer(text);
  if (pointer === null) return { text };
  if (pointer === undefined) return { fault: 'run message pointer does not parse' };
  const task = text.match(/^Backlog task (\S+)/)?.[1];
  const lost = (fault, copy = '') => ({ fault: outDir ? `${fault}${copy}; this run cannot go on without its message: start a fresh one with ${task ? `hb run hornbook-task --task ${task} --as <claimant>` : 'hb run'}` : fault });
  let bytes;
  try { bytes = fs.readFileSync(pointer.file); } catch {
    const missing = `run message file ${pointer.file} is missing`;
    if (!outDir) return lost(missing);
    try { bytes = fs.readFileSync(path.join(outDir, 'message.md')); } catch { return lost(missing, ' and so is its copy message.md in the run artifacts'); }
    return sha256(bytes) === pointer.sha256 ? { text: bytes.toString('utf8') } : lost(missing, ' and its copy message.md in the run artifacts changed');
  }
  const actual = sha256(bytes);
  if (actual !== pointer.sha256) return lost(`run message file ${pointer.file} changed: sha256 ${actual}, expected ${pointer.sha256}`);
  return { text: bytes.toString('utf8') };
}
function fullMessage(message, outDir) {
  const { text, fault } = readMessage(message, outDir);
  return fault ? die(fault) : text;
}

// Publishes the run message for the node prompts: message.md holds the full message, and a pointer is checked first.
function runMessage(outDir, message) {
  if (!outDir) die('usage: run-message <run artifacts folder> <message>');
  const text = String(message ?? '').trimEnd();
  const pointer = messagePointer(text);
  if (pointer === undefined) die('run message pointer does not parse');
  if (pointer === null) {
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'message.md'), text, 'utf8');
    console.log(`run message ${text.length} characters`);
    return;
  }
  let bytes;
  try { bytes = fs.readFileSync(pointer.file); } catch { die(`run message file ${pointer.file} is missing`); }
  const actual = sha256(bytes);
  if (actual !== pointer.sha256) die(`run message file ${pointer.file} changed: sha256 ${actual}, expected ${pointer.sha256}`);
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'message.md'), bytes);
  console.log(`run message sha256 ${actual}, ${bytes.toString('utf8').length} characters`);
}
const on = (s) => typeof s === 'number' && s > 0;

function walk(dir, prefix = '') {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    return e.isDirectory() ? walk(path.join(dir, e.name), rel) : [rel];
  });
}

// The files the release checks read: the worktree's, or with `commitFiles` one commit's tree (DH-1701), so a conflict run on a
// task branch one release behind checks the release its integration head holds while the worktree stays on the task head.
const WORKTREE = {
  commit: null,
  get state() { return stateName('.'); },
  exists: (f) => fs.existsSync(f),
  entries: (d) => (fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).map((e) => ({ name: e.name, dir: e.isDirectory() })) : []),
  walk: (d) => walk(d),
  hash: (f) => hashFile(f),
  json: (f) => readJson(f),
};

function commitFiles(rev) {
  const resolved = spawnHidden('git', ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`], { encoding: 'utf8' });
  if (resolved.status !== 0) die(`cannot resolve ${rev}`);
  const commit = resolved.stdout.trim();
  const ls = spawnHidden('git', ['ls-tree', '-r', '-z', commit], { encoding: 'utf8', maxBuffer: 1 << 28 });
  if (ls.status !== 0) die(`cannot read the tree of ${commit}: ${ls.stderr.trim()}`);
  const blobs = new Map();
  for (const entry of ls.stdout.split('\0')) {
    const tab = entry.indexOf('\t');
    const [, type, object] = entry.slice(0, tab).split(' ');
    if (tab > 0 && type === 'blob') blobs.set(entry.slice(tab + 1), object);
  }
  const names = [...blobs.keys()];
  const under = (d) => names.filter((f) => f.startsWith(`${d}/`)).map((f) => f.slice(d.length + 1));
  const bytes = new Map();
  // One git process reads every file the caller names; each answer is "<object> blob <size>\n<content>\n".
  const load = (files) => {
    const want = [...new Set(files)].filter((f) => blobs.has(f) && !bytes.has(f));
    if (!want.length) return;
    const r = spawnHidden('git', ['cat-file', '--batch'], { input: `${want.map((f) => blobs.get(f)).join('\n')}\n`, maxBuffer: 1 << 30 });
    if (r.status !== 0) die(`cannot read the files of ${commit}: ${String(r.stderr).trim()}`);
    let at = 0;
    for (const f of want) {
      const nl = r.stdout.indexOf(10, at);
      const size = Number(r.stdout.subarray(at, nl).toString('latin1').split(' ')[2]);
      bytes.set(f, r.stdout.subarray(nl + 1, nl + 1 + size));
      at = nl + 2 + size;
    }
  };
  const read = (f) => { load([f]); return bytes.get(f); };
  return {
    commit,
    state: STATE_DIRS.find((d) => blobs.has(`${d}/ledger.json`)) ?? stateName('.'),
    exists: (f) => blobs.has(f) || under(f).length > 0,
    entries: (d) => [...new Map(under(d).map((f) => [f.split('/')[0], f.includes('/')]))].map(([name, dir]) => ({ name, dir })),
    walk: under,
    load,
    hash: (f) => { const b = read(f); return b ? sha256(b.toString('latin1').replace(/\r\n/g, '\n')) : null; },
    json: (f) => { const b = read(f); if (!b) die(`${commit} has no ${f}`); return JSON.parse(b.toString('utf8')); },
  };
}

// The build's digest covers the release's plugins only (claude/hb-<component>, each holding .claude-plugin/plugin.json). A skill
// folder of the project's own, such as hb-guide (generated from the builder's documents) or hb-archon, is no plugin and stays
// out of the digest; it stays in the drift check below.
function coreDigest(t = WORKTREE) {
  const plugins = t.entries('.claude/skills').filter((e) => e.dir && e.name.startsWith('hb-') && t.exists(`.claude/skills/${e.name}/.claude-plugin/plugin.json`));
  // Each entry is [the name in the digest, the file]: the digest names the state folder by its fixed name, whatever the project calls it.
  const entries = [
    ...plugins.flatMap((e) => t.walk(`.claude/skills/${e.name}`).map((f) => [`.claude/skills/${e.name}/${f}`, `.claude/skills/${e.name}/${f}`])),
    ...['bin', 'rules'].flatMap((r) => t.walk(`${t.state}/${r}`).map((f) => [`${DIGEST_STATE}/${r}/${f}`, `${t.state}/${r}/${f}`])),
    ...t.walk(SHARED).filter((f) => f !== 'jev.json').map((f) => [`${SHARED}/${f}`, `${SHARED}/${f}`]),
  ].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  t.load?.(entries.map(([, file]) => file));
  return sha256(entries.map(([name, file]) => `${name}\0${t.hash(file)}\n`).join(''));
}

// The ledger names `release` and no harness file drifts from it, in the worktree or the commit `t` reads: a refusal reason, or null.
function releaseProblem(release, t = WORKTREE) {
  const ledgerFile = `${t.state}/ledger.json`;
  if (!t.exists(ledgerFile)) return t.commit ? `${t.commit} has no ${ledgerFile}` : `no ${ledgerFile}; activation is not committed and pushed`;
  const ledger = t.json(ledgerFile);
  if (ledger.release !== release) return `${t.commit ? `integration head ${t.commit.slice(0, 12)}` : 'worktree'} holds ${ledger.release}, workflow expects ${release}; activation not pushed`;
  const listed = { ...ledger.files, ...ledger.preexisting };
  t.load?.(Object.keys(listed));
  const drift = Object.entries(listed).filter(([f, h]) => !t.exists(f) || t.hash(f) !== h).map(([f]) => f);
  const rulesDir = `${t.state}/rules`;
  const roots = ['.archon/workflows/hornbook', `${t.state}/bin`, ...t.entries(rulesDir).map((e) => `${rulesDir}/${e.name}`), ...t.entries('.claude/skills').filter((e) => e.dir && e.name.startsWith('hb-')).map((e) => `.claude/skills/${e.name}`)];
  roots.push(...new Set(Object.keys(listed).map((f) => f.match(/^(\.(?:agents|claude)\/skills\/[^/]+)\//)?.[1]).filter(Boolean)));
  for (const root of roots) for (const f of t.walk(root)) { const rel = `${root}/${f}`; if (!ledger.files[rel] && !ledger.preexisting?.[rel]) drift.push(rel); }
  return drift.length ? `harness surfaces drifted${t.commit ? ` in ${t.commit.slice(0, 12)}` : ''}: ${drift.join(', ')}` : null;
}

// With `commit`, every release input comes from that commit's tree, not the worktree (DH-1701).
function verify(release, digest, commit) {
  const t = commit ? commitFiles(commit) : WORKTREE;
  const problem = releaseProblem(release, t);
  if (problem) die(problem);
  if (coreDigest(t) !== digest) die(`core digest${t.commit ? ` of ${t.commit.slice(0, 12)}` : ''} differs from the digest built into this workflow`);
  console.log(`harness ${release} verified${t.commit ? ` at integration head ${t.commit}` : ''}`);
}

// The slow lines of one result, from its recorded fields and the budget recorded with them.
function slow(r) {
  const s = (ms) => (ms / 1000).toFixed(1);
  if (r.slowCheck) console.log(`slow check ${r.name}: ${s(r.durationMs)} s, budget ${String(r.testBudget?.suiteSeconds)} s`);
  for (const f of r.slowFiles ?? []) console.log(`slow test file ${f.file}: ${s(f.ms)} s, budget ${String(r.testBudget?.fileSeconds)} s`);
  for (const f of r.slowWriteFiles ?? []) console.log(`heavy test file ${f.file}: ${(f.bytes / 1e6).toFixed(1)} MB, budget ${String(r.testBudget?.fileWriteMB)} MB`);
  if (r.writesUnmeasured) console.log(`test writes unmeasured (${r.writesUnmeasured})`);
}

// The child that runs now (a check, or the Jev launcher), and the signal that stopped the gate. Both run in this process's
// supervision. Checks lead their own POSIX group so ending their shell also ends its children. Output above OUTPUT_CAP on
// one stream is ended and fails.
const OUTPUT_CAP = 1 << 28;
let running = null;
let runningEnd = null;
// The options for ending running. The Jev launcher is in its own group, so the gate ends it with a shorter grace than the
// caller's 3 s: the caller's group kill would otherwise stop the gate while it still waits for the launcher (DH-154).
// shortcut: a fixed 1 s, upgrade if a launcher needs longer than that to stop after SIGTERM.
let runningGrace = {};
const JEV_GRACE = { graceMs: 1000 };
let stopped = null;
let baselineWorktree = null;
// The heavy-check slot this gate holds for the check now running (DH-636); stopGate releases or keeps it.
let heavySlot = null;
// The groom baseline lock this gate holds (DH-722), as { release() }; stopGate releases it.
let groomLock = null;
// setTimeout fires at once for a delay above this, so a longer limit is re-armed until its deadline (DH-166).
const TIMER_MAX = 2 ** 31 - 1;
// The end of a check's output its picture shows, both streams in the order they arrived (DH-2909).
const RECENT_BYTES = 16384;
const exited = (c) => c.exitCode !== null || c.signalCode !== null;
// Resolves when the child has exited, or after ms, whichever comes first.
const exitedWithin = (c, ms) => new Promise((resolve) => {
  if (exited(c)) return resolve();
  const t = setTimeout(resolve, ms);
  c.once('exit', () => { clearTimeout(t); resolve(); });
});

// The live ChildProcess handle addresses only its own supervisor; the supervisor alone owns its process group.
// If it does not exit, leave cleanup unconfirmed and stop the gate instead of targeting a possibly reused group.
async function endCheckSupervisor(child) {
  if (exited(child)) return true;
  try { child.kill('SIGTERM'); } catch { /* wait for exit or report unknown */ }
  await exitedWithin(child, 5000);
  return exited(child);
}

// The output a check wrote is kept as far as the gate has read it. After the check's own exit the gate reads what is
// already in its pipes for at most DRAIN_MS, because a process the check started can hold a pipe open.
// shortcut: 500 ms of reading after the exit, upgrade if a check's output still arrives after that.
const DRAIN_MS = 500;
// Resolves once both streams have ended, or after ms.
const drained = (streams, ms) => new Promise((resolve) => {
  const pending = streams.filter((s) => !s.readableEnded);
  const t = setTimeout(resolve, ms);
  let open = pending.length;
  const done = () => { clearTimeout(t); resolve(); };
  if (!open) return done();
  for (const s of pending) s.once('end', () => { if (--open === 0) done(); });
});

// The grace a finished check's owner leaves its process group before SIGKILL. A fixture whose cases do not exercise the
// stop path sets HB_TEST_CHECK_GRACE_MS to 0, so a check that ended on its own does not wait out the product's grace;
// unset or unusable keeps 1000 ms, and every default timing stays the same (DH-1212).
const checkGraceMs = () => {
  const raw = process.env.HB_TEST_CHECK_GRACE_MS;
  if (raw === undefined || String(raw).trim() === '') return 1000;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : 1000;
};

const supervised = process.platform === 'linux' || process.platform === 'darwin';
// The supervisor leads the group. If the process list is unavailable, keep the full grace.
function groupHasOthers() {
  if (process.platform === 'darwin') return psGroupMembers()?.length !== 0;
  try {
    for (const pid of fs.readdirSync('/proc')) {
      if (!/^\d+$/.test(pid) || Number(pid) === process.pid) continue;
      let stat;
      try { stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8'); }
      catch (error) {
        if (error.code === 'ENOENT' || error.code === 'ESRCH') continue;
        return true;
      }
      const [state, , group] = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      if (Number(group) === process.pid && state !== 'Z' && state !== 'X') return true;
    }
    return false;
  } catch { return true; }
}

// A check has a small owner outside the gate's process group. If the gate is killed, its IPC channel closes and this
// owner still ends the check's group, and what the check started outside it. A detached program that had already lost its
// parent, or that a finished check leaves behind, is tracked by the slot's inherited custody marker.
// The owner waits for the gate's start message, so the gate can record the owner in the heavy-check slot before any
// check runs; a gate that dies first leaves no check tree behind (DH-636).
async function superviseCheck(command) {
  // Linux with session groups weighs whole sessions: this check's own session takes its niceness too (DH-2852). 'r+' never makes the file.
  const nice = os.getPriority();
  if (nice > 0) try { fs.writeFileSync(path.join(process.env.HB_TEST_PROC_ROOT || '/proc', 'self/autogroup'), String(nice), { flag: 'r+' }); } catch { /* no session groups */ }
  let child = null;
  let started = false;
  let finishing = false;
  let before = null;
  const finish = (code, spawnError, finishedCheck = false) => {
    if (finishing) return;
    finishing = true;
    // The whole check's disk writes, once: the kernel counts the writes of the children this process waited for in its own figure (DH-1244).
    const after = before === null ? null : writes.writeBytes();
    // A check that hb ends takes what it started in other groups with it (DH-2931).
    const outside = !finishedCheck && outsideGroup(process.pid);
    const stop = () => {
      if (outside) outside.send('SIGTERM');
      try { process.kill(-process.pid, 'SIGTERM'); } catch {}
      const end = () => { if (outside) outside.send('SIGKILL'); try { process.kill(-process.pid, 'SIGKILL'); } catch { process.exit(1); } };
      const grace = checkGraceMs();
      setTimeout(end, grace);
      if (grace && finishedCheck) {
        const poll = () => {
          if (groupHasOthers()) setTimeout(poll, 25);
          else end();
        };
        poll();
      }
    };
    if (process.connected) {
      try { process.send({ status: code ?? 1, ...(spawnError && { spawnError }), ...(after !== null && { writeBytes: after - before }) }, stop); } catch { stop(); }
    } else stop();
  };
  const begin = (custody, admitted, workers) => {
    if (started || finishing) return;
    started = true;
    if (process.env.HB_TEST_WRITES) before = writes.writeBytes();
    child = spawn(Array.isArray(command) ? command[0] : command, Array.isArray(command) ? command.slice(1) : [], {
      shell: !Array.isArray(command), stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true,
      env: { ...process.env, ...(custody && { [CUSTODY_ENV]: custody }), ...(admitted && { [ADMITTED_ENV]: '1' }), ...(admitted && Number.isInteger(workers) && { [WORKERS_ENV]: String(workers) }) },
    });
    // A check that could not be started is reported as such, not as a check that ran and exited 1.
    child.on('error', (e) => finish(1, typeof e.code === 'string' ? e.code : 'error'));
    child.on('exit', (code, signal) => finish(code ?? 128 + (os.constants.signals[signal] ?? 0), undefined, true));
  };
  process.on('disconnect', () => finish(1));
  for (const signal of STOP_SIGNALS) process.on(signal, () => finish(128 + os.constants.signals[signal]));
  process.on('message', (message) => { if (message?.start === true) begin(message.custody, message.admitted === true, message.workers); });
  if (!process.connected) return finish(1);
  try { process.send({ ready: true, pid: process.pid }); } catch { finish(1); }
}

// Runs one check, with its limit in seconds. At the limit a check whose own process is still running is ended with its
// tree and recorded as timed out, with exit code null whatever the process reported. The gate waits for the check's own
// exit, not for its output to close. A check whose own process has already exited keeps its status, and the first exit
// (or failure to start) settles the result; the limit owns the end once it starts.
function runCheck(name, command, env, seconds, options = {}) {
  // A check is admitted only under a held slot: the supervisor (Linux and macOS) or this gate (elsewhere) then names it, so a test
  // command inside it takes no second slot, and its worker budget (DH-1644) sizes its test workers; with no slot none of
  // the three may leak in from the gate's own environment. The budget follows the limit the slot was taken under.
  const held = options.slot?.slot != null;
  const workers = held ? heavyWorkers({ cores: os.availableParallelism(), limit: heavyCheckSettings(process.env, process.cwd()).limit }) : null;
  env = { ...env };
  delete env.CLAUDE_PROJECT_DIR;
  delete env[CUSTODY_ENV];
  delete env[ADMITTED_ENV];
  delete env[WORKERS_ENV];
  if (held && !supervised) {
    env[ADMITTED_ENV] = '1';
    if (workers !== null) env[WORKERS_ENV] = String(workers);
  }
  // Test seam (DH-224): with HB_TEST_CHECK_READY naming a folder, the limit starts once the check has written
  // <folder>/<name>.ready, so a check that is still starting under load is not ended before it has recorded itself.
  const readyFile = process.env.HB_TEST_CHECK_READY ? path.join(process.env.HB_TEST_CHECK_READY, `${name}.ready`) : '';
  if (readyFile) fs.rmSync(readyFile, { force: true });
  return new Promise((resolve) => {
    const child = supervised
      ? spawn(process.execPath, [process.argv[1], 'check-supervisor', JSON.stringify(command)], { cwd: options.cwd, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true, detached: true, env })
      : spawn(Array.isArray(command) ? command[0] : command, Array.isArray(command) ? command.slice(1) : [], { shell: !Array.isArray(command), cwd: options.cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: DETACHED, env });
    running = child;
    runningGrace = JEV_GRACE;
    const parts = { stdout: [], stderr: [] };
    const size = { stdout: 0, stderr: 0 };
    let capped = null;
    let ending = null;
    const end = () => (ending ??= supervised ? endCheckSupervisor(child) : endTree(child, JEV_GRACE).then(() => true));
    runningEnd = end;
    const requireEnd = async () => { if (!await end()) die(`check ${name} supervisor (pid ${child.pid}) did not exit; cleanup unconfirmed; no further check runs`); };
    let timedOut = false;
    let ended = false;
    let timer;
    let deadline;
    let quietTimer, quiet = null, spoke, recent = Buffer.alloc(0);
    let cancelReady = () => {};
    const take = (stream) => (d) => {
      parts[stream].push(d);
      if (options.quiet) { spoke = performance.now(); recent = Buffer.concat([recent, d]).subarray(-RECENT_BYTES); }
      size[stream] += d.length;
      if (size[stream] > OUTPUT_CAP && !capped) { capped = stream; requireEnd(); }
    };
    child.stdout.on('data', take('stdout'));
    child.stderr.on('data', take('stderr'));
    const settle = async (status, error) => {
      if (ended) return;
      ended = true;
      cancelReady();
      clearTimeout(timer);
      clearTimeout(quietTimer);
      // Keep supervising the group until its descendants have ended, including after the shell exits.
      await requireEnd();
      if (running === child) { running = null; runningEnd = null; }
      await drained([child.stdout, child.stderr], DRAIN_MS);
      if (activePostFixAttempt && name === 'check-setup' && status > 0 && !timedOut && !capped && !error) {
        activePostFixAttempt.exitedSetup = { setup: child.pid, open: !child.stdout.readableEnded || !child.stderr.readableEnded };
      }
      child.stdout.destroy();
      child.stderr.destroy();
      let stderr = Buffer.concat(parts.stderr).toString('utf8');
      if (capped) stderr += `\nhb: ${capped} passed ${OUTPUT_CAP} bytes; the check was ended\n`;
      if (quiet) stderr += `\nhb: ${stoodStill(quiet)} (checkQuietSeconds); the check's process tree was ended\n`;
      else if (timedOut) stderr += `\nhb: timed out after ${seconds} s; the check's process tree was ended\n`;
      if (error) stderr += `\n${error.message}\n`;
      resolve({ status: timedOut || capped || error ? null : status, timedOut, ...(quiet && { quiet }), stdout: Buffer.concat(parts.stdout).toString('utf8'), stderr, ...(supervisorWrites !== null && { writeBytes: supervisorWrites }), ...(error && { spawnError: typeof error.code === 'string' ? error.code : 'error' }) });
    };
    // A check that has exited on its own is not ended; the exit event that follows the tree's end settles the result.
    const limit = async () => {
      if (exited(child)) return;
      timedOut = true;
      await requireEnd();
      await exitedWithin(child, 5000);
      if (!exited(child)) die(`check ${name} (pid ${child.pid}) did not exit after its tree was ended; no further check runs`);
    };
    // A monotonic clock: a step of the wall clock neither ends a check early nor extends its limit.
    const arm = () => { timer = setTimeout(() => (performance.now() < deadline ? arm() : limit()), Math.min(Math.max(deadline - performance.now(), 0), TIMER_MAX)); };
    // DH-2909: a check that printed nothing for options.quiet seconds stands still: its picture is taken first, then it is
    // ended as at the limit. Output that has arrived but was not read yet still counts, so the last look comes after a poll.
    const silentFor = () => performance.now() - spoke;
    const listen = () => { quietTimer = setTimeout(() => setImmediate(silence), Math.min(Math.max(options.quiet * 1000 - silentFor(), 0), TIMER_MAX)); };
    const silence = async () => {
      if (ended || ending) return;
      if (silentFor() < options.quiet * 1000) return listen();
      clearTimeout(timer);
      // The supervisor that leads the group is hb's own.
      const text = quietPicture({ ...(supervised ? { group: child.pid } : { root: child.pid }), seconds: options.quiet, output: () => recent });
      // One more poll: a check that ended by itself while its picture was taken keeps its own result.
      await new Promise(setImmediate);
      if (ended) return;
      if (!exited(child)) quiet = { seconds: options.quiet, text };
      await limit();
    };
    cancelReady = whenReady(readyFile, () => {
      if (ended) return;
      deadline = performance.now() + seconds * 1000;
      arm();
      if (options.quiet) { spoke = performance.now(); listen(); }
    });
    child.on('error', (e) => settle(null, e));
    let supervisorStatus = null;
    let supervisorWrites = null;
    let supervisorError;
    let supervisorRecorded = false;
    if (supervised) child.on('message', (message) => {
      if (Number.isInteger(message?.status)) {
        supervisorStatus = message.status;
        if (Number.isInteger(message.writeBytes)) supervisorWrites = message.writeBytes;
        if (typeof message.spawnError === 'string') supervisorError = Object.assign(new Error(`the check could not be started: ${message.spawnError}`), { code: message.spawnError });
        return;
      }
      if (message?.ready !== true || supervisorRecorded || ended) return;
      supervisorRecorded = true;
      // The slot names the supervisor before the check starts, so a killed gate leaves a tree that can be found.
      const supervisor = processIdentity(message.pid) ?? (Number.isInteger(message.pid) && message.pid > 0 ? { pid: message.pid, start: null } : null);
      let registered = false;
      try { if (options.slot?.supervise) registered = options.slot.supervise(supervisor); }
      catch (e) { supervisorError = e; console.error(`heavy checks: ${e.message}`); void requireEnd(); return; }
      if (stopped) return;
      try { postFixSupervisor(supervisor); } catch (e) { die('post-fix: cannot record check owner: ' + e.message); }
      try { child.send({ start: true, custody: registered ? options.slot?.custody : null, admitted: registered && held, workers }); } catch { /* the supervisor is gone; its exit settles the result */ }
    });
    child.on('exit', (code) => settle(supervised ? supervisorStatus : code, supervisorError));
  });
}

// A stop ends the running check and its tree, records no results and exits with 128 plus the signal number (DH-154).
function stopGate(signal) {
  if (stopped) return;
  stopped = signal;
  (runningEnd ? runningEnd() : running ? endTree(running, runningGrace).then(() => true) : Promise.resolve(true)).then(async (confirmed) => {
    if (!confirmed) { console.error('check supervisor did not exit; process cleanup unconfirmed'); process.exit(1); }
    if (baselineWorktree) {
      const removed = git('worktree', 'remove', '--force', baselineWorktree.worktree);
      if (removed.status === 0) fs.rmSync(baselineWorktree.temp, { recursive: true, force: true });
      else console.error(`cannot remove baseline worktree ${baselineWorktree.worktree}`);
    }
    // The check tree has been ended; the slot is released only once that is confirmed, and otherwise kept.
    try { if (heavySlot) await heavySlot.release(); } catch (e) { console.error(`heavy checks: slot ${heavySlot?.slot ?? '?'} could not be released: ${e.message}`); }
    try { groomLock?.release(); } catch (e) { console.error(`groom baseline lock could not be released: ${e.message}`); }
    process.exit(128 + os.constants.signals[signal]);
  });
}

// Installs the stop handlers until the returned function is called.
function stoppable() {
  const hooks = Object.fromEntries(STOP_SIGNALS.map((s) => [s, () => stopGate(s)]));
  for (const [s, h] of Object.entries(hooks)) process.on(s, h);
  return () => { for (const [s, h] of Object.entries(hooks)) process.off(s, h); };
}

// Admits every check the gate runs to the machine-wide heavy-check limit (DH-636, DH-1241). The wait happens before runCheck, so it is
// outside the check's own time limit; the holder releases the slot once the supervised tree is confirmed stopped.
// The run this gate works for: the id Archon gives every node, or the name of the run's artifacts folder.
const runIdOf = (root) => process.env.WORKFLOW_ID || path.basename(path.resolve(root));
// The temporary folder of a baseline checkout, <prefix><run id>-<six characters>. The name carries the run id, so hb
// clean can tell a leftover of an ended run from a checkout in use; an id that is not a plain name is left out.
function baselineTemp(prefix, root) {
  const id = runIdOf(root);
  return fs.mkdtempSync(path.join(os.tmpdir(), /^[A-Za-z0-9._-]+$/.test(id) ? `${prefix}${id}-` : prefix));
}

// Keep record envelopes and admission policy at the callers; share only execution and owned log writing.
async function runRecorded(name, command, env, seconds, log, { exclusive = false, stopAware = false, started = performance.now(), ...options } = {}) {
  const res = await runCheck(name, command, env, seconds, options);
  if (stopAware && stopped) return null;
  const durationMs = Math.round(performance.now() - started);
  if (options.slot) await releaseHeavyCheck(options.slot);
  const text = (res.stdout ?? '') + (res.stderr ?? '');
  if (exclusive) {
    // Never replace earlier output, including a directory occupying the original log path.
    try { fs.writeFileSync(log, text, { flag: 'wx' }); }
    catch (e) {
      if (e.code !== 'EEXIST') throw e;
      log += '.' + randomUUID();
      fs.writeFileSync(log, text, { flag: 'wx' });
    }
  } else fs.writeFileSync(log, text);
  // The picture lies beside the log; one that cannot be written leaves the record without its place.
  if (res.quiet) {
    let picture = `${log}.quiet.txt`;
    try { fs.writeFileSync(picture, res.quiet.text); } catch (e) { console.error(`the picture of the silent check cannot be written: ${e.message}`); picture = null; }
    res.quiet = { seconds: res.quiet.seconds, picture };
  }
  return { res, durationMs, log, text };
}

function baselineCheckout(prefix, root) {
  const temp = baselineTemp(prefix, root), worktree = path.join(temp, 'checkout');
  let added = false;
  return {
    worktree,
    add(baseline) {
      if (git('worktree', 'add', '--detach', worktree, baseline).status !== 0) throw new Error('cannot create baseline worktree');
      added = true;
      baselineWorktree = { worktree, temp };
    },
    remove(failed) {
      if (added) {
        if (git('worktree', 'remove', '--force', worktree).status !== 0) failed();
        else baselineWorktree = null;
      }
      if (!fs.existsSync(worktree)) fs.rmSync(temp, { recursive: true, force: true });
    },
  };
}

function adoptGroomEvidence(result, source, run, dir, sourceLog) {
  result.checks = result.checks.map((x) => ({ ...x, origin: { source, run } }));
  for (const entry of result.checks) fs.copyFileSync(sourceLog(entry.log), path.join(dir, entry.log));
  if (result.setup) fs.copyFileSync(sourceLog('setup.log'), path.join(dir, 'setup.log'));
  if (result.checkSetup) fs.copyFileSync(sourceLog('check-setup.log'), path.join(dir, 'check-setup.log'));
  return result;
}

const shellCannotStart = (status) => status === 126 || status === 127;

// A short check (DH-1667) may take the top slot, which a long check leaves free so quick checks never wait behind suites.
// The kind (build, groom, rerun or conflict) tells other waiters what holds the slot (DH-2304).
async function admitHeavyCheck(root, short, kind) {
  const holder = await acquireHeavyCheck({ project: process.cwd(), run: runIdOf(root), env: process.env, short, kind });
  heavySlot = holder;
  return holder;
}

async function releaseHeavyCheck(holder) {
  const released = await holder.release();
  if (heavySlot === holder) heavySlot = null;
  return released;
}

// The limit of each check in seconds (DH-166): check-limit.json, which build writes from checkLimitSeconds, or else the
// same rule as src/manifest.mjs applied to suiteSeconds.
// shortcut: the rule is written twice, here and in src/manifest.mjs; upgrade: one shared module when paths may change.
function checkLimit(budget) {
  const file = `${SHARED}/check-limit.json`;
  if (!fs.existsSync(file)) return Math.max(3600, 15 * (on(budget.suiteSeconds) ? budget.suiteSeconds : 0));
  const s = readJson(file).seconds;
  if (!on(s)) die(`${file}: seconds must be a positive number`);
  return s;
}

// The silent time of the named check in seconds, or null (DH-2909): the `quiet` build writes into check-limit.json where the
// project sets checkQuietSeconds, one number for every check or a map of check names.
function quietLimit(name) {
  const file = `${SHARED}/check-limit.json`, quiet = fs.existsSync(file) ? readJson(file).quiet : null;
  const s = quiet && typeof quiet === 'object' ? Object.hasOwn(quiet, name) && quiet[name] : quiet;
  return on(s) ? s : null;
}

// Tier identity includes the whole contract, so a quick result cannot satisfy a full gate.
const tierConfig = () => fs.existsSync(`${SHARED}/check-tiers.json`) ? readJson(`${SHARED}/check-tiers.json`) : null;
// A project's optional afterFix tier replaces the full tier at the post-fix step (DH-931) and at verify, the stop check's
// verify phase and the first verify (DH-969); its results carry their own tier name in the key. The final gate and landing keep the full tier.
// The self-test's required-check step runs the quick tier, since the lane check already ran the whole suite on the released head;
// a call with no step keeps the full tier, and without tiers that step runs checks.json (DH-1799).
const tierOf = (tiers, step) => step === 'implement' || step === 'required-check' ? 'quick' : (step === 'post-fix' || step === 'verify') && tiers.afterFix ? 'afterFix' : 'full';
const selectedChecks = (tiers, step) => tiers ? tiers[tierOf(tiers, step)] : readJson(`${SHARED}/checks.json`);
const checkKeyConfig = (tiers, step, config) => tiers ? { tier: tierOf(tiers, step), contract: tiers } : config;
const checkKey = (tree, keyConfig, release) => sha256(JSON.stringify([tree, keyConfig, release])).slice(0, 32);

function testResults(file) {
  try {
    const list = readJson(file);
    if (!Array.isArray(list) || list.some((x) => !x || typeof x !== 'object' || Array.isArray(x) || Object.keys(x).sort().join() !== 'id,status' || typeof x.id !== 'string' || !x.id.trim() || !['passed', 'failed'].includes(x.status)) || new Set(list.map((x) => x.id)).size !== list.length) return null;
    return list;
  } catch { return null; }
}

// DH-1167: one compact timing observation per actual check or named rerun, appended to the run's timing.jsonl before any
// copy or reuse can happen, so a replaced checks.json or results file cannot lose it. It is diagnostic: a write that fails
// changes no verdict, proof or reuse.
const TIMING_FILE = 'timing.jsonl';
const MAX_TIMED_IDS = 5000;
function retainTiming(root, entry) {
  try { fs.appendFileSync(path.join(root, TIMING_FILE), `${JSON.stringify({ v: 1, ...entry })}\n`); } catch { /* diagnostic only */ }
}
// The slot holder's own wait for one admission, kept apart from the check's time. null when the limit is off, which
// admits nothing; a wait that ran out kept its elapsed time without a slot; unmeasured when storage failed at once.
// shortcut: the rule is also written in src/integrate.mjs; upgrade: one shared module when heavy-checks.mjs may change.
// A wait that found every slot held keeps who held them, as kinds and this/other/unknown projects (DH-2304).
const admissionOf = (holder) => !holder ? null : holder.slot !== null ? { state: 'measured', ms: holder.waitedMs, ...(holder.heldBy && { heldBy: holder.heldBy }) }
  : !holder.fallback ? null : holder.waitedMs > 0 ? { state: 'timed-out', ms: holder.waitedMs, ...(holder.heldBy && { heldBy: holder.heldBy }) } : { state: 'unmeasured', ms: null };
// The timed top-level subtotal per file of a durations sidecar (it lists only the slow tests, so it is a partial measure).
function sidecarSubtotals(file) {
  try {
    const rows = readJson(file);
    if (!Array.isArray(rows)) return {};
    const sub = {};
    for (const x of rows) if (x?.nesting === 0 && typeof x.file === 'string' && Number.isFinite(x.durationMs) && x.durationMs >= 0) sub[x.file] = (sub[x.file] ?? 0) + x.durationMs;
    return sub;
  } catch { return {}; }
}
const durationsOf = (results) => `${results.replace(/\.json$/, '')}-durations.json`;
// A round's results file name comes back in the next round, so what an earlier one left there never counts for a later one.
const clearResults = (results) => { for (const file of [results, durationsOf(results), planOf(results)]) fs.rmSync(file, { force: true }); };

// A log is evidence only as a readable regular file (DH-55): a missing path, a directory or an unreadable file is not
// proof the check ran, so a result that names one is run again.
function logEvidence(file) {
  try { fs.accessSync(file, fs.constants.R_OK); return fs.statSync(file).isFile(); } catch { return false; }
}

// The execution contract a result depends on (DH-55): the runtime that ran it and the time limit it ran under. It reads
// no environment value and no secret. A result with another contract, or with none, is run again.
const executionOf = (seconds) => ({ node: process.version, platform: process.platform, arch: process.arch, limitSeconds: seconds });

// A saved result may be reused only for the exact candidate and execution contract it ran under (DH-55): a complete
// passing list in the configured order, the same clean HEAD and tree, key, release and runtime, with readable logs.
// A recorded command is compared by value: an argv array read back from JSON is never the same object (DH-357).
const sameCommand = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function reusable(entries, list, { key, head, tree, execution, root }) {
  return Array.isArray(entries) && list.length > 0 && entries.length === list.length
    && entries.every((r, i) => r && r.name === list[i][0] && sameCommand(r.command, list[i][1])
      && r.exitCode === 0 && !r.timedOut && r.head === head && r.tree === tree && r.key === key
      && JSON.stringify(r.execution) === JSON.stringify(execution)
      && typeof r.log === 'string' && path.resolve(r.log).startsWith(`${path.resolve(root)}${path.sep}`) && logEvidence(r.log)
      && (r.testResults === undefined || testResults(r.testResults) !== null));
}

// The project's main checkout: a run worktree's state folder holds only tracked files, so its integration state and the
// ledger ref live here (DH-678).
function projectCheckout() {
  const common = git('rev-parse', '--git-common-dir');
  return common.status === 0 ? path.dirname(path.resolve(common.stdout.trim())) : null;
}

// The ledger's verify receipt for one integration run, read from a local hb/backlog ref so the gate reads no network.
// A missing, stale or unreadable ref is not evidence; a second receipt for the same run is ambiguous (DH-678).
function ledgerVerifyReceipt(project, task, run) {
  const at = (...args) => spawnHidden('git', ['-C', project, ...args], { encoding: 'utf8', maxBuffer: 1 << 28 });
  const found = [];
  for (const ref of [routeRef('hb/backlog'), 'refs/heads/hb/backlog']) {
    if (at('rev-parse', '--verify', '-q', `${ref}^{commit}`).status !== 0) continue;
    const listed = at('ls-tree', '-r', '--name-only', ref, '--', `receipts/${task}/`);
    if (listed.status !== 0) continue;
    for (const file of listed.stdout.split('\n').filter(Boolean)) {
      if (!/^receipts\/[^/]+\/[^/]+-verify-[0-9a-f]+\.json$/.test(file)) continue;
      const blob = at('cat-file', 'blob', `${ref}:${file}`);
      if (blob.status !== 0) continue;
      try {
        const receipt = JSON.parse(blob.stdout);
        if (receipt?.type === 'verify' && receipt.task === task && receipt.run === run) found.push(receipt);
      } catch { /* not a receipt */ }
    }
    if (found.length) return found.length === 1 ? found[0] : null;
  }
  return null;
}

// The per-check validation both host sources share: one passing record per configured check, in order, under the
// contract's execution and time limit, with its retained output under host-checks/<run> still matching its hash.
// Checks with their source files are returned for copying; null when any record fails.
function keptChecks(project, run, supply, contract) {
  const list = Object.entries(contract.checks);
  if (!Array.isArray(supply) || supply.length !== list.length) return null;
  let checkSetup = null;
  if (contract.checkSetup) {
    const setup = supply[0]?.setup;
    if (!setup || JSON.stringify(setup.command) !== JSON.stringify(contract.checkSetup) || setup.candidate !== contract.baseline
      || setup.exitCode !== 0 || setup.timedOut || setup.cleanupConfirmed !== true
      || !Number.isFinite(setup.durationMs) || setup.durationMs < 0
      || !['node', 'platform', 'arch', 'limitSeconds'].every(k => setup.execution?.[k] === contract.execution[k])
      || typeof setup.output !== 'string' || !new RegExp(`^${stateName(project).replace('.', '\\.')}/integration/host-checks/${run}/[0-9a-f]{32}\\.log$`).test(setup.output)
      || supply.some(c => JSON.stringify(c.setup) !== JSON.stringify(setup))) return null;
    const file = path.resolve(project, setup.output);
    if (!logEvidence(file) || sha256(fs.readFileSync(file)) !== setup.outputSha256) return null;
    checkSetup = { command: setup.command, exitCode: 0, timedOut: false, durationMs: setup.durationMs, log: 'check-setup.log', sha256: setup.outputSha256, logFile: file };
  } else if (supply.some(c => c.setup)) return null;
  const checks = [];
  for (const [i, [checkName, command]] of list.entries()) {
    const h = supply[i];
    if (!h || h.name !== checkName || JSON.stringify(h.command) !== JSON.stringify(command) || h.exitCode !== 0
      || !Number.isInteger(h.durationMs) || h.durationMs < 0 || h.durationMs > contract.execution.limitSeconds * 1000
      || typeof h.output !== 'string' || typeof h.outputSha256 !== 'string'
      || !['node', 'platform', 'arch', 'limitSeconds'].every((k) => h.execution?.[k] === contract.execution[k])) return null;
    const file = path.resolve(project, h.output);
    if (path.dirname(file) !== statePath(project, 'integration/host-checks', run) || !logEvidence(file)) return null;
    const bytes = fs.readFileSync(file);
    if (sha256(bytes) !== h.outputSha256) return null;
    checks.push({ name: checkName, exitCode: 0, timedOut: false, log: `${sha256(checkName).slice(0, 16)}.log`, sha256: sha256(bytes), durationMs: h.durationMs, logFile: file });
  }
  return { checks, checkSetup };
}

// The host checks of a finished integration whose updated candidate is now the baseline (DH-678). The journal is an
// index only: it counts only when the ledger's verify receipt records the same candidate and equal checks, and every
// retained output still hashes to its record.
function integrationEvidence(project, contract, baseline) {
  const folder = statePath(project, 'integration');
  if (!fs.existsSync(folder)) return null;
  for (const name of fs.readdirSync(folder)) {
    if (!/^[\w-]+\.json$/.test(name)) continue;
    try {
      const j = readJson(path.join(folder, name));
      if (j?.v !== 1 || j.phase !== 'done' || j.candidate !== baseline || j.release !== contract.release || JSON.stringify(j.checks) !== JSON.stringify(contract.checks)) continue;
      if (typeof j.run !== 'string' || !/^[\w-]+$/.test(j.run) || typeof j.task !== 'string' || !/^[A-Za-z0-9._-]+$/.test(j.task)) continue;
      const checks = keptChecks(project, j.run, j.hostChecks, contract);
      if (!checks) continue;
      const receipt = ledgerVerifyReceipt(project, j.task, j.run);
      if (!receipt || receipt.integrated !== baseline || JSON.stringify(receipt.checks) !== JSON.stringify(j.hostChecks)) continue;
      return { run: j.run, ...checks };
    } catch { /* an unreadable journal is not evidence */ }
  }
  return null;
}

// The same for a closed lane (DH-721): lane.json exists only once the lane closed. The checks passed on the baseline
// commit, and at least one landed step that was not given up holds this lane's single verify receipt for it.
function laneEvidence(project, contract, baseline) {
  const folder = statePath(project, 'integration/lane');
  if (!fs.existsSync(folder)) return null;
  for (const id of fs.readdirSync(folder)) {
    if (!/^[\w-]+$/.test(id)) continue;
    try {
      const lane = readJson(path.join(folder, id, 'lane.json')), r = lane?.result;
      if (lane?.id !== id || !r || r.head !== baseline || r.release !== contract.release || JSON.stringify(r.checks) !== JSON.stringify(contract.checks) || !Array.isArray(lane.steps)) continue;
      const checks = keptChecks(project, id, r.records, contract);
      if (!checks) continue;
      const given = new Set((lane.givenUp ?? []).map((g) => g.task));
      const held = lane.steps.slice(0, lane.landedSteps ?? lane.steps.length).some((s) => {
        if (typeof s?.task !== 'string' || !/^[A-Za-z0-9._-]+$/.test(s.task) || given.has(s.task)) return false;
        const receipt = ledgerVerifyReceipt(project, s.task, id);
        return receipt && receipt.integrated === baseline && JSON.stringify(receipt.checks) === JSON.stringify(r.records);
      });
      if (held) return { run: id, ...checks };
    } catch { /* an unreadable lane record is not evidence */ }
  }
  return null;
}

// Grooms that need the baseline of one commit at the same time run its checks once (DH-722). The folder groom-shared sits
// beside the runs folder; each entry is named by the SHA-256 of the contract. <key>.lock is a directory holding
// owner.json, published by renaming a complete directory into place, so a visible lock always has an owner and a rename
// onto an existing lock fails. <key>.result is the holder's passing result, published the same way after its checks passed.
const SHARED_RETENTION_MS = 10 * 60 * 1000;
const SHARED_MARGIN_MS = 5 * 60 * 1000;
// Test-only overrides (not settings): poll, note interval, margin and retention, in milliseconds.
const sharedMs = (name, fallback) => (/^\d+$/.test(process.env[name]?.trim() ?? '') ? Number(process.env[name].trim()) : fallback);
// Test-only clock: real time plus the milliseconds in the file HB_TEST_GROOM_CLOCK_FILE names (zero when unset or unreadable),
// so a test reaches the wait limit by writing the file instead of waiting for it.
const groomClock = () => {
  const file = process.env.HB_TEST_GROOM_CLOCK_FILE;
  let offset = 0;
  if (file) try { offset = Number(fs.readFileSync(file, 'utf8')) || 0; } catch { /* unreadable: real time */ }
  return performance.now() + offset;
};
const removeDir = (dir) => fs.rmSync(dir, { recursive: true, force: true });
// Renames a directory that fill() completed into place; false when the destination exists, which is a lost race.
function publishDir(dest, fill) {
  const temp = `${dest}.${process.pid}-${randomUUID().slice(0, 8)}.tmp`;
  fs.mkdirSync(temp);
  try {
    fill(temp);
    fs.renameSync(temp, dest);
    return true;
  } catch (e) {
    removeDir(temp);
    if (['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes(e.code) && fs.existsSync(dest)) return false;
    throw e;
  }
}
// The owner a lock names; null when owner.json is missing or unreadable, which counts as held and is never stale.
function lockOwner(lock) {
  try {
    const o = readJson(path.join(lock, 'owner.json'));
    return typeof o?.run === 'string' && Number.isInteger(o.pid) && o.pid > 0 ? o : null;
  } catch { return null; }
}
const sameOwner = (a, b) => !!a && !!b && a.run === b.run && a.pid === b.pid && a.start === b.start;
const publishLock = (lock, me) => publishDir(lock, (dir) => fs.writeFileSync(path.join(dir, 'owner.json'), JSON.stringify(me)));
// Takes a lock whose owner is confirmed gone. Only the holder of the exclusive marker removes it, and only when it still
// names the owner judged gone; it publishes its own lock before it lets go of the marker, so a later contender that
// judged the same owner finds another one. A marker whose creator is gone is removed as heavy-checks.mjs does.
function takeOverLock(lock, judged, me) {
  const marker = lock.replace(/\.lock$/, '.takeover');
  const create = () => {
    try { fs.writeFileSync(marker, JSON.stringify(processIdentity(process.pid)), { flag: 'wx' }); return true; }
    catch (e) { if (e.code === 'EEXIST') return false; throw e; }
  };
  if (!create()) {
    try { if (!identityGone(readJson(marker))) return false; fs.rmSync(marker, { force: true }); } catch { return false; }
    if (!create()) return false;
  }
  try {
    if (fs.existsSync(lock)) {
      const owner = lockOwner(lock);
      if (!sameOwner(owner, judged) || !identityGone(owner)) return false;
      removeDir(lock);
    }
    return publishLock(lock, me);
  } finally { fs.rmSync(marker, { force: true }); }
}
// The lock goes only while owner.json still names this run.
const releaseLock = (lock, me) => { if (sameOwner(lockOwner(lock), me)) removeDir(lock); };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A shared result is accepted only for this contract, inside the retention window, with every log matching its hash.
function sharedResult(dir, contract, validChecks) {
  try {
    const r = readJson(path.join(dir, 'result.json'));
    const age = Date.now() - Date.parse(r.publishedAt);
    if (typeof r.run !== 'string' || JSON.stringify(r.contract) !== JSON.stringify(contract) || !(age >= 0 && age < sharedMs('HB_TEST_GROOM_RETENTION_MS', SHARED_RETENTION_MS))) return null;
    return validChecks(r, dir) ? r : null;
  } catch { return null; }
}
// Removes the results older than the window; a result that cannot be read is judged by its folder's age.
function pruneShared(folder) {
  const window = sharedMs('HB_TEST_GROOM_RETENTION_MS', SHARED_RETENTION_MS);
  for (const name of fs.readdirSync(folder)) {
    if (!name.endsWith('.result')) continue;
    const dir = path.join(folder, name);
    let at = NaN;
    try { at = Date.parse(readJson(path.join(dir, 'result.json')).publishedAt); } catch { /* judged by age below */ }
    if (!Number.isFinite(at)) { try { at = fs.statSync(dir).mtimeMs; } catch { continue; } }
    if (Date.now() - at >= window) removeDir(dir);
  }
}
// Waits for a sibling's complete result or takes the lock. Each poll looks at the result, then at the lock; a groom that
// takes the lock looks at the result once more, because the holder may have published and released in between. Returns
// { sibling } to reuse, { lock } to run the checks and publish, or {} to run them alone (the wait ran out, or the folder
// cannot be used).
async function groomHandoff({ folder, contract, root, seconds, validChecks }) {
  const key = sha256(JSON.stringify(contract));
  const lockDir = path.join(folder, `${key}.lock`), resultDir = path.join(folder, `${key}.result`);
  const me = { run: runIdOf(root), ...processIdentity(process.pid) };
  const poll = Math.max(sharedMs('HB_TEST_GROOM_POLL_MS', 500), 1), noteMs = sharedMs('HB_TEST_GROOM_NOTE_MS', 30000);
  const started = groomClock(), limitMs = seconds * 1000 + sharedMs('HB_TEST_GROOM_MARGIN_MS', SHARED_MARGIN_MS);
  const sibling = () => { const result = sharedResult(resultDir, contract, validChecks); return result && { sibling: { result, dir: resultDir } }; };
  // The lock is ours: a result published since the last look is taken after all; otherwise the expired ones go.
  const held = () => {
    const found = sibling();
    if (found) { releaseLock(lockDir, me); return found; }
    try { pruneShared(folder); } catch { /* an expired result left behind is pruned by the next groom */ }
    groomLock = { release: () => releaseLock(lockDir, me), publish: (fill) => { removeDir(resultDir); return publishDir(resultDir, fill); } };
    return { lock: groomLock };
  };
  let noted = null;
  try {
    fs.mkdirSync(folder, { recursive: true });
    for (;;) {
      const found = sibling();
      if (found) return found;
      const owner = lockOwner(lockDir);
      if (!fs.existsSync(lockDir) ? publishLock(lockDir, me) : owner && identityGone(owner) && takeOverLock(lockDir, owner, me)) return held();
      if (groomClock() - started >= limitMs) {
        console.error('groom baseline: the wait for the same checks ran out; running them without the lock');
        return {};
      }
      if (noted === null || performance.now() - noted >= noteMs) {
        console.error(`groom baseline: waiting for run ${lockOwner(lockDir)?.run ?? 'unknown'}, which runs the same checks on this commit`);
        noted = performance.now();
      }
      await sleep(poll);
    }
  } catch (e) {
    console.error(`groom baseline: the shared folder cannot be used (${e.message}); running the checks without the lock`);
    return {};
  }
}

// Groom evidence is scoped to this project's canonical run directory and bound by the completed node output.
async function groomBaseline(outDir) {
  const root = path.resolve(outDir), runs = path.dirname(root);
  const provenance = readJson(path.join(root, 'provenance.json'));
  const task = readJson(path.join(root, 'task.json'));
  // A task naming the retired branch is groomed on the project's integration branch (DH-1301).
  const ref = task.liveBaseline ?? task.meta?.baseline;
  if (typeof ref !== 'string' || !ref.trim()) die('groom baseline is missing');
  let baseline;
  for (const revision of [routeRef(ref), ref, `refs/heads/${ref}`]) {
    // A commit type hint can disambiguate a hex prefix shared with a non-commit.
    const input = /^[0-9a-f]{4,64}$/i.test(revision) ? `${revision}^{commit}` : revision;
    const resolved = git('rev-parse', '--verify', '--end-of-options', input);
    if (resolved.status !== 0) continue;
    // Peel the object ID so Git cannot read the suffix as part of a path or commit-message search.
    const commit = git('rev-parse', '--verify', `${resolved.stdout.trim()}^{commit}`);
    if (commit.status !== 0) continue;
    baseline = commit.stdout.trim();
    break;
  }
  if (!baseline) die(`groom baseline ${ref} is unavailable`);
  // A tiered project grooms on its quick tier (DH-721); a host pass is a full-tier pass, its contract below.
  const tiers = tierConfig(), config = tiers ? tiers.quick : selectedChecks(tiers, 'full');
  const budget = fs.existsSync(`${SHARED}/test-budget.json`) ? readJson(`${SHARED}/test-budget.json`) : {};
  const seconds = checkLimit(budget);
  const checkSetup = fs.existsSync(`${SHARED}/check-setup.json`) ? readJson(`${SHARED}/check-setup.json`) : null;
  if (checkSetup !== null && !(Array.isArray(checkSetup) && checkSetup.length && checkSetup.every(x => typeof x === 'string' && x.trim()))) die('malformed checkSetup');
  const contract = { project: fs.realpathSync(runs), checks: config, tiers, execution: executionOf(seconds), release: provenance.release, baseline, ...(tiers && { tier: 'quick' }), ...(checkSetup && { checkSetup }) };
  const hostContract = tiers ? { ...contract, checks: tiers.full, tier: 'full' } : contract;
  const dir = path.join(root, 'groom-baseline');
  fs.mkdirSync(dir, { recursive: true });
  const hash = (f) => sha256(fs.readFileSync(f));
  const manifestFile = path.join(dir, 'results.json');
  // A complete list in the configured order, each check run to an exit code (red included, DH-1332) without a timeout, whose
  // logs (and setup log) in dir still match their hashes; the setup proofs must have passed.
  const validSetup = (result, dir) => checkSetup
    ? result.checkSetup?.exitCode === 0 && !result.checkSetup.timedOut
      && JSON.stringify(result.checkSetup.command) === JSON.stringify(checkSetup)
      && Number.isFinite(result.checkSetup.durationMs) && result.checkSetup.durationMs >= 0
      && result.checkSetup.log === 'check-setup.log' && hash(path.join(dir, 'check-setup.log')) === result.checkSetup.sha256
    : !result.checkSetup;
  const validChecks = (result, dir) => validSetup(result, dir) && Array.isArray(result.checks) && result.checks.length === Object.keys(config).length
    && result.checks.every((x, i) => x.name === Object.keys(config)[i] && typeof x.log === 'string' && /^[a-f0-9]{16}\.log$/.test(x.log) && hash(path.join(dir, x.log)) === x.sha256 && Number.isInteger(x.exitCode) && !x.timedOut)
    && (result.setup ? result.setup.exitCode === 0 && hash(path.join(dir, 'setup.log')) === result.setup.sha256 : true) && !!tiers?.baselineSetup === !!result.setup;
  // A baseline-check node that completed (green or red) is evidence whatever the run's final status or verdict (DH-678);
  // its record identity, contract, manifest digest, node output and log hashes still have to match.
  const readEvidence = (candidate) => {
    try {
      const runDir = path.join(runs, candidate);
      if (path.basename(candidate) !== candidate || fs.realpathSync(runDir) !== path.resolve(runDir)) return null;
      const record = readJson(path.join(runDir, 'run-record.json'));
      const file = path.join(runDir, 'groom-baseline/results.json');
      const result = readJson(file);
      if (record.run !== candidate || currentWorkflow(record.workflow) !== 'hornbook-groom' || record.artifacts !== runDir || record.nodes?.['baseline-check'] !== 'completed' || record.baselineEvidence !== hash(file) || record.outputs?.['baseline-check']?.split(/\r?\n/)[0] !== `baseline evidence ${hash(file)}` || JSON.stringify(result.contract) !== JSON.stringify(contract)) return null;
      return validChecks(result, path.join(runDir, 'groom-baseline')) ? { result, runDir } : null;
    } catch { return null; }
  };
  let reused = null;
  for (const candidate of fs.readdirSync(runs)) {
    if (candidate === path.basename(root)) continue;
    const evidence = readEvidence(candidate);
    if (evidence) { reused = { ...evidence, candidate }; break; }
  }
  // The host runs the full tier and no baseline setup, so a tiered project reuses host passes of exactly tiers.full.
  const project = reused ? null : projectCheckout();
  const integration = project ? integrationEvidence(project, hostContract, baseline) : null;
  const lane = project && !integration ? laneEvidence(project, hostContract, baseline) : null;
  const handoff = reused || integration || lane ? {} : await groomHandoff({ folder: path.join(path.dirname(runs), 'groom-shared'), contract, root, seconds, validChecks });
  let result;
  if (reused) {
    result = {
      ...reused.result,
      checks: reused.result.checks,
      reusedFrom: reused.candidate, reusedSource: 'groom',
    };
    adoptGroomEvidence(result, 'groom', reused.candidate, dir, (log) => path.join(reused.runDir, 'groom-baseline', log));
  } else if (integration || lane) {
    const [source, host] = integration ? ['integration', integration] : ['lane', lane];
    result = {
      contract: hostContract,
      checks: host.checks.map(({ logFile, ...x }) => x),
      setup: null, checkSetup: host.checkSetup ? (({ logFile, ...proof }) => proof)(host.checkSetup) : null, reusedFrom: host.run, reusedSource: source,
    };
    const logs = new Map(host.checks.map((x) => [x.log, x.logFile]));
    if (host.checkSetup) logs.set('check-setup.log', host.checkSetup.logFile);
    adoptGroomEvidence(result, source, host.run, dir, (log) => logs.get(log));
  } else if (handoff.sibling) {
    const { result: shared, dir: from } = handoff.sibling;
    result = {
      contract,
      checks: shared.checks,
      setup: shared.setup, checkSetup: shared.checkSetup, reusedFrom: shared.run, reusedSource: 'sibling',
    };
    adoptGroomEvidence(result, 'sibling', shared.run, dir, (log) => path.join(from, log));
  } else {
    result = { contract, checks: [], setup: null, checkSetup: null };
    const checkout = baselineCheckout('hb-groom-baseline-', root);
    const { worktree } = checkout;
    const releaseStop = stoppable();
    try {
      if (!provenance.release || !/^[a-f0-9]{40,64}$/.test(baseline)) throw new Error('baseline or release unavailable');
      checkout.add(baseline);
      if (checkSetup) {
        const t = performance.now();
        const setup = await runCheck('groom-check-setup', checkSetup, process.env, seconds, { cwd: worktree });
        const file = path.join(dir, 'check-setup.log'); fs.writeFileSync(file, `${setup.stdout}${setup.stderr}`);
        result.checkSetup = { command: checkSetup, exitCode: setup.status, timedOut: setup.timedOut, durationMs: Math.round(performance.now() - t), log: 'check-setup.log', sha256: hash(file) };
        if (setup.status !== 0 || setup.timedOut) throw new Error('check setup failed or timed out');
      }
      if (tiers?.baselineSetup) {
        const setup = await runCheck('groom-setup', tiers.baselineSetup, process.env, seconds, { cwd: worktree });
        const file = path.join(dir, 'setup.log'); fs.writeFileSync(file, `${setup.stdout}${setup.stderr}`);
        result.setup = { exitCode: setup.status, timedOut: setup.timedOut, sha256: hash(file) };
        if (setup.status !== 0 || setup.timedOut) throw new Error('baseline setup unavailable');
      }
      for (const [name, command] of Object.entries(config)) {
        const dirty = spawnHidden('git', ['status', '--porcelain'], { cwd: worktree, encoding: 'utf8' });
        if (dirty.status !== 0 || dirty.stdout.trim()) throw new Error('baseline checkout is not clean before check');
        const log = `${sha256(name).slice(0, 16)}.log`;
        const executable = Array.isArray(command) ? command[0] : null;
        const extensions = process.platform === 'win32' ? ['', ...(process.env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';')] : [''];
        const executableFile = (f) => extensions.some((ext) => { try { fs.accessSync(`${f}${ext}`, fs.constants.X_OK); return fs.statSync(`${f}${ext}`).isFile(); } catch { return false; } });
        const available = !executable || (executable.includes('/') || executable.includes('\\')
          ? executableFile(path.resolve(worktree, executable))
          : (process.env.PATH ?? '').split(path.delimiter).some((p) => executableFile(path.resolve(worktree, p, executable))));
        const slot = available ? await admitHeavyCheck(root, !!tiers, 'groom') : null;
        const load = slot ? loadAverage() : null;
        const recorded = available ? await runRecorded('groom-' + log, command, process.env, seconds, path.join(dir, log), { cwd: worktree, slot, quiet: quietLimit(name) }) : null;
        const check = recorded ? recorded.res : { status: null, timedOut: false, stdout: '', stderr: 'cannot start ' + executable };
        const durationMs = recorded?.durationMs;
        if (shellCannotStart(check.status)) check.status = null;
        if (!available) fs.writeFileSync(path.join(dir, log), check.stdout + check.stderr);
        result.checks.push({ name, exitCode: check.status, timedOut: check.timedOut, ...(check.quiet && { quiet: { ...check.quiet, picture: check.quiet.picture && path.basename(check.quiet.picture) } }), log, sha256: hash(path.join(dir, log)), ...(available && { durationMs, loadAverage: load }) });
      }
    } catch (e) { result.error = e.message; }
    finally {
      checkout.remove(() => { result.error = 'cannot remove baseline worktree'; });
      releaseStop();
      if (handoff.lock) {
        // Only a complete result is shared, red included; a timeout, a check that cannot start or an error shares nothing.
        // The lock goes in every case.
        try {
          if (!result.error && validChecks(result, dir)) handoff.lock.publish((tmp) => {
            for (const entry of result.checks) fs.copyFileSync(path.join(dir, entry.log), path.join(tmp, entry.log));
            if (result.setup) fs.copyFileSync(path.join(dir, 'setup.log'), path.join(tmp, 'setup.log'));
            if (result.checkSetup) fs.copyFileSync(path.join(dir, 'check-setup.log'), path.join(tmp, 'check-setup.log'));
            fs.writeFileSync(path.join(tmp, 'result.json'), JSON.stringify({ run: runIdOf(root), contract, publishedAt: new Date().toISOString(), checks: result.checks, setup: result.setup, checkSetup: result.checkSetup }));
          });
        } catch (e) { console.error(`groom baseline: the result could not be shared (${e.message})`); }
        finally { handoff.lock.release(); groomLock = null; }
      }
    }
  }
  // A repair note names a previous failed manifest and its exact digest for this task and check.
  const notes = readJson(path.join(root, 'run-input.json'));
  const repairs = notes.filter((x) => x.startsWith('baseline-repair '));
  let repair = null;
  if (repairs.length === 1) {
    try {
      const r = JSON.parse(repairs[0].slice('baseline-repair '.length));
      const previous = path.join(runs, r.run, 'groom-baseline/results.json');
      const old = readJson(previous);
      const previousRecord = readJson(path.join(runs, r.run, 'run-record.json'));
      if (previousRecord.run === r.run && currentWorkflow(previousRecord.workflow) === 'hornbook-groom' && previousRecord.artifacts === path.join(runs, r.run) && previousRecord.nodes?.['baseline-check'] === 'failed' && previousRecord.outputs?.['baseline-check']?.includes(`baseline evidence ${r.sha256}`) && path.basename(r.run) === r.run && r.task === task.id && r.sha256 === hash(previous) && JSON.stringify(old.contract) === JSON.stringify(contract) && old.checks?.some((x) => /^[a-f0-9]{16}\.log$/.test(x.log) && x.name === r.check && x.exitCode !== 0 && x.exitCode !== null && !x.timedOut && hash(path.join(runs, r.run, 'groom-baseline', x.log)) === x.sha256)) repair = r.check;
    } catch { /* invalid repair is not authority */ }
  }
  result.repair = repair;
  result.red = result.checks.filter((x) => x.exitCode != null && x.exitCode !== 0 && !x.timedOut).map((x) => x.name);
  fs.writeFileSync(manifestFile, `${JSON.stringify(result, null, 2)}\n`);
  const digest = hash(manifestFile);
  console.log(`baseline evidence ${digest}`);
  const unavailable = result.error || result.checks.length !== Object.keys(result.contract.checks).length || result.checks.some((x) => x.exitCode == null || x.timedOut);
  const failures = result.checks.filter((x) => x.exitCode !== 0);
  if (unavailable || (repairs.length && (!repair || failures.length !== 1 || failures[0].name !== repair))) {
    const evidence = failures.map((x) => `${x.name} at ${baseline}${x.quiet ? ` ${stoodStillSeen(x.quiet, x.quiet.picture && path.join(dir, x.quiet.picture))}` : ''}: ${path.join(dir, x.log)}`).join('; ');
    die(`groom baseline blocked: ${result.error || evidence || 'check unavailable'}; evidence ${manifestFile}`);
  }
  for (const check of failures) console.error(`baseline warning: ${check.name} at ${baseline}: ${path.join(dir, check.log)}`);
  if (repair && failures.length) console.error(`baseline repair: FAIL ${failures[0].name} at ${baseline}; evidence ${path.join(dir, failures[0].log)}`);
  if (!result.checks.length) console.error(`baseline ${baseline}: no configured checks`);
}

// The singleTest command of the contract for one test identity (the literal id is the one {test} argument).
const singleTestCommand = (tiers, id) => tiers.singleTest.map((x) => x === '{test}' ? id : x);

// An identity that is an absolute path or climbs out of the checkout with `..` names a file of the head checkout, not a
// test of the baseline one, so it is never run at the baseline (DH-926).
const outsideCheckout = (id) => path.isAbsolute(id) || /^\.\.(?:[\\/]|$)/.test(path.normalize(id));

// Baseline evidence of a failed full check (DH-924): each failing identity classify asks for runs alone through singleTest in a disposable
// checkout of the claim baseline, after the setups; the whole suite and the full tier never run there. An identity's
// status is read only from the results file its own run wrote with an entry for it, so a test file the change adds, a
// refused run or a timed-out run has none and stays unavailable. A saved record is reused when its key matches, the setup
// logs are readable and every requested identity has a readable log of a finished run.
async function baselineEvidence(root, tiers, release, seconds, env, checkSetup, failures) {
  const dir = path.resolve(root, 'baseline');
  fs.mkdirSync(dir, { recursive: true });
  let baseline;
  try { baseline = readJson(path.join(root, 'provenance.json')).claimBaseline; } catch {}
  const key = sha256(JSON.stringify([baseline, tiers, release]));
  const file = path.join(dir, 'results.json');
  try {
    const saved = readJson(file);
    if (saved.key === key && saved.complete && (!checkSetup || (saved.checkSetup?.exitCode === 0 && fs.existsSync(saved.checkSetup.log))) && (!tiers.baselineSetup || (saved.setup?.exitCode === 0 && fs.existsSync(saved.setup.log))) && failures.every((f) => saved.identities.some((x) => x.check === f.check.name && x.id === f.id && fs.existsSync(x.log)))) return saved;
  } catch {}
  const record = { key, baseline, complete: false, identities: [], reason: 'baseline unavailable' };
  const started = performance.now();
  const checkout = baselineCheckout('hb-baseline-', root);
  const { worktree } = checkout;
  try {
    if (typeof baseline !== 'string' || !/^[0-9a-f]{40}$/.test(baseline) || !release) throw new Error('missing baseline or release');
    checkout.add(baseline);
    if (checkSetup) {
      const setup = await runCheck('check-setup', checkSetup, env, seconds, { cwd: worktree });
      record.checkSetup = { command: checkSetup, exitCode: setup.status, timedOut: setup.timedOut, log: path.join(dir, 'check-setup.log') };
      fs.writeFileSync(record.checkSetup.log, `${setup.stdout}${setup.stderr}`);
      if (setup.status !== 0) throw new Error('check setup failed or timed out');
    }
    if (tiers.baselineSetup) {
      const setup = await runCheck('baseline-setup', tiers.baselineSetup, env, seconds, { cwd: worktree });
      record.setup = { exitCode: setup.status, timedOut: setup.timedOut, log: path.join(dir, 'setup.log') };
      fs.writeFileSync(record.setup.log, `${setup.stdout}${setup.stderr}`);
      if (setup.status !== 0) throw new Error('baseline setup failed or timed out');
    }
    // One at a time, each under its own heavy-check slot.
    for (const [i, { check, id }] of failures.entries()) {
      const results = path.join(dir, `${i}.json`), log = path.join(dir, `${i}.log`);
      fs.rmSync(results, { force: true });
      const load = loadAverage();
      const slot = await admitHeavyCheck(root, true, 'rerun');
      const { res, durationMs } = await runRecorded(`baseline-${i}`, singleTestCommand(tiers, id), { ...env, HB_TEST_RESULTS: results }, seconds, log, { cwd: worktree, slot });
      const finished = !res.timedOut && res.status !== null;
      const status = finished ? testResults(results)?.find((x) => x.id === id)?.status ?? null : null;
      const executionId = randomUUID();
      record.identities.push({ check: check.name, id, status, exitCode: res.status, timedOut: res.timedOut, results, log, durationMs, executionId, loadAverage: load });
      retainTiming(root, { id: executionId, kind: 'rerun', source: 'baseline', check: check.name, durationMs, outcome: res.timedOut ? 'timed-out' : res.status === 0 ? 'passed' : 'failed' });
    }
    record.complete = record.identities.every((x) => !x.timedOut && x.exitCode !== null);
    record.reason = null;
  } catch (e) { record.reason = e.message; }
  finally {
    checkout.remove(() => { record.complete = false; record.reason = 'cannot remove baseline worktree'; });
    record.durationMs = Math.round(performance.now() - started);
    fs.writeFileSync(file, JSON.stringify(record, null, 2));
  }
  return record;
}

// Touch evidence for the `regression` and `flaky` labels (DH-1240), read in the checked worktree: the files the change from the
// claim baseline adds, deletes, modifies or retypes, and the regular files of HEAD. `base` is usable only as a 40-character
// commit that is an ancestor of HEAD. Returns { diff, files } with null for an unreadable part, so every answer is null.
const CLOSURE_FILES = 200, CLOSURE_SPECIFIERS = 2000;
function touchContext(base) {
  const out = (...a) => { const r = spawnHidden('git', a, { encoding: 'utf8', maxBuffer: 1 << 28 }); return r.status === 0 ? r.stdout : null; };
  if (!/^[0-9a-f]{40}$/.test(base ?? '') || out('cat-file', '-t', base)?.trim() !== 'commit' || git('merge-base', '--is-ancestor', base, 'HEAD').status !== 0) return { diff: null, files: null };
  const diff = out('-c', 'core.quotePath=false', 'diff', '--name-only', '--no-renames', '--diff-filter=ADMT', base, 'HEAD', '--');
  const tree = out('-c', 'core.quotePath=false', 'ls-tree', '-r', '-z', 'HEAD');
  const files = tree === null ? null : new Set(tree.split('\0').flatMap((e) => { const m = /^(100644|100755) blob [0-9a-f]+\t(.+)$/s.exec(e); return m ? [m[2]] : []; }));
  return { diff: diff === null ? null : new Set(diff.split('\n').filter(Boolean)), files };
}

// true when the identity's file or a module its relative imports reach is in the diff, or one of those files names a diff path in
// a whole string literal (DH-1796), as written from the repository root or relative to its own folder; false when the walk
// finished under the caps and nothing is; null when the identity is no repository file, the base is unusable or a cap was reached.
// shortcut: a text read of literals; a dynamic or computed specifier is not followed and a path built from segments, a template
// with `${` or a literal holding a quote or backslash is not seen, so such a failure keeps the `flaky` label; read the code when it matters.
function touchedBy(id, { diff, files }) {
  if (!diff || !files || typeof id !== 'string' || id.includes('\\') || id.includes('\0') || path.posix.isAbsolute(id)) return null;
  const start = path.posix.normalize(id);
  if (start === '.' || start === '..' || start.startsWith('../') || !files.has(start)) return null;
  const seen = new Set([start]), queue = [start];
  let specifiers = 0, capped = false, named = false;
  for (let read = 0; queue.length; read++) {
    if (read >= CLOSURE_FILES) { capped = true; break; }
    const current = queue.shift();
    if (!files.has(current)) continue;
    let text;
    try { text = fs.readFileSync(current, 'utf8'); } catch { return null; }
    const found = [...text.matchAll(/\b(?:import|export)\b[^;'"`]*?\bfrom\s*(['"])([^'"\n]+)\1/g), ...text.matchAll(/\bimport\s*(['"])([^'"\n]+)\1/g), ...text.matchAll(/\brequire\s*\(\s*(['"])([^'"\n]+)\1\s*\)/g)].map((m) => m[2]);
    // Every quote starts a candidate (a lookahead), so an apostrophe in prose never hides a path literal later on its line.
    for (const [, , value] of text.matchAll(/(?=(['"`])([^'"`\n\\]+)\1)/g)) {
      if (value.includes('${') || value.startsWith('/')) continue;
      if (diff.has(path.posix.normalize(value)) || diff.has(path.posix.join(path.posix.dirname(current), value))) named = true;
    }
    specifiers += found.length;
    if (specifiers > CLOSURE_SPECIFIERS) { capped = true; break; }
    for (const spec of found) {
      if (!/^\.\.?(?:\/|$)/.test(spec)) continue;
      const target = path.posix.join(path.posix.dirname(current), spec);
      if (target === '..' || target.startsWith('../')) continue;
      const member = files.has(target) || path.posix.extname(spec) ? target : ['.js', '.mjs', '.cjs', '.ts'].map((x) => target + x).find((x) => files.has(x)) ?? target;
      if (!seen.has(member)) { seen.add(member); queue.push(member); }
    }
  }
  if (named || [...seen].some((x) => diff.has(x))) return true;
  return capped ? null : false;
}

// baselineFor(failures) answers the baseline record for the failing identities that get a classification. `folder` is the gate
// step's own folder under the run, so a later step or fix round never overwrites the evidence a recovered record names.
// Every test runs alone at the head first; the baseline is asked only about what that leaves open (DH-2785).
// A check whose every named failing test passes alone counts as passed (DH-1240): the record
// keeps the suite's exit in suiteExitCode and the tests in loadSensitive. A failure whose fingerprint the project's record holds
// (DH-1245) is `known` when the change touches neither the test, its imports nor a file they name: load-sensitive matches also require a fresh isolated pass.
async function classify(root, tiers, results, seconds, env, baselineFor, { folder = 'required-check', owesSuite = false } = {}) {
  const dir = path.resolve(root, 'classification');
  const own = path.join(dir, folder);
  fs.mkdirSync(own, { recursive: true });
  const evidence = [];
  const failures = [];
  // Unknown items that name no test to run (a leak guard, a partial failure): they count among their check's items when recovery is decided.
  const unblamed = [];
  const logs = new Map();
  const logOf = (check) => { if (!logs.has(check.name)) { try { logs.set(check.name, fs.readFileSync(check.log, 'utf8')); } catch { logs.set(check.name, null); } } return logs.get(check.name); };
  for (const check of results.filter((x) => x.exitCode !== 0)) {
    const list = check.timedOut || check.exitCode === null ? null : testResults(check.testResults);
    let ids = list?.filter((x) => x.status === 'failed').map((x) => x.id) ?? [];
    // DH-1810: a failed leak guard is no test to run; it is replaced by the test files its hooks name, as hb lane check does.
    if (ids.includes(LEAK_GUARD)) {
      const blame = leakOwners(logOf(check), process.cwd(), list);
      ids = [...new Set(ids.flatMap((id) => id === LEAK_GUARD ? blame.owners : [id]))].filter((id) => !blame.rejected.has(id));
      if (!blame.complete) {
        const item = { check: check.name, id: LEAK_GUARD, classification: 'unknown', baseline: null, isolated: null,
          reason: blame.descendant ? 'an after-suite descendant leak names no test, so leak attribution is impossible; the guard is not run at the baseline or alone'
            : 'leak attribution is incomplete: a guard hook names no listed test file inside the checkout; the guard is not run at the baseline or alone',
          guidance: 'Read the leak guard\'s failure in the full check log: it keeps this check failed until the test that left the process is found and fixed.' };
        evidence.push(item); unblamed.push(item);
      }
    }
    const partial = partialFailure(check.exitCode, check.testResults, list);
    if (partial) {
      const item = { check: check.name, classification: 'unknown', baseline: null, isolated: null, reason: partial.reason,
        guidance: 'This keeps the check failed even when every listed failure passes alone. Read the full check log for why the check did not run to its end.' };
      evidence.push(item); unblamed.push(item);
      console.log(`${check.name}: ${partial.reason}; this check stays failed`);
    }
    if (!ids.length && !unblamed.some((x) => x.check === check.name)) evidence.push({ check: check.name, classification: 'unknown', reason: 'no identifiable failed tests', guidance: 'Inspect the full check log and restore valid test results.' });
    for (const id of ids) failures.push({ check, id });
  }
  failures.sort((a, b) => a.check.name < b.check.name ? -1 : a.check.name > b.check.name ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  // The fingerprint of each failure, the record once, and the claim baseline the touch evidence and a new entry are judged against.
  let provenance = {};
  try { provenance = readJson(path.join(root, 'provenance.json')); } catch {}
  const claim = provenance.claimBaseline ?? null;
  const project = failures.length ? projectCheckout() : null;
  for (const x of failures) x.fingerprint = fingerprintOf(x.check.name, x.id, failureLine(logOf(x.check), x.id));
  let entries = [];
  if (project && failures.some((x) => x.fingerprint)) { try { entries = readRecord(project, (why) => console.log(`fingerprint record unreadable, classifying as before: ${why}`)); } catch (e) { console.log(`fingerprint record unreadable, classifying as before: ${oneLine(e.message)}`); } }
  let touch = null;
  const stored = new Map();
  for (const x of failures) {
    const entry = x.fingerprint && entries.find((e) => e.fingerprint === x.fingerprint);
    if (!entry || !recoverable(entry, claim)) continue;
    touch ??= touchContext(claim);
    if (touchedBy(x.id, touch) === false) stored.set(x, entry);
  }
  const rerun = failures.filter(x => stored.get(x)?.classification !== 'baseline');
  const bounded = rerun.slice(0, 20);
  const typeAt = (rev, at = '') => /^[0-9a-f]{40}$/.test(rev ?? '') ? git('cat-file', '-t', `${rev}${at}`).stdout?.trim() : null;
  const fileAt = (rev, id) => !outsideCheckout(id) && typeAt(rev, `:${id}`) === 'blob';
  const needsBaseline = x => stored.has(x) ? x.finished && x.isolated.exitCode !== 0 : !(x.passed && x.atBaseline);
  for (const [i, x] of bounded.entries()) {
    const { id, check } = x;
    const log = path.join(own, `${i}.log`), file = path.join(own, `${i}.json`);
    fs.rmSync(file, { force: true }); fs.rmSync(log, { force: true });
    const slot = await admitHeavyCheck(root, true, 'rerun');
    const { res, durationMs } = await runRecorded(`isolated-${i}`, singleTestCommand(tiers, id), { ...env, HB_TEST_RESULTS: file }, seconds, log, { slot });
    const executionId = randomUUID();
    x.isolated = { exitCode: res.status, timedOut: res.timedOut, log, results: file, durationMs, executionId };
    retainTiming(root, { id: executionId, kind: 'rerun', source: 'head', check: check.name, durationMs, outcome: res.timedOut ? 'timed-out' : res.status === 0 ? 'passed' : 'failed' });
    x.finished = res.status !== null && !res.timedOut;
    x.passed = x.finished && res.status === 0 && testResults(file)?.find(y => y.id === id)?.status === 'passed';
    x.atBaseline = x.passed && fileAt(claim, id);
  }
  const asked = bounded.filter(x => !outsideCheckout(x.id) && needsBaseline(x));
  const baseline = asked.length ? await baselineFor(asked) : { reason: null, identities: [] };
  if (baseline.reason) console.log(`baseline evidence unavailable: ${baseline.reason}`);
  const items = [...unblamed];
  const now = new Date().toISOString();
  const written = [];
  for (const x of failures) {
    const { check, id } = x;
    const entry = stored.get(x);
    if (entry && (entry.classification === 'baseline' || x.passed)) {
      Object.assign(entry, { lastSeen: now, hits: (entry.hits ?? 0) + 1 });
      const item = { check: check.name, id, classification: 'known', stored: entry.classification, fingerprint: x.fingerprint, record: 'known',
        ...(x.isolated && { isolated: x.isolated }),
        guidance: x.isolated ? 'The load-sensitive recorded fingerprint matched and the test passed alone at head. See the isolated log and results. No baseline rerun was needed.'
          : `Already classified as ${entry.classification} by a recorded fingerprint, so it was not run at the baseline or alone. Do not repair it unless the task covers it; when no task files this test's fix yet, report a coordinator: item that names the test.` };
      evidence.push(item); items.push(item);
      continue;
    }
    const item = { check: check.name, id, classification: 'unknown', baseline: null, isolated: x.isolated ?? null };
    if (needsBaseline(x)) item.baseline = baseline.identities.find((y) => y.check === check.name && y.id === id)?.status ?? null;
    if (item.isolated) {
      if (outsideCheckout(id)) item.reason = 'the identity is a path outside the baseline checkout, so it is not run at the baseline';
      if (x.finished) {
        // A result the old code gives for a file only the head has says nothing about that test, so it never lets it through.
        if (x.passed && !x.atBaseline && fileAt(check.head, id)) item.reason = `${typeAt(claim) === 'commit' ? 'the claim baseline has no such test file' : 'the run has no usable claim baseline to look for this test file in'}, so passing alone does not excuse its failure in the full check`;
        else if (x.passed && (x.atBaseline || item.baseline)) item.classification = 'suite-only';
        else if (item.baseline === 'failed') item.classification = 'baseline';
        else if ((entry || item.baseline === 'passed') && item.isolated.exitCode === 0) item.reason = 'the isolated run exited 0 but its own results file has no passed entry for the test';
        else if (item.baseline === 'passed') {
          touch ??= touchContext(claim);
          item.touched = touchedBy(id, touch);
          item.classification = item.touched === false ? 'flaky' : 'regression';
        }
      }
    } else item.reason = '20 isolated rerun limit reached';
    if (x.fingerprint) {
      item.fingerprint = x.fingerprint;
      if (['suite-only', 'flaky', 'baseline'].includes(item.classification)) written.push({ item, entry: { fingerprint: x.fingerprint, check: check.name, id, classification: item.classification === 'baseline' ? 'baseline' : 'load-sensitive', baseline: item.classification === 'baseline' ? claim : null, task: provenance.criteriaSnapshot?.id ?? null, run: process.env.WORKFLOW_ID ?? null, firstSeen: now, lastSeen: now, hits: 1 } });
    }
    // Each label says whose failure it is (DH-148), so a builder does not repair a failure its change did not cause.
    item.guidance = {
      baseline: 'Failed at the claim baseline too: this change did not cause it. Do not repair it unless the task covers it; when it keeps the checks failing, report it as a coordinator: item that names the test.',
      'suite-only': 'Passes when run alone on the new code: load-sensitive, or dependent on test order or shared state. The claim baseline may not have been asked. Repair it only when this change added that state or load; otherwise leave the code as it is. When every failing test of a check passes alone, the check counts as passed and the test is recorded under loadSensitive.',
      regression: 'Passed at the claim baseline and fails when run alone: caused by this change. Repair it first.',
      flaky: 'Passed at the claim baseline and fails when run alone, but this change does not touch the test, the modules it imports or a file they name. Do not repair it. Report a coordinator: item that names the test and asks for a retry, which runs the checks again.',
      unknown: 'Inspect logs and restore missing or ambiguous evidence.',
    }[item.classification];
    evidence.push(item);
    items.push(item);
  }
  // Each new fingerprint replaces its entry; a reuse bumped lastSeen and hits. One atomic write; a failed one never fails a check,
  // and an identity whose entry was not written keeps no `record` value, so the pump does not retry it.
  if (project && (written.length || stored.size)) {
    const fresh = new Set(written.map((w) => w.entry.fingerprint));
    const old = new Map(entries.map((e) => [e.fingerprint, e]));
    for (const { entry } of written) { const was = old.get(entry.fingerprint); if (was && Date.now() - Date.parse(was.firstSeen) <= WINDOW_DAYS * 86400000) Object.assign(entry, { firstSeen: was.firstSeen, task: was.task, run: was.run, hits: (was.hits ?? 0) + 1 }); }
    try {
      writeRecord(project, [...entries.filter((e) => !fresh.has(e.fingerprint)), ...written.map((w) => w.entry)]);
      for (const { item } of written) item.record = 'new';
      for (const { entry } of written) console.log(`new failure fingerprint ${entry.fingerprint} (${entry.classification}): ${oneLine(entry.id)} in ${entry.check}; file one fix task for it`);
    } catch (e) { console.log(`fingerprint record not written, classifying as before: ${oneLine(e.message)}`); }
  }
  const output = { baseline: { reason: baseline.reason, identities: baseline.identities }, evidence, limitReached: rerun.length > 20 };
  fs.writeFileSync(path.join(dir, 'results.json'), JSON.stringify(output, null, 2));
  console.log(`failure classifications: ${path.join(dir, 'results.json')}${output.limitReached ? ' (20 rerun limit reached)' : ''}`);
  const LABELS = { regression: 'caused by this change', flaky: 'fails alone but this change does not touch it', baseline: 'failed before this change', 'suite-only': 'passes alone: load-sensitive or shared state', known: 'already classified by a recorded fingerprint', unknown: 'cause not established' };
  for (const [label, meaning] of Object.entries(LABELS)) {
    const ids = evidence.filter((x) => x.classification === label).map((x) => x.id ?? x.check);
    if (ids.length) console.log(`${ids.length} ${label} (${meaning}): ${ids.slice(0, 5).map(oneLine).join(', ')}${ids.length > 5 ? ` and ${ids.length - 5} more` : ''}`);
  }
  // A check with at least one named failing test counts as passed only when every one of them passes alone or is a known fingerprint (DH-1240, DH-1245).
  for (const check of new Set(failures.map((x) => x.check))) {
    const mine = items.filter((x) => x.check === check.name);
    if (!mine.every((x) => x.classification === 'suite-only' || x.classification === 'known')) continue;
    check.suiteExitCode = check.exitCode;
    check.exitCode = 0;
    if (owesSuite) check.wholeSuiteOwed = true;
    check.loadSensitive = mine.map(x => ({
      id: x.id,
      ...(x.classification === 'known' && { known: true, classification: x.stored, fingerprint: x.fingerprint }),
      ...(x.isolated && { log: x.isolated.log, results: x.isolated.results, durationMs: x.isolated.durationMs }),
    }));
    console.log(`recovered ${check.name}: ${mine.length} failing test${mine.length === 1 ? ' passes alone or is' : 's pass alone or are'} known, so the check counts as passed (suite exit ${check.suiteExitCode}); file them as flaky tests: ${mine.slice(0, 5).map((x) => oneLine(x.id)).join(', ')}${mine.length > 5 ? ` and ${mine.length - 5} more` : ''}`);
  }
}

// Text taken from check output is repeated only when it is short, plain and names no secret: check output may hold
// secrets the gate cannot recognise.
const plain = (s, env) => !!s && s.length <= 160 && /^[\p{L}\p{N} _.,:()'"/-]+$/u.test(s) &&
  !/token|secret|password|credential|bearer|api.?key|authorization/i.test(s) &&
  !Object.entries(env).some(([k, v]) => typeof v === 'string' && v.length && (v.length >= 4 || /secret|token|pass|credential|key|auth|cookie/i.test(k)) && s.includes(v));

// A check that could not start says nothing about the change (DH-689): starting its process failed (the cause names
// the error code, such as ENOENT or ENOSPC), the project's own check says so with an output line
// "hb-cannot-start: <reason>", or the shell could not find or run a command of it (exit code 126 or 127, or 9009 on
// Windows) and this same command has not yet exited 0 in this run. A command that passed earlier in the run and is
// missing now was broken by the change, so that is an ordinary failure. No other text of the output is read: a suite
// may print anything. Returns { cause, declared } or null.
// shortcut: a change that removes a command before the check ever passed in the run reads the same; the implement step
// therefore hands the first such result back to the implementer once (see implementComplete).
function cannotStart(res, text, env, passedBefore) {
  if (res.status === 0 || res.timedOut) return null;
  const own = /^hb-cannot-start:(.*)$/m.exec(text);
  if (own) return { declared: true, cause: `the project's check says so: ${plain(own[1].trim(), env) ? own[1].trim() : 'read its log for the reason'}` };
  if (res.spawnError) return { declared: false, cause: `the check process did not start (${res.spawnError})` };
  if (!passedBefore && (shellCannotStart(res.status) || (process.platform === 'win32' && res.status === 9009))) return { declared: false, cause: `a command of the check is missing or cannot be run (exit code ${res.status})` };
  return null;
}
// The quick tier's passing stop-check result, kept apart from checks.json because the stop check deletes that before verify (DH-1239).
const QUICK_PASS_FILE = 'quick-checks.json';
// The check commands that have exited 0 in this run, kept in the run's artifacts.
const PASSED_FILE = 'checks-passed.json';
const passedCommands = (root) => { try { const list = readJson(path.join(root, PASSED_FILE)); return Array.isArray(list) ? list : []; } catch { return []; } };
const BLOCKED_FILE = 'checks-blocked.json';
// The last checks step that could not start, as that step recorded it in the run's artifacts; null when there is none.
const blockedChecks = (root) => { try { const b = readJson(path.join(root, BLOCKED_FILE)); return typeof b?.cause === 'string' ? b : null; } catch { return null; } };
const blockedText = (b) => `checks cannot start (${b.check}): ${b.cause}`;

// A result is reusable only for the same committed tree, checks and release, on a clean worktree, after a pass.
// Only retain a literal test name already present in tracked source; arbitrary check output may contain unknown secrets.
function failureDetail(text, env) {
  const section = /(?:^|\n)[^\r\n]*failing tests:\s*\r?\n/i.exec(text);
  const match = section && /^\s*[✖×]\s+([^\r\n]+)/m.exec(text.slice(section.index + section[0].length));
  const candidate = match?.[1]?.trim().replace(/\s+\([\d.]+m?s\)$/, '');
  if (!plain(candidate, env)) return null;
  const patterns = ['test', 'it'].flatMap((fn) => [`${fn}('${candidate}'`, `${fn}("${candidate}"`, `${fn}(\`${candidate}\``]);
  const found = spawnHidden('git', ['grep', '-F', '-q', ...patterns.flatMap((p) => ['-e', p]), 'HEAD', '--', '*.js', '*.mjs', '*.cjs', '*.ts'], { encoding: 'utf8' });
  return found.status === 0 ? `failing test: ${candidate}` : null;
}

// The head of the run's last whole-suite pass: the full-tier result in the run's root checks.json, when every entry of it passed
// under the full-tier key of its own tree and release. A rerun full pass keeps the head it ran on. null when it cannot be proven.
function fullPassHead(root, tiers, release) {
  try {
    const entries = readJson(path.join(root, 'checks.json')), list = Object.entries(tiers.full), head = entries[0]?.head;
    const proven = release && Array.isArray(entries) && entries.length === list.length && commitOf(head) && entries.every((r, i) => r.name === list[i][0] && sameCommand(r.command, list[i][1])
      && r.exitCode === 0 && !r.timedOut && r.head === head && r.tree && r.key === checkKey(r.tree, { tier: 'full', contract: tiers }, release));
    return proven ? head : null;
  } catch { return null; }
}

// The committed tree whose quick tier passed in this run's stop check (DH-1239), so the verify and post-fix commands can skip
// those files when HEAD still has that tree. Proven only by a complete passing quick-tier list for one head and tree under
// this release; anything else, including a caller's word for it, is not evidence.
function quickPassTree(root, tiers, release) {
  try {
    const entries = readJson(path.join(root, QUICK_PASS_FILE)), list = Object.entries(tiers.quick), head = entries[0]?.head, tree = entries[0]?.tree;
    const proven = release && Array.isArray(entries) && entries.length === list.length && commitOf(head) && /^[0-9a-f]{40}$/.test(tree ?? '')
      && entries.every((r, i) => r.name === list[i][0] && sameCommand(r.command, list[i][1]) && r.exitCode === 0 && !r.timedOut
        && r.head === head && r.tree === tree && r.key === checkKey(tree, { tier: 'quick', contract: tiers }, release));
    return proven ? tree : null;
  } catch { return null; }
}

// The head of the run's newest complete passing afterFix tier result (DH-1239): the newest post-fix/<n> result first, then the
// verify result in the run root, under the afterFix key, execution contract and release. A failed or incomplete round is passed
// over, so the previous passing head stays the base and its changes are covered again; null when none can be proven.
function afterFixPassHead(root, tiers, release, execution) {
  const list = Object.entries(tiers.afterFix);
  const proven = (entries) => {
    const head = entries?.[0]?.head;
    return release && Array.isArray(entries) && entries.length === list.length && commitOf(head)
      && entries.every((r, i) => r.name === list[i][0] && sameCommand(r.command, list[i][1]) && r.exitCode === 0 && !r.timedOut
        && r.head === head && r.tree && r.key === checkKey(r.tree, { tier: 'afterFix', contract: tiers }, release)
        && JSON.stringify(r.execution) === JSON.stringify(execution))
      && git('merge-base', '--is-ancestor', head, 'HEAD').status === 0 ? head : null;
  };
  let rounds = [];
  try { rounds = fs.readdirSync(path.join(root, 'post-fix')).filter((f) => /^\d+$/.test(f)).map(Number).sort((a, b) => b - a); } catch { /* no fix rounds */ }
  for (const n of rounds) {
    try { const hit = proven(readJson(path.join(root, 'post-fix', String(n), 'checks.json'))); if (hit) return hit; } catch { /* failed, missing or unreadable round */ }
  }
  try { return proven(readJson(path.join(root, 'checks.json'))); } catch { return null; }
}

// The base the changed tier may start from when no whole-suite pass is proven (DH-969, DH-1239): the run's claim baseline, so the
// work of an earlier run and of every fix round is covered, replaced by the newest integration commit merged into HEAD when that
// merge base descends from the claim baseline and is older than HEAD, so an integration merge is not re-tested. A step can write
// provenance.json, so the claim baseline counts only where it agrees with the launch record the host pinned for this run (runs.jsonl
// in the project's state folder, outside this checkout), and only as an ancestor of HEAD. null otherwise, and the changed tier then
// runs the whole suite. It is a base, never proof of a full pass.
function claimBase(root) {
  try {
    const base = pinnedClaim(root);
    return base && integrationBase(base);
  } catch { return null; }
}

// The claim baseline of provenance.json where the launch record agrees and it is an ancestor of HEAD, else null.
function pinnedClaim(root) {
  try {
    const run = process.env.WORKFLOW_ID, project = projectCheckout(), provenance = readJson(path.join(root, 'provenance.json')), base = provenance.claimBaseline;
    if (!run || !project || provenance.run !== run || !/^[0-9a-f]{40}$/.test(base ?? '')) return null;
    let pinned = null;
    for (const line of fs.readFileSync(statePath(project, 'runs.jsonl'), 'utf8').split('\n')) {
      try { const row = JSON.parse(line); if (row.run === run && currentWorkflow(row.workflow) === 'hornbook-task' && row.deliveryLaunch) pinned = row.deliveryLaunch.claimBaseline; } catch { /* a partial journal line */ }
    }
    if (!(pinned === base && git('--no-replace-objects', 'cat-file', '-t', base).stdout.trim() === 'commit' && git('--no-replace-objects', 'merge-base', '--is-ancestor', base, 'HEAD').status === 0)) return null;
    return base;
  } catch { return null; }
}

// Whether no check of the afterFix tier has failed since the task was claimed (DH-2846): the run began at its claim baseline, so
// it repairs no earlier run, and timing.jsonl holds no failed one, a recovered one included. Anything missing or unreadable is no.
function noFailedCheck(root) {
  try {
    const claim = pinnedClaim(root);
    return claim !== null && readJson(path.join(root, 'provenance.json')).baseline === claim
      && fs.readFileSync(path.join(root, TIMING_FILE), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
        .every((x) => x.kind !== 'check' || x.tier !== 'afterFix' || (x.exitCode === 0 && !x.timedOut));
  } catch { return false; }
}

// The newest commit of the run's integration branch already merged into HEAD, when it descends from the claim baseline and is
// older than HEAD: the merge base of HEAD and the ref the commit gate reads (DH-1239). An unreadable ref or merge base keeps
// the claim baseline.
function integrationBase(base) {
  const integration = (process.env.HB_INTEGRATION_BRANCH ?? '').trim();
  if (!integration) return base;
  const ref = routeRefs() ? routeRef(integration) : `origin/${integration}`;
  const resolved = git('rev-parse', '--verify', '--quiet', `${ref}^{commit}`);
  if (resolved.status !== 0) return base;
  const merged = git('merge-base', 'HEAD', resolved.stdout.trim());
  const commit = merged.status === 0 ? merged.stdout.trim() : null;
  const head = git('rev-parse', 'HEAD').stdout.trim();
  return /^[0-9a-f]{40}$/.test(commit ?? '') && commit !== base && commit !== head && commitOf(commit)
    && git('merge-base', '--is-ancestor', base, commit).status === 0 ? commit : base;
}

// The id of the release this run started on, null outside a built release.
const runRelease = () => (fs.existsSync(`${SHARED}/identity.json`) ? readJson(`${SHARED}/identity.json`).release ?? null : null);

const releaseName = (id) => typeof id === 'string' && /^[\w+-][\w.+-]*$/.test(id);

// Whether the run's release declares that no internal check runs: { declaration }, null in it when it declares none, or null
// when no trusted copy is left to tell. A run step can write the worktree copy, so that is never the authority: the main
// checkout's copy is, and once an update took a file out there, the commit the run was claimed on, where the launch record
// names the same one (DH-3189). `root` is the run's artifacts folder.
function checksRecord(root) {
  const release = runRelease();
  // As in readRelease, a run's value can only name a direct child of releases.
  if (!releaseName(release)) return null;
  const project = projectCheckout();
  if (!project) return null;
  const read = (name) => {
    const file = path.join(statePath(project, 'releases', release), name);
    if (fs.existsSync(file)) return readJson(file);
    const claim = pinnedClaim(root);
    if (!claim) throw new Error(`no trusted copy of ${name}`);
    return JSON.parse(showState((spec) => git('--no-replace-objects', 'show', spec), claim, `releases/${release}/${name}`).stdout);
  };
  try {
    return { declaration: read('release.json').checks === 'none' ? read('archon/hornbook/.shared/checks-declaration.json') : null };
  } catch { return null; }
}

function declaredNone(root) {
  const declaration = checksRecord(root)?.declaration;
  return declaration?.checks === 'none' && typeof declaration.file === 'string' && typeof declaration.line === 'string'
    ? { file: declaration.file, line: declaration.line } : null;
}

// What a gate says that has no check to run: `text`, or that nobody can tell whether the project wants none.
function noCheckSet(root, text) {
  const release = runRelease();
  if (!release || checksRecord(root)) return text;
  const project = projectCheckout();
  let step = 'run hb doctor';
  try {
    if (readJson(statePath(project, 'active.json')).release !== release && releaseName(release)) {
      const partial = fs.lstatSync(statePath(project, 'releases', release), { throwIfNoEntry: false });
      step = `${partial ? 'move the incomplete release folder aside, then ' : ''}run hb run --check ${runIdOf(root)}`;
    }
  } catch { /* doctor can tell what is wrong with the active record */ }
  return `release ${release}, which this run started on, is not whole in the main checkout nor in the commit the run was claimed on, so the gate cannot tell whether the project declares no checks; ${step} in the main checkout, then continue the run`;
}

// A check gate on a declared `checks: none` release records itself not applicable and runs nothing: no check command, no
// check setup, no heavy-check slot and no pass. Returns the record when that is the case, null otherwise.
function notApplicable(outDir, gate, root = outDir) {
  const declaration = declaredNone(root);
  if (!declaration) return null;
  const record = { gate, state: 'not-applicable', declaration };
  writeJson(path.join(outDir, 'checks-not-applicable.json'), record);
  console.log(`check gate ${gate} not applicable: ${declaration.file} declares ${declaration.line}; no internal check runs`);
  return record;
}

async function checks(outDir, step = null, flag) {
  if (step?.startsWith('--')) die('usage: checks <outDir> [<step>] [--reuse]');
  if (step === 'implement' && blocked(outDir)) return console.log('checks passed through: implement needs a coordinator decision');
  const root = step === 'post-fix' ? path.resolve(outDir, '../..') : outDir;
  if (notApplicable(outDir, step ?? 'required-check', root)) return;
  const out = (...a) => { const r = git(...a); return r.status === 0 ? r.stdout.trim() || null : null; };
  const head = out('rev-parse', 'HEAD'), tree = out('rev-parse', 'HEAD^{tree}');
  const st = git('status', '--porcelain');
  const clean = st.status === 0 && !st.stdout.trim();
  const release = runRelease();
  const tiers = tierConfig();
  const checkSetup = fs.existsSync(`${SHARED}/check-setup.json`) ? readJson(`${SHARED}/check-setup.json`) : null;
  const config = selectedChecks(tiers, step);
  const list = Object.entries(config);
  const keyConfig = checkKeyConfig(tiers, step, config);
  const key = tree && clean && release ? checkKey(tree, keyConfig, release) : null;
  const file = path.join(outDir, 'checks.json');
  let prev = null;
  try { prev = readJson(file); } catch {}
  // Checks that could not start stop the run at that step (DH-689). Another step of the same commit runs nothing again
  // and names the same cause; the step that recorded it may try again, as a resumed run does.
  const earlier = blockedChecks(root);
  if (earlier && earlier.step !== step && earlier.head === head && earlier.tree === tree) die(`${blockedText(earlier)}; recorded at the ${earlier.step ?? 'checks'} step for this commit, so no check was run again. Fix the cause, then continue the run or start it again`);
  fs.rmSync(path.join(root, BLOCKED_FILE), { force: true });
  let blockedBy = null;
  const passed = new Set(passedCommands(root));
  // The budget and limit are read before reuse: a reused result must have run under the same limit (DH-55).
  let budget = {};
  try { budget = readJson(`${SHARED}/test-budget.json`); } catch {}
  const seconds = checkLimit(budget);
  const execution = executionOf(seconds);
  // The afterFix tier at verify owes the whole suite to the lane check (DH-969): its passing results say so, reused or run.
  const owesSuite = step === 'verify' && !!tiers?.afterFix;
  const reuse = (entries, from) => {
    fs.writeFileSync(file, JSON.stringify(entries.map((r) => ({ ...r, reused: true, ...(owesSuite && { wholeSuiteOwed: true }) })), null, 2));
    console.log(`checks key ${key} reused from ${from}`);
    for (const r of entries) { console.log(`reused ${r.name} (${r.command})`); slow(r); }
  };
  if (flag === '--reuse' && key) {
    if (reusable(prev, list, { key, head, tree, execution, root })) return reuse(prev, prev[0].step);
    // A fix's post-fix result is full checks for that committed fix: a later gate may reuse it at the same clean commit
    // (DH-55). Anything partial, failed, corrupt or unprovable declines reuse and the checks run below.
    const post = step === 'post-fix' ? null : latestPostFix(outDir, list, { key, head, tree, execution, root });
    if (post) return reuse(post, 'post-fix');
    // With an afterFix tier the final gate accepts the first verify's or the newest fix's passing afterFix result for this exact
    // commit in place of the full tier, and marks the whole suite as owed to the lane check, which runs it on the integrated head
    // before anything lands (DH-931, DH-969). The marked entries are no full-tier result: no full-tier gate, no host reuse and no landing takes them for one.
    const afterFix = step === 'final-gate' && tiers?.afterFix ? Object.entries(tiers.afterFix) : null;
    const match = afterFix && { key: checkKey(tree, checkKeyConfig(tiers, 'verify'), release), head, tree, execution, root };
    const owed = afterFix && (reusable(prev, afterFix, match) ? prev : latestPostFix(outDir, afterFix, match));
    if (owed) {
      fs.writeFileSync(file, JSON.stringify(owed.map((r) => ({ ...r, wholeSuiteOwed: true })), null, 2));
      console.log(`checks key ${owed[0].key} accepted from ${owed[0].step} (afterFix tier): the whole suite is owed to the lane check`);
      for (const r of owed) { console.log(`accepted ${r.name} (${r.command})`); slow(r); }
      return;
    }
  }
  console.log(`checks key ${key ?? 'none'}`);
  // Time budgets only report; they never change an exit code or the key. test-budget.json is not in the key.
  console.log(`check limit ${seconds} s`);
  const timed = on(budget.fileSeconds);
  const reporter = pathToFileURL(path.join(import.meta.dirname, 'file-times.mjs')).href;
  const flags = `--test-reporter=spec --test-reporter-destination=stdout --test-reporter=${reporter} --test-reporter-destination=stdout`;
  // Disk writes (DH-1244): independent of the file budget; only Linux has the per-process counter the preload reads.
  const writeBudget = budget.fileWriteMB;
  const measuring = on(writeBudget) && writes.counterSupported(process.platform);
  const preload = path.join(import.meta.dirname, 'test-writes.cjs');
  const options = [process.env.NODE_OPTIONS, timed && flags, measuring && `--require=${/\s/.test(preload) ? `"${preload}"` : preload}`].filter(Boolean).join(' ');
  const env = { ...process.env, ...((timed || measuring) && { NODE_OPTIONS: options }) };
  // The afterFix commands learn where the run's last whole-suite pass was, so they run what changed since (DH-931); else the run's
  // last passing changed-tier head, else the newest merged integration commit or the claim baseline (DH-969, DH-1239). They also
  // learn the tree whose quick tier already passed (DH-1239); each is unset when it cannot be proven, and no inherited value is
  // evidence. HB_FULL_PASS_HEAD keeps its whole-suite meaning and still takes precedence. HB_NO_FAILED_CHECK=1 lets them leave slow
  // tests to the landing (DH-2846).
  delete env.HB_NO_FAILED_CHECK;
  if (step === 'post-fix' || step === 'verify') {
    delete env.HB_FULL_PASS_HEAD;
    delete env.HB_CHANGED_BASE;
    delete env.HB_QUICK_PASS_TREE;
    const full = tiers?.afterFix ? fullPassHead(root, tiers, release) : null;
    const passing = tiers?.afterFix && !full ? afterFixPassHead(root, tiers, release, execution) : null;
    const claim = tiers?.afterFix && !full && !passing ? claimBase(root) : null;
    const quick = tiers?.afterFix ? quickPassTree(root, tiers, release) : null;
    if (full) env.HB_FULL_PASS_HEAD = full;
    if (passing) env.HB_CHANGED_BASE = passing;
    if (claim) env.HB_CHANGED_BASE = claim;
    if (quick && tree === quick) env.HB_QUICK_PASS_TREE = quick;
    if (tiers?.afterFix && noFailedCheck(root)) env.HB_NO_FAILED_CHECK = '1';
  }
  const results = [];
  // The stop check starts its quick and verify phases itself; the workflow's own verify node uses the same step name.
  const phase = step === 'implement' ? 'stop-quick' : step === 'verify' && process.env.HB_CHECK_CALLER === 'stop' ? 'stop-verify' : step ?? 'required-check';
  const stopHandlers = stoppable();
  // DH-1576: each record of this step carries the successful setup's proof, so integration can trust it with the record.
  let setupProof = null;
  if (checkSetup) {
    const t = performance.now();
    const res = await runCheck('check-setup', checkSetup, process.env, seconds);
    const log = path.join(outDir, 'check-setup.log');
    const text = `${res.stdout ?? ''}${res.stderr ?? ''}`;
    fs.writeFileSync(log, text);
    const record = JSON.stringify({ command: checkSetup, exitCode: res.status, timedOut: res.timedOut, durationMs: Math.round(performance.now() - t), log, lfs: res.status === 0 ? workspaceLfs(process.cwd()) : null }, null, 2);
    fs.writeFileSync(path.join(outDir, 'check-setup.json'), record);
    if (res.status !== 0) {
      console.log(`FAIL setup (${checkSetup.join(' ')})\n${text.slice(-2000)}`);
      stopHandlers();
      if (activePostFixAttempt) finishFailedSetup(activePostFixAttempt, record, text);
      process.exit(1);
    }
    if (!res.timedOut) setupProof = { command: checkSetup, exitCode: 0, timedOut: false, log, outputSha256: sha256(fs.readFileSync(log)) };
  }
  for (const [name, command] of list) {
    // Every check shares the machine-wide heavy-check limit, the quick-tier implement check too (DH-636, DH-1241); only
    // that quick check is short (DH-1667).
    const slot = await admitHeavyCheck(root, !!tiers && step === 'implement', 'build');
    const load = loadAverage();
    // DH-2304: who else held slots and how many test runs the machine had at admission; diagnostic, so a throw records null.
    let machine = null;
    try { machine = machineSnapshot({ env: process.env, project: process.cwd() }); } catch { /* diagnostic only */ }
    const t = performance.now();
    const testFile = tiers && step !== 'implement' ? path.resolve(outDir, `test-results-${sha256(name).slice(0, 16)}.json`) : null;
    if (testFile) clearResults(testFile);
    // A marker or runner context inherited from an outer test file would hide the check's own test files from the preload.
    const writesFile = measuring ? path.resolve(outDir, `test-writes-${sha256(name).slice(0, 16)}.jsonl`) : null;
    if (writesFile) fs.rmSync(writesFile, { force: true });
    const checkEnv = { ...env, ...(testFile && { HB_TEST_RESULTS: testFile }), ...(writesFile && { HB_TEST_WRITES: writesFile }) };
    if (writesFile) { delete checkEnv.HB_TEST_FILE; delete checkEnv.NODE_TEST_CONTEXT; }
    const recorded = await runRecorded(name, command, checkEnv, seconds, path.join(outDir, 'check-' + name + '.log'), { slot, quiet: quietLimit(name), started: t, exclusive: true, stopAware: true });
    if (!recorded) return;
    const { res, durationMs, log, text } = recorded;
    // Read only the lines of the reporter the gate added; the last line for a path is the gate's own.
    const fileMs = {};
    if (timed) for (const m of text.matchAll(/^# hb-test-file (\d+) (.+)$/gm)) fileMs[m[2]] = Number(m[1]);
    const slowCheck = on(budget.suiteSeconds) && durationMs > budget.suiteSeconds * 1000;
    const slowFiles = on(budget.fileSeconds) ? Object.entries(fileMs).filter(([, ms]) => ms > budget.fileSeconds * 1000).sort((a, b) => b[1] - a[1]).map(([file, ms]) => ({ file, ms })) : [];
    let writeFields = {};
    try {
      const lines = writesFile && fs.existsSync(writesFile) ? fs.readFileSync(writesFile, 'utf8').split('\n').filter(Boolean) : [];
      writeFields = writes.writeReport(process.platform, writeBudget, res.writeBytes, lines, process.cwd());
    } catch { /* reporting must not affect the check */ }
    let detail = null;
    try { if (res.status !== 0) detail = failureDetail(text, env); } catch { /* reporting must not affect the check */ }
    let stop = null;
    try {
      stop = cannotStart(res, text, env, passed.has(command));
      if (res.status === 0 && !passed.has(command)) { passed.add(command); writeJson(path.join(root, PASSED_FILE), [...passed]); }
    } catch { /* reporting must not affect the check */ }
    const executionId = randomUUID();
    const r = { name, command, exitCode: res.status, log, head, tree, key, step, executionId, reused: false, ...(owesSuite && res.status === 0 && { wholeSuiteOwed: true }), execution, ...(setupProof && { setup: setupProof }), durationMs, loadAverage: load, ...(detail && { failureDetail: detail }), ...(stop && { cannotStart: stop.cause }), ...(Object.keys(fileMs).length && { fileMs }), slowCheck, slowFiles, ...writeFields };
    // A slow result keeps the budget it was judged against, so a reused result prints the same lines.
    const slowWrites = writeFields.slowWriteFiles?.length > 0;
    if (slowCheck || slowFiles.length || slowWrites) r.testBudget = { suiteSeconds: budget.suiteSeconds ?? null, fileSeconds: budget.fileSeconds ?? null, ...(slowWrites && { fileWriteMB: writeBudget }) };
    if (res.timedOut) Object.assign(r, { timedOut: true, reason: res.quiet ? stoodStill(res.quiet) : `timed out after ${seconds} s`, ...(res.quiet && { quiet: res.quiet }) });
    if (testFile) {
      r.testResults = testFile;
      r.testEvidenceAvailable = testResults(testFile) !== null && !res.timedOut && res.status !== null;
      if (!r.testEvidenceAvailable) console.log(`test evidence unavailable for ${name}: missing, invalid or timed out results`);
    }
    results.push(r);
    const ids = testFile ? testResults(testFile)?.map((x) => x.id) : null, sub = testFile ? sidecarSubtotals(durationsOf(testFile)) : {};
    const wait = admissionOf(slot);
    retainTiming(root, { id: executionId, kind: 'check', run: process.env.WORKFLOW_ID ?? null, phase, tier: tiers ? tierOf(tiers, step) : 'full', check: name, durationMs, exitCode: res.status, timedOut: !!res.timedOut,
      ...(owesSuite && res.status === 0 && { owesSuite: true }), ...(wait && { wait }), machine, ...(Object.keys(fileMs).length && { files: fileMs }), ...(Object.keys(sub).length && { sub }), ...(ids && { ids: ids.slice(0, MAX_TIMED_IDS) }) });
    console.log(`${res.status === 0 ? 'pass' : 'FAIL'} ${name} (${command})`);
    slow(r);
    if (res.status !== 0) console.log(text.replace(/^# hb-test-file .*\r?\n?/gm, '').slice(-2000));
    if (res.quiet) console.log(stoodStillSeen(res.quiet));
    // The remaining checks would meet the same cause, and a rerun to classify the failure would too.
    if (stop) { blockedBy = { step, check: name, ...stop, head, tree, log }; break; }
  }
  if (tiers && step !== 'implement' && !blockedBy && results.some((r) => r.exitCode !== 0)) {
    // The evidence folder is the step's own under the run: post-fix/<n> for a fix round, else the step name.
    const folder = step === 'post-fix' ? path.relative(root, outDir).split(path.sep).join('/') : step ?? 'required-check';
    await classify(root, tiers, results, seconds, env, (failures) => baselineEvidence(root, tiers, release, seconds, process.env, checkSetup, failures), { folder, owesSuite });
  }
  stopHandlers();
  fs.writeFileSync(file, JSON.stringify(results, null, 2));
  // The stop check's quick pass is recorded apart from checks.json, which implementComplete deletes before verify (DH-1239).
  if (step === 'implement' && tiers?.quick) {
    if (key && results.length === list.length && results.every((r) => r.exitCode === 0 && !r.timedOut)) writeJson(path.join(root, QUICK_PASS_FILE), results);
    else fs.rmSync(path.join(root, QUICK_PASS_FILE), { force: true });
  }
  if (blockedBy) {
    writeJson(path.join(root, BLOCKED_FILE), blockedBy);
    die(`${blockedText(blockedBy)}. This is not a result about the change: fix the cause, then continue the run or start it again`);
  }
  if (step !== 'implement' && step !== 'post-fix' && results.some((r) => r.exitCode !== 0)) {
    try { writeJson(path.join(root, 'failure-source.json'), { step: step ?? 'required-check', file: 'checks.json' }); } catch { /* reporting must not affect the check */ }
  }
  if (!list.length) die(noCheckSet(root, `set checks in ${manifestName(process.cwd())}`));
  if (results.some((r) => !Number.isInteger(r.exitCode)) || (step !== 'post-fix' && results.some((r) => r.exitCode !== 0))) process.exit(1);
}

// The rule an honest build follows; the three violation messages below carry it.
const DURING = 'While the run is going, work only from the claim baseline; do not merge, rebase, pull or cherry-pick another branch into the task branch; the coordinator integrates afterwards.';

// The run's start commit: the baseline in its provenance.json, which must name a commit of this repository. A run
// that names none is refused, because nothing else says where its own work begins.
function startCommit(outDir) {
  const file = path.join(outDir, 'provenance.json');
  const fail = (reason) => die(`cannot read the run's start commit from ${file}: ${reason}`);
  if (!fs.existsSync(file)) fail('missing');
  let baseline;
  try { baseline = readJson(file).baseline; } catch (e) { fail(`unreadable: ${e.message}`); }
  if (baseline === undefined || baseline === null) fail('missing');
  if (typeof baseline !== 'string' || !/^[0-9a-f]{40}$/.test(baseline)) fail('not a 40-character hex value');
  const type = spawnHidden('git', ['cat-file', '-t', baseline], { encoding: 'utf8' });
  if (type.status !== 0 || type.stdout.trim() !== 'commit') fail('not a commit in this repository');
  return baseline;
}

const diagnostic = (outDir) => { try { return readJson(path.join(outDir, 'implement-diagnostic.json')); } catch { return {}; } };
// implement-complete wrote a blocked diagnostic: the implement loop ends, and implement-result fails the run.
const blocked = (outDir) => diagnostic(outDir).blocked === true;

// The coordinator stop the stop check is waiting on, in the one file every reader uses: the decision node's output, the
// final gate's judgement and the --resume judgement all read it, so they cannot disagree about the pending items.
const STOP_FILE = 'implement-stop.json';
function pendingStop(outDir) {
  try {
    const stop = readJson(path.join(outDir, STOP_FILE));
    if (Array.isArray(stop?.coordinatorItems) && Array.isArray(stop?.remaining)) return stop;
  } catch { /* no stop is pending */ }
  return null;
}

// The items of the pending stop, or none. A stop with no items is no decision to ask for.
const stopItems = (outDir) => pendingStop(outDir)?.coordinatorItems.filter((x) => typeof x === 'string' && x.trim()) ?? [];

// verify starts after implement-result whatever happened (its conditional ancestor needs all_done); a failed implement
// leaves the checks unspent rather than running them on work the run will not deliver.
function implementPassed(outDir) {
  if (diagnostic(outDir).ok !== true) die(`implement did not pass: ${diagnostic(outDir).message ?? 'status was not evaluated'}`);
}

// The decision node's output. Archon splices it into the wait's attention text, and its literal `none` is what the wait's
// `when:` compares against, so the run pauses only when the stop check really left a coordinator item.
function implementDecision(outDir) {
  const items = stopItems(outDir);
  if (!items.length) return console.log('none');
  console.log(`Coordinator decision needed for run ${process.env.WORKFLOW_ID ?? '(unknown run)'}:`);
  for (const item of items) console.log(`- ${item}`);
}

// A rerun whose branch already holds the task's work: the batch baseline the run message names (provenance.json
// keeps the message as task), used only when the implementer reported the work complete.
function batchBaseline(outDir) {
  if (diagnostic(outDir).ok !== true && diagnostic(outDir).completeReport !== true) return null;
  let task;
  try { task = fullMessage(readJson(path.join(outDir, 'provenance.json')).task, outDir); } catch { return null; }
  const m = typeof task === 'string' && task.match(/^Batch baseline: ([0-9a-f]{40})$/m);
  return m && spawnHidden('git', ['merge-base', '--is-ancestor', m[1], 'HEAD'], { encoding: 'utf8' }).status === 0 ? m[1] : null;
}

// A run's own answer line in its run-input.json; the run id is the artifacts folder's name. Unreadable counts as no.
function answeredRun(outDir) {
  const prefix = `Coordinator answer for run ${path.basename(path.resolve(outDir))}:`;
  try { return readJson(path.join(outDir, 'run-input.json')).some((x) => typeof x === 'string' && x.startsWith(prefix)); } catch { return false; }
}

// A build may only add its own work on the run's start commit, the claim baseline. The start commit comes from the
// run's own provenance.json, not from origin: an implementer's push moves origin's task branch, and must not fail
// this check. hb run sets HB_INTEGRATION_BRANCH from the task's integration field (main when empty); a node never sets it.
// When it is unset in a run answered with hb run --answer (its run-input.json holds that run's answer line), another
// process continued the run, most likely an Archon console in its own environment (DH-2263); the gate never reads the
// branch from elsewhere, since that environment also lacks the run's other settings.
function commits(outDir) {
  if (!outDir) die('usage: commits <run artifacts folder>');
  if (blocked(outDir)) return console.log('commits passed through: implement needs a coordinator decision');
  const start = startCommit(outDir);
  const short = start.slice(0, 7);
  const git = (...a) => spawnHidden('git', ['rev-list', ...a], { encoding: 'utf8' });
  const ancestor = spawnHidden('git', ['merge-base', '--is-ancestor', start, 'HEAD'], { encoding: 'utf8' });
  if (ancestor.status === 1) die(`the run's start commit ${short} is no longer on this branch: the branch was reset or rewritten during the run. Keep the run's commits on top of that commit. ${DURING}`);
  if (ancestor.status !== 0) die(`cannot compare this branch with ${short}: ${ancestor.stderr.trim()}`);
  // A checkpoint the host made from a stopped run's uncommitted edits is unfinished work and is the host's commit, not
  // the run's: it is never counted, here or below (DH-656), so a run whose only commit is a checkpoint has no commit.
  const NOT_CHECKPOINT = ['--invert-grep', '--grep=^hb checkpoint:'];
  const res = git('--count', ...NOT_CHECKPOINT, `${start}..HEAD`);
  if (res.status !== 0) die(`cannot compare with ${short}: ${res.stderr.trim()}`);
  const count = res.stdout.trim();
  const batch = Number(count) === 0 && batchBaseline(outDir);
  if (Number(count) === 0 && !batch) die(`no commits on this branch since the run started at ${short}`);
  const integration = (process.env.HB_INTEGRATION_BRANCH ?? '').trim();
  if (!integration && answeredRun(outDir)) die(`HB_INTEGRATION_BRANCH is not set, but this run was answered with hb run --answer and later ran without it. hb run --answer, --resume and --adopt give it to the Archon process they start, so another process continued the run: most likely an Archon console (hb ui or hb serve) live in the run's Archon home, which runs it in its own environment. End that console and start a fresh run: hb run hornbook-task --task <ID> --as <claimant>`);
  if (!integration) die("HB_INTEGRATION_BRANCH is not set: start the run through hb run hornbook-task --task <ID> --as <actor>, or set it to the task's integration branch");
  const ref = routeRefs() ? routeRef(integration) : `origin/${integration}`;
  if (routeRefs() && spawnHidden('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { encoding: 'utf8' }).status !== 0) {
    die(`cannot resolve ${ref}, the integration branch ${JSON.stringify(integration)} on the run's private workflow route. Push that exact branch to the workflow remote under existing authority, or correct the task's integration field through its PO (hb task scope-change <ID> --reason <reason> --regrill --as <po-or-delegate>), then retry the task run as its claimant.`);
  }
  if (spawnHidden('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { encoding: 'utf8' }).status !== 0) {
    die(`cannot resolve ${ref}: this local ref is unavailable. Branch (literal JSON data): ${JSON.stringify(integration)}. Fetch refspec (literal JSON data): ${JSON.stringify(`refs/heads/${integration}:refs/remotes/origin/${integration}`)}. If the branch exists remotely, fetch that exact refspec from origin to populate the missing tracking ref, including in single-branch clones. If it exists only locally, push that exact branch under existing authority. If the task's target is wrong, its PO or recorded delegate runs hb task scope-change <ID> --reason <reason> --regrill --as <po-or-delegate>, then edit the integration field in the task file and save: hb task save <ID> --as <po-or-delegate>. Re-groom: hb run hornbook-groom --task <ID> --as <coordinator-or-po>; while a current claim makes it applicable, its authorized coordinator or PO adds --claimed. Scope-change clears the counted claim. Wait for and check the groom, resolve its findings, then approve that exact new version: hb task ready <ID> --channel "<approval and where>" --as <po-or-delegate>. After this READY, the original claimant should claim again: hb task claim <ID> --as <original-claimant>. Existing claim rules preserve own commits and the original baseline of a branch with its own commits; a branch fully contained in the corrected integration may fast-forward and use that integration as its new baseline. Do not release unnecessarily. Then retry the task run as its claimant.`);
  }
  const list = (...a) => {
    const r = git(...a);
    if (r.status !== 0) die(`cannot read this branch against ${short}: ${r.stderr.trim()}`);
    return r.stdout.trim().split('\n').filter(Boolean);
  };
  const sha = (c) => c.slice(0, 7);
  if (batch) {
    // The run added nothing; the branch's own (non-merge) commits since the batch baseline are the work it reported.
    const own = list('--no-merges', ...NOT_CHECKPOINT, 'HEAD', '--not', batch, ref).length;
    if (!own) die(`no commits on this branch since the run started at ${short}, and none of its own since the batch baseline ${sha(batch)}`);
    return console.log(`no commit since the run started at ${short}; the implementer reported the work complete and the branch holds ${own} commit(s) of its own since the batch baseline ${sha(batch)}`);
  }
  // hornbook-conflict's one commit is the merge of the integration branch it was started for (DH-1360): HEAD's parents are
  // the start commit and a commit of that branch. Every other workflow refuses any merge below.
  let workflow = null;
  try { workflow = readJson(path.join(outDir, 'provenance.json')).workflow; } catch {}
  if (workflow === 'hornbook-conflict') {
    const parents = (list('--parents', '-n', '1', 'HEAD')[0] ?? '').split(' ').slice(1);
    const other = parents[1];
    const onRef = other && spawnHidden('git', ['merge-base', '--is-ancestor', other, ref], { encoding: 'utf8' }).status === 0;
    if (parents.length !== 2 || parents[0] !== start || !onRef) die(`hornbook-conflict commits exactly one merge of ${ref} on the run's start commit ${short}; HEAD has parents ${parents.map(sha).join(' ') || 'none'}`);
    return console.log(`merge of ${ref} (${sha(other)}) on the run's start commit ${short}`);
  }
  // A merge of the integration branch the coordinator made before hb run --answer is listed in answered-merges.json
  // (DH-1711). Each listed merge is checked again here; the commits it brought in are not the run's own.
  const answered = answeredMerges(outDir, ref, list);
  const merges = list('--merges', `${start}..HEAD`).filter((c) => !answered.includes(c));
  if (merges.length) die(`this branch holds merge commit ${sha(merges[0])} since ${short}: another branch's commit came into this branch. ${DURING}`);
  const ownRange = ['HEAD', '--not', start, ...answered.map((c) => `${c}^2`)];
  let own = count;
  if (answered.length) {
    own = list('--no-merges', ...NOT_CHECKPOINT, ...ownRange).length;
    if (!own) die(`this branch holds no commit of its own since the start commit ${short}: only the answered merge of ${ref}`);
  }
  const theirs = new Set(list(ref, '--not', start));
  const shared = list(...ownRange).find((c) => theirs.has(c));
  if (shared) die(`this branch holds another branch's commit ${sha(shared)} from ${ref} beyond ${short}. ${DURING}`);
  // A cherry-picked commit has a new hash, so reachability misses it; git cherry finds the same patch. The start
  // commit limits the comparison to the run's own commits, so a commit made before the run is not compared.
  const cherry = spawnHidden('git', ['cherry', '-v', ref, 'HEAD', start], { encoding: 'utf8' });
  if (cherry.status !== 0) die(`cannot compare this branch with ${ref}: ${cherry.stderr.trim()}`);
  // An empty commit (a rerun's "work already done" record) has no patch, and git cherry matches any two empty patches.
  const empty = (c) => {
    const r = spawnHidden('git', ['rev-parse', `${c}^{tree}`, `${c}^^{tree}`], { encoding: 'utf8' });
    const [tree, parent] = r.stdout.trim().split('\n');
    return r.status === 0 && tree === parent;
  };
  const copied = cherry.stdout.split('\n').find((l) => l.startsWith('- ') && !empty(l.split(/\s+/)[1]));
  if (copied) die(`this branch holds ${sha(copied.split(/\s+/)[1])}, whose patch is already on ${ref}. ${DURING}`);
  console.log(answered.length ? `${own} commit(s) of the run's own since the run started at ${short}, and ${answered.length} answered merge(s) of ${ref}` : `${count} commit(s) since the run started at ${short}`);
}

// The merges of the integration branch hb run --answer recorded in the run's artifacts (DH-1711), or [] when it recorded
// none. Each is checked again: two parents, the second the recorded one and on the integration ref.
function answeredMerges(outDir, ref, list) {
  const file = path.join(outDir, 'answered-merges.json');
  if (!fs.existsSync(file)) return [];
  let merges;
  try { merges = readJson(file).merges; } catch (e) { die(`cannot read ${file}: ${e.message}`); }
  const hex = (v) => typeof v === 'string' && /^[0-9a-f]{40}$/.test(v);
  if (!Array.isArray(merges) || !merges.every((m) => hex(m?.merge) && hex(m?.theirs))) die(`${file} does not have the shape { "merges": [{ "merge": "<40-hex>", "theirs": "<40-hex>" }] }`);
  for (const { merge, theirs } of merges) {
    const parents = (list('--parents', '-n', '1', merge)[0] ?? '').split(' ').slice(1);
    const onRef = parents.length === 2 && parents[1] === theirs && spawnHidden('git', ['merge-base', '--is-ancestor', theirs, ref], { encoding: 'utf8' }).status === 0;
    if (!onRef) die(`this branch holds merge commit ${merge.slice(0, 7)}, listed in ${file}, but it is not a merge of ${ref}. ${DURING}`);
  }
  return merges.map((m) => m.merge);
}

function taskCriteria(task) {
  if (typeof task !== 'string') throw new Error('missing claimed task');
  const identities = [...task.matchAll(/^Backlog task ([A-Za-z][A-Za-z0-9_-]*-\d+) \(version ([0-9a-f]{12})\): .+$/gm)];
  const sections = [...task.matchAll(/^Acceptance criteria:\n([\s\S]*?)(?=\n\nDefinition of done:\n)/gm)];
  if ((task.match(/^Backlog task /gm) ?? []).length !== 1 || (task.match(/^Acceptance criteria:$/gm) ?? []).length !== 1 || (task.match(/^Definition of done:$/gm) ?? []).length !== 1 || identities.length !== 1 || sections.length !== 1) throw new Error('missing or ambiguous task identity, version or criteria');
  const lines = sections[0][1].split('\n');
  const criteria = [];
  for (const line of lines) {
    const match = line.match(/^(\d+)\. (\S.*)$/);
    if (match) {
      if (Number(match[1]) !== criteria.length + 1) throw new Error('invalid or ambiguous numbered criteria');
      criteria.push({ number: Number(match[1]), text: match[2] });
    } else if (criteria.length && !/^\d+[.)]/.test(line)) criteria.at(-1).text += `\n${line}`;
    else throw new Error('invalid or ambiguous numbered criteria');
  }
  if (!criteria.length) throw new Error('missing criteria');
  return { id: identities[0][1], version: identities[0][2], criteria };
}

// With `commit` (hornbook-conflict on a branch one release behind, DH-1701) the release, identity and workflow come from that
// commit, recorded as integrationHead; the baseline and branch stay the worktree's.
function provenance(outDir, runId, workflow, task, commit) {
  const git = (...a) => spawnHidden('git', a, { encoding: 'utf8' }).stdout.trim();
  const t = commit ? commitFiles(commit) : WORKTREE;
  const identity = t.json(`${SHARED}/identity.json`);
  const active = t.json(`${t.state}/active.json`);
  if (active.release !== identity.release || active.lockFingerprint !== identity.lockFingerprint) die('active release does not match workflow identity');
  // The effort the run started with and its source, as hb's launch names it (DH-2274); no value is a launch hb did not
  // make, which runs at the release level. A garbled value is refused before anything is written.
  const runEffort = process.env.HB_RUN_EFFORT;
  const effort = runEffort === undefined || runEffort === '' ? [null, identity.effort, 'manifest']
    : runEffort.match(/^([a-z]+) \((task \S+|profile [a-z][a-z0-9-]*|manifest|economy)\)$/) ?? die(`HB_RUN_EFFORT is not "<level> (<source>)": ${JSON.stringify(runEffort)}`);
  const originalTask = task;
  let snapshot;
  // With a file route the message here is the short pointer; the checks below read the full message it names.
  task = fullMessage(task);
  // The provider profile line hb writes for a profiled launch (DH-1170): the id and the compiled variant digest, echoed
  // here so the run's own provenance carries the choice it settled against.
  const profile = task.match(/^Provider profile: ([a-z][a-z0-9-]*) ([0-9a-f]{64})$/m);
  // The line says in words what it carries ("none", or the number of notes before the encoded list); a run started by
  // an older hb carries the encoded list alone.
  const input = task.match(/\nRun input: (?:none|(?:\d+ notes?, encoded for the workflow steps: )?([A-Za-z0-9+/=]+))(?=\n\nClaim baseline: [^\n]+$|$)/);
  if (input && (workflow === 'hornbook-task' || workflow === 'hornbook-groom')) {
    try {
      const notes = input[1] === undefined ? [] : JSON.parse(Buffer.from(input[1], 'base64').toString('utf8'));
      if (!Array.isArray(notes) || notes.some((note) => typeof note !== 'string')) throw new Error('invalid run input');
      fs.writeFileSync(path.join(outDir, 'run-input.json'), JSON.stringify(notes, null, 2));
      task = task.slice(0, input.index) + task.slice(input.index + input[0].length);
    } catch (e) { die(`cannot read run input: ${e.message}`); }
  }
  if (!input && (workflow === 'hornbook-task' || workflow === 'hornbook-groom')) fs.writeFileSync(path.join(outDir, 'run-input.json'), '[]');
  if (workflow === 'hornbook-task') {
    try { snapshot = taskCriteria(task); } catch (e) { die(e.message); }
    const lines = task.split('\n').filter((line) => line.startsWith('Task context:'));
    if (lines.length) {
      try {
        if (lines.length !== 1) throw new Error('ambiguous task context reference');
        const match = lines[0].match(/^Task context: source (".*") \(SHA-256 ([0-9a-f]{64})\)\./);
        if (!match) throw new Error('invalid task context reference');
        const file = JSON.parse(match[1]);
        if (typeof file !== 'string' || !path.isAbsolute(file)) throw new Error('invalid task context path');
        const bytes = fs.readFileSync(file);
        if (sha256(bytes) !== match[2]) throw new Error('task context digest mismatch');
        const context = JSON.parse(bytes);
        if (context.id !== snapshot.id || typeof context.version !== 'string' || context.version.slice(0, 12) !== snapshot.version || context.derived?.version !== context.version) throw new Error('task context identity or version mismatch');
        fs.writeFileSync(path.join(outDir, 'task-context.json'), bytes);
      } catch (e) { die(`cannot retain task context: ${e.message}`); }
      // The task's protected references (DH-1636): only the consecutive lines hb wrote right after the task context
      // line, so a task-text line beginning `Reference:` is never read as one.
      const all = task.split('\n');
      const json = '"(?:[^"\\\\]|\\\\.)*"';
      const shape = new RegExp(`^Reference: source (${json}) \\(SHA-256 ([0-9a-f]{64})\\) as (${json})\\.`);
      for (let i = all.indexOf(lines[0]) + 1; all[i]?.startsWith('Reference: source "'); i++) {
        let file = all[i];
        try {
          const match = all[i].match(shape);
          if (!match) throw new Error('invalid reference line');
          file = JSON.parse(match[1]);
          const name = JSON.parse(match[3]);
          if (typeof name !== 'string' || ['', '.', '..'].includes(name) || /[/\\]/.test(name) || /^[A-Za-z]:/.test(name)) throw new Error(`the name ${JSON.stringify(name)} is not a bare file name`);
          if (!path.isAbsolute(file)) throw new Error('the source is not an absolute path');
          const bytes = fs.readFileSync(file);
          if (sha256(bytes) !== match[2]) throw new Error('its bytes changed since it was protected');
          fs.mkdirSync(path.join(outDir, 'references'), { recursive: true });
          fs.writeFileSync(path.join(outDir, 'references', name), bytes);
        } catch (e) { die(`cannot retain reference ${file}: ${e.code === 'ENOENT' ? 'the protected copy is missing' : e.message}; protect the file again with hb deliverables protect, or remove its entry from the task's references manifest.json`); }
      }
    }
  }
  const record = {
    ...(snapshot && { criteriaSnapshot: snapshot }),
    run: runId, workflow, task: originalTask, claimBaseline: workflow === 'hornbook-task' ? (task.match(/^Claim baseline: ([0-9a-f]{40})$/gm)?.length === 1 ? task.match(/^Claim baseline: ([0-9a-f]{40})$/m)[1] : null) : null, baseline: git('rev-parse', 'HEAD'), branch: git('branch', '--show-current'),
    release: identity.release, lockFingerprint: identity.lockFingerprint, builder: active.builder,
    workflowDigest: t.hash(`.archon/workflows/hornbook/${workflow}/${workflow}.yaml`),
    ...(t.commit && { integrationHead: t.commit }),
    ...(profile && { profile: { id: profile[1], variant: profile[2] } }),
    provider: identity.provider, requestedModel: identity.model, effort: effort[1], effortSource: effort[2], releaseEffort: identity.effort,
    node: process.version, startedAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(outDir, 'provenance.json'), JSON.stringify(record, null, 2));
  console.log(JSON.stringify({ release: record.release, baseline: record.baseline, ...(t.commit && { integrationHead: t.commit }) }));
}

const git = (...a) => spawnHidden('git', a, { encoding: 'utf8' });
// A git status that fails prints nothing, which must not read as a clean worktree (DH-358).
const notClean = () => { const st = git('status', '--porcelain'); return st.status !== 0 || Boolean((st.stdout ?? '').trim()); };
const stdin = () => fs.readFileSync(0, 'utf8');
const writeJson = (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`); };
// Only a blocker stops a groom round from settling; a should finding is advice and stays recorded (DH-726).
const BLOCKING = new Set(['blocker']);
// SIZE, SPLIT, GROWTH and SPLIT-FIXED are the gate's own findings; one a model writes with these ids is dropped.
const GATE_FINDINGS = new Set(['SIZE', 'SPLIT', 'GROWTH', 'SPLIT-FIXED']);
const notGate = (findings) => (findings ?? []).filter((f) => !GATE_FINDINGS.has(f.id));
const GRILLS = ['grill-structure', 'grill-risk'];
// The reviewers of round n: grill-structure alone on the combined grill route (DH-1280), else both, as in a round saved
// before the route existed.
const roundGrills = (outDir, n) => {
  try { if (readJson(path.join(outDir, 'rounds', String(n), 'grill-route.json')).route === 'combined') return ['grill-structure']; } catch { /* no route: the pair */ }
  return GRILLS;
};
// A saved finding needs an id and a severity the gate knows: an unknown severity would count as no finding at all.
function checkFindings(findings, who) {
  if (findings !== undefined && !Array.isArray(findings)) die(`${who}: findings is not a list`);
  const bad = (findings ?? []).find((f) => !f || typeof f.id !== 'string' || !f.id.trim() || !['blocker', 'should', 'nit'].includes(f.severity));
  if (bad) die(`${who}: finding ${JSON.stringify(bad?.id ?? null)} has severity ${JSON.stringify(bad?.severity ?? null)}; each finding needs an id and a severity of blocker, should or nit`);
  const odd = (findings ?? []).find((f) => f.kind !== undefined && !['defect', 'question'].includes(f.kind));
  if (odd) die(`${who}: finding ${JSON.stringify(odd.id)} has kind ${JSON.stringify(odd.kind)}; a kind is defect or question`);
}
// A question is a decision only the owner, PO or coordinator can make: it is saved as a should finding, never a blocker, so it
// never keeps a round open or becomes a listed earlier finding; the host carries it into Open Questions (DH-744).
const asQuestion = (f) => (f.kind === 'question' ? { ...f, severity: 'should' } : f);
// The round's question findings, from its synthesis once that is saved and from its reviewers before.
function writeQuestions(outDir, n) {
  const dir = path.join(outDir, 'rounds', String(n));
  const files = fs.existsSync(path.join(dir, 'synthesis.json')) ? ['synthesis.json'] : roundGrills(outDir, n).map((g) => `${g}.json`);
  const found = files.flatMap((f) => { try { return readJson(path.join(dir, f)).findings ?? []; } catch { return []; } }).filter((f) => f.kind === 'question');
  writeJson(path.join(dir, 'questions.json'), { round: n, questions: found.map(({ id, text }) => ({ id, text })) });
}
// A contradicted prerequisite or invariant becomes a blocker finding whose id comes from the criterion it checks, not
// from the round, so the same contradiction is the same finding in every round and run and can be named.
// The hash covers the criterion's number and its text, so "#2" and "#3" written alone stay two findings.
const observationId = (prefix, criterion) => {
  const [, number = '', text] = /^\s*(?:#(\d+))?\s*([^]*)$/.exec(criterion);
  return `${prefix}OBS-${sha256(`${number}:${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()}`).slice(0, 8)}`;
};

// The open list of round n (DH-684): every finding of earlier reviews that the ledger still asks a reviewer to recheck
// (carried.json) and every blocker and should finding of this run's earlier rounds, each with the full reference a
// reviewer names it by and the draft its citations point into. Every round shows all of them, also those found resolved
// in an earlier draft, because only a check of the current draft settles a finding.
// A should finding is listed so a reviewer can name it repaired and it leaves the advice list (DH-1719); a question is not.
const listable = (f) => ['blocker', 'should'].includes(f.severity) && f.kind !== 'question';
function openList(outDir, n, run) {
  let carried = [];
  try { carried = readJson(path.join(outDir, 'carried.json')).findings ?? []; } catch { /* nothing carried */ }
  const own = [];
  for (let k = 1; k < n; k++) {
    for (const g of GRILLS) {
      let saved;
      try { saved = readJson(path.join(outDir, 'rounds', String(k), `${g}.json`)); } catch { continue; }
      for (const f of saved.findings ?? []) {
        if (listable(f)) own.push({ ref: `run:${run}:${g}-r${k}#${f.id}`, id: f.id, severity: f.severity, text: f.text ?? '', version: saved.version, draft: `rounds/${k}/proposal.md` });
      }
    }
  }
  return [...carried.filter((f) => typeof f?.ref === 'string' && listable(f)), ...own];
}
// The list check-proposal saved for round n; an earlier saved round without one shows nothing.
const shownList = (outDir, n) => { try { return readJson(path.join(outDir, 'rounds', String(n), 'open.json')).findings ?? []; } catch { return []; } };
// The listed findings that no reviewer of round n named as resolved without reporting their id again: they stay open,
// so the round cannot settle and the next draft repairs them.
function stillOpen(outDir, n) {
  const saved = roundGrills(outDir, n).map((g) => { try { return readJson(path.join(outDir, 'rounds', String(n), `${g}.json`)); } catch { return null; } }).filter(Boolean);
  const named = (e) => saved.some((g) => (g.rechecked ?? []).includes(e.ref) && !(g.findings ?? []).some((f) => f.id === e.id));
  return shownList(outDir, n).filter((e) => BLOCKING.has(e.severity) && !named(e));
}
// Raw bytes, no line-ending conversion: the host compares this with the hash it computes from the same file.
const hash32 = (f) => sha256(fs.readFileSync(f)).slice(0, 32);

// A round save must come from the workflow's own bash node for that round; Archon sets both variables for every node.
function roundCall(node, raw) {
  const run = process.env.WORKFLOW_ID;
  if (!run) die('caller: WORKFLOW_ID is not set');
  if (!process.env.ARCHON_NODE_EXECUTION) die('caller: ARCHON_NODE_EXECUTION is not set');
  let caller;
  try { caller = JSON.parse(process.env.ARCHON_NODE_EXECUTION); } catch { die('caller: ARCHON_NODE_EXECUTION is not JSON'); }
  if (caller?.runId !== run) die(`caller: run ${caller?.runId} is not ${run}`);
  if (!/^[1-9]\d*$/.test(raw ?? '')) die(`round: ${raw ?? 'missing'} is not a positive integer`);
  const n = Number(raw);
  if (caller.path !== `${node}-r${n}`) die(`caller: node ${caller.path} is not ${node}-r${n}`);
  return n;
}

function currentRound(outDir, n) {
  const file = path.join(outDir, 'round/round.json');
  if (!fs.existsSync(file)) die(`round: no round/round.json for round ${n}`);
  const round = readJson(file);
  if (round.n !== n) die(`round: round/round.json is round ${round.n}, not ${n}`);
  return round;
}

// The run's own baseline, recorded by the provenance node; Archon has no variable for it.
function untouched(outDir) {
  const { baseline } = readJson(path.join(outDir, 'provenance.json'));
  const res = git('diff', '--quiet', baseline, 'HEAD', '--', 'backlog');
  if (res.status !== 0) die(`this run changed backlog/ since ${baseline}; the backlog is written only by the task script on the host`);
  console.log('backlog untouched');
}

const page = (n) => String(n).padStart(2, '0');
const SEVERITIES = new Set(['blocker', 'should', 'nit']);
const oneLine = (s) => String(s).replace(/\r?\n/g, '\\n');
const roundFile = (outDir, dir, n) => path.join(outDir, dir, `${page(n)}.json`);

// A coverage entry names the source receipt and finding ID apart, or as the exact joined `<receipt>#<finding>` whose
// part after # is the finding. Any other joined form is mismatched or ambiguous, so the review output is malformed.
function coverageProblem(c) {
  if (!c || typeof c.receipt !== 'string' || !c.receipt || typeof c.finding !== 'string' || !c.finding || !['resolved', 'unresolved'].includes(c.result)) return true;
  if (!c.receipt.includes('#')) return false;
  const parts = c.receipt.split('#');
  return parts.length !== 2 || !parts[0] || parts[1] !== c.finding;
}

// A receipt of round n is well formed when it names that round, carries the named string fields and, when asked,
// a known verdict and findings that each carry an id, a severity and text. Returns null or a reason.
function receiptProblem(data, n, { strings = ['head', 'tree'], verdict, findings = false } = {}) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return 'is not an object';
  if (data.n !== n) return `names round ${data.n}, not ${n}`;
  for (const k of strings) if (typeof data[k] !== 'string') return `has no string ${k}`;
  if (verdict && !verdict.includes(data.verdict)) return `says ${data.verdict}, not ${verdict.join(' or ')}`;
  if (!findings) return null;
  if (data.coverage !== undefined && (!Array.isArray(data.coverage) || data.coverage.some(coverageProblem))) return 'has malformed coverage';
  if (!Array.isArray(data.findings)) return 'has no findings array';
  for (const f of data.findings) {
    if (!f || typeof f !== 'object' || typeof f.id !== 'string' || !SEVERITIES.has(f.severity) || typeof f.text !== 'string') return 'has a malformed finding';
  }
  return null;
}

// A name that is not a full commit id is refused, so HEAD and other names cannot stand in for the reviewed commit.
function commitOf(head) {
  const res = git('rev-parse', '--verify', `${head}^{commit}`);
  return res.status === 0 && res.stdout.trim() === head ? head : null;
}

// The provenance message pins the artifact's bytes; legacy runs have no context reference.
function checkTaskContext(outDir) {
  const file = path.join(outDir, 'provenance.json');
  if (!fs.existsSync(file)) return;
  let provenance;
  try { provenance = readJson(file); } catch (e) { die(`cannot check task context provenance: ${e.message}`); }
  const lines = fullMessage(provenance.task, outDir).split('\n').filter((line) => line.startsWith('Task context:'));
  if (!lines.length) return;
  const match = lines.length === 1 && lines[0].match(/^Task context: source (".*") \(SHA-256 ([0-9a-f]{64})\)\./);
  if (!match) die('invalid task context reference in provenance');
  try {
    if (sha256(fs.readFileSync(path.join(outDir, 'task-context.json'))) !== match[2]) throw new Error('digest mismatch');
  } catch (e) { die(`cannot check task context artifact: ${e.message}`); }
}


function fastLaneContext(outDir) {
  const provenance = path.join(outDir, 'provenance.json');
  const pinned = fs.existsSync(provenance) && fullMessage(readJson(provenance).task, outDir).split('\n').some((line) => line.startsWith('Task context:'));
  const context = pinned ? readJson(path.join(outDir, 'task-context.json')) : null;
  return context?.derived?.fastLane?.selected ? context : null;
}

function head(outDir, raw) {
  checkTaskContext(outDir);
  const n = roundCall('review-head', raw);
  const file = roundFile(outDir, 'review-heads', n);
  if (fs.existsSync(file)) die(`round: review head ${n} is already saved`);
  writeJson(file, { n, head: git('rev-parse', 'HEAD').stdout.trim(), tree: git('rev-parse', 'HEAD^{tree}').stdout.trim() });
}

function saveReview(outDir, raw, contract = 'legacy') {
  const n = roundCall('save-review', raw);
  const file = (k) => roundFile(outDir, 'reviews', k);
  if (n > 1 && !fs.existsSync(file(n - 1))) die(`round: review ${n - 1} is not saved`);
  const headFile = roundFile(outDir, 'review-heads', n);
  if (!fs.existsSync(headFile)) die(`round: review head ${n} is not captured`);
  const captured = readJson(headFile);
  const problem = receiptProblem(captured, n);
  if (problem) die(`round: review-heads/${page(n)}.json ${problem}`);
  const now = git('rev-parse', 'HEAD').stdout.trim();
  const tree = git('rev-parse', 'HEAD^{tree}').stdout.trim();
  if (captured.head !== now || captured.tree !== tree) die(`round: review head ${n} was captured at ${captured.head}, but HEAD is ${now}`);
  const out = JSON.parse(stdin());
  let review;
  if (contract === 'legacy' && out.policy === undefined) {
    review = { n, head: now, tree, verdict: out.verdict, findings: out.findings ?? [], ...(out.coverage !== undefined && { coverage: out.coverage }) };
  } else {
    const strict = (x) => x && typeof x === 'object' && !Array.isArray(x) && Object.keys(x).sort().join(',') === 'id,text' && typeof x.id === 'string' && x.id.trim() && typeof x.text === 'string' && x.text.trim();
    // DH-2864: the answers per criterion are saved as given and decide nothing, so no shape of them is refused.
    const { criteria, ...form } = out;
    if (contract !== 'defects-only-v1' || out.policy !== contract || Object.keys(form).sort().join(',') !== 'advice,blockers,coverage,policy' || !Array.isArray(out.blockers) || !Array.isArray(out.advice) || !Array.isArray(out.coverage) || !out.blockers.every(strict) || !out.advice.every(strict) || new Set([...out.blockers, ...out.advice].map((f) => f.id)).size !== out.blockers.length + out.advice.length) die('round: invalid defects-only-v1 review output');
    review = { n, head: now, tree, policy: out.policy, verdict: out.blockers.length ? 'changes' : 'approve', findings: out.blockers.map((f) => ({ ...f, severity: 'blocker' })), advice: out.advice, coverage: out.coverage, ...(criteria !== undefined && { criteria }) };
  }
  const bad = receiptProblem(review, n, { verdict: ['approve', 'changes'], findings: true });
  if (bad) die(`round: the review output ${bad}`);
  if (fs.existsSync(file(n))) {
    const saved = readJson(file(n));
    if (n < 2 || JSON.stringify(saved) !== JSON.stringify(review)) die(`round: review ${n} is already saved with different evidence`);
    if (!fs.existsSync(postFixAttemptFile(outDir, n - 1))) die(`round: review ${n} is already saved`);
    replayPostFix(outDir, n - 1);
    return console.log(`review ${n}: reusing the identical saved review`);
  }
  writeJson(file(n), review);
  console.log(`review ${n}: ${review.verdict}, ${review.findings.length} finding(s)`);
  // The ledger is context for the next review and fix, never a gate: a ledger that cannot be written stops nothing.
  try {
    for (const e of findingsLedger(outDir, n)) console.log(`finding ${oneLine(e.id)} is open again in round ${n}: round ${e.closed} closed it as ${e.was}. A finding that comes back needs the commit that broke it again, or a coordinator decision; see findings-ledger.json`);
  } catch (e) { console.log(`findings ledger not written: ${e.message}`); }
}

// The findings ledger (DH-298): every finding of every saved round with its state now, derived again at each save from
// the saved reviews and the fixes' declined files, so the next review and fix read one list and a finding that was
// closed cannot come back unnoticed. A finding keeps the id its review gave it; one that an open finding's next review
// no longer raises is closed, as declined when the fix before that review declined it with a reason, else as resolved.
// Returns the findings that round n raised again after an earlier round had closed them.
function findingsLedger(outDir, n) {
  const ledger = new Map();
  const back = [];
  for (let k = 1; k <= n; k++) {
    const findings = readJson(roundFile(outDir, 'reviews', k)).findings;
    const raised = new Set(findings.map((f) => f.id));
    let reasons = new Map();
    try { reasons = new Map(readJson(roundFile(outDir, 'declined', k - 1)).map((d) => [d.id, d.reason])); } catch { /* the fix before this round declined nothing */ }
    for (const e of ledger.values()) {
      if (e.status !== 'open' || raised.has(e.id)) continue;
      Object.assign(e, { status: reasons.has(e.id) ? 'declined' : 'resolved', closed: k, ...(reasons.has(e.id) && { reason: reasons.get(e.id) }) });
    }
    for (const f of findings) {
      const e = ledger.get(f.id);
      if (!e) { ledger.set(f.id, { id: f.id, severity: f.severity, text: f.text, status: 'open', rounds: [k] }); continue; }
      if (e.status !== 'open') {
        if (k === n) back.push({ id: e.id, closed: e.closed, was: e.status });
        Object.assign(e, { status: 'open', reopened: k });
        delete e.closed;
      }
      e.rounds.push(k);
      e.text = f.text;
    }
  }
  writeJson(path.join(outDir, 'findings-ledger.json'), { round: n, findings: [...ledger.values()] });
  return back;
}

// Fails when this round's fix left HEAD where the review saw it; the findings and the summary stay in stderr's tail.
function fixed(outDir, raw) {
  const n = roundCall('fix-check', raw);
  const receipt = roundFile(outDir, 'fixes', n);
  const reviewFile = roundFile(outDir, 'reviews', n);
  if (!fs.existsSync(reviewFile)) die(`round: review ${n} is not saved`);
  let review;
  try { review = readJson(reviewFile); } catch (e) { die(`round: reviews/${page(n)}.json is not readable: ${e.message}`); }
  const problem = receiptProblem(review, n, { verdict: ['approve', 'changes'], findings: true });
  if (problem) die(`round: reviews/${page(n)}.json ${problem}`);
  if (!commitOf(review.head)) die(`round: reviews/${page(n)}.json head ${review.head} is not a commit`);
  if (fs.existsSync(receipt)) {
    replayPostFix(outDir, n);
    return console.log(`round ${n}: reusing the identical fix receipt`);
  }
  const now = git('rev-parse', 'HEAD').stdout.trim();
  // A fix may decline findings with a reason each (declined/NN.json); the next review checks the reasons.
  const declinedFile = path.join(outDir, 'declined', `${page(n)}.json`);
  let declined = [];
  try { declined = fs.existsSync(declinedFile) ? readJson(declinedFile) : []; } catch { die(`round ${n}: declined/${page(n)}.json is not readable JSON`); }
  const reasons = new Map((Array.isArray(declined) ? declined : []).filter((d) => d && typeof d.id === 'string' && typeof d.reason === 'string' && d.reason.trim()).map((d) => [d.id, d.reason]));
  if (now === review.head && review.findings.length && review.findings.every((f) => reasons.has(f.id))) {
    writeJson(receipt, { n, reviewed: review.head, head: now, tree: git('rev-parse', 'HEAD^{tree}').stdout.trim(), declined: [...reasons.keys()] });
    console.log(`round ${n}: fix declined ${reasons.size} finding(s) with reasons; HEAD unchanged`);
    return;
  }
  if (now === review.head) {
    for (const f of review.findings) console.error(`${oneLine(f.id)} ${f.severity}: ${oneLine(f.text)}`);
    die(`round ${n}: fix-r${n} committed nothing; HEAD is still ${review.head}; findings in reviews/${page(n)}.json`);
  }
  writeJson(receipt, { n, reviewed: review.head, head: now, tree: git('rev-parse', 'HEAD^{tree}').stdout.trim() });
  console.log(`round ${n}: fix moved HEAD from ${review.head} to ${now}`);
}

// Accept the original log name and the fresh names used when that path already exists.
function checkLogPath(dir, name, log) {
  const base = path.join(dir, `check-${name}.log`);
  return log === base || (typeof log === 'string' && log.startsWith(`${base}.`) &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(log.slice(base.length + 1)));
}


// Round-local retry evidence; the existing lock protocol serializes the same round.
function postFixAttemptContext(outDir, n, run, node) {
  const digest = (dir, k) => {
    const file = roundFile(outDir, dir, k);
    return fs.existsSync(file) ? sha256(fs.readFileSync(file)) : null;
  };
  const tiers = tierConfig();
  let budget = {};
  try { budget = readJson(SHARED + '/test-budget.json'); } catch {}
  return { n, run, node, fix: digest('fixes', n), review: digest('reviews', n), captured: digest('review-heads', n), declined: digest('declined', n),
    approval: node === 'save-review-r' + (n + 1) ? digest('reviews', n + 1) : null,
    approvalHead: node === 'save-review-r' + (n + 1) ? digest('review-heads', n + 1) : null,
    setup: fs.existsSync(SHARED + '/check-setup.json') ? readJson(SHARED + '/check-setup.json') : null,
    checks: sha256(JSON.stringify([checkKeyConfig(tiers, 'post-fix', selectedChecks(tiers, 'post-fix')),
      readJson(SHARED + '/identity.json').release, executionOf(checkLimit(budget))])) };
}
const postFixAttemptFile = (outDir, n) => path.join(outDir, 'post-fix', String(n), 'attempt.json');
const identityShape = (x) => Number.isInteger(x?.pid) && x.pid > 0 && (x.start === null || (Number.isSafeInteger(x.start) && x.start >= 0));
const knownIdentity = (x) => identityShape(x) && x.start !== null;
function savePostFixAttempt(file, value) {
  const temp = file + '.' + randomUUID() + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(value, null, 2));
  fs.renameSync(temp, file);
}
let activePostFixAttempt = null;
function postFixSupervisor(supervisor) {
  if (!activePostFixAttempt) return;
  const { file, value } = activePostFixAttempt;
  value.supervisor = supervisor;
  savePostFixAttempt(file, value); // Before the supervisor is told to start its check.
}
const setupFailureDigest = (attempt, record, log) => sha256(JSON.stringify(['setup-tree-v2', attempt, sha256(record), sha256(log)]));
function finishFailedSetup({ file, value, lock, me, exitedSetup }, record, text) {
  if (stopped || !exitedSetup || value.owner.start !== null || value.context.node !== 'save-review-r' + (value.context.n + 1)
    || !sameOwner(lockOwner(lock), me)) return;
  if (supervised) {
    if (exitedSetup.open || !knownIdentity(value.supervisor) || !identityGone(value.supervisor) || !groupGone(value.supervisor.pid)) return;
  } else {
    // A normal Windows exit can still leave children with closed pipes. What stood in the way only explains a later refusal.
    const setupLeft = windowsSetupLeft(exitedSetup);
    if (setupLeft) return savePostFixAttempt(file, { ...value, setupLeft });
  }
  // Publish under the lock. A crash before release leaves the unknown lock in place and prevents admission.
  savePostFixAttempt(file, { ...value, setupFailure: setupFailureDigest(value, record, text) });
  releaseLock(lock, me);
}
function postFixAttempt(outDir, n, replay = false) {
  const file = postFixAttemptFile(outDir, n);
  if (!fs.existsSync(file)) return null;
  try {
    const a = readJson(file), c = a?.context;
    let setup = null;
    const setupFile = path.join(outDir, 'post-fix', String(n), 'check-setup.json');
    if (fs.existsSync(setupFile)) {
      setup = readJson(setupFile);
      if (!c?.setup || !sameCommand(setup?.command, c.setup) || typeof setup.timedOut !== 'boolean'
        || !(setup.exitCode === null || (Number.isInteger(setup.exitCode) && setup.exitCode >= 0))
        || !Number.isFinite(setup.durationMs) || setup.durationMs < 0
        || setup.log !== path.join(outDir, 'post-fix', String(n), 'check-setup.log') || !logEvidence(setup.log)) throw new Error('malformed setup evidence');
    }
    const expected = c && postFixAttemptContext(outDir, n, c.run, c.node);
    const repairedSetup = a?.state === 'running' && !fs.existsSync(path.join(outDir, 'post-fix', String(n), 'checks.json'))
      && setup && setup.exitCode !== 0 && JSON.stringify({ ...c, setup: expected?.setup }) === JSON.stringify(expected);
    if (a?.version !== 1 || !identityShape(a.owner) || (a.supervisor !== null && !identityShape(a.supervisor)) || !['running', 'complete'].includes(a.state) || c?.n !== n || typeof c.run !== 'string'
      || !['fix-check-r' + n, 'save-review-r' + (n + 1)].includes(c.node)
      || (JSON.stringify(c) !== JSON.stringify(expected) && !repairedSetup)
      || (process.env.WORKFLOW_ID && process.env.WORKFLOW_ID !== c.run)) throw new Error('conflicting attempt context');
    const { setupFailure, ...prior } = a;
    if (setupFailure !== undefined && (!repairedSetup || setup.timedOut || !(setup.exitCode > 0)
      || !Array.isArray(expected.setup) || !expected.setup.length || !expected.setup.every((arg, i) => typeof arg === 'string' && (i > 0 || arg.trim()))
      || c.node !== 'save-review-r' + (n + 1) || a.owner.start !== null || supervised !== (a.supervisor !== null)
      || fs.existsSync(path.join(path.dirname(file), 'checks-not-applicable.json'))
      || ![file, setupFile, setup.log].every(name => fs.lstatSync(name).isFile())
      || setupFailure !== setupFailureDigest(prior, fs.readFileSync(setupFile), fs.readFileSync(setup.log)))) throw new Error('invalid setup failure proof');
    if (replay || a.state === 'running') {
      if ((!setupFailure && (!knownIdentity(a.owner) || !identityGone(a.owner)))
        || (a.supervisor !== null && (!knownIdentity(a.supervisor) || !identityGone(a.supervisor) || !groupGone(a.supervisor.pid)))) throw new Error('attempt owner or check tree is live or unknown' + (typeof a.setupLeft === 'string' ? '; ' + a.setupLeft : ''));
    }
    if (replay) {
      const fix = readJson(roundFile(outDir, 'fixes', n)), review = readJson(roundFile(outDir, 'reviews', n));
      const captured = readJson(roundFile(outDir, 'review-heads', n));
      if (receiptProblem(fix, n, { strings: ['reviewed', 'head', 'tree'] })
        || receiptProblem(review, n, { verdict: ['approve', 'changes'], findings: true })
        || receiptProblem(captured, n) || captured.head !== review.head || captured.tree !== review.tree
        || fix.reviewed !== review.head || !commitOf(review.head) || git('rev-parse', review.head + '^{tree}').stdout.trim() !== review.tree || !commitOf(fix.head)
        || git('rev-parse', fix.head + '^{tree}').stdout.trim() !== fix.tree
        || git('rev-parse', 'HEAD').stdout.trim() !== fix.head || notClean()) throw new Error('fix/review is not valid, clean and current');
      if (c.node === 'save-review-r' + (n + 1)) {
        const approval = readJson(roundFile(outDir, 'reviews', n + 1)), head = readJson(roundFile(outDir, 'review-heads', n + 1));
        if (receiptProblem(approval, n + 1, { verdict: ['approve'], findings: true }) || receiptProblem(head, n + 1)
          || approval.head !== fix.head || approval.tree !== fix.tree || head.head !== approval.head || head.tree !== approval.tree) throw new Error('approving review does not match the fix');
      }
    }
    return { ...a, file };
  } catch (e) { return { error: 'post-fix ' + n + ': cannot retry: ' + e.message }; }
}
function replayPostFix(outDir, n) {
  checkTaskContext(outDir);
  const a = postFixAttempt(outDir, n, true);
  if (!a || a.error) die(a?.error ?? 'post-fix ' + n + ': no proven interrupted attempt');
  const file = path.join(outDir, 'post-fix', String(n), 'checks.json');
  if (fs.existsSync(file)) {
    const state = postFixEvidence(outDir, n);
    if (state.error) die(state.error);
  } else if (a.state !== 'running') die('post-fix ' + n + ': complete attempt has no check evidence');
  return a;
}

// A fix's evidence must describe the committed tree and the current checks and release. Returns null when the round has
// no fix receipt; { pending } before checks start or for a proven ended interrupted attempt; an { error } object
// when its evidence is missing, malformed or does not describe that
// fix; else the entries and the fix receipt. The decision (die or a pass/fail route) is left to the caller.
function postFixEvidence(outDir, n) {
  const fixFile = roundFile(outDir, 'fixes', n);
  if (!fs.existsSync(fixFile)) return null;
  let fix, entries, config, release;
  const dir = path.join(outDir, 'post-fix', String(n));
  if (!fs.existsSync(dir)) return { pending: true };
  const attempt = postFixAttempt(outDir, n);
  if (attempt?.error) return attempt;
  // A declared `checks: none` release records the post-fix gate as not applicable instead of any check evidence. The
  // record is a run-written file, so it counts only with the release's own declaration, from the project state.
  let none = null;
  try { none = readJson(path.join(dir, 'checks-not-applicable.json')); } catch { /* no record */ }
  if (none) {
    const declaration = declaredNone(outDir);
    return declaration && none.state === 'not-applicable' && none.gate === 'post-fix'
      && none.declaration?.file === declaration.file && none.declaration?.line === declaration.line
      ? { notApplicable: true, dir }
      : { error: `post-fix ${n}: not-applicable evidence on a release that does not declare checks: none` };
  }
  if (!fs.existsSync(path.join(dir, 'checks.json'))) {
    if (attempt?.state === 'running') return { pending: true };
    return { error: `post-fix ${n}: missing or malformed evidence: no checks.json and no proven interrupted attempt` };
  }
  try {
    fix = readJson(fixFile);
    entries = readJson(path.join(dir, 'checks.json'));
    config = selectedChecks(tierConfig(), 'post-fix');
    release = readJson(`${SHARED}/identity.json`).release;
  } catch (e) { return { error: `post-fix ${n}: missing or malformed evidence: ${e.message}` }; }
  const problem = receiptProblem(fix, n, { strings: ['reviewed', 'head', 'tree'] });
  if (problem || !commitOf(fix.head) || git('rev-parse', `${fix.head}^{tree}`).stdout.trim() !== fix.tree) return { error: `post-fix ${n}: invalid fix receipt` };
  const list = Object.entries(config);
  const key = release && fix.tree ? sha256(JSON.stringify([fix.tree, checkKeyConfig(tierConfig(), 'post-fix', config), release])).slice(0, 32) : null;
  if (!key || !list.length || !Array.isArray(entries) || entries.length !== list.length ||
      entries.some((r, i) => !r || r.name !== list[i][0] || !sameCommand(r.command, list[i][1]) ||
        r.head !== fix.head || r.tree !== fix.tree || r.key !== key || !Number.isInteger(r.exitCode) ||
        !checkLogPath(dir, r.name, r.log) || !logEvidence(r.log))) {
    return { error: `post-fix ${n}: invalid check evidence` };
  }
  return { entries, fix, dir };
}

// The newest fix's post-fix result for the exact clean commit and execution contract a gate is about to check (DH-55).
// A partial, failed, corrupt or unprovable result is ignored here: without a match the gate runs the checks itself.
function latestPostFix(outDir, list, match) {
  const dir = path.join(outDir, 'post-fix');
  if (!fs.existsSync(dir)) return null;
  const rounds = fs.readdirSync(dir).filter((f) => /^\d+$/.test(f)).map(Number).sort((a, b) => b - a);
  for (const n of rounds) {
    const state = postFixEvidence(outDir, n);
    if (state?.entries && state.fix.head === match.head && state.fix.tree === match.tree && reusable(state.entries, list, match)) return state.entries;
  }
  return null;
}

// A fix's evidence must describe the committed tree and the current checks and release.
function postFix(outDir, n) {
  const state = postFixEvidence(outDir, n);
  if (state === null || state.pending) return null;
  if (state.error) die(state.error);
  return state.notApplicable ? true : state.entries.every((r) => r.exitCode === 0);
}

// Full checks for fix n on its clean committed head, with proven interrupted retries. The last allowed round's fix is never reviewed, so its
// checks run at once; an earlier fix's run in fix-route when the next review approves (the number is the workflow's).
async function postFixChecks(outDir, raw, last) {
  const n = roundCall('fix-check', raw);
  if (!/^[1-9]\d*$/.test(last ?? '')) die(`round: last round ${last ?? 'missing'} is not a positive integer`);
  if (n < Number(last)) return console.log(`post-fix ${n}: checks wait for the next review`);
  await runPostFix(outDir, n);
}

async function runPostFix(outDir, n) {
  const fix = readJson(roundFile(outDir, 'fixes', n));
  const now = git('rev-parse', 'HEAD').stdout.trim();
  const tree = git('rev-parse', 'HEAD^{tree}').stdout.trim();
  if (fix.head !== now || fix.tree !== tree || notClean()) die('post-fix ' + n + ': fix tree is not clean and current');
  const dir = path.join(outDir, 'post-fix', String(n)), lock = dir + '.lock';
  let attempt = postFixAttempt(outDir, n);
  if (attempt?.error) die(attempt.error);
  if (fs.existsSync(dir)) {
    const state = postFixEvidence(outDir, n);
    if (state?.error) die(state.error);
    if (state?.pending) attempt = replayPostFix(outDir, n);
  }
  const run = process.env.WORKFLOW_ID, caller = JSON.parse(process.env.ARCHON_NODE_EXECUTION);
  const context = postFixAttemptContext(outDir, n, run, caller.path);
  const me = { run, ...processIdentity(process.pid) };
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const owner = lockOwner(lock);
  if (!(fs.existsSync(lock) ? owner && attempt && sameOwner(owner, { run: attempt.context.run, ...attempt.owner }) && identityGone(owner) && takeOverLock(lock, owner, me) : publishLock(lock, me))) die('post-fix ' + n + ': attempt owner is live or unknown');
  try {
    // Admission may have waited behind another retry: only the current locked evidence can authorize a rerun.
    const held = postFixAttempt(outDir, n);
    const state = fs.existsSync(dir) ? postFixEvidence(outDir, n) : null;
    if (held?.error || state?.error || JSON.stringify(held) !== JSON.stringify(attempt)
      || JSON.stringify(postFixAttemptContext(outDir, n, run, caller.path)) !== JSON.stringify(context)
      || git('rev-parse', 'HEAD').stdout.trim() !== fix.head || git('rev-parse', 'HEAD^{tree}').stdout.trim() !== fix.tree || notClean()) {
      releaseLock(lock, me);
      die(held?.error ?? state?.error ?? 'post-fix ' + n + ': attempt or evidence changed while acquiring its lock');
    }
    if (state?.entries?.some(entry => entry.exitCode !== 0)) {
      releaseLock(lock, me);
      return; // Keep the complete failure on the normal fix route; it is not an interrupted attempt.
    }
    if (attempt?.state === 'running') fs.renameSync(dir, dir + '.interrupted-' + randomUUID());
    fs.mkdirSync(dir, { recursive: true });
    const value = { version: 1, state: 'running', context, owner: processIdentity(process.pid), supervisor: null };
    activePostFixAttempt = { file: postFixAttemptFile(outDir, n), value, lock, me };
    savePostFixAttempt(activePostFixAttempt.file, value);
    await checks(dir, 'post-fix');
    value.state = 'complete';
    savePostFixAttempt(activePostFixAttempt.file, value);
    postFix(outDir, n);
  } finally {
    activePostFixAttempt = null;
    releaseLock(lock, me);
  }
}

async function fixRoute(outDir, raw) {
  checkTaskContext(outDir);
  const n = Number(raw);
  const review = readJson(roundFile(outDir, 'reviews', n));
  // The node's stdout is the route word, so the checks' own output goes to stderr.
  if (n > 1 && review.verdict === 'approve' && postFixEvidence(outDir, n - 1)?.pending) {
    roundCall('save-review', raw);
    const log = console.log;
    console.log = console.error;
    try { await runPostFix(outDir, n - 1); } finally { console.log = log; }
  }
  const previous = n > 1 ? postFix(outDir, n - 1) : null;
  const context = fastLaneContext(outDir);
  if (context && ((n !== 1 && review.verdict === 'changes') || previous === false || review.head !== git('rev-parse', 'HEAD').stdout.trim())) die(`fast lane stopped by review, check failure or changed revision; use hb task fast-lane ${context.id} --full --as <coordinator-or-po>, then hb deliver ${context.id} for full route repair, re-review and fresh checks`);
  const route = review.verdict === 'changes' || previous === false ? 'fix' : 'skip';
  if (route === 'fix') await taskNotes(outDir);
  console.log(route);
}

// The run's own node states, for a gate that must name the step that actually failed. One bounded local CLI call through
// the Archon binary the run child environment carries (HB_ARCHON); it answers null when the run or binary is unknown,
// the call fails, or the answer holds no node list, so the caller keeps its receipt message and no run is refused for a
// read that failed.
function runNodes() {
  const run = process.env.WORKFLOW_ID, binary = process.env.HB_ARCHON;
  if (!run || !binary) return null;
  try {
    const r = spawnHidden(binary, ['workflow', 'get', run, '--verbose', '--json'], { encoding: 'utf8', timeout: 15000 });
    const nodes = JSON.parse(r.status === 0 ? r.stdout : '').nodes;
    return Array.isArray(nodes) ? nodes : null;
  } catch { return null; }
}
// The first of these nodes Archon records as failed with error text, as "<node> failed: <error>", the error on one line
// cut at 300 characters; null when none did or the states could not be read.
const failedNode = (nodes, ids) => {
  const n = (nodes ?? []).find((x) => ids.includes(x?.nodeId) && x.state === 'failed' && typeof x.error === 'string' && x.error.trim());
  return n ? `${n.nodeId} failed: ${n.error.replace(/\s+/g, ' ').trim().slice(0, 300)}` : null;
};

// The credits wordings of components/backlog/lib/provider-credits.mjs (DH-2421). A release copies this file apart from
// that library, so it keeps its own copy; test/provider-credits-stop.test.mjs keeps the two equal.
const CREDITS_WORDINGS = ['Credit balance is too low', 'Insufficient Balance', 'prepayment credits are depleted', 'You have no credits remaining', 'insufficient_quota'];
// A round cycle's stop_bash: a step of this run that failed with a credits wording fails the round check and the cycle,
// naming the step and only the recognised wording, so no later round starts on an empty account. It passes when the run's
// node states cannot be read.
function creditsStop() {
  for (const n of runNodes() ?? []) {
    const wording = n?.state === 'failed' && typeof n.error === 'string' ? CREDITS_WORDINGS.find((w) => n.error.includes(w)) : null;
    if (!wording) continue;
    console.log(`provider account has no credits at ${n.nodeId}: "${wording}"; add credits to the account or use another provider, then clear the route hold with hb run --clear-route-hold <route> --as <you>`);
    process.exitCode = 1;
    return;
  }
}

// Every round's evidence must agree, and a fix must have moved HEAD; an unreadable or malformed file fails closed.
function roundsOk(outDir) {
  const nums = (dir) => {
    const p = path.join(outDir, dir);
    return fs.existsSync(p) ? fs.readdirSync(p).filter((f) => /^\d{2,}\.json$/.test(f)).map((f) => Number(f.slice(0, f.indexOf('.')))) : [];
  };
  const reviews = nums('reviews');
  const max = Math.max(0, ...reviews, ...nums('review-heads'));
  const latest = Math.max(0, ...reviews);
  const now = git('rev-parse', 'HEAD').stdout.trim();
  // Read once, only when a round fails: the failed step's own error names the cause better than a missing receipt does.
  let nodes;
  const failRound = (n, review, reason) => {
    if (Array.isArray(review?.findings)) for (const f of review.findings) {
      if (f && typeof f.id === 'string' && SEVERITIES.has(f.severity) && typeof f.text === 'string') console.error(`${oneLine(f.id)} ${f.severity}: ${oneLine(f.text)}`);
    }
    if (nodes === undefined) nodes = runNodes();
    die(`round ${n} failed: ${failedNode(nodes, [`review-head-r${n}`, `review-r${n}`, `save-review-r${n}`, `fix-r${n}`, `fix-check-r${n}`]) ?? reason}`);
  };
  const read = (dir, n, opts, review, onOk) => {
    const rel = `${dir}/${page(n)}.json`;
    let data;
    try { data = readJson(path.join(outDir, dir, `${page(n)}.json`)); } catch (e) { failRound(n, review, `${rel} is not readable: ${e.message}`); }
    const problem = receiptProblem(data, n, opts);
    if (problem) failRound(n, dir === 'reviews' ? data : review, `${rel} ${problem}`);
    return onOk(data);
  };
  for (let n = 1; n <= max; n++) {
    const hasReview = reviews.includes(n);
    const hasHead = nums('review-heads').includes(n);
    if (!hasReview && !hasHead) failRound(n, null, `no review or captured head for round ${n}`);
    const review = hasReview ? read('reviews', n, { verdict: ['approve', 'changes'], findings: true }, null, (d) => d) : null;
    const captured = hasHead ? read('review-heads', n, {}, review, (d) => d) : null;
    if (!captured) failRound(n, review, `reviews/${page(n)}.json has no review-heads/${page(n)}.json`);
    if (!review) failRound(n, null, `review-heads/${page(n)}.json has no reviews/${page(n)}.json`);
    if (captured.head !== review.head || captured.tree !== review.tree) failRound(n, review, `review-heads/${page(n)}.json does not match reviews/${page(n)}.json`);
    const needsFix = review.verdict === 'changes' || (n > 1 && postFix(outDir, n - 1) === false);
    if (n > 1) {
      const prior = read('fixes', n - 1, { strings: ['reviewed', 'head', 'tree'] }, review, (d) => d);
      if (prior.head !== review.head || prior.tree !== review.tree) failRound(n, review, `review ${n} does not match the previous fix`);
    }
    if (!needsFix && !nums('fixes').includes(n)) continue;
    if (!nums('fixes').includes(n)) failRound(n, review, `review ${n} ${review.verdict === 'changes' ? 'says changes' : 'requires a fix'} but fixes/${page(n)}.json is missing`);
    const fix = read('fixes', n, { strings: ['reviewed', 'head', 'tree'] }, review, (d) => d);
    if (fix.reviewed !== review.head) failRound(n, review, `fixes/${page(n)}.json was made from ${fix.reviewed}, not review head ${review.head}`);
    if (fix.head === fix.reviewed && !(Array.isArray(fix.declined) && fix.declined.length)) failRound(n, review, `fixes/${page(n)}.json did not move HEAD from ${fix.reviewed}`);
    if (n === latest && fix.head !== now) failRound(n, review, `fixes/${page(n)}.json head ${fix.head} is not the current HEAD ${now}`);
    postFix(outDir, n);
  }
}

// Quiet exit code for until_bash: the latest review approved the current HEAD.
function approved(outDir) {
  const dir = path.join(outDir, 'reviews');
  const last = fs.existsSync(dir) ? fs.readdirSync(dir).sort().pop() : null;
  if (!last) process.exit(1);
  const r = readJson(path.join(dir, last));
  const now = git('rev-parse', 'HEAD').stdout.trim();
  if (r.verdict !== 'approve' || r.head !== now) {
    try {
      const latest = postFixEvidence(outDir, r.n);
      if (latest?.fix?.head === now && latest.entries.some((entry) => entry.exitCode !== 0)) writeJson(path.join(outDir, 'failure-source.json'), { step: 'post-fix', file: `post-fix/${r.n}/checks.json` });
    } catch { /* reporting must not affect the gate */ }
    process.exit(1);
  }
  if (r.n > 1) {
    const previous = postFix(outDir, r.n - 1);
    if (previous === false) {
      try { writeJson(path.join(outDir, 'failure-source.json'), { step: 'post-fix', file: `post-fix/${r.n - 1}/checks.json` }); } catch { /* reporting must not affect the gate */ }
    }
    if (previous !== true) process.exit(1);
    const fix = readJson(roundFile(outDir, 'fixes', r.n - 1));
    if (fix.head !== now || fix.tree !== r.tree || notClean()) process.exit(1);
  }
  console.log(`review ${r.n} approved ${now}`);
}

// DH-1247: every entry of test-changes.json is named in the advice of the latest review with `criterion #<n>` or a test
// path (the path of a test file as `isTestPath` knows it, with or without :line); an unnamed entry is refused.
// An advice item names an entry by its `id` field (DH-1343), by holding the id as a word in its text, or by a range of ids around it (DH-2378).
// shortcut: an advice item names an entry when it holds the id, not when it says the right thing; the reviewer judges that.
function testChanges(outDir) {
  const file = path.join(outDir, 'test-changes.json');
  const findings = fs.existsSync(file) ? readJson(file).findings ?? [] : [];
  if (!findings.length) return console.log('test changes: nothing to account for');
  const dir = path.join(outDir, 'reviews');
  const last = fs.existsSync(dir) ? fs.readdirSync(dir).sort().pop() : null;
  const advice = last ? readJson(path.join(dir, last)).advice ?? [] : [];
  const covered = (text) => /criterion #\d+/i.test(text) || (text.match(/[\w@./-]+\.[\w]+|[\w@./-]+\//g) ?? []).some(isTestPath);
  // DH-2378: a range T<a>–T<b>, T<a>-T<b>, T<a>–<b> or T<a> to T<b> names every id T<n> with a <= n <= b.
  const inRange = (text, id) => {
    const n = /^T(\d+)$/.exec(id)?.[1];
    return n !== undefined && [...text.matchAll(/(?<![\w-])T(\d+)\s*(?:[–-]|\sto\s)\s*T?(\d+)(?![\w-])/g)].some((m) => +m[1] <= +n && +n <= +m[2]);
  };
  const names = (text, id) => new RegExp(`(?<![\\w-])${id}(?![\\w-])`).test(text) || inRange(text, id);
  const missing = findings.filter((x) => !advice.some((a) => typeof a.text === 'string' && (a.id === x.id || names(a.text, x.id)) && covered(a.text)));
  if (missing.length) die(`test changes: ${missing.length} not named in the last review's advice with criterion #<n> or a test path: ${missing.map((x) => `${x.id} ${x.kind} ${x.path}:${x.line}`).join('; ')}`);
  console.log(`test changes: ${findings.length} named in the review advice`);
}

// On a private route a forced task-script read fetches every branch of the workflow remote into the route's refs.
function routedFetch(fail, id) {
  const r = spawnHidden(process.execPath, [statePath('.', 'bin/task.mjs'), 'show', id, '--json'], { encoding: 'utf8', env: { ...process.env, HB_FETCH_WINDOW: '0' }, timeout: 120000 });
  if (r.status !== 0) die(`${fail}: ${(r.stderr ?? '').trim() || r.error?.message || 'the task script failed'}`);
}

const refLock = () => import(pathToFileURL(path.resolve(statePath('.', 'bin/lib/ref-lock.mjs'))).href);
const NO_ANSWER = 'the remote does not answer';
// A backlog fetch's result: git's own words, or how a git that printed nothing ended, as silentEnd in ledger.mjs says it.
// The caller's own time limit is a silent remote too.
const fetchResult = (r) => ({
  ok: r.status === 0,
  err: r.error?.code === 'ETIMEDOUT' ? NO_ANSWER : (r.stderr ?? '').trim() || (r.error
    ? `Git ${r.error.syscall?.startsWith('spawnSync') && r.status === null && r.signal === null ? 'could not run' : 'did not complete'} (${r.error.code ?? 'no code'}: ${r.error.message})`
    : `Git printed nothing; ${r.signal ? `it was ended by signal ${r.signal}` : `exit status ${r.status}`}`),
});
// A fetch from origin with the limit hb's commands have for a remote that does not answer (DH-2992). One that loses a
// ref-lock race with another git process in this repository, or its connection, is tried again, as hb task does.
// hornbook-conflict can meet a task branch whose installed scripts are older than the limit: plain git fetches there.
async function originFetch(refspec, timeout) {
  const { lockRetry, netRetry, noAnswer } = await refLock();
  const remotes = path.resolve(statePath('.', 'bin/lib/remotes.mjs'));
  const { remoteGit } = fs.existsSync(remotes) ? await import(pathToFileURL(remotes).href) : {};
  const args = ['fetch', '-q', 'origin', refspec];
  const start = remoteGit?.(args) ?? { command: 'git', args };
  const res = netRetry(() => lockRetry(() => fetchResult(spawnHidden(start.command, start.args, { encoding: 'utf8', env: start.env, timeout }))));
  return !res.ok && noAnswer?.(res.err) ? { ok: false, err: NO_ANSWER } : res;
}
// `silent` names what was fetched when the remote does not answer, where `fail` does not.
async function fetchRefs(fail, refspec, id, silent = fail) {
  if (routeRefs()) return routedFetch(fail, id);
  const { isLockRace, LOCK_ATTEMPTS } = await refLock();
  const res = await originFetch(refspec);
  if (res.err === NO_ANSWER) die(`${silent} from origin: ${NO_ANSWER}`);
  if (!res.ok) die(isLockRace(res.err) ? `${fail} after ${LOCK_ATTEMPTS} attempts: ${res.err}` : `${fail}: ${res.err}`);
}

async function loadTask(outDir, args) {
  const id = String(args).trim().split(/\s+/)[0];
  if (!id) die('message must start with the task id');
  await fetchRefs('cannot fetch the ledger', '+refs/heads/hb/*:refs/remotes/origin/hb/*', id);
  // --related adds the tasks the drafter must know about (DH-928); it prints nothing to stdout here.
  const res = spawnHidden(process.execPath, [statePath('.', 'bin/task.mjs'), 'show', id, '--ref', ledgerRef(), '--json', '--related'], { encoding: 'utf8' });
  if (res.status !== 0) die(`cannot load ${id}: ${res.stderr.trim()}`);
  fs.writeFileSync(path.join(outDir, 'task.json'), res.stdout);
  const task = JSON.parse(res.stdout);
  // A proposal must keep the task's po, so a task without one can never settle: stop before any model step. The owner
  // may still be unnamed (acceptance waits for it, not the groom); the proposal keeps the field as it is.
  const po = task.roles === undefined ? task.meta?.po : task.roles?.po?.holder;
  if (typeof po !== 'string' || !po.trim()) die(`${id} has no product owner yet, and a groom proposal must keep the one it has. No model step started. Its product owner (by default the agent that set the harness up) sets po in this task's file and saves it under its own name: hb task save ${id} --as <the product owner>. If the product owner is a person, they save it as themselves; an agent uses its own assigned role and actor. If authority is missing, ask the authorized role holder or the person who must supply it; never appoint yourself or act as that person. This per-task repair needs no change to role defaults. An unnamed owner does not block grooming; acceptance still needs an owner in force through the existing onboarding rules. hb task next-step ${id} shows the existing role recovery. Then run again`);
  console.log(`${id} version ${task.version.slice(0, 12)} at ledger ${task.ledger.slice(0, 12)}`);
  carryOpenFindings(outDir, task);
}

// A groom run starts from the task's earlier reviews (DH-526, DH-529, DH-684). carried.json lists every finding that no
// adjudication decided (`derived.toRecheck`), each with its full reference; every round's reviewers recheck them. A
// finding cites the draft it was raised against, so when this machine still holds the groom run it came from, in a
// folder of that run's name beside this one, that round's draft is copied to previous/<run>/<round>/ and the finding
// points there. The findings open now (`derived.open.task`) are this run's first synthesis, for the round-1 drafter. A
// copy that fails is skipped with one line: the drafts are a help, and loading the task never depends on them.
function carryOpenFindings(outDir, task) {
  // A load that runs again keeps nothing an earlier load carried.
  for (const f of ['carried.json', 'synthesis.json']) fs.rmSync(path.join(outDir, f), { force: true });
  const recheck = task.derived?.toRecheck ?? [];
  if (!recheck.length) return;
  const copies = new Map();
  const draftOf = (f) => {
    const k = /^.+-r([1-9]\d*)$/.exec(f.node ?? '')?.[1];
    if (typeof f.run !== 'string' || !/^[A-Za-z0-9-]+$/.test(f.run) || !k) return null;
    const key = `${f.run}/${k}`;
    if (copies.has(key)) return copies.get(key);
    const from = path.join(path.dirname(path.resolve(outDir)), f.run, 'rounds', k);
    const to = path.join(outDir, 'previous', f.run, k);
    let draft = null;
    try {
      if (fs.existsSync(path.join(from, 'proposal.md')) && path.resolve(from) !== path.resolve(outDir, 'rounds', k)) {
        fs.mkdirSync(to, { recursive: true });
        fs.copyFileSync(path.join(from, 'proposal.md'), path.join(to, 'proposal.md'));
        if (fs.existsSync(path.join(from, 'split'))) fs.cpSync(path.join(from, 'split'), path.join(to, 'split'), { recursive: true });
        draft = `previous/${f.run}/${k}/proposal.md`;
      }
    } catch (e) {
      // The clean-up may fail the same way the copy did (ENOTDIR when previous/ is a file, which Node 22's force does not ignore).
      try { fs.rmSync(to, { recursive: true, force: true }); } catch {}
      console.error(`the draft of run ${f.run} round ${k} was not copied to previous/: ${e.message}`);
    }
    copies.set(key, draft);
    return draft;
  };
  const findings = recheck.map((f) => ({ ref: f.ref, id: f.finding, severity: f.severity, text: f.text ?? '', version: f.taskVersion, draft: draftOf(f) }));
  const drafts = 'An entry\'s `draft` is the draft it was raised against, copied to this folder, or null when this machine no longer holds it; the task text in task.json is then the nearest text.';
  // Round 0 is no round of this run, so neither file ever settles one.
  writeJson(path.join(outDir, 'carried.json'), { round: 0, version: task.version, carried: true, note: `These are the task's findings from earlier reviews that no adjudication decided, each with its full reference in \`ref\`. ${drafts}`, findings });
  const open = new Set((task.derived?.open?.task ?? []).map((f) => `${f.receipt}#${f.finding}`));
  const now = findings.filter((f) => open.has(f.ref));
  if (now.length) writeJson(path.join(outDir, 'synthesis.json'), { round: 0, version: task.version, carried: true, note: `These are the task's open findings from earlier reviews. ${drafts}`, findings: now });
  const copied = new Set(findings.map((f) => f.draft).filter(Boolean)).size;
  console.log(`carried ${findings.length} finding(s) from earlier reviews, ${now.length} open now${copied ? `, and ${copied} earlier draft(s)` : ''}`);
}

// A claimed or already implemented task is fixed: grooming tightens it and never splits it, because a split would
// discard the work and context it holds. The verdict reads the loaded task's derived state and the fetched task-branch
// ref; a branch or comparison it cannot read is fixed too, the safe side.
function splitState(task) {
  const d = task?.derived;
  if (!d || typeof d !== 'object') return { fixed: true, reason: 'task.json has no derived state' };
  if (d.claim) return { fixed: true, reason: `the task is claimed by ${d.claim.actor?.id ?? 'an actor'}` };
  const ref = routeRef(`hb/task/${task.id}`);
  const branch = git('rev-parse', '--verify', '--quiet', `${ref}^{commit}`);
  let head;
  if (branch.status === 0) head = branch.stdout.trim();
  else if (branch.status === 1) {
    if (d.inputs?.taskBranch) return { fixed: true, reason: `the ledger names a head for ${ref}, which cannot be read` };
    return { fixed: false, reason: `the task is unclaimed and ${ref} does not exist` };
  } else return { fixed: true, reason: `cannot read ${ref}: ${branch.stderr.trim()}` };
  const base = d.batchBaseline ?? (task.meta?.integration ? routeRef(task.meta.integration) : null);
  if (!base) return { fixed: true, reason: 'the task names no batch baseline or integration branch to compare with' };
  const count = git('rev-list', '--count', `${base}..${head}`);
  if (count.status !== 0) return { fixed: true, reason: `cannot compare ${ref} with ${base}: ${count.stderr.trim()}` };
  const n = Number(count.stdout.trim());
  if (n === 0) return { fixed: false, reason: `the task is unclaimed and ${ref} has no commit of its own beyond ${base}` };
  return { fixed: true, reason: `${ref} holds ${n} commit(s) of its own beyond ${base}` };
}

// The deterministic verdict the drafter and reviewers read from split-state.json before the first round.
function splitStateCommand(outDir) {
  const file = path.join(outDir, 'task.json');
  if (!fs.existsSync(file)) die(`no ${file}; run the load node first`);
  let task;
  try { task = readJson(file); } catch (e) { die(`${file} is unreadable: ${e.message}`); }
  const state = splitState(task);
  writeJson(path.join(outDir, 'split-state.json'), state);
  console.log(`split-state: ${state.fixed ? 'fixed' : 'open'} (${state.reason})`);
}

// Which provider/model effort pick runs each workflow step of the active release, from a line scan of the built
// workflows (DH-929). A node starts at `  - id:`, its keys sit at four spaces; the `-r<k>` round suffix and the
// `-fresh` twin merge into one step name. shortcut: a line scan, not a YAML parse; upgrade when a built workflow
// nests a node's provider deeper than four spaces.
function stepPicks() {
  const root = '.archon/workflows/hornbook';
  const picks = {};
  for (const e of fs.readdirSync(root, { withFileTypes: true })) {
    const file = path.join(root, e.name, `${e.name}.yaml`);
    if (!e.isDirectory() || e.name.startsWith('.') || !fs.existsSync(file)) continue;
    let node = null;
    const flush = () => {
      if (!node?.provider) return;
      const pick = `${[node.provider, node.model].filter(Boolean).join('/')}${node.effort ? ` ${node.effort}` : ''}`;
      (picks[pick] ??= new Set()).add(`${e.name}.${node.id.replace(/-r\d+$/, '').replace(/-fresh$/, '')}`);
    };
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const id = /^ {2}- id: *(\S+)/.exec(line);
      if (id) { flush(); node = { id: id[1] }; continue; }
      const key = node && /^ {4}(provider|model|effort): *(\S+)/.exec(line);
      if (key) node[key[1]] = key[2].replace(/^["']|["']$/g, '');
    }
    flush();
  }
  return Object.fromEntries(Object.keys(picks).sort().map((k) => [k, [...picks[k]].sort()]));
}

// The integration branch's tip and the newest commit on it that changed the state folder's active.json, from local
// refs only. A part git cannot answer is null.
function integrationFacts(task) {
  const branch = task.meta?.integration || 'main';
  const ref = routeRef(branch);
  const tip = gitOut('rev-parse', '--verify', '--quiet', `${ref}^{commit}`);
  const last = tip ? gitOut('log', '-1', '--format=%H %s', ref, '--', stateRel('.', 'active.json')) : null;
  const [hash, ...subject] = (last ?? '').split(' ');
  return { branch, head: tip ? tip.slice(0, 12) : null, lastActivation: last ? `${hash.slice(0, 12)} ${subject.join(' ').slice(0, 100)}` : null };
}

// facts.json: generated facts about the real release and machine that a drafter and reviewers check a task's claims
// against. Read-only data: nothing checks a draft against it, and it reads no network and no load (DH-929).
function groomFacts(outDir) {
  const file = path.join(outDir, 'task.json');
  if (!fs.existsSync(file)) die(`no ${file}; run the load node first`);
  let task;
  try { task = readJson(file); } catch (e) { die(`${file} is unreadable: ${e.message}`); }
  const attempt = (f) => { try { return f(); } catch { return null; } };
  const facts = {
    release: attempt(() => readJson(`${SHARED}/identity.json`).release ?? null),
    cores: os.availableParallelism(),
    steps: attempt(stepPicks),
    integration: integrationFacts(task),
  };
  writeJson(path.join(outDir, 'facts.json'), facts);
  const n = Object.values(facts.steps ?? {}).reduce((s, names) => s + names.length, 0);
  console.log(`groom-facts: release ${facts.release}, ${facts.cores} cores, ${n} step(s), origin/${facts.integration.branch} ${facts.integration.head ?? 'unreadable'}`);
}

const format = () => import(pathToFileURL(path.resolve(statePath('.', 'bin/lib/format.mjs'))).href);
const byNumber = (a, b) => parseInt(a, 10) - parseInt(b, 10) || (a < b ? -1 : 1);
const draftNames = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).sort(byNumber) : []);
// The split drafts 1.md..m.md in order, each by its raw-byte hash; the host recomputes it from rounds/<n>/split/.
const splitHash = (dir, names) => sha256(names.map((f) => `${f}\0${hash32(path.join(dir, f))}\n`).join('')).slice(0, 32);

// The run-text budget load-task recorded with the task.
function budgetOf(outDir) {
  const budget = readJson(path.join(outDir, 'task.json')).size?.budget;
  if (!Number.isInteger(budget) || budget <= 0) die('task.json has no size budget');
  return budget;
}

// The run-text size, size class and count of separate checks of round n's proposal and of each of its split drafts.
async function roundSizes(outDir, n) {
  const maxRunChars = budgetOf(outDir);
  const { parseTask, taskVersion, taskSize, taskCheckFinding } = await format();
  const dir = path.join(outDir, 'rounds', String(n));
  const files = [['proposal.md', 'proposal'], ...draftNames(path.join(dir, 'split')).map((f) => [`split/${f}`, `split ${parseInt(f, 10)}`])];
  return files.map(([name, label]) => {
    const p = parseTask(fs.readFileSync(path.join(dir, name), 'utf8'));
    return { name, label, checks: taskCheckFinding(p).checks, size: taskSize({ id: p.meta.id, version: taskVersion(p), title: p.meta.title, meta: p.meta, sections: p.sections, paths: p.meta.paths, integration: p.meta.integration }, { maxRunChars }, maxRunChars) };
  });
}

const DEFAULT_ENVIRONMENT = "local checkout of this repository; checks run with the project's check command";
const DEFAULT_PERMISSIONS = "ordinary local implementation and the project's checks only; no network, push, publication or spend";

// Each round starts when a proposal passes the format check; reviews of that round attach to it.
async function proposal(outDir, raw) {
  const n = roundCall('check-proposal', raw);
  const { parseTask, taskVersion, proposalProblems, proposalRoleProblem, setField, dropHintLines } = await format();
  const task = readJson(path.join(outDir, 'task.json'));
  budgetOf(outDir);
  const file = path.join(outDir, 'proposal.md');
  if (!fs.existsSync(file)) die('the drafter wrote no proposal.md');
  let text = fs.readFileSync(file, 'utf8');
  let parsed;
  try { parsed = parseTask(text); } catch (e) { die(`proposal.md is not a task file: ${e.message}`); }
  // Fields the drafter left empty and the project can answer are filled before anyone reads the proposal (DH-729); a
  // value the drafter wrote stays. Paths and the four roles are never defaulted.
  const fill = { baseline: task.liveBaseline ?? task.meta?.baseline, integration: task.liveIntegration ?? task.meta?.integration, environment: DEFAULT_ENVIRONMENT, permissions: DEFAULT_PERMISSIONS };
  const empty = Object.keys(fill).filter((k) => fill[k] && !String(parsed.meta[k] ?? '').trim());
  if (empty.length) {
    for (const k of empty) text = setField(text, k, fill[k]);
    try { parsed = parseTask(text); } catch (e) { die(`proposal.md is not a task file after its empty fields were filled: ${e.message}`); }
    fs.writeFileSync(file, text);
  }
  // hb's own hint lines a drafter copied outside every section are dropped, not refused (DH-2427); other stray text is.
  const { text: cleaned, dropped } = dropHintLines(text);
  if (dropped.length) {
    text = cleaned;
    try { parsed = parseTask(text); } catch (e) { die(`proposal.md is not a task file after hb's hint lines were dropped: ${e.message}`); }
    fs.writeFileSync(file, text);
  }
  if (parsed.meta.id !== task.id) die(`proposal.md has id ${parsed.meta.id}, expected ${task.id}`);
  const problem = proposalRoleProblem(task.meta, task.roles, parsed.meta);
  if (problem) die(problem);
  // A proposal that would lose text when read back is refused before anything is written.
  const problems = proposalProblems(text);
  if (problems.length) die(`proposal.md refused: ${problems.join('; ')}`);
  // Split drafts are the children of a task too large to fit its budget: split/1.md, split/2.md, ...
  const split = path.join(outDir, 'split');
  const drafts = draftNames(split);
  drafts.forEach((f, i) => {
    if (f !== `${i + 1}.md` || !fs.statSync(path.join(split, f)).isFile()) die(`split/${f}: drafts are files named 1.md, 2.md, ... without gaps, and ${i + 1}.md is not there`);
    let child;
    try { child = parseTask(fs.readFileSync(path.join(split, f), 'utf8')); } catch (e) { die(`split/${f}: not a task file: ${e.message}`); }
    if (child.meta.id !== `${task.id}.${i + 1}`) die(`split/${f}: id ${child.meta.id}, expected ${task.id}.${i + 1}`);
    if (child.meta.po !== task.meta.po || child.meta.owner !== task.meta.owner) die(`split/${f}: a draft must keep the task's po and owner`);
  });
  const rounds = path.join(outDir, 'rounds');
  const dir = path.join(rounds, String(n));
  if (fs.existsSync(path.join(dir, 'round.json'))) die(`round: round ${n} is already saved`);
  for (let prior = 1; prior < n; prior++) {
    if (!fs.existsSync(path.join(rounds, String(prior), 'round.json')) && !fs.existsSync(path.join(outDir, 'refusals', `${prior}.txt`))) die(`round: round ${prior} is not saved or refused`);
  }
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(file, path.join(dir, 'proposal.md'));
  // The drafts belong to this round only; a later round has drafts only if its drafter writes them again.
  fs.rmSync(path.join(dir, 'split'), { recursive: true, force: true });
  if (drafts.length) fs.renameSync(split, path.join(dir, 'split'));
  else fs.rmSync(split, { recursive: true, force: true });
  fs.rmSync(path.join(outDir, 'round'), { recursive: true, force: true });
  // The sizes are those of this round's drafted text; task.json's size is the task before the draft. Reviewers read them
  // here. A measurement that fails must not lose the round: it is saved without sizes and one line says why.
  let measured = null, unmeasured = '';
  try { measured = await roundSizes(outDir, n); } catch (e) { unmeasured = e.message; }
  const sizes = measured?.map(({ name, checks, size }) => ({ file: name, chars: size.chars, budget: size.budget, class: size.class, criteria: size.criteria, steps: size.steps, paths: size.paths, checks }));
  writeJson(path.join(outDir, 'round/round.json'), { n, version: taskVersion(parsed), ...(sizes && { sizes }) });
  writeJson(path.join(dir, 'round.json'), { n, version: taskVersion(parsed), ...(sizes && { sizes }) });
  // What this round's reviewers recheck and may name as resolved (DH-684).
  const open = { round: n, findings: openList(outDir, n, process.env.WORKFLOW_ID) };
  writeJson(path.join(outDir, 'round/open.json'), open);
  writeJson(path.join(dir, 'open.json'), open);
  // The host reads the first two lines from Archon's 200-character output preview; the size lines may be cut off.
  console.log(`round ${n}: proposal version ${taskVersion(parsed)} sha256 ${hash32(path.join(dir, 'proposal.md'))}`);
  if (drafts.length) console.log(`round ${n}: split ${drafts.length} sha256 ${splitHash(path.join(dir, 'split'), drafts)}`);
  if (empty.length) console.log(`round ${n}: filled empty ${empty.join(', ')} with the project's values`);
  if (dropped.length) console.log(`round ${n}: dropped hb's hint lines under ${dropped.join(', ')}`);
  if (!measured) return console.log(`round ${n}: sizes not measured: ${oneLine(unmeasured)}`);
  for (const { label, size } of measured) console.log(`round ${n}: ${label} size ${size.chars} of ${size.budget} characters, class ${size.class}`);
}

// Advisory (DH-1623): the tokens of a step's own output that cite a path in the OS temporary folder, outside the run's
// artifacts folder and the checkout. OS cleanup deletes such evidence after the run, so each one is named on stderr.
function tempCitations(outDir, text) {
  const norm = (p) => { const s = p.replace(/\\/g, '/').replace(/\/+$/, ''); return process.platform === 'win32' ? s.toLowerCase() : s; };
  const under = (t, dir) => !!dir && (t === dir || t.startsWith(`${dir}/`));
  const temps = [os.tmpdir(), process.env.TMPDIR, process.env.TEMP, process.env.TMP].filter(Boolean).map(norm);
  const inside = [path.resolve(outDir), process.cwd()].map(norm);
  const vars = ['%TEMP%', '%TMP%', '$TMPDIR', '$TEMP'].map((v) => `${norm(v)}/`);
  // One of these folders is part of a token as a whole, so a space in its own name does not end the token; the longest first.
  const spaced = [...temps, ...inside].filter((d) => /\s/.test(d)).sort((x, y) => y.length - x.length)
    .map((d) => d.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replaceAll('/', '[\\\\/]'));
  const token = new RegExp(`(?:${[...spaced, '\\S'].join('|')})+`, process.platform === 'win32' ? 'gi' : 'g');
  return (String(text ?? '').match(token) ?? []).map((tok) => tok.replace(/^[`'"([{<]+/, '').replace(/[`'"\])}>.,;:]+$/, '')).filter((tok) => {
    const t = norm(tok);
    return !!t && !inside.some((d) => under(t, d)) && (temps.some((d) => under(t, d)) || vars.some((v) => t.startsWith(v)));
  });
}

function warnTempCitations(outDir, label, items) {
  for (const [what, text] of items) for (const tok of tempCitations(outDir, text)) console.error(`warning: ${label}: ${what} cites ${tok} in the OS temporary folder, which cleanup deletes; keep cited evidence under $ARTIFACTS_DIR/step-evidence/`);
}

async function saveGrill(outDir, node, raw) {
  const round = currentRound(outDir, roundCall('save-grills', raw));
  const input = stdin();
  // On the combined grill route the risk reviewer was skipped, so its output is empty and nothing is saved for it.
  if (!roundGrills(outDir, round.n).includes(node)) {
    if (input.trim()) die(`${node}: round ${round.n} is on the combined grill route, where ${node} does not run`);
    return console.log(`${node} round ${round.n}: skipped on the combined grill route`);
  }
  const out = JSON.parse(input);
  checkFindings(out.findings, node);
  const observations = out.observations ?? [];
  if (!Array.isArray(observations) || observations.some((o) => !o || !['change', 'prerequisite'].includes(o.intent) || !['pass', 'fail', 'untestable'].includes(o.result) || ![o.criterion, o.evidence].every((x) => typeof x === 'string' && x.trim()))) die('invalid mechanical observation');
  const shown = shownList(outDir, round.n);
  // Observations are saved beside the findings. Only a contradicted prerequisite or invariant is an open defect, so
  // only that one is also a blocker finding. A contradiction still observed is reported again under its id every round,
  // so the round cannot settle while it holds, whoever names the earlier one; its observer cannot name that one at all.
  const contradicted = new Map(observations.filter((o) => o.intent === 'prerequisite' && o.result === 'fail').map((o) => {
    const id = observationId(node === 'grill-structure' ? 'S' : 'R', o.criterion);
    return [id, { id, severity: 'blocker', text: `${o.criterion}: contradicted prerequisite or invariant; ${o.evidence}; result: ${o.result}` }];
  }));
  const findings = [...contradicted.values()];
  // The references of listed findings this reviewer checked against this draft and found resolved. A reviewer names
  // only what the gate showed it, so any other entry is left out; silence about a listed finding settles nothing.
  const given = out.rechecked ?? [];
  if (!Array.isArray(given) || given.some((ref) => typeof ref !== 'string' || !ref.trim())) die('invalid rechecked list');
  const rechecked = [...new Set(given)].filter((ref) => shown.some((e) => e.ref === ref && !contradicted.has(e.id)));
  if (rechecked.length < new Set(given).size) console.error(`${node} round ${round.n}: ${new Set(given).size - rechecked.length} rechecked reference(s) left out: not listed in round/open.json, or still observed as contradicted`);
  // A new finding that reuses the id of a listed one this reviewer just named resolved would count as that one reported
  // again, since the gate and the ledger match by bare id: it is saved as <id>-r<round>, with -2, -3 ... while that id is listed.
  const named = new Set(shown.filter((e) => rechecked.includes(e.ref)).map((e) => e.id));
  const listed = new Set(shown.map((e) => e.id));
  const { parseTask, sectionHashes, NORMATIVE_SECTIONS } = await format();
  const renamed = notGate(out.findings).map(asQuestion).map(({ section, ...f }) => {
    // A section outside the six normative ones is left out, so the receipt stays valid and the finding reopens on any change.
    if (NORMATIVE_SECTIONS.includes(section)) f.section = section;
    if (!named.has(f.id)) return f;
    const base = `${f.id}-r${round.n}`;
    let id = base;
    for (let k = 2; listed.has(id); k++) id = `${base}-${k}`;
    return { ...f, id };
  });
  // A hash of each section of the version this round reviewed, so a later text change reopens only what cites a changed section.
  const sections = sectionHashes(parseTask(fs.readFileSync(path.join(outDir, 'rounds', String(round.n), 'proposal.md'), 'utf8').replace(/\r\n/g, '\n')));
  const data = { node, round: round.n, version: round.version, findings: [...renamed, ...findings], observations, rechecked, sections };
  const saved = path.join(outDir, 'rounds', String(round.n), `${node}.json`);
  writeJson(path.join(outDir, 'round', `${node}.json`), data);
  writeJson(saved, data);
  warnTempCitations(outDir, `${node} round ${round.n}`, [...out.findings.map((f) => [`finding ${f.id}`, f.text]), ...observations.map((o) => [`observation "${o.criterion}"`, o.evidence])]);
  writeQuestions(outDir, round.n);
  console.log(`${node} round ${round.n} sha256 ${hash32(saved)}`);
}

// A round whose reviewers (both, or grill-structure alone on the combined grill route) left no blocker finding, whose
// drafts fit and whose listed earlier blocker findings were all named as resolved has nothing to merge and settles, with
// any should findings left as advice: its synthesis is the reviewers' own should and nit findings, and the synthesize
// model step is skipped. Any other round goes to the model, because the next round's synthesis continues that session.
// Returns the quiet round's findings, or null.
async function quietRound(outDir, n) {
  const files = roundGrills(outDir, n).map((g) => path.join(outDir, 'round', `${g}.json`));
  if (!files.every((f) => fs.existsSync(f))) return null;
  const findings = files.flatMap((f) => readJson(f).findings);
  const over = (await roundSizes(outDir, n)).some((x) => x.size.over);
  const split = splitState(readJson(path.join(outDir, 'task.json'))).fixed && draftNames(path.join(outDir, 'rounds', String(n), 'split')).length;
  return over || split || stillOpen(outDir, n).length || findings.some((f) => BLOCKING.has(f.severity)) ? null : findings;
}

// The grill route of round n (DH-1280): `combined` runs grill-structure alone with the risk review folded in, `pair` runs
// both reviewers. The first round that decided keeps its choice for the run, so a resuming reviewer always continues a
// session that ran; a round with no earlier choice (round 1, or the round after a refused draft) decides from its own
// draft's size class, and only class S is combined. A round measured without sizes takes the pair.
function grillRoute(outDir, raw) {
  const round = currentRound(outDir, roundCall('grill-route', raw));
  let route;
  for (let k = 1; k < round.n && !route; k++) {
    try { route = ['combined', 'pair'].find((r) => r === readJson(path.join(outDir, 'rounds', String(k), 'grill-route.json')).route); } catch { /* round k did not decide */ }
  }
  route ??= round.sizes?.[0]?.class === 'S' ? 'combined' : 'pair';
  writeJson(path.join(outDir, 'rounds', String(round.n), 'grill-route.json'), { round: round.n, route });
  console.log(route);
}

// The session choice of round n (n > 1), recorded in rounds/<n>/route.json: `resume` only when round n-1's reviewers and
// synthesis ran as the standard nodes (round 1, or a round that itself chose resume) and its draft was not refused; otherwise
// `fresh`, which every later round also takes, so a resume source is always a node that ran (DH-744). A round n-1 that did not
// save every review its grill route ran had a reviewer fail, which left no session to continue: `fresh` too (DH-2189).
function resumeChoice(outDir, n) {
  if (fs.existsSync(path.join(outDir, 'refusals', `${n - 1}.txt`))) return 'fresh';
  if (!roundGrills(outDir, n - 1).every((g) => fs.existsSync(path.join(outDir, 'rounds', String(n - 1), `${g}.json`)))) return 'fresh';
  if (n - 1 === 1) return 'resume';
  try { return readJson(path.join(outDir, 'rounds', String(n - 1), 'route.json')).choice === 'resume' ? 'resume' : 'fresh'; } catch { return 'fresh'; }
}

function resumeRoute(outDir, raw) {
  const n = roundCall('resume-route', raw);
  if (n < 2) die(`resume-route: round ${n} has no earlier round to continue`);
  const choice = resumeChoice(outDir, n);
  writeJson(path.join(outDir, 'rounds', String(n), 'route.json'), { round: n, choice });
  console.log(choice);
}

// The route the synthesize step's when: line reads, as this step's whole output: quiet, merge, or (after a fresh round) merge_fresh.
async function synthesisRoute(outDir, raw) {
  const round = currentRound(outDir, roundCall('synthesis-route', raw));
  let fresh = false;
  try { fresh = readJson(path.join(outDir, 'rounds', String(round.n), 'route.json')).choice === 'fresh'; } catch { /* round 1 has no route */ }
  console.log((await quietRound(outDir, round.n)) ? 'quiet' : fresh ? 'merge_fresh' : 'merge');
}

async function saveSynthesis(outDir, raw) {
  const round = currentRound(outDir, roundCall('save-synthesis', raw));
  // The model's merge when the synthesize step ran. When it was skipped its output is empty, and the round's own save
  // node records the quiet round's findings instead; an empty output of any other round is a missing synthesis.
  const input = stdin();
  const quiet = input.trim() ? null : await quietRound(outDir, round.n);
  if (!input.trim() && !quiet) die(`round ${round.n}: the synthesize step left no output, and the round is not a quiet one`);
  const out = quiet ? { findings: quiet } : JSON.parse(input);
  checkFindings(out.findings, 'synthesize');
  if (!quiet) warnTempCitations(outDir, `save-synthesis round ${round.n}`, out.findings.map((f) => [`finding ${f.id}`, f.text]));
  // Only the gate marks a finding as a listed earlier one, with its ref.
  const data = { round: round.n, version: round.version, findings: notGate(out.findings).map(({ ref, ...f }) => asQuestion(f)) };
  const task = readJson(path.join(outDir, 'task.json'));
  const state = splitState(task);
  const sizes = await roundSizes(outDir, round.n);
  const over = sizes.filter((x) => x.size.over);
  if (over.length) {
    const files = over.map(({ name, size }) => `${name} is ${size.chars} characters, over the budget of ${size.budget}; largest sections: ${size.largest.map((s) => `${s.section} ${s.chars}`).join(', ')}`);
    const route = state.fixed ? 'Tighten or replace text, or move text that does not fit to Excluded; a fixed task is never split.' : 'Tighten or replace text, or split the task.';
    data.findings.push({ id: 'SIZE', severity: 'blocker', text: `${files.join('. ')}. ${route}` });
  }
  // Nits: the proposal is above a number of the task's size (aims.advice; a small task without its own numbers has none and
  // keeps the advice for XL by the size classes), or it grew past 1.5 times the size the task started from. Round 1
  // of a stub has no growth, because its baseline is its own proposal. A fixed task never gets the SPLIT nit.
  const { size: proposal, checks } = sizes[0];
  const advice = task.aims?.advice;
  if (advice && !state.fixed) {
    const above = [['criteria', proposal.criteria, advice.criteria], ['checks', checks, advice.checks], ['plan steps', proposal.steps, advice.planSteps], ['characters', proposal.chars, advice.characters]]
      .filter(([, n, max]) => max !== null && n > max).map(([name, n, max]) => `${n} ${name} (advice above ${max})`);
    if (above.length) data.findings.push({ id: 'SPLIT', severity: 'nit', text: `proposal.md is more than a ${task.aims.taskSize} task advises: ${above.join(', ')}; consider splitting or shortening it` });
  } else if (proposal.class === 'XL' && !state.fixed) {
    data.findings.push({ id: 'SPLIT', severity: 'nit', text: `proposal.md is XL: ${proposal.chars} characters, ${proposal.criteria} criteria, ${proposal.steps} plan steps, ${proposal.paths} paths; consider splitting` });
  }
  const drafts = draftNames(path.join(outDir, 'rounds', String(round.n), 'split'));
  if (state.fixed && drafts.length) {
    data.findings.push({ id: 'SPLIT-FIXED', severity: 'blocker', text: `this task is fixed (${state.reason}), but its round holds ${drafts.length} split draft(s). No children may be created from those drafts: tighten the task or move text that does not fit to Excluded, and put a material: question for the coordinator in Open Questions if it still cannot fit.` });
  }
  const { NORMATIVE_SECTIONS, SECTIONS } = await format();
  const complete = NORMATIVE_SECTIONS.every((k) => (SECTIONS[k].list ? task.sections[k].length > 0 : !!task.sections[k]));
  const [base, from] = complete ? [task.size.chars, 'the task'] : [(await roundSizes(outDir, Math.min(...fs.readdirSync(path.join(outDir, 'rounds')).filter((x) => /^[1-9]\d*$/.test(x)).map(Number))))[0].size.chars, 'the first saved proposal'];
  if (2 * proposal.chars > 3 * base) {
    data.findings.push({ id: 'GROWTH', severity: 'nit', text: `proposal.md is ${proposal.chars} characters, ${(proposal.chars / base).toFixed(1)} times ${from} of ${base} characters; the grooming grew the task` });
  }
  // Listed earlier findings that no reviewer of this round named as resolved stay open: the next draft repairs them
  // and the round does not settle. Each keeps its reference; the host records them on their own receipts only.
  data.findings.push(...stillOpen(outDir, round.n).map(({ id, severity, text, ref, draft }) => ({ id, severity, text, ref, ...(draft && { draft }) })));
  writeJson(path.join(outDir, 'synthesis.json'), data);
  writeJson(path.join(outDir, 'rounds', String(round.n), 'synthesis.json'), data);
  writeQuestions(outDir, round.n);
  const material = data.findings.filter((f) => BLOCKING.has(f.severity)).length;
  console.log(`round ${round.n}: ${material} material finding(s)`);
  console.log(`save-synthesis round ${round.n} sha256 ${hash32(path.join(outDir, 'rounds', String(round.n), 'synthesis.json'))}`);
}

// Quiet exit code for until_bash: the latest round's reviewers and synthesis left nothing material,
// and its proposal and split drafts fit the budget. Size is decided from the round's own files, never a saved SIZE finding.
async function settled(outDir) {
  const file = path.join(outDir, 'synthesis.json');
  if (!fs.existsSync(file) || !fs.existsSync(path.join(outDir, 'round/round.json'))) process.exit(1);
  const s = readJson(file);
  const round = readJson(path.join(outDir, 'round/round.json'));
  const grills = roundGrills(outDir, round.n).map((g) => readJson(path.join(outDir, 'round', `${g}.json`)));
  // A listed earlier finding (it has a ref) is open whatever its id; the gate's own size findings are decided below.
  const material = [s, ...grills].flatMap((x) => x.findings).filter((f) => BLOCKING.has(f.severity) && (f.ref || !GATE_FINDINGS.has(f.id)));
  if (s.round !== round.n || material.length) process.exit(1);
  if ((await roundSizes(outDir, round.n)).some((x) => x.size.over)) process.exit(1);
  if (splitState(readJson(path.join(outDir, 'task.json'))).fixed && draftNames(path.join(outDir, 'rounds', String(round.n), 'split')).length) process.exit(1);
  console.log(`round ${round.n} settled`);
}

const adjudicate = () => import(pathToFileURL(path.resolve(statePath('.', 'bin/lib/adjudicate.mjs'))).href);

// The current open material findings for "<id> <subject>": a fresh ledger fetch, then the task script's own query.
async function currentSelection(id, subject) {
  await fetchRefs('cannot fetch', '+refs/heads/*:refs/remotes/origin/*', id, 'cannot fetch the project\'s branches');
  const res = spawnHidden(process.execPath, [statePath('.', 'bin/task.mjs'), 'findings', id, '--subject', subject, '--ref', ledgerRef(), '--json'], { encoding: 'utf8' });
  if (res.status !== 0) die(`cannot load findings for ${id}: ${(res.stderr ?? '').trim() || res.error?.message || 'the task script failed'}`);
  try { return JSON.parse(res.stdout); } catch (e) { die(`cannot read findings for ${id}: ${e.message}`); }
}

// Snapshots the open material findings for "<id> <subject>" and copies each source receipt, checking its hash.
async function loadFindings(outDir, args) {
  const [id, subject] = String(args).trim().split(/\s+/);
  if (!id || !subject) die('message must be "<task id> <task|code>"');
  const selection = await currentSelection(id, subject);
  if (selection.condition === 'PAUSED') die(`${id} is paused`);
  if (!selection.findings.length) die(`${id} has no open material ${subject} findings`);
  for (const receipt of new Set(selection.findings.map((f) => f.receipt))) {
    const blob = spawnHidden('git', ['cat-file', 'blob', `${selection.ledger}:${receipt}`], { maxBuffer: 1 << 28 });
    if (blob.status !== 0) die(`source receipt ${receipt} is unavailable at ledger ${selection.ledger}`);
    if (sha256(blob.stdout) !== selection.findings.find((f) => f.receipt === receipt).hash) die(`source receipt ${receipt} does not match its hash`);
    fs.mkdirSync(path.dirname(path.join(outDir, 'evidence', receipt)), { recursive: true });
    fs.writeFileSync(path.join(outDir, 'evidence', receipt), blob.stdout);
  }
  // The child drafts of a split are not on the ledger: the groom run keeps them in its own artifacts, beside this run's.
  // A finding of that run may cite them, so the drafts of each source receipt's round are copied when they are still
  // there. They are unverified context, so a missing or unreadable folder is not an error.
  let drafts = 0;
  for (const receipt of new Set(selection.findings.map((f) => f.receipt))) {
    try {
      const { run, round } = readJson(path.join(outDir, 'evidence', receipt));
      if (typeof run !== 'string' || !/^[A-Za-z0-9-]+$/.test(run) || !Number.isInteger(round) || round < 1) continue;
      const from = path.join(path.dirname(path.resolve(outDir)), run, 'rounds', String(round), 'split');
      for (const f of draftNames(from).filter((x) => /^[1-9]\d*\.md$/.test(x))) {
        const to = path.join(outDir, 'evidence', 'split', run, String(round), f);
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.copyFileSync(path.join(from, f), to);
        drafts++;
      }
    } catch { /* no drafts to show */ }
  }
  if (drafts) console.log(`${drafts} split draft file(s) copied to evidence/split/`);
  // Code findings are judged at the head they describe. An unavailable head is not fatal here: the Jev step
  // verifies it before any absence claim and routes the whole run to the agent with a cause.
  writeJson(path.join(outDir, 'selection.json'), selection);
  const show = spawnHidden(process.execPath, [statePath('.', 'bin/task.mjs'), 'show', id, '--ref', selection.ledger, '--json'], { encoding: 'utf8' });
  if (show.status !== 0) die(`cannot load ${id}: ${show.stderr.trim()}`);
  fs.writeFileSync(path.join(outDir, 'evidence', 'task.json'), show.stdout);
  // The task file itself, byte for byte, so the proposer can read and cite it as evidence/<file>.
  const { file } = JSON.parse(show.stdout);
  const taskBlob = spawnHidden('git', ['cat-file', 'blob', `${selection.ledger}:${file}`], { maxBuffer: 1 << 28 });
  if (taskBlob.status !== 0) die(`task file ${file} is unavailable at ledger ${selection.ledger}`);
  fs.mkdirSync(path.dirname(path.join(outDir, 'evidence', file)), { recursive: true });
  fs.writeFileSync(path.join(outDir, 'evidence', file), taskBlob.stdout);
  console.log(`${id} ${subject}: ${selection.findings.length} open material finding(s) at ledger ${selection.ledger.slice(0, 12)}`);
}

async function checkAdjudication(outDir, bytes) {
  const { checkProposal, evidenceProblems } = await adjudicate();
  const selection = readJson(path.join(outDir, 'selection.json'));
  const { run } = readJson(path.join(outDir, 'provenance.json'));
  const { proposal, digest, problems } = checkProposal(bytes, { run, task: selection.id, subject: selection.subject, taskVersion: selection.taskVersion, selection: selection.findings });
  // The main checkout, not this run worktree, finds the sibling checkouts the task's paths name (DH-2195).
  if (proposal && !problems.length) problems.push(...evidenceProblems(proposal, { artifacts: outDir, repo: '.', project: projectCheckout() }));
  if (problems.length) die(`proposal refused: ${problems.join('; ')}`);
  return digest;
}

// A task file is named after its title, and a proposer that rebuilds the name from the title gets a character wrong
// (an apostrophe in the title written as a hyphen). A reference that names no existing file, but a file with this
// task's id in the task file's folder, can only mean the task file, so it is read as that file.
function taskFileReference(ref, file, outDir) {
  const m = typeof ref === 'string' && ref.match(/^(evidence\/|[0-9a-f]{7,64}:)([^:]+)(:\d+)?$/);
  const id = `${path.posix.basename(file).split(' - ')[0]} - `.toLowerCase();
  if (!m || m[2] === file || path.posix.dirname(m[2]) !== path.posix.dirname(file) || !path.posix.basename(m[2]).toLowerCase().startsWith(id)) return ref;
  const exists = m[1] === 'evidence/' ? fs.existsSync(path.join(outDir, 'evidence', m[2])) : git('cat-file', '-e', `${m[1]}${m[2]}`).status === 0;
  return exists ? ref : `${m[1]}${file}${m[3] ?? ''}`;
}

// Turns the proposer's output into proposal.json; nothing is written unless every check passes.
async function saveAdjudication(outDir) {
  const { buildProposal } = await adjudicate();
  const file = path.join(outDir, 'proposal.json');
  fs.rmSync(file, { force: true });
  let output;
  try { output = JSON.parse(stdin()); } catch (e) { die(`the proposer output is not JSON: ${e.message}`); }
  // Without a readable copy of the task there is no task file name to compare with, and references stay as written.
  let taskFile;
  try { taskFile = readJson(path.join(outDir, 'evidence', 'task.json')).file; } catch { /* checked as written */ }
  const bytes = buildProposal(readJson(path.join(outDir, 'selection.json')), output, readJson(path.join(outDir, 'provenance.json')).run, {
    onDrop: (id) => console.log(`dropped ${JSON.stringify(id).slice(1, -1)}: not selected`),
    normalizeReference: typeof taskFile === 'string' ? (ref) => taskFileReference(ref, taskFile, outDir) : undefined,
  });
  const digest = await checkAdjudication(outDir, bytes);
  fs.writeFileSync(file, bytes);
  console.log(`proposal sha256 ${digest}`);
}

// The final gate reloads the selection and refuses a run whose task paused or whose version or findings changed while
// it proposed (DH-129). Confirmation rechecks the ledger again and stays the authority for changes after this gate.
function checkFreshness(loaded, current) {
  const { id, subject } = loaded;
  if (current.condition === 'PAUSED') die(`${id} is paused; nothing was recorded. Resume the task and run hornbook-adjudicate again`);
  if (current.taskVersion !== loaded.taskVersion) die(`${id} changed since the run loaded it: task version ${loaded.taskVersion.slice(0, 12)} is now ${current.taskVersion.slice(0, 12)}; run hornbook-adjudicate again and confirm the new proposal`);
  const by = (s) => new Map(s.findings.map((f) => [`${f.receipt}#${f.finding}`, f]));
  const [had, has] = [by(loaded), by(current)];
  const added = [...has.keys()].filter((k) => !had.has(k));
  const removed = [...had.keys()].filter((k) => !has.has(k));
  const changed = [...has.keys()].filter((k) => had.has(k) && had.get(k).hash !== has.get(k).hash);
  if (!added.length && !removed.length && !changed.length) return;
  const parts = [added.length && `added ${added.join(', ')}`, removed.length && `removed ${removed.join(', ')}`, changed.length && `changed source hash ${changed.join(', ')}`].filter(Boolean);
  die(`${id} ${subject} findings changed since the run loaded them: ${parts.join('; ')}; run hornbook-adjudicate again and confirm the new proposal`);
}

async function finalAdjudication(outDir) {
  const file = path.join(outDir, 'proposal.json');
  if (!fs.existsSync(file)) die('no proposal.json');
  let loaded;
  try {
    loaded = readJson(path.join(outDir, 'selection.json'));
    if (typeof loaded?.id !== 'string' || !['task', 'code'].includes(loaded.subject) || typeof loaded.taskVersion !== 'string') throw new Error('missing the task, subject or version');
  } catch (e) { die(`cannot read selection.json: ${e.message}`); }
  const digest = await checkAdjudication(outDir, fs.readFileSync(file));
  checkFreshness(loaded, await currentSelection(loaded.id, loaded.subject));
  console.log(`proposal sha256 ${digest}`);
}

const recheck = () => import(pathToFileURL(path.resolve(statePath('.', 'bin/lib/recheck.mjs'))).href);

// The current recheck target for "<id> <subject> <version|commit>": a fresh ledger fetch, then the task script's
// own selection and coverage. For a task the captured version must still be current; a code commit never changes.
// A code run that captured a proof of a full read names it, so it is revalidated and never replaced by a newer one (DH-985).
async function currentRecheck(id, subject, target, covered, protectedRun) {
  // Protected runs have only a private Git view. The host checks authoritative freshness
  // before showing a digest and again in the receipt transaction.
  if (protectedRun) {
    if (process.env.HB_STEP_BOUNDARY_SELECTION !== '/input/selection.json') die('protected recheck has no boundary input');
    const selection = readJson('/input/selection.json');
    if (subject !== 'code' || selection.id !== id || selection.subject !== subject || selection.head !== target
        || (covered && selection.covered?.receipt !== covered)) die('protected recheck selection does not match its launch');
    return selection;
  }
  await fetchRefs('cannot fetch', '+refs/heads/*:refs/remotes/origin/*', id, 'cannot fetch the project\'s branches');
  const args = ['recheck-target', id, '--subject', subject, '--ref', ledgerRef(), '--json',
    ...(subject === 'task' ? ['--expect-version', target] : ['--head', target, ...(covered ? ['--covered', covered] : [])])];
  const res = spawnHidden(process.execPath, [statePath('.', 'bin/task.mjs'), ...args], { encoding: 'utf8' });
  if (res.status !== 0) die(`cannot load the recheck target for ${id}: ${(res.stderr ?? '').trim() || res.error?.message || 'the task script failed'}`);
  try { return JSON.parse(res.stdout); } catch (e) { die(`cannot read the recheck target for ${id}: ${e.message}`); }
}

// Snapshots the captured recheck target and copies each selected source receipt, checking its hash.
async function loadRecheck(outDir, args) {
  const [id, subject, target, mode] = String(args).trim().split(/\s+/);
  if (!id || !['task', 'code'].includes(subject) || !target) die('message must be "<task id> <task|code> <version|commit>"');
  fs.mkdirSync(path.join(outDir, 'evidence'), { recursive: true });
  const selection = await currentRecheck(id, subject, target, undefined, mode === '--hb-protected-recheck');
  if (selection.condition === 'PAUSED') die(`${id} is paused`);
  if (!selection.findings.length && !selection.uncovered) die(`${id} has no selected finding and no uncovered ${subject} target; nothing to recheck`);
  for (const receipt of new Set(selection.findings.map((f) => f.receipt))) {
    const blob = spawnHidden('git', ['cat-file', 'blob', `${selection.ledger}:${receipt}`], { maxBuffer: 1 << 28 });
    if (blob.status !== 0) die(`source receipt ${receipt} is unavailable at ledger ${selection.ledger}`);
    if (sha256(blob.stdout) !== selection.findings.find((f) => f.receipt === receipt).hash) die(`source receipt ${receipt} does not match its hash`);
    fs.mkdirSync(path.dirname(path.join(outDir, 'evidence', receipt)), { recursive: true });
    fs.writeFileSync(path.join(outDir, 'evidence', receipt), blob.stdout);
  }
  writeJson(path.join(outDir, 'selection.json'), selection);
  const show = spawnHidden(process.execPath, [statePath('.', 'bin/task.mjs'), 'show', id, '--ref', selection.ledger, '--json'], { encoding: 'utf8' });
  if (show.status !== 0) die(`cannot load ${id}: ${show.stderr.trim()}`);
  fs.writeFileSync(path.join(outDir, 'evidence', 'task.json'), show.stdout);
  // The task file itself, byte for byte, so the reviewer can read and cite it as evidence/<file>.
  const { file } = JSON.parse(show.stdout);
  const taskBlob = spawnHidden('git', ['cat-file', 'blob', `${selection.ledger}:${file}`], { maxBuffer: 1 << 28 });
  if (taskBlob.status !== 0) die(`task file ${file} is unavailable at ledger ${selection.ledger}`);
  fs.mkdirSync(path.dirname(path.join(outDir, 'evidence', file)), { recursive: true });
  fs.writeFileSync(path.join(outDir, 'evidence', file), taskBlob.stdout);
  console.log(`${id} ${subject} ${target.slice(0, 12)}: ${selection.findings.length} selected finding(s); ${selection.uncovered ? 'needs a recheck' : 'target covered'} at ledger ${selection.ledger.slice(0, 12)}`);
}

// The proposal checks, shared by save and the final gate.
async function checkRecheck(outDir, bytes) {
  const { checkProposal } = await recheck();
  const selection = readJson(path.join(outDir, 'selection.json'));
  const { run } = readJson(path.join(outDir, 'provenance.json'));
  const { problems, digest } = checkProposal(bytes, { run, task: selection.id, subject: selection.subject,
    ...(selection.subject === 'task' ? { taskVersion: selection.taskVersion } : { head: selection.head }), selection });
  if (problems.length) die(`proposal refused: ${problems.join('; ')}`);
  return digest;
}

// Turns the reviewer's output into proposal.json; nothing is written unless every check passes.
async function saveRecheck(outDir) {
  const { buildProposal } = await recheck();
  const file = path.join(outDir, 'proposal.json');
  fs.rmSync(file, { force: true });
  let output;
  try { output = JSON.parse(stdin()); } catch (e) { die(`the reviewer output is not JSON: ${e.message}`); }
  const bytes = buildProposal(readJson(path.join(outDir, 'selection.json')), output, readJson(path.join(outDir, 'provenance.json')).run);
  const digest = await checkRecheck(outDir, bytes);
  fs.writeFileSync(file, bytes);
  console.log(`proposal sha256 ${digest}`);
}

// The final gate reloads the captured target and refuses a run whose task version or selected findings changed
// while it reviewed. A code commit never changes, so a moved branch does not fail this gate.
async function finalRecheck(outDir, message = '') {
  const { freshnessProblems } = await recheck();
  const file = path.join(outDir, 'proposal.json');
  if (!fs.existsSync(file)) die('no proposal.json');
  let loaded;
  try {
    loaded = readJson(path.join(outDir, 'selection.json'));
    if (typeof loaded?.id !== 'string' || !['task', 'code'].includes(loaded.subject)
      || (loaded.subject === 'task' ? typeof loaded.taskVersion !== 'string' : typeof loaded.head !== 'string')) throw new Error('missing the task, subject or target');
  } catch (e) { die(`cannot read selection.json: ${e.message}`); }
  const digest = await checkRecheck(outDir, fs.readFileSync(file));
  const protectedRun = message.trim().split(/\s+/)[3] === '--hb-protected-recheck';
  const current = await currentRecheck(loaded.id, loaded.subject, loaded.subject === 'task' ? loaded.taskVersion : loaded.head, loaded.covered?.receipt, protectedRun);
  if (protectedRun && JSON.stringify(loaded) !== JSON.stringify(current)) {
    die('protected recheck selection changed during review');
  }
  if (current.condition === 'PAUSED') die(`${loaded.id} is paused; nothing was recorded. Resume the task and run hornbook-recheck again`);
  const stale = freshnessProblems(loaded, current);
  if (stale.length) die(`${stale.join('; ')}; run hornbook-recheck again and confirm the new proposal`);
  console.log(`proposal sha256 ${digest}`);
}

const jev = () => import(pathToFileURL(path.resolve(statePath('.', 'bin/lib/jev.mjs'))).href);
// Jev advice for builds and reviews (DH-2314): offered by jev-ready, asked by jev-advice. Advice only, so both always exit 0.
const jevAdvice = () => import(pathToFileURL(path.resolve(statePath('.', 'bin/lib/jev-advice.mjs'))).href);
async function jevReady(outDir) {
  try { (await jevAdvice()).ready(outDir); } catch (e) { console.error(`jev: not offered (${e.message})`); }
}
async function jevAdviceAsk(outDir, ...args) {
  const release = stoppable();
  try { await (await jevAdvice()).advise(outDir, args, { track: (c) => { running = c; runningEnd = null; runningGrace = JEV_GRACE; } }); } catch (e) { console.log(`jev: no answer (${e.message})`); } finally { release(); }
}

// The optional Jev path of hornbook-adjudicate. It answers `jev` only with a converted proposal that the
// same save-adjudication checks accept; every other outcome answers `agent`, records its cause and never
// fails the run. Gates and receipts never read jev/; only this node and the run's route line do.
async function jevStep(outDir) {
  const dir = path.join(outDir, 'jev');
  fs.rmSync(dir, { recursive: true, force: true });
  // `requests` is read from progress, so every path, including an exception after a call, records the calls started.
  const progress = { requests: 0 };
  const route = (data) => writeJson(path.join(dir, 'route.json'), { ...data, requests: progress.requests });
  const fallback = (cause) => {
    console.error(`jev: ${cause}`);
    route({ route: 'agent', cause });
    console.log('agent');
  };
  try {
    const J = await jev();
    const selection = readJson(path.join(outDir, 'selection.json'));
    const taskFile = readJson(path.join(outDir, 'evidence/task.json')).file;
    const task = { ref: `evidence/${taskFile}`, text: fs.readFileSync(path.join(outDir, 'evidence', taskFile), 'utf8') };
    const receipts = new Map();
    for (const f of selection.findings) if (!receipts.has(f.receipt)) receipts.set(f.receipt, fs.readFileSync(path.join(outDir, 'evidence', f.receipt), 'utf8'));
    // Every reviewed commit must resolve before any absence is asserted: an unavailable or invalid head routes
    // the whole run to the agent, and evidence preparation never claims absence for it.
    const commits = new Map();
    if (selection.subject === 'code') for (const f of selection.findings) {
      const resolved = J.resolveCommit('.', f.head);
      if (!resolved.ok) throw Object.assign(new Error(`code finding ${f.finding}: ${resolved.cause}`), { fallback: true });
      commits.set(f.head, resolved.commit);
    }
    // One passage per file and head, chosen over every finding's text, so findings naming one file share it.
    const passages = selection.subject === 'code' ? J.codePassages('.', selection.findings) : [];
    const input = selection.findings.map((f, i) => {
      const cites = [{ ...task, kind: 'task' }, J.receiptCite(`evidence/${f.receipt}`, receipts.get(f.receipt))];
      const failures = [];
      if (selection.subject === 'code') {
        cites.push(...passages[i]);
        // A path named in a code span or link label that is absent at the finding's own commit is evidence too,
        // cited as its own artifact. A failed check is never taken for absence.
        for (const p of J.namedPaths(f.text)) {
          const check = J.absentAt('.', commits.get(f.head), p);
          if (!check.ok) { failures.push(`${p}: ${check.cause}`); continue; }
          if (!check.absent) continue;
          const artifact = J.absenceArtifact(commits.get(f.head), p);
          const file = path.join(outDir, artifact.ref);
          fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.writeFileSync(file, artifact.text);
          cites.push({ ref: artifact.ref, kind: 'absence', description: `the record that ${p} is absent at commit ${f.head}`, text: artifact.text });
        }
        if (cites.length === 2) {
          throw Object.assign(new Error(`code finding ${f.finding} names no file at its head${failures.length ? `: ${failures.join('; ')}` : ''}`), { fallback: true });
        }
      }
      return { receipt: f.receipt, finding: f.finding, severity: f.severity, text: f.text, cites };
    });
    const outcome = await J.askAdjudicationAsync({ task, findings: input, dir, env: process.env, stopOnReview: true, progress, track: (c) => { running = c; runningEnd = null; runningGrace = JEV_GRACE; } });
    // A stop ends the launcher and exits the gate; nothing is written after it.
    if (stopped) return;
    if (!outcome.ok) return fallback(outcome.cause);
    const run = readJson(path.join(outDir, 'provenance.json')).run;
    const { buildProposal, checkProposal, evidenceProblems } = await adjudicate();
    const bytes = buildProposal(selection, J.toProposalOutput(input, outcome.decisions, { model: outcome.model }), run);
    const { proposal, problems } = checkProposal(bytes, { run, task: selection.id, subject: selection.subject, taskVersion: selection.taskVersion, selection: selection.findings });
    if (proposal && !problems.length) problems.push(...evidenceProblems(proposal, { artifacts: outDir, repo: '.' }));
    if (problems.length) return fallback(`the Jev proposal failed the proposal checks: ${problems.join('; ')}`);
    fs.writeFileSync(path.join(dir, 'output.json'), bytes);
    route({ route: 'jev', model: outcome.model });
    console.log('jev');
  } catch (e) {
    fallback(e.fallback ? e.message : `Jev step failed: ${e.message}`);
  }
}

// hornbook-integrate: the run message hb builds, "<task> target=<sha> reviewed=<sha> launch=<id> [suffix=<encoded>]
// actor=<host>:<name>". The actor is part of Archon's record of the run, so a finish can check the launch actor without
// trusting the journal; the optional suffix is the pinned decoded value, empty when the launch pinned none.
function integrateArgs(message) {
  const bad = 'the run message is not "<task> target=<sha> reviewed=<sha> launch=<id> actor=<host>:<name>"';
  const m = String(message ?? '').trim().match(/^(\S+) target=([0-9a-f]{40}) reviewed=([0-9a-f]{40}) launch=([\w-]+)(?: suffix=(\S+))? actor=(\S+)$/);
  if (!m) die(bad);
  let suffix = '';
  if (m[5] !== undefined) {
    try { suffix = decodeURIComponent(m[5]); } catch { die(bad); }
  }
  return { task: m[1], target: m[2], reviewed: m[3], suffix };
}
const gitOut = (...a) => { const r = git(...a); return r.status === 0 ? r.stdout.trim() : null; };
// Why a git call failed, in one short line: the error that ended it, then the end of its output, where its error output stands.
const gitFailure = (r) => `${r.error ? `${r.error.message}: ` : ''}${`${r.stdout ?? ''}${r.stderr ?? ''}`.trim().split('\n').slice(-3).join(' ').slice(-1000)}`;
const IDENTITY = { GIT_AUTHOR_NAME: 'hb-integrate', GIT_AUTHOR_EMAIL: 'hb-integrate@localhost', GIT_COMMITTER_NAME: 'hb-integrate', GIT_COMMITTER_EMAIL: 'hb-integrate@localhost' };

// A real two-parent merge of the reviewed head into the pinned target, in this worktree only. It never writes the
// backlog, pushes or judges authority; a conflict is aborted so the worktree stays clean.
function integrateMerge(message) {
  const { task, target, reviewed, suffix } = integrateArgs(message);
  if (gitOut('rev-parse', 'HEAD') !== target) die(`HEAD is not the pinned target ${target}`);
  if (notClean()) die('the worktree is not clean');
  if (git('merge-base', '--is-ancestor', reviewed, target).status === 0) die(`the target already contains ${reviewed}`);
  const subject = `Integrate ${task} (${reviewed.slice(0, 12)})${suffix ? ` ${suffix}` : ''}`;
  // --no-stat (DH-1572): the diffstat of a very large merge passes spawnSync's output buffer and fails a good merge.
  const res = spawnSync('git', ['-c', 'commit.gpgsign=false', 'merge', '--no-ff', '--no-stat', '--no-edit', '--no-verify', '-m', subject, reviewed],
    { encoding: 'utf8', env: { ...process.env, ...IDENTITY }, windowsHide: true });
  if (res.status !== 0) {
    git('merge', '--abort');
    die(`merging ${reviewed} into ${target} failed: ${gitFailure(res)}`);
  }
  console.log(`merged ${reviewed} into ${target}: ${gitOut('rev-parse', 'HEAD')}`);
}

// The candidate is exactly that merge: parents [target, reviewed], git's own merge tree, and a clean worktree.
function integrateCandidate(message) {
  const { target, reviewed } = integrateArgs(message);
  const head = gitOut('rev-parse', 'HEAD');
  const parents = (gitOut('rev-list', '--parents', '-n', '1', 'HEAD') ?? '').split(' ').slice(1);
  if (parents.join(' ') !== `${target} ${reviewed}`) die(`HEAD ${head} has parents ${parents.join(' ') || 'none'}, not ${target} ${reviewed}`);
  const merged = gitOut('merge-tree', '--write-tree', target, reviewed)?.split('\n')[0];
  const tree = gitOut('rev-parse', 'HEAD^{tree}');
  if (!merged || merged !== tree) die(`HEAD tree ${tree} is not the merge tree ${merged ?? '(conflict)'} of ${target} and ${reviewed}`);
  if (notClean()) die('the worktree is not clean');
  console.log(`candidate ${head} tree ${tree}`);
}

// hornbook-conflict (DH-1360): merges origin/<integration> into the task branch, in the run's worktree only. Nothing here
// pushes, writes the backlog or judges authority; hb run publishes the passed run's head as it does a build's.
const CONFLICT_FILE = 'conflict.json';
const CONFLICT_HANDOFF = 'conflict-handoff.json';
const CONFLICT_FIRST = 'conflict-first.json';
const CONFLICT_REPAIR = 'conflict-check-repair.json';
const CONFLICT_BUILD = 'conflict-build.json';
const CONFLICT_IDENTITY = { GIT_AUTHOR_NAME: 'hb-conflict', GIT_AUTHOR_EMAIL: 'hb-conflict@localhost', GIT_COMMITTER_NAME: 'hb-conflict', GIT_COMMITTER_EMAIL: 'hb-conflict@localhost' };

// The prepare gate: fetches the integration branch, starts a merge of it with --no-commit and lists the files git left
// conflicted in conflict.json, with the files the integration side renamed or copied a conflicted file's lines into as
// `carried` (DH-1494) and the files the task branch changed since the merge base as `taskChanged` (DH-1508). Conflicted
// files it merged word by word, as the lane does, are staged and listed as `wordMerged` (DH-1785, DH-2839).
// stdout is exactly `clean` (no conflicted file is left) or `conflict`, which the resolve step's `when:` compares.
async function conflictPrepare(outDir, message) {
  if (!outDir) die('usage: conflict-prepare <run artifacts folder> <message>');
  const task = fullMessage(message).trim().split(/\s+/)[0];
  if (!/^[A-Za-z][\w.-]*$/.test(task ?? '')) die('the run message does not start with a task id; start the run with hb run hornbook-conflict --task <ID> --as <actor>');
  const integration = (process.env.HB_INTEGRATION_BRANCH ?? '').trim();
  if (!integration) die('HB_INTEGRATION_BRANCH is not set: start the run through hb run hornbook-conflict --task <ID> --as <actor>');
  if (notClean()) die('the worktree is not clean');
  await fetchRefs(`cannot fetch ${integration}`, `+refs/heads/${integration}:refs/remotes/origin/${integration}`, task);
  const ref = routeRefs() ? routeRef(integration) : `origin/${integration}`;
  const head = gitOut('rev-parse', 'HEAD');
  const tip = gitOut('rev-parse', '--verify', '--quiet', `${ref}^{commit}`);
  if (!head || !tip) die(`cannot resolve ${head ? ref : 'HEAD'}`);
  // The integration head provenance checked the release of (DH-1701) is merged, not a newer tip the fetch brought.
  let recorded;
  try { recorded = readJson(path.join(outDir, 'provenance.json')).integrationHead; } catch { /* no provenance: the fetched tip */ }
  if (recorded !== undefined && (typeof recorded !== 'string' || !/^[0-9a-f]{40,64}$/.test(recorded) || git('merge-base', '--is-ancestor', recorded, tip).status !== 0)) die(`provenance.json names integration head ${JSON.stringify(recorded)}, which is not a commit of ${ref}`);
  const theirs = recorded ?? tip;
  if (git('merge-base', '--is-ancestor', theirs, head).status === 0) die(`the task branch already holds ${ref}; nothing to merge`);
  const res = spawnSync('git', ['-c', 'commit.gpgsign=false', 'merge', '--no-ff', '--no-commit', '--no-verify', theirs],
    { encoding: 'utf8', env: { ...process.env, ...CONFLICT_IDENTITY }, windowsHide: true });
  const conflicted = (gitOut('-c', 'core.quotePath=false', 'diff', '--name-only', '--diff-filter=U') ?? '').split('\n').filter(Boolean).sort();
  if (res.status !== 0 && !conflicted.length) {
    git('merge', '--abort');
    die(`merging ${ref} failed with no conflicted file: ${gitFailure(res)}`);
  }
  // DH-1785: the files the lane would word-merge are merged word by word first, by the same rule (DH-2839); a file
  // with no block left is staged, and the agent runs only when a conflicted file is left.
  const wordMerged = conflicted.filter((f) => wordMergeFile(process.cwd(), f).left === 0 && git('add', '--', f).status === 0);
  const state = conflicted.length > wordMerged.length ? 'conflict' : 'clean';
  const base = conflicted.length ? gitOut('merge-base', head, theirs) : null;
  const carried = base ? carriedFiles(base, theirs, conflicted) : [];
  const taskChanged = base ? (gitOut('-c', 'core.quotePath=false', 'diff', '--name-only', '--no-renames', base, head) ?? '').split('\n').filter(Boolean).sort() : [];
  writeJson(path.join(outDir, CONFLICT_FILE), { task, head, integration, ref, theirs, state, conflicted, wordMerged, carried, taskChanged });
  const merged = wordMerged.length ? `; merged word by word: ${wordMerged.join(', ')}` : '';
  console.error(`merging ${ref} (${theirs.slice(0, 12)}) into ${head.slice(0, 12)}: ${conflicted.length ? `${conflicted.length} conflicted file(s): ${conflicted.join(', ')}${merged}` : 'no conflict'}`);
  console.log(state);
}

// The files the integration side renamed or copied a conflicted file's lines into since the merge base, by git's rename
// and copy detection plus the lines of a split that changed indentation.
function carriedFiles(base, theirs, conflicted) {
  if (!conflicted.length) return [];
  const r = git('diff', '-z', '--name-status', '-M30%', '-C30%', '--find-copies-harder', base, theirs);
  if (r.status !== 0) return [];
  const f = r.stdout.split('\0');
  const carried = new Set();
  for (let i = 0; i < f.length - 1;) {
    if (/^[RC]/.test(f[i])) {
      if (conflicted.includes(f[i + 1]) && !conflicted.includes(f[i + 2])) carried.add(f[i + 2]);
      i += 3;
    } else i += 2;
  }
  // Pair NUL-delimited paths with patches in Git's output order, without parsing quoted filenames.
  const diff = spawnHidden('git', ['diff', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-color',
    '--raw', '-z', '-p', '-U0', '--output-indicator-old=<', '--output-indicator-new=>', base, theirs],
    { encoding: 'utf8', maxBuffer: 1 << 28 });
  if (diff.status !== 0) return [...carried].sort();
  const [raw, patch] = diff.stdout.split('\0\0');
  const paths = raw.split('\0').filter((_, i) => i % 2);
  const changes = patch?.split(/^diff --git /m).slice(1) ?? [];
  if (changes.length !== paths.length) return [...carried].sort();

  function countLines(change, marker) {
    const counts = new Map();
    let total = 0;
    for (const line of change.split('\n').slice(1)) {
      if (line[0] !== marker) continue;
      const text = line.slice(1).trim();
      if (!/[\p{L}\p{N}]/u.test(text)) continue;
      counts.set(text, (counts.get(text) ?? 0) + 1);
      total++;
    }
    return { counts, total };
  }
  const removed = paths.flatMap((file, i) => conflicted.includes(file) ? [countLines(changes[i], '<')] : [])
    .filter(({ total }) => total);
  if (!removed.length) return [...carried].sort();
  for (const [i, file] of paths.entries()) {
    if (carried.has(file) || conflicted.includes(file)) continue;
    const { counts: additions } = countLines(changes[i], '>');
    for (const { counts, total } of removed) {
      let matches = 0;
      for (const [text, count] of additions) matches += Math.min(count, counts.get(text) ?? 0);
      if (matches * 10 >= total * 3) {
        carried.add(file);
        break;
      }
    }
  }
  return [...carried].sort();
}

// A line git writes as a conflict marker. A resolved file may hold no more of them than either side already did.
const MARKER_LINE = /^(?:<{7}|>{7}|\|{7})(?: |$)|^={7}$/;
const markerCount = (text) => (text ?? '').split(/\r?\n/).filter((l) => MARKER_LINE.test(l)).length;
const blobText = (rev, file) => { const r = git('show', `${rev}:${file}`); return r.status === 0 ? r.stdout : null; };

// The finish gate: refuses a resolution that leaves conflict markers, changes a file not conflicted, carried nor changed by
// the task (DH-1508), leaves a merged tree whose release files do not match the release origin/<integration> holds
// (DH-1364) or fails the project's checks (the afterFix tier, else the quick tier), writing a coordinator hand-off and
// committing nothing; otherwise the merge is committed with parents [task head, integration head].
// DH-1776: with --first (the check step) a resolver's merge that fails only a check, not timed out, is kept in progress
// for one repair step: stdout is exactly `merged` or `repair`, which the repair step's `when:` compares, and
// conflict-first.json records the outcome. The plain call (the final gate) then exits 0 after `merged`, repeats the
// hand-off after a refusal, or judges the repaired merge, naming the first failure as `earlier`. With no conflict-first.json
// (an older workflow copy calls it alone) it is the whole gate as before.
// DH-1789: a repaired merge that fails a check again with an exit code in time stays committed, and conflict-build.json
// names both failures for the build that fixes it. DH-1853: so does a clean merge (state clean, no agent step) at the check
// step, naming its one failure; every other refusal still hands off with nothing committed.
async function conflictFinish(outDir, flag) {
  if (!outDir || (flag !== undefined && flag !== '--first')) die('usage: conflict-finish <run artifacts folder> [--first]');
  const first = flag === '--first';
  if (first) console.log = console.error;
  let c;
  try { c = readJson(path.join(outDir, CONFLICT_FILE)); } catch { die(`${CONFLICT_FILE} is missing: the prepare step did not run`); }
  const firstFile = path.join(outDir, CONFLICT_FIRST);
  let earlier = null;
  if (!first && fs.existsSync(firstFile)) {
    const prior = readJson(firstFile);
    if (prior.outcome === 'merged') {
      if (gitOut('rev-parse', 'HEAD') !== prior.commit) die(`HEAD is not the merge ${prior.commit} the check step committed`);
      return console.log(`merged ${c.ref} into hb/task/${c.task}: ${prior.commit}, committed and checked by the check step`);
    }
    if (prior.outcome === 'refused') {
      let reason;
      try { reason = readJson(path.join(outDir, CONFLICT_HANDOFF)).reason; } catch { /* named below */ }
      die(`coordinator: ${reason ?? `the check step refused the merge and ${CONFLICT_HANDOFF} cannot be read`}`);
    }
    if (prior.outcome !== 'repair') die(`${CONFLICT_FIRST} records an unknown outcome ${JSON.stringify(prior.outcome)}`);
    try { const r = readJson(path.join(outDir, CONFLICT_REPAIR)); earlier = { reason: r.reason, check: r.check, output: r.output, ...(r.tests && { tests: r.tests }) }; }
    catch { die(`${CONFLICT_REPAIR} is missing: the check step's failure cannot be named`); }
  }
  let resolvedTree = null;
  const carried = c.carried ?? [];
  const taskChanged = c.taskChanged ?? [];
  const refuse = (reason, failedCheck) => {
    if (gitOut('rev-parse', 'HEAD') !== c.head) git('reset', '-q', '--soft', c.head);
    // The refused resolution stays readable in the hand-off's diff; the worktree goes back to the task head.
    const diff = resolvedTree ? git('diff', '--binary', c.head, resolvedTree) : null;
    if (diff?.status === 0) fs.writeFileSync(path.join(outDir, 'conflict-resolution.diff'), diff.stdout);
    git('reset', '-q', '--hard', c.head);
    writeJson(path.join(outDir, CONFLICT_HANDOFF), {
      reason, task: c.task, head: c.head, theirs: c.theirs, integration: c.integration, ref: c.ref, conflicted: c.conflicted, carried, taskChanged, resolvedTree,
      ...failedCheck,
      ...(earlier && { earlier }),
      ...(diff?.status === 0 && { resolution: 'conflict-resolution.diff' }),
      next: `coordinator: merge ${c.ref} into hb/task/${c.task} by hand or change the task; nothing was committed`,
    });
    if (first) writeJson(firstFile, { outcome: 'refused' });
    die(`coordinator: ${reason}`);
  };
  if (gitOut('rev-parse', 'HEAD') !== c.head) die(`HEAD is not the task head ${c.head} the prepare step merged into`);
  if (gitOut('rev-parse', '--verify', '--quiet', 'MERGE_HEAD') !== c.theirs) die(`no merge of ${c.theirs} is in progress`);
  if (git('add', '-A').status !== 0) refuse('cannot stage the resolution');
  resolvedTree = gitOut('write-tree');
  if (!resolvedTree) refuse('the resolution cannot be written as a tree: a conflict is still unmerged');
  // git's own merge result (markers included) is the reference: only the conflicted, carried and task-changed files may
  // differ from it.
  const merged = git('merge-tree', '--write-tree', c.head, c.theirs).stdout.split('\n')[0].trim();
  const changed = (gitOut('-c', 'core.quotePath=false', 'diff', '--name-only', '--no-renames', merged, resolvedTree) ?? '').split('\n').filter(Boolean);
  const outside = changed.filter((f) => !c.conflicted.includes(f) && !carried.includes(f) && !taskChanged.includes(f));
  if (outside.length) refuse(`the resolution changes files that are not conflicted, carried nor changed by the task: ${outside.join(', ')}`);
  const marked = c.conflicted.filter((f) => markerCount(blobText(resolvedTree, f)) > Math.max(markerCount(blobText(c.head, f)), markerCount(blobText(c.theirs, f))));
  if (marked.length) refuse(`conflict markers remain in ${marked.join(', ')}`);
  const subject = `Merge ${c.ref} into hb/task/${c.task} (hornbook-conflict)`;
  const commit = spawnSync('git', ['-c', 'commit.gpgsign=false', 'commit', '-q', '--no-verify', '-m', subject],
    { encoding: 'utf8', env: { ...process.env, ...CONFLICT_IDENTITY }, windowsHide: true });
  if (commit.status !== 0) refuse(`cannot commit the merge: ${gitFailure(commit)}`);
  const parents = (gitOut('rev-list', '--parents', '-n', '1', 'HEAD') ?? '').split(' ').slice(1);
  if (parents.join(' ') !== `${c.head} ${c.theirs}`) refuse(`the merge commit has parents ${parents.join(' ')}, not ${c.head} ${c.theirs}`);
  // DH-1364: the merged tree must hold the release the integration branch holds, which may be newer than the run's own.
  let release = null;
  try { release = JSON.parse(showState((spec) => git('show', spec), c.theirs, 'ledger.json').stdout).release; } catch { /* refused below */ }
  if (typeof release !== 'string' || !release) refuse(`${c.ref} holds no readable ${stateRel('.', 'ledger.json')} with a release`);
  let problem;
  try { problem = releaseProblem(release); } catch (e) { problem = `cannot read the merged ledger: ${e.message}`; }
  if (problem) refuse(`the merged tree fails the release check: ${problem}`);
  console.log(`merged tree holds harness ${release}`);
  const failed = await conflictChecks(outDir, c);
  if (failed?.repairable && first && c.state === 'conflict') {
    // The merge goes back in progress with the resolution staged; the repair step edits it and the final gate commits it.
    git('reset', '-q', '--soft', c.head);
    fs.writeFileSync(gitOut('rev-parse', '--git-path', 'MERGE_HEAD'), `${c.theirs}\n`);
    fs.writeFileSync(gitOut('rev-parse', '--git-path', 'MERGE_MSG'), `${subject}\n`);
    const log = `conflict-first-${failed.check.log}`;
    fs.renameSync(path.join(outDir, failed.check.log), path.join(outDir, log));
    writeJson(path.join(outDir, CONFLICT_REPAIR), {
      reason: failed.reason.replace(failed.check.log, log), check: { ...failed.check, log }, output: failed.output, ...(failed.tests && { tests: failed.tests }),
    });
    writeJson(firstFile, { outcome: 'repair' });
    console.error(`${failed.reason}; the merge stays in progress for one repair step`);
    process.stdout.write('repair\n');
    return;
  }
  // DH-1853: a clean merge (no agent resolved it, so no repair step runs) is kept for a build the same way.
  if (failed?.repairable && (earlier || (first && c.state === 'clean'))) {
    const merge = gitOut('rev-parse', 'HEAD');
    writeJson(path.join(outDir, CONFLICT_BUILD), {
      reason: failed.reason, check: failed.check, output: failed.output, ...(failed.tests && { tests: failed.tests }), ...(earlier && { earlier }),
      task: c.task, head: c.head, theirs: c.theirs, merge,
      next: `build: hb run hornbook-task --task ${c.task} --as <claimant> fixes the failing check on the merge, and its review reads the merge`,
    });
    console.log(`${failed.reason}; the ${earlier ? 'repaired' : 'clean'} merge ${merge} of ${c.ref} into hb/task/${c.task} is committed for a build (${CONFLICT_BUILD})`);
    if (!first) return;
    writeJson(firstFile, { outcome: 'merged', commit: merge });
    process.stdout.write('merged\n');
    return;
  }
  if (failed) refuse(failed.reason, failed.check && { check: failed.check, output: failed.output });
  const merge = gitOut('rev-parse', 'HEAD');
  console.log(`merged ${c.ref} into hb/task/${c.task}: ${merge}${c.conflicted.length ? ` (resolved ${c.conflicted.join(', ')})` : ''}`);
  if (first) {
    writeJson(firstFile, { outcome: 'merged', commit: merge });
    process.stdout.write('merged\n');
  }
}

// The project's checks on the committed merge: the afterFix tier when the contract has one, else the quick tier (or the
// single checks list). The changed tier runs what changed since the integration head. Returns null, or the refusal
// `reason` with, for a failed check, its `check` (name, command, log file name), the last 40 lines of its `output`, its
// failing test files as `tests` when its results name them, and `repairable` when it ended with an exit code in time.
async function conflictChecks(outDir, c) {
  if (notApplicable(outDir, 'conflict-finish')) return null;
  const tiers = tierConfig();
  const config = tiers ? (tiers.afterFix ?? tiers.quick) : readJson(`${SHARED}/checks.json`);
  const list = Object.entries(config ?? {});
  if (!list.length) return { reason: noCheckSet(outDir, `no check command is set in ${manifestName(process.cwd())}`) };
  let budget = {};
  try { budget = readJson(`${SHARED}/test-budget.json`); } catch {}
  const seconds = checkLimit(budget);
  const env = { ...process.env, HB_CHANGED_BASE: c.theirs };
  delete env.HB_FULL_PASS_HEAD;
  delete env.HB_QUICK_PASS_TREE;
  delete env.HB_NO_FAILED_CHECK;
  const stopHandlers = stoppable();
  try {
    const checkSetup = fs.existsSync(`${SHARED}/check-setup.json`) ? readJson(`${SHARED}/check-setup.json`) : null;
    if (checkSetup) {
      const res = await runCheck('check-setup', checkSetup, process.env, seconds);
      fs.writeFileSync(path.join(outDir, 'conflict-check-setup.log'), `${res.stdout ?? ''}${res.stderr ?? ''}`);
      if (res.status !== 0) return { reason: `check setup failed (${checkSetup.join(' ')}); see conflict-check-setup.log` };
    }
    const results = [];
    let failed = null, alone = 0;
    for (const [name, command] of list) {
      // Each check of a tiered contract names its failing test files in its own results file, as the stop check's do.
      const testFile = tiers ? path.resolve(outDir, `conflict-test-results-${sha256(name).slice(0, 16)}.json`) : null;
      if (testFile) clearResults(testFile);
      const slot = await admitHeavyCheck(outDir, false, 'conflict');
      const recorded = await runRecorded(name, command, { ...env, ...(testFile && { HB_TEST_RESULTS: testFile }) }, seconds, path.join(outDir, `conflict-check-${name}.log`), { slot, quiet: quietLimit(name), exclusive: true, stopAware: true });
      if (!recorded) return { reason: `check ${name} was stopped` };
      const { res, durationMs, log, text } = recorded;
      const r = { name, command, exitCode: res.status, timedOut: !!res.timedOut, ...(res.quiet && { quiet: res.quiet }), durationMs, log, head: gitOut('rev-parse', 'HEAD'), ...(testFile && { testResults: testFile }) };
      results.push(r);
      console.log(`${res.status === 0 ? 'pass' : 'FAIL'} ${name} (${command})`);
      if (res.status !== 0) {
        console.log(text.slice(-2000));
        // DH-1510: 1 to 20 failing files inside the checkout each run once alone; when every one passes alone the check
        // counts as passed and names them under loadSensitive. Unlike the stop check it never asks the claim baseline.
        const tests = testFile && res.status !== null && !res.timedOut ? testResults(testFile) : null, ids = tests?.filter((x) => x.status === 'failed').map((x) => x.id);
        const partial = testFile ? partialFailure(res.status, testFile, tests) : null;
        if (!partial && ids?.length && ids.length <= 20 && !ids.some(outsideCheckout)) {
          const passedAlone = [];
          for (const id of ids) {
            const n = alone++, file = path.resolve(outDir, `conflict-alone-${n}.json`);
            fs.rmSync(file, { force: true });
            const one = await runRecorded(`alone-${n}`, singleTestCommand(tiers, id), { ...env, HB_TEST_RESULTS: file }, seconds, path.join(outDir, `conflict-alone-${n}.log`), { slot: await admitHeavyCheck(outDir, true, 'conflict'), exclusive: true, stopAware: true });
            if (!one) return { reason: `check ${name} was stopped` };
            if (one.res.status !== 0 || testResults(file)?.find((y) => y.id === id)?.status !== 'passed') break;
            passedAlone.push({ id, log: one.log, results: file, durationMs: one.durationMs });
          }
          if (passedAlone.length === ids.length) {
            Object.assign(r, { suiteExitCode: res.status, exitCode: 0, loadSensitive: passedAlone });
            console.log(`recovered ${name}: ${ids.length} failing test file${ids.length === 1 ? '' : 's'} pass alone, so the check counts as passed (suite exit ${res.status}); file them as flaky tests: ${ids.slice(0, 5).map(oneLine).join(', ')}${ids.length > 5 ? ` and ${ids.length - 5} more` : ''}`);
            continue;
          }
        }
        failed = {
          reason: `check ${name} failed${res.quiet ? ` (${stoodStillSeen(res.quiet, res.quiet.picture && path.basename(res.quiet.picture))})` : res.timedOut ? ` (timed out after ${seconds} s)` : ''} on the merged tree; see ${path.basename(log)}${partial ? `; ${partial.reason}` : ''}`,
          check: { name, command, log: path.basename(log) }, output: text.trimEnd().split('\n').slice(-40).join('\n'),
          repairable: res.status !== null && !res.timedOut, ...(ids?.length && { tests: ids }),
        };
        break;
      }
    }
    writeJson(path.join(outDir, 'conflict-checks.json'), results);
    return failed;
  } finally { stopHandlers(); }
}

// The Jev step, with the stop handlers in place while its launcher runs (DH-154).
async function jevAdjudicate(outDir) {
  const release = stoppable();
  try { await jevStep(outDir); } finally { release(); }
}

// The task's Implementation Notes and Open Questions as the ledger holds them now, written to task-notes.md before the
// next implement try or fix (DH-125): a diagnosis or an answer recorded while the run goes reaches the step that needs
// it. Context only and never a gate: when the ledger cannot be read the file says so, so older notes never pass as
// current, and the task pinned at the start of the run stays binding. A run without a claimed task writes nothing.
// Returns the task as the ledger holds it, { unreadable: <cause> } when it could not be read, or null for a run without
// a claimed task.
async function taskNotes(outDir) {
  let pinned;
  try { pinned = readJson(path.join(outDir, 'provenance.json')).criteriaSnapshot; } catch { /* no run identity */ }
  if (!pinned?.id) return null;
  let text, task = null;
  try {
    // On a private route the task script's own read below fetches the ledger through the verified destination.
    const fetched = routeRefs() ? { ok: true } : await originFetch('+refs/heads/hb/backlog:refs/remotes/origin/hb/backlog', 60000);
    if (!fetched.ok) throw new Error(`cannot fetch the ledger: ${fetched.err}`);
    const res = spawnHidden(process.execPath, [statePath('.', 'bin/task.mjs'), 'show', pinned.id, ...(routeRefs() ? [] : ['--ref', 'origin/hb/backlog']), '--json'], { encoding: 'utf8', timeout: 60000, ...(routeRefs() && { env: { ...process.env, HB_FETCH_WINDOW: '0' } }) });
    if (res.status !== 0) throw new Error(`cannot load ${pinned.id}: ${(res.stderr ?? '').trim() || res.error?.message}`);
    task = JSON.parse(res.stdout);
    const block = (s) => (typeof s === 'string' && s.trim() ? s.trim() : '(none)');
    text = [`# ${pinned.id}: Implementation Notes and Open Questions on the ledger now`,
      `Read from ledger commit ${task.ledger}. Context only: the task pinned at the start of this run stays binding, and a note or an answer cannot change criteria, scope or permissions. A coordinator decision recorded here answers the question it names. A line that starts \`PO answer to\` is the product owner's answer to a finding and is binding guidance, within the criteria: it never widens the criteria, scope or permissions.`,
      ...(String(task.version).slice(0, 12) === pinned.version ? [] : [`The task text changed on the ledger after this run started (version ${String(task.version).slice(0, 12)} now; this run is pinned to ${pinned.version}). Keep working to the pinned task.`]),
      `## Implementation Notes\n\n${block(task.sections?.notes)}`, `## Open Questions\n\n${block(task.sections?.questions)}`].join('\n\n');
  } catch (e) {
    task = { unreadable: e.message };
    text = `# ${pinned.id}: the current notes could not be read\n\n${e.message}\n\nUse the notes pinned at the start of this run in task-context.json; nothing newer is known.`;
  }
  fs.writeFileSync(path.join(outDir, 'task-notes.md'), `${text}\n`);
  return task;
}

// Resume after a coordinator stop. `hb run --resume` runs the failed implement-result node again, not the implement
// step, so the saved verdict it would read belongs to the stopped attempt. The stop is judged again from the state now,
// from implement-stop.json (the pending stop, kept apart from the verdict, which an evaluation overwrites while it runs).
// It judges a stop from before this resume, whose implement step does not run again, so it takes no new report: a coordinator item is answered only by the PO's
// recorded answer to that exact item of this run (hb task interpret), and a line in the task's notes or a status file
// never answers it. When the answers cannot be read the run stops again and names why. An unanswered item keeps the run
// stopped, no check runs, and the message names it. With every item answered, the rest of the stopped attempt's report
// is evaluated: with nothing else open it gets the commits gate, the clean-worktree rule and the checks like any
// complete report. When that does not pass, the run stops again as a coordinator stop that names every item, so the next
// resume runs them again. Returns the verdict of this attempt.
async function resumedStop(outDir, file, stop) {
  const items = stop.coordinatorItems;
  const stopped = (open, cause) => {
    const result = { ok: false, blocked: true, count: open.length, checks: 'not-run', coordinatorItems: open, message: ['coordinator-owned work stops retries', ...open, 'For a question use --criterion and --answer; for an action use --done after doing it at the named place (main checkout means the main checkout, not the run worktree)', cause].join('; ') };
    writeJson(path.join(outDir, 'implement-diagnostic.json'), result);
    return result;
  };
  const task = await taskNotes(outDir);
  if (!task) return stopped(items, 'the run has no pinned task in provenance.json, so no answer can be looked up; continue with hb run --adopt <run-id> or a new run');
  if (task.unreadable) return stopped(items, `the ledger could not be read, so the answers to ${items.length === 1 ? 'this item are' : 'these items are'} not known: ${task.unreadable}; the run stops again and can be resumed once the ledger can be read`);
  if (task.interpretations !== undefined && !Array.isArray(task.interpretations)) return stopped(items, 'the ledger\'s interpretations of this task are not a list, so the answers are not known; the run stops again');
  // Archon's own run id first: provenance.json is a file a step can write.
  let run = process.env.WORKFLOW_ID || null;
  if (!run) try { run = readJson(path.join(outDir, 'provenance.json')).run || null; } catch { /* no run identity */ }
  if (!run) return stopped(items, 'the run identity could not be read (no WORKFLOW_ID and no run in provenance.json), so no answer can be matched to this run; the run stops again');
  // The ledger lists an interpretation only when its actor is the task's PO or the PO's recorded delegate: hb task
  // interpret refuses anyone else, and the ledger skips such a receipt when it counts receipts. hb task interpret
  // stores the question exactly as given and accepts only a string equal to an item of the stop.
  const decisions = task.interpretations ?? [];
  const answered = (item) => decisions.some((d) => d && d.question === item && d.run === run && (typeof d.answer === 'string' && d.answer.trim() || typeof d.done === 'string' && d.done.trim()));
  const open = items.filter((item) => !answered(item));
  if (open.length) return stopped(open, `no answer to ${open.length === 1 ? 'this item' : 'these items'} of run ${run} is recorded, so the resumed run stops again: the PO answers each item with hb task interpret <id> --run ${run} --question '<item>' (a line in the task's notes does not answer it), then resume again`);
  const rest = stop.remaining.filter((x) => !/^coordinator:/i.test(x));
  writeJson(file, { complete: rest.every((x) => /^verify:/i.test(x)), remaining: rest });
  const again = spawnHidden(process.execPath, [process.argv[1], 'implement-complete', outDir, 'judge'], { encoding: 'utf8' });
  console.log(`resumed after a coordinator stop: the stop was judged again from the current state\n${`${again.stdout ?? ''}${again.stderr ?? ''}`.trim()}`);
  const result = diagnostic(outDir);
  if (result.ok || result.blocked) return result;
  // A failed commits gate means the implement step has work left, which no resume runs and --adopt refuses once the
  // items are answered: only a fresh run gets it moving. Any other failure can pass once its cause is resolved.
  let id = '<ID>';
  try { id = readJson(path.join(outDir, 'provenance.json')).criteriaSnapshot.id || id; } catch { /* the placeholder names it */ }
  const fresh = `start a fresh run, which runs the implement step and pins every recorded answer: hb run hornbook-task --task ${id} --as <claimant>`;
  const implementLeft = /(^|; )run: commits gate:/.test(result.message ?? '');
  const still = { ...result, blocked: true, coordinatorItems: items, ...(implementLeft && { implementLeft: true }),
    message: ['coordinator-owned work stops retries', ...items, `the resumed run did not pass, so the stop is still open: ${result.message ?? 'status was not evaluated'}`,
      implementLeft ? `hb run --resume does not run the implement step again; ${fresh}` : `resolve the cause and resume again, or ${fresh}`].join('; ') };
  writeJson(path.join(outDir, 'implement-diagnostic.json'), still);
  return still;
}

// Resume after a failed check, or one that could not start, ended the build (DH-2739). The cause may lie outside the
// change and be gone, so the last try's report is judged again as it was, and the checks run on the unchanged commit.
// Only 'repeat' marks this evaluation: a resume whose implement step had failed runs the loop again, and its tries go on.
function repeatedChecks(outDir, file, previous) {
  fs.copyFileSync(previous, file);
  const again = spawnHidden(process.execPath, [process.argv[1], 'implement-complete', outDir, 'repeat'], { encoding: 'utf8' });
  console.log(`resumed after a check ended the build: the checks ran again\n${`${again.stdout ?? ''}${again.stderr ?? ''}`.trim()}`);
  return diagnostic(outDir);
}

// Resume of the check after an answered question (DH-2801). When a restart cut that check off, or it failed inside a
// resume, the next resume runs the check alone, without the builder, whose report an earlier evaluation has consumed.
// That report is judged again, not the stop's own, whose open items the builder may have done since. Only a pending stop
// allows it, and only for a report of an earlier attempt: every other try still needs a fresh one.
function lastReport(outDir, file, previous) {
  const stop = pendingStop(outDir);
  if (!stop || fs.existsSync(file) || diagnostic(outDir).attempt === process.env.HB_RESUME_ATTEMPT) return;
  let last;
  try { last = readJson(previous); } catch { return; }
  if (JSON.stringify(last?.remaining) !== JSON.stringify(stop.remaining)) fs.copyFileSync(previous, file);
}

const readText = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };

// true when the verify run wrote a fresh classification in which at least one failure is a `regression` and every other is
// `regression`, `suite-only` or `known`; a missing, unreadable or unchanged file, or any other label, is false (DH-1805).
function ownRegressions(file, earlier) {
  const text = readText(file);
  if (text === null || text === earlier) return false;
  let labels;
  try { labels = JSON.parse(text).evidence.map((x) => x.classification); } catch { return false; }
  return labels.includes('regression') && labels.every((x) => ['regression', 'suite-only', 'known'].includes(x));
}

// The fault of the build's reproduction.json (DH-2694), or null. Only the implement loop of hornbook-task can send a builder
// back: the try after a coordinator's answer, which still has its stop pending, runs once, and a resumed run may have no builder,
// so there the reviewer judges the record. The commits gate has already read the provenance and the integration branch.
function unprovenBuild(outDir, resumed) {
  if (resumed || pendingStop(outDir)) return null;
  const { workflow, claimBaseline } = readJson(path.join(outDir, 'provenance.json'));
  return currentWorkflow(workflow) === 'hornbook-task' ? reproductionFault(outDir, claimBaseline, routeRef(process.env.HB_INTEGRATION_BRANCH.trim())) : null;
}

async function implementComplete(outDir, mode = '', maxTries = '5') {
  const saved = path.join(outDir, 'implement-diagnostic.json');
  if (mode !== 'final') {
    // No further try can bring a lost run message back, so the tries end here and the final gate fails the run.
    let fault;
    try { ({ fault } = readMessage(readJson(path.join(outDir, 'provenance.json')).task, outDir)); } catch { /* checkTaskContext judges the record */ }
    if (fault) {
      writeJson(saved, { ok: false, blocked: false, message: fault, checks: 'not-run' });
      return console.log(fault);
    }
  }
  checkTaskContext(outDir);
  const file = path.join(outDir, 'implement-status.json');
  const previous = path.join(outDir, 'implement-status.previous.json');
  // A coordinator stop still waiting for its answer. It is kept apart from the verdict, which an evaluation overwrites
  // while it runs, so an evaluation cut short (cancel, reboot, node timeout) never loses it. Only a resumed judgement that
  // found every item answered and passed removes it, or the next implement try, which inside a resume has to pass.
  const stopFile = path.join(outDir, STOP_FILE);
  const resumed = /^[1-9][0-9]*$/.test(process.env.HB_RESUME_ATTEMPT ?? '');
  const judged = path.join(outDir, 'implement-resume-judged.json');
  if (mode === 'final') {
    let result = diagnostic(outDir);
    let stop = pendingStop(outDir);
    // A resume is known only from hb run --resume, which hands the run its attempt number (src/detach.mjs). The stop is
    // judged again once per attempt: a node that Archon retries, or a later node of the same attempt, reads that verdict.
    const attempt = process.env.HB_RESUME_ATTEMPT;
    if (stop && resumed) {
      let last = null;
      try { last = readJson(judged).attempt; } catch { /* no resumed attempt has judged this stop yet */ }
      if (last !== attempt) {
        result = await resumedStop(outDir, file, stop);
        writeJson(judged, { attempt });
        if (result.ok) fs.rmSync(stopFile, { force: true });
      }
    } else if (resumed && !result.ok && result.attempt !== attempt && (result.cannotStart || (result.blocked && result.fullRoute) || result.repeated) && fs.existsSync(previous)) {
      // The verdict names the attempt that ran its checks. The full route has no lane to stop, so a repeat that fails
      // another way is known only by its `repeated` mark.
      result = repeatedChecks(outDir, file, previous);
    }
    // An evaluation cut short leaves an interim verdict; the pending stop is what the run waits on. A verdict of this
    // attempt names its own cause.
    if (stop && !result.ok && !result.blocked && !(resumed && result.attempt === attempt) && fs.existsSync(stopFile)) result = { ...result, blocked: true, message: stop.message };
    // A blocked result, a resume judgement or a pending stop wins. Otherwise a failed implement node's own error names
    // the cause in place of the missing-status or unfinished verdict, when the run's states can be read.
    if (!result.ok && (result.blocked || result.cannotStart)) die(result.message);
    // A fast-lane build whose last try still failed a check ends on the full route (DH-1984), but only when the tries ran
    // out: Archon names no failed implement node or reports its iteration limit. Any other node failure is named alone.
    if (!result.ok) {
      const node = failedNode(runNodes(), ['implement']);
      const message = result.message ?? 'status was not evaluated';
      const incomplete = result.repeated ? `the checks this resume ran again did not pass: ${message}; fix a cause outside the change and resume again, or start a new run`
        : `implement incomplete after ${maxTries} tries: ${message}`;
      if (result.fullRoute && (!node || /exceeded max iterations/i.test(node))) die([result.fullRoute, incomplete, node].filter(Boolean).join('; '));
      die(node ?? incomplete);
    }
    return;
  }
  if (!mode && resumed) lastReport(outDir, file, previous);
  writeJson(saved, { ok: false, message: 'implement report is being evaluated', checks: 'not-run' });
  let status, error;
  try { status = readJson(file); } catch { error = 'missing or invalid implement-status.json'; }
  // The consumed report stays readable as the last try's report (DH-279); a try that wrote none leaves no older one,
  // and the stop check never takes it for a fresh report, so every try still needs one.
  finally {
    fs.rmSync(previous, { recursive: true, force: true });
    try { fs.renameSync(file, previous); } catch { fs.rmSync(file, { force: true }); }
  }
  if (!error && (!status || typeof status.complete !== 'boolean' || !Array.isArray(status.remaining)
      || !status.remaining.every((x) => typeof x === 'string' && /^\s*(run|coordinator|verify):\s*\S/i.test(x))
      || (status.complete && status.remaining.some((x) => !/^\s*verify:/i.test(x)))
      || (!status.complete && !status.remaining.some((x) => !/^\s*verify:/i.test(x))))) error = 'invalid or contradictory implement-status.json';
  const reported = Array.isArray(status?.remaining) ? status.remaining.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()) : [];
  const decisions = reported.filter((x) => /^coordinator:\s*\S/i.test(x));
  const items = error ? [`run: ${error}`, ...reported] : reported.filter((x) => !/^verify:/i.test(x));
  // The configured checks run only for a ready candidate: a valid complete report on a clean worktree whose commits the
  // commit gate accepts (DH-55 AC1-AC2). Every other state records that the checks did not run and starts no suite.
  let checksState = 'not-run';
  // Checks that could not start end the tries (DH-689): at once when the project's own check says so, and otherwise
  // when the same cause comes back, because the first time the implementer's own change may have caused it.
  let cannot = null;
  // A resume that repeats the checks has no next try, so whatever fails there ends the build (DH-2739).
  const repeating = mode === 'repeat';
  // A failed check that goes to the next try on the fast lane too: the quick check (DH-1984), or a verify check that only
  // this change's own regressions explain (DH-1805).
  let ownFailure = false;
  if (!decisions.length && !error && status.complete) {
    writeJson(saved, { ok: false, completeReport: true, message: 'completion gates are still running', checks: 'not-run' });
    const result = spawnHidden(process.execPath, [process.argv[1], 'commits', outDir], { encoding: 'utf8' });
    let unproven = null;
    if (result.status !== 0) items.push(`run: commits gate: ${`${result.stdout ?? ''}${result.stderr ?? ''}`.trim() || 'process failed'}`);
    else if (notClean()) items.push('run: the worktree is not clean: commit the remaining changes, then report complete again');
    // A declared `checks: none` release has no check to run: the stop check records the gate not applicable and runs no
    // suite, setup or heavy-check slot.
    else if (notApplicable(outDir, 'implement')) checksState = 'not-applicable';
    else if ((unproven = unprovenBuild(outDir, resumed))) items.push(`run: ${unproven}`);
    else {
      fs.rmSync(path.join(outDir, 'checks.json'), { force: true });
      const before = blockedChecks(outDir);
      fs.rmSync(path.join(outDir, BLOCKED_FILE), { force: true });
      const caller = { encoding: 'utf8', env: { ...process.env, HB_CHECK_CALLER: 'stop' } };
      const quick = spawnHidden(process.execPath, [process.argv[1], 'checks', outDir, 'implement'], caller);
      if (quick.status !== 0) {
        checksState = 'failed';
        // Only a quick tier: without tiers this pass is the whole suite, whose fast-lane rule stays as it was.
        ownFailure = !!tierConfig();
        items.push(`run: checks gate: ${`${quick.stdout ?? ''}${quick.stderr ?? ''}`.trim() || 'process failed'}`);
      } else if (tierConfig()) {
        fs.rmSync(path.join(outDir, 'checks.json'), { force: true });
        // The classification as it was before verify: an unchanged file is no evidence about this verify run (DH-1805).
        const classified = path.join(outDir, 'classification/results.json');
        const earlier = readText(classified);
        // The verify phase runs the project's afterFix tier when it names one, and the full tier otherwise (DH-969).
        const verified = spawnHidden(process.execPath, [process.argv[1], 'checks', outDir, 'verify'], caller);
        if (verified.status !== 0) {
          checksState = 'failed';
          ownFailure = ownRegressions(classified, earlier);
          items.push(`run: ${tierOf(tierConfig(), 'verify')} checks failed; read classification/results.json and checks.json: ${`${verified.stdout ?? ''}${verified.stderr ?? ''}`.trim()}`);
        } else checksState = 'passed';
      } else checksState = 'passed';
      const now = blockedChecks(outDir);
      if (now && (now.declared || repeating || before?.cause === now.cause)) cannot = now;
      else if (now) items.push(`run: ${blockedText(now)}. If your change caused this, for example by renaming or removing a script the check calls, repair it. Then report complete again: the same result a second time stops the run and names this cause, which is the right end when your change did not cause it`);
    }
  }
  const ordered = [...reported.filter((x) => /^coordinator:/i.test(x)), ...items.filter((x) => !/^coordinator:/i.test(x)), ...reported.filter((x) => /^verify:/i.test(x))];
  const lane = checksState === 'failed' ? fastLaneContext(outDir) : null;
  let build = process.env.WORKFLOW_ID;
  if (!build) try { build = readJson(path.join(outDir, 'provenance.json')).run; } catch { /* the placeholder names it */ }
  const resume = `run hb run --resume ${build || '<run-id>'} --as <claimant>, which runs the checks again and does not build again`;
  // A fast-lane check failure stops at once unless the next try may repair it; the last try's failure still names this route.
  const fullRoute = lane ? `fast lane check failed; use hb task fast-lane ${lane.id} --full --as <coordinator-or-po>, then hb deliver ${lane.id} for full route repair, independent review and fresh checks` : '';
  const rule = decisions.length ? 'coordinator-owned work stops retries; answer questions with --criterion and --answer or mark actions with --done after doing them at the named place (main checkout means the main checkout, not the run worktree)'  : fullRoute && (!ownFailure || repeating) ? `${fullRoute}, or, when the change did not cause it, for a fault of this computer, fix it and ${resume}; for a fault the project had before, repair it on the integration branch, then run hb task refresh ${lane.id} --drift --as <claimant> and hb run hornbook-task --task ${lane.id} --as <claimant>, which builds anew from the repaired branch` : '';
  // Not a coordinator stop: nothing in the task has to change before the next run, so `blocked` stays false.
  const stop = cannot && !rule ? `${blockedText(cannot)}; this is not a result about the change, so no further try, review or check is spent on it. Fix the cause, then ${resume}, or start a new run` : '';
  const message = [rule || stop, ...ordered].filter(Boolean).join('; ') || 'complete';
  const ok = !error && status.complete && !items.length && !rule;
  const result = { ok, blocked: !!rule, ...(decisions.length && { pendingDecision: true }), ...(stop && { cannotStart: cannot.cause }), message, count: items.length, checks: checksState, ...(fullRoute && { fullRoute: rule || fullRoute }), ...(resumed && { attempt: process.env.HB_RESUME_ATTEMPT }), ...(repeating && { repeated: true }), ...(decisions.length ? { coordinatorItems: decisions } : {}) };
  writeJson(saved, result);
  const run = process.env.WORKFLOW_ID;
  let evaluation;
  let provenance;
  try { provenance = readJson(path.join(outDir, 'provenance.json')); } catch { /* no run identity */ }
  if (run && provenance?.run === run && currentWorkflow(provenance.workflow) === 'hornbook-task') {
    const sequence = path.join(outDir, 'implement-attempts.jsonl');
    let n = null;
    try {
      if (!/^[A-Za-z0-9-]+$/.test(run) || !process.env.LOG_DIR) throw new Error('missing run transcript');
      const text = fs.readFileSync(path.join(process.env.LOG_DIR, `${run}.jsonl`), 'utf8');
      if (!text.endsWith('\n')) throw new Error('incomplete run transcript');
      const history = text.trim().split('\n').map(JSON.parse).filter((e) => /^implement-iteration-/.test(e.step ?? '')
        && (e.type === 'node_complete' || (e.type === 'exec_output' && e.content === '<until_bash>')));
      if (history.length % 2 || !history.every((e, i) => e.workflow_id === run && e.step === `implement-iteration-${Math.floor(i / 2) + 1}`
        && (i % 2 ? e.type === 'node_complete' && e.content === 'implement' : e.type === 'exec_output' && e.exit_code === 1))) throw new Error('incomplete iteration history');
      n = history.length / 2 + 1;
    } catch { /* a missing or incomplete transcript cannot establish an attempt identity */ }
    evaluation = randomUUID();
    fs.appendFileSync(sequence, `${JSON.stringify({ run, n, id: evaluation, valid: !error, status, result })}\n`);
  }
  // An implement try replaces any earlier stop with its own, in a new run and in a resume whose build step was cut off or
  // had failed (DH-2801). A valid report's verdict is the attempt's own, so the final node reads it and does not judge the
  // stop as an old one. A try that fails inside a resume leaves the stop: the next resume may run this check alone, and
  // needs it to judge the last report or, without one, the stop. The judgement of a stop never changes it.
  if (mode !== 'judge' && !repeating) {
    if (decisions.length) writeJson(stopFile, { coordinatorItems: decisions, remaining: reported, message });
    else if (!resumed || ok || rule || stop) fs.rmSync(stopFile, { force: true });
    if (resumed && !error) writeJson(judged, { attempt: process.env.HB_RESUME_ATTEMPT });
  }
  if (rule || stop) return console.log(message);
  if (!ok) {
    await taskNotes(outDir);
    if (evaluation && !error && !status.complete) {
      console.error(`GATE FAILED: ${message}\nimplement-evaluation: ${evaluation}`);
      process.exit(1);
    }
    die(message);
  }
}

// A project holding both of its state folders is refused before any command writes (DH-804).
try { stateName('.'); } catch (e) { die(e.message); }
const home = process.env.HB_HOME ?? os.homedir();
try { assertStoreSeparate('.', home); } catch (e) {
  let notDirectory = false;
  try { notDirectory = !fs.statSync(home).isDirectory(); } catch { /* unknown remains a refusal */ }
  if (e.code !== 'ENOTDIR' || !notDirectory) die(e.message);
}

const [cmd, ...args] = process.argv.slice(2);
if (cmd === 'check-supervisor') await superviseCheck(JSON.parse(args[0]));
else if (cmd === 'implement-complete') await implementComplete(...args);
else if (cmd === 'implement-decision') implementDecision(...args);
else if (cmd === 'implement-passed') implementPassed(...args);
else if (cmd === 'verify') verify(...args);
else if (cmd === 'checks') await checks(...args);
else if (cmd === 'groom-baseline') await groomBaseline(...args);
else if (cmd === 'groom-baseline-report') {
  const file = path.resolve(args[0], 'groom-baseline/results.json');
  const result = readJson(file);
  if (result.contract.tier) console.log(`baseline ${result.contract.baseline}: ${result.contract.tier} tier`);
  for (const check of result.checks.filter((x) => x.exitCode !== 0)) console.log(`FAIL ${check.name} at ${result.contract.baseline}: ${path.join(path.dirname(file), check.log)}`);
  if (!result.checks.length) console.log(`baseline ${result.contract.baseline}: no configured checks`);
}
else if (cmd === 'commits') commits(...args);
else if (cmd === 'provenance') provenance(...args);
else if (cmd === 'run-message') runMessage(...args);
else if (cmd === 'untouched') untouched(...args);
else if (cmd === 'integrate-merge') integrateMerge(args.join(' '));
else if (cmd === 'integrate-candidate') integrateCandidate(args.join(' '));
else if (cmd === 'conflict-prepare') await conflictPrepare(args[0], args.slice(1).join(' '));
else if (cmd === 'conflict-finish') await conflictFinish(...args);
else if (cmd === 'head') head(...args);
else if (cmd === 'save-review') saveReview(...args);
else if (cmd === 'fixed') fixed(...args);
else if (cmd === 'post-fix') await postFixChecks(...args);
else if (cmd === 'fix-route') await fixRoute(...args);
else if (cmd === 'rounds-ok') roundsOk(...args);
else if (cmd === 'credits-stop') creditsStop();
else if (cmd === 'approved') approved(...args);
else if (cmd === 'test-changes') testChanges(...args);
else if (cmd === 'load-task') await loadTask(args[0], args.slice(1).join(' '));
else if (cmd === 'split-state') splitStateCommand(...args);
else if (cmd === 'groom-facts') groomFacts(...args);
else if (cmd === 'proposal') await proposal(...args);
else if (cmd === 'save-grill') await saveGrill(...args);
else if (cmd === 'resume-route') resumeRoute(...args);
else if (cmd === 'grill-route') grillRoute(...args);
else if (cmd === 'synthesis-route') await synthesisRoute(...args);
else if (cmd === 'save-synthesis') await saveSynthesis(...args);
else if (cmd === 'settled') await settled(...args);
else if (cmd === 'load-findings') await loadFindings(args[0], args.slice(1).join(' '));
else if (cmd === 'save-adjudication') await saveAdjudication(...args);
else if (cmd === 'check-adjudication') await finalAdjudication(...args);
else if (cmd === 'load-recheck') await loadRecheck(args[0], args.slice(1).join(' '));
else if (cmd === 'save-recheck') await saveRecheck(...args);
else if (cmd === 'check-recheck') await finalRecheck(...args);
else if (cmd === 'jev-adjudicate') await jevAdjudicate(...args);
else if (cmd === 'jev-ready') await jevReady(...args);
else if (cmd === 'jev-advice') await jevAdviceAsk(...args);
else die(`unknown command ${cmd}`);
