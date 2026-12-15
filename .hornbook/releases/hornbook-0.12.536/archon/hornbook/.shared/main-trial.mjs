// DH-2170: the stop check's trial of the task head merged with the fetched integration tip. This module holds the parts
// that need no gate internals: when the trial is skipped, how its failing test files are classified and the texts it
// writes. gate.mjs runs the git commands and the checks and wires the result into the stop check.

// More failing files than this is no evidence about one change (a broken checkout, setup or machine): the trial is skipped.
export const MAX_FAILING = 20;

// The reason the trial does not run, or null when it runs. Checked in the order of the work: the quick tier, the fetch,
// whether the tip is already in the task head, then the merge.
export function skipReason({ quick, fetchError = null, ancestor = false, conflict = false, integration }) {
  if (!quick) return 'the project has no quick tier';
  if (fetchError !== null) return `the fetch of origin/${integration} failed: ${fetchError}`;
  if (ancestor) return `origin/${integration} is already in the task head`;
  if (conflict) return `the task head conflicts with origin/${integration}; hornbook-conflict handles that at landing`;
  return null;
}

// Each failing test file of the trial, by its two lone runs: `merged` alone on the merged tree and `tip` alone on the
// integration tip ('passed', 'failed' or null when it gave no result). One that passes alone on the merged tree failed
// only under load; one that fails alone on the tip too is main's own; every other is the change's own failure.
export function classifyTrial(failing, merged, tip) {
  const out = { own: [], mains: [], load: [] };
  for (const id of failing) {
    if (merged[id] === 'passed') out.load.push(id);
    else if (tip[id] === 'failed') out.mains.push(id);
    else out.own.push(id);
  }
  return out;
}

// The `run:` item for the builder's next try.
export function runItem({ integration, tip, files, log }) {
  const ref = `origin/${integration}`;
  return `run: main trial: ${files.join(', ')} ${files.length === 1 ? 'fails' : 'fail'} once this change is merged with ${ref} (${tip.slice(0, 12)}), and not on ${ref} alone (log ${log}). `
    + `The test is on ${ref}: read it with git show ${ref}:<file>. `
    + `Fix it in this task's own files, without merging, rebasing or cherry-picking ${ref} into the task branch, then report complete again`;
}

// The main-trial.json record. `state` is passed, failed or skipped; a skip names its reason and changes nothing.
export function trialRecord({ state, reason = null, integration = null, tip = null, mergedTree = null, failing = [], mains = [], load = [], log = null, ...rest }) {
  return { state, reason, integration, tip, mergedTree, failing, mainsOwn: mains, loadOnly: load, log, ...rest };
}
