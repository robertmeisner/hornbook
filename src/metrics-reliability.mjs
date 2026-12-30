// DH-1165: run interruptions (failed or blocked attempts, pauses and stops), their recorded causes and the elapsed time
// they account for, from a project's runs.jsonl and the run records it links. Only categories and numbers leave here.
import { isFastLaneStop, isProbeBlock, isUnreachable, isUsageLimit, runJournalRows } from './runs.mjs';
import { currentWorkflow } from './names.mjs';
import { sleepHistory } from './run-sleep.mjs';
import { outside, sleepSpans } from './run-wall.mjs';

const OUTCOMES = ['failed', 'paused', 'stopped'];
const CAUSES = ['provider-limit', 'unreachable', 'project-spend', 'launch-failure', 'coordinator-stop', 'fast-lane-stop', 'operator-stop',
  'cancelled-by-caller', 'cancelled-by-unknown', 'duplicate', 'unclassified'];
const STOPS = ['operator-stop', 'project-spend', 'coordinator-stop', 'fast-lane-stop', 'cancelled-by-caller', 'cancelled-by-unknown'];
// src/detach.mjs writes this where the caller of hb run --cancel gave no name.
const NO_NAME = 'name not supplied';
const NS_PER_MS = 1000000n;
const SOURCE = 'runs.jsonl and the run-record.json each row links';

export const reliabilityCatalogue = {
  'reliability.incidents': {
    name: 'Run interruptions',
    definition: 'Failed or blocked attempts, pauses and stops, each counted once at its recorded event time, by outcome; a pause counts at the time the run began to wait, and one whose time no row of its run gives makes the count partial or unavailable in each window it may belong to',
    unit: 'incidents', source: SOURCE,
  },
  'reliability.causes': {
    name: 'Interruption causes',
    definition: 'The same interruptions by their one recorded cause; unreachable when the provider or the Git host could not be reached, unclassified when the records give no recognized reason',
    unit: 'incidents', source: SOURCE,
  },
  'reliability.timeLost': {
    name: 'Observed time lost',
    definition: 'Elapsed time from an evidenced attempt start to its failure or stop and from a pause to its answer or the next start, clipped to the window and merged within each run, without the time the computer is recorded to have slept; the sample size counts measured intervals; partial or unavailable where a pause without a known time may belong',
    unit: 'ms', source: SOURCE,
  },
  'reliability.sleepUnknown': {
    name: 'Runs whose sleep is not known',
    definition: 'Failed or stopped runs in the time lost for which it is not known whether the computer slept, so their time still holds any sleep: runs from before hb measured it, runs outside Linux and WSL, and runs with an attempt that no hb process watched to its end',
    unit: 'runs', source: SOURCE,
  },
  'reliability.unknownDurations': {
    name: 'Interruptions without a measured duration',
    definition: 'Interruptions in the window whose start or end time is not recorded; partial or unavailable where a pause without a known time may belong',
    unit: 'incidents', source: SOURCE,
  },
};

const text = value => typeof value === 'string' && value.trim() ? value : null;
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const isStart = row => row.launch !== undefined || row.state === 'starting' || row.state === 'started';
const isEnd = row => ['passed', 'blocked', 'launch-failed'].includes(row.verdict) || (!row.verdict && text(row.stopped));

// The interruptions of one journal, each { run, outcome, cause, at, start, end } with times in nanoseconds or null; a pause
// that no row dates has `between`, the run's last dated row before it and its next one, null where there is none.
// `coordinates(actor, run)` says whether the actor coordinates the run's task, or null when that is not known; a cancel it
// cannot judge is `unjudged`, so the count of coordinator stops is not sure. `sleeps` holds the recorded sleep of each run,
// from the journal, because a continuation overwrites the run record; an incident whose attempt was not watched to its end
// is `sleepUnknown`.
export function readReliability(content, { timestamp, readRecord, coordinates = () => null }) {
  const runs = new Map();
  for (const { row } of runJournalRows(content)) {
    if (!object(row) || !text(row.run)) continue;
    const rows = runs.get(row.run) ?? [];
    rows.push({ ...row, time: timestamp(row.at) });
    runs.set(row.run, rows);
  }
  const incidents = [], sleeps = new Map();
  const duplicates = duplicateRuns(runs);
  for (const [run, rows] of runs) {
    const episodes = new Map(), pendingStops = [], own = [];
    const history = sleepHistory(rows);
    sleeps.set(run, sleepSpans(history.sleeps, timestamp));
    // The earliest dated start of an attempt, from the rows before index i; a row without an attempt takes the latest one.
    const startOf = (i, attempt) => {
      const starts = rows.slice(0, i).filter(r => isStart(r) && r.time !== null);
      const wanted = attempt === undefined ? (starts.at(-1)?.attempt ?? null) : attempt;
      return starts.find(r => (r.attempt ?? null) === wanted)?.time ?? null;
    };
    rows.forEach((row, i) => {
      const attempt = row.attempt ?? null;
      let incident;
      const pause = row.verdict === 'paused' ? pauseOf(rows, i, timestamp) : null;
      if (['launch-failed', 'blocked', 'paused'].includes(row.verdict) || (row.verdict === 'interrupted' && text(row.cancelledBy))) {
        // A check replays a verdict with the run's completion time, even under a newer attempt number.
        const at = pause ? pause.start : row.time;
        const key = at !== null ? `at\0${!!pause}\0${at}` : pause ? `between\0${pause.between}` : `attempt\0${attempt}\0${row.verdict}`;
        const seen = episodes.get(key);
        if (seen) {
          if (object(row.operatorStop)) Object.assign(seen, { outcome: 'stopped', cause: 'operator-stop' });
          return;
        }
        const stopped = text(row.stopped);
        const bound = row.verdict === 'blocked' && stopped ? pendingStops.findIndex(s => s.reason === stopped) : -1;
        const record = matchingRecord(row, readRecord, timestamp);
        const recordStart = record ? timestamp(record.startedAt) : null;
        if (bound >= 0) {
          const [{ incident: stop }] = pendingStops.splice(bound, 1);
          if (recordStart !== null) stop.start = recordStart;
          episodes.set(key, stop);
          return;
        }
        // A selftest run blocked as designed proves its gates work: it is no interruption. Without its record it cannot be judged.
        if (row.verdict === 'blocked' && record && isProbeBlock(record, row.verdict)
          && currentWorkflow(text(record.workflow) ?? text(row.workflow)) === 'hornbook-selftest') {
          episodes.set(key, {});
          return;
        }
        const coordinated = text(row.cancelledBy) && row.cancelledBy !== NO_NAME ? coordinates(row.cancelledBy, run) : false;
        const cause = causeOf(row, record, coordinated);
        const stop = STOPS.includes(cause) || record?.status === 'cancelled';
        incident = pause
          ? { run, outcome: 'paused', cause, at, ...pause }
          : { run, outcome: stop ? 'stopped' : 'failed', cause, at: row.time, start: recordStart ?? startOf(i, attempt), end: row.time };
        if (cause === 'cancelled-by-caller' && coordinated === null) incident.unjudged = true;
        episodes.set(key, incident);
      } else if (!row.verdict && text(row.stopped)) {
        // A spend stop recorded while the run went; its later blocked verdict with the same reason is the same stop.
        const key = `stop\0${row.time}\0${row.stopped}`;
        if (episodes.has(key)) return;
        incident = { run, outcome: 'stopped', cause: 'project-spend', at: row.time, start: startOf(i), end: row.time };
        episodes.set(key, incident);
        pendingStops.push({ reason: row.stopped, incident });
      } else if (row.recovery && row.state === 'failed') {
        // A refused continuation is a failed attempt at its own time.
        const key = `recovery\0${attempt}`;
        if (episodes.has(key)) return;
        incident = { run, outcome: 'failed', cause: null, at: row.time, start: startOf(i, attempt), end: row.time };
        episodes.set(key, incident);
      } else return;
      // A spend stop and an interruption name no attempt: they end the one that started last.
      const ran = attempt ?? rows.slice(0, i).findLast(isStart)?.attempt;
      if (incident.outcome !== 'paused' && !history.watched(ran)) incident.sleepUnknown = true;
      own.push(incident);
    });
    // A recorded or proven duplicate is attributed once, to the run's first incident without another cause.
    const duplicate = duplicates.has(run) || rows.some(r => text(r.duplicateOf) && r.duplicateOf !== run);
    const first = own.find(incident => !incident.cause);
    if (duplicate && first) first.cause = 'duplicate';
    for (const incident of own) incidents.push({ ...incident, cause: incident.cause ?? 'unclassified' });
  }
  return { incidents, sleeps, undated: incidents.filter(incident => incident.at === null).length };
}

function causeOf(row, record, coordinated) {
  if (row.verdict === 'launch-failed') return 'launch-failure';
  if (object(row.operatorStop)) return 'operator-stop';
  if (text(row.stopped) || text(record?.stopped)) return 'project-spend';
  // A cancel ends a run that waits for the provider's limit too, so who asked for it goes first.
  if (text(row.cancelledBy)) return row.cancelledBy === NO_NAME ? 'cancelled-by-unknown' : coordinated ? 'coordinator-stop' : 'cancelled-by-caller';
  if (record && isUsageLimit(record)) return 'provider-limit';
  // hb writes the cause into the verdict row; an older row has it only while its record still matches.
  if (row.unreachable === true || (record && record.status !== 'cancelled' && isUnreachable(record))) return 'unreachable';
  // A planned fast-lane stop (DH-2218): the task goes on by the full route, so it is named apart from coordinator stops and failures.
  if (record && currentWorkflow(text(record.workflow) ?? text(row.workflow)) === 'hornbook-task' && isFastLaneStop(record, row.verdict)) return 'fast-lane-stop';
  if (record && (Array.isArray(record.problems) ? record.problems : []).some(p => typeof p === 'string' && p.startsWith('review not started:'))) {
    return 'coordinator-stop';
  }
  return record?.status === 'cancelled' ? 'cancelled-by-unknown' : null;
}

// The linked run record when it describes this verdict: a resume overwrites it, so run, attempt and completion must agree.
function matchingRecord(row, readRecord, timestamp) {
  const { record } = readRecord(text(row.artifacts));
  if (!record || (record.run != null && record.run !== row.run) || (record.attempt ?? null) !== (row.attempt ?? null)) return null;
  const completed = timestamp(record.completedAt);
  return completed !== null && completed === row.time ? record : null;
}

// When the pause of row i began and ended. A paused row has no completion time, so the pause begins when the run began to
// wait: as the row says, or as a later check of the same pause, its answer or, last, the quota stop before it says.
function pauseOf(rows, i, timestamp) {
  let start = timestamp(rows[i].waitingSince) ?? rows[i].time, end = null;
  for (const row of rows.slice(i + 1)) {
    if (isStart(row)) break;
    if (row.verdict === 'paused') {
      const since = timestamp(row.waitingSince) ?? row.time;
      start ??= since;
      if (since !== null && since !== start) break;
    } else if (object(row.decisionWait)) {
      start ??= timestamp(row.decisionWait.startedAt);
      end = timestamp(row.decisionWait.answeredAt);
      break;
    }
  }
  const before = rows.slice(0, i);
  if (start === null) {
    const last = before.findLast(row => isStart(row) || row.quotaStop?.state === 'paused');
    start = timestamp(last?.quotaStop?.pause?.waitingSince);
  }
  return { start, end: end !== null && (start === null || end >= start) ? end : pauseEnd(rows, i, start),
    ...(start === null && { between: [before.findLast(row => row.time !== null)?.time ?? null, rows.slice(i + 1).find(row => row.time !== null)?.time ?? null] }) };
}

// Whether a pause that no row dates may have begun in the window.
export const mayFallIn = ({ between }, [since, until]) => !!between && (between[0] === null || between[0] < until) && (between[1] === null || between[1] >= since);

// A pause without an answer lasts until the run's next dated start. A dated end or no later start leaves its end unknown.
function pauseEnd(rows, i, start) {
  for (const row of rows.slice(i + 1)) {
    if (row.time === null || (start !== null && row.time < start)) continue;
    if (isStart(row)) return row.time;
    if (isEnd(row)) return null;
  }
  return null;
}

// Fresh runs of one task and workflow on the same claim and task version: the later launch while the earlier run still
// went is a duplicate. Continuations, equal launch times and missing times prove nothing.
function duplicateRuns(runs) {
  const groups = new Map();
  for (const [run, rows] of runs) {
    const launch = rows.find(r => r.launch !== undefined);
    const identity = rows.find(r => object(r.deliveryLaunch))?.deliveryLaunch;
    if (!launch || launch.recovery || launch.sourceRun || launch.attempt != null || identity?.continuation) continue;
    const key = [launch.workflow, identity?.task, identity?.claimReceipt, identity?.version];
    if (!key.every(text)) continue;
    const end = rows.find(r => isEnd(r) && r.time !== null)?.time ?? null;
    const id = JSON.stringify(key);
    groups.set(id, [...groups.get(id) ?? [], { run, launch: launch.time, end }]);
  }
  const duplicates = new Set();
  for (const group of groups.values()) {
    for (const later of group) {
      if (later.launch === null) continue;
      if (group.some(earlier => earlier !== later && earlier.launch !== null && earlier.end !== null
        && earlier.launch < later.launch && later.launch < earlier.end)) duplicates.add(later.run);
    }
  }
  return duplicates;
}

// The reliability rows of one window. Gaps in the journal make an empty count unavailable and a count partial, and so does a
// pause that may belong to the window, for each figure that leaves it out.
export function reliabilityRows({ reliability, coverage }, [since, until]) {
  const gaps = coverage.journal.status !== 'readable' || coverage.journal.invalid > 0;
  const placed = reliability.incidents.filter(incident => incident.at !== null && since <= incident.at && incident.at < until);
  const count = (measureId, dimensions, sample, value = sample, gap = gaps) => ({
    measureId, dimensions, value: gap && !sample ? null : value, sampleSize: sample, eligibleCount: gap ? null : sample,
    sourceCoverage: gap ? (sample ? 'partial' : 'unavailable') : 'complete',
  });
  const undated = reliability.incidents.filter(incident => mayFallIn(incident, [since, until]));
  const rows = OUTCOMES.map(outcome => count('reliability.incidents', { outcome }, placed.filter(i => i.outcome === outcome).length, undefined,
    gaps || undated.some(i => i.outcome === outcome)));
  const unjudged = placed.some(i => i.unjudged);
  rows.push(...CAUSES.map(cause => count('reliability.causes', { cause }, placed.filter(i => i.cause === cause).length, undefined,
    gaps || (unjudged && cause === 'coordinator-stop') || undated.some(i => i.cause === cause))));
  // Clip each measured interval to the window and merge the intervals of one run, so a contained pause adds nothing.
  const intervals = new Map();
  const sleepUnknown = new Set();
  let samples = 0;
  for (const { run, start, end, sleepUnknown: unknown } of reliability.incidents) {
    if (start === null || end === null || start > end) continue;
    const from = start > since ? start : since, to = end < until ? end : until;
    if (!(from < to || (start === end && since <= start && start < until))) continue;
    samples++;
    if (unknown) sleepUnknown.add(run);
    intervals.set(run, [...intervals.get(run) ?? [], [from, to]]);
  }
  let total = 0n;
  for (const [run, list] of intervals) {
    const awake = span => outside(span, reliability.sleeps?.get(run) ?? []);
    let [from, to] = [null, null];
    for (const [a, b] of list.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      if (to === null || a > to) { if (to !== null) total += awake([from, to]); [from, to] = [a, b]; }
      else if (b > to) to = b;
    }
    if (to !== null) total += awake([from, to]);
  }
  rows.push(count('reliability.timeLost', {}, samples, Number(total) / Number(NS_PER_MS), gaps || undated.length > 0));
  rows.push(count('reliability.sleepUnknown', {}, sleepUnknown.size));
  const unknown = placed.filter(i => i.start === null || i.end === null || i.start > i.end).length;
  rows.push(count('reliability.unknownDurations', {}, unknown, undefined, gaps || undated.length > 0));
  return rows;
}
