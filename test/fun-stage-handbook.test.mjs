// The handbook of the 3D worlds is true: what it names exists, what a world or a page may use is named, the sample moments have the form the
// handbook describes, and the example world shows all of them. No browser is needed.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import './fixtures/fun-stage/three.mjs';

const at = (path) => new URL(`../components/fun-worlds/${path}`, import.meta.url);
const read = (path) => readFileSync(at(path), 'utf8').replaceAll('\r\n', '\n');
const load = (path) => import(at(path).href);
const THREE = await import('three');
const FILES = ['kit', 'stage', 'finished', ...['ink', 'pools', 'cast', 'path', 'streams', 'lamps', 'lights', 'sparks', 'letters'].map((name) => `kit/${name}`)];
const { Kit, Stage, finishedWork, Ink, Crowd, Pool, Cast, Path, Streams, Lamps, Lights, Sparks, Letters } =
  Object.assign({}, ...await Promise.all(FILES.map((name) => load(`stage/${name}.js`))));
const { moments, day } = await load('sample.js'), start = (await load('worlds/_template/index.js')).default;
const scenes = [...Object.entries(moments), ...day.map((step, i) => [`day ${i + 1}`, step])];
const newKit = (more = {}) => new Kit({ scene: new THREE.Scene(), look: 'dark', still: false, tall: false, finished: finishedWork([]), ...more });

// ----- the calls -----
const calls = (thing) => Object.getOwnPropertyNames(thing.prototype).filter((name) => name !== 'constructor' && !thing.stageOnly?.includes(name));
const named = (text, pattern) => [...text.matchAll(pattern)].map((m) => m[1]);
/** Every name a world or a page may use, as the handbook writes it, read from the code. */
function namesInCode() {
  const stage = read('stage/stage.js'), spots = read('stage/stage-spots.js'), kit = newKit();
  const own = (thing) => Object.keys(thing).filter((name) => !thing.constructor.stageOnly?.includes(name));
  const parts = { lights: Lights, sparks: Sparks, letters: Letters };
  const helpers = { crowd: Crowd, pool: Pool, cast: Cast, path: Path, streams: Streams, lamps: Lamps };
  return new Set([
    ...[...own(kit), ...calls(Kit)].filter((name) => name !== 'ink' && !parts[name]).map((name) => `kit.${name}`),
    ...[...own(kit.ink), ...calls(Ink)].map((name) => `kit.ink.${name}`),
    ...Object.entries(parts).flatMap(([key, part]) => calls(part).map((name) => `kit.${key}.${name}`)),
    ...Object.entries(helpers).flatMap(([key, helper]) => calls(helper).map((name) => `${key}.${name}`)),
    ...calls(Stage).map((name) => `stage.${name}`),
    ...named(stage, /\bon\.(\w+)\?\.\(/gi).map((name) => `on.${name}`),
    ...stage.match(/constructor\(\{(.+?)\}\) \{/)[1].split(',').map((option) => `option ${option.split('=')[0].trim()}`),
    ...named(stage + spots, /live\??\.(\w+)/g).map((name) => `world ${name}`),
    ...named(stage, /\bdef\.(create|lens|picture|legend)\b/g).map((name) => `file ${name}`), 'file legend',
    ...named(spots.slice(spots.indexOf('#spot(t) {'), spots.indexOf('// ----- the finished tasks')), /\bt\.(\w+)/g).map((name) => `thing ${name}`),
  ]);
}
const TABLES = { Call: 'world', Part: 'file', Option: 'option', 'Part of a thing': 'thing' };
/** Every name the tables of the handbook explain: the code words of the first column. */
function namesInHandbook(text) {
  const names = new Set(); let head = null;
  for (const line of text.split('\n')) {
    if (!line.startsWith('|')) { head = null; continue; }
    const first = line.split(' | ')[0].slice(1).trim(); if (head === null) { head = first; continue; }
    for (const code of named(first, /`([^`]+)`/g)) {
      const name = code.match(/^[\w.]+/)[0]; names.add(TABLES[head] ? `${TABLES[head]} ${name}` : name);
    }
  }
  return names;
}
const missing = (text) => { const there = namesInHandbook(text); return [...namesInCode()].filter((name) => !there.has(name)); };
const handbook = read('WORLD.md');

test('the handbook names every call a world or a page may use, and says so when one is taken out', () => {
  assert.deepEqual(missing(handbook), []); assert.ok(namesInCode().size > 120, 'the code is really read');
  for (const name of namesInCode()) {
    const [table, word] = name.includes(' ') ? name.split(' ') : ['', name], row = new RegExp(`\`${word.replaceAll('.', '\\.')}(?=[\`(])`, 'g');
    const without = handbook.replaceAll(/^\|.*? \| /gm, (first) => first.replace(row, '`gone'));
    assert.ok(missing(without).includes(name), `${table} ${word}: the check does not miss it`);
  }
});

test('every call the handbook names exists', () => {
  const kit = newKit(), path = kit.path([[0, 0, 0], [1, 0, 0]]), shape = new THREE.BoxGeometry(), paint = new THREE.MeshBasicMaterial();
  const things = { kit, path, cast: kit.cast({ place() {} }), lamps: kit.lamps(), streams: kit.streams({ 'idea>ready': path }),
    crowd: kit.crowd(shape, paint, 2), pool: kit.pool(shape, { aPos: 4 }, 2, paint) };
  const lights = { lights: Lights.prototype, sparks: Sparks.prototype, letters: Letters.prototype };       // these ask for the page when they are made
  const has = ([first, second, third]) => (first === 'stage' ? second in Stage.prototype : lights[second] && first === 'kit' ? !third || third in lights[second]
    : second in things[first] && (!third || second !== 'ink' || third in kit.ink));
  const mentioned = [...handbook.matchAll(/(?<![\w./])(kit|crowd|pool|cast|path|streams|lamps|stage)\.(?!js\b)(\w+)(?:\.(\w+))?/g)].map((m) => m.slice(1));
  assert.ok(mentioned.length > 100, `${mentioned.length} calls`);
  assert.deepEqual(mentioned.filter((name) => !has(name)).map((name) => name.join('.')), []);
  const code = namesInCode(), tables = [...namesInHandbook(handbook)].filter((name) => /^(world|file|option|thing|on)\b/.test(name));
  assert.deepEqual(tables.filter((name) => !code.has(name)), []);
});

// ----- the facts -----
/** The tables of STATE.md, as { anchor: { fact: what it can be } }. */
function formOfFacts(text) {
  const form = {}; let table = null;
  for (const line of text.split('\n')) {
    if (line.startsWith('#')) table = form[line.replace(/^#+ /, '').toLowerCase().replaceAll(' ', '-')] = {};
    const cells = line.startsWith('| `') ? line.split('|').map((c) => c.trim()) : null; if (cells && table) table[cells[1].replaceAll('`', '')] = cells[2];
  }
  return form;
}
const facts = formOfFacts(read('STATE.md')), STATIONS = Object.keys(facts['in-a-few-words']);
const isTime = (v) => typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(v) && !Number.isNaN(Date.parse(v));
/** What is wrong with a value, told by what the handbook says it can be: a list of sentences, empty when all is well. */
function wrong(value, type, where) {
  if (type.endsWith(', or null')) return value === null ? [] : wrong(value, type.slice(0, -9), where);
  if (type.startsWith('list of ')) return Array.isArray(value) ? value.flatMap((v, i) => wrong(v, type.slice(8), `${where}[${i}]`)) : [`${where} is no list`];
  const link = type.match(/^\[.+\]\(#(.+)\)$/); if (link) return wrongIn(value, facts[link[1]], where);
  const plain = { text: () => typeof value === 'string', number: () => Number.isFinite(value), 'yes or no': () => typeof value === 'boolean',
    time: () => isTime(value), station: () => STATIONS.includes(value) }[type];
  const words = named(type, /`([^`]+)`/g); if (!plain && !words.length) return [`${where}: the handbook says "${type}", which means nothing`];
  const right = plain ? plain() : words.some((w) => (w.endsWith('…') ? String(value).startsWith(w.slice(0, -1)) : value === w));
  return right ? [] : [`${where} is ${JSON.stringify(value)}`];
}
function wrongIn(value, table, where) {
  if (!table || !Object.keys(table).length) return [`${where}: the handbook has no table for it`];
  if (!value || typeof value !== 'object') return [`${where} is not there`];
  const extra = Object.keys(value).filter((k) => !(k in table)).map((k) => `${where}.${k} is not in the handbook`);
  return [...extra, ...Object.entries(table).flatMap(([k, type]) => (k in value ? wrong(value[k], type, `${where}.${k}`) : [`${where}.${k} is missing`]))];
}
function wrongMoment(m, where) {
  const parts = (facts['more-facts-of-each-kind'][m.kind] ?? '').split('; ').filter(Boolean).map((part) => part.split(/: (.+)/));
  const more = Object.fromEntries(parts.map(([name, type]) => [name.replaceAll('`', ''), type]));
  return wrongIn(m, { ...facts['a-moment'], ...more }, where);
}
const wrongScene = ({ state, flows, moments: told }, where) => [...wrongIn(state, facts['the-state'], `${where}: state`),
  ...flows.flatMap((f, i) => wrongIn(f, facts['a-way'], `${where}: flows[${i}]`)), ...told.flatMap((m, i) => wrongMoment(m, `${where}: moments[${i}]`))];

test('every sample moment and every step of the sample day has the facts of STATE.md and no others', () => {
  assert.deepEqual(Object.keys(moments), ['quiet', 'usual', 'busy', 'failed', 'begun', 'past', 'pile']); assert.equal(STATIONS.length, 10);
  for (const [name, scene] of scenes) {
    assert.deepEqual(wrongScene(scene, name), []); assert.deepEqual(scene.state.stations.map((s) => s.key), STATIONS, name);
    const { list, days } = finishedWork(scene.finished); assert.ok(list.length >= scene.state.done.listed, name);
    assert.deepEqual(list.flatMap((f) => wrongIn(f, facts['a-finished-task'], name)), []);
    assert.deepEqual(days.flatMap((d) => wrongIn(d, facts['a-day-of-finished-work'], name)), []);
  }
  const { state } = moments.failed, spoilt = (change) => wrongScene({ ...moments.failed, state: { ...state, ...change } }, 'x').length;
  assert.ok(spoilt({ mood: 'good' }) && spoilt({ work: undefined }) && spoilt({ tasks: [{ ...state.tasks[0], station: 'attic' }] }), 'a wrong fact is found');
});

test('the sample moments show what their names say, and the day goes on in time with every kind of moment', () => {
  const { quiet, usual, busy, failed, begun, past, pile } = moments; assert.ok(pile.state.tasks.length > 2 * busy.state.tasks.length);
  assert.deepEqual([past.state.past, past.state.project.needsYou, past.state.landing.tests, past.state.agents[0].life], [true, null, null, null]);
  const done = finishedWork(past.finished).list.slice(0, past.state.done.listed).map((f) => f.id);
  assert.deepEqual(past.state.tasks.filter((t) => done.includes(t.id)), [], 'no task is open and finished at once');
   assert.ok(quiet.state.work < usual.state.work && usual.state.work < busy.state.work);
  assert.deepEqual([...new Set(failed.state.alarms.map((a) => a.kind))].sort(), ['failed', 'needs', 'stopped']); assert.equal(begun.state.done.count, 0);
  const times = day.map((step) => step.state.time); assert.deepEqual(times, [...times].sort((a, b) => a - b)); assert.ok(new Set(times).size === times.length);
  for (const { state } of [...Object.values(moments), ...day]) assert.equal(Date.parse(state.at), state.time);
  const kinds = new Set(day.flatMap((step) => step.moments.map((m) => m.kind)));
  assert.deepEqual(Object.keys(facts['more-facts-of-each-kind']).filter((kind) => !kinds.has(kind)), []);
});

// ----- the example -----
test('the example world is short and needs only the library and its own files', () => {
  const files = readdirSync(at('worlds/_template/')), text = files.filter((f) => f.endsWith('.js')).map((f) => read(`worlds/_template/${f}`));
  const lines = text.flatMap((t) => t.trimEnd().split('\n')); assert.ok(lines.length > 60 && lines.length <= 130, `${lines.length} lines`);
  assert.deepEqual(lines.filter((l) => l.length > 160), []);
  const imports = (t) => named(t, /(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g).filter((f) => f !== 'three' && !/^\.\/[\w-]+\.js$/.test(f));
  assert.deepEqual(text.flatMap(imports), []); assert.deepEqual(imports("import { a } from './a.js'; import b from '../b.js';"), ['../b.js']);
});

// A landing that is going on may stand for its station.
test('the example world names every station, task, agent, landing and waiting thing of every sample moment', () => {
  for (const [name, scene] of scenes) for (const tall of [false, true]) {
    const finished = finishedWork(scene.finished), kit = newKit({ tall, finished }), about = { look: 'dark', still: false, tall, finished };
    const world = start.create({ THREE, scene: new THREE.Scene(), kit, ...about });
    world.show(scene.state, { ...scene, moments: [], work: scene.state.work, instant: true });
    const there = new Map(world.things().map((t) => [t.id, t])), { state } = scene;
    const stations = STATIONS.map((k) => `station:${k}`).filter((id) => id !== 'station:landing' || !state.landing);
    const must = [...stations, ...state.tasks.map((t) => t.id), ...state.agents.map((a) => a.id),
      ...state.others.map((p) => `project:${p.key}`), ...(state.landing ? ['landing'] : []), ...(state.project.needsYou ? ['needs'] : [])];
    assert.deepEqual(must.filter((id) => !there.has(id)), [], name); assert.equal(there.has('landing'), Boolean(state.landing), name);
    for (const t of there.values()) { const p = t.at ?? t.along[0]; assert.ok([t.size, p.x, p.y, p.z].every(Number.isFinite), `${name}: ${t.id}`); }
  }
});
