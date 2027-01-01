// The model of the past in Fun mode (DH-2889): from the events of the last three days (src/ui-fun-history.mjs) it says
// which tasks went from one station to another, what was going on at a time and how much. Pure, like now.mjs. A step
// that does not say where its task went is decided by what follows it, then by the task's present stage; where these do
// not tell either, no move is counted.
import { STATIONS, UNREADABLE, homes, unread, worthTelling } from './now.mjs';
import { stageName } from './stage-names.mjs';

export const HOUR = 3600000, DAY = 24 * HOUR;
const KEPT = 3 * DAY, LATELY = 600000, OWN_RUN = 300000;
export const PLACES = [...STATIONS.map((s) => s.name), stageName('DONE')];
const [IDEA, REFINEMENT, READY, BUILD, WAITING, LANDING, ACCEPT, DONE] = PLACES;
const placeOf = (stage) => (stage === 'DONE' ? DONE : STATIONS.find((s) => s.stages.includes(stage))?.name ?? null);
const stageOf = (place) => (place === DONE ? 'DONE' : STATIONS.find((s) => s.name === place).stages[0] ?? 'VERIFY');
// A replay asks for the same few thousand times at each picture, so each is worked out once.
const times = new Map();
const time = (at) => { if (!times.has(at)) times.set(at, Date.parse(at)); return times.get(at); };
const byTime = (a, b) => time(a.at) - time(b.at);
const once = (events) => [...new Map(events.map((e) => [JSON.stringify(e), e])).values()].sort(byTime);

// One history from the one at hand and a later answer, which holds only what is new or lies over its end. A project of
// which nothing changed stays the same object, so nothing is worked out for it again.
export function merged(old, next) {
  const from = time(next.at) - KEPT;
  const projects = next.projects.map((p) => {
    const had = old?.projects.find((o) => o.key === p.key);
    const now = { ...p, events: once([...(had?.events ?? []), ...p.events]).filter((e) => time(e.at) > from), tasks: { ...had?.tasks, ...p.tasks } };
    return had && JSON.stringify(had) === JSON.stringify(now) ? had : now;
  });
  return { at: next.at, projects: old && projects.every((p, i) => p === old.projects[i]) ? old.projects : projects };
}

const STEP = { draft: REFINEMENT, grill: REFINEMENT, 'po-decision': READY, claim: BUILD, verify: ACCEPT, direct: ACCEPT };
const RUN = { 'hornbook-groom': REFINEMENT, 'hornbook-task': BUILD };
// The station an event speaks of, for the steps before it that do not tell enough.
const speaksOf = (e) => (e.kind === 'step' ? STEP[e.step] : e.kind.startsWith('run-') ? RUN[e.workflow] : LANDING) ?? null;

function track(id, events, info) {
  const moves = [], decisions = events.filter((e) => e.step === 'owner-decision'), dated = (e) => time(e.at) === time(info?.since);
  const accepted = info?.stage === 'DONE' ? decisions.find(dated) ?? decisions.at(-1) : null;
  const begun = new Set();
  let place = null, run = null, landing = null;
  const go = (to, { at }, from = PLACES[PLACES.indexOf(to) - 1]) => {
    const was = place ?? from;
    place = to;
    if (was !== to) moves.push({ task: id, from: was, to, at });
  };
  // Where the next telling event after `i`, or else its stage, puts the task: its place in PLACES, -1 for unknown.
  const follows = (i) => { const next = events.slice(i + 1).map(speaksOf).find(Boolean); return { stage: !next, at: PLACES.indexOf(next ?? placeOf(info?.stage)) }; };
  const approved = (i) => follows(i).at >= PLACES.indexOf(READY);
  const refining = (i) => { const { stage, at } = follows(i); return at < PLACES.indexOf(stage ? READY : BUILD); };
  for (const [i, e] of events.entries()) {
    const to = speaksOf(e);
    if (e.step === 'close') return { moves, gone: time(e.at) };
    if (e.step === 'fast-lane') place ??= IDEA; // a small repair needs no refinement
    else if (e.step === 'owner-decision') {
      if (e === accepted) { go(DONE, e); return { moves, gone: null }; }
      const back = dated(e) && placeOf(info.stage);
      if (back && back !== ACCEPT) go(back, e, ACCEPT);
    } else if (e.step === 'po-decision') { if (approved(i)) go(READY, e); }
    // DH-3104: a task is built from the time somebody took it, on whichever computer. Where its run begins at once, the run tells it.
    else if (e.step === 'claim') { if (place !== BUILD && !events.some((o) => o.kind === 'run-started' && speaksOf(o) === BUILD && time(o.at) >= time(e.at) && time(o.at) - time(e.at) <= OWN_RUN)) { run = null; go(BUILD, e); } }
    // DH-3105: a task given back or sent back by a new scope waits for a new approval, so it goes to Refinement.
    else if (e.step === 'scope-change') { if ([READY, BUILD, WAITING, ACCEPT].includes(place)) go(REFINEMENT, e); }
    // A claim also ends with the work done; the task was given back only where it is closed or stands no further than Build
    // afterwards. An owner decides on finished work alone, so a decision that comes next tells that it was finished.
    else if (e.step === 'release' && [null, READY, BUILD].includes(place)) {
      const { stage, at } = follows(i), next = events.slice(i + 1).find((o) => o.step === 'owner-decision' || speaksOf(o));
      if (next?.step === 'owner-decision') go(WAITING, e, BUILD);
      else if (at < 0 ? stage && info?.stage === 'CLOSED' : at <= PLACES.indexOf(BUILD)) go(REFINEMENT, e, BUILD);
    }
    else if (e.kind === 'run-ended') {
      if (to === BUILD && (run === e.id || (run === null && !begun.has(e.id))) && [null, BUILD].includes(place)) go(e.verdict === 'passed' ? WAITING : READY, e, BUILD);
    } else if (e.kind === 'landing-started') { landing = e.id; go(LANDING, e); }
    else if (e.kind === 'landing-ended') {
      if (![null, e.id].includes(landing) || ![null, LANDING].includes(place)) continue;
      go(e.brought.includes(id) ? ACCEPT : WAITING, e, LANDING);
    } else if (e.kind === 'run-stopped') continue;
    else if (to === REFINEMENT) { if (place === null ? refining(i) : place === IDEA) go(to, e); }
    else if (to) { if (to === BUILD) begun.add(run = e.id); go(to, e); }
  }
  // The end of a build elsewhere is no event here, and the stage of its task tells it.
  if (place === BUILD && placeOf(info?.stage) === WAITING && time(info.since) > time(moves.at(-1).at)) go(WAITING, { at: info.since });
  return { moves, gone: null };
}

// What the events of one project come to, worked out once: { tracks: task → { moves, gone }, moves, born, runs, landings }.
const known = new WeakMap();
// A landing's record keeps when it began, so its start is an event as well.
const began = (project) => [...project.events.filter((e) => e.kind === 'landing-ended'), ...(project.landing ? [project.landing] : [])].filter((l) => l.begun).map(({ id, tasks, begun }) => ({ kind: 'landing-started', id, tasks, at: begun }));
function read(project) {
  if (known.has(project)) return known.get(project);
  const events = once([...project.events, ...began(project)].filter(worthTelling)), tasks = new Map(), runs = new Map(), landings = new Map(), first = new Map();
  const add = (map, key, value) => { if (!map.has(key)) map.set(key, []); map.get(key).push(value); };
  for (const e of events) {
    for (const id of e.tasks ?? (e.task ? [e.task] : [])) add(tasks, id, e);
    if (e.kind.startsWith('run-')) add(runs, e.id, e);
    if (e.kind.startsWith('landing-')) add(landings, e.id, e);
  }
  // A landing takes in tasks while it is open and keeps no time for it: a task cannot be in before its build has passed.
  for (const [id, own] of tasks) tasks.set(id, own.map((e) => {
    if (e.kind !== 'landing-started') return e;
    const end = own.find((o) => o.kind === 'landing-ended' && o.id === e.id)?.at ?? '~';
    return { ...e, at: own.findLast((o) => o.kind === 'run-ended' && o.verdict === 'passed' && o.at > e.at && o.at < end)?.at ?? e.at };
  }).sort((a, b) => byTime(a, b) || (b.kind === 'run-ended') - (a.kind === 'run-ended')));
  const tracks = new Map([...tasks].map(([id, own]) => [id, track(id, own, project.tasks[id])]));
  // The numbers of tasks rise as they are written down, so a task was there before the first event of a later one.
  for (const [id, own] of tasks) first.set(id, time(own[0].at));
  for (const [id, { stage, since }] of Object.entries(project.tasks)) if (stage === 'IDEA' && since) first.set(id, Math.min(first.get(id) ?? Infinity, time(since)));
  const number = (id) => Number(/\d+$/.exec(id)?.[0] ?? 0), born = new Map();
  let soonest = Infinity;
  for (const id of [...first.keys()].sort((a, b) => number(b) - number(a))) born.set(id, soonest = Math.min(soonest, first.get(id)));
  const value = { tracks, born, runs, landings, events, moves: [...tracks.values()].flatMap((t) => t.moves).sort(byTime) };
  known.set(project, value);
  return value;
}

// The history with each backlog told once, for the `projects` of a state. The runs and landings of one checkout are not in
// the record of another, and a move is only known from all of them. So the checkouts of one backlog share a record,
// `whole`, that joins theirs; its moves are those of the first, and the others `repeat` it. Each keeps its own runs and
// landings beside it. It stays the same object while the history does, as read() works it out once for each.
const joins = new WeakMap();
export function joined(history, projects) {
  const home = homes(projects).map((h) => h.key), said = JSON.stringify(projects.map((p, i) => [p.key, home[i]])), had = joins.get(history.projects);
  if (had?.said === said) return { ...history, projects: had.projects };
  const homeOf = new Map(projects.map((p, i) => [p.key, home[i]])), wholes = new Map();
  for (const key of new Set(home)) {
    const own = history.projects.filter((h) => homeOf.get(h.key) === key), first = own.find((h) => h.key === key);
    if (first && own.length > 1) wholes.set(key, { ...first, landing: null, events: once(own.flatMap((h) => [...h.events, ...began(h)])), tasks: Object.assign({}, ...own.filter((h) => h !== first).map((h) => h.tasks), first.tasks) });
  }
  const value = { said, projects: history.projects.map((h) => { const whole = wholes.get(homeOf.get(h.key)); return whole ? { ...h, whole, repeats: h.key !== whole.key } : h; }) };
  joins.set(history.projects, value);
  return { ...history, projects: value.projects };
}
const wholeOf = (project) => project.whole ?? project;

// The moves of a project after `from` until `to`, each { task, from, to, at }.
export const moves = (project, from = -Infinity, to = Infinity) => (project.repeats ? [] : read(wholeOf(project)).moves).filter(({ at }) => time(at) > from && time(at) <= to);

// Whether a run or a landing was open at `t`: its last event by then is no end. One whose end was never recorded leaves
// when the next one begins (`next`), at the latest after a day.
const last = (own, t) => own.findLast((e) => time(e.at) <= t);
function open(own, t, next) {
  const by = last(own, t);
  if (!by || by.kind.endsWith('-ended')) return false;
  if (own.some((e) => e.kind.endsWith('-ended') && time(e.at) > t)) return true;
  return t - time(by.at) < DAY && !next(by).some((e) => time(e.at) > time(by.at) && time(e.at) <= t);
}
function openAt(project, t) {
  const { runs, landings, events } = read(project);
  const starts = (kind, of) => events.filter((e) => e.kind === kind && of(e));
  return {
    runs: [...runs.values()].filter((own) => open(own, t, (by) => (by.task ? starts('run-started', (e) => e.task === by.task && e.id !== by.id) : []))),
    landing: [...landings.values()].filter((own) => open(own, t, (by) => starts('landing-started', (e) => e.id !== by.id))).at(-1) ?? null,
  };
}

// How much is going on, in one number: the agents and landings at work and the moves of the last hour. 0 is rest.
export function amount({ projects }, t) {
  return projects.reduce((n, p) => {
    const { runs, landing } = openAt(p, t);
    return n + runs.filter((own) => last(own, t).kind === 'run-started').length + (landing ? 1 : 0) + moves(p, t - HOUR, t).length;
  }, 0);
}

function placeAt(id, project, stage, t) {
  const { tracks, born } = read(project), { moves: own, gone } = tracks.get(id) ?? { moves: [], gone: null };
  if (gone !== null && gone <= t) return null;
  if (own.length) return own.findLast((m) => time(m.at) <= t)?.to ?? ([IDEA, REFINEMENT].includes(own[0].from) && t < born.get(id) ? null : own[0].from);
  return t < time(project.tasks[id]?.since) ? null : placeOf(stage);
}

// What was going on at `t`, in the shape of the state of now (src/ui-fun-data.mjs), so the same drawing shows it. What is
// known for now only (what waits for a person, the step of a run, the computer, a build on another one) is left out.
// DH-3112: the tasks without an event stand in the list of now alone, so without it no station has a number.
export function stateAt(now, history, t) {
  const records = joined(history, now.projects).projects;
  return { at: new Date(t).toISOString(), computer: { cpu: null, places: null }, projects: now.projects.map((p) => {
    const past = records.find((h) => h.key === p.key) ?? { events: [], tasks: {}, unknown: [] };
    const { runs, landing } = openAt(past, t), { events } = read(past), whole = wholeOf(past), minutes = (at) => Math.floor((t - time(at)) / 60000);
    const seen = new Map([...(p.tasks ?? []), ...Object.entries(whole.tasks).map(([id, info]) => ({ id, ...info }))].map((x) => [x.id, x]));
    for (const id of read(whole).tracks.keys()) if (!seen.has(id)) seen.set(id, { id, title: null, stage: null });
    const places = [...seen.values()].map(({ id, title, stage }) => ({ id, title, place: placeAt(id, whole, stage, t) })).filter((x) => x.place && x.place !== DONE);
    const lately = [...events, ...moves(past).filter((m) => m.to === DONE).map(({ task, at }) => ({ kind: 'accepted', task, at }))].filter((e) => time(e.at) <= t && t - time(e.at) <= LATELY);
    const versions = events.filter((e) => e.kind === 'version'), before = versions.findLast((e) => time(e.at) <= t);
    return {
      ...p, release: before ? before.release : versions.length ? null : p.release, waiting: 0, waits: [], stages: null, facts: null, elsewhere: [], unknown: [...new Set([...past.unknown, ...(unread(p) ? [UNREADABLE] : [])])],
      tasks: !p.tasks || unread(past) ? null : places.map(({ id, title, place }) => ({ id, title, stage: stageOf(place), priority: null, holder: null })),
      runs: runs.map((own) => ({ id: own[0].id, workflow: own[0].workflow, kind: own[0].name, task: own[0].task, title: seen.get(own[0].task)?.title ?? null, steps: [], step: null, stepMinutes: null,
        minutes: own[0].kind === 'run-started' ? minutes(own[0].at) : null, quietMinutes: null, model: null, effort: null, stopped: last(own, t).kind === 'run-stopped' ? 'It waited.' : null })),
      landing: landing && { id: landing[0].id, tasks: places.filter((x) => x.place === LANDING && landing[0].tasks.includes(x.id)).map((x) => x.id), steps: [], step: null, doing: null, failed: false, done: null, all: null, minutes: minutes(landing[0].at), left: null, failures: [] },
      lately: lately.flatMap((e) => (e.kind === 'run-ended' ? [{ ...e, kind: 'run' }] : e.kind === 'landing-ended' ? [{ ...e, kind: 'landing' }] : ['version', 'accepted'].includes(e.kind) ? [e] : [])).sort((a, b) => byTime(b, a)),
    };
  }) };
}

// Every way tasks went in the days on record: { key, from, to, hour, day }, the moves of the hour and the day before `t`
// each with the project's key. The seven ways forward are always there, so an empty one is seen to be empty.
export function ways({ projects }, t) {
  const all = new Map(PLACES.slice(1).map((to, i) => [`${PLACES[i]}:${to}`, { from: PLACES[i], to, hour: [], day: [] }]));
  for (const project of projects) for (const move of moves(project)) {
    const key = `${move.from}:${move.to}`, at = time(move.at);
    if (!all.has(key)) all.set(key, { from: move.from, to: move.to, hour: [], day: [] });
    if (at > t || at <= t - DAY) continue;
    const item = { ...move, project: project.key, title: wholeOf(project).tasks[move.task]?.title ?? null };
    all.get(key).day.push(item);
    if (at > t - HOUR) all.get(key).hour.push(item);
  }
  return [...all].map(([key, way]) => ({ key, ...way }));
}
