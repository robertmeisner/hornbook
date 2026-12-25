// far.js: the other projects on this computer are small reefs far out on the same floor, each with its open tasks, its boats and, if it lands, its whale.
// Each keeps its place while others come and go. When there are more than there are places, the rest stand together as one, which says how many they are.
import * as THREE from 'three';
import { hash } from '../../stage/kit/ease.js';
import { FAR_SEATS, FAR_SIZE, farSeat, farSeats, floor, planReef } from './places.js';
import { Reef } from './reef.js';
import { Whale } from './whale.js';

const MOST = 400, FULL = 4, STONES = 60, JELLIES = 14, BOATS = 8, NAMES = 4, GROUP = Symbol('others'), A = new THREE.Vector3(), B = new THREE.Vector3();

export class FarReefs {
  constructor(kit, paint, { swarm, fleet }) { Object.assign(this, { kit, paint, swarm, fleet, all: new Map() }); }

  tell(list) {
    // beside more reefs than FULL each shows fewer of its tasks and boats, so that the picture stays light; those that stopped come first
    const share = Math.min(1, FULL / list.length); this.jellies = Math.max(3, Math.floor(JELLIES * share)); this.boats = Math.max(2, Math.floor(BOATS * share));
    this.seated = farSeats(list.map((p) => p.key), this.seated); const { seats, rest } = this.seated, many = list.filter((p) => rest.includes(p.key));
    for (const p of list) if (seats.has(p.key)) this.#show(p.key, p, seats.get(p.key));
    if (many.length) this.#group(many);
    for (const [key, o] of this.all) if (key === GROUP ? !many.length : !seats.has(key)) { o.reef.dispose(); o.whale?.dispose(); this.all.delete(key); }
  }
  /** One project at its seat. Its coral is built anew when the number of finished tasks changes. */
  #show(key, p, seat) {
    const [x, z] = farSeat(seat, this.kit.tall), y = floor(x, z) - 0.2, beside = !this.kit.tall && seat === 0; let o = this.all.get(key);
    if (!o) {
      o = { at: new THREE.Vector3(x, y, z), seed: hash(key), reef: null, whale: null, done: -1,
        thing: { id: key === GROUP ? 'extra:others' : `project:${key}`, at: new THREE.Vector3(x, y + 3.4, z), size: 6,
          // the left one on a wide page stands behind the ideas, so its name hangs beside it and not among them
          ...(beside ? { side: 'right', anchor: new THREE.Vector3(x + 6, y + 5, z) } : { side: 'below', anchor: new THREE.Vector3(x, y + 0.4, z + 2) }) } };
      this.all.set(key, o);
    }
    // a phone has room for few names: one that needs a look and the number of those without a seat are among them
    o.thing.rank = p.stopped + p.failed ? 870 : key === GROUP ? 560 : undefined;
    o.data = p; const known = p.done !== null, done = known ? Math.min(MOST, p.done) : null;
    if (done !== o.done) {
      // nobody says how much is finished there: then its coral is pale stone and carries no polyp
      const old = o.reef, plan = planReef([], known ? done : STONES); plan.heads = plan.heads.filter((h) => !h.bud);
      o.reef = new Reef(this.kit, this.paint, plan, { origin: [x, y, z], scale: FAR_SIZE, known }); o.reef.tell(known ? done : STONES, null, true);
      o.done = done; old?.dispose();                                  // after the new one: so the programs of the graphics card stay
    }
    if (p.landing && !o.whale) o.whale = new Whale(this.kit, this.paint,
      { size: 0.7, awake: [x + 1, y + 8, z], asleep: [x + 5, y + 6, z - 4] }, { hero: false });
    o.whale?.tell(p.landing ? { key, tests: null, failed: p.failed ? ['?'] : [] } : null, true); return o;
  }
  /** Those without a seat, drawn as one project with the sum of their numbers. */
  #group(many) {
    const sum = (k) => many.reduce((n, p) => n + (p[k] ?? 0), 0), names = many.slice(0, NAMES).map((p) => p.name), more = many.length - names.length;
    const o = this.#show(GROUP, { done: null, landing: many.some((p) => p.landing), ...Object.fromEntries(['open', 'agents', 'stopped', 'failed', 'needsYou']
      .map((k) => [k, sum(k)])) }, FAR_SEATS);
    o.thing.label = true; o.thing.words = { head: `${many.length} more project${many.length === 1 ? '' : 's'}`,
      text: this.kit.tall ? 'far out' : more ? `${names.join(', ')} and ${more} more` : names.join(', ') };   // a phone is too narrow for the names
  }
  frame(dt) {
    const { kit, paint, swarm, fleet } = this, { ink, lights, t } = kit;
    for (const o of this.all.values()) {
      const p = o.data, c = o.at, boats = Math.min(p.agents, this.boats); o.reef.frame(dt); o.whale?.frame(dt);
      for (let i = 0; i < Math.min(p.open, this.jellies); i++) {
        const a = i * 2.4 + o.seed * 6, r = 1.8 + (i % 5) * 0.7; A.set(c.x + Math.cos(a) * r * 1.3, c.y + 4.6 + (i % 4) * 0.8 + Math.sin(t * 0.4 + i) * 0.2,
          c.z + Math.sin(a) * r);
        swarm.jelly(A, 0.6, ink.violet, 1, (i * 0.37 + o.seed) % 1, 0.5, 0, 0, null);
      }
      for (let i = 0; i < boats; i++) {
        const a = i / boats * 6.283 + o.seed * 9 + t * 0.05, bad = i < p.stopped;
        const tone = bad ? ink.red : paint.ink(ink.magenta);
        A.set(c.x + Math.cos(a) * 4.6, c.y + 4.4 + (i % 3) - (bad ? 1 : 0), c.z + Math.sin(a) * 4);
        fleet.far(A, 1.1, tone, bad, a); lights.glow(A, 2.2, tone, 0.7);
      }
      A.set(c.x, c.y + 5, c.z); B.set(c.x, c.y + 17, c.z);
      if (p.stopped + p.failed) { lights.beam(A, B, 0.7, 0.1, ink.red, 0.9, 'pillar'); lights.glow(A, 6, ink.red, 0.9, 'call'); }
      else if (p.needsYou) lights.glow(A, 5, ink.amber, 0.9, 'call');
    }
  }
  things(out) { for (const o of this.all.values()) out.push(o.thing); }
  view(id) { const o = this.all.get(id === 'extra:others' ? GROUP : id.slice(8));
    return o ? { at: [o.at.x, o.at.y + 3.4, o.at.z], az: 0.1, el: 0.1, dist: this.kit.tall ? 34 : 25 } : null; }
}
