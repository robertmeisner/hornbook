import fs from 'node:fs';
import { currentWorkflow, statePath } from './names.mjs';
import { readRunJournal, runJournalRows, runRecordReader } from './runs.mjs';
import { bareFileName } from './util.mjs';

const DAY = 86400000;
const DATE = /^(\d{4}|[+-]\d{6})-(\d{2})-(\d{2})(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d))?$/;
const iso = time => new Date(time).toISOString();
const label = value => typeof value === 'string' && value.trim() ? value : null;
const object = value => value && typeof value === 'object' && !Array.isArray(value);

function timestamp(value) {
  const parts = typeof value === 'string' && value === value.trim() && DATE.exec(value);
  if (!parts) return null;
  const [year, month, day] = parts.slice(1, 4).map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const lastDay = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  const time = Date.parse(value);
  return Number.isFinite(time) && day >= 1 && day <= lastDay ? time : null;
}

export function metricWindows({ since, until, by } = {}, now = Date.now()) {
  if (by !== undefined && !['day', 'week', 'release'].includes(by)) throw new Error('--by must be day, week or release');
  const stop = until === undefined ? now : timestamp(until);
  const start = since === undefined ? stop - 7 * DAY : timestamp(since);
  if (stop === null) throw new Error('--until must be a UTC date or an ISO timestamp with a zone');
  if (start === null) throw new Error('--since must be a UTC date or an ISO timestamp with a zone');
  if (!Number.isFinite(+new Date(start)) || stop <= start) throw new Error('invalid or empty metrics range');
  const preceding = start - (stop - start);
  if (!Number.isFinite(+new Date(preceding))) throw new Error('preceding metrics range is unrepresentable');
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
  const latest = new Map(), launchReleases = new Map();
  for (const { row } of runJournalRows(content)) {
    if (!object(row) || (row.run !== undefined && !label(row.run)) || (row.verdict !== undefined && !label(row.verdict))) {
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
    const launched = row.launch || row.deliveryLaunch;
    if (launched) {
      const release = label(row.deliveryLaunch?.release) ?? (row.verdict ? null : label(row.release));
      launches.push({ ...observation, release });
      if (release) {
        const releases = launchReleases.get(row.run) ?? new Set();
        releases.add(release);
        launchReleases.set(row.run, releases);
      }
    }
    if (hasStatus) {
      statuses.push({ ...observation, status: status ?? (row.retired === true ? 'retired' : null),
        at: statusAt, verdict: row.verdict ?? null });
    }
    if ((launched && observation.at === null) || (hasStatus && statusAt === null)) journal.unknownTimes++;
    if (row.verdict && !nonFinal.has(row.verdict)) latest.set(row.run, row);
  }
  const readRecord = runRecordReader(project);
  for (const entry of latest.values()) {
    if (entry.verdict === 'launch-failed') continue;
    const { status, record } = readRecord(label(entry.artifacts));
    if (status !== 'readable') {
      runRecords[status]++;
      continue;
    }
    const workflow = workflowOf(record.workflow) ?? workflowOf(entry.workflow);
    const completedAt = timestamp(record.completedAt);
    // A resume can overwrite the artifact for an earlier verdict, even when it only reaches a pause.
    if (contradicts(record.run, entry.run) || contradicts(record.provenance?.run, entry.run)
      || contradicts(workflowOf(record.workflow), workflowOf(entry.workflow))
      || contradicts(workflowOf(record.provenance?.workflow), workflow)
      || (record.attempt ?? null) !== (entry.attempt ?? null) || nonFinal.has(record.verdict) || nonFinal.has(record.status)
      || contradicts(completedAt, timestamp(entry.at))) {
      runRecords.mismatched++;
      continue;
    }
    const startedAt = timestamp(record.startedAt);
    if (startedAt === null || !workflow) {
      runRecords.invalid++;
      continue;
    }
    const startingReleases = launchReleases.get(entry.run) ?? new Set();
    const provenanceRelease = label(record.provenance?.release);
    if (provenanceRelease) {
      startingReleases.add(provenanceRelease);
      // The verifier copies the provenance release when it exists. Otherwise the verdict can name the check-time release.
      if (label(entry.release)) startingReleases.add(entry.release);
    }
    const release = startingReleases.size === 1 ? startingReleases.values().next().value : null;
    runs.push({ run: entry.run, workflow, startedAt, completedAt, verdict: entry.verdict, release });
  }
  return { runs, launches, statuses, activations: activation.activations, coverage: { journal, runRecords, activations: activation.coverage } };
}

export const metricCatalogue = {
  'runs.count': {
    name: 'Recorded runs',
    definition: 'Runs with a final verdict and a matching recorded start in the window',
    unit: 'runs',
    source: 'runs.jsonl and referenced run-record.json files',
    calculate(runs) { return runs.length; },
  },
};

function countWindow({ runs, coverage }, [since, until], by) {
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
      const midnight = Math.floor(run.startedAt / DAY) * DAY;
      key = by === 'day' ? midnight : midnight - ((new Date(midnight).getUTCDay() + 6) % 7) * DAY;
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
  const keys = by === 'release' ? [...groups.keys()].filter(key => key !== null).sort() : [...groups.keys()].sort((a, b) => a - b);
  if (groups.has(null)) keys.push(null);
  for (const key of keys) {
    const dimensions = by === 'release' ? { release: key }
      : { since: iso(Math.max(since, key)), until: iso(Math.min(until, key + (by === 'week' ? 7 : 1) * DAY)) };
    rows.push(row(dimensions, groups.get(key)));
  }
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
    const { journal, runRecords, activations } = p.coverage;
    lines.push('', textLabel(p.project),
      `Sources | runs.jsonl ${journal.status}, ${journal.invalid} invalid rows, ${journal.unknownTimes} rows with unknown observation times | run-record.json ${runRecords.missing} missing, ${runRecords.invalid} invalid, ${runRecords.mismatched} mismatched | active.json ${activations.status}, ${activations.invalid} incomplete entries`);
    for (const period of ['current', 'previous']) {
      const { since, until, rows } = p[period];
      lines.push(`${period} [${since}, ${until})`, 'Measure | Group | Scope | Value | Sample size | Eligible count | Coverage');
      for (const { measureId, dimensions: d, value, sampleSize, eligibleCount, sourceCoverage } of rows) {
        const group = d.workflow ? 'Workflow' : Object.hasOwn(d, 'release') ? 'Release' : d.since ? 'UTC bucket' : 'Total';
        const scope = d.workflow ?? (group === 'Release' ? d.release ?? 'unattributed' : d.since ? `${d.since} to ${d.until}` : 'all runs');
        lines.push([measureId, group, textLabel(scope), value ?? 'unavailable', sampleSize, eligibleCount ?? 'unknown', sourceCoverage].join(' | '));
      }
    }
  }
  return lines.join('\n');
}
