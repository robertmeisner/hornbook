// One host-integration check under the heavy-check slot its host holds (DH-636). The host starts this process, so the
// check and its process group keep an owner when the host is killed; the slot is released only once this process and
// that group are confirmed gone. The host reads the load sample and any note from the handoff file.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { groupGone, loadAverage, processIdentity } from './heavy-checks.mjs';

const [lockFile, heldJson, handoff, command] = process.argv.slice(2);
if (typeof command !== 'string' || !handoff) process.exit(1);

const held = (() => {
  try { return heldJson ? JSON.parse(heldJson) : null; } catch { return null; }
})();

// Records this process as the check's supervisor before the check starts, so another contender can find the tree.
function claimLock() {
  if (!lockFile || !held) return null;
  try {
    const meta = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
    if (meta.pid !== held.pid || meta.start !== held.start) return `slot ${held.slot ?? '?'} is no longer held by this run; the check runs without it`;
    const tmp = `${lockFile}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify({ ...meta, supervisor: processIdentity(process.pid) }, null, 2), { flag: 'wx' });
      fs.renameSync(tmp, lockFile);
    } finally {
      try { fs.rmSync(tmp, { force: true }); } catch {}
    }
    return null;
  } catch (e) {
    return `cannot record the check supervisor in slot ${held.slot ?? '?'}: ${e.message}`;
  }
}

const note = claimLock();
// The load is sampled once the slot is held and immediately before the check starts.
try { fs.writeFileSync(handoff, `${JSON.stringify({ loadAverage: loadAverage(), note })}\n`); } catch { /* the host records null */ }

const child = spawn(command, { shell: true, cwd: process.cwd(), stdio: 'inherit', windowsHide: true, detached: process.platform !== 'win32' });
let finishing = false;
const killGroup = (signal) => {
  if (process.platform === 'win32') return;
  try { process.kill(-child.pid, signal); } catch {}
};
// Ends the check's group if anything is left, waits at most a second for it, then exits with the check's status.
function finish(code) {
  if (finishing) return;
  finishing = true;
  if (process.platform === 'win32' || groupGone(child.pid)) process.exit(code ?? 1);
  killGroup('SIGTERM');
  setTimeout(() => { killGroup('SIGKILL'); process.exit(code ?? 1); }, 1000);
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => finish(128 + (os.constants.signals[signal] ?? 0)));
child.on('error', () => finish(1));
child.on('exit', (code, signal) => finish(code ?? (signal ? 128 + (os.constants.signals[signal] ?? 0) : 1)));
