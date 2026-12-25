// returns.js: the ways on which tasks go back, and the ways nobody expected. A way back has a rail of its own; when somebody took it in the last hour the
// whole rail glows amber, and as many amber pearls as tasks went back run along it. A rail that nobody took stays dark. A move for which the machine has no
// rail is a line of light through the air, from the one station to the other.
import * as THREE from 'three';
import { goesBack } from './ways.js';

const PIECE = 0.7, // length of one glowing piece of rail
  A = new THREE.Vector3(),
  B = new THREE.Vector3();

export class Returns {
  constructor(kit, beads) {
    Object.assign(this, { kit, beads, ways: [], loose: [], flows: [] });
  }
  /** The rails of a new plan. placeOf(key): where a station is. */
  setPlan(plan, paths, placeOf) {
    Object.assign(this, { plan, placeOf });
    this.ways = Object.entries(plan.ways)
      .filter(([, w]) => w.back)
      .map(([name, w]) => ({ id: `way:${name}`, back: true, path: paths[name], floor: name === 'landing>waiting', count: 0, strength: 0, lit: 0 }));
    this.set(this.flows, true);
  }
  set(flows, instant) {
    this.flows = flows;
    const before = this.loose;
    this.loose = flows.map((f) => (this.plan.ways[f.id.slice(4)] ? null : (before.find((w) => w.id === f.id) ?? this.#arc(f.id)))).filter(Boolean);
    for (const w of this.#all()) {
      const f = flows.find((x) => x.id === w.id);
      w.count = Math.min(40, f?.count ?? 0);
      w.strength = f?.strength ?? 0;
      if (instant) w.lit = w.count ? 1 : 0;
    }
  }
  #all() {
    return [...this.ways, ...this.loose];
  }
  /** A way through the air for a move that has no rail, or null when one of its ends is no station. */
  #arc(id) {
    const [from, to] = id.slice(4).split('>'),
      a = this.placeOf(from),
      b = this.placeOf(to);
    if (!a || !b) return null;
    const high = Math.max(a.y, b.y) + 0.8,
      path = this.kit.path([a, [(a.x * 2 + b.x) / 3, high, Math.max(a.z, b.z) + 0.8], [(a.x + b.x * 2) / 3, high, Math.max(a.z, b.z) + 0.8], b]),
      along = Array.from({ length: 13 }, (_, i) => path.at(i / 12, new THREE.Vector3()));
    return { id, path, to, back: goesBack(from, to), lit: 0, thing: { id, along, size: 0.18 } };
  }
  /** moving: the shelves are on their way to a new height, and with them the rails above the bench. */
  frame(dt, moving) {
    const { kit, beads } = this,
      { ink, lights } = kit,
      u = kit.tall ? 0.6 : 1;
    for (const w of this.#all()) {
      w.lit = kit.near(w.lit, w.count ? 1 : 0, 3, dt);
      if (w.lit < 0.02 || (moving && !w.floor)) continue;
      const n = Math.ceil(w.path.length / PIECE),
        colour = w.back ? ink.amber : ink.station(w.to),
        glow = w.lit * (w.back ? 0.55 + 0.35 * Math.min(1, w.strength) : 0.3) * (kit.marked(w.id) ? 1.6 : 1);
      w.path.at(0, A);
      for (let i = 1; i <= n; i++) {
        w.path.at(i / n, B);
        lights.beam(A, B, 0.16 * u, 0.16 * u, colour, glow, 'line');
        A.copy(B);
      }
      kit.travellers(w.count, kit.t, 0.06 * (0.6 + w.strength), (k) => {
        w.path.at(k, A);
        const ends = Math.min(1, k * 14, (1 - k) * 14);
        beads.add(A.x, A.y + 0.07, A.z, 0.11 * u * ends, colour, 0.45);
        A.y += 0.07;
        lights.glow(A, 0.6 * u, colour, 0.95 * ends);
      });
    }
  }
  /** The rails are named with all other ways of the plan (kit.streams). */
  things(out) {
    for (const w of this.loose) out.push(w.thing);
  }
}
