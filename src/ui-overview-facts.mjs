// What the Overview tells, as facts (DH-2959): the Overview draws them, and Live, Workflows and Setup tell the same ones in
// their own places, so a fact is worked out once and reads the same wherever a person finds it.
import path from 'node:path';
import { readPreview } from './clean-preview.mjs';
import { flowFacts, ledgerHistory, pileUp } from './flow-pace.mjs';
import { sizeText } from './run-records.mjs';
import { runRecordReader } from './runs.mjs';
import { taskIdInRun } from './task-launch.mjs';
import { listArgs } from './ui-backlog.mjs';
import { ALL_RUNS, ago } from './ui-components.mjs';
import { cut } from './ui-next.mjs';
import { runLabel } from './ui-own-runs.mjs';
import { fromMemory } from './ui-reads.mjs';
import { UNSUCCESSFUL, cancellation, runReason, stoppedStep, taskOfRun } from './ui-run-reason.mjs';
import { SYSTEMS, reports } from './ui-run-sources.mjs';
import { NO_CODEBASE, activeRows, readActive, readJournal } from './ui-workflows.mjs';

// The report's Needs you kinds as one short action line.
const ACTIONS = { Acceptance: 'Accept result', Decision: 'Answer groom question', 'PO approval': 'Approve READY' };
// What a waiting item asks for; DH-2984: a check after the landing that is not made yet names itself.
export const actionOf = ({ outcome, check }) => (check ? cut(`Check after landing (${check.line}): ${check.text}`) : ACTIONS[outcome] ?? outcome);

// One project's runs in progress as rows (a paused one marked), or the reason a source could not say. DH-1469: the rows
// come from Archon's run list, so no console started (DH-1373) is no note; a console adds its live step detail.
// DH-2876: nor is an older console this page does not read, once the list was read: the rows are all there, and Help says
// what is missing.
// DH-1603: a paused run is counted apart from the running, pending and queued ones.
export async function running(p, ctx) {
  const journal = readJournal(p.dir);
  const { live, own, active, drawnById } = await readActive(p, ctx, journal);
  const notes = [...(own.error ? [`${p.name}: Archon's run list is unavailable (${own.error})`] : []),
    ...(live.legacy ? (own.error ? [`${p.name}: the console is a 0.14.0 console, which this page does not read`] : [])
      : live.unavailable.filter((u) => !u.idle && u.reason !== NO_CODEBASE).map((u) => `${p.name}: ${u.source} is unavailable (${u.reason})`))];
  // DH-1683, DH-1766: each row carries its start and its workflow's usual time (activeRows), as the Workflows list draws it.
  const listed = activeRows(p, ctx, active, drawnById, journal);
  const pausedCount = listed.filter((r) => r.verdict === 'paused').length;
  return { listed, active, drawnById, journal, notes, unknown: Boolean(own.error), running: listed.length - pausedCount, paused: pausedCount };
}

// The page's kept task list (the Backlog's start read): its tasks, or the error of a failed read. Every page reads it, for
// its stage strips (DH-1737, DH-2220: All projects draws one per project).
export async function tasksOf(p, read, attempts) {
  try {
    const args = attempts.some(a => a.task) ? ['list', '--all', '--ref', p.ledger, '--no-fetch'] : listArgs(p);
    const list = await fromMemory(p, read, [args]);
    return { tasks: list(args).tasks ?? [] };
  } catch (e) {
    return { tasks: [], error: e?.message ?? String(e) };
  }
}

// DH-2898: the pile-up mark reads the whole history, so it is worked out once for the same receipts and tasks and again
// after ten minutes, as waiting work ages.
const PILE_MS = 600_000;
const piles = new WeakMap();
export function keptPile(rows, tasks, now) {
  const kept = piles.get(rows);
  if (kept?.tasks === tasks && now >= kept.at && now - kept.at <= PILE_MS) return kept.pile;
  const pile = pileUp(rows, tasks, new Date(now).toISOString());
  piles.set(rows, { tasks, at: now, pile });
  return pile;
}

// DH-1760: a project's flow, hb brief's flow facts (DH-1757), from one kept history read of the page's ledger revision and
// the kept task list, which holds every open stage; one line saying why when either cannot be read. `pile` is the stage
// strip's pile-up from the same rows (DH-2196).
export async function flowOf(p, read, list, now) {
  try {
    if (list.error) throw new Error(list.error);
    const rows = (await read(p, ledgerHistory(p))).history ?? [];
    const at = new Date(now).toISOString();
    return { ...flowFacts(rows, list.tasks, at), pile: keptPile(rows, list.tasks, now) };
  } catch (e) {
    return { unavailable: String(e?.message ?? e ?? 'unknown error').split('\n')[0] };
  }
}

const BUILD = 'hornbook-task';
// DH-1679: the newest build run of each task in `ids` and its first build's start, from the run journal's verdict rows
// (newest first) and their run records. Only the build runs of these tasks have their records read.
export function builds(p, journal, ids) {
  const out = new Map();
  if (!ids.size) return out;
  const readRecord = runRecordReader(p.dir);
  for (const v of journal.verdicts) {
    const launch = journal.launches.get(v.run);
    if (!ids.has(launch?.task) || (launch.workflow ?? v.workflow) !== BUILD) continue;
    const b = out.get(launch.task) ?? { run: v.run, workflow: launch.workflow ?? v.workflow, start: null };
    const start = Date.parse(readRecord(v.artifacts).record?.startedAt);
    if (Number.isFinite(start) && (b.start === null || start < b.start)) b.start = start;
    out.set(launch.task, b);
  }
  return out;
}

// DH-1695: the attempts that ended without success in the 24 hours before `now`, newest first, from the run journal's
// verdict rows (any workflow) and their run records: the step that failed, the run's start and one reason (src/ui-run-reason.mjs).
const DAY = 86400000;
// Live counts them at every look, so it reads no step and no reason here and brings a reader that keeps the records.
export function endedAttempts(p, { journal, listed, active }, now, readRecord = runRecordReader(p.dir)) {
  const inWindow = (at) => at > now - DAY && at <= now;
  // The verdicts stand newest first, so the first one before the window ends the search.
  const before = journal.verdicts.findIndex((v) => !(Date.parse(v.at) > now - DAY));
  const verdicts = before < 0 ? journal.verdicts : journal.verdicts.slice(0, before);
  const failures = verdicts.filter((v) => UNSUCCESSFUL.has(v.verdict) && inWindow(Date.parse(v.at)));
  if (!failures.length) return [];
  const latest = new Map();
  function remember(task, workflow, run, at, label) {
    if (!task || !workflow || !inWindow(at)) return;
    const key = `${task}:${workflow}`;
    if (!latest.has(key) || latest.get(key).at < at) latest.set(key, { run, at, label });
  }
  for (const v of verdicts) {
    if (v.verdict !== 'passed' || !inWindow(Date.parse(v.at))) continue;
    const launch = journal.launches.get(v.run);
    const workflow = launch?.workflow ?? v.workflow;
    const record = taskOfRun(launch, v) && workflow ? null : readRecord(v.artifacts).record;
    remember(taskOfRun(launch, v, record), workflow ?? record?.workflow, v.run, Date.parse(v.at), 'Passed later');
  }
  for (const [i, r] of listed.entries()) {
    if (r.verdict !== 'running') continue;
    const launch = journal.launches.get(r.run);
    const task = taskOfRun(launch) ?? r.task ?? taskIdInRun(active?.[i]?.user_message ?? '');
    remember(task, r.workflow ?? launch?.workflow, r.run, r.started, 'Running now');
  }
  return failures.map((v) => {
    const record = readRecord(v.artifacts).record;
    const launch = journal.launches.get(v.run);
    const task = taskOfRun(launch, v, record), workflow = launch?.workflow ?? record?.workflow ?? v.workflow ?? null;
    const next = latest.get(`${task}:${workflow}`);
    const failedAt = Date.parse(v.at);
    const done = task && p.done?.some(d => d.id === task && Date.parse(d.at) > failedAt);
    const cancelled = cancellation(v, record);
    const later = cancelled ? { cancelled } : next?.at > failedAt ? next : done ? { done: true } : null;
    const waiting = (p.needsYou ?? []).find((item) => item.id === task) ?? (p.agentQueue ?? []).find((item) => item.id === task);
    return {
      row: v, record, run: v.run, verdict: v.verdict, task, workflow, later, waitsOn: waiting?.check ? null : waiting?.waitsOn,
    };
  });
}
export const failedAttempts = (p, run, now) => endedAttempts(p, run, now).map(({ row, record, ...a }) => ({
  ...a, step: stoppedStep(record), started: Date.parse(record?.startedAt),
  reason: runReason({ row, record, dir: typeof row.artifacts === 'string' ? path.resolve(p.dir, row.artifacts) : null }),
}));
// An attempt nothing followed is settled too once its task is done or closed; `tasks` is the whole list, finished ones too.
export function settle(attempts, tasks) {
  if (!attempts.length) return attempts;
  const stages = new Map(tasks.map((t) => [t.id, t.stage]));
  for (const a of attempts) {
    if (a.later) continue;
    const stage = stages.get(a.task);
    if (stage === 'CLOSED') a.later = { closed: true };
    if (stage === 'DONE') a.later = { done: true };
  }
  return attempts;
}

// DH-2637: what a connected report (src/ui-run-sources.mjs) says of its project, linking its rows on Runs on all systems;
// `seconds` is the age of a report that can be used.
const PROBLEMS = { missing: 'The report is missing or cannot be used.', outdated: 'The last report is more than three minutes old.' };
export const sourceFigure = ({ machine, system, project, problem, running: count, ageMs }, where) => ({
  text: problem ? `${where ? `${where} report` : 'Report'} ${problem}` : where ? `${count}\u00a0on ${where}` : runLabel(count),
  href: `${ALL_RUNS.href}?${new URLSearchParams({ machine, system, project })}`,
  title: PROBLEMS[problem] ?? `Reported by ${machine}`, seconds: problem ? null : Math.floor(ageMs / 1000),
});
// The figures of a listed project's other systems; a machine is named only where two report the same system.
export const otherRuns = (p, sources) => sources.filter((s) => !s.own && reports(s, p)).map((s, i, mine) => sourceFigure(s,
  mine.filter((o) => o.system === s.system).length > 1 ? `${SYSTEMS[s.system]} (${s.machine})` : SYSTEMS[s.system]));
// The connected projects that are not listed here.
export const elsewhere = (projects, sources) => sources.filter((s) => !projects.some((p) => reports(s, p)));
export const NO_REPORTS = 'Connected reports unavailable. Check HB_UI_SOURCES.';

// The saved estimate of the space worktrees keep, in one sentence with its age, and the command that renews it.
export const RENEW_SPACE = 'hb clean --completed-worktrees-only --save-preview';
export async function worktreeSpace(dir, now) {
  const data = await readPreview(dir, now);
  if (!data) return 'Estimate unavailable.';
  const held = ({ count, bytes }) => (count ? `${count} ${count === 1 ? 'worktree' : 'worktrees'}, ${sizeText(bytes)}` : 'none');
  return `Successful runs keep ${held(data.estimates.successful)}; failed runs keep ${held(data.estimates.failed)}. Estimated ${ago(new Date(data.capturedAt).toISOString(), now)}.`;
}
