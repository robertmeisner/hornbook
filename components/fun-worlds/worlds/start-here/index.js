// Start here: the smallest world that shows every fact. Copy this folder, give it another name and change what you like.
// WORLD.md explains every call, STATE.md every fact. In the order in which things happen: build once, hear the facts, draw.
import * as THREE from 'three';

const KEYS = ['idea', 'refine', 'ready', 'build', 'review', 'waiting', 'landing', 'accept', 'done', 'version'];
const WAYS = ['idea>refine', 'refine>ready', 'idea>ready', 'ready>build', 'build>review', 'review>waiting', 'build>waiting', 'waiting>landing',
  'landing>accept', 'accept>done', 'done>version', 'review>build', 'landing>waiting', 'build>ready'];
const TONE = { plain: 'pale', good: 'mint', warn: 'amber', bad: 'red' };       // the colour of a moment
const STONES = 24, MOST_DONE = 3000;

class StartHere {
  limits = { el: [0.2, 1.4], dist: [8, 140] };                                 // how far a hand may move the eye: never under the ground
  constructor({ scene, kit, tall, finished }) {
    Object.assign(this, { kit, tall, finished, lit: new Set(), state: null });
    // The places. A wide window gets one bow from left to right, a phone two columns from the bottom to the top.
    const spot = (i) => (tall ? new THREE.Vector3((Math.floor((i + 1) / 2) % 2 ? 1 : -1) * 4.2, 0, 16 - Math.floor(i / 2) * 7.5)
      : new THREE.Vector3((i - 4.5) * 5.4, 0, ((i - 4.5) / 4.5) ** 2 * 8 + (i % 2 ? 1.2 : -1.2)));
    this.spots = Object.fromEntries(KEYS.map((key, i) => [key, spot(i)]));
    this.fronts = Object.fromEntries(KEYS.map((key) => [key, this.spots[key].clone().add(new THREE.Vector3(0, 0, 2.6))]));   // here a station has its label
    this.field = tall ? new THREE.Vector3(0, 0, -23) : new THREE.Vector3(9, 0, -12);          // the finished work
    this.needs = tall ? new THREE.Vector3(5, 0.5, 23) : new THREE.Vector3(0, 0.5, 9);          // what waits for the person
    this.other = (i) => (tall ? { x: -6 + i * 4, y: 0.6, z: 23 } : { x: 9 + i * 4, y: 0.6, z: 11 });
    // The light and the ground. What is in the scene is cleaned up by the stage.
    this.sun = new THREE.DirectionalLight('#fff', 1.6); this.sun.position.set(-8, 20, 12);
    scene.add(this.sun, new THREE.HemisphereLight('#fff', '#8877bb', 1.5));
    kit.screen('void main() { gl_FragColor = vec4(mix(uBg, uVio, (.05 + .1 * uWork) * (1. + vAt.y)), 1.); }');
    const solid = () => kit.own(new THREE.MeshStandardMaterial({ roughness: 0.6 })), crowd = (shape, most) => kit.crowd(shape, solid(), most, { colour: true });
    this.plates = crowd(new THREE.CylinderGeometry(2.5, 2.6, 0.3, 40), 10); this.cubes = crowd(new THREE.BoxGeometry(0.75, 0.75, 0.75), 600);
    this.people = crowd(new THREE.IcosahedronGeometry(0.5, 2), 200); this.stones = crowd(new THREE.BoxGeometry(0.34, 0.5, 0.34), STONES);
    this.dots = crowd(new THREE.SphereGeometry(0.16, 8, 6), MOST_DONE); this.domes = crowd(new THREE.SphereGeometry(1, 20, 10), 40);
    // The ways between the stations: a bow over the ground, lower and nearer to you when it leads back.
    this.paths = Object.fromEntries(WAYS.map((way) => {
      const [from, to] = way.split('>').map((key) => this.spots[key]), back = KEYS.indexOf(way.split('>')[1]) < KEYS.indexOf(way.split('>')[0]);
      const middle = from.clone().lerp(to, 0.5); middle.y = back ? 0.8 : 1 + from.distanceTo(to) * 0.18; middle.z += back ? 4 : -1.5;
      return [way, kit.path([from, middle, to])];
    }));
    this.streams = kit.streams(this.paths, { width: 0.06, base: 0.35 });
    // Tasks stand on the plate of their station, nine in a layer, so many of them become a pile. Agents float in rows before it.
    this.tasks = kit.cast({ way: (actor, from, to) => this.paths[`${from}>${to}`] ?? null,
      exit: (actor) => (finished.get(actor.data.key) ? kit.path([actor.at, this.field]) : null),
      place: (task, out) => { const i = Math.max(0, this.order.get(task.key) ?? 0), s = this.spots[task.station];
        out.x = s.x + (i % 3 - 1) * 1.1; out.y = 0.55 + Math.floor(i / 9) * 0.85; out.z = s.z - 0.9 + (Math.floor(i / 3) % 3 - 1) * 1.1; } });
    this.agents = kit.cast({ seconds: 1.2, place: (agent, out) => { const i = Math.max(0, this.order.get(agent.id) ?? 0), s = this.spots[agent.station];
      out.x = s.x + (i % 4 - 1.5) * 1.25; out.y = 1.4 + Math.floor(i / 4) * 1.3; out.z = s.z + 2.4; } });
    this.places = new Float32Array(MOST_DONE * 3); const golden = Math.PI * (3 - Math.sqrt(5));  // finished tasks lie like the seeds of a sunflower
    for (let i = 0; i < MOST_DONE; i++) this.places.set([this.field.x + Math.cos(i * golden) * Math.sqrt(i) * 0.42, 0.1,
      this.field.z + Math.sin(i * golden) * Math.sqrt(i) * (tall ? 0.42 : 0.3)], i * 3);
  }

  // ----- the facts -----
  show(state, { flows, moments, instant }) {
    this.state = state; this.order = new Map(state.stations.flatMap((s) => [...s.tasks.map((key, i) => [key, i]), ...s.agents.map((id, i) => [id, i])]));
    this.tasks.sync(state.tasks, instant); this.agents.sync(state.agents, instant); this.streams.set(flows, instant); this.fill();
    for (const m of moments) {                                                 // one small show each, where it happened
      const at = this.spots[m.place?.slice(8)] ?? this.needs, colour = this.kit.ink[TONE[m.tone]];
      this.kit.lights.stamp(at, m.tone === 'plain' ? 2.5 : 4, colour); if (m.tone === 'good') this.kit.sparks.burst(at, colour, 18, 4, { up: 2 });
    }
  }
  finished(ids) { this.lit = new Set(ids ?? []); this.fill(); }
  fill() {                                                                     // the finished work changes seldom, so it is put down only when it does
    const { list } = this.finished, { ink } = this.kit; this.dots.begin();
    for (let i = 0; i < Math.min(this.state?.done.count ?? 0, MOST_DONE); i++) { const lit = this.lit.has(list[i]?.id);
      this.dots.add({ x: this.places[i * 3], y: 0.1, z: this.places[i * 3 + 2] }, lit ? 2 : 1, null, lit ? ink.gold : ink.mint); }
    this.dots.end();
  }

  // ----- one picture -----
  frame(dt, t) {
    const { kit, state } = this, { ink, lights } = kit, { landing } = state; this.sun.intensity = 1.2 + kit.work;
    this.tasks.frame(dt, kit.pace); this.agents.frame(dt, kit.pace); this.streams.frame(dt);
    const crowds = [this.plates, this.cubes, this.people, this.stones, this.domes]; for (const crowd of crowds) crowd.begin();
    for (const key of KEYS) this.plates.add(this.spots[key], kit.marked(`station:${key}`) ? 1.08 : 1, null, ink.station(key));
    for (const a of this.tasks) this.cubes.add(a.at, a.show * (kit.marked(a.id) ? 1.3 : 1), null, ink.priority(a.data.priority));
    for (const a of this.agents) {
      const { life, stopped } = a.data, colour = ink.agent(a.data), task = this.tasks.get(`task:${a.data.task}`);
      const bob = stopped ? 0 : Math.sin(t * 2 + a.seed * 6) * 0.12;            // it floats while it works; t stands still in reduced motion
      this.people.add({ x: a.at.x, y: a.at.y + bob, z: a.at.z }, a.show * (kit.marked(a.id) ? 1.3 : 1), null, colour);
      if (stopped) this.alarm(a.at, ink.red); else lights.glow(a.at, 1.3, colour, a.show * (0.2 + 0.6 * (life ?? 0.3)));
      if (task && !stopped) lights.beam(a.at, task.at, 0.05, 0.05, colour, 0.5 * a.show, 'line');
    }
    if (landing) for (let i = 0; i < STONES; i++) {                            // a ring of stones: as many are mint as the check has passed
      const turn = i / STONES * kit.TAU, s = this.spots.landing, passed = i < (landing.share ?? 0) * STONES;
      this.stones.add({ x: s.x + Math.sin(turn) * 2.9, y: 0.3, z: s.z - Math.cos(turn) * 2.9 }, 1, [0, -turn, 0],
        landing.failed.length ? ink.red : passed ? ink.mint : ink.violet);
    }
    if (landing?.failed.length) this.alarm({ ...this.spots.landing, y: 3 }, ink.red);
    if (state.project.needsYou) lights.glow(this.needs, 2.4, ink.amber, 1, 'call');
    state.others.slice(0, 40).forEach((p, i) => { this.domes.add(this.other(i), kit.marked(`project:${p.key}`) ? 1 : 0.8, null, ink.violet);
      if (p.failed + p.stopped || p.needsYou) lights.glow({ ...this.other(i), y: 1.9 }, 0.4, p.failed + p.stopped ? ink.red : ink.amber, 1, 'spot'); });
    for (const crowd of crowds) crowd.end();
  }
  alarm(at, colour) {                                                          // seen first: a pillar of light and rings that call
    this.kit.lights.glow(at, 3, colour, 1, 'call'); this.kit.lights.beam(at, { x: at.x, y: at.y + 9, z: at.z }, 0.7, 0.3, colour, 1.2, 'pillar');
  }

  // ----- what can be pointed at, and where to look from -----
  things() {
    const { state, spots, fronts } = this;
    const out = KEYS.map((key) => ({ id: `station:${key}`, at: spots[key], size: 2.5, anchor: fronts[key], side: 'below' }));
    for (const a of this.tasks) if (!a.leaving) out.push({ id: a.id, at: a.at, size: 0.5 });
    for (const a of this.agents) if (!a.leaving) out.push({ id: a.id, at: a.at, size: 0.55, side: 'above' });
    if (state.landing) out.push({ id: 'landing', at: spots.landing, size: 3.1, side: 'above' });
    if (state.project.needsYou) out.push({ id: 'needs', at: this.needs, size: 1.2 });
    state.others.forEach((p, i) => out.push({ id: `project:${p.key}`, at: this.other(i), size: 0.8 }));
    return out.concat(this.streams.things());
  }
  finishedAt() { return { places: this.places, count: Math.min(this.state.done.listed, MOST_DONE), size: 0.2 }; }
  view(id) {                                                                   // null is the first sight: everything is in it
    if (id !== null) return null; const holds = Object.values(this.spots).map((s) => [s.x, 1, s.z, 2.8]);
    return { az: 0, el: this.tall ? 0.95 : 0.62, holds: [...holds, [this.field.x, 0, this.field.z, 3], [this.needs.x, 0, this.needs.z, 1.5]], room: 1.03 };
  }
}

export default {
  legend: [{ sign: '■', means: 'A cube is an open task, its colour how urgent it is.' }, { sign: '●', means: 'A ball is an agent at work, tied to its task.' },
    { sign: '▮', means: 'The ring of stones is a landing: it turns mint while checks pass.' }, { sign: '·', means: 'A dot is a finished task.' },
    { sign: '!', means: 'Red light stands over a failure, amber rings over what waits for you.' }],
  create: (given) => new StartHere(given),
};
