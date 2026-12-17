// Delivery quality measures for `hb metrics` (DH-1163): first-review build passes, review rounds, review evidence,
// lane-check failures and the owner's rejections and returns. Reads only the records a project already retains.
import fs from 'node:fs';
import path from 'node:path';
import { countedReceipts, validateReceipt } from '../components/backlog/lib/state.mjs';
import { releaseAtTime, releaseTimeline } from './metrics-flow.mjs';
import { jevAdviceRows, jevCatalogue } from './metrics-jev.mjs';
import { laterFixRows, laterFixesCatalogue, unavailableLaterFixRows } from './metrics-later-fixes.mjs';
import { firstTimeRound } from './runs.mjs';
import { statePath } from './names.mjs';
import { readJson } from './util.mjs';

const BUILD_WORKFLOW = 'hornbook-task';
// A lane's host check folder is named by its lane id; an integration run's folder is not, so it stays outside the count.
const LANE_ID = /^lane-[0-9a-z]+-[0-9a-f]{8}$/;
const HOST_RECORD = /^[0-9a-f]{32}\.json$/;
const LANE_SOURCE = 'active and archived lane state with the retained host check records it names';

export const qualityCatalogue = {
  'quality.first_pass_builds': {
    name: 'First-pass build rate',
    definition: 'First-time passed builds divided by readable, dated hornbook-task builds whose latest verdict is passed or blocked and whose checks were applicable; a first-time pass completed review round 1 only',
    unit: 'rate',
    source: 'runs.jsonl and referenced run-record.json files',
  },
  'quality.review_rounds': {
    name: 'Median completed review rounds',
    definition: 'Median highest completed review round over eligible builds with an observed round; builds with unknown rounds stay in the eligible count',
    unit: 'rounds',
    source: 'runs.jsonl and referenced run-record.json files',
  },
  'quality.recheck_receipts': {
    name: 'Recorded rechecks',
    definition: 'Historically valid recheck receipts, counted once per receipt at its recorded receipt date',
    unit: 'receipts',
    source: 'pinned local ledger history',
  },
  'quality.findings': {
    name: 'Findings by severity and disposition',
    definition: 'Findings in valid grill, review and recheck receipts, once per source receipt and finding ID, grouped by severity and the last counted adjudication before the window end; none when no counted adjudication recorded one',
    unit: 'findings',
    source: 'pinned local ledger history',
  },
  'quality.reviewer_findings': {
    name: 'Reviewer findings not acted on',
    definition: 'Per reviewer step (receipt node without -r<n> and -fresh) and the cohort of the receipt run: blocker and should findings in valid grill, review and recheck receipts whose last counted adjudication before the window end is rejected or deferred, as a share of those with one; unadjudicated findings are a coverage gap, not counted; target 0.1',
    unit: 'rate',
    source: 'pinned local ledger history and the cohorts of retained runs',
    target: 0.1,
  },
  'quality.owner_rejections': {
    name: 'Owner rejections',
    definition: 'Distinct tasks with a valid recorded owner rejection, counted at the receipt date',
    unit: 'tasks',
    source: 'pinned local ledger history',
  },
  'quality.returns': {
    name: 'Accepted work returned',
    definition: 'Distinct leaf tasks that return from an evidenced owner-accepted DONE to a nonterminal stage, counted at the ledger commit that observed it',
    unit: 'tasks',
    source: 'pinned local ledger history',
  },
  'quality.lane_failures': {
    name: 'Failed lane checks',
    definition: 'Failed configured lane check executions after solo recovery, each counted once by lane and retained host-output identity at the execution time and under its recorded release',
    unit: 'executions',
    source: LANE_SOURCE,
  },
  ...laterFixesCatalogue,
  ...jevCatalogue,
};

const text = (value) => (typeof value === 'string' && value.trim() ? value : null);
const object = (value) => value && typeof value === 'object' && !Array.isArray(value);

// One lane's retained result records: its check folder keeps the failure evidence even after a later lane run overwrites
// the state file, and a landed lane keeps its final state in its own folder.
export function readLaneEvidence(project) {
  const folder = statePath(project, 'integration/lane');
  const lanes = [];
  let status = 'missing';
  let invalid = 0;
  const mark = (value) => {
    if (value === null || value === undefined) return;
    if (!object(value) || !text(value.id)) { invalid += 1; status = 'partial'; return; }
    lanes.push(value);
    status = 'complete';
  };
  try { mark(readJson(path.join(folder, 'current.json'), null)); }
  catch { invalid += 1; status = 'partial'; }
  let entries = [];
  try { entries = fs.readdirSync(folder, { withFileTypes: true }); }
  catch (e) { if (e.code !== 'ENOENT') { invalid += 1; status = 'invalid'; } }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try { mark(readJson(path.join(folder, entry.name, 'lane.json'), null)); }
    catch { invalid += 1; status = 'partial'; }
  }
  const failures = [], seen = new Set();
  let undated = 0, unmatched = 0;
  for (const lane of lanes) {
    const result = object(lane.result) ? lane.result : null;
    if (!result || !Array.isArray(result.records)) continue;
    const release = text(result.release);
    for (const record of result.records) {
      if (!object(record) || !Number.isInteger(record.exitCode) || record.exitCode === 0) continue;
      const output = text(record.output);
      const key = `${lane.id}\0${output ?? record.name ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      // The lane record is evidence of a run; the retained host record says which output it came from and is still there.
      if (!output || !hostRecordMatches(project, record)) { unmatched += 1; continue; }
      const at = parseLaneTime(result.at);
      failures.push({ lane: lane.id, output, release, at });
      if (at === null) undated += 1;
    }
  }
  // An earlier execution survives only as its host record once a later lane result overwrites the lane state. Its lane,
  // output and exit code are still evidenced; its time and release are not, so it is counted as an undated failure.
  const hostFolder = statePath(project, 'integration/host-checks');
  let lanesWithHostRecords = [];
  try { lanesWithHostRecords = fs.readdirSync(hostFolder, { withFileTypes: true }).filter((e) => e.isDirectory() && LANE_ID.test(e.name)); }
  catch (e) { if (e.code !== 'ENOENT') { invalid += 1; status = 'partial'; } }
  for (const { name: laneId } of lanesWithHostRecords) {
    let files = [];
    try { files = fs.readdirSync(path.join(hostFolder, laneId)).filter((f) => HOST_RECORD.test(f)); }
    catch { invalid += 1; status = 'partial'; continue; }
    for (const file of files) {
      let host;
      try { host = readJson(path.join(hostFolder, laneId, file)); }
      catch { invalid += 1; status = 'partial'; continue; }
      // A setup record has no check name; a passed or recovered check is not a failure.
      if (!object(host) || !text(host.name) || !Number.isInteger(host.exitCode) || host.exitCode === 0) continue;
      const output = text(host.output);
      if (!output) continue;
      const key = `${laneId}\0${output}`;
      if (seen.has(key)) continue;
      seen.add(key);
      failures.push({ lane: laneId, output, release: null, at: null });
      undated += 1;
    }
  }
  return { lanes, failures, coverage: { status, invalid, undated, unmatched } };
}

const parseLaneTime = (value) => {
  if (typeof value !== 'string') return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? BigInt(ms) * 1000000n : null;
};

function hostRecordMatches(project, record) {
  const output = text(record.output);
  if (!output) return false;
  let host;
  try { host = readJson(path.join(project, output.replace(/\.log$/, '.json'))); }
  catch { return false; }
  return object(host) && host.name === record.name && host.exitCode === record.exitCode && host.output === output;
}

// One window's rows from a readable ledger: rechecks and findings at receipt dates, and the owner's decisions.
function ledgerRows(ledger, [since, until], timeline, gaps, timestamp, cohortOf) {
  const rows = [];
  const model = ledger.tipModel;
  if (!model) return unavailableLedgerRows();
  const countedCache = new Map();
  let countedGap = false;
  const countedFor = (task) => {
    if (!countedCache.has(task)) {
      try { countedCache.set(task, countedReceipts(model, task).valid); }
      catch { countedCache.set(task, null); countedGap = true; }
    }
    return countedCache.get(task);
  };
  const countRow = (measureId, dimensions, value, sample, gap) => ({
    measureId, dimensions,
    value: gap && !sample ? null : value,
    sampleSize: sample,
    eligibleCount: gap ? null : sample,
    sourceCoverage: gap ? (sample ? 'partial' : 'unavailable') : 'complete',
  });
  const releaseOf = (at) => (timeline ? releaseAtTime(timeline.spans, at) : null);

  const rechecks = [];
  const findings = [];
  const rejections = [];
  let undatedReceipts = 0, undatedDecisions = 0;
  for (const [task, list] of model.receipts) {
    for (const receipt of list) {
      if (!object(receipt) || validateReceipt(receipt).length) continue;
      const at = timestamp(receipt.at);
      if (['grill', 'review', 'recheck'].includes(receipt.type) || (receipt.type === 'owner-decision' && receipt.outcome === 'reject')) {
        if (at === null) { undatedReceipts += 1; continue; }
        if (at < since || at >= until) continue;
      }
      if (receipt.type === 'recheck' && at !== null) rechecks.push({ at, release: releaseOf(at) });
      if (['grill', 'review', 'recheck'].includes(receipt.type) && at !== null) {
        const seen = new Set();
        for (const finding of Array.isArray(receipt.findings) ? receipt.findings : []) {
          const id = text(finding?.id), severity = text(finding?.severity);
          if (!id || !severity || seen.has(id)) continue;
          seen.add(id);
          findings.push({ at, task, receipt: receipt.file, id, severity, release: releaseOf(at), run: text(receipt.run), node: text(receipt.node) });
        }
      }
      if (receipt.type === 'owner-decision' && receipt.outcome === 'reject' && at !== null) {
        const counted = countedFor(task);
        if (counted === null) continue;
        if (counted.some((r) => r.file === receipt.file)) rejections.push({ task, at, release: releaseOf(at) });
      }
    }
  }
  // The latest counted adjudication naming this receipt and finding before the window ends, in ledger order.
  const dispositionOf = (finding) => {
    const counted = countedFor(finding.task);
    if (counted === null) return 'none';
    let last = null;
    for (const adjudication of counted) {
      if (adjudication.type !== 'adjudication') continue;
      if (!Array.isArray(adjudication.dispositions)) continue;
      if (!adjudication.dispositions.some((d) => d.receipt === finding.receipt && d.finding === finding.id)) continue;
      const at = timestamp(adjudication.at);
      if (at === null) { undatedDecisions += 1; continue; }
      if (at >= until) continue;
      if (!last || adjudication.order > last.order) last = adjudication;
    }
    if (!last) return 'none';
    return last.dispositions.find((d) => d.receipt === finding.receipt && d.finding === finding.id)?.disposition ?? 'none';
  };

  const rowGap = gaps || countedGap || undatedReceipts > 0;
  const recheckGroups = new Map();
  for (const recheck of rechecks) {
    for (const key of [JSON.stringify({}), JSON.stringify({ release: recheck.release })]) {
      const group = recheckGroups.get(key) ?? { dimensions: JSON.parse(key), count: 0 };
      group.count += 1;
      recheckGroups.set(key, group);
    }
  }
  if (!recheckGroups.size) rows.push(countRow('quality.recheck_receipts', {}, 0, 0, rowGap));
  for (const { dimensions, count } of recheckGroups.values()) rows.push(countRow('quality.recheck_receipts', dimensions, count, count, rowGap));

  // Findings: one occurrence per source receipt and finding ID, by severity and disposition, as totals and by release.
  const findingGroups = new Map();
  const reviewers = new Map();
  for (const finding of findings) {
    const disposition = dispositionOf(finding);
    if (finding.severity === 'blocker' || finding.severity === 'should') {
      const cohort = finding.run ? cohortOf(finding.run) : 'unknown';
      const reviewer = finding.node ? finding.node.replace(/-r\d+$/, '').replace(/-fresh$/, '') : 'unknown';
      const key = JSON.stringify([cohort, reviewer]);
      const group = reviewers.get(key) ?? { cohort, reviewer, eligible: 0, adjudicated: 0, notActed: 0 };
      group.eligible += 1;
      if (disposition !== 'none') group.adjudicated += 1;
      if (disposition === 'rejected' || disposition === 'deferred') group.notActed += 1;
      reviewers.set(key, group);
    }
    for (const dimensions of [{ severity: finding.severity, disposition }, { severity: finding.severity, disposition, release: finding.release }]) {
      const key = JSON.stringify(dimensions);
      findingGroups.set(key, (findingGroups.get(key) ?? 0) + 1);
    }
  }
  const findingGap = rowGap || undatedDecisions > 0;
  for (const [key, count] of findingGroups) rows.push(countRow('quality.findings', JSON.parse(key), count, count, findingGap));
  // Reviewer steps: the share not acted on among adjudicated findings; the unadjudicated ones show only as a coverage gap.
  for (const { cohort, reviewer, eligible, adjudicated, notActed } of reviewers.values()) {
    const row = countRow('quality.reviewer_findings', { reviewer }, adjudicated ? notActed / adjudicated : null, adjudicated, findingGap);
    if (!findingGap) Object.assign(row, { eligibleCount: eligible, sourceCoverage: adjudicated < eligible ? 'partial' : 'complete' });
    rows.push({ ...row, cohort });
  }

  // Owner outcomes: distinct tasks per window and per release.
  const distinct = (events) => {
    const groups = new Map();
    for (const event of events) {
      for (const dimensions of [{}, { release: event.release }]) {
        const key = JSON.stringify(dimensions);
        const tasks = groups.get(key) ?? new Set();
        tasks.add(event.task);
        groups.set(key, tasks);
      }
    }
    return groups;
  };
  for (const [measureId, events] of [['quality.owner_rejections', rejections], ['quality.returns', returnsIn(ledger, since, until, releaseOf)]]) {
    const groups = distinct(events);
    if (!groups.size) rows.push(countRow(measureId, {}, 0, 0, rowGap));
    for (const [key, tasks] of groups) rows.push(countRow(measureId, JSON.parse(key), tasks.size, tasks.size, rowGap));
  }
  return rows;
}

function returnsIn(ledger, since, until, releaseOf) {
  return (ledger.regressions ?? []).filter((regression) => since <= regression.at && regression.at < until)
    .map((regression) => ({ task: regression.task, at: regression.at, release: releaseOf(regression.at) }));
}

// Build rows are grouped by the run's recorded start: the totals, the starting release, and each UTC day or week.
function buildGroups(sources, [since, until], by, { DAY, floorDiv, iso }) {
  const builds = sources.runs.filter((run) => run.workflow === BUILD_WORKFLOW && run.checkApplicable !== false);
  const inWindow = builds.filter((run) => since <= run.startedAt && run.startedAt < until);
  const groups = [{ dimensions: {}, sample: inWindow }];
  const byRelease = new Map();
  for (const run of inWindow) byRelease.set(run.release ?? null, [...(byRelease.get(run.release ?? null) ?? []), run]);
  for (const [release, sample] of byRelease) groups.push({ dimensions: { release }, sample });
  if (by === 'day' || by === 'week') {
    const firstDay = floorDiv(since, DAY);
    const startDay = by === 'week' ? firstDay - (((firstDay + 3n) % 7n + 7n) % 7n) : firstDay;
    const step = by === 'week' ? 7n * DAY : DAY;
    for (let day = startDay * DAY; day < until; day += step) {
      const start = day > since ? day : since;
      const end = day + step < until ? day + step : until;
      if (!(end > start)) continue;
      const sample = inWindow.filter((run) => start <= run.startedAt && run.startedAt < end);
      if (!sample.length) continue;
      groups.push({ dimensions: { since: iso(start), until: iso(end) }, sample });
    }
  }
  return groups;
}

function buildRows(sources, window, by, helpers) {
  const { DAY, floorDiv, iso } = helpers;
  const gaps = sources.coverage.journal.status !== 'readable' || sources.coverage.journal.invalid > 0
    || Object.values(sources.coverage.runRecords).some((count) => count > 0);
  const rows = [];
  for (const { dimensions, sample } of buildGroups(sources, window, by, helpers)) {
    const passes = sample.filter((run) => firstTimeRound(run.workflow, run.verdict, run.rounds));
    const rounds = sample.map((run) => run.rounds).filter((round) => Number.isInteger(round) && round >= 1).sort((a, b) => a - b);
    const median = rounds.length ? (rounds.length % 2 ? rounds[(rounds.length - 1) / 2] : (rounds[rounds.length / 2 - 1] + rounds[rounds.length / 2]) / 2) : null;
    const fail = gaps ? (sample.length ? 'partial' : 'unavailable') : 'complete';
    rows.push({
      measureId: 'quality.first_pass_builds', dimensions,
      value: sample.length ? passes.length / sample.length : null,
      sampleSize: passes.length, eligibleCount: gaps ? null : sample.length,
      sourceCoverage: fail,
    });
    rows.push({
      measureId: 'quality.review_rounds', dimensions,
      value: median, sampleSize: rounds.length, eligibleCount: gaps ? null : sample.length,
      sourceCoverage: gaps ? (rounds.length ? 'partial' : 'unavailable') : rounds.length < sample.length ? (rounds.length ? 'partial' : 'unavailable') : 'complete',
    });
  }
  return rows;
}

function laneRows(sources, [since, until]) {
  const lane = sources.lane;
  if (!lane) return [];
  const gap = lane.coverage.status !== 'complete' || lane.coverage.undated > 0 || lane.coverage.unmatched > 0;
  const groups = new Map();
  groups.set(JSON.stringify({}), { dimensions: {}, total: lane.failures.length, placed: lane.failures.filter((f) => f.at !== null && since <= f.at && f.at < until).length });
  for (const failure of lane.failures) {
    const key = JSON.stringify({ release: failure.release });
    const group = groups.get(key) ?? { dimensions: { release: failure.release }, total: 0, placed: 0 };
    group.total += 1;
    if (failure.at !== null && since <= failure.at && failure.at < until) group.placed += 1;
    groups.set(key, group);
  }
  return [...groups.values()].map(({ dimensions, total, placed }) => ({
    measureId: 'quality.lane_failures', dimensions,
    value: gap && !placed ? null : placed,
    sampleSize: placed,
    eligibleCount: gap ? null : total,
    sourceCoverage: gap ? (placed ? 'partial' : 'unavailable') : 'complete',
  }));
}

// A reviewer row is tagged with its own cohort, the cohort of its receipt's run, so it has one here too.
const unavailableLedgerRows = () => ['quality.recheck_receipts', 'quality.findings', 'quality.reviewer_findings', 'quality.owner_rejections', 'quality.returns']
  .map((measureId) => ({ measureId, dimensions: {}, value: null, sampleSize: 0, eligibleCount: null, sourceCoverage: 'unavailable',
    ...(measureId === 'quality.reviewer_findings' && { cohort: 'unknown' }) }));

export function qualityRows(sources, window, by, helpers) {
  const [since, until] = window;
  const rows = buildRows(sources, window, by, helpers);
  const ledger = sources.ledger;
  if (!ledger || ledger.coverage.status !== 'readable') {
    rows.push(...unavailableLedgerRows(), ...unavailableLaterFixRows());
  } else {
    const cov = ledger.coverage;
    const overlaps = (spans) => (spans ?? []).some(([start, end]) => start < until && (end === null || end > since));
    const gaps = cov.incompleteHistory || cov.missingObjects > 0 || cov.parseErrors > 0
      || overlaps(ledger.dataGapSpans) || overlaps(ledger.branchGapSpans) || overlaps(ledger.backwardSpans);
    // A release the activation history cannot evidence is reported under the unattributed group; it is not a ledger gap.
    const timeline = releaseTimeline(sources.activations, sources.coverage?.activations, since, until);
    const cohortOf = (run) => sources.cohorts?.ofRun(run) ?? 'unknown';
    rows.push(...ledgerRows(ledger, window, timeline, gaps, helpers.timestamp, cohortOf));
    rows.push(...(ledger.tipModel ? laterFixRows(ledger, window, gaps) : unavailableLaterFixRows()));
  }
  rows.push(...laneRows(sources, window));
  rows.push(...jevAdviceRows(sources, window));
  return rows;
}
