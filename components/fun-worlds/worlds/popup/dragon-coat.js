// dragon-coat.js: what the dragon wears: a paper tube with a ribbed belly, and on it one scale for each test file. Both follow the line of its
// body, which dragon.js works out for every picture.
import * as THREE from 'three';
import { clamp, smooth } from '../../stage/kit/ease.js';
import { scaleShape } from './dragon-parts.js';
import { RED } from './paper.js';

export const PLAIN = new THREE.Color('#fbf3ff'), // a file that is not checked yet
  UNTOLD = new THREE.Color('#b9adc9'); // nobody wrote down how many there are, and how many have passed
export const MOST = 4000, // scales; more test files than that share them
  ACROSS = 11; // so many lie side by side
const SPREAD = 2.25,
  SEGMENTS = 9;
const HEAD = new THREE.Color('#ff57aa'),
  MID = new THREE.Color('#9468ff'),
  TAIL = new THREE.Color('#2fcaff'),
  BAD = new THREE.Color(RED),
  C = new THREE.Color();
/** The colour of a scale that is turned over, from the head (0) to the tail (1). */
export const tone = (k, out) => out.copy(k < 0.5 ? HEAD : MID).lerp(k < 0.5 ? MID : TAIL, k < 0.5 ? k * 2 : k * 2 - 1);

export class Coat {
  constructor(kit, material, n) {
    this.kit = kit;
    this.n = n;
    this.#scales(material);
    this.#tube(material);
  }
  #scales(material) {
    const g = this.kit.own(scaleShape());
    this.glow = new THREE.InstancedBufferAttribute(new Float32Array(MOST), 1).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('glow', this.glow);
    const m = (this.scales = new THREE.InstancedMesh(g, material, MOST));
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.setColorAt(0, PLAIN);
    m.count = 0;
    m.frustumCulled = false;
    m.castShadow = m.receiveShadow = true;
    this.kit.scene.add(m);
  }
  #tube(material) {
    const g = new THREE.BufferGeometry(),
      { n } = this,
      index = [],
      colour = [],
      w = SEGMENTS + 1;
    for (let i = 0; i < n - 1; i++)
      for (let j = 0; j < SEGMENTS; j++) {
        const a = i * w + j,
          b = a + w;
        index.push(a, b, a + 1, b, b + 1, a + 1);
      }
    for (let i = 0; i < n; i++) for (let j = 0; j <= SEGMENTS; j++) C.set(i % 3 ? '#ffe9d2' : '#f3bfe0').toArray(colour, colour.length);
    for (const k of ['position', 'normal'])
      g.setAttribute(k, new THREE.BufferAttribute(new Float32Array(n * w * 3), 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('color', new THREE.Float32BufferAttribute(colour, 3));
    g.setAttribute('glow', new THREE.Float32BufferAttribute(new Float32Array(n * w).fill(0.1), 1));
    g.setIndex(index);
    const m = (this.tube = new THREE.Mesh(g, material));
    m.frustumCulled = false;
    m.castShadow = m.receiveShadow = true;
    this.kit.scene.add(m);
  }

  /** d: the dragon with its line P, the axes T, U and B, and what it knows of the landing; flat: below 1 while it unfolds at the first sight. */
  wear(d, flat) {
    this.tube.visible = this.scales.visible = d.now.show > 0.02;
    if (!this.tube.visible) return;
    const { P, U, B } = d,
      g = this.tube.geometry,
      pos = g.attributes.position.array,
      nor = g.attributes.normal.array;
    for (let i = 0, o = 0; i < this.n; i++) {
      const j = i * 3,
        r = d.radius(i / this.n) * 0.93 * d.now.show;
      for (let s = 0; s <= SEGMENTS; s++, o += 3) {
        const a = (s / SEGMENTS) * Math.PI * 2,
          c = Math.cos(a),
          q = Math.sin(a) * flat;
        for (let v = 0; v < 3; v++) nor[o + v] = U[j + v] * c + B[j + v] * q;
        pos[o] = P[j] + nor[o] * r;
        pos[o + 1] = Math.max(0.02, P[j + 1] + nor[o + 1] * r);
        pos[o + 2] = P[j + 2] + nor[o + 2] * r;
      }
    }
    g.attributes.position.needsUpdate = g.attributes.normal.needsUpdate = true;
    this.#turn(d, flat);
  }
  /** Every scale on its own: row by row from the tail to the head. */
  #turn(d, flat) {
    const { P, T, U, B, count: n, shown: front, t } = d,
      rows = Math.max(40, Math.ceil(n / ACROSS)),
      m = this.scales.instanceMatrix.array,
      c = this.scales.instanceColor.array,
      g = this.glow.array,
      long0 = Math.max(0.5 * d.size, ((d.length * 0.955) / rows) * 2.1),
      shake = d.known && d.landing && !this.kit.still && !d.red.size && d.now.sleep < 0.5;
    const o = [0, 0, 0],
      s = [0, 0, 0],
      h = [0, 0, 0],
      v = [0, 0, 0],
      q = [0, 0, 0],
      sound = n - d.red.size;
    let reds = 0;
    this.scales.count = n;
    for (let i = 0; i < n; i++) {
      const line = Math.floor(i / ACROSS),
        k = 0.985 - (line / rows) * 0.978,
        fi = clamp(k * this.n, 0, this.n - 1.001),
        i0 = Math.floor(fi),
        mix = fi - i0,
        a = i0 * 3,
        b = Math.min(this.n - 1, i0 + 1) * 3;
      const angle = (((i % ACROSS) + (line % 2 ? 0.75 : 0.25)) / ACROSS - 0.5) * 2 * SPREAD,
        ca = Math.cos(angle),
        sa = Math.sin(angle) * flat,
        r = d.radius(k);
      const red = d.red.has(i),
        rank = i - reds, // among the files that did not fail
        turn = red ? 0 : smooth((front - rank + 3) / 7 + (front >= sound ? 1 : 0)),
        out = Math.sin(turn * Math.PI);
      let tilt = 0.2 + out * 0.55 + (red ? 0.95 : 0);
      if (shake && rank >= front && rank < front + 12) tilt += 0.28 + 0.26 * Math.sin(t * 13 + i * 1.7); // the files being checked now
      const ct = Math.cos(tilt),
        st = Math.sin(tilt),
        wide = r * (red ? 0.95 : 0.6),
        long = long0 * (red ? 1.8 : 1),
        base = r * 0.97 + (out * 0.22 + (red ? 0.05 : 0)) * d.size,
        at = i * 16;
      const cf = turn > 0 && turn < 1 ? Math.cos(turn * Math.PI) : 1,
        sf = turn > 0 && turn < 1 ? out : 0;
      for (let w = 0; w < 3; w++) {
        const u = U[a + w] + (U[b + w] - U[a + w]) * mix,
          e = B[a + w] + (B[b + w] - B[a + w]) * mix,
          f = T[a + w] + (T[b + w] - T[a + w]) * mix;
        o[w] = u * ca + e * sa;
        s[w] = e * ca - u * sa;
        v[w] = f * ct + o[w] * st;
        const up = o[w] * ct - f * st;
        h[w] = s[w] * cf + up * sf;
        q[w] = up * cf - s[w] * sf;
        m[at + w] = h[w] * wide;
        m[at + 4 + w] = v[w] * long;
        m[at + 8 + w] = q[w] * d.size;
        m[at + 12 + w] = P[a + w] + (P[b + w] - P[a + w]) * mix + o[w] * base;
      }
      m[at + 3] = m[at + 7] = m[at + 11] = 0;
      m[at + 15] = 1;
      if (m[at + 13] < 0.03) m[at + 13] = 0.03;
      if (red) {
        reds++;
        BAD.toArray(c, i * 3);
        g[i] = 0.9;
        d.wound.set(m[at + 12], m[at + 13], m[at + 14]);
      } else if (turn >= 0.5) {
        tone(k, C);
        if ((line + i) % 3 === 0) C.offsetHSL(0, 0, 0.05);
        C.toArray(c, i * 3);
        g[i] = 0.34 + out * 0.6;
      } else {
        (d.untold ? UNTOLD : PLAIN).toArray(c, i * 3);
        g[i] = 0.02 + out * 0.5;
      }
    }
    this.#send(this.scales.instanceMatrix, n);
    this.#send(this.scales.instanceColor, n);
    this.#send(this.glow, n);
  }
  #send(a, n) {
    a.clearUpdateRanges();
    a.addUpdateRange(0, n * a.itemSize);
    a.needsUpdate = true;
  }
}
