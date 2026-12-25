// Lantern pond, a small world made with docs/guide/ui-fun-worlds.md: ten leaves float in a bow on a dark pond, lanterns are tasks, fireflies are agents.
import * as THREE from 'three';
import { TAU } from '../../stage/kit/ease.js';

const KEYS = ['idea', 'refine', 'ready', 'build', 'review', 'waiting', 'landing', 'accept', 'done', 'version'];
const WAYS = ['idea>refine', 'refine>ready', 'idea>ready', 'ready>build', 'build>review', 'review>waiting', 'build>waiting', 'waiting>landing',
  'landing>accept', 'accept>done', 'done>version', 'review>build', 'landing>waiting', 'build>ready'];
const TURN = 2.39996;                                               // each next thing a golden angle on: they lie close and none covers another

class Pond {
  constructor({ scene, kit, finished, tall }) {
    this.kit = kit; this.book = finished;
    const spot = (i) => {
      const a = Math.PI * (0.05 + 0.1 * i);
      return tall ? [Math.sin(i * 1.6) * 4, 0, 16 - i * 3.6] : [-Math.cos(a) * 21, 0, 7 - Math.sin(a) * 13];
    };
    this.spots = Object.fromEntries(KEYS.map((key, i) => [key, new THREE.Vector3(...spot(i))]));
    this.leaves = KEYS.map((key) => ({ id: `station:${key}`, at: this.spots[key], size: 1.9, side: 'below' }));
    const moon = new THREE.DirectionalLight('#ffffff', 1.8); moon.position.set(-5, 10, 4);
    scene.add(moon, new THREE.HemisphereLight('#ffffff', '#3a4a9a', 2.2));
    kit.screen('void main() { gl_FragColor = vec4(mix(uBg, uCya, .09 - .09 * vAt.y), 1.); }');
    const crowd = (shape, most) => kit.crowd(shape, new THREE.MeshStandardMaterial({ roughness: 0.6 }), most, { colour: true });
    const most = finished.list.length + 300;
    this.pads = crowd(new THREE.CylinderGeometry(1, 0.92, 0.14, 24, 1, false, 0.25, TAU - 0.5), 40);         // a leaf has a cut
    this.lanterns = crowd(new THREE.CylinderGeometry(0.42, 0.3, 0.9, 8), 1200);
    this.flies = crowd(new THREE.SphereGeometry(0.34, 10, 8), 100);
    this.pearls = crowd(new THREE.SphereGeometry(0.09, 6, 5), most);
    this.lamps = kit.lamps(); this.places = new Float32Array(most * 3);
    for (let i = 0; i < most; i++) {                                // finished tasks: a flat shell of pearls behind their leaf, the first in the middle
      const r = 0.1 * Math.sqrt(i), { x, z } = this.spots.done;
      this.places.set([x + Math.cos(i * TURN) * r, 0.25 + 0.12 * r, z + Math.sin(i * TURN) * r], i * 3);
    }
    const paths = Object.fromEntries(WAYS.map((way) => [way, this.#way(...way.split('>'))]));
    const colour = (way) => (this.#back(...way.split('>')) ? kit.ink.amber : kit.ink.station(way.split('>')[1]));
    this.streams = kit.streams(paths, { colour });
    this.tasks = kit.cast({ place: (task, out) => this.#seat(task, out), way: (actor, from, to) => paths[`${from}>${to}`] ?? null });
    this.agents = kit.cast({ stop: (agent) => agent.task ?? agent.id, place: (agent, out, actor) => {
      const under = this.#under(agent), a = (this.turns.get(agent.id) ?? 0) + (agent.stopped ? 0 : kit.t * 0.8);
      out.x = under.x + Math.cos(a) * 0.8; out.z = under.z + Math.sin(a) * 0.8;
      out.y = under.y + 1.4 + (agent.stopped ? 0 : Math.sin(kit.t + actor.seed * TAU) * 0.15);
    } });
  }
  #back(from, to) { return KEYS.indexOf(to) < KEYS.indexOf(from); }
  #way(from, to) {                                                  // forward low over the water, back in a high bow on the near side
    const a = this.spots[from], b = this.spots[to], [y, z] = this.#back(from, to) ? [2.8, 2.4] : [0.9, -0.8];
    return this.kit.path([[a.x, 0.1, a.z], [(a.x + b.x) / 2, y, (a.z + b.z) / 2 + z], [b.x, 0.1, b.z]]);
  }
  #under(agent) { return this.tasks.get(`task:${agent.task}`)?.at ?? this.spots.version; }
  #seat(task, out) {
    const { slot, size } = this.seats.get(task.id) ?? { slot: 0, size: 0.8 }, at = this.spots[task.station], r = 0.95 * size * Math.sqrt(slot);
    out.x = at.x + Math.cos(slot * TURN) * r; out.y = 0.07 + size * 0.45; out.z = at.z + Math.sin(slot * TURN) * r;
  }
  #call(at, colour) {
    this.kit.lights.glow(at, 2.4, colour, 1, 'call'); this.kit.lights.beam(at, { ...at, y: at.y + 7 }, 0.2, 0.05, colour, 0.8, 'pillar');
  }

  show(state, { flows, moments, instant }) {
    this.state = state; this.seats = new Map(); this.turns = new Map();
    for (const { tasks } of state.stations) {
      const size = Math.min(0.8, 2.8 / Math.sqrt(tasks.length)); tasks.forEach((key, slot) => this.seats.set(`task:${key}`, { slot, size }));
    }
    for (const agent of state.agents) {
      const same = state.agents.filter((b) => b.task === agent.task); this.turns.set(agent.id, same.indexOf(agent) / same.length * TAU);
    }
    this.tasks.sync(state.tasks, instant); this.agents.sync(state.agents, instant); this.streams.set(flows, instant);
    this.more = state.others.map((p, i) => ({ id: `project:${p.key}`, at: { x: i * 7 - 7, y: 5, z: -26 }, size: 1.4, project: p }));
    if (state.landing) this.more.push({ id: 'landing', at: this.spots.landing, size: 2.2, side: 'above' });
    if (state.project.needsYou) this.more.push({ id: 'needs', at: { x: 0, y: 1, z: this.spots.build.z + 10 }, size: 0.8 });
    for (const m of moments) {
      const at = this.#where(m.target) ?? this.#where(m.place), { ink } = this.kit; if (!at) continue;
      this.kit.lights.stamp(at, m.nth === 1 ? 2.8 : 1.1, { good: ink.mint, warn: ink.amber, bad: ink.red }[m.tone] ?? ink.pale);
      if (m.kind === 'landed' && m.nth === 1) this.kit.sparks.burst(at, ink.gold, 24, 3);
    }
  }
  #where(id) { return (this.tasks.get(id) ?? this.agents.get(id) ?? [...this.more, ...this.leaves].find((t) => t.id === id))?.at; }

  frame(dt) {
    const { kit, state, pads, lanterns, flies, pearls, places } = this, { ink, lights } = kit, crowds = [pads, lanterns, flies, pearls];
    for (const c of crowds) c.begin();
    for (const part of [this.tasks, this.agents]) part.frame(dt, kit.pace);
    this.streams.frame(dt); this.lamps.frame(dt);
    const big = (a) => a.show * (kit.marked(a.id) ? 1.3 : 1);
    KEYS.forEach((key, i) => pads.add(this.spots[key], kit.marked(`station:${key}`) ? 2.1 : 1.9, [0, i * 1.3, 0], ink.station(key)));
    for (const a of this.tasks) lanterns.add(a.at, (this.seats.get(a.id)?.size ?? 0.5) * big(a), [0, a.seed, 0], ink.priority(a.data.priority));
    for (const a of this.agents) {
      const colour = ink.agent(a.data); flies.add(a.at, big(a), null, colour); lights.glow(a.at, 1.7, colour, 0.7 * (a.data.life ?? 0.5));
      if (a.data.stopped) this.#call(a.at, ink.red);
    }
    if (state.landing) {                                            // a reed that grows with the test files that have passed
      const { x, z } = this.spots.landing, failed = state.landing.failed.length > 0, high = 0.3 + 4 * (state.landing.share ?? 0.5);
      lanterns.add({ x, y: high / 2, z: z - 1 }, [0.5, high / 0.9, 0.5], null, failed ? ink.red : ink.mint); if (failed) this.#call({ x, y: 1, z }, ink.red);
    }
    for (const { id, at, project: p } of this.more) {
      if (id === 'needs') { lanterns.add(at, 1.2, [0, kit.t, 0], ink.amber); this.#call(at, ink.amber); }
      if (p) { pads.add(at, 1.4, null, p.failed + p.stopped ? ink.red : p.needsYou ? ink.amber : ink.violet); lights.glow(at, 2, ink.pale, p.agents / 5); }
    }
    const lit = this.lamps.uniforms.uLit.value, on = this.lamps.attribute.array;
    for (let i = 0; i < state.done.listed; i++) {
      const [x, y, z] = places.subarray(i * 3); pearls.add({ x, y, z }, 1 + lit * (on[i] ? 2 : -0.5), null, on[i] && lit > 0.1 ? ink.gold : ink.pale);
    }
    for (const c of crowds) c.end();
  }

  things() {
    const own = (cast, size) => [...cast].filter((a) => !a.leaving).map((a) => (a.thing ??= { id: a.id, at: a.at, size }));
    const agents = own(this.agents, 0.6); for (const a of this.agents) if (a.thing) a.thing.anchor = this.#under(a.data);
    const leaves = this.leaves.filter((s) => !this.state.landing || s.id !== 'station:landing');
    return [...leaves, ...this.more, ...agents, ...own(this.tasks, 0.5), ...this.streams.things()];
  }
  view(id) { return id === null ? { az: this.kit.tall ? 0.2 : 0, el: 0.6, holds: Object.values(this.spots).map((p) => [p.x, p.y, p.z, 2.4]) } : null; }
  finishedAt() { return { places: this.places, count: this.state.done.listed, size: 0.12 }; }
  finished(ids) { this.lamps.set(ids); }
  setLook() {}
}

export default {
  lens: { fov: [32, 46], near: 0.5, far: 300 },
  legend: [
    { sign: '●', means: 'A leaf is a station, a lantern on it an open task; magenta is urgent, violet medium, blue can wait.' },
    { sign: '✦', means: 'A firefly is an agent at its task. It glows while it gives signs of life, and is red when it stopped.' },
    { sign: '▮', means: 'The reed is the landing: it grows with the test files that have passed.' },
    { sign: '◦', means: 'Each pearl is a finished task, the first one in the middle.' },
  ],
  create: (given) => new Pond(given),
};
