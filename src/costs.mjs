// Token accounting from Archon's run detail and run list. Pure: no I/O, and no input shape makes it throw.
// An unknown value stays null; it is never filled in as zero, estimated, or taken from another total.

const count = (x) => Number.isInteger(x) && x >= 0;
const usd = (x) => (Number.isFinite(x) && x >= 0 ? x : null);
const NO_COUNTS = { input: null, cacheRead: null, nonCached: null, output: null };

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
  return { input, cacheRead, output, costUsd: usd(m.total_cost_usd) };
}

const sumOf = (values) => (values.length ? values.reduce((a, b) => a + b, 0) : null);

// A node inside an aggregate (refine-cycle.draft inside refine-cycle) is already counted by it, so only the outermost counts.
export function accounting(detail) {
  const nodes = Array.isArray(detail?.nodes) ? detail.nodes : [];
  const aggregates = nodes.filter((n) => n?.execution?.accounting === 'aggregate').map((n) => String(n.nodeId)).sort((a, b) => a.length - b.length);
  const entries = nodes.map((n) => {
    const node = String(n?.nodeId);
    const spend = n?.execution?.spend;
    const t = spend?.tokens;
    const reported = t?.source === 'provider' ? counts(t.value?.input, t.value?.cacheRead, t.value?.output) : null;
    const use = reported ? 'reported' : t?.source === 'unavailable' && t.reason === 'not_applicable' ? 'none' : 'unknown';
    const costUsd = use !== 'none' && spend?.costUsd?.source === 'provider' ? usd(spend.costUsd.value) : null;
    return { node, state: n?.state ?? null, use, ...(reported ?? NO_COUNTS), costUsd, includedIn: aggregates.find((a) => node.startsWith(`${a}.`)) ?? null };
  });
  const counted = entries.filter((e) => e.includedIn === null);
  const rep = counted.filter((e) => e.use === 'reported');
  const total = {
    input: sumOf(rep.map((e) => e.input)), cacheRead: sumOf(rep.map((e) => e.cacheRead)),
    nonCached: sumOf(rep.map((e) => e.nonCached)), output: sumOf(rep.map((e) => e.output)),
    costUsd: rep.every((e) => e.costUsd !== null) ? sumOf(rep.map((e) => e.costUsd)) : null,
    steps: { reported: rep.length, unknown: counted.filter((e) => e.use === 'unknown').length },
  };
  return { nodes: entries, total, run: runTotals(detail?.metadata) };
}

const pad2 = (n) => String(n).padStart(2, '0');

// USD is summed and rounded half up to cents in exact decimals, from the shortest string that names each value,
// which is what the provider wrote: 1.005 is $1.01 although its binary double lies just below, and 1.004999999999 is $1.00.
function cents(values) {
  const ds = values.map((v) => {
    const [, int, frac = '', exp = '0'] = String(v).match(/^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/);
    return [BigInt(int + frac), frac.length - Number(exp)];
  });
  const scale = Math.max(2, ...ds.map(([, s]) => s));
  const sum = ds.reduce((a, [d, s]) => a + d * 10n ** BigInt(scale - s), 0n);
  const unit = 10n ** BigInt(scale - 2);
  return (sum + unit / 2n) / unit;
}
const money = (values) => { const c = cents(values); return `$${c / 100n}.${String(c % 100n).padStart(2, '0')}`; };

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
  const rows = [
    ['node', 'state', 'input (all)', 'cached', 'non-cached', 'output', 'USD'],
    ...nodes.filter((e) => e.use !== 'none').map((e) => row(e.includedIn ? `${e.node} (in ${e.includedIn})` : e.node, String(e.state ?? ''), e, e.nonCached)),
    row(label, '', total, total.nonCached),
    row('Archon run total', '', run, run.input !== null && run.cacheRead !== null ? run.input - run.cacheRead : null),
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

function runRow(r) {
  const started = Date.parse(r.started_at);
  const time = Date.parse(r.completed_at) - started;
  const t = runTotals(r.metadata);
  return {
    id: String(r.id ?? ''), started: Number.isFinite(started) ? started : Infinity, workflow: String(r.workflow_name ?? ''),
    task: taskOf(r.user_message), status: r.status, time: Number.isFinite(time) && time >= 0 ? time : null,
    ...t, nonCached: t.input !== null && t.cacheRead !== null ? t.input - t.cacheRead : null,
  };
}

const line = (cells) => `| ${cells.map((c) => String(c).replaceAll('|', '\\|')).join(' | ')} |`;
const table = (header, rows) => [line(header), `|${'---|'.repeat(header.length)}`, ...rows.map(line)].join('\n');
const sums = (rows) => VALUES.map(([key, kind]) => cell(kind, rows.map((r) => r[key])));
const workflows = (rows) => [...new Set(rows.map((r) => r.workflow.replace(/^harness-/, '')))].join(', ');

// The generated part of docs/costs.md, from `archon workflow runs --json`; refused when the list may be incomplete.
export function renderCosts(list) {
  if (!Array.isArray(list?.runs)) return { refused: "Archon's run list is unreadable" };
  if (list.scopeFallback === true) return { refused: "Archon's run list fell back to another scope" };
  if (!Number.isInteger(list.total)) return { refused: "Archon's run list has no total" };
  if (list.runs.length < list.total) return { refused: `Archon listed ${list.runs.length} of ${list.total} runs` };
  const runs = list.runs.filter((r) => SETTLED.includes(r?.status)).map(runRow)
    .sort((a, b) => (a.started !== b.started ? (a.started < b.started ? -1 : 1) : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const byTask = Map.groupBy(runs, (r) => r.task);
  const perTask = [...byTask.keys()].sort(taskOrder).map((t) => [t, byTask.get(t).length, workflows(byTask.get(t)), ...sums(byTask.get(t))]);
  perTask.push(['**Total**', runs.length, workflows(runs), ...sums(runs)]);
  const perRun = runs.map((r) => [
    r.id.slice(0, 8), Number.isFinite(r.started) ? new Date(r.started).toISOString().slice(0, 16).replace('T', ' ') : '–',
    r.workflow, r.task, r.status, ...sums([r]),
  ]);
  const values = ['Time', 'Input, all', 'Cached', 'Non-cached', 'Output', 'USD'];
  const text = `\n## Per task\n\n${table(['Task', 'Runs', 'Workflows', ...values], perTask)}\n\n## Per run\n\n${table(['Run', 'Started (UTC)', 'Workflow', 'Task', 'Status', ...values], perRun)}\n\n`;
  return { text, runs: runs.length };
}
