// A finished task that only dependencies hold back in one release and not in the other (DH-3136): which moves into an
// ended stage hb upgrade may accept for that reason, and for the refused ones what settles the wait. Only task ids and
// stages leave this file, so the preview may report them too. A release without readable reasons covers nothing.
import { ended, landed } from '../components/backlog/lib/state.mjs';

// One release's reader as a question: the task as derived, or as it would be with the dependencies in `done` finished.
export const deriver = (state, model, repo, memo, ask = (id, read) => read()) => (id, done = []) => ask(id, (stack) => {
  if (!done.length) return state.deriveTask(model, id, { repo, memo, stack });
  const own = new Map(memo);
  own.delete(id);
  for (const dep of done) own.set(dep, { ...own.get(dep), stage: 'DONE' });
  return state.deriveTask(model, id, { repo, memo: own, stack });
});

// The dependencies the first gate that does not pass waits for, whether it waits for nothing else, and the task's stage
// once they are finished. A dependency without a card has no stage and is never read as finished.
function waitsOf(derive, id) {
  const reasons = derive(id).gates?.find((g) => !g.ok)?.reasons ?? [];
  const waits = reasons.map((r) => /^(?:direct record \S+: )?dependency (\S+) (?:is ([A-Z]+)(?=$|,)|does not exist$)/.exec(r)).filter(Boolean).map(([, dependency, stage]) => ({ task: id, dependency, ...(stage && { stage }) }));
  return waits.length ? { waits, only: waits.length === reasons.length, then: derive(id, waits.filter((w) => w.stage).map((w) => w.dependency)).stage } : null;
}

// For the moves { id, active, candidate } into or out of an ended stage: a map of id to { covered: true }, or to { waits }
// with the waits to settle. `active` and `candidate` are the two readers' derivers.
export function heldMoves(active, candidate, moves) {
  const moved = new Map(moves.map((m) => [m.id, m])), found = new Map();
  const covered = (id, seen = new Set()) => {
    const m = moved.get(id);
    if (!m?.active || ended(m.active) || m.candidate !== 'DONE' || seen.has(id)) return false;
    seen.add(id);
    const { children } = active(id);
    // A parent whose children had all finished before is held back by something else than their dependencies.
    if (children?.length) return children.some((c) => moved.has(c.id)) && children.every((c) => (moved.has(c.id) ? covered(c.id, seen) : ended(c.stage)));
    const held = waitsOf(active, id);
    return !!held?.only && held.then === 'DONE';
  };
  // In a chain the wait to settle is the one of the task that depends on the repaired or closed one directly.
  const settle = (derive, id, seen = new Set()) => (seen.has(id) || !seen.add(id) ? [] : (waitsOf(derive, id)?.waits ?? []).flatMap((w) => {
    if (!w.stage) return [w];
    const before = waitsOf(derive, w.dependency);
    return before && landed(before.then) ? settle(derive, w.dependency, seen) : [w];
  }));
  for (const { id, active: was, candidate: will } of moves) {
    if (!was || !will || !(ended(was) || ended(will))) continue;
    try { found.set(id, covered(id) ? { covered: true } : { waits: settle(ended(was) ? candidate : active, id) }); } catch { /* a reader that cannot say covers nothing */ }
  }
  return found;
}
