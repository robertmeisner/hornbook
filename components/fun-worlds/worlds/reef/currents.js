// currents.js: the ways between the stations as currents in the water. One fish swims for each task that went that way in the last hour, so a school is
// much work and an empty current is none; amber fish swim back. Where nobody knows the hour, grey mist and dots that stand lie on the ways. An eddy is a
// station: the current rests there, and what waits piles up in it.
import * as THREE from 'three';
import { hash, near } from '../../stage/kit/ease.js';
import { WAYS, isBack, wayPoints } from './places.js';
import { fish, strip } from './shapes.js';

const PIECES = 40, SCHOOL = 900, SPARE = 6, HOUR = 3600000;          // SPARE: strips for ways nobody expected. More at once have only their fish
// one strip for each way, bent on the graphics card along 9 points that stand in uniforms
const KNOTS = 9, STRIPS = WAYS.length + SPARE;
const STREAM = {
  v: /* glsl */`attribute vec4 aWay, aTone; uniform vec3 uKnot[${STRIPS * KNOTS}]; varying vec3 vC, vW; varying float vKnown;
  varying vec4 vRun; varying vec2 vU;
  vec3 knot(int i) { int o = int(aWay.x + .5) * ${KNOTS}; return uKnot[o + clamp(i, 0, ${KNOTS - 1})]; }
  vec3 along(float k) {
    float f = clamp(k, 0., 1.) * ${KNOTS - 1}., i = min(floor(f), ${KNOTS - 2}.), t = f - i; int n = int(i); vec3 a = knot(n - 1), b = knot(n),
      c = knot(n + 1), d = knot(n + 2);
    return b + .5 * t * (c - a + t * (2. * a - 5. * b + 4. * c - d + t * (3. * (b - c) + d - a))); }
  void main() {
    float k = position.x; vec3 w = along(k), t = along(min(1., k + .02)) - along(max(0., k - .02)); vec4 m = viewMatrix * vec4(w, 1.);
    vec3 s = normalize(cross(mat3(viewMatrix) * t, m.xyz)); float wide = .3 + 1.15 * min(aWay.y, 1.3); m.xyz += s * position.y * max(wide, 3. * -m.z / uPx);
    gl_Position = projectionMatrix * m; vU = vec2(k, position.y); vRun = aWay; vC = aTone.rgb; vKnown = aTone.a; vW = w; }`,
  // aTone.a: 1 when the whole hour is known, less when a part of it is, 0 when nothing is
  f: /* glsl */`varying vec3 vC, vW; varying float vKnown; varying vec4 vRun; varying vec2 vU;
  void main() {
    float y = vU.y, power = vRun.y, hot = vRun.z, s = vU.x * vRun.w, ends = smoothstep(0., .08, vU.x) * smoothstep(1., .92, vU.x),
      run = uTime * (.7 + 1.5 * power);
    float bend_ = y + .25 * sin(s * .5 - run * .4), thread = n2(vec2(s * .32 - run, bend_ * 5. + vRun.x * 9.)) * .6
      + n2(vec2(s * .7 - run * 1.5, bend_ * 11.)) * .4;
    float body = pow(1. - y * y, 1.5), line = exp(-y * y * 26.) * smoothstep(.5, .2, abs(fract(s * 1.1) - .5) * 1.6);
    float a = body * smoothstep(.34, .8, thread) * (.10 + .55 * power) * step(.001, power) + body * power * .07 + line * mix(.13, .05, min(1., power * 3.))
      + hot * body * .35;
    float fog = 1. - vKnown, mist = body * smoothstep(.2, .75, n2(vec2(s * .5, y * 1.6 + s * .3 + uTime * .05))) * .34
      + smoothstep(.34, .2, length(vec2(fract(s * .7) - .5, y * .62))) * .5;
    vec3 c = mix(mix(vC, vec3(1.), .25 * thread * (1. - uDay)), mix(vec3(.62, .66, .8), vec3(.36, .38, .52), uDay), fog); a = mix(a, max(a, mist), fog);
    gl_FragColor = lay(c, a * ends * clear(vW) * mix(1., 1.5, uDay)); }`,
};
const FISH = {
  v: /* glsl */`attribute vec2 aFish; attribute vec4 aAt, aTint; attribute vec4 aDir; varying vec3 vC, vW, vN; varying vec2 vF; varying float vA;
  void main() {
    vec3 d = normalize(aDir.xyz), s = normalize(cross(d, vec3(0., 1., .001))), u = cross(s, d), p = position;
    float swing = sin(uTime * 9. + aDir.w * 40. - aFish.x * 3.5);
    p.z += swing * .11 * aFish.x * aFish.x; vW = aAt.xyz + (d * p.x + u * p.y + s * p.z) * aAt.w; vN = d * normal.x + u * normal.y + s * normal.z;
    vF = aFish; vC = aTint.rgb; vA = aTint.a;
    gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.); }`,
  f: /* glsl */`varying vec3 vC, vW, vN; varying vec2 vF; varying float vA;
  void main() {
    vec3 n = normalize(vN), v = normalize(cameraPosition - vW); float sky = .5 + .5 * n.y, rim = pow(1. - abs(dot(n, v)), 2.);
    vec3 night = mix(vC, vec3(1.), .28 * (1. - vF.x)) * (.55 + .6 * sky) + vC * rim * .5,
      day = mix(vC, vec3(1.), .08 + .25 * sky * (1. - vF.y)) * (.7 + .35 * sky);
    gl_FragColor = vec4(hazy(mix(night, day, uDay), vW), 1.) ; if (vA < .99 && h21(gl_FragCoord.xy) > vA) discard; }`,
};
const EDDY = {
  v: /* glsl */`attribute vec4 aAt, aTint, aInfo; varying vec2 vQ; varying vec4 vC, vI; varying vec3 vW;
  void main() { vQ = position.xy * 2.; vC = aTint; vI = aInfo; vW = aAt.xyz + vec3(vQ.x, vQ.y * .34, -vQ.y * .94) * aAt.w;
    gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.); }`,
  f: /* glsl */`varying vec2 vQ; varying vec4 vC, vI; varying vec3 vW;
  void main() {
    float r = length(vQ); if (r > 1.) discard; float a = atan(vQ.y, vQ.x), turn = a + 3.2 * r - uTime * (.12 + .5 * vI.x);
    float arms = pow(.5 + .5 * sin(turn * 3. + 1.5 * n2(vQ * 3.)), 3.), rim = exp(-pow((r - .86) * 13., 2.)),
      dots = smoothstep(.55, .9, sin(a * 40. - uTime * .3)) * rim;
    float l = (arms * smoothstep(1., .35, r) * smoothstep(.1, .5, r) * (.10 + .22 * vI.x) + rim * .26 + dots * .4) * vC.a
      + vI.y * exp(-pow((r - .3 - .7 * (1. - vI.y)) * 6., 2.));
    gl_FragColor = lay(vC.rgb, l * clear(vW)); }`,
};
const P = {}, D = {}, C = new THREE.Color(), clock = (time) => new Date(time).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

/** What the facts do not tell of the last hour, in words, or null when they tell all of it. `since` null with ways is a whole hour on record. */
export function gap(since, flows, time) {
  if (since === null) return flows.length ? null : { head: 'The last hour is not known',
    text: 'No way is given for it, so this picture cannot say whether something moved.' };
  return since > time - HOUR ? { head: `Known only since ${clock(since)}`, text: 'What moved before that is not told.' } : null;
}

export class Currents {
  /** ways: Map way → Path, shared with the tasks, which swim along them; spots: the arrangement of places.js. */
  constructor(kit, paint, ways, middles, spots) {
    Object.assign(this, { kit, paint, ways, middles, spots, known: 1, gap: null }); this.runs = WAYS.map((w, i) => this.#run(w, i));
    this.knots = Array.from({ length: STRIPS * KNOTS }, () => new THREE.Vector3()); const both = { side: THREE.DoubleSide };
    this.strips = kit.pool(kit.own(strip(PIECES)), { aWay: 4, aTone: 4 }, STRIPS, paint.light(STREAM, { uKnot: { value: this.knots } }, both), { order: 4 });
    this.fish = kit.pool(kit.own(fish()), { aAt: 4, aDir: 4, aTint: 4 }, SCHOOL, paint.solid(FISH, {}, both));
    this.eddies = kit.pool(kit.own(new THREE.PlaneGeometry(1, 1)), { aAt: 4, aTint: 4, aInfo: 4 }, 12, paint.light(EDDY, {}, both), { order: 5 });
    for (const r of this.runs) this.#lay(r);
  }
  #run(way, slot) {
    const path = this.ways[way] ??= this.kit.path(wayPoints(way, this.spots));
    return { way, slot, path, power: 0, goal: 0, count: 0, hot: 0, back: isBack(way), seed: hash(way),
      place: { id: `way:${way}`, along: Array.from({ length: 13 }, (_, i) => path.at(i / 12, new THREE.Vector3())), size: 0.35 } };
  }
  /** Bends the strip of a way along it. */
  #lay({ slot, path }) { if (slot < STRIPS) for (let i = 0; i < KNOTS; i++) path.at(i / (KNOTS - 1), this.knots[slot * KNOTS + i]); }
  /** Ways that no usual hour has come and go with their tasks. */
  #strange(flows) {
    const ways = flows.map((f) => f.id.slice(4)).filter((w) => !WAYS.includes(w));
    this.runs = this.runs.filter((r) => WAYS.includes(r.way) || ways.includes(r.way));
    for (const way of ways) if (!this.runs.some((r) => r.way === way)) {
      let slot = WAYS.length; while (this.runs.some((r) => r.slot === slot)) slot++;
      const r = this.#run(way, slot); this.runs.push(r); this.#lay(r);
    }
  }
  /** since: from when on the ways are known, or null; time: the hour that is shown. */
  tell(flows, instant, { since = null, time } = {}) {
    this.#strange(flows); this.gap = gap(since, flows, time);
    this.goal = !this.gap ? 1 : since === null ? 0 : 0.4; if (instant || this.kit.still) this.known = this.goal;
    // shortcut: more than SCHOOL fish at once are not drawn, raise it when an hour of one project moves that many tasks
    for (const r of this.runs) {
      const f = flows.find((x) => x.id === r.place.id); r.count = f?.count ?? 0; r.goal = f?.strength ?? 0; r.back = f?.back ?? isBack(r.way);
      if (instant || this.kit.still) r.power = r.goal;
    }
  }
  #tone(r) { const { ink } = this.kit; return r.back ? ink.amber : this.paint.ink(ink.station(r.way.split('>')[1])); }

  /** stations: Map key → { count, reach, pulse } of the eddies. */
  frame(dt, stations) {
    const { kit, strips, fish: pool, eddies } = this; strips.begin(); pool.begin(); eddies.begin();
    this.known = near(this.known, this.goal, 2, dt);
    for (const r of this.runs) {
      r.power = near(r.power, r.goal, 1.2, dt); r.hot = near(r.hot, kit.marked(`way:${r.way}`) ? 1 : 0, 8, dt);
      const { path } = r; C.copy(kit.seen(this.#tone(r)));
      const unused = r.back && !r.count && r.hot < 0.02 && r.power < 0.01, k = unused || r.slot >= STRIPS ? -1 : strips.next();
      r.place.hidden = unused;                                        // nobody can mean what cannot be seen
      if (k >= 0) { strips.set('aWay', k, r.slot, r.power, r.hot, path.length); strips.set('aTone', k, C.r, C.g, C.b, this.known); }
      const wide = 0.22 + 0.62 * Math.min(1.2, r.power), size = 0.72 + 0.2 * Math.min(1, r.power);
      kit.travellers(r.count, kit.t, (0.9 + 1.3 * r.power) / path.length, (share, j) => {
        const n = pool.next(); if (n < 0) return; const a = hash(`${r.way}${j}`), b = hash(`${j}${r.way}`), on = Math.min(1, share * 14, (1 - share) * 14);
        path.at(share, P); path.ahead(share, D);
        P.x += (a - 0.5) * wide * 1.4; P.y += (b - 0.5) * wide * 2 + Math.sin(kit.t * 1.3 + a * 20) * 0.08; P.z += (a + b - 1) * wide * 1.6;
        pool.set('aAt', n, P.x, P.y, P.z, size * on * (1 + r.hot * 0.4)); pool.set('aDir', n, D.x, D.y, D.z, a); pool.set('aTint', n, C.r, C.g, C.b, 1);
      });
    }
    for (const [key, s] of stations) {
      const n = eddies.next(), at = this.middles[key], c = kit.seen(this.paint.ink(kit.ink.station(key))), hot = kit.marked(`station:${key}`) ? 0.7 : 0;
      eddies.set('aAt', n, at.x, at.y - 0.4, at.z, s.reach + 0.9); eddies.set('aTint', n, c.r, c.g, c.b, (s.count ? 1 : s.count === null ? 0.2 : 0.45) + hot);
      eddies.set('aInfo', n, Math.min(1, (s.count ?? 0) / 20), s.pulse);
    }
    strips.end(); pool.end(); eddies.end();
  }
  things() { return this.runs.map((r) => r.place); }
}
