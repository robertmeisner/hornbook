// DH-2275: a landing (an hb lane) as one run of hb ui. Its row among the runs of the Workflows view
// names its tasks and its current step: Merge, Full check, Land, and Release where the pump releases after
// landing (pumpReleaseOn). Its page at /p/<project>/workflows/landing/<lane id> shows the steps in order, the lane and
// its tasks, each with its merge state. Rows read local files only, with no fetch, process or ledger read: the open lane
// (laneState), the closed lanes' records (closedLanes), the project's settings and its activation history. The page alone
// reads each differing patch's history and code findings through the page's warmed `read`.
import { stoodStill } from '../components/backlog/lib/quiet-picture.mjs';
import { dateText, dash, escapeHtml as esc, howLink, panel, signIcon, taskLink } from './ui-components.mjs';
import { checkProgress, phaseTimes } from './lane-progress.mjs';
import { medianMs } from './metrics-flow.mjs';
import { duration } from './ui-numbers.mjs';
import { namesTask } from './ui-run-reason.mjs';
import { runCells, usualBar, workflowLink } from './ui-run-row.mjs';
import { QUIET_ADVICE, brokenFilesOf, closedLanes, failedReasonOf, failedTaskOf, failedTestOf, laneState, quietCheckOf } from './lane.mjs';
import { limitLine } from './rerun-alone.mjs';
import { shortReason } from './failure-reason.mjs';
import { landedTasks } from './metrics-landings.mjs';
import { landingPicture, landingPictureView, landingQuiet } from './ui-landing-picture.mjs';
import { pumpReleaseOn } from './pump.mjs';
import { readActive } from './project.mjs';
import { statePath } from './names.mjs';
import { readJson } from './util.mjs';

export const landingHref = (project, id) => `/p/${encodeURIComponent(project.key)}/workflows/landing/${encodeURIComponent(id)}`;

const when = (at) => (at ? `<time datetime="${esc(at)}">${esc(String(at).replace('T', ' ').slice(0, 16))} UTC</time>` : 'at a time not recorded');
const files = (list) => list.map((f) => `<code>${esc(f)}</code>`).join(' ');

// A node marker: a filled circle with a tick for a clean merge, a ring with a bang for a differing patch or a task left out.
export const MARK = {
  clean: '<svg class="pl-mark" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><circle cx="8" cy="8" r="7" fill="var(--ok)"/><path d="M4.6 8.2 7 10.5l4.4-4.8" fill="none" stroke="var(--panel)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  warn: '<svg class="pl-mark" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><circle cx="8" cy="8" r="6.2" fill="var(--panel)" stroke="var(--warn)" stroke-width="1.6"/><path d="M8 4.6v4.2M8 11.2v.1" stroke="var(--warn)" stroke-width="1.8" stroke-linecap="round"/></svg>',
};

// DH-1979: the open landing's task ids for the menu's Workflows cue (DH-2277), from the lane state (a local file: no
// process, no ledger read); null without an open landing or when its state cannot be read.
export function landingOf(project) {
  try { const state = laneState(project.dir); return state.lane ? state.steps.map((s) => s.task) : null; } catch { return null; }
}

export const recheckArgs = (project, id) => [['history', id], ['findings', id, '--subject', 'code']]
  .map((args) => [...args, '--ref', project.ledger, '--no-fetch']);

export function recheckState(project, step, read) {
  const unknown = 'recheck status unknown';
  try {
    const [historyArgs, findingsArgs] = recheckArgs(project, step.task);
    const rows = read(historyArgs).history.filter((r) => r.type === 'recheck');
    // Older project scripts omit recheck targets.
    if (rows.some((r) => !r.subject || (r.subject === 'code' && !r.head))) return unknown;
    const receipts = new Set(rows.filter((r) => r.subject === 'code' && r.head === step.merge).map((r) => r.receipt));
    if (!receipts.size) return 'land needs its recheck';
    const open = read(findingsArgs).findings.filter((f) => receipts.has(f.receipt)).length;
    return 'recheck recorded' + (open ? `, ${open} open finding${open === 1 ? '' : 's'}` : '');
  } catch { return unknown; }
}

// Each lane stage: its label, the step it is at (0 Merge, 1 Full check, 2 Land) and that step's sign.
const STAGES = {
  empty: ['No task joined', 0, 'waiting'], prepared: ['Waiting for checks', 1, 'waiting'], checking: ['Check phase unknown', 1, 'running'],
  'checks passed': ['Checks passed', 1, 'passed'], 'checks failed': ['Checks failed', 1, 'failed'], 'check interrupted': ['Checks stopped without a result', 1, 'interrupted'],
  pushed: ['Changes pushed', 2, 'running'], 'landed in part': ['Landing partly recorded', 2, 'blocked'], landed: ['Landing recorded', 2, 'passed'],
};
export const STEPS = ['Merge', 'Full check', 'Land'];

// The stage a person sees: a pushed or partly recorded lane whose checks run again, stopped or failed shows them.
function shownStage({ stage, since, checks, checking }) {
  if (stage !== 'pushed' && stage !== 'landed in part') return { stage, since };
  if (checking) return { stage: checks === 'checking' ? 'checking' : 'check interrupted', since: checking.at };
  return { stage: checks === 'failed' ? 'checks failed' : stage, since };
}

// The open lane's current step for its rows: { name, label, sign }.
export function landingStep(state) {
  const [label, at, mark] = STAGES[shownStage(state).stage] ?? [state.stage, 0, 'waiting'];
  const phase = { setup: 'Preparing checks', queued: 'Waiting for a shared slot', running: 'Checks running' }[state.progress?.phase];
  return { name: STEPS[at], label: phase ?? label, sign: mark };
}

function passAction(pump) {
  if (pump === 'enabled') return ['The pump may land work during its own cycle. It may leave this lane for the coordinator. A pass grants no approval.'];
  const reason = { stopped: 'Pump stopped.', disabled: 'The pump started without --land.' }[pump] ?? 'Automatic landing is unconfirmed.';
  return [`${reason} The coordinator checks approval before landing.`];
}

// The parts of a closed lane's finished check with their times; null where the lane records no such time.
const closedCheck = (lane) => (lane.result && !lane.checking ? checkProgress('passed', lane.result, 0) : null);

// DH-2880: how long the check usually runs once it has its slot: the middle time of the newest nine landings that landed
// and recorded it; null with fewer than three.
function usualCheckMs(project) {
  const times = closedLandings(project).filter((r) => r.outcome === 'landed').map((r) => closedCheck(r.lane)?.executionMs).filter(Number.isFinite).slice(0, 9);
  return times.length < 3 ? null : medianMs(times);
}

// `failed` is the failed test's row, which leads the facts of a lane whose checks failed; `usual` answers the usual time of
// a check and is asked for a running one only.
export function landingFacts(state, now, pump, failed = '', usual = () => null) {
  const { stage, since } = shownStage(state), { next, conflicts } = state;
  const split = next.startsWith('hb lane split'), guilty = failedTaskOf(state.failedTest);
  // Keep the primary command without the CLI's process details or alternative recovery paths.
  const primary = next.split(/ \(| once /, 1)[0];
  const [action, command = primary] = {
    checking: ['Nothing to do.', ''],
    'checks passed': passAction(pump),
    // DH-2932: nothing failed in a check that stood still, so the advice is the command line's (timeLimitLine), unless a
    // test file had failed before (DH-3142).
    'checks failed': state.quiet && !state.broken ? [`${QUIET_ADVICE.replace(/hb build --bump patch|hb apply/g, '<code>$&</code>')}. Then the coordinator reruns the checks.`, 'hb lane check'] : [split ? (guilty ? `The coordinator takes ${esc(guilty)} out of the lane.` : 'The coordinator splits the lane to isolate the failure.') : 'The coordinator fixes the problem and reruns the checks.', split ? primary : 'hb lane check'],
    'check interrupted': ['The coordinator reruns the checks.', 'hb lane check'],
    prepared: ['The coordinator starts the checks.'],
    empty: conflicts.length ? ['The coordinator drops the lane before resolving conflicts.', 'hb lane drop'] : [primary === 'hb lane drop' ? 'The coordinator drops the lane.' : 'The coordinator adds tasks to the lane.'],
    pushed: ['The coordinator records the landing.'],
    'landed in part': ['The coordinator resolves outstanding issues and finishes recording the landing.'],
    landed: ['The coordinator cleans up the lane.'],
  }[stage];
  const clock = at => {
    const start = Date.parse(at);
    return Number.isFinite(start)
      ? `<time class="ticking" datetime="${new Date(start).toISOString()}" title="${dateText(at)} UTC">${duration(Math.max(0, now - start))}</time>`
      : 'time unknown';
  };
  const p = state.progress;
  const times = p ? phaseTimes(p) : [];
  const usualMs = p?.phase === 'running' ? usual() : null;
  const beside = usualMs ? ` <span class="muted">Usually takes ${duration(usualMs)}</span>${usualBar(p.executionMs, usualMs)}` : '';
  const timeline = times.map(([name, ms], i) =>
    `<dt>${name}</dt><dd>${p.since && i === times.length - 1 ? clock(p.since) + beside : duration(ms)}</dd>`).join('');
  const age = stage === 'checking' ? (timeline ? '' : 'Attempt age') : stage === 'check interrupted' ? 'Since attempt started' : 'In this step';
  return `<dl class="ld-facts">${failed}${timeline}${age ? `<dt>${age}</dt><dd>${clock(since)}</dd>` : ''}<dt>What to do</dt><dd>${action}${command ? `<br><code>${esc(command)}</code>` : ''}</dd></dl>`;
}

// The open lane's state with its start time `at`, or { lane: null, problem } when it cannot be read.
export function openLane(project, now) {
  try {
    const state = laneState(project.dir, now);
    if (!state.lane) return state;
    const lane = readJson(statePath(project.dir, 'integration/lane/current.json'), null), own = lane?.id === state.lane ? lane : null;
    state.at = own?.at ?? null;
    state.failedTest = failedTestOf(own);
    state.broken = brokenFilesOf(own);
    state.failedReason = failedReasonOf(own);
    state.quiet = quietCheckOf(own);
    // For partial landings laneState dates the receipts, not the failed rerun.
    if (state.stage === 'landed in part' && state.checks === 'failed') state.since = own?.result?.at ?? null;
    return state;
  } catch (e) { return { lane: null, problem: String(e?.message ?? e).split('\n')[0] }; }
}

// The run verdict each closed lane's outcome counts as in the Workflows filters.
const OUTCOME = { landed: 'passed', 'landed in part': 'blocked', dropped: 'failed' };
const word = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const tasksOf = (lane) => [...(lane.steps ?? []), ...(lane.contained ?? [])].map((s) => s?.task).filter((t) => typeof t === 'string');

// Whether the pump releases after each landing (unreadable settings: no), and the activations a Release step reads.
function releaseOn(project) { try { return pumpReleaseOn(project.dir); } catch { return false; } }
function activations(project) {
  try { return (readActive(project.dir).history ?? []).filter((h) => h?.action === 'activate' && Number.isFinite(Date.parse(h.at))); } catch { return []; }
}
// The first release activated after `closed`, or null.
const releaseAfter = (history, closed) => history.filter((h) => Date.parse(h.at) > Date.parse(closed)).sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0]?.release ?? null;

// The steps of a landing as [{ name, sign, text, current }].
function stepsOf(record) {
  const { open, state, lane, outcome, release } = record;
  let at, mark, text;
  if (open) ({ name: at, sign: mark, label: text } = landingStep(state));
  else if (outcome === 'dropped') [at, mark, text] = [lane.pushed ? 'Land' : lane.steps?.length ? 'Full check' : 'Merge', 'failed', 'Dropped'];
  else [at, mark, text] = ['Land', outcome === 'landed' ? 'passed' : 'blocked', word(outcome ?? 'closed')];
  const i = STEPS.indexOf(at), after = !open && outcome === 'dropped' ? ['skipped', 'not reached'] : ['pending', 'not yet'];
  const steps = STEPS.map((name, n) => (n < i ? { name, sign: 'passed', text: 'done' } : n === i ? { name, sign: mark, text, current: open || outcome === 'dropped' }
    : { name, sign: after[0], text: after[1] }));
  if (record.releaseOn) {
    steps.push(outcome === 'dropped' ? { name: 'Release', sign: 'skipped', text: 'not reached' } : release ? { name: 'Release', sign: 'passed', text: release }
      : { name: 'Release', sign: 'pending', text: 'not yet', current: outcome === 'landed' });
  }
  return steps;
}

// The landing record of the open lane: { record } (none without an open lane) or { problem }.
export function openLanding(project, now) {
  const state = openLane(project, now);
  if (state.problem) return { problem: state.problem };
  if (!state.lane) return {};
  const started = Date.parse(state.at), step = landingStep(state);
  return {
    record: {
      landing: state.lane, open: true, state, lane: state, releaseOn: releaseOn(project), tasks: tasksOf(state), verdict: 'running', active: true,
      started: Number.isFinite(started) ? started : null, at: state.at, step: `${step.name} · ${step.label}`, elapsedWhy: 'the lane records no start time',
    },
  };
}

// Every closed lane as a landing record, newest closed first; an unreadable record, one without an id or closing time,
// and a dropped lane no task joined (DH-2286: nothing failed) are left out.
export function closedLandings(project) {
  const on = releaseOn(project), history = on ? activations(project) : [];
  return closedLanes(project.dir).filter((l) => typeof l?.id === 'string' && typeof l.closed === 'string' && Number.isFinite(Date.parse(l.closed))
    && !(l.outcome === 'dropped' && !tasksOf(l).length))
    .sort((a, b) => Date.parse(b.closed) - Date.parse(a.closed)).map((lane) => {
      const outcome = typeof lane.outcome === 'string' ? lane.outcome : null, released = on && outcome !== 'dropped';
      const release = released ? releaseAfter(history, lane.closed) : null;
      const start = Date.parse(lane.at), end = Date.parse(lane.closed);
      return {
        landing: lane.id, open: false, lane, outcome, release, releaseOn: on, tasks: tasksOf(lane), verdict: OUTCOME[outcome] ?? null, active: false, at: lane.closed,
        step: `${word(outcome ?? 'closed')}${released ? ` · release ${release ?? 'pending'}` : ''}`,
        elapsed: Number.isFinite(start) && end >= start ? duration(end - start) : null, elapsedWhy: 'the lane records no start time',
      };
    });
}

// Whether a landing record is shown under the Workflows filters ({ task, workflow, verdict }).
export const landingMatches = (f, r) => (!f.task || r.tasks.some((task) => namesTask(f.task, task))) && (!f.workflow || f.workflow === 'landing') && (!f.verdict || f.verdict === r.verdict);

// A landing's six run cells (src/ui-run-row.mjs): its tasks in the Task cell and its landing page as the workflow link.
export function landingCells(project, r, now) {
  const cells = runCells(project, { ...r, run: r.landing, workflow: 'landing', task: null }, now);
  cells[0] = `<td class="run-lead">${r.tasks.length ? `<span class="ld-row-tasks">${r.tasks.map((t) => taskLink(project.key, t)).join(' ')}</span>` : dash('no task joined the lane')}</td>`;
  cells[1] = `<td>${workflowLink(landingHref(project, r.landing), 'landing', `Lane ${r.landing}`)}</td>`;
  return cells;
}

// The tasks of a landing: each step's merge state, its contained tasks and the tasks it left out.
function tasksPanel(project, lane, read, guilty) {
  const { key } = project;
  const node = (cls, mark, id, state) => `<li class="ld-task ${cls}">${MARK[mark]}${taskLink(key, id)}<span class="ld-state">${state}</span></li>`;
  const items = [
    ...(lane.steps ?? []).map((s) => {
      const failed = s.task === guilty, clean = s.samePatch && !failed;
      return node(clean ? 'ld-clean' : 'ld-differs', clean ? 'clean' : 'warn', s.task, `${s.samePatch ? 'merged cleanly' : `patch differs, ${esc(recheckState(project, s, read))}`}${failed ? ', but the failed test points to it' : ''}`);
    }),
    ...(lane.contained ?? []).map((s) => node('ld-clean', 'clean', s.task, `already on ${esc(lane.integration)}`)),
  ];
  const off = (lane.conflicts ?? []).map((c) => node('ld-off', 'warn', c.task, `left out, conflict on ${files(c.files ?? [])}, ${when(c.at)}`));
  return panel('Tasks', `${items.length ? `<ol class="ld-tasks" aria-label="Tasks in lane order">${items.join('')}</ol>` : '<p class="muted">No task joined the lane.</p>'}
${off.length ? `<ul class="ld-tasks ld-offs" aria-label="Tasks the lane left out">${off.join('')}</ul>` : ''}`, 'ld-panel');
}

// The reads the landing page needs from the ledger: each differing patch's history and code findings.
export const landingReads = (project, record) => (record?.lane.steps ?? []).flatMap((s) => (s.samePatch ? [] : recheckArgs(project, s.task)));

// The landing record of `id`, open or closed, or null.
export function findLanding(project, id, now) {
  const open = openLanding(project, now).record;
  return open?.landing === id ? open : closedLandings(project).find((r) => r.landing === id) ?? null;
}

// DH-2690: the test file that failed a landing's checks and the task it points to; nothing where the lane keeps neither.
// DH-3142: with several, the task stands at the first, the only one it was searched for.
function failedRow(project, failed, broken) {
  if (!failed) return '';
  const { file, task, uncertain } = failed;
  const link = !task ? 'No single change can be named' : uncertain ? `May point to ${taskLink(project.key, task)}, but the link is uncertain` : `Points to ${taskLink(project.key, task)}`;
  const first = `${file ? `<code>${esc(file)}</code>` : 'Not named by the checks'}<br>${link}`, others = (broken?.files ?? []).filter((x) => x.file !== file);
  const notes = [others.length && broken.searched && 'The guilty task was searched for the first file only.', broken?.limit && `${word(limitLine(broken.limit))}.`].filter(Boolean).map((note) => `<br><span class="muted">${esc(note)}</span>`).join('');
  if (!others.length) return `<dt>Failed test</dt><dd>${first}${notes}</dd>`;
  return `<dt>Failed tests</dt><dd><ul class="ld-later">${[first, ...others.map((x) => `<code>${esc(x.file)}</code>`)].map((x) => `<li>${x}</li>`).join('')}</ul>${notes.replace('<br>', '')}</dd>`;
}

// DH-2977: the failed case and what it said, else the check's last output: its start, the rest behind Show all, and where
// the whole output lies. Nothing for a record without them.
function reasonRows(reason) {
  if (!reason) return '';
  const pre = (text) => `<pre class="ld-said">${esc(text)}</pre>`;
  const { message } = reason, short = shortReason(reason, 8, 600);
  const text = short === message ? pre(message)
    : `${pre(short)}<details class="more item-more"><summary><span class="when-closed">Show all</span><span class="when-open">Show less</span></summary>${pre(message)}</details>`;
  return `${reason.case === null ? '' : `<dt>Failed case</dt><dd>${esc(reason.case)}</dd>`}${message ? `<dt>${reason.case === null ? 'Last output' : 'What it said'}</dt><dd>${text}</dd>` : ''}<dt>Full output</dt><dd><code>${esc(reason.output)}</code></dd>`;
}

// DH-2909: the check that stood still and where its picture lies, for a landing whose checks failed on it.
// DH-2932: a link where the page can show the picture, else its path.
function quietRow(project, record) {
  const check = landingQuiet(record), picture = check?.quiet.picture;
  if (!check) return '';
  const shown = !picture ? '' : landingPicture(project, record) ? `<a href="${pictureHref(project, record)}">See what it was waiting for</a>` : `Picture: <code>${esc(picture)}</code>`;
  return `<dt>Silent check</dt><dd>${esc(`${check.name} ${stoodStill(check.quiet)}`)}${shown && `<br>${shown}`}</dd>`;
}
const pictureHref = (project, record) => `${landingHref(project, record.landing)}/picture`;
export const pictureView = (project, record, options) => landingPictureView(project, record, landingHref(project, record.landing), options);

// DH-2880: where the tasks of a dropped landing went: per task the first later landing that brought it in, from the closed
// lanes this computer keeps.
function broughtIn(project, { lane, outcome }) {
  if (outcome !== 'dropped' || !lane.steps?.length) return '';
  const later = closedLandings(project).filter((r) => r.outcome === 'landed' && Date.parse(r.lane.closed) > Date.parse(lane.closed)).reverse();
  const lines = lane.steps.map((s) => {
    const by = later.find((r) => landedTasks(r.lane).includes(s.task));
    return `<li>${taskLink(project.key, s.task)} ${by ? `<a href="${landingHref(project, by.landing)}">landing ${esc(by.landing)}</a>` : 'no later landing on this computer'}</li>`;
  });
  return `<dt>Brought in by</dt><dd><ul class="ld-later">${lines.join('')}</ul></dd>`;
}

// What /p/<project>/workflows/landing/<id> shows.
export function landingView(project, record, { read, now, pump }) {
  const { lane, open } = record, failedTest = open ? lane.failedTest : failedTestOf(lane);
  const failed = quietRow(project, record) + failedRow(project, failedTest, open ? lane.broken : brokenFilesOf(lane)) + reasonRows(open ? lane.failedReason : failedReasonOf(lane));
  const steps = stepsOf(record).map((s) => `<li class="ld-step${s.current ? ' ld-current' : ''}"${s.current ? ' aria-current="step"' : ''}>${signIcon(s.sign, s.text)}<span class="ld-name">${esc(s.name)}</span><span class="ld-state">${esc(s.text)}</span></li>`);
  // The outcome and the release stand on their steps; the facts add the times the lane recorded and where a dropped task went.
  const check = open ? null : closedCheck(lane);
  const times = [...(record.elapsed ? [['Took', record.elapsed]] : []), ...(check ? phaseTimes(check).map(([name, ms]) => [name, duration(ms)]) : [])];
  const closedFacts = () => `<dl class="ld-facts">${failed}${times.map(([name, time]) => `<dt>${name}</dt><dd>${time}</dd>`).join('')}${broughtIn(project, record)}<dt>Closed</dt><dd>${when(lane.closed)}</dd></dl>`;
  return `<p class="crumb"><a href="/p/${encodeURIComponent(project.key)}/workflows">Workflows</a> / Landing ${esc(record.landing)}</p>
<h1>Landing</h1>${howLink(project.key, 'workflows', 'the-landing-page')}
<p class="ld-sub">Lands on ${lane.integration ? `<code>${esc(lane.integration)}</code>` : 'an integration branch not recorded'}</p>
${panel('Steps', `<ol class="ld-steps" aria-label="Steps of the landing">${steps.join('')}</ol>${open ? landingFacts(lane, now, pump, failed, () => usualCheckMs(project)) : closedFacts()}`, 'ld-panel')}
${tasksPanel(project, lane, read, failedTaskOf(failedTest))}`;
}

// DH-1857: Chromatic Motion. The steps are joined by chroma links; the current step is ringed; tasks left out keep the
// warning colour. The fold's other rules are LONG_TEXT_STYLE's, which reach every page with the Tasks view's style.
export const LANDING_STYLE = `
.ld-said{margin:0;font-family:var(--font-mono);font-size:var(--text-sm);white-space:pre-wrap;overflow-wrap:anywhere}.ld-said:has(+details[open]){display:none}
.pl-mark{flex:0 0 16px}.ld-sub{color:var(--muted);font-size:var(--text-md);margin:0 0 12px}.ld-panel code{overflow-wrap:anywhere}
.ld-steps{list-style:none;margin:0;padding:4px 0;display:flex;flex-wrap:wrap;gap:8px 0}
.ld-step{display:flex;align-items:center;gap:6px;padding:4px 8px;border-radius:var(--radius-pill);font-size:var(--text-md)}
.ld-step+.ld-step::before{content:"";flex:0 0 22px;height:2px;margin:0 6px 0 -8px;border-radius:var(--radius-sm);background:linear-gradient(90deg,var(--chroma-1),var(--chroma-2),var(--chroma-3))}
.ld-step .ld-name{font-weight:600}.ld-state{color:var(--muted)}
.ld-current{background:var(--glass-2);box-shadow:inset 0 0 0 1px var(--accent)}
.ld-tasks{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}
.ld-task{display:flex;align-items:center;flex-wrap:wrap;gap:6px;font-size:var(--text-md)}.ld-task .task-link{white-space:nowrap}
.ld-differs .ld-state,.ld-off .ld-state{color:var(--warn)}
.ld-offs{margin:10px 0 0 7px;padding:8px 0 0 12px;border-left:2px dashed var(--warn)}
.ld-facts{display:grid;grid-template-columns:max-content 1fr;gap:4px 12px;margin:14px 0 0;padding-top:10px;border-top:1px solid var(--glass-line);font-size:var(--text-md)}.ld-facts dt{color:var(--muted)}.ld-facts dd{margin:0;min-width:0;overflow-wrap:anywhere}
.ld-later{list-style:none;margin:0;padding:0}
.ld-row-tasks{display:inline-flex;flex-wrap:wrap;gap:0 .5em}
@media (max-width:600px){.ld-steps{flex-direction:column;align-items:flex-start;gap:4px}.ld-step+.ld-step::before{display:none}.ld-facts{grid-template-columns:1fr}}`;
