// DH-2743: the tasks a refused merge holds up, for the board of hb ui. The commands share the reader, so it has its own file.
import { currentWorkflow } from './names.mjs';

export { withMergeRefusal } from './merge-refusal.mjs';

const BUILD = 'hornbook-task', MERGE = 'hornbook-integrate';

// task -> { run, text, at }: each task whose newest build or merge verdict is a merge refused because of a check.
// verdicts: newest first; taskOf: the task of a row that names none itself.
export function refusedMerges({ verdicts, launches }, taskOf) {
  const out = new Map(), seen = new Set();
  let open = verdicts.filter((v) => v.refusal?.check).length;
  for (const v of verdicts) {
    if (!open) break;
    const launch = launches.get(v.run);
    if (v.refusal?.check) open--;
    if (![BUILD, MERGE].includes(currentWorkflow(v.workflow ?? launch?.workflow ?? ''))) continue;
    const task = launch?.task ?? launch?.deliveryLaunch?.task ?? v.mergeTask ?? taskOf(v);
    if (task && !seen.has(task) && v.refusal?.check) out.set(task, { run: v.run, ...v.refusal.check });
    seen.add(task);
  }
  return out;
}
