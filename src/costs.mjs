import { currentWorkflow } from './names.mjs';
import { deepseekPrice, isDeepseekStep } from './deepseek.mjs';
// Token accounting from Archon's run detail and run list. Pure: no I/O, and no input shape makes it throw.
// An unknown value stays null; it is never filled in as zero, estimated, or taken from another total. The one exception is
// a run's USD: when Archon has no total for a run, a caller-given map of known spend (a spend-stopped run's `usd` from the
// run log) fills it, and that run's own Per run cell says `partial`.

const count = (x) => Number.isInteger(x) && x >= 0;
const usd = (x) => (Number.isFinite(x) && x >= 0 ? x : null);
const NO_COUNTS = { input: null, cacheRead: null, nonCached: null, output: null };
const SOURCED = new Set(['provider', 'transcript']);

function counts(input, cacheRead, output) {
  return count(input) && count(cacheRead) && count(output) && cacheRead <= input
    ? { input, cacheRead, nonCached: input - cacheRead, output } : null;
}

// Archon's run metadata, read field by field; cache reads above the input make the token counts unknown, as for a node.
export function runTotals(meta) {
  const m = meta && typeof meta === 'object' ? meta : {};
  const pick = (x) => (count(x) ? x : null);
  let [input, cacheRead, output] = [pick(m.total_tokens_in), pick(m.total_cache_read_tokens), pick(m.total_tokens_out)];
  if (input !== null && cacheRead !== null && cacheRead > input) input = cacheRead = output = null;
  return { input, cacheRead, output, costUsd: usd(m.total_cost_usd), ...(m.total_tokens_unknown === true && { unknown: true }) };
}

// The complete step sum of an accounting record, when it may stand for a run whose Archon total is token-unknown: tokens
// only when every counted step reported one, and USD only when that sum has a number too.
export function stepTotalsOf(tokens) {
  const total = tokens?.total;
  if (tokens?.run?.unknown !== true || total?.steps?.unknown !== 0 || !count(total?.input)) return null;
  return { input: total.input, cacheRead: total.cacheRead, nonCached: total.nonCached, output: total.output, costUsd: usd(total.costUsd) };
}

const sumOf = (values) => (values.length ? values.reduce((a, b) => a + b, 0) : null);

// A node inside an aggregate (refine-cycle.draft inside refine-cycle) is already counted by it, so only the outermost counts.
// `priceDeepseek` false keeps the provider figures for a run whose log does not mark it DeepSeek.
export function accounting(detail, { priceDeepseek = true } = {}) {
  const nodes = Array.isArray(detail?.nodes) ? detail.nodes : [];
  const aggregates = nodes.filter((n) => n?.execution?.accounting === 'aggregate').map((n) => String(n.nodeId)).sort((a, b) => a.length - b.length);
  const entries = nodes.map((n) => {
    const node = String(n?.nodeId);
    const spend = n?.execution?.spend;
    const binding = n?.execution?.binding;
    const t = spend?.tokens;
    // A step read from its own session transcript counts as reported, marked with where its figures came from.
    const reported = SOURCED.has(t?.source) ? counts(t.value?.input, t.value?.cacheRead, t.value?.output) : null;
    const use = reported ? 'reported' : t?.source === 'unavailable' && t.reason === 'not_applicable' ? 'none' : 'unknown';
    const providerUsd = use !== 'none' && SOURCED.has(spend?.costUsd?.source) ? usd(spend.costUsd.value) : null;
    // A DeepSeek step is priced from its recorded split; its provider figure is Claude Code's Anthropic-rate estimate.
    const deepseek = priceDeepseek && isDeepseekStep({ provider: binding?.provider, model: binding?.model?.requested });
    const priced = deepseek && reported ? deepseekPrice(reported, n?.startedAt) : null;
    return { node, state: n?.state ?? null, use, ...(reported ?? NO_COUNTS), costUsd: priced ?? providerUsd,
      ...(deepseek && { cliEstimateUsd: providerUsd }), ...(t?.source === 'transcript' && { via: 'transcript' }), includedIn: aggregates.find((a) => node.startsWith(`${a}.`)) ?? null };
  });
  const counted = entries.filter((e) => e.includedIn === null);
  const rep = counted.filter((e) => e.use === 'reported');
  const total = {
    input: sumOf(rep.map((e) => e.input)), cacheRead: sumOf(rep.map((e) => e.cacheRead)),
    nonCached: sumOf(rep.map((e) => e.nonCached)), output: sumOf(rep.map((e) => e.output)),
    costUsd: rep.every((e) => e.costUsd !== null) ? sumOf(rep.map((e) => e.costUsd)) : null,
    steps: { reported: rep.length, unknown: counted.filter((e) => e.use === 'unknown').length },
  };
  // A DeepSeek run's own cost is the priced total; Archon's total is Claude Code's Anthropic-rate estimate.
  const archon = runTotals(detail?.metadata);
  const run = entries.some((e) => 'cliEstimateUsd' in e)
    ? { ...archon, costUsd: total.costUsd, cliEstimateUsd: archon.costUsd } : archon;
  return { nodes: entries, total, run };
}

const pad2 = (n) => String(n).padStart(2, '0');

// USD is summed and rounded half up to cents in exact decimals, from the shortest string that names each value,
// which is what the provider wrote: 1.005 is $1.01 although its binary double lies just below, and 1.004999999999 is $1.00.
// One value as [digits, decimal places], read from the shortest string that names it.
const decimal = (v) => {
  const [, int, frac = '', exp = '0'] = String(v).match(/^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/);
  return [BigInt(int + frac), frac.length - Number(exp)];
};
// The exact sum of values, as [digits, places] with at least two places.
const exactSum = (values) => {
  const ds = values.map(decimal);
  const scale = Math.max(2, ...ds.map(([, s]) => s));
  return [ds.reduce((a, [d, s]) => a + d * 10n ** BigInt(scale - s), 0n), scale];
};
// The exact decimal sum of USD values, rounded half up to six decimal places: a stable number whatever binary noise the
// provider figures carry (8.566896100000001 is $8.566896), so text rows and JSON compare exactly.
const USD_PLACES = 6;
export const usdSum = (values) => {
  const [d, s] = exactSum(values);
  const places = Math.min(s, USD_PLACES);
  const unit = 10n ** BigInt(s - places);
  return Number(`${(d + unit / 2n) / unit}e-${places}`);
};
// An exact sum rounded half up to whole cents.
const roundCents = ([d, scale]) => {
  const unit = 10n ** BigInt(scale - 2);
  return (d + unit / 2n) / unit;
};
function cents(values) {
  return roundCents(exactSum(values));
}
const dollars = (c) => `$${c / 100n}.${String(c % 100n).padStart(2, '0')}`;
const money = (values) => dollars(cents(values));

// The cost record's one formatter: a column's known values are summed, then rounded half up once; none is a dash.
const FORMAT = {
  M: (n) => { const h = Math.floor((n + 5000) / 10000); return `${Math.floor(h / 100)}.${pad2(h % 100)}M`; },
  k: (n) => `${Math.floor((n + 500) / 1000)}k`,
  time: (ms) => { const m = Math.floor((ms + 30000) / 60000); return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${pad2(m % 60)}m`; },
};
function cell(kind, values) {
  const known = values.filter((v) => v !== null);
  if (!known.length) return '–';
  return kind === 'usd' ? money(known) : FORMAT[kind](sumOf(known));
}

export function stepTable(tokens) {
  const { nodes, total, run } = tokens;
  const n = (v) => (v === null ? 'unknown' : String(v));
  const row = (name, state, t, nonCached) => [name, state, n(t.input), n(t.cacheRead), n(nonCached), n(t.output), t.costUsd === null ? 'unknown' : money([t.costUsd])];
  const label = total.steps.reported === 0 ? 'no reported use'
    : total.steps.unknown > 0 ? `partial: ${total.steps.unknown} steps with unknown use` : 'total';
  // A DeepSeek run's Archon total is Claude Code's Anthropic-rate estimate; the priced total is the row above it.
  const archon = run.cliEstimateUsd !== undefined ? { ...run, costUsd: run.cliEstimateUsd } : run;
  const nodeName = (e) => `${e.includedIn ? `${e.node} (in ${e.includedIn})` : e.node}${e.via === 'transcript' ? ' (from transcript)' : ''}`;
  const rows = [
    ['node', 'state', 'input (all)', 'cached', 'non-cached', 'output', 'USD'],
    ...nodes.filter((e) => e.use !== 'none').map((e) => row(nodeName(e), String(e.state ?? ''), e, e.nonCached)),
    row(label, '', total, total.nonCached),
    row(`Archon run total${run.cliEstimateUsd !== undefined ? ' (Claude CLI estimate)' : ''}`, '', archon, run.input !== null && run.cacheRead !== null ? run.input - run.cacheRead : null),
  ];
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  return rows.map((r) => r.map((c, i) => (i < 2 ? c.padEnd(widths[i]) : c.padStart(widths[i]))).join('  ').trimEnd()).join('\n');
}

const SETTLED = ['completed', 'failed', 'cancelled'];
const NO_TASK = '(no task)';
const ID = /^(.*)-(\d+)$/;
const VALUES = [['time', 'time'], ['input', 'M'], ['cacheRead', 'M'], ['nonCached', 'M'], ['output', 'k'], ['costUsd', 'usd']];

function taskOf(message) {
  const s = String(message ?? '').trim();
  const first = s.split(/\s+/)[0];
  return s.match(/^Backlog task (\S+)/)?.[1] ?? (/^[A-Za-z][A-Za-z0-9]*-\d+$/.test(first) ? first : NO_TASK);
}

function taskOrder(a, b) {
  const rank = (t) => (t === NO_TASK ? 2 : ID.test(t) ? 0 : 1);
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  const [ma, mb] = [a.match(ID), b.match(ID)];
  if (ma && ma[1] !== mb[1]) return ma[1] < mb[1] ? -1 : 1;
  if (ma) return Number(ma[2]) - Number(mb[2]);
  return a < b ? -1 : a > b ? 1 : 0;
}

function runRow(r, stoppedUsd, deepseekUsd) {
  const started = Date.parse(r.started_at);
  const time = Date.parse(r.completed_at) - started;
  const t = runTotals(r.metadata);
  const id = String(r.id ?? '');
  // A finished DeepSeek run's priced USD is in its run-log verdict line; Archon's own total is the CLI estimate.
  const priced = deepseekUsd instanceof Map ? usd(deepseekUsd.get(id)) : null;
  // Archon's own total always wins; only a run without one takes the known spend, which is a lower bound, not a total.
  const known = t.costUsd === null && stoppedUsd instanceof Map ? stoppedUsd.get(id) : undefined;
  const partial = priced === null && Number.isFinite(known) && known > 0;
  return {
    id, started: Number.isFinite(started) ? started : Infinity, workflow: String(r.workflow_name ?? ''),
    // A cancelled run's completed_at is when someone cancelled it, hours after it may have stopped working, and the run list
    // holds no step times: its time is unknown, so it is a dash and counts in no total or mean.
    task: taskOf(r.user_message), status: r.status, time: r.status !== 'cancelled' && Number.isFinite(time) && time >= 0 ? time : null,
    ...t, costUsd: priced ?? t.costUsd, ...(partial && { costUsd: known, partial }), nonCached: t.input !== null && t.cacheRead !== null ? t.input - t.cacheRead : null,
  };
}

const line = (cells) => `| ${cells.map((c) => String(c).replaceAll('|', '\\|')).join(' | ')} |`;
const table = (header, rows) => [line(header), `|${'---|'.repeat(header.length)}`, ...rows.map(line)].join('\n');
const sums = (rows) => VALUES.map(([key, kind]) => cell(kind, rows.map((r) => r[key])));
const workflows = (rows) => [...new Set(rows.map((r) => currentWorkflow(r.workflow).replace(/^hornbook-(adjudicate|groom|integrate|recheck|selftest|task)$/, '$1')))].join(', ');

// Why a run list must not be rendered, or null. A list that may be incomplete, or that came from another scope, is refused.
export function checkRunList(list) {
  if (!Array.isArray(list?.runs)) return "Archon's run list is unreadable";
  if (list.scopeFallback === true) return "Archon's run list fell back to another scope";
  if (!Number.isInteger(list.total)) return "Archon's run list has no total";
  if (list.runs.length < list.total) return `Archon listed ${list.runs.length} of ${list.total} runs`;
  return null;
}

const known = (values) => values.filter((v) => v !== null);
const sumKnown = (values) => (known(values).length ? sumOf(known(values)) : null);
// A task's USD total, kept exact, or null when no run reports one.
const usdTotal = (values) => (known(values).length ? exactSum(known(values)) : null);
// The class mean of exact task totals, rounded half up to cents once: the unrounded sums are averaged.
const usdMean = (totals) => {
  const k = totals.filter((t) => t !== null);
  if (!k.length) return '–';
  const scale = Math.max(2, ...k.map(([, s]) => s));
  const sum = k.reduce((a, [d, s]) => a + d * 10n ** BigInt(scale - s), 0n);
  const n = BigInt(k.length);
  const unit = 10n ** BigInt(scale - 2);
  return dollars((2n * sum + n * unit) / (2n * n * unit));
};
const grouped = (n) => (n === null ? '–' : String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ','));
const average = (values) => (known(values).length ? sumOf(known(values)) / known(values).length : null);
const halfUp = (x) => Math.floor(x + 0.5);

// The size tables: one row per finished task, then the means of each class. Runs, Time, Non-cached and USD come from the
// task's row in the Per task table, so the two tables agree; a value the record does not have is a dash.
function sizeTables(tasks, byTask) {
  const usage = (t) => {
    const rows = byTask.get(t);
    return rows ? { runs: rows.length, time: sumKnown(rows.map((r) => r.time)), nonCached: sumKnown(rows.map((r) => r.nonCached)), usd: usdTotal(rows.map((r) => r.costUsd)) } : null;
  };
  const entries = tasks.map((s) => {
    const u = usage(s.id);
    const lines = s.lines?.code === null || s.lines?.code === undefined ? null : s.lines.code + s.lines.tests + s.lines.docs;
    return { s, u, lines };
  });
  const perTask = entries.map(({ s, u, lines }) => [
    s.id, s.class, grouped(s.chars), grouped(s.criteria), grouped(s.steps), grouped(s.paths),
    grouped(s.files), grouped(s.lines?.code ?? null), grouped(s.lines?.tests ?? null), grouped(s.lines?.docs ?? null),
    grouped(s.groomRounds), grouped(s.reviewRounds ?? null),
    u ? String(u.runs) : '–', u?.time == null ? '–' : FORMAT.time(u.time), u?.nonCached == null ? '–' : FORMAT.M(u.nonCached),
    u?.usd == null ? '–' : dollars(roundCents(u.usd)),
  ]);
  const perClass = ['S', 'M', 'L', 'XL'].map((c) => {
    const rows = entries.filter((e) => e.s.class === c);
    const mean = (f) => average(rows.map(f));
    const count = (f) => { const m = mean(f); return m === null ? '–' : grouped(halfUp(m)); };
    const time = mean((e) => e.u?.time ?? null);
    const nonCached = mean((e) => e.u?.nonCached ?? null);
    return [c, rows.length, count((e) => e.s.chars), count((e) => e.s.files), count((e) => e.lines),
      count((e) => e.u?.runs ?? null), time === null ? '–' : FORMAT.time(time), nonCached === null ? '–' : FORMAT.M(halfUp(nonCached)),
      usdMean(rows.map((e) => e.u?.usd ?? null))];
  });
  return `## Size per task\n\n${table(['Task', 'Class', 'Run text', 'Criteria', 'Plan steps', 'Paths', 'Files', 'Code', 'Tests', 'Docs', 'Groom rounds', 'Review rounds', 'Runs', 'Time', 'Non-cached', 'USD'], perTask)}\n\n`
    + `## Size per class\n\n${table(['Class', 'Tasks', 'Run text', 'Files', 'Lines', 'Runs', 'Time', 'Non-cached', 'USD'], perClass)}\n\n`;
}

// The headers stay `USD`: estimateFromCosts (build.mjs) and spendOf (brief.mjs) read the page by them.
const LEGEND = "USD in every table below is the AI client's list-price estimate, not a bill, except a DeepSeek run, whose USD is hb's table price for its recorded tokens; its Claude CLI figure is kept as an estimate in the run record; – means none was reported.";

// The generated part of docs/costs.md, from `archon workflow runs --json` and, when given, the task sizes (`task.mjs sizes`),
// a Map from run id to the known spend of a run Archon has no total for, and a Map from a finished DeepSeek run's id to the
// priced USD its run log recorded. A run that takes the first has `partial` in its own Per run USD cell; Per task, Total and
// the size tables add the value in the plain form.
export function renderCosts(list, sizes = null, stoppedUsd = null, deepseekUsd = null) {
  const refused = checkRunList(list);
  if (refused) return { refused };
  const runs = list.runs.filter((r) => SETTLED.includes(r?.status)).map((r) => runRow(r, stoppedUsd, deepseekUsd))
    .sort((a, b) => (a.started !== b.started ? (a.started < b.started ? -1 : 1) : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const byTask = Map.groupBy(runs, (r) => r.task);
  const perTask = [...byTask.keys()].sort(taskOrder).map((t) => [t, byTask.get(t).length, workflows(byTask.get(t)), ...sums(byTask.get(t))]);
  perTask.push(['**Total**', runs.length, workflows(runs), ...sums(runs)]);
  const perRun = runs.map((r) => [
    r.id.slice(0, 8), Number.isFinite(r.started) ? new Date(r.started).toISOString().slice(0, 16).replace('T', ' ') : '–',
    r.workflow, r.task, r.status, ...sums([r]).map((c, i, all) => (r.partial && i === all.length - 1 ? `${c} partial` : c)),
  ]);
  const values = ['Time', 'Input, all', 'Cached', 'Non-cached', 'Output', 'USD'];
  const sized = Array.isArray(sizes?.tasks) ? `${sizeTables(sizes.tasks, byTask)}` : '';
  const text = `\n## Per task\n\n${LEGEND}\n\n${table(['Task', 'Runs', 'Workflows', ...values], perTask)}\n\n${sized}## Per run\n\n${table(['Run', 'Started (UTC)', 'Workflow', 'Task', 'Status', ...values], perRun)}\n\n`;
  return { text, runs: runs.length };
}

// The generated part of docs/costs-profiles.md: the settled runs by the release they started on and the provider profile they
// were admitted on, each joined from `attribution` (a Map from full run id to `{ release, profile }`) by the full id only.
// A run the map does not name, or names without a value, is `unknown`. It reuses the Per task row rules (cancelled time, a
// missing figure as a dash, a spend-stopped partial USD added plain), so its Total row equals the Per task Total row.
export function renderProfileCosts(list, attribution = null, stoppedUsd = null, deepseekUsd = null) {
  const refused = checkRunList(list);
  if (refused) return { refused };
  const named = (run, key) => { const v = attribution instanceof Map ? attribution.get(run.id)?.[key] : null; return typeof v === 'string' && v ? v : 'unknown'; };
  const runs = list.runs.filter((r) => SETTLED.includes(r?.status)).map((r) => runRow(r, stoppedUsd, deepseekUsd))
    .map((r) => ({ ...r, release: named(r, 'release'), profile: named(r, 'profile') }));
  const groups = Map.groupBy(runs, (r) => JSON.stringify([r.release, r.profile]));
  const rows = [...groups.keys()].map((k) => JSON.parse(k)).sort(([ar, ap], [br, bp]) => (ar === br ? (ap < bp ? -1 : ap > bp ? 1 : 0) : ar < br ? -1 : 1))
    .map(([release, profile]) => {
      const group = groups.get(JSON.stringify([release, profile]));
      return [release, profile, group.length, ...sums(group)];
    });
  rows.push(['**Total**', '', runs.length, ...sums(runs)]);
  const values = ['Time', 'Input, all', 'Cached', 'Non-cached', 'Output', 'USD'];
  return { text: `\n## Per release and profile\n\n${LEGEND}\n\n${table(['Release', 'Profile', 'Runs', ...values], rows)}\n\n`, runs: runs.length };
}
