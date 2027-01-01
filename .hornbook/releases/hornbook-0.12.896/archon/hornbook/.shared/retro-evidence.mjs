#!/usr/bin/env node
// hornbook-retro's script steps (DH-1458). `gather` writes evidence.json for a period and the one before it from hb's
// read-only commands (hb runs report, hb metrics, hb task list, hb task history); `save` writes the report step's output as
// retro-report.md and proposals.json; `check` is the shape gate. Nothing here writes the backlog or leaves the machine.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const DAY = 86400000;
const date = (ms) => new Date(ms).toISOString().slice(0, 10);
export const HEADINGS = ['Delivered', 'Not delivered and why', 'Time and money'];
// The fields each proposal kind must fill; evidence is a list of references, every other field a sentence or more.
export const KINDS = {
  optimisation: ['option', 'evidence'],
  task: ['title', 'description'],
  bug: ['title', 'rootCause', 'reproduction', 'evidence', 'release'],
};
// Stages where a task is being worked on; one of them with no run in the period has stalled.
const WORKING = new Set(['IMPLEMENTING', 'REVIEW', 'VERIFY']);

// The period of `days` whole UTC days ending with `end`, and the period of the same length just before it.
export function periods(end, days) {
  const last = Date.parse(`${end}T00:00:00Z`);
  if (!/^\d{4}-\d\d-\d\d$/.test(end ?? '') || !Number.isFinite(last) || date(last) !== end) throw new Error(`--end must be a UTC date (YYYY-MM-DD), not ${JSON.stringify(end)}`);
  if (!/^\d+$/.test(String(days)) || Number(days) < 1 || Number(days) > 366) throw new Error(`--days must be a whole number from 1 to 366, not ${JSON.stringify(days)}`);
  const n = Number(days), until = last + DAY, since = until - n * DAY;
  const window = (from, to) => ({ since: new Date(from).toISOString(), until: new Date(to).toISOString(), end: date(to - DAY) });
  return { days: n, current: window(since, until), previous: window(since - n * DAY, since) };
}

const same = (a, b) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());
const sum = (xs) => (xs.some((x) => typeof x === 'number') ? Number(xs.filter((x) => typeof x === 'number').reduce((a, b) => a + b, 0).toPrecision(15)) : null);
// hb metrics gives one row per model cohort and task size; a count or total is the sum of the rows with these dimensions.
const pick = (rows, measureId, dimensions = {}) => rows.filter((r) => r.measureId === measureId && same(r.dimensions ?? {}, dimensions));
const value = (rows, measureId, dimensions) => sum(pick(rows, measureId, dimensions).map((r) => r.value));
// How complete a summed count is (DH-1917): unavailable when no row holds a value, so an empty count says unknown, not
// zero; complete when every row is; partial otherwise, as when an empty cohort row sits beside rows that hold the value.
const coverage = (rows, measureId, dimensions) => {
  const picked = pick(rows, measureId, dimensions);
  if (!picked.some((r) => typeof r.value === 'number')) return 'unavailable';
  return picked.every((r) => r.sourceCoverage === 'complete') ? 'complete' : 'partial';
};
// The hb metrics counts of a period, by the name evidence.json gives each.
const MEASURES = {
  accepted: ['flow.throughput'], rejected: ['quality.owner_rejections'],
  paused: ['reliability.incidents', { outcome: 'paused' }], stalled: ['reliability.incidents', { outcome: 'stopped' }],
  decisionWaitMs: ['flow.human_decision_wait'], coordinatorStops: ['reliability.causes', { cause: 'coordinator-stop' }],
  unreachable: ['reliability.causes', { cause: 'unreachable' }],
  rechecks: ['quality.recheck_receipts'], timeLostMs: ['reliability.timeLost'], usd: ['task.usd'],
};
// The counts read from this computer's own run records, as the run counts are.
const LOCAL = new Set(['paused', 'stalled', 'coordinatorStops', 'unreachable', 'timeLostMs', 'usd']);

// DH-1921: the period's activations (hb metrics `releases`, null when unread), each with the conflict repairs that started
// on it (hb runs report `conflictsByRelease`, null when unread); a release activated again in the period counts its
// repairs on its first entry only, so the entries plus conflictRepairsOnOtherReleases add up to conflictRepairs.
function releaseEvidence(window, activations, report) {
  const conflicts = Array.isArray(report?.conflictsByRelease) ? new Map(report.conflictsByRelease.map((c) => [c.release, c.runs])) : null;
  if (!Array.isArray(activations)) return { releases: null, conflictRepairsOnOtherReleases: null };
  const counted = new Set();
  const releases = activations.filter((a) => Date.parse(a.at) >= Date.parse(window.since) && Date.parse(a.at) < Date.parse(window.until))
    .map(({ release, at }) => ({ release, at, conflictRepairs: conflicts && (counted.has(release) ? 0 : (counted.add(release), conflicts.get(release) ?? 0)) }));
  const other = conflicts && [...conflicts].filter(([release]) => !counted.has(release)).reduce((a, [, runs]) => a + runs, 0);
  return { releases, conflictRepairsOnOtherReleases: other };
}

// One period's counts: the metrics window's rows and the runs report of the same days; `rejectedTasks` is the period's
// owner rejections from hb task history, or null when it could not be read; `activations` is hb metrics `releases`.
export function periodEvidence(window, measured, read, rejectedTasks = null, activations = null) {
  // DH-2939: builds on the ledger and no run here mean that the period's runs are recorded on another computer: they are
  // unknown, as are the interruptions a journal without them counts as zero.
  const buildsFromReceipts = read?.receipts && !read.receipts.unavailable ? read.receipts.builds : null;
  const elsewhere = buildsFromReceipts > 0 && !read.rows?.length;
  const report = elsewhere ? null : read;
  const rows = elsewhere ? measured.filter((r) => !r.measureId.startsWith('reliability.') || r.value) : measured;
  const byWorkflow = new Map();
  for (const r of report?.rows ?? []) {
    const w = byWorkflow.get(r.workflow) ?? { workflow: r.workflow, runs: 0, passed: 0, usd: [], days: [] };
    w.runs += r.runs; w.passed += r.passed; w.usd.push(r.usd?.value);
    w.days.push({ day: r.day, runs: r.runs, medianWallMs: r.wallMs?.value ?? null });
    byWorkflow.set(r.workflow, w);
  }
  // DH-1662: self-test runs blocked as designed, as hb runs report classifies them; they are not failed runs.
  const probeBlocks = report ? (report.releases ?? []).reduce((a, x) => a + (x.selftest?.probeBlocks ?? 0), 0) : null;
  // DH-2218: fast-lane runs stopped as designed; they are not failed runs either. From the day rows, as the run totals are:
  // the release rows also count builds from receipts (DH-2863).
  const fastLaneStops = report ? (report.rows ?? []).reduce((a, x) => a + (x.fastLaneStops ?? 0), 0) : null;
  const workflows = [...byWorkflow.values()].map((w) => ({ ...w, usd: sum(w.usd), ...(w.workflow === 'hornbook-selftest' && { probeBlocks }) }));
  const runsOf = (wf) => workflows.find((w) => w.workflow === wf)?.runs ?? 0;
  // Runs per task from the cost-by-task rows; unattributed runs have no task. eligibleCount holds all runs of a row and
  // sampleSize those with a price, which are all that is known where hb metrics cannot tell the number of all runs (null).
  const tasks = new Map();
  for (const r of rows.filter((x) => x.measureId === 'task.usd' && typeof x.dimensions?.task === 'string')) {
    const t = tasks.get(r.dimensions.task) ?? { task: r.dimensions.task, runs: 0, usd: [] };
    t.runs += r.eligibleCount ?? r.sampleSize ?? 0; t.usd.push(r.value);
    tasks.set(t.task, t);
  }
  const perTask = [...tasks.values()].map((t) => ({ ...t, usd: sum(t.usd) }))
    .sort((a, b) => b.runs - a.runs || a.task.localeCompare(b.task, 'en', { numeric: true }));
  const total = report ? workflows.reduce((a, w) => a + w.runs, 0) : null;
  // DH-3016: a cost covers the runs with a recorded price and a number of repeats those with a known task (DH-3143); the
  // others are left out, as are the builds known only from receipts. How many those are is unknown when the runs or the
  // receipts could not be read.
  const priced = pick(rows, 'task.usd');
  const costCovers = priced.length ? sum(priced.map((r) => r.sampleSize)) : report ? sum((report.rows ?? []).map((r) => r.usd?.count)) ?? 0 : null;
  const repeatsKnown = rows.length > 0 && !elsewhere;
  const repeatsCover = repeatsKnown ? perTask.reduce((a, t) => a + t.runs, 0) : null;
  const leftOut = (covered) => (report && covered !== null && buildsFromReceipts !== null ? Math.max(0, total - covered) + buildsFromReceipts : null);
  const allRunsKnown = !rows.some((r) => r.measureId === 'task.usd' && r.eligibleCount === null);
  // Builds missing here make each count of the local records a part of the whole, never the whole.
  const partly = (state) => (state === 'complete' && buildsFromReceipts > 0 ? 'partial' : state);
  const passed = report ? workflows.reduce((a, w) => a + w.passed, 0) : null;
  return {
    since: window.since, until: window.until,
    tasks: {
      accepted: value(rows, 'flow.throughput'),
      rejected: value(rows, 'quality.owner_rejections'),
      paused: value(rows, 'reliability.incidents', { outcome: 'paused' }),
      stalled: value(rows, 'reliability.incidents', { outcome: 'stopped' }),
    },
    rejectedTasks,
    runs: {
      total, passed, probeBlocks, fastLaneStops, failed: report ? total - passed - probeBlocks - fastLaneStops : null,
      buildsFromReceipts,
      unreachable: value(rows, 'reliability.causes', { cause: 'unreachable' }),
      repeated: repeatsKnown ? perTask.reduce((a, t) => a + Math.max(0, t.runs - 1), 0) : null,
      repeatedRunsCovered: repeatsCover, repeatedRunsLeftOut: leftOut(repeatsCover),
      mostRuns: perTask.slice(0, 5),
      byWorkflow: workflows,
    },
    needsCoordinator: {
      decisionWaitMs: value(rows, 'flow.human_decision_wait'),
      coordinatorStops: value(rows, 'reliability.causes', { cause: 'coordinator-stop' }),
    },
    rechecks: value(rows, 'quality.recheck_receipts'),
    conflictRepairs: report ? runsOf('hornbook-conflict') : null,
    ...releaseEvidence(window, activations, report),
    time: { timeLostMs: value(rows, 'reliability.timeLost'), decisionWaitMs: value(rows, 'flow.human_decision_wait') },
    coverage: {
      runs: !report ? 'unavailable' : buildsFromReceipts === 0 && allRunsKnown ? 'complete' : 'partial',
      ...Object.fromEntries(Object.entries(MEASURES).map(([name, [id, dims]]) => {
        const state = coverage(rows, id, dims);
        return [name, LOCAL.has(name) ? partly(state) : state];
      })),
    },
    cost: { usd: value(rows, 'task.usd') ?? sum(workflows.map((w) => w.usd)), runsCovered: costCovers, runsLeftOut: leftOut(costCovers) },
  };
}

// evidence.json from the read outputs; a source that could not be read is named in sources and leaves its fields null.
export function evidence({ days, current, previous }, { metrics, reports, tasks, history }, sources) {
  const project = metrics?.projects?.[0];
  const ran = new Set((project?.current?.rows ?? []).filter((r) => r.measureId === 'task.usd').map((r) => r.dimensions?.task));
  const list = tasks?.tasks ?? [];
  const rows = Array.isArray(history?.history) ? history.history : null;
  // Every recorded owner rejection dated in the window, with the reason and the stage it sent the task back to.
  const within = (at, since, until) => Date.parse(at) >= Date.parse(since) && Date.parse(at) < Date.parse(until);
  const rejected = ({ since, until }) => rows && rows.filter((r) => r.type === 'owner-decision' && r.outcome === 'reject' && within(r.at, since, until))
    .map((r) => ({ task: r.task, at: r.at, reason: r.reason ?? null, returnTo: r.returnTo ?? null }));
  // A paused task's latest pause checkpoint gives its reason and since when.
  const pauses = new Map((rows ?? []).filter((r) => r.type === 'checkpoint').map((r) => [r.task, r]));
  return {
    days, sources,
    definitions: {
      accepted: 'tasks first DONE in the period (hb metrics flow.throughput)',
      rejected: 'different tasks the owner rejected (quality.owner_rejections); rejectedTasks lists every owner rejection recorded in the period with its reason and the stage it returned the task to (hb task history), so a task sent back twice counts once and stands there twice. In rare cases the list also holds an unauthorized rejection, which the count leaves out',
      paused: 'run pauses (reliability.incidents, paused), each counted once at the time the run began to wait, not paused tasks: the tasks paused today are now.pausedTasks (never one that is DONE or CLOSED), each with the reason and time of its latest pause (hb task history); an older pause without a known time is left out, and coverage.paused is then not complete',
      stalled: 'runs stopped before they ended (reliability.incidents, stopped); stalledNow lists tasks at IMPLEMENTING, REVIEW or VERIFY with no run in the period, leaving out parents, whose stage follows their children',
      failed: 'runs that did not pass (hb runs report), leaving out designed self-test probe blocks (probeBlocks) and planned fast-lane stops (fastLaneStops)',
      unreachable: 'runs that failed because the provider or the Git host could not be reached (reliability.causes, unreachable), counted when they failed; a failure from before hb kept this cause is counted only while its run record still shows it',
      buildsFromReceipts: 'hornbook-task builds of the period known only from their receipts on the ledger, because this computer holds no readable record of them (hb runs report, receipts.builds); receipts name no other runs. When they are all that is known of the period, its runs, failures, conflict repairs and interruptions are null: unknown, not zero. Beside runs that are readable here, those counts, the time lost and the cost cover only the readable part (coverage: partial). null: the receipts could not be read',
      probeBlocks: 'hornbook-selftest runs blocked as designed: their probe gate (required-check or verdict-gate) failed and nothing else did; they are not failures (hb runs report, Selftest probe blocks)',
      fastLaneStops: 'hornbook-task runs on the fast lane stopped as designed at their first failed check or first review asking for changes, after which the task goes on by the full route; they are not failures (hb runs report, the day rows\' Fast-lane stops)',
      repeated: 'runs beyond a task\'s first in the period, any workflow, counting each run with a known task, with or without a recorded cost (hb metrics task.usd, eligibleCount): repeatedRunsCovered of them; repeatedRunsLeftOut is how many runs it leaves out: the other runs of hb runs report and the builds known only from receipts, null when that is unknown. Where hb metrics cannot tell the number of all runs, because run records could not be read, only the runs with a recorded cost count: the number is then a part, and coverage.runs is partial',
      time: 'timeLostMs: time lost to interruptions in the period (reliability.timeLost): the run time of each failed or stopped attempt, from its start to its failure or stop, and each pause up to its answer or the next start, without the hours the computer slept while hb watched the run, and without the pauses whose time is unknown (coverage.timeLostMs); decisionWaitMs: time tasks waited on a person (flow.human_decision_wait, see needsCoordinator); each workflow\'s days carry its median run wall time, also without that sleep (hb runs report). Sleep is measured only on Linux and WSL; where it is not known it is still in these times (reliability.sleepUnknown, sleepUnknown)',
      cost: 'usd: USD of the period\'s runs with a recorded cost (hb metrics task.usd, else hb runs report), runsCovered of them; runsLeftOut is how many runs it leaves out: the other runs of hb runs report and the builds known only from receipts, null when that is unknown',
      needsCoordinator: 'decisionWaitMs: time tasks waited on a decision while a person alone holds the role that makes it (flow.human_decision_wait), so it is 0 where agents hold PO and owner, paused tasks included; coordinatorStops: runs stopped by the coordinator, by a coordinator item or by cancelling them (part of them when coverage.coordinatorStops is partial)',
      coverage: 'how complete each count is; a partial count is a part of the period, not the whole, and an unavailable one is unknown, not zero. runs stands for the run counts (total, passed, failed, probeBlocks, fastLaneStops, repeated, byWorkflow, conflictRepairs and those of the releases): partial when builds are known only from receipts, the receipts could not be read or hb metrics cannot tell the number of all runs (see repeated), unavailable when the period\'s runs are unknown. Receipts name only hornbook-task builds, so other runs recorded on another computer stay unnoticed. The others follow the sourceCoverage of their hb metrics rows: unavailable when no row holds a value, complete when every row is complete, partial otherwise; paused, stalled, coordinatorStops, unreachable, timeLostMs and usd come from the same local records and are partial too when builds are known only from receipts',
      rechecks: 'recorded recheck receipts', conflictRepairs: 'hornbook-conflict runs (coverage.runs says whether all could be read)',
      releases: 'each release activation dated in the period, with its time (hb metrics releases), and conflictRepairs, the period\'s hornbook-conflict runs that started on that release (hb runs report conflictsByRelease); a release activated again in the period counts them on its first entry only; null when hb metrics was not read; coverage.runs says whether all repairs could be read',
      conflictRepairsOnOtherReleases: 'the period\'s hornbook-conflict runs that started on a release not activated in the period, (unrecorded) included; with the releases entries\' conflictRepairs it adds up to conflictRepairs; null when hb metrics or the runs report was not read, or the period\'s runs are unknown (buildsFromReceipts); coverage.runs says whether all repairs could be read',
    },
    current: periodEvidence(current, project?.current?.rows ?? [], reports.current, rejected(current), project?.releases),
    previous: periodEvidence(previous, project?.previous?.rows ?? [], reports.previous, rejected(previous), project?.releases),
    now: {
      pausedTasks: tasks ? list.filter((t) => t.condition === 'PAUSED' && !['DONE', 'CLOSED'].includes(t.stage)).map((t) => ({ task: t.id, reason: pauses.get(t.id)?.reason ?? null, since: pauses.get(t.id)?.at ?? null })) : null,
      stalledNow: tasks ? list.filter((t) => WORKING.has(t.stage) && t.condition !== 'PAUSED' && !t.children?.length && !ran.has(t.id)).map((t) => t.id) : null,
    },
  };
}

// The checkout whose state folder holds the run journal: the main worktree of a run worktree, else this one.
function mainCheckout() {
  const r = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', windowsHide: true });
  const common = r.status === 0 ? r.stdout.trim() : '';
  return path.basename(common) === '.git' ? path.dirname(common) : process.cwd();
}

function gather(outDir, args) {
  const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i < 0 ? fallback : args[i + 1]; };
  const windows = periods(opt('end'), opt('days', '7'));
  const cli = process.env.HB_CLI;
  if (!cli) throw new Error('HB_CLI is not set: start this workflow with hb run, which sets it');
  const project = opt('project') ?? mainCheckout();
  const sources = {};
  const read = (name, argv) => {
    const r = spawnSync(process.execPath, [cli, ...argv, '--json', '--project', project], { encoding: 'utf8', windowsHide: true, maxBuffer: 256 * 1024 * 1024 });
    try {
      if (r.status !== 0) throw new Error((r.stderr || r.error?.message || `exit ${r.status}`).trim().split('\n').pop());
      const out = JSON.parse(r.stdout);
      sources[name] = { command: `hb ${argv.join(' ')}`, read: true };
      return out;
    } catch (e) {
      sources[name] = { command: `hb ${argv.join(' ')}`, read: false, error: e.message };
      return null;
    }
  };
  const days = String(windows.days);
  const reports = {
    current: read('runsReport', ['runs', 'report', '--days', days, '--end', windows.current.end]),
    previous: read('runsReportPrevious', ['runs', 'report', '--days', days, '--end', windows.previous.end]),
  };
  const metrics = read('metrics', ['metrics', '--since', windows.current.since, '--until', windows.current.until]);
  const tasks = read('taskList', ['task', 'list']);
  // Ledger-wide: the owner rejections of both periods and the pause of each paused task (DH-1917).
  const history = read('taskHistory', ['task', 'history']);
  const out = evidence(windows, { metrics, reports, tasks, history }, sources);
  fs.writeFileSync(path.join(outDir, 'evidence.json'), `${JSON.stringify(out, null, 2)}\n`);
  const unread = Object.entries(sources).filter(([, s]) => !s.read).map(([k]) => k);
  console.log(`evidence.json written for ${windows.current.since} to ${windows.current.until}${unread.length ? `; not read: ${unread.join(', ')}` : ''}`);
}

const filled = (v) => (Array.isArray(v) ? v.some((x) => typeof x === 'string' && x.trim()) : typeof v === 'string' && v.trim() !== '');

// What is wrong with a report and its proposals, as messages that name the missing part; empty when both match.
export function shapeProblems(report, proposals) {
  const problems = [];
  if (typeof report !== 'string') problems.push('retro-report.md is missing');
  else {
    const titles = report.split(/\r?\n/).map((l) => l.match(/^#{1,6}\s+(.+?)\s*#*\s*$/)?.[1]?.toLowerCase()).filter(Boolean);
    for (const h of HEADINGS) if (!titles.includes(h.toLowerCase())) problems.push(`retro-report.md has no "${h}" heading`);
  }
  if (!Array.isArray(proposals)) problems.push('proposals.json is not a list');
  else {
    proposals.forEach((p, i) => {
      const at = `proposals.json item ${i + 1}`;
      if (!KINDS[p?.kind]) return problems.push(`${at} has kind ${JSON.stringify(p?.kind)}, not ${Object.keys(KINDS).join(', ')}`);
      for (const f of KINDS[p.kind]) if (!filled(p[f])) problems.push(`${at} (${p.kind}) has no ${f}`);
    });
  }
  return problems;
}

// The report step's output: { report, proposals }, each proposal with every field; only its kind's fields are kept.
function save(outDir, text) {
  const out = JSON.parse(text);
  const proposals = Array.isArray(out?.proposals)
    ? out.proposals.map((p) => (KINDS[p?.kind] ? Object.fromEntries([['kind', p.kind], ...KINDS[p.kind].map((f) => [f, p[f]])]) : p))
    : out?.proposals;
  if (typeof out?.report === 'string') fs.writeFileSync(path.join(outDir, 'retro-report.md'), out.report.endsWith('\n') ? out.report : `${out.report}\n`);
  fs.writeFileSync(path.join(outDir, 'proposals.json'), `${JSON.stringify(proposals ?? null, null, 2)}\n`);
  console.log(`saved retro-report.md and ${Array.isArray(proposals) ? proposals.length : 0} proposals`);
}

function check(outDir) {
  const read = (f) => { try { return fs.readFileSync(path.join(outDir, f), 'utf8'); } catch { return undefined; } };
  let proposals;
  const raw = read('proposals.json');
  try { proposals = raw === undefined ? undefined : JSON.parse(raw); } catch { proposals = undefined; }
  const problems = raw === undefined ? [...shapeProblems(read('retro-report.md'), []), 'proposals.json is missing'] : shapeProblems(read('retro-report.md'), proposals);
  if (problems.length) {
    for (const p of problems) console.error(`retro: ${p}`);
    process.exit(1);
  }
  console.log(`retro-report.md and ${proposals.length} proposals match the shape`);
}

// Node gives import.meta.url with symlinks resolved, so the script path is compared resolved too.
const isMain = () => { try { return pathToFileURL(fs.realpathSync(process.argv[1])).href === import.meta.url; } catch { return false; } };
if (isMain()) {
  const [cmd, outDir, ...rest] = process.argv.slice(2);
  try {
    if (!outDir) throw new Error('usage: retro-evidence.mjs gather|save|check <artifacts dir> [--end YYYY-MM-DD] [--days n] [--project dir]');
    if (cmd === 'gather') gather(outDir, rest);
    else if (cmd === 'save') save(outDir, fs.readFileSync(0, 'utf8'));
    else if (cmd === 'check') check(outDir);
    else throw new Error(`unknown command ${JSON.stringify(cmd)}; use gather, save or check`);
  } catch (e) {
    console.error(`retro: ${e.message}`);
    process.exit(1);
  }
}
