// What a 3D world is told (DH-2895), made of the panel's own answers and without a browser: the facts have the form of
// STATE.md, their sentence and numbers are those of the plain page, and each recorded change is one moment.
import assert from 'node:assert/strict';
import test from 'node:test';
import { finishedWork } from '../components/fun-worlds/stage/finished.js';
import { attention, escape } from '../src/ui-assets/fun/draw.mjs';
import { sentence, stations } from '../src/ui-assets/fun/now.mjs';
import { stateAt } from '../src/ui-assets/fun/past.mjs';
import { moments } from '../components/fun-worlds/sample.js';
import { wrongScene } from './fun-worlds-form.mjs';

const missing = (e) => { if (e.code === 'ERR_MODULE_NOT_FOUND') return {}; throw e; };
const { newlyDone, worldFacts, worldMoments } = await import('../src/ui-assets/fun/world-facts.mjs').catch(missing);

const T = Date.parse('2026-12-20T10:00:00.000Z'), ago = (min) => new Date(T - min * 60000).toISOString();
const run = (id, more = {}) => ({ id, workflow: 'hornbook-task', kind: 'Build', task: null, title: null, steps: ['implement', 'verify', 'review', 'fix', 'final-gate'], step: 'implement', stepMinutes: 1, minutes: 2, quietMinutes: 3, model: 'a-model', effort: 'high', stopped: null, ...more });
const landing = (more = {}) => ({ id: 'lane-1', tasks: ['DH-6'], steps: ['Merge', 'Full check', 'Land'], step: 'Full check', doing: 'Checks running', failed: false, done: 3, all: 10, minutes: 4, left: 6, failures: [], ...more });
const task = (id, stage, more = {}) => ({ id, title: `The task ${id}`, stage, priority: 'medium', holder: null, ...more });
const project = (more = {}) => ({ key: 'shop', name: 'Shop', release: 'rel-1', waiting: 0, waits: [], stages: {}, tasks: [], runs: [], landing: null, lately: [], unknown: [], ...more });
const now = (own, others = [], at = ago(0)) => ({ at, computer: { cpu: 40, places: { taken: 1, limit: 3 } }, projects: [project(own), ...others] });
const EVENTS = [
  { kind: 'step', task: 'DH-1', step: 'draft', at: ago(300) }, { kind: 'step', task: 'DH-2', step: 'po-decision', at: ago(200) },
  { kind: 'run-started', id: 'a', task: 'DH-3', workflow: 'hornbook-task', name: 'Build', at: ago(50) }, { kind: 'run-started', id: 'b', task: 'DH-4', workflow: 'hornbook-task', name: 'Build', at: ago(45) },
  { kind: 'run-stopped', id: 'b', task: 'DH-4', workflow: 'hornbook-task', name: 'Build', at: ago(43) },
  { kind: 'run-ended', id: 'z', task: 'DH-5', workflow: 'hornbook-task', name: 'Build', verdict: 'passed', says: 'passed', at: ago(40) },
  { kind: 'landing-ended', id: 'l0', tasks: ['DH-7'], outcome: 'landed', brought: ['DH-7'], begun: ago(60), at: ago(30) },
];
const history = { at: ago(0), projects: [{ key: 'shop', name: 'Shop', events: [...EVENTS].sort((a, b) => (a.at < b.at ? -1 : 1)), landing: null, unknown: [], tasks: { 'DH-1': { title: 'One', stage: 'REFINING', since: ago(300) }, 'DH-9': { title: 'Nine', stage: 'IDEA', since: ago(900) } } }] };
const DONE = [{ id: 'DH-90', title: 'Old', at: null }, { id: 'DH-91', title: 'Yesterday', at: ago(1500) }, { id: 'DH-92', title: 'Today', at: ago(20) }];
const open = [task('DH-9', 'IDEA'), task('DH-1', 'REFINING'), task('DH-2', 'READY', { holder: 'agent:x' }), task('DH-3', 'IMPLEMENTING'), task('DH-4', 'IMPLEMENTING'), task('DH-8', 'REVIEW'), task('DH-5', 'VERIFY'), task('DH-6', 'VERIFY'), task('DH-7', 'ACCEPTANCE', { priority: 'someday', title: null })];
const busy = { tasks: open, landing: landing({ failures: ['test/a.test.mjs'] }), waiting: 1, waits: [{ task: 'DH-2', what: 'answer its question' }],
  runs: [run('a', { task: 'DH-3', title: 'Three' }), run('b', { task: 'DH-4', step: 'review', stopped: 'It waits for an answer.' }), run('c', { workflow: 'hornbook-selftest', kind: 'Self-test', minutes: null, stepMinutes: null, quietMinutes: null, model: null, effort: null, step: null })],
  lately: [{ kind: 'run', id: 'y', task: 'DH-2', workflow: 'hornbook-task', name: 'Build', verdict: 'blocked', says: 'ended blocked', at: ago(5) }] };
const facts = (answer, more = {}) => {
  assert.equal(typeof worldFacts, 'function', 'hb makes the facts of a world of its answers');
  return worldFacts({ now: answer, history, finished: finishedWork(DONE), key: 'shop', ...more });
};
const form = (told, where) => assert.deepEqual(wrongScene({ ...told, moments: [] }, where), []);
const count = (state, key) => state.stations.find((s) => s.key === key).count;

test('a quiet hour, a busy one and an hour of the past have the form of the handbook, and the sentence, numbers and alarms of the plain page', () => {
  const past = stateAt(now(busy), history, T - 42 * 60000);
  for (const [name, answer, more] of [['quiet', now({ tasks: open })], ['busy', now(busy)], ['past', past, { past: true }]]) {
    const told = facts(answer, more), { state } = told, one = { projects: [answer.projects[0]] };
    form(told, name);
    assert.equal(state.sentence, sentence(one), name);
    const page = Object.fromEntries(stations(answer.projects[0]).map((s) => [s.name, s.tasks.length]));
    assert.deepEqual(['idea', 'refine', 'ready', 'waiting', 'landing', 'accept'].map((k) => count(state, k)), ['Idea', 'Refinement', 'Ready', 'Waiting to land', 'Landing', 'To accept'].map((k) => page[k]), name);
    assert.equal(count(state, 'build') + count(state, 'review'), page['Build and review'], `${name}: Build and Review are the page's Build and review`);
    const list = attention(one, { at: more ? state.time : null });
    const alarm = (words) => escape(words).replace(/\bDH-\d+\b/g, '<span class="fun-id">$&</span>');
    assert.deepEqual(state.alarms.filter((a) => !list.includes(`<b>${alarm(a.words)}</b>`)), [], `${name}: every alarm stands on the page`);
    assert.equal(state.agents.some((a) => a.stopped), name !== 'quiet', `${name}: an agent that stands still is told as one`);
    assert.deepEqual([state.computer, state.testPlaces, state.past], [null, null, name === 'past']);
  }
  const { state } = facts(now(busy));
  assert.deepEqual(state.alarms.map((a) => [a.kind, a.target]), [['failed', 'landing'], ['stopped', 'agent:b'], ['needs', 'needs']], 'the run that failed has no place in a world, so only the page names it');
  const asked = (waits) => facts(now({ ...busy, waits })).state.alarms.map((a) => [a.kind, a.task, a.title, a.action]).slice(2);
  assert.deepEqual(state.alarms.slice(0, 2).map((a) => [a.task, a.title, a.action]), [[null, null, null], [null, null, null]], 'only what waits asks for something');
  assert.deepEqual(asked([{ task: 'DH-7', what: 'Accept result', action: 'Accept' }, { task: 'DH-2', what: 'Answer groom question', action: 'Answer' }, { task: 'DH-99', what: 'look at it' }]),
    [['needs', 'DH-7', null, 'Accept'], ['needs', 'DH-2', 'The task DH-2', 'Answer'], ['needs', 'DH-99', null, 'Look at']], 'a title nobody knows is not made up');
  assert.deepEqual([state.done.count, state.done.today, count(state, 'done'), count(state, 'version')], [3, 1, 3, null]);
  assert.deepEqual(state.tasks.filter((t) => ['build', 'review'].includes(t.station)).map((t) => [t.key, t.station, t.agent, t.stopped]), [['DH-3', 'build', 'agent:a', false], ['DH-4', 'review', 'agent:b', true], ['DH-8', 'review', null, false]]);
  const seven = state.tasks.find((t) => t.key === 'DH-7');
  assert.deepEqual([seven.priority, seven.title], [null, ''], 'a priority or a title nobody knows is no guess');
});

test('a world is told whether something failed or stopped in a project of its picture, by the list the page shows first', () => {
  const ended = (verdict) => ({ lately: [{ kind: 'run', id: 'y', task: 'DH-3', workflow: 'hornbook-task', name: 'Build', verdict, says: verdict, at: ago(1) }] }), waits = { waiting: 1, waits: [{ task: 'DH-7', what: 'Accept result', action: 'Accept' }] };
  for (const [what, own, trouble] of [['nothing', {}, false], ['only something that waits', waits, false], ['a run that passed', ended('passed'), false], ['a run that failed', { ...waits, ...ended('failed') }, true], ['a run that failed and is taken up again', { ...ended('failed'), runs: [run('b', { task: 'DH-3' })] }, false],
    ['an agent that stopped', { runs: [run('b', { stopped: 'It waits.' })] }, true], ['a test', { landing: landing({ failures: ['test/a.test.mjs'] }) }, true], ['a check without a file', { landing: landing({ failed: true }) }, true], ['something not known', { unknown: ['its landing'] }, false]]) {
    const mill = project({ key: 'mill', name: 'Mill', ...own }), both = { history: { at: ago(0), projects: ['shop', 'mill'].map((key) => ({ ...history.projects[0], key })) } };
    for (const [where, told] of [['here', facts(now(own))], ['in another project', facts(now({}, [mill]))], ['in one of all', facts(now({}, [mill]), { ...both, key: null })]]) { form(told, `${what} ${where}`); assert.equal(told.state.trouble, trouble, `${what} ${where}`); }
  }
  assert.equal(facts(now({}, [project({ key: 'mill', ...ended('failed'), tasks: null })])).state.trouble, false, 'a project that is not in the picture');
  assert.equal(facts(stateAt(now(busy), history, T - 42 * 60000), { past: true }).state.trouble, null, 'of the past nobody knows it');
});

test('an hour of the past says only what is on record, and its flows are those of that hour', () => {
  const { state, flows } = facts(stateAt(now(busy), history, T - 42 * 60000), { past: true });
  assert.deepEqual([state.project.needsYou, state.stations.find((s) => s.key === 'review').known, state.others], [null, false, []]);
  assert.deepEqual(state.agents.map((a) => [a.run, a.steps, a.life, a.minutes]), [['a', [], null, 8], ['b', [], null, 3]]);
  assert.deepEqual([state.landing.tests, state.landing.share, state.landing.step, state.landing.minutes], [null, null, null, 18]);
  assert.deepEqual(flows.map((f) => [f.id, f.tasks, f.back]), [['way:ready>build', ['DH-3', 'DH-4'], false], ['way:waiting>landing', ['DH-7'], false]]);
  assert.equal(state.done.count, 2, 'what was finished later is not finished yet');
});

test("DH-2948: an agent in a project's own workflow is told by the name of its step, and as at work when no step is known", () => {
  const told = (workflow, step) => { const { doing, words, kind } = facts(now({ runs: [run('a', { workflow, kind: workflow, step, steps: step ? [step] : [], minutes: null, stepMinutes: null, quietMinutes: null })] })).state.agents[0]; return [doing, words, kind]; };
  assert.deepEqual(told('publish-chapter', 'gather-data'), ['gather data', 'publish-chapter: gather data', 'build'], 'the kind stays one of the named ones');
  assert.deepEqual(told('publish-chapter', null), ['at work', 'publish-chapter: at work', 'build']);
  assert.deepEqual([told('hornbook-task', 'implement')[0], told('hornbook-task', 'prepare')[0], told('hornbook-task', null)[0], told('hornbook-groom', null)[0]], ['being built', 'being built', 'being built', 'being refined'], "hb's own steps read as before");
});

test('every run the sentence counts is an agent, and its words name the workflow that really runs', () => {
  const runs = [
    ['hornbook-task', 'Build', 'implement', 'task build'], ['hornbook-task', 'Build', 'review-head', 'task review'], ['hornbook-task', 'Build', 'fix', 'task repair'], ['hornbook-task', 'Build', 'final-gate', 'task check'],
    ['hornbook-groom', 'Groom', 'draft', 'groom draft'], ['hornbook-groom', 'Groom', 'grill-risk', 'groom question'], ['hornbook-groom', 'Groom', 'synthesize', 'groom settle'],
    ['hornbook-conflict', 'hornbook-conflict', 'resolve', 'conflict merge'], ['hornbook-integrate', 'Landing', 'merge', 'conflict merge'], ['hornbook-recheck', 'Recheck', 'review', 'recheck review'],
    ['hornbook-adjudicate', 'Adjudication', 'propose', 'recheck review'], ['hornbook-judge', 'hornbook-judge', 'judge', 'recheck review'], ['hornbook-tryout', 'Tryout', 'refute', 'recheck review'], ['hornbook-selftest', 'Self-test', 'required-check', 'selftest check'],
    ['hornbook-maintain', 'hornbook-maintain', 'report', 'selftest check'], ['hornbook-retro', 'hornbook-retro', 'report', 'selftest check'], ['our-own', 'our-own', 'review-text', 'task review'], ['our-own', 'our-own', 'sing', 'task build'],
  ].map(([workflow, kind, step, want], i) => ({ want, run: run(`r${i}`, { workflow, kind, step, steps: [step] }) }));
  const told = facts(now({ runs: runs.map((r) => r.run) })), { state } = told;
  form(told, 'all workflows');
  assert.match(state.sentence, new RegExp(`^${runs.length} agents are at work`));
  assert.deepEqual(state.agents.map((a) => `${a.workflow} ${a.kind}`), runs.map((r) => r.want));
  for (const [i, a] of state.agents.entries()) assert.ok(a.words.startsWith(runs[i].run.kind) && a.station === 'version', a.words);
  const [untimed] = facts(now({ runs: [run('a', { task: 'DH-3', minutes: null, stepMinutes: null, quietMinutes: null })] })).state.agents;
  assert.deepEqual([untimed.minutes, untimed.life, untimed.words], [null, null, 'Build of DH-3: being built'], 'an agent whose start is not on record is there, without a time');
});

test('what cannot be read tells nothing new, and another project that is not known is left out', () => {
  assert.equal(facts(now({ runs: null })), null);
  assert.equal(facts(now({ tasks: null })), null);
  assert.equal(facts(now({}), { finished: null }), null);
  const other = (key, more) => project({ key, name: key, tasks: [task('X-1', 'READY')], runs: [run('q'), run('r', { stopped: 'It waits.' })], ...more });
  const told = facts(now({}, [other('mill', { landing: landing({ failures: ['a', 'b'] }) }), other('dark', { runs: null }), other('dim', { tasks: null })])), { state } = told;
  form(told, 'others');
  assert.deepEqual(state.others, [{ key: 'mill', name: 'mill', release: 'rel-1', needsYou: 0, agents: 1, stopped: 1, landing: true, failed: 2, open: 1, done: null }]);
  assert.equal(facts(now({ tasks: open, landing: landing({ minutes: null }) })).state.landing, null, 'a landing without its start is not told in part');
});

test('two answers one second apart give each recorded change once, and nothing for what is merely gone', () => {
  const before = { tasks: open, runs: [run('a', { task: 'DH-3' }), run('b', { task: 'DH-4' }), run('gone', { task: 'DH-8' })], landing: landing() };
  const at = ago(-1 / 60), was = facts(now(before)), record = (more) => ({ at: ago(-1 / 120), ...more });
  const between = (more, from = was) => { const is = facts(now({ ...before, ...more }, [], at)), told = worldMoments(from, is); assert.deepEqual(wrongScene({ ...is, moments: told }, 'x'), []); return { is, told }; };
  const kinds = (more, from) => between(more, from).told.map((m) => [m.kind, m.target]);
  const other = (id, change) => before.runs.map((r) => (r.id === id ? { ...r, ...change } : r)), without = (...ids) => open.filter((t) => !ids.includes(t.id));

  assert.deepEqual(kinds({}), []);
  assert.deepEqual(kinds({ runs: [], landing: null, tasks: without('DH-7', 'DH-6') }), [], 'gone is no ending');
  assert.deepEqual(kinds({ runs: other('b', { step: 'verify' }) }), [['move', 'task:DH-4'], ['agent-step', 'agent:b']]);
  assert.deepEqual(kinds({ runs: other('b', { stopped: 'It waits.' }) }), [['agent-stop', 'agent:b']]);
  assert.deepEqual(kinds({ runs: [...before.runs, run('new', { task: 'DH-2' })], tasks: [...open, task('DH-10', 'IDEA')] }), [['new', 'task:DH-10'], ['agent-start', 'agent:new']]);
  assert.deepEqual(kinds({ runs: before.runs.slice(1), lately: [record({ kind: 'run', id: 'a', task: 'DH-3', workflow: 'hornbook-task', name: 'Build', verdict: 'passed', says: 'passed' })], tasks: open.map((t) => (t.id === 'DH-3' ? { ...t, stage: 'VERIFY' } : t)) }), [['agent-end', 'agent:a'], ['move', 'task:DH-3']]);
  assert.deepEqual(kinds({ runs: before.runs.slice(1), lately: [record({ kind: 'run', id: 'a', task: 'DH-3', workflow: 'hornbook-task', name: 'Build', verdict: 'blocked', says: 'ended blocked' })] }), [['agent-stop', 'agent:a']]);
  assert.deepEqual(kinds({ landing: landing({ done: 5 }) }), [['tests', 'landing']]);
  assert.deepEqual(kinds({ landing: landing({ failures: ['test/a.test.mjs'] }) }), [['test-failed', 'landing']]);
  assert.deepEqual(kinds({ landing: landing({ failed: true }), lately: [record({ kind: 'landing', id: 'lane-1', tasks: ['DH-6'], outcome: 'failed' })] }), [['test-failed', 'landing']], 'the record and the state of one failure are one moment');
  assert.deepEqual(kinds({ landing: landing({ step: 'Land' }) }), [['landing-step', 'landing']]);
  assert.deepEqual(kinds({ landing: null, lately: [record({ kind: 'landing', id: 'lane-1', tasks: ['DH-6'], outcome: 'given up' })] }), [['dropped', 'landing'], ['move', 'task:DH-6']]);
  assert.deepEqual(kinds({ landing: landing({ id: 'lane-2', tasks: ['DH-5'] }), lately: [record({ kind: 'landing', id: 'lane-1', tasks: ['DH-6'], outcome: 'landed' })], tasks: open.map((t) => (t.id === 'DH-6' ? { ...t, stage: 'ACCEPTANCE' } : t)) }),
    [['landed', 'landing'], ['move', 'task:DH-5'], ['move', 'task:DH-6'], ['landing', 'landing']]);
  assert.deepEqual(kinds({ release: 'rel-2', lately: [record({ kind: 'version', release: 'rel-2' })], waiting: 2, waits: [] }), [['release', 'version:rel-2'], ['needs', 'needs']]);
  const accept = { task: 'DH-7', what: 'Accept result' }, answer = { task: 'DH-2', what: 'Answer groom question' }, asking = (...waits) => ({ waiting: waits.length, waits });
  for (const [what, old, next, comes] of [['another in its place', [accept], [answer], true], ['another thing asked of the same task', [accept], [{ ...accept, what: 'Check' }], true], ['a second question of one task', [answer], [answer, answer], true], ['one new and two answered', [accept, answer], [{ ...answer, task: 'DH-3' }], true],
    ['the same in another order', [accept, answer], [answer, accept], false], ['one answered', [accept, answer], [answer], false]]) assert.deepEqual(kinds(asking(...next), facts(now({ ...before, ...asking(...old) }))), comes ? [['needs', 'needs']] : [], what);
  assert.deepEqual(kinds({ waiting: 1, waits: [] }, facts(now({ ...before, ...asking(accept) }))), [], 'a number that is known without its things is compared as a number');
  assert.deepEqual(kinds(asking(accept), facts(now({ ...before, waiting: null, waits: [] }))), [], 'what is known again is not new');
  assert.deepEqual(kinds({ tasks: without('DH-9'), lately: [record({ kind: 'step', task: 'DH-9', step: 'close', says: 'it was closed' })] }), [['closed', 'task:DH-9']]);
  assert.deepEqual(kinds({ tasks: [...open, task('DH-91', 'READY')], lately: [record({ kind: 'step', task: 'DH-91', step: 'reopen', says: 'it was opened again' })] }), [['move', 'task:DH-91']], 'a task that is opened again is not new');

  const accepted = [record({ kind: 'accepted', task: 'DH-7' })], done = between({ tasks: without('DH-7'), lately: accepted });
  assert.deepEqual(done.told.map((m) => [m.kind, m.from, m.to]), [['done', 'accept', 'done']]);
  assert.deepEqual(newlyDone(was, done.told).map(({ id, priority }) => [id, priority]), [['DH-7', null]], 'the finished work holds the task before the moment speaks of it');
  assert.deepEqual(worldMoments(done.is, facts(now({ ...before, tasks: without('DH-7'), lately: accepted }, [], ago(-2 / 60)))), [], 'and a second later nothing is told again');
  const early = between({ lately: accepted });
  assert.deepEqual(early.told, [], 'a task the list still holds is not told as done');
  assert.deepEqual(kinds({ tasks: without('DH-7'), lately: accepted }, early.is), [['done', 'task:DH-7']], 'but as soon as it has left the list');
});

test('during a replay the moments come from the records between the two times', () => {
  const at = (min) => facts(stateAt(now(busy), history, T - min * 60000), { past: true });
  assert.deepEqual(worldMoments(at(51), at(49)).map((m) => [m.kind, m.target]), [['move', 'task:DH-3'], ['agent-start', 'agent:a']]);
  assert.deepEqual(worldMoments(at(41), at(39)).filter((m) => m.kind.startsWith('agent')).map((m) => [m.kind, m.target]), [['agent-end', 'agent:z']]);
  assert.deepEqual(worldMoments(at(41), facts(now(busy))), [], 'a jump from the past to now tells no story');
});

// Three projects whose tasks have the same numbers: DH-6 and DH-3 are three tasks each.
const named = (key, more = {}) => project({ key, name: key[0].toUpperCase() + key.slice(1), tasks: open, ...more });
const three = (mill = {}, yard = {}, at = ago(0)) => ({ ...now(busy, [], at), projects: [project(busy), named('mill', { runs: [run('a', { task: 'DH-3' })], ...mill }), named('yard', { tasks: [task('DH-6', 'VERIFY'), task('DH-3', 'IDEA')], waiting: 2, ...yard })] });
const ofAll = [['shop', DONE], ['mill', DONE.slice(1)], ['yard', []]].flatMap(([key, tasks]) => tasks.map((t) => ({ ...t, id: `${key}:${t.id}` })));
const all = (answer, more = {}) => facts(answer, { key: null, finished: finishedWork(ofAll), history: { at: ago(0), projects: ['shop', 'mill'].map((key) => ({ ...history.projects[0], key })) }, ...more });
const pages = (projects) => projects.map((p) => Object.fromEntries(stations(p).map((x) => [x.name, x.tasks.length])));

test('DH-2949: all projects are one picture with the sums of the plain page, and equal numbers of two projects stay apart', () => {
  for (const [name, answer, more] of [['now', three()], ['past', stateAt(three(), { at: ago(0), projects: ['shop', 'mill', 'yard'].map((key) => ({ ...history.projects[0], key })) }, T - 42 * 60000), { past: true }]]) {
    const told = all(answer, more), { state } = told, page = pages(answer.projects), sum = (at) => page.reduce((n, p) => n + p[at], 0);
    form(told, name);
    assert.deepEqual([state.project.key, state.project.name, state.others], ['', 'All projects', []], name);
    assert.equal(state.sentence, sentence({ projects: answer.projects }), name);
    assert.deepEqual(['idea', 'refine', 'ready', 'waiting', 'landing', 'accept'].map((k) => count(state, k)), ['Idea', 'Refinement', 'Ready', 'Waiting to land', 'Landing', 'To accept'].map(sum), name);
    assert.equal(count(state, 'build') + count(state, 'review'), sum('Build and review'), name);
    assert.equal(new Set(state.tasks.map((t) => t.id)).size, state.tasks.length, `${name}: no two tasks are one`);
    assert.equal(state.agents.length, answer.projects.reduce((n, p) => n + p.runs.length, 0), name);
  }
  const { state, flows } = all(three());
  assert.deepEqual(state.tasks.filter((t) => t.key.endsWith(':DH-3')).map((t) => [t.id, t.station, t.agent]), [['task:shop:DH-3', 'build', 'agent:shop:a'], ['task:mill:DH-3', 'build', 'agent:mill:a'], ['task:yard:DH-3', 'idea', null]]);
  assert.deepEqual([state.project.needsYou, state.done.count, state.done.today, count(state, 'done')], [3, 5, 2, 5]);
  assert.deepEqual(flows.map((f) => [f.id, f.count]), facts(now(busy)).flows.map((f) => [f.id, 2 * f.count]), 'both histories went the same ways');
  assert.deepEqual([state.project.release, all(three({ release: 'rel-2' })).state.project.release], ['rel-1', null], 'one version only where all use it');
  assert.deepEqual(state.alarms.map((a) => a.target), ['landing', 'agent:shop:b', 'needs']);
  const { alarms } = all(three({}, { waits: [{ task: 'DH-3', what: 'Approve as Ready', action: 'Approve' }] })).state;
  assert.deepEqual(alarms.slice(2).map((a) => [a.task, a.title, a.action]), [['shop:DH-2', 'The task DH-2', 'Look at'], ['yard:DH-3', 'The task DH-3', 'Approve']], 'each begins with its project');
});

test('DH-2949: of several landings the failed one is shown before the oldest, and its words name how many others are under way', () => {
  const shown = (mill, yard) => { const told = all({ ...three(mill, yard), projects: three(mill, yard).projects.map((p) => (p.key === 'shop' ? { ...p, landing: landing() } : p)) }); form(told, 'landings'); return told.state; };
  const running = shown({ landing: landing({ id: 'lane-7', minutes: 9 }) });
  assert.deepEqual([running.landing.key, running.landing.tasks, count(running, 'landing')], ['mill:lane-7', ['mill:DH-6'], 2], 'the one that runs longest');
  assert.match(running.landing.words, /^A landing of 1 task has passed 3 of 10 test files, about 6 min left; 1 other landing is under way$/);
  const failed = shown({ landing: landing({ minutes: 9 }) }, { landing: landing({ id: 'lane-9', minutes: 1, failures: ['test/b.test.mjs'] }) });
  assert.deepEqual([failed.landing.key, failed.landing.failed, failed.alarms.filter((a) => a.target === 'landing').length], ['yard:lane-9', ['test/b.test.mjs'], 1]);
  assert.match(failed.landing.words, /has failed: test\/b\.test\.mjs; 2 other landings are under way$/);
  assert.doesNotMatch(shown({}).landing.words, /other/, 'a lone landing names no others');
});

test('DH-2949: a project that cannot be read is named and does not empty the world of the others', () => {
  for (const [what, more] of [['tasks', { tasks: null }], ['runs', { runs: null }]]) {
    const answer = three({ ...more, unknown: [what] }), told = all(answer), { state } = told;
    form(told, what);
    for (const key of ['shop', 'yard']) assert.equal(state.tasks.filter((t) => t.key.startsWith(`${key}:`)).length, answer.projects.find((p) => p.key === key).tasks.length, key);
    const says = attention({ projects: answer.projects }, { at: null });
    assert.match(says, /Mill/, 'the page over the world names it');
    assert.deepEqual(worldMoments(told, all(three({}, {}, ago(-1 / 60)))).filter((m) => /mill:/.test(m.target)), [], 'once it is read again nothing in it is told as new');
  }
  const none = three(); assert.equal(all({ ...none, projects: none.projects.map((p) => ({ ...p, tasks: null })) }), null, 'only where nothing can be read is there nothing to tell');
});

test('DH-2949: each project tells its own moments, and of the landings only the one that is shown', () => {
  const at = ago(-1 / 60), was = all(three({ landing: landing({ id: 'lane-7' }) })), kinds = (is) => { const told = worldMoments(was, is); assert.deepEqual(wrongScene({ ...is, moments: told }, 'x'), []); return told.map((m) => [m.kind, m.target]); };
  assert.equal(was.state.landing.key, 'shop:lane-1');
  assert.deepEqual(kinds(all(three({ landing: landing({ id: 'lane-7' }) }, {}, at))), []);
  assert.deepEqual(kinds(all(three({ landing: landing({ id: 'lane-7', done: 9, step: 'Land' }), tasks: open.map((t) => (t.id === 'DH-2' ? { ...t, stage: 'IMPLEMENTING' } : t)) }, { waiting: 3 }, at))), [['move', 'task:mill:DH-2'], ['needs', 'needs']]);
  const asked = (task) => ({ landing: landing({ id: 'lane-7' }), waiting: 1, waits: [{ task, what: 'Accept result', action: 'Accept' }] });
  assert.deepEqual(worldMoments(all(three(asked('DH-7'))), all(three(asked('DH-5'), {}, at))).map((m) => [m.kind, m.count]), [['needs', 4]], 'one thing takes the place of another in one project');
  const accepted = all(three({ landing: landing({ id: 'lane-7' }), tasks: open.filter((t) => t.id !== 'DH-7'), lately: [{ kind: 'accepted', task: 'DH-7', at }] }, {}, at)), told = worldMoments(was, accepted);
  assert.deepEqual([told.map((m) => [m.kind, m.task]), newlyDone(was, told).map((t) => t.id)], [[['done', 'mill:DH-7']], ['mill:DH-7']]);
});

// DH-3112: a world of all projects tells two checkouts of one backlog as it tells one that knows everything both know.
test('two checkouts of one backlog give a world the numbers of one alone, also where only one of them knows a run or a landing', () => {
  const book = finishedWork(DONE.map((t) => ({ ...t, id: `shop:${t.id}` }))), [record] = history.projects, local = (e) => !e.kind.startsWith('step');
  const ended = [{ kind: 'step', task: 'DH-5', step: 'review', says: 'was reviewed', at: ago(4) }, ...busy.lately], own = { ...busy, lately: ended };
  // Each is [what a checkout has now, its records]: everything, or the backlog with a part of what happened in the folder.
  const has = (more, keep) => [{ ...own, ...more }, record.events.filter(keep)];
  const all = [own, record.events], none = { runs: [], landing: null, lately: ended.filter((e) => e.kind === 'step') };
  const SHARED = {
    'the same twice': [all, all],
    'the runs in the second': [has({ ...none, landing: own.landing }, (e) => !e.kind.startsWith('run-')), has({ landing: null }, (e) => !e.kind.startsWith('landing-'))],
    'the landings in the second': [has({ landing: null }, (e) => !e.kind.startsWith('landing-')), has({ ...none, landing: own.landing }, (e) => !e.kind.startsWith('run-'))],
    'nothing of its own in the second': [all, has(none, (e) => !local(e))],
  };
  const told = (checkouts, { min = null, change = (x) => x, at = ago(0) } = {}) => {
    const names = ['shop', 'twin'], state = { ...now({}, [], at), projects: checkouts.map(([more], i) => project({ key: names[i], name: names[i], sameAs: i ? 'shop' : null, ...change(more) })) };
    const records = { at: ago(0), projects: checkouts.map(([, events], i) => ({ ...record, key: names[i], name: names[i], events })) };
    return worldFacts({ now: min === null ? state : stateAt(state, records, T - min * 60000), history: records, finished: book, key: null, past: min !== null });
  };
  const numbers = ({ state, flows }) => ({
    sentence: state.sentence, work: state.work, needs: state.project.needsYou, done: state.done, flows: flows.map((f) => [f.id, f.count, f.tasks]), landing: state.landing && [state.landing.tasks, state.landing.words], alarms: state.alarms.map((a) => a.words),
    stations: state.stations.map((s) => [s.key, s.count, [...s.tasks].sort(), s.agents.length]), agents: state.agents.map((a) => [a.run.split(':').at(-1), a.task, a.station]).sort(), tasks: state.tasks.map((t) => [t.key, t.station, t.since, t.agent?.split(':').at(-1) ?? null]).sort(),
  });
  for (const min of [null, 0, 35, 42, 200]) {
    const one = numbers(told([all], { min }));
    for (const [what, checkouts] of Object.entries(SHARED)) { const both = told(checkouts, { min }); form(both, what); assert.deepEqual(numbers(both), one, `${what}, ${min ?? 'now'}`); }
  }
  // One second later a build has ended, a landing has landed in part and its task is accepted: each is told once.
  const at = ago(-1 / 60), end = [{ kind: 'run', id: 'a', task: 'DH-3', workflow: 'hornbook-task', name: 'Build', verdict: 'passed', says: 'passed', at }, { kind: 'landing', id: 'lane-1', tasks: ['DH-6', 'DH-5'], outcome: 'landed in part', at }, { kind: 'accepted', task: 'DH-7', at }];
  const change = (more) => ({ ...more, tasks: open.filter((t) => t.id !== 'DH-7').map((t) => (t.id === 'DH-3' ? { ...t, stage: 'VERIFY' } : t.id === 'DH-6' ? { ...t, stage: 'ACCEPTANCE' } : t)), runs: more.runs.filter((r) => r.id !== 'a'), landing: null,
    lately: [...end.filter((e) => (e.kind === 'run' ? more.runs.length : e.kind === 'landing' ? more.landing : true)), ...more.lately] });
  const moments = (checkouts) => worldMoments(told(checkouts), told(checkouts, { change, at })).map((m) => [m.kind, m.target.split(':').at(-1), m.words, m.station, m.tasks]).sort();
  assert.deepEqual(moments([all]).map(([kind]) => kind), ['agent-end', 'done', 'landed', 'move', 'move'], 'and there is something to tell');
  for (const [what, checkouts] of Object.entries(SHARED)) assert.deepEqual(moments(checkouts), moments([all]), what);
});

// DH-3182: a world shows building and review apart, each under the name of the board. The sample of somebody who builds a
// world is not made by hb, so it is held to the same names.
test('a world calls its stations what the board calls its columns, and the sample of a world does the same', () => {
  const names = ({ stations: list }) => list.map((s) => s.name), { state } = facts(now(busy));
  assert.deepEqual(names(state), ['Idea', 'Refinement', 'Ready', 'Build', 'Review', 'Waiting to land', 'Landing', 'To accept', 'Done', 'Versions']);
  for (const [name, sample] of Object.entries(moments)) assert.deepEqual(names(sample.state), names(state), `the sample ${name}`);
});
