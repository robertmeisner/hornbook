// swarm.js: the open tasks. Each is a jellyfish in the eddy of its station; it grows from station to station and swims along the current when it goes on.
// Once it has landed it is a pearl (pearls.js) until it is accepted, and then it goes down to the coral.
import * as THREE from 'three';
import { near, smooth } from '../../stage/kit/ease.js';
import { curls, fitting } from './leap.js';
import { Pearls } from './pearls.js';
import { BOAT, LEAST, RIDER, TASK, berth, boatScale, eddy, hanging, rider, roomy, seated } from './places.js';
import { jelly } from './shapes.js';

const MOST = 520, MANY = 200;                                       // the tasks here and the few shown for each other project; more than MANY are simple
const GROWN = { idea: 0.05, refine: 0.2, ready: 0.42, build: 0.62, review: 0.75, waiting: 0.85, landing: 0.7, accept: 1 };   // how long its threads are
// aAt: place, size · aTint: colour, how visible · aMind: chance, grown, stopped, picked · aLean: where it swims
const JELLY = {
  v: /* glsl */`attribute vec3 aJelly, aLean; attribute vec4 aAt, aTint, aMind; varying vec3 vC, vW, vN, vJ; varying float vA; varying vec2 vM;
  void main() {
    float s = aMind.x, t = uTime * (.62 + s * .25) + s * 20., beat = pow(.5 + .5 * sin(t), 2.), u = aJelly.y; vec3 p = position, n = normal;
    if (aJelly.x < .5) { p.xz *= 1. - (.24 * beat - .06) * u * u; p.y += .16 * beat * (1. - u * u); }
    else { p.y = (p.y + .1) * mix(.12, 1., aMind.y) - .1; p.xz *= 1. - .16 * beat * (1. - u); float w = uTime * 1.25 + s * 30. - u * 3.4 + aJelly.z;
      p.xz += vec2(sin(w), cos(w * .83)) * u * .26; }
    vec3 up = normalize(vec3(0., 1., 0.) + aLean), r = normalize(cross(up, vec3(cos(s * 9.), 0., sin(s * 9.)))), q = cross(r, up);
    vW = aAt.xyz + (r * p.x + up * (p.y + .1 * beat) + q * p.z - aLean * .5 * max(0., -p.y)) * aAt.w; vN = r * n.x + up * n.y + q * n.z;
    vJ = aJelly; vC = aTint.rgb; vA = aTint.a; vM = aMind.zw; gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.); }`,
  f: /* glsl */`varying vec3 vC, vW, vN, vJ; varying float vA; varying vec2 vM;
  void main() {
    float f = abs(dot(normalize(vN), normalize(cameraPosition - vW))), rim = pow(1. - f, 1.6), u = vJ.y, a; vec3 c = vC;
    if (vJ.x < .5) { float ribs = .5 + .5 * cos(vJ.z * 16.), heart = smoothstep(.42, .2, abs(u - .34) + .12 * (.5 + .5 * cos(vJ.z * 4.)));
      a = .09 + .40 * rim + .10 * ribs * u + .34 * heart * (1. - rim) + .34 * smoothstep(.9, .97, u); c = mix(c, vec3(1.), .10 * rim + .34 * heart); }
    else if (vJ.x < 1.5) a = .7 * (1. - u) * (.6 + .4 * sin(u * 40. - uTime * 2.));
    else { a = .36 * (1. - u); c = mix(c, vec3(1.), .25); }
    c = mix(c, uRed * mix(1., .85, uDay), vM.x * mix(.8, 1., uDay)); a *= 1. + vM.y * .35 + vM.x * .8 * uDay;
    c = mix(c, vec3(1.), rim * .25 * uDay); a = mix(a, min(1., a * 1.3), uDay);
    gl_FragColor = lay(c, a * vA * clear(vW)); }`,
};
const V = new THREE.Vector3(), HOME = new THREE.Vector3(), C = new THREE.Color();
export const PEARL = 0.6;                                           // PEARL: its radius beside that of the bell
const TRAIL = { seconds: 1.1, size: 0.2 };

export class Swarm {
  /** spots: the arrangement of places.js, ways: Map way → Path, coralOf(key): where a finished task belongs in the reef, or null;
   *  numberOf(key): the how manieth finished task it is; touched(actor): its pearl has reached the coral; spray: where sparks fly; eye: its place. */
  constructor(kit, paint, { spots, ways, whale, coralOf, numberOf, touched, spray, eye }) {
    Object.assign(this, { kit, paint, spots, whale, coralOf, numberOf, touched, spray, homes: new Map(), piles: {}, boats: new Map(), middles: {},
      falling: 0, below: Infinity, riders: [], before: [], seats: null });
    this.pearls = new Pearls(kit, paint, whale, { spray, eye });
    for (const [k, [x, y, z]] of Object.entries(spots.centres)) this.middles[k] = new THREE.Vector3(x, y, z);
    const skin = paint.light(JELLY, {}, { side: THREE.DoubleSide });
    this.pools = [false, true].map((simple) => kit.pool(kit.own(jelly(simple)), { aAt: 4, aTint: 4, aMind: 4, aLean: 3 }, MOST, skin, { order: 6 }));
    [this.pool] = this.pools;
    this.cast = kit.cast({ place: (d, out, a) => this.#place(d, out, a), way: (a, from, to) => ways[`${from}>${to}`] ?? null, seconds: 2.6,
      exit: (a) => { const p = coralOf(a.data.key); if (!p) return null;
        if (this.#pearly(a)) this.pearls.accept(a, p, 0.25 + 0.4 * this.falling++, this.fast);
        return kit.path([a.at, { x: (a.at.x + p.x) / 2 + 3, y: (a.at.y + p.y) / 2, z: (a.at.z + p.z) / 2 + 5 }, p]); } });
  }
  get(id) { return this.cast.get(id); }
  /** Where a task will be when its journey is over. */
  goal(a, out) { const h = this.homes.get(a.id); return h ? out.copy(this.middle(a.data)).add(h) : out.copy(a.at); }
  /** On which side of it its first boat lies: away from the middle of its station. */
  side(a) { return this.homes.get(a.id)?.side ?? 1; }
  middle(task) { return this.middles[task.station] ?? this.middles.idea; }

  /** Is it a pearl, or about to become one? */
  #pearly(a) { return a.data.station === 'accept' || Boolean(a.tale); }
  /** These tasks have landed, but the word of it is still on its way: they stay under the whale. */
  hold(keys) {
    const was = (key) => this.before.indexOf(`task:${key}`);         // in the row in which they swam, so that nobody crosses over
    [...keys].sort((a, b) => was(a) - was(b)).forEach((key, i) => { const a = this.get(`task:${key}`), place = a?.leaving ? this.coralOf(key) : null;
      if (a && (!a.leaving || (place && a.trip))) this.pearls.hold(a, i, keys.length, place); });
  }
  /** The whale leaps: each of these becomes a pearl. Answers the places where the lights curl together, one for each. */
  shed(keys, fast) {
    const own = keys.map((key) => this.get(`task:${key}`)).filter((a) => a && this.#pearly(a) && a.tale?.kind !== 'coral' && (!a.leaving || a.tale)),
      homes = own.map((a) => (a.leaving ? a.tale?.coral?.y ?? 0 : this.middle(a.data).y + (this.homes.get(a.id)?.y ?? 0))),
      places = fitting(curls(own.length, this.kit.tall), homes);
    own.forEach((a, i) => this.pearls.shed(a, i, own.length, places[i], fast)); return places.length ? places : curls(1, this.kit.tall);
  }
  /** Is it on its last way down? Then it tells its own arrival. */
  settles(key) { const a = this.get(`task:${key}`); return Boolean(a?.leaving && a.tale); }

  tell(state, instant, fast) {
    this.fast = fast; this.falling = 0; this.pool = this.pools[Number(state.tasks.length > MANY)];
    this.boats = new Map(); for (const a of state.agents) if (a.task) this.boats.set(a.task, (this.boats.get(a.task) ?? 0) + 1);
    this.before = this.riders; this.riders = state.tasks.filter((t) => t.station === 'landing').map((t) => t.id); this.homes.clear();
    for (const [key, room] of Object.entries(this.spots.room)) {
      const here = state.tasks.filter((t) => t.station === key); if (key === 'accept') this.seats = seated(here.map((t) => t.id), instant ? null : this.seats,
        this.below < Infinity);
      const pile = key === 'accept' ? hanging(here, this.seats, this.boats, room) : eddy(here, this.boats, room);
      for (const [id, s] of pile.spots) this.homes.set(id, s);
      this.piles[key] = pile;
    }
    this.#apart(state);
    this.few = state.tasks.length <= 2 && !state.done.count; this.cast.sync(state.tasks, instant); if (instant) for (const a of this.cast) a.x = undefined;
    for (const a of this.cast) if (instant || this.kit.still || (a.tale && !a.leaving && a.data.station !== 'accept')) { a.tale = null; a.small = 1;
      if (!a.leaving) a.pearl = a.data.station === 'accept' ? 1 : 0; }
    this.#first();
  }
  /** Each open task gets water of its own, together with its boats. Pearls keep their seats. */
  #apart({ tasks, agents }) {
    const { tall } = this.kit, boat = LEAST.agent * BOAT * boatScale(agents.length, tall),
      own = tasks.filter((t) => t.station !== 'accept' && this.homes.has(t.id));
    const list = own.map((t) => { const { x, y, z, size } = this.homes.get(t.id), c = this.middle(t), side = x >= -0.01 ? 1 : -1;
      return { at: [c.x + x, c.y + y, c.z + z], bodies: [[0, 0, 0, LEAST.task * TASK * size],
        ...Array.from({ length: this.boats.get(t.key) ?? 0 }, (_, n) => [...berth(n, side, size, tall), boat])] }; });
    roomy(list, this.spots.edge); own.forEach((t, i) => { const h = this.homes.get(t.id), c = this.middle(t), [x, y, z] = list[i].at;
      Object.assign(h, { x: x - c.x, y: y - c.y, z: z - c.z, side: h.x >= -0.01 ? 1 : -1 }); });
  }
  /** The first finished task whose pearl has not touched down yet: up to there the coral is open. */
  #first() {
    this.below = Infinity; for (const a of this.cast) if (a.leaving && a.tale) this.below = Math.min(this.below, (this.numberOf(a.data.key) ?? Infinity) - 1);
  }
  /** Its place in the eddy moves softly when others come and go; the whole eddy turns a little. */
  #place(d, out, a) {
    if (d.station === 'landing') {
      this.whale.rider(this.riders.indexOf(d.id), this.riders.length, V); a.want = RIDER;
      out.x = V.x; out.y = V.y; out.z = V.z; a.x = undefined; return;
    }
    const h = this.homes.get(d.id) ?? a.home, c = this.middle(d), t = this.kit.t, dt = this.kit.dt; if (!h) { out.x = c.x; out.y = c.y; out.z = c.z; return; }
    a.home = h; a.want = h.size; if (a.x === undefined) { a.x = h.x; a.y = h.y; a.z = h.z; }
    else for (const k of ['x', 'y', 'z']) a[k] = near(a[k], h[k], this.kit.still ? 1e3 : (d.station === 'accept' ? 0.6 : 1.4) * this.kit.pace, dt);
    // all of one eddy drift the same way, so that nobody comes too near to another
    const slow = t * 0.13 + c.x, w = this.kit.still ? 0 : 0.16 + 0.05 * Math.hypot(a.x, a.y);
    out.x = c.x + a.x + Math.cos(slow) * w; out.y = c.y + a.y + (this.kit.still ? 0 : Math.sin(t * 0.5 + a.seed * 20) * 0.12);
    out.z = c.z + a.z + Math.sin(slow) * w;
  }

  frame(dt) {
    const { kit, pearls } = this, { ink, lights } = kit; for (const p of this.pools) p.begin(); pearls.begin(); let settled = false; this.left = 0;
    this.cast.frame(dt, kit.pace > 1 ? kit.pace * 1.7 : 1);          // in the replay an hour is short: a task must be where the numbers say it is
    const glow = kit.dark ? 0.55 : 0.26;
    for (const a of this.cast) {
      const d = a.data, want = this.few ? 1.45 : a.want ?? 0.7, hot = kit.marked(a.id) ? 1 : 0, bad = d.stopped ? 1 : 0, busy = this.boats.has(d.key);
      a.size = near(a.size ?? want, want, kit.still ? 1e3 : 1.6, dt); a.pick = near(a.pick ?? 0, hot, 9, dt);
      const grown = this.few ? 0.55 : GROWN[d.station] ?? 0.5;
      a.grown = near(a.grown ?? grown, grown, 1.2, dt);
      if (a.tale) { if (!a.leaving) this.#place(d, HOME, a); if (pearls.carry(a, HOME, dt)) { this.touched(a); settled = true; } }
      else { const p = d.station === 'accept' ? 1 : 0; a.pearl = near(a.pearl ?? p, p, 2.2 * kit.pace, dt); }
      const gem = a.pearl, held = a.tale?.kind === 'held'; a.fresh = a.tale?.kind === 'curl' ? a.fresh : near(a.fresh ?? 0, 0, 0.35 * kit.pace, dt);
      const goal = a.leaving && a.trip ? ink.mint : this.paint.ink(ink.station(d.station));
      a.tint ??= goal.clone(); a.tint.lerp(goal, 1 - Math.exp(-dt * 2 * kit.pace));
      a.was ??= new THREE.Vector3().copy(a.at); a.lean ??= new THREE.Vector3(); V.copy(a.at).sub(a.was).divideScalar(Math.max(dt, 0.001)); a.was.copy(a.at);
      a.lean.lerp(V.multiplyScalar(kit.pace > 1 ? 0.07 : 0.18).clampLength(0, 1.1), 1 - Math.exp(-dt * 3));
      const shown = a.show * (d.station === 'idea' && !this.few ? 0.8 : 1);
      // the bell closes around its light while the pearl forms in it
      let drawn = false; if (gem < 0.98) drawn = this.jelly(a.at, a.size * (1 + a.pick * 0.25) * (1 - 0.55 * smooth(gem)), a.tint,
        shown * (busy ? 1.12 : 0.82) * (1 - smooth(gem, 0.35, 1)), a.seed, a.grown * (1 - 0.8 * smooth(gem)), bad, a.pick, a.lean);
      if (gem > 0.02) {
        const radius = a.size * PEARL * gem * (1 + a.pick * 0.22) * (a.small ?? 1);
        drawn = pearls.put(a.at, radius, a.tint, shown, a.seed, bad, a.pick, a.fresh) || drawn;
        if (!a.tale && !a.leaving) pearls.thread(a.at, radius, a.tint, shown * gem);
        if (a.fresh > 0.02) lights.glow(a.at, radius * 4.6, a.tint, a.fresh * (kit.dark ? 0.9 : 0.4));
      }
      if (!drawn && !a.leaving) this.left++;
      if (a.size > 0.5) lights.glow(a.at, a.size * (busy ? 2.7 : 2.2), bad ? ink.red : a.tint,
        shown * glow * (busy ? 1.1 / Math.sqrt(1 + this.boats.size * 0.2) : 0.5) * (this.few ? 0.4 : 1) * (1 + a.pick * 0.3)
          * (0.7 + 0.3 * Math.min(1, kit.work)));
      if (this.few) lights.glow(a.at, 7, this.paint.magenta, 0.24 + 0.06 * Math.sin(kit.t * 0.8));
      // the landing's own hang on threads of light from the whale, but not on one that leaps, nor on one that still carries the last landing
      if (held ? !this.whale.leaping && this.whale.away < 0.05 : d.station === 'landing' && !a.trip && this.whale.apart < 0.05) {
        const [i, n] = held ? [a.tale.i, a.tale.n] : [this.riders.indexOf(a.id), this.riders.length],
          r = rider(i, n, this.spots.whale.size); this.whale.spot3(r.along, 0.85, 1.1, V);
        lights.beam(V, a.at, 0.07, 0.04, ink.mint, 0.8 * a.show, 'line');
      }
      if (a.trip && !a.tale && !kit.still && (a.trail = (a.trail ?? 0) + dt * kit.pace) > 0.08) { a.trail = 0; V.set(a.at.x, a.at.y - 0.5, a.at.z);
        this.spray.fly(a.at, V, C.copy(a.tint), TRAIL); }
    }
    if (settled) this.#first();
  }
  /** One jellyfish in this picture; other projects draw theirs with it too. Answers false when there is no room for it. */
  jelly(at, size, colour, shown, seed, grown, bad, pick, lean) {
    const { pool } = this, there = shown > 0.004, i = there ? pool.next() : -1; if (i < 0) return !there;
    const c = this.kit.seen(colour); pool.set('aAt', i, at.x, at.y, at.z, size);
    pool.set('aTint', i, c.r, c.g, c.b, shown); pool.set('aMind', i, seed, grown, bad, pick); pool.set('aLean', i, lean?.x ?? 0, 0, lean?.z ?? 0); return true;
  }
  end() { for (const p of this.pools) p.end(); this.pearls.end(); }
}
