// trees.js: the open tasks. Every task is a tree in a pot that grows from station to station: a seed, a sprout, a sapling, a tree that is put together
// tier by tier, a whole tree with a light on it, on a wagon of the train, and at last one with a bow that waits to be accepted.
import * as THREE from 'three';
import { PLAZAS, beside, heap, placeOf } from './places.js';
import { into, standAt } from './shape.js';
import { treeParts } from './tree-shapes.js';
import { facing } from './seats.js';

const MOST = 420,
  M = new THREE.Matrix4(),
  N = new THREE.Matrix4(),
  B = new THREE.Matrix4(),
  LEAF = new THREE.Color(),
  HEAP = {},
  Q = {};
const RAW = new THREE.Color('#c0a2ff'),
  WHOLE = new THREE.Color('#7fe3c2'),
  READY = new THREE.Color('#a5f0d0'),
  DEAD = new THREE.Color('#8f88a8');
const TIERS = [
  [0.42, 1],
  [0.7, 0.8],
  [0.95, 0.58],
];

export class Trees {
  constructor(kit, look, { robots, train, roads, exit }) {
    Object.assign(this, { kit, look, robots, train });
    this.homes = new Map();
    this.things = [];
    this.piles = {};
    const p = treeParts(),
      crowd = (shape, n, options) => kit.crowd(shape.build(), look.solid, n, options);
    this.part = {
      pot: crowd(p.pot, MOST, { colour: true, cast: true }),
      trunk: crowd(p.trunk, MOST),
      tier: crowd(p.tier, MOST * 3, { colour: true, cast: true }),
      tip: crowd(p.tip, MOST * 3),
      sprout: crowd(p.sprout, MOST, { colour: true }),
      seed: crowd(p.seed, MOST),
      bauble: crowd(p.bauble, MOST, { colour: true }),
      bow: crowd(p.bow, MOST),
    };
    this.all = Object.values(this.part);
    this.cast = kit.cast({
      place: (t, out) => this.#place(t, out),
      way: (actor, from, to) => {
        const end = this.#place(actor.data, {});
        return roads.way(actor, from, to, end);
      },
      exit,
      seconds: 1.9,
    });
  }
  /** Where a task belongs: beside its robot, on its wagon, or in the pile of its station. */
  #place(task, out) {
    const wagon = this.homes.get(task.id);
    if (wagon?.wagon !== undefined) return this.train.seat(wagon.wagon, out);
    const tree = task.agent && this.robots.treeOf(task.key);
    if (tree) return Object.assign(out, tree.point);
    if (!wagon) return out;
    return Object.assign(out, wagon.point);
  }
  sync(state, instant) {
    this.homes.clear();
    this.piles = {};
    const riders = state.landing?.tasks ?? [];
    for (const s of state.stations) {
      const zone = PLAZAS[s.key];
      if (!zone && s.key !== 'landing') continue;
      const waits = state.tasks.filter((t) => t.station === s.key && !(t.agent && this.robots.treeOf(t.key)));
      this.piles[s.key] = waits.length;
      if (s.key === 'landing') {
        waits.forEach((t) => this.homes.set(t.id, { wagon: Math.max(0, riders.indexOf(t.key)), size: 0.8 }));
        continue;
      }
      // where people work, what waits stands at the back; the pile grows with the number, and the pots get smaller before they leave the place
      const busy = s.agents.length > 0 && ['refine', 'build', 'review'].includes(s.key),
        r = busy ? 0.75 : zone.r * 0.88;
      waits.forEach((t, i) => {
        heap(i, waits.length, r, HEAP);
        const x = HEAP.x - (busy ? zone.wide * 0.5 + 0.35 : 0),
          z = HEAP.z - (busy ? zone.deep * 0.42 : 0);
        this.homes.set(t.id, { point: beside(zone, x, z, HEAP.up + 0.03, {}), size: 0.98 * HEAP.size * (this.kit.tall ? 1.1 : 1) });
      });
    }
    this.cast.sync(state.tasks, instant);
  }
  where(id) {
    return this.cast.get(id)?.at ?? null;
  }

  frame(dt) {
    this.cast.frame(dt, this.kit.pace);
    for (const c of this.all) c.begin();
    this.things.length = 0;
    this.left = 0; // so many open tasks have no pot any more, and without one nothing of the tree is drawn
    // a whole landing sets out at once: they share their light, or it is one white spot
    let away = 0;
    for (const a of this.cast) if (a.trip) away++;
    this.shine = 0.75 / Math.max(1, away / 3);
    for (const a of this.cast) this.#tree(a);
    for (const c of this.all) c.end();
  }
  #tree(a) {
    const { kit, look, part } = this,
      { ink } = kit,
      t = a.data,
      home = this.homes.get(a.id),
      work = t.agent ? this.robots.treeOf(t.key) : null,
      on = t.station === 'landing';
    const target = on ? 0.72 : (work?.size ?? home?.size ?? a.size ?? 0.6);
    a.size = a.size === undefined || kit.still ? target : kit.near(a.size, target, 5, kit.dt);
    const marked = kit.marked(t.id),
      size = a.size * (kit.still ? 1 : kit.spring(a.show)) * (marked ? 1.2 : 1),
      q = placeOf(a.at, Q),
      wobble = a.trip ? Math.abs(Math.sin(kit.now * 9 + a.seed * 6)) * 0.12 : 0;
    const base = standAt(a.at, facing(q.a) + a.seed * 40 - 20, size, B, wobble),
      lead = work?.lead;
    if (a.trip) kit.lights.glow(a.at, 0.75, a.leaving ? ink.mint : look.station(t.station), this.shine);
    if (marked) kit.lights.glow(a.at, 0.9 * size + 0.3, ink.pale, 0.35);
    const bare = t.station === 'refine' && work;
    if (!bare && part.pot.put(base, t.stopped ? DEAD : look.pure(ink.priority(t.priority))) < 0) {
      if (!a.leaving) this.left++;
    } else if (t.station === 'idea') part.seed.put(M.copy(base).multiply(into(N, 0, 0.05 + 0.04 * Math.sin(kit.t * 1.4 + a.seed * 9), 0, 0, 0, 0, 1)));
    else if (t.station === 'refine') {
      if (!work) part.sprout.put(M.copy(base).multiply(into(N, 0, 0.28, 0, 0, a.seed * 6, 0, 1.5)), READY);
    } else if (t.station === 'ready') this.#tiers(base, 0.3, t.stopped ? DEAD : READY, 0, t.stopped ? 0.3 : 0);
    else if (t.station === 'build') {
      const grown = lead?.steps.length ? (lead.step + 0.5) / lead.steps.length : 0.45,
        lifts = lead && !lead.stopped && !kit.still ? 0.5 + 0.5 * Math.sin(kit.t * 1.6 + a.seed * 9) : 0;
      this.#tiers(base, Math.min(0.9, 0.3 + grown * 0.8), t.stopped ? DEAD : LEAF.copy(RAW).lerp(WHOLE, grown), lifts, t.stopped ? 0.3 : 0);
    } else {
      this.#tiers(base, 1, WHOLE, 0, 0);
      if (t.station === 'accept' && !a.leaving) part.bow.put(base);
      if (t.station !== 'review')
        part.bauble.put(M.copy(base).multiply(into(N, 0, 1.56, 0, 0, 0, 0, 1)), t.station === 'accept' ? ink.mint : ink.cyan);
    }
    const thing = (a.thing ??= { id: t.id, at: new THREE.Vector3(), size: 0.3 });
    thing.at.set(0, t.station === 'idea' || t.station === 'ready' ? 0.45 : 0.75, 0).applyMatrix4(base);
    thing.size = 0.42 * size;
    if (!a.leaving) this.things.push(thing);
  }
  /** As much of a tree as has been put together: 0.3 one tier, 1 all three. lift: the next tier is held above it. */
  #tiers(base, grown, tone, lift, tilt) {
    const { part } = this,
      n = grown >= 0.95 ? 3 : grown > 0.55 ? 2 : 1,
      tree = tilt
        ? T.copy(base)
            .multiply(into(N, 0, 0.27, 0, 0, 0, tilt, 1))
            .multiply(into(N, 0, -0.27, 0, 0, 0, 0, 1))
        : base;
    part.trunk.put(M.copy(tree).multiply(into(N, 0, 0.27, 0, 0, 0, 0, 1, 0.4 + 0.5 * Math.min(1, grown * 1.6), 1)));
    for (let i = 0; i <= n && i < 3; i++) {
      const next = i === n;
      if (next && !lift) continue;
      const [y, s] = TIERS[i],
        up = next ? 0.16 + lift * 0.16 : 0;
      M.copy(tree).multiply(into(N, 0, y + up, 0, next ? 0.12 * lift : 0, i + (next ? lift : 0), 0, s));
      part.tier.put(M, tone);
      if (i === n - 1) part.tip.put(M);
    }
  }
}
const T = new THREE.Matrix4();
