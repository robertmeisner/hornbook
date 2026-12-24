// streams.js: the ways between the stations as lines of light. A way carries exactly as many lights as tasks went along it in the last hour, so one sees
// where much flows and where nothing does. For lights of another shape (parcels, boats, cars) use travellers() of path.js on the same paths.
import * as THREE from 'three';
import { near } from './ease.js';

const MOST = 20;                                                    // ways of one world
const STREAM = {
  // way: number, share, side
  v: /* glsl */`attribute vec3 aAhead; attribute vec4 aWay; uniform float uCount[${MOST}], uPower[${MOST}], uHot[${MOST}], uLong[${MOST}], uWide;
  uniform vec3 uTone[${MOST}];
    varying vec3 vTone; varying vec4 vRun; varying float vSide, vShare, vWidth;
    void main() {
      int i = int(aWay.x + .5); vec4 m = viewMatrix * vec4(position, 1.); vec3 a = mat3(viewMatrix) * aAhead, s = normalize(cross(a, m.xyz));
      float w = max(uWide * (1. + .9 * uPower[i]) * 3., 2.2 * -m.z / uPx); m.xyz += s * aWay.z * w; gl_Position = projectionMatrix * m;
      vTone = uTone[i]; vSide = aWay.z; vShare = aWay.y; vWidth = w; vRun = vec4(uCount[i], uPower[i], uHot[i], uLong[i]); }`,
  f: /* glsl */`uniform float uBase; varying vec3 vTone; varying vec4 vRun; varying float vSide, vShare, vWidth;
    void main() {
      float y = abs(vSide), n = vRun.x, along = vShare * vRun.w, ends = smoothstep(0., .04, vShare) * smoothstep(1., .96, vShare);
      float a = (exp(-y * y * 90.) * .55 + exp(-y * y * 9.) * .12) * (uBase + .5 * vRun.y + .9 * vRun.z); vec3 c = vTone;
      if (n > .01) {
        float full = max(1., ceil(n - .01)), run = vShare * full - uTime * (.05 + .035 * vRun.y) * full, id = floor(run),
          f = (fract(run) - .5) * vRun.w / full;
        float on = step(full - n, 1.) , d = f / (vWidth * 1.5), tail = f < 0. ? exp(d * 1.1) : exp(-d * d * 7.);
        float light = exp(-d * d * 8. - y * y * 11.) * 1.5 + tail * exp(-y * y * 30.) * .55; a += light * on * (.75 + .35 * vRun.y);
        c = mix(c, uPale, exp(-d * d * 14. - y * y * 26.) * .85 * (1. - uDay)); }
      gl_FragColor = lay(c, a * ends); }`,
};

export class Streams {
  /** paths: { 'build>review': Path, … }. colour(way) answers with a colour of kit.ink. width: of the thin line. base: how visible a way is that nobody took. */
  constructor(kit, paths, { width = 0.05, base = 0.3, colour = (way) => kit.ink.station(way.split('>')[1]), order = 4 } = {}) {
    this.kit = kit; this.names = Object.keys(paths).slice(0, MOST); this.paths = paths; this.colour = colour;
    const f = () => new Float32Array(MOST), pos = [], ahead = [], way = [], index = [], q = {};
    this.goal = this.names.map(() => ({ count: 0, power: 0 }));
    this.uniforms = { uCount: { value: f() }, uPower: { value: f() }, uHot: { value: f() }, uLong: { value: f() }, uWide: { value: width },
      uBase: { value: base },
      uTone: { value: Array.from({ length: MOST }, () => new THREE.Color()) } };
    this.names.forEach((name, i) => {
      const p = paths[name], n = Math.min(90, Math.max(12, p.count)); this.uniforms.uLong.value[i] = p.length;
      for (let j = 0; j <= n; j++) for (const side of [-1, 1]) {
        p.at(j / n, q); pos.push(q.x, q.y, q.z); p.ahead(j / n, q); ahead.push(q.x, q.y, q.z); way.push(i, j / n, side, 0);
        if (side > 0 && j < n) { const k = pos.length / 3 - 2; index.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
      }
    });
    const g = kit.own(new THREE.BufferGeometry()); g.setIndex(index);
    for (const [k, a, w] of [['position', pos, 3], ['aAhead', ahead, 3], ['aWay', way, 4]]) g.setAttribute(k, new THREE.Float32BufferAttribute(a, w));
    this.root = new THREE.Mesh(g, kit.light(STREAM, this.uniforms, { side: THREE.DoubleSide })); this.root.frustumCulled = false;
    this.root.renderOrder = order;
    this.places = this.names.map((name) => ({ id: `way:${name}`, along: this.#line(paths[name]), size: width * 4 }));
  }
  #line(p) { return Array.from({ length: 17 }, (_, i) => p.at(i / 16, new THREE.Vector3())); }
  /** What went along the ways in the last hour (flows of the state). */
  set(flows, instant = false) {
    this.names.forEach((name, i) => {
      const w = flows.find((x) => x.id === `way:${name}`); this.goal[i] = { count: Math.min(40, w?.count ?? 0), power: w?.strength ?? 0 };
      if (instant) { this.uniforms.uCount.value[i] = this.goal[i].count; this.uniforms.uPower.value[i] = this.goal[i].power; }
    });
  }
  frame(dt) {
    const u = this.uniforms;
    this.names.forEach((name, i) => {
      u.uCount.value[i] = this.goal[i].count; u.uPower.value[i] = near(u.uPower.value[i], this.goal[i].power, 1.5, dt);
      u.uHot.value[i] = near(u.uHot.value[i], this.kit.marked(`way:${name}`) ? 1 : 0, 8, dt); const c = this.kit.seen(this.colour(name));
      u.uTone.value[i].copy(c);
    });
  }
  /** The ways as things that can be pointed at: add them to things(). */
  things() { return this.places; }
}
