// DH-1775: the read-only Pipeline view of hb ui at `/p/<project>/pipeline`: one picture of where the tasks stand (a block
// per stage with its count and where work piles up), the open lane (its tasks on one track, the tasks it left out beside
// it, its check and next step) and the reviewed tasks waiting at VERIFY, ready for the next lane or grouped by the files
// their recorded conflicts share. It reads the page's kept task list and the lane state files under the project's state
// folder (laneState, laneConflicts); it starts no process and offers no action: decisions are made in chat.
import { age, listArgs, errorView } from './ui-backlog.mjs';
import { STAGES, dateText, escapeHtml as esc, howLink, taskLink } from './ui-components.mjs';
import { fromMemory } from './ui-reads.mjs';
import { laneConflicts, laneState } from './lane.mjs';
import { priorityRank } from '../components/backlog/lib/groom.mjs';

// The stages between an idea and done, where work is in flight; only these get a bar and can pile up.
const OPEN = STAGES.slice(1, -1);
export const LEAD = 'See where the tasks stand, what the open lane holds and which reviewed tasks wait to land.';

const idNumber = (id) => Number(/(\d+)$/.exec(id)?.[1] ?? Infinity);
const when = (at) => (at ? `<time datetime="${esc(at)}">${esc(String(at).replace('T', ' ').slice(0, 16))} UTC</time>` : 'at a time not recorded');
// DH-1887: how long ago a conflict left its task out, in the Tasks board's age form, the exact UTC time on hover.
const leftOut = (at, now) => { const a = age(at, now); return a ? `left out <time datetime="${esc(at)}" title="${esc(dateText(at))} UTC">${a} ago</time>` : `left out ${when(at)}`; };
const files = (list) => list.map((f) => `<code>${esc(f)}</code>`).join(' ');
const oneLine = (key, title, anchor, text) => `<section class="pl-panel"><div class="pl-line"><h2>${title}</h2>${howLink(key, 'pipeline', anchor)}<span class="pl-none">${text}</span></div></section>`;
const panel = (key, title, anchor, html) => `<section class="pl-panel"><div class="pl-head"><h2>${title}</h2>${howLink(key, 'pipeline', anchor)}</div>${html}</section>`;

// A node marker: a filled circle with a tick for a clean merge, a ring with a bang for a differing patch or a task left out.
const MARK = {
  clean: '<svg class="pl-mark" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><circle cx="8" cy="8" r="7" fill="var(--ok)"/><path d="M4.6 8.2 7 10.5l4.4-4.8" fill="none" stroke="var(--panel)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  warn: '<svg class="pl-mark" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><circle cx="8" cy="8" r="6.2" fill="var(--panel)" stroke="var(--warn)" stroke-width="1.6"/><path d="M8 4.6v4.2M8 11.2v.1" stroke="var(--warn)" stroke-width="1.8" stroke-linecap="round"/></svg>',
};

// One block per stage from IDEA to DONE with its count; the open stages' bars scale to the largest open count, and the
// open stage holding the most tasks (the later one on a tie) piles up.
function stagesPanel(key, tasks) {
  const count = new Map(STAGES.map((s) => [s, 0]));
  for (const t of tasks) if (count.has(t.stage)) count.set(t.stage, count.get(t.stage) + 1);
  const max = Math.max(0, ...OPEN.map((s) => count.get(s)));
  const pile = max ? OPEN.findLast((s) => count.get(s) === max) : null;
  const blocks = STAGES.map((s) => {
    const n = count.get(s), bar = OPEN.includes(s) ? `<span class="pl-bar"><span style="width:${max ? Math.round((n / max) * 100) : 0}%"></span></span>` : '';
    return `<li class="pl-stage${s === pile ? ' pl-pile' : ''}" data-stage="${s}"><span class="pl-stage-name">${s}</span><span class="pl-count">${n}</span>${bar}${s === pile ? '<span class="pl-pile-note">piles up here</span>' : ''}</li>`;
  });
  return panel(key, 'Stages', 'stages', `<ol class="pl-stages" aria-label="Tasks per stage">${blocks.join('')}</ol>`);
}

// The open lane's steps on one track in lane order, the tasks it left out beside it, its check and its next step.
function lanePanel(key, state) {
  if (state.problem) return oneLine(key, 'Open lane', 'open-lane', `The open lane's state cannot be read: ${esc(state.problem)}.`);
  if (!state.lane) return oneLine(key, 'Open lane', 'open-lane', 'No open lane.');
  const nodes = state.steps.map((s) => `<li class="pl-node ${s.samePatch ? 'pl-clean' : 'pl-differs'}">${MARK[s.samePatch ? 'clean' : 'warn']}${taskLink(key, s.task)}<span class="pl-state">${s.samePatch ? 'merged cleanly' : 'patch differs, land needs its recheck'}</span></li>`);
  const off = state.conflicts.map((c) => `<li class="pl-node pl-off">${MARK.warn}${taskLink(key, c.task)}<span class="pl-state">left out, conflict on ${files(c.files ?? [])}, ${when(c.at)}</span></li>`);
  return panel(key, 'Open lane', 'open-lane', `<p class="pl-sub">Lane <code>${esc(state.lane)}</code> for <code>${esc(state.integration)}</code></p>
${nodes.length ? `<ol class="pl-track" aria-label="Tasks in lane order">${nodes.join('')}</ol>` : '<p class="pl-sub">No task joined the lane.</p>'}
${off.length ? `<ul class="pl-offs" aria-label="Tasks the lane left out">${off.join('')}</ul>` : ''}
<dl class="pl-facts"><dt>Lane check</dt><dd>${esc(state.checks)}, ${esc(state.stage)} ${when(state.since)}</dd><dt>Next</dt><dd><code>${esc(state.next)}</code></dd></dl>`);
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

// DH-1857: Chromatic Motion. The stage strip is a light trail: one hairline runs through the open stages' glass blocks
// (each bar's track reaches half the gap past its block, so neighbours meet) and each count is a streak that fades in
// from its tail; the lane's steps are joined by chroma links. The pile-up, the open lane's conflicts and the task to repair
// first keep the warning colour (DH-1887: a waiting conflict group's card does not).
export const PIPELINE_STYLE = `.pl-panel{margin:0 0 18px;padding:16px 20px;background:var(--glass);border:1px solid var(--glass-line);border-radius:var(--radius-lg);box-shadow:var(--shadow),var(--glass-hi)}
.pl-head,.pl-line{display:flex;flex-wrap:wrap;align-items:baseline;gap:8px}.pl-head{margin:0 0 12px}.pl-panel h2{margin:0;font-size:var(--text-lg)}
.pl-none,.pl-sub{color:var(--muted);font-size:14px}.pl-sub{margin:0 0 8px}
.pl-stages{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:8px}
.pl-stage{position:relative;display:flex;flex-direction:column;gap:4px;padding:10px 12px 12px;background:var(--glass-2);border:1px solid var(--glass-line);border-radius:var(--radius);flex:1 1 0;min-width:max-content}
.pl-stage-name{font-size:12px;font-weight:600;letter-spacing:.06em;color:var(--muted);white-space:nowrap;overflow-wrap:normal}.pl-count{font-family:var(--font-title);font-size:26px;font-weight:700;line-height:1.15;letter-spacing:-.02em;font-variant-numeric:tabular-nums}
.pl-bar{display:block;height:4px;margin:2px -17px 0;padding:0 17px;background:linear-gradient(var(--glass-line),var(--glass-line)) 0 50%/100% 2px no-repeat}.pl-bar>span{display:block;height:100%;border-radius:999px;background:linear-gradient(90deg,transparent,var(--chroma-1) 35%,var(--chroma-2) 70%,var(--chroma-3));box-shadow:0 0 10px color-mix(in srgb,var(--chroma-3) 70%,transparent)}
.pl-pile{border-color:var(--warn);box-shadow:inset 0 -3px 0 var(--warn),0 10px 28px -14px var(--warn)}.pl-pile .pl-bar>span{background:linear-gradient(90deg,transparent,var(--warn) 60%);box-shadow:0 0 10px color-mix(in srgb,var(--warn) 70%,transparent)}.pl-pile-note{font-size:12px;font-weight:650;color:var(--warn)}
.pl-panel .task-link{white-space:nowrap;overflow-wrap:normal;flex:none}
.pl-track{list-style:none;margin:0;padding:4px 0;display:flex;flex-wrap:wrap;gap:0}
.pl-node{display:flex;align-items:center;gap:6px;font-size:14px}.pl-node .pl-state{min-width:0}.pl-offs .pl-node{align-items:flex-start}
.pl-track .pl-node{flex:0 1 auto;min-width:0;padding:8px 0}
.pl-track .pl-node::after{content:"";flex:0 0 26px;height:2px;margin:0 8px 0 2px;border-radius:2px;background:linear-gradient(90deg,var(--chroma-1),var(--chroma-2),var(--chroma-3));box-shadow:0 0 8px color-mix(in srgb,var(--chroma-2) 60%,transparent)}.pl-track .pl-node:last-child::after{display:none}
.pl-mark{flex:0 0 16px}.pl-state{color:var(--muted)}.pl-differs .pl-state,.pl-off .pl-state{color:var(--warn)}
.pl-offs{list-style:none;margin:8px 0 0 24px;padding:8px 0 0 12px;border-left:2px dashed var(--warn);display:flex;flex-direction:column;gap:6px}
.pl-facts{display:grid;grid-template-columns:max-content 1fr;gap:4px 12px;margin:14px 0 0;padding-top:10px;border-top:1px solid var(--glass-line);font-size:14px}.pl-facts dt{color:var(--muted)}.pl-facts dd{margin:0;min-width:0;overflow-wrap:anywhere}
.pl-panel h3{margin:0 0 8px;font-size:14px}.pl-chips{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:6px}
.pl-chips li{padding:2px 10px;background:var(--glass-2);border:1px solid var(--glass-line);border-radius:999px;transition:border-color .2s,box-shadow .2s}.pl-chips li:hover{border-color:color-mix(in srgb,var(--accent) 45%,transparent);box-shadow:var(--glow)}
.pl-groups{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,300px),1fr));align-items:start;gap:10px;margin-top:14px}
.pl-group{padding:12px 14px;background:var(--glass-2);border:1px solid var(--glass-line);border-radius:var(--radius);min-width:0}
.pl-members{margin:0;padding-left:20px;display:flex;flex-direction:column;gap:4px;font-size:14px}.pl-members .pl-state{display:block;font-size:13px}
.pl-first{color:var(--warn);font-size:12px}.pl-panel code{overflow-wrap:anywhere}
@media (prefers-reduced-motion: no-preference){@supports (animation-timeline: scroll()){.pl-panel:nth-of-type(2),.pl-ready,.pl-group{animation:hb-reveal linear both;animation-timeline:view();animation-range:entry 0px entry min(160px,100%)}.pl-group:nth-child(even){animation-range:entry min(40px,25%) entry min(200px,100%)}}}
@media (max-width:600px){.pl-track{flex-direction:column;gap:4px;margin-left:7px;border-left:2px solid;border-image:linear-gradient(180deg,var(--chroma-1),var(--chroma-2),var(--chroma-3)) 1}.pl-track .pl-node{padding:2px 0;margin-left:-9px}.pl-track .pl-node::after{display:none}.pl-panel{padding:12px}.pl-facts{grid-template-columns:1fr}}`;

// What the page shows on `/p/<project>/pipeline`; `now` is the page clock that ages closed lanes' conflicts.
export function pipelineView(project, { read, now }) {
  const tasks = read(listArgs(project)).tasks ?? [];
  let state;
  try { state = laneState(project.dir); } catch (e) { state = { lane: null, problem: String(e?.message ?? e).split('\n')[0] }; }
  const conflicts = laneConflicts(project.dir, { now });
  return `<h1>Pipeline</h1>${howLink(project.key, 'pipeline', 'pipeline')}
<p class="lead">${LEAD}</p>
${stagesPanel(project.key, tasks)}
${lanePanel(project.key, state)}
${verifyPanel(project.key, tasks, state, conflicts, now)}`;
}

export const PIPELINE_VIEW = {
  id: 'pipeline', label: 'Pipeline', manual: 'pipeline', style: PIPELINE_STYLE, lead: LEAD, keepOnSwitch: true,
  icon: '<svg class="icon pipeline" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="3" cy="8" r="1.8"/><circle cx="8" cy="8" r="1.8"/><circle cx="13" cy="8" r="1.8"/><path d="M4.8 8h1.4M9.8 8h1.4"/></svg>',
  help: '<strong>Pipeline</strong> draws where the tasks stand: a block per stage with its count and where work piles up, '
    + "the open lane's tasks on one track with those it left out beside it, and the reviewed tasks waiting at VERIFY, ready or grouped by the files they conflict on. "
    + 'It reads only the task list and the recorded lane state and runs nothing; a conflict shown is one the open lane or a lane of the last 24 hours recorded.',
  route: async ({ project, parts, read, ctx }) => {
    if (parts[2] !== 'pipeline' || parts.length !== 3) return null;
    if (project.error) return errorView(project, project.error);
    return pipelineView(project, { read: await fromMemory(project, read, [listArgs(project)]), now: ctx?.now ?? Date.now() });
  },
};
