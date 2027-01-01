// The card about a thing that was chosen in a 3D world of Fun mode or in the list beside it (DH-2895): its words and the
// way to its page, made of the same facts the world was told (world-facts.mjs). Pure. The names of things are those of
// components/fun-worlds/STATE.md. Told of all projects (`project` is null), a number, a run and a landing begin with the key
// of their project (inProject() in world-facts.mjs) and lead there; a station leads to the numbers of all.
import { escape, folded, landingPage, minutes, page, taskPage } from './draw.mjs';
import { clockOf } from './flow.mjs';
import { ONLY_THERE } from './now.mjs';

const SHOWN = 8;
const STAGE = { idea: 'IDEA', refine: 'REFINING', ready: 'READY', build: 'IMPLEMENTING', review: 'REVIEW', waiting: 'VERIFY', landing: 'VERIFY', accept: 'ACCEPTANCE', done: 'DONE' };
const count = (n, one) => `${n.toLocaleString('en')} ${one}${n === 1 ? '' : 's'}`;
// A part of the plain page, as a world draws none; told of all projects, a thing without a page of its own leads there.
const live = (key, part = '') => `${key === null ? '/live' : page(key, 'live')}?world=plain${part && `#part-${part}`}`;
const board = (key, station) => (key === null ? live(key, station === 'done' ? 'done' : 'projects') : page(key, `tasks?layout=board#stage-${STAGE[station]}`));
const own = (project, id) => (project === null ? [id.slice(0, id.indexOf(':')), id.slice(id.indexOf(':') + 1)] : [project, id]);
const runPage = (key, run) => page(key, `workflows/run/${encodeURIComponent(run)}`);
const setup = (key) => (key === null ? live(key) : page(key, 'setup'));
const nameOf = (state, station) => state.stations.find((s) => s.key === station)?.name;
const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
const when = (time) => `${day.format(time)}, ${clockOf(time)}`;
const forLong = (n) => (n === null ? null : `for ${minutes(n)}`);
const taskLinks = (keys) => keys.map((key) => ({ id: `task:${key}`, words: key }));

const ABOUT = {
  task(id, { state, finished, project }) {
    const t = state.tasks.find((x) => x.key === id), was = finished.get(id);
    if (!t && !was) return null;
    const base = { name: id, title: (t ?? was).title, href: taskPage(...own(project, id)) };
    if (!t) return { ...base, status: 'Done', tone: 'good', lines: [['Finished', was.time === null ? 'no recorded time' : when(was.time)], ['Priority', was.priority]] };
    const agent = state.agents.find((a) => a.id === t.agent);
    return {
      ...base, status: agent?.stopped ? 'Its agent has stopped' : agent?.doing ?? nameOf(state, t.station), tone: t.stopped ? 'bad' : '',
      lines: [['Stopped', agent?.stopped], [`At ${nameOf(state, t.station)}`, t.since && forLong(Math.floor((state.time - Date.parse(t.since)) / 60000))], ['Priority', t.priority], ['Held by', t.holder]],
      links: [...(agent ? [{ id: agent.id, words: 'Its agent' }] : []), { id: `station:${t.station}`, words: nameOf(state, t.station) }],
    };
  },
  agent(id, { state, project }) {
    const a = state.agents.find((x) => x.run === id);
    // A build on another computer (DH-3081) has no page of a run here, so its task tells who holds it.
    const elsewhere = /^(?:[^:]*:)?elsewhere-/.test(id);
    return a && {
      name: a.task ? `Agent on ${a.task}` : 'Agent without a task', title: a.title, href: elsewhere ? taskPage(...own(project, a.task)) : runPage(...own(project, id)), status: a.stopped ? 'Stopped' : a.doing, tone: a.stopped ? 'bad' : '',
      lines: [['Stopped', a.stopped], ['Step', a.step === null ? a.stepName : `${a.stepName}, ${a.step + 1} of ${a.steps.length}`], ['At this step', forLong(a.stepMinutes)], ['At work', forLong(a.minutes)], ['Held by', elsewhere && state.tasks.find((t) => t.key === a.task)?.holder],
        ['Last sign of life', a.quietMinutes === null ? null : a.quietMinutes < 1 ? 'just now' : `${minutes(a.quietMinutes)} ago`], ['Model', [a.model, a.effort].filter(Boolean).join(' ')]],
      links: a.task ? taskLinks([a.task]) : [],
    };
  },
  station(id, { state, flows, project }) {
    const s = state.stations.find((x) => x.key === id);
    if (!s) return null;
    const went = (from) => flows.filter((f) => f[from ? 'to' : 'from'] === id).map((f) => `${f.count} ${from ? 'from' : 'to'} ${nameOf(state, from ? f.from : f.to)}`).join(', '), here = state.agents.filter((a) => a.station === id);
    return {
      name: s.name, title: s.about, href: id === 'version' ? setup(project) : id === 'landing' && state.landing ? landingPage(...own(project, state.landing.key)) : board(project, id), tone: '',
      status: id === 'version' ? state.project.release ?? (project === null ? 'No version that all projects use' : 'No version known') : s.known ? count(s.count, 'task') : id === 'landing' ? ONLY_THERE : 'Not on record for this hour',
      lines: [['Came in the last hour', went(true)], ['Went on', went(false)]],
      links: [...here.sort((a, b) => Boolean(b.stopped) - Boolean(a.stopped)).map((a) => ({ id: a.id, words: `${a.stopped ? 'Stopped agent' : 'Agent'}${a.task ? ` on ${a.task}` : ''}` })), ...taskLinks(s.tasks)],
    };
  },
  way(id, { state, flows, project }) {
    const [from, to] = id.split('>'), f = flows.find((x) => x.from === from && x.to === to);
    return nameOf(state, from) && nameOf(state, to) ? {
      name: `${nameOf(state, from)} to ${nameOf(state, to)}`, title: f?.back ? 'A way back: something had to be done again' : 'A way that work takes', href: board(project, to), tone: f?.back ? 'warn' : '',
      status: `${f ? count(f.count, 'task') : 'No task'} in the last hour`, lines: [['The last one', f && clockOf(f.last)]], links: taskLinks([...new Set(f?.tasks)]),
    } : null;
  },
  landing(_, { state, project }) {
    const l = state.landing;
    return l && {
      name: 'Landing', title: l.words, href: landingPage(...own(project, l.key)), status: l.failed.length ? 'Failed' : l.stepName ?? 'Under way', tone: l.failed.length ? 'bad' : '',
      lines: [['Test files', l.tests && `${l.tests.done} of ${l.tests.total} passed`], ['Under way', forLong(l.minutes)], ['Left', l.minutesLeft && `about ${minutes(l.minutesLeft)}`]], links: taskLinks(l.tasks),
    };
  },
  needs(_, { state, project }) {
    const n = state.project.needsYou, things = (state.alarms ?? []).filter((a) => a.kind === 'needs' && a.task), one = n === 1 && things.length === 1 ? things[0] : null;
    if (!n) return null;
    const there = (a) => !one && state.tasks.some((t) => t.key === a.task), same = (a) => things.filter((b) => b.task === a.task && b.action === a.action);
    const words = (a) => [a.task, a.title, same(a).length > 1 && `(${same(a).length} things)`].filter(Boolean).join(' '), told = things.filter((a) => same(a)[0] === a);
    return {
      name: `${count(n, 'thing')} for you`, title: '', href: one ? taskPage(...own(project, one.task)) : live(project, 'first'), status: 'Waits for a person', tone: 'warn',
      lines: told.filter((a) => !there(a)).map((a) => [a.action, words(a)]), links: told.filter(there).map((a) => ({ id: `task:${a.task}`, words: `${a.action}: ${words(a)}` })),
    };
  },
  version(id, { state, project, parts }) {
    const users = parts?.map((x) => x.state.project).filter((p) => p.release === id).map((p) => p.name);
    return { name: id, title: 'A version of hb', href: setup(project), status: users?.length ? `In use: ${users.join(', ')}` : id === state.project.release ? 'In use' : 'An earlier one', tone: 'good' };
  },
  day(id, { finished, state, project }) {
    const items = finished.days.find((d) => (d.day ?? '') === id)?.items.filter((x) => !state.past || x.time <= state.time);
    return items && { name: id ? day.format(items[0]?.time ?? Date.parse(`${id}T12:00`)) : 'No recorded day', title: '', href: board(project, 'done'), status: `${count(items.length, 'task')} finished`, tone: 'good', links: taskLinks(items.map((x) => x.key).reverse()) };
  },
  project(id, { state, world }) {
    const o = state.others.find((x) => x.key === id);
    return o && {
      name: o.name, title: 'Another project', href: `/p/${encodeURIComponent(id)}/live?world=${encodeURIComponent(world)}`, open: 'Go there', status: `${count(o.agents, 'agent')} at work`, tone: o.stopped || o.failed ? 'bad' : '',
      lines: [['Stopped agents', o.stopped], ['Failed checks', o.failed], ['Open tasks', o.open], ['Waits for a person', o.needsYou], ['Version', o.release]],
    };
  },
};

/**
 * What the card says about the thing `id`, or null when it is not there any more. `told` is what the world was told:
 * { state, flows, finished, project (its key), world (the id of the world) }; `words` are those of a surprise of the world.
 */
export function aboutThing(id, told, words = null) {
  const cut = id.indexOf(':'), kind = cut < 0 ? id : id.slice(0, cut), key = cut < 0 ? '' : id.slice(cut + 1);
  if (kind === 'extra') return words && { id, name: words.head, title: words.text, status: '', tone: '', lines: [], links: [], href: null };
  const about = Object.hasOwn(ABOUT, kind) ? ABOUT[kind](key, told) : null;
  return about && { id, links: [], open: 'Open its page', ...about, lines: (about.lines ?? []).filter(([, text]) => text) };
}

export function drawCard(about) {
  if (!about) return '';
  const { id, name, title, status, tone, lines, links, href, open } = about;
  const list = (some) => `<div class="fun-tokens">${some.map((l) => `<button type="button" class="fun-token" data-choose="${escape(l.id)}">${escape(l.words)}</button>`).join('')}</div>`;
  return `<section class="fun-card${tone && ` ${tone}`}" data-key="card" data-about="${escape(id)}" aria-labelledby="fun-card-name"><div class="fun-card-top"><h2 id="fun-card-name" tabindex="-1">${escape(name)}</h2><button type="button" class="fun-play" data-choose="">Close</button></div>`
    + `${title ? `<p>${escape(title)}</p>` : ''}${status ? `<p class="fun-step">${escape(status)}</p>` : ''}`
    + `${lines.length ? `<dl>${lines.map(([label, text]) => `<div><dt>${escape(label)}</dt><dd>${escape(text)}</dd></div>`).join('')}</dl>` : ''}${links.length ? folded(`card:${escape(id)}`, links, SHOWN, list) : ''}`
    + `${href ? `<a href="${escape(href)}">${escape(open)}</a>` : ''}</section>`;
}
