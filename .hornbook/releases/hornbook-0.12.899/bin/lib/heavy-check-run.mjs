// One host-integration check under the heavy-check slot its host holds (DH-636). The host starts this process detached,
// so it leads the check's process group and the check and its descendants stay in that group; the supervisor identity
// the slot records therefore also names the whole tree. If registration fails, a version-2 check runs unmarked without
// the slot; a version-1 check is refused if its slot cannot be removed. The host reads
// the load sample and any note from the handoff file. With a limit in seconds it ends a check that runs longer, with
// everything the check started, and marks the handoff timedOut (DH-2693); with a silent time in seconds as its last
// argument it does so to a check that prints nothing for that long, after it saved a picture of it (DH-2909).
import { endTree, outsideGroup, psGroupMembers, whenReady } from './process-tree.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { ADMITTED_ENV, CUSTODY_ENV, heavyCheckSettings, loadAverage, processIdentity, retryRefused, withSlotGuard, WORKERS_ENV, writeAtomic } from './heavy-checks.mjs';
import { quietPicture } from './quiet-picture.mjs';
import { landingWorkers } from './landing-workers.mjs';
import { exitedGroup } from './lane-cleanup.mjs';
import { killedBy } from './leak-owners.mjs';

const [lockFile, heldJson, handoff, command, watchJson, limitSeconds, quietSeconds] = process.argv.slice(2);
if (typeof command !== 'string' || !handoff) process.exit(1);

const held = (() => {
  try { return heldJson ? JSON.parse(heldJson) : null; } catch { return null; }
})();

// Records this process as the check's supervisor before the check starts, so another contender can find the tree. A
// failed write drops the slot or leaves it untouched; a version-2 check then runs without its custody marker.
function claimLock() {
  if (!lockFile || !held) return null;
  if (!held.custody) return registerLock();
  try {
    const result = withSlotGuard(lockFile, () => ({ note: registerLock() }));
    return result === false ? `slot ${held.slot} is being reclaimed; the check runs without it` : result.note;
  } catch (e) {
    return `cannot register the check supervisor in slot ${held.slot} (${e.message}); the check runs without it`;
  }
}

function registerLock() {
  const slot = held.slot ?? '?';
  let meta;
  try {
    meta = JSON.parse(retryRefused(() => fs.readFileSync(lockFile, 'utf8')));
  } catch (e) {
    if (e.code === 'ENOENT') return `slot ${slot} is no longer held by this run; the check runs without it`;
    throw new Error(`cannot read the heavy-check slot ${slot} (${e.message}); the check was not started`);
  }
  if (meta.pid !== held.pid || meta.start !== held.start || (held.custody && meta.custody !== held.custody)) return `slot ${slot} is no longer held by this run; the check runs without it`;
  try {
    writeAtomic(lockFile, { ...meta, supervisor: processIdentity(process.pid) });
    return null;
  } catch (e) {
    try { retryRefused(() => fs.rmSync(lockFile, { force: true })); } catch {}
    if (!fs.existsSync(lockFile)) return `cannot record the check supervisor in slot ${slot} (${e.message}); the slot was removed, so the check runs without one`;
    if (held.custody) return `cannot record the check supervisor in slot ${slot} (${e.message}); the slot was kept, so the check runs without it`;
    throw new Error(`cannot record the check supervisor in slot ${slot} (${e.message}) and cannot remove the slot; the check was not started`);
  }
}

let note = null;
let refused = false;
try {
  note = claimLock();
} catch (e) {
  note = e.message;
  refused = true;
}
// The load is sampled once the slot is held and immediately before the check starts.
try { fs.writeFileSync(handoff, `${JSON.stringify({ loadAverage: loadAverage(), note })}\n`); } catch { /* the host records null */ }
if (refused) process.exit(1);

// Bun's switch (DH-1112) was for this script only: a Bun-compiled program the project's check starts must not inherit it.
delete process.env.BUN_BE_BUN;
// The check joins this process's group (the host spawned this process detached), so the group led by the recorded
// supervisor reaches the check and everything it starts.
// The check is named admitted while its host still holds the slot (also after a registration that failed and kept it), so
// its own test command takes no second slot; the custody token is passed only when registration succeeded. With no slot,
// neither value may leak in from this process's environment.
// Returns the slot's record while the host keeps it, else null.
function hostKeepsSlot() {
  if (!lockFile || !held) return null;
  try {
    const meta = JSON.parse(retryRefused(() => fs.readFileSync(lockFile, 'utf8')));
    return meta.pid === held.pid && meta.start === held.start && (!held.custody || meta.custody === held.custody) ? meta : null;
  } catch { return null; }
}
const env = { ...process.env };
delete env[CUSTODY_ENV];
delete env[ADMITTED_ENV];
delete env[WORKERS_ENV];
if (!note && held?.custody) env[CUSTODY_ENV] = held.custody;
const slot = hostKeepsSlot();
if (slot) {
  env[ADMITTED_ENV] = '1';
  // Its share of the cores under the limit the slot was taken under (DH-1644): the slot names the project the host
  // admitted, whose hornbook.json may set its own limit, and this process's folder may be another one.
  const workers = landingWorkers({ cores: os.availableParallelism(), limit: heavyCheckSettings(process.env, slot.project).limit });
  if (workers !== null) env[WORKERS_ENV] = String(workers);
}
let watch;
if (watchJson && !note && process.platform === 'linux') {
  const options = JSON.parse(watchJson);
  const { watchFailures } = await import(options.module);
  env.HB_LANE_WATCH = '1';
  watch = watchFailures(options, env, () => finish(1, true));
}
const child = spawn(command, { shell: true, cwd: process.cwd(), stdio: 'inherit', windowsHide: true, env });
let finishing = false;

// The limit counts from the check's start, so a wait for the slot is not in it. The line names the setting and no file: a
// lane names its suspects by the paths in a failing check's log.
const limit = Number(limitSeconds);
let limitTimer, quietTimer, clearReady = () => {};
if (limit > 0 || quietSeconds > 0) clearReady = whenReady(process.env.HB_TEST_READY_FILE, () => {
  if (quietSeconds > 0) watchSilence(Number(quietSeconds));
  if (limit > 0) limitTimer = setTimeout(async () => {
    if (finishing) return;
    process.stderr.write(`heavy checks: the check timed out after ${limit} s, its limit (checkLimitSeconds), and was stopped\n`);
    // Without this mark the exit code below still fails the check and keeps a rerun alone from recovering it.
    try { fs.writeFileSync(handoff, JSON.stringify({ ...JSON.parse(fs.readFileSync(handoff, 'utf8')), timedOut: true })); } catch {}
    // finish() ends a process group, which Windows does not have.
    if (process.platform === 'win32') await endTree(child);
    finish(143, true);
  }, Math.max(1, Math.min(0x7fffffff, Math.ceil(limit * 1000))));
});
const clearLimit = () => { clearReady(); clearTimeout(limitTimer); clearInterval(quietTimer); };

// DH-2909: the check writes straight into the host's file, so a file that does not change is a check that prints nothing.
// Its picture is taken first, beside the handoff file where the host picks it up; then the check is ended as at the limit.
function watchSilence(silent) {
  if (!fs.fstatSync(1).isFile()) return; // nothing tells what a check printed into a pipe or a terminal
  let size = fs.fstatSync(1).size, since = performance.now();
  quietTimer = setInterval(async () => {
    const now = fs.fstatSync(1).size;
    if (now !== size) { size = now; since = performance.now(); }
    if (finishing || performance.now() - since < silent * 1000) return;
    clearLimit();
    const output = () => { const end = Buffer.alloc(Math.min(size, 16384)); return end.subarray(0, fs.readSync(1, end, 0, end.length, size - end.length)); };
    try { fs.writeFileSync(`${handoff}.quiet`, quietPicture({ root: child.pid, group: process.pid, seconds: silent, output })); }
    catch (e) { process.stderr.write(`heavy checks: the picture of the silent check cannot be written: ${e.message}\n`); }
    // One more poll: a check that ended by itself while its picture was taken keeps its own result.
    await new Promise(setImmediate);
    if (finishing) return;
    process.stderr.write(`heavy checks: the check stood still: it printed nothing for ${silent} s (checkQuietSeconds), and was stopped\n`);
    try { fs.writeFileSync(handoff, JSON.stringify({ ...JSON.parse(fs.readFileSync(handoff, 'utf8')), timedOut: true, quiet: silent })); } catch {}
    if (process.platform === 'win32') await endTree(child);
    finish(143, true);
  }, Math.min(500, silent * 250));
}

// The pids still in this process's group, other than this process; null when the platform cannot list them.
function groupMembers() {
  if (process.platform === 'win32') return null;
  if (process.platform === 'linux') {
    let names;
    try { names = fs.readdirSync('/proc'); } catch { return null; }
    const members = [];
    for (const name of names) {
      if (!/^\d+$/.test(name)) continue;
      const pid = Number(name);
      if (pid === process.pid) continue;
      try {
        const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
        if (Number(stat.slice(stat.lastIndexOf(')') + 2).trim().split(/\s+/)[2]) === process.pid) members.push(pid);
      } catch { /* the process ended while it was read */ }
    }
    return members;
  }
  return psGroupMembers();
}

// Ends what is left of the check's group and exits once it is gone. The check's own status is kept where possible: the
// survivors are ended one by one, so this process stays alive to report it. A group that cannot be confirmed stopped is
// left behind as the slot's evidence: another contender sees it while any member lives and never reclaims the slot
// beside a running check. A check that hb ends (`ended`) takes what it started in other groups with it (DH-2931); what a
// check that ended by itself leaves there stays the slot's custody.
function finish(code, ended = false) {
  if (finishing) return;
  finishing = true;
  const outside = ended && process.platform !== 'win32' ? outsideGroup(process.pid) : null;
  if (watch) {
    watch.close(true);
    const start = performance.now();
    const draining = env.HB_TEST_RESULTS + '.running';
    // While that file is there the test runner ends its own detached children and names the leaked ones, so they are only
    // noted; what is left of them once the file is gone gets both signals.
    let gentleAt;
    const gentle = () => {
      if (gentleAt !== undefined || fs.existsSync(draining)) return;
      gentleAt = performance.now();
      outside?.send('SIGTERM');
    };
    const done = (cleanupConfirmed) => {
      const sample = JSON.parse(fs.readFileSync(handoff, 'utf8'));
      fs.writeFileSync(handoff, JSON.stringify({ ...sample, ...watch.state, cleanupConfirmed }));
      // DH-3142: a command may hide its test runner's exit code (`npm test | tee log`); a confirmed file fails the check all
      // the same. The host decides that from the runs alone in the handoff, which keeps the command's own exit code (DH-3148).
      // The line names no file, as at the limit below.
      if (code === 0 && watch.state.confirmed) process.stderr.write('heavy checks: the check command ended with exit code 0, but a test file failed in it and again alone, so the check failed\n');
      process.exit(cleanupConfirmed ? code ?? 1 : 1);
    };
    const wait = () => {
      const left = groupMembers();
      const elapsed = performance.now() - start;
      gentle();
      if (!left?.length && !watch.busy && !outside?.left()) return done(!!left && !watch.state.retryUnconfirmed && !fs.existsSync(draining));
      if (elapsed >= 10000) {
        watch.state.zombieGroup = exitedGroup({ left, watch, draining, outside });
        return done(false);
      }
      if (left && elapsed >= 1000 && !fs.existsSync(draining)) {
        if (performance.now() - gentleAt >= 1000) outside?.send('SIGKILL');
        for (const pid of left) { try { process.kill(pid, 'SIGKILL'); } catch {} }
      }
      setTimeout(wait, 25);
    };
    outside?.left();
    gentle();
    if (groupMembers()?.length) {
      try { process.kill(-process.pid, 'SIGTERM'); } catch {}
    }
    wait();
    return;
  }
  if (process.platform === 'win32') process.exit(code ?? 1);
  const members = groupMembers();
  outside?.send('SIGTERM');
  if (members && members.length === 0 && !outside?.left()) process.exit(code ?? 1);
  try { process.kill(-process.pid, 'SIGTERM'); } catch {}
  setTimeout(() => {
    outside?.send('SIGKILL');
    const left = groupMembers();
    if (left === null) {
      try { process.kill(-process.pid, 'SIGKILL'); } catch { process.exit(code ?? 1); }
      return;
    }
    for (const pid of left) { try { process.kill(pid, 'SIGKILL'); } catch {} }
    process.exit(code ?? 1);
  }, 1000);
}
// The stop is named once in the check's log (the host records this stderr): finish() signals this process's own group too.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => {
  if (!finishing && watch) watch.state.interrupted = true;
  if (!finishing) process.stderr.write(`heavy checks: received ${signal}; stopping the check: ${command}\n`);
  finish(128 + (os.constants.signals[signal] ?? 0), true);
});
child.on('error', () => { clearLimit(); finish(1); });
child.on('exit', async (code, signal) => {
  clearLimit();
  if (!finishing && watch) {
    if (signal || killedBy(code)) watch.state.interrupted = true;
    else await watch.close();
  }
  finish(code ?? (signal ? 128 + (os.constants.signals[signal] ?? 0) : 1));
});
