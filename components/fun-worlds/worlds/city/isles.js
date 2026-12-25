// isles.js: the other projects of the person. Each one is a small island far away, with more houses the more it has finished. It keeps its place for as
// long as it is there, whoever comes and goes; from the thirteenth on they share one island, on which every project has a house of its own.
import { slab } from './ground.js';
import { LAND } from './map.js';
import { cells, keep } from './places.js';

const WALLS = ['#7f6be6', '#5f7fe0', '#a468d8'], A = {}, B = {}, SHARED = [-9, -6, 9, 6];
const LIGHTS = 24; // shortcut: one light for each agent, and no more than this; an island with more agents only looks very busy

export class Isles {
  constructor(kit, { parts, plan, solid }) {
    Object.assign(this, { kit, parts, plan, solid, scale: kit.tall ? 0.5 : 0.85, slots: new Map(), all: new Map(), shared: null });
  }
  get(key) { return this.all.get(key); }
  show(others) {
    keep(this.slots, others.map((o) => o.key));
    for (const key of this.all.keys()) if (!this.slots.has(key)) this.#drop(key);
    const rest = [];
    for (const o of others) {
      const spot = this.plan.isles[this.slots.get(o.key)], had = this.all.get(o.key);
      if (!spot) { rest.push(o); continue; }
      const look = housesOf(o.done);
      if (had?.look === look && had.mesh) { had.data = o; continue; }
      this.#drop(o.key);
      const mesh = this.#mesh(this.#isle(o), spot);
      this.all.set(o.key, { data: o, look, mesh, size: this.scale, at: { x: spot[0], y: 3, z: spot[1] }, thing: thingOf(o, spot, 7 * this.scale) });
    }
    this.#together(rest);
  }
  #drop(key) {
    const isle = this.all.get(key); this.all.delete(key);
    if (isle?.mesh) { this.kit.drop(isle.mesh); this.kit.scene.remove(isle.mesh); }
  }
  #mesh(list, [x, z]) {
    const { kit } = this, mesh = new kit.THREE.Mesh(this.parts.melt(list), this.solid);
    mesh.position.set(x, 0, z); mesh.scale.setScalar(this.scale); mesh.frustumCulled = false; mesh.layers.enable(1); kit.scene.add(mesh); return mesh;
  }
  #ground(box) {
    const own = (glow) => ({ aSkin: [glow, 0], aFrom: [-1, 0, 0] }), rim = [box[0] - 0.3, box[1] - 0.3, box[2] + 0.3, box[3] + 0.3];
    return [{ shape: slab(this.kit, box), colour: '#5c5190', own: own(0) },
      { shape: slab(this.kit, rim, LAND - 0.26, 0.14), colour: '#36c9ff', own: own(0.6) }];
  }
  /** As many houses as fit its finished work. Nobody knows how much that is: one long hall without a window. */
  #isle(o) {
    const { parts } = this, dice = this.kit.dice(Math.floor(this.kit.hash(o.key) * 1e6)), list = this.#ground([-9, -5, 9, 5]), n = housesOf(o.done);
    if (n === null) list.push(parts.make('box', [0, LAND, 0], [12, 2.2, 4], '#4a4076'), parts.make('gable', [0, LAND + 2.2, 0], [12.4, 1.4, 4.4], '#5c5190'));
    for (let i = 0; i < n; i++) {
      const h = 1.6 + dice() * 5, x = -7 + (i % 7) * 2.2, z = -2.6 + Math.floor(i / 7) * 3.4;
      list.push(parts.make('box', [x, LAND, z], [1.6, h, 1.6], WALLS[i % 3]));
      for (let f = 0; f < Math.floor(h / 0.8); f++) list.push(parts.make('box', [x, LAND + 0.3 + f * 0.8, z], [1.3, 0.3, 1.64], 'gold', { glow: 0.85 }));
    }
    return list;
  }
  /** More projects than there are islands: one island says how many more there are, with one house for each. */
  #together(rest) {
    const look = rest.map((o) => `${o.key} ${o.done === null}`).join('\n'), { parts, plan, scale } = this, [x, z] = plan.rest;
    if (this.shared && this.shared.look !== look) { this.kit.drop(this.shared.mesh); this.kit.scene.remove(this.shared.mesh); this.shared = null; }
    if (!rest.length) return;
    const room = cells(rest.length, SHARED, 4), size = room.size, spots = rest.map((o, i) => room.at(i)), box = SHARED;
    this.shared ??= { look, mesh: this.#mesh([...this.#ground([box[0] - 1, box[1] - 1, box[2] + 1, box[3] + 1]), ...rest.flatMap((o, i) => {
      const [hx, hz] = spots[i], wall = o.done === null ? '#4a4076' : WALLS[i % 3];
      const list = [parts.make('box', [hx, LAND, hz], [size * 0.5, 2.4, size * 0.5], wall)];
      if (o.done) list.push(parts.make('box', [hx, LAND + 1.2, hz], [size * 0.4, 0.5, size * 0.52], 'gold', { glow: 0.85 }));
      return list;
    })], plan.rest) };
    this.shared.thing = { id: 'extra:projects', at: { x, y: 4, z }, size: 5 * scale, side: 'above', label: true, rank: 300,
      words: { head: `${rest.length} more projects`, text: 'They share one island' } };
    rest.forEach((o, i) => {
      const spot = [x + spots[i][0] * scale, z + spots[i][1] * scale];
      const thing = { ...thingOf(o, spot, size * 0.4 * scale), label: false };
      this.all.set(o.key, { data: o, size: (scale * size) / 9, at: { x: spot[0], y: 2, z: spot[1] }, thing });
    });
  }
  frame(t) {
    const { ink, lights } = this.kit;
    for (const { data: o, at, size } of this.all.values()) {
      for (let i = 0; i < Math.min(o.agents, LIGHTS); i++) {
        const a = t * 0.5 + i * 2.1;
        A.x = at.x + Math.cos(a) * 7 * size; A.y = 6 + (i % 8) * 0.6 + Math.floor(i / 8) * 0.2; A.z = at.z + Math.sin(a) * 4 * size;
        lights.glow(A, 1.7 * size, ink.magenta, 0.9);
      }
      A.x = at.x - 15 * size; B.x = at.x - 7 * size; A.y = B.y = 1.4; A.z = at.z + 6 * size; B.z = at.z + 2.4 * size;
      if (o.landing) lights.beam(A, B, 0.3, 0.3, ink.mint, 0.8, 'line');
      A.x = B.x = at.x; A.z = B.z = at.z; A.y = 5; B.y = 26;
      if (o.stopped || o.failed) { lights.beam(A, B, 0.7, 0.2, ink.red, 0.95, 'pillar'); lights.glow(A, 7 * size, ink.red, 0.9, 'call'); }
      if (o.needsYou) { A.x += 5 * size; lights.glow(A, 7 * size, ink.amber, 0.9, 'call'); lights.glow(A, 2.4, ink.amber, 0.9); }
    }
  }
  things(out) {
    for (const isle of this.all.values()) out.push(isle.thing);
    if (this.shared) out.push(this.shared.thing);
  }
}
/** How many houses stand for so much finished work; null when nobody knows. */
const housesOf = (done) => (done === null || done === undefined ? null : Math.min(14, Math.round(Math.sqrt(done) * 0.9)));
const thingOf = (o, [x, z], size) => ({ id: `project:${o.key}`, at: { x, y: 3, z }, size, side: 'above' });
