// The pop-up book made in Node, with a canvas that draws nothing and a renderer that does nothing, and the comparison of what it shows with the facts it
// was told. fun-world-popup.test.mjs asks it for every sample moment and for every step of the sample day.
import './fixtures/fun-stage/three.mjs';
import assert from 'node:assert/strict';
import { finishedWork } from '../components/fun-worlds/stage/finished.js';
import { facts } from './fun-worlds-form.mjs';

const THREE = await import('three'), { Act } = await import('../components/fun-worlds/stage/act.js');
const HOME = '../components/fun-worlds/worlds/popup', { default: popup } = await import(`${HOME}/index.js`);
const { PLAIN, UNTOLD } = await import(`${HOME}/dragon-coat.js`), { RED } = await import(`${HOME}/paper.js`);

// ----- stand-ins -----
const quiet = (own) => new Proxy(own, { get: (t, k) => (k in t ? t[k] : () => undefined) }), gradient = () => ({ addColorStop() {} });
const pixels = (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) });
function canvas() {
  const c = { width: 300, height: 150, style: {} }, pen = quiet({ canvas: c, measureText: (t) => ({ width: String(t).length * 12 }),
    getImageData: (x, y, w, h) => pixels(w, h), createImageData: pixels, createLinearGradient: gradient, createRadialGradient: gradient, createConicGradient: gradient });
  return Object.assign(c, { getContext: () => pen });
}
globalThis.document = { createElement: canvas };
const renderer = () => quiet({ shadowMap: {}, renderLists: { dispose() {} }, capabilities: { getMaxAnisotropy: () => 4 } });

// ----- the world, moment by moment -----
export const sceneOf = ({ state, flows, finished, since = null }) => ({ state, flows, since, finished: finishedWork(finished) });
/** One world that stands on a scene. act.paper(): [kind, colour] of every piece of paper of the last picture. */
export function open(scene, { tall = false, still = false, look = 'dark' } = {}) {
  const act = new Act(popup, renderer(), { look, still, tall, finished: scene.finished }), { bits } = act.live, put = bits.put.bind(bits), begin = bits.begin.bind(bits);
  let paper = []; act.paper = () => paper;
  bits.begin = () => { paper = []; begin(); };
  bits.put = (kind, matrix, colour) => { paper.push([kind, colour?.getHexString?.() ?? null]); return put(kind, matrix, colour); };
  act.size({ w: tall ? 390 : 1440, h: tall ? 844 : 900, ratio: 1, quality: 1 }); tell(act, scene); run(act, 0.2, scene.state.work);
  return act;
}
export const tell = (act, { state, flows, since = null }, moments = [], fast = false) => act.tell({ state, flows, since, moments, fast, instant: !moments.length });
export const run = (act, seconds, work = 0.5, pace = 1) => { for (let i = 0; i < seconds * 20; i++) act.frame(0.05, { px: 1300, work, pace }); };

// ----- the comparison -----
/** The names a world must hold for these facts. The landing stands for its station. */
const names = ({ state, flows }) => [...state.stations, ...state.tasks, ...state.agents, ...state.others.map((p) => ({ id: `project:${p.key}` })), ...flows]
  .map((x) => x.id).filter((id) => !(state.landing && id === 'station:landing')).concat(state.landing ? 'landing' : [], state.project.needsYou ? 'needs' : []);

export function sameAsFacts(act, scene, when) {
  const { live } = act, things = live.things(), own = things.map((t) => t.id).filter((id) => !id.startsWith('extra:')), must = names(scene);
  assert.equal(new Set(own).size, own.length, `${when}: nothing is there twice`);
  // a way that nobody took may hang there without a name
  const known = things.filter((t) => !(t.id.startsWith('way:') && !scene.flows.some((f) => f.id === t.id))).map((t) => t.id).filter((id) => !id.startsWith('extra:'));
  assert.deepEqual({ lack: must.filter((id) => !own.includes(id)), more: known.filter((id) => !must.includes(id)) }, { lack: [], more: [] }, when);
  sameWays(live, scene, when); sameTests(live, scene, when); sameFinished(live, scene, when);
}
/** On every way of the last hour as many birds as tasks took it, and on no other one a bird. */
function sameWays(live, { flows, since }, when) {
  const birds = Object.fromEntries(live.strings.told.map((w) => [w.id, w.count]));
  assert.deepEqual(birds, Object.fromEntries(flows.map((f) => [f.id, f.count])), `${when}: the ways of the last hour`);
  const head = live.things().find((t) => t.id === 'extra:hour')?.words.head ?? '';
  assert.equal(/not known/.test(head), since !== null, `${when}: where the records of the last hour have a gap the picture says so, and only there`);
  assert.equal(/No task moved/.test(head), since === null && !flows.length, `${when}: an hour without a move is told as a calm one`);
}
/** The scales of the dragon: one for each test file, turned over when it has passed, red when it failed. */
function sameTests(live, { state: { landing } }, when) {
  if (!landing) return;
  const { scales } = live.dragon.coat, tone = new THREE.Color(), hexes = (...list) => new Set(list.map((c) => new THREE.Color(c).getHexString()));
  const bad = hexes(RED), open_ = hexes(PLAIN, UNTOLD), count = { all: scales.count, passed: 0, failed: 0 };
  for (let i = 0; i < scales.count; i++) { const hex = tone.fromArray(scales.instanceColor.array, i * 3).getHexString();
    if (bad.has(hex)) count.failed++; else if (!open_.has(hex)) count.passed++; }
  const { tests, failed } = landing;
  assert.deepEqual(count, { all: tests?.total ?? count.all, passed: tests?.done ?? 0, failed: failed.length }, `${when}: the test files of the landing`);
}
function sameFinished(live, { state }, when) {
  const { places, count } = live.finishedAt(), all = new Set(); assert.equal(count, state.done.listed, `${when}: the finished tasks`);
  for (let i = 0; i < count; i++) all.add([0, 1, 2].map((k) => places[i * 3 + k].toFixed(3)).join());
  assert.equal(all.size, count, `${when}: each finished task has a place of its own`);
}

// ----- facts nobody wrote down -----
/** The same facts with null wherever STATE.md says that a fact can be unknown. The things themselves stay. */
export function forget(value, table = facts['the-state'], top = true) {
  return Object.fromEntries(Object.entries(value).map(([key, v]) => { const type = table[key], link = /\(#(.+?)\)/.exec(type)?.[1];
    if (type.endsWith(', or null') && !(top && key === 'landing')) return [key, null];
    return [key, !link || v === null ? v : Array.isArray(v) ? v.map((x) => forget(x, facts[link], false)) : forget(v, facts[link], false)]; }));
}
/** Twice as much work: every open task, agent and project a second time, with a name of its own. */
export function twice({ state, flows, finished }) {
  const again = (id) => (id === null ? null : `${id}b`);
  const tasks = state.tasks.map((t) => ({ ...t, id: again(t.id), key: again(t.key), agent: again(t.agent) }));
  const agents = state.agents.map((a) => ({ ...a, id: again(a.id), run: again(a.run), task: again(a.task) }));
  const landing = state.landing && { ...state.landing, tasks: [...state.landing.tasks, ...state.landing.tasks.map(again)] };
  const stations = state.stations.map((s) => (s.key === 'done' || s.count === null ? s
    : { ...s, count: s.count * 2, tasks: [...s.tasks, ...s.tasks.map(again)], agents: [...s.agents, ...s.agents.map(again)] }));
  const others = [...state.others, ...state.others.map((p) => ({ ...p, key: again(p.key), name: again(p.name) }))];
  return { state: { ...state, tasks: [...state.tasks, ...tasks], agents: [...state.agents, ...agents], landing, stations, others }, flows, finished };
}
/** The two of these places that stand nearest to each other, measured in what both need: below 1 they are too near. */
export function nearest(list, need) {
  let best = { share: Infinity };
  for (let i = 0; i < list.length; i++) for (let j = 0; j < i; j++) {
    const share = list[i].at.distanceTo(list[j].at) / need(list[i], list[j]); if (share < best.share) best = { share, a: list[i].id, b: list[j].id };
  }
  return best;
}
