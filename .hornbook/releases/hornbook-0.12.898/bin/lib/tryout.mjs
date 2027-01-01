// What a coordinator's confirmation of a hornbook-tryout list records on the task (DH-3070): a review of the reviewed
// change that holds the faults, and the decision on each of them.

const flat = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
const sentence = (value) => flat(value).replace(/[.\s]*$/, '.');

// A fault as the next build reads it: on one line, with the kept file of the tried repair named by its hash.
const findingText = ({ title, steps, expected, happened, inBase, repair }) => [
  sentence(title), `Steps: ${steps.map((s, i) => `${i + 1}) ${flat(s)}`).join(' ')}.`, `Expected: ${sentence(expected)}`, `Happened: ${sentence(happened)}`,
  inBase === 'yes' ? 'It was there before this change too.' : '',
  repair.patch ? `A repair was tried (${flat(repair.note)}): the reference with SHA-256 ${repair.sha256}.` : `No repair was tried: ${sentence(repair.none)}`,
].filter(Boolean).join(' ');

// The reviewer's verdict, findings and the coordinator's word on each. `setAside` maps a fault's number to the reason.
export function tryoutDecision({ faults }, setAside = {}) {
  const unknown = Object.keys(setAside).filter((id) => !faults.some((f) => f.id === id));
  if (unknown.length) throw new Error(`the list has no fault ${unknown.join(', ')}; it has ${faults.map((f) => f.id).join(', ') || 'none'}; nothing recorded`);
  const kept = faults.filter((f) => !Object.hasOwn(setAside, f.id));
  return {
    verdict: kept.some((f) => f.severity === 'blocker') ? 'request changes' : 'approve',
    findings: faults.map((f) => ({ id: f.id, severity: f.severity, text: findingText(f) })),
    dispositions: faults.map((f) => ({ finding: f.id, severity: f.severity,
      ...(Object.hasOwn(setAside, f.id) ? { disposition: 'rejected', reason: setAside[f.id] } : { disposition: 'accepted', reason: 'found by a tryout and confirmed by the coordinator' }) })),
  };
}

// Why a list no longer fits its task, with the way on; null when it fits. `derived` is the task as the ledger has it,
// `faults` how many faults the list holds;
// `resume` says who may lift its pause and with which command.
export function tryoutMisfit(derived, { id, head, faults, file, actor, resume }) {
  const list = `Nothing recorded; the list is in ${file}.`;
  if (['DONE', 'CLOSED'].includes(derived.stage) && !faults) return `${id} is finished (${derived.stage}) and its tryout found no fault, so there is nothing to hand on. ${list}`;
  if (['DONE', 'CLOSED'].includes(derived.stage)) return `${id} is finished (${derived.stage}), so its tryout comes too late for a repair in it. ${list} Next: put the faults that matter into a new task with hb task new`;
  if (derived.condition === 'PAUSED') return `${id} is paused. ${list} Next: ${resume()} Then confirm the list again`;
  if (!derived.reviewedHead) return `${id} has no reviewed change now: since the tryout it was sent back or its scope changed, and it is at ${derived.stage}. ${list} Next: when its next build passed its review, try it out as it is then with hb run hornbook-tryout --task ${id} --as ${actor}`;
  if (derived.reviewedHead !== head) return `${id} was reviewed again since: its reviewed head is ${derived.reviewedHead.slice(0, 12)}, and the tryout used ${head.slice(0, 12)}. ${list} Next: when the change passed its review, try it out as it is then with hb run hornbook-tryout --task ${id} --as ${actor}`;
  return null;
}
