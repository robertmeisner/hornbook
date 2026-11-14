// A ledger push that loses the ref lock to another writer, as git 2.56 words it: the lock text is the reason on the
// rejection line and is printed again on an `error:` line. Real git does not print this for a local bare remote, so the
// push is answered here after the other writer has really moved the ledger. `node --import <this file URL> task.mjs`
// with HB_TEST_RACE=once|always and HB_TEST_RACE_OTHER=<clone> does it to every ledger push of the program; without
// them, and when node --test loads this file, it does nothing.
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { setGitSpawn } from '../components/backlog/lib/ledger.mjs';

const LEDGER = 'refs/heads/hb/backlog';
// The `<commit>:refs/heads/hb/backlog` argument of a ledger push, else undefined.
export const ledgerPush = (command, args) => (command === 'git' && args[0] === 'push' ? args.find((a) => a.endsWith(`:${LEDGER}`)) : undefined);

export function lostLock(other, spec) {
  const git = (...a) => cp.execFileSync('git', a, { cwd: other, encoding: 'utf8', windowsHide: true }).trim();
  git('fetch', '-q', 'origin', `+${LEDGER}:refs/remotes/origin/hb/backlog`);
  const old = git('rev-parse', 'refs/remotes/origin/hb/backlog');
  const moved = git('commit-tree', `${old}^{tree}`, '-p', old, '-m', 'concurrent write');
  git('push', '-q', 'origin', `${moved}:${LEDGER}`);
  const lock = `cannot lock ref '${LEDGER}': is at ${moved} but expected ${old}`;
  return {
    moved,
    status: 1,
    signal: null,
    stdout: `To origin\n!\t${spec}\t[remote rejected] (${lock})\nDone\n`,
    stderr: `error: ${lock}\nerror: failed to push some refs to 'origin'\n`,
  };
}
// Runs fn with the first ledger push of casWrite answered by answer(spec); every other git start runs for real.
export const withFirstPush = (answer, fn) => {
  let first = true;
  setGitSpawn({ spawn: (command, args, options) => {
    const spec = ledgerPush(command, args);
    if (!spec || !first) return cp.spawnSync(command, args, { ...options, windowsHide: true });
    first = false;
    return answer(spec);
  } });
  try { return fn(); } finally { setGitSpawn(); }
};

const mode = process.env.HB_TEST_RACE;
if (mode) {
  const original = cp.spawnSync;
  let raced = false;
  cp.spawnSync = function spawnSync(command, args, options) {
    const spec = ledgerPush(command, args);
    if (!spec || (raced && mode === 'once')) return original.call(this, command, args, options);
    raced = true;
    return lostLock(process.env.HB_TEST_RACE_OTHER, spec);
  };
  syncBuiltinESMExports();
}
