// DH-2268: hb pump --detach. The launcher has run every gate a foreground pump runs; this starts the same pump in a
// process session of its own, out of the launcher's process tree (the stager pattern of hb monitor start), with its
// output appended to monitor/pump.log in the primary checkout's state folder, and waits until it holds the pump lock.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { sessionArg } from './pump-handoff.mjs';
import { probePump } from './pump-monitor.mjs';
import { monitorDir, primaryOf } from './pump-status.mjs';

// Starts the pump in its own session and exits, so the pump leaves the launcher's process tree; prints the pump's pid.
const STAGER = `const { spawn } = require('node:child_process');
const fs = require('node:fs');
const [log, cwd, ...argv] = process.argv.slice(1);
const fd = fs.openSync(log, 'a');
const child = spawn(process.execPath, argv, { cwd, stdio: ['ignore', fd, fd], detached: true, windowsHide: true });
child.on('spawn', () => process.stdout.write(String(child.pid), () => process.exit(0)));
child.on('error', (e) => { fs.writeSync(fd, 'cannot start the pump: ' + e.message + '\\n'); process.exit(1); });`;

// The pid of the started pump, or null when the stager failed or did not answer within waitMs.
function stage(argv, { cwd, log, waitMs }) {
  return new Promise((resolve) => {
    const stager = spawn(process.execPath, ['-e', STAGER, log, cwd, ...argv], { cwd, detached: true, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    let out = '';
    const timer = setTimeout(() => resolve(null), waitMs);
    stager.stdout.on('data', (d) => { out += d; });
    stager.on('error', () => { clearTimeout(timer); resolve(null); });
    stager.on('close', (code) => { clearTimeout(timer); resolve(code === 0 && /^\d+$/.test(out.trim()) ? Number(out.trim()) : null); });
    stager.unref();
  });
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const lastLine = (file) => { try { return fs.readFileSync(file, 'utf8').trim().split('\n').pop() || 'no log output'; } catch { return 'no log output'; } };

// The parsed hb pump options as arguments again, less --detach and --project, which the detached pump gets anew.
const pumpArgs = (opts) => Object.entries(opts).filter(([k, v]) => !['detach', 'project'].includes(k) && v !== undefined && v !== false)
  .flatMap(([k, v]) => (v === true ? [`--${k}`] : [`--${k}`, String(v)]));

// hb pump --detach: { code, line }. opts: the parsed pump options; session: the launcher's agent session, carried to a
// continuous pump for its hand-over gate (DH-1606), since the detached pump has no chat above it to find.
export async function startPump(project, opts, { session = null, script = process.argv[1], waitMs = 15000, start = stage, probe = probePump } = {}) {
  const holder = await probe(project);
  if (holder instanceof Error) return { code: 1, line: `pump did not start: ${holder.message}` };
  if (holder) return { code: 1, line: `a pump is already running for this project${holder.pid ? ` (process ${holder.pid})` : ''}; one pump per project` };
  let primary, log;
  try {
    primary = primaryOf(project);
    log = path.join(monitorDir(project), 'pump.log');
  } catch (e) { return { code: 1, line: `pump did not start: ${e.message}` }; }
  const carry = opts.continuous && opts['carry-session'] === undefined ? sessionArg(session) : null;
  const argv = [script, 'pump', ...pumpArgs(opts), '--project', primary, ...(carry ? ['--carry-session', carry] : [])];
  const deadline = Date.now() + waitMs;
  const pid = await start(argv, { cwd: primary, log, waitMs });
  if (!pid) return { code: 1, line: `pump did not start: ${lastLine(log)}` };
  // The lock holder names the pump: the pid the stager saw, once that pump has taken the lock.
  for (;;) {
    const held = await probe(project);
    if (held?.pid === pid) return { code: 0, line: `pump started (process ${pid}); output in ${log}` };
    if (!alive(pid)) return { code: 1, line: `pump did not start: ${lastLine(log)}` };
    if (Date.now() >= deadline) {
      // DH-2279: a held lock with no pid is a holder too busy to answer, as our pump is in its first cycle on a loaded
      // machine; our pump is still alive, so it is kept rather than ended.
      if (held && !(held instanceof Error) && held.pid === null) {
        return { code: 0, line: `pump started (process ${pid}); the pump lock's holder was too busy to confirm its process; output in ${log}` };
      }
      // A pump still starting when the wait ends is ended, so "did not start" stays true.
      try { process.kill(pid); } catch { /* already gone */ }
      return { code: 1, line: `pump did not start: ${lastLine(log)}` };
    }
    await new Promise((r) => setTimeout(r, 100));
  }
}
