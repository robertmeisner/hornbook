// eye.js: from where each thing is looked at, what the eye cannot see, and where it may not go.
import { mix, smooth } from '../../stage/kit/ease.js';
import { floor } from './places.js';
import { behindHill, blocked, clearest } from './sight.js';

export class Eye {
  constructor(world) { this.world = world; }

  view(id) {
    const w = this.world, { tall, spots, whale } = w; if (id === null) return this.#first();
    if (id === 'landing' || id === 'station:landing') return { az: tall ? -0.25 : -0.34, el: 0.02,
      holds: [[whale.at.x, whale.at.y - 0.6, whale.at.z, spots.whale.size * 4.6]] };
    if (id === 'done' || id === 'station:done') return { at: [0, 4.4, 0], az: 0.35, el: 0.5, dist: tall ? 50 : 33 };
    if (id === 'station:version') { const [x, y, z] = spots.centres.version; return { at: [x, y - 4, z], az: 0.2, el: -0.22, dist: 20 }; }
    if (id === 'needs') return { at: w.bottles[0].toArray(), az: 0.1, el: 0.05, dist: tall ? 15 : 12 };
    if (id === 'extra:clam') return { at: spots.clam, az: -0.2, el: 0.25, dist: 9 };
    if (id === 'extra:star') return { at: w.star.toArray(), az: 0.3, el: 0.12, dist: 9 };
    if (id === 'extra:hour') return { at: spots.hour, az: 0.1, el: 0.05, dist: tall ? 34 : 28 };
    if (id === 'extra:others' || id.startsWith('project:')) return w.far.view(id);
    if (id.startsWith('day:')) return this.#head(w.heads?.get(id), 5); if (id.startsWith('agent:')) return this.#agent(w.fleet.cast.get(id));
    const e = id.startsWith('station:') && w.names.eddies.get(id.slice(8));
    if (e) return { at: e.at.toArray(), az: 0.12, el: 0.08, dist: 11 + e.reach * (tall ? 4.4 : 2.6) };
    const t = w.swarm.get(id);
    if (t) return clearest({ at: [t.at.x, t.at.y - 0.6, t.at.z], az: 0.2, el: 0.05, dist: tall ? 18 : 12 }, this.#others(t.data.key));
    const f = id.startsWith('task:') && w.book.get(id.slice(5)), p = f && w.coralOf(f.key), one = p && w.reef.polyps[f.n - 1];
    return p ? this.#outside(p, 7, one.head, one.dir, 0.62) : null;
  }
  /** Coral is looked at from outside the hill, a little from above, so that nothing stands before it. */
  #outside(p, dist, own = null, dir = [p.x, 0, p.z], el = 0.42) {
    const { reef } = this.world,
      heads = reef.plan.heads.filter((h) => h !== own && h.first < reef.count).map((h) => [h.x, h.y + h.size * 0.55, h.z, h.size * 0.9]);
    const [x, , z] = Math.hypot(dir[0], dir[2]) < 0.55 ? [p.x, 0, p.z] : dir, az = Math.hypot(x, z) < 0.1 ? 0.3 : Math.atan2(x, z);
    return clearest({ at: [p.x, p.y, p.z], az, el, dist }, [...this.#others(), ...heads]);
  }
  /** What could stand before a thing: the other tasks and boats, the body of the whale and its long fins. */
  #others(key) {
    const { whale, swarm, fleet } = this.world, out = [...whale.body];
    for (const a of swarm.cast) if (a.data.key !== key) out.push([a.at.x, a.at.y, a.at.z, 1]);
    for (const a of fleet.cast) if (!key || a.data.task !== key) out.push([a.at.x, a.at.y, a.at.z, 1.3]);
    return out;
  }
  #head(h, room) { return h ? this.#outside({ x: h.x, y: h.y + h.size * 0.5, z: h.z }, room + h.size * (this.world.tall ? 4.4 : 3.6), h) : null; }
  /** The boat from the front and the side, with its task in the light of its lamp. */
  #agent(a) {
    if (!a) return null; const t = a.data.task && this.world.swarm.get(`task:${a.data.task}`), d = a.dir ?? { x: -1, z: 0 }, front = Math.atan2(d.x, d.z);
    const az = [front + 0.8, front - 0.8].sort((x, y) => Math.cos(y) - Math.cos(x))[0], k = t ? 0.42 : 0,
      at = ['x', 'y', 'z'].map((c) => a.at[c] + (t ? (t.at[c] - a.at[c]) * k : 0));
    return clearest({ at, az: az - Math.PI * 2 * Math.round(az / (Math.PI * 2)), el: 0.1, dist: this.world.tall ? 11 : 8.6 }, this.#others(a.data.task));
  }
  /** The first sight holds the whole way: from the ideas on the floor to the surface, the whale, and the reef in the middle. */
  #first() {
    const view = this.#overview(), { whale, spots, tall } = this.world, k = whale.wide;
    if (!k) return view;
    // Rise to the waterline alongside the whale, then follow it down. Keep the whole arc in view.
    const t = whale.time, lift = smooth(t, 1.3, 2.7) * (1 - smooth(t, 4, 5.6));
    const x = tall ? 0 : 4, y = spots.surface - spots.whale.size * (4 - lift * 4.7), z = -9;
    const radius = spots.whale.size * (tall ? 6.1 : 7.3);
    const holds = view.holds.map(([a, b, c, r = 0]) => [mix(a, x, k), mix(b, y, k), mix(c, z, k), mix(r, radius, k)]);
    return { az: mix(view.az, (smooth(t, 1, 5) - 0.5) * 0.46, k), el: mix(view.el, -0.08, k), holds };
  }
  #overview() {
    const { spots, tall, state } = this.world, c = spots.centres;
    if (state && !state.done.count && state.tasks.length <= 2) return { az: 0.05, el: 0.04,
      holds: [[...c.idea, 3], [...c.build, tall ? 3 : 1], [...c.refine, 3], [...c.ready, 1.5], [...spots.first, 1.6]] };
    const n = Math.min(3, state?.project.needsYou ?? 0), waits = Array.from({ length: n }, (_, i) => [...this.world.bottle(i), 1.6]), s = spots.whale.size,
      [x, y, z] = spots.whale.awake;
    // the messages of a bad hour stand at the upper left of a wide page: then the whole way moves to the right of them
    const aside = tall ? 0 : this.world.messages * 4.2; if (aside) waits.push([c.idea[0] - 2 - aside, c.ready[1], c.ready[2]]);
    return { az: 0.03, el: tall ? 0.06 : 0.03, holds: [[...c.idea, 3.6], [...c.refine, tall ? 2.6 : 4.4], [...c.ready, 3.6],
      [...c.accept, tall ? 2.6 : 4.4], [x + s * 5 + (tall || !state?.landing?.failed.length ? 0 : 3.6), y, z, 1],
      [0, tall ? 1 : 0.6, 14], [c.version[0], spots.surface + (tall ? 2.2 : -0.6), -5], ...waits] };
  }

  /** What the hill with its coral or the whale covers cannot be seen, so it gets no name. A thing that went wrong keeps its name wherever it is. */
  hides(p) {
    const { alarms, camera, reef, rise, whale } = this.world; if (!reef || alarms.has(p)) return false;
    return behindHill(p, camera.position, rise) || (!whale.leaping && blocked(p, camera.position, whale.body));
  }
  /** The eye stays in the water: over the floor and under the surface. */
  guard(p) {
    const y = p.at[1] + p.dist * Math.sin(p.el), c = p.dist * Math.cos(p.el), x = p.at[0] + c * Math.sin(p.az), z = p.at[2] + c * Math.cos(p.az);
    const low = floor(x, z, this.world.rise ?? 1) + 1.6, high = this.world.spots.surface - 1, want = Math.min(high, Math.max(low, y));
    if (want !== y) p.el = Math.asin(Math.max(-1, Math.min(1, (want - p.at[1]) / p.dist)));
  }
}
