// seats.js: which agent stands where. A robot stands beside the tree of its task on the ground of its station; who stopped sits on the bench once its task
// lies in a pile again. Pure: agents in, places out, no three.js.
import { BENCH, PLAZAS, RAD, beside, ground, placeOf } from './places.js';

/** Several robots on one task stand around its tree: [x, z, turn]. Alone, a robot stands left of it. */
const ALONE = [-0.36, 0.05, 16],
  AROUND = [
    [-0.74, 0.1, 22],
    [0.74, 0.1, -22],
    [0.02, 0.8, 0],
    [-0.5, -0.66, 10],
    [0.5, -0.66, -10],
  ];
/** Where trees wait, robots stand beside the pile and never on the railway, and beside the rocket, not behind the workshop: how far, in radii of the place. */
const ASIDE = { idea: [0, 0.95], ready: [1.2, 0], waiting: [-1.15, 0.15], accept: [-1.2, 0], version: [0.2, 1.4] };
const ZONES = { ...PLAZAS, stopped: BENCH };
/** A robot that stopped stays where it worked; once its task lies in a pile again it sits on the bench, or nobody would find it there. */
const zoneOf = (a) => (a.stopped && (ASIDE[a.station] || !PLAZAS[a.station]) ? 'stopped' : PLAZAS[a.station] ? a.station : 'version');
/** Who works together: one place of the ground each. */
export const stopOf = (a) => `${zoneOf(a)}|${a.task ?? a.run}`;
/** People look at the one who watches from the front, wherever they stand: degrees to turn at `a` degrees around the planet. */
export const facing = (a) => (Math.abs(a) > 150 ? 0 : -a * 0.62);

export class Seats {
  constructor(tall) {
    this.tall = tall;
    this.slots = new Map();
    this.homes = new Map(); // agent id → { point, yaw, size, alone, right, zone }; one that left keeps its home until it is forgotten
    this.trees = new Map(); // task → { point, size, lead, crowd }
    this.row = null; // the ring around several that stopped: { at, size }
  }
  sync(agents) {
    this.trees.clear();
    this.row = null;
    const groups = new Map();
    for (const a of agents) {
      const key = stopOf(a);
      if (!groups.has(key)) groups.set(key, { zone: zoneOf(a), list: [] });
      groups.get(key).list.push(a);
    }
    for (const key of this.slots.keys()) if (!groups.has(key)) this.slots.delete(key);
    for (const zone of Object.keys(ZONES)) {
      const here = [...groups].filter(([, g]) => g.zone === zone);
      if (!here.length) continue;
      this.#number(here.map(([key]) => key));
      const spots = ground(
        ZONES[zone],
        Math.max(...here.map(([key]) => this.slots.get(key) + 1)),
        here.some(([, g]) => g.list.length > 1),
      );
      for (const [key, g] of here) this.#settle(g, spots[Math.min(this.slots.get(key), spots.length - 1)], ZONES[zone]);
      if (zone === 'stopped' && here.length > 1) this.#around(here.flatMap(([, g]) => g.list.map((a) => this.homes.get(a.id))));
    }
  }
  /** Everyone keeps the place it has; who is new takes the first free one. */
  #number(keys) {
    const taken = new Set(keys.map((k) => this.slots.get(k)));
    for (const key of keys) {
      if (this.slots.has(key)) continue;
      let n = 0;
      while (taken.has(n)) n++;
      taken.add(n);
      this.slots.set(key, n);
    }
  }
  /** One tree and the robots around it, on their piece of the ground. */
  #settle({ zone, list }, spot, plaza) {
    const [dx, dz] = ASIDE[zone] ?? [0, 0],
      middle = placeOf(beside(plaza, spot.x + dx * plaza.r, spot.z + dz * plaza.r)),
      size = spot.size * (this.tall ? 1.12 : 1),
      yaw = facing(middle.a),
      c = Math.cos(yaw * RAD) * size,
      s = Math.sin(yaw * RAD) * size,
      at = (x, z) => beside(middle, x * c + z * s, z * c - x * s),
      alone = list.length === 1,
      task = list[0].task;
    if (task) this.trees.set(task, { point: alone ? at(0.46, -0.06) : at(0, -0.08), size: size * 0.86, lead: list[0], crowd: list.length });
    list.forEach((a, i) => {
      const [x, z, turn] = alone ? ALONE : AROUND[i % AROUND.length];
      this.homes.set(a.id, { point: at(x, z), yaw: yaw + turn, size, alone, right: x < 0, zone });
    });
  }
  /** Several that stopped share one ring. */
  #around(homes) {
    const at = { x: 0, y: 0, z: 0 };
    for (const c of ['x', 'y', 'z']) at[c] = homes.reduce((n, h) => n + h.point[c], 0) / homes.length;
    const far = ({ point: p }) => Math.hypot(p.x - at.x, p.y - at.y, p.z - at.z);
    this.row = { at, size: 0.55 * homes[0].size + Math.max(...homes.map(far)) };
  }
}
