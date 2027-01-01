import { sharedWorkflowFile, currentWorkflow } from './names.mjs';
import { deepseekPrice, isDeepseekStep } from './deepseek.mjs';
// Spend limits: what a run and a day may cost, and the spend Archon reports. Pure functions of Archon's JSON,
// except releaseLimits, which reads one file.
import path from 'node:path';
import { releaseHas } from './release-whole.mjs';
import { readJson } from './util.mjs';

// From Archon's record for dev-harness on 2026-11-04: the largest run $16.59 and 29.3M tokens, the largest capped step
// $3.17, the heaviest day at least $272.68 and 348.6M tokens. Run limits about 2x, stepUsd about 3x, day limits 3-4x.
// 2026-11-11 (owner decision): the token limits were raised, a run from 60M to 400M and a day from 1.5B to 4B. Tokens here are input plus output and
// input holds the cache reads in full; an implement step that works through a whole task in one run re-reads its
// context from the cache on every call (a consumer run: 137M tokens, 99.6% of them cache reads, stopped after its work
// was done). The money limits are unchanged and stay the bound on spend. Since DH-655 the run's token limit counts a
// cache read at CACHE_READ_WEIGHT, so that run would have counted about 14M; the day's token limit counts raw tokens.
// countEstimates is the one non-numeric limit: true makes the money caps count a subscription login's list-price estimate
// as well as charged USD, the behaviour before DH-1180. deriveStepCaps is the other one: false caps every Claude step at
// its configured cap, with no measured sample (DH-1645).
export const DEFAULT_LIMITS = { runUsd: 30, runTokens: 400000000, stepUsd: 10, dayUsd: 1000, dayTokens: 4000000000, countEstimates: false, deriveStepCaps: true };
// What one token read from the cache counts toward a run's token limit. The providers in use bill a cache read at
// about a tenth of fresh input, so a tenth keeps that limit in step with what a run costs.
export const CACHE_READ_WEIGHT = 0.1;

// The tokens the run limit counts: input plus output, with the cache reads inside the input at their weight. A cache count
// that is absent or impossible (negative, or above the input) is not trusted, and the whole input counts.
export function weighedTokens(input, cacheRead, output) {
  const all = Number(input) || 0;
  const cached = Number.isFinite(cacheRead) && cacheRead > 0 && cacheRead <= all ? cacheRead : 0;
  return Math.round(all - cached + cached * CACHE_READ_WEIGHT + (Number(output) || 0));
}
export const LIMITS_FILE = 'archon/hornbook/.shared/limits.json';

// The defaults with a project's own limits on top; every message names the key.
export function resolveLimits(own = {}, manifest = 'the manifest') {
  const fail = (msg) => { throw new Error(`${manifest}: ${msg}`); };
  if (own === null || typeof own !== 'object' || Array.isArray(own)) fail('limits must be an object');
  for (const [k, v] of Object.entries(own)) {
    if (!(k in DEFAULT_LIMITS)) fail(`limits.${k} is not a limit; use ${Object.keys(DEFAULT_LIMITS).join(', ')}`);
    if (k === 'countEstimates' || k === 'deriveStepCaps') {
      if (typeof v !== 'boolean') fail(`limits.${k} must be true or false, got ${typeof v === 'string' ? JSON.stringify(v) : String(v)}`);
    } else if (!(typeof v === 'number' && Number.isFinite(v) && v > 0)) {
      fail(`limits.${k} must be a positive finite number, got ${typeof v === 'string' ? JSON.stringify(v) : String(v)}`);
    }
  }
  const limits = { ...DEFAULT_LIMITS, ...own };
  if (limits.stepUsd > limits.runUsd) fail(`limits.stepUsd (${limits.stepUsd}) must not exceed limits.runUsd (${limits.runUsd})`);
  return limits;
}

// A release built before spend limits, or before a key, has no such entry and runs on the defaults for it. Throws for a folder that
// is not whole and lacks the file, whose limits nobody can tell.
export function releaseLimits(releaseDir) {
  const file = sharedWorkflowFile(releaseDir, 'limits.json');
  return { ...DEFAULT_LIMITS, ...(releaseHas(releaseDir, file) && readJson(file)) };
}

const AI = new Set(['agent', 'loop']);
const FINISHED = new Set(['completed', 'failed']);
// Where a node's spend may come from: the provider, or the step's own session transcript (src/transcript-usage.mjs).
const SOURCED = new Set(['provider', 'transcript']);

// The environment variables that make a Claude step a paid API charge rather than a list-price estimate: an API key, a
// gateway's base URL, Bedrock or Vertex, or the DeepSeek route (runEnv sets ANTHROPIC_BASE_URL for it).
export const CLAUDE_CHARGE_VARS = ['ANTHROPIC_API_KEY', 'CLAUDE_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX'];

// The charge mode a run's USD falls under, from the providers its steps use and the environment handed to Archon:
// 'charged' for a per-token API route or a Pi vendor, 'estimate' for a Claude subscription login, and 'charged' for
// Codex (which reports no USD) and for an unknown provider, the conservative default. One mode covers the whole run.
export function chargeMode(providers = [], env = {}) {
  const used = new Set([...providers].filter(Boolean));
  if (used.has('pi')) return 'charged';
  if (used.has('claude')) return CLAUDE_CHARGE_VARS.some((k) => String(env?.[k] ?? '').trim()) ? 'charged' : 'estimate';
  return 'charged';
}

// One run's charged USD and list-price estimate. A subscription run's provider-reported USD is the estimate, an API
// route's is the charge; `usd` stays their total, the figure the reports and run records always carried. A DeepSeek AI
// node is charged its table price, and its Claude CLI figure is kept apart as `cliEstimateUsd`, which no cap counts.
// A node inside an aggregate Archon records counts through the aggregate only when the aggregate reports a price;
// otherwise the children's USD is taken, as before. `priceDeepseek` false keeps the provider figures for a run whose log
// does not mark it DeepSeek. A step read from its own session transcript (`transcript`) counts as a provider-reported one.
export function runSpend(detail, billing = 'charged', { priceDeepseek = true } = {}) {
  const spend = { usd: 0, chargedUsd: 0, estimateUsd: 0, tokens: 0, nodes: {}, unmetered: [], last: null };
  const add = (value) => { if (billing === 'estimate') spend.estimateUsd += value; else spend.chargedUsd += value; };
  const read = (n) => {
    const { costUsd, tokens } = n.execution.spend ?? {};
    const usd = SOURCED.has(costUsd?.source) ? Number(costUsd.value) || 0 : null;
    const tok = SOURCED.has(tokens?.source) ? (Number(tokens.value?.input) || 0) + (Number(tokens.value?.output) || 0) : null;
    const binding = n.execution?.binding;
    const deepseek = priceDeepseek && isDeepseekStep({ provider: binding?.provider, model: binding?.model?.requested });
    const priced = deepseek
      ? deepseekPrice(SOURCED.has(tokens?.source) ? { input: tokens.value?.input, cacheRead: tokens.value?.cacheRead, output: tokens.value?.output } : null, n.startedAt)
      : null;
    return { usd, tok, deepseek, priced };
  };
  const nodes = detail?.nodes ?? [];
  const pricedAggregates = nodes
    .filter((n) => n?.execution?.accounting === 'aggregate')
    .map((n) => [String(n.nodeId), read(n)])
    .filter(([, { usd, priced }]) => usd !== null || priced !== null)
    .map(([id]) => id)
    .sort((a, b) => a.length - b.length);
  const includedIn = (id) => pricedAggregates.find((a) => id.startsWith(`${a}.`));
  let lastEnd = -Infinity;
  let cliEstimateUsd = null;
  for (const n of nodes) {
    if (!AI.has(n.execution?.node?.kind)) continue;
    if (includedIn(String(n.nodeId))) continue;
    const { usd, tok, deepseek, priced } = read(n);
    const finished = FINISHED.has(n.state);
    if (finished) {
      const end = (Date.parse(n.startedAt) || 0) + (Number(n.durationMs) || 0);
      if (end >= lastEnd) { lastEnd = end; spend.last = n.nodeId; }
    }
    if (deepseek && usd !== null) cliEstimateUsd = (cliEstimateUsd ?? 0) + usd;
    if (usd === null && tok === null) {
      if (finished) spend.unmetered.push(n.nodeId);
      continue;
    }
    spend.nodes[n.nodeId] = { usd: priced ?? usd ?? 0, tokens: tok ?? 0, ...(deepseek && { cliEstimateUsd: usd }) };
    add(priced ?? usd ?? 0);
    spend.tokens += tok ?? 0;
  }
  spend.usd = spend.chargedUsd + spend.estimateUsd;
  if (cliEstimateUsd !== null) spend.cliEstimateUsd = cliEstimateUsd;
  return spend;
}

// The tokens of one run as its token limit counts them: the AI nodes runSpend counts, each weighed by its cache reads.
// runSpend's own tokens stay raw, and so do the records that carry them.
export function weighedRunTokens(detail) {
  let sum = 0;
  for (const n of detail?.nodes ?? []) {
    const t = AI.has(n.execution?.node?.kind) ? n.execution.spend?.tokens : null;
    if (SOURCED.has(t?.source)) sum += weighedTokens(t.value?.input, t.value?.cacheRead, t.value?.output);
  }
  return sum;
}

const midnight = (date) => new Date(date).setHours(0, 0, 0, 0);

// Only the initial short, unpaginated answer can imply completeness without a total.
// A capped engine may return that same page even when asked for a larger one.
export function dailyListing({ home, listing }, now, read, limit = 1000) {
  if (!Array.isArray(listing?.runs)) return { unavailable: `an Archon home could not be read (${home})` };
  if (listing.scopeFallback) return listing;
  const start = midnight(now);
  let previous = -1;
  for (;;) {
    const { runs, total } = listing;
    const count = runs.length;
    if (count === total || (previous < 0 && total == null && count < limit) ||
        Date.parse(runs.at(-1)?.started_at) < start) return listing;
    const size = total == null ? `${count} runs with no total` : `${count} of ${total} runs`;
    const gap = `${home} returned ${size} without covering today`;
    if (count <= previous || limit >= 100000 || (total != null && (!Number.isInteger(total) || total < count))) {
      return { unavailable: gap };
    }
    previous = count;
    limit = Math.min(Math.max(1000, limit * 10), 100000);
    listing = read(limit);
    if (!Array.isArray(listing?.runs) || listing.scopeFallback) return { unavailable: gap + ', larger read failed' };
  }
}

// This project's runs that started on the local calendar day of now. A run with recorded totals uses them; any other
// run (running, cancelled, failed early) is summed from its nodes. A scope fallback lists other projects' runs: none count.
// `billingOf` gives each run's charge mode from its launch line; a run with no such record counts as charged. `deepseekOf`
// gives a DeepSeek run's priced USD and tokens from its run log, or a running DeepSeek run as `{ running: true }`, which
// is read from Archon instead of its CLI-valued Archon total. The day counts raw tokens: its limit is not weighed.
export function daySpend(listings, getDetail, now = new Date(), billingOf = () => 'charged', deepseekOf = () => null, cache) {
  const day = { usd: 0, chargedUsd: 0, estimateUsd: 0, tokens: 0, runs: 0 };
  const add = (value, billing) => { if (billing === 'estimate') day.estimateUsd += value; else day.chargedUsd += value; };
  const today = midnight(now);
  // Both known homes' listings count together: the day's spend belongs to the project, whichever engine ran it. A row
  // carries `_home` when it came from a two-home read, so a detail query goes to the owning route. A run id names one
  // run, so a run both homes list counts once, not twice.
  const seen = new Set();
  for (const listing of Array.isArray(listings) ? listings : [listings]) {
    if (listing?.scopeFallback) continue;
    for (const r of listing?.runs ?? []) {
      if (!r?.started_at || midnight(r.started_at) !== today) continue;
      if (typeof r.id === 'string') {
        if (seen.has(r.id)) continue;
        seen.add(r.id);
      }
      const ended = ['completed', 'failed', 'cancelled'].includes(r.status);
      // A resumed run can end again with different totals.
      if (!ended && cache?.runs.delete(r.id)) cache.changed = true;
      day.runs += 1;
      const billing = billingOf(r.id);
      const recorded = deepseekOf(r.id);
      const m = r.metadata ?? {};
      if (recorded && Number.isFinite(recorded.usd)) {
        add(recorded.usd, billing);
        day.tokens += Number.isFinite(recorded.tokens) ? recorded.tokens : 0;
      } else if (recorded) {
        // A running DeepSeek run: its Archon detail carries the token split its price is computed from.
        const s = runSpend(getDetail(r.id, r._home), billing);
        add(s.usd, billing);
        day.tokens += s.tokens;
      } else if (typeof m.total_tokens_in === 'number') {
        add(Number(m.total_cost_usd) || 0, billing);
        day.tokens += m.total_tokens_in + (Number(m.total_tokens_out) || 0);
      } else {
        // Recovery can finish again before any reader sees the run active.
        const occurrence = ended && r.completed_at && cache?.occurrence(r);
        let s = cache?.runs.get(r.id);
        if (!occurrence || s?.occurrence !== occurrence || s.status !== r.status) {
          const detail = getDetail(r.id, r._home);
          s = runSpend(detail, billing);
          if (occurrence && typeof r.id === 'string' && Array.isArray(detail?.nodes)) {
            cache.runs.set(r.id, { occurrence, status: r.status, usd: s.usd, tokens: s.tokens });
            cache.changed = true;
          }
        }
        add(s.usd, billing);
        day.tokens += s.tokens;
      }
    }
  }
  day.usd = day.chargedUsd + day.estimateUsd;
  return day;
}

const usd = (x) => `$${x.toFixed(2)}`;
const tokens = (x) => String(Math.round(x));

// The USD a money cap counts: charged USD only, plus the list-price estimate when the project counts estimates.
// A figure with neither field falls back to `usd`, which older records and callers carry.
const chargedUsd = (money) => Number(money?.chargedUsd ?? money?.usd) || 0;
const estimateUsd = (money) => Number(money?.estimateUsd) || 0;
export const countedUsd = (money, limits) => chargedUsd(money) + (limits.countEstimates ? estimateUsd(money) : 0);

// The reason a run must stop, or null. A limit is reached at >=; the day limits count today's earlier runs too.
// `weighed` is the run's weighedRunTokens: the run's token limit counts it when the caller gives it, and says so when
// it differs from the raw count. The day's limits always count raw tokens.
export function overLimit({ run, dayBefore = { usd: 0, tokens: 0 }, weighed }, limits, { day = true } = {}) {
  const after = run.last ? ` after step ${run.last}` : '';
  const runUsd = countedUsd(run, limits);
  if (runUsd >= limits.runUsd) return `run limit ${usd(runUsd)} of ${usd(limits.runUsd)} reached${after}`;
  const counted = weighed ?? run.tokens;
  if (counted >= limits.runTokens) return `run limit ${tokens(counted)} of ${tokens(limits.runTokens)} tokens reached${after}${counted === run.tokens ? '' : ` (cache reads count ${CACHE_READ_WEIGHT}; ${tokens(run.tokens)} tokens in all)`}`;
  if (!day) return null;
  const u = countedUsd(dayBefore, limits) + runUsd;
  const t = dayBefore.tokens + run.tokens;
  if (u >= limits.dayUsd) return `daily limit ${usd(u)} of ${usd(limits.dayUsd)} reached${after}`;
  if (t >= limits.dayTokens) return `daily limit ${tokens(t)} of ${tokens(limits.dayTokens)} tokens reached${after}`;
  return null;
}

// An AI step Archon does not cap: a loop (Archon 0.13.2 ignores maxBudgetUsd there) or a step on a provider known not to be
// Claude. A provider Archon does not report counts as capped.
const provider = (n) => n.execution?.binding?.provider;
const uncapped = (n) => AI.has(n.execution?.node?.kind) && (n.execution.node.kind === 'loop' || (!!provider(n) && provider(n) !== 'claude'));
// The one step a run over its limit may still finish: a Claude agent step whose id, without its -r<n> suffix, is review.
const allowedReview = (n) => n.execution?.node?.kind === 'agent' && provider(n) === 'claude' && n.nodeId.replace(/-r\d+$/, '') === 'review';

// DH-740: the reason a run must stop (or, final, is blocked), or null; the one decision the foreground wait, the detached
// supervisor and the final check share. It is overLimit's answer, except a hornbook-task run that the uncapped steps carried over
// its run limit (its capped steps alone are under it, no day limit is reached) lets a running review finish and is stopped
// when any other AI step runs, or when the allowed reviews' own spend reaches stepUsd while an AI step runs. Bash steps are never stopped.
export function spendStop({ workflow, detail, dayBefore, limits, billing = 'charged', final = false, priceDeepseek = true }) {
  const spend = runSpend(detail, billing, { priceDeepseek });
  const weighed = weighedRunTokens(detail);
  const full = overLimit({ run: spend, dayBefore, weighed }, limits, { day: !final });
  if (!full || currentWorkflow(workflow) !== 'hornbook-task') return full;
  const runOnly = overLimit({ run: spend, weighed }, limits, { day: false });
  const dayOver = !final && overLimit({ run: spend, dayBefore, weighed }, { ...limits, runUsd: Infinity, runTokens: Infinity });
  if (!runOnly || dayOver) return full;
  const nodes = detail.nodes ?? [];
  const capped = { nodes: nodes.filter((n) => !uncapped(n)) };
  if (overLimit({ run: runSpend(capped, billing, { priceDeepseek }), weighed: weighedRunTokens(capped) }, limits, { day: false })) return full;
  const carrier = runSpend({ nodes: nodes.filter(uncapped) }, billing, { priceDeepseek }).last ?? spend.last;
  const reason = overLimit({ run: { ...spend, last: carrier }, weighed }, limits, { day: false });
  const reviews = nodes.filter(allowedReview);
  if (final) return reviews.length ? `${reason}; the review was allowed to finish` : full;
  const running = nodes.filter((n) => AI.has(n.execution?.node?.kind) && n.state === 'running');
  const refused = running.find((n) => !allowedReview(n));
  if (refused) return `${reason}; step ${refused.nodeId} is not allowed to start while over the limit, only a review may finish`;
  const reviewUsd = reviews.reduce((sum, n) => sum + (spend.nodes[n.nodeId]?.usd ?? 0), 0);
  if (running.length && reviewUsd >= limits.stepUsd) return `${reason}; the allowed review steps spent ${usd(reviewUsd)}, reaching the ${usd(limits.stepUsd)} step limit`;
  return null;
}

// Why no new run may start today, or null.
export function dayRefusal(day, limits) {
  if (day.unavailable) return `daily spend unavailable: ${day.unavailable}`;
  const counted = countedUsd(day, limits);
  if (counted < limits.dayUsd && day.tokens < limits.dayTokens) return null;
  return `daily limit reached: today's spend for this project is ${usd(counted)} of ${usd(limits.dayUsd)} and ${tokens(day.tokens)} of ${tokens(limits.dayTokens)} tokens, across ${day.runs} runs. `
    + 'New runs start again after local midnight. To allow more today, raise limits.dayUsd or limits.dayTokens in the manifest, then run hb build --bump patch and hb apply';
}

const CAP = /exceeded cost cap of \$(\d+(?:\.\d+)?)/;

// Archon's own record of a step that Claude stopped at its maxBudgetUsd cap.
export function capStop(nodes) {
  for (const n of nodes ?? []) {
    const m = n.state === 'failed' && String(n.error ?? '').match(CAP);
    if (m) return `step ${n.nodeId} reached its $${m[1]} cap`;
  }
  return null;
}

export const spendLine = (day, limits) => `spend today ${usd(chargedUsd(day))} charged, ${usd(estimateUsd(day))} estimate of ${usd(limits.dayUsd)}, ${tokens(day.tokens)} of ${tokens(limits.dayTokens)} tokens, ${day.runs} runs`;

// The `spend:` line of `hb run --preflight` (DH-786): the AI steps (from renderedSteps) with no dollar cap inside the step,
// each named once without its -r<n> round suffix and its -fresh twin mark (as workflowSteps maps a node to its source step),
// or null when every step is capped. The wording is fixed. There is no dollar figure for the worst case: only
// max_iterations bounds a loop's tries, not their cost.
export function spendGapLine(steps, limits) {
  const names = new Set(steps.filter((s) => !s.capped).map((s) => `${s.node.replace(/-r\d+$/, '').replace(/-fresh$/, '')} (${s.loop ? 'loop on ' : ''}${s.provider})`));
  if (!names.size) return null;
  return `spend: no dollar cap inside step ${[...names].join(', ')}; hb reads a step's spend only when it ends, so one such step can take a run past its limits of ${usd(limits.runUsd)} and ${tokens(limits.runTokens)} tokens by its whole cost (USD limits count provider-reported charges, and a DeepSeek step at its table price; a subscription login's list-price estimate counts only with limits.countEstimates; Codex reports tokens only; Pi reports cost from its price list, or $0 without prices); worst case: no ceiling`;
}

// The one line an activation prints when a limit changed (DH-1180). `runs` are the runs in progress as { id, live }:
// live when the run's launch recorded a charge mode, so the release carrying this change supervises it and its spend
// checks read the active release. A raised money cap is named for the runs that take it and for those that started
// before this release and still stop at the old one; a lowered cap names the runs that keep the higher old value; the
// other limits apply to the next run. Null when no limit changed.
export function activationLimitsLine(before = {}, after = {}, runs = []) {
  const keys = Object.keys(DEFAULT_LIMITS).filter((k) => before[k] !== after[k]);
  if (!keys.length) return null;
  const money = ['runUsd', 'dayUsd'].filter((k) => keys.includes(k));
  const names = runs.map((r) => r.id).join(', ');
  const parts = [];
  for (const key of money) {
    parts.push(`${key} ${usd(Number(before[key]))} -> ${usd(Number(after[key]))}`);
    if (Number(after[key]) > Number(before[key])) {
      const live = runs.filter((r) => r.live).map((r) => r.id);
      const held = runs.filter((r) => !r.live).map((r) => r.id);
      if (live.length) parts.push(`run ${live.join(', ')} take${live.length === 1 ? 's' : ''} the raised limit at the next spend check`);
      if (held.length) parts.push(`run ${held.join(', ')} started before this release and keep${held.length === 1 ? 's' : ''} the old limit, so ${held.length === 1 ? 'it' : 'they'} will still stop there`);
    } else if (runs.length) {
      parts.push(`run ${names} keep${runs.length === 1 ? 's' : ''} the higher old value of ${usd(Number(before[key]))}`);
    }
  }
  const other = keys.filter((k) => !money.includes(k));
  if (other.length) parts.push(`${other.map((k) => `${k} ${before[k]} -> ${after[k]}`).join(', ')} applies to the next run; ${runs.length ? `run ${names} keep${runs.length === 1 ? 's' : ''} their own` : 'no run is in progress'}`);
  return `limits: ${parts.join('; ')}`;
}

// DH-1051: the cap each Claude step gets follows what that step has cost in this project's newest passed runs, and stays
// at the configured stepUsd until at least STEP_CAP_SAMPLES runs measured it. A sample is one node's provider-reported
// USD in a readable run record whose binding for that node names the same provider, model and effort; at most
// STEP_CAP_RUNS passed runs are read, the newest first, and a run counts once (its newest journal line). A run a cap
// stopped gives its stopped node's sample too (DH-1054), kept beside the newest STEP_CAP_RUNS passed ones. A project whose
// limits set deriveStepCaps false reads no sample, so every step keeps its configured cap (DH-1645).
export const STEP_CAP_SAMPLES = 5;
export const STEP_CAP_RUNS = 20;

// The measured sample one run record gives for each of its AI nodes: the provider-reported USD with the binding the
// record names for it. Only a positive USD of a node whose binding the record names counts.
export function recordSamples(record) {
  const samples = {};
  for (const [node, spend] of Object.entries(record?.spend?.nodes ?? {})) {
    const usd = Number(spend?.usd);
    if (!(usd > 0)) continue;
    const binding = record.bindings?.[node];
    const step = record.steps?.[node];
    const provider = binding?.provider ?? step?.provider ?? null;
    const model = binding?.requestedModel ?? step?.model ?? null;
    if (!provider || !model) continue;
    samples[node] = { provider, model, effort: binding?.effort ?? null, usd };
  }
  return samples;
}

// DH-1054: the node a run's stop reason reports as having reached its cap, or null. The recorded reason carries no
// `spend limit: ` prefix, so a cap stop is the whole reason: `step <node> reached its $<cap> cap`.
const CAP_STOP = /^step (\S+) reached its \$\d+(?:\.\d+)? cap$/;
export const capStoppedNode = (stopped) => CAP_STOP.exec(typeof stopped === 'string' ? stopped : '')?.[1] ?? null;

// The one sample a cap-stopped run gives: its stopped node's, under recordSamples' checks, marked so stepCaps keeps it
// beside the newest STEP_CAP_RUNS passed samples. Its other nodes give no sample.
export function capStopSample(record, node) {
  const sample = recordSamples(record)[node];
  return sample ? { ...sample, capStopped: true } : null;
}

// The same provider, model and effort: an effort the record does not name is not compared, because a record without a
// model mapping names only the run's own.
const sameBinding = (sample, step) => sample.provider === step.provider && sample.model === step.model
  && (!sample.effort || !step.effort || sample.effort === step.effort);

// Rounded up to the cent without the float noise of a product such as 2.1 x 100.
const ceilCent = (x) => Math.ceil(Number((x * 100).toFixed(6))) / 100;

// The cap the measured samples give a step: min(stepUsd, max(2 x p90, the largest sample)) rounded up to the cent, with
// p90 the nearest-rank 90th percentile (the ascending sample at 1-based position ceil(0.9 x n)); so a step whose largest
// measured cost is above twice p90 keeps that largest cost as its cap and is never cut below a cost it has paid.
// `samples` are the step's measured samples.
export function measuredCap(samples, stepUsd) {
  const sorted = samples.map((s) => s.usd).sort((a, b) => a - b);
  return Math.min(stepUsd, ceilCent(Math.max(2 * sorted[Math.ceil(0.9 * sorted.length) - 1], sorted.at(-1))));
}

// Each capped Claude step's cap and the sample count it used, as a release records them: { node: { usd, samples } }.
// `steps` are the rendered workflow's capped Claude steps ({ node, provider, model, effort, capUsd }) and
// `samples[node]` the measured samples of that node; the configured cap (stepUsd, or a lower cap the workflow sets) is
// the ceiling, and a lower cap the workflow itself sets is never raised.
export function stepCaps(steps, samples = {}, stepUsd) {
  const caps = {};
  for (const step of steps) {
    const configured = Math.min(step.capUsd ?? stepUsd, stepUsd);
    const measured = (samples[step.node] ?? []).filter((s) => s.usd > 0 && sameBinding(s, step));
    // A cap-stopped sample sits beside the newest STEP_CAP_RUNS passed ones: the window never cuts away a run a cap killed.
    const kept = [...measured.filter((s) => s.capStopped), ...measured.filter((s) => !s.capStopped).slice(0, STEP_CAP_RUNS)];
    caps[step.node] = kept.length < STEP_CAP_SAMPLES ? { usd: configured, samples: 0 } : { usd: Math.min(configured, measuredCap(kept, stepUsd)), samples: kept.length };
  }
  return caps;
}

// The one `caps:` line before and after a run (DH-1051): each capped Claude step with its cap and where the cap came
// from, or null when the release's limits record has none, as a release built before derived caps has none.
export function capsLine(workflow, stepCaps) {
  const caps = stepCaps?.[workflow];
  if (!caps || !Object.keys(caps).length) return null;
  return `caps: ${Object.entries(caps).map(([node, c]) => `${node} ${usd(c.usd)} (${c.samples ? `from ${c.samples} measured runs` : 'configured'})`).join(', ')}`;
}

// DH-741: what the next build run does with a task branch that already holds commits, as the implement step and the
// workflow order really run: implement first (it continues from the commits and adds only what the criteria still lack),
// then the checks and the independent review on those commits.
export const ON_BRANCH = 'the new run keeps the commits already on the task branch: its implement step continues from them and adds only what the criteria still lack, then the checks and the independent review run on them; it does not build the task again from scratch';

// The one line for a run stopped at a spend limit, and the next step after it; null for any other run.
export const stopNotice = (r) => (r.stopped ? `hb: run ${r.run} stopped at a spend limit; this is a spend stop, not an error in the code: ${r.stopped}` : null);
export const stopNext = (r, actor) => (r.stopped && currentWorkflow(r.workflow) === 'hornbook-task'
  ? `next: after the limit is raised, hb run hornbook-task --task ${r.recorded?.task ?? '<id>'} --as ${actor ?? '<you>'}; ${ON_BRANCH}` : null);
