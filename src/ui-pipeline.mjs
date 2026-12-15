// DH-1775: the read-only Pipeline view of hb ui at `/p/<project>/pipeline`: one picture of where the tasks stand (the
// shared stage strip, DH-1886), the open lane (its tasks on one track, the tasks it left out beside
// it, its check and next step) and the reviewed tasks waiting at VERIFY, ready for the next lane or grouped by the files
// their recorded conflicts share. It reads the page's kept task list and the lane state files under the project's state
// folder, plus history and code findings for differing patches. Decisions are made in chat.
import { age, listArgs, errorView } from './ui-backlog.mjs';
import { dateText, escapeHtml as esc, howLink, panel as sharedPanel, taskLink } from './ui-components.mjs';
import { statePath } from './names.mjs';
import { readJson } from './util.mjs';
import { duration } from './ui-numbers.mjs';
import { fromMemory } from './ui-reads.mjs';
import { stageStrip } from './ui-stage-strip.mjs';
import { ledgerHistory, pileUp } from './flow-pace.mjs';
import { laneConflicts, laneState } from './lane.mjs';
import { priorityRank } from '../components/backlog/lib/groom.mjs';

const idNumber = (id) => Number(/(\d+)$/.exec(id)?.[1] ?? Infinity);
const when = (at) => (at ? `<time datetime="${esc(at)}">${esc(String(at).replace('T', ' ').slice(0, 16))} UTC</time>` : 'at a time not recorded');
// DH-1887: how long ago a conflict left its task out, in the Tasks board's age form, the exact UTC time on hover.
const leftOut = (at, now) => { const a = age(at, now); return a ? `left out <time datetime="${esc(at)}" title="${esc(dateText(at))} UTC">${a} ago</time>` : `left out ${when(at)}`; };
const files = (list) => list.map((f) => `<code>${esc(f)}</code>`).join(' ');
// DH-1881: the shared panel; an empty one is its heading and one line beside it.
const oneLine = (key, title, anchor, text) => `<section class="panel pl-panel"><div class="pl-line"><h2>${title}</h2>${howLink(key, 'pipeline', anchor)}<span class="pl-none">${text}</span></div></section>`;
const panel = (key, title, anchor, html) => sharedPanel(title, `${howLink(key, 'pipeline', anchor)}${html}`, 'pl-panel');

// A node marker: a filled circle with a tick for a clean merge, a ring with a bang for a differing patch or a task left out.
const MARK = {
  clean: '<svg class="pl-mark" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><circle cx="8" cy="8" r="7" fill="var(--ok)"/><path d="M4.6 8.2 7 10.5l4.4-4.8" fill="none" stroke="var(--panel)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  warn: '<svg class="pl-mark" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><circle cx="8" cy="8" r="6.2" fill="var(--panel)" stroke="var(--warn)" stroke-width="1.6"/><path d="M8 4.6v4.2M8 11.2v.1" stroke="var(--warn)" stroke-width="1.8" stroke-linecap="round"/></svg>',
};

// DH-1886: the shared stage strip, IDEA to ACCEPTANCE, under the panel's Stages heading; DH-2196: the stage that piles up
// from the ledger history the Overview reads too, none when that read failed.
function stagesPanel(project, tasks, read, now) {
  let pile = null;
  try { pile = pileUp(read(ledgerHistory(project)).history ?? [], tasks, new Date(now).toISOString()); } catch { /* no mark */ }
  return panel(project.key, 'Stages', 'stages', stageStrip(project.key, { tasks }, pile));
}

const recheckArgs = (project, id) => [['history', id], ['findings', id, '--subject', 'code']]
  .map((args) => [...args, '--ref', project.ledger, '--no-fetch']);

function recheckState(project, step, read) {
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

function landingFacts({ stage, since, next, conflicts, checks, checking }, now) {
  if (stage === 'pushed' || stage === 'landed in part') {
    if (checking) {
      stage = checks === 'checking' ? 'checking' : 'check interrupted';
      since = checking.at;
    } else if (checks === 'failed') stage = 'checks failed';
  }
  const split = next.startsWith('hb lane split');
  // Keep the primary command without the CLI's process details or alternative recovery paths.
  const primary = next.split(/ \(| once /, 1)[0];
  const [label, action, command = primary] = {
    checking: ['Checks running', 'Nothing to do.', ''],
    'checks passed': ['Checks passed', 'The coordinator lands the tasks.'],
    'checks failed': ['Checks failed', split ? 'The coordinator splits the lane to isolate the failure.' : 'The coordinator fixes the problem and reruns the checks.', split ? primary : 'hb lane check'],
    'check interrupted': ['Checks stopped without a result', 'The coordinator reruns the checks.', 'hb lane check'],
    prepared: ['Ready for checks', 'The coordinator starts the checks.'],
    empty: ['Lane empty', conflicts.length ? 'The coordinator drops the lane before resolving conflicts.' : 'The coordinator adds tasks to the lane.', conflicts.length ? 'hb lane drop' : next],
    pushed: ['Changes pushed', 'The coordinator records the landing.'],
    'landed in part': ['Landing partly recorded', 'The coordinator resolves outstanding issues and finishes recording the landing.'],
    landed: ['Landing recorded', 'The coordinator cleans up the lane.'],
  }[stage];
  const start = Date.parse(since);
  const elapsed = Number.isFinite(start)
    ? `<time class="ticking" datetime="${new Date(start).toISOString()}" title="${dateText(since)} UTC">${duration(Math.max(0, now - start))}</time>`
    : 'time unknown';
  return `<dl class="pl-facts"><dt>Landing</dt><dd>${label} · ${elapsed}</dd><dt>What to do</dt><dd>${action}${command ? `<br><code>${esc(command)}</code>` : ''}</dd></dl>`;
}

// The open lane's steps on one track in lane order, the tasks it left out beside it, its check and its next step.
function lanePanel(project, state, read, now) {
  const { key } = project;
  if (state.problem) return oneLine(key, 'Open lane', 'open-lane', `The open lane's state cannot be read: ${esc(state.problem)}.`);
  if (!state.lane) return oneLine(key, 'Open lane', 'open-lane', 'No open lane.');
  const nodes = state.steps.map((s) => `<li class="pl-node ${s.samePatch ? 'pl-clean' : 'pl-differs'}">${MARK[s.samePatch ? 'clean' : 'warn']}${taskLink(key, s.task)}<span class="pl-state">${s.samePatch ? 'merged cleanly' : 'patch differs, ' + recheckState(project, s, read)}</span></li>`);
  const off = state.conflicts.map((c) => `<li class="pl-node pl-off">${MARK.warn}${taskLink(key, c.task)}<span class="pl-state">left out, conflict on ${files(c.files ?? [])}, ${when(c.at)}</span></li>`);
  return panel(key, 'Open lane', 'open-lane', `<p class="pl-sub">Lane <code>${esc(state.lane)}</code> for <code>${esc(state.integration)}</code></p>
${nodes.length ? `<ol class="pl-track" aria-label="Tasks in lane order">${nodes.join('')}</ol>` : '<p class="pl-sub">No task joined the lane.</p>'}
${off.length ? `<ul class="pl-offs" aria-label="Tasks the lane left out">${off.join('')}</ul>` : ''}
${landingFacts(state, now)}`);
}

// Conflicting tasks joined into groups while their recorded files share one; each group's tasks by priority, then id.
function groupsOf(conflicted) {
  const groups = [];
  for (const c of conflicted) {
    const touching = groups.filter((g) => c.files.some((f) => g.files.has(f)));
    const merged = { files: new Set(c.files), items: [c] };
    for (const g of touching) { g.files.forEach((f) => merged.files.add(f)); merged.items.push(...g.items); groups.splice(groups.indexOf(g), 1); }
    groups.push(merged);
  }
  const order = (a, b) => priorityRank(a.task.priority) - priorityRank(b.task.priority) || idNumber(a.task.id) - idNumber(b.task.id) || a.task.id.localeCompare(b.task.id);
  return groups.map((g) => ({ files: [...g.files].sort(), items: g.items.sort(order) })).sort((a, b) => order(a.items[0], b.items[0]));
}

// The VERIFY tasks that are not steps of the open lane: ready (no recorded conflict) or in conflict groups.
function verifyPanel(key, tasks, state, conflicts, now) {
  const steps = new Set((state.steps ?? []).map((s) => s.task));
  // A parent never lands itself (its stage follows its children), so it never waits here.
  const waiting = tasks.filter((t) => t.stage === 'VERIFY' && !steps.has(t.id) && !t.children?.length).sort((a, b) => idNumber(a.id) - idNumber(b.id));
  if (!waiting.length) return oneLine(key, 'Waiting at VERIFY', 'waiting-at-verify', 'No reviewed task waits at VERIFY outside the open lane.');
  const byTask = new Map(conflicts.map((c) => [c.task, c]));
  const ready = waiting.filter((t) => !byTask.has(t.id));
  const groups = groupsOf(waiting.filter((t) => byTask.has(t.id)).map((t) => ({ ...byTask.get(t.id), task: t })));
  const readyHtml = `<div class="pl-ready"><h3>Ready for the next lane</h3>${ready.length ? `<ul class="pl-chips">${ready.map((t) => `<li>${taskLink(key, t.id)} ${esc(t.title ?? '')}</li>`).join('')}</ul>` : '<p class="pl-none">None: every waiting task has a recorded conflict.</p>'}</div>`;
  const groupHtml = groups.map((g, i) => `<article class="pl-group"><h3>Conflict group ${i + 1}</h3><p class="pl-sub">Files: ${files(g.files)}</p><ol class="pl-members">${g.items.map((c, n) => `<li>${taskLink(key, c.task.id)}${n === 0 ? ' <strong class="pl-first">repair first</strong>' : ''} ${esc(c.task.title ?? '')}<span class="pl-state">${esc(c.task.priority ?? 'no priority')} · ${leftOut(c.at, now)}</span></li>`).join('')}</ol></article>`).join('');
  return panel(key, 'Waiting at VERIFY', 'waiting-at-verify', `${readyHtml}${groupHtml ? `<div class="pl-groups">${groupHtml}</div>` : ''}`);
}

// DH-1857: Chromatic Motion. The stage strip's light trail is the shared strip's (src/ui-stage-strip.mjs); the lane's
// steps are joined by chroma links. The open lane's conflicts and the task to repair first keep the warning colour
// (DH-1887: a waiting conflict group's card does not).
export const PIPELINE_STYLE = `.pl-line{display:flex;flex-wrap:wrap;align-items:baseline;gap:8px}.pl-line>h2{margin:0;font-size:var(--text-lg)}
.pl-none,.pl-sub{color:var(--muted);font-size:var(--text-md)}.pl-sub{margin:0 0 8px}
.pl-panel .task-link{white-space:nowrap;overflow-wrap:normal;flex:none}
.pl-track{list-style:none;margin:0;padding:4px 0;display:flex;flex-wrap:wrap;gap:0}
.pl-node{display:flex;align-items:center;gap:6px;font-size:var(--text-md)}.pl-node .pl-state{min-width:0}.pl-offs .pl-node{align-items:flex-start}
.pl-track .pl-node{flex:0 1 auto;min-width:0;padding:8px 0}
.pl-track .pl-node::after{content:"";flex:0 0 26px;height:2px;margin:0 8px 0 2px;border-radius:var(--radius-sm);background:linear-gradient(90deg,var(--chroma-1),var(--chroma-2),var(--chroma-3));box-shadow:0 0 8px color-mix(in srgb,var(--chroma-2) 60%,transparent)}.pl-track .pl-node:last-child::after{display:none}
.pl-mark{flex:0 0 16px}.pl-state{color:var(--muted)}.pl-differs .pl-state,.pl-off .pl-state{color:var(--warn)}
.pl-offs{list-style:none;margin:8px 0 0 24px;padding:8px 0 0 12px;border-left:2px dashed var(--warn);display:flex;flex-direction:column;gap:6px}
.pl-facts{display:grid;grid-template-columns:max-content 1fr;gap:4px 12px;margin:14px 0 0;padding-top:10px;border-top:1px solid var(--glass-line);font-size:var(--text-md)}.pl-facts dt{color:var(--muted)}.pl-facts dd{margin:0;min-width:0;overflow-wrap:anywhere}
.pl-panel h3{margin:0 0 8px;font-size:var(--text-md)}.pl-chips{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:6px}
.pl-chips li{padding:2px 10px;background:var(--glass-2);border:1px solid var(--glass-line);border-radius:var(--radius);transition:border-color .2s,box-shadow .2s}.pl-chips li:hover{border-color:color-mix(in srgb,var(--accent) 45%,transparent);box-shadow:var(--glow)}
.pl-groups{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,300px),1fr));align-items:start;gap:10px;margin-top:14px}
.pl-group{padding:12px 14px;background:var(--glass-2);border:1px solid var(--glass-line);border-radius:var(--radius);min-width:0}
.pl-members{margin:0;padding-left:20px;display:flex;flex-direction:column;gap:4px;font-size:var(--text-md)}.pl-members .pl-state{display:block;font-size:var(--text-sm)}
.pl-first{color:var(--warn);font-size:var(--text-xs)}.pl-panel code{overflow-wrap:anywhere}
@media (prefers-reduced-motion: no-preference){@supports (animation-timeline: scroll()){.pl-ready,.pl-group{animation:hb-reveal linear both;animation-timeline:view();animation-range:entry 0px entry min(160px,100%)}.pl-group:nth-child(even){animation-range:entry min(40px,25%) entry min(200px,100%)}}}
@media (max-width:600px){.pl-track{flex-direction:column;gap:4px;margin-left:7px;border-left:2px solid;border-image:linear-gradient(180deg,var(--chroma-1),var(--chroma-2),var(--chroma-3)) 1}.pl-track .pl-node{padding:2px 0;margin-left:-9px}.pl-track .pl-node::after{display:none}.pl-panel{padding:var(--space-3)}.pl-facts{grid-template-columns:1fr}}`;

// DH-1979: the open landing's task ids for the menu's Pipeline cue, from the lane state this view reads (a local file: no
// process, no ledger read); null without an open landing or when its state cannot be read.
export function landingOf(project) {
  try { const state = laneState(project.dir); return state.lane ? state.steps.map((s) => s.task) : null; } catch { return null; }
}

function openLane(project) {
  try {
    const state = laneState(project.dir);
    // For partial landings laneState dates the receipts, not the failed rerun.
    if (state.stage === 'landed in part' && state.checks === 'failed') {
      const lane = readJson(statePath(project.dir, 'integration/lane/current.json'), null);
      state.since = lane?.id === state.lane ? lane.result?.at : null;
    }
    return state;
  } catch (e) { return { lane: null, problem: String(e?.message ?? e).split('\n')[0] }; }
}

// What the page shows on `/p/<project>/pipeline`; `now` is the page clock that ages closed lanes' conflicts.
export function pipelineView(project, { read, now, state = openLane(project) }) {
  const tasks = read(listArgs(project)).tasks ?? [];
  const conflicts = laneConflicts(project.dir, { now });
  return `<h1>Pipeline</h1>${howLink(project.key, 'pipeline', 'pipeline')}
${stagesPanel(project, tasks, read, now)}
${lanePanel(project, state, read, now)}
${verifyPanel(project.key, tasks, state, conflicts, now)}`;
}

export const PIPELINE_VIEW = {
  id: 'pipeline', label: 'Pipeline', manual: 'pipeline', style: PIPELINE_STYLE, keepOnSwitch: true,
  icon: '<svg class="icon pipeline" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="3" cy="8" r="1.8"/><circle cx="8" cy="8" r="1.8"/><circle cx="13" cy="8" r="1.8"/><path d="M4.8 8h1.4M9.8 8h1.4"/></svg>',
  help: '<strong>Pipeline</strong> draws where the tasks stand: the Overview\'s stage strip, each count linking its Tasks column (a stage piles up only when its work waits more than about a day), '
    + "the open lane's tasks on one track with those it left out beside it, and the reviewed tasks waiting at VERIFY, ready or grouped by the files they conflict on. "
    + 'Differing patches show their recheck status. Conflicts come from the open lane or lanes closed in the last 24 hours.',
  route: async ({ project, parts, read, ctx }) => {
    if (parts[2] !== 'pipeline' || parts.length !== 3) return null;
    if (project.error) return errorView(project, project.error);
    const state = openLane(project);
    const reviews = (state.steps ?? []).flatMap((s) => s.samePatch ? [] : recheckArgs(project, s.task));
    return pipelineView(project, { state, read: await fromMemory(project, read, [listArgs(project), ledgerHistory(project), ...reviews]), now: ctx?.now ?? Date.now() });
  },
};
