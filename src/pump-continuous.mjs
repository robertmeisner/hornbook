// DH-1605: hb pump --continuous runs the pump with no cycle limit through the hooks pump() takes, as observePump does,
// since src/pump.mjs cannot be edited now. A person's stop ends the process; only a hand-over starts a successor.
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { GROOMS, pumpLimitArgs } from './pump.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fenceSuccessor, handOver, sessionArg } from './pump-handoff.mjs';
import { observePump } from './pump-status.mjs';

// Hands over to `hb pump --continuous` on the hb now on disk, as reexecPump does for a finite pump, with no --cycles,
// and with the release, hb and session the successor must find (DH-1606).
export async function reexecContinuous(project, { actor, builds, grooms, total, economy, profile, land, lane, expectRelease, expectHb, carried }, start = (cmd, argv, options) => spawn(cmd, argv, { ...options, windowsHide: true })) {
  const child = start(process.execPath, [process.argv[1], 'pump', '--as', actor, ...pumpLimitArgs({ builds, grooms, economy }), '--continuous',
    ...(total === undefined ? [] : ['--total', String(total)]), ...(profile === undefined ? [] : ['--profile', profile]), ...(land ? ['--land'] : []), ...(lane === undefined ? [] : ['--lane', String(lane)]), '--project', project,
    ...(expectRelease === undefined ? [] : ['--expect-release', expectRelease]), ...(expectHb === undefined ? [] : ['--expect-hb', expectHb]),
    ...(sessionArg(carried) ? ['--carry-session', sessionArg(carried)] : [])], { stdio: 'inherit' });
  await once(child, 'spawn'); // rejects with the child's `error` (spawn ENOENT)
  child.unref();
  return child; // DH-1607: the hand-over checks that this child took over
}

// pump()'s two lines that would name Infinity cycles, said for a pump with no limit.
const plain = (line) => line
  .replace(/^pump started for Infinity cycles/, 'pump started with no cycle limit')
  .replace(/the pump re-executes on the current hb for the Infinity cycles left$/, 'the pump re-executes on the current hb as a continuous pump');

// hb pump --continuous. Same arguments as observePump, less cycles and once; `start` replaces the successor's spawn.
// carried: the agent session that started the chain's first pump; expectRelease and expectHb: what a successor must
// find before it takes the lock; handoff: the hand-over's clock, sleep and readers, for tests.
export async function continuousPump(project, actor, {
  say = (line) => console.log(`${new Date().toISOString().slice(11, 19)} ${line}`), start, carried = null, expectRelease, expectHb, handoff = {}, ...options
} = {}) {
  fenceSuccessor(project, { expectRelease, expectHb, carried, actor }, handoff);
  if (options.startup !== undefined || existsSync(join(homedir(), '.local/state/hornbook/startup'))) {
    const { continuousStartup } = await import('./startup.mjs');
    options = continuousStartup(project, actor, { ...options, grooms: options.grooms ?? GROOMS, land: options.land === true },
      expectRelease !== undefined || expectHb !== undefined, options.host);
  }
  return observePump(project, actor, {
    ...options, cycles: Infinity, once: false, continuous: true,
    say: (line) => say(plain(line)),
    reexec: (args, held) => handOver(project, args, held, { ...handoff, carried, say, spawn: (a) => reexecContinuous(project, a, start) }),
  });
}
