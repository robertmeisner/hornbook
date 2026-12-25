// fleet.js: the open tasks. A task is one piece of paper that is folded further from station to station: a sheet, a folded sheet, a boat,
// a boat with a flag that may land, a rider on the dragon, a boat with a seal, and at the end a bird that flies to its tree. The colour of
// the hull is the urgency.
import * as THREE from 'three';
import { smooth } from '../../stage/kit/ease.js';
import { HULLS } from './boats.js';
import { HARBOURS } from './layout.js';
import { pile } from './places.js';
import { sail } from './ways.js';

const M = new THREE.Matrix4(),
  O = new THREE.Vector3(),
  Q = new THREE.Quaternion(),
  E = new THREE.Euler(),
  S = new THREE.Vector3(),
  D = {},
  SPARE_ROOM = { cols: 3, rows: 2 };
const FORMS = {
  idea: () => 'note',
  refine: () => 'tent',
  waiting: (h) => `flagged.${h}`,
  accept: (h) => `landed.${h}`,
  done: () => 'bird',
  version: () => 'bird',
};
const formOf = (task) => (FORMS[task.station] ?? ((h) => `boat.${h}`))(HULLS[task.priority] ? task.priority : 'none');

export class Fleet {
  constructor(kit, layout, { crew, dragon, treeOf }) {
    Object.assign(this, { kit, layout, crew, dragon, piles: {}, slots: new Map(), paths: new Map() });
    this.cast = kit.cast({
      place: (task, out, actor) => this.#home(task, out, actor),
      stop: (task) => (task.agent && crew.seats.has(task.agent) ? `${task.station}*` : task.station),
      arc: 2.4,
      seconds: 1.7,
      way: (actor, from, to) => this.#way(actor, from, to),
      exit: (actor) => {
        const tree = treeOf(actor.data.key);
        if (!tree) return null;
        actor.bird = true;
        const { x, y, z } = actor.at;
        return kit.path([
          [x, y, z],
          [x * 0.75 + tree[0] * 0.25, Math.max(y, tree[1]) + 2.6, z * 0.6 + tree[2] * 0.4],
          [tree[0], tree[1] + 1.2, tree[2] + 0.4],
          tree,
        ]);
      },
    });
  }
  /** Boats that go to the next harbour sail down the river; everything else goes through the air. */
  #way(actor, from, to) {
    if (from.endsWith('*') || to.endsWith('*')) return null;
    const key = `${from}>${to}`;
    if (!this.paths.has(key)) {
      const p = sail(from, to, this.layout);
      this.paths.set(key, p && this.kit.path(p));
    }
    return this.paths.get(key);
  }
  show(state, instant) {
    const here = Object.fromEntries(HARBOURS.map((k) => [k, []]));
    this.landing = state.landing?.tasks ?? [];
    for (const t of state.tasks)
      if (!(t.agent && this.crew.seats.has(t.agent)) || t.station === 'landing') (here[t.station] ?? here.idea).push(t.id);
    for (const k of HARBOURS) {
      const ids = here[k],
        p = (this.piles[k] = pile(ids.length, this.layout.at[k] ?? SPARE_ROOM));
      ids.forEach((id, i) => this.slots.set(id, { harbour: k, i, p }));
    }
    this.dragon.riders = here.landing.length;
    this.cast.sync(state.tasks, instant);
  }
  #home(task, out, actor) {
    const slot = this.slots.get(task.id),
      at = this.layout.at[task.station] ?? this.layout.at.idea;
    actor.goal = this.layout.boat;
    if (task.station === 'landing') {
      this.dragon.rider(slot?.i ?? 0, out);
      actor.goal = this.dragon.riderSize;
      return;
    }
    if (task.agent) {
      const s = this.crew.desk(task.agent, out);
      if (s) {
        actor.goal = s * 0.92;
        return;
      }
    }
    const p = slot?.p.spots[slot.i] ?? [0, 0, 0];
    out.x = at.x + p[0] * this.layout.boat * 1.32;
    out.y = 0.05 + p[1] * this.layout.boat * 1.5;
    out.z = at.z + p[2] * this.layout.boat * 1.3;
    actor.goal = this.layout.boat * (slot?.p.size ?? 1);
  }
  /** How high the pile of a station is: for the label over it. */
  height(key) {
    const p = this.piles[key];
    return p?.spots.length ? p.spots.at(-1)[1] * this.layout.boat * 1.5 + 0.7 : 0.5;
  }
  get(id) {
    return this.cast.get(id);
  }

  frame(dt, bits, foldAt) {
    const { kit, crew } = this,
      t = kit.t,
      bob = kit.still ? 0 : Math.min(1, kit.work * 1.6);
    this.cast.frame(dt, kit.pace);
    this.left = 0;
    for (const a of this.cast) {
      const task = a.data,
        moving = a.trip ? Math.sin(Math.min(1, a.trip.k) * Math.PI) : 0,
        rides = task.station === 'landing' && !a.trip && !a.leaving,
        fold = rides ? 1 : foldAt(a.at.x);
      if (rides) this.dragon.rider(this.slots.get(a.id)?.i ?? 0, a.at); // holds on, however fast it flies
      a.size = a.size === undefined ? a.goal : kit.near(a.size, a.goal ?? 0.66, 6, dt);
      const s = a.size * a.show * (task.agent ? 1 - crew.bow(task.agent) : 1) * (kit.marked(a.id) ? 1.25 : 1) * (1 + moving * 0.35);
      if (s * fold < 0.01) continue;
      const kind = a.leaving && a.bird ? 'bird' : formOf(task),
        floats = !a.trip && !task.agent && task.station !== 'landing';
      let yaw = (a.seed - 0.5) * 0.5,
        tip = floats ? Math.sin(t * 1.3 + a.seed * 20) * 0.06 * bob : 0;
      if (a.trip) {
        const was = (a.was ??= { x: a.at.x, z: a.at.z }),
          dx = a.at.x - was.x,
          dz = a.at.z - was.z;
        if (dx * dx + dz * dz > 1e-6) a.yaw = Math.atan2(-dz, dx);
        was.x = a.at.x;
        was.z = a.at.z;
        yaw = kit.mix(yaw, a.yaw ?? 0, smooth(moving, 0, 0.5));
      } else a.was = null;
      const fresh = (1 - a.show) * (a.leaving ? 0 : 1),
        y = Math.max(0.02, a.at.y + (floats ? Math.sin(t * 1.7 + a.seed * 9) * 0.03 * bob : 0) + fresh * 2.2) * fold;
      E.set(-(1 - fold) * 1.4, yaw + fresh * 3, tip);
      const flap = kind === 'bird' ? 0.4 + 0.6 * Math.abs(Math.cos(kit.now * 9)) : 1;
      Q.setFromEuler(E);
      if (rides) this.dragon.tilt(this.slots.get(a.id)?.i ?? 0, Q);
      if (!bits.put(kind, M.compose(O.set(a.at.x, y, a.at.z), Q, S.set(s, s, s * flap))) && !a.leaving) this.left++;
    }
  }
  /** Beside a chosen agent the boats behind it keep their numbers to themselves, until somebody points at them. */
  things(out) {
    const alone = this.kit.chosen?.startsWith('agent:') ? false : undefined;
    for (const a of this.cast)
      if (!a.leaving) {
        const t = (a.thing ??= { id: a.id, at: new THREE.Vector3(), size: 0.4 });
        t.at.set(a.at.x, a.at.y + 0.35 * (a.size ?? 0.6), a.at.z);
        t.label = alone;
        t.hidden = Boolean(a.data.agent) && this.crew.bow(a.data.agent) > 0.5; // folded down with its desk
        t.size = 0.62 * (a.size ?? 0.6);
        out.push(t);
      }
  }
  /** Where a task is now, also while it travels. */
  where(id) {
    const a = this.cast.get(id);
    return a ? Object.assign(D, a.at) : null;
  }
}
