import { validateReceipt } from '../components/backlog/lib/state.mjs';

// The tasks one landed lane brought in: its landed steps and those it found already on the branch, without a given-up one.
export function landedTasks(l) {
  const given = new Set((l.givenUp ?? []).map((g) => g?.task));
  return [...(l.steps ?? []).slice(0, l.landedSteps ?? l.steps?.length), ...(l.contained ?? [])].map((s) => s?.task).filter((t) => t && !given.has(t));
}

export function landedPrefix(lane) {
  if (lane?.outcome !== 'landed' || !Array.isArray(lane.steps) || !Array.isArray(lane.givenUp ?? [])) return [];
  const n = lane.landedSteps ?? lane.steps.length;
  if (!Number.isInteger(n) || n < 1 || n > lane.steps.length) return [];
  return lane.steps.slice(0, n);
}

export function landingIndex(lanes) {
  const index = new Map();
  for (const lane of lanes) {
    if (lane.outcome !== 'landed') continue;
    index.set(lane.id, index.has(lane.id) ? null : lane);
  }
  return index;
}

export function landingTimes(receipts, index, timestamp) {
  const valid = receipts.filter(r => !validateReceipt(r).length);
  const accepted = receipts.find(r => r.type === 'owner-decision' && r.outcome === 'accept');
  if (!accepted?.verify || !valid.includes(accepted)) return null;
  const verify = valid.find(r => r.type === 'verify' && r.file === accepted.verify);
  const lane = verify?.run && index?.get(verify.run);
  const steps = landedPrefix(lane);
  if (!steps.length || steps.at(-1)?.merge !== verify.integrated || lane.givenUp?.some(g => g?.task === verify.task)) return null;
  const matches = steps.filter(s => s?.task === verify.task);
  const [step] = matches;
  if (matches.length !== 1 || !verify.range?.base || !verify.range.head || !verify.integrated || !verify.reviewedHead || step.base !== verify.range.base
    || step.merge !== verify.range.head || step.reviewedHead !== verify.reviewedHead) return null;
  const start = timestamp(lane.at), end = timestamp(verify.at), done = timestamp(accepted.at);
  if (start === null || end === null || done === null || start > end || end > done) return null;
  if (valid.some(r => r.type === 'run' && r.implementers != null && !Array.isArray(r.implementers))) return null;
  const builders = new Set(valid.flatMap(r => r.type === 'claim' ? [r.actor.id]
    : r.type === 'run' ? [r.claimant, ...(r.implementers ?? [])] : []));
  let review = null;
  for (const r of valid) {
    if (r.head !== step.reviewedHead || builders.has(r.actor.id)) continue;
    if (r.type !== 'review' && !(r.type === 'recheck' && r.subject === 'code' && r.branch !== false)) continue;
    const at = timestamp(r.at);
    if (at !== null && at <= start && (review === null || at > review)) review = at;
  }
  return review === null ? null : { wait: Number(start - review) / 1e6, verify: Number(end - start) / 1e6, accept: Number(done - end) / 1e6 };
}
