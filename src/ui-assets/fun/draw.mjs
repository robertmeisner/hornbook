// The drawing of Fun mode (DH-2888): the state of now as HTML. The server writes the first state with it and the page
// every later one, so both show the same. Each thing a person can point at is a link that names itself, carries its place
// in `data-key` and says in `aria-description` what it is and what comes next (page.mjs shows those words in a bubble).
// Each part is a function in PARTS, so a later part is a file of its own and one line there.
import { agoOf, clockOf, flow, nowOf, strip } from './flow.mjs';
import { mediaIcons } from './media-icons.mjs';
import { ELSEWHERE, ONLY_THERE, SWITCHED_OFF, allRemote, first, homes, landingNow, minutes, newest, once, quiet, remoteLine, remoteWords, sentence, told, unread, unreadOf, working, worthTelling } from './now.mjs';
import { joined } from './past.mjs';
import { beside, projects } from './projects.mjs';

export { minutes };
const SHOWN = { waits: 3, lately: 6 };
export const escape = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
// A task's number stays on one line.
export const unbroken = (html) => html.replace(/\b[A-Z][A-Z0-9]*-\d+/g, '<span class="fun-id">$&</span>');
const words = (step) => String(step ?? '').replaceAll('-', ' ');
export const several = (state) => state.projects.length > 1;
const list = (parts) => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`);
// The signs of the results a task or a run left (`['image']`), in words for a screen reader.
export const pictures = (kinds) => (kinds?.length ? `<span class="fun-kinds">${mediaIcons(new Set(kinds))}</span>` : '');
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
  check: 'This is in the project and is accepted once the check is made. Its page shows the whole check.',
};
// The failed attempts of a day that nothing has settled: the list it leads to shows exactly these.
export const openFailures = (n) => `${n} open failed attempt${n === 1 ? '' : 's'} in the last 24 hours`;
export const ABOUT_OPEN = 'These runs ended without success in the last 24 hours, and no later run or decision has settled them. The list says why each one stopped.';
// Of an earlier time only what cannot be read is said here: what waited for a person then is not on record.
export function attention(state, view) {
  const items = first(state).filter((i) => i.kind === 'unknown' || !past(view));
  const open = past(view) ? [] : state.projects.filter((p) => p.facts?.open);
  if (!items.length && !open.length) return '';
  const of = (item) => state.projects.find((p) => p.key === item.project);
  const row = (item) => {
    const project = of(item), run = project.runs?.find((r) => r.id === item.run), task = item.task ?? run?.task ?? project.lately.find((e) => e.id === item.run)?.task;
    const title = run?.title ?? project.tasks?.find((t) => t.id === task)?.title;
    const inner = `<b>${unbroken(escape(item.text))}${pictures(item.media)}</b>${title ? `<span class="fun-title">${escape(title)}</span>` : ''}${several(state) ? `<span class="fun-quiet">${escape(project.name)}</span>` : ''}`;
    const href = item.run ? runPage(item.project, item.run) : item.landing ? landingPage(item.project, item.landing) : taskPage(item.project, item.task);
    return `<li data-key="${escape(item.key)}">${thing(`fun-item ${item.kind}`, item.key, href, ABOUT_FIRST[item.check ? 'check' : item.kind], `${item.kind === 'stopped' && run ? bot(run) : ''}<span class="fun-words">${inner}</span>`)}</li>`;
  };
  const dark = items.filter((i) => i.kind === 'unknown'), waits = items.filter((i) => i.kind === 'waits');
  const alarms = items.filter((i) => i.kind !== 'unknown' && i.kind !== 'waits');
  const ul = (rows) => (rows.length ? `<ul class="fun-items">${rows.map((r) => (typeof r === 'string' ? r : row(r))).join('')}</ul>` : '');
  // The same failure can recur. Keep one summary per project, task and message with a link to each run.
  const groups = new Map(), visible = [];
  for (const item of alarms) {
    if (item.kind !== 'failed' || !item.run) { visible.push(item); continue; }
    const lately = of(item).lately, alarm = lately.find((e) => e.kind === 'run' && e.id === item.run);
    const key = JSON.stringify([item.project, alarm?.task, item.text]);
    if (!groups.has(key)) { groups.set(key, []); visible.push(groups.get(key)); }
    const group = groups.get(key);
    group.push(item);
    // first() keeps only the latest alarm for a task. Expand its history here, without changing the live count.
    if (!alarm?.task) continue;
    const runs = lately.filter((e) => e.kind === 'run' && e.task === alarm.task);
    for (const e of runs) {
      if (e.at >= alarm.at || e.verdict !== alarm.verdict || e.name !== alarm.name || e.says !== alarm.says) continue;
      if (runs.some((r) => r.at > e.at && ['passed', 'cancelled'].includes(r.verdict))) continue;
      if (!group.some((i) => i.run === e.id)) group.push({ ...item, key: `failed:${e.id}`, run: e.id });
    }
  }
  const grouped = visible.map((entry) => {
    if (!Array.isArray(entry)) return entry;
    const first = entry[0];
    if (entry.length === 1) return first;
    const title = several(state) ? `${of(first).name} · ${first.text}` : first.text;
    return `<li data-key="failures:${escape(first.key)}"><details class="fun-more" data-key="more:${escape(first.key)}"><summary>${escape(title)} · ${entry.length} runs</summary>${ul(entry.map((item, i) => ({ ...item, text: `${i + 1}. ${item.text}` })))}</details></li>`;
  });
  const failures = open.map((p) => `<li data-key="open:${escape(p.key)}">${thing('fun-item failed', `open:${p.key}`, page(p.key, 'workflows?ended=open'), ABOUT_OPEN, `<span class="fun-words"><b>${openFailures(p.facts.open)}</b>${several(state) ? `<span class="fun-quiet">${escape(p.name)}</span>` : ''}</span>`)}</li>`);
  return part('first', alarms.length + failures.length + waits.length ? 'Look here first' : 'Not known', ul([...grouped, ...failures]) + folded('waits', waits, SHOWN.waits, ul)
    + (dark.length ? `<ul class="fun-dark">${dark.map((i) => `<li data-key="${escape(i.key)}">${i.page ? `<a href="${escape(page(i.project, i.page))}">${escape(i.text)}</a>` : escape(i.text)}</li>`).join('')}</ul>` : ''));
}

// Why a part shows nothing: `none` is what it says where this computer is known to be the one that works. Beside a project
// in remote mode it speaks of this computer alone.
export const rest = (state, none, more = '') => (allRemote(state) ? (state.projects.some((p) => p.remote.recorded) ? ONLY_THERE : SWITCHED_OFF) : `${none}${state.projects.some((p) => p.remote) ? ' on this computer' : ''}.${more && ` ${more}`}`);

// A task that another computer builds (DH-3081): the backlog names no step, no model and no sign of life of it.
const built = (run, project, state) => thing('fun-agent', `elsewhere:${project.key}:${run.task}`, taskPage(project.key, run.task), `${run.task} of ${project.name} is ${ELSEWHERE}. The backlog says who took it and when; its steps are known only there. It leaves this list once the backlog holds the end of the build, or when nothing was heard of it for hours.`,
  `${bot(run)}<span class="fun-words"><span class="fun-who"><b>${run.kind} of ${unbroken(escape(run.task))}</b>${several(state) ? ` <span class="fun-quiet">${escape(project.name)}</span>` : ''}</span>`
  + `${run.title ? `<span class="fun-title">${escape(run.title)}</span>` : ''}<span class="fun-step">${ELSEWHERE}</span><span class="fun-quiet">taken by ${escape(run.holder)} ${minutes(run.minutes)} ago</span></span>`);

// The tasks elsewhere of which nothing was heard for hours (DH-3104), in one line that opens. Whether the work goes on nobody here knows.
function left(state) {
  const rows = state.projects.flatMap((project) => quiet(project).map((b) => `<li data-key="${escape(`quiet:${project.key}:${b.task}`)}">${thing('fun-event', `quiet:${project.key}:${b.task}`, taskPage(project.key, b.task), `${b.task} of ${project.name} was taken on another computer, and the backlog holds no newer record of who took it. Whether the work goes on is not known here. With a new record its card comes back.`,
    `<b>${unbroken(escape(b.task))}</b> ${escape(b.title ?? '')} <span class="fun-quiet">${several(state) ? `${escape(project.name)}: ` : ''}taken by ${escape(b.holder)}, nothing heard for ${minutes(b.quiet)}</span>`)}</li>`));
  return rows.length ? `<details class="fun-more" data-key="more:quiet"><summary>${rows.length} ${rows.length === 1 ? 'task' : 'tasks'} taken on another computer, nothing heard lately</summary><ul class="fun-events">${rows.join('')}</ul></details>` : '';
}

function agents(state, view) {
  // The backlog's report alone tells of a build elsewhere, and what waits for a person comes with it. Of an earlier time none is told, so nothing is missing there.
  const far = allRemote(state) && !past(view), blind = !past(view) && state.projects.some((p) => unread(p) || (far && p.waiting === null));
  const lost = several(state) && escape(unreadOf(state));
  const unseen = blind ? `Builds on another computer are not known until ${lost ? `${lost} ${lost.startsWith('the backlogs') ? 'are' : 'is'}` : `${several(state) ? 'every' : 'the'} backlog is`} read.` : '', fold = left(state);
  const none = far ? unseen || (fold ? 'No agent is known to be at work.' : 'No build on another computer is on record.') : blind ? `No agent is at work that hb ui knows of. ${unseen}` : rest(state, 'No agent is at work', 'A new one shows here as soon as it starts.');
  const cards = state.projects.flatMap((project) => working(project).map((run) => (run.elsewhere ? built(run, project, state) : thing('fun-agent', `run:${run.id}`, runPage(project.key, run.id), aboutRun(run, project),
    `${bot(run)}<span class="fun-words"><span class="fun-who"><b>${escape(run.kind)}${run.task ? ` of ${unbroken(escape(run.task))}` : ''}</b>${several(state) ? ` <span class="fun-quiet">${escape(project.name)}</span>` : ''}</span>`
    + `${run.title ? `<span class="fun-title">${escape(run.title)}</span>` : ''}<span class="fun-step">${run.step ? escape(words(run.step)) : past(view) ? '' : 'step not known'}</span>`
    + `<span class="fun-quiet">${[minutes(run.minutes) && `${minutes(run.minutes)} in all`, run.model && escape([run.model, run.effort].filter(Boolean).join(' '))].filter(Boolean).join(' · ')}</span>`
    + `${run.over ? `<span class="fun-still">over usual by ${minutes(run.over)}</span>` : ''}${run.quietMinutes >= 10 ? `<span class="fun-still">no sign of life for ${minutes(run.quietMinutes)}</span>` : ''}</span>`))));
  return part('agents', 'Agents at work', `${cards.length ? `<div class="fun-agents">${cards.join('')}</div>` : `<p class="fun-rest">${ASLEEP} ${none}</p>`}${cards.length && unseen ? `<p class="fun-quiet">${unseen}</p>` : ''}${fold}${several(state) || past(view) ? '' : beside(state)}`);
}

function landings(state) {
  const cards = state.projects.filter(landingNow).map((project) => {
    const l = project.landing, at = l.steps.indexOf(l.step), next = l.steps[at + 1];
    const files = l.done === null ? '' : `${l.done}${l.all === null ? '' : ` of ${l.all}`} test files done`;
    const bar = l.all ? `<span class="fun-bar" aria-hidden="true"><i style="width:${Math.min(100, (l.done / l.all) * 100).toFixed(1)}%"></i></span>` : '';
    const about = `A landing brings finished tasks into ${project.name} together, after the checks have passed on all of them. ${l.failed ? 'Its check failed, so somebody repairs it before it goes on.' : next ? `Next step: ${next.toLowerCase()}.` : l.steps.length ? 'After this step the tasks are in the project.' : ''}${l.left === null && l.done !== null ? ' How long it still takes is not known.' : ''}`;
    return thing(`fun-lane${l.failed || l.failures.length ? ' trouble' : ''}`, `landing:${project.key}`, landingPage(project.key, l.id), about,
      `<span class="fun-who"><b>${unbroken(escape(list(l.tasks)))}</b>${several(state) ? ` <span class="fun-quiet">${escape(project.name)}</span>` : ''}</span>`
      + `${l.steps.length ? `<span class="fun-steps">${l.steps.map((s, i) => `<span class="${i < at ? 'done' : i === at ? 'now' : ''}">${escape(s)}</span>`).join('')}</span>` : ''}`
      + `${l.doing ? `<span class="fun-step">${escape(l.doing)}</span>` : ''}${bar}`
      + `<span class="fun-quiet">${[files, minutes(l.minutes) && `${minutes(l.minutes)} so far`, l.left !== null && (l.left ? `about ${minutes(l.left)} left` : 'longer than the last one took')].filter(Boolean).join(' · ')}</span>`);
  });
  return part('landing', 'Landing', cards.length ? cards.join('') : `<p class="fun-rest">${rest(state, 'Nothing is landing', 'Built and reviewed tasks land together.')}</p>`);
}

const NEXT = { run: 'Its page shows each step and how it ended.', landing: 'Its page shows what landed and how the checks went.', version: 'New runs start on this version.', accepted: 'The task is done.', step: 'The task’s page shows it with everything before it.' };
function lately(state, view) {
  const since = (event) => Math.max(0, Math.floor((Date.parse(state.at) - Date.parse(event.at)) / 60000)), down = (a, b) => (a.at < b.at ? 1 : -1);
  // The checkouts of one backlog make one list, so the end of a run in one and a record in the other are one line too.
  const home = homes(state.projects), all = (h) => state.projects.filter((p, i) => home[i] === h).flatMap((project) => project.lately.filter(worthTelling).map((event) => ({ event, project }))).sort((a, b) => down(a.event, b.event));
  const items = [...new Set(home)].flatMap((h) => { const own = all(h), kept = new Set(newest(own.map((x) => x.event), 60000)); return own.filter((x) => kept.has(x.event)); }).sort((a, b) => down(a.event, b.event));
  if (!items.length) return '';
  const row = ({ event, project }) => {
    const { text, kind, task } = told(event, project), key = `lately:${project.key}:${event.kind}:${event.id ?? event.task ?? event.release}:${event.at}`;
    const href = event.kind === 'run' ? runPage(project.key, event.id) : event.kind === 'landing' ? landingPage(project.key, event.id) : event.kind === 'version' ? page(project.key, 'setup') : taskPage(project.key, task);
    const ago = since(event);
    return `<li data-key="${escape(key)}">${thing(`fun-event ${kind}`, key, href, `${several(state) ? `This happened in ${project.name}. ` : ''}${NEXT[event.kind]}`, `${unbroken(escape(text))} <span class="fun-quiet">${ago ? `${minutes(ago)} ago` : 'just now'}</span>`)}</li>`;
  };
  return part('lately', past(view) ? 'In the ten minutes before' : 'In the last ten minutes', folded('lately', items, SHOWN.lately, (rows) => (rows.length ? `<ul class="fun-events">${rows.map(row).join('')}</ul>` : '')));
}

function machine(state) {
  if (allRemote(state)) return '';
  const { cpu, places } = state.computer;
  const versions = state.projects.filter((p) => p.release).map((p) => thing('fun-version', `version:${p.key}`, page(p.key, 'setup'), `The version of hb that ${p.name} runs. The next one shows here as soon as it is active.`, `${several(state) ? `${escape(p.name)} ` : 'hb '}${escape(p.release)}`));
  const facts = [cpu === null ? '' : `Computer ${Math.round(cpu)}% busy`, places ? `${places.taken} of ${places.limit} test places taken` : '', several(state) ? '' : escape(state.projects[0].facts?.pump)].filter(Boolean);
  return `<footer class="fun-foot" data-key="part:foot">${versions.join('')}${facts.length ? `<span>${facts.join(' · ')}</span>` : ''}</footer>`;
}

// The finished work (DH-2890) is drawn by done.mjs, in the browser alone: it has its own answer and what a person has
// chosen or typed in it. `data-own` keeps the page's own drawing out of it.
export const FINISHED = '<div id="fun-done" data-key="finished" data-own><p class="fun-rest">Reading what was finished…</p></div>';
const finished = () => part('done', 'Finished, day by day', FINISHED);

const PARTS = [attention, flow, agents, projects, finished, landings, lately, machine];
export const past = (view) => (view.at ?? null) !== null;
// The state with what the history does not know either, so the page names it.
export function known(state, view) {
  const dark = new Map(view.history?.projects.map((p) => [p.key, p.unknown]));
  return { ...state, projects: state.projects.map((p) => ({ ...p, unknown: [...new Set([...p.unknown, ...(dark.get(p.key) ?? [])])] })) };
}
export function headline(state, view) {
  // How old each backlog is stands on the page of its project, and an earlier time has no such age.
  const away = !allRemote(state) ? '' : several(state) || past(view) ? remoteWords(state.projects.map((p) => p.remote)) : remoteLine(state.projects[0].remote, state.at);
  const then = past(view) ? `<span class="fun-then">${clockOf(view.at)}, ${agoOf(view.at, nowOf(view))}</span> ` : '';
  // DH-3105: a long sentence of several projects is set smaller and wider, so that it takes two lines on a desktop and not three.
  const now = sentence(state);
  return `<h1 class="fun-now${several(state) && now.length > 90 ? ' long' : ''}" id="fun-now-said" tabindex="-1">${then}${escape(now)}</h1>${away ? `<p class="fun-quiet" data-key="remote">${escape(away)}</p>` : ''}`;
}
// `view` is what the page adds to the state (flow.mjs names it); without it the state of now is drawn alone.
export function draw(state, view = {}) {
  // The part Projects tells each checkout for itself; every other part tells a backlog once.
  const whole = known(state, view), shown = once(whole);
  if (view.history) view = { ...view, history: joined(view.history, state.projects) };
  return `${headline(shown, view)}<div class="fun-parts" data-key="parts">${PARTS.map((draws) => draws(draws === projects ? whole : shown, view)).join('')}</div>${strip(view)}`;
}
