// DH-1779: the Overview's Running now shows all work in motion. Under each run's row one track of its steps in order,
// each the shared step-state sign: from the step graph the page drew (the newest active runs a console draws), else
// from the workflow's installed definition with only the step Archon's run list names given a state. A run with no task
// is titled by the first sentence of its workflow's about, and the open lane gets its own row from laneState.
import { SIGNS, chip, dash, escapeHtml as esc, signOf, taskLink } from './ui-components.mjs';
import { duration } from './ui-flow.mjs';
import { laneState } from './lane.mjs';
import { readDefinition } from './workflow-definitions.mjs';

export const UNREAD = "state not read: the console reads each step's state";

// One project's installed definitions, each read once per page.
export function definitionsOf(dir) {
  const seen = new Map();
  return (name) => { if (!seen.has(name)) seen.set(name, readDefinition(dir, name).definition); return seen.get(name); };
}

// The first sentence of a workflow's about, or '' without one.
export const aboutSentence = (definition) => definition?.about?.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? definition?.about ?? '';

// A run's steps as [{ id, state }] (state null where it was not read), or null when neither source can say.
function stepsOf(run, drawn, definition) {
  if (drawn && !drawn.summary.unread && drawn.summary.graph.nodes.length) return drawn.summary.graph.nodes.map((n) => ({ id: n.id, state: n.state }));
  if (!definition?.nodes?.length) return null;
  const named = typeof run.current_step_name === 'string' ? run.current_step_name : null;
  return definition.nodes.map((n) => ({ id: n.id, state: n.id === named ? (run.status === 'paused' ? 'waiting' : 'running') : null }));
}

// One step: the shared sign icon, the step id its hover and accessible name; the step on the move names itself.
function step({ id, state }) {
  const sign = signOf(state ?? 'pending'), now = state === 'running' || state === 'waiting';
  const cls = ['ov-step', state === null ? 'ov-unread' : '', now ? 'ov-now' : '', state === 'running' ? 'ov-flowing' : ''].filter(Boolean).join(' ');
  return `<li class="${cls}"><span class="sign-icon sign-${sign}" role="img" aria-label="${esc(id)}" title="${esc(state === null ? `${id}: ${UNREAD}` : id)}">${SIGNS[sign]}</span>${now ? `<span class="ov-step-id">${esc(id)}</span>` : ''}</li>`;
}

// The track row under a run's row, spanning `columns`; '' when its steps cannot be read.
export function trackRow(key, run, drawn, definition, columns) {
  const steps = stepsOf(run, drawn, definition);
  if (!steps) return '';
  return `<tr class="ov-track" data-key="${esc(`track:${key}:${run.id}`)}"><td colspan="${columns}"><ol class="ov-steps" aria-label="Steps of ${esc(run.workflow_name ?? 'the run')}">${steps.map(step).join('')}</ol></td></tr>`;
}

// The open lane of a project: { row } (none without an open lane) or { note } when its state cannot be read.
export function laneRow(p, columns, all, now) {
  let state;
  try { state = laneState(p.dir); } catch (e) { return { row: '', note: `${p.name}: the open lane's state cannot be read (${String(e?.message ?? e).split('\n')[0]})` }; }
  if (!state.lane) return { row: '' };
  const since = Date.parse(state.since);
  const clock = Number.isFinite(since) ? `<time class="ticking" datetime="${new Date(since).toISOString()}">${esc(duration(Math.max(0, now - since)))}</time>` : dash('the lane records no time for this stage');
  const tasks = state.steps.length ? `<ol class="ov-lane-tasks">${state.steps.map((s) => `<li>${taskLink(p.key, s.task)}</li>`).join('')}</ol>` : '<span class="ov-none">no task joined</span>';
  return { row: `<tr class="ov-lane" data-key="${esc(`lane:${p.key}:${state.lane}`)}"><td colspan="${columns}"><div class="ov-lane-line"><strong>Open lane</strong>${all ? chip(p.name, 'ov-tag') : ''}${tasks}<span class="ov-lane-stage">${esc(state.stage)}</span>${clock}<a href="/p/${encodeURIComponent(p.key)}/pipeline">Pipeline</a></div></td></tr>` };
}

// The track hangs under its run row; the line into the running step flows, only when motion is welcome.
export const TRACK_STYLE = `
table.ov-table tr:has(+tr.ov-track)>td{border-bottom:0}
table.ov-table tr.ov-track>td{padding-top:0}
.ov-steps{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;align-items:center;row-gap:4px;font-size:var(--text-xs);color:var(--muted)}
.ov-step{display:inline-flex;align-items:center;gap:4px}
.ov-step+.ov-step::before{content:"";width:14px;height:2px;margin:0 4px;border-radius:var(--radius-sm);background:var(--glass-line)}
.ov-step.ov-unread .sign-icon{opacity:.5}
.ov-step-id{color:var(--text);font-weight:600;overflow-wrap:anywhere}
.ov-step.ov-flowing::before{background:var(--chroma-2)}
@keyframes ov-flow{from{background-position:100% 0}to{background-position:-100% 0}}
@media (prefers-reduced-motion: no-preference){.ov-step.ov-flowing::before{background:linear-gradient(90deg,var(--glass-line),var(--chroma-2),var(--glass-line));background-size:200% 100%;animation:ov-flow 1.8s linear infinite}}
@media (prefers-reduced-motion: reduce){.ov-step.ov-flowing::before{animation:none}}
table.ov-table tr.ov-lane>td:first-child{box-shadow:inset 3px 0 0 var(--chroma-2)}
.ov-lane-line{display:flex;flex-wrap:wrap;align-items:center;gap:4px 12px}
.ov-lane-tasks{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:4px 8px}
.ov-lane-stage{font-weight:600}
`;
