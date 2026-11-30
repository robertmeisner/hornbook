import fs from 'node:fs';
import { readLedgerHistory } from '../components/backlog/lib/flow-history.mjs';
import { computeFlowWindow, flowCatalogue } from './metrics-flow.mjs';
import { readReliability, reliabilityCatalogue, reliabilityRows } from './metrics-reliability.mjs';
import { currentWorkflow, statePath } from './names.mjs';
import { costMeasures, costRows, receiptLinks, runUsage, taskId } from './metrics-costs.mjs';
import { readRunJournal, runJournalRows, runRecordReader } from './runs.mjs';
import { bareFileName } from './util.mjs';

const NS_PER_MS = 1000000n;
const DAY = 86400000n * NS_PER_MS;
const DATE_LIMIT = 8640000000000000n * NS_PER_MS;
const DATE = /^(\d{4}|[+-]\d{6})-(\d{2})-(\d{2})(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.(\d{1,9}))?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d))?$/;
const floorDiv = (time, unit) => (time < 0n ? time - unit + 1n : time) / unit;
const representable = time => -DATE_LIMIT <= time && time <= DATE_LIMIT;
function iso(time) {
  const ms = floorDiv(time, NS_PER_MS);
  const fraction = time - ms * NS_PER_MS;
  const date = new Date(Number(ms)).toISOString();
  return fraction ? date.slice(0, -1) + String(fraction).padStart(6, '0').replace(/0+$/, '') + 'Z' : date;
}
const label = value => typeof value === 'string' && value.trim() ? value : null;
const object = value => value && typeof value === 'object' && !Array.isArray(value);

function timestamp(value) {
  const parts = typeof value === 'string' && value === value.trim() && DATE.exec(value);
  if (!parts) return null;
  const [year, month, day] = parts.slice(1, 4).map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const lastDay = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  const ms = Date.parse(value);
  if (!Number.isFinite(ms) || !(day >= 1 && day <= lastDay)) return null;
  const fraction = (parts[4] ?? '').padEnd(9, '0');
  const time = BigInt(ms) * NS_PER_MS + BigInt(fraction.slice(3));
  return representable(time) ? time : null;
}

export function metricWindows({ since, until, by } = {}, now = Date.now()) {
  if (by !== undefined && !['day', 'week', 'release'].includes(by)) throw new Error('--by must be day, week or release');
  const stop = until === undefined ? BigInt(now) * NS_PER_MS : timestamp(until);
  if (stop === null) throw new Error('--until must be a UTC date or an ISO timestamp with a zone and up to nine fractional digits');
  const start = since === undefined ? stop - 7n * DAY : timestamp(since);
  if (start === null) throw new Error('--since must be a UTC date or an ISO timestamp with a zone and up to nine fractional digits');
  if (!representable(start) || stop <= start) throw new Error('invalid or empty metrics range');
  const preceding = start - (stop - start);
  if (!representable(preceding)) throw new Error('preceding metrics range is unrepresentable');
  return { current: [start, stop], previous: [preceding, start] };
}

export function readMetricActivations(project) {
  let active;
  try { active = JSON.parse(fs.readFileSync(statePath(project, 'active.json'), 'utf8')); }
  catch (e) {
    return { active: null, activations: [], coverage: { status: e.code === 'ENOENT' ? 'missing' : 'invalid', invalid: 0 } };
  }
  const activations = [];
  const history = active?.history;
  const hasHistory = Array.isArray(history);
  let invalid = 0;
  for (const entry of hasHistory ? history : []) {
    const release = label(entry?.release);
    const at = timestamp(entry?.at);
    if (!release || at === null) invalid++;
    if (release) activations.push({ release, at });
  }
  const validRelease = label(active?.release) && bareFileName(active.release);
  const status = !object(active) || (active.release != null && !validRelease) || (history !== undefined && !hasHistory) ? 'invalid'
    : !hasHistory ? 'missing' : invalid ? 'partial' : 'complete';
  return { active: validRelease ? active : null, activations, coverage: { status, invalid } };
}

const workflowOf = value => currentWorkflow(label(value));
const nonFinal = new Set(['queued', 'pending', 'running', 'starting', 'paused', 'continued']);
const final = new Set(['passed', 'blocked', 'launch-failed']);
const contradicts = (a, b) => a != null && b != null && a !== b;

export function readMetricSources(project, activation = readMetricActivations(project)) {
  const journal = { status: 'readable', invalid: 0, unknownTimes: 0 };
  const runRecords = { missing: 0, invalid: 0, mismatched: 0 };
  let content;
  try {
    content = readRunJournal(project);
    if (content === null) journal.status = 'missing';
  } catch { journal.status = 'invalid'; }
  const launches = [], statuses = [], runs = [];
  const latest = new Map(), launchesByRun = new Map(), launchTasks = new Map();
  for (const { row } of runJournalRows(content)) {
    if (!object(row) || (row.run !== undefined && !label(row.run))
      || (row.verdict !== undefined && !final.has(row.verdict) && !nonFinal.has(row.verdict))) {
      journal.invalid++;
      continue;
    }
    // Delivery intents can be recorded before a run ID exists.
    if (!row.run) {
      if (!row.deliveryLaunch || row.verdict !== undefined) journal.invalid++;
      continue;
    }
    const observation = { run: row.run, workflow: workflowOf(row.workflow), at: timestamp(row.at), attempt: row.attempt ?? null };
    const status = label(row.status) ?? label(row.state) ?? (row.stopped ? 'stopped' : null);
    const hasStatus = status || row.verdict || row.retired === true;
    const statusAt = row.retired === true ? timestamp(row.retiredAt) : observation.at;
    const launched = row.launch || row.deliveryLaunch || (!hasStatus && (row.task || row.claudeConfig));
    if (launched) {
      const release = label(row.deliveryLaunch?.release) ?? (row.verdict ? null : label(row.release));
      const launch = { ...observation, release };
      launches.push(launch);
      const related = launchesByRun.get(row.run) ?? [];
      related.push(launch);
      launchesByRun.set(row.run, related);
      const task = taskId(row.task) ?? taskId(row.deliveryLaunch?.task);
      if (task) launchTasks.set(row.run, (launchTasks.get(row.run) ?? new Set()).add(task));
    }
    if (hasStatus) {
      statuses.push({ ...observation, status: status ?? (row.retired === true ? 'retired' : null),
        at: statusAt, verdict: row.verdict ?? null });
    }
    if ((launched && observation.at === null) || (hasStatus && statusAt === null)) journal.unknownTimes++;
    if (final.has(row.verdict)) latest.set(row.run, row);
  }
  const receipts = receiptLinks(project);
  const readRecord = runRecordReader(project);
  const candidates = [...latest.values()].filter(entry => entry.verdict !== 'launch-failed')
    .map(entry => ({ entry, ...readRecord(label(entry.artifacts)) }));
  const legacyBindings = new Map();
  for (const { record } of candidates) {
    if (record && record.run == null && record.provenance?.run == null) {
      legacyBindings.set(record, (legacyBindings.get(record) ?? 0) + 1);
    }
  }
  for (const { entry, status, record } of candidates) {
    if (status !== 'readable') {
      runRecords[status]++;
      continue;
    }
    const workflow = workflowOf(record.workflow) ?? workflowOf(entry.workflow);
    const completedAt = timestamp(record.completedAt);
    // A resume can overwrite the artifact for an earlier verdict, even when it only reaches a pause.
    if (legacyBindings.get(record) > 1 || contradicts(record.run, entry.run) || contradicts(record.provenance?.run, entry.run)
      || contradicts(workflowOf(record.workflow), workflowOf(entry.workflow))
      || contradicts(workflowOf(record.provenance?.workflow), workflow)
      || (record.attempt ?? null) !== (entry.attempt ?? null) || nonFinal.has(record.verdict)
      || (!final.has(record.verdict) && nonFinal.has(record.status))
      || contradicts(completedAt, timestamp(entry.at))) {
      runRecords.mismatched++;
      continue;
    }
    const startedAt = timestamp(record.startedAt);
    if (startedAt === null || !workflow) {
      runRecords.invalid++;
      continue;
    }
    const startingReleases = new Set();
    for (const launch of launchesByRun.get(entry.run) ?? []) {
      if (contradicts(launch.workflow, workflow)) journal.invalid++;
      else if (launch.release) startingReleases.add(launch.release);
    }
    const provenanceRelease = label(record.provenance?.release);
    if (provenanceRelease) {
      startingReleases.add(provenanceRelease);
      // The verifier copies the provenance release when it exists. Otherwise the verdict can name the check-time release.
      if (label(entry.release)) startingReleases.add(entry.release);
    }
    const release = startingReleases.size === 1 ? startingReleases.values().next().value : null;
    const provenanceTask = typeof record.provenance?.task === 'string' ? record.provenance.task.match(/^(?:Backlog task )?([A-Za-z][A-Za-z0-9]*-\d+)\b/)?.[1] : null;
    const usage = runUsage(record, [...launchTasks.get(entry.run) ?? [], ...receipts.links.get(entry.run) ?? [], provenanceTask]);
    runs.push({ run: entry.run, workflow, startedAt, completedAt, verdict: entry.verdict, release, usage });
  }
  const ledger = readLedgerHistory(project);
  const reliability = readReliability(content, { timestamp, readRecord });
  return {
    runs, launches, statuses, activations: activation.activations, ledger, reliability,
    coverage: { journal, runRecords, activations: activation.coverage, ledger: ledger.coverage, receipts: receipts.coverage, reliability: { undated: reliability.undated } },
  };
}

export const metricCatalogue = {
  'runs.count': {
    name: 'Recorded runs',
    definition: 'Runs with a final verdict and a matching recorded start in the window',
    unit: 'runs',
    source: 'runs.jsonl and referenced run-record.json files',
    calculate(runs) { return runs.length; },
  },
  ...costMeasures,
  ...flowCatalogue,
  ...reliabilityCatalogue,
};

function countWindow(sources, [since, until], by) {
  const { runs, coverage } = sources;
  const entries = runs.filter(run => since <= run.startedAt && run.startedAt < until);
  const gaps = coverage.journal.status !== 'readable' || coverage.journal.invalid > 0
    || Object.values(coverage.runRecords).some(count => count > 0);
  const workflows = new Map(), groups = new Map();
  const groupOf = run => {
    if (by === 'release') return run.release;
    const utcDay = floorDiv(run.startedAt, DAY);
    const daysSinceMonday = ((utcDay + 3n) % 7n + 7n) % 7n;
    return (by === 'day' ? utcDay : utcDay - daysSinceMonday) * DAY;
  };
  for (const run of entries) {
    const matches = workflows.get(run.workflow) ?? [];
    matches.push(run);
    workflows.set(run.workflow, matches);
    if (!by) continue;
    const key = groupOf(run);
    const grouped = groups.get(key) ?? [];
    grouped.push(run);
    groups.set(key, grouped);
  }
  const measureId = 'runs.count';
  const row = (dimensions, sample) => {
    const sampleSize = sample.length;
    return { measureId, dimensions, value: gaps && !sampleSize ? null : metricCatalogue[measureId].calculate(sample),
      sampleSize, eligibleCount: gaps ? null : sampleSize,
      sourceCoverage: gaps ? (sampleSize ? 'partial' : 'unavailable') : 'complete' };
  };
  const rows = [row({}, entries)];
  for (const workflow of [...workflows.keys()].sort()) rows.push(row({ workflow }, workflows.get(workflow)));
  const keys = [...groups.keys()].filter(key => key !== null).sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
  if (groups.has(null)) keys.push(null);
  const dims = key => {
    const end = by === 'release' ? null : key + (by === 'week' ? 7n : 1n) * DAY;
    return by === 'release' ? { release: key } : { since: iso(since > key ? since : key), until: iso(until < end ? until : end) };
  };
  for (const key of keys) rows.push(row(dims(key), groups.get(key)));
  rows.push(...costRows(entries, by && { keys, of: groupOf, dims }, gaps));
  rows.push(...computeFlowWindow(sources, [since, until], by, { DAY, floorDiv, iso }));
  rows.push(...reliabilityRows(sources, [since, until]));
  return { since: iso(since), until: iso(until), rows };
}

export function metricsReport(projects, windows, by) {
  const measures = Object.fromEntries(Object.entries(metricCatalogue).map(([id, { name, definition, unit, source }]) =>
    [id, { name, definition, unit, source }]));
  return { schemaVersion: 1, measures, projects: projects.map(({ project, sources }) => ({
    project, coverage: sources.coverage,
    current: countWindow(sources, windows.current, by), previous: countWindow(sources, windows.previous, by),
  })) };
}

const textLabel = value => value.replace(/[\\|\p{Cc}\p{Cf}]/gu, char => `\\u{${char.codePointAt(0).toString(16)}}`);
function cells({ measureId, dimensions: d, value, sampleSize, eligibleCount, sourceCoverage }) {
  const tail = [value ?? 'unavailable', sampleSize, eligibleCount ?? 'unknown', sourceCoverage];
  if (d.stage) {
    const [group, scope] = Object.hasOwn(d, 'release') ? ['Stage / Release', `${d.stage} / ${d.release ?? 'unattributed'}`]
      : d.since ? ['Stage / UTC bucket', `${d.stage} / ${d.since} to ${d.until}`] : ['Stage', d.stage];
    return [measureId, group, textLabel(scope), ...tail];
  }
  const parts = [];
  if (Object.hasOwn(d, 'task')) parts.push(['Task', d.task ?? 'unattributed']);
  if (Object.hasOwn(d, 'node')) parts.push(['Step', `${d.workflow} ${d.node}`]);
  else if (d.workflow) parts.push(['Workflow', d.workflow]);
  if (Object.hasOwn(d, 'provider')) parts.push(['Model', d.provider === null ? 'unattributed' : `${d.provider} ${d.model} effort ${d.effort}`]);
  if (d.outcome) parts.push(['Outcome', d.outcome]);
  if (d.cause) parts.push(['Cause', d.cause]);
  if (Object.hasOwn(d, 'release')) parts.push(['Release', d.release ?? 'unattributed']);
  if (d.since) parts.push(['UTC bucket', `${d.since} to ${d.until}`]);
  if (!parts.length) parts.push(['Total', measureId.startsWith('flow.') ? 'all tasks' : 'all runs']);
  return [measureId, parts.map(([group]) => group).join(', '), parts.map(([, scope]) => textLabel(scope)).join(', '),
    value ?? 'unavailable', sampleSize, eligibleCount ?? 'unknown', sourceCoverage];
}
export function formatMetrics(report) {
  const lines = [];
  for (const [id, measure] of Object.entries(report.measures)) {
    lines.push(`${measure.name} (${id}) | ${measure.definition} | Unit ${measure.unit} | Source ${measure.source}`);
  }
  for (const p of report.projects) {
    const { journal, runRecords, activations, ledger, receipts, reliability } = p.coverage;
    const ledgerSummary = ledger
      ? ` | ledger ${ledger.status}${ledger.route ? ` (${textLabel(ledger.route)})` : ''}, ${ledger.commits} commits${ledger.incompleteHistory ? ', incomplete history' : ''}, ${ledger.missingObjects} missing objects, ${ledger.parseErrors} parse errors, ${ledger.branchFactGaps} branch gaps, ${ledger.authorityGaps} authority gaps, ${ledger.backwardTimestamps} backward timestamps`
      : '';
    lines.push('', textLabel(p.project),
      `Sources | runs.jsonl ${journal.status}, ${journal.invalid} invalid rows, ${journal.unknownTimes} rows with unknown observation times | run-record.json ${runRecords.missing} missing, ${runRecords.invalid} invalid, ${runRecords.mismatched} mismatched | active.json ${activations.status}, ${activations.invalid} incomplete entries${ledgerSummary} | hb/backlog ${receipts.status}, ${receipts.invalid} invalid receipts | reliability ${reliability.undated} undated incidents`);
    for (const period of ['current', 'previous']) {
      const { since, until, rows } = p[period];
      const usage = rows.filter(r => Object.hasOwn(costMeasures, r.measureId));
      lines.push(`${period} [${since}, ${until})`, 'Measure | Group | Scope | Value | Sample size | Eligible count | Coverage');
      for (const row of rows.filter(r => !Object.hasOwn(costMeasures, r.measureId))) lines.push(cells(row).join(' | '));
      if (!usage.length) continue;
      lines.push('Measure | Group | Scope | Value | Sample size | Eligible count | Coverage | Partial USD samples | Runs without node inventory');
      for (const row of usage) lines.push([...cells(row), row.partialSamples ?? '–', row.unavailableInventories ?? '–'].join(' | '));
    }
  }
  return lines.join('\n');
}
