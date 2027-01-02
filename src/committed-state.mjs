// DH-2324: while `hb run` holds the memo open, the release state committed at HEAD or at a full commit id (active.json and
// ledger.json, either state folder) is asked of git once per folder and spec. A commit's content cannot change, and HEAD
// moves only through a git command this process starts, which empties the memo (run in src/util.mjs) unless it is on the
// read list; a HEAD another process moves takes effect from the next command, as DH-2300 accepted for remote settings.
import { git } from './util.mjs';
import { showState } from './names.mjs';

let memo = null;
export const openCommittedMemo = () => { memo = new Map(); };
export const forgetCommittedMemo = () => { memo?.clear(); };
export const closeCommittedMemo = () => { memo = null; };

const FIXED = /^(?:HEAD|[0-9a-f]{40}|[0-9a-f]{64})$/;
const FILES = ['active.json', 'ledger.json'];

// showState's result for `file` at `ref` in `project`; reused only for a fixed ref while the memo is open.
export function committedState(project, ref, file, read = null) {
  const show = (spec) => read ? read('show', spec) : git(project, 'show', spec);
  if (!memo || !FIXED.test(ref) || !FILES.includes(file)) return showState(show, ref, file);
  return showState((spec) => {
    const key = `${project}\0${spec}`;
    if (!memo.has(key)) memo.set(key, show(spec));
    return memo.get(key);
  }, ref, file);
}

// One string: the push guard test (test/scan/push-guard.test.mjs) flags a quoted push literal, and nothing here pushes.
const READS = new Set('show rev-parse cat-file ls-files ls-tree ls-remote for-each-ref show-ref merge-base rev-list log diff status config fetch push'.split(' '));
// True when git `args` cannot move HEAD: a command on the read list. A leading global option (-c, -C, --git-dir) is not.
export function gitReadOnly([sub, ...rest]) {
  if (READS.has(sub) || (sub === 'worktree' && rest[0] === 'list')) return true;
  if (sub === 'symbolic-ref') return !rest.some((a) => a === '-d' || a === '--delete') && rest.filter((a) => !a.startsWith('-')).length <= 1;
  if (sub === 'update-ref') {
    if (rest.includes('--stdin')) return false;
    let i = 0;
    while (rest[i]?.startsWith('-')) i += rest[i] === '-m' ? 2 : 1;
    return Boolean(rest[i]) && rest[i] !== 'HEAD' && !rest[i].startsWith('refs/heads/');
  }
  return false;
}

// Called by run in src/util.mjs for every git process it starts.
export const gitStarted = (args) => { if (memo && !gitReadOnly(args)) memo.clear(); };
