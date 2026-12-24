// The hb ui Overview (DH-1284), the page's landing view for one project (`/p/<key>/overview`) or All projects
// (`/overview`): what needs a person, a summary row per project (DH-1737: on a project's page, its task count per open
// stage), what runs now and what was done in the last 24 hours.
// Needs you and Done come from the `hb task report` read the page makes at start, titled from the kept task list; Running
// now from Archon's run list (DH-1469, no console needed) with a console's live step detail, as the Workflows view reads
// them. It shows no question text and offers no action: decisions are made in chat. DH-1603: Quality and cost (the 7-day
// rate and cost and the six-week trend of DH-1438) is read only on `?quality=1`, from the Metrics view's kept reads.
import fs from 'node:fs';
import path from 'node:path';
import { stepCause } from '../components/backlog/lib/continuation.mjs';
import { errorView, listArgs } from './ui-backlog.mjs';
import { readPreview } from './clean-preview.mjs';
import { ALL_RUNS, ago, MONTHS, badge, chip, dash, escapeHtml as esc, howLink, label, problems, repeatsBacklog, sign, table, taskLink } from './ui-components.mjs';
import { duration } from './ui-flow.mjs';
import { overviewHeadline, overviewTrend } from './ui-metrics.mjs';
import { hasOpenLanding, runLabel } from './ui-own-runs.mjs';
import { fromMemory } from './ui-reads.mjs';
import { stageStrip } from './ui-stage-strip.mjs';
import { flowFacts, ledgerHistory, pileUp } from './flow-pace.mjs';
import { flowRow } from './ui-overview-flow.mjs';
import { taskIdInRun } from './task-launch.mjs';
import { runRecordReader } from './runs.mjs';
import { overviewMedia } from './ui-media.mjs';
import { mediaIcons } from './ui-media-icons.mjs';
import { FOLD_AT, RUN_HEADERS, idTitle, runCells, runList, workflowLink as runLink } from './ui-run-row.mjs';
import { SYSTEMS, reports } from './ui-run-sources.mjs';
import { LIMITS, NO_CODEBASE, activeRows, readActive, readJournal, runHref } from './ui-workflows.mjs';
import { TRACK_SCRIPT, TRACK_STYLE, aboutSentence, definitionsOf, drawnSteps, laneRow, trackRow } from './ui-overview-tracks.mjs';

// The report's Needs you kinds as one short action line.
const ACTIONS = { Acceptance: 'Accept result', Decision: 'Answer groom question', 'PO approval': 'Approve READY' };

// DH-1388: each table scrolls sideways in its own box, as the Workflows table does (DH-1372), never the page. The summary
// never needs to: at phone width each row is a four-column grid under its project's name (OVERVIEW_STYLE).
const scroll = (html) => `<div class="ov-scroll">${html}</div>`;

// DH-1683: a card waiting for a person pulses once when the page opens (the shared attention sign of DH-1682).
// DH-1687: every item of the live Overview carries a unique data-key.
const keyOf = (...parts) => ` data-key="${esc(parts.join(':'))}"`;
const needsCard = (p, item, titles, media) => `<li class="ov-card attention"${keyOf('need', p.key, item.id, item.outcome ?? '')}>${chip(p.name, 'ov-tag')}${taskLink(p.key, item.id)}<span class="ov-title">${esc(titles.get(item.id) ?? '')}${mediaIcons(media.task(item.id))}</span><span class="ov-action">${esc(ACTIONS[item.outcome] ?? item.outcome)}</span></li>`;

// One project's runs in progress as rows (a paused one marked), or the reason a source could not say. DH-1469: the rows
// come from Archon's run list, so no console started (DH-1373) is no note; a console adds its live step detail.
// DH-2876: nor is an older console this page does not read, once the list was read: the rows are all there, and Help says
// what is missing.
// DH-1603: a paused run is counted apart from the running, pending and queued ones.
async function running(p, ctx) {
  const journal = readJournal(p.dir);
  const { live, own, active, drawnById } = await readActive(p, ctx, journal);
  const notes = [...(own.error ? [`${p.name}: Archon's run list is unavailable (${own.error})`] : []),
    ...(live.legacy ? (own.error ? [`${p.name}: the console is a 0.14.0 console, which this page does not read`] : [])
      : live.unavailable.filter((u) => !u.idle && u.reason !== NO_CODEBASE).map((u) => `${p.name}: ${u.source} is unavailable (${u.reason})`))];
  // DH-1683, DH-1766: each row carries its start and its workflow's usual time (activeRows), as the Workflows list draws it.
  const listed = activeRows(p, ctx, active, drawnById, journal);
  const pausedCount = listed.filter((r) => r.verdict === 'paused').length;
  return { listed, active, drawnById, journal, notes, ageMs: own.ageMs, unknown: Boolean(own.error), running: listed.length - pausedCount, paused: pausedCount };
}

// DH-1679: Done, last 24 hours lists its tasks in these columns; a title wraps in its cell, and DH-1836: an Elapsed
// duration stays on one line (OVERVIEW_STYLE). DH-1766: Running now draws the shared run row (src/ui-run-row.mjs) with the
// task's title beside Task. DH-2876: Done leads with the time it is sorted by, and Elapsed runs from Started to Finished.
const COLUMNS = ['Finished', 'Task', 'Title', 'Workflow', 'Step', 'Started', 'Elapsed'];
const RUNNING_COLUMNS = ['Task', 'Title', ...RUN_HEADERS.slice(1)];
const two = (n) => String(n).padStart(2, '0');
// DH-1694: a time in the machine's time zone, as `8 Dec 21:53`; hovering shows the full date, time and zone. DH-2876: its
// column's `name` stands before it on a phone, which draws no headers.
function timeCell(name, ms, why, cls = '') {
  const td = `<td${cls && ` class="${cls}"`}>`;
  if (!Number.isFinite(ms)) return `${td}${dash(why)}</td>`;
  const d = new Date(ms);
  const day = `${d.getDate()} ${MONTHS[d.getMonth()]}`, time = `${two(d.getHours())}:${two(d.getMinutes())}`;
  const zone = new Intl.DateTimeFormat('en-GB', { timeZoneName: 'short' }).formatToParts(d).find((x) => x.type === 'timeZoneName')?.value ?? '';
  return `${td}<span class="ov-label">${name} </span><time datetime="${d.toISOString()}" title="${esc(`${day} ${d.getFullYear()}, ${time}:${two(d.getSeconds())} ${zone}`.trim())}">${day} ${time}</time></td>`;
}
// DH-1837: Task and Title are a run list's lead cells, its first line on a phone; the workflow reads its short name.
const titleCell = (titles, id, kinds) => `<td class="ov-title run-lead">${esc(id ? titles.get(id) ?? '' : '')}${mediaIcons(kinds)}</td>`;
const workflowLink = (p, run, workflow) => runLink(runHref(p, run), workflow, idTitle(run));

// The shared run row with the task's title after its Task cell; DH-1687: each row carries its unique data-key. DH-1779: a
// run with no task is titled by its workflow's about, and its step track follows its row. DH-2643: here and in the two lists
// below, `tag` is the project's label on All projects, beside the task or under it in a narrow column ('' on a project's page).
function runRows(p, { listed, active, drawnById }, titles, now, media, tag, ctx) {
  // DH-2876: the newest runs' step states come from the Overview's own background reading where no console draws them.
  const states = (r, i) => (i < (ctx.limits ?? LIMITS).drawn && !drawnSteps(drawnById.get(r.run)) ? ctx.stepStates?.(p, r.run) : null);
  const definition = definitionsOf(p.dir);
  return listed.map((r, i) => {
    const [task, ...rest] = runCells(p, r, now);
    const title = r.task ? titleCell(titles, r.task, i < FOLD_AT && media.run(r.run)) : `<td class="ov-title run-lead">${esc(aboutSentence(definition(r.workflow)))}</td>`;
    return `<tr${keyOf('run', p.key, r.run)}>${task.replace(/<\/td>$/, (end) => tag + end)}${title}${rest.join('')}</tr>${trackRow(p.key, active[i], drawnById.get(r.run), definition(r.workflow), RUNNING_COLUMNS.length, states(r, i))}`;
  });
}

// The page's kept task list (the Backlog's start read): its tasks, or the error of a failed read. Every page reads it, for
// its stage strips (DH-1737, DH-2220: All projects draws one per project).
async function tasksOf(p, read, attempts) {
  try {
    const args = attempts.some(a => a.task) ? ['list', '--all', '--ref', p.ledger, '--no-fetch'] : listArgs(p);
    const list = await fromMemory(p, read, [args]);
    return { tasks: list(args).tasks ?? [] };
  } catch (e) {
    return { tasks: [], error: e?.message ?? String(e) };
  }
}

// DH-1737, DH-1886: a project's tasks per open stage, the shared stage strip; an unreadable list is missing, never 0.
const stageRow = (p, list, flow) => `<section class="panel ov-stages">${stageStrip(p.key, list, flow.pile)}</section>`;
// DH-2220: All projects' Tasks per stage panel, one compact row per project: its name, linking its own Overview, and its
// strip, a failed list read named there. DH-2876: `history(p)` is what a background reading last said of the project's
// ledger, so a pile-up mark comes with the refresh after it and the page never waits.
function stagesPanel(rows, { history, now }) {
  const pileOf = (p, list) => {
    const past = list.error ? null : history?.(p);
    return past ? pileUp(past, list.tasks, new Date(now).toISOString()) : null;
  };
  return `<section class="panel ov-stages"><h2>Tasks per stage</h2>${rows.map(([p, list]) => `<div class="ov-stage-row"><h3><a class="ov-stages-project" href="/p/${encodeURIComponent(p.key)}/overview">${esc(p.name)}</a></h3>${stageStrip(p.key, list, pileOf(p, list), { compact: true })}</div>`).join('')}</section>`;
}

// DH-1760: a project's flow, hb brief's flow facts (DH-1757), from one kept history read of the page's ledger revision and
// the kept task list, which holds every open stage; one line saying why when either cannot be read. `pile` is the stage
// strip's pile-up from the same rows (DH-2196).
async function flowOf(p, read, list, now) {
  try {
    if (list.error) throw new Error(list.error);
    const rows = (await read(p, ledgerHistory(p))).history ?? [];
    const at = new Date(now).toISOString();
    return { ...flowFacts(rows, list.tasks, at), pile: pileUp(rows, list.tasks, at) };
  } catch (e) {
    return { unavailable: String(e?.message ?? e ?? 'unknown error').split('\n')[0] };
  }
}

const BUILD = 'hornbook-task';

// DH-1679: each done task's newest build run and its first build's start, from the run journal's verdict rows (newest
// first) and their run records. Only the done tasks' build runs have their records read.
function builds(p, journal) {
  const ids = new Set((p.done ?? []).map((d) => d.id));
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

// Each done task as { at, html }: when it was accepted, by which the page sorts the rows of every project (DH-2876).
function doneRows(p, titles, journal, media, tag) {
  const found = builds(p, journal);
  return (p.done ?? []).map((d) => {
    const b = found.get(d.id);
    const at = Date.parse(d.at), start = b?.start ?? null;
    const elapsed = start !== null && Number.isFinite(at) ? duration(at - start) : null;
    return { at, html: `<tr${keyOf('done', p.key, d.id)}>${timeCell('Finished', at, 'the ledger holds no time of the acceptance', 'run-lead ov-finished')}<td class="run-lead">${taskLink(p.key, d.id)}${tag}</td>${titleCell(titles, d.id, media.task(d.id))}<td>${b ? workflowLink(p, b.run, b.workflow) : dash('the run journal records no build run of this task')}</td><td>${esc(d.outcome ?? 'accepted')}</td>${timeCell('Started', start ?? NaN, b ? 'no run record of its builds holds a start' : 'the run journal records no build run of this task')}<td class="ov-nowrap">${elapsed ?? dash('the run journal holds no build start before the acceptance')}</td></tr>` };
  });
}

// DH-1695: the attempts that ended without success in the 24 hours before `now`, newest first, from the run journal's
// verdict rows (any workflow) and their run records: the step that failed, the run's start and one reason (attemptReason).
const DAY = 86400000;
const UNSUCCESSFUL = new Set(['failed', 'blocked', 'interrupted']);
const FAILED_COLUMNS = ['Task', 'Title', 'Workflow', 'Step', 'Started', 'Reason'];
const firstText = (list) => (Array.isArray(list) ? list.find((x) => typeof x === 'string' && x.trim()) : undefined);
function coordinatorItem(dir, artifacts) {
  if (typeof artifacts !== 'string') return undefined;
  try { return firstText(JSON.parse(fs.readFileSync(path.resolve(dir, artifacts, 'implement-stop.json'), 'utf8')).coordinatorItems); } catch { return undefined; }
}
function reviewDefect(dir, artifacts) {
  if (typeof artifacts !== 'string') return;
  try {
    const reviews = path.resolve(dir, artifacts, 'reviews');
    if (!fs.lstatSync(reviews).isDirectory()) return;
    const last = fs.readdirSync(reviews).filter(name => /^\d+\.json$/.test(name))
      .sort((a, b) => parseInt(a, 10) - parseInt(b, 10)).at(-1);
    if (!last) return;
    const file = path.join(reviews, last);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > 1 << 20) return;
    const { findings } = JSON.parse(fs.readFileSync(file, 'utf8'));
    return findings.find(f => f?.severity === 'blocker' && typeof f.text === 'string' && f.text.trim())?.text.trim();
  } catch { return undefined; }
}

// The flattened log can start inside a passed test name or its duration.
function passedOnly(text) {
  const lines = text.trim().replace(/^[^✔\r\n]*?\dms\)\s*(?=✔)/, '').split(/\r?\n/);
  return lines.every(line => /^\s*✔/.test(line)) && !/[✖✗]|\bFAIL\b/.test(text);
}

// DH-1935: the cause the run recorded, not the final gate's summary; for a merge hb refused, its own reason (DH-2743): a first problem that is no gate summary (hb puts
// provider refusals and conflict hand-offs first), the outside stop, the failed check, the Step column's own error, a
// later problem, the coordinator item, the gate summary; a cancelled run says so.
const GATE_SUMMARY = /^gate \S+ is \S+$/;
function attemptReason(record, row, step, dir, cancelledBy) {
  const problems = Array.isArray(record?.problems) ? record.problems.filter((x) => typeof x === 'string' && x.trim()) : [];
  const told = (x) => (typeof x === 'string' && x.trim() ? x.trim() : null);
  const cause = told(row.cause) ?? told(record?.cause), signal = told(row.signal) ?? told(record?.signal), by = told(row.by);
  if (cancelledBy) return { text: cause || signal || 'hb run --cancel' };
  if (row.refusal) return { text: row.refusal.reason };
  const outside = row.verdict === 'interrupted' && (cause || signal || by)
    ? `stopped from outside${signal ? ` (${signal})` : ''}${cause ? `: ${cause}` : ''}${by ? `, recorded by ${by}` : ''}` : null;
  const check = firstText(record?.failedChecks?.filter?.((x) => !/evidence unavailable/.test(x)));
  const error = told(stepCause(record?.nodeErrors?.[step]));
  const stepError = error && error !== 'no diagnostic output' ? error : null;
  const passed = stepError && passedOnly(stepError);
  const reason = (GATE_SUMMARY.test(problems[0]?.trim()) ? null : problems[0]) ?? outside ?? check
    ?? (passed ? null : stepError) ?? problems.find((x) => !GATE_SUMMARY.test(x.trim()))
    ?? coordinatorItem(dir, row.artifacts) ?? problems[0] ?? stepError;
  const cancelled = record?.status === 'cancelled';
  if (!reason) return cancelled ? { text: 'Run cancelled' } : null;
  const text = cancelled ? `${reason.trim()} (run cancelled)` : reason.trim();
  if (cancelled && /^worktree .+ is gone; surfaces not verified$/i.test(reason.trim())) {
    return { text, summary: 'Run cancelled' };
  }
  if (/review \d+: changes\b|stopped by review/i.test(reason)) {
    const defect = reviewDefect(dir, row.artifacts);
    if (defect) return { text: `${text}\n${defect}`, summary: `Review found a defect: ${defect}` };
  }
  if (passed && reason !== stepError) return { text: `${text}\n${stepError}`, summary: text };
  return { text };
}
function failedAttempts(p, { journal, listed, active }, now) {
  const inWindow = (at) => at > now - DAY && at <= now;
  const failures = journal.verdicts.filter((v) => UNSUCCESSFUL.has(v.verdict) && inWindow(Date.parse(v.at)));
  if (!failures.length) return [];
  const readRecord = runRecordReader(p.dir);
  const launchTask = (launch) => launch?.task ?? launch?.deliveryLaunch?.task;
  const recordedTask = (record) => record?.provenance?.criteriaSnapshot?.id ?? taskIdInRun(record?.provenance?.task);
  const latest = new Map();
  function remember(task, workflow, run, at, label) {
    if (!task || !workflow || !inWindow(at)) return;
    const key = `${task}:${workflow}`;
    if (!latest.has(key) || latest.get(key).at < at) latest.set(key, { run, at, label });
  }
  for (const v of journal.verdicts) {
    if (v.verdict !== 'passed' || !inWindow(Date.parse(v.at))) continue;
    const launch = journal.launches.get(v.run);
    const task = launchTask(launch), workflow = launch?.workflow ?? v.workflow;
    const record = task && workflow ? null : readRecord(v.artifacts).record;
    remember(task ?? recordedTask(record), workflow ?? record?.workflow, v.run, Date.parse(v.at), 'Passed later');
  }
  for (const [i, r] of listed.entries()) {
    if (r.verdict !== 'running') continue;
    const launch = journal.launches.get(r.run);
    const task = launchTask(launch) ?? r.task ?? taskIdInRun(active[i].user_message);
    remember(task, r.workflow ?? launch?.workflow, r.run, r.started, 'Running now');
  }
  return failures.map((v) => {
    const record = readRecord(v.artifacts).record;
    const nodes = record?.nodes && typeof record.nodes === 'object' ? Object.entries(record.nodes) : [];
    const step = (nodes.find(([, state]) => state === 'failed') ?? nodes.find(([, state]) => state === 'stopped'))?.[0] ?? null;
    const launch = journal.launches.get(v.run);
    const task = launchTask(launch) ?? recordedTask(record), workflow = launch?.workflow ?? record?.workflow ?? v.workflow ?? null;
    const next = latest.get(`${task}:${workflow}`);
    const failedAt = Date.parse(v.at);
    const done = task && p.done?.some(d => d.id === task && Date.parse(d.at) > failedAt);
    // A run a spend limit stopped (`stopped`) failed; a recorded cancel, its caller named or not, was on purpose.
    const cancelledBy = !v.stopped && typeof v.cancelledBy === 'string' && v.cancelledBy.trim();
    const later = cancelledBy ? { cancelledBy } : next?.at > failedAt ? next : done ? { done: true } : null;
    const waiting = (p.needsYou ?? []).find((item) => item.id === task) ?? (p.agentQueue ?? []).find((item) => item.id === task);
    return {
      run: v.run, verdict: v.verdict, task, workflow, later, waitsOn: waiting?.waitsOn,
      step, started: Date.parse(record?.startedAt),
      reason: attemptReason(record, v, step, p.dir, cancelledBy),
    };
  });
}

// A reason as one line, cut at a word near 120 characters; a longer or multi-line one opens in full on a click.
function reasonCell(reason) {
  if (!reason) return '<td class="ov-reason">no reason recorded</td>';
  const { text, summary = text } = reason;
  const compact = summary.replace(/(^|[\s("'=])((?:[A-Za-z]:)?[\\/]?(?:[\w.@~-]+[\\/])+)([^\s/\\]+)/g,
    (match, space, dir, name) => /^(?:[A-Za-z]:|\.{1,2}|~)?[\\/]/.test(dir) || /\.\w+/.test(name) ? space + name : match);
  const lead = text.length <= 120 ? compact : compact.replace(/^check .+? failed \(log: .+?\): (?=failing test:)/i, '');
  const line = lead.split(/\r?\n|(?<=failed);\s/i, 1)[0];
  const prefix = line.split(/\s+run: checks?\b/i, 1)[0];
  const first = /^gate failed:$/i.test(prefix) ? text.match(/\bFAIL [^\r\n]+/)?.[0] ?? line : prefix;
  if (first === text && text.length <= 120) return `<td class="ov-reason">${esc(text)}</td>`;
  const cut = first.length <= 120 ? first : first.slice(0, 120).replace(/\s+\S*$/, '');
  return `<td class="ov-reason"><details><summary>${esc(cut)}…</summary><div class="ov-reason-full">${esc(text)}</div></details></td>`;
}

function attemptState(p, a) {
  if (a.later?.cancelledBy) return esc(a.later.cancelledBy);
  if (a.later?.done || a.later?.closed) return `<a href="/p/${encodeURIComponent(p.key)}/task/${encodeURIComponent(a.task)}">Task ${a.later.closed ? 'closed' : 'done'}</a>`;
  if (a.later) return `<a href="${runHref(p, a.later.run)}">${a.later.label}</a>`;
  return `<strong>Open</strong>${a.waitsOn ? ` · ${esc(a.waitsOn)}` : ''}`;
}

const failedRows = (p, attempts, titles, media, tag) => attempts.map((a, i) => `<tr class="ov-failed"${a.later ? ' data-settled' : ''}${keyOf('failed', p.key, a.run)}><td class="run-lead">${a.task ? taskLink(p.key, a.task) : 'none recorded'}${tag}</td>${titleCell(titles, a.task, i < FOLD_AT && media.run(a.run))}<td class="ov-outcome"><span class="ov-nowrap">${workflowLink(p, a.run, a.workflow)} ${a.later?.cancelledBy ? sign('stopped', 'Stopped on purpose') : sign(a.verdict)}</span> · ${attemptState(p, a)}</td><td>${a.step ? esc(a.step) : dash('the run record names no failed step')}</td>${timeCell('Started', a.started, 'the run record holds no start')}${reasonCell(a.reason)}</tr>`);

// DH-1470: a read in progress keeps the place of what it will show, so the page does not jump when it lands.
const WAIT = '<span class="ov-value ov-wait" aria-busy="true">Loading…</span>';
const TREND_WAIT = '<div class="ov-trend-wait ov-wait" aria-busy="true">Loading…</div>';

// DH-1523: a figure whose value cannot be read, as the 7-day report's missing rate and cost draw it.
const MISSING = '<span class="gap">missing</span>';

// DH-2637: what a connected report (src/ui-run-sources.mjs) says of its project, linking its rows on Runs on all systems.
const PROBLEMS = { missing: 'The report is missing or cannot be used.', outdated: 'The last report is more than three minutes old.' };
function sourceFigure({ machine, system, project, problem, running: count, ageMs }, where) {
  const text = problem ? `${where ? `${where} report` : 'Report'} ${problem}` : where ? `${count}\u00a0on ${where}` : runLabel(count);
  const link = `<a href="${esc(`${ALL_RUNS.href}?${new URLSearchParams({ machine, system, project })}`)}" title="${esc(PROBLEMS[problem] ?? `Reported by ${machine}`)}">${esc(text)}</a>`;
  return problem ? link : `${link} <span class="ov-fresh ov-nowrap">${Math.floor(ageMs / 1000)} s ago</span>`;
}
// The figures a listed project's Running cell, and its own Overview (DH-2876), add; a machine is named only where two
// report the same system.
const otherRuns = (p, sources) => sources.filter((s) => !s.own && reports(s, p)).map((s, i, mine) => ` · ${sourceFigure(s,
  mine.filter((o) => o.system === s.system).length > 1 ? `${SYSTEMS[s.system]} (${s.machine})` : SYSTEMS[s.system])}`).join('');
// The row of a connected project that is not listed; the report tells only its runs.
function sourceRow(s) {
  const none = `<td class="ov-num">${dash('the connected report does not tell it')}</td>`;
  return `<tr${keyOf('source', s.machine, s.system, s.project)}><td><strong>${esc(s.project)}</strong> <span class="ov-none">${SYSTEMS[s.system]} · ${esc(s.machine)}</span></td>${none}<td class="ov-num">${sourceFigure(s)}</td>${none}${none}</tr>`;
}

// DH-1603: one project's summary row, each value linking the view behind it; an unreadable run list is missing, never 0.
function summaryRow(p, run, sources) {
  const view = (name) => `/p/${encodeURIComponent(p.key)}/${name}`;
  const cell = (href, value, more = '') => `<td class="ov-num"><a href="${href}">${value}</a>${more}</td>`;
  const runs = (n) => (run.unknown ? MISSING : n);
  const label = runLabel(runs(run.running));
  const count = run.unknown ? label : `<span class="ov-nowrap">${label}</span>`;
  const activity = hasOpenLanding(p)
    ? `${count} · <span class="ov-nowrap">1 landing</span>`
    : label;
  return `<tr${keyOf('project', p.key)}><td><a class="ov-project" href="${view('overview')}">${esc(p.name)}</a></td>${cell(view('tasks'), new Set((p.needsYou ?? []).map((i) => i.id)).size)}${cell(view('workflows'), activity, otherRuns(p, sources))}${cell(view('workflows'), runs(run.paused))}${cell(`${view('overview')}#done`, p.done?.length ?? 0)}</tr>`;
}

// DH-2876: what Running now says above a project's own rows when another system or an older console leaves them short of the
// whole: the runs here, as the project table counts them, and `others`, that table's figures of the other systems. The rows
// alone say it otherwise. `idle`: nothing runs here, which the line it joins says already.
function countsLine(p, run, others, legacy, idle) {
  if (!others && !legacy) return '';
  const here = run.unknown || idle ? '' : `${runLabel(run.running)}${hasOpenLanding(p) ? ' · 1 landing' : ''}${run.paused ? ` · ${run.paused} paused` : ''}`;
  return here ? here + others : others.replace(/^ · /, '');
}

// DH-2876: the heading's counts after the finished tasks: the failed attempts with those still open first, in red, and
// apart from them, quiet, the runs somebody stopped on purpose. The open ones are part of the failed ones.
function endedBadges(failed, open, stopped) {
  const title = failed === 1 ? `The failed attempt is ${open ? 'still open' : 'settled'}` : `${open} of the ${failed} failed attempts are still open`;
  return [failed && `<span class="badge ov-failed-badge" title="${title}">${open} open · ${failed} failed</span>`, stopped && `<span class="badge ov-stopped-badge">${stopped} stopped on purpose</span>`].filter(Boolean).join('<span class="sr-only"> ·</span> ');
}

// DH-1470: an empty panel is its heading and one line beside it.
const oneLine = (title, how, text) => `<div class="ov-line"><h2>${title}</h2>${how}<span class="ov-none">${text}</span></div>`;

// One project's trend block; a pending or failed read leaves a note and a gap, and never holds the page.
function trendBlock(p, metrics, ctx, signal) {
  const t = overviewTrend(p, metrics, ctx.now, signal);
  const head = `<h4>${esc(p.name)}</h4>`;
  if (t.line) return `<div class="ov-trend">${head}${t.line}${t.pending ? TREND_WAIT : ''}</div>`;
  const figures = t.figures.map((f) => `<div class="ov-trend-figure">${label(f.label)}${f.html}</div>`).join('');
  return `<div class="ov-trend">${head}<p class="ov-trend-cohort">${esc(t.title)}</p>${t.pending ? TREND_WAIT : figures ? `<div class="ov-trend-figures">${figures}</div>` : ''}${t.note}</div>`;
}

// DH-1603: Quality and cost, closed unless the request asks `?quality=1`; closed, it reads nothing (DH-1571). Open, each
// project's 7-day first-pass rate and cost per task (read before the trend, which drops a failed read once it has named
// it), then its six-week trend.
function quality(readable, open, how, metrics, ctx, signal, self) {
  const title = `<h2>Quality and cost</h2>${how('quality-and-cost')}`;
  if (!open) return `<section class="panel ov-quality" id="quality"><div class="ov-line">${title}<a class="ov-open" href="${self}?quality=1#quality">Show the 7-day rate and cost and the six-week trend</a></div></section>`;
  const rows = readable.map((p) => {
    const h = overviewHeadline(p, metrics, ctx.now, signal);
    const value = (v, name) => {
      const content = h.pending ? WAIT : v === MISSING ? `<span class="gap">${h.noBuilds ? 'No builds' : 'Cannot read'}</span>`
        : `<a href="/p/${encodeURIComponent(p.key)}/metrics" aria-label="${esc(p.name)}, ${name}, last 7 days, ${esc(v)}">${v}</a>`;
      return `<td class="ov-num">${content}</td>`;
    };
    return `<tr><td>${esc(p.name)}</td>${value(h.rate, 'First-pass build rate')}${value(h.cost, 'Cost per task')}</tr>`;
  }).join('');
  const rates = scroll(table('ov-table ov-quality-table', ['Project', 'First-pass, 7 days', 'Per task, 7 days'], rows));
  return `<section class="panel ov-quality" id="quality">${title}${rates}<h3>Trend, last six weeks</h3>${readable.map((p) => trendBlock(p, metrics, ctx, signal)).join('')}</section>`;
}

async function cleanupPanel(project, now) {
  const data = await readPreview(project.dir, now);
  const history = data ? `Saved ${ago(new Date(data.capturedAt).toISOString(), now)}. ` +
    ['successful', 'failed'].map(name => {
      const group = data.estimates[name];
      return `${name}: ${group.count} worktrees (${group.bytes} bytes)`;
    }).join(' · ') : 'Estimate unavailable.';
  return `<section class="panel ov-clean"><h2>Worktree space</h2><p>${history}</p>
    <p>Refresh the estimate in a terminal with <code>hb clean --completed-worktrees-only --save-preview</code>.</p></section>`;
}

async function overviewView(projects, ctx, all, read, metrics, signal, query) {
  const readable = projects.filter((p) => !p.error);
  const unread = projects.filter((p) => p.error).map((p) => `${p.name} cannot be read (${p.error})`);
  const runs = await Promise.all(readable.map((p) => running(p, ctx)));
  const attempts = readable.map((p, i) => failedAttempts(p, runs[i], ctx.now));
  const lists = await Promise.all(readable.map((p, i) => tasksOf(p, read, attempts[i])));
  for (const [i, failed] of attempts.entries()) {
    if (!failed.length) continue;
    const stages = new Map(lists[i].tasks.map(t => [t.id, t.stage]));
    for (const a of failed) {
      if (a.later) continue;
      const stage = stages.get(a.task);
      if (stage === 'CLOSED') a.later = { closed: true };
      if (stage === 'DONE') a.later = { done: true };
    }
  }
  const titles = lists.map((l) => new Map(l.tasks.map((t) => [t.id, t.title])));
  const flows = all ? [] : await Promise.all(readable.map((p, i) => flowOf(p, read, lists[i], ctx.now)));
  const media = readable.map((p, i) => overviewMedia(p, runs[i].journal));
  const tagOf = (p) => (all ? ` ${chip(p.name, 'ov-tag')}` : '');
  const active = readable.flatMap((p, i) => runRows(p, runs[i], titles[i], ctx.now, media[i], tagOf(p), ctx));
  // DH-1779: each project's open lane as its own row; an unreadable lane state is a note.
  const lanes = readable.map((p) => laneRow(p, RUNNING_COLUMNS.length, all, ctx.now));
  const rowsNow = [...active, ...lanes.map((l) => l.row).filter(Boolean)];
  // DH-1653: a backlog an earlier checkout reads adds no cards or Done rows; the earlier checkout's stand.
  const once = (p) => !repeatsBacklog(p, readable);
  const newest = (at) => (Number.isFinite(at) ? at : -Infinity);
  const done = readable.flatMap((p, i) => (once(p) ? doneRows(p, titles[i], runs[i].journal, media[i], tagOf(p)) : []))
    .sort((a, b) => newest(b.at) - newest(a.at) || 0).map((d) => d.html);
  const open = attempts.flat().filter((a) => !a.later).length;
  const stopped = attempts.flat().filter((a) => a.later?.cancelledBy).length;
  const failed = readable.flatMap((p, i) => failedRows(p, attempts[i], titles[i], media[i], tagOf(p)));
  const needs = readable.flatMap((p, i) => (once(p) ? (p.needsYou ?? []).map((item) => needsCard(p, item, titles[i], media[i])) : []));
  // All projects links the manual through the first named project's address, as its idle line does.
  const how = (anchor) => howLink(projects[0].key, 'overview', anchor);
  // DH-2637: undefined without connected reports, null when their list cannot be used.
  const connected = ctx.sources?.();
  const sources = connected ?? [];
  const others = all ? '' : otherRuns(readable[0], sources);
  // With reports connected, an idle dashboard speaks only for itself.
  const here = (all ? sources.length : others) ? ' here' : '';
  const noReports = connected === null ? '<p class="ov-none">Connected reports unavailable. Check HB_UI_SOURCES.</p>' : '';
  const elsewhere = sources.filter((s) => !readable.some((p) => reports(s, p))).map(sourceRow).join('');
  const summary = `<section class="panel ov-projects">${scroll(table('ov-table ov-summary', ['Project', 'Waiting on you', 'Running', 'Paused', 'Done, last 24 h'], readable.map((p, i) => summaryRow(p, runs[i], sources)).join('') + elsewhere))}${noReports}${connected === undefined ? '' : `<p class="ov-none"><a href="${ALL_RUNS.href}">${ALL_RUNS.title}</a> lists the runs of every connected report.</p>`}</section>`;
  const notes = [...runs.flatMap((r) => r.notes), ...lanes.flatMap((l) => (l.note ? [l.note] : []))];
  const ages = runs.flatMap((r, i) => r.ageMs == null ? [] : [
    `${all ? esc(readable[i].name) + ': ' : ''}Run list read ${Math.floor(r.ageMs / 1000)} s ago`,
  ]);
  const age = ages.join(' · ');
  const idle = !rowsNow.length && !notes.length;
  // DH-1887: with nothing waiting and nothing running, one line in Needs you's place says both, holding both anchors.
  // Beside an older console the panel stays: its Help link explains the live detail this page cannot show (DH-2876).
  const quiet = !needs.length && idle && !age && !ctx.legacy;
  const counts = all ? '' : countsLine(readable[0], runs[0], others, ctx.legacy, idle);
  const partial = unread.length || notes.length || age || lists.some(l => l.error)
    || runs.some(({ journal }) => journal.error || journal.unreadable);
  const shortcut = open ? `<a class="ov-attempts" data-key="open-attempts" href="#failed-attempts">${open} open failed attempt${open === 1 ? '' : 's'} in the last 24 hours${partial ? ' (available rows only)' : ''}</a>` : '';
  const needsHtml = quiet ? `<div class="ov-line" id="running-now"><h2>${open ? 'No decisions waiting and' : 'Nothing needs you and'} nothing is running${here}.</h2>${how('needs-you')}${counts ? `<span class="ov-none">${counts}</span>` : ''}</div>${all ? '' : noReports}`
    : needs.length ? `<h2>Needs you</h2>${how('needs-you')}<ul class="ov-cards">${needs.join('')}</ul>` : oneLine('Needs you', how('needs-you'), 'Nothing needs you.');
  // DH-1687: the whole Overview is its live part. DH-2182: a project's own Overview names its pump first, once read.
  const pump = all ? null : ctx.pump?.();
  return `<div data-live="overview"><h1>Overview</h1>${how('overview')}
${pump ? `<p class="ov-pump">${esc(pump)}</p>` : ''}${shortcut}${problems(unread)}<section class="panel ov-needs" id="needs-you">${needsHtml}</section>
${all ? summary : readable.map((p, i) => stageRow(p, lists[i], flows[i]) + flowRow(flows[i])).join('')}
${quiet ? '' : `<section class="panel ov-running" id="running-now">${rowsNow.length || notes.length ? `<h2>Running now</h2>${how('running-now')}${counts ? `<p class="ov-none">${counts}</p>` : ''}${age ? `<p class="ov-none">${age}</p>` : ''}${problems(notes)}${rowsNow.length ? runList('ov-table', RUNNING_COLUMNS, rowsNow, { box: 'ov-scroll', key: 'fold:running', limit: Infinity }) : ''}`
    : oneLine('Running now', how('running-now'), `Nothing running${here}.${counts ? ` ${counts}` : ''}${age ? ` ${age}` : ''}`)}${all ? '' : noReports}</section>`}
${all ? stagesPanel(readable.flatMap((p, i) => (once(p) ? [[p, lists[i]]] : [])), ctx) : ''}
<section class="panel ov-done" id="done"><h2>Done, last 24 hours ${[badge(done.length), endedBadges(failed.length - stopped, open, stopped)].filter(Boolean).join(' ')}</h2>${how('done-last-24-hours')}${done.length ? runList('ov-table', COLUMNS, done, { box: 'ov-scroll', key: 'fold:done' }) : '<p class="empty">Nothing done in the last 24 hours.</p>'}${failed.length ? `<div id="failed-attempts" tabindex="-1"><h3>${failed.length > stopped ? 'Failed attempts' : 'Stopped on purpose'}</h3></div>${runList('ov-table ov-failed-table', FAILED_COLUMNS, failed, { box: 'ov-scroll', key: 'fold:failed' })}` : ''}</section>
${all ? '' : await cleanupPanel(projects[0], ctx.now)}
${quality(readable, query?.get('quality') === '1', how, metrics, ctx, signal, all ? '/overview' : `/p/${encodeURIComponent(projects[0].key)}/overview`)}</div><script id="ov-tips">${TRACK_SCRIPT}</script>`;
}

// DH-1857: Chromatic Motion. Panels are glass; the stage row is the shared stage strip (src/ui-stage-strip.mjs); the
// usual-time bar is the chroma; table headers stay in sentence case (DH-1834). The panels come into focus as they
// scroll in through the shell's shared panel rule (DH-1938).
const OVERVIEW_STYLE = `
.ov-done h3,.ov-quality h3,.ov-stages h3{font-size:var(--text-md);margin:18px 0 8px}
.ov-wait{background:var(--chroma-soft),var(--glass-2);border-radius:var(--radius-sm);opacity:.8}
table.ov-quality-table td.ov-num>:is(a,span){font-family:var(--font-title);font-size:var(--text-lg);font-weight:700;line-height:inherit}
table.ov-table td.ov-num,table.ov-summary th:not(:first-child),table.ov-quality-table th:not(:first-child){text-align:right;font-variant-numeric:tabular-nums}
.ov-clean code{white-space:normal;overflow-wrap:anywhere}
table.ov-table .ov-project{color:inherit;font-weight:var(--weight-strong);text-decoration:none}
table.ov-table .ov-project:hover{color:var(--accent)}
table.ov-table td.ov-num a{color:var(--accent);font-family:var(--font-title);font-size:var(--text-lg);font-weight:700;text-decoration:none}
table.ov-table td.ov-num a:hover{text-decoration:underline}
.ov-stage-row{padding:var(--space-2) 0}
.ov-stage-row+.ov-stage-row{border-top:1px solid var(--glass-line)}
.ov-stage-row h3{margin:0 0 var(--space-1)}
.ov-stage-row .stage-strip{display:grid;grid-template-columns:repeat(auto-fit,minmax(9rem,1fr));gap:var(--space-1)}
.ov-stage-row .stage-strip>li{min-width:0}
@media (min-width:1350px){.ov-stage-row{display:grid;grid-template-columns:10rem 1fr;align-items:center;gap:var(--space-3)}.ov-stage-row h3{margin:0}.ov-stage-row .stage-strip{grid-template-columns:repeat(3,minmax(max-content,6fr)) minmax(max-content,8fr) repeat(2,minmax(max-content,6fr)) minmax(max-content,8fr)}}
.ov-label{display:none}
@media (max-width:760px){.ov-label{display:inline}table.ov-table td.ov-finished{display:block;font-size:var(--text-sm);color:var(--muted)}table.ov-table td.ov-finished:has(>.dash){display:none}table.ov-table td.run-lead.ov-finished+td.run-lead{margin-left:0}}
.ov-stages-project{color:inherit;text-decoration:none;overflow-wrap:anywhere}
.ov-stages-project:hover{color:var(--accent)}
.ov-flow p{margin:0;overflow-wrap:anywhere}
.ov-flow p+p{margin-top:6px}
.ov-flow .ov-bottleneck{color:var(--warn);font-weight:600}
.ov-trend-wait{height:96px;margin:0 0 8px}
.ov-line{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 12px}
.ov-line>h2{margin:0;font-size:var(--text-lg)}
.ov-none{color:var(--muted)}
.ov-running>p.ov-none{margin:0 0 var(--space-2)}
.ov-attempts{display:inline-block;padding:var(--space-2) 0;margin-bottom:var(--space-2);font-weight:var(--weight-strong);text-decoration:underline}
.ov-pump{margin:0 0 12px;color:var(--muted);overflow-wrap:anywhere}
.ov-cards{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:12px}
.ov-card{display:flex;flex-direction:column;align-items:flex-start;gap:4px;padding:12px 14px;background:var(--glass-2);border:1px solid var(--glass-line);border-left:3px solid var(--warn);border-radius:var(--radius);box-shadow:var(--shadow)}
.ov-tag{padding:1px 8px;border-radius:var(--radius-pill);background:var(--chroma-soft);color:var(--text);font-size:var(--text-xs);font-weight:var(--weight-strong)}
table.ov-table td>.ov-tag{display:inline-block}
:is(#running-now,#done) td:has(>.ov-tag){white-space:normal}
@media (min-width:761px){table.ov-table td>.ov-tag{min-width:max-content}}
.ov-card .task-link{text-decoration:none}
.ov-title{overflow-wrap:anywhere}
.ov-title .media-kind{display:inline-flex;vertical-align:middle;margin-left:4px}
.ov-nowrap{white-space:nowrap}
.ov-fresh{color:var(--muted);font-size:var(--text-xs)}
.ov-action{font-size:var(--text-sm);color:var(--muted)}
.ov-usual{display:flex;flex-wrap:wrap;align-items:center;gap:2px 8px;margin-top:4px}
.ov-bar{display:block;flex:1 0 4em;max-width:8em;height:4px;border-radius:var(--radius-pill);background:var(--line);overflow:hidden}
.ov-bar>span{display:block;height:100%;border-radius:inherit;background:var(--chroma)}
.ov-usual.over .ov-bar>span{background:var(--warn)}
.ov-bar+.ov-over{font-size:var(--text-xs);font-weight:var(--weight-strong);color:var(--warn)}
.ov-scroll{overflow-x:auto;max-width:100%}
table.ov-table{width:100%;border-collapse:collapse;font-size:var(--text-md)}
table.ov-table th,table.ov-table td{padding:8px 10px;text-align:left;border-bottom:1px solid var(--glass-line)}
table.ov-table th{padding-top:4px;font-size:var(--text-xs);font-weight:var(--weight-strong);color:var(--muted)}
table.ov-table tbody tr{transition:background-color .2s}
table.ov-table tbody tr:hover{background:var(--glass-2)}
table.ov-table tbody tr:last-child>td{border-bottom:0}
table.ov-table td.ov-title{min-width:9em}
@media (max-width:600px){table.ov-summary,table.ov-summary thead,table.ov-summary tbody{display:block}table.ov-summary tr{display:grid;grid-template-columns:repeat(4,minmax(0,1fr))}table.ov-summary th,table.ov-summary td{padding:6px 4px}table.ov-summary th,table.ov-summary td.ov-num:nth-child(3) a{font-size:var(--text-xs)}table.ov-summary td:nth-child(3){white-space:normal;overflow-wrap:anywhere}table.ov-summary tr>:first-child{grid-column:1/-1;border-bottom:0;padding-bottom:0}}
.badge.ov-failed-badge{background:var(--trouble-bg);color:var(--trouble-text)}
.badge.ov-stopped-badge{background:var(--glass-2);color:var(--muted)}
table.ov-table tr.ov-failed>td:first-child{box-shadow:inset 3px 0 0 var(--trouble)}
@media (max-width:760px){table.ov-table tr.ov-failed{box-shadow:inset 3px 0 0 var(--trouble)}table.ov-table tr.ov-failed>td:first-child{box-shadow:none}}
table.ov-table tr.ov-failed[data-settled],table.ov-table tr.ov-failed[data-settled]>td:first-child{box-shadow:none;color:var(--muted)}
.ov-failed[data-settled] .sign{background:none;color:var(--muted)}
table.ov-table tr.ov-failed td.ov-outcome{white-space:normal;overflow-wrap:anywhere}
table.ov-table td.ov-reason{min-width:14em;overflow-wrap:anywhere}
.ov-reason summary{cursor:pointer}
.ov-reason-full{margin-top:4px;white-space:pre-wrap;color:var(--muted)}
.ov-trend{margin:0 0 14px}
.ov-trend h4{margin:0 0 2px;font-size:var(--text-md)}
.ov-trend-cohort{margin:0 0 8px;font-size:var(--text-sm);color:var(--muted);overflow-wrap:anywhere}
.ov-trend-figures{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin:0 0 8px}
.ov-trend-figure{display:flex;flex-direction:column;gap:2px;min-width:0;padding:10px 12px;background:var(--glass-2);border:1px solid var(--glass-line);border-radius:var(--radius)}
.ov-trend .trend{margin:0;display:flex;flex-direction:column;gap:2px}
.ov-trend .trend-line{width:100%;height:auto;max-height:56px}
.ov-trend .trend-series{fill:none;stroke:var(--accent);stroke-width:2}
.ov-trend .trend-point{fill:var(--accent)}
.ov-trend .trend-release{stroke:var(--warn);stroke-dasharray:2 2}
.ov-trend .trend-finding{font-size:var(--text-xs);color:var(--muted)}
.ov-trend .trend-note{margin:0 0 6px;font-size:var(--text-sm);color:var(--muted)}
${TRACK_STYLE}`;

export const OVERVIEW_VIEW = {
  id: 'overview', label: 'Overview', manual: 'overview', keepOnSwitch: true, style: OVERVIEW_STYLE,
  icon: '<svg class="icon overview" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="1.75" y="1.75" width="5.25" height="5.25" rx="1.2"/><rect x="9" y="1.75" width="5.25" height="5.25" rx="1.2"/><rect x="1.75" y="9" width="5.25" height="5.25" rx="1.2"/><rect x="9" y="9" width="5.25" height="5.25" rx="1.2"/></svg>',
  help: '<strong>Overview</strong> links to the last 24 hours of open failed attempts when any remain. These rows can remain open with no decision waiting and no run active. The page shows the decisions waiting on you, one card each with its project, task, title and action line. Below them, on All projects, one table summarises every project: tasks waiting on you, active runs and open landings in Running, paused runs in Paused and tasks done in the last 24 hours, each value a link to that project\'s own view. Then come the runs in progress, one row of stages per project, and the work done. With reports of your other systems connected, Running also says what runs there and how many seconds ago that was reported, linking Runs on all systems; a connected project that is not listed has its own row, and a report that is missing or more than three minutes old is named instead of a number. A project\'s own Overview says the same of its other systems in Running now, also when nothing runs here. On All projects the Tasks per stage panel follows Running now with one compact row per project: its name, which links that project\'s own Overview, and its tasks at each open stage, IDEA to ACCEPTANCE, each linking its column on that project\'s Tasks board, a zero in quiet grey (missing with the reason when its task list cannot be read; a backlog two checkouts read is drawn once). The stage where work piles up is marked piles up here, hover it for the reason; the mark appears a little after the page opens, once the project\'s history has been read. On a project\'s own Overview the stage strip counts its tasks at each open stage, IDEA to ACCEPTANCE, marks where work piles up (a stage piles up only when its work waits more than about a day), and links each stage to its column on the Tasks board (missing when the task list cannot be read). On phones, stage tiles wrap with closer rows and keep each bar inside its tile. Under it a Flow row says how many tasks started and landed per day over the last 3 days, and how long the tasks from READY to VERIFY take at that pace; a second line names the bottleneck when landing falls behind. On a project\'s own Overview a line under the heading says whether its pump runs, read in the background at most once a minute: running, with economy mode\'s agent pool places or its builds and grooms, and whether it lands; stopped; or unknown, with the reason; All projects has no such line. The top bar links need you to Needs you and the run, landing and paused counts to Running now. When no run list is available, run counts show as missing and known landings stay visible. Running now lists the runs in progress (from Archon\'s run list, with or without a console, a paused one marked) in the same row as the Workflows list: Task, Title, Workflow, State, Step, When (as \'9 min ago\'; hover it for the exact start time) and Elapsed, each panel one line when empty. A workflow shows without its leading hornbook-; hover it for the full name. On a phone each run row reads as two lines: the task and title first, then the other cells, muted and joined by \' · \', a dash-only cell left out. A running build\'s step has a pulsing dot, its Elapsed clock keeps counting, and a thin bar beneath it measures the time against the workflow\'s usual time (hover it for the usual time); past the usual time the bar is amber and says by how much, and a workflow with no usual time yet has no bar. Under each run a track shows its steps in order with their state signs, the line into the running step flowing. A click, tap or Enter on a step opens a bubble with its name, what it does and its state; Escape or a click elsewhere closes it. The newest 5 runs of a project show which steps finished and which were skipped; without a console that is read in the background, so it can follow a little after the page opens. A faded step\'s state is not shown here; the run\'s page shows it. On a phone the track is one short line such as Step 4 of 9: it counts the steps an AI or a person does, not the scripts between them, and review rounds count once they start. An older console (Archon 0.14.0) is not read, so live detail such as a step\'s model can be missing beside it; the runs themselves all show. A run with no task shows what its workflow is for as its Title. An open lane has its own row: its tasks in lane order, its stage, a clock since that stage and a link to its landing page. The Needs you cards pulse once when the page opens. <strong>Done, last 24 hours</strong> lists the tasks accepted in that window, the newest on top: Finished is when the task was accepted, Workflow its last build run, Step how it ended, Started when its first build started, and Elapsed the time from Started to Finished (a dash when the run journal does not hold it), the first 8 shown. On a phone each date has its name before it. The rest fold behind Show N more in the same table, which opens without a reload and stays open as the page updates. Under them come the <strong>failed attempts</strong> of the same 24 hours: every run that ended failed, blocked or interrupted, as Task, Title, Workflow (with how it ended), Step (where it stopped), Started and Reason. The heading counts the open ones first, then all that failed, the open ones among them. A run somebody stopped is no failure: it is counted apart as stopped on purpose, with a grey sign. Open rows name the person or agent listed in Needs you or With agents when known. Stopped on purpose is followed by who cancelled the run and counts as settled. Task done means the task was accepted or finished through its parts. Task closed means it was closed without acceptance. Both link to the task. Passed later and Running now link to the latest retry for the same known task and workflow in that project. Passed later means it passed after the failure. Running now means it started after the failure and is still running. Select the workflow for the original run. The Reason is what stopped the run, not a gate summary: a problem it put first, else who stopped it from outside and why, the failed check, the failed step\'s own error, a later problem or its coordinator item, else "no reason recorded"; the short line skips passed checks, shortens paths and shows the first blocking finding when review stopped the build. Cancellation leads when only a missing worktree was recorded. Select the line for the full details. On a phone the reason comes last. A task accepted in the same window appears in both lists if it had a failed attempt. <strong>Quality and cost</strong> stays closed and reads nothing until you open it: then it shows each project\'s first-pass build rate and cost per task of the last 7 days and its weekly Median lead time and First-pass build rate over six weeks. Each pending figure and trend says Loading… while the page refreshes. Measured figures, including 0% and $0.00, link to Metrics. Screen readers announce the project, measure, period and value. An unavailable figure says Cannot read. A failed weekly read leaves a gap and a note.',
  // `/overview` is All projects: the handler passes every named project; `/p/<key>/overview` is one project.
  route: ({ project, parts, query, ctx, projects, read, metrics, signal }) => {
    if (parts.length === 1 && parts[0] === 'overview') return overviewView(projects, ctx, true, read, metrics, signal, query);
    if (parts[2] !== 'overview' || parts.length !== 3) return null;
    return project.error ? errorView(project, project.error) : overviewView([project], ctx, false, read, metrics, signal, query);
  },
};
