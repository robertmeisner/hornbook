// birds.js: the agents. Each is a bird of glass at the gem of its task: who builds or writes flies round it and cuts, who reviews or asks hovers and looks.
import * as THREE from 'three';
import { TAU, hash, mix, near, smooth } from '../../stage/kit/ease.js';
import { DIAL, TRAIL } from './light.js';
import { birdShape, strip } from './shapes.js';

const LOOKS = new Set(['question', 'review', 'check']);              // kinds of work that look and change nothing
const MOST = 80, SIZE = 0.98, ROLL = 0.9;                            // shortcut: birds at most; ROLL: seconds of the roll with which a bird greets
// All birds of one station stand on the same side of their gems and turn together, so two of them are never nearer than their gems are. What differs
// between them (a second one at the same gem, one that only looks, one that stopped) lies along the line to the viewer, which no two gems share.
const ORBIT = 2.05, LEAN = 0.6, BEHIND = 1.7, LOOKING = 0.9, FRONT = 3.7, WIDE = 1.9;       // WIDE: of the circle of those that have no gem, for each
const CALM = 0.5;                                                    // how lively a bird is drawn whose last sign of life nobody knows
const P = new THREE.Vector3(), X = new THREE.Vector3(), Y = new THREE.Vector3(), D = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0),
  M = new THREE.Matrix4(), Q = new THREE.Quaternion(), R = new THREE.Quaternion(), Z = new THREE.Vector3(0, 0, 1), S = new THREE.Vector3(),
  A = new THREE.Vector3(), B = new THREE.Vector3();

export class Birds {
  /** glass: makes the material; face: the plane of the lenses; gemOf(agent): { at, station } of its gem, or null; roundOf(station): { at, r } without one. */
  constructor(kit, { glass, tall, face, gemOf, roundOf }) {
    Object.assign(this, { kit, tall, gemOf, roundOf, all: new Map(), turns: new Map() });
    this.across = new THREE.Vector3(...face.u); this.up = new THREE.Vector3(...face.v); this.front = this.across.clone().cross(this.up);
    this.near = new THREE.Vector3(0, 0.09, 1); this.near.multiplyScalar(1 / this.near.dot(this.front));         // as far in front, but straight before the gem
    this.lean = this.up.clone().multiplyScalar(Math.cos(LEAN)).addScaledVector(this.front, Math.sin(LEAN));
    this.bodies = kit.crowd(kit.own(birdShape()), glass({ BIRD: 1 }), MOST, { data: { aGem: 4, aTint: 3 }, order: 6 });
    this.trails = kit.pool(kit.own(strip(26)), { aC: 4, aU: 4, aV: 4, aCol: 4 }, MOST, kit.light(TRAIL, {}, { side: THREE.DoubleSide }), { order: 6 });
    this.dials = kit.pool(kit.own(new THREE.PlaneGeometry(1, 1)), { aPos: 4, aCol: 4, aArg: 4 }, MOST, kit.light(DIAL), { order: 7 });
  }
  sync(agents, instant) {
    const seen = new Set();
    for (const data of agents) {
      seen.add(data.id); let a = this.all.get(data.id);
      if (!a) {
        a = { id: data.id, chance: hash(data.id), show: instant ? 1 : 0, live: CALM, wing: 0, due: 0, greeted: -9, at: new THREE.Vector3() };
        // one points at the bird, but its label hangs on the gem, which rests: so nobody reads the number of one task at another
        a.thing = { id: data.id, at: a.at, size: 1.2, anchor: new THREE.Vector3(), side: this.tall ? 'left' : undefined,
          rank: this.tall ? 430 : undefined };                       // on a phone the names of the stations come first
        this.all.set(data.id, a);
      }
      a.data = data; a.gone = false; a.known = data.life !== null;
    }
    for (const a of this.all.values()) if (!seen.has(a.id)) a.gone = true;
  }
  /** Somebody chose it: it rolls once. */
  greet(id) { const a = this.all.get(id); if (a && !a.data.stopped && !this.kit.still) a.greeted = this.kit.now; }

  frame(dt) {
    const all = [this.bodies, this.trails, this.dials]; for (const c of all) c.begin(); this.#seats(dt); for (const a of this.all.values()) this.#bird(a, dt);
    for (const c of all) c.end();
  }
  /** Who stands where: at the gem of its task, or with the others of its station in a circle. Several at one place are counted. */
  #seats(dt) {
    const groups = new Map(), count = (key) => { const n = groups.get(key) ?? 0; groups.set(key, n + 1); return n; }, looks = new Map(), free = [];
    for (const a of this.all.values()) {
      const gem = this.gemOf(a.data), stopped = Boolean(a.data.stopped); a.gem = gem?.at ?? null; a.spot = gem?.station ?? a.data.station;
      a.turn = count(`${gem ? a.data.task : a.spot}|${stopped}`); if (!gem && !stopped) free.push(a);
      looks.set(a.spot, (looks.get(a.spot) ?? true) && LOOKS.has(a.data.kind));
    }
    for (const a of free) a.of = groups.get(`${a.spot}|false`);
    for (const [spot, only] of looks) this.turns.set(spot, (this.turns.get(spot) ?? hash(spot) * TAU) + (this.kit.still ? 0 : dt * (only ? 0.16 : 0.5)));
  }
  #bird(a, dt) {
    const { kit } = this, { ink } = kit, d = a.data, stopped = Boolean(d.stopped), looks = LOOKS.has(d.kind) && !stopped;
    a.show = near(a.show, a.gone ? 0 : 1, a.gone ? 5 : 2.6, dt * kit.pace); if (a.gone && a.show < 0.02) { this.all.delete(a.id); return; }
    const v = a.live = near(a.live, stopped ? 0 : d.life ?? CALM, 2, dt), far = kit.still ? 0 : (1 - smooth(a.show)) * 14, hot = kit.marked(a.id) ? 1 : 0,
      colour = stopped ? ink.red : ink.kind(d.kind);
    if (!kit.still && !stopped) a.wing += dt * (looks ? 13 : 9) * (0.35 + 0.8 * v);
    const round = a.gem ? null : this.roundOf(a.spot), centre = P.copy(a.gem ?? round.at),
      angle = this.turns.get(a.spot) + (round && !stopped ? a.turn / a.of * TAU : 0),
      r = round ? Math.max(round.r, a.of * WIDE / TAU) : ORBIT;
    if (stopped) {                                                   // it has let itself down, in front of its gem
      a.at.copy(centre).addScaledVector(this.near, FRONT + BEHIND * a.turn).addScaledVector(UP, -1.1); D.set(0.35, -0.8, 0.5).normalize();
    } else {
      centre.addScaledVector(this.front, (a.gem ? -BEHIND * a.turn + (looks && !a.turn ? LOOKING : 0) : 0) + far);
      A.copy(this.across).multiplyScalar(r); B.copy(this.lean).multiplyScalar(r); const c = Math.cos(angle), s = Math.sin(angle);
      a.at.copy(centre).addScaledVector(A, c).addScaledVector(B, s);
      if (looks) D.copy(centre).sub(a.at).normalize(); else D.copy(A).multiplyScalar(-s).addScaledVector(B, c).normalize();
    }
    a.thing.anchor.copy(stopped || !a.gem ? a.at : a.gem); this.#body(a, { v, hot, colour, stopped });
    kit.lights.glow(a.at, (1 + 0.6 * v) * a.show, colour, 0.26 + 0.34 * v);
    if (stopped) this.#stopped(a); else if (a.gem && looks) this.#look(a, v, colour); else this.#cut(centre, a, { angle, v, colour }, dt);
    if (d.steps.length && !a.turn && far < 0.5) this.#steps(a.gem ?? a.at, a, stopped, v);
  }
  #body(a, { v, hot, colour, stopped }) {
    const { ink, now, dark } = this.kit, body = stopped ? ink.red : dark ? ink.pale : ink.text, roll = smooth((now - a.greeted) / ROLL) * TAU;
    X.crossVectors(UP, D).normalize(); Y.crossVectors(D, X); Q.setFromRotationMatrix(M.makeBasis(X, Y, D)).multiply(R.setFromAxisAngle(Z, roll));
    const i = this.bodies.add(a.at, SIZE * a.show * (1 + hot * 0.3), Q), lift = stopped ? -1.1 : 0.18 + (0.25 + 0.6 * v) * Math.sin(a.wing);
    this.bodies.set('aGem', i, lift, 0.2 + 0.35 * v + hot * 0.4, 0, 0);
    this.bodies.set('aTint', i, mix(body.r, colour.r, 0.55), mix(body.g, colour.g, 0.55), mix(body.b, colour.b, 0.55));
  }
  /** It works: a trail behind it, a thin ray to the gem as its tool, and chips that fall. A trail says how alive it is, so without a sign there is none. */
  #cut(centre, a, { angle, v, colour }, dt) {
    const { kit } = this, j = a.known ? this.trails.next() : -1, c = kit.seen(colour);
    if (j >= 0) { this.trails.set('aC', j, centre.x, centre.y, centre.z, angle - 0.25); this.trails.set('aU', j, A.x, A.y, A.z, 0.5 + 2.2 * v);
      this.trails.set('aV', j, B.x, B.y, B.z, 0.26); this.trails.set('aCol', j, c.r, c.g, c.b, a.show * (0.5 + 0.7 * v)); }
    if (!a.gem || v < 0.12 || a.show < 0.9) return; kit.lights.beam(a.at, a.gem, 0.05, 0.13, colour, 0.25 + 0.6 * v, a.known ? 'flow' : 'line', 3 + 5 * v);
    if (!a.known || kit.still || (a.due -= dt * v) > 0) return; a.due = 0.22 + 0.2 * kit.random();
    S.copy(a.gem); S.x += (kit.random() - 0.5) * 2.4; S.y -= 2.2 + kit.random() * 1.4; S.z += (kit.random() - 0.5) * 2.4;
    kit.sparks.fly(a.gem, S, colour, { seconds: 1.3, size: 0.16, arc: 0.9 });
  }
  /** It only looks: a cone of light that wanders over the gem. */
  #look(a, v, colour) {
    const { t } = this.kit, x = Math.sin(t * 0.6 + a.chance * 9), y = Math.cos(t * 0.8 + a.chance * 5); S.copy(a.gem); S.x += x * 0.5; S.y += y * 0.5;
    this.kit.lights.beam(a.at, S, 0.04, 0.85, colour, (0.22 + 0.4 * v) * a.show, 'line');
  }
  #steps(at, a, stopped, v) {
    const { kit } = this, { ink } = kit, j = this.dials.next(), k = kit.seen(stopped ? ink.red : kit.dark ? ink.mint : ink.violet), d = a.data;
    if (j < 0) return;
    this.dials.set('aPos', j, at.x, at.y, at.z, 1.62); this.dials.set('aCol', j, k.r, k.g, k.b, 0.95 * a.show);
    this.dials.set('aArg', j, 0, d.steps.length, d.step ?? -1, stopped ? 0 : 0.3 + v);
  }
  /** Impossible to miss: a red pillar and rings that keep calling, at the bird itself, for its task may have moved on. */
  #stopped(a) {
    const { lights, ink } = this.kit; S.copy(a.at); S.y += 26;
    lights.beam(a.at, S, 0.34, 0.05, ink.red, 0.9 * a.show, 'pillar'); lights.glow(a.at, 5, ink.red, 0.9 * a.show, 'call', a.chance);
  }
  things(out) { for (const a of this.all.values()) if (!a.gone) out.push(a.thing); }
  where(id) { return this.all.get(id)?.at ?? null; }
}
