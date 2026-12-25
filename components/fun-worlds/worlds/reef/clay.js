// clay.js: the forms of the reef are kneaded from numbers. Collects corners, normals and own numbers, then becomes one geometry.
import { BufferAttribute, BufferGeometry } from 'three';

const { abs, cos, hypot, max, min, round, sin } = Math;
export const TAU = Math.PI * 2, GOLDEN = Math.PI * (3 - Math.sqrt(5));

export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const unit = (a) => { const l = hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
/** `pieces` steps on a bent line from a to c that leans towards b. */
export function bend(a, b, c, pieces) {
  return Array.from({ length: pieces + 1 }, (_, i) => {
    const t = i / pieces, s = 1 - t;
    return [0, 1, 2].map((k) => s * s * a[k] + 2 * s * t * b[k] + t * t * c[k]);
  });
}

export class Clay {
  /** extra: how many own numbers each corner carries, for the shader. */
  constructor(extra = 0) { this.places = []; this.normals = []; this.own = []; this.index = []; this.extra = extra; }
  get size() { return this.places.length / 3; }

  corner(p, n, own = []) {
    this.places.push(p[0], p[1], p[2]); this.normals.push(n[0], n[1], n[2]);
    for (let k = 0; k < this.extra; k++) this.own.push(own[k] ?? 0);
    return this.size - 1;
  }
  /** A grid from f(u, v) → [place, normal, own?], u and v from 0 to 1. */
  sheet(nu, nv, f, own) {
    const at = this.size, row = nv + 1;
    for (let a = 0; a <= nu; a++) for (let b = 0; b <= nv; b++) { const [p, n, more] = f(a / nu, b / nv); this.corner(p, n, more ?? own); }
    for (let a = 0; a < nu; a++) for (let b = 0; b < nv; b++) { const q = at + a * row + b; this.index.push(q, q + 1, q + row, q + 1, q + row + 1, q + row); }
    return this;
  }
  /** r: one radius or three. */
  ball(c, r, nu, nv, own) {
    const s = Array.isArray(r) ? r : [r, r, r];
    return this.sheet(nu, nv, (u, v) => {
      const a = u * Math.PI, b = v * TAU, d = [sin(a) * cos(b), cos(a), sin(a) * sin(b)];
      return [[c[0] + d[0] * s[0], c[1] + d[1] * s[1], c[2] + d[2] * s[2]], unit([d[0] / s[0], d[1] / s[1], d[2] / s[2]])];
    }, own);
  }
  /** A tube along points, with a radius at each of them. */
  tube(path, radii, sides, own) {
    const last = path.length - 1, frames = path.map((p, k) => {
      const d = unit(sub(path[min(k + 1, last)], path[max(k - 1, 0)])), s = unit(cross(d, abs(d[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0]));
      return [p, s, cross(d, s)];
    });
    return this.sheet(last, sides, (u, v) => {
      const k = round(u * last), [p, s, t] = frames[k], a = v * TAU, n = add([s[0] * cos(a), s[1] * cos(a), s[2] * cos(a)], t, sin(a));
      return [add(p, n, radii[k]), n];
    }, own);
  }
  /** A round body from an outline of [radius, height] pairs. */
  lathe(line, sides, own) {
    const last = line.length - 1;
    return this.sheet(last, sides, (u, v) => {
      const k = round(u * last), a = v * TAU, [r, y] = line[k], [r0, y0] = line[max(0, k - 1)], [r1, y1] = line[min(last, k + 1)];
      return [[r * cos(a), y, r * sin(a)], unit([(y1 - y0) * cos(a), r0 - r1, (y1 - y0) * sin(a)])];
    }, own);
  }
  /** names: { aPart: 2 } hands the own numbers to the shader under these names, in this order. */
  geometry(names = {}) {
    const g = new BufferGeometry(), n = this.size; let o = 0;
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.places), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(this.normals), 3));
    for (const [name, width] of Object.entries(names)) {
      const a = new Float32Array(n * width);
      for (let k = 0; k < n; k++) for (let j = 0; j < width; j++) a[k * width + j] = this.own[k * this.extra + o + j];
      g.setAttribute(name, new BufferAttribute(a, width)); o += width;
    }
    g.setIndex(new BufferAttribute(n > 65535 ? new Uint32Array(this.index) : new Uint16Array(this.index), 1));
    return g;
  }
}
