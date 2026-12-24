// cast.js: things that come, stay, go from one place to the next and leave: tasks, agents, whatever has an id. Pure: places are { x, y, z }.
//
// The world says where a thing belongs (`place`, asked in every picture, so a home may move) and which stop it stands at (`stop`). When the stop
// changes, the thing travels there, along `way` if the world knows one. Drawing stays with the world: it goes through the actors and puts its shapes.
import { clamp, hash, mix, near, smooth } from './ease.js';

export class Cast {
  /**
   * place(data, out, actor): write where it belongs into out. stop(data): a word; another word is a journey.
   * way(actor, from, to): a Path for the journey between two stops, or null for a small arc of the height `arc`. seconds: how long a journey takes.
   * exit(actor): the Path of a last journey when something is no longer there (a finished task flies to the finished work), or null: then it fades.
   */
  constructor({ place, stop = (d) => d.station, way = () => null, exit = () => null, arc = 1.5, seconds = 1.8, still = false }) {
    Object.assign(this, { place, stop, way, exit, arc, seconds, still }); this.actors = new Map(); this.home = { x: 0, y: 0, z: 0 };
  }
  get(id) { return this.actors.get(id); }
  get size() { return this.actors.size; }
  [Symbol.iterator]() { return this.actors.values(); }

  /** The things that are there now, each with an id. instant: no journeys, everything stands where it belongs at once. */
  sync(list, instant = false) {
    const seen = new Set();
    for (const data of list) {
      seen.add(data.id); let a = this.actors.get(data.id);
      if (!a) {
        a = { id: data.id, data, at: { x: 0, y: 0, z: 0 }, show: instant ? 1 : 0, trip: null, leaving: false, seed: hash(data.id), stop: this.stop(data) };
        this.actors.set(data.id, a); this.place(data, a.at, a); continue;
      }
      const was = a.stop; a.data = data; a.stop = this.stop(data); a.leaving = false;
      if (instant || this.still) { a.trip = null; a.show = instant ? 1 : was === a.stop ? a.show : 0; }
      else if (was !== a.stop) this.#start(a, this.way(a, was, a.stop), false);
    }
    for (const a of this.actors.values()) if (!seen.has(a.id) && !a.leaving) this.#leave(a, instant);
  }
  #leave(a, instant) {
    if (instant) { this.actors.delete(a.id); return; }
    const path = this.still ? null : this.exit(a); a.leaving = true; if (path) this.#start(a, path, true);
  }
  #start(a, path, last) { a.trip = { from: { ...a.at }, path, k: 0, last }; }

  /** pace: 1 now, more in the replay. */
  frame(dt, pace = 1) {
    for (const a of this.actors.values()) {
      if (!(a.leaving && !a.trip)) this.place(a.data, this.home, a);
      if (a.trip) this.#travel(a, dt * pace);
      // softly: a home moves when its neighbours come and go; in reduced motion it is simply there
      else if (!a.leaving) for (const c of ['x', 'y', 'z']) a.at[c] = this.still ? this.home[c] : near(a.at[c], this.home[c], 9, dt);
      const stays = !a.leaving || a.trip; a.show = near(a.show, stays ? 1 : 0, (stays ? 4 : 6) * pace, dt);
      if (!stays && a.show < 0.02) this.actors.delete(a.id);
    }
  }
  #travel(a, dt) {
    const t = a.trip; t.k += dt / this.seconds; const k = smooth(t.k), p = a.at, h = this.home;
    if (t.path) {                                                   // from where it stood onto the way, along it, and from its end to the new place
      t.path.at(k, p); const s = this.start ??= {}, e = this.stopAt ??= {}; t.path.at(0, s); t.path.at(1, e);
      const a0 = 1 - smooth(k, 0, 0.3), a1 = t.last ? 0 : smooth(k, 0.7, 1);
      for (const c of ['x', 'y', 'z']) p[c] += (t.from[c] - s[c]) * a0 + (h[c] - e[c]) * a1;
    } else { for (const c of ['x', 'y', 'z']) p[c] = mix(t.from[c], h[c], k); p.y += Math.sin(k * Math.PI) * this.arc; }
    if (t.k >= 1) { a.trip = null; if (t.last) a.show = 0; }
  }
  /** 0 when it rests, up to 1 in the middle of a journey. */
  static moving(a) { return a.trip ? Math.sin(clamp(a.trip.k) * Math.PI) : 0; }
  moving(a) { return Cast.moving(a); }
}
