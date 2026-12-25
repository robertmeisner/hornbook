// The drawing of Fun mode (DH-2888): the state of now as HTML. The server writes the first state with it and the page
// every later one, so both show the same. Each thing a person can point at is a link that names itself, carries its place
// in `data-key` and says in `aria-description` what it is and what comes next (page.mjs shows those words in a bubble).
// Each part is a function in PARTS, so a later part is a file of its own and one line there.
import { agoOf, clockOf, flow, nowOf, strip } from './flow.mjs';
import { first, sentence, told, working, worthTelling } from './now.mjs';
import { amount } from './past.mjs';

const SHOWN = { waits: 3, lately: 6 };
export const escape = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
// A task's number stays on one line.
export const unbroken = (html) => html.replace(/\b[A-Z][A-Z0-9]*-\d+/g, '<span class="fun-id">$&</span>');
const words = (step) => String(step ?? '').replaceAll('-', ' ');
export const several = (state) => state.projects.length > 1;
const list = (parts) => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`);
// Every length of time on the page in one form.
export function minutes(n) {
  if (n === null || n === undefined) return null;
  if (n < 1) return 'under 1 min';
  return n < 60 ? `${n} min` : `${Math.floor(n / 60)} h ${n % 60} min`;
}
export const page = (key, rest) => `/p/${encodeURIComponent(key)}/${rest}`;
const runPage = (key, id) => page(key, `workflows/run/${encodeURIComponent(id)}`);
export const taskPage = (key, id) => page(key, `task/${encodeURIComponent(id)}`);
export const landingPage = (key, id) => page(key, `workflows/landing/${encodeURIComponent(id)}`);
// The space between its parts keeps its spoken name in words.
export const thing = (cls, key, href, about, inner, more = '') => `<a class="${cls}" data-key="${escape(key)}" href="${escape(href)}" aria-description="${escape(about)}"${more}>${inner.replace(/(<\/(?:b|span)>)(?=<span)/g, '$1 ')}</a>`;
export const folded = (key, items, shown, wrap) => wrap(items.slice(0, shown))
  + (items.length > shown ? `<details class="fun-more" data-key="more:${key}"><summary>${items.length - shown} more</summary>${wrap(items.slice(shown))}</details>` : '');
export const part = (name, title, inner) => `<section class="fun-part part-${name}" data-key="part:${name}" aria-labelledby="part-${name}"><h2 id="part-${name}" tabindex="-1">${title}</h2>${inner}</section>`;

// An agent is a small face with a ring that fills as its run goes through its steps.
function bot(run) {
  const at = run.steps.indexOf(run.step?.split(', ').at(-1)), share = at < 0 ? 0 : Math.round(((at + 1) / run.steps.length) * 100);
  return `<span class="fun-bot${run.stopped ? ' asleep' : ''}" style="--share:${share}%" aria-hidden="true"><span><i></i><i></i></span></span>`;
}
function aboutRun(run, project) {
  const at = run.steps.indexOf(run.step?.split(', ').at(-1)), next = at >= 0 ? run.steps[at + 1] : null;
  return [
    `An agent at work in ${project.name}: ${run.kind.toLowerCase()}${run.task ? ` of ${run.task}` : ''}.`,
    run.step ? `Its step is ${words(run.step)}${at >= 0 ? `, ${at + 1} of ${run.steps.length}` : ''}${run.stepMinutes === null ? '' : `, for ${minutes(run.stepMinutes)}`}.` : 'Its step is not on record.',
    run.model ? '' : 'Its model is not on record.',
    at < 0 ? '' : next ? `Next on its list: ${words(next)}.` : 'After this step the run ends.',
  ].filter(Boolean).join(' ');
}

const ASLEEP = bot({ steps: [], step: null, stopped: true });

const ABOUT_FIRST = {
  failed: 'This did not pass. Next, somebody looks at the reason and repairs it. Its page shows what happened.',
  stopped: 'This agent stands still and goes on by itself, or once somebody has answered. Its page shows what it waits for.',
  waits: 'Nothing goes on with this task until a person has answered. Its page shows what is asked.',
};
// Of an earlier time only what cannot be read is said here: what waited for a person then is not on record.
export function attention(state, view) {
  const items = first(state).filter((i) => i.kind === 'unknown' || !past(view));
  if (!items.length) return '';
  const of = (item) => state.projects.find((p) => p.key === item.project);
  const row = (item) => {
    const project = of(item), run = project.runs?.find((r) => r.id === item.run), task = item.task ?? run?.task ?? project.lately.find((e) => e.id === item.run)?.task;
    const title = run?.title ?? project.tasks?.find((t) => t.id === task)?.title;
    const inner = `<b>${escape(item.text)}</b>${title ? `<span class="fun-title">${escape(title)}</span>` : ''}${several(state) ? `<span class="fun-quiet">${escape(project.name)}</span>` : ''}`;
    const href = item.run ? runPage(item.project, item.run) : item.landing ? landingPage(item.project, item.landing) : taskPage(item.project, item.task);
    return `<li data-key="${escape(item.key)}">${thing(`fun-item ${item.kind}`, item.key, href, ABOUT_FIRST[item.kind], `${item.kind === 'stopped' && run ? bot(run) : ''}<span class="fun-words">${inner}</span>`)}</li>`;
  };
  const dark = items.filter((i) => i.kind === 'unknown'), waits = items.filter((i) => i.kind === 'waits');
  const alarms = items.filter((i) => i.kind !== 'unknown' && i.kind !== 'waits');
  const ul = (rows) => (rows.length ? `<ul class="fun-items">${rows.map(row).join('')}</ul>` : '');
  return part('first', alarms.length + waits.length ? 'Look here first' : 'Not known', ul(alarms) + folded('waits', waits, SHOWN.waits, ul)
    + (dark.length ? `<ul class="fun-dark">${dark.map((i) => `<li data-key="${escape(i.key)}">${escape(i.text)}</li>`).join('')}</ul>` : ''));
}

function agents(state, view) {
  const cards = state.projects.flatMap((project) => working(project).map((run) => thing('fun-agent', `run:${run.id}`, runPage(project.key, run.id), aboutRun(run, project),
    `${bot(run)}<span class="fun-words"><span class="fun-who"><b>${escape(run.kind)}${run.task ? ` of ${unbroken(escape(run.task))}` : ''}</b>${several(state) ? ` <span class="fun-quiet">${escape(project.name)}</span>` : ''}</span>`
    + `${run.title ? `<span class="fun-title">${escape(run.title)}</span>` : ''}<span class="fun-step">${run.step ? escape(words(run.step)) : past(view) ? '' : 'step not known'}</span>`
    + `<span class="fun-quiet">${[minutes(run.minutes) && `${minutes(run.minutes)} in all`, run.model && escape([run.model, run.effort].filter(Boolean).join(' '))].filter(Boolean).join(' · ')}</span>`
    + `${run.quietMinutes >= 10 ? `<span class="fun-still">no sign of life for ${minutes(run.quietMinutes)}</span>` : ''}</span>`)));
  return part('agents', 'Agents at work', cards.length ? `<div class="fun-agents">${cards.join('')}</div>` : `<p class="fun-rest">${ASLEEP} No agent is at work. A new one shows here as soon as it starts.</p>`);
}

function landings(state) {
  const cards = state.projects.filter((p) => p.landing).map((project) => {
    const l = project.landing, at = l.steps.indexOf(l.step), next = l.steps[at + 1];
    const files = l.done === null ? '' : `${l.done}${l.all === null ? '' : ` of ${l.all}`} test files done`;
    const bar = l.all ? `<span class="fun-bar" aria-hidden="true"><i style="width:${Math.min(100, (l.done / l.all) * 100).toFixed(1)}%"></i></span>` : '';
    const about = `A landing brings finished tasks into ${project.name} together, after the checks have passed on all of them. ${l.failed ? 'Its check failed, so somebody repairs it before it goes on.' : next ? `Next step: ${next.toLowerCase()}.` : l.steps.length ? 'After this step the tasks are in the project.' : ''}${l.left === null && l.done !== null ? ' How long it still takes is not known.' : ''}`;
    return thing(`fun-lane${l.failed || l.failures.length ? ' trouble' : ''}`, `landing:${project.key}`, landingPage(project.key, l.id), about,
      `<span class="fun-who"><b>${unbroken(escape(list(l.tasks))) || 'No task yet'}</b>${several(state) ? ` <span class="fun-quiet">${escape(project.name)}</span>` : ''}</span>`
      + `${l.steps.length ? `<span class="fun-steps">${l.steps.map((s, i) => `<span class="${i < at ? 'done' : i === at ? 'now' : ''}">${escape(s)}</span>`).join('')}</span>` : ''}`
      + `${l.doing ? `<span class="fun-step">${escape(l.doing)}</span>` : ''}${bar}`
      + `<span class="fun-quiet">${[files, minutes(l.minutes) && `${minutes(l.minutes)} so far`, l.left !== null && (l.left ? `about ${minutes(l.left)} left` : 'longer than the last one took')].filter(Boolean).join(' · ')}</span>`);
  });
  return part('landing', 'Landing', cards.length ? cards.join('') : '<p class="fun-rest">Nothing is landing. Built and reviewed tasks land together.</p>');
}

const NEXT = { run: 'Its page shows each step and how it ended.', landing: 'Its page shows what landed and how the checks went.', version: 'New runs start on this version.', accepted: 'The task is done.', step: 'The task’s page shows it with everything before it.' };
function lately(state, view) {
  const seen = new Set();
  const items = state.projects.flatMap((project) => project.lately.filter(worthTelling).map((event) => ({ event, project }))).sort((a, b) => (a.event.at < b.event.at ? 1 : -1))
    // The records of one task are one line, the newest.
    .filter(({ event, project }) => {
      if (event.kind !== 'step' && event.kind !== 'accepted') return true;
      const key = `${project.key}:${event.task}`;
      return !seen.has(key) && seen.add(key);
    });
  if (!items.length) return '';
  const row = ({ event, project }) => {
    const { text, kind, task } = told(event, project), key = `lately:${project.key}:${event.kind}:${event.id ?? event.task ?? event.release}:${event.at}`;
    const href = event.kind === 'run' ? runPage(project.key, event.id) : event.kind === 'landing' ? landingPage(project.key, event.id) : event.kind === 'version' ? page(project.key, 'setup') : taskPage(project.key, task);
    const ago = Math.max(0, Math.floor((Date.parse(state.at) - Date.parse(event.at)) / 60000));
    return `<li data-key="${escape(key)}">${thing(`fun-event ${kind}`, key, href, `${several(state) ? `This happened in ${project.name}. ` : ''}${NEXT[event.kind]}`, `${unbroken(escape(text))} <span class="fun-quiet">${ago ? `${minutes(ago)} ago` : 'just now'}</span>`)}</li>`;
  };
  return part('lately', past(view) ? 'In the ten minutes before' : 'In the last ten minutes', folded('lately', items, SHOWN.lately, (rows) => (rows.length ? `<ul class="fun-events">${rows.map(row).join('')}</ul>` : '')));
}

function machine(state) {
  const { cpu, places } = state.computer;
  const versions = state.projects.filter((p) => p.release).map((p) => thing('fun-version', `version:${p.key}`, page(p.key, 'setup'), `The version of hb that ${p.name} runs. The next one shows here as soon as it is active.`, `${several(state) ? `${escape(p.name)} ` : 'hb '}${escape(p.release)}`));
  const facts = [cpu === null ? '' : `Computer ${Math.round(cpu)}% busy`, places ? `${places.taken} of ${places.limit} test places taken` : ''].filter(Boolean);
  return `<footer class="fun-foot" data-key="part:foot">${versions.join('')}${facts.length ? `<span>${facts.join(' · ')}</span>` : ''}</footer>`;
}

// The finished work (DH-2890) is drawn by done.mjs, in the browser alone: it has its own answer and what a person has
// chosen or typed in it. `data-own` keeps the page's own drawing out of it.
export const FINISHED = '<div id="fun-done" data-key="finished" data-own><p class="fun-rest">Reading what was finished…</p></div>';
const finished = () => part('done', 'Finished, day by day', FINISHED);

const PARTS = [attention, flow, agents, finished, landings, lately, machine];
const past = (view) => (view.at ?? null) !== null;
// The state with what the history does not know either, so the page names it.
export function known(state, view) {
  const dark = new Map(view.history?.projects.map((p) => [p.key, p.unknown]));
  return { ...state, projects: state.projects.map((p) => ({ ...p, unknown: [...new Set([...p.unknown, ...(dark.get(p.key) ?? [])])] })) };
}
export function headline(state, view) {
  const then = past(view) ? `<span class="fun-then">${clockOf(view.at)}, ${agoOf(view.at, nowOf(view))}</span> ` : '';
  return `<h1 class="fun-now" id="fun-now-said" tabindex="-1">${then}${escape(sentence(state))}</h1>`;
}
// `view` is what the page adds to the state (flow.mjs names it); without it the state of now is drawn alone.
export function draw(state, view = {}) {
  const shown = known(state, view);
  const busy = view.history ? amount(view.history, Date.parse(state.at)) : state.projects.reduce((n, p) => n + working(p).length + (p.landing ? 1 : 0), 0);
  return `${headline(state, view)}<span class="fun-pulse${busy ? '' : ' still'}" style="--beat:${(6 / Math.sqrt(busy || 1)).toFixed(1)}s" aria-hidden="true"></span>`
    + `<div class="fun-parts" data-key="parts">${PARTS.map((draws) => draws(shown, view)).join('')}</div>${strip(view)}`;
}
