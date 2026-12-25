// birds.js: the agents. Each is a bird of glass at the gem of its task: who builds or writes flies round it and cuts, who reviews or asks hovers and looks.
import * as THREE from 'three';
import { mix, near, smooth } from '../../stage/kit/ease.js';
import { TRAIL, DIAL } from './light.js';
import { CROWN } from './places.js';
import { birdShape, strip } from './shapes.js';

const LOOKS = new Set(['question', 'review', 'check']);              // kinds of work that look and change nothing
const MOST = 80, ORBIT = 2.05, SIZE = 0.98, ROLL = 0.9;              // ROLL: seconds of the roll with which a bird greets
const P = new THREE.Vector3(), X = new THREE.Vector3(), Y = new THREE.Vector3(), D = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0),
  M = new THREE.Matrix4(), Q = new THREE.Quaternion(), R = new THREE.Quaternion(), Z = new THREE.Vector3(0, 0, 1), S = new THREE.Vector3();

export class Birds {
  /** glass: makes the material; placeOf(key): where the gem of a task is, or null. */
  constructor(kit, { glass, tall, placeOf }) {
    Object.assign(this, { kit, tall, placeOf, all: new Map() });
    this.bodies = kit.crowd(kit.own(birdShape()), glass({ BIRD: 1 }), MOST, { data: { aGem: 4, aTint: 3 }, order: 6 });
    this.trails = kit.pool(kit.own(strip(26)), { aC: 4, aU: 4, aV: 4, aCol: 4 }, MOST, kit.light(TRAIL, {}, { side: THREE.DoubleSide }), { order: 6 });
    this.dials = kit.pool(kit.own(new THREE.PlaneGeometry(1, 1)), { aPos: 4, aCol: 4, aArg: 4 }, MOST, kit.light(DIAL), { order: 7 });
  }
  sync(agents, instant) {
    const seen = new Set(), count = new Map(); this.crews = count;
    for (const data of agents) {
      seen.add(data.id); let a = this.all.get(data.id);
      if (!a) {
        a = { id: data.id, angle: this.kit.hash(data.id) * 6.28, tilt: this.kit.hash(`${data.id}x`), show: instant ? 1 : 0, live: 0.5, wing: 0,
          due: 0, greeted: -9,
          at: new THREE.Vector3() };
        // one points at the bird, but its label hangs on the gem, which rests: so nobody reads the number of one task at another
        a.thing = { id: data.id, at: a.at, size: 1.2, anchor: new THREE.Vector3(), side: this.tall ? 'left' : undefined,
          rank: this.tall ? 430 : undefined };                       // on a phone the names of the stations come first
        this.all.set(data.id, a);
      }
      const k = data.task ?? ''; a.data = data; a.gone = false; a.turn = count.get(k) ?? 0; count.set(k, a.turn + 1);
    }
    for (const a of this.all.values()) if (!seen.has(a.id)) a.gone = true;
  }
  /** Somebody chose it: it rolls once. */
  greet(id) { const a = this.all.get(id); if (a && !a.data.stopped && !this.kit.still) a.greeted = this.kit.now; }

  frame(dt) {
    const all = [this.bodies, this.trails, this.dials]; for (const c of all) c.begin(); for (const a of this.all.values()) this.#bird(a, dt);
    for (const c of all) c.end();
  }
  #bird(a, dt) {
    const { kit } = this, { ink } = kit, d = a.data, stopped = Boolean(d.stopped), home = (d.task && this.placeOf(d.task)) || null,
      centre = home ? P.set(home.x, home.y, home.z) : P.set(...CROWN), looks = LOOKS.has(d.kind);
    a.show = near(a.show, a.gone ? 0 : 1, a.gone ? 5 : 2.6, dt * kit.pace); if (a.gone && a.show < 0.02) { this.all.delete(a.id); return; }
    const v = a.live = near(a.live, stopped ? 0 : d.life ?? 0.6, 2, dt), step = kit.still || stopped ? 0 : dt, far = (1 - smooth(a.show)) * 14,
      hot = kit.marked(a.id) ? 1 : 0, colour = stopped ? ink.red : ink.kind(d.kind), r = ORBIT + (looks ? 0.75 : 0.12 * a.turn) + far;
    a.angle += step * (looks ? 0.16 : 0.3 + 1.1 * v); a.wing += step * (looks ? 13 : 9) * (0.35 + 0.8 * v);
    const lean = 0.45 + a.tilt * 0.6 + a.turn * 1.05, vy = Math.sin(lean) * r * 0.82, vz = Math.cos(lean) * r, c = Math.cos(a.angle), s = Math.sin(a.angle);
    a.at.set(centre.x + r * c, centre.y + vy * s, centre.z + vz * s); a.thing.anchor.copy(centre);
    if (looks) D.copy(centre).sub(a.at).normalize(); else D.set(-r * s, vy * c, vz * c).normalize();
    if (stopped) { a.at.set(centre.x + 0.5, centre.y - 1.9 - a.turn, centre.z + 1); D.set(0.35, -0.8, 0.5).normalize(); }     // it has let itself down
    this.#body(a, { v, hot, colour, stopped });
    kit.lights.glow(a.at, (1 + 0.6 * v) * a.show, colour, 0.26 + 0.34 * v);
    if (stopped) this.#stopped(centre, a); else if (looks) this.#look(centre, a, v, colour); else this.#cut(centre, a, { r, vy, vz, v, colour }, dt);
    if (d.steps.length && !a.turn && far < 0.5) this.#steps(centre, a, stopped, v);
  }
  #body(a, { v, hot, colour, stopped }) {
    const { ink, now, dark } = this.kit, body = stopped ? ink.red : dark ? ink.pale : ink.text, roll = smooth((now - a.greeted) / ROLL) * Math.PI * 2;
    X.crossVectors(UP, D).normalize(); Y.crossVectors(D, X); Q.setFromRotationMatrix(M.makeBasis(X, Y, D)).multiply(R.setFromAxisAngle(Z, roll));
    const i = this.bodies.add(a.at, SIZE * a.show * (1 + hot * 0.3), Q), lift = stopped ? -1.1 : 0.18 + (0.25 + 0.6 * v) * Math.sin(a.wing);
    this.bodies.set('aGem', i, lift, 0.2 + 0.35 * v + hot * 0.4, 0, 0);
    this.bodies.set('aTint', i, mix(body.r, colour.r, 0.55), mix(body.g, colour.g, 0.55), mix(body.b, colour.b, 0.55));
  }
  /** It works on the gem: a trail behind it, a thin ray as its tool, and chips that fall. */
  #cut(centre, a, { r, vy, vz, v, colour }, dt) {
    const { kit } = this, j = this.trails.next(), c = kit.seen(colour);
    if (j >= 0) { this.trails.set('aC', j, centre.x, centre.y, centre.z, a.angle - 0.25); this.trails.set('aU', j, r, 0, 0, 0.5 + 2.2 * v);
      this.trails.set('aV', j, 0, vy, vz, 0.26); this.trails.set('aCol', j, c.r, c.g, c.b, a.show * (0.5 + 0.7 * v)); }
    if (v < 0.12 || a.show < 0.9) return; kit.lights.beam(a.at, centre, 0.05, 0.13, colour, 0.25 + 0.6 * v, 'flow', 3 + 5 * v);
    if (kit.still || (a.due -= dt * v) > 0) return; a.due = 0.22 + 0.2 * kit.random();
    S.set(centre.x + (kit.random() - 0.5) * 2.4, centre.y - 2.2 - kit.random() * 1.4, centre.z + (kit.random() - 0.5) * 2.4);
    kit.sparks.fly(centre, S, colour, { seconds: 1.3, size: 0.16, arc: 0.9 });
  }
  /** It only looks: a cone of light that wanders over the gem. */
  #look(centre, a, v, colour) {
    const { t } = this.kit, x = Math.sin(t * 0.6 + a.tilt * 9), y = Math.cos(t * 0.8 + a.tilt * 5);
    S.set(centre.x + x * 0.5, centre.y + y * 0.5, centre.z);
    this.kit.lights.beam(a.at, S, 0.04, 0.85, colour, (0.22 + 0.4 * v) * a.show, 'line');
  }
  #steps(centre, a, stopped, v) {
    const { kit } = this, { ink } = kit, j = this.dials.next(), k = kit.seen(stopped ? ink.red : kit.dark ? ink.mint : ink.violet), d = a.data;
    if (j < 0) return;
    this.dials.set('aPos', j, centre.x, centre.y, centre.z, 1.62); this.dials.set('aCol', j, k.r, k.g, k.b, 0.95 * a.show);
    this.dials.set('aArg', j, 0, d.steps.length, d.step ?? -1, stopped ? 0 : 0.3 + v);
  }
  /** Impossible to miss: a red pillar and rings that keep calling. */
  #stopped(centre, a) {
    const { lights, ink } = this.kit; S.set(centre.x, centre.y + 26, centre.z);
    lights.beam(centre, S, 0.34, 0.05, ink.red, 0.9 * a.show, 'pillar'); lights.glow(centre, 5, ink.red, 0.9 * a.show, 'call', a.tilt);
  }
  things(out) { for (const a of this.all.values()) if (!a.gone) out.push(a.thing); }
  where(id) { return this.all.get(id)?.at ?? null; }
}
