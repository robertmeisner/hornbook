// aside.js: exploring the finished work. Whatever somebody picked must be seen: the eye looks for a good side, and houses that stand between it and a
// picked window or tower sink into the ground until nobody looks any more. sightline.js does the reckoning.
import { houseOf, windowAt } from './calendar.js';
import { LAND } from './map.js';
import { bestView, cuts, inTheWay } from './sightline.js';

export const SINK = 20; // how deep a house goes, as in shade.js
const FEW = 6, // so many picked windows are each made visible; more of them only as whole towers
  TOWERS = 8,
  NEAR = 62, // from farther away the city stays as it is
  AGAIN = 0.12,
  ROOF = 1.3;

export class Aside {
  /** tree: the box of the tree on the quay, which can sink as the houses do; fixed: boxes that never make way. */
  constructor(kit, skyline, sink, { tree, fixed = [] }) {
    Object.assign(this, { kit, skyline, sink, tree, fixed, goals: [], own: new Set(), down: new Set(), again: 0, poses: new Map(), shown: null, picked: null });
    this.renew();
  }
  /** The city was built anew. */
  renew() {
    const { city } = this.skyline;
    this.city = city;
    this.poses.clear();
    this.shown = null;
    this.boxes = city.houses.map((h) => this.#box(h));
    this.boxes.push(this.tree);
  }
  #box(h) {
    const { city } = this,
      x = city.x + h.x,
      z = city.z + h.z,
      floors = h.now ? h.done : h.count ? h.floors : 0;
    return { x0: x - h.wide / 2, x1: x + h.wide / 2, z0: z - h.deep / 2, z1: z + h.deep / 2, top: LAND + 0.35 + floors * h.high + ROOF };
  }
  #window(n) {
    const p = windowAt(this.city, n, {});
    return p && { ...p, r: 0.3 };
  }
  #tower(i) {
    const b = this.boxes[i],
      x = (b.x0 + b.x1) / 2,
      z = b.z1;
    return [1.6, b.top].map((y) => ({ x, y: Math.max(1.6, y), z, r: 1.3 }));
  }
  #housesOf(numbers) {
    return new Set(numbers.map((n) => this.city.houses.indexOf(houseOf(this.city, n))).filter((i) => i >= 0));
  }
  #numberOf(id) {
    const f = id?.startsWith('task:') ? this.kit.finished.get(id.slice(5)) : null;
    return f ? f.n : 0;
  }
  /** What must be seen now: the chosen finished task, else what is lit. */
  #look() {
    const { kit } = this,
      one = this.#numberOf(kit.chosen);
    if (this.shown === `${kit.chosen}` && this.lit === this.picked) return;
    this.shown = `${kit.chosen}`;
    this.lit = this.picked;
    const lit = one ? [one] : kit.chosen && !kit.chosen.startsWith('day:') ? [] : (this.picked ?? []);
    this.own = this.#housesOf(lit);
    if (lit.length <= FEW) this.goals = lit.map((n) => this.#window(n)).filter(Boolean);
    else this.goals = this.own.size <= TOWERS ? [...this.own].flatMap((i) => this.#tower(i)) : [];
  }
  /** Is somebody looking at finished work? */
  get on() {
    return this.goals.length > 0;
  }
  pick(ids) {
    this.picked = ids?.map((id) => this.#numberOf(id)).filter(Boolean) ?? null;
  }
  frame(dt, eye) {
    const { kit } = this;
    this.#look();
    this.again -= dt;
    if (this.again < 0) {
      this.again = AGAIN;
      this.down.clear();
      for (const g of this.goals)
        if (Math.hypot(eye.x - g.x, eye.y - g.y, eye.z - g.z) < NEAR) for (const i of inTheWay(this.boxes, eye, g, this.own)) this.down.add(i);
    }
    this.boxes.forEach((b, i) => {
      const goal = this.down.has(i) ? 1 : 0;
      this.sink[i + 1] = kit.still ? goal : kit.near(this.sink[i + 1], goal, 5, dt);
    });
  }
  /** How far today's tower has sunk, for the crane on it. */
  get today() {
    return this.sink[this.city.current.house];
  }

  /** How far the tree has sunk: it has the number after the last house. */
  get treeDown() {
    return this.sink[this.boxes.length];
  }

  /** Where to look at the window of finished task number n from. */
  window(n, dist) {
    return this.#pose(`${n} ${dist}`, () => {
      const at = this.#window(n);
      if (!at) return null;
      const face = this.city.sides[n - 1] ? Math.PI / 2 : 0;
      return { at, dist, ...this.#best({ at, face, dist, own: this.#housesOf([n]) }) };
    });
  }
  /** Where to look at the tower of a day from, or at the few old houses that a day of long ago shares with others. */
  day(from, count) {
    return this.#pose(`${from}+${count}`, () => {
      const own = this.#housesOf([from + 1, from + count]);
      if (!own.size) return null;
      const [a, b] = [Math.min(...own), Math.max(...own)];
      for (let i = a; i <= b; i++) own.add(i);
      const goals = [...own].flatMap((i) => this.#tower(i)),
        at = { x: 0, y: 0, z: 0 };
      for (const g of goals) for (const c of ['x', 'y', 'z']) at[c] += g[c] / goals.length;
      const best = this.#best({ at, goals, own, face: 0, dist: 20, turns: [0.5, 0.36, 0.7, 0.9], rises: [0.55, 0.66, 0.8] });
      return { ...best, holds: goals.map((g) => [g.x, g.y, g.z, 2.2]), room: 1.45 };
    });
  }
  #best(wish) {
    const { az, el } = bestView({ boxes: this.boxes, fixed: this.fixed, ...wish });
    return { az, el };
  }
  #pose(key, make) {
    if (!this.poses.has(key)) this.poses.set(key, make());
    const p = this.poses.get(key);
    return p && { ...p, ...(p.at && { at: [p.at.x, p.at.y, p.at.z] }) };
  }
  /** Is a window behind a house, or on the far side of its own? */
  hides(place, eye) {
    return this.boxes.some((b, i) => {
      if (this.sink[i + 1] > 0.6) return false;
      const x = (place.x - (b.x0 + b.x1) / 2) / (b.x1 - b.x0),
        z = (place.z - (b.z0 + b.z1) / 2) / (b.z1 - b.z0);
      // its own house: windows are only on the front and on the right side
      if (Math.max(Math.abs(x), Math.abs(z)) < 0.53 && place.y < b.top) return x > z ? eye.x < place.x : eye.z < place.z;
      return cuts(place, eye, { ...b, top: b.top - ROOF });
    });
  }
}
