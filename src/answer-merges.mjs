// DH-1711: the merges a paused hornbook-task run's worktree holds since its start commit, sorted for hb run --answer. A
// merge with exactly two parents whose second parent is on the integration ref is the coordinator's merge of the
// integration branch, which the commits gate accepts once answered-merges.json lists it; any other merge never passes.
import { git } from './util.mjs';

export const ANSWERED_MERGES = 'answered-merges.json';

// { integration: [{ merge, theirs }], other: [{ merge, parents }] } for the merges in <start>..HEAD of `worktree`.
export function answerMerges(worktree, start, ref) {
  const read = (...args) => {
    const r = git(worktree, ...args);
    if (!r.ok) throw new Error(`cannot read the merges in ${worktree} since ${start.slice(0, 7)}: ${r.stderr.trim()}`);
    return r.stdout.trim().split('\n').filter(Boolean);
  };
  const integration = [];
  const other = [];
  for (const line of read('rev-list', '--merges', '--parents', `${start}..HEAD`)) {
    const [merge, ...parents] = line.split(' ');
    const onRef = parents.length === 2 && git(worktree, 'merge-base', '--is-ancestor', parents[1], ref);
    if (onRef && onRef.status !== 0 && onRef.status !== 1) throw new Error(`cannot compare merge ${merge.slice(0, 7)} with ${ref}: ${onRef.stderr.trim()}`);
    if (onRef?.status === 0) integration.push({ merge, theirs: parents[1] });
    else other.push({ merge, parents });
  }
  return { integration, other };
}
