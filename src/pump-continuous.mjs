// DH-1605: hb pump --continuous runs the pump with no cycle limit through the hooks pump() takes, as observePump does,
// so src/pump.mjs knows no second kind. A person's stop ends the process; only a hand-over starts a successor.
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { GROOMS } from './pump.mjs';
import { fenceSuccessor, observeHandingOver, sayTimed } from './pump-handoff.mjs';

// pump()'s two lines that would name Infinity cycles, said for a pump with no limit.
const plain = (line) => line
  .replace(/^pump started for Infinity cycles/, 'pump started with no cycle limit')
  .replace(/the pump re-executes on the current hb for the Infinity cycles left$/, 'the pump re-executes on the current hb as a continuous pump');

// hb pump --continuous. Same arguments as limitedPump, less cycles and once. carried: the agent session that started the
// chain's first pump.
export async function continuousPump(project, actor, {
  say = sayTimed, carried = null, expectRelease, expectHb, ...options
} = {}) {
  fenceSuccessor(project, { expectRelease, expectHb, carried, actor }, options.handoff);
  if (options.startup !== undefined || existsSync(join(homedir(), '.local/state/hornbook/startup'))) {
    const { continuousStartup } = await import('./startup.mjs');
    options = continuousStartup(project, actor, { ...options, grooms: options.grooms ?? GROOMS, land: options.land === true },
      expectRelease !== undefined || expectHb !== undefined, options.host);
  }
  return observeHandingOver(project, actor, { ...options, carried, cycles: Infinity, once: false, continuous: true, say: (line) => say(plain(line)) }, say);
}
