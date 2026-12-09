// A ledger push that loses the ref lock to another writer, as git 2.56 words it: the lock text is the reason on the
// rejection line and is printed again on an `error:` line. Real git does not print this for a local bare remote, so the
// push is answered here after the other writer has really moved the ledger. `node --import <this file URL> task.mjs`
// with HB_TEST_RACE=once|always|<n> (the first n pushes) and HB_TEST_RACE_OTHER=<clone> does it to the ledger pushes of
// the program; with HB_TEST_RACE_FILE=<ledger path> each rival write changes that path, else it is an empty commit.
// Without them, and when node --test loads this file, it does nothing.
import cp from 'node:child_process';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { setGitSpawn } from '../components/backlog/lib/ledger.mjs';

const LEDGER = 'refs/heads/hb/backlog';
// The `<commit>:refs/heads/hb/backlog` argument of a ledger push, else undefined.
export const ledgerPush = (command, args) => (command === 'git' && args[0] === 'push' ? args.find((a) => a.endsWith(`:${LEDGER}`)) : undefined);

// Another writer moves origin's ledger by one commit from its clone `other`: an empty commit, or one that changes `file`
// (its content is the parent's id, so every write changes it). Returns the old and the new ledger commit.
export function rivalWrite(other, file) {
  const git = (args, env) => cp.execFileSync('git', args, { cwd: other, encoding: 'utf8', windowsHide: true, ...(env && { env: { ...process.env, ...env } }) }).trim();
  git(['fetch', '-q', 'origin', `+${LEDGER}:refs/remotes/origin/hb/backlog`]);
  const old = git(['rev-parse', 'refs/remotes/origin/hb/backlog']);
  let tree = `${old}^{tree}`;
  if (file) {
    const index = { GIT_INDEX_FILE: path.join(other, '.git', 'race-index') };
    git(['read-tree', old], index);
    const blob = cp.execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: other, input: old, encoding: 'utf8', windowsHide: true }).trim();
    git(['update-index', '--add', '--cacheinfo', `100644,${blob},${file}`], index);
    tree = git(['write-tree'], index);
  }
  const moved = git(['commit-tree', tree, '-p', old, '-m', file ? `concurrent write of ${file}` : 'concurrent write']);
  git(['push', '-q', 'origin', `${moved}:${LEDGER}`]);
  return { old, moved };
}

export function lostLock(other, spec, file) {
  const { old, moved } = rivalWrite(other, file);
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
  const limit = mode === 'once' ? 1 : mode === 'always' ? Infinity : Number(mode);
  let raced = 0;
  cp.spawnSync = function spawnSync(command, args, options) {
    const spec = ledgerPush(command, args);
    if (!spec || raced >= limit) return original.call(this, command, args, options);
    raced++;
    return lostLock(process.env.HB_TEST_RACE_OTHER, spec, process.env.HB_TEST_RACE_FILE);
  };
  syncBuiltinESMExports();
}
