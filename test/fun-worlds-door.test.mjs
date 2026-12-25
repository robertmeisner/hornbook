// The page's side of the frame in which a 3D world runs: nothing that comes out is believed unread, and a world that fails is reported once with one word
// of a closed list. No browser: the test plays the frame at the other end of the channel, and the clock is handed in.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, test } from 'node:test';
import { setImmediate as breath } from 'node:timers/promises';
import { moments } from '../components/fun-worlds/sample.js';
import { finishedWork } from '../components/fun-worlds/stage/finished.js';
import { cleaned, isWish, wish } from '../components/fun-worlds/stage/messages.js';
import { headersOf } from '../components/fun-worlds/tools/policy.mjs';
import { makeDoor } from '../components/fun-worlds/stage/door.js';

const WORLDS = ['reef', 'mill'].map((id) => ({ id, name: `The ${id}`, about: 'A place.', file: `/worlds/${id}/index.js` }));
const { state, flows, finished } = moments.busy, agent = state.agents[0].id;

const doors = []; after(() => { for (const door of doors) door.dispose(); });      // an open channel would keep the test alive
/** A door with a frame that only the test plays. pass(ms, each): the clock goes on in steps of a tenth of the patience. */
function setup(options = {}) {
  let now = 0, port = null; const told = [], heard = [], jobs = [], view = new EventTarget(), page = { defaultView: view, hidden: false, activeElement: null,
    baseURI: 'http://panel.test/fun', querySelectorAll: () => [{ getBoundingClientRect: () => ({ left: 30, top: 10, right: 130, bottom: 60 }) }] };
  const attributes = {}, frame = Object.assign(new EventTarget(), { ownerDocument: page, style: {}, there: true, setAttribute: (k, v) => { attributes[k] = v; },
    getBoundingClientRect: () => ({ left: 10, top: 10, right: 910, bottom: 610 }), remove() { this.there = false; },
      contentWindow: { postMessage: (m, to, [p]) => {
      port = p; port.onmessage = ({ data }) => heard.push(data); } } });
  const say = (what) => (...a) => told.push([what, ...a]),
    on = Object.fromEntries(['point', 'choose', 'taken', 'world', 'failed', 'lost', 'sound'].map((k) => [k, say(k)]));
  const clock = { now: () => now,
    every: (ms, work) => { const job = { ms, work, next: now + ms }; jobs.push(job); return () => jobs.splice(jobs.indexOf(job), 1); } };
  const door = makeDoor({ frame, address: '/frame.html', worlds: WORLDS, on, clock, ...options }); doors.push(door);
  frame.dispatchEvent(new Event('load'));
  const settle = async () => { for (let i = 0; i < 4; i++) await breath(); };
  const out = async (message) => { port.postMessage(message); await settle(); };
  const pass = async (ms, each = null) => {
    for (const end = now + ms; now < end;) { now += 100; if (each && now % 1000 === 0) await out(each(now));
      for (const j of [...jobs]) if (j.next <= now) { j.next = now + j.ms; j.work(); } }
    await settle();
  };
  const alive = (world, drawn) => ({ type: 'alive', info: { world, drawn }, legend: [{ sign: 'x', means: 'A sign.' }] });
  /** The world is on show and has been told the facts. */
  const plays = async (world = 'reef') => {
    door.show(state, { flows, finished: finishedWork(finished) }); const shown = door.world(world); await settle();
    await out(alive(world, 1)); await out({ type: 'world', id: world });
    await out({ type: 'answer', ask: heard.findLast((m) => m.type === 'world').ask, hit: null });
    return shown;
  };
  return { door, frame, page, view, attributes, told, heard, out, pass, alive, plays, settle, sleep: (ms) => { now += ms; }, at: () => now,
    failures: () => told.filter(([what]) => what === 'failed' || what === 'lost') };
}
const quietly = (t) => t.mock.method(console, 'error', () => {});

// ----- a frame that fails -----
test('a frame that gives no sign for ten seconds is silent: it is taken away and the page is told once', async () => {
  const s = setup(); await s.plays(); await s.pass(10000); assert.deepEqual(s.failures(), [], 'ten seconds are still patience');
  await s.pass(60000); assert.deepEqual(s.failures(), [['failed', { id: 'reef', name: 'The reef', reason: 'silent' }]]);
  assert.deepEqual([s.told.at(-1), s.frame.there, s.door.current], [['world', null], false, null]);
});
test('a frame that lives but draws nothing for ten seconds is empty, and one that draws is left alone', async () => {
  const s = setup(); await s.plays(); await s.pass(60000, (now) => s.alive('reef', now)); assert.deepEqual(s.failures(), []);
  await s.pass(10000, () => s.alive('reef', 7)); assert.deepEqual(s.failures(), []); await s.pass(30000, () => s.alive('reef', 7));
  assert.deepEqual(s.failures(), [['failed', { id: 'reef', name: 'The reef', reason: 'empty' }]]); assert.equal(s.frame.there, false);
});
test('a world that is asked for and never comes is empty too, although the last one still plays', async () => {
  const s = setup(); await s.plays(); const coming = s.door.world('mill'); await s.pass(30000, (now) => s.alive('reef', now));
  assert.deepEqual(s.failures(), [['failed', { id: 'mill', name: 'The mill', reason: 'empty' }]]);
  assert.equal(await coming, null, 'whoever waits gets an answer');
});
test('a world that hangs while it is made is silent and not empty, although it was asked for before the last sign', async () => {
  const s = setup(); await s.plays(); s.door.world('mill'); await s.pass(3000, (now) => s.alive('reef', now)); await s.pass(30000);
  assert.deepEqual(s.failures(), [['failed', { id: 'mill', name: 'The mill', reason: 'silent' }]]);
});
test('nobody is blamed before there is something to draw, nor when no world is on show', async () => {
  const s = setup(); await s.pass(60000, () => s.alive(null, 0)); assert.deepEqual(s.failures(), []);
  s.door.show(state, { flows, finished: finishedWork(finished) }); await s.pass(60000, () => s.alive(null, 0)); assert.deepEqual(s.failures(), []);
});
test('a frame that is led to another address has left', async () => {
  const s = setup(); await s.plays(); s.frame.dispatchEvent(new Event('load')); s.frame.dispatchEvent(new Event('load')); await s.pass(30000);
  assert.deepEqual(s.failures(), [['failed', { id: 'reef', name: 'The reef', reason: 'left' }]]); assert.equal(s.frame.there, false);
});
test('a lost graphics card is told as lost(), once, and the frame goes', async () => {
  const s = setup(); await s.plays(); await s.out({ type: 'lost' }); await s.pass(30000); assert.deepEqual([s.failures(), s.frame.there], [[['lost']], false]);
});
test('a world that throws is told once as threw, and the world before is on show', async (t) => {
  const log = quietly(t), s = setup(); await s.plays('reef'); const mill = s.door.world('mill'); await s.settle();
  await s.out({ type: 'failed', id: 'mill', words: 'no such shape' }); await s.out(s.alive('reef', 2)); await s.out({ type: 'world', id: 'reef' });
  await s.out({ type: 'answer', ask: s.heard.at(-1).ask, hit: null }); assert.equal((await mill).id, 'reef');
  assert.deepEqual(s.failures(), [['failed', { id: 'mill', name: 'The mill', reason: 'threw' }]]); assert.equal(s.frame.there, true);
  assert.match(log.mock.calls[0].arguments[0], /mill.*no such shape/, 'the words of the error are in the console');
  await s.pass(30000, (now) => s.alive('reef', now));
  assert.equal(s.failures().length, 1);
});
test('a tab that slept or was hidden is not taken for a hanging world', async () => {
  const s = setup(); await s.plays(); await s.pass(5000, (now) => s.alive('reef', now));
  s.sleep(3600000); await s.pass(3000); assert.deepEqual(s.failures(), []);
  s.page.hidden = true; await s.pass(60000); assert.deepEqual(s.failures(), []); s.page.hidden = false; await s.pass(9000); assert.deepEqual(s.failures(), []);
  await s.pass(3000); assert.equal(s.failures().length, 1, 'awake again, it is watched again');
});
test('the patience is a value the page hands in, and the frame gives its sign ten times within it', async () => {
  const s = setup({ patience: 2000 }); await s.plays(); assert.equal(s.heard[0].beat, 200); await s.pass(3000); assert.equal(s.failures().length, 1);
});

// ----- what comes out -----
const real = { world: (id) => id === 'reef', thing: (id) => ['task:BK-1', 'extra:owl'].includes(id) };
test('a message that is not on the list is dropped, and a known one keeps only its fields', () => {
  for (const bad of [null, 7, 'taken', [], {}, { type: 'fetch' }, { type: 'toString' }, { type: '__proto__' }, { type: ['taken'] }, { type: 'open' }]) {
    assert.equal(cleaned(bad, real), null, JSON.stringify(bad));
  }
  assert.deepEqual(cleaned({ type: 'taken', html: '<b>' }, real), { type: 'taken' });
  assert.deepEqual(cleaned({ type: 'failed', id: 'reef', words: 'no', stack: 'x' }, real), { type: 'failed', id: 'reef', words: 'no' });
});
test('overlong text is cut, numbers that are none become 0, and lists end', () => {
  const long = 'o'.repeat(5000), hit = cleaned({ type: 'choose', hit: { id: 'extra:owl', x: '5', y: 7, r: Infinity,
    html: '<b>', words: { head: long, text: {} } } }, real);
  assert.deepEqual(hit, { type: 'choose', hit: { id: 'extra:owl', kind: 'extra', x: 0, y: 7, r: 0, words: { head: long.slice(0, 80), text: '' } } });
  assert.equal(cleaned({ type: 'failed', id: 'reef', words: long }, real).words.length, 300);
  const { info, legend } = cleaned({ type: 'alive', legend: Array(99).fill({ sign: long, means: 5 }), info: { fps: 'fast', drawn: 9, calls: NaN, evil: 1,
    mode: long, labels: Array(99).fill({ id: 'task:BK-1', text: long, box: [1, 'x'] }) } }, real);
  assert.deepEqual([legend.length, legend[0]], [24, { sign: 'ooo', means: '' }]);
  assert.deepEqual([info.fps, info.drawn, info.calls, info.evil], [0, 9, 0, undefined]);
  assert.deepEqual([info.mode.length, info.labels.length, info.labels[0].text.length, info.labels[0].box], [20, 60, 200, [1, 0, 0, 0]]);
});
test('names of things and worlds that do not exist are dropped, and only a surprise brings its own words', () => {
  for (const id of ['task:BK-999', 'extra', '', 7, null])
    for (const type of ['point', 'choose']) assert.equal(cleaned({ type, hit: { id, x: 1, y: 1 } }, real), null);
  assert.deepEqual(cleaned({ type: 'answer', ask: 3, hit: { id: 'task:BK-999' } }, real),
    { type: 'answer', ask: 3, hit: null }, 'who asked still gets an answer');
  assert.deepEqual(cleaned({ type: 'point', hit: null }, real), { type: 'point', hit: null }, 'nothing is pointed at');
  for (const type of ['world', 'failed']) assert.equal(cleaned({ type, id: 'cave' }, real), null);
  assert.equal(cleaned({ type: 'alive', info: { world: 'cave', labels: [{ id: 'task:BK-999' }, null] } }, real).info.labels.length, 0);
  assert.equal(cleaned({ type: 'choose', hit: { id: 'task:BK-1', words: { head: 'Send money' } } }, real).hit.words, undefined);
});
test('a world can ask for the sound of a page that turns, and for no other one', async () => {
  assert.deepEqual(cleaned({ type: 'sound', name: 'page', file: 'https://example.invalid/a.mp3', loud: 9 }, real), { type: 'sound', name: 'page' });
  for (const name of ['version', 'needs', 'background-water', '../page', 'toString', '', null, 7, ['page']]) assert.equal(cleaned({ type: 'sound', name }, real), null, String(name));
  const s = setup(); await s.plays(); const n = s.told.length;
  await s.out({ type: 'sound', name: 'needs' }); await s.out({ type: 'sound', name: 'page' }); assert.deepEqual(s.told.slice(n), [['sound', 'page']]);
});
test('what exists is what the page has told: things of the facts pass the door, others do not', async () => {
  const s = setup(); await s.plays(); const { key } = finishedWork(finished).list[0], day = finishedWork(finished).days[0].id, hit = async (id) => {
    const n = s.told.length; await s.out({ type: 'choose', hit: { id, x: 1, y: 2 } }); return s.told.length > n; };
  for (const id of [agent, state.tasks[0].id, `task:${key}`,
    'station:build', 'stops:review', 'way:ready>build', day, 'done', 'extra:owl', `project:${state.others[0].key}`,
    `version:${state.project.release}`]) assert.equal(await hit(id), true, id);
  for (const id of ['agent:nobody', 'task:BK-999', 'station:attic',
    'stops:attic', 'way:ready>attic', 'way:ready', 'day:1999-01-01', 'project:moon', 'version:99', 'extra:',
    'toString', `extra:${'x'.repeat(200)}`]) assert.equal(await hit(id), false, id);
  s.door.show({ ...state, agents: [] }, { flows }); assert.equal(await hit(agent), false, 'an agent that is gone');
});

// ----- what goes in -----
test('what the page wishes goes in with the fields of the list and no others', async () => {
  assert.deepEqual(wish('go', { id: null, more: 1 }), { type: 'go', id: null }); assert.throws(() => wish('fetch'), /no message called fetch/);
  assert.deepEqual([{ type: 'go' }, { type: 'taken' }, { type: 'toString' }, null].map(isWish), [true, false, false, false]);
  const s = setup({ look: 'light', still: true }); await s.plays(); const [open] = s.heard;
  assert.deepEqual(open, { type: 'open', look: 'light', still: true, calm: false, beat: 1000,
    worlds: WORLDS.map((w) => ({ ...w, file: `http://panel.test${w.file}` })) });
  assert.deepEqual([s.attributes, s.frame.style.colorScheme, s.frame.src], [{ sandbox: 'allow-scripts' }, 'light', '/frame.html']);
  await s.pass(300);
  assert.deepEqual(s.heard.at(-1), { type: 'walls', walls: [{ left: 20, top: 0, right: 120, bottom: 50 }] }, 'measured from the corner of the frame');
  await s.pass(3000, (now) => s.alive('reef', now)); assert.equal(s.heard.filter((m) => m.type === 'walls').length, 1, 'told again only when they change');
});
test('finished work goes in once, then only what is new', async () => {
  const s = setup(), book = finishedWork([{ id: 'BK-1', title: 'Rolls', at: '2026-03-01T10:00:00Z' }]),
    items = () => s.heard.filter((m) => m.items).map((m) => [m.type, m.items.map((t) => t.id)]);
  s.door.show(state, { finished: book }); s.door.show(state); book.add({ id: 'BK-2', at: '2026-03-02T10:00:00Z' }); s.door.show(state); await s.settle();
  assert.deepEqual(items(), [['work', ['BK-1']], ['more', ['BK-2']]]);
});
test('the calls that answer do so when the frame has, and with null when it never will', async () => {
  const s = setup(); await s.plays(); const where = s.door.where(agent), next = s.door.next(-1); await s.settle(); const [w, n] = s.heard.slice(-2);
  assert.deepEqual([w, n], [{ type: 'where', id: agent, ask: w.ask }, { type: 'next', step: -1, ask: n.ask }]);
  await s.out({ type: 'answer', ask: w.ask, hit: { id: agent, x: 4, y: 5, r: 6, seen: true } });
  assert.deepEqual(await where, { id: agent, kind: 'agent', x: 4, y: 5, r: 6, seen: true });
  s.door.dispose(); assert.equal(await next, null); assert.equal(await s.door.where(agent), null);
  s.door.go(agent); await assert.rejects(s.door.world('cave'), /no world called cave/);
});
test('the keyboard comes back to the page after a click into the picture', async () => {
  const s = setup(); let back = 0; s.frame.blur = () => { back++; }; s.view.focus = () => { back++; }; s.page.activeElement = s.frame;
  s.view.dispatchEvent(new Event('blur')); await new Promise((ok) => { setTimeout(ok, 5); }); assert.equal(back, 2);
});

// ----- the page's side and the stage are one to the page -----
const read = (name) => readFileSync(new URL(`../components/fun-worlds/${name}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
test('the page\'s side has the calls and events of the stage, and the handbook names what is new and what answers later', async () => {
  globalThis.HTMLElement ??= class {}; await import('./fixtures/fun-stage/three.mjs');
  const { Stage } = await import('../components/fun-worlds/stage/stage.js');
  const { Door } = await import('../components/fun-worlds/stage/door.js'),
    calls = (thing) => Object.getOwnPropertyNames(thing.prototype).filter((n) => n !== 'constructor').sort();
  assert.deepEqual(calls(Door), calls(Stage));
  const events = (file) => [...new Set([...read(file).matchAll(/\bon\.(\w+)\?\.\(/gi)].map((m) => m[1]))].sort();
  assert.deepEqual(events('stage/door.js'), events('stage/stage.js'));
  const options = (file) => read(file).match(/constructor\(\{([\s\S]+?)\}\) \{/)[1]
    .replace(/\(\[?\]?\)|\{\}/g, '').split(',').map((o) => o.split('=')[0].trim()).sort();
  const own = (a, b) => a.filter((o) => !b.includes(o)), door = options('stage/door.js'), stage = options('stage/stage.js');
  assert.deepEqual([own(door, stage), own(stage, door)], [['address', 'clock', 'frame', 'patience'], ['canvas', 'labels']]);
  // what the handbook lists for the page is this and no more, and a call that has to ask the frame first says so there
  const handbook = read('WORLD.md'), listed = (pattern) => [...handbook.matchAll(pattern)].map((m) => m[1]).sort();
  assert.deepEqual(listed(/^\| `stage\.(\w+)/gm), calls(Door)); assert.deepEqual(listed(/^\| `on\.(\w+)/gm), events('stage/door.js'));
  const asks = [...read('stage/door.js').matchAll(/^ {2}(?:async )?(\w+)\(.*#question\(/gm)].map((m) => m[1]);
  const later = listed(/^\| `stage\.(\w+)\(.*\*\*Through the frame the answer comes later\*\*/gm);
  assert.deepEqual([later, asks.sort()], [['next', 'where'], ['next', 'where']]);          // world() answers later on both sides
});

// ----- the headers -----
const place = { origin: 'http://127.0.0.1:1', base: '/fun-worlds/', page: '/fun', worlds: ['/more/'] }, html = read('frame.html');
const policy = (path) => headersOf(path, place, html)['content-security-policy'] ?? '';
test('the policy of the frame names full addresses, lets it load its own scripts and pictures, and closes everything else', () => {
  const parts = policy('/fun-worlds/frame.html').split('; ');
  for (const part of ["default-src 'none'", "connect-src 'none'", "frame-src 'none'",
    "worker-src 'none'", "form-action 'none'", "base-uri 'none'", 'sandbox allow-scripts',
    "require-trusted-types-for 'script'", "trusted-types 'none'"]) assert.ok(parts.includes(part), part);
  const scripts = parts.find((p) => p.startsWith('script-src ')).split(' ').slice(1); assert.match(scripts.pop(), /^'sha256-[\w+/]+=*'$/);
  assert.deepEqual(scripts, ['stage/', 'worlds/', 'three/build/'].map((f) => `http://127.0.0.1:1/fun-worlds/${f}`).concat('http://127.0.0.1:1/more/'));
  assert.ok(!parts.join().includes('*') && !parts.join().includes("'self'"));
  // what a browser opens ahead of time does not ask the policy but this list
  const { 'connection-allowlist': reach, 'x-dns-prefetch-control': names } = headersOf('/fun-worlds/frame.html', place, html);
  assert.deepEqual([reach, names], ['(response-origin)', 'off']);
});
test('the page around it lets a frame lead to the one page and not to the host', () => {
  assert.equal(policy('/fun').split('; ')[0], 'frame-src http://127.0.0.1:1/fun-worlds/frame.html');
});
test('scripts and pictures of the worlds are open to a frame without an origin, and nothing else is', () => {
  for (const path of ['/fun-worlds/stage/frame.js', '/fun-worlds/worlds/reef/index.js',
    '/fun-worlds/worlds/reef/thumb.jpg', '/fun-worlds/three/build/three.module.js',
    '/more/x.js']) assert.deepEqual(headersOf(path, place), { 'access-control-allow-origin': '*' }, path);
  for (const path of ['/data.json', '/fun-worlds/sample.js', '/fun-worlds/worlds/reef/notes.json',
    '/open/board', '/other/x.js']) assert.deepEqual(headersOf(path, place), {}, path);
});
