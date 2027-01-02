// `hb slot` (DH-2867): waits for a heavy-check slot, or with --short for a small place, runs a command there and gives the
// place back. The command stays in this process's group, so whoever ends the whole group ends it too.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import tty from 'node:tty';
import { acquireHeavyCheck, ADMITTED_ENV, CUSTODY_ENV, POOL_CUSTODY_ENV, heavyCheckSettings, heavyWorkers, processIdentity, smallPlaces, WORKERS_ENV } from '../components/backlog/lib/heavy-checks.mjs';
import { HELP } from './help-text.mjs';

const WINDOWS = process.platform === 'win32';
const codeOf = (signal) => 128 + (os.constants.signals[signal] ?? 0);

// The .cmd or .bat file Windows finds under this name, or null: spawn starts neither, and cmd.exe has no exit code of its
// own for a program that does not exist.
function batchFile(name) {
  const names = /\.(cmd|bat)$/i.test(name) ? [name] : [`${name}.cmd`, `${name}.bat`];
  const dirs = /[\\/]/.test(name) ? [''] : (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  return dirs.flatMap((dir) => names.map((n) => path.resolve(dir, n))).find((file) => fs.existsSync(file)) ?? null;
}

const quoted = (arg) => `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;

// The started child, or the error that kept it from starting: an error thrown here, or one that arrives as 'error'.
function start(command, args, env) {
  let child;
  try { child = spawn(command, args, { stdio: 'inherit', env, windowsHide: true }); } catch (error) { child = { error }; }
  const batch = WINDOWS && !child.pid ? batchFile(command) : null;
  if (!batch) return child;
  child.on?.('error', () => {});
  const line = `"${[batch, ...args].map(quoted).join(' ')}"`;
  return spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', line], { stdio: 'inherit', env, windowsHide: true, windowsVerbatimArguments: true });
}

// A holder of a place, or null: the caller holds one already, the limit is off, or none can be taken.
async function takePlace(short) {
  if (process.env[ADMITTED_ENV] || process.env[CUSTODY_ENV]) return null;
  const project = process.cwd();
  try {
    if (heavyCheckSettings(process.env, project).limit === 0) return null;
    const holder = await acquireHeavyCheck({ project, run: process.env.WORKFLOW_ID || `slot-${process.pid}`, env: short ? smallPlaces() : process.env, kind: 'test-command', short });
    return holder.slot === null ? null : holder;
  } catch (e) {
    console.error(`heavy checks: cannot use the slot store: ${e.message}; running without a slot`);
    return null;
  }
}

// Ends the process, except for a request for help, which it rewrites to `hb help slot` for the caller to answer.
export async function slotMain(argv) {
  const args = [...argv];
  let short = false;
  while (args[0] === '--short') { short = true; args.shift(); }
  const named = args[0] === '--pool';
  const pool = named ? args.splice(0, 2)[1] : null;
  if (named && (short || !pool || args[0] !== '--')) {
    console.error(`hb slot: use --pool <name> -- <command> without --short or another pool\nusage: ${HELP.slot}`);
    process.exit(2);
  }
  if (args[0] === '--help' || args[0] === '-h') { process.argv.splice(2, Infinity, 'help', 'slot'); return; }
  const unknown = args[0]?.startsWith('-') && args[0] !== '--' ? args[0] : null;
  if (args[0] === '--') args.shift();
  const [command, ...rest] = args;
  if (unknown || !command) {
    console.error(`hb: ${unknown ? `unknown option '${unknown}'` : 'hb slot needs a command to run'}\nusage: ${HELP.slot}`);
    process.exit(2);
  }

  let child;
  // A terminal, and Windows always, sends its interrupt to the command as well: a second one makes some test runners quit at once.
  const interrupted = WINDOWS || [0, 1, 2].some((fd) => tty.isatty(fd));
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => {
    if (!child) process.exit(codeOf(signal));
    if (signal !== 'SIGINT' || !interrupted) child.kill?.(signal);
  });

  let holder;
  try { holder = named ? await (await import('./slot-pools.mjs')).namedPlaces(pool) : await takePlace(short); }
  catch (error) {
    console.error(`hb slot: ${error.message}`);
    process.exit(2);
  }
  // hb's own switch for a Bun-built hb would turn a Bun-built command into Bun, as in the agent pool.
  const { BUN_BE_BUN, ...env } = process.env;
  if (named) env.HB_SLOT_POOL = pool;
  if (holder && (!named || holder.machine)) {
    env[ADMITTED_ENV] = '1';
    env[WORKERS_ENV] = String(short ? 1 : heavyWorkers({ cores: os.availableParallelism(), limit: heavyCheckSettings(process.env, process.cwd()).limit }));
  }
  if (holder?.custody) env[named && env[CUSTODY_ENV] ? POOL_CUSTODY_ENV : CUSTODY_ENV] = holder.custody;
  child = start(command, rest, env);
  // Recorded, so that a later waiter can tell when the command has ended and end what it left running.
  const failedWatch = child.pid && holder?.supervise(processIdentity(child.pid)) === false && named;
  if (failedWatch) child.kill('SIGKILL');
  const code = await new Promise((resolve) => {
    const failed = (e) => {
      console.error(`hb slot: cannot start ${command}: ${e.code === 'ENOENT' ? 'no such program' : e.message}`);
      resolve(e.code === 'ENOENT' ? 127 : 126);
    };
    if (child.error) return failed(child.error);
    child.once('error', failed);
    child.once('exit', (status, signal) => resolve(status ?? codeOf(signal)));
  });
  holder?.releaseSync();
  // Never settles: hb must not go on to read the command's arguments as its own.
  return new Promise(() => process.stderr.write('', () => process.exit(failedWatch ? 126 : code)));
}
