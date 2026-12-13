// Historical task-flow and human decision-wait measures for `hb metrics` (DH-1162).
import { landingTimes } from './metrics-landings.mjs';
import { NONTERMINAL_STAGES } from '../components/backlog/lib/flow-history.mjs';

export function medianMs(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const landingMeasures = {
  wait: ['Review to landing', 'Last independent branch review or code recheck to successful lane start. May include other work or a failed attempt'],
  verify: ['Landing to verification', 'Successful lane start to the verification receipt'],
  accept: ['Verification to acceptance', 'Verification receipt to the first acceptance receipt'],
};
export const flowCatalogue = {
  ...Object.fromEntries(Object.entries(landingMeasures).map(([field, [name, definition]]) => [`flow.landing.${field}`, {
    name, definition: `Median milliseconds. ${definition}`, unit: 'ms', source: 'Ledger receipts and landed lanes', calculate: medianMs,
  }])),
  'flow.lead_time': {
    name: 'Lead time',
    definition: 'Median milliseconds from reliable task creation time to first evidenced DONE transition in the window',
    unit: 'ms',
    source: 'pinned local ledger history',
    calculate(values) { return medianMs(values); },
  },
  'flow.cycle_time': {
    name: 'Cycle time',
    definition: 'Median milliseconds from first counted PO approval making READY observable to first evidenced DONE transition in the window',
    unit: 'ms',
    source: 'pinned local ledger history',
    calculate(values) { return medianMs(values); },
  },
  'flow.stage_time': {
    name: 'Time by stage',
    definition: 'Total observed milliseconds leaf tasks spent in each nonterminal stage, clipped to the window or bucket',
    unit: 'ms',
    source: 'pinned local ledger history',
    calculate(totalMs) { return totalMs; },
  },
  'flow.human_decision_wait': {
    name: 'Human decision wait',
    definition: 'Total observed milliseconds leaf tasks waited on at least one human-required decision queue, clipped to the window or bucket',
    unit: 'ms',
    source: 'pinned local ledger history',
    calculate(totalMs) { return totalMs; },
  },
  'flow.wip': {
    name: 'Work in progress',
    definition: 'Observed leaf tasks in each nonterminal stage immediately before the window or bucket end',
    unit: 'tasks',
    source: 'pinned local ledger history',
    calculate(count) { return count; },
  },
  'flow.throughput': {
    name: 'Throughput',
    definition: 'First evidenced DONE transitions per task in the window or bucket',
    unit: 'tasks',
    source: 'pinned local ledger history',
    calculate(count) { return count; },
  },
};

function utcBuckets(since, until, by, { DAY, floorDiv }) {
  const firstDay = floorDiv(since, DAY);
  const startDay = by === 'week' ? firstDay - (((firstDay + 3n) % 7n + 7n) % 7n) : firstDay;
  const step = by === 'week' ? 7n * DAY : DAY;
  const buckets = [];
  for (let cur = startDay * DAY; cur < until; cur += step) {
    const start = cur > since ? cur : since;
    const end = cur + step < until ? cur + step : until;
    if (end > start) buckets.push({ start, end });
  }
  return buckets;
}

// Build clipped release spans inside [since, until) from active.json history, including rollbacks.
// Time outside evidenced activation history (before the first activation or after an undated entry) stays unattributed (release: null).
export function releaseTimeline(activations, activationCoverage, since, until) {
  const activationGap = activationCoverage?.status !== 'complete';
  if (!activations?.length || activationCoverage?.status === 'missing' || activationCoverage?.status === 'invalid') {
    return { spans: [{ start: since, end: until, release: null }], activationGap };
  }
  const firstBad = activations.findIndex((a) => a.at === null);
  const usable = firstBad < 0 ? activations : activations.slice(0, firstBad);
  const truncatedByInvalid = firstBad >= 0 || (activationCoverage?.invalid ?? 0) > 0;
  if (!usable.length) {
    return { spans: [{ start: since, end: until, release: null }], activationGap: true };
  }
  // Stable sort by timestamp so simultaneous activations resolve to the later entry in history.
  const ordered = usable.map((entry, idx) => ({ ...entry, idx }))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.idx - b.idx));
  const raw = [];
  if (since < ordered[0].at) {
    raw.push({ start: since, end: ordered[0].at, release: null });
  }
  for (let i = 0; i < ordered.length; i += 1) {
    const start = ordered[i].at;
    const next = i + 1 < ordered.length ? ordered[i + 1].at : null;
    const release = truncatedByInvalid && i === ordered.length - 1 ? null : ordered[i].release;
    if (next === null || next > start) raw.push({ start, end: next, release });
  }
  const spans = [];
  for (const span of raw) {
    const start = span.start > since ? span.start : since;
    const end = span.end === null ? until : (span.end < until ? span.end : until);
    if (end > start) spans.push({ start, end, release: span.release });
  }
  return { spans, activationGap };
}

function clipOverlapNs(interval, start, end) {
  const s = interval.start > start ? interval.start : start;
  const e = interval.end === null ? end : (interval.end < end ? interval.end : end);
  return e > s ? e - s : 0n;
}

function spansOverlap(spans, start, end) {
  for (const [s, e] of spans) {
    if (s < end && (e === null || e > start)) return true;
  }
  return false;
}

function spansCoverCutoff(spans, cutoff) {
  for (const [s, e] of spans) {
    if (s < cutoff && (e === null || cutoff <= e)) return true;
  }
  return false;
}

function durationStats(intervals, rangeSpans, filter = () => true) {
  let totalNs = 0n;
  const tasks = new Set();
  for (const interval of intervals) {
    if (!filter(interval)) continue;
    let taskNs = 0n;
    for (const r of rangeSpans) {
      taskNs += clipOverlapNs(interval, r.start, r.end);
    }
    if (taskNs > 0n) {
      totalNs += taskNs;
      tasks.add(interval.task);
    }
  }
  return { ms: Number(totalNs) / 1e6, taskCount: tasks.size };
}

function wipCounts(stageIntervals, cutoff) {
  const counts = Object.fromEntries(NONTERMINAL_STAGES.map((s) => [s, 0]));
  for (const interval of stageIntervals) {
    if (interval.start < cutoff && (interval.end === null || cutoff <= interval.end)) {
      counts[interval.stage] = (counts[interval.stage] ?? 0) + 1;
    }
  }
  return counts;
}

function releaseKeysOf(spans) {
  const keys = [...new Set(spans.map((s) => s.release).filter((r) => r !== null))].sort();
  if (spans.some((s) => s.release === null)) keys.push(null);
  return keys;
}

export function releaseAtTime(spans, at) {
  for (const span of spans) {
    if (span.start <= at && at < span.end) return span.release;
  }
  return null;
}

function cohortRow(measureId, dimensions, cohort, field, gaps) {
  const cohortSize = cohort.length;
  const usable = cohort.map((c) => c[field]).filter((v) => v !== null);
  const sampleSize = usable.length;
  if (cohortSize === 0) {
    return {
      measureId,
      dimensions,
      value: null,
      sampleSize: 0,
      eligibleCount: gaps ? null : 0,
      sourceCoverage: gaps ? 'unavailable' : 'complete',
    };
  }
  const value = sampleSize ? flowCatalogue[measureId].calculate(usable) : null;
  const sourceCoverage = sampleSize === 0 ? 'unavailable'
    : (gaps || sampleSize < cohortSize ? 'partial' : 'complete');
  return {
    measureId,
    dimensions,
    value,
    sampleSize,
    eligibleCount: gaps ? null : cohortSize,
    sourceCoverage,
  };
}

function countOrDurationRow(measureId, dimensions, value, sampleSize, gaps) {
  return {
    measureId,
    dimensions,
    value: gaps && !sampleSize ? null : flowCatalogue[measureId].calculate(value),
    sampleSize,
    eligibleCount: gaps ? null : sampleSize,
    sourceCoverage: gaps ? (sampleSize ? 'partial' : 'unavailable') : 'complete',
  };
}

export function computeFlowWindow(sources, [since, until], by, { DAY, floorDiv, iso, timestamp }) {
  const ledger = sources.ledger;
  if (!ledger || ledger.coverage.status !== 'readable') {
    return Object.keys(flowCatalogue).map((measureId) => ({
      measureId,
      dimensions: {},
      value: null,
      sampleSize: 0,
      eligibleCount: null,
      ...(measureId.startsWith('flow.landing.') && { missingCount: null }),
      sourceCoverage: 'unavailable',
    }));
  }

  const cov = ledger.coverage;
  const globalGap = cov.incompleteHistory || cov.missingObjects > 0;
  const hasRangeGap = (start, end, extra = false) => extra || globalGap
    || spansOverlap(ledger.dataGapSpans, start, end)
    || spansOverlap(ledger.branchGapSpans, start, end)
    || spansOverlap(ledger.backwardSpans, start, end);
  const hasSpansGap = (rangeSpans, extra = false) => extra || globalGap
    || rangeSpans.some((r) => hasRangeGap(r.start, r.end));
  const hasWaitGap = (rangeSpans, extra = false) => hasSpansGap(rangeSpans, extra)
    || rangeSpans.some((r) => spansOverlap(ledger.authorityGapSpans, r.start, r.end));
  const hasCutoffGap = (cutoff, extra = false) => extra || globalGap
    || spansCoverCutoff(ledger.dataGapSpans, cutoff)
    || spansCoverCutoff(ledger.branchGapSpans, cutoff)
    || spansCoverCutoff(ledger.backwardSpans, cutoff);
  const hasCohortGap = (start, end, cohort, extra = false) => extra || globalGap
    || cohort.some((c) => c.hasGap)
    || spansOverlap(ledger.dataGapSpans, ledger.firstCommitAt ?? start, end)
    || spansOverlap(ledger.branchGapSpans, start, end)
    || spansOverlap(ledger.backwardSpans, start, end);

  const windowSpan = [{ start: since, end: until }];
  const inWindow = ledger.completions.filter((c) => since <= c.at && c.at < until);
  const totalCohortGap = hasCohortGap(since, until, inWindow);

  const buckets = by === 'day' || by === 'week' ? utcBuckets(since, until, by, { DAY, floorDiv }) : [];
  const timeline = by === 'release' ? releaseTimeline(sources.activations, sources.coverage?.activations, since, until) : null;
  const relKeys = timeline ? releaseKeysOf(timeline.spans) : [];

  const rows = [];

  const samples = inWindow.map(c => landingTimes(ledger.tipModel?.receipts.get(c.task) ?? [], sources.landings, timestamp));
  for (const field of Object.keys(landingMeasures)) {
    const row = cohortRow(`flow.landing.${field}`, {}, samples.map(s => ({ [field]: s?.[field] ?? null })), field, totalCohortGap);
    rows.push({ ...row, missingCount: totalCohortGap ? null : samples.length - row.sampleSize });
  }

  // 1 & 2. Lead time and cycle time (completion cohort)
  for (const [measureId, field] of [['flow.lead_time', 'leadMs'], ['flow.cycle_time', 'cycleMs']]) {
    rows.push(cohortRow(measureId, {}, inWindow, field, totalCohortGap));
    if (by === 'day' || by === 'week') {
      for (const b of buckets) {
        const sub = inWindow.filter((c) => b.start <= c.at && c.at < b.end);
        if (!sub.length) continue;
        rows.push(cohortRow(measureId, { since: iso(b.start), until: iso(b.end) }, sub, field, hasCohortGap(b.start, b.end, sub)));
      }
    } else if (by === 'release') {
      for (const rel of relKeys) {
        const sub = inWindow.filter((c) => releaseAtTime(timeline.spans, c.at) === rel);
        if (!sub.length) continue;
        rows.push(cohortRow(measureId, { release: rel }, sub, field, hasCohortGap(since, until, sub, timeline.activationGap)));
      }
    }
  }

  // 3. Time by stage (nonterminal stages, clipped to window / bucket / release spans)
  const totalStageGap = hasSpansGap(windowSpan);
  for (const stage of NONTERMINAL_STAGES) {
    const { ms, taskCount } = durationStats(ledger.stageIntervals, windowSpan, (iv) => iv.stage === stage);
    rows.push(countOrDurationRow('flow.stage_time', { stage }, ms, taskCount, totalStageGap));
  }
  if (by === 'day' || by === 'week') {
    for (const b of buckets) {
      const bGap = hasRangeGap(b.start, b.end);
      const bSpan = [b];
      for (const stage of NONTERMINAL_STAGES) {
        const { ms, taskCount } = durationStats(ledger.stageIntervals, bSpan, (iv) => iv.stage === stage);
        if (!taskCount) continue;
        rows.push(countOrDurationRow('flow.stage_time', { stage, since: iso(b.start), until: iso(b.end) }, ms, taskCount, bGap));
      }
    }
  } else if (by === 'release') {
    for (const rel of relKeys) {
      const rSpans = timeline.spans.filter((s) => s.release === rel);
      const rGap = hasSpansGap(rSpans, timeline.activationGap);
      for (const stage of NONTERMINAL_STAGES) {
        const { ms, taskCount } = durationStats(ledger.stageIntervals, rSpans, (iv) => iv.stage === stage);
        if (!taskCount) continue;
        rows.push(countOrDurationRow('flow.stage_time', { stage, release: rel }, ms, taskCount, rGap));
      }
    }
  }

  // 4. Human decision wait (union once per task across overlapping human-required queues)
  {
    const { ms, taskCount } = durationStats(ledger.waitIntervals, windowSpan);
    rows.push(countOrDurationRow('flow.human_decision_wait', {}, ms, taskCount, hasWaitGap(windowSpan)));
    if (by === 'day' || by === 'week') {
      for (const b of buckets) {
        const bSpan = [b];
        const { ms: bMs, taskCount: bTasks } = durationStats(ledger.waitIntervals, bSpan);
        if (!bTasks) continue;
        rows.push(countOrDurationRow('flow.human_decision_wait', { since: iso(b.start), until: iso(b.end) }, bMs, bTasks, hasWaitGap(bSpan)));
      }
    } else if (by === 'release') {
      for (const rel of relKeys) {
        const rSpans = timeline.spans.filter((s) => s.release === rel);
        const { ms: rMs, taskCount: rTasks } = durationStats(ledger.waitIntervals, rSpans);
        if (!rTasks) continue;
        rows.push(countOrDurationRow('flow.human_decision_wait', { release: rel }, rMs, rTasks, hasWaitGap(rSpans, timeline.activationGap)));
      }
    }
  }

  // 5. Work in progress (leaf tasks by nonterminal stage immediately before cutoff)
  {
    const totalWip = wipCounts(ledger.stageIntervals, until);
    const totalWipGap = hasCutoffGap(until);
    for (const stage of NONTERMINAL_STAGES) {
      const count = totalWip[stage];
      rows.push(countOrDurationRow('flow.wip', { stage }, count, count, totalWipGap));
    }
    if (by === 'day' || by === 'week') {
      for (const b of buckets) {
        const counts = wipCounts(ledger.stageIntervals, b.end);
        const bGap = hasCutoffGap(b.end);
        for (const stage of NONTERMINAL_STAGES) {
          const count = counts[stage];
          if (!count) continue;
          rows.push(countOrDurationRow('flow.wip', { stage, since: iso(b.start), until: iso(b.end) }, count, count, bGap));
        }
      }
    } else if (by === 'release') {
      for (const rel of relKeys) {
        // Use the latest included span for each release's work-in-progress snapshot (handles rollbacks).
        const latestSpan = timeline.spans.filter((s) => s.release === rel).at(-1);
        if (!latestSpan) continue;
        const counts = wipCounts(ledger.stageIntervals, latestSpan.end);
        const rGap = hasCutoffGap(latestSpan.end, timeline.activationGap);
        for (const stage of NONTERMINAL_STAGES) {
          const count = counts[stage];
          rows.push(countOrDurationRow('flow.wip', { stage, release: rel }, count, count, rGap));
        }
      }
    }
  }

  // 6. Throughput (first evidenced DONE transitions per task)
  {
    rows.push(countOrDurationRow('flow.throughput', {}, inWindow.length, inWindow.length, totalCohortGap));
    if (by === 'day' || by === 'week') {
      for (const b of buckets) {
        const sub = inWindow.filter((c) => b.start <= c.at && c.at < b.end);
        if (!sub.length) continue;
        rows.push(countOrDurationRow('flow.throughput', { since: iso(b.start), until: iso(b.end) }, sub.length, sub.length, hasCohortGap(b.start, b.end, sub)));
      }
    } else if (by === 'release') {
      for (const rel of relKeys) {
        const sub = inWindow.filter((c) => releaseAtTime(timeline.spans, c.at) === rel);
        if (!sub.length) continue;
        rows.push(countOrDurationRow('flow.throughput', { release: rel }, sub.length, sub.length, hasCohortGap(since, until, sub, timeline.activationGap)));
      }
    }
  }

  return rows;
}

// DH-1411: hb report --flow --per-task. One row per task with a stay overlapping [since, now): each column sums the task's
// whole stays in that stage, and person wait its human-decision wait intervals, in whole minutes rounded half up.
// No recorded stay or wait is null (`unknown`), never zero. An open stay or wait ends at `now`; one starting at or after it is left out.
export const PER_TASK_STAGES = ['REFINING', 'READY', 'IMPLEMENTING', 'REVIEW', 'VERIFY', 'ACCEPTANCE'];
const NS_PER_MINUTE = 60_000_000_000n;

export function flowPerTask(ledger, since, now) {
  if (ledger.coverage.status !== 'readable') throw new Error(`the ledger history is ${ledger.coverage.status}; nothing to report`);
  const from = BigInt(Date.parse(since)) * 1_000_000n, to = BigInt(Date.parse(now)) * 1_000_000n;
  const sums = new Map(), picked = new Set();
  const add = (task, key, start, end) => {
    if (start >= to) return false;
    const t = sums.get(task) ?? sums.set(task, {}).get(task);
    t[key] = (t[key] ?? 0n) + ((end ?? to) - start);
    return (end ?? to) > from;
  };
  for (const s of ledger.stageIntervals) {
    if (PER_TASK_STAGES.includes(s.stage) && add(s.task, s.stage, s.start, s.end)) picked.add(s.task);
  }
  for (const w of ledger.waitIntervals) add(w.task, 'personWait', w.start, w.end);
  const minutes = (n) => (n === undefined ? null : Number((n + NS_PER_MINUTE / 2n) / NS_PER_MINUTE));
  const rows = [...picked].sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).map((task) => ({
    task, ...Object.fromEntries([...PER_TASK_STAGES, 'personWait'].map((k) => [k, minutes(sums.get(task)[k])])),
  }));
  return { since, now, rows };
}

export function formatFlowPerTask(f) {
  const cell = (v) => (v === null ? 'unknown' : String(v));
  return [
    `Minutes per stage for ${f.rows.length} tasks with a stay from ${f.since} to ${f.now} (read only; "unknown" is no recorded stay)`,
    ['task', ...PER_TASK_STAGES, 'person wait'].join(' | '),
    ...f.rows.map((r) => [r.task, ...[...PER_TASK_STAGES, 'personWait'].map((k) => cell(r[k]))].join(' | ')),
  ].join('\n');
}
