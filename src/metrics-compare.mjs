// `hb metrics --change`: the catalogue rows of the two equal windows on either side of a named instant, paired by measure and
// dimensions. Reads only; the windows and rows come from metrics.mjs, so each side equals the ordinary report for its bounds.
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { git, tip } from '../components/backlog/lib/ledger.mjs';
import { LOG_FILE, replay } from '../components/backlog/lib/optimisation.mjs';
import { resolveWorkflowRoute, workflowConfig } from '../components/backlog/lib/remotes.mjs';
import {
  DAY, DATE_LIMIT, NS_PER_MS, bucketKey, cells, iso, metricCatalogue, readMetricSources, representable, timestamp,
} from './metrics.mjs';
import { cohortSummary, cohortWindow, observedKind } from './metrics-cohorts.mjs';
import { LATER_FIX_MEASURES } from './metrics-later-fixes.mjs';
import { bareFileName } from './util.mjs';

const DEFAULT_DAYS = 7n;
// Rows replayed from the backlog ledger have their own first observation; every other row uses the run journal's.
const LEDGER_ROWS = new Set(['quality.recheck_receipts', 'quality.findings', 'quality.reviewer_findings', 'quality.owner_rejections', 'quality.returns', ...LATER_FIX_MEASURES]);
const ledgerRow = (id) => id.startsWith('flow.') || LEDGER_ROWS.has(id);
const textLabel = (value) => String(value).replace(/[\\|\p{Cc}\p{Cf}]/gu, (char) => `\\u{${char.codePointAt(0).toString(16)}}`);

// The validated change: { kind, id | at, text, span } with the span of one side in nanoseconds. Throws for a bad request.
export function parseChange(selector, windowDays) {
  const [, kind, value] = /^(release|optimisation|date):([^]*)$/.exec(selector ?? '') ?? [];
  const change = { kind, text: selector };
  if (kind === 'release') {
    if (!bareFileName(value) || value !== value.trim() || /\s/.test(value)) throw new Error('--change release: needs a release ID');
    change.id = value;
  } else if (kind === 'optimisation') {
    if (!/^O[1-9]\d*$/.test(value)) throw new Error('--change optimisation: needs an entry ID such as O12');
    change.id = value;
  } else if (kind === 'date') {
    change.at = timestamp(value);
    if (change.at === null) throw new Error('--change date: needs a UTC date or an ISO timestamp with a zone and up to nine fractional digits');
  } else throw new Error('--change must be release:<ID>, optimisation:O<n> or date:<UTC date or timestamp>');
  if (windowDays !== undefined && !/^[1-9]\d*$/.test(windowDays)) throw new Error('--window-days needs a positive whole number of days');
  const days = windowDays === undefined ? DEFAULT_DAYS : BigInt(windowDays);
  if (days * DAY > 2n * DATE_LIMIT) throw new Error('--window-days is too large for a representable date range');
  change.span = days * DAY;
  change.days = Number(days);
  if (kind === 'date' && !windowsAround(change.at, change.span)) throw new Error('the windows around --change are outside the representable date range');
  return change;
}

function windowsAround(anchor, span) {
  const [start, stop] = [anchor - span, anchor + span];
  return representable(start) && representable(stop) ? { previous: [start, anchor], current: [anchor, stop] } : null;
}

// The retained ledger's optimisation log at the local tip of the project's configured route: no fetch, no write.
function readOptimisationLog(project) {
  if (!commonDir(project)) return { reason: 'the project has no Git repository holding the backlog ledger' };
  try {
    const commit = tip(project, resolveWorkflowRoute(project, workflowConfig(project, git), git));
    if (!commit) return { reason: 'the local backlog ledger is missing on its configured route' };
    const listed = git(project, ['ls-tree', '--name-only', commit, LOG_FILE], { allowFail: true });
    if (!listed.ok) return { reason: 'the local ledger tip is unreadable' };
    if (!listed.out) return { reason: 'the ledger has no optimisation log' };
    const blob = git(project, ['cat-file', 'blob', `${commit}:${LOG_FILE}`], { allowFail: true, raw: true });
    return blob.ok ? { text: blob.out } : { reason: 'the optimisation log object is not available locally' };
  } catch { return { reason: 'the local backlog ledger is unreadable' }; }
}

// One project's anchor: { at, source } or { reason }.
export function resolveAnchor(project, change, activation) {
  if (change.kind === 'date') return { at: change.at, source: 'explicit instant, normalised to UTC' };
  if (change.kind === 'release') {
    const found = activation.activations.filter((entry) => entry.release === change.id);
    if (!found.length) return { reason: `release ${change.id} is not in the recorded activation history` };
    if (found.length > 1) return { reason: `release ${change.id} appears ${found.length} times in the activation history (activations and rollbacks)` };
    if (found[0].at === null) return { reason: `the activation of ${change.id} has no usable timestamp` };
    return { at: found[0].at, source: 'recorded release activation' };
  }
  const log = readOptimisationLog(project);
  if (log.reason) return { reason: log.reason };
  let entry;
  try { entry = replay(log.text).get(change.id); } catch { return { reason: 'the optimisation log is unreadable' }; }
  if (!entry) return { reason: `${change.id} is not in the optimisation log` };
  const at = timestamp(entry.firstSeen);
  return at === null ? { reason: `${change.id} has no usable first recorded date` }
    : { at, source: `first recorded date of ${change.id}, at UTC midnight` };
}

// Where each kind of source has evidence: from its first observation to the time the report ran.
function observedStarts({ runs, launches, statuses, ledger }) {
  const times = [...runs.flatMap((r) => [r.startedAt, r.completedAt]), ...launches.map((l) => l.at), ...statuses.map((s) => s.at)].filter((t) => t !== null);
  const least = (list) => (list.length ? list.reduce((a, b) => (b < a ? b : a)) : null);
  return { journal: least(times), ledger: ledger?.firstCommitAt ?? null };
}

const gap = (a, b) => Number((a - b).toPrecision(15));
const dimsKey = (dimensions) => JSON.stringify(Object.entries(dimensions).sort(([a], [b]) => (a < b ? -1 : 1)));

function pair(before, after, by, outside) {
  const entries = new Map();
  const spanOf = (dims) => timestamp(dims.until) - timestamp(dims.since);
  const place = (side, row) => {
    const { since, until, ...other } = row.dimensions;
    const bucket = since === undefined ? null : { since, until };
    const key = dimsKey({ ...other, measure: row.measureId, ...(row.cohort !== undefined && { cohort: row.cohort }), ...(row.size !== undefined && { size: row.size }),
      ...(bucket && { bucket: String(bucketKey(timestamp(since), by)) }) });
    const entry = entries.get(key) ?? { measureId: row.measureId, dimensions: other, cohort: row.cohort, size: row.size,
      bucket: bucket && { before: null, after: null }, before: null, after: null };
    entry[side] = row;
    if (bucket) entry.bucket[side] = bucket;
    entries.set(key, entry);
  };
  before.rows.forEach((row) => place('before', row));
  after.rows.forEach((row) => place('after', row));
  const models = { before: new Set(), after: new Set() };
  const scopeOf = ({ provider, model, effort, ...scope }, measureId) => `${measureId} ${dimsKey(scope)}`; // eslint-disable-line no-unused-vars
  const isModel = (entry) => Object.hasOwn(entry.dimensions, 'provider');
  for (const entry of entries.values()) if (isModel(entry)) for (const side of ['before', 'after']) if (entry[side]) models[side].add(scopeOf(entry.dimensions, entry.measureId));
  return [...entries.values()].map((entry) => {
    const side = (name) => {
      const row = entry[name];
      if (!row) return null;
      const observed = !outside(name, row.measureId);
      // eligibleCount is the sample a rate stands on (a first-pass rate's sampleSize counts only the passes).
      return { value: row.value, sampleSize: row.sampleSize, ...(typeof row.eligibleCount === 'number' && { eligibleCount: row.eligibleCount }), sourceCoverage: row.sourceCoverage, observed,
        complete: row.sourceCoverage === 'complete' && observed };
    };
    const [b, a] = [side('before'), side('after')];
    const out = { measureId: entry.measureId, unit: metricCatalogue[entry.measureId]?.unit ?? null, dimensions: entry.dimensions,
      ...(entry.cohort !== undefined && { cohort: entry.cohort }), ...(entry.size !== undefined && { size: entry.size }),
      ...(entry.bucket && { bucket: entry.bucket }), before: b, after: a, difference: null, reason: null };
    const model = isModel(entry);
    if (entry.cohort === 'unknown' || entry.cohort === 'mixed') {
      out.reason = `${entry.cohort} cohort: no like-for-like comparison`;
    } else if (!b || !a) {
      const other = model && models[b ? 'after' : 'before'].has(scopeOf(entry.dimensions, entry.measureId));
      const changed = entry.cohort !== undefined && entry.cohort !== 'none';
      out.reason = changed ? `cohort change: this cohort has rows in the ${b ? 'before' : 'after'} window only` : other ? 'the other side has other models; no model class or effort equivalence is recorded'
        : `no ${b ? 'after' : 'before'} row to pair with`;
    } else if (!b.complete || !a.complete) {
      out.reason = `${[['before', b], ['after', a]].filter(([, s]) => !s.complete).map(([n]) => n).join(' and ')} evidence incomplete`;
    } else if (typeof b.value !== 'number' || typeof a.value !== 'number') {
      out.reason = 'a value is unavailable';
    } else if (entry.dimensions.provider === null) {
      out.reason = 'unattributed model cohort';
    } else if (entry.bucket && spanOf(entry.bucket.before) !== spanOf(entry.bucket.after)) {
      out.reason = 'the clipped bucket spans differ in length';
    } else {
      out.difference = gap(a.value, b.value);
      // Only an identical recorded provider, model and effort pairs, so the class is that model and both efforts are the same label.
      if (model) out.model = { class: `${entry.dimensions.provider} ${entry.dimensions.model}`, beforeEffort: entry.dimensions.effort, afterEffort: entry.dimensions.effort };
    }
    return out;
  });
}

// projects: [{ project, activation, sources? }], sources being readMetricSources' result when already read. now: milliseconds since the epoch, the end of everything observed.
export function compareReport(projects, change, by, now) {
  const nowNs = BigInt(now) * NS_PER_MS;
  const measures = Object.fromEntries(Object.entries(metricCatalogue).map(([id, { name, definition, unit, source, target }]) => [id, { name, definition, unit, source, ...(target !== undefined && { target }), observed: observedKind(id) }]));
  return {
    schemaVersion: 2, measures, change: { selector: change.text, windowDays: change.days },
    projects: projects.map(({ project, activation, sources: read }) => {
      const anchor = resolveAnchor(project, change, activation);
      const windows = anchor.at === undefined ? null : windowsAround(anchor.at, change.span);
      if (!windows) {
        return { project, anchor: { status: 'unavailable', reason: anchor.reason ?? 'the windows around the anchor are outside the representable date range' } };
      }
      const sources = read ?? readMetricSources(project, activation);
      const starts = observedStarts(sources);
      const outside = (side, measureId) => {
        const [since, until] = windows[side === 'before' ? 'previous' : 'current'];
        const from = ledgerRow(measureId) ? starts.ledger : starts.journal;
        return from === null || since < from || until > nowNs;
      };
      const [before, after] = [windows.previous, windows.current].map((w) => cohortWindow(sources, w, by));
      return {
        project, coverage: sources.coverage,
        anchor: { status: 'available', at: iso(anchor.at), source: anchor.source },
        observed: { journalSince: starts.journal === null ? null : iso(starts.journal), ledgerSince: starts.ledger === null ? null : iso(starts.ledger), until: iso(nowNs) },
        ...cohortSummary(sources, [before, after]), before, after, comparisons: pair(before, after, by, outside),
      };
    }),
  };
}

const sideText = (s) => (s ? [s.value ?? 'unavailable', s.sampleSize, `${s.sourceCoverage}${s.observed ? '' : ' (outside observed bounds)'}`] : ['–', '–', '–']);
const signed = (n) => (n > 0 ? `+${n}` : String(n));

export function formatChange(report) {
  const lines = [`Change ${textLabel(report.change.selector)} | ${report.change.windowDays} days per side, start inclusive and end exclusive; after minus before; observational, not causal`];
  for (const [id, measure] of Object.entries(report.measures)) {
    lines.push(`${measure.name} (${id}) | ${measure.definition} | Unit ${measure.unit} | Source ${measure.source}`);
  }
  for (const p of report.projects) {
    lines.push('', textLabel(p.project));
    if (p.anchor.status !== 'available') {
      lines.push(`Anchor | unavailable | ${p.anchor.reason}`);
      continue;
    }
    lines.push(`Anchor | ${p.anchor.at} | ${p.anchor.source}`,
      `Cohort change | only after: ${p.cohortChange.onlyCurrent.length ? p.cohortChange.onlyCurrent.map(textLabel).join(', ') : 'none'} | only before: ${p.cohortChange.onlyPrevious.length ? p.cohortChange.onlyPrevious.map(textLabel).join(', ') : 'none'}`,
      `Before | [${p.before.since}, ${p.before.until})`, `After | [${p.after.since}, ${p.after.until})`,
      `Observed | run journal from ${p.observed.journalSince ?? 'unknown'}, ledger from ${p.observed.ledgerSince ?? 'unknown'}, until ${p.observed.until}`,
      'Measure | Cohort | Group | Scope | Unit | Before value | Before sample | Before coverage | After value | After sample | After coverage | Difference | Note');
    for (const c of p.comparisons) {
      const [, group, scope] = cells({ measureId: c.measureId, dimensions: c.dimensions, size: c.size, value: null, sampleSize: 0, eligibleCount: null, sourceCoverage: '' });
      const spans = c.bucket && ['before', 'after'].filter((n) => c.bucket[n]).map((n) => `${n} ${c.bucket[n].since} to ${c.bucket[n].until}`).join('; ');
      const bare = !Object.keys(c.dimensions).length;
      const note = c.difference === null ? `difference unavailable: ${c.reason}`
        : c.model ? `class ${textLabel(c.model.class)}, effort ${textLabel(c.model.beforeEffort)} to ${textLabel(c.model.afterEffort)}` : '';
      lines.push([c.measureId, c.cohort === undefined ? '–' : textLabel(c.cohort), c.bucket ? (bare ? 'UTC bucket' : `${group}, UTC bucket`) : group, c.bucket ? (bare ? spans : `${scope}, ${spans}`) : scope,
        c.unit, ...sideText(c.before), ...sideText(c.after), c.difference === null ? 'unavailable' : signed(c.difference), note].join(' | '));
    }
  }
  return lines.join('\n');
}
