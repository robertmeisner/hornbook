// What a 3D world of Fun mode is told (DH-2895), in the form of components/fun-worlds/STATE.md and made only of what the
// plain page has: the state of now or stateAt() of the past, the history and the finished work. Pure, like now.mjs. The
// page's own functions say the sentence, the alarms, the stations and the moves, so both views tell the same. What is not
// known is null, and a thing of which a required number is not known is null as a whole.
import { dayOf } from './days.mjs';
import { minutes } from './draw.mjs';
import { ELSEWHERE, elsewhere, first, homes, landingNow, once, sentence, stations, stopped, told, working, worthTelling } from './now.mjs';
import { HOUR, joined, moves } from './past.mjs';
import { BUILD_AND_REVIEW, stageName } from './stage-names.mjs';

// The ten stations of a world with their names and `one` task there. `place` is the station of the plain page, which
// holds building and review in one place; a world shows them apart.
const STATIONS = [
  { key: 'idea', place: stageName('IDEA'), name: stageName('IDEA'), one: 'an idea', about: 'Written down, not yet refined' },
  { key: 'refine', place: stageName('REFINING'), name: stageName('REFINING'), one: 'being refined', about: 'An agent writes the task out, others question it' },
  { key: 'ready', place: stageName('READY'), name: stageName('READY'), one: 'approved and ready to build', about: 'Approved, waiting for an agent' },
  { key: 'build', place: BUILD_AND_REVIEW, name: stageName('IMPLEMENTING'), one: 'being built', about: 'An agent works on it' },
  { key: 'review', place: null, name: stageName('REVIEW'), one: 'in review', about: 'Another agent looks at the work' },
  { key: 'waiting', place: stageName('VERIFY'), name: stageName('VERIFY'), one: 'finished, waiting to land', about: 'Finished, waiting for the next landing' },
  { key: 'landing', place: 'Landing', name: 'Landing', one: 'landing', about: 'Put together with other tasks and checked as a whole' },
  { key: 'accept', place: stageName('ACCEPTANCE'), name: stageName('ACCEPTANCE'), one: 'landed, waiting to be accepted', about: 'Waiting for a last yes' },
  { key: 'done', place: stageName('DONE'), name: stageName('DONE'), one: 'done', about: 'Finished and accepted' },
  { key: 'version', place: null, name: 'Versions', one: 'out in a version', about: 'What is done goes out in a new version' },
];
const ORDER = STATIONS.map((s) => s.key), KEY = new Map(STATIONS.map((s) => [s.place, s.key]));
const stationOf = (key) => STATIONS[ORDER.indexOf(key)], isBack = (from, to) => ORDER.indexOf(to) < ORDER.indexOf(from);
const iso = (at) => new Date(at).toISOString(), clamp = (n, low, high) => Math.min(high, Math.max(low, n));
const count = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

// Which of the five kinds of work of a world each workflow of hb is, what the agent does all the way through it, and in
// which words. A project's own workflow counts as a task, and nobody knows what its steps do, so its words are their names.
const WORK = {
  'hornbook-groom': { workflow: 'groom' },
  'hornbook-conflict': { workflow: 'conflict', kind: 'merge' },
  'hornbook-integrate': { workflow: 'conflict', kind: 'merge', doing: 'being brought into the project' },
  'hornbook-recheck': { workflow: 'recheck', kind: 'review', doing: 'getting a second look' },
  'hornbook-adjudicate': { workflow: 'recheck', kind: 'review', doing: 'a disputed finding being settled' },
  'hornbook-judge': { workflow: 'recheck', kind: 'review', doing: 'being judged' },
  'hornbook-tryout': { workflow: 'recheck', kind: 'review', doing: 'being tried out by its users' },
  'hornbook-selftest': { workflow: 'selftest', kind: 'check', doing: 'testing hb itself' },
  'hornbook-maintain': { workflow: 'selftest', kind: 'check', doing: 'looking after the project' },
  'hornbook-retro': { workflow: 'selftest', kind: 'check', doing: 'looking back at the work' },
};
const DOING = { draft: 'being written out', question: 'its text being questioned', settle: 'its text being settled', build: 'being built', review: 'in review', repair: 'being repaired', check: 'being checked', merge: 'being merged with other work' };
const STEP_KIND = {
  groom: [[/^grill|^save-grills/, 'question'], [/synth/, 'settle'], [/^check|^integrity|gate/, 'check'], [/./, 'draft']],
  task: [[/^implement/, 'build'], [/review/, 'review'], [/^fix|^repair/, 'repair'], [/verify|check|gate/, 'check'], [/./, 'build']],
};
function workOf(run) {
  if (run.elsewhere) return { workflow: 'task', step: null, kind: 'build', doing: ELSEWHERE };
  const { workflow, kind, doing } = WORK[run.workflow] ?? { workflow: 'task' }, step = run.step?.split(', ').at(-1) ?? null;
  if (kind) return { workflow, step, kind, doing: doing ?? DOING[kind] };
  const own = run.workflow !== 'hornbook-task' && !WORK[run.workflow], by = STEP_KIND[workflow].find(([says]) => says.test(step ?? '-'))[1];
  return { workflow, step, kind: by, doing: own ? (step ? plain(step) : 'at work') : workflow === 'groom' && !step ? 'being refined' : DOING[by] };
}
// Where work of a kind stands when its task does not say it.
const STANDS = { draft: 'refine', question: 'refine', settle: 'refine', build: 'build', repair: 'build', review: 'review', check: 'review', merge: 'landing' };
const nameOf = (run) => `${run.kind}${run.task ? ` of ${run.task}` : ''}`;
// Every agent of a project: its runs here and the builds on other computers (DH-3081).
const runsOf = (p) => [...p.runs, ...elsewhere(p)];
const plain = (step) => step.replaceAll('-', ' ');

function agentOf(run, at) {
  const { workflow, step, kind, doing } = workOf(run), i = run.steps.indexOf(step), quiet = run.quietMinutes, long = minutes(run.stepMinutes ?? run.minutes);
  return {
    id: `agent:${run.id}`, run: run.id, task: run.task ?? null, title: run.title ?? run.kind, workflow, kind,
    station: !run.task ? 'version' : at ?? (workflow === 'groom' ? 'refine' : STANDS[kind]),
    steps: run.steps.map(plain), step: i < 0 ? null : i, stepName: step && plain(step), round: Number(/\d+$/.exec(step ?? '')?.[0] ?? 0),
    minutes: run.minutes, stepMinutes: run.stepMinutes, quietMinutes: quiet, life: quiet === null ? null : clamp(1 - quiet / 30, 0.1, 1),
    model: run.model ?? null, effort: run.effort ?? null, stopped: run.stopped ?? null, doing,
    words: run.stopped ? `${nameOf(run)} has stopped. ${run.stopped}` : `${nameOf(run)}: ${doing}${long ? ` for ${long}` : ''}${quiet === null ? '' : `, last sign of life ${quiet < 1 ? 'just now' : `${minutes(quiet)} ago`}`}`,
  };
}

// The check of a landing can fail without naming a file.
const failuresOf = (l) => (l.failed && !l.failures.length ? ['the full check'] : l.failures);
function landingOf(l) {
  if (!l || l.minutes === null) return null;
  const step = l.steps.indexOf(l.step), failed = failuresOf(l), known = l.done !== null && l.all !== null, done = clamp(l.done ?? 0, 0, l.all ?? 0);
  const what = `A landing of ${count(l.tasks.length, 'task')}`, left = l.left ? `, about ${minutes(l.left)} left` : '';
  return {
    id: 'landing', key: l.id, tasks: l.tasks, steps: l.steps, step: step < 0 ? null : step, stepName: l.step ?? null,
    tests: known ? { done, total: l.all, failed } : null, share: known && l.all ? done / l.all : null, minutes: l.minutes, minutesLeft: l.left, failed,
    words: failed.length ? `${what} has failed: ${failed.join(', ')}` : known ? `${what} has passed ${done} of ${count(l.all, 'test file')}${left}` : `${what}, under way for ${minutes(l.minutes)}${left}`,
  };
}

// The alarms are lines of what the page says must be seen first; one a world has no place for stands on the page alone.
// Of the past the page lists none (attention() in draw.mjs), so a world gets none.
// DH-3176: what waits for a person names its task, the title when it is known, and what to do.
const ALARMS = { failed: (x) => x.landing && ['failed', 'landing'], stopped: (x) => ['stopped', `agent:${x.run}`], waits: () => ['needs', 'needs'], unknown: () => null };
const asked = (projects, { project, task, action }, name) => ({ task: name(project, task), title: projects.find((p) => p.key === project).tasks?.find((t) => t.id === task)?.title ?? null, action: action ?? 'Look at' });
function alarmsOf(projects, landing, name = (key, id) => id) {
  return first({ projects }).flatMap((x) => {
    const [kind, target] = ALARMS[x.kind]({ ...x, run: x.run && name(x.project, x.run) }) || [];
    return kind && (target !== 'landing' || name(x.project, x.landing) === landing?.key) ? [{ kind, target, words: x.text, ...(kind === 'needs' ? asked(projects, x, name) : { task: null, title: null, action: null }) }] : [];
  });
}

// Whether something failed or stopped in one of these projects, by the same list: a run that ended failed has no place in a
// world and so no alarm, and the page names it all the same.
const troubled = (projects) => first({ projects }).some((x) => x.kind === 'failed' || x.kind === 'stopped');

// How much goes on: the agents and landings at work and what went on in the last hour.
const workOfHour = (busy, went) => 0.6 * Math.min(1.5, busy / 15) + 0.4 * Math.min(1.5, went / 100);

// What went along each way in the hour before `t`, the strongest first.
function flowsOf(went) {
  const ways = new Map();
  for (const { task, from, to, at } of went) {
    const [a, b] = [KEY.get(from), KEY.get(to)], id = `way:${a}>${b}`;
    if (!ways.has(id)) ways.set(id, { id, from: a, to: b, back: isBack(a, b), count: 0, strength: 0, tasks: [], last: null });
    const way = ways.get(id);
    way.tasks.push(task);
    Object.assign(way, { count: way.count + 1, strength: Math.min(1.5, Math.sqrt((way.count + 1) / 25)), last: iso(at) });
  }
  return [...ways.values()].sort((a, b) => b.count - a.count);
}

const PRIORITIES = ['high', 'medium', 'low'];
/**
 * What a world is told of the project `key`: { state, flows, project (as the page has it) }, or null while something a
 * world must know is not known. `now` is the answer of now.json with all projects, or stateAt() of it with `past`;
 * `history` the history of the project; `finished` the finishedWork() of the stage, holding the project's. Without a
 * `key` it is told of all projects as one, see allFacts().
 */
export function worldFacts({ now, history, finished, key, past = false }) {
  if (key === null) return allFacts({ now, history, finished, past });
  const p = now.projects.find((x) => x.key === key), record = history?.projects.find((x) => x.key === key), t = Date.parse(now.at);
  if (!p?.runs || !p.tasks || !record || !finished) return null;
  const last = new Map(moves(record, -Infinity, t).map((m) => [m.task, m])), runs = new Map();
  for (const run of runsOf(p).sort((a, b) => Boolean(a.stopped) - Boolean(b.stopped))) if (run.task && !runs.has(run.task)) runs.set(run.task, run);
  // When a task came to its station. Inside the page's Build and review no record says when it went to its review or back from it.
  const sinceOf = (task, place, station, kind) => {
    const move = last.get(task.id), info = record.tasks[task.id];
    if (station === 'review' || kind === 'repair') return null;
    if (move) return move.to === place ? iso(move.at) : null;
    return place !== 'Landing' && info?.since && info.stage === task.stage && Date.parse(info.since) <= t ? iso(info.since) : null;
  };
  const tasks = stations(p).flatMap(({ name: place, tasks: here }) => (here ?? []).map((task) => {
    const run = runs.get(task.id), kind = run && !WORK[run.workflow] && run.step ? workOf(run).kind : null;
    const station = place !== BUILD_AND_REVIEW ? KEY.get(place) : (kind ? STANDS[kind] : task.stage === 'REVIEW' ? 'review' : 'build');
    return {
      id: `task:${task.id}`, key: task.id, title: task.title ?? '', station, stage: task.stage ?? null, priority: PRIORITIES.includes(task.priority) ? task.priority : null,
      holder: task.holder ? String(task.holder) : null, agent: run ? `agent:${run.id}` : null, since: sinceOf(task, place, station, kind), stopped: Boolean(run?.stopped),
    };
  }));
  // A task that is off the list and in the finished work is done; one that is only off the list is not known.
  const over = (id) => { const f = finished.get(id); return f && (!past || (f.time ?? -Infinity) <= t) ? 'done' : undefined; };
  const at = new Map(tasks.map((x) => [x.key, x.station])), agents = runsOf(p).map((run) => agentOf(run, at.get(run.task) ?? over(run.task))), landing = landingOf(landingNow(p));
  const done = past ? finished.countAt(t) : finished.list.length, went = moves(record, t - HOUR, t), busy = working(p).length + (landing ? 1 : 0);
  const today = finished.days.find((d) => d.day === dayOf(t))?.items.filter((x) => x.time <= t || !past).length ?? 0;
  const beside = now.projects.filter((x) => x !== p && x.runs && x.tasks);
  const state = {
    at: iso(t), time: t, past, project: { key, name: p.name, release: p.release, needsYou: past ? null : p.waiting },
    work: workOfHour(busy, went.length), sentence: sentence({ projects: [p] }), alarms: past ? [] : alarmsOf([p], landing), trouble: past ? null : troubled([p, ...beside]), tasks, agents, landing,
    stations: STATIONS.map(({ key: k, name, about }) => {
      const here = tasks.filter((x) => x.station === k);
      return { id: `station:${k}`, key: k, name, about, count: k === 'done' ? done : k === 'version' ? null : here.length, tasks: here.map((x) => x.key), agents: agents.filter((a) => a.station === k).map((a) => a.id), known: k === 'landing' ? !p.remote : !(past && k === 'review') };
    }),
    // hb has the computer's load only as a share and does not count the checks that wait for a place.
    done: { count: done, listed: done, today }, computer: null, testPlaces: null,
    others: past ? [] : beside.map((x) => ({
      key: x.key, name: x.name, release: x.release, needsYou: x.waiting, agents: working(x).length, stopped: stopped(x).length,
      landing: Boolean(landingNow(x)), failed: landingNow(x) ? failuresOf(x.landing).length : 0, open: x.tasks.length, done: null,
    })),
  };
  return { state, flows: flowsOf(went), project: p, busy, went };
}

// ----- all projects as one -----
// Two projects can have a task of the same number, so in this picture each number, run and landing carries the key of its
// project. Of two checkouts of one backlog a run and a landing carry that of their own, and its tasks that of the first, `home`.
export const inProject = (key, id) => `${key}:${id}`;
const named = (key, x, home = key) => ({ ...x, ...(x.id && { id: inProject(key, x.id) }), ...(x.task && { task: inProject(home, x.task) }), ...Object.fromEntries(['tasks', 'brought'].filter((k) => x[k]).map((k) => [k, x[k].map((id) => inProject(home, id))])) });
// past.mjs works a history out once for each object, so the one with these names is kept as well.
const records = new WeakMap(), NOTHING = { events: [], landing: null, unknown: [], tasks: {} };
function recordOf(record) {
  const { key } = record;
  if (!records.has(record)) records.set(record, { ...record, events: record.events.map((e) => named(key, e)), landing: record.landing && named(key, record.landing), tasks: Object.fromEntries(Object.entries(record.tasks).map(([id, info]) => [inProject(key, id), info])) });
  return records.get(record);
}
const sum = (numbers) => numbers.reduce((n, x) => n + x, 0);

/**
 * The facts of every project, worked out one by one and put together: { state, flows, parts }. Of a project that cannot be read
 * the known half is told, and the page names what is missing. Null while no project can be read. Of the checkouts of one
 * backlog the first tells the tasks and with them every run, since a run says where its task stands; each tells its landing.
 */
function allFacts({ now, history, finished, past }) {
  const { projects } = once(now), home = homes(projects), readable = (p) => Boolean(p.runs && p.tasks);
  if (!history || !finished || !projects.some(readable)) return null;
  const records = joined(history, projects).projects;
  const parts = projects.map((p, i) => {
    const h = home[i], group = projects.filter((_, j) => home[j] === h), tellers = p === h ? group : [];
    const names = (of) => tellers.flatMap((q) => (of(q) ?? []).map((x) => named(q.key, x, h.key)));
    const own = { ...p, tasks: names((q) => q.tasks), runs: names((q) => q.runs), elsewhere: names((q) => q.elsewhere), landing: p.landing && named(p.key, p.landing, h.key), ...(p.landed && { landed: p.landed.map((id) => inProject(h.key, id)) }),
      lately: [...p.lately.filter((e) => e.kind !== 'run').map((e) => named(p.key, e, h.key)), ...names((q) => q.lately.filter((e) => e.kind === 'run'))] };
    const record = records.find((x) => x.key === p.key);
    return { ...worldFacts({ now: { at: now.at, projects: [own] }, history: { projects: [record && !record.repeats ? recordOf(record.whole ?? record) : { ...NOTHING, key: p.key }] }, finished, key: p.key, past }), readable: group.every(readable) };
  });
  const states = parts.map((x) => x.state), all = (of) => states.flatMap((x) => x[of]), [{ state: one }] = parts, releases = new Set(states.map((x) => x.project.release));
  // The landing that needs a look first: one that failed, then the oldest.
  const landing = states.flatMap((x) => x.landing ?? []).sort((a, b) => Boolean(b.failed.length) - Boolean(a.failed.length) || b.minutes - a.minutes)[0] ?? null, more = projects.filter(landingNow).length - 1;
  const waiting = states.map((x) => x.project.needsYou).filter((n) => n !== null), went = parts.flatMap((x) => x.went).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const state = {
    ...one, project: { key: '', name: 'All projects', release: releases.size === 1 ? one.project.release : null, needsYou: waiting.length ? sum(waiting) : null },
    work: workOfHour(sum(parts.map((x) => x.busy)), went.length), sentence: sentence({ projects }), alarms: past ? [] : alarmsOf(projects, landing, inProject), trouble: past ? null : troubled(projects), tasks: all('tasks'), agents: all('agents'),
    landing: landing && more ? { ...landing, words: `${landing.words}; ${count(more, 'other landing')} ${more === 1 ? 'is' : 'are'} under way` } : landing,
    // The finished work holds that of every project already, so only what is open is counted together.
    stations: one.stations.map((s, i) => { const same = states.map((x) => x.stations[i]), tasks = same.flatMap((x) => x.tasks); return { ...s, tasks, agents: same.flatMap((x) => x.agents), known: same.some((x) => x.known), count: ['done', 'version'].includes(s.key) ? s.count : tasks.length }; }),
    others: [],
  };
  return { state, flows: flowsOf(went), parts };
}

const momentOf = (now, kind, target, station, tone, words, more, at = now) => ({ kind, target, place: station && `station:${station}`, tone, words, at: iso(at), time: Date.parse(at), ...more });
// Whether something waits in a project that did not wait there before: a task and what is asked, and the same twice is two. A
// number that is known without its things is compared as a number, and what nobody knew before is not new.
function newWaits({ project: old }, { project: is }) {
  if (old.waiting === null || is.waiting === null) return false;
  if ([old, is].some((p) => p.waits.length !== p.waiting)) return is.waiting > old.waiting;
  const before = old.waits.map(({ task, what }) => `${task} ${what}`);
  return is.waits.some(({ task, what }) => { const i = before.indexOf(`${task} ${what}`); if (i >= 0) before.splice(i, 1); return i < 0; });
}
function needsOf({ at, project: { needsYou } }, news) {
  return news ? [momentOf(at, 'needs', 'needs', null, 'warn', `${count(needsYou, 'thing')} ${needsYou === 1 ? 'waits' : 'wait'} for a person`, { count: needsYou })] : [];
}

/**
 * What happened between two of these facts, in order. Each moment comes from a record: a run, a landing or a task that is
 * only gone tells nothing, and one that both the state and an event record is told once. Of all projects each tells its own.
 */
export function worldMoments(was, is) {
  const a = was.state, b = is.state;
  if (a.project.key !== b.project.key || a.past !== b.past) return [];
  if (!is.parts) return momentsOf(was, is);
  // A world shows one landing, so what happens to another one is told by its tasks alone.
  const shown = (key) => !b.landing || [a.landing?.key, b.landing.key].includes(key);
  const before = (part) => was.parts.find((x) => x.state.project.key === part.state.project.key);
  const out = is.parts.flatMap((part) => { const old = before(part); return old?.readable && part.readable ? momentsOf(old, part, shown, b.landing?.key, is.parts) : []; });
  // The sum also grows when a number that nobody knew is known again, so each project is compared with itself; the call tells the sum.
  const news = is.parts.some((part) => { const old = before(part); return old && newWaits(old, part); });
  return [...out.filter((m) => m.kind !== 'needs'), ...needsOf(b, news)].sort((x, y) => x.time - y.time);
}
// `parts` are those that tell the tasks of a landing, which another checkout of its backlog may do.
function momentsOf(was, is, shown = () => true, landingKey = is.state.landing?.key, parts = [is]) {
  const a = was.state, b = is.state, out = [], add = (...told) => out.push(momentOf(b.at, ...told));
  const open = new Map(a.tasks.map((t) => [t.key, t])), still = new Map(b.tasks.map((t) => [t.key, t])), before = new Map(a.agents.map((x) => [x.id, x]));
  const known = new Set(was.project.lately.map((e) => JSON.stringify(e))), events = is.project.lately.filter(worthTelling), fresh = events.filter((e) => !known.has(JSON.stringify(e)));
  const move = (task, from, to, at) => {
    const back = isBack(from, to);
    add(to === 'done' ? 'done' : 'move', `task:${task}`, to, to === 'done' ? 'good' : back ? 'warn' : 'plain', to === 'done' ? `${task} is accepted and done` : from === 'review' && to === 'build' ? `${task} goes back for a repair`
      : back ? `${task} goes back from ${stationOf(from).name} to ${stationOf(to).name}` : `${task} is now ${stationOf(to).one}`, { task, from, to, back }, at);
  };

  for (const t of b.tasks) {
    const old = open.get(t.key), from = old?.station ?? (fresh.some((e) => e.step === 'reopen' && e.task === t.key) ? 'done' : null);
    if (!from) add('new', t.id, t.station, 'plain', `${t.key} is new: ${stationOf(t.station).one}`, { task: t.key, to: t.station });
    // Building or Review is what the run of a task says: where the run is only gone, the task went nowhere.
    else if (from !== t.station && (t.agent || t.stage !== old?.stage || from === 'landing' || t.station === 'landing')) move(t.key, from, t.station);
  }
  // The list of tasks and the records are read at different times: a task has ended once it is on record and off the list.
  for (const e of events) {
    if (still.has(e.task) || !(fresh.includes(e) || open.has(e.task))) continue;
    const from = open.get(e.task)?.station;
    if (e.kind === 'accepted') move(e.task, from ?? 'accept', 'done', e.at);
    else if (e.step === 'close') add('closed', `task:${e.task}`, from ?? 'idea', 'plain', `${e.task} was closed`, { task: e.task, from: from ?? 'idea' }, e.at);
  }

  for (const [i, x] of b.agents.entries()) {
    const old = before.get(x.id), more = { agent: x.id, task: x.task }, name = nameOf(runsOf(is.project)[i]);
    if (!old) add('agent-start', x.id, x.station, 'plain', `An agent starts: ${name}`, more);
    if (x.stopped && !old?.stopped) add('agent-stop', x.id, x.station, 'bad', x.words, more);
    else if (old && x.stepName && x.stepName !== old.stepName) add('agent-step', x.id, x.station, 'plain', `${name} goes on to ${x.stepName}`, { ...more, step: x.step });
  }
  const ended = new Set(was.project.lately.filter((e) => e.kind === 'run').map((e) => `agent:${e.id}`));
  for (const e of fresh.filter((x) => x.kind === 'run')) {
    const id = `agent:${e.id}`, old = before.get(id), broke = !['passed', 'cancelled'].includes(e.verdict) && !old?.stopped;
    if (!old && ended.has(id)) continue; // a late second record of the same end
    ended.add(id);
    add(broke ? 'agent-stop' : 'agent-end', id, old?.station ?? still.get(e.task)?.station ?? 'version', broke ? 'bad' : 'plain', told(e, is.project).text, { agent: id, task: e.task ?? null }, e.at);
  }

  const closed = new Set(parts.flatMap((x) => x.project.lately).filter((e) => e.step === 'close').map((e) => e.task)), stands = new Map(parts.flatMap((x) => x.state.tasks).map((t) => [t.key, t.station])), arrived = (id) => (stands.has(id) ? stands.get(id) === 'accept' : !closed.has(id));
  const l = b.landing?.key === landingKey ? b.landing : null, old = a.landing?.key === l?.key ? a.landing : null;
  for (const e of fresh.filter((x) => x.kind === 'landing' && shown(x.id))) {
    const { text } = told(e, is.project), brought = e.outcome === 'landed in part' ? e.tasks.filter(arrived) : e.tasks;
    if (e.outcome === 'given up') add('dropped', 'landing', 'landing', 'bad', text, { tasks: e.tasks }, e.at);
    else if (e.outcome !== 'failed') add('landed', 'landing', 'landing', 'good', text, { tasks: brought }, e.at);
    else if (![a.landing, l].some((x) => x?.key === e.id && x.failed.length)) add('test-failed', 'landing', 'landing', 'bad', text, { files: ['the full check'] }, e.at);
  }
  if (l && !old && !was.project.unknown.length) add('landing', 'landing', 'landing', 'plain', `A landing of ${count(l.tasks.length, 'task')} begins`, { tasks: l.tasks });
  if (l && old) {
    const files = l.failed.filter((f) => !old.failed.includes(f)), passed = l.tests && old.tests ? l.tests.done - old.tests.done : 0;
    if (files.length) add('test-failed', 'landing', 'landing', 'bad', l.words, { files });
    if (passed > 0) add('tests', 'landing', 'landing', 'plain', `${count(passed, 'more test file')} passed`, { count: passed, done: l.tests.done, total: l.tests.total });
    if (l.step !== null && l.step !== old.step) add('landing-step', 'landing', 'landing', 'plain', `The landing is at “${l.stepName}”`, { step: l.step });
  }
  for (const e of fresh.filter((x) => x.kind === 'version')) add('release', `version:${e.release}`, 'version', 'good', told(e, is.project).text, { version: e.release, tasks: [] }, e.at);
  return [...out, ...needsOf(b, newWaits(was, is))].sort((x, y) => x.time - y.time);
}

/** The tasks the moments tell as done, for the list of finished work: it must hold a task before a moment speaks of it. */
export function newlyDone(was, moments) {
  const open = new Map(was.state.tasks.map((t) => [t.key, t]));
  return moments.filter((m) => m.kind === 'done').map(({ task, at }) => ({ id: task, title: open.get(task)?.title ?? '', priority: open.get(task)?.priority ?? null, at }));
}
