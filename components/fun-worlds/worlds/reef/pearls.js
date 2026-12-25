// pearls.js: a landed task that waits for its acceptance is a pearl. It draws the pearls and carries each one on its way: held under the whale while the
// news come in, curled out of the lights the whale sheds, sinking to where it waits, and at last down to its own place on the coral.
import * as THREE from 'three';
import { near, smooth, spring } from '../../stage/kit/ease.js';
import { Clay } from './clay.js';
import { FALL, FORMS, SETTLE, clinging, leaves, rateOf, settling, sinking } from './leap.js';

const ROOM = 200, THREADS = 60;
// aAt: place, size · aTint: colour, how visible · aMind: chance, stopped, picked, how fresh its light still is
const PEARL = {
  v: /* glsl */`attribute vec4 aAt, aTint, aMind; varying vec3 vW, vN, vC; varying vec4 vM; varying float vA;
  void main() { vN = normal; vW = aAt.xyz + position * aAt.w; vC = aTint.rgb; vA = aTint.a; vM = aMind;
    gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.); }`,
  f: /* glsl */`varying vec3 vW, vN, vC; varying vec4 vM; varying float vA;
  void main() {
    if (vA < .99 && h21(gl_FragCoord.xy) > vA) discard;
    vec3 n = normalize(vN), v = normalize(cameraPosition - vW); float in_ = max(dot(n, v), 0.), rim = pow(1. - in_, 2.2), sky = .5 + .5 * n.y;
    // mother-of-pearl: its colours lie in thin skins and wander with the angle one looks from
    vec3 nacre = .5 + .5 * cos(6.2832 * (vec3(0., .36, .68) + in_ * .75 + n.y * .22 + n.x * .12 + vM.x + uTime * .015));
    // the coil of light it was made of; it shines while the pearl is new and stays as a faint line
    float a = atan(n.z, n.x) + n.y * 4.6 - uTime * .35 + vM.x * 20., coil = pow(.5 + .5 * sin(a * 2.), 14.) * (1. - n.y * n.y);
    float shine = pow(max(dot(n, normalize(v + vec3(-.35, 1.25, .1))), 0.), 70.), soft = pow(max(dot(n, normalize(v + vec3(-.3, 1.1, .1))), 0.), 9.);
    vec3 skin = vec3(.95, .94, 1.) + (nacre - .55) * .30;
    vec3 night = mix(skin, vC, .08) * mix(vec3(.40, .38, .78), vec3(1.04), smoothstep(.05, .95, sky));
    night += vC * (rim * .70 + coil * (.04 + .34 * vM.w)) + soft * .16 + shine * .9 + vC * vM.w * .35;
    vec3 day = mix(vec3(1.) + (nacre - .6) * .30, vC, .06 + .20 * (1. - sky)) * (.70 + .36 * sky); day = mix(day, vC * .82, smoothstep(.16, .9, rim) * .92);
    day = mix(day, vC, coil * (.05 + .35 * vM.w)) + shine * .6;
    vec3 c = mix(night, day, uDay); c = mix(c, uRed * (.45 + .6 * sky), vM.y * .75); c += vM.z * mix(.10, .05, uDay);
    float k; rings(vW, k); c += vC * k * .2; gl_FragColor = vec4(hazy(c, vW), 1.); }`,
};
const A = new THREE.Vector3(), EYE = new THREE.Vector3(), AIR = { seconds: 2, size: 0.09, bubble: true };

export class Pearls {
  /** whale: who carries the held ones, spray: where the bubbles fly, eye: where the eye is. */
  constructor(kit, paint, whale, { spray, eye }) {
    Object.assign(this, { kit, whale, spray, eye, threads: 0 });
    this.pool = kit.pool(kit.own(new Clay(0).ball([0, 0, 0], 1, 16, 24).geometry()), { aAt: 4, aTint: 4, aMind: 4 }, ROOM, paint.solid(PEARL));
  }
  begin() { this.pool.begin(); this.threads = 0; }
  end() { this.pool.end(); }

  // ----- the way of a pearl. An actor of the swarm carries it as its `tale` while it lasts -----
  #tale(a) { a.trip &&= a.leaving ? a.trip : null; return a.tale ??= { from: new THREE.Vector3(), spot: new THREE.Vector3() }; }
  /** Its landing is through, but the word of it has not come yet: it stays number i of n under the whale. */
  hold(a, i, n, coral) { const t = this.#tale(a); if (t.kind !== 'held') t.from.copy(a.at); t.kind = 'held'; t.i = i; t.n = n; t.coral = coral ?? t.coral; }
  /** The leap begins: number i of n becomes a pearl at `spot`. */
  shed(a, i, n, spot, fast) {
    const t = this.#tale(a); t.kind = 'curl'; t.i = i; t.n = n; t.rate = rateOf(fast); t.start = this.kit.now; t.end = leaves(i, n);
    t.from.copy(a.at); t.spot.set(...spot);
  }
  /** Accepted: down to `place` on the coral, `wait` seconds from now. A pearl that is still being made is finished first. */
  accept(a, place, wait, fast) {
    if (a.tale?.kind === 'held' || a.tale?.kind === 'curl') { a.tale.coral = place; return; }
    this.#tale(a).coral = place; this.#settle(a, wait, rateOf(fast));
  }
  #settle(a, wait, rate) { const t = a.tale; t.kind = 'coral'; t.start = this.kit.now + wait / rate; t.rate = rate; t.from.copy(a.at); }

  /** Carries it on. home: where it will wait. Answers true in the picture in which it touches the coral. */
  carry(a, home, dt) {
    const t = a.tale, time = (this.kit.now - t.start) * t.rate; if (a.trip) a.trip.k = 0;
    // its place under the whale is kept in the tale and not in a.at, which the cast pulls towards the station in every picture
    if (t.kind === 'held') { this.whale.carried(t.i, t.n, A); clinging(t.from, A, a.at, dt); return false; }
    if (t.kind === 'curl') {
      const k = smooth(time, 0.25, 2.5), late = t.n > 1 ? t.i / (t.n - 1) * 0.35 : 0; a.pearl = spring((time - FORMS[0] - late) / (FORMS[1] - FORMS[0]));
      a.at.x = t.from.x + (t.spot.x - t.from.x) * k; a.at.z = t.from.z + (t.spot.z - t.from.z) * k + Math.sin(k * Math.PI) * 2.5;
      a.at.y = t.from.y + (t.spot.y - t.from.y) * k ** 1.3; a.fresh = smooth(time, FORMS[0] - 0.6, FORMS[0] + 0.3);
      if (time < t.end) return false; a.pearl = 1; if (a.leaving) this.#settle(a, 0, t.rate);
      else { t.kind = 'sink'; t.start = this.kit.now; t.from.copy(a.at); } return false;
    }
    if (t.kind === 'sink') {
      const k = Math.min(1, time / FALL); sinking(k, t.from, home, a.seed, a.at); this.#air(a, dt, t.rate); if (k >= 1) a.tale = null; return false;
    }
    if (time < 0) return false; const k = Math.min(1, time / SETTLE); a.pearl = near(a.pearl, 1, 9, dt);
    EYE.copy(this.eye).sub(t.coral).normalize(); settling(k, t.from, t.coral, a.seed, a.at, EYE);
    this.#air(a, dt, t.rate); a.small = 1 - smooth(k, 0.7, 1) * 0.55; if (k < 1) return false; a.tale = null; if (a.trip) a.trip.k = 1; return true;
  }
  /** A thread of tiny bubbles stands over each one that sinks. */
  #air(a, dt, rate) {
    a.air = (a.air ?? 0) - dt * Math.min(2, rate); if (a.air > 0 || this.kit.still) return;
    const { random, ink } = this.kit; a.air = 0.11 + random() * 0.08;
    A.set(a.at.x + (random() - 0.5) * 0.16, a.at.y + a.size * 0.6, a.at.z); AIR.seconds = 1.5 + random(); AIR.size = 0.05 + random() * 0.07;
    this.up ??= new THREE.Vector3(); this.up.set(A.x + (random() - 0.5) * 0.3, A.y + 1.6 + random(), A.z); this.spray.fly(A, this.up, ink.pale, AIR);
  }

  /** One pearl in this picture. radius, colour, shown 0..1, bad: its agent stopped, pick: pointed at, fresh: how much its light still shines.
   *  Answers false when there is no room for it. */
  put(at, radius, colour, shown, seed, bad, pick, fresh) {
    const { pool } = this, there = shown > 0.01 && radius > 0.01, i = there ? pool.next() : -1; if (i < 0) return !there; const c = this.kit.seen(colour);
    pool.set('aAt', i, at.x, at.y, at.z, radius); pool.set('aTint', i, c.r, c.g, c.b, shown); pool.set('aMind', i, seed, bad, pick, fresh);
    return true;
  }
  /** What waits hangs on a hair of light from above, until somebody says yes. */
  thread(at, radius, colour, shown) {
    if (this.threads >= THREADS) return; this.threads++; A.set(at.x, at.y + radius + 1.9, at.z);
    this.kit.lights.beam(at, A, 0.045, 0.02, colour, 0.55 * shown, 'pillar');
  }
}
