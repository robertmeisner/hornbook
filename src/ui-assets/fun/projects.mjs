// The part Projects of Live (DH-2959): every project side by side, each row with what waits, runs, is paused and was finished,
// the tasks at each stage with the one where work piles up, and what runs on its other systems. A figure leads to the view
// of its project that lists it. Of an earlier time none of it is on record.
import { ABOUT_OPEN, escape, openFailures, page, part, past, several, thing } from './draw.mjs';
import { elsewhere, landingNow, remoteWords, stopped, unread, working } from './now.mjs';
import { stageName } from './stage-names.mjs';

const ALL_RUNS = '<a data-key="all-systems" href="/combined-runs">Runs on all systems</a>';
const UNUSABLE = '<p class="fun-quiet" data-key="reports">Connected reports unavailable. Check HB_UI_SOURCES.</p>';
// A state without the facts, as one of an earlier version of the panel, tells none of them.
const factsOf = (p) => ({ done: null, pile: null, others: [], open: null, ...p.facts });

// What a connected report says and how old it is.
const report = ({ text, href, title, seconds }) => `<span class="fun-report">${thing('', `report:${href}`, href, title, escape(text))}${seconds === null ? '' : ` <span class="fun-quiet">${seconds} s ago</span>`}</span>`;

// What runs on the other systems of the one project that is shown, under its agents.
export function beside({ systems, projects: [project] }) {
  const { others } = factsOf(project);
  if (!systems) return '';
  if (!systems.usable) return UNUSABLE;
  return others.length ? `<p class="fun-beside" data-key="reports">On its other systems: ${others.map(report).join(' · ')} · ${ALL_RUNS}</p>` : '';
}

function figures(p) {
  const facts = factsOf(p), away = elsewhere(p).length > 0, runs = p.runs || away ? working(p).length || (unread(p) ? null : 0) : null, figure = (id, rest, about, value, words) => thing('fun-figure', `project:${p.key}:${id}`, page(p.key, rest), about, value === null ? `${words} <b>not known</b>` : `<b>${value}</b> ${words}`);
  return [
    p.sameAs ? '' : figure('waiting', 'tasks', `The tasks of ${p.name} that wait for a person.`, p.waiting === null ? null : new Set(p.waits.map((w) => w.task)).size, 'waiting'),
    // Workflows lists the runs of this computer, so with a build on another one the figure leads to the cards.
    p.remote && !away ? '' : figure('running', away ? 'live#part-agents' : 'workflows', `The agents at work in ${p.name}${away ? ', on this computer and on others' : ''}${landingNow(p) ? ' and its open landing' : ''}.`, runs, `${runs === 1 ? 'run' : 'runs'}${p.landing ? ' · 1 landing' : ''}`),
    p.remote ? thing('fun-figure', `project:${p.key}:remote`, page(p.key, 'workflows'), remoteWords([p.remote]), 'remote mode') : '',
    p.remote ? '' : figure('paused', 'workflows', `The runs of ${p.name} that stand still until somebody answers or a limit resets.`, p.runs && stopped(p).length, 'paused'),
    p.sameAs ? '' : figure('done', 'live#part-done', `What was finished in ${p.name} in the last 24 hours, day by day.`, facts.done, 'done in 24 h'),
  ].join('');
}

function stages(p) {
  if (p.sameAs) return `<p class="fun-quiet">Same backlog as ${escape(p.sameAs)}, which tells its tasks.</p>`;
  if (!p.stages) return `<p class="fun-quiet">${p.unknown.includes('its backlog is still being read') ? 'its tasks are still being read' : 'its tasks cannot be read'}</p>`;
  const { pile } = factsOf(p);
  return `<ol class="stage-strip strip-compact" aria-label="Tasks per stage of ${escape(p.name)}">${Object.entries(p.stages).map(([stage, n]) => {
    const here = stage === pile?.stage;
    return `<li data-stage="${stage}" data-key="stage:${stage}">${thing(`strip-tile${here ? ' strip-pile' : ''}${n ? '' : ' strip-zero'}`, `project:${p.key}:stage:${stage}`, page(p.key, `tasks?layout=board#stage-${stage}`), `The tasks of ${p.name} at the stage ${stageName(stage)} (${stage}).${here ? ` Work piles up here: ${pile.note}.` : ''}`,
      `<span class="strip-name">${stageName(stage)}</span> <span class="strip-count">${n}</span>${here ? ' <span class="strip-note">piles up here</span>' : ''}`)}</li>`;
  }).join('')}</ol>${pile ? `<p class="fun-quiet">${stageName(pile.stage)}: ${escape(pile.note)}.</p>` : ''}`;
}

function row(p) {
  const facts = factsOf(p), open = facts.open ? thing('fun-open', `project:${p.key}:open`, page(p.key, 'workflows?ended=open'), ABOUT_OPEN, openFailures(facts.open)) : '';
  const more = [...facts.others.map(report), open].filter(Boolean);
  return `<li class="fun-project" data-key="project:${escape(p.key)}"><div class="fun-figures">${thing('fun-name-of', `project:${p.key}`, page(p.key, 'live'), `${p.name} alone in Live.`, escape(p.name))}${figures(p)}</div>${more.length ? `<p class="fun-beside">${more.join(' · ')}</p>` : ''}${stages(p)}</li>`;
}
// A project that is connected and not listed in this panel: its report is all that is known of it.
const unlisted = (s) => `<li class="fun-project" data-key="unlisted:${escape(s.href)}"><p class="fun-beside"><b>${escape(s.project)}</b> <span class="fun-quiet">${escape(s.where)}</span> ${report(s)}</p></li>`;

export function projects(state, view) {
  const { systems } = state, far = systems?.unlisted ?? [];
  if (!several(state) && !far.length) return '';
  // The stations of all projects lead here, also while an earlier time is shown.
  if (past(view)) return part('projects', 'Projects', '<p class="fun-rest">How the projects compare is known for now only.</p>');
  return part('projects', 'Projects', `<ul class="fun-projects">${state.projects.map(row).join('')}${far.map(unlisted).join('')}</ul>${!systems ? '' : systems.usable ? `<p class="fun-quiet">${ALL_RUNS}</p>` : UNUSABLE}`);
}
