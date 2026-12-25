#!/usr/bin/env node
// hornbook-retro's script steps (DH-1458). `gather` writes evidence.json for a period and the one before it from hb's
// read-only commands (hb runs report, hb metrics, hb task list, hb task history) and the review receipts at the ledger commit;
// `save` writes the report step's output as retro-report.md and proposals.json; `check` is the shape gate. Nothing here
// writes the backlog or leaves the machine.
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
// How many blockers of reviews the evidence lists, and how many characters of each.
const BLOCKERS = 60, BLOCKER_CHARS = 300;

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
  rechecks: ['quality.recheck_receipts'], timeLostMs: ['reliability.timeLost'], usd: ['task.usd'],
};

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
  const buildsFromReceipts = read?.receipts?.builds ?? null;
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
  // Runs per task from the cost-by-task rows, whose samples count runs; unattributed runs have no task.
  const tasks = new Map();
  for (const r of rows.filter((x) => x.measureId === 'task.usd' && typeof x.dimensions?.task === 'string')) {
    const t = tasks.get(r.dimensions.task) ?? { task: r.dimensions.task, runs: 0, usd: [] };
    t.runs += r.sampleSize ?? 0; t.usd.push(r.value);
    tasks.set(t.task, t);
  }
  const perTask = [...tasks.values()].map((t) => ({ ...t, usd: sum(t.usd) }))
    .sort((a, b) => b.runs - a.runs || a.task.localeCompare(b.task, 'en', { numeric: true }));
  const total = report ? workflows.reduce((a, w) => a + w.runs, 0) : null;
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
      repeated: rows.length && !elsewhere ? perTask.reduce((a, t) => a + Math.max(0, t.runs - 1), 0) : null,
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
    coverage: Object.fromEntries(Object.entries(MEASURES).map(([name, [id, dims]]) => [name, coverage(rows, id, dims)])),
    cost: { usd: value(rows, 'task.usd') ?? sum(workflows.map((w) => w.usd)) },
  };
}

const within = (at, { since, until }) => Date.parse(at) >= Date.parse(since) && Date.parse(at) < Date.parse(until);

// DH-2927: the blockers of the reviews [{ task, at, findings }], newest first; null when the reviews could not be read.
export function reviewBlockers(reviews) {
  if (!reviews) return null;
  const all = reviews.flatMap(({ task, at, findings }) => findings.filter((f) => f?.severity === 'blocker')
    .map((f) => ({ task, at, text: String(f.text ?? '').slice(0, BLOCKER_CHARS) })));
  return { total: all.length, newest: all.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, BLOCKERS) };
}

// The history rows of reviews with the findings of their receipts, read from the ledger commit in one local Git call. One
// receipt that cannot be read throws, because a count without it would be too low.
function readFindings(project, ledger, rows) {
  if (!rows.length) return [];
  const r = spawnSync('git', ['cat-file', '--batch'], {
    cwd: project, input: rows.map((x) => `${ledger}:${x.receipt}\n`).join(''), windowsHide: true, maxBuffer: 256 * 1024 * 1024,
    env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' },
  });
  if (r.status !== 0) throw new Error(`git cat-file failed: ${(r.error?.message || String(r.stderr).trim() || `exit ${r.status}`).split('\n').pop()}`);
  let at = 0;
  return rows.map(({ task, at: date, receipt }) => {
    const end = r.stdout.indexOf(10, at);
    const [, type, size] = r.stdout.toString('utf8', at, end).split(' ');
    if (type !== 'blob') throw new Error(`${receipt} is not in the local repository at ledger commit ${ledger}`);
    at = end + 1 + Number(size) + 1;
    let findings;
    try { findings = JSON.parse(r.stdout.toString('utf8', end + 1, at - 1)).findings; } catch { /* reported below */ }
    if (!Array.isArray(findings)) throw new Error(`${receipt} at ledger commit ${ledger} is damaged: it holds no list of findings`);
    return { task, at: date, findings };
  });
}

// evidence.json from the read outputs; a source that could not be read is named in sources and leaves its fields null.
export function evidence({ days, current, previous }, { metrics, reports, tasks, history, reviews = null }, sources) {
  const project = metrics?.projects?.[0];
  const ran = new Set((project?.current?.rows ?? []).filter((r) => r.measureId === 'task.usd').map((r) => r.dimensions?.task));
  const list = tasks?.tasks ?? [];
  const rows = Array.isArray(history?.history) ? history.history : null;
  // Every recorded owner rejection dated in the window, with the reason and the stage it sent the task back to.
  const rejected = (window) => rows && rows.filter((r) => r.type === 'owner-decision' && r.outcome === 'reject' && within(r.at, window))
    .map((r) => ({ task: r.task, at: r.at, reason: r.reason ?? null, returnTo: r.returnTo ?? null }));
  // A paused task's latest pause checkpoint gives its reason and since when.
  const pauses = new Map((rows ?? []).filter((r) => r.type === 'checkpoint').map((r) => [r.task, r]));
  return {
    days, sources,
    definitions: {
      accepted: 'tasks first DONE in the period (hb metrics flow.throughput)',
      rejected: 'tasks the owner rejected (quality.owner_rejections); rejectedTasks lists each owner rejection recorded in the period with its reason and the stage it returned the task to (hb task history), so in rare cases it holds one more entry than the count, which leaves out unauthorized rejections',
      paused: 'run pauses (reliability.incidents, paused), not paused tasks: the tasks paused today are now.pausedTasks, each with the reason and time of its latest pause (hb task history)',
      stalled: 'runs stopped before they ended (reliability.incidents, stopped); stalledNow lists tasks at IMPLEMENTING, REVIEW or VERIFY with no run in the period, leaving out parents, whose stage follows their children',
      failed: 'runs that did not pass (hb runs report), leaving out designed self-test probe blocks (probeBlocks) and planned fast-lane stops (fastLaneStops)',
      buildsFromReceipts: 'builds of the period known only from their receipts on the ledger, because this computer holds no readable record of them (hb runs report, receipts.builds); when they are all that is known of the period, its runs, failures, conflict repairs and interruptions are null: unknown, not zero',
      probeBlocks: 'hornbook-selftest runs blocked as designed: their probe gate (required-check or verdict-gate) failed and nothing else did; they are not failures (hb runs report, Selftest probe blocks)',
      fastLaneStops: 'hornbook-task runs on the fast lane stopped as designed at their first failed check or first review asking for changes, after which the task goes on by the full route; they are not failures (hb runs report, the day rows\' Fast-lane stops)',
      repeated: 'runs beyond a task\'s first in the period, any workflow, counting runs with a recorded cost (hb metrics task.usd samples)',
      time: 'timeLostMs: time lost to interruptions (reliability.timeLost); decisionWaitMs: time tasks waited on a person (flow.human_decision_wait, see needsCoordinator); each workflow\'s days carry its median run wall time (hb runs report)',
      cost: 'USD of the period\'s runs (hb metrics task.usd, else hb runs report)',
      needsCoordinator: 'decisionWaitMs: time tasks waited on a decision while a person alone holds the role that makes it (flow.human_decision_wait), so it is 0 where agents hold PO and owner, paused tasks included; coordinatorStops: runs stopped by the coordinator, by a coordinator item or by cancelling them',
      coverage: 'how complete each hb metrics count is, from its rows\' sourceCoverage: unavailable when no row holds a value, complete when every row is complete, partial otherwise; an unavailable count is unknown, not zero',
      reviewBlockers: `current period only: total counts the findings of severity blocker in its code reviews, and newest lists the latest ${BLOCKERS} with task, date and the first ${BLOCKER_CHARS} characters. A blocker counts as the reviewer wrote it, also when it was later turned down or a later review of the task repeats it, so count tasks, not entries; null when hb task history or the review receipts were not read (see sources)`,
      rechecks: 'recorded recheck receipts', conflictRepairs: 'hornbook-conflict runs',
      releases: 'each release activation dated in the period, with its time (hb metrics releases), and conflictRepairs, the period\'s hornbook-conflict runs that started on that release (hb runs report conflictsByRelease); a release activated again in the period counts them on its first entry only; null when hb metrics was not read',
      conflictRepairsOnOtherReleases: 'the period\'s hornbook-conflict runs that started on a release not activated in the period, (unrecorded) included; with the releases entries\' conflictRepairs it adds up to conflictRepairs; null when hb metrics or the runs report was not read, or the period\'s runs are unknown (buildsFromReceipts)',
    },
    current: { ...periodEvidence(current, project?.current?.rows ?? [], reports.current, rejected(current), project?.releases), reviewBlockers: reviewBlockers(reviews) },
    previous: periodEvidence(previous, project?.previous?.rows ?? [], reports.previous, rejected(previous), project?.releases),
    now: {
      pausedTasks: tasks ? list.filter((t) => t.condition === 'PAUSED').map((t) => ({ task: t.id, reason: pauses.get(t.id)?.reason ?? null, since: pauses.get(t.id)?.at ?? null })) : null,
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
  const reviewed = Array.isArray(history?.history) ? history.history.filter((r) => r.type === 'review' && within(r.at, windows.current)) : null;
  let reviews = null;
  if (reviewed) {
    const command = 'git cat-file --batch (review receipts)';
    try {
      reviews = readFindings(project, history.ledger, reviewed);
      sources.reviewReceipts = { command, read: true };
    } catch (e) {
      sources.reviewReceipts = { command, read: false, error: e.message };
    }
  }
  const out = evidence(windows, { metrics, reports, tasks, history, reviews }, sources);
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
