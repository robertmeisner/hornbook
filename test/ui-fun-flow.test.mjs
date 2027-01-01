// The flow and the time machine of Fun mode (DH-2889). The model without a page: which moves the records of the last days
// tell, what was going on at a given time and how much, and the replay with its clock given. Then the answer the page
// draws them from, over the page server: only what is new, no receipt opened, and what cannot be read is named.
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import test, { after } from 'node:test';
import { setGitSpawn } from '../components/backlog/lib/ledger.mjs';
import { statePath } from '../src/names.mjs';
import { ID, T, clock, project, row, serve } from './ui-fun-fixture.mjs';

after(() => setGitSpawn());
const missing = (e) => { if (e.code === 'ERR_MODULE_NOT_FOUND') return {}; throw e; };
const { amount, merged, moves, stateAt } = await import('../src/ui-assets/fun/past.mjs').catch(missing);
const { keyed, player } = await import('../src/ui-assets/fun/replay.mjs').catch(missing);
const { stations } = await import('../src/ui-assets/fun/now.mjs');
const { draw } = await import('../src/ui-assets/fun/draw.mjs');
const { strip } = await import('../src/ui-assets/fun/flow.mjs');
const made = (fn, what) => assert.equal(typeof fn, 'function', `the model of the flow says ${what}`);

// Times are minutes before T, the now of these tests.
const MIN = 60000, DAY = 24 * 60, ago = (min) => new Date(T - min * MIN).toISOString();
const step = (min, task, name) => ({ kind: 'step', task, step: name, at: ago(min) });
const start = (min, id, task, workflow = 'hornbook-task') => ({ kind: 'run-started', id, task, workflow, name: workflow === 'hornbook-task' ? 'Build' : 'Groom', at: ago(min) });
const end = (min, id, task, verdict = 'passed', workflow = 'hornbook-task') => ({ ...start(min, id, task, workflow), kind: 'run-ended', verdict, says: verdict === 'passed' ? 'passed' : `ended ${verdict}` });
const landing = (from, to, id, tasks, outcome = 'landed') => ({ kind: 'landing-ended', id, tasks, outcome, brought: outcome === 'landed' ? tasks : [], begun: ago(from), at: ago(to) });
const past = (events, tasks = {}, more = {}) => ({ key: 'shop', name: 'shop', events: [...events].sort((a, b) => (a.at < b.at ? -1 : 1)), tasks, landing: null, unknown: [], ...more });
const task = (stage, since = null) => ({ title: 'A task', stage, since: since === null ? null : ago(since) });
const told = (p, from, to) => moves(p, from, to).map((m) => `${m.task} ${m.from} > ${m.to} ${(T - Date.parse(m.at)) / MIN}`);
const live = (more = {}) => ({ at: ago(0), computer: { cpu: null, places: null }, projects: [{ key: 'shop', name: 'shop', release: 'rel-2', waiting: 0, waits: [], stages: {}, tasks: [], runs: [], landing: null, lately: [], unknown: [], ...more }] });

test('a refined task, a small repair, a landing given up and a build sent back give exactly their moves, both ways', () => {
  made(moves, 'which tasks went from one station to another');
  const refined = [step(600, 'DH-1', 'draft'), start(590, 'g1', 'DH-1', 'hornbook-groom'), end(560, 'g1', 'DH-1', 'passed', 'hornbook-groom'), step(560, 'DH-1', 'grill'), step(550, 'DH-1', 'po-decision'),
    step(501, 'DH-1', 'claim'), start(500, 'b1', 'DH-1'), end(450, 'b1', 'DH-1'), step(450, 'DH-1', 'review'), landing(400, 380, 'l1', ['DH-1']), step(379, 'DH-1', 'verify'), step(300, 'DH-1', 'owner-decision')];
  assert.deepEqual(told(past(refined, { 'DH-1': task('DONE', 300) })), [
    'DH-1 Idea > Refinement 600', 'DH-1 Refinement > Ready 550', 'DH-1 Ready > Build and review 500', 'DH-1 Build and review > Waiting to land 450', 'DH-1 Waiting to land > Landing 400', 'DH-1 Landing > To accept 380', 'DH-1 To accept > Done 300']);
  assert.deepEqual(told(past([step(90, 'DH-2', 'goal-fit'), step(89, 'DH-2', 'fast-lane'), step(88, 'DH-2', 'po-decision'), start(80, 'b2', 'DH-2')], { 'DH-2': task('IMPLEMENTING', 81) })),
    ['DH-2 Idea > Ready 88', 'DH-2 Ready > Build and review 80'], 'a small repair goes past the refinement');
  assert.deepEqual(told(past([end(210, 'b3', 'DH-3'), landing(200, 180, 'l3', ['DH-3', 'DH-4'], 'given up'), landing(170, 150, 'l4', ['DH-3'])], { 'DH-3': task('ACCEPTANCE', 149), 'DH-4': task('VERIFY') })), [
    'DH-3 Build and review > Waiting to land 210', 'DH-3 Waiting to land > Landing 200', 'DH-4 Waiting to land > Landing 200', 'DH-3 Landing > Waiting to land 180', 'DH-4 Landing > Waiting to land 180', 'DH-3 Waiting to land > Landing 170', 'DH-3 Landing > To accept 150']);
  assert.deepEqual(told(past([start(100, 'b5', 'DH-5'), end(70, 'b5', 'DH-5', 'blocked'), end(69, 'b5', 'DH-5', 'blocked'), start(60, 'b6', 'DH-5'), end(59, 'b5', 'DH-5', 'cancelled')], { 'DH-5': task('IMPLEMENTING', 101) })),
    ['DH-5 Ready > Build and review 100', 'DH-5 Build and review > Ready 70', 'DH-5 Ready > Build and review 60'], 'a late end of an earlier run moves nothing');
  assert.deepEqual(told(past(refined, { 'DH-1': task('DONE', 300) }), T - 460 * MIN, T - 390 * MIN), ['DH-1 Build and review > Waiting to land 450', 'DH-1 Waiting to land > Landing 400'], 'only the moves of the span asked for');
});

// DH-3104: the backlog alone tells that another computer took a task or gave it back. DH-3105: such a task waits for a new
// approval, so it goes back to Refinement and never to Ready.
test('a task that somebody took goes from Ready to Build once, with and without a run here, and back when it is given back', () => {
  made(moves, 'which tasks went from one station to another');
  const one = (events, stage, since) => told(past(events, { 'DH-1': task(stage, since) })), approved = step(100, 'DH-1', 'po-decision'), claim = step(90, 'DH-1', 'claim'), again = step(45, 'DH-1', 'po-decision'), READY = 'DH-1 Refinement > Ready 100', TAKEN = 'DH-1 Ready > Build and review 90', BACK = 'DH-1 Build and review > Refinement 50', AGAIN = ['DH-1 Refinement > Ready 45', 'DH-1 Ready > Build and review 40'];
  for (const [what, events, stage, expected] of [
    ['a claim alone', [claim], 'IMPLEMENTING', [TAKEN]],
    ['a claim after the approval', [approved, claim], 'IMPLEMENTING', [READY, TAKEN]],
    ['a claim and a later run', [claim, start(60, 'b1', 'DH-1')], 'IMPLEMENTING', [TAKEN]],
    ['a run that ended after a claim', [claim, start(60, 'b1', 'DH-1'), end(50, 'b1', 'DH-1')], 'VERIFY', [TAKEN, 'DH-1 Build and review > Waiting to land 50']],
    ['a claim that a run made', [start(90, 'b1', 'DH-1'), step(89, 'DH-1', 'claim')], 'IMPLEMENTING', [TAKEN]],
    ['a claim given back', [claim, step(50, 'DH-1', 'release')], 'REFINING', [TAKEN, BACK]],
    ['a run that failed, then given back', [claim, start(60, 'b1', 'DH-1'), end(55, 'b1', 'DH-1', 'blocked'), step(50, 'DH-1', 'release')], 'REFINING', [TAKEN, 'DH-1 Build and review > Ready 55', 'DH-1 Ready > Refinement 50']],
    ['given back and closed', [claim, step(50, 'DH-1', 'release'), step(40, 'DH-1', 'close')], 'CLOSED', [TAKEN, BACK]],
    ['sent back by a scope change', [claim, step(50, 'DH-1', 'scope-change')], 'REFINING', [TAKEN, BACK]],
    ['sent back by a scope change and closed', [claim, step(50, 'DH-1', 'scope-change'), step(40, 'DH-1', 'close')], 'CLOSED', [TAKEN, BACK]],
    ['a scope change before anybody took it', [approved, step(95, 'DH-1', 'scope-change')], 'REFINING', []],
    ['taken again', [claim, step(50, 'DH-1', 'release'), again, step(40, 'DH-1', 'claim')], 'IMPLEMENTING', [TAKEN, BACK, ...AGAIN]],
    ['taken again before the late end of the first run', [claim, start(60, 'b1', 'DH-1'), step(50, 'DH-1', 'release'), again, step(40, 'DH-1', 'claim'), end(30, 'b1', 'DH-1', 'cancelled')], 'IMPLEMENTING', [TAKEN, BACK, ...AGAIN]],
    ['an older claim given back', [step(50, 'DH-1', 'release')], 'REFINING', [BACK]],
    ['a claim that ended with the work done', [claim, step(60, 'DH-1', 'verify'), step(50, 'DH-1', 'release')], 'ACCEPTANCE', [TAKEN, 'DH-1 Build and review > To accept 60']],
  ]) assert.deepEqual(one(events, stage, stage === 'IMPLEMENTING' ? 90 : null), expected, what);
  assert.deepEqual(one([claim, step(50, 'DH-1', 'release')], 'VERIFY', 55), [TAKEN, 'DH-1 Build and review > Waiting to land 55'], 'built elsewhere: the stage tells what no run here does, and the claim that ends then gives nothing back');
  const rejected = [claim, step(50, 'DH-1', 'release'), step(30, 'DH-1', 'owner-decision')];
  assert.deepEqual(one(rejected, 'REFINING', 30), [TAKEN, 'DH-1 Build and review > Waiting to land 50', 'DH-1 Waiting to land > Refinement 30'], 'only finished work is decided on, so the claim ended with it');
  // The replay stands on the same moves: the task is at Refinement, and Ready has no more tasks than it had.
  for (const [name, stage] of [['release', 'REFINING'], ['scope-change', 'REFINING'], ['release', 'CLOSED'], ['scope-change', 'CLOSED']]) {
    const closed = stage === 'CLOSED', p = past([approved, claim, step(50, 'DH-1', name), ...(closed ? [step(20, 'DH-1', 'close')] : [])], { 'DH-1': task(stage, closed ? 20 : 50) });
    const at = (min) => stations(stateAt(live(), { at: ago(0), projects: [p] }, T - min * MIN).projects[0]).find((s) => s.tasks.length)?.name;
    assert.deepEqual([at(95), at(60), at(30), at(10)], ['Ready', 'Build and review', 'Refinement', closed ? undefined : 'Refinement'], `${name}, ${stage}`);
  }
});

test('a step that does not tell where the task went is decided by what follows, and is no move where nothing decides it', () => {
  made(moves, 'which tasks went from one station to another');
  const one = (events, stage, since) => told(past(events, { 'DH-1': task(stage, since) }));
  assert.deepEqual(one([step(50, 'DH-1', 'draft'), step(40, 'DH-1', 'po-decision'), step(30, 'DH-1', 'draft')], 'REFINING', 30), ['DH-1 Idea > Refinement 50'], 'refined again after the decision, so it was no approval');
  assert.deepEqual(one([step(50, 'DH-1', 'draft'), step(40, 'DH-1', 'po-decision')], 'REFINING', 50), ['DH-1 Idea > Refinement 50']);
  assert.deepEqual(told(past([step(40, 'DH-1', 'po-decision'), step(30, 'DH-1', 'answer'), step(20, 'DH-1', 'a-later-step')])), [], 'a task whose stage is not known and that nothing followed');
});

test('a late record of a finished task is no move, and an event that stands twice counts once', () => {
  made(merged, 'one history from two answers');
  const events = [step(100, 'DH-1', 'verify'), step(90, 'DH-1', 'owner-decision'), step(80, 'DH-1', 'verify'), end(70, 'b1', 'DH-1'), landing(61, 60, 'l1', ['DH-1']), step(50, 'DH-1', 'draft')];
  const tasks = { 'DH-1': task('DONE', 90) }, once = ['DH-1 Landing > To accept 100', 'DH-1 To accept > Done 90'];
  assert.deepEqual(told(past(events, tasks)), once);
  assert.deepEqual(told(past(events.flatMap((e) => [e, { ...e }]), tasks)), once);
  const answer = (at, list) => ({ at: ago(at), projects: [past(list, tasks)] });
  const both = merged(answer(75, events.slice(0, 3)), answer(0, events.slice(2)));
  assert.deepEqual([both.projects[0].events.length, told(both.projects[0])], [6, once], 'two answers that overlap');
  const old = merged(answer(75, events), { at: ago(-3 * DAY + 85), projects: [past([], {})] });
  assert.deepEqual(old.projects[0].events.map((e) => e.at), events.slice(2).map((e) => e.at), 'what is older than three days leaves');
});

test('of an accepted and a sent-back task, both with a decision on record, only the accepted one goes to done', () => {
  made(moves, 'which tasks went from one station to another');
  const both = [step(60, 'DH-1', 'verify'), step(60, 'DH-2', 'verify'), step(50, 'DH-1', 'owner-decision'), step(50, 'DH-2', 'owner-decision')];
  assert.deepEqual(told(past(both, { 'DH-1': task('DONE', 50), 'DH-2': task('IMPLEMENTING', 50) })), ['DH-1 Landing > To accept 60', 'DH-2 Landing > To accept 60', 'DH-1 To accept > Done 50', 'DH-2 To accept > Build and review 50']);
  const again = [step(60, 'DH-3', 'verify'), step(50, 'DH-3', 'owner-decision'), start(40, 'b3', 'DH-3'), end(30, 'b3', 'DH-3'), step(20, 'DH-3', 'verify'), step(10, 'DH-3', 'owner-decision')];
  assert.deepEqual(told(past(again, { 'DH-3': task('DONE', 10) })), ['DH-3 Landing > To accept 60', 'DH-3 To accept > Build and review 40', 'DH-3 Build and review > Waiting to land 30', 'DH-3 Waiting to land > To accept 20', 'DH-3 To accept > Done 10'], 'sent back first and accepted later');
});

// Two agents and a landing with known ends, a run that never recorded its end and one that lost it to the next run.
const BUSY = [start(2 * DAY, 'old', 'DH-9'), start(400, 'a', 'DH-1'), end(340, 'a', 'DH-1'), start(390, 'b', 'DH-2'), end(310, 'b', 'DH-2', 'blocked'), landing(330, 300, 'l1', ['DH-1']),
  start(260, 'lost', 'DH-3'), start(200, 'next', 'DH-3'), end(150, 'next', 'DH-3')];
const STANDS = { 'DH-1': task('ACCEPTANCE', 300), 'DH-2': task('READY'), 'DH-3': task('VERIFY'), 'DH-9': task('IMPLEMENTING') };

test('at three times of a known history exactly the right agents and landings are at work', () => {
  made(stateAt, 'what was going on at a time');
  const history = { at: ago(0), projects: [past(BUSY, STANDS)] };
  const now = live({ tasks: [{ id: 'DH-1', title: 'One', stage: 'ACCEPTANCE' }, { id: 'DH-2', title: 'Two', stage: 'READY' }, { id: 'DH-3', title: 'Three', stage: 'VERIFY' }], waits: [{ task: 'DH-2', what: 'answer' }], waiting: 1 });
  const at = (min) => stateAt(now, history, T - min * MIN).projects[0];
  const seen = (min) => { const p = at(min); return [p.runs.map((r) => r.id), p.landing?.id ?? null]; };
  assert.deepEqual([seen(350), seen(320), seen(299)], [[['a', 'b'], null], [['b'], 'l1'], [[], null]]);
  assert.deepEqual([seen(230), seen(180)], [[['lost'], null], [['next'], null]], 'a run without an end leaves when the next run of its task starts');
  assert.deepEqual([seen(DAY + 1), seen(DAY - 1)], [[['old'], null], [[], null]], 'and at the latest after a day');
  assert.deepEqual(at(350).runs.map((r) => [r.task, r.kind, r.minutes]), [['DH-1', 'Build', 50], ['DH-2', 'Build', 40]]);
  const where = (min) => Object.fromEntries(stations(at(min)).flatMap((s) => s.tasks.map((x) => [x.id, s.name])));
  assert.deepEqual(where(420), { 'DH-1': 'Ready', 'DH-2': 'Ready', 'DH-3': 'Ready', 'DH-9': 'Build and review' });
  assert.deepEqual(where(320), { 'DH-1': 'Landing', 'DH-2': 'Build and review', 'DH-3': 'Ready', 'DH-9': 'Build and review' });
  assert.deepEqual([at(350).waits, at(350).tasks.find((x) => x.id === 'DH-1').title], [[], 'A task'], 'what waits for a person is known for now only');
});

test('a task shows at no station before it was written down, and one that is closed leaves', () => {
  made(stateAt, 'what was going on at a time');
  const events = [step(500, 'DH-7', 'draft'), step(100, 'DH-8', 'draft'), step(50, 'DH-7', 'close')];
  const history = { at: ago(0), projects: [past(events, { 'DH-7': task('CLOSED', 50), 'DH-8': task('REFINING', 100), 'DH-10': task('IDEA', 60) })] };
  const now = live({ tasks: [{ id: 'DH-2', title: 'Old idea', stage: 'IDEA' }, { id: 'DH-8', title: 'Eight', stage: 'REFINING' }, { id: 'DH-10', title: 'Ten', stage: 'IDEA' }] });
  const at = (min) => stateAt(now, history, T - min * MIN).projects[0].tasks.map((x) => x.id).sort();
  assert.deepEqual([at(300), at(90), at(40)], [['DH-2', 'DH-7'], ['DH-2', 'DH-7', 'DH-8'], ['DH-10', 'DH-2', 'DH-8']]);
});

test('how much is going on is nothing when nothing runs and moves, and more in the busier of two hours', () => {
  made(amount, 'how much is going on');
  const history = { at: ago(0), projects: [past(BUSY, STANDS)] };
  assert.equal(amount({ at: ago(0), projects: [past([])] }, T), 0);
  assert.equal(amount(history, T - 30 * MIN), 0, 'long after the last move');
  assert.ok(amount(history, T - 320 * MIN) > amount(history, T - 180 * MIN), 'two agents and a landing against one agent');
  assert.ok(amount(history, T - 180 * MIN) > 0);
});

test('the replay of a day takes between 60 and 90 seconds and ends at now, in steps where motion is not wanted', () => {
  made(player, 'where the replay stands');
  for (const calm of [false, true]) {
    let ms = T, waiting = null;
    const shown = [], play = player({ now: () => ms, even: () => ms, wait: (fn, delay) => { waiting = { fn, delay }; }, show: (at) => shown.push(at), calm: () => calm });
    play.start();
    while (waiting) { const { fn, delay } = waiting; waiting = null; ms += delay; fn(); }
    assert.ok(ms - T >= 60000 && ms - T <= 90000, `it took ${(ms - T) / 1000} s`);
    assert.equal(shown[0], T - DAY * MIN, 'it starts a day ago');
    assert.equal(shown.at(-1), null, 'it ends at now');
    assert.equal(play.playing, false);
    const times = shown.slice(0, -1);
    assert.ok(times.every((at, i) => !i || at > times[i - 1]), 'it only goes forward');
    assert.ok(calm ? times.length <= 25 : times.length > 200, `${times.length} pictures`);
  }
});

test('the replay goes on from an earlier time, stops when asked, and the handle moves with the arrow keys', () => {
  made(keyed, 'where a key moves the handle');
  let ms = T, waiting = null;
  const shown = [], play = player({ now: () => ms, even: () => ms, wait: (fn, delay) => { waiting = { fn, delay }; }, show: (at) => shown.push(at), calm: () => false });
  play.start(T - 60 * MIN);
  assert.equal(shown[0], T - 60 * MIN);
  play.stop();
  const { length } = shown;
  ms += waiting.delay;
  waiting.fn();
  assert.deepEqual([shown.length, play.playing], [length, false], 'a stopped replay shows nothing more');
  const at = T - 60 * MIN;
  assert.deepEqual(['ArrowLeft', 'ArrowDown', 'ArrowRight', 'ArrowUp', 'PageDown', 'Home'].map((key) => (T - keyed(key, at, T)) / MIN), [70, 70, 50, 50, 120, DAY]);
  assert.deepEqual([keyed('End', at, T), keyed('PageUp', at, T), keyed('ArrowRight', null, T)], [null, null, null], 'the end of the strip is now');
  assert.equal(keyed('ArrowLeft', null, T), T - 10 * MIN);
  assert.equal(keyed('ArrowLeft', T - DAY * MIN, T), T - DAY * MIN, 'the strip begins a day ago');
  assert.equal(keyed('a', at, T), undefined, 'every other key is left alone');
});

test('the page draws each way with its tasks of the last hour and day, says it in words, and names the time it shows', () => {
  made(stateAt, 'what was going on at a time');
  const history = { at: ago(0), projects: [past([...BUSY, start(20, 'n', 'DH-2')], STANDS)] };
  const now = live({ tasks: [{ id: 'DH-2', title: 'Two', stage: 'IMPLEMENTING' }] });
  const way = (html, key) => new RegExp(`<a [^>]*data-key="way:${key}"[\\s\\S]*?</a>`).exec(html)?.[0].replace(/&gt;/g, '>') ?? '';
  const html = draw(now, { history });
  assert.match(way(html, 'Ready:Build and review'), /aria-description="[^"]*1 task[^"]*last hour[^"]*4 [^"]*last day/, 'the three builds of the day and the newest one');
  assert.match(way(html, 'Build and review:Ready'), /aria-description="[^"]*back[^"]*"/i, 'the way back says so');
  assert.match(way(html, 'To accept:Done'), /No task/, 'a way nobody went says so too');
  assert.doesNotMatch(html, /Back to now/);
  const then = draw(stateAt(now, history, T - 320 * MIN), { history, at: T - 320 * MIN });
  assert.match(then, /<h1[\s\S]*5 h 20 min ago[\s\S]*<\/h1>/);
  assert.match(then, /Back to now/);
  const open = draw(now, { history, way: 'Ready:Build and review' });
  assert.match(open, /href="\/p\/shop\/task\/DH-3"/, 'the tasks that went a chosen way can be opened');
});

// DH-3112: the moves are in the backlog and in the runs and landings of a checkout, so two checkouts of one backlog know
// them in part or twice. Each way of sharing the records out must read as one checkout that knows them all.
test('two checkouts of one backlog give the ways, their lists, the stations and the last ten minutes of one alone', () => {
  made(stateAt, 'what was going on at a time');
  const steps = [step(100, 'DH-1', 'po-decision'), step(59, 'DH-1', 'claim'), step(9, 'DH-1', 'review'), step(90, 'DH-2', 'po-decision'), step(6, 'DH-3', 'verify'), step(4, 'DH-3', 'owner-decision')];
  const runs = [start(58, 'b1', 'DH-1'), end(9, 'b1', 'DH-1'), start(40, 'b2', 'DH-2')], lands = [landing(30, 7, 'l1', ['DH-3']), landing(5, 2, 'l2', ['DH-1'], 'given up')], open = { id: 'l3', tasks: ['DH-1'], begun: ago(1) };
  const infos = { 'DH-1': task('VERIFY', 9), 'DH-2': task('IMPLEMENTING', 40), 'DH-3': task('DONE', 4) }, tasks = [{ id: 'DH-1', title: 'One', stage: 'VERIFY' }, { id: 'DH-2', title: 'Two', stage: 'IMPLEMENTING' }, { id: 'DH-4', title: 'Four', stage: 'IDEA' }];
  const lately = (events) => events.filter((e) => T - Date.parse(e.at) < 10 * MIN).flatMap((e) => (e.kind === 'step' ? [e.step === 'owner-decision' ? { kind: 'accepted', task: e.task, at: e.at } : { ...e, says: e.step }] : e.kind === 'run-ended' ? [{ ...e, kind: 'run' }] : e.kind === 'landing-ended' ? [{ ...e, kind: 'landing' }] : []));
  const checkout = (key, events, landed, sameAs = null) => {
    const now = landed && { id: landed.id, tasks: landed.tasks, steps: [], step: null, doing: null, failed: false, done: null, all: null, minutes: 1, left: null, failures: [] };
    return { state: { ...live({ tasks, landing: now, lately: lately(events) }).projects[0], key, name: key, sameAs }, record: past(events, infos, { key, name: key, landing: landed }) };
  };
  const seen = (checkouts, min, way) => {
    const history = { at: ago(0), projects: checkouts.map((c) => c.record) }, now = { ...live(), projects: checkouts.map((c) => c.state) }, at = min === null ? null : T - min * MIN;
    const html = draw(at === null ? now : stateAt(now, history, at), { history, at, way }), keys = (of) => [...new Set([...html.matchAll(new RegExp(`data-key="${of}`, 'g'))].map((m) => m[1]))].sort();
    const words = (of) => [...html.matchAll(of)].map((m) => m.slice(1).join(' ').replace(/<[^>]+>/g, ''));
    return { ways: words(/data-key="(way:[^"]+)"[\s\S]*?<span class="fun-count">([\s\S]*?)<\/span>/g), stations: words(/data-key="(station:[^"]+)" href[\s\S]*?<b>([^<]*)<\/b>/g),
      went: keys('went:[^:"]+:([^"]+)"'), links: words(/<li data-key="went:([^:"]+):/g).filter((key) => key !== 'shop'), lately: keys('lately:[^:"]+:([^"]+)"') };
  };
  const whole = [...steps, ...runs, ...lands], shop = checkout('shop', whole, open);
  const shared = {
    'the same history twice': [shop, checkout('twin', whole, open, 'shop')],
    'the runs in the second': [checkout('shop', [...steps, ...lands], open), checkout('twin', [...steps, ...runs], null, 'shop')],
    'the landings in the second': [checkout('shop', [...steps, ...runs], null), checkout('twin', [...steps, ...lands], open, 'shop')],
    'the first one listed last': [checkout('twin', [...steps, ...lands], open, 'shop'), checkout('shop', [...steps, ...runs], null)],
  };
  for (const min of [null, 0, 3, 8, 35, 95]) for (const way of ['Build and review:Waiting to land', 'Waiting to land:Landing', 'To accept:Done']) {
    const one = seen([shop], min, way);
    assert.ok(one.ways.length >= 7 && one.stations.length === 8, 'the page shows the ways and the stations');
    for (const [what, checkouts] of Object.entries(shared)) assert.deepEqual(seen(checkouts, min, way), one, `${what}, ${min ?? 'now'}, ${way}`);
  }
  assert.deepEqual([seen([shop], null, 'To accept:Done').went.length, seen([shop], null).lately.length], [1, 4], 'and there is something to count');
  const agent = { id: 'b2', workflow: 'hornbook-task', kind: 'Build', task: 'DH-2', steps: [], step: null, minutes: 40, stopped: null }, [first, second] = shared['the runs in the second'];
  const busy = draw({ ...live(), projects: [first.state, { ...second.state, runs: [agent] }] }, {});
  assert.match(busy, /class="fun-token busy"[^>]*data-key="task:shop:DH-2"/, 'an agent of the second checkout is at work on the task the first one tells');
  const alone = seen([checkout('twin', whole, open, 'shop')], null, 'To accept:Done');
  assert.deepEqual([alone.went.length, alone.links], [1, ['twin']], 'on its own page the second checkout tells its own');
  const unread = shared['the runs in the second'].map((c, i) => (i ? c : { ...c, state: { ...c.state, tasks: null } }));
  assert.deepEqual(seen(unread, null).stations.slice(0, 7).filter((x) => !x.endsWith('–')), [], 'where the first one is not read yet, the second gives no zero for it');
});

test('the answer behind the page gives three days with their titles, opens no receipt, and later only what is new', async (t) => {
  const time = clock(T), shop = project('shop', time, { tasks: [row('DH-1', 'Shorter checkout', 'ACCEPTANCE', { stageSince: ago(30) }), row('DH-2', 'Clear prices', 'IMPLEMENTING'), row('DH-3', 'Not named', 'READY')] });
  shop.journal({ launch: 'l-9', run: ID(9), workflow: 'hornbook-task', task: 'DH-2', at: ago(4 * DAY) }, { launch: 'l-1', run: ID(1), workflow: 'harness-task', task: 'DH-1', at: ago(90) }, 'half a li', { run: ID(1), workflow: 'harness-task', verdict: 'passed', at: ago(60) });
  shop.landed('lane-0', ['DH-1'], { ago: 30, minutes: 20 });
  const read = [], git = [];
  setGitSpawn({ spawn: (cmd, args, opts) => { git.push(args.join(' ')); return childProcess.spawnSync(cmd, args, { ...opts, windowsHide: true }); } });
  t.after(() => setGitSpawn());
  for (const name of ['readFileSync', 'openSync']) { const real = fs[name]; t.mock.method(fs, name, (...a) => { read.push(String(a[0])); return real(...a); }); }
  const page = await serve(t, time, [shop]);
  await page.now(); // the server has fetched the backlog by its first look
  shop.receipt('DH-1', 'verify');
  const history = async (query = '') => { const { status, body } = await page.get(`/hb-ui/fun/history.json${query}`); assert.equal(status, 200, 'the page server answers the history'); return JSON.parse(body); };
  const [first] = (await history()).projects;
  assert.deepEqual(first.events.map((e) => [e.kind, e.task ?? e.tasks?.join() ?? e.release, (T - Date.parse(e.at)) / MIN]),
    [['run-started', 'DH-1', 90], ['run-ended', 'DH-1', 60], ['landing-ended', 'DH-1', 30], ['step', 'DH-1', 0]]);
  assert.deepEqual([first.events[1].workflow, first.events[1].verdict, first.events[2].brought, first.events[2].begun], ['hornbook-task', 'passed', ['DH-1'], ago(50)]);
  assert.deepEqual(first.tasks, { 'DH-1': { title: 'Shorter checkout', stage: 'ACCEPTANCE', since: ago(30) } }, 'the tasks its events name, and no other');
  assert.deepEqual(first.unknown, []);
  assert.ok(git.length > 0, 'git named the receipts');
  assert.deepEqual([...read, ...git].filter((x) => /receipts[\\/]\S+\.json|cat-file/.test(x)), [], 'no receipt is opened');
  assert.doesNotMatch(JSON.stringify(first), new RegExp(shop.dir.replace(/\\/g, '\\\\\\\\')), 'no path');
  time.forward(120);
  shop.journal({ launch: 'l-2', run: ID(2), workflow: 'hornbook-task', task: 'DH-2', at: time.iso() });
  shop.receipt('DH-2', 'claim');
  const [later] = (await history(`?since=${encodeURIComponent(ago(0))}`)).projects;
  assert.deepEqual(later.events.map((e) => [e.kind, e.task]), [['run-started', 'DH-2'], ['step', 'DH-2']]);
  assert.deepEqual(Object.keys(later.tasks), ['DH-2']);
  assert.equal((await history('?since=yesterday')).projects[0].events.length, 6, 'a time that is none gives everything');
});

test('a project whose run journal cannot be read is named, and the other one is complete', async (t) => {
  const time = clock(T), shop = project('shop', time, { tasks: [row('DH-1', 'Shorter checkout', 'IMPLEMENTING')] }), dark = project('dark', time, { tasks: [row('DH-1', 'Label maker', 'VERIFY')] });
  shop.journal({ launch: 'l-1', run: ID(1), workflow: 'hornbook-task', task: 'DH-1', at: ago(10) });
  fs.rmSync(statePath(dark.dir, 'runs.jsonl'), { recursive: true, force: true });
  fs.mkdirSync(statePath(dark.dir, 'runs.jsonl'), { recursive: true });
  const page = await serve(t, time, [shop, dark]);
  await page.now();
  dark.receipt('DH-1', 'verify');
  const { status, body } = await page.get('/hb-ui/fun/history.json');
  assert.equal(status, 200, 'the page server answers the history');
  const of = (key) => JSON.parse(body).projects.find((p) => p.key === key);
  assert.deepEqual([of('shop').unknown, of('shop').events.map((e) => e.kind)], [[], ['run-started']]);
  assert.match(of('dark').unknown.join(), /runs/);
  assert.deepEqual(of('dark').events.map((e) => e.kind), ['step'], 'what else is on record of it is still answered');
  assert.ok(!body.includes(dark.dir) && !/EISDIR/.test(body), 'no path and no error text');
});

test('a folder in the place of the run journal is named at every look, also where the system gives a folder no size', async (t) => {
  const time = clock(T), dark = project('dark', time, { tasks: [row('DH-1', 'Label maker', 'VERIFY')] }), journal = statePath(dark.dir, 'runs.jsonl');
  fs.rmSync(journal, { recursive: true, force: true });
  fs.mkdirSync(journal, { recursive: true });
  const real = fs.statSync;
  t.mock.method(fs, 'statSync', (file, ...more) => { const stat = real(file, ...more); return file === journal ? Object.assign(stat, { size: 0 }) : stat; }); // as Windows does
  const page = await serve(t, time, [dark]);
  for (const look of ['first', 'second']) {
    assert.match((await page.project('dark')).unknown.join(), /its runs are not known/, `now, ${look} look`);
    const { status, body } = await page.get('/hb-ui/fun/history.json');
    assert.equal(status, 200);
    assert.match(JSON.parse(body).projects[0].unknown.join(), /its earlier runs are not known/, `history, ${look} look`);
    time.forward(2);
  }
});

test('DH-2966: the strip of the last day reads the same within a minute, and another way an hour later', () => {
  const projects = [past(BUSY, STANDS)], drawn = (seconds) => strip({ history: { at: new Date(T + seconds * 1000).toISOString(), projects }, at: null, playing: false });
  const first = drawn(5);
  assert.match(first, /<i class="landing" style="[^"]*\d/, 'the landing has its mark');
  assert.equal(drawn(6), first, 'a second later');
  assert.equal(drawn(15), first, 'ten seconds later');
  assert.notEqual(drawn(3605), first, 'an hour later');
});

test('DH-2966: what has just happened stands on the strip, not past its end', () => {
  const at = new Date(T + 50000).toISOString(), just = { ...landing(20, 0, 'l9', ['DH-1']), at: new Date(T + 40000).toISOString() };
  const [, left] = /<i class="landing" style="[^"]*?([\d.]+)%/.exec(strip({ history: { at, projects: [past([just], STANDS)] }, at: null })) ?? [];
  assert.ok(left > 99.9 && left <= 100, `at ${left}% of the strip`);
});
