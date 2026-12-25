// names.js: the things that can be pointed at, and where the name of each stands.
import * as THREE from 'three';
import { near } from '../../stage/kit/ease.js';
import { LeftOut } from '../../stage/kit/left-out.js';
import { BOAT, TASK, boatScale } from './places.js';
import { PEARL } from './swarm.js';

const EDDIES = ['idea', 'refine', 'ready', 'build', 'review', 'waiting', 'accept'], SEEN = 17;   // SEEN: from this near a task has a name of its own
const v = (p) => new THREE.Vector3(...p);

export class Names {
  constructor(world) {
    const { spots, whale, finds, tall } = world, c = spots.centres; Object.assign(this, { world, hush: -99, busy: false });
    this.eddies = new Map(EDDIES.map((key) => [key, { id: `station:${key}`, at: v(c[key]), anchor: v(c[key]), size: 2, side: spots.sides[key], count: 0,
      reach: 1.4, pulse: 0 }]));
    this.landing = { id: 'landing', at: whale.at, size: spots.whale.size * 3.4, anchor: new THREE.Vector3(), side: 'above' };
    this.gather = v(spots.whale.awake).add(v([0.3, -2.2, 1.5]).multiplyScalar(spots.whale.size));
    this.sleeper = { id: 'station:landing', at: whale.at, size: spots.whale.size * 3, anchor: new THREE.Vector3(), side: 'right' };
    // its name stands at the foot of the hill, in front: over the top it would touch the whale
    this.done = { id: 'station:done', at: v(c.done), size: 4, anchor: v(spots.foot), side: 'below',
      ...(tall ? { rank: 430 } : {}) };                                 // a phone has room for few names: those of the open work come first
    this.door = { id: 'station:version', at: v(c.version), size: 1, label: false };
    this.waits = { id: 'needs', at: world.bottles[0], anchor: new THREE.Vector3(), size: 1.6, side: 'below' };
    this.clam = { id: 'extra:clam', at: finds.at, size: 1.6, label: false }; this.guest = { id: 'extra:star', at: world.star, size: 0.9, label: false,
      words: { head: 'A sea star', text: 'It climbs to the newest coral for the feast days' } };
    this.hour = { id: 'extra:hour', at: v(spots.hour), size: 1.2, side: tall ? 'below' : 'right', label: true, rank: 560 };   // before the stations
    this.crowd = new LeftOut(world.kit, v(tall ? [0, 21, 6] : [-17, 21.6, -3]), 'No more jellyfish and pearls fit into this water',
      { side: tall ? 'below' : 'right' });
  }
  /** What this moment says of the stations. */
  tell(state, instant) {
    const { swarm } = this.world;
    for (const s of state.stations) { const e = this.eddies.get(s.key);
      if (e) { e.count = s.count; e.pile = swarm.piles[s.key]; if (instant) e.reach = e.pile.reach; } }
    if (!this.world.tall) this.eddies.get('ready').side = this.world.messages > 1 ? 'right' : 'above';
  }
  frame(dt) {
    const { kit, swarm, spots } = this.world, at = (rate) => (kit.still ? 1e3 : rate);
    for (const [key, e] of this.eddies) {
      e.reach = near(e.reach, e.pile?.reach ?? 1.4, at(1.5), dt); e.pulse = near(e.pulse, 0, 1.6 * kit.pace, dt); e.size = e.reach + 0.4;
      const alone = swarm.few && e.count > 0; if (key !== 'ready' || alone) e.side = alone ? 'above' : spots.sides[key];   // over the bell of a single one
      const out = e.side === 'left' ? -1 : e.side === 'right' ? 1 : 0, high = alone ? 2.1 : e.pile?.high ?? 1,
        up = e.side === 'above' ? high : e.side === 'below' ? e.pile?.low ?? -1 : 0;
      e.anchor.set(e.at.x + out * e.reach, near(e.anchor.y, e.at.y + up, at(2), dt), e.at.z);
    }
  }

  all() {
    const { state, whale, fleet, swarm, currents, far, days, feast, kit } = this.world, out = [...this.eddies.values()];
    // a name goes with its thing and keeps its side; when it changes to another place it is gone for a moment, so that it finds a free one there
    if (whale.busy !== this.busy) { this.busy = whale.busy; this.hush = kit.now + 0.4; } this.landing.label = kit.now < this.hush ? false : undefined;
    out.push(state.landing ? this.#landing() : this.#sleeper(), this.done, this.door);
    if (state.project.needsYou) out.push(this.waits); if (state.done.count) out.push(this.clam); if (feast) out.push(this.guest);
    if (currents.gap) { this.hour.words = currents.gap; out.push(this.hour); }
    this.crowd.things(out, swarm.left);
    // the boats first: names keep off the things at the head of this list
    for (const a of fleet.cast) if (!a.leaving) out.push(this.#boat(a)); for (const a of swarm.cast) if (!a.leaving) out.push(this.#task(a));
    out.push(...currents.things()); for (const d of days) if (d.first < state.done.count) out.push(d); far.things(out); return out;
  }
  #landing() {
    const { state, tall, whale } = this.world, it = this.landing, { anchor } = it; it.side = 'above';
    // over its back, and with a failed test on the other side of the red light that stands there
    if (state.landing.failed.length) { const w = 1 - 2 * whale.uniforms.uLitTo.value;
      whale.spot3(tall ? (w > -0.15 ? -0.5 : 0.25) : w > 0.2 ? -0.5 : 0.75, -1.3, 0, anchor); }
    // while the whale still leaps for the last one, the next landing is where its tasks gather, and its name does not lie on the leap
    else if (whale.busy) { anchor.copy(this.gather); it.side = 'below'; }
    else whale.spot3(tall ? -0.3 : 0.12, tall ? -1.3 : -1.1, 0, anchor);
    it.at = whale.busy ? this.gather : whale.at; it.body = whale.berth; return it;
  }
  #sleeper() {
    const { whale, spots } = this.world, it = this.sleeper, s = spots.whale.size;
    it.label = whale.busy ? false : undefined; it.body = whale.busy ? whale.berth : null;
    it.anchor.set(whale.at.x + s * 1.2, whale.at.y + s, whale.at.z); return it;
  }
  #boat(a) {
    const { swarm, fleet, whale, tall } = this.world, e = this.#entry(a, BOAT * boatScale(fleet.crowd, tall)),
      d = a.data, m = d.task && swarm.get(`task:${d.task}`);
    // the name stands where no mate is: from the third one on they stack upwards, and two that share a side stand one over the other
    const under = m && a.at.y < swarm.middle(m.data).y - 0.6 && [...fleet.cast].some((b) => b.at.y > a.at.y && Math.abs(b.at.x - a.at.x) < 1.6);
    e.side = m && (fleet.mates.get(d.task) > 2 || under) ? 'below' : 'above';
    e.label = whale.rising && this.#inTheWay(a.at) ? false : undefined; return e;
  }
  /** A name that stands stays where it is, whatever swims over it. So those on the way of the leap go for a second and find a new place beside it. */
  #inTheWay(p) { return this.world.whale.body.some(([x, y, , r]) => Math.hypot(p.x - x, p.y - y) < r + 5); }
  /** From far away a task has no label of its own; its station names the pile. */
  #task(a) {
    const e = this.#entry(a, (a.size ?? 0.7) * TASK * (a.pearl > 0.5 ? PEARL : 1)), p = this.world.camera.position;
    e.label = Math.hypot(a.at.x - p.x, a.at.y - p.y, a.at.z - p.z) < SEEN ? undefined : false; return e;
  }
  #entry(a, size) { a.entry ??= { id: a.id, at: a.at }; a.entry.size = size; return a.entry; }
}
