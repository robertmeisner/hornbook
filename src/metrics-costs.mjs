// Token and USD usage for hb metrics: by task from run totals, and by workflow step and by model from the outermost accounted
// nodes that src/costs.mjs `accounting` recorded in run-record.json. Reads only; an unknown value is never filled in.
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { git, readLedger, tip } from '../components/backlog/lib/ledger.mjs';
import { resolveWorkflowRoute, workflowConfig } from '../components/backlog/lib/remotes.mjs';
import { stepTotalsOf, usdSum } from './costs.mjs';

const TASK = /^[A-Za-z][A-Za-z0-9]*-\d+$/;
export const taskId = (value) => (typeof value === 'string' && TASK.test(value) ? value : null);
const label = (value) => (typeof value === 'string' && value.trim() ? value : null);
const object = (value) => value && typeof value === 'object' && !Array.isArray(value);
const count = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : null);
const dollars = (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null);

// Cache reads above the input make the input and cache reads unknown, as costs.mjs treats a node.
function tokens(value) {
  let [input, cacheRead] = [count(value?.input), count(value?.cacheRead)];
  if (input !== null && cacheRead !== null && cacheRead > input) input = cacheRead = null;
  return { input, cacheRead, nonCached: input !== null && cacheRead !== null ? input - cacheRead : null, output: count(value?.output) };
}
const NO_TOKENS = tokens(null);

// Run IDs to the task IDs of ledger receipts, from the last fetched ledger: no fetch, ref update or cache file (loadLocal).
export function receiptLinks(project) {
  const links = new Map();
  const coverage = (status, invalid = 0) => ({ links, coverage: { status, invalid } });
  // A folder without its own Git directory would read an enclosing repository's ledger.
  if (!commonDir(project)) return coverage('missing');
  let files;
  try {
    const commit = tip(project, resolveWorkflowRoute(project, workflowConfig(project, git), git));
    if (!commit) return coverage('missing');
    ({ files } = readLedger(project, commit, null));
  } catch { return coverage('invalid'); }
  let invalid = 0;
  for (const [name, , text] of files) {
    const folder = /^receipts\/([^/]+)\/[^/]+\.json$/.exec(name)?.[1];
    if (!folder) continue;
    let receipt;
    try { receipt = JSON.parse(text); } catch { invalid++; continue; }
    if (receipt?.run == null) continue;
    if (!object(receipt) || receipt.task !== folder || !taskId(folder) || !label(receipt.run)) { invalid++; continue; }
    links.set(receipt.run, (links.get(receipt.run) ?? new Set()).add(folder));
  }
  return coverage('readable', invalid);
}

// The distinct outermost accounted nodes of a run, or null when its node inventory is missing or malformed.
function inventory(record) {
  const nodes = record.tokens?.nodes;
  if (!Array.isArray(nodes)) return null;
  const byId = new Map();
  for (const n of nodes) {
    if (!object(n) || !label(n.node) || !['reported', 'unknown', 'none'].includes(n.use) || !(n.includedIn === null || label(n.includedIn))) return null;
    const seen = byId.get(n.node);
    if (seen && JSON.stringify(seen) !== JSON.stringify(n)) return null;
    byId.set(n.node, n);
  }
  const all = [...byId.values()];
  const bindings = object(record.bindings) ? record.bindings : {};
  return all.filter((n) => n.use !== 'none' && n.includedIn === null && !all.some((o) => n.node.startsWith(`${o.node}.`))).map((n) => {
    const b = object(bindings[n.node]) ? bindings[n.node] : {};
    const [provider, model, effort] = [label(b.provider), label(b.requestedModel), label(b.effort)];
    const bound = provider && model && effort;
    return { node: n.node, ...(n.use === 'reported' ? tokens(n) : NO_TOKENS), usd: dollars(n.costUsd),
      provider: bound ? provider : null, model: bound ? model : null, effort: bound ? effort : null };
  });
}

// One run's usage: its task (null when links are missing or conflict), run totals, USD and accounted nodes. A run
// Archon marks token-unknown takes its complete step sum for tokens, and for USD when that sum has a number too.
export function runUsage(record, links) {
  const tasks = new Set([...links].filter(Boolean));
  const nodes = inventory(record);
  const step = stepTotalsOf(record.tokens);
  const run = record.tokens?.run;
  // A reported total wins, zero included; current records copy tokens.run.costUsd to costUsd, older ones have only costUsd.
  let usd = dollars(step?.costUsd) ?? dollars(run?.costUsd) ?? dollars(record.costUsd);
  let partial = false;
  if (usd === null && record.stopped && nodes) {
    // Outermost nodes never overlap, so their positive sum is a lower bound of what a spend-stopped run used.
    const lower = usdSum(nodes.map((n) => n.usd).filter((v) => v !== null));
    if (lower > 0) [usd, partial] = [lower, true];
  }
  return { task: tasks.size === 1 ? [...tasks][0] : null, ...tokens(step ?? run), usd, partial, nodes };
}

const FIELDS = {
  input: ['Input tokens', 'all input tokens, cache reads included', 'tokens'],
  cacheRead: ['Cache reads', 'input tokens read from the cache', 'tokens'],
  nonCached: ['Input minus cache reads', 'input tokens not read from the cache', 'tokens'],
  output: ['Output tokens', 'output tokens', 'tokens'],
  usd: ['USD', "USD the provider reported, except a DeepSeek node's or DeepSeek run's USD, which is hb's table price for the recorded tokens; a spend-stopped run without a run total adds the positive sum of its outermost nodes as a partial sample", 'USD'],
};
const VIEWS = {
  task: ['by task', 'summed from run totals, except that a run Archon marks token-unknown (tokens.run.unknown) takes its complete step sum (tokens.total) for tokens and, when that sum has a number, for USD; a task is the one ID the launch rows, ledger receipts and run provenance name, else unattributed; samples count runs',
    'run-record.json tokens.run, tokens.total and costUsd; runs.jsonl launches, hb/backlog receipts and run provenance for the task'],
  step: ['by workflow step', 'summed per canonical workflow and node ID over outermost accounted nodes; samples count nodes',
    'run-record.json tokens.nodes'],
  model: ['by model', 'summed per recorded provider, requested model and effort over outermost accounted nodes, unattributed without all three; descriptive only: compare models of the same class at matched effort; samples count nodes',
    'run-record.json tokens.nodes and bindings'],
};
export const costMeasures = Object.fromEntries(Object.entries(VIEWS).flatMap(([view, [by, how, source]]) =>
  Object.entries(FIELDS).map(([field, [name, what, unit]]) => [`${view}.${field}`, { name: `${name} ${by}`, definition: `${what}, ${how}`, unit, source }])));

const KEYS = {
  task: (u) => ({ task: u.task }),
  step: (n) => ({ workflow: n.workflow, node: n.node }),
  model: (n) => ({ provider: n.provider, model: n.model, effort: n.effort }),
};
// Named values in numeric order, unattributed (null) last.
const order = (a, b) => {
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue;
    if (a[i] === null || b[i] === null) return a[i] === null ? 1 : -1;
    return a[i].localeCompare(b[i], 'en', { numeric: true });
  }
  return 0;
};

// The usage rows of one window: each measure has a total, a row per key, and, with groups, the same per group.
export function costRows(runs, groups, gaps) {
  const rows = [];
  const scopes = [[{}, runs], ...(groups?.keys ?? []).map((key) => [groups.dims(key), runs.filter((r) => groups.of(r) === key)])];
  for (const view of Object.keys(VIEWS)) {
    const itemsOf = (scoped) => scoped.flatMap((r) => (view === 'task' ? [r.usage] : (r.usage.nodes ?? []).map((n) => ({ ...n, workflow: r.workflow }))));
    for (const field of Object.keys(FIELDS)) {
      for (const [scope, scoped] of scopes) {
        const items = itemsOf(scoped);
        const keyed = new Map();
        for (const item of items) {
          const dims = KEYS[view](item);
          const key = JSON.stringify(dims);
          if (!keyed.has(key)) keyed.set(key, { dims, items: [] });
          keyed.get(key).items.push(item);
        }
        const row = (dims, sample) => {
          const values = sample.map((i) => i[field]).filter((v) => v !== null);
          const partialSamples = field === 'usd' && view === 'task' ? sample.filter((i) => i.partial).length : 0;
          // A run without a readable node inventory could hold nodes of any step and model of its workflow.
          const unavailable = view === 'task' ? 0 : scoped.filter((r) => !r.usage.nodes && (view === 'model' || !dims.workflow || r.workflow === dims.workflow)).length;
          const eligibleCount = gaps || unavailable ? null : sample.length;
          const sourceCoverage = eligibleCount !== null && values.length === eligibleCount && !partialSamples ? 'complete' : values.length ? 'partial' : 'unavailable';
          return { measureId: `${view}.${field}`, dimensions: { ...dims, ...scope },
            value: values.length ? (field === 'usd' ? usdSum(values) : values.reduce((a, b) => a + b, 0)) : null,
            sampleSize: values.length, eligibleCount, sourceCoverage,
            ...(field === 'usd' && view === 'task' && { partialSamples }), ...(view !== 'task' && { unavailableInventories: unavailable }) };
        };
        rows.push(row({}, items));
        const keys = [...keyed.values()].sort((a, b) => order(Object.values(a.dims), Object.values(b.dims)));
        for (const { dims, items: sample } of keys) rows.push(row(dims, sample));
      }
    }
  }
  return rows;
}
