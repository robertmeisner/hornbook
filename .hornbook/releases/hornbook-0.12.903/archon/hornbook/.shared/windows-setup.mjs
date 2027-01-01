// DH-3011: a failed deferred setup on Windows may be tried again only when nothing of it can still run. This looks at the
// computer's processes until one look explains every process newer than the gate, or says what stood in the way.
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const WINDOW_MS = 10_000; // no look starts later than this after the first one
const PAUSE_MS = 1000;
const NAMES = 10;

// The names travel in base64, so no character of one can break the answer or the console's encoding.
function processList() {
  const root = process.env.SystemRoot;
  if (process.platform !== 'win32' || !/^[a-z]:\\/i.test(root)) return null;
  const system = path.join(root, 'System32');
  const script = `$ErrorActionPreference = 'Stop'
    $query = [System.Management.ManagementObjectSearcher]::new("SELECT ProcessId,ParentProcessId,CreationDate,Name FROM Win32_Process")
    $rows = foreach ($p in $query.Get()) {
      if ($p.ProcessId -in 0,4) { continue }
      $time = [System.Management.ManagementDateTimeConverter]::ToDateTime($p.CreationDate).ToUniversalTime()
      $micros = [long](($time.Ticks - 621355968000000000L) / 10)
      $name = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$p.Name))
      '[{0},{1},{2},"{3}"]' -f $p.ProcessId,$p.ParentProcessId,$micros,$name
    }
    [Console]::Write('[' + ($rows -join ',') + ']')`;
  return spawnSync(path.join(system, 'WindowsPowerShell/v1.0/powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', script], {
    cwd: system, env: { SystemRoot: root, PATH: system }, encoding: 'utf8', timeout: 5000, maxBuffer: 1024 * 1024, windowsHide: true,
  });
}

// One look, complete in itself: the processes it cannot explain, or null when the query gave no usable answer.
function unexplained(result, gatePid, setupPid) {
  if (result?.status !== 0 || result.error || result.stderr) return null;
  let rows;
  try { rows = JSON.parse(result.stdout); } catch { return null; }
  if (!Array.isArray(rows) || !rows.every((row) => Array.isArray(row) && row.length === 4
    && row.slice(0, 3).every((x) => Number.isSafeInteger(x) && x > 0) && typeof row[3] === 'string')) return null;
  const byId = new Map(rows.map((row) => [row[0], row]));
  const gate = byId.get(gatePid)?.[2];
  if (!gate || byId.size !== rows.length
    || !rows.some(([id, parent, start]) => id === result.pid && parent === gatePid && start > gate)) return null;
  // Each newer process must trace through strictly older live parents to the gate or an earlier process.
  // A missing helper or reused parent PID breaks that chain, even if the worker closed both pipes.
  const traced = ([id, parent, start]) => id === gatePid || start < gate || (byId.get(parent)?.[2] < start && traced(byId.get(parent)));
  return rows.filter((row) => row[0] === setupPid || !traced(row));
}

// null when one look alone explains every newer process, else what stood in the way, for the round's record. Two looks are
// never combined: a process of the earlier one may have started another in between. While a program still holds the
// setup's output (`open`), one look only names what is there and nothing clears the setup.
export function windowsSetupLeft({ setup, open = false, gate = process.pid, query = processList, now = () => performance.now(),
  pause = (ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } }) {
  const first = now();
  let left = unexplained(query(), gate, setup);
  while (!open && left?.length && now() - first + PAUSE_MS <= WINDOW_MS) {
    pause(PAUSE_MS);
    if (now() - first > WINDOW_MS) break; // the pause took longer than asked
    left = unexplained(query(), gate, setup);
  }
  if (!open && left?.length === 0) return null;
  const said = open ? ["the failed setup's output was still open"] : [];
  if (!left) said.push('hb could not find out what still runs');
  else if (left.length) {
    const names = left.slice(0, NAMES).map(([id, , , name]) => `${Buffer.from(name, 'base64').toString('utf8').replace(/[\p{C}\p{Z}]+/gu, ' ').trim() || 'unnamed program'} (pid ${id})`);
    said.push(`after the failed setup hb could not rule out that these belong to it: ${names.join(', ')}${left.length > NAMES ? ` and ${left.length - NAMES} more` : ''}`);
  }
  return said.join('; ');
}
