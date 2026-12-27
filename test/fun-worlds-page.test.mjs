// The page over a 3D world (DH-2895) without a browser: the page's side (world-page.mjs) and the real door of
// the stage, with a stand-in for the frame at the other end of the messages and the clock handed in. What a person
// chooses, searches or looks back at is the same in both, and a world that fails leaves the plain page with its reason.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { setImmediate as breath } from 'node:timers/promises';
import { makeDoor } from '../components/fun-worlds/stage/door.js';
import { finishedWork } from '../components/fun-worlds/stage/finished.js';
import { find } from '../src/ui-assets/fun/days.mjs';
import { draw } from '../src/ui-assets/fun/draw.mjs';
import { clockOf } from '../src/ui-assets/fun/flow.mjs';
import { stateAt } from '../src/ui-assets/fun/past.mjs';

const missing = (e) => { if (e.code === 'ERR_MODULE_NOT_FOUND') return {}; throw e; };
const { worldPage } = await import('../src/ui-assets/fun/world-page.mjs').catch(missing);
const { choiceOf } = await import('../src/ui-assets/fun/world-choice.mjs').catch(missing);
const { chooser } = await import('../src/ui-assets/fun/world-draw.mjs').catch(missing);

const T = Date.parse('2026-12-20T10:00:00.000Z'), iso = (min) => new Date(T - min * 60000).toISOString();
const run = (id, task, more = {}) => ({ id, workflow: 'hornbook-task', kind: 'Build', task, title: `The task ${task}`, steps: ['implement', 'verify'], step: 'implement', stepMinutes: 1, minutes: 2, quietMinutes: 0, model: 'a-model', effort: null, stopped: null, ...more });
const task = (id, stage) => ({ id, title: `The task ${id}`, stage, priority: 'medium', holder: null });
const TASKS = [task('DH-1', 'IMPLEMENTING'), task('DH-2', 'IMPLEMENTING'), task('DH-3', 'VERIFY'), task('DH-4', 'ACCEPTANCE')];
const LANDING = { id: 'lane-1', tasks: ['DH-3'], steps: ['Merge', 'Full check'], step: 'Full check', doing: null, failed: false, done: 3, all: 10, minutes: 4, left: 6, failures: [] };
const shop = (more = {}) => ({ key: 'shop', name: 'Shop', release: 'rel-1', waiting: 0, waits: [], stages: {}, tasks: TASKS, runs: [run('a', 'DH-1'), run('b', 'DH-2', { stopped: 'It waits for <an answer>.' })], landing: LANDING, lately: [], unknown: [], ...more });
const mill = { ...shop({ runs: [], tasks: [], landing: null }), key: 'mill', name: 'Mill' };
const answer = (own = {}, later = 0) => ({ at: new Date(T + later * 1000).toISOString(), computer: { cpu: null, places: null }, projects: [shop(own), mill] });
const HISTORY = { at: iso(0), projects: [{ key: 'shop', name: 'Shop', events: [{ kind: 'run-started', id: 'a', task: 'DH-1', workflow: 'hornbook-task', name: 'Build', at: iso(200) }], landing: null, unknown: [], tasks: {} }] };
const DONE = [['shop', 'DH-90', 'Clear prices', null], ['shop', 'DH-91', 'Faster search', iso(1500)], ['shop', 'DH-92', 'Shorter checkout', iso(20)], ['mill', 'DH-93', 'Faster sails', iso(10)]].map(([project, id, title, at]) => ({ project, name: project, id, title, at }));
const work = (more = {}, tasks = DONE) => ({ tasks: new Map(tasks.map((t) => [`${t.project}:${t.id}`, t])), problems: [], found: null, day: null, ...more });

const open = []; after(() => { for (const page of open) page.end('lost'); });      // an open channel would keep the test alive
/** The page with a world whose frame only the test plays. */
function setup(door = {}, project = 'shop', sound = null) {
  assert.equal(typeof worldPage, 'function', 'the page can lie over a world');
  let now = 0, port = null; const heard = [], said = [], jobs = [], view = Object.assign(new EventTarget(), { focused: 0, focus() { this.focused += 1; } });
  const doc = { defaultView: view, hidden: false, activeElement: null, baseURI: 'http://panel.test/live', querySelectorAll: () => [] };
  const frame = Object.assign(new EventTarget(), {
    ownerDocument: doc, style: {}, there: false, setAttribute() {}, blur() { doc.activeElement = null; }, remove() { this.there = false; }, getBoundingClientRect: () => ({ left: 0, top: 0, right: 900, bottom: 600 }),
    contentWindow: { postMessage: (m, to, [p]) => { port = p; port.onmessage = ({ data }) => heard.push(data); } },
  });
  const clock = { now: () => now, every: (ms, work) => { const job = { ms, work, next: now + ms }; jobs.push(job); return () => jobs.splice(jobs.indexOf(job), 1); } };
  const settle = async () => { for (let i = 0; i < 4; i++) await breath(); };
  const shown = { now: answer(), view: { history: HISTORY, at: null, playing: false, way: null } };
  let html = '';
  const page = worldPage({
    world: { id: 'reef', name: 'Reef', about: 'Fish swim.', file: '/worlds/reef/index.js' }, project, makeDoor, finishedWork,
    frame: () => { frame.there = true; return frame; }, door: { address: '/frame.html', clock, ...door }, sound, closed: (words) => said.push(words), changed: () => render(),
  });
  open.push(page);
  // As page.mjs does it.
  function render(more = {}) {
    Object.assign(shown, more);
    const own = { ...shown.now, projects: shown.now.projects.filter((p) => [null, p.key].includes(project)) }, state = shown.view.at === null ? own : stateAt(own, shown.view.history, shown.view.at);
    page.tell({ now: shown.now, state, view: shown.view });
    html = page.shown ? page.draw(state, shown.view) : draw(state, shown.view);
    return html;
  }
  const s = {
    page, frame, doc, view, heard, said, render, settle, html: () => html, last: (type) => heard.findLast((m) => m.type === type),
    out: async (message) => { port.postMessage(message); await settle(); },
    pass: async (ms) => { for (const end = now + ms; now < end;) { now += 100; for (const j of [...jobs]) if (j.next <= now) { j.next = now + j.ms; j.work(); } } await settle(); },
    /** Everything is known and the world is on show. */
    plays: async () => {
      page.finished(work()); render(); frame.dispatchEvent(new Event('load')); await settle();
      await s.out({ type: 'alive', info: { world: 'reef', drawn: 1 }, legend: [{ sign: '●', means: 'A <fish> is a task.' }] }); await s.out({ type: 'world', id: 'reef' }); await s.out({ type: 'answer', ask: s.last('world').ask, hit: null });
      render();
    },
  };
  return s;
}
const text = (html) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
const card = (html) => /<section class="fun-card[\s\S]*?<\/section>/.exec(html)?.[0] ?? '';
const now = (hit) => ({ x: 1, y: 2, ...hit });

test('the plain page stands until everything a world must know is known; then the frame opens and is told it', async () => {
  const s = setup();
  assert.match(s.render(), /id="part-way"/);
  s.page.finished(work({ problems: [{ key: 'shop', name: 'Shop', problem: 'reading' }] }, []));
  s.render();
  assert.deepEqual([s.frame.there, s.page.shown], [false, false], 'the finished work is still being read');
  s.page.finished(work()); s.render({ now: { ...answer(), projects: [shop({ runs: null }), mill] } });
  assert.equal(s.frame.there, false, 'the runs are not known');
  s.render({ now: answer() }); await s.plays();
  assert.equal(s.frame.there, true);
  assert.deepEqual([s.last('state').state.project.key, s.last('state').state.others.map((o) => o.key)], ['shop', ['mill']], 'it shows one project and is told of the other');
  assert.deepEqual(s.last('work').items.map((t) => t.id), ['DH-90', 'DH-91', 'DH-92'], 'the finished work of that project');
  const told = s.heard.filter((m) => m.type === 'state').length;
  s.render({ now: { ...answer({}, 5), projects: [shop({ tasks: null }), mill] } }); await s.settle();
  assert.equal(s.heard.filter((m) => m.type === 'state').length, told, 'what cannot be read any more is not told');
});

test('a thing chosen in the world opens its card, which leads to its page and to what belongs to it', async () => {
  const s = setup(); await s.plays();
  await s.out({ type: 'choose', hit: now({ id: 'agent:b' }) });
  assert.match(text(card(s.html())), /Agent on DH-2.*It waits for &lt;an answer&gt;\./);
  assert.match(card(s.html()), /href="\/p\/shop\/workflows\/run\/b"/);
  assert.match(card(s.html()), /data-choose="task:DH-2"/);
  assert.equal(s.last('choose').id, 'agent:b', 'and stays marked in the world');
  for (const [id, words, href] of [['task:DH-1', /DH-1 .*being built/, '/p/shop/task/DH-1'], ['task:DH-92', /Shorter checkout Done/, '/p/shop/task/DH-92'], ['landing', /3 of 10 passed/, '/p/shop/workflows/landing/lane-1'], ['station:accept', /To accept .*1 task/, '/p/shop/tasks?layout=board#stage-ACCEPTANCE'],
    ['stops:build', /Building .*Stopped agent on DH-2/, '/p/shop/tasks?layout=board#stage-IMPLEMENTING'], ['project:mill', /Mill .*Another project/, '/p/mill/live?world=reef'], ['way:ready>build', /Ready to Building/, '/p/shop/tasks?layout=board#stage-IMPLEMENTING'], ['version:rel-1', /rel-1 .*In use/, '/p/shop/setup']]) {
    await s.out({ type: 'choose', hit: now({ id }) });
    assert.match(text(card(s.html())), words, id);
    assert.ok(card(s.html()).includes(`href="${href}"`), `${id}: ${card(s.html())}`);
  }
  await s.out({ type: 'choose', hit: now({ id: 'extra:owl', words: { head: 'An <b>owl</b>', text: 'Awake' } }) });
  assert.match(card(s.html()), /An &lt;b&gt;owl&lt;\/b&gt;/, 'the words of a world are text');
  assert.doesNotMatch(card(s.html()), /<a /);
  await s.out({ type: 'choose', hit: null });
  assert.equal(card(s.html()), '');
  await s.out({ type: 'choose', hit: now({ id: 'agent:a' }) }); assert.notEqual(card(s.html()), '');
  s.render({ now: answer({ runs: [run('b', 'DH-2')] }, 1) }); await s.settle();
  assert.deepEqual([card(s.html()), s.last('choose').id], ['', null], 'the card of an agent that is gone closes');
});

test('a finished task found by the search is lit in the world, and so is an opened day', async () => {
  const s = setup(); await s.plays();
  const found = (words) => work({ found: find(DONE, words) });
  s.page.finished(found('search')); await s.settle();
  assert.deepEqual([s.last('light').ids, s.last('go').id], [['task:DH-91'], 'task:DH-91']);
  s.page.finished(found('faster')); await s.settle();
  assert.deepEqual(s.last('light').ids, ['task:DH-91'], 'the task of another project is not in this world');
  s.page.finished(work({ day: { day: '2026-12-20', tasks: [DONE[2]] } })); await s.settle();
  assert.deepEqual(s.last('light').ids, ['task:DH-92']);
  s.page.finished(work()); await s.settle();
  assert.deepEqual([s.last('light').ids, s.last('go').id], [null, null]);
});

test('a step chosen on the strip shows the same hour in both, and a replay tells what happened between two steps', async () => {
  const s = setup(); await s.plays();
  const at = T - 201 * 60000, view = (more) => ({ view: { history: HISTORY, way: null, playing: false, at, ...more } });
  s.render(view()); await s.settle();
  const { state, moments } = s.last('state');
  assert.deepEqual([state.time, state.past, moments], [at, true, []], 'a jump tells no story');
  assert.ok(text(/<h1[\s\S]*?<\/h1>/.exec(s.html())[0]).includes(clockOf(at)));
  assert.match(s.html(), new RegExp(`id="fun-handle"[^>]* value="${(at - T) / 60000}"`));
  s.render(view({ at: at + 120000, playing: true })); await s.settle();
  assert.deepEqual([s.last('state').fast, s.last('state').moments.map((m) => m.kind)], [true, ['move', 'agent-start']]);
  s.render({ ...view(), view: { history: HISTORY, way: null, playing: false, at: null } }); await s.settle();
  assert.deepEqual([s.last('state').state.past, s.last('state').state.time], [false, T]);
});

test('DH-2952: what happens is told to the sound once, with the turn of a page and whether the last day is played, and the end of a world ends it', async () => {
  const told = [], sound = { state: 'on', heard: (kinds, soft) => told.push([kinds, soft]), close: () => told.push('closed') }, s = setup({}, 'shop', sound); await s.plays();
  assert.deepEqual(told.filter(([kinds]) => kinds.length), [], 'an opened world tells no old events'); told.length = 0;
  const later = { now: answer({ tasks: [...TASKS, task('DH-5', 'READY')], waiting: 1, waits: [{ task: 'DH-4', what: 'accept it' }] }, 5) };
  s.render(later); s.render(later); await s.settle();
  assert.deepEqual(told, [[s.last('state').moments.map((m) => m.kind), false]]); assert.ok(told[0][0].includes('new'), told[0][0].join());
  await s.out({ type: 'sound', name: 'page' }); assert.deepEqual(told.at(-1), [['page'], false]);
  const at = T - 201 * 60000, view = (more) => ({ view: { history: HISTORY, way: null, playing: true, ...more } });
  s.render(view({ at })); s.render(view({ at: at + 120000 })); await s.settle();
  assert.deepEqual(told.at(-1), [['move', 'agent-start'], true]);
  await s.out({ type: 'sound', name: 'page' }); assert.deepEqual(told.at(-1), [['page'], true]);
  await s.out({ type: 'lost' }); assert.equal(told.at(-1), 'closed');
  const n = told.length; s.render({ now: answer({}, 9) }); await s.settle(); assert.equal(told.length, n, 'nothing is told after the end');
});

test('DH-2952: the sound button says its state in words, stays when the words are hidden, and is not there without sound', async () => {
  const sound = { state: 'off', heard() {}, close() {} }, s = setup({}, 'shop', sound); await s.plays();
  const button = () => /<button[^>]*data-sound[^>]*>[\s\S]*?<\/button>/.exec(s.render())?.[0] ?? '', said = () => [button().replace(/<[^>]*>/g, ''), /aria-pressed="(\w+)"/.exec(button())?.[1]];
  for (const [state, words, pressed] of [['off', 'Sound is off', 'false'], ['waits', 'Sound waits for a click', 'false'], ['on', 'Sound is on', 'true']]) { sound.state = state; assert.deepEqual(said(), [words, pressed]); }
  s.page.show('fold'); assert.equal(s.page.folded, true); assert.deepEqual(said(), ['Sound is on', 'true']);
  sound.state = null; assert.equal(button(), '', 'a browser that cannot make sound');
});

test('an accepted task is told as finished work before the moment that speaks of it', async () => {
  const s = setup(); await s.plays(); const before = s.heard.length;
  s.render({ now: answer({ tasks: TASKS.slice(0, 3), lately: [{ kind: 'accepted', task: 'DH-4', at: iso(0) }] }, 1) }); await s.settle();
  const news = s.heard.slice(before);
  assert.deepEqual(news.map((m) => m.type), ['more', 'state']);
  assert.deepEqual([news[0].items.map((t) => [t.id, t.title]), news[1].moments.map((m) => m.kind), news[1].state.done.count], [[['DH-4', 'The task DH-4']], ['done'], 4]);
  s.page.finished(work()); s.render({ now: answer({ tasks: TASKS.slice(0, 3) }, 2) }); await s.settle();
  assert.equal(s.last('state').state.done.count, 4, 'the page reads the finished work later; until then it stays');
  assert.equal(s.heard.filter((m) => m.type === 'work').length, 1);
});

test('a key pressed inside the frame works as on the page', async () => {
  const s = setup(); await s.plays();
  await s.out({ type: 'choose', hit: now({ id: 'task:DH-1' }) });
  s.page.show('all'); await s.out({ type: 'choose', hit: now({ id: 'task:DH-1' }) });
  s.doc.activeElement = s.frame; s.view.dispatchEvent(new Event('blur')); await new Promise((ok) => { setTimeout(ok, 5); });
  assert.deepEqual([s.doc.activeElement, s.view.focused], [null, 1], 'the keyboard belongs to the page again');
  const press = (key) => s.view.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key }));
  press('Escape'); assert.equal(card(s.html()), '', 'the card closes');
  assert.match(s.html(), /data-open="all" aria-expanded="true"/);
  press('Escape'); assert.match(s.html(), /data-open="all" aria-expanded="false"/, 'then the list');
  assert.equal(press('Escape'), true, 'then the key is nobody’s');
});

test('without seeing the picture nothing is missed: the list names every agent, station and the landing, and opens the same card', async () => {
  const s = setup({ still: true }); await s.plays(); s.page.show('all');
  assert.equal(s.last('open').still, true, 'the frame is told of reduced motion');
  const list = /<section class="fun-part part-all"[\s\S]*?<\/section>/.exec(s.html())[0], { state } = s.last('state');
  assert.doesNotMatch(list.slice(0, list.indexOf('>') + 1), / hidden/);
  for (const id of [...state.agents.map((a) => a.id), ...state.stations.map((x) => x.id), 'landing']) assert.ok(list.includes(`data-choose="${id}"`), id);
  assert.match(list, /<dt>●<\/dt><dd>A &lt;fish&gt; is a task\./, 'and what the signs mean');
  for (const id of ['agent:a', 'station:ready', 'landing']) {
    await s.out({ type: 'choose', hit: now({ id }) }); const seen = card(s.html());
    s.page.choose(null); s.page.choose(id, { go: true }); assert.equal(card(s.html()), seen, id);
  }
  await s.settle(); assert.equal(s.last('go').id, 'landing', 'the eye goes there');
  s.page.choose('agent:a', { go: true }); s.page.point('task:DH-1'); await s.settle();
  assert.deepEqual([s.last('follow').id, s.last('point').id], ['agent:a', 'task:DH-1']);
  s.page.choose('done'); assert.match(s.html(), /part-done" [^>]*aria-label="Finished work">/, 'the finished work is a list of its own');
});

test('a silent world or a lost graphics card leaves the plain page with one sentence; a hidden page blames nobody', async () => {
  const plain = (s) => { assert.equal(s.frame.there, false); assert.equal(s.page.shown, false); for (const part of ['first', 'way', 'agents', 'done', 'landing']) assert.match(s.html(), new RegExp(`id="part-${part}"`), part); };
  const silent = setup(); await silent.plays();
  silent.doc.hidden = true; await silent.pass(60000); assert.deepEqual(silent.said, [], 'nobody looks');
  silent.doc.hidden = false; await silent.pass(9000); assert.deepEqual(silent.said, []);
  await silent.pass(3000); assert.deepEqual(silent.said, ['The world “Reef” no longer answers and was closed. This page shows the same facts without it.']); plain(silent);
  const before = silent.heard.length; silent.render({ now: answer({}, 9) }); await silent.settle(); assert.equal(silent.heard.length, before); plain(silent);
  const lost = setup(); await lost.plays(); lost.page.choose('landing'); await lost.out({ type: 'lost' });
  assert.deepEqual(lost.said, ['The world “Reef” was closed, because the 3D graphics of this computer have stopped. This page shows the same facts without it.']); plain(lost);
  const threw = setup(); await threw.plays(); const log = console.error; console.error = () => {};
  try { await threw.out({ type: 'failed', id: 'reef', words: 'no such shape' }); } finally { console.error = log; }
  assert.match(threw.said.join(), /^The world “Reef” has a mistake and was closed\./); plain(threw);
});

test('the world a person chose is there on the next visit, and so is the plain page; an address opens another once', () => {
  assert.equal(typeof choiceOf, 'function', 'a page knows which world to open');
  const reef = { id: 'reef', name: 'Reef', about: 'Fish.', offered: true, picture: '/r.jpg' }, example = { id: '_template', name: 'Example', about: 'Shapes.', offered: false, picture: '/t.jpg' };
  const told = { worlds: [example, reef] }, pick = (more) => choiceOf({ asked: null, kept: null, project: 'mill', told, ...more });
  assert.deepEqual(pick(), {}, 'nobody has chosen');
  assert.deepEqual(pick({ kept: 'reef' }), { world: reef });
  assert.deepEqual(pick({ kept: 'plain' }), {});
  assert.deepEqual(pick({ asked: 'plain', kept: 'reef' }), {});
  assert.deepEqual(pick({ asked: 'reef', kept: 'plain' }), { world: reef });
  assert.deepEqual(pick({ asked: 'moon', kept: 'reef' }), {}, 'an unknown name gives the plain page');
  assert.deepEqual([pick({ asked: '_template' }), pick({ kept: '_template' })], [{ world: example }, {}], 'the example opens by its address alone once there are others');
  assert.deepEqual([pick({ asked: 'reef', project: null }), pick({ kept: 'reef', project: null })], [{ world: reef }, { world: reef }], 'a world of hb shows all projects too');
  const own = { ...reef, id: 'pond', project: 'yard' }, added = { worlds: [own, reef] };
  assert.deepEqual([pick({ asked: 'pond', project: null, told: added }), pick({ kept: 'pond', project: null, told: added })], [{ to: '/p/yard/live?world=pond' }, {}], 'one that a project added opens there, and kept it waits for that project');
  const hut = { id: 'hut', name: 'Hut', project: 'Yard' }, away = { ...told, elsewhere: [hut] };
  assert.deepEqual([pick({ asked: 'hut', told: away }), pick({ kept: 'hut', told: away }), pick({ asked: 'plain', kept: 'hut', told: away }), pick({ kept: 'hut', project: null, told: away })], [{ elsewhere: hut }, { elsewhere: hut }, {}, {}], 'a world of another project is named and not opened');
  const links = (html) => [...html.matchAll(/href="([^"]*)" data-world="([^"]*)"/g)].map((m) => [m[2], m[1]]);
  assert.deepEqual(links(chooser(told, 'mill')), [['plain', '/p/mill/live?world=plain'], ['reef', '/p/mill/live?world=reef']]);
  assert.deepEqual(links(chooser(told, undefined)), [['plain', '/live?world=plain'], ['reef', '/live?world=reef']]);
  assert.deepEqual(links(chooser(added, undefined)), [['plain', '/live?world=plain'], ['pond', '/p/yard/live?world=pond'], ['reef', '/live?world=reef']]);
});

test('DH-2949: the page of all projects lies over a world that is told them all, and each thing leads to the page of its own project', async () => {
  const s = setup({}, null), both = (own = {}, later = 0) => ({ ...answer({}, later), projects: [shop(), { ...mill, tasks: TASKS, runs: [run('a', 'DH-1')], landing: { ...LANDING, id: 'lane-9', minutes: 20 }, ...own }] });
  s.page.finished(work({ problems: [{ key: 'mill', name: 'Mill', problem: 'reading' }] })); s.render({ now: both() });
  assert.equal(s.frame.there, false, 'the finished work of one is still being read');
  await s.plays();
  assert.deepEqual([s.last('state').state.project, s.last('state').state.others], [{ key: '', name: 'All projects', release: 'rel-1', needsYou: 0 }, []]);
  assert.deepEqual(s.last('work').items.map((t) => t.id), ['shop:DH-90', 'shop:DH-91', 'shop:DH-92', 'mill:DH-93']);
  for (const [id, words, href] of [['task:mill:DH-1', /mill:DH-1 .*being built/, '/p/mill/task/DH-1'], ['task:shop:DH-1', /shop:DH-1 /, '/p/shop/task/DH-1'], ['task:mill:DH-93', /Faster sails Done/, '/p/mill/task/DH-93'], ['agent:mill:a', /Agent on mill:DH-1/, '/p/mill/workflows/run/a'],
    ['landing', /1 other landing is under way/, '/p/mill/workflows/landing/lane-9'], ['station:build', /Building .*4 tasks/, '/live?world=plain#part-projects'], ['station:version', /Versions .*rel-1/, '/live?world=plain'], ['version:rel-1', /In use: Shop, Mill/, '/live?world=plain']]) {
    await s.out({ type: 'choose', hit: now({ id }) });
    assert.match(text(card(s.html())), words, id);
    assert.ok(card(s.html()).includes(`href="${href}"`), `${id}: ${card(s.html())}`);
  }
  s.page.finished(work({ found: find(DONE, 'faster') })); await s.settle();
  assert.deepEqual(s.last('light').ids.sort(), ['task:mill:DH-93', 'task:shop:DH-91'], 'the search finds the work of every project');
  s.render({ now: both({ runs: null, unknown: ['runs'], release: 'rel-0' }, 5) }); await s.settle();
  const { state } = s.last('state');
  assert.deepEqual([state.time, state.agents.map((a) => a.id), state.stations.find((x) => x.key === 'build').count, state.project.release], [T + 5000, ['agent:shop:a', 'agent:shop:b'], 4, null], 'what cannot be read of one project leaves the rest in the world');
  assert.match(text(s.html()), /Mill/, 'and the page names it');
});
