import fs from 'node:fs';
import { readLedgerHistory } from '../components/backlog/lib/flow-history.mjs';
import { computeFlowWindow, flowCatalogue } from './metrics-flow.mjs';
import { readReliability, reliabilityCatalogue, reliabilityRows } from './metrics-reliability.mjs';
import { qualityCatalogue, qualityRows, readLaneEvidence } from './metrics-quality.mjs';
import { currentWorkflow, statePath } from './names.mjs';
import { readRunJournal, rounds, runJournalRows, runRecordReader } from './runs.mjs';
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
  const latest = new Map(), launchesByRun = new Map();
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
    }
    if (hasStatus) {
      statuses.push({ ...observation, status: status ?? (row.retired === true ? 'retired' : null),
        at: statusAt, verdict: row.verdict ?? null });
    }
    if ((launched && observation.at === null) || (hasStatus && statusAt === null)) journal.unknownTimes++;
    if (final.has(row.verdict)) latest.set(row.run, row);
  }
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
    // Review rounds and the check-inapplicability declaration are read here, so the build measures share runs report's rule.
    runs.push({ run: entry.run, workflow, startedAt, completedAt, verdict: entry.verdict, release,
      rounds: rounds(workflow, record), checkApplicable: record.checksNotApplicable?.state !== 'not-applicable' });
  }
  const ledger = readLedgerHistory(project);
  const reliability = readReliability(content, { timestamp, readRecord });
  const lane = readLaneEvidence(project);
  return {
    runs, launches, statuses, activations: activation.activations, ledger, reliability, lane,
    coverage: { journal, runRecords, activations: activation.coverage, ledger: ledger.coverage,
      reliability: { undated: reliability.undated }, lane: lane.coverage },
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
  ...flowCatalogue,
  ...reliabilityCatalogue,
  ...qualityCatalogue,
};

function countWindow(sources, [since, until], by) {
  const { runs, coverage } = sources;
  const entries = runs.filter(run => since <= run.startedAt && run.startedAt < until);
  const gaps = coverage.journal.status !== 'readable' || coverage.journal.invalid > 0
    || Object.values(coverage.runRecords).some(count => count > 0);
  const workflows = new Map(), groups = new Map();
  for (const run of entries) {
    const matches = workflows.get(run.workflow) ?? [];
    matches.push(run);
    workflows.set(run.workflow, matches);
    if (!by) continue;
    let key = run.release;
    if (by !== 'release') {
      const utcDay = floorDiv(run.startedAt, DAY);
      const daysSinceMonday = ((utcDay + 3n) % 7n + 7n) % 7n;
      key = (by === 'day' ? utcDay : utcDay - daysSinceMonday) * DAY;
    }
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
  for (const key of keys) {
    const end = by === 'release' ? null : key + (by === 'week' ? 7n : 1n) * DAY;
    const dimensions = by === 'release' ? { release: key }
      : { since: iso(since > key ? since : key), until: iso(until < end ? until : end) };
    rows.push(row(dimensions, groups.get(key)));
  }
  rows.push(...computeFlowWindow(sources, [since, until], by, { DAY, floorDiv, iso }));
  rows.push(...reliabilityRows(sources, [since, until]));
  rows.push(...qualityRows(sources, [since, until], by, { DAY, floorDiv, iso, timestamp }));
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
export function formatMetrics(report) {
  const lines = [];
  for (const [id, measure] of Object.entries(report.measures)) {
    lines.push(`${measure.name} (${id}) | ${measure.definition} | Unit ${measure.unit} | Source ${measure.source}`);
  }
  for (const p of report.projects) {
    const { journal, runRecords, activations, ledger, reliability, lane } = p.coverage;
    const ledgerSummary = ledger
      ? ` | ledger ${ledger.status}${ledger.route ? ` (${textLabel(ledger.route)})` : ''}, ${ledger.commits} commits${ledger.incompleteHistory ? ', incomplete history' : ''}, ${ledger.missingObjects} missing objects, ${ledger.parseErrors} parse errors, ${ledger.branchFactGaps} branch gaps, ${ledger.authorityGaps} authority gaps, ${ledger.backwardTimestamps} backward timestamps`
      : '';
    const laneSummary = lane ? ` | lane ${lane.status}, ${lane.undated} undated failures, ${lane.unmatched} unmatched failures` : '';
    lines.push('', textLabel(p.project),
      `Sources | runs.jsonl ${journal.status}, ${journal.invalid} invalid rows, ${journal.unknownTimes} rows with unknown observation times | run-record.json ${runRecords.missing} missing, ${runRecords.invalid} invalid, ${runRecords.mismatched} mismatched | active.json ${activations.status}, ${activations.invalid} incomplete entries${ledgerSummary}${laneSummary} | reliability ${reliability.undated} undated incidents`);
    for (const period of ['current', 'previous']) {
      const { since, until, rows } = p[period];
      lines.push(`${period} [${since}, ${until})`, 'Measure | Group | Scope | Value | Sample size | Eligible count | Coverage');
      for (const { measureId, dimensions: d, value, sampleSize, eligibleCount, sourceCoverage } of rows) {
        let group;
        let scope;
        if (d.stage) {
          if (Object.hasOwn(d, 'release')) {
            group = 'Stage / Release';
            scope = `${d.stage} / ${d.release ?? 'unattributed'}`;
          } else if (d.since) {
            group = 'Stage / UTC bucket';
            scope = `${d.stage} / ${d.since} to ${d.until}`;
          } else {
            group = 'Stage';
            scope = d.stage;
          }
        } else if (d.severity) {
          const byRelease = Object.hasOwn(d, 'release') ? ' / Release' : '';
          group = `Severity / Disposition${byRelease}`;
          scope = `${d.severity} / ${d.disposition ?? 'none'}${byRelease ? ` / ${d.release ?? 'unattributed'}` : ''}`;
        } else {
          group = d.workflow ? 'Workflow' : d.outcome ? 'Outcome' : d.cause ? 'Cause' : Object.hasOwn(d, 'release') ? 'Release' : d.since ? 'UTC bucket' : 'Total';
          const ledgerMeasure = ['quality.recheck_receipts', 'quality.findings', 'quality.owner_rejections', 'quality.returns'].includes(measureId);
          scope = d.workflow ?? d.outcome ?? d.cause ?? (group === 'Release' ? d.release ?? 'unattributed' : d.since ? `${d.since} to ${d.until}` : (measureId.startsWith('flow.') || ledgerMeasure ? 'all tasks' : 'all runs'));
        }
        lines.push([measureId, group, textLabel(scope), value ?? 'unavailable', sampleSize, eligibleCount ?? 'unknown', sourceCoverage].join(' | '));
      }
    }
  }
  return lines.join('\n');
}
