// water.js: the water itself. Paint gives every material of the reef the same water, haze and rings of light; Sea draws floor, surface, rays, kelp, plankton.
import * as THREE from 'three';
import { dice, near } from '../../stage/kit/ease.js';
import { farSeat, floor } from './places.js';
import { ground, kelp, stones } from './shapes.js';

// The water has colours of its own; everything that means something takes the inks of the kit. Only the magenta of building is an orchid in the light look:
// seen through pale blue water the ink of the kit reads as red, and red is kept for what failed.
const WATERS = {
  dark: { uHigh: '#3148b8', uMidst: '#15123f', uLow: '#07060e', uGleam: '#5f86ff', uRock: '#1a1440', uShade: '#0b0920', uSkin: '#1b1850', uBelly: '#42429a',
    uMag: '#ff4fa3' },
  light: { uHigh: '#f6fbff', uMidst: '#a5dcee', uLow: '#b9b2ea', uGleam: '#fffbe8', uRock: '#cdbfe6', uShade: '#8f8fd6', uSkin: '#3f3b8c', uBelly: '#b9b7ea',
    uMag: '#b425cf' },
};
const RINGS = 4, FALLS = 6;                                         // rings of light at once, shafts of light where something breaks the surface

/** Stands in front of every shader here, after COMMON of the kit. uDay is 1 in the light look, uTime rests in reduced motion, uNow never does. */
const HEAD = /* glsl */`
uniform float uFog, uSun, uTrouble, uLoad, uSurge, uCeiling, uCalm;
uniform vec3 uHigh, uMidst, uLow, uGleam, uRock, uShade, uSkin, uBelly, uDawn, uDoor;
uniform float uRingHow[${RINGS}]; uniform vec4 uWhale, uBreach, uRing[${RINGS}]; uniform vec3 uRingTint[${RINGS}];
// open water in a direction: bright above, dark below; morning and evening tint the top, trouble takes the colour out of it
vec3 water(vec3 d) {
  float h = d.y; vec3 top = uHigh + uDawn * (.35 + .65 * smoothstep(0., .9, h));
  vec3 c = mix(uMidst, top, smoothstep(-.06, .95, h) * mix(.55 + uSun * .45, 1., uDay)); c = mix(c, uLow, smoothstep(.1, -.5, h));
  c += uGleam * pow(max(h, 0.), 5.) * mix(.35 + .4 * uSun, .25, uDay);
  return mix(c, vec3(dot(c, vec3(.3, .5, .2))) * mix(.8, .94, uDay), uTrouble * .4);
}
// seconds since something broke through the surface at uBreach.xy; uBreach.w: how hard, below 0 in the replay, where all goes quicker
float since() { float t = uNow - uBreach.z; return uBreach.w < 0. ? t * 3.2 : t; }
float haze(float l) { return exp(-pow(l * uFog, 1.7)); }
vec3 hazy(vec3 c, vec3 w) { vec3 v = w - cameraPosition; float l = length(v); return mix(water(v / l), c, haze(l)); }
float clear(vec3 w) { return haze(length(w - cameraPosition)); }
// how old work is: cyan long ago, violet, magenta lately
vec3 heat(float t) { return t < .5 ? mix(uCya, uVio, t * 2.) : mix(uVio, uMag, t * 2. - 1.); }
// rings of light that run through the reef when something happens; k: how bright, the answer: in which colour
vec3 rings(vec3 w, out float k) {
  vec3 s = vec3(0.); k = 0.;
  for (int i = 0; i < ${RINGS}; i++) {
    float t = uNow - uRing[i].w; if (t < 0. || t > 9.) continue; float d = distance(w, uRing[i].xyz) - t * 7.;
    float g = exp(-d * d * (d > 0. ? .9 : .06)) * (1. - t / 9.) * uCalm * uRingHow[i]; s += uRingTint[i] * g; k += g;
  }
  return s;
}
// the net of light that waves throw
float net(vec2 p, float t) {
  float s = 0.; vec2 q = p;
  for (int i = 0; i < 3; i++) {
    q += vec2(sin(q.y * 1.3 + t + float(i)), cos(q.x * 1.1 - t * .8)) * .7; s += 1. / (.35 + 9. * abs(sin(q.x * .9) + cos(q.y * .8))); q *= 1.35;
  }
  return s * .33;
}
`;

/** The materials of this world and the numbers they share. */
export class Paint {
  constructor(kit, ceiling, door) {
    this.kit = kit; this.turn = 0; this.magenta = new THREE.Color();
    this.look = { uFog: { value: kit.tall ? 0.009 : 0.0125 },
      uSun: { value: 0.4 }, uTrouble: { value: 0 }, uLoad: { value: 0.3 }, uSurge: { value: -99 }, uCalm: { value: 1 },
      uCeiling: { value: ceiling }, uDoor: { value: new THREE.Vector3(...door) }, uDawn: { value: new THREE.Vector3() }, uWhale: { value: new THREE.Vector4() },
      uBreach: { value: new THREE.Vector4(0, 0, -99, 0) },
      uRing: { value: Array.from({ length: RINGS }, () => new THREE.Vector4(0, 0, 0, -99)) },
      uRingHow: { value: new Float32Array(RINGS).fill(1) },
      uRingTint: { value: Array.from({ length: RINGS }, () => new THREE.Vector3()) } };
    for (const k of Object.keys(WATERS.dark)) this.look[k] = { value: new THREE.Vector3() };
    this.wear();
  }
  wear() {
    for (const [k, c] of Object.entries(WATERS[this.kit.dark ? 'dark' : 'light'])) {
      const n = Number.parseInt(c.slice(1), 16); this.look[k].value.set((n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
    }
    const { x, y, z } = this.look.uMag.value; this.magenta.setRGB(x, y, z);
  }
  /** An ink of the kit as this water shows it. */
  ink(colour) { return colour === this.kit.ink.magenta ? this.magenta : colour; }
  light({ v, f }, own = {}, options = {}) { return this.kit.light({ v: HEAD + v, f: HEAD + f }, { ...this.look, ...own }, options); }
  solid({ v, f }, own = {}, options = {}) { return this.kit.solid({ v: HEAD + v, f: HEAD + f }, { ...this.look, ...own }, options); }
  /** A ring of light runs out from a place through everything. how: how bright, 0..1 */
  ring(at, colour, how = 1) {
    const k = this.turn, c = this.kit.seen(colour); this.turn = (k + 1) % RINGS; this.look.uRing.value[k].set(at.x, at.y, at.z, this.kit.now);
    this.look.uRingTint.value[k].set(c.r, c.g, c.b); this.look.uRingHow.value[k] = how;
  }
  /** Something breaks through the surface: a ring runs over it, foam lies on it, and the light of the sky falls in. */
  breach(x, z, hard, fast) { this.look.uBreach.value.set(x, z, this.kit.now, fast ? -hard : hard); }
  surge() { this.look.uSurge.value = this.kit.now; }
  /** Another hour, another picture: what happened before has left no trace. */
  calm() { const u = this.look; u.uSurge.value = u.uBreach.value.z = -99; for (const r of u.uRing.value) r.w = -99; }
}

const BACKDROP = {
  v: `varying vec3 vD; void main() { vD = position; gl_Position = (projectionMatrix * mat4(mat3(viewMatrix)) * vec4(position, 1.)).xyww; }`,
  f: `varying vec3 vD; void main() { gl_FragColor = vec4(water(normalize(vD)) + (h21(gl_FragCoord.xy) - .5) * .014, 1.); }`,
};
const GROUND = {
  v: `varying vec3 vW, vN; void main() { vW = position; vN = normal; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.); }`,
  f: /* glsl */`varying vec3 vW, vN;
  void main() {
    vec3 n = normalize(vN); float up = .5 + .5 * n.y, r = length(vW.xz); vec3 c = mix(uShade, uRock, up * up) * mix(.55, 1., uDay);
    c *= .8 + (n2(vW.xz * 1.7) * .5 + n2(vW.xz * 6.) * .25) * .4;
    float k; vec3 g = rings(vW, k); c += mix(uVio * k, g, .3) * mix(.16, .1, uDay);
    c += net(vW.xz * .32, uTime * .6) * uGleam * mix(.10 + .1 * uSun, .16, uDay) * n.y;
    float w = distance(vW, uWhale.xyz); c += mix(uCya, uVio, .4) * uWhale.w * exp(-w * w * .006) * mix(.3, 0., uDay);
    c += mix(uVio, uMag, .4) * exp(-r * r * .004) * mix(.16, .02, uDay);
    gl_FragColor = vec4(hazy(c, vW), 1.); }`,
};
// the surface from below, with the golden door through which versions leave the water
const SURFACE = {
  v: `varying vec3 vW; void main() { vW = position; vW.y = uCeiling; gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.); }`,
  f: /* glsl */`varying vec3 vW;
  void main() {
    float t = uNow - uSurge, r = distance(vW.xz, uDoor.xz), s = net(vW.xz * .2, uTime * .5) + .6 * net(vW.xz * .47 + 3., uTime * .7), f = exp(-r * r * .0011);
    vec3 c = mix(uHigh + uDawn, vec3(1.), .22 + .5 * uDay); float a = s * mix(.13 + .3 * uSun + .08 * uWork, .5, uDay) * f + f * mix(.10, .25, uDay);
    float door = exp(-r * r * .035); vec3 sun = mix(uGold, vec3(1.), .25 + .45 * uDay); c = mix(c, sun, min(1., door * 1.2));
    a += door * (.35 + .5 * s) * .8;
    if (t > 0. && t < 8.) { float d = r - t * 9., g = exp(-d * d * (d > 0. ? .8 : .035)) * (1. - t / 8.) * uCalm; c = mix(c, sun, min(1., g));
      a += g * (.7 + s) * exp(-r * r * .0004); }
    float b = since(), hard = abs(uBreach.w); if (b > 0. && b < 6. && hard > 0.) {
      float q = distance(vW.xz, uBreach.xy), d = q - b * 5.5, fade = 1. - b / 6.,
        lace = n2(vW.xz * 1.5 + b) * .6 + n2(vW.xz * 4. - b) * .4;
      float ring = exp(-d * d * (d > 0. ? 1.4 : .10)) * (.45 + .55 * cos(min(d, 0.) * 1.9)) * fade * fade,
        froth = exp(-q * q * .055) * smoothstep(.25, .6, lace) * (1. - smoothstep(.8, 3.4, b));
      float l = (ring * (.6 + s * .7) + froth * .55) * hard * mix(uCalm, 1., .5);
      c = mix(c, mix(vec3(.86, .97, 1.), vec3(1.), uDay), min(1., l * 1.6)); a += l; }
    gl_FragColor = lay(c, min(1., a) * mix(clear(vW), 1., .3)); }`,
};
const RAYS = {
  v: /* glsl */`attribute vec4 aRay; varying vec2 vU; varying vec3 vW; varying float vS;
  void main() {
    vec3 top = vec3(aRay.x, uCeiling, aRay.y) + vec3(uBreach.x, 0., uBreach.y) * step(1.5, aRay.w),
      to = normalize(vec3(cameraPosition.x - top.x, 0., cameraPosition.z - top.z)), side = vec3(to.z, 0., -to.x);
    vec3 p = top + vec3(.22, -1., .12) * position.x * (uCeiling - 2.) + side * position.y * .5 * aRay.z * (1. + position.x * .9);
    vU = vec2(position.y, position.x); vW = p; vS = aRay.w; gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.); }`,
  f: /* glsl */`varying vec2 vU; varying vec3 vW; varying float vS;
  void main() {
    float t = uNow - uSurge, s = t > 0. && t < 6. ? (1. - t / 6.) * smoothstep(0., .4, t) * uCalm : 0.;
    float a = pow(max(0., 1. - abs(vU.x)), 2.) * pow(1. - vU.y, 1.3) * smoothstep(0., .06, vU.y) * (.55 + .45 * sin(uTime * (.2 + vS * .3) + vS * 30.));
    a *= mix(.06 + .11 * uSun + .06 * uWork, .3, uDay) * (1. + s * 5.);
    vec3 c = mix(mix(uHigh + uDawn, vec3(1.), .25 + .6 * uDay), uGold, s * .7);
    // the rays with a number above 2 stand only where something breaks through the surface, for a moment
    if (vS > 1.5) { float b = since(); if (b <= 0. || b > 4.) discard;
      c = mix(vec3(.75, .95, 1.), vec3(1.), .35 + .5 * uDay);
      a = pow(max(0., 1. - abs(vU.x)), 1.6) * pow(1. - vU.y, 1.1) * smoothstep(0., .3, b) * (1. - smoothstep(1.2, 4., b)) * abs(uBreach.w)
        * (.7 + .3 * sin(uNow * (1. + fract(vS) * 2.) + vS * 9.)) * mix(.26, .75, uDay); }
    vec4 l = lay(c, a); l.a *= .5; gl_FragColor = l; }`,
};
// plankton: how fast it drifts is the load of the computer, how much of it glows is the work
const PLANKTON = {
  v: /* glsl */`attribute float aSeed; varying vec3 vC; varying float vA;
  void main() {
    vec3 box = vec3(60., uCeiling, 56.), p = position * box; p.x += uTime * (.2 + 1.3 * uLoad); p.y += sin(uTime * .4 + aSeed * 40.) * .5 - uTime * .12;
    p.z += sin(uTime * .23 + aSeed * 70.) * .8; vec3 o = vec3(cameraPosition.x, uCeiling * .5, cameraPosition.z); p = mod(p - o + box * .5, box) + o - box * .5;
    vec4 m = viewMatrix * vec4(p, 1.); gl_Position = projectionMatrix * m; float on = smoothstep(aSeed - .1, aSeed + .1, .18 + uWork * .85);
    vC = mix(mix(uHigh, vec3(1.), .5), heat(fract(aSeed * 7.)), .45 * on);
    vA = (mix(.08, .16, uDay) + mix(.26, .3, uDay) * on * (.7 + .3 * sin(uTime + aSeed * 60.))) * clear(p) * smoothstep(1.5, 5., -m.z);
    gl_PointSize = min(9., uPx * (.05 + aSeed * .05 + .03 * on) / -m.z * 2. + .6); }`,
  f: `varying vec3 vC; varying float vA; void main() { gl_FragColor = lay(vC, max(0., 1. - length(gl_PointCoord - .5) * 2.) * vA); }`,
};
// kelp between the eye and the reef sinks back into the floor, so that it never stands there like a wall
const KELP = {
  v: /* glsl */`attribute vec2 aBlade; attribute vec3 aFoot; varying vec3 vW; varying float vT;
  void main() {
    vec3 p = position; float t = aBlade.x, k = t * t; p.x += k * (uLoad * 1.9 + sin(uTime * .8 - t * 3. + aBlade.y * 6.) * (.5 + uLoad * .5));
    p.z += k * cos(uTime * .6 - t * 2.5 + aBlade.y * 9.) * .5; p.y -= k * uLoad * .7;
    float far = distance(aFoot.xz, cameraPosition.xz), up = smoothstep(.55, .85, far / max(1., length(cameraPosition.xz))) * smoothstep(8., 15., far);
    p = mix(aFoot, p, vec3(.3 + .7 * up, up, .3 + .7 * up)); vT = t; vW = p;
    gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.); }`,
  f: /* glsl */`varying vec3 vW; varying float vT;
  void main() { gl_FragColor = vec4(hazy(mix(uShade, mix(uVio, uCya, vT), mix(.10 + .28 * vT, .35 + .3 * vT, uDay)), vW), 1.); }`,
};

export class Sea {
  constructor(kit, paint, { rise, door, ceiling }) {
    this.paint = paint; this.kit = kit; const chance = dice(31), at = (x, z) => floor(x, z, rise), stone = paint.solid(GROUND);
    this.#add(new THREE.SphereGeometry(100, 32, 20), paint.solid(BACKDROP, {}, { side: THREE.BackSide, depthWrite: false }), -10);
    this.#add(ground(at), stone, -5); const feet = [], loose = [], near6 = [0, 1, 2, 3, 4, 5].map((n) => farSeat(n, kit.tall)); // no kelp before these
    for (let k = 0; k < 62; k++) {
      const a = chance() * Math.PI * 2, r = 20 + chance() * 20, s = Math.sin(a), tall = 4 + chance() * 9, seed = chance(); if (s > -0.05) continue;
      const x = Math.cos(a) * r, before = near6.some(([fx, fz]) => Math.abs(x - fx) < 6 && s * r > fz - 4 && s * r < fz + 14);
      if (before) continue;
      feet.push([Math.cos(a) * r, at(Math.cos(a) * r, s * r) - 0.3, s * r, tall, seed]);
    }
    for (let k = 0; k < 190; k++) {
      const r = 21 * Math.sqrt(chance()), a = chance() * Math.PI * 2, x = Math.cos(a) * r * 1.3, z = Math.sin(a) * r;
      loose.push([x, at(x, z) - 0.1, z, 0.18 + 0.75 * chance() ** 3, chance()]);
    }
    this.#add(kelp(feet), paint.solid(KELP, {}, { side: THREE.DoubleSide }), -4); this.#add(stones(loose), stone, -5);
    const top = new THREE.PlaneGeometry(260, 260); top.rotateX(Math.PI / 2); this.#add(top, paint.light(SURFACE, {}, { side: THREE.DoubleSide }), 2);
    this.#rays(chance, door); this.#plankton(chance, ceiling);
  }
  #add(shape, material, order, Kind = THREE.Mesh) {
    const m = new Kind(shape, material); m.frustumCulled = false; m.renderOrder = order; this.kit.scene.add(m); return m;
  }
  #rays(chance, door) {
    const plane = new THREE.PlaneGeometry(1, 2, 10, 2); plane.translate(0.5, 0, 0);
    const pool = this.kit.pool(this.kit.own(plane), { aRay: 4 }, 11 + FALLS, this.paint.light(RAYS, {}, { side: THREE.DoubleSide }), { order: 3 });
    pool.begin();
    for (let k = 0; k < 11; k++) pool.set('aRay', pool.next(), door[0] + (chance() - 0.5) * 34 - 4, (chance() - 0.5) * 26 - 6, 1.2 + chance() * 3, chance());
    for (let k = 0; k < FALLS; k++) pool.set('aRay', pool.next(), (k - (FALLS - 1) / 2) * 1.7 - 1, (chance() - 0.5) * 3,
      1 + chance() * 1.6, 2 + chance());
    pool.end();
  }
  #plankton(chance) {
    const n = 900, g = new THREE.BufferGeometry(), at = Float32Array.from({ length: n * 3 }, chance), seed = Float32Array.from({ length: n }, chance);
    g.setAttribute('position', new THREE.BufferAttribute(at, 3)); g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
    this.snow = this.#add(g, this.paint.light(PLANKTON), 9, THREE.Points);
  }
  /** sun: how bright the hour is, dusk: how close to morning or evening, load: of the computer (null: not known), trouble: something failed. */
  frame(dt, { sun, dusk, load, trouble }) {
    const u = this.paint.look, dark = this.kit.dark; u.uSun.value = near(u.uSun.value, sun, 2, dt);
    u.uTrouble.value = near(u.uTrouble.value, trouble ? 1 : 0, 1.2, dt);
    const w = dusk * (dark ? 0.22 : 0.05); u.uDawn.value.set(w * 0.8, w * 0.3, w * 0.6);   // rose, and never amber
    u.uLoad.goal = load; u.uLoad.value = near(u.uLoad.value, load ?? 0.25, 0.8, dt);                   // not known: one calm drift, whatever goes on
    u.uCalm.value = this.kit.pace > 1 ? 0.45 : 1;
    this.snow.geometry.setDrawRange(0, this.kit.quality < 0.8 ? 400 : 900);
  }
}
