// sample.js: an invented bakery to try a world with, in the form of STATE.md. No name, number or title in it is real. Pure: no page, no clock.
//
// `moments` holds nine standing moments: quiet, usual, needed (the usual one with one result to accept), busy, failed, begun (a project that has just
// started), past (an hour that has passed, of which less is recorded), pile (much more open work than usual) and several (two projects shown as one, with
// several hundred open tasks). `day` is one day for the replay: what a stage is shown, one after another. Everything has the form
// { state, flows, moments, finished }: hand the first three to stage.show(), and finishedWork(finished) once, when the list is another one.
import { finishedWork } from './stage/finished.js';

const MINUTE = 6e4, HOUR = 60 * MINUTE, OPENS = Date.parse('2026-03-03T08:00:00Z');
const iso = (time) => new Date(time).toISOString().replace('.000Z', 'Z');
const many = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
const PRIORITIES = ['medium', 'high', 'low', 'medium', null];

const STATIONS = [
  ['idea', 'Ideas', 'Written down, not yet refined', 'IDEA'], ['refine', 'Refining', 'An agent writes the task out, others question it', 'REFINING'],
  ['ready', 'Ready', 'Approved, waiting for an agent', 'READY'], ['build', 'Building', 'An agent works on it', 'IMPLEMENTING'],
  ['review', 'Review', 'Another agent looks at the work', 'REVIEW'], ['waiting', 'Waiting to land', 'Finished, waiting for the next landing', 'VERIFY'],
  ['landing', 'Landing', 'Put together with other tasks and checked as a whole', 'VERIFY'], ['accept', 'To accept', 'Waiting for a last yes', 'ACCEPTANCE'],
  ['done', 'Done', 'Finished and accepted'], ['version', 'Versions', 'What is done goes out in a new version'],
];
const ORDER = STATIONS.map(([key]) => key), STAGE = Object.fromEntries(STATIONS.map(([key, , , stage]) => [key, stage]));
const TITLES = ['Bake rye bread on Fridays', 'A bell at the shop door', 'Cool the dough overnight', 'Count the eggs each morning', 'Seeds on every roll',
  'Rolls for the school', 'A smaller cake box', 'Label what holds nuts', 'Sweep under the oven', 'A second oven for cakes', 'Sell the bread of yesterday',
  'Write down the plum cake', 'Warm light in the window', 'A bench in front of the shop', 'Order flour by weight',
  'Ask what children like', 'Shorter queue at noon', 'A list for the holidays', 'Paper bags with a handle', 'Test the new yeast'];
const title = (n) => TITLES[n % TITLES.length], key = (n) => `BK-${n}`;

// ----- the finished work: twelve days, and what is accepted in the course of the day below -----
const before = Array.from({ length: 66 }, (_, i) => ({ id: key(i + 1), title: title(i), priority: PRIORITIES[i % 5],
  at: i < 5 ? null : iso(OPENS - (12 - Math.floor((i - 5) / 5.2)) * 24 * HOUR + (i % 5) * 97 * MINUTE) }));
const today = [[68, 170], [69, 170], [71, 385]].map(([n, minute]) => ({ id: key(n), title: title(n), priority: PRIORITIES[n % 5],
  at: iso(OPENS + minute * MINUTE) }));
const list = [...before, ...today], finished = finishedWork(list);

// ----- one state out of a short account of what goes on -----
const STEPS = { groom: ['Draft', 'Review of the text', 'Settle'], task: ['Build', 'Review 1', 'Repair 1', 'Review 2', 'Final check'] };
const LANDING = ['Merge', 'Full check', 'Land', 'New version'];
const KIND = { Draft: 'draft', 'Review of the text': 'question', Settle: 'settle', Build: 'build', 'Review 1': 'review', 'Repair 1': 'repair',
  'Review 2': 'review', 'Final check': 'check' };
const stationOf = (workflow, step) => (workflow === 'groom' ? 'refine' : /^(Review|Final)/.test(step) ? 'review' : 'build');
const DOING = { draft: 'being written out', question: 'its text being questioned', settle: 'its text being settled', build: 'being built', review: 'in review',
  repair: 'being repaired', check: 'being checked' };

function agentOf(a, tasks, time) {
  const steps = STEPS[a.workflow], stepName = steps[a.step], kind = KIND[stepName], quiet = a.quiet ?? 1, doing = DOING[kind];
  const since = (from) => (from === null ? null : Math.round((time - from) / MINUTE)), task = tasks.get(a.task);
  const minutes = since(a.from), stepMinutes = since(a.stepFrom ?? a.from);
  return { id: `agent:${a.run}`, run: a.run, task: a.task, title: task.title, workflow: a.workflow, kind, station: task.station, steps, step: a.step, stepName,
    round: Number(/\d+$/.exec(stepName)?.[0] ?? 0), minutes, stepMinutes, quietMinutes: quiet, life: Math.max(0.1, 1 - quiet / 30), model: 'A model',
    effort: 'high', stopped: a.stopped ?? null, doing,
    words: a.stopped ? `${a.task} stopped at “${stepName}”: ${a.stopped}` : `${a.task}, ${doing}${stepMinutes === null ? '' : ` for ${many(stepMinutes, 'minute')}`}` };
}
function landingOf(l, time) {
  if (!l) return null; const failed = l.failed ?? [], what = `A landing of ${many(l.tasks.length, 'task')}`, left = l.failed ? null : l.left ?? null;
  return { id: 'landing', key: l.tasks.join('+'), tasks: l.tasks, steps: LANDING, step: l.step, stepName: LANDING[l.step],
    tests: { done: l.passed, total: 240, failed }, share: l.passed / 240, minutes: Math.round((time - l.from) / MINUTE), minutesLeft: left, failed,
    words: `${what} has ${failed.length ? `a failed test: ${failed.join(', ')}` : `passed ${l.passed} of 240 test files`}${l.also ?? ''}` };
}
const OTHERS = [{ key: 'mill', name: 'Wobblemere mill', release: '3.1', needsYou: 0, agents: 2, stopped: 0, landing: false, failed: 0, open: 9, done: 41 },
  { key: 'orchard', name: 'Pippinfold orchard', release: null, needsYou: 1, agents: 0, stopped: 1, landing: false, failed: 0, open: 4, done: null }];

/** What waits for a person: results to accept first, then questions about a task that is being refined. Each is an alarm of its own. */
const ASKS = { accept: ['Accept', 'Accept result'], refine: ['Answer', 'Answer groom question'] }, NOTHING = { task: null, title: null, action: null };
const waitsOf = (open, n) => Object.entries(ASKS).flatMap(([station, [action, what]]) => open.filter((t) => t.station === station).map((t) => (
  { kind: 'needs', target: 'needs', words: `${t.key} waits for a person: ${what}`, task: t.key, title: t.title, action }))).slice(0, n);

/** What nobody wrote down is not known of an hour that has passed: see "The past" in STATE.md. */
function forgotten(state) {
  const agents = state.agents.map((a) => ({ ...a, steps: [], step: null, stepName: null, round: 0, stepMinutes: null, quietMinutes: null, life: null,
    model: null, effort: null, words: a.stopped ? `${a.task} stopped: ${a.stopped}` : `${a.task}, ${a.doing}` }));
  const landing = state.landing && { ...state.landing, steps: [], step: null, stepName: null, tests: null, share: null, minutesLeft: null, failed: [],
    words: `A landing of ${many(state.landing.tasks.length, 'task')}` };
  return { ...state, past: true, trouble: null, project: { ...state.project, needsYou: null }, agents, landing, computer: null, testPlaces: null,
    sentence: `${many(agents.length, 'agent')} at work.${landing ? ` ${landing.words}.` : ''}`,
    stations: state.stations.map((s) => (s.key === 'review' ? { ...s, known: false } : s)) };
}

/** now: { time, tasks: Map key → { title, station, priority, holder, since }, agents, landing, needsYou, release, moves: [{ time, task, from, to }] } */
function stateOf({ time, project = { key: 'bakery', name: 'Quillcrust bakery' }, tasks, agents = [], landing = null, needsYou = 0, release = '1.4', moves = [],
  others = OTHERS, work = finished }) {
  const people = agents.map((a) => agentOf(a, tasks, time)), l = landingOf(landing, time), busy = people.filter((a) => !a.stopped).length;
  const open = [...tasks].map(([k, t]) => { const by = people.find((a) => a.task === k);
    return { id: `task:${k}`, key: k, title: t.title, station: t.station, stage: STAGE[t.station], priority: t.priority, holder: by ? 'baker' : null,
      agent: by?.id ?? null, since: t.since ? iso(t.since) : null, stopped: Boolean(by?.stopped) }; });
  const count = work.countAt(time), day = work.days.find((d) => d.items.some((f) => f.time && iso(f.time).slice(0, 10) === iso(time).slice(0, 10)));
  const alarms = [
    ...(l?.failed.length ? [{ kind: 'failed', target: 'landing', words: `A test failed in the landing: ${l.failed.join(', ')}`, ...NOTHING }] : []),
    ...people.filter((a) => a.stopped).map((a) => ({ kind: 'stopped', target: a.id, words: a.words, ...NOTHING })), ...waitsOf(open, needsYou)];
  const trouble = alarms.some((a) => a.kind !== 'needs') || others.some((p) => p.failed + p.stopped > 0);
  const stations = STATIONS.map(([k, name, about]) => { const here = open.filter((t) => t.station === k);
    return { id: `station:${k}`, key: k, name, about, count: k === 'done' ? count : k === 'version' ? null : here.length, tasks: here.map((t) => t.key),
      agents: people.filter((a) => a.station === k).map((a) => a.id), known: true }; });
  const lastHour = moves.filter((m) => m.time <= time && m.time > time - HOUR);
  return { at: iso(time), time, past: false, project: { ...project, release, needsYou },
    work: 0.6 * Math.min(1.5, (busy + (l ? 1 : 0)) / 15) + 0.4 * Math.min(1.5, lastHour.length / 100),
    sentence: `${busy ? `${many(busy, 'agent')} at work.` : 'Nobody is at work, all is quiet.'}${l ? ` ${l.words}.` : ''}`, alarms, trouble, tasks: open, agents: people,
    landing: l, stations, done: { count, listed: count, today: day?.items.filter((f) => f.time <= time).length ?? 0 },
    computer: { load: busy + 0.5, cores: 8 }, testPlaces: { taken: l ? 1 : 0, total: 3, waiting: 0 }, others };
}
/** What went along each way in the last hour, the strongest first. */
function flowsOf(moves, time) {
  const ways = new Map();
  for (const m of moves) {
    if (m.time > time || m.time <= time - HOUR) continue; const id = `way:${m.from}>${m.to}`, back = ORDER.indexOf(m.to) < ORDER.indexOf(m.from);
    if (!ways.has(id)) ways.set(id, { id, from: m.from, to: m.to, back, count: 0, strength: 0, tasks: [], last: '' });
    const w = ways.get(id); w.count++; w.strength = Math.min(1.5, Math.sqrt(w.count / 25)); w.tasks.push(m.task); w.last = iso(m.time);
  }
  return [...ways.values()].sort((a, b) => b.count - a.count);
}

// ----- the nine standing moments -----
/** here: how many tasks stand where; at: which of them have an agent, as [station, step, minutes, more]; went: how many went along which way;
 * name: the number of the n-th task; source: what is finished. */
function standing({ here, at = [], landing = null, went = {}, first = 72, past = false, time = OPENS + 100 * MINUTE,
  name = key, source = list, ...more }) {
  const tasks = new Map(), used = new Set(), moves = []; let n = first;
  for (const [station, count] of Object.entries(here)) for (let i = 0; i < count; i++, n++) {
    const later = past ? finished.get(key(n)) : null;               // what was open then is finished now, under the same title
    tasks.set(name(n), { title: later?.title ?? title(n), station, priority: later?.priority ?? PRIORITIES[n % 5], since: time - (5 + n % 50) * MINUTE });
  }
  const at0 = (station) => [...tasks].filter(([, t]) => t.station === station).map(([k]) => k);
  const agents = at.map(([station, step, minutes, extra], i) => { const free = at0(station), task = extra?.with ?? free.find((k) => !used.has(k)) ?? free[0];
    used.add(task); return { run: `${task.slice(0, task.indexOf(':') + 1)}a${i + 1}`, task, workflow: station === 'refine' ? 'groom' : 'task', step,
      from: time - (minutes + step * 9) * MINUTE, stepFrom: time - minutes * MINUTE, quiet: i % 4, ...extra }; });
  for (const [way, count] of Object.entries(went)) { const [from, to] = way.split('>'), known = at0(to);
    for (let i = 0; i < count; i++) {
      moves.push({ time: time - (count - i) * 2.5 * MINUTE, task: known[i % (known.length || 1)] ?? name((past ? first - 1 : 60) - i), from, to });
    } }
  const l = landing && { from: time - 12 * MINUTE, step: 1, tasks: at0('landing'), ...landing };
  const state = stateOf({ time, tasks, agents, landing: l, moves, work: finishedWork(source), ...more });
  return { state: past ? forgotten(state) : state, flows: flowsOf(moves, time), moments: [], finished: source };
}
// Two projects with the same numbers, as a world is told of all projects: see "Several projects at once" in STATE.md.
const TWO = ['bakery', 'mill'], ofTwo = (n) => `${TWO[n % 2]}:${key(n >> 1)}`;
const spread = (station, steps) => steps.map((step, i) => [station, step, 3 + i * 4]);

const USUAL = { here: { idea: 6, refine: 2, ready: 3, build: 2, review: 1, waiting: 1, landing: 2, accept: 1 }, landing: { passed: 150, left: 6 },
  at: [...spread('refine', [0, 1]), ...spread('build', [0, 2]), ...spread('review', [1])],
  went: { 'idea>refine': 3, 'refine>ready': 3, 'ready>build': 4, 'build>review': 4, 'review>build': 1, 'review>waiting': 2,
    'waiting>landing': 2, 'landing>accept': 1, 'accept>done': 2, 'done>version': 2 } };

export const moments = {
  quiet: standing({ here: { idea: 4, ready: 2, accept: 1 } }),
  usual: standing(USUAL),
  needed: standing({ ...USUAL, needsYou: 1, others: OTHERS.slice(0, 1) }),        // nothing failed or stopped, in the other project neither
  busy: standing({ here: { idea: 14, refine: 5, ready: 9, build: 8, review: 4, waiting: 5, landing: 6, accept: 4 }, landing: { passed: 200, left: 3 },
    at: [...spread('refine', [0, 1, 1, 2, 0]), ...spread('build', [0, 0, 2, 0, 0, 2, 0]), ['build', 0, 31, { from: null, stepFrom: null }], ...spread('review', [1, 3, 4, 1, 1, 3])],
    went: { 'idea>refine': 11, 'refine>ready': 12, 'ready>build': 16, 'build>review': 18, 'review>build': 6, 'review>waiting': 13, 'waiting>landing': 12,
      'landing>waiting': 2, 'landing>accept': 9, 'accept>done': 8, 'done>version': 8 } }),
  failed: standing({ here: { idea: 6, refine: 1, ready: 3, build: 3, review: 1, waiting: 2, landing: 3, accept: 1 }, needsYou: 2,
    landing: { passed: 131, failed: ['oven-door.test'] },
    at: [...spread('refine', [1]), ['build', 0, 14, { stopped: 'the oven did not answer', quiet: 14 }], ...spread('build', [0, 2]), ...spread('review', [1])],
    went: { 'ready>build': 3, 'build>review': 2, 'review>build': 2, 'waiting>landing': 3 } }),
  begun: standing({ here: { idea: 2, refine: 1 }, at: [['refine', 0, 2]], went: { 'idea>refine': 1 }, first: 1, source: [],
    release: null, others: [], project: { key: 'tea-room', name: 'Teaspindle room' } }),
  past: standing({ past: true, time: OPENS - 89 * HOUR, first: 53, release: '1.3', others: [],
    here: { idea: 3, refine: 1, ready: 2, build: 3, waiting: 1, landing: 2, accept: 1 }, landing: { passed: 0 },
    at: [...spread('refine', [0]), ...spread('build', [0, 0, 0])],
    went: { 'refine>ready': 2, 'ready>build': 3, 'build>waiting': 3, 'waiting>landing': 2, 'accept>done': 1 } }),
  pile: standing({ here: { idea: 12, refine: 6, ready: 90, build: 12, review: 6, waiting: 9, landing: 4, accept: 5 }, landing: { passed: 0, left: 16 },
    at: [...spread('refine', [0, 1, 1, 2]), ...spread('build', [0, 0, 2, 0, 0, 2, 0, 0, 0, 2]), ...spread('review', [1, 3, 4, 1])],
    went: { 'refine>ready': 14, 'ready>build': 9, 'build>review': 8, 'review>build': 5, 'review>waiting': 5, 'waiting>landing': 4 } }),
  several: standing({ here: { idea: 120, refine: 14, ready: 160, build: 24, review: 12, waiting: 18, landing: 10, accept: 12 }, first: 144, name: ofTwo,
    needsYou: 3, source: TWO.flatMap((project) => list.map((t) => ({ ...t, id: `${project}:${t.id}` }))), project: { key: '', name: 'All projects' },
    release: null, others: [], landing: { passed: 60, left: 12, tasks: [492, 494, 496, 498, 500].map(ofTwo), also: '; 1 other landing is under way' },
    at: [...spread('refine', [0, 1, 1, 2, 0]), ...spread('build', [0, 0, 2, 0, 0, 2, 0, 0, 0, 2, 0, 0]), ...spread('review', [1, 3, 4, 1, 1])],
    went: { 'idea>refine': 12, 'refine>ready': 14, 'ready>build': 18, 'build>review': 16, 'review>build': 7, 'review>waiting': 10,
      'waiting>landing': 10, 'accept>done': 6 } }),
};

// ----- the day -----
class Day {
  constructor() {
    Object.assign(this, { steps: [], moves: [], told: [], landing: null, needsYou: 0, release: '1.4', time: OPENS, shipped: [] });
    this.tasks = new Map([[68, 'accept'], [69, 'accept'], [70, 'build'], [71, 'ready'], [72, 'ready'], [73, 'idea'], [74, 'idea']]
      .map(([n, station]) => [key(n), { title: title(n), station, priority: PRIORITIES[n % 5], since: null }]));
    this.agents = [{ run: 'd1', task: 'BK-70', workflow: 'task', step: 0, from: OPENS - 15 * MINUTE }];
  }
  tell(kind, target, station, tone, words, more = {}) {
    this.told.push({ kind, target, place: station && `station:${station}`, tone, words, at: iso(this.time), time: this.time, ...more });
  }
  move(task, to) {
    const t = this.tasks.get(task), from = t.station; if (from === to) return; const back = ORDER.indexOf(to) < ORDER.indexOf(from);
    this.moves.push({ time: this.time, task, from, to }); Object.assign(t, { station: to, since: this.time });
    const more = { task, from, to, back }, name = STATIONS[ORDER.indexOf(to)][1];
    if (to !== 'done') {
      this.tell('move', `task:${task}`, to, back ? 'warn' : 'plain', `${task} ${back ? 'goes back to' : 'is now at'} ${name}`, more); return;
    }
    this.tell('done', `task:${task}`, to, 'good', `${task} is accepted and done`, more); this.tasks.delete(task); this.shipped.push(task);
  }
  new(n) { this.tasks.set(key(n), { title: title(n), station: 'idea', priority: PRIORITIES[n % 5], since: this.time });
    this.tell('new', `task:${key(n)}`, 'idea', 'plain', `${key(n)} is new`, { task: key(n), to: 'idea' }); }
  close(n) { this.tell('closed', `task:${key(n)}`, 'idea', 'plain', `${key(n)} was closed`, { task: key(n), from: 'idea' }); this.tasks.delete(key(n)); }
  #agent(kind, a, tone, words, more) {
    this.tell(kind, `agent:${a.run}`, this.tasks.get(a.task).station, tone, words, { agent: `agent:${a.run}`, task: a.task, ...more });
  }
  start(run, n, workflow) {
    const a = { run, task: key(n), workflow, step: 0, from: this.time }; this.agents.push(a);
    this.move(a.task, workflow === 'groom' ? 'refine' : 'build');
    this.#agent('agent-start', a, 'plain', `An agent starts on ${a.task}`);
  }
  next(run, to) {
    const a = this.agents.find((x) => x.run === run), step = to ?? a.step + 1, name = STEPS[a.workflow][step]; Object.assign(a, { step, stepFrom: this.time });
    this.move(a.task, stationOf(a.workflow, name)); this.#agent('agent-step', a, 'plain', `${a.task} is now at “${name}”`, { step: a.step });
  }
  stop(run, why) { const a = this.agents.find((x) => x.run === run); a.stopped = why; this.#agent('agent-stop', a, 'bad', `${a.task} stopped: ${why}`); }
  end(run, to) {
    const a = this.agents.find((x) => x.run === run); this.agents = this.agents.filter((x) => x !== a);
    this.#agent('agent-end', a, 'plain', `The agent on ${a.task} has finished`); this.move(a.task, to);
  }
  land(...n) {
    const tasks = n.map(key); this.landing = { tasks, step: 0, from: this.time, passed: 0, left: 20 }; for (const t of tasks) this.move(t, 'landing');
    this.tell('landing', 'landing', 'landing', 'plain', `A landing of ${many(tasks.length, 'task')} begins`, { tasks });
  }
  landingStep() {
    const step = ++this.landing.step; this.tell('landing-step', 'landing', 'landing', 'plain', `The landing is at “${LANDING[step]}”`, { step });
  }
  tests(passed) { const l = this.landing, count = passed - l.passed; Object.assign(l, { passed, left: Math.round((240 - passed) / 15) });
    this.tell('tests', 'landing', 'landing', 'plain', `${count} more test files passed`, { count, done: passed, total: 240 }); }
  fail(file) { this.landing.failed = [file]; this.tell('test-failed', 'landing', 'landing', 'bad', `A test failed: ${file}`, { files: [file] }); }
  over(landed) {
    const { tasks } = this.landing, words = `${many(tasks.length, 'task')} ${landed ? 'landed' : 'did not land'}`; this.landing = null;
    this.tell(landed ? 'landed' : 'dropped', 'landing', 'landing', landed ? 'good' : 'bad', words, { tasks });
    for (const t of tasks) this.move(t, landed ? 'accept' : 'waiting');
  }
  needs(count) {
    if (count > this.needsYou) this.tell('needs', 'needs', null, 'warn', `${many(count, 'thing')} waiting for you`, { count }); this.needsYou = count;
  }
  ship(version) {
    const tasks = this.shipped; this.shipped = []; this.release = version;
    for (const task of tasks) this.moves.push({ time: this.time, task, from: 'done', to: 'version' });
    this.tell('release', `version:${version}`, 'version', 'good', `Version ${version} is out`, { version, tasks });
  }
  /** So many minutes after the shop opens this happens; then the stage is shown where things stand. */
  at(minute, happens = () => {}) {
    this.time = OPENS + minute * MINUTE; this.told = []; happens(this);
    this.steps.push({ state: stateOf({ ...this, others: OTHERS }), flows: flowsOf(this.moves, this.time), moments: this.told, finished: list }); return this;
  }
}

export const day = new Day().at(0)
  .at(4, (d) => d.start('d2', 73, 'groom')).at(9, (d) => d.new(75)).at(12, (d) => d.start('d3', 71, 'task')).at(20, (d) => d.next('d2'))
  .at(26, (d) => d.next('d1')).at(31, (d) => d.next('d2')).at(35, (d) => d.end('d2', 'ready')).at(38, (d) => d.next('d1')).at(44, (d) => d.new(76))
  .at(50, (d) => d.start('d4', 72, 'task')).at(56, (d) => d.next('d1')).at(61, (d) => d.next('d3')).at(66, (d) => d.next('d1'))
  .at(70, (d) => d.end('d1', 'waiting')).at(78, (d) => d.next('d3', 4)).at(83, (d) => d.end('d3', 'waiting')).at(90, (d) => d.land(70, 71))
  .at(94, (d) => d.landingStep()).at(98, (d) => d.tests(60)).at(103, (d) => d.tests(118)).at(106, (d) => d.fail('oven-door.test'))
  .at(112, (d) => d.over(false)).at(116, (d) => d.start('d5', 74, 'groom')).at(124, (d) => d.stop('d4', 'no flour left')).at(126, (d) => d.needs(1))
  .at(140, (d) => { d.needs(0); d.end('d4', 'ready'); }).at(146, (d) => d.start('d6', 72, 'task')).at(150, (d) => d.next('d5'))
  .at(158, (d) => d.close(76)).at(163, (d) => d.next('d5')).at(170, (d) => { d.move('BK-68', 'done'); d.move('BK-69', 'done'); })
  .at(176, (d) => d.end('d5', 'ready')).at(185, (d) => d.ship('1.5')).at(196, (d) => d.next('d6')).at(210, (d) => d.next('d6', 4))
  .at(216, (d) => d.end('d6', 'waiting')).at(230, (d) => d.land(70, 71, 72)).at(234, (d) => d.landingStep()).at(240, (d) => d.tests(90))
  .at(246, (d) => d.tests(180)).at(252, (d) => d.tests(240)).at(255, (d) => d.landingStep()).at(260, (d) => d.over(true)).at(300)
  .at(385, (d) => d.move('BK-71', 'done')).at(400, (d) => d.ship('1.6')).at(480).steps;
