// DH-1779: the Overview's Running now shows all work in motion. Under each run's row one track of its steps in order,
// each the shared step-state sign: from the step graph the page drew (the newest active runs a console draws), else
// from the workflow's installed definition with the step Archon's run list names and, for the newest runs, the states the
// Overview's own background reading brought (DH-2876, src/ui-run-state.mjs). A run with no task
// is titled by the first sentence of its workflow's about, and the open lane gets its own Landing row from laneState.
import { runStep } from './run-step.mjs';
import { SIGNS, chip, dash, escapeHtml as esc, signOf, taskLink } from './ui-components.mjs';
import { SCRIPT, duration, stateWord } from './ui-flow.mjs';
import { laneState } from './lane.mjs';
import { landingHref, landingStep } from './ui-landing.mjs';
import { readDefinition } from './workflow-definitions.mjs';

// DH-1937: an unread step's state in plain words, on its hover and in its bubble.
export const UNREAD = "state not shown here; the run's page shows it";

// One project's installed definitions, each read once per page.
export function definitionsOf(dir) {
  const seen = new Map();
  return (name) => { if (!seen.has(name)) seen.set(name, readDefinition(dir, name).definition); return seen.get(name); };
}

// The first sentence of a workflow's about, or '' without one.
export const aboutSentence = (definition) => definition?.about?.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? definition?.about ?? '';

// The page drew this run's steps from a console, so no other reading is needed.
export const drawnSteps = (drawn) => Boolean(drawn && !drawn.summary.unread && drawn.summary.graph.nodes.length);

const SETTLED = new Set(['completed', 'skipped', 'failed']);
const MOVING = new Set(['running', 'waiting']);

// DH-2876: the state of step `id` from the run list's `named` steps and the `states` a background reading brought, which
// can be some seconds older or newer than the list. The list says what is on the move unless the reading saw that step
// end; a step only the reading calls running counts when the reading is the newer one. Anything else stays null, unknown.
function stateOf(id, run, named, states) {
  const read = states && Object.hasOwn(states, id) ? states[id] : null;
  const moving = run.status === 'paused' ? 'waiting' : 'running';
  if (SETTLED.has(read)) return read;
  if (named.includes(id)) return moving;
  if (MOVING.has(read)) return !named.length || named.some((n) => SETTLED.has(states[n])) ? moving : null;
  return read === 'pending' ? read : null;
}

// A run's steps as [{ id, state, about, kind }] (state null where it was not read; about the drawn node's, else the
// definition's, else null), or null when neither source can say.
function stepsOf(run, drawn, definition, states) {
  const known = new Map((definition?.nodes ?? []).map((n) => [n.id, n]));
  if (drawnSteps(drawn)) return drawn.summary.graph.nodes.map((n) => ({ id: n.id, state: n.state, about: n.about ?? known.get(n.id)?.about ?? null, kind: known.get(n.id)?.kind ?? n.kind }));
  if (!definition?.nodes?.length) return null;
  const named = runStep(run)?.split(', ') ?? [];
  return definition.nodes.map((n) => ({ id: n.id, state: stateOf(n.id, run, named, states), about: n.about ?? null, kind: n.kind }));
}

// DH-2876: the track as a phone's one line, 'Step 4 of 9', or '' when the numbers are not known. It counts the steps a
// person knows, those an AI or a person does; scripts only prepare, check or clean up, and count only in a workflow of
// scripts alone. An active script takes the number of the last counted step before it. Review rounds count once they have
// started, so the total grows with a new round and never goes back; while it is unknown whether a later round started
// before the active step, there is no line.
const roundOf = (id) => Number(/-r(\d+)$/.exec(id)?.[1] ?? 0);
function shortLine(run, steps) {
  const named = runStep(run)?.split(', ') ?? [], ids = new Set(steps.map((s) => s.id));
  const at = (test) => steps.flatMap((s, i) => (test(s) ? [i] : []));
  const moving = at((s) => MOVING.has(s.state));
  // Between two steps nothing moves: the run is still at the step the list names.
  const active = moving.length ? moving : at((s) => named.includes(s.id));
  if (!active.length || named.some((id) => !ids.has(id))) return '';
  const round = Math.max(0, ...steps.filter((s) => ![null, 'pending', 'skipped'].includes(s.state)).map((s) => roundOf(s.id)));
  const told = new Set(steps.filter((s) => s.state !== null).map((s) => roundOf(s.id)));
  if (steps.slice(0, active.at(-1)).some((s) => roundOf(s.id) > round && !told.has(roundOf(s.id)))) return '';
  const scripts = steps.every((s) => SCRIPT.has(s.kind));
  const counted = at((s) => (scripts || !SCRIPT.has(s.kind)) && roundOf(s.id) <= round);
  const numbers = [...new Set(active.map((a) => counted.filter((i) => i <= a).length))].filter(Boolean);
  if (!numbers.length) return '';
  const said = numbers.length === 1 ? `Step ${numbers[0]}` : `Steps ${numbers.slice(0, -1).join(', ')} and ${numbers.at(-1)}`;
  return `<span class="ov-steps-short">${said} of ${counted.length}</span>`;
}

// One step: the shared sign icon, the step id its accessible name; the step on the move names itself.
// DH-1937: the sign is the summary of a details element whose bubble gives the id, what the step does and its state.
// DH-1983: no title on the sign, so the browser's own hover never shows beside the bubble pointing opens.
function step({ id, state, about }) {
  const sign = signOf(state ?? 'pending'), now = state === 'running' || state === 'waiting';
  const cls = ['ov-step', state === null ? 'ov-unread' : '', now ? 'ov-now' : '', state === 'running' ? 'ov-flowing' : ''].filter(Boolean).join(' ');
  const said = state === null ? `${UNREAD[0].toUpperCase()}${UNREAD.slice(1)}` : `State: ${stateWord(state)}`;
  const box = `<div class="ov-tip-box"><strong>${esc(id)}</strong><span>${about ? esc(about) : '<span class="muted">no description</span>'}</span><span class="ov-tip-state">${esc(said)}</span></div>`;
  return `<li class="${cls}"><details class="ov-tip"><summary><span class="sign-icon sign-${sign}" role="img" aria-label="${esc(id)}">${SIGNS[sign]}</span></summary>${box}</details>${now ? `<span class="ov-step-id">${esc(id)}</span>` : ''}</li>`;
}

// DH-1937: the page script, outside the live part: Escape, a click outside and opening another bubble close an open one;
// an opened bubble is moved back inside the window. Listeners sit on the document, so the live update keeps them.
// DH-1983: a mouse resting 150 ms on a dot opens its bubble, at once while another pointed bubble shows; leaving both dot
// and bubble for 150 ms closes it. A click opens a bubble for good (pinned), a pointed one included.
export const TRACK_SCRIPT = `(() => {
  const tips = () => [...document.querySelectorAll('.ov-tip')].filter((d) => d.open);
  let pinned = false, timer = 0;
  const later = (fn) => { clearTimeout(timer); timer = setTimeout(fn, 150); };
  const point = (d) => { pinned = false; d.open = true; };
  const tipOf = (e) => e.pointerType === 'mouse' && e.target.closest && e.target.closest('.ov-tip');
  document.addEventListener('pointerover', (e) => {
    const d = tipOf(e);
    if (!d) return;
    if (d.open) return clearTimeout(timer);
    if (!e.target.closest('summary')) return;
    if (tips().length && !pinned) { clearTimeout(timer); point(d); } else later(() => { if (d.isConnected && d.matches(':hover')) point(d); });
  });
  document.addEventListener('pointerout', (e) => {
    const d = tipOf(e);
    if (!d || d.contains(e.relatedTarget)) return;
    later(() => { if (!pinned) for (const o of tips()) if (!o.matches(':hover')) o.open = false; });
  });
  const place = (d) => {
    const b = d.querySelector('.ov-tip-box');
    if (!b) return;
    b.style.translate = '';
    const r = b.getBoundingClientRect(), w = document.documentElement.clientWidth;
    let dx = r.right > w - 8 ? w - 8 - r.right : 0;
    if (r.left + dx < 8) dx = 8 - r.left;
    if (dx) b.style.translate = Math.round(dx) + 'px 0';
  };
  document.addEventListener('toggle', (e) => {
    const d = e.target;
    if (!d || !d.matches || !d.matches('.ov-tip') || !d.open) return;
    for (const o of tips()) if (o !== d) o.open = false;
    place(d);
  }, true);
  document.addEventListener('click', (e) => {
    const s = e.target.closest && e.target.closest('.ov-tip > summary');
    if (s) {
      clearTimeout(timer);
      const d = s.parentNode;
      if (d.open && !pinned) { e.preventDefault(); pinned = true; } else pinned = !d.open;
    }
    for (const d of tips()) if (!d.contains(e.target)) d.open = false;
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') for (const d of tips()) d.open = false; });
})();`;

// The track row under a run's row, spanning `columns`; '' when its steps cannot be read. `states` is what the background
// reading last said of the run's steps, { id: state }, or null.
export function trackRow(key, run, drawn, definition, columns, states = null) {
  const steps = stepsOf(run, drawn, definition, states);
  if (!steps) return '';
  return `<tr class="ov-track" data-key="${esc(`track:${key}:${run.id}`)}"><td colspan="${columns}"><ol class="ov-steps" aria-label="Steps of ${esc(run.workflow_name ?? 'the run')}">${steps.map(step).join('')}</ol>${shortLine(run, steps)}</td></tr>`;
}

// The open lane of a project as its Landing row: { row } (none without an open lane) or { note } when its state cannot be
// read. DH-2275: it names its current step and links the landing page.
export function laneRow(p, columns, all, now) {
  let state;
  try { state = laneState(p.dir); } catch (e) { return { row: '', note: `${p.name}: the open lane's state cannot be read (${String(e?.message ?? e).split('\n')[0]})` }; }
  if (!state.lane) return { row: '' };
  const since = Date.parse(state.since), step = landingStep(state);
  const clock = Number.isFinite(since) ? `<time class="ticking" datetime="${new Date(since).toISOString()}">${esc(duration(Math.max(0, now - since)))}</time>` : dash('the lane records no time for this stage');
  const tasks = state.steps.length ? `<ol class="ov-lane-tasks">${state.steps.map((s) => `<li>${taskLink(p.key, s.task)}</li>`).join('')}</ol>` : '<span class="ov-none">no task joined</span>';
  return { row: `<tr class="ov-lane" data-key="${esc(`lane:${p.key}:${state.lane}`)}"><td colspan="${columns}"><div class="ov-lane-line"><a class="ov-lane-name" href="${landingHref(p, state.lane)}">Landing</a>${all ? chip(p.name, 'ov-tag') : ''}${tasks}<span class="ov-lane-stage">${esc(`${step.name} · ${step.label}`)}</span>${clock}</div></td></tr>` };
}

// The track hangs under its run row; the line into the running step flows, only when motion is welcome.
// DH-1937: a step's bubble is absolute with no offsets: it opens right under its dot, out of the row's flow so no dot
// moves, and its containing block lies outside the table's sideways scroll box, which therefore never clips it. Outside
// Green the reveal animation makes each panel its own stacking context, so the panel holding an open bubble rises above
// the next, still under the sticky top bar (z-index 2; Green's bar is 1 and its panels need no lift).
export const TRACK_STYLE = `
:where(:root:not([data-theme=green])) .panel:has(.ov-tip[open]){position:relative;z-index:1}
table.ov-table tr:has(+tr.ov-track)>td{border-bottom:0}
table.ov-table tr.ov-track>td{padding-top:0}
.ov-steps{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;align-items:center;row-gap:4px;font-size:var(--text-xs);color:var(--muted)}
.ov-steps-short{display:none}
@media (max-width:760px){.ov-steps{display:none}.ov-steps-short{display:inline}table.ov-table tr.ov-track{border-top:0;padding-top:0}table.ov-table tr:has(+tr.ov-track .ov-steps-short){padding-bottom:0}table.ov-table tr.ov-track:not(:has(.ov-steps-short)){display:none}}
.ov-step{display:inline-flex;align-items:center;gap:4px}
.ov-step+.ov-step::before{content:"";width:14px;height:2px;margin:0 4px;border-radius:var(--radius-sm);background:var(--glass-line)}
.ov-step.ov-unread .sign-icon{opacity:.5}
.ov-step-id{color:var(--text);font-weight:600;overflow-wrap:anywhere}
.ov-tip{display:block}
.ov-tip>summary{display:flex;list-style:none;cursor:pointer;border-radius:var(--radius-pill)}
.ov-tip>summary::-webkit-details-marker{display:none}
.ov-tip>summary:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.ov-tip-box{position:absolute;z-index:5;margin-top:var(--space-1);display:flex;flex-direction:column;gap:2px;width:max-content;max-width:min(22rem,calc(100vw - 16px));padding:var(--space-2) var(--space-3);background:var(--panel);color:var(--text);border:1px solid var(--glass-line);border-radius:var(--radius-sm);box-shadow:var(--lift);font-size:var(--text-sm);font-weight:var(--weight-text);line-height:1.4;white-space:normal;overflow-wrap:anywhere;text-align:left}
.ov-tip-box>strong{font-weight:var(--weight-strong)}
.ov-tip-state{color:var(--muted);font-size:var(--text-xs)}
.ov-step.ov-flowing::before{background:var(--chroma-2)}
@keyframes ov-flow{from{background-position:100% 0}to{background-position:-100% 0}}
@media (prefers-reduced-motion: no-preference){.ov-step.ov-flowing::before{background:linear-gradient(90deg,var(--glass-line),var(--chroma-2),var(--glass-line));background-size:200% 100%;animation:ov-flow 1.8s steps(14) infinite}}
@media (prefers-reduced-motion: reduce){.ov-step.ov-flowing::before{animation:none}}
table.ov-table tr.ov-lane>td:first-child{box-shadow:inset 3px 0 0 var(--chroma-2)}
.ov-lane-line{display:flex;flex-wrap:wrap;align-items:center;gap:4px 12px}
.ov-lane-tasks{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:4px 8px}
.ov-lane-name{font-weight:600}.ov-lane-stage{font-weight:600}
`;
