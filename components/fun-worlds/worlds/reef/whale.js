// whale.js: the whale carries the landing. One light on its skin for each test file; they fill up from the nose to the tail as files pass.
// Without a landing it sleeps upright in the deep, as big whales do. When a landing is through it leaps out of the water and sheds its lights (leap.js).
import * as THREE from 'three';
import { clamp, near, smooth } from '../../stage/kit/ease.js';
import { MOST as STREAMS, OVER, RUNS, SHEDS, leapAt, leapOf, rateOf } from './leap.js';
import { rider } from './places.js';
import { lightAlong, skin, whaleBody, whaleLights } from './whale-shape.js';

const FRECKLES = 900, MOST = 2400;                                  // lights when nobody knows the number of test files, and the most that are drawn
const SWIM = /* glsl */`uniform float uSwim, uBeat, uSleep, uWings, uLeap, uGreen;
  vec3 swim(vec3 p, float u, float flap) {
    p.y += (.03 + u * u * .95) * uBeat * sin(uSwim - u * 2.6) * .95 - uBeat * .05 * sin(uSwim);
    p.y += flap * flap * (sin(uSwim * .5 - .8) * .55 * uBeat - uSleep * .9 + uWings * 1.1); return p; }
  // how much of the skin at u the lights have left: they run off from the head to the tail
  float bare(float u) { return uLeap < 0. ? 0. : smoothstep(u - .03, u + .10, (uLeap - ${SHEDS.toFixed(2)}) / ${RUNS.toFixed(2)}); }
  // the last test has passed: the green runs over it from the nose to the tail
  float greened(float u) { return smoothstep(u, u + .16, uGreen * 1.17); }`;
const BODY = {
  v: /* glsl */`attribute vec4 aBody; varying vec4 vB; varying vec3 vW, vN; varying float vBare, vGreen; ${SWIM}
  void main() { vB = aBody; vBare = bare(aBody.x); vGreen = greened(aBody.x); vec4 w = modelMatrix * vec4(swim(position, aBody.x, aBody.w), 1.); vW = w.xyz;
    vN = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * w; }`,
  f: /* glsl */`uniform float uSleep, uLitTo, uAwake, uWarn, uLeap; varying vec4 vB; varying vec3 vW, vN; varying float vBare, vGreen;
  void main() {
    vec3 v = normalize(cameraPosition - vW), n = normalize(vN); if (dot(n, v) < 0.) n = -n;
    float rim = pow(1. - max(dot(n, v), 0.), 2.6), sky = .5 + .5 * n.y, u = vB.x, isSkin = step(vB.z, .5);
    float belly = isSkin * smoothstep(.15, .5, -cos(vB.y)) * smoothstep(.62, .4, u),
      grooves = belly * smoothstep(.25, .95, abs(sin(vB.y * 15.))) * smoothstep(.03, .1, u);
    vec3 c = mix(uSkin, uBelly, belly * (.75 - .5 * grooves)) * (.5 + .8 * sky) * mix(.86, 1., uDay);
    float side = vB.y < 3.1416 ? vB.y : 6.2832 - vB.y, lips = side - (1.72 + u * 1.4 - .288 * smoothstep(.12, .2, u));
    c *= 1. - .6 * isSkin * exp(-lips * lips * 900.) * smoothstep(.215, .19, u);
    // the skin near lit lights takes their colour, so the part that is through reads from far away
    float on = smoothstep(uLitTo + .03, uLitTo - .05, u) * (1. - uSleep) * (1. - vBare); vec3 tint = mix(heat(1. - u), uMint, vGreen);
    c += tint * on * mix(.2 + .16 * sky, .16, uDay) + grooves * tint * on * mix(.2, .05, uDay); c *= mix(1., mix(.74, 1.12, on), uDay * uAwake);
    // light on a bright page hardly shows: there the skin itself takes the green
    c = mix(c, mix(uMint, vec3(1.), .30 * sky), .46 * uDay * vGreen * (1. - vBare) * (1. - .4 * grooves));
    c += mix(mix(uVio, uCya, sky), tint, on) * rim * mix(.55 + .4 * on, .28, uDay) + uHigh * pow(max(n.y, 0.), 2.) * mix(.2, .22, uDay);
    c += net(vW.xz * .45, uTime * .7) * max(n.y, 0.) * uGleam * mix(.12, .22, uDay); c = mix(c, uRed, uWarn * (.10 + .3 * rim));
    // without its lights it is seen by the light that falls in through the hole it made
    float lit = smoothstep(1.7, 2.6, uLeap) * (1. - smoothstep(5., 8.6, uLeap)) * mix(1., .25, uDay);
    c += lit * (uGleam * (.55 * rim + .13 * sky * sky) + uCya * .10 * sky * (1. - grooves));
    // what stands out of the water is wet and lies in the light of the sky, with foam where the surface touches it
    float over = vW.y - uCeiling, out_ = smoothstep(-.1, .5, over),
      foam = exp(-pow(over * 2.4 + n2(vec2(vB.y * 5., uNow * 3.)) - .5, 2.)) * smoothstep(.2, .7, n2(vec2(vB.y * 9., over * 3. - uNow * 2.)));
    c = mix(c, c * 1.15 + mix(uGleam, uGold, .4) * (.04 + .30 * rim + .16 * max(n.y, 0.)) * mix(1., .4, uDay), out_);
    c = mix(c, vec3(1.), foam * .7 * step(0., uLeap));
    if (vB.z > 1.5) { c = mix(vec3(.02, .02, .06), vec3(1.), smoothstep(.55, .9, dot(n, normalize(v + vec3(0., .7, 0.))))); c = mix(c, uSkin * .5, uSleep); }
    gl_FragColor = vec4(hazy(c, vW), 1.); }`,
};
const LIGHTS = {
  // uPassed: how many files have passed; uKnown: 0 when the records do not say how many. Then all lights glimmer alike and nothing pretends to be progress
  v: /* glsl */`attribute vec3 aLight; varying vec3 vC; varying float vA; uniform float uPassed, uKnown, uPearls, uShare, uThin, uBack;
  uniform vec3 uPearl[${STREAMS}]; ${SWIM}
  // the way of one light once it has left: up to the ridge of the back, off it in a stream with its neighbours, down and round into its pearl. k: 0..1
  vec3 flown(float k, float s, vec3 home) {
    float lane = fract(atan(position.z, position.y) / 6.2832 + .5); int j = int(min(floor(lane * uPearls), uPearls - 1.)); float f = float(j), q = 1. - k;
    vec3 to = uPearl[j], ridge = (modelMatrix * vec4(-.9 + .8 * sin(f * 2.4), 1.7, 1.3 * cos(f * 1.7), 1.)).xyz,
      dip = to + vec3(-2.6 + .8 * sin(f), -5.2 + sin(f * 2.1), 1.6 + cos(f * 3.));
    vec3 p = home * q * q * q + ridge * 3. * q * q * k + dip * 3. * q * k * k + to * k * k * k;
    p += vec3(sin(k * 11. + s * 6.), cos(k * 9. + s * 40.), sin(k * 10. + s * 23.)) * .34 * smoothstep(0., .3, k) * (1. - smoothstep(.6, .9, k));
    float turn = s * 6.2832 + k * 9. + f, wide = smoothstep(.62, .84, k) * (1.45 - 1.05 * smoothstep(.8, 1., k));
    return p + vec3(cos(turn), sin(turn) * .5, sin(turn) * .9) * wide * (.6 + .4 * s); }
  void main() {
    vec4 w = modelMatrix * vec4(swim(position, aLight.x, 0.), 1.); vec3 n = normalize(mat3(modelMatrix) * normal), v = normalize(cameraPosition - w.xyz);
    float s = aLight.z, i = aLight.y, gone = uLeap < 0. ? -1. : (uLeap - ${SHEDS.toFixed(2)} - aLight.x * ${RUNS.toFixed(2)} - s * .2) / (1.35 + s * .3), 
      fly = clamp(gone, 0., 1.);
    if (gone > 0.) w.xyz = flown(fly, s, w.xyz);
    vec4 m = viewMatrix * w; m.xyz *= 1. - .35 / max(1., -m.z); gl_Position = projectionMatrix * m;
    float on = mix(.45, smoothstep(-1., 1., uPassed - i), uKnown), front = exp(-abs(uPassed - i) * .035) * step(i, uPassed + 14.) * step(1., uPassed) * uKnown;
    float flick = .72 + .28 * sin(uTime * (.8 + s * 1.7) + s * 44.), breath = .5 + .5 * sin(uTime * 1.1 - aLight.x * 9.), g = greened(aLight.x);
    on = max(on * (1. - uSleep), g);
    vec3 c = mix(mix(heat(1. - aLight.x), vec3(1.), .3 + .25 * breath), uMint, g);
    float a = mix(mix(.12, .2, uDay), flick * (.72 + .35 * breath), on) + front * .8 * (.5 + .5 * sin(uTime * 6. + s * 30.));
    float z = mix(.10, .24, on) * (.75 + .6 * s * s) + front * .1; c = mix(vec3(.55, .6, 1.), c, on); c = mix(c, vec3(1.), on * .55 * uDay * (1. - g));
    a *= smoothstep(-.05, .25, dot(n, v)) * (1. - uSleep * .45 * (1. - g)); a *= uBack;
    if (gone > 0.) { a = step(s, uShare) * mix(1., uThin, smoothstep(.55, 1., fly)) * (1. - smoothstep(1., 1.3, gone));
      c = mix(uMint, vec3(1.), .25 * (1. - uDay));
      z = mix(.24, .15, fly) * (.8 + .5 * s); }
    vC = c; vA = a * clear(w.xyz);
    gl_PointSize = max(1.6, uPx * z * 1.75 / -m.z); }`,
  f: /* glsl */`varying vec3 vC; varying float vA;
  void main() { float d = length(gl_PointCoord - .5) * 2.; gl_FragColor = lay(vC, min(smoothstep(.42, .28, d) + .4 * pow(max(0., 1. - d), 2.), 1.) * vA); }`,
};
const BALLS = [[0.8, 0, 0, 0.9], [0.4, 0, 0, 1.2], [0, 0, 0, 1], [-0.5, 0, 0, 0.6], [0.2, 1, 1.8, 0.6], [0, 1.6, 2.8, 0.5], [0.2, 1, -1.8, 0.6],
  [0, 1.6, -2.8, 0.5]];                                               // along, down, side, radius, in the measure of spot3
const G = new THREE.Vector3(),
  UP = new THREE.Vector3(0, 1, 0), P = new THREE.Vector3(), D = new THREE.Vector3(), Q = new THREE.Quaternion(), M = new THREE.Matrix4(),
  X = new THREE.Vector3(), Y = new THREE.Vector3(), Z = new THREE.Vector3();
/** Turns +x towards a direction and keeps the back up. */
export function aim(q, dir) {
  X.copy(dir).normalize(); Z.crossVectors(X, Math.abs(X.y) > 0.985 ? Y.set(0, 0, 1) : UP).normalize(); Y.crossVectors(Z, X);
  return q.setFromRotationMatrix(M.makeBasis(X, Y, Z));
}

export class Whale {
  /** spot: { size, awake, asleep } of places.js. hero: the whale of the project on show, whose light falls on the reef. */
  constructor(kit, paint, spot, { hero = true } = {}) {
    const f = (value) => ({ value });
    Object.assign(this, { kit, paint, spot, hero, landing: null, told: null, count: 0, passed: 0, rise: 0, song: 0, sag: 0, balls: [], away: 0, apart: 0,
      time: -1, rate: 1, kept: false, broke: 0, out: false, keys: leapOf(kit.tall), key: {}, from: new THREE.Vector3(), start: new THREE.Quaternion(),
      tip: new THREE.Vector3() });
    this.uniforms = { uSwim: f(0), uBeat: f(0.12), uSleep: f(1), uLitTo: f(0), uAwake: f(0), uWarn: f(0), uPassed: f(0), uKnown: f(1), uGreen: f(0),
      uWings: f(0), uLeap: f(-1), uBack: f(1), uShare: f(1), uThin: f(1), uPearls: f(1),
      uPearl: f(Array.from({ length: STREAMS }, () => new THREE.Vector3())) };
    this.root = new THREE.Group(); this.root.scale.setScalar(spot.size); this.at = this.root.position.set(...spot.asleep); this.turn = this.root.quaternion;
    const body = new THREE.Mesh(whaleBody(), paint.solid(BODY, this.uniforms, { side: THREE.DoubleSide })); body.frustumCulled = false;
    this.root.add(body); kit.scene.add(this.root); this.#pose(D); aim(this.turn, D); this.#count(hero ? FRECKLES : 200);
  }
  #count(n) {
    if (n === this.count) return; this.kit.drop(this.lights); this.count = n;
    this.lights ??= new THREE.Points(new THREE.BufferGeometry(), this.paint.light(LIGHTS, this.uniforms)); this.lights.geometry = whaleLights(n);
    this.lights.frustumCulled = false; this.lights.renderOrder = 4; this.root.add(this.lights);
  }
  get awake() { return this.leaping ? this.time < 6.4 || Boolean(this.told) : Boolean(this.landing) || this.sag > 0; }
  get leaping() { return this.time >= 0; }
  /** Its landing is through; from here to the end of the leap it still belongs to it. */
  get busy() { return this.kept || this.leaping; }
  /** The moment in which it rises: names that would lie on its way step aside now, before it is there. */
  get rising() { return this.time > 0.6 && this.time < 1.9 && this.rate === 1; }

  tell(landing, instant) {
    this.told = landing; if (instant || this.kit.still) { this.away = this.apart = 0; this.kept = false; this.sag = 0; this.#end(); }
    if (!this.busy) this.#take(landing, instant);
  }
  #take(landing, instant) {
    const known = Boolean(landing?.tests?.total), other = landing?.key !== this.landing?.key; this.landing = landing;
    if (known) this.#count(Math.min(MOST, landing.tests.total)); if (landing) this.uniforms.uKnown.value = known ? 1 : 0;
    this.goal = known ? landing.tests.done / landing.tests.total * this.count : this.sag > 0 && !landing ? this.passed : 0;
    if (other && landing) this.passed = 0;
    if (instant || this.kit.still) { this.passed = this.goal; this.#pose(P); this.at.copy(this.want); aim(this.turn, P); this.settle = true; }
  }
  /** Shows: 'green' (all lights turn green, nothing moves), 'rise' (towards the golden door), 'song', 'sag' (its landing was given up). */
  play(name, fast = this.kit.pace > 1) {
    if (name === 'green') this.uniforms.uGreen.value = 1; if (name === 'song') this.song = 3.5; if (this.busy) return;
    if (name === 'rise') this.rise = fast ? 0.8 : 6; if (name === 'sag') this.sag = fast ? 0.7 : 6;
  }
  /** The landing is through, the word of it is on its way: it stays, with all its lights on. */
  keep() { this.kept = true; this.goal = this.count; }
  /** Out of the water: its lights run off to these places, [x, y, z] each. */
  leap(places, fast) {
    const u = this.uniforms, n = Math.min(STREAMS, places.length), each = this.count * (fast ? 0.3 : 1) / Math.max(1, n); this.kept = false; this.sag = 0;
    this.time = 0; this.rate = rateOf(fast); this.from.copy(this.at); this.start.copy(this.turn); this.out = false; this.goal = this.passed = this.count;
    u.uPearls.value = Math.max(1, n); u.uShare.value = fast ? 0.3 : 1; u.uThin.value = Math.min(1, 26 / each); u.uBack.value = 1;
    places.slice(0, n).forEach((p, i) => u.uPearl.value[i].set(...p));
  }
  #end() { if (!this.leaping) return; const u = this.uniforms; this.time = -1;
    u.uGreen.value = u.uWings.value = 0; u.uBack.value = 0; this.goal = this.passed = 0; }
  /** Where it wants to be and, in `dir`, where it looks. */
  #pose(dir) {
    const { spot } = this, t = this.kit.t, w = this.want ??= new THREE.Vector3();
    const failed = this.landing?.failed.length, low = this.sag > 0 ? 1.8 : failed ? 0.7 : 0;
    if (this.leaping ? this.told : this.awake) {
      // with a failed test it lies deeper, and more to the right, so that it does not lie on the top of the reef
      w.set(spot.awake[0] + Math.sin(t * 0.09) * 0.9 + (this.kit.tall ? 0 : this.sag > 0 ? 3.4 : failed ? 1.6 : 0),
        spot.awake[1] + Math.sin(t * 0.23) * 0.35 + (this.rise > 0 && !low ? 2.4 : 0) - low * spot.size / 2.5,
        spot.awake[2] + Math.cos(t * 0.07) * 0.6);
      dir.set(-1, 0.05 + (low ? -0.07 * low : this.rise > 0 ? 0.24 : 0) + Math.sin(t * 0.23) * 0.02, 0.2 + Math.sin(t * 0.11) * 0.05);
    } else { w.set(spot.asleep[0], spot.asleep[1] + Math.sin(t * 0.3) * 0.25, spot.asleep[2]); dir.set(-1, 2.6, 0.5); }
  }

  /** One picture of the leap: along its keys, out of the place it had and into the place it wants. */
  #fly(dt) {
    const { kit, uniforms: u, key: k, tip } = this, size = this.spot.size * 5, before = this.time; this.time += dt * this.rate; const t = this.time;
    leapAt(this.keys, t, k); const p = k.pitch * Math.PI / 180, y = k.yaw * Math.PI / 180, r = k.roll * Math.PI / 180, cp = Math.cos(p), sp = Math.sin(p);
    X.set(cp * Math.cos(y), sp * Math.cos(y), Math.sin(y)); Y.set(sp, -cp, 0); Z.crossVectors(X, Y);
    Y.multiplyScalar(Math.cos(r)).addScaledVector(Z, Math.sin(r));
    Z.crossVectors(X, Y); this.turn.setFromRotationMatrix(M.makeBasis(X, Y, Z)); this.at.set(k.x, k.y, k.z); tip.copy(this.at).addScaledVector(X, size);
    const begin = smooth(t, 0, 0.9), end = smooth(t, 7.5, OVER); this.#pose(D); aim(Q, D);
    if (begin < 1) { this.at.lerpVectors(this.from, this.at, begin); this.turn.slerpQuaternions(this.start, this.turn, begin); }
    if (end > 0) { this.at.lerp(this.want, end); this.turn.slerp(Q, end); }
    // where it meets the surface: then the world lets the water splash
    const out = tip.y > this.paint.look.uCeiling.value; if (out !== this.out && t < 6) { this.out = out; this.broke = out ? 1 : -1; }
    const heavy = smooth(t, 0.4, 1) * (1 - smooth(t, 2, 2.8)); this.beat = 0.5 + heavy * 0.85 - 0.36 * smooth(t, 6.5, 8.5); // it swims up, then it glides
    if (!kit.still) u.uSwim.value += dt * Math.min(2.4, this.rate) * (1.2 + heavy * 5.5);
    u.uGreen.value = Math.min(1, t / 0.6) * (1 - smooth(t, 5, 6)); u.uWings.value = smooth(t, 1.7, 2.6) * (1 - smooth(t, 4.4, 6)); u.uLeap.value = t;
    if (before < OVER && t >= OVER) { this.#end(); this.#take(this.told, false); }
  }
  /** How far the picture should open upwards for the leap, 0..1. */
  get wide() { return this.leaping && this.rate === 1 ? smooth(this.time, 0.2, 2) * (1 - smooth(this.time, 5, 9)) : 0; }

  frame(dt) {
    const { kit, uniforms: u, awake } = this, fast = kit.pace > 1, rate = this.settle ? 1e3 : 1; this.settle = false;
    this.rise = Math.max(0, this.rise - dt);
    this.song = Math.max(0, this.song - dt);
    if (this.sag > 0 && (this.sag = Math.max(0, this.sag - dt)) === 0 && !this.landing) this.goal = 0;
    const leaping = this.leaping, soft = dt * (fast ? 6 : 1.4);
    this.away = clamp(this.away + (leaping ? soft : -soft)); this.apart = clamp(this.apart + (this.busy ? soft : -soft)); if (leaping) this.#fly(dt);
    else {
      this.#pose(D); this.at.lerp(this.want, 1 - Math.exp(-dt * rate * (awake ? 0.8 : 0.45) * (fast ? 2.6 : 1))); aim(Q, D);
      this.turn.slerp(Q, 1 - Math.exp(-dt * rate * (fast ? 2.2 : 0.7))); u.uLeap.value = -1; u.uBack.value = near(u.uBack.value, 1, rate * 0.8, dt);
    }
    this.passed = near(this.passed, this.goal ?? 0, rate * (fast ? 9 : 1.4), dt); const lit = u.uKnown.value || leaping ? this.passed / this.count : 0.5;
    if (!kit.still && !leaping) u.uSwim.value += dt * (awake ? 1.05 + (this.song > 0 ? 0.7 : 0) : 0.35);
    u.uBeat.value = near(u.uBeat.value, kit.still ? 0.2 : leaping ? this.beat : awake ? 0.62 : 0.12, leaping ? 5 * this.rate : 1, dt);
    u.uSleep.value = near(u.uSleep.value, awake ? 0 : 1, rate * (fast ? 4 : leaping && awake ? 5 : 1), dt);
    u.uAwake.value = 1 - u.uSleep.value; u.uPassed.value = this.passed;
    if (!leaping) u.uGreen.value = Math.max(0, u.uGreen.value - dt / (fast ? 0.9 : 5));
    u.uLitTo.value = leaping ? 1.1 : !u.uKnown.value ? 0 : lit > 0 ? lightAlong(this.passed - 0.5, this.count) : -0.1;
    u.uWarn.value = near(u.uWarn.value, this.landing?.failed.length || this.sag > 0 ? 1 : 0, rate * 2, dt); this.root.updateMatrixWorld();
    const shed = leaping ? 1 - smooth(this.time, 3, 4.5) : 1;       // its light on the reef goes with its lights
    if (this.hero) this.paint.look.uWhale.value.set(this.at.x, this.at.y - 3, this.at.z + 3, u.uAwake.value
      * (0.25 + 0.75 * lit * shed + (this.song > 0 ? 0.5 : 0)));
  }
  /** A place on its body: along 1 (nose) to -1 (tail), down and to the side in its own measure. */
  spot3(along, down, side, out) { return out.set(along * 5, -down, side).applyMatrix4(this.root.matrixWorld); }
  /** The place of task number i of n of the landing on its way. While the whale is still busy with the last one, they gather where it will come back to. */
  rider(i, n, out) { return this.#under(i, n, this.apart, out); }
  /** The same for a task whose landing is through and whose leap has not begun. */
  carried(i, n, out) { return this.#under(i, n, this.away, out); }
  #under(i, n, apart, out) {
    const { awake, size } = this.spot, r = rider(Math.max(0, i), n, size); this.spot3(r.along, r.down, 1.5, out); if (apart < 0.001) return out;
    return out.lerp(G.set(awake[0] - r.along * 5 * size, awake[1] - r.down * size, awake[2] + 1.5 * size), smooth(apart));
  }
  /** The same with water around it: names keep farther away from a whale that moves. */
  get berth() {
    const s = this.busy ? 1.45 : 1; this.around ??= BALLS.map(() => [0, 0, 0, 0]); this.both ??= [...this.around, ...this.#corridor()];
    this.body.forEach((b, i) => { const w = this.around[i]; w[0] = b[0]; w[1] = b[1]; w[2] = b[2]; w[3] = b[3] * s; });
    return this.leaping && this.time < 4.4 ? this.both : this.around;
  }
  /** Where the whale will be while it stands out of the water, as balls. */
  #corridor() {
    const { size } = this.spot, p = {}; return [2.6, 3.4, 4.2].flatMap((t) => [0.75, 0.3, -0.15].map((along) => { leapAt(this.keys, t, p);
      const a = p.pitch * Math.PI / 180, y = Math.cos(p.yaw * Math.PI / 180), far = along * 5 * size;
      return [p.x + Math.cos(a) * y * far, p.y + Math.sin(a) * y * far, p.z, size * 1.3]; }));
  }
  /** Its body and long fins as balls [x, y, z, radius], for what may lie behind it. */
  get body() {
    if (this.known !== this.kit.now) { this.known = this.kit.now;
      BALLS.forEach(([along, down, side, r], i) => { this.spot3(along, down, side, P); this.balls[i] = [P.x, P.y, P.z, r * this.spot.size]; }); }
    return this.balls;
  }
  /** The place of failed test number i, on the side that looks at the eye. Which file sits where is not recorded: the red lights stand where the lights end. */
  wound(i, eye, out) {
    const side = P.copy(eye).sub(this.at).dot(D.set(0, 0, 1).applyQuaternion(this.turn)) > 0 ? 1 : -1, end = this.uniforms.uLitTo.value;
    // they stand in columns of three, from there to the nose; more than fill it go on behind, towards the tail
    const from = Math.max(0.12, end - 0.1), room = Math.floor((from - 0.12) / 0.055) + 1, col = Math.floor(i / 3);
    const s = skin(Math.min(0.9, from + (col < room ? -col : col - room + 1) * 0.055), side * (1.25 + (i % 3) * 0.4));
    return out.set(s[0], s[1], s[2] * 1.12).applyMatrix4(this.root.matrixWorld);
  }
  dispose() { for (const m of [...this.root.children]) { this.kit.drop(m.material); this.kit.drop(m); } this.root.removeFromParent(); }
}
