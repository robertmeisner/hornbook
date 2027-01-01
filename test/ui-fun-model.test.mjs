// The model of Fun mode (DH-2888), without a page: the one sentence, what must be seen first, the stations, and which
// moments lie between two states. The page and the server draw from these answers.
import assert from 'node:assert/strict';
import test from 'node:test';

const missing = (e) => { if (e.code === 'ERR_MODULE_NOT_FOUND') return {}; throw e; };
const { ONLY_HERE, SWITCHED_OFF, UNREADABLE, first, moments, sentence, stations } = await import('../src/ui-assets/fun/now.mjs').catch(missing);
const { draw } = await import('../src/ui-assets/fun/draw.mjs').catch(missing);
const { asker } = await import('../src/ui-assets/fun/ask.mjs').catch(missing);
const { worldFacts, worldMoments } = await import('../src/ui-assets/fun/world-facts.mjs').catch(missing);
const { aboutThing } = await import('../src/ui-assets/fun/world-card.mjs').catch(missing);
const { stateAt } = await import('../src/ui-assets/fun/past.mjs').catch(missing);
const { finishedWork } = await import('../components/fun-worlds/stage/finished.js');
const made = (fn, what) => assert.equal(typeof fn, 'function', `the model of Fun mode says ${what}`);

const run = (id, more = {}) => ({ id, workflow: 'hornbook-task', kind: 'Build', task: 'DH-1', title: 'One', steps: ['implement', 'verify'], step: 'implement', stepMinutes: 1, minutes: 2, quietMinutes: 0, model: null, effort: null, stopped: null, ...more });
const landing = (more = {}) => ({ id: 'lane-1', tasks: ['DH-2'], steps: ['Merge', 'Full check', 'Land'], step: 'Full check', doing: 'Checks running', failed: false, done: 3, all: 10, minutes: 4, left: 6, failures: [], ...more });
const project = (more = {}) => ({ key: 'shop', name: 'shop', release: 'rel-1', waiting: 0, waits: [], stages: {}, tasks: [], runs: [], landing: null, lately: [], unknown: [], ...more });
const now = (...projects) => ({ at: '2026-12-20T10:00:00.000Z', computer: { cpu: null, places: null }, projects });
const at = '2026-12-20T09:59:59.000Z';
const kinds = (before, after) => moments(now(project(before)), now(project(after))).map((m) => m.kind);

test('the sentence says how many agents work, what lands and what is wrong', () => {
  made(sentence, 'in one sentence what is going on');
  assert.equal(sentence(now(project())), 'No workflow is running.');
  assert.equal(sentence(now(project({ runs: [run('a')] }))), '1 agent is at work.');
  assert.equal(sentence(now(project({ runs: [run('a'), run('b')], landing: landing() }), project({ key: 'b', runs: [run('c')] }))), '3 agents are at work and 1 landing is under way.');
  assert.equal(sentence(now(project({ runs: [run('a'), run('b', { stopped: 'It waits for an answer.' })], landing: landing({ failures: ['test/a.test.mjs'] }), waiting: 2 }))),
    '1 agent is at work and 1 landing is under way, 1 test file has failed, 1 agent has stopped and 2 things wait for a person.');
  assert.equal(sentence(now(project({ name: 'Shop', runs: null }))), 'No workflow is running that hb ui knows of; the runs of Shop are not known.');
});

// DH-2946: without a run the sentence says what waits to be built, and no more than hb knows of the agents.
const ready = (n, name = 'DH') => Array.from({ length: n }, (_, i) => ({ id: `${name}-${i + 10}`, title: 'Six', stage: 'READY', priority: null, holder: null }));
test('without a run the sentence says how many tasks are ready to be built, the number at the station', () => {
  const idle = (a, b) => now(project({ tasks: [...ready(a), { ...ready(1, 'ID')[0], stage: 'IDEA' }] }), project({ key: 'shelf', name: 'shelf', tasks: ready(b, 'SH') }));
  const atStation = (state) => /data-key="station:Ready".*?<b[^>]*>(\d+)</s.exec(draw(state))?.[1];
  for (const [a, b, says] of [[0, 0, 'No workflow is running.'], [1, 0, 'No workflow is running, and 1 task is ready to be built.'], [9, 5, 'No workflow is running, and 14 tasks are ready to be built.']]) {
    assert.equal(sentence(idle(a, b)), says);
    assert.equal(atStation(idle(a, b)), String(a + b), 'the station has the same number');
  }
  const landed = now(project({ tasks: ready(2), landing: landing({ tasks: [] }) }));
  assert.equal(sentence(landed), 'No workflow is running, and 2 tasks are ready to be built.');
  assert.equal(sentence(now(project({ tasks: ready(2), runs: [run('a')] }))), '1 agent is at work.', 'while something runs the sentence stays as it was');
});

test('without a run the sentence still names what failed, what waits for a person and what is not known', () => {
  const lately = [{ kind: 'run', id: 'z', task: 'DH-9', workflow: 'hornbook-task', name: 'Build', verdict: 'blocked', says: 'ended blocked', at }];
  assert.equal(sentence(now(project({ lately }))), 'No workflow is running, and 1 run has failed.');
  assert.equal(sentence(now(project({ lately, tasks: ready(3), waiting: 1 }))), 'No workflow is running, 3 tasks are ready to be built, 1 run has failed and 1 thing waits for a person.');
  assert.equal(sentence(now(project({ tasks: ready(1) }), project({ key: 'b', name: 'Shop', runs: null, tasks: null }))), 'No workflow is running that hb ui knows of, and 1 task is ready to be built; 1 project is not fully known.');
});

// DH-3105: with several projects the sentence only counts; names stand under Not known and in the rows of the projects.
test('with several projects the sentence names none of them, and what it leaves out stands under Not known and in the rows', () => {
  const names = ['north', 'south', 'east', 'west', 'middle'], [north, south, east, west, middle] = names.map((name) => ({ key: name, name }));
  const lost = { runs: [], tasks: null, waiting: null, waits: [], unknown: [UNREADABLE] };
  const five = now(project({ ...north, runs: [run('a')], landing: landing({ failures: ['test/a.test.mjs'] }), waiting: 2 }), project({ ...south, ...lost }), project({ ...east, ...lost, runs: null, unknown: ['its runs are not known', UNREADABLE] }), remote(west), remote(middle));
  assert.equal(sentence(five), '1 agent is at work and 1 landing is under way, 1 test file has failed and 2 things wait for a person; 2 projects are not fully known.');
  const html = draw(five), text = html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
  assert.match(html, /<h1 class="fun-now long"/, 'a long sentence is set smaller');
  assert.match(draw(now(project())), /<h1 class="fun-now"/);
  for (const said of ['south: its backlog cannot be read', 'east: its runs are not known', 'east: its backlog cannot be read']) assert.ok(text.includes(said), said);
  for (const { key } of [west, middle]) assert.match(html, new RegExp(`data-key="project:${key}:remote"`));
  assert.ok(text.includes('Builds on another computer are not known until the backlogs of south and east are read.'), 'the line under the agents names them');
  // A project's name is whatever its hornbook.json says, so it reaches the page as text: under the agents and in the panel of a chosen way.
  const odd = { key: 'odd', name: 'Shop <img src=x onerror=alert(1)>', ...lost }, history = { at, projects: [{ key: 'odd', name: odd.name, events: [], tasks: {}, unknown: [] }] };
  for (const state of [now(project(odd)), now(project(odd), project())]) {
    const drawn = draw(state, { history, way: 'Ready:Build and review' });
    assert.doesNotMatch(drawn, /<img/);
    assert.ok(/data-key="went"[\s\S]*?<\/div>/.exec(drawn)[0].includes('the backlog of Shop &lt;img src=x onerror=alert(1)&gt; cannot be read'), 'escaped once');
  }
});

// DH-3077: a project that is worked on from another computer, whose backlog was read a day before `now`.
const remote = (more = {}) => project({ remote: { fetched: '2026-12-19T09:00:00.000Z' }, ...more });
test('a project in remote mode is named as such and never makes the sentence say that no workflow runs anywhere', () => {
  const waits = { tasks: ready(2), waiting: 1 }, shelf = { key: 'shelf', name: 'shelf' };
  for (const [what, state, says] of [
    ['one alone', [remote()], 'Remote mode: shop is worked on from another computer.'],
    ['one alone with ready tasks and a decision', [remote(waits)], 'Remote mode: shop is worked on from another computer, 2 tasks are ready to be built and 1 thing waits for a person.'],
    ['two and no other', [remote(), remote(shelf)], 'Remote mode: all projects are worked on from another computer.'],
    ['beside one at work here', [project({ runs: [run('a')] }), remote(shelf)], '1 agent is at work.'],
    ['beside a quiet one here', [project(), remote({ ...shelf, tasks: ready(1) })], 'No workflow is running on this computer, and 1 task is ready to be built.'],
    ['one that cannot be told', [project({ unknown: [ONLY_HERE] })], 'No workflow is running that hb ui knows of.'],
  ]) assert.equal(sentence(now(...state)), says, what);
});

test('in remote mode the landing keeps its place as switched off, the agents are those the backlog names, and nothing of this computer is drawn', () => {
  const part = (html, name) => new RegExp(`<section class="fun-part part-${name}"[\\s\\S]*?</section>`).exec(html)?.[0].replace(/<[^>]*>/g, ' ') ?? '';
  const figures = { cpu: 37, places: { taken: 1, limit: 3 } }, alone = draw({ ...now(remote({ tasks: ready(1) })), computer: figures });
  assert.ok(part(alone, 'landing').includes(SWITCHED_OFF));
  assert.match(part(alone, 'agents'), /No build on another computer is on record\./);
  assert.match(alone, /The backlog was read 1 d 1 h ago\./);
  assert.doesNotMatch(alone, /37% busy|test places|No agent is at work|Nothing is landing/);
  assert.equal(stations(remote({ tasks: ready(1) })).find((s) => s.name === 'Landing').tasks, null, 'no zero over the landing');
  const both = draw({ ...now(project(), remote({ key: 'shelf', name: 'shelf' })), computer: figures });
  assert.match(part(both, 'agents'), /No agent is at work on this computer\./);
  assert.match(part(both, 'landing'), /Nothing is landing on this computer\./);
  assert.match(both, /37% busy/, 'the figures of this computer belong to the project here');
  assert.match(both, /data-key="project:shelf:remote"/);
  assert.doesNotMatch(both, /data-key="project:shelf:(running|paused)"/, 'no zero of runs beside its name');
  // DH-3081: with a build on another computer that project has its number, and still no word of paused runs.
  const elsewhere = [{ id: 'elsewhere-SH-1', task: 'SH-1', title: 'One', holder: 'codex:w1', at, minutes: 23 }], built = draw(now(project(), remote({ key: 'shelf', name: 'shelf', elsewhere })));
  assert.match(built, /1 agent is at work\./);
  assert.match(built, /data-key="project:shelf:running"[^>]*><b>1<\/b> run</);
  assert.doesNotMatch(built, /data-key="project:shelf:paused"/);
  // DH-3104: with quiet ones alone nothing says that none is on record, and beside a card the unread backlog is still named.
  const lying = part(draw(now(remote({ elsewhere: [{ ...elsewhere[0], quiet: 400 }] }))), 'agents');
  assert.match(lying, /No agent is known to be at work\./);
  assert.doesNotMatch(lying, /No build on another computer is on record/);
  assert.match(part(draw(now(project({ runs: [run('a')], tasks: null, unknown: [UNREADABLE] }))), 'agents'), /Builds on another computer are not known until the backlog is read\./);
  const world = facts(now(remote({ tasks: ready(1) })));
  assert.ok(world.state, 'a 3D world is told of it too');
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
  // DH-3081: a build on another computer answers a failure it began after, and none that came later.
  const failed = { kind: 'run', id: 'z', task: 'DH-1', name: 'Build', verdict: 'blocked', says: 'ended blocked', at }, built = (minutes) => [{ id: 'elsewhere-DH-1', task: 'DH-1', title: null, holder: 'codex:w1', at: new Date(Date.parse(at) + minutes * 60000).toISOString(), minutes: 6 }];
  assert.deepEqual([1, -1].map((minutes) => first(now(project({ lately: [failed], elsewhere: built(minutes) }))).length), [0, 1]);
});

test('every open task stands at one station, and a task of the open landing stands at Landing', () => {
  made(stations, 'where the tasks stand');
  const task = (id, stage) => ({ id, title: id, stage, priority: null, holder: null });
  const at = stations(project({ tasks: [task('DH-1', 'IDEA'), task('DH-2', 'VERIFY'), task('DH-3', 'VERIFY'), task('DH-4', 'REVIEW'), task('DH-5', 'ACCEPTANCE'), task('DH-6', 'READY'), task('DH-7', 'REFINING')], landing: landing() }));
  assert.deepEqual(at.map((s) => [s.name, s.tasks.map((t) => t.id)]), [['Idea', ['DH-1']], ['Refinement', ['DH-7']], ['Ready', ['DH-6']], ['Build and review', ['DH-4']], ['Waiting to land', ['DH-3']], ['Landing', ['DH-2']], ['To accept', ['DH-5']]]);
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
test('a number over a station opens the board of its project at that stage, or the part Projects when all projects show', () => {
  const task = { id: 'DH-6', title: 'Six', stage: 'READY', priority: null, holder: null };
  const one = now(project({ tasks: [task] })), all = now(project({ tasks: [task], landing: landing() }), project({ key: 'shelf', name: 'shelf' }));
  assert.equal(stop(one, 'Ready'), '/p/shop/tasks?layout=board#stage-READY');
  assert.equal(stop(one, 'Build and review'), '/p/shop/tasks?layout=board#stage-IMPLEMENTING');
  assert.deepEqual([stop(one, 'Done'), stop(all, 'Done')], ['/p/shop/tasks?layout=board#stage-DONE', '#part-projects']);
  for (const { name } of stations(project())) assert.equal(stop(all, name), name === 'Landing' ? '/p/shop/workflows/landing/lane-1' : '#part-projects', name);
});

test('the records of one task are one line, the newest, and another task and a run keep their own', () => {
  const step = (task, says, minute) => ({ kind: 'step', task, step: 'claim', says, at: `2026-12-20T09:5${minute}:00.000Z` });
  const lately = [step('DH-5', 'it was reviewed', 9), step('DH-5', 'an agent took it', 7), step('DH-6', 'an agent took it', 6), step('DH-5', 'a draft was written', 5), { kind: 'run', id: 'a', task: 'DH-5', name: 'Build', verdict: 'passed', says: 'passed', at: '2026-12-20T09:54:00.000Z' }];
  const lines = [...draw(now(project({ lately }))).matchAll(/<a class="fun-event[^>]*>(.*?) <span class="fun-quiet">/g)].map((m) => m[1].replace(/<[^>]*>/g, ''));
  assert.deepEqual(lines, ['DH-5: it was reviewed', 'DH-6: an agent took it', 'Build of DH-5 passed']);
});

// DH-2935: what the page and the worlds tell in words, of facts that are easily told wrong.
const line = (lately, seen = '10:00:00') => [...draw({ ...now(project({ lately })), at: `2026-12-20T${seen}.000Z` }).matchAll(/<a class="fun-event[^>]*>(.*?) <span class="fun-quiet">/g)].map((m) => m[1].replace(/<[^>]*>/g, ''));
const story = (own = {}) => ({ at, projects: [{ key: 'shop', name: 'shop', events: [], landing: null, unknown: [], tasks: {}, ...own }] });
const facts = (answer, more = {}) => worldFacts({ now: answer, history: story(), finished: finishedWork([]), key: 'shop', ...more });
const later = (answer) => ({ ...answer, at: '2026-12-20T10:00:01.000Z' });

test('a landing without tasks is told nowhere: not when it is open, not when it begins and not when it was given up', () => {
  const empty = landing({ tasks: [] }), quiet = now(project()), open = now(project({ landing: empty }));
  assert.equal(sentence(open), 'No workflow is running.');
  assert.deepEqual(kinds({}, { landing: empty }), []);
  const was = facts(quiet), is = facts(later(open)); assert.equal(is.state.landing, null); assert.equal(is.state.work, was.state.work);
  assert.deepEqual(worldMoments(was, is).map((m) => m.words), []);
  const gone = { kind: 'landing', id: 'lane-1', tasks: [], outcome: 'given up', at };
  assert.deepEqual(kinds({ landing: empty }, { lately: [gone] }), []); assert.deepEqual(line([gone]), []);
  assert.deepEqual(worldMoments(facts(open), facts(later(now(project({ lately: [gone] }))))).map((m) => m.words), []);
  // the replay: the record names a task that had not come to the landing yet
  const past = story({ landing: { id: 'lane-1', tasks: [], begun: '2026-12-20T09:50:00.000Z' } }), then = (minute) => facts(stateAt(quiet, past, Date.parse(`2026-12-20T09:${minute}:00.000Z`)), { past: true, history: past });
  assert.deepEqual(worldMoments(then(49), then(51)).map((m) => m.words), []);
});

test('DH-3081: a 3D world tells a build on another computer as an agent whose card opens the task, and an earlier time has none', () => {
  const elsewhere = [{ id: 'elsewhere-DH-2', task: 'DH-2', title: 'Two', holder: 'codex:w1', at, minutes: 23 }], tasks = ['DH-1', 'DH-2'].map((id) => ({ id, title: id, stage: 'IMPLEMENTING', priority: null, holder: 'codex:w1' }));
  const built = now(project({ runs: [run('a')], tasks, elsewhere })), was = facts(now(project({ runs: [run('a')], tasks }))), is = facts(later(built));
  assert.deepEqual(is.state.agents.map((x) => [x.task, x.station, x.steps.length, x.step, x.life, x.stopped]), [['DH-1', 'build', 2, 0, 1, null], ['DH-2', 'build', 0, null, null, null]]);
  assert.deepEqual(worldMoments(was, is).map((m) => m.words), ['An agent starts: Build of DH-2']);
  for (const [key, id] of [['shop', 'elsewhere-DH-2'], [null, 'shop:elsewhere-DH-2']]) {
    const card = aboutThing(`agent:${id}`, { ...facts(built, { key }), finished: finishedWork([]), project: key });
    assert.deepEqual([card.href, card.status], ['/p/shop/task/DH-2', 'being built on another computer']);
    assert.deepEqual(card.lines, [['At work', 'for 23 min'], ['Held by', 'codex:w1']]);
  }
  assert.equal(sentence(stateAt(built, story(), Date.parse(at))), 'No workflow is running.');
});

test('the card of what waits for a person lists each thing with what to do and leads to it, and calls no result an open question', () => {
  const row = (id, title, stage) => ({ id, title, stage, priority: null, holder: null });
  const accept = { task: 'DH-7', what: 'Accept result', action: 'Accept' }, answer = { task: 'DH-2', what: 'Answer groom question', action: 'Answer' }, gone = { task: 'DH-9', what: 'the shop is open', action: 'Check' };
  const own = (waits) => project({ waiting: waits.length, waits, tasks: [row('DH-7', 'Opening hours', 'ACCEPTANCE'), row('DH-2', 'Prices', 'REFINING')] });
  const mill = project({ key: 'mill', name: 'mill', waiting: 1, waits: [accept], tasks: [row('DH-7', 'Grind rye', 'ACCEPTANCE')] });
  const card = (answer, key = 'shop') => { const c = aboutThing('needs', { ...facts(answer, { key }), finished: finishedWork([]), project: key }); assert.doesNotMatch(JSON.stringify(c), /question/i); return c; };
  for (const [what, one, name, href] of [['one project', card(now(own([accept]))), 'DH-7', '/p/shop/task/DH-7'], ['all projects', card(now(own([]), mill), null), 'mill:DH-7', '/p/mill/task/DH-7']])
    assert.deepEqual([one.name, one.href, one.links, one.lines], ['1 thing for you', href, [], [['Accept', what === 'one project' ? `${name} Opening hours` : `${name} Grind rye`]]], what);
  const many = card(now(own([accept, answer, gone])));
  assert.deepEqual([many.name, many.href], ['3 things for you', '/p/shop/live?world=plain#part-first']);
  assert.deepEqual(many.links, [{ id: 'task:DH-7', words: 'Accept: DH-7 Opening hours' }, { id: 'task:DH-2', words: 'Answer: DH-2 Prices' }], 'each opens the card of its task');
  assert.deepEqual(many.lines, [['Check', 'DH-9']], 'one whose task has no card here is still told');
  const twice = card(now(own([answer, accept, answer, gone, gone])));
  assert.deepEqual([twice.name, twice.links.map((l) => l.words), twice.lines], ['5 things for you', ['Answer: DH-2 Prices (2 things)', 'Accept: DH-7 Opening hours'], [['Check', 'DH-9 (2 things)']]], 'two questions of one task are one entry that says how many');
  assert.deepEqual(card(now(own([accept]), mill), null).links.map((l) => l.id), ['task:shop:DH-7', 'task:mill:DH-7'], 'the same number in two projects is two things');
  const unnamed = card(now(project({ waiting: 2 }))); assert.deepEqual([unnamed.name, unnamed.links, unnamed.lines, unnamed.href], ['2 things for you', [], [], '/p/shop/live?world=plain#part-first']);
});

test('the card of another project calls a check that failed without naming a test a failed check', () => {
  const beside = now(project(), project({ key: 'mill', name: 'mill', landing: landing({ failed: true }) }));
  assert.deepEqual(aboutThing('project:mill', { ...facts(beside, { key: 'shop' }), finished: finishedWork([]), project: 'shop', world: 'reef' }).lines, [['Failed checks', 1], ['Version', 'rel-1']]);
});

test('DH-3112: at every moment of the replay a backlog that cannot be read gives a dash at each station, and the project beside it is counted', () => {
  const lost = { key: 'dark', name: 'dark', tasks: null, waiting: null, unknown: [UNREADABLE] }, tasks = [{ id: 'DH-1', title: 'One', stage: 'READY' }], T = Date.parse('2026-12-20T10:00:00.000Z');
  const record = (key, unknown = []) => ({ key, name: key, events: [], landing: null, tasks: {}, unknown }), built = { ...record('dark', [UNREADABLE]), events: [{ kind: 'run-started', id: 'a', task: 'DH-7', workflow: 'hornbook-task', name: 'Build', at: '2026-12-20T09:00:00.000Z' }] };
  const stops = (state, history, at) => [...draw(state, { history, at }).matchAll(/data-key="station:[^"]+" href[\s\S]*?<b>([^<]*)<\/b>/g)].map((m) => m[1]);
  const DASH = Array(8).fill('–'), READY = ['0', '0', '1', '0', '0', '0', '0', '–'];
  // The two answers are read at different times, so either may be the one that says it.
  for (const [what, dark] of [['nothing on record', record('dark', [UNREADABLE])], ['a build on record', built], ['only the state says it', record('dark')]]) for (const min of [null, 0, 30, 600, 1440]) {
    const seen = (projects, records) => { const state = now(...projects), history = { at: state.at, projects: records }, at = min === null ? null : T - min * 60000; return stops(at === null ? state : stateAt(state, history, at), history, at); };
    assert.deepEqual(seen([project(lost)], [dark]), DASH, `${what}, alone, ${min ?? 'now'}`);
    assert.deepEqual(seen([project({ tasks }), project(lost)], [record('shop'), dark]), READY, `${what}, beside another, ${min ?? 'now'}`);
  }
});

test('a landing with a task is still told when it begins and when it was given up', () => {
  const quiet = now(project()), open = now(project({ landing: landing() })), end = { kind: 'landing', id: 'lane-1', tasks: ['DH-2'], outcome: 'given up', at };
  assert.ok(worldMoments(facts(quiet), facts(later(open))).some((m) => m.words === 'A landing of 1 task begins'));
  assert.ok(worldMoments(facts(open), facts(later(now(project({ lately: [end] }))))).some((m) => m.kind === 'dropped' && m.words === 'The landing of DH-2 was given up'));
});

test('a landing in part brought neither a task that was closed nor one that went back', () => {
  const task = (id, stage) => ({ id, title: id, stage, priority: null, holder: null }), own = ['DH-1', 'DH-2', 'DH-3'];
  const was = facts(now(project({ landing: landing({ tasks: own }), tasks: own.map((id) => task(id, 'VERIFY')) })));
  const is = facts(later(now(project({ tasks: [task('DH-1', 'ACCEPTANCE'), task('DH-3', 'READY')],
    lately: [{ kind: 'landing', id: 'lane-1', tasks: own, outcome: 'landed in part', at }, { kind: 'step', task: 'DH-2', step: 'close', says: 'it was closed', at }] }))));
  assert.deepEqual(worldMoments(was, is).find((m) => m.kind === 'landed').tasks, ['DH-1']);
});

test('four records of one task in one minute are one line in plain words, and one moment', () => {
  const same = (second) => `2026-12-20T09:59:${second}.000Z`, lately = [
    { kind: 'step', task: 'DH-5', step: 'verify', says: 'it landed and was checked', at: same(50) }, { kind: 'run', id: 'a', task: 'DH-5', workflow: 'hornbook-task', name: 'Build', verdict: 'passed', says: 'passed', at: same(40) },
    { kind: 'step', task: 'DH-5', step: 'review', says: 'it was reviewed', at: same(30) }, { kind: 'step', task: 'DH-5', step: 'claim', says: 'an agent took it', at: same(20) }];
  assert.deepEqual(line(lately), ['DH-5: it landed and was checked']); assert.doesNotMatch(line(lately).join(), /recorded|receipt|step/);
  for (const seen of ['10:00:35', '10:00:45', '10:00:55', '10:01:45', '10:02:45']) assert.deepEqual(line(lately, seen), ['DH-5: it landed and was checked'], `seen at ${seen}`);
  const receipts = lately.filter((e) => e.kind === 'step');
  assert.deepEqual(moments(now(project()), now(project({ lately: receipts }))).map((m) => m.text), ['DH-5: it landed and was checked']);
});

test('the end of a run has its own line only when it is a minute or more older than the line above it, whenever one looks', () => {
  const step = { kind: 'step', task: 'DH-5', step: 'review', says: 'it was reviewed', at: '2026-12-20T09:59:05.000Z' };
  const run = (time) => ({ kind: 'run', id: time, task: 'DH-5', workflow: 'hornbook-task', name: 'Build', verdict: 'passed', says: 'passed', at: `2026-12-20T${time}.000Z` });
  for (const seen of ['09:59:10', '10:00:00', '10:00:45']) {
    assert.deepEqual(line([step, run('09:58:06')], seen), ['DH-5: it was reviewed'], `seen at ${seen}`);
    assert.deepEqual(line([step, run('09:58:05')], seen), ['DH-5: it was reviewed', 'Build of DH-5 passed'], `seen at ${seen}`);
    // measured from the line that stays, not from one that was folded into it
    assert.deepEqual(line([step, run('09:58:30'), run('09:58:00')], seen), ['DH-5: it was reviewed', 'Build of DH-5 passed'], `seen at ${seen}`);
  }
});

test('an agent that stopped after its task was done stands at Done, and that it stopped is one line in plain words', () => {
  const finished = finishedWork([{ id: 'DH-1', title: 'One', at: '2026-12-20T09:58:00.000Z' }]), says = 'It waits for an answer.';
  const was = facts(now(project({ runs: [run('a')] })), { finished }), is = facts(later(now(project({ runs: [run('a', { stopped: says })] }))), { finished });
  assert.equal(is.state.agents[0].station, 'done'); assert.deepEqual(is.state.stations.find((s) => s.key === 'done').agents, ['agent:a']);
  assert.deepEqual(worldMoments(was, is).map((m) => [m.kind, m.place, m.words]), [['agent-stop', 'station:done', `Build of DH-1 has stopped. ${says}`]]);
  assert.equal(facts(now(project({ runs: [run('b', { task: 'DH-3' })] })), { finished }).state.agents[0].station, 'build', 'a task that is only not known is not done');
});
