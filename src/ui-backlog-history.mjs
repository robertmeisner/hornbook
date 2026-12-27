// DH-2876: the ledger history behind the pile-up marks and the pace on Live. A history read takes a while, so the page never
// waits for it and it never stands in the queue that answers tasks and the board: `read(project, args)` runs beside them
// (hb ui passes one that starts a process of its own).
import { ledgerHistory } from './flow-pace.mjs';

// A reader `(project) => rows | null`: what the last history read said, null before the first one. It reads each ledger
// revision once, one project at a time, and serves the older rows until the newer ones are there.
// shortcut: a failed read leaves the older rows until the next revision, add a timed retry if a mark is ever missed.
export function historyReader({ read, signal }) {
  const kept = new WeakMap(), queue = [];
  let busy = false;
  const pump = async () => {
    if (busy) return;
    busy = true;
    while (queue.length && !signal?.aborted) {
      const p = queue.shift();
      try { kept.get(p).rows = (await read(p, ledgerHistory(p))).history ?? []; } catch { /* no mark is no claim */ }
    }
    busy = false;
  };
  return (p) => {
    const entry = kept.get(p) ?? { rows: null, ledger: null };
    kept.set(p, entry);
    if (entry.ledger !== p.ledger) {
      entry.ledger = p.ledger;
      if (!queue.includes(p)) queue.push(p);
      pump();
    }
    return entry.rows;
  };
}
