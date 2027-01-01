// Test only, never shipped (DH-174). A cleanup may end a numbered process only when it can prove that the number still
// names the process the fixture started: it accepts only a start time that the process wrote about itself at its start, and
// reads that same record. A test may read another process's time only to show that a mismatch is refused; no test ends a
// process with a time read from another process. Where the record holds no start time, a moment at which the process was
// surely running takes its place (stillRuns below).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { psStat } from './ps-stat.mjs';
import { endTree } from '../components/backlog/lib/process-tree.mjs';

const WINDOWS = process.platform === 'win32';
const LINUX = process.platform === 'linux';
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; } };

// The start time the live process reports for itself, as text: Windows in 100-nanosecond file-time units, Linux in clock
// ticks from /proc/<pid>/stat, elsewhere ps lstart (one-second resolution). A process that is not running has none.
export function startTimeOf(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  if (WINDOWS) {
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToFileTimeUtc()`], { encoding: 'utf8', windowsHide: true });
    return r.status === 0 && /^\d+$/.test(r.stdout.trim()) ? r.stdout.trim() : null;
  }
  if (LINUX) {
    try {
      // The comm field may hold spaces and parentheses, so the fields after it start at the last ')'.
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      return fields[0] === 'Z' || fields[0] === 'X' ? null : fields[19] ?? null;
    } catch { return null; }
  }
  const stat = psStat(pid);
  return stat && !stat.zombie ? stat.startTime : null;
}

// A start time of startTimeOf in milliseconds on the clock of moment(): a Windows file time counts from 1601.
function startedAt(time) {
  if (WINDOWS) return Number(time) / 1e4 - 11644473600000;
  return LINUX ? Number(time) * 10 : Date.parse(time);
}

// Now, in milliseconds on the clock the system gives start times in: since boot on Linux, elsewhere since 1970. Linux
// start times are never turned into wall time, because each time the wall clock is set the two move further apart, on
// WSL2 by seconds within a minute, and a live process would pass for a later one.
export const moment = () => (LINUX ? os.uptime() * 1000 : Date.now());

// A file's time and a start time come from clocks that differ by some milliseconds.
const CLOCK_SLACK_MS = 1000;

// Whether the process a test recorded still runs: a system may give its number to another program within seconds.
// `recorded` is the start time the process wrote about itself, or, for a record without one, a moment at which it was
// surely running, as a number: of moment(), or a wall time such as that of a file. A program that started after that
// moment is another one. On Linux a wall time is later than every start time since boot, so there the number alone
// decides; the quick reuse of numbers was measured on Windows. The time is read only when the number answers, because on
// Windows each read starts PowerShell. A number this user may not signal is not a process the test started. Without both
// times the number alone decides, so a failed read never passes for an ended process.
export function stillRuns(pid, recorded) {
  const answers = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
  if (!answers()) return false;
  if (!recorded) return true;
  const now = startTimeOf(pid);
  if (!now) return answers();
  return typeof recorded === 'number' ? !(startedAt(now) > recorded + CLOCK_SLACK_MS) : now === recorded;
}

// Ends the process the recorded time still names, and nothing when it does not. A stand-in process object follows the
// live process, so endTree's bounded waits end with it; a successful return means the stop was attempted, not that every
// process has exited. On Linux this reaches the recorded process, its linked descendants, and its group only if it leads that group.
export async function endRecordedPid(pid, recorded, { graceMs } = {}) {
  if (typeof recorded !== 'string' || startTimeOf(pid) !== recorded) return false;
  await endTree({ pid, signalCode: null, get exitCode() { return alive(pid) ? null : 0; } }, { graceMs });
  return true;
}
