// DH-1605: hb pump --continuous runs the pump with no cycle limit through the hooks pump() takes, as observePump does,
// since src/pump.mjs cannot be edited now. A person's stop ends the process; only a hand-over starts a successor.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { observePump } from './pump-status.mjs';

// Hands over to `hb pump --continuous` on the hb now on disk, as reexecPump does for a finite pump, with no --cycles.
export async function reexecContinuous(project, { actor, builds, grooms, total, profile, land }, start = (cmd, argv, options) => spawn(cmd, argv, { ...options, windowsHide: true })) {
  const child = start(process.execPath, [process.argv[1], 'pump', '--as', actor, '--builds', String(builds), '--grooms', String(grooms), '--continuous',
    ...(total === undefined ? [] : ['--total', String(total)]), ...(profile === undefined ? [] : ['--profile', profile]), ...(land ? ['--land'] : []), '--project', project], { stdio: 'inherit' });
  await once(child, 'spawn'); // rejects with the child's `error` (spawn ENOENT)
  child.unref();
}

// pump()'s two lines that would name Infinity cycles, said for a pump with no limit.
const plain = (line) => line
  .replace(/^pump started for Infinity cycles/, 'pump started with no cycle limit')
  .replace(/the pump re-executes on the current hb for the Infinity cycles left$/, 'the pump re-executes on the current hb as a continuous pump');

// hb pump --continuous. Same arguments as observePump, less cycles and once; `start` replaces the successor's spawn.
export function continuousPump(project, actor, { say = (line) => console.log(`${new Date().toISOString().slice(11, 19)} ${line}`), start, ...options } = {}) {
  return observePump(project, actor, {
    ...options, cycles: Infinity, once: false, continuous: true,
    say: (line) => say(plain(line)),
    reexec: (args) => reexecContinuous(project, args, start),
  });
}
