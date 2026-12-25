// The model of Fun mode (DH-2888), without a page: the one sentence, what must be seen first, the stations, and which
// moments lie between two states. The page and the server draw from these answers.
import assert from 'node:assert/strict';
import test from 'node:test';

const missing = (e) => { if (e.code === 'ERR_MODULE_NOT_FOUND') return {}; throw e; };
const { first, moments, sentence, stations } = await import('../src/ui-assets/fun/now.mjs').catch(missing);
const { draw } = await import('../src/ui-assets/fun/draw.mjs').catch(missing);
const { asker } = await import('../src/ui-assets/fun/ask.mjs').catch(missing);
const made = (fn, what) => assert.equal(typeof fn, 'function', `the model of Fun mode says ${what}`);

const run = (id, more = {}) => ({ id, workflow: 'hornbook-task', kind: 'Build', task: 'DH-1', title: 'One', steps: ['implement', 'verify'], step: 'implement', stepMinutes: 1, minutes: 2, quietMinutes: 0, model: null, effort: null, stopped: null, ...more });
const landing = (more = {}) => ({ id: 'lane-1', tasks: ['DH-2'], steps: ['Merge', 'Full check', 'Land'], step: 'Full check', doing: 'Checks running', failed: false, done: 3, all: 10, minutes: 4, left: 6, failures: [], ...more });
const project = (more = {}) => ({ key: 'shop', name: 'shop', release: 'rel-1', waiting: 0, waits: [], stages: {}, tasks: [], runs: [], landing: null, lately: [], unknown: [], ...more });
const now = (...projects) => ({ at: '2026-12-20T10:00:00.000Z', computer: { cpu: null, places: null }, projects });
const at = '2026-12-20T09:59:59.000Z';
const kinds = (before, after) => moments(now(project(before)), now(project(after))).map((m) => m.kind);

test('the sentence says how many agents work, what lands and what is wrong, and rests when nothing runs', () => {
  made(sentence, 'in one sentence what is going on');
  assert.equal(sentence(now(project())), 'Nothing is running: the agents rest.');
  assert.equal(sentence(now(project({ runs: [run('a')] }))), '1 agent is at work.');
  assert.equal(sentence(now(project({ runs: [run('a'), run('b')], landing: landing() }), project({ key: 'b', runs: [run('c')] }))), '3 agents are at work and 1 landing is under way.');
  assert.equal(sentence(now(project({ runs: [run('a'), run('b', { stopped: 'It waits for an answer.' })], landing: landing({ failures: ['test/a.test.mjs'] }), waiting: 2 }))),
    '1 agent is at work and 1 landing is under way, 1 test file has failed, 1 agent has stopped and 2 things wait for a person.');
  assert.equal(sentence(now(project({ name: 'Shop', runs: null }))), 'Nothing is running that hb ui knows of; the runs of Shop are not known.');
});

test('what failed comes first, then what stopped, then what waits for a person, then what is not known', () => {
  made(first, 'what must be seen first');
  const seen = first(now(project({
    waiting: 1, waits: [{ task: 'DH-7', what: 'approve the design' }], unknown: ['Its landing is not known.'], landing: landing({ failures: ['test/a.test.mjs'] }),
    runs: [run('a'), run('b', { stopped: 'It waits for an answer.' })], lately: [{ kind: 'run', id: 'z', task: 'DH-9', workflow: 'hornbook-task', name: 'Build', verdict: 'blocked', says: 'ended blocked', at }],
  })));
  assert.deepEqual(seen.map((x) => x.kind), ['failed', 'failed', 'stopped', 'waits', 'unknown']);
  assert.match(seen[0].text, /test\/a\.test\.mjs/);
  assert.match(seen[3].text, /DH-7.*approve the design/);
  assert.deepEqual(first(now(project({ runs: [run('a')], lately: [{ kind: 'run', id: 'z', task: 'DH-1', name: 'Build', verdict: 'blocked', says: 'ended blocked', at }] }))), [], 'a task that is built again needs no look');
});

test('every open task stands at one station, and a task of the open landing stands at Landing', () => {
  made(stations, 'where the tasks stand');
  const task = (id, stage) => ({ id, title: id, stage, priority: null, holder: null });
  const at = stations(project({ tasks: [task('DH-1', 'IDEA'), task('DH-2', 'VERIFY'), task('DH-3', 'VERIFY'), task('DH-4', 'REVIEW'), task('DH-5', 'ACCEPTANCE'), task('DH-6', 'READY'), task('DH-7', 'REFINING')], landing: landing() }));
  assert.deepEqual(at.map((s) => [s.name, s.tasks.map((t) => t.id)]), [['Idea', ['DH-1']], ['Refinement', ['DH-7']], ['Ready', ['DH-6']], ['Build', ['DH-4']], ['Waiting to land', ['DH-3']], ['Landing', ['DH-2']], ['To accept', ['DH-5']]]);
  assert.equal(stations(project({ tasks: null }))[0].tasks, null, 'a backlog that is not known gives no zero');
});

test('two states give exactly the moments between them, one for each kind', () => {
  made(moments, 'which moments lie between two states');
  const ended = (verdict, id = 'a') => ({ kind: 'run', id, task: 'DH-1', workflow: 'hornbook-task', name: 'Build', verdict, says: verdict === 'passed' ? 'passed' : `ended ${verdict}`, at });
  const closed = (outcome) => ({ kind: 'landing', id: 'lane-1', tasks: ['DH-2'], outcome, at });
  assert.deepEqual(kinds({ runs: [run('a')] }, { runs: [run('a', { minutes: 3, stepMinutes: 2 })] }), [], 'time passing is no moment');
  assert.deepEqual(kinds({}, { runs: [run('a')] }), ['run-started']);
  assert.deepEqual(kinds({ runs: [run('a')] }, { runs: [run('a', { step: 'verify' })] }), ['run-step']);
  assert.deepEqual(kinds({ runs: [run('a')] }, { runs: [run('a', { stopped: 'It waits for an answer.' })] }), ['run-stopped']);
  assert.deepEqual(kinds({ runs: [run('a')] }, { lately: [ended('passed')] }), ['run-passed']);
  assert.deepEqual(kinds({ runs: [run('a')] }, { lately: [ended('blocked')] }), ['run-stopped']);
  assert.deepEqual(kinds({}, { landing: landing() }), ['landing-tasks']);
  assert.deepEqual(kinds({ landing: landing() }, { landing: landing({ tasks: ['DH-2', 'DH-3'] }) }), ['landing-tasks']);
  assert.deepEqual(kinds({ landing: landing() }, { lately: [closed('landed')] }), ['landing-passed']);
  assert.deepEqual(kinds({ landing: landing() }, { landing: landing({ failed: true }), lately: [closed('failed')] }), ['landing-failed']);
  assert.deepEqual(kinds({ landing: landing() }, { lately: [closed('given up')] }), ['landing-given-up']);
  assert.deepEqual(kinds({}, { release: 'rel-2', lately: [{ kind: 'version', release: 'rel-2', at }] }), ['version']);
  assert.deepEqual(kinds({}, { lately: [{ kind: 'accepted', task: 'DH-5', at }] }), ['accepted']);
  assert.deepEqual(kinds({}, { lately: [{ kind: 'step', task: 'DH-5', step: 'owner-decision', says: 'a decision was made', at }] }), ['task-step']);
});

test('absence alone is never an ending: a run, a landing or a task that is gone, or a list that cannot be read, tells nothing', () => {
  made(moments, 'which moments lie between two states');
  const full = { runs: [run('a')], landing: landing(), tasks: [{ id: 'DH-1', title: 'One', stage: 'READY' }] };
  assert.deepEqual(kinds(full, {}), []);
  assert.deepEqual(kinds(full, { runs: null, tasks: null, unknown: ['x'] }), []);
  assert.deepEqual(kinds({ runs: null }, { runs: [run('a')] }), [], 'a list that can be read again starts no run');
});

test('an open page asks about once a second and a hidden page does not ask until it is seen again', async () => {
  made(asker, 'when it asks');
  const waits = [];
  let hidden = false, asked = 0;
  const page = asker({ ask: async () => { asked += 1; }, hidden: () => hidden, wait: (fn, ms) => waits.push([fn, ms]) });
  await page.start();
  assert.deepEqual([asked, waits.length, waits[0]?.[1]], [1, 1, 1000]);
  hidden = true;
  await waits.shift()[0]();
  assert.deepEqual([asked, waits.length], [1, 0], 'nothing is asked and no timer runs while the page is hidden');
  hidden = false;
  await page.seen();
  await page.seen();
  assert.deepEqual([asked, waits.length], [2, 1], 'the page asks at once when it is seen again, and once');
});

// DH-2898: the address of the station named `name` on the page that shows `state`.
const stop = (state, name) => new RegExp(`data-key="station:${name}" href="([^"]*)"`).exec(draw(state))?.[1];
test('a number over a station opens the board of its project at that stage, or Tasks per stage when all projects show', () => {
  const task = { id: 'DH-6', title: 'Six', stage: 'READY', priority: null, holder: null };
  const one = now(project({ tasks: [task] })), all = now(project({ tasks: [task], landing: landing() }), project({ key: 'shelf', name: 'shelf' }));
  assert.equal(stop(one, 'Ready'), '/p/shop/tasks?layout=board#stage-READY');
  assert.equal(stop(one, 'Build'), '/p/shop/tasks?layout=board#stage-IMPLEMENTING');
  assert.deepEqual([stop(one, 'Done'), stop(all, 'Done')], ['/p/shop/tasks?layout=board#stage-DONE', '/overview#tasks-per-stage']);
  for (const { name } of stations(project())) assert.equal(stop(all, name), name === 'Landing' ? '/p/shop/workflows/landing/lane-1' : '/overview#tasks-per-stage', name);
});

test('the records of one task are one line, the newest, and another task and a run keep their own', () => {
  const step = (task, says, minute) => ({ kind: 'step', task, step: 'claim', says, at: `2026-12-20T09:5${minute}:00.000Z` });
  const lately = [step('DH-5', 'it was reviewed', 9), step('DH-5', 'an agent took it', 7), step('DH-6', 'an agent took it', 6), step('DH-5', 'a draft was written', 5), { kind: 'run', id: 'a', task: 'DH-5', name: 'Build', verdict: 'passed', says: 'passed', at: '2026-12-20T09:54:00.000Z' }];
  const lines = [...draw(now(project({ lately }))).matchAll(/<a class="fun-event[^>]*>(.*?) <span class="fun-quiet">/g)].map((m) => m[1].replace(/<[^>]*>/g, ''));
  assert.deepEqual(lines, ['DH-5: it was reviewed', 'DH-6: an agent took it', 'Build of DH-5 passed']);
});
