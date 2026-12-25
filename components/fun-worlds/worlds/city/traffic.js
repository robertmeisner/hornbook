// traffic.js: the ways between the stations. A road is lit as strongly as it was used in the last hour, and carries one car (over water and through the air
// one lantern) for each task that took it. Nothing drives where nothing went. When the last hour is not on record as a whole, the roads are dashed.
import { archOf } from './map.js';
import { ROAD } from './shade.js';

const WIDTH = 0.62, FLOWN = new Set(['done>version']), A = {}, B = {}, D = {};
const MOST = 60; // shortcut: cars on one way; from so many on it is full, and its label says the number

export class Traffic {
  /** ends: where today's tower stands and the airship flies, for ways that nobody expected. */
  constructor(kit, { shapes, thing, paths, plan, ends }) {
    Object.assign(this, { kit, paths, plan, ends, names: Object.keys(paths), runs: new Map(), places: new Map(), dash: { value: 0 } });
    const n = this.names.length;
    this.power = new Float32Array(n); this.hot = new Float32Array(n); this.tones = this.names.map(() => new kit.THREE.Vector3());
    this.cars = kit.crowd(shapes.car, thing, 600, { colour: true, data: { aLook: 4 } }); this.cars.mesh.layers.enable(1);
    const own = { ...kit.air, uPower: { value: this.power }, uHot: { value: this.hot }, uTone: { value: this.tones }, uDash: this.dash };
    this.road = new kit.THREE.Mesh(this.#roads(), kit.solid({ v: `#define WAYS ${n}\n${ROAD.v}`, f: ROAD.f }, own,
      { transparent: true, depthWrite: false, side: kit.THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
    this.road.frustumCulled = false; this.road.renderOrder = 1; kit.scene.add(this.road);
    for (const name of this.names) this.#way(name);
  }
  #way(name) {
    const at = (i) => this.paths[name].at(i / 12, new this.kit.THREE.Vector3());
    this.places.set(name, { id: `way:${name}`, along: Array.from({ length: 13 }, (_, i) => at(i)), size: 0.35 });
    if (!this.runs.has(name)) this.runs.set(name, { count: 0, power: 0, phase: 0, show: 0, back: false });
  }
  #roads() {
    const { THREE } = this.kit, pos = [], way = [], index = [];
    this.names.forEach((name, i) => {
      if (FLOWN.has(name)) return;
      const p = this.paths[name], n = Math.max(16, Math.round(p.length * 1.5));
      for (let j = 0; j <= n; j++) for (const side of [-1, 1]) {
        p.at(j / n, A); p.ahead(j / n, D); pos.push(A.x - D.z * side * WIDTH, A.y - 0.02, A.z + D.x * side * WIDTH);
        way.push(i, (j / n) * p.length, side, 0);
        if (side > 0 && j < n) { const k = pos.length / 3 - 2; index.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
      }
    });
    const g = this.kit.own(new THREE.BufferGeometry()); g.setIndex(index);
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('aWay', new THREE.Float32BufferAttribute(way, 4)); return g;
  }
  /** Today's tower has moved, and the ends of some ways with it. */
  renew(paths, ends) {
    this.ends = ends; Object.assign(this.paths, paths);
    for (const name of this.places.keys()) {
      if (!this.names.includes(name)) this.paths[name] = this.kit.path(archOf(this.plan, ends, name)); this.#way(name);
    }
    this.kit.drop(this.road.geometry); this.road.geometry = this.#roads();
  }
  /** known: is the last hour on record as a whole? */
  set(flows, known, instant) {
    this.dash.value = known ? 0 : 1; const now = new Map(flows.map((f) => [f.id.slice(4), f]));
    for (const name of now.keys()) if (!this.places.has(name)) { this.paths[name] = this.kit.path(archOf(this.plan, this.ends, name)); this.#way(name); }
    for (const [name, r] of this.runs) {
      const f = now.get(name);
      if (!f && !this.names.includes(name)) { this.runs.delete(name); this.places.delete(name); delete this.paths[name]; continue; }
      r.count = Math.min(MOST, f?.count ?? 0); r.power = f?.strength ?? 0; r.back = Boolean(f?.back); if (instant) r.show = r.count;
    }
    if (instant) this.names.forEach((name, i) => { this.power[i] = this.runs.get(name).power; });
  }
  /** Amber only when something went back there. */
  tone(name) {
    const { ink } = this.kit, [from, to] = name.split('>');
    return this.runs.get(name).back ? ink.amber : to === 'version' ? ink.gold : from === 'landing' && to === 'accept' ? ink.mint : ink.station(to);
  }
  frame(dt) {
    const { kit, cars } = this; cars.begin();
    for (const [name, r] of this.runs) {
      const path = this.paths[name], tone = this.tone(name), i = this.names.indexOf(name), flown = i < 0 || FLOWN.has(name), marked = kit.marked(`way:${name}`);
      if (i >= 0) {
        this.power[i] = kit.near(this.power[i], r.power, 1.6, dt); this.hot[i] = kit.near(this.hot[i], marked ? 1 : 0, 8, dt);
        const c = kit.seen(tone); this.tones[i].set(c.r, c.g, c.b);
      }
      r.show = kit.near(r.show, r.count, 2.5, dt); if (!kit.still) r.phase += ((dt * (0.8 + 1.5 * r.power)) / path.length) * (flown ? 1.6 : 1);
      const room = Math.min(0.92, (0.8 * path.length) / r.count);
      for (let k = 0; k < r.count; k++) {
        const u = (k / r.count + r.phase) % 1, size = kit.smooth(u, 0, 0.06) * kit.smooth(1 - u, 0, 0.06) * Math.min(1, r.show - k + 0.6);
        if (size < 0.05) continue;
        path.at(u, A); path.ahead(u, D);
        if (flown || (name.startsWith('idea') && u < 0.22)) kit.lights.glow(A, (marked ? 1.2 : 0.8) * size, tone, 0.9);
        else this.#car(path, u, size, room, tone);
      }
    }
    cars.end();
  }
  /** A car with a short trail behind it, as on a photograph of a street at night. A and D say where it is and where it drives. */
  #car(path, u, size, room, tone) {
    const { cars } = this, { ink, lights } = this.kit;
    path.at(Math.max(0, u - 1.7 / path.length), B); A.y += 0.02; B.y += 0.12;
    cars.set('aLook', cars.add(A, size * room, [0, Math.atan2(-D.z, D.x), 0], tone), 1, 0, 0, 0);
    A.y += 0.28; B.y += 0.16; lights.beam(B, A, 0.05, 0.3, tone, 0.95 * size, 'line');
    A.x += D.x * 0.7; A.z += D.z * 0.7; lights.glow(A, 0.8, ink.pale, 0.5 * size);
  }
  things() { return [...this.places.values()]; }
}
