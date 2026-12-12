// hb bench-replay run --plan (DH-1963): before a replay comparison spends anything, the owner sees its size, each arm's
// setup, whether a run needs --approved, and an estimated cost. A harness-kind arm is estimated by what the replayed
// tasks cost when they were first delivered: the usd of the runs readMetricSources attributes to each task (r.task, as
// profileTask joins them). A direct-kind arm is estimated by its cap. Reads only: no work folder, no claim, no program.
import path from 'node:path';
import { BENCH_LIMITS } from './bench.mjs';
import { checkedSettings, maxUnapproved, newSettings, readArms, readInstances, setupOf } from './bench-replay-run.mjs';
import { readMetricSources } from './metrics.mjs';

const cents = (usd) => Math.round(usd * 100) / 100;
const money = (usd) => `$${usd.toFixed(2)}`;
const count = (n, noun) => `${n} ${noun}${n === 1 ? '' : 's'}`;

// Each task's recorded cost: the sum of its runs' usd, or null when no run of it recorded one.
function recordedCosts(sources, ids) {
  const costs = new Map(ids.map((id) => [id, null]));
  for (const r of sources.runs) {
    if (!costs.has(r.task) || typeof r.usage?.usd !== 'number') continue;
    costs.set(r.task, (costs.get(r.task) ?? 0) + r.usage.usd);
  }
  return ids.map((id) => ({ id, usd: costs.get(id) === null ? null : cents(costs.get(id)) }));
}

// `sources` stands in for readMetricSources(project) where a caller already holds them.
export function replayPlan(project, opts = {}, sources = undefined) {
  if (opts.set === undefined) throw new Error('bench-replay run --plan needs --set <replay-set.json>');
  const setFile = path.resolve(opts.set);
  const ids = readInstances(setFile).map((t) => t.id);
  const givenArms = opts.arms === undefined ? undefined : readArms(path.resolve(opts.arms), project);
  const settings = newSettings(project, opts, setFile, givenArms);
  const { arms } = checkedSettings(project, settings);
  const tasks = recordedCosts(sources ?? readMetricSources(project), ids);
  const unknown = tasks.filter((t) => t.usd === null).map((t) => t.id);
  const recorded = cents(tasks.reduce((sum, t) => sum + (t.usd ?? 0), 0));
  // A direct session is capped at the throwaway's runUsd, which bench sets to the benchmark limit for every attempt.
  const cap = BENCH_LIMITS.runUsd;
  const planned = arms.map((arm) => ({
    name: arm.name, kind: arm.kind, setup: setupOf(arm), overlay: arm.overlay ?? null,
    ...(arm.kind === 'harness' ? { estimateUsd: recorded, unknown } : { estimateUsd: cents(cap * ids.length), capUsd: cap }),
  }));
  const maxInstances = maxUnapproved(arms);
  return {
    set: setFile, model: settings.model, effort: settings.effort, tasks, attempts: ids.length * arms.length, arms: planned,
    needsApproval: ids.length > maxInstances, maxUnapproved: maxInstances, unknown,
    estimateUsd: cents(planned.reduce((sum, a) => sum + a.estimateUsd, 0)),
  };
}

const setupText = (arm, p) => {
  if (arm.setup?.profile) return `provider profile ${arm.setup.profile}`;
  if (arm.setup?.models) return `step models ${Object.entries(arm.setup.models).map(([k, v]) => `${k} ${v}`).join(', ')}`;
  return `the run's model ${p.model}`;
};

export const replayPlanText = (p) => [
  `bench-replay plan: ${count(p.tasks.length, 'task')} × ${count(p.arms.length, 'arm')} = ${count(p.attempts, 'attempt')} on ${p.model}, effort ${p.effort}`,
  ...p.arms.map((a) => `  ${a.name} (${a.kind}): ${setupText(a, p)}${a.overlay ? `, overlay ${a.overlay}` : ''}; `
    + (a.kind === 'harness'
      ? `estimate ${money(a.estimateUsd)} from the tasks' recorded run costs${a.unknown.length ? `, ${a.unknown.length} of ${p.tasks.length} tasks unknown` : ''}`
      : `up to ${money(a.estimateUsd)}, its cap of ${money(a.capUsd)} per attempt`)),
  `Estimated cost: ${money(p.estimateUsd)}${p.unknown.length ? `, plus ${count(p.unknown.length, 'task')} of unknown cost per harness-kind arm: ${p.unknown.join(', ')}` : ''}`,
  p.needsApproval
    ? `A run needs --approved: more than ${p.maxUnapproved} tasks of ${p.arms.length} arms is a paid heavy run, the owner's decision`
    : 'A run needs no --approved',
  'Nothing was started.',
].join('\n');
