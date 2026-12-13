// DH-1264: the headline values of `hb metrics --json` the hb ui Metrics dashboard reads and the measure rows lack: per
// cohort and window the median lead time over all size classes, the median USD per task and the median build wall time
// per UTC day; per project the release activations inside the two windows. Never pooled across cohorts.
import { ledgerOf } from './metrics-cohorts.mjs';
import { costRows } from './metrics-costs.mjs';
import { computeFlowWindow, medianMs } from './metrics-flow.mjs';
import { DAY, floorDiv, iso, runGaps, timestamp } from './metrics.mjs';

const BUILD = 'hornbook-task';
// shortcut: a window over this many days gets no per-day list, so a stray wide --since cannot bloat the report.
const MAX_DAYS = 400n;

// The UTC days a window touches, each with the median wall time of the build runs started that day.
function buildDays(builds, [since, until]) {
  const [first, last] = [floorDiv(since, DAY), floorDiv(until - 1n, DAY)];
  if (last - first >= MAX_DAYS) return null;
  const days = [];
  for (let day = first; day <= last; day++) {
    const wall = builds.filter((r) => floorDiv(r.startedAt, DAY) === day).map((r) => r.wallMs).filter((v) => v !== null);
    days.push({ day: iso(day * DAY).slice(0, 10), value: medianMs(wall), sampleSize: wall.length });
  }
  return days;
}

// The median over the cohort's tasks of each task's USD, with the coverage of the per-task cost rows it reads.
function usdPerTask(runs, gaps) {
  const rows = costRows(runs, null, gaps).filter((r) => r.measureId === 'task.usd' && r.dimensions.task != null);
  const values = rows.map((r) => r.value).filter((v) => v !== null);
  const partialSamples = rows.reduce((n, r) => n + r.partialSamples, 0);
  return { value: medianMs(values), sampleSize: values.length, eligibleCount: gaps ? null : rows.length, partialSamples,
    sourceCoverage: !gaps && rows.every((r) => r.sourceCoverage === 'complete') ? 'complete' : values.length ? 'partial' : 'unavailable' };
}

// The median lead time of the cohort's tasks completed in the window, all size classes together, as flow.lead_time counts it.
function leadTime(sources, window, tasks) {
  const ledger = sources.ledger?.coverage.status === 'readable' ? ledgerOf(sources.ledger, tasks) : sources.ledger;
  const row = computeFlowWindow({ ...sources, ledger }, window, undefined, { DAY, floorDiv, iso, timestamp })
    .find((r) => r.measureId === 'flow.lead_time' && !Object.keys(r.dimensions).length);
  return { value: row.value, sampleSize: row.sampleSize, eligibleCount: row.eligibleCount, sourceCoverage: row.sourceCoverage };
}

// `{ [cohort]: { leadTime, usdPerTask, buildDays } }` for one window and the given cohort keys.
export function headline(sources, window, keys) {
  const [since, until] = window;
  const gaps = runGaps(sources.coverage);
  const inWindow = sources.runs.filter((r) => since <= r.startedAt && r.startedAt < until);
  const completed = (sources.ledger?.completions ?? []).filter(c => since <= c.at && c.at < until);
  return Object.fromEntries(keys.map((key) => {
    const runs = inWindow.filter((r) => r.cohort === key);
    const tasks = new Set(completed.filter(c => sources.cohorts.taskCohort(c.task) === key).map(c => c.task));
    return [key, { leadTime: leadTime(sources, window, tasks), usdPerTask: usdPerTask(runs, gaps), buildDays: buildDays(runs.filter((r) => r.workflow === BUILD), window) }];
  }));
}

// The release activations from the start of the previous window to the end of the current one, oldest first.
export function releasesIn(activations, [since, until]) {
  return activations.filter((a) => a.at !== null && since <= a.at && a.at < until)
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)).map((a) => ({ release: a.release, at: iso(a.at) }));
}
