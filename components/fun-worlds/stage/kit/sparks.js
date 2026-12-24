// sparks.js: small lights that fly from one place to another by themselves. Written once, flown by the graphics card: hundreds cost next to nothing.
import * as THREE from 'three';

const SPARK = {
  // from: place, start · to: place, seconds · colour, size · arc, round
  v: /* glsl */`attribute vec4 aFrom, aTo, aCol; attribute vec2 aWay; varying vec4 vCol; varying float vRound;
    void main() {
      float t = (uNow - aFrom.w) / max(aTo.w, .001); if (t < 0. || t > 1.) { gl_Position = vec4(2., 2., 2., 1.); gl_PointSize = 0.; return; }
      float k = 1. - pow(1. - t, 2.); vec3 p = mix(aFrom.xyz, aTo.xyz, k); p.y += sin(k * 3.1416) * aWay.x; vec4 m = viewMatrix * vec4(p, 1.);
      vCol = vec4(aCol.rgb, smoothstep(0., .08, t) * (1. - smoothstep(.65, 1., t))); vRound = aWay.y; gl_Position = projectionMatrix * m;
      gl_PointSize = clamp(aCol.w * 2. * uPx / -m.z, 1.5, 90.); }`,
  f: /* glsl */`varying vec4 vCol; varying float vRound;
    void main() { float r = length(gl_PointCoord * 2. - 1.); if (r > 1.) discard;
      float a = vRound > .5 ? smoothstep(1., .85, r) * (.25 + .75 * smoothstep(.55, .9, r)) : exp(-r * r * 5.) * .7 + exp(-r * r * 40.);
      gl_FragColor = lay(mix(vCol.rgb, uPale, exp(-r * r * 30.) * .6 * (1. - uDay)), a * vCol.a); }`,
};

export class Sparks {
  static stageOnly = ['frame'];
  constructor(kit, { most = 1200, order = 8 } = {}) {
    this.kit = kit; this.most = most; this.i = 0; this.dirty = null; this.until = 0;
    const g = new THREE.BufferGeometry(), f = (w) => new THREE.BufferAttribute(new Float32Array(most * w), w).setUsage(THREE.DynamicDrawUsage);
    this.data = { aFrom: f(4), aTo: f(4), aCol: f(4), aWay: f(2) }; this.data.aFrom.array.fill(-1e4);
    for (const [k, a] of Object.entries(this.data)) g.setAttribute(k, a); g.setAttribute('position', f(3));
    this.root = new THREE.Points(g, kit.light(SPARK)); this.root.frustumCulled = false; this.root.renderOrder = order;
  }
  /** One light. arc: how high it rises on its way; wait: seconds until it starts; bubble: a ring instead of a glow. In reduced motion none flies. */
  fly(from, to, colour, options) { if (!this.kit.still) this.#light(from, to, colour, options); }
  #light(from, to, colour, { seconds = 1.5, size = 0.3, arc = 0, wait = 0, bubble = false } = {}) {
    const i = this.i, d = this.data, c = this.kit.seen(colour); this.i = (i + 1) % this.most;
    d.aFrom.setXYZW(i, from.x, from.y, from.z, this.kit.now + wait); d.aTo.setXYZW(i, to.x, to.y, to.z, seconds); d.aCol.setXYZW(i, c.r, c.g, c.b, size);
    d.aWay.setXY(i, arc, bubble ? 1 : 0);
    this.until = Math.max(this.until, this.kit.now + wait + seconds);
    this.dirty ??= [i, i]; this.dirty[0] = Math.min(this.dirty[0], i); this.dirty[1] = Math.max(this.dirty[1], i);
  }
  /** n lights in all directions. In reduced motion a few light up near the place and go out where they are. */
  burst(at, colour, n = 20, far = 3, { seconds = 1.4, size = 0.25, up = 0 } = {}) {
    const { random, still } = this.kit, to = { x: 0, y: 0, z: 0 }; if (still) { n = Math.min(n, 5); far *= 0.4; }
    for (let k = 0; k < n; k++) {
      const a = random() * Math.PI * 2, y = random() * 2 - 1, r = far * (0.4 + 0.6 * random()), s = Math.sqrt(1 - y * y);
      to.x = at.x + Math.cos(a) * s * r; to.y = at.y + y * r + up; to.z = at.z + Math.sin(a) * s * r;
      this.#light(still ? to : at, to, colour, { seconds: seconds * (0.6 + random() * 0.6), size: size * (0.6 + random() * 0.8) });
    }
  }
  frame() {
    this.root.visible = this.kit.now < this.until; if (!this.dirty) return;
    const [a, b] = this.dirty; for (const x of Object.values(this.data)) { x.clearUpdateRanges(); x.addUpdateRange(a * x.itemSize, (b - a + 1) * x.itemSize);
      x.needsUpdate = true; }
    this.dirty = null;
  }
}
