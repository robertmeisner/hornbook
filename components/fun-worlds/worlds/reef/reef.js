// reef.js: the finished work. Every polyp is one task, every head of coral one day; the reef is built once and then told how much of it is done.
import * as THREE from 'three';
import { near } from '../../stage/kit/ease.js';
import { corals, polyp } from './coral.js';
import { TALLNESS, unfolded } from './places.js';

const NEW = 8;                                                       // so many new polyps can stand out at once
const GROW = /* glsl */`uniform float uBorn, uFresh, uLit, uMany; uniform vec2 uPick, uNew[${NEW}];
  float unfolded(float first, float n) { float s = clamp((uBorn - first) / max(n, 1.), 0., 1.); return s <= 0. ? 0. : .02 + .98 * pow(s, .4); }`;
const SKELETON = {
  // uKnown 0: nobody says how much is finished there. Then it is pale stone without a polyp
  v: /* glsl */`attribute vec3 aHead; attribute vec4 aGrow; varying vec3 vW, vN; varying vec2 vG; ${GROW}
  void main() {
    float g = unfolded(aGrow.x, aGrow.y); vec3 p = aHead + (position - aHead) * g; p.x += sin(uTime * .9 + p.x * .4 + p.y) * .05 * aGrow.z * (1. + uLoad);
    vW = p; vN = normal; vG = aGrow.zw; gl_Position = g <= 0. ? vec4(2., 2., 2., 1.) : projectionMatrix * viewMatrix * vec4(p, 1.); }`,
  f: /* glsl */`varying vec3 vW, vN; varying vec2 vG; uniform float uLit, uKnown;
  void main() {
    vec3 v = normalize(cameraPosition - vW), n = normalize(vN); if (dot(n, v) < 0.) n = -n;
    float rim = pow(1. - max(dot(n, v), 0.), 2.2), sky = .5 + .5 * n.y; vec3 tint = mix(vec3(.55, .57, .72), heat(vG.y), uKnown);
    vec3 night = mix(uShade, tint * .42, .18 + .62 * vG.x) * (.5 + .7 * sky) + tint * rim * .55;
    vec3 day = mix(tint, vec3(1.), .34 + .16 * vG.x) * (.62 + .46 * sky) + rim * .16, c = mix(night, day, uDay);
    float k; vec3 g = rings(vW, k); c += mix(tint * k, g, .3) * mix(.42, .2, uDay) * (.3 + .7 * vG.x);
    c += net(vW.xz * .5 + vW.y * .2, uTime * .7) * uGleam * max(n.y, 0.) * mix(.07 + .1 * uSun, .16, uDay);
    float w = distance(vW, uWhale.xyz); c += mix(uCya, vec3(1.), .1) * uWhale.w * exp(-w * w * .006) * mix(.35, 0., uDay) * sky;
    c = mix(c, mix(c * .45, mix(c, water(vec3(0., .2, 1.)), .5), uDay), uLit); gl_FragColor = vec4(hazy(c, vW), 1.); }`,
};
// aGrow: number of the first task of the head, how many tasks, the own number, age; aLit: picked by the page
const POLYP = /* glsl */`attribute vec3 aAt, aDir, aHead; attribute vec4 aGrow; attribute float aLit; varying vec3 vC; varying float vGlow, vOn;
  float meant, just; ${GROW}
  float born() { return smoothstep(0., 1., uBorn - aGrow.z); }
  // a new one is seen through what stands up to ten steps before it, as long as it stands out
  vec4 front(vec4 p) { p.z -= just * 6. / max(1., p.w); return p; }
  vec3 stand() { return aHead + (aAt - aHead) * unfolded(aGrow.x, aGrow.y); }
  void tint(vec3 w) {
    float s = h11(aAt.x * 7. + aAt.z * 3.), wave = sin(w.x * .22 + w.z * .17 - uTime * .5) * sin(w.z * .19 - w.y * .3 - uTime * .33 + s);
    float fresh = step(uFresh, aGrow.z), k; vec3 g = rings(w, k), c = mix(heat(clamp(aGrow.w + (h11(aAt.z * 9.1 + 3.) - .5) * .22, 0., 1.)), uMint, fresh);
    vGlow = .42 + .5 * smoothstep(-.1, .95, wave) + .1 * sin(uTime * (.5 + s) + s * 40.) + fresh * .35 + min(k, 1.) * .7;
    vC = mix(c, g / max(k, .001), min(k, 1.) * .22); vOn = aLit * uLit;
    // a picked one shines, many together keep their own colour and shine less each, and the one that is meant goes to full light
    meant = 1. - step(.5, min(abs(aGrow.z - uPick.x), abs(aGrow.z - uPick.y)));
    vGlow = mix(vGlow, mix(.1, mix(1.2, .62, uMany), aLit), uLit); vC = mix(vC, uGold, vOn * mix(.8, .3, uMany));
    // where a pearl has just come down the polyp stands out for a few seconds
    just = 0.; for (int i = 0; i < ${NEW}; i++) { float t = uNow - uNew[i].y;
      just = max(just, step(abs(aGrow.z - uNew[i].x), .5) * smoothstep(0., .5, t) * (1. - smoothstep(4., 5.5, t))); }
    vGlow = mix(vGlow, 1.3, just); vC = mix(vC, uMint, just * .6); vGlow = mix(vGlow, 1.15, meant); vC = mix(vC, uGold, meant * .8); vOn = max(vOn, meant); }`;
const PETALS = {
  v: /* glsl */`attribute float aPetal; ${POLYP} varying float vP; varying vec3 vW;
  void main() {
    float b = born(), a = h11(aAt.x * 3.3 + aAt.y) * 6.28; vec3 at = stand(), up = normalize(aDir),
      s = normalize(cross(up, abs(up.y) > .9 ? vec3(1, 0, 0) : vec3(0, 1, 0)));
    vec3 r = cos(a) * s + sin(a) * cross(s, up), q = cross(up, r), p = position; tint(at);
    float open = clamp(vGlow, .25, 1.35), spread = mix(.45, 1.05, open),
      size = .2 * b * (.85 + .3 * h11(aAt.y * 5.)) * (1. + vOn * mix(.9, mix(.25, 1., meant), uMany)) * (1. + 2.2 * just);
    p.xz *= spread; p.y *= 1.75 - spread * .8; p.xz += aPetal * vec2(sin(uTime * 1.6 + aAt.x * 2.), cos(uTime * 1.3 + aAt.z * 2.)) * .12;
    vec3 w = at + (r * p.x + up * p.y + q * p.z) * size; vP = aPetal; vW = w; gl_Position = b <= .01 ? vec4(2., 2., 2., 1.)
      : front(projectionMatrix * viewMatrix * vec4(w, 1.)); }`,
  f: /* glsl */`varying vec3 vC, vW; varying float vGlow, vP, vOn;
  void main() {
    vec3 night = vC * (.2 + .95 * vGlow * (1. - .35 * vP)) + vec3(1.) * pow(1. - vP, 3.) * .5 * vGlow;
    vec3 day = mix(vC, vec3(1.), .1 + .75 * pow(1. - vP, 2.) + max(vGlow - .9, 0.) * .3); float tip = smoothstep(.5, 1., vP);
    // a rim, so that each lit one stands alone among its neighbours
    night += mix(uGold, vec3(1.), .35) * tip * vOn * .75; day = mix(day, mix(uGold, uGold * .5, tip), vOn);
    gl_FragColor = vec4(hazy(mix(night, day, uDay), vW), 1.); }`,
};
const HALO = {
  v: /* glsl */`${POLYP} varying float vA;
  void main() {
    float b = born(); vec3 at = stand() + normalize(aDir) * .08; vec4 m = viewMatrix * vec4(at, 1.); tint(at); gl_Position = front(projectionMatrix * m);
    vA = b * clear(at) * mix(.34, .16, uDay) * vGlow * (1. - .65 * vOn * uMany * (1. - meant));
    gl_PointSize = b <= .01 ? 0. : uPx * (.62 + .35 * vGlow) * (1. + 1.8 * just) / -m.z; }`,
  f: `varying vec3 vC; varying float vA; void main() { float f = max(0., 1. - length(gl_PointCoord - .5) * 2.); gl_FragColor = lay(vC, f * f * vA); }`,
};

export class Reef {
  /** plan: planReef of places.js. named: the reef of the project on show, whose polyps can be found and lit. */
  constructor(kit, paint, plan, { origin, scale, lamps = null, known = true } = {}) {
    const { geometry, polyps } = corals(plan.heads, { origin, scale }), n = polyps.length, a = () => new Float32Array(n * 3);
    const at = a(), dir = a(), middle = a(), grow = new Float32Array(n * 4); Object.assign(this, { kit, plan, polyps, lamps, moved: [], below: Infinity });
    polyps.forEach((p, i) => { at.set(p.at, i * 3); dir.set(p.dir, i * 3); middle.set(p.middle, i * 3);
      grow.set([p.head.first, p.head.count, i, p.head.age], i * 4); });
    this.places = at.slice();
    this.uniforms = { uBorn: { value: 0 }, uFresh: { value: 1e9 }, uMany: { value: 0 }, uKnown: { value: known ? 1 : 0 },
      uPick: { value: new THREE.Vector2(-9, -9) },
      uNew: { value: Array.from({ length: NEW }, () => new THREE.Vector2(-9, -99)) },
      uLit: lamps?.uniforms.uLit ?? { value: 0 } };
    const petals = new THREE.InstancedBufferGeometry(), halos = new THREE.BufferGeometry(), one = polyp(), lit = lamps?.attribute.array ?? new Float32Array(n);
    petals.index = one.index; for (const k in one.attributes) petals.setAttribute(k, one.attributes[k]); petals.instanceCount = n;
    for (const [k, data, w] of [['aAt', at, 3], ['aDir', dir, 3], ['aHead', middle, 3], ['aGrow', grow, 4], ['aLit', lit, 1]]) {
      petals.setAttribute(k, new THREE.InstancedBufferAttribute(data, w)); halos.setAttribute(k, new THREE.BufferAttribute(data, w));
    }
    halos.setAttribute('position', new THREE.BufferAttribute(at, 3)); halos.setDrawRange(0, n); this.lights = [petals.attributes.aLit, halos.attributes.aLit];
    const both = { side: THREE.DoubleSide };
    this.meshes = [this.#add(new THREE.Mesh(geometry, paint.solid(SKELETON, this.uniforms, both)), 0),
      this.#add(new THREE.Mesh(petals, paint.solid(PETALS, this.uniforms, both)), 0),
      this.#add(new THREE.Points(halos, paint.light(HALO, this.uniforms)), 5)];
    for (const m of this.meshes.slice(1)) m.visible = known;
  }
  #add(mesh, order) { mesh.frustumCulled = false; mesh.renderOrder = order; this.kit.scene.add(mesh); return mesh; }

  /** count: how many are done, fresh: how many of them today (null: not known). */
  tell(count, fresh, instant) {
    this.count = Math.min(count, this.polyps.length); this.uniforms.uFresh.value = fresh === null ? 1e9 : count - fresh;
    if (instant) for (const p of this.uniforms.uNew.value) p.set(-9, -99);
    if (instant || this.kit.still) { this.uniforms.uBorn.value = this.count; this.below = Infinity; }
    // the head that is just growing is not unfolded yet: its polyps stand nearer to its middle
    for (const h of this.moved) this.#settle(h, 1); this.moved = this.plan.heads.filter((h) => count > h.first && count < h.first + h.count);
    for (const h of this.moved) this.#settle(h, unfolded((count - h.first) / h.count));
  }
  #settle(head, k) {
    for (let i = head.first; i < head.first + head.count && i < this.polyps.length; i++) {
      const { at, middle } = this.polyps[i]; for (let j = 0; j < 3; j++) this.places[i * 3 + j] = middle[j] + (at[j] - middle[j]) * k;
    }
  }
  light(ids) { this.lamps.set(ids); if (ids) this.uniforms.uMany.value = 1 - 1 / Math.sqrt(ids.length); for (const a of this.lights) a.needsUpdate = true; }
  /** The one or two finished tasks somebody means right now, by their number from 0, or -9. */
  pick(a, b) { this.uniforms.uPick.value.set(a, b); }
  /** The pearl of number i (from 0) has come down: its polyp opens and stands out for a while. */
  open(i) { this.turn = ((this.turn ?? -1) + 1) % NEW; this.uniforms.uNew.value[this.turn].set(i, this.kit.now); }
  frame(dt) {
    // a polyp opens when its pearl has touched down, not before: `below` is the first one that is still on its way
    const u = this.uniforms.uBorn, goal = Math.min(this.count, this.below);
    u.value = Math.abs(u.value - goal) < 0.01 ? goal : near(u.value, goal, this.kit.pace > 1 ? 7 : 1.6, dt);
    this.lamps?.frame(dt);
  }
  /** Where the finished task number i (from 0) stands, or null. */
  place(i, out = {}) { if (!(i >= 0 && i < this.polyps.length)) return null; [out.x, out.y, out.z] = this.places.subarray(i * 3, i * 3 + 3); return out; }
  /** The newest head of a whole day and the highest place of it; in a new project its first bud. */
  get top() {
    const { heads } = this.plan, h = heads.findLast((x) => !x.bud && x.first < this.count) ?? heads.find((x) => x.bud) ?? heads[0];
    return { ...h, tip: h.y + h.size * TALLNESS[h.form] + 0.42 };
  }
  dispose() { for (const m of this.meshes) { this.kit.drop(m.material); this.kit.drop(m); } }
}
