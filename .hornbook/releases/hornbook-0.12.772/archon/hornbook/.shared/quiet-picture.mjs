// DH-2909: the picture of a check that printed nothing for its silent time (checkQuietSeconds), taken before the check is
// ended: its own processes as a tree with command lines, the state and processor time of their threads where the system
// tells them, and the end of its output. Two copies of this file are shipped, byte-identical: components/backlog/lib
// (landing checks and src) and components/workflows/.shared (gate.mjs).
import fs from 'node:fs';
import { runTimed } from './process-tree.mjs';

const WINDOWS = process.platform === 'win32';
// PowerShell alone can take several seconds to start on a busy Windows machine; ps answers in milliseconds.
const LIMIT_MS = Number(process.env.HB_TEST_QUIET_LIMIT_MS) || (WINDOWS ? 20000 : 5000);
const COMMAND_CHARS = 1000, OUTPUT_CHARS = 4000;

// What every place says of such a check; `quiet` is its record's { seconds, picture }.
export const stoodStill = (quiet) => `stood still for ${quiet.seconds} s`;
export const stoodStillSeen = (quiet, picture = quiet.picture) => `${stoodStill(quiet)}${picture ? `; picture ${picture}` : ''}`;

const powershell = (script) => ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', `[Console]::OutputEncoding=[Text.Encoding]::UTF8; ${script}`];
const seconds = (hundredNanoseconds) => `${(Number(hundredNanoseconds) / 1e7).toFixed(2)} s`;

// The output of one listing program, or an Error that says in a few words why there is none.
function listing([program, ...args]) {
  const r = runTimed(program, args, { timeout: LIMIT_MS, maxBuffer: 32 * 1024 * 1024, env: WINDOWS ? process.env : { LC_ALL: 'C', TZ: 'UTC' } });
  if (r.status === 0) return r.stdout;
  throw new Error(r.error?.code === 'ETIMEDOUT' ? `no answer within ${LIMIT_MS / 1000} s` : r.error ? r.error.message : `exit ${r.status ?? r.signal}`);
}

// Every process of this computer. Only ps's own columns are asked for, so no environment value can be among them.
function processes() {
  // Test seam: the program that stands in for the list, as a JSON argv.
  const standIn = process.env.HB_TEST_QUIET_LIST && JSON.parse(process.env.HB_TEST_QUIET_LIST);
  if (WINDOWS) {
    const text = listing(standIn || powershell(`Get-CimInstance Win32_Process | ForEach-Object { '{0} {1} {2} {3} {4}' -f $_.ProcessId, $_.ParentProcessId, $(if ($_.CreationDate) { $_.CreationDate.ToFileTimeUtc() } else { 0 }), ([long]$_.KernelModeTime + [long]$_.UserModeTime), $(if ($_.CommandLine) { $_.CommandLine -replace '\\s+', ' ' } else { $_.Name }) }`));
    return [...text.matchAll(/^(\d+) (\d+) (\d+) (\d+) (.*?)\r?$/gm)].map(([, pid, parent, born, cpu, command]) => ({ pid: +pid, parent: +parent, born: BigInt(born), told: `cpu ${seconds(cpu)}`, command }));
  }
  const text = listing(standIn || ['/bin/ps', '-A', '-ww', '-o', 'pid=', '-o', 'ppid=', '-o', 'pgid=', '-o', 'state=', '-o', 'time=', '-o', 'args=']);
  return [...text.matchAll(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(.*)$/gm)].map(([, pid, parent, group, state, cpu, command]) => ({ pid: +pid, parent: +parent, group: +group, told: `${state} cpu ${cpu}`, command }));
}

// Linux: each thread of a process, in the 1/100 s ticks every Linux reports to programs.
function linuxThreads(pid) {
  try {
    return fs.readdirSync(`/proc/${pid}/task`).flatMap((id) => {
      try {
        const stat = fs.readFileSync(`/proc/${pid}/task/${id}/stat`, 'utf8'), end = stat.lastIndexOf(')'), field = stat.slice(end + 2).split(' ');
        let waits = '';
        try { waits = fs.readFileSync(`/proc/${pid}/task/${id}/wchan`, 'utf8').trim(); } catch { /* hidden on this computer */ }
        return [`thread ${id} ${stat.slice(stat.indexOf('(') + 1, end)} ${field[0]} ${waits && waits !== '0' ? `in ${waits} ` : ''}user ${field[11] / 100} s, system ${field[12] / 100} s`];
      } catch { return []; } // it ended meanwhile
    });
  } catch (e) { return [`threads: not read, ${e.code ?? e.message}`]; }
}

// Windows and macOS tell the threads of several processes in one more listing.
function otherThreads(pids) {
  const text = listing(WINDOWS
    ? powershell(`Get-Process -Id ${pids.join(',')} -ErrorAction SilentlyContinue | ForEach-Object { $p = $_.Id; $_.Threads | ForEach-Object { 'pid {0} thread {1} {2} {3} user {4:n2} s, system {5:n2} s' -f $p, $_.Id, $_.ThreadState, $(if ($_.ThreadState -eq 'Wait') { $_.WaitReason }), $_.UserProcessorTime.TotalSeconds, $_.PrivilegedProcessorTime.TotalSeconds } }; exit 0`)
    : ['/bin/ps', '-M', '-p', pids.join(',')]);
  return ['threads:', ...text.trimEnd().split(/\r?\n/).map((l) => `  ${l}`)];
}

// The check's processes: `root` and what it started, and every other member of `group`, whose leader is hb's own runner.
function tree({ root, group }) {
  const all = processes(), at = new Map(all.map((p) => [p.pid, p])), own = new Set();
  // Windows gives a freed number to a new process: one born before its parent has another parent.
  const parentOf = (p) => { const parent = at.get(p.parent); return parent && !(p.born < parent.born) ? parent : null; };
  const isOwn = (p) => p && (own.has(p.pid) || p.pid === root || (group !== undefined && p.group === group && p.pid !== group));
  for (let size = -1; size !== own.size;) { size = own.size; for (const p of all) if (isOwn(p) || isOwn(parentOf(p))) own.add(p.pid); }
  if (!own.size) return ['processes: none of the check is left'];
  const lines = ['processes:'], left = new Set(own);
  const show = (p, indent) => {
    if (!left.delete(p.pid)) return;
    lines.push(`${indent}pid ${p.pid} ${p.told} ${p.command.length > COMMAND_CHARS ? `${p.command.slice(0, COMMAND_CHARS)}…` : p.command}`);
    if (process.platform === 'linux') lines.push(...linuxThreads(p.pid).map((l) => `${indent}    ${l}`));
    for (const c of all) if (parentOf(c) === p && own.has(c.pid)) show(c, `${indent}  `);
  };
  for (const p of all) if (own.has(p.pid) && !own.has(parentOf(p)?.pid)) show(p, '  ');
  if (process.platform !== 'linux') lines.push(...part('threads', () => otherThreads([...own])));
  return lines;
}

// A part that cannot be read says so in one line, and nothing here ever throws: the check is ended whatever happens.
function part(name, read) {
  try { return read(); } catch (e) { return [`${name}: not read, ${String(e?.message ?? e).split(/\r?\n/)[0]}`]; }
}

export function quietPicture({ root, group, seconds: silent, output }) {
  return `${[
    `${new Date().toISOString()} the check ${stoodStill({ seconds: silent })} (checkQuietSeconds): it printed nothing in that time`,
    ...part('processes', () => tree({ root, group })),
    ...part('output', () => { const text = String(output()); return text.trim() ? ['end of the output:', text.slice(-OUTPUT_CHARS).trimEnd()] : ['output: the check printed nothing']; }),
  ].join('\n')}\n`;
}
