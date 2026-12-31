// Archon 0.21 keeps the checkout of a run that ended while a process of it went on (DH-3135). Only withdrawing that hold
// frees it, and a person does that once the processes are gone; hb names the run and the command and withdraws nothing.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { shellArg } from '../components/backlog/lib/format.mjs';
import { quotePs } from './util.mjs';

const ENDED = ['completed', 'failed', 'cancelled'];

export const HOLD_ADVICE = 'stop the processes it left, then withdraw its hold: ';
export function endedHold({ run, status }, what, bin, home, platform = process.platform) {
  const engine = platform === 'win32'
    ? `${home ? `$env:ARCHON_HOME=${quotePs(home)}; ` : ''}& ${quotePs(bin)}`
    : `${home ? `ARCHON_HOME=${shellArg(home)} ` : ''}${shellArg(bin)}`;
  return `an ended run (${status}) holds ${what}; ${HOLD_ADVICE}${engine} hold withdraw --run ${run} and start again; hb withdraws no hold itself`;
}

// A failure as the pump tells it: its first 300 characters, and on to the end of the command above, which a person copies.
export const shortFailure = (text) => text.slice(0, Math.max(300, text.match(/^.*? hold withdraw --run [\w-]+/s)?.[0].length ?? 0));

const real = (dir) => { try { return fs.realpathSync(dir); } catch { return null; } };
// The folder a start asked for: the adopted run's, the project's own, or the worktree of its branch.
function startFolder(read, argv, cwd) {
  const value = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : null);
  if (value('--adopt')) return read(['workflow', 'get', value('--adopt'), '--json'])?.working_path;
  if (argv.includes('--no-worktree')) return cwd;
  const list = spawnSync('git', ['worktree', 'list', '--porcelain'], { cwd, encoding: 'utf8', windowsHide: true, timeout: 30000 }).stdout ?? '';
  return list.split(/\r?\n\r?\n/).find((entry) => entry.split(/\r?\n/).includes(`branch refs/heads/${value('--branch')}`))?.match(/^worktree (.+)$/m)?.[1];
}

// The ended run whose hold refused this start or resume, { run, status }, or null. The refusal of a resume names the holder.
// That of a start says only that its slot is full, so the run holds Archon keeps are compared with the start's folder.
// `read` asks Archon for a JSON answer and gives null when there is none.
export function endedHolder(read, argv, refusal, cwd) {
  const ended = (run, folder) => {
    const row = read(['workflow', 'get', run, '--json']);
    return ENDED.includes(row?.status) && (!folder || real(row.working_path) === folder) ? { run, status: row.status } : null;
  };
  if (refusal?.holderRunId) return ended(refusal.holderRunId);
  if (!/\bslot is full\b/.test(refusal?.message ?? '')) return null;
  const holds = (read(['hold', 'list', '--json'])?.holds ?? []).filter((hold) => hold.target?.scope === 'run');
  const folder = holds.length ? real(startFolder(read, argv, cwd)) : null;
  if (!folder) return null;
  for (const { target } of holds) {
    const found = ended(target.runId, folder);
    if (found) return found;
  }
  return null;
}
