import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { aggregateToolWindow, collectRunToolEvidence, extractRunTask, summarizeProjectEvidence } from './metrics-tools.mjs';
import { landingIndex } from './metrics-landings.mjs';
import { readLedgerHistory } from '../components/backlog/lib/flow-history.mjs';
import { commonDir, runReads } from '../components/backlog/lib/cache.mjs';
import { effectiveRoles } from '../components/backlog/lib/state.mjs';
import { computeFlowWindow, flowCatalogue } from './metrics-flow.mjs';
import { readReliability, reliabilityCatalogue, reliabilityRows } from './metrics-reliability.mjs';
import { computeTiming, formatTiming, readBuildTiming, readHostTiming, readStepTiming, timingCatalogue, timingRows } from './metrics-timing.mjs';
import { qualityCatalogue, qualityRows, readLaneEvidence } from './metrics-quality.mjs';
import { currentWorkflow, statePath } from './names.mjs';
import { costMeasures, costRows, receiptLinks, runUsage, taskId } from './metrics-costs.mjs';
import { cohortSummary, cohortWindow, observedKind, readCohorts, recordedProfile, sliceWindow } from './metrics-cohorts.mjs';
import { LATER_FIX_MEASURES } from './metrics-later-fixes.mjs';
import { headline, releasesIn } from './metrics-headline.mjs';
import { carriedLines, carriedTasks, poolCatalogue, poolRows, readRunPool, spendLine, spendPerTask } from './metrics-pool.mjs';
import { codexSessionsDir } from './quota.mjs';
import { readRunJournal, rounds, runJournalRows, runRecordReader } from './runs.mjs';
import { bareFileName } from './util.mjs';
import { sharedTranscriptReads } from './evidence.mjs';
import { activeWallMs } from './run-wall.mjs';
import { readJevAdvice } from './metrics-jev.mjs';
import { landingCatalogue, landingRows } from './landing-overhead.mjs';

export const NS_PER_MS = 1000000n;
export const DAY = 86400000n * NS_PER_MS;
export const DATE_LIMIT = 8640000000000000n * NS_PER_MS;
const DATE = /^(\d{4}|[+-]\d{6})-(\d{2})-(\d{2})(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.(\d{1,9}))?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d))?$/;
export const floorDiv = (time, unit) => (time < 0n ? time - unit + 1n : time) / unit;
export const representable = time => -DATE_LIMIT <= time && time <= DATE_LIMIT;
export function iso(time) {
  const ms = floorDiv(time, NS_PER_MS);
  const fraction = time - ms * NS_PER_MS;
  const date = new Date(Number(ms)).toISOString();
  return fraction ? date.slice(0, -1) + String(fraction).padStart(6, '0').replace(/0+$/, '') + 'Z' : date;
}
const label = value => typeof value === 'string' && value.trim() ? value : null;
const object = value => value && typeof value === 'object' && !Array.isArray(value);

export function timestamp(value) {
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

// Rows hb writes itself that add no run and change no verdict (DH-1917): hb deliver's admission, hb pump's deferred
// launch or its notes that launches stop for a missing plugin (DH-2939) and go on again (DH-3016), and hb run's interrupted verdict, which the pass rate leaves out.
const ownRow = (row) => object(row) && (row.run === undefined
  ? object(row.admission) || label(row.launchBlocked) || label(row.launchResumed) || (label(row.workflow) && label(row.task) && label(row.deferred))
  : label(row.run) && row.verdict === 'interrupted');

// The code that turns a run's transcripts and log into tool evidence; a kept read made by other code is not reused, and
// nothing is kept when that code cannot be read (DH-1924). Of src/util.mjs only the helpers that code uses count, so a
// release changing another helper keeps the reads (DH-2202). `sources` maps a file name to its text, for tests.
const EVIDENCE_FILES = ['./metrics-tools.mjs', './metrics-pool.mjs', './evidence.mjs', './names.mjs', './util.mjs'];
const UTIL_HELPERS = ['bareFileName', 'exists', 'readJson'];
// A top-level declaration: its first line up to the next line that starts another top-level statement.
function declaration(text, name) {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l.startsWith(`export const ${name} =`) || l.startsWith(`export function ${name}(`));
  if (start < 0) throw new Error(`no ${name}`);
  const end = lines.findIndex((l, i) => i > start && /^[^\s}]/.test(l));
  return lines.slice(start, end < 0 ? undefined : end).join('\n').trimEnd();
}
const evidenceText = (file, text) => (file === './util.mjs' ? UTIL_HELPERS.map((n) => declaration(text, n)).join('\n') : text);
let evidenceCode;
/* global HB_METRICS_HASH */
export const evidenceCodeHash = (sources) => {
  // Compiled module URLs point inside Bun's virtual filesystem.
  if (!sources && typeof HB_METRICS_HASH !== 'undefined') {
    return typeof HB_METRICS_HASH === 'string' && /^[a-f0-9]{64}$/.test(HB_METRICS_HASH) ? HB_METRICS_HASH : null;
  }
  const hash = () => {
    try {
      return createHash('sha256').update(EVIDENCE_FILES
        .map(f => evidenceText(f, sources?.[f] ?? fs.readFileSync(new URL(f, import.meta.url), 'utf8'))).join('\0')).digest('hex');
    } catch { return null; }
  };
  if (sources) return hash();
  if (evidenceCode === undefined) evidenceCode = hash();
  return evidenceCode;
};

// `since` (a nanosecond BigInt) skips, unopened, a run whose final verdict is dated before it unless a kept run names its task or a completion needs its build mapping.
// `progress(read, total)` is called once before the first run is read and after each one; `ledgerProgress(read, total)`
// likewise for the ledger commits still to replay.
export function readMetricSources(project, activation = readMetricActivations(project), { home, since, until, progress, ledgerProgress } = {}) {
  const journal = { status: 'readable', invalid: 0, unknownTimes: 0 };
  const runRecords = { missing: 0, invalid: 0, mismatched: 0 };
  let content;
  try {
    content = readRunJournal(project);
    if (content === null) journal.status = 'missing';
  } catch { journal.status = 'invalid'; }
  const profiles = new Map();
  const launches = [], statuses = [], runs = [], launchWorkflows = new Map();
  const latest = new Map(), launchesByRun = new Map(), launchTasksByRun = new Map(), claudeConfigByRun = new Map(), launchTasks = new Map();
  for (const { row } of runJournalRows(content)) {
    if (ownRow(row)) continue;
    if (!object(row) || (row.run !== undefined && !label(row.run))
      || (row.verdict !== undefined && !final.has(row.verdict) && !nonFinal.has(row.verdict))) {
      journal.invalid++;
      continue;
    }
    // Delivery intents and a pre-spawn profile selection can be recorded before a run ID exists.
    if (!row.run) {
      if (!(row.deliveryLaunch || row.launchPending) || row.verdict !== undefined) journal.invalid++;
      continue;
    }
    // A row that only tells of sleep is no launch, though it can name the run's Claude config folder.
    if (row.sleepWatch && !row.workflow) continue;
    if (row.profile != null || row.deliveryLaunch?.profile != null) {
      profiles.set(row.run, recordedProfile(profiles.get(row.run), row.profile, row.deliveryLaunch?.profile));
    }
    const observation = { run: row.run, workflow: workflowOf(row.workflow), at: timestamp(row.at), attempt: row.attempt ?? null };
    const status = label(row.status) ?? label(row.state) ?? (row.stopped ? 'stopped' : null);
    const hasStatus = status || row.verdict || row.retired === true;
    const statusAt = row.retired === true ? timestamp(row.retiredAt) : observation.at;
    const launched = row.launch || row.deliveryLaunch || (!hasStatus && (row.task || row.claudeConfig || (row.profile && row.release)));
    if (object(row.claudeConfig) && label(row.claudeConfig.dir)) {
      claudeConfigByRun.set(row.run, row.claudeConfig);
    }
    const launchTask = label(row.deliveryLaunch?.task) ?? label(row.task);
    if (launchTask) {
      const list = launchTasksByRun.get(row.run) ?? [];
      list.push({ workflow: observation.workflow, task: launchTask });
      launchTasksByRun.set(row.run, list);
    }
    if (launched) {
      const release = label(row.deliveryLaunch?.release) ?? (row.verdict ? null : label(row.release));
      const launch = { ...observation, release };
      launchWorkflows.set(launch, label(row.workflow));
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
  for (const launch of launches) if (profiles.has(launch.run)) launch.profile = profiles.get(launch.run);
  const readRecord = runRecordReader(project);
  const finals = [...latest.values()].filter(entry => entry.verdict !== 'launch-failed');
  const tasksOf = entry => (launchTasksByRun.get(entry.run) ?? []).map(launch => launch.task);
  const ended = entry => { const at = since === undefined ? null : timestamp(entry.at); return at !== null && at < since; };
  const ledger = readLedgerHistory(project, { progress: ledgerProgress });
  const receipts = receiptLinks(project, ledger);
  const keptTasks = new Set(finals.filter(entry => !ended(entry)).flatMap(tasksOf));
  const olderBuilds = [];
  const completed = new Set(until === undefined ? [] : ledger.completions.filter(c => since <= c.at && c.at < until).map(c => c.task));
  const buildLinks = new Map();
  for (const task of completed) {
    for (const r of ledger.tipModel?.receipts.get(task) ?? []) {
      if (r.type !== 'run' || !label(r.run)) continue;
      const links = buildLinks.get(r.run) ?? [];
      links.push({ workflow: 'hornbook-task', task });
      buildLinks.set(r.run, links);
    }
  }
  const metadataOnly = entry => ended(entry) && !tasksOf(entry).some(task => keptTasks.has(task));
  const candidates = finals.filter(entry => {
    if (!metadataOnly(entry)) return true;
    const workflow = workflowOf(entry.workflow) ?? launchTasksByRun.get(entry.run)?.[0]?.workflow;
    return (!workflow || workflow === 'hornbook-task') && (buildLinks.has(entry.run) || tasksOf(entry).some(task => completed.has(task)));
  }).map(entry => ({ entry, ...readRecord(label(entry.artifacts)) }));
  const legacyBindings = new Map();
  for (const { record } of candidates) {
    if (record && record.run == null && record.provenance?.run == null) {
      legacyBindings.set(record, (legacyBindings.get(record) ?? 0) + 1);
    }
  }
  const kept = runReads(commonDir(project));
  let read = 0;
  for (const { entry, status, record } of candidates) {
    progress?.(read++, candidates.length);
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
    const linked = launchTasksByRun.get(entry.run) ?? [];
    const task = extractRunTask(workflow, record, [...linked, ...(buildLinks.get(entry.run) ?? [])]);
    const profile = recordedProfile(profiles.get(entry.run), record.profile, record.provenance?.profile);
    // The level a card or Economy mode gave the run in place of the project's own (DH-2925).
    const changedEffort = /^(task |economy$)/.test(record.provenance?.effortSource) ? label(record.provenance.effort) : null;
    if (metadataOnly(entry)) {
      if (completed.has(task) && workflow === 'hornbook-task') olderBuilds.push({ run: entry.run, profile, changedEffort, workflow, workflowRaw: label(record.workflow) ?? label(entry.workflow), bindings: record.bindings, release, task });
      continue;
    }
    const artifactsDir = label(entry.artifacts) ? path.resolve(project, label(entry.artifacts)) : null;
    const claudeConfig = claudeConfigByRun.get(entry.run) ?? (object(entry.claudeConfig) ? entry.claudeConfig : null);
    let recordStat = null;
    try { const s = fs.statSync(path.join(artifactsDir, 'run-record.json')); recordStat = [s.size, s.mtimeMs]; } catch { /* not kept */ }
    const codexSessions = codexSessionsDir(process.env, home ?? os.homedir());
    const key = recordStat && evidenceCodeHash() && JSON.stringify([evidenceCodeHash(), entry.attempt ?? null, recordStat, claudeConfig?.dir ?? null, home ?? os.homedir(), codexSessions, workflow, task, artifactsDir]);
    // The tool evidence and the pool reading (DH-2143) of a finished run are kept together: its files no longer change.
    let stored = key ? kept.get(entry.run, key) : undefined;
    if (!Array.isArray(stored?.steps) || !object(stored.sourceStats) || !object(stored.pool)) {
      const paths = new Map();
      const onPath = kept.track(paths);
      stored = sharedTranscriptReads(() => ({
        ...collectRunToolEvidence({ run: entry.run, workflow, task, artifacts: artifactsDir, record, claudeConfig, ...(home !== undefined && { home }), onPath }),
        pool: readRunPool({ artifacts: artifactsDir, record, claudeConfig, ...(home !== undefined && { home }), codexSessions, onPath }),
      }));
      if (key) kept.put(entry.run, key, paths, stored);
    }
    const { pool, ...toolEvidence } = stored;
    const provenanceTask = typeof record.provenance?.task === 'string' ? record.provenance.task.match(/^(?:Backlog task )?([A-Za-z][A-Za-z0-9]*-\d+)\b/)?.[1] : null;
    const usage = runUsage(record, [...launchTasks.get(entry.run) ?? [], ...receipts.links.get(entry.run) ?? [], provenanceTask]);
    const wallMs = completedAt !== null && completedAt > startedAt ? activeWallMs(record) : null;
    runs.push({ run: entry.run, profile, changedEffort, workflow, workflowRaw: label(record.workflow) ?? label(entry.workflow), bindings: object(record.bindings) ? record.bindings : null, startedAt, completedAt, verdict: entry.verdict, release, task, toolEvidence, pool, usage, wallMs,
      timing: readBuildTiming(artifactsDir, entry.run), steps: readStepTiming(record, usage.nodes, record.sleeps), jevAdvice: readJevAdvice(artifactsDir),
      // Review rounds and the check-inapplicability declaration are read here, so the build measures share runs report's rule.
      rounds: rounds(workflow, record), checkApplicable: record.checksNotApplicable?.state !== 'not-applicable' });
  }
  progress?.(read, candidates.length);
  kept.save(new Set(latest.keys()));
  const evidence = summarizeProjectEvidence(runs);
  // Whether an actor coordinates the run's task, or the project where the run has no task on the ledger.
  // shortcut: judged by the roles in force now, so after a handover the earlier coordinator's cancels count as another caller's; read the roles at the cancel's time when that misleads.
  const coordinates = (actor, run) => {
    const model = ledger.tipModel;
    const task = tasksOf({ run }).map(id => model?.tasks.get(id)).find(Boolean);
    try {
      const actors = task ? effectiveRoles(model, task).coordinator.actors : [model?.defaults?.coordinator].filter(Boolean);
      return actors.length ? actors.includes(actor) : null;
    } catch { return null; }
  };
  const reliability = readReliability(content, { timestamp, readRecord, coordinates });
  const hostTiming = readHostTiming(project, { timestamp });
  const lane = readLaneEvidence(project);
  const cohorts = readCohorts(project, { runs: [...runs, ...olderBuilds], launches, launchWorkflows, ledger });
  return {
    runs, launches, launchTasks, statuses, activations: activation.activations, ledger, reliability, hostTiming, lane, landings: landingIndex(lane.lanes), cohorts,
    coverage: { journal, runRecords, activations: activation.coverage, ledger: ledger.coverage, evidence, receipts: receipts.coverage, reliability: { undated: reliability.undated }, timing: { hostLegacy: hostTiming.gaps.legacy, hostInvalid: hostTiming.gaps.invalid }, lane: lane.coverage },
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
  'tools.calls': {
    name: 'Tool calls',
    definition: 'Observed tool and command-family calls attributed to workflow steps in the window',
    unit: 'calls',
    source: 'Archon event logs and owned Claude session transcripts',
  },
  'tools.failures': {
    name: 'Confirmed tool failures',
    definition: 'Observed tool calls with a confirmed failed terminal outcome in the window',
    unit: 'failures',
    source: 'Archon event logs and owned Claude session transcripts',
  },
  'tools.duration_ms.total': {
    name: 'Total tool elapsed time',
    definition: 'Sum of elapsed milliseconds across timed tool calls in the window',
    unit: 'ms',
    source: 'Archon event logs and owned Claude session transcripts',
  },
  'tools.duration_ms.median': {
    name: 'Median tool elapsed time',
    definition: 'Median elapsed milliseconds computed directly from timed tool call samples in the window',
    unit: 'ms',
    source: 'Archon event logs and owned Claude session transcripts',
  },
  'components.firings': {
    name: 'Observed hook firings',
    definition: 'Observed harness and project hook firings evidenced by workflow steps in the window',
    unit: 'firings',
    source: 'Owned Claude session transcripts and Archon hook events',
  },
  'components.loads': {
    name: 'Evidenced component loads',
    definition: 'Skill and plugin loads evidenced by step load records in the window',
    unit: 'loads',
    source: 'Owned Claude session transcripts',
  },
  'components.uses': {
    name: 'Evidenced component uses',
    definition: 'Skill invocations and plugin uses attributable to hooks or skills in the window',
    unit: 'uses',
    source: 'Owned Claude session transcripts and Archon hook events',
  },
  ...costMeasures,
  ...flowCatalogue,
  ...reliabilityCatalogue,
  ...qualityCatalogue,
  ...timingCatalogue,
  ...poolCatalogue,
  ...landingCatalogue,
};

// The start of the UTC day, or the Monday-starting UTC week, that holds `time`.
export function bucketKey(time, by) {
  const utcDay = floorDiv(time, DAY);
  return (by === 'day' ? utcDay : utcDay - ((utcDay + 3n) % 7n + 7n) % 7n) * DAY;
}

// Whether the run journal or a run record has a gap, so run counts and samples may be short.
export const runGaps = (coverage) => coverage.journal.status !== 'readable' || coverage.journal.invalid > 0
  || Object.values(coverage.runRecords).some(count => count > 0);

export function countWindow(sources, [since, until], by) {
  const { runs, coverage } = sources;
  const entries = runs.filter(run => since <= run.startedAt && run.startedAt < until);
  const gaps = runGaps(coverage);
  const groupKeyOf = (run) => {
    return by === 'release' ? run.release : bucketKey(run.startedAt, by);
  };
  const groupDimensionsOf = (key) => {
    if (by === 'release') return { release: key };
    const end = key + (by === 'week' ? 7n : 1n) * DAY;
    return { since: iso(since > key ? since : key), until: iso(until < end ? until : end) };
  };
  const workflows = new Map(), groups = new Map();
  for (const run of entries) {
    const matches = workflows.get(run.workflow) ?? [];
    matches.push(run);
    workflows.set(run.workflow, matches);
    if (!by) continue;
    const key = groupKeyOf(run);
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
    rows.push(row(groupDimensionsOf(key), groups.get(key)));
  }
  rows.push(...costRows(entries, by && { keys, of: groupKeyOf, dims: groupDimensionsOf }, gaps));
  rows.push(...computeFlowWindow(sources, [since, until], by, { DAY, floorDiv, iso, timestamp }));
  rows.push(...reliabilityRows(sources, [since, until]));
  rows.push(...qualityRows(sources, [since, until], by, { DAY, floorDiv, iso, timestamp }));
  const timing = computeTiming(sources, [since, until], by, { groupKeyOf, groupDimensionsOf });
  rows.push(...timingRows(timing));
  rows.push(...poolRows(entries));
  rows.push(...landingRows(sources, [since, until], by, { timestamp, bucketKey, dimensionsOf: groupDimensionsOf }));
  const toolWindow = aggregateToolWindow(sources, [since, until], by, { groupKeyOf, groupDimensionsOf });
  rows.push(...toolWindow.catalogueRows);
  return {
    since: iso(since),
    until: iso(until),
    rows,
    tools: toolWindow.tools,
    rollups: toolWindow.rollups,
    components: toolWindow.components,
    evidenceCoverage: toolWindow.evidenceCoverage,
    timing,
  };
}

// The shape of a report. The Metrics page shows a kept report of another hb version only when it has this one (DH-2885).
export const REPORT_SCHEMA = 2;

export function metricsReport(projects, windows, by) {
  const measures = Object.fromEntries(Object.entries(metricCatalogue).map(([id, { name, definition, unit, source, target }]) =>
    [id, { name, definition, unit, source, ...(target !== undefined && { target }), observed: observedKind(id) }]));
  return { schemaVersion: REPORT_SCHEMA, measures, projects: projects.map(({ project, sources }) => {
    const current = cohortWindow(sources, windows.current, by), previous = cohortWindow(sources, windows.previous, by);
    // DH-1264: the dashboard's headline values, for every cohort either window holds, and the releases of both windows.
    const keys = [...new Set([...current.cohorts, ...previous.cohorts])];
    current.headline = headline(sources, windows.current, keys);
    previous.headline = headline(sources, windows.previous, keys);
    // DH-2143: beside the headline's median USD per task, each cohort's run USD over its tasks completed in the window.
    current.spendPerTask = spendPerTask(sources, windows.current, keys);
    previous.spendPerTask = spendPerTask(sources, windows.previous, keys);
    // DH-2266: the same tasks split by whether a step of theirs was carried from another run.
    current.carriedTasks = carriedTasks(sources, windows.current, keys);
    previous.carriedTasks = carriedTasks(sources, windows.previous, keys);
    return { project, coverage: sources.coverage, ...cohortSummary(sources, [previous, current]), releases: releasesIn(sources.activations, [windows.previous[0], windows.current[1]]), current, previous };
  }) };
}

const textLabel = value => String(value).replace(/[\\|\p{Cc}\p{Cf}]/gu, char => `\\u{${char.codePointAt(0).toString(16)}}`);
const dimText = (value, fallback = 'unattributed') => (value == null ? fallback : textLabel(value));
const metricVal = (value) => (value == null ? 'unavailable' : String(value));
const optionalVal = (value, applicable) => (!applicable ? '–' : value == null ? 'unavailable' : String(value));
const callCols = (r) => [
  metricVal(r.calls), metricVal(r.failures), metricVal(r.outcomes),
  metricVal(r.totalMs), metricVal(r.medianMs), String(r.timingSamples),
  r.sourceCoverage, r.outcomeCoverage, r.timingCoverage,
];
const reasonsText = (reasons) => {
  const pairs = Object.entries(reasons ?? {});
  return pairs.length ? pairs.map(([k, v]) => `${textLabel(k)}=${v}`).join(', ') : 'none';
};

function baseCells({ measureId, dimensions: d, value, sampleSize, eligibleCount, sourceCoverage }) {
  const tail = [value ?? 'unavailable', sampleSize, eligibleCount ?? 'unknown', sourceCoverage];
  if (d.stage) {
    const [group, scope] = Object.hasOwn(d, 'release') ? ['Stage / Release', `${d.stage} / ${d.release ?? 'unattributed'}`]
      : d.since ? ['Stage / UTC bucket', `${d.stage} / ${d.since} to ${d.until}`] : ['Stage', d.stage];
    return [measureId, group, textLabel(scope), ...tail];
  }
  if (Object.hasOwn(d, 'reviewer')) return [measureId, 'Reviewer', textLabel(`${d.reviewer}, target ${metricCatalogue[measureId].target}`), ...tail];
  if (d.severity) {
    const byRelease = Object.hasOwn(d, 'release');
    return [measureId, `Severity / Disposition${byRelease ? ' / Release' : ''}`,
      textLabel(`${d.severity} / ${d.disposition ?? 'none'}${byRelease ? ` / ${d.release ?? 'unattributed'}` : ''}`), ...tail];
  }
  const parts = [];
  if (Object.hasOwn(d, 'task')) parts.push(['Task', d.task ?? 'unattributed']);
  if (Object.hasOwn(d, 'role')) parts.push(['Role', d.role]);
  if (Object.hasOwn(d, 'node')) parts.push(['Step', `${d.workflow} ${d.node}`]);
  else if (d.workflow) parts.push(['Workflow', d.workflow]);
  if (d.start) parts.push(['Start', d.start]);
  if (Object.hasOwn(d, 'provider')) parts.push(['Model', d.provider === null ? 'unattributed' : `${d.provider} ${d.model} effort ${d.effort}`]);
  if (d.tier) parts.push(['Tier', d.tier]);
  if (d.check) parts.push(['Check', d.check]);
  if (d.source) parts.push(['Source', d.source]);
  if (d.outcome) parts.push(['Outcome', d.outcome]);
  if (d.cause) parts.push(['Cause', d.cause]);
  if (d.found) parts.push(['Found', `${d.found === 'after' ? 'after' : 'at'} acceptance`]);
  if (Object.hasOwn(d, 'release')) parts.push(['Release', d.release ?? 'unattributed']);
  if (d.since) parts.push(['UTC bucket', `${d.since} to ${d.until}`]);
  if (!parts.length) parts.push(['Total', measureId.startsWith('flow.') || ['quality.recheck_receipts', 'quality.findings', 'quality.reviewer_findings', 'quality.owner_rejections', 'quality.returns', ...LATER_FIX_MEASURES].includes(measureId) ? 'all tasks' : measureId.startsWith('landing.') ? 'all landings' : 'all runs']);
  return [measureId, parts.map(([group]) => group).join(', '), parts.map(([, scope]) => textLabel(scope)).join(', '),
    value ?? 'unavailable', sampleSize, eligibleCount ?? 'unknown', sourceCoverage];
}
// Task rows split by size class carry it beside their group and scope.
export function cells(row) {
  const out = baseCells(row);
  if ('missingCount' in row) out.push(`missing ${row.missingCount ?? 'unknown'}`);
  if (row.measureId === 'quality.jev_advice') out.push(`not called ${row.notCalled}, questions ${row.questions}`);
  if (row.size !== undefined) { out[1] += ', Size'; out[2] += `, ${textLabel(row.size)}`; }
  return out;
}

const windowLines = ({ rows, tools = [], rollups = {}, components = [], evidenceCoverage = [], timing }) => {
  const out = [];
  const usage = rows.filter(r => Object.hasOwn(costMeasures, r.measureId));
  out.push('Measure | Group | Scope | Value | Sample size | Eligible count | Coverage');
  for (const row of rows.filter(r => !Object.hasOwn(costMeasures, r.measureId))) out.push(cells(row).join(' | '));
  if (usage.length) {
    out.push('Measure | Group | Scope | Value | Sample size | Eligible count | Coverage | Partial USD samples | Runs without node inventory');
    for (const row of usage) out.push([...cells(row), row.partialSamples ?? '–', row.unavailableInventories ?? '–'].join(' | '));
  }
  if (tools.length) {
    out.push('Tools', 'Tool | Calls | Failures | Outcomes | Total ms | Median ms | Timing samples | Source coverage | Outcome coverage | Timing coverage');
    for (const r of tools) out.push([textLabel(r.tool), ...callCols(r)].join(' | '));
  }
  if (rollups.runs?.length) {
    out.push('Tool rollups (runs)', 'Run | Workflow | Task | Calls | Failures | Outcomes | Total ms | Median ms | Timing samples | Source coverage | Outcome coverage | Timing coverage');
    for (const r of rollups.runs) out.push([textLabel(r.run), textLabel(r.workflow), dimText(r.task), ...callCols(r)].join(' | '));
  }
  if (rollups.tasks?.length) {
    out.push('Tool rollups (tasks)', 'Task | Calls | Failures | Outcomes | Total ms | Median ms | Timing samples | Source coverage | Outcome coverage | Timing coverage');
    for (const r of rollups.tasks) out.push([dimText(r.task), ...callCols(r)].join(' | '));
  }
  if (rollups.steps?.length) {
    out.push('Tool rollups (steps)', 'Workflow | Step | Provider | Model | Effort | Calls | Failures | Outcomes | Total ms | Median ms | Timing samples | Source coverage | Outcome coverage | Timing coverage');
    for (const r of rollups.steps) out.push([textLabel(r.workflow), dimText(r.step), dimText(r.provider), dimText(r.model), dimText(r.effort, '–'), ...callCols(r)].join(' | '));
  }
  if (rollups.stepTools?.length) {
    out.push('Tool rollups (step tools)', 'Workflow | Step | Provider | Model | Effort | Tool | Calls | Failures | Outcomes | Total ms | Median ms | Timing samples | Source coverage | Outcome coverage | Timing coverage');
    for (const r of rollups.stepTools) out.push([textLabel(r.workflow), dimText(r.step), dimText(r.provider), dimText(r.model), dimText(r.effort, '–'), textLabel(r.tool), ...callCols(r)].join(' | '));
  }
  if (rollups.bindings?.length) {
    out.push('Tool rollups (bindings)', 'Provider | Model | Effort | Calls | Failures | Outcomes | Total ms | Median ms | Timing samples | Source coverage | Outcome coverage | Timing coverage');
    for (const r of rollups.bindings) out.push([dimText(r.provider), dimText(r.model), dimText(r.effort, '–'), ...callCols(r)].join(' | '));
  }
  if (rollups.groups?.length) {
    out.push('Tool rollups (groups)', 'Group | Scope | Calls | Failures | Outcomes | Total ms | Median ms | Timing samples | Source coverage | Outcome coverage | Timing coverage');
    for (const r of rollups.groups) {
      const d = r.dimensions;
      const group = Object.hasOwn(d, 'release') ? 'Release' : 'UTC bucket';
      const scope = group === 'Release' ? dimText(d.release) : `${d.since} to ${d.until}`;
      out.push([group, textLabel(scope), ...callCols(r)].join(' | '));
    }
  }
  if (components.length) {
    out.push('Harness components', 'Kind | Component | Plugin | Loads | Uses | Firings | Allowances | Blocks | Block reasons | Rewrites | Failures | Outcomes | Total ms | Median ms | Timing samples | Source coverage | Load coverage | Outcome coverage | Timing coverage');
    for (const r of components) {
      const isHook = r.kind === 'hook';
      out.push([
        textLabel(r.kind), textLabel(r.component), dimText(r.plugin, '–'),
        optionalVal(r.loads, !isHook), optionalVal(r.uses, !isHook),
        optionalVal(r.firings, isHook), optionalVal(r.allowances, isHook),
        optionalVal(r.blocks, isHook), isHook ? reasonsText(r.blockReasons) : '–',
        optionalVal(r.rewrites, isHook),
        metricVal(r.failures), metricVal(r.outcomes),
        metricVal(r.totalMs), metricVal(r.medianMs), String(r.timingSamples),
        r.sourceCoverage, r.loadCoverage, r.outcomeCoverage, r.timingCoverage,
      ].join(' | '));
    }
  }
  if (timing) out.push(...formatTiming(timing, textLabel));
  if (evidenceCoverage.length) {
    out.push('Evidence coverage', 'Run | Workflow | Task | Step | Provider | Source | Status | Coverage | Calls | Skipped lines | Missing sessions | Outcome coverage | Timing coverage | Skill loads | Plugin loads | Pre-tool hooks | Session hooks');
    for (const r of evidenceCoverage) {
      out.push([
        textLabel(r.run), textLabel(r.workflow), dimText(r.task), dimText(r.step), dimText(r.provider),
        textLabel(r.sourceKind), textLabel(r.sourceStatus), r.sourceCoverage, metricVal(r.calls),
        String(r.skippedLines), String(r.missingSessions), r.outcomeCoverage, r.timingCoverage,
        r.componentLoadCoverage.skills, r.componentLoadCoverage.plugins,
        r.componentFiringCoverage.preTool, r.componentFiringCoverage.session,
      ].join(' | '));
    }
  }
  return out;
};

const changeText = keys => (keys.length ? keys.map(textLabel).join(', ') : 'none');
export function formatMetrics(report) {
  const lines = [];
  for (const [id, measure] of Object.entries(report.measures)) {
    lines.push(`${measure.name} (${id}) | ${measure.definition} | Unit ${measure.unit} | Source ${measure.source}`);
  }
  for (const p of report.projects) {
    const { journal, runRecords, activations, ledger, evidence, receipts, reliability, lane } = p.coverage;
    const ledgerSummary = ledger
      ? ` | ledger ${ledger.status}${ledger.route ? ` (${textLabel(ledger.route)})` : ''}, ${ledger.commits} commits${ledger.incompleteHistory ? ', incomplete history' : ''}, ${ledger.missingObjects} missing objects, ${ledger.parseErrors} parse errors, ${ledger.branchFactGaps} branch gaps, ${ledger.authorityGaps} authority gaps, ${ledger.backwardTimestamps} backward timestamps`
      : '';
    const laneSummary = lane ? ` | lane ${lane.status}, ${lane.undated} undated failures, ${lane.unmatched} unmatched failures` : '';
    lines.push('', textLabel(p.project),
      `Sources | runs.jsonl ${journal.status}, ${journal.invalid} invalid rows, ${journal.unknownTimes} rows with unknown observation times | run-record.json ${runRecords.missing} missing, ${runRecords.invalid} invalid, ${runRecords.mismatched} mismatched | active.json ${activations.status}, ${activations.invalid} incomplete entries${ledgerSummary}${laneSummary} | hb/backlog ${receipts.status}, ${receipts.invalid} invalid receipts | reliability ${reliability.undated} undated incidents`);
    if (evidence) {
      const a = evidence.archonLogs;
      const c = evidence.claudeSessions;
      const l = evidence.componentLoads;
      lines.push(`Evidence | archon logs ${a.complete} complete, ${a.partial} partial, ${a.missing} missing, ${a.unreadable} unreadable, ${a.mismatched} mismatched | claude sessions ${c.complete} complete, ${c.partial} partial, ${c.missing} missing, ${c.unreadable} unreadable, ${c.mismatched} mismatched, ${c.incompleteResumeSource} incomplete resume source | component loads skills ${l.skills}, plugins ${l.plugins}`);
    }
    lines.push(`Cohort change | only in current: ${changeText(p.cohortChange.onlyCurrent)} | only in previous: ${changeText(p.cohortChange.onlyPrevious)}`);
    for (const period of ['current', 'previous']) {
      const w = p[period];
      lines.push(`${period} [${w.since}, ${w.until})`);
      const keys = [...new Set(w.rows.map(r => r.cohort).filter(k => k !== undefined))].sort((a, b) => (a === 'none') - (b === 'none') || (a < b ? -1 : a > b ? 1 : 0));
      for (const key of keys) {
        const entry = p.cohorts.find(c => c.key === key);
        const classes = entry?.steps?.length ? `; classes ${entry.steps.map(s => `${s.step} ${s.class}`).join(', ')}` : '';
        const spend = spendLine(w.spendPerTask?.[key]);
        lines.push(`Cohort ${textLabel(key)}${classes}`, ...(spend ? [spend] : []), ...carriedLines(w.carriedTasks?.[key]), ...windowLines(sliceWindow(w, key)));
      }
    }
  }
  return lines.join('\n');
}
