// shape.js: how shapes are put together, and how something stands on a round world. A Shape gathers simple solids into one geometry with a colour,
// a glow and a house in each corner, so a whole village is one draw call.
import * as THREE from 'three';
import { R, RAD, dirOf, placeOf } from './places.js';

/** What things are made of. Colours that mean something come from kit.ink and are given to each thing when it is drawn. */
export const C = {
  ink: '#1a1433',
  cream: '#f6f0ff',
  snow: '#f1edff',
  wood: '#c98f6b',
  woodDark: '#8a5a55',
  stone: '#8d83b5',
  stoneDark: '#5d5488',
  magenta: '#ff4fa3',
  violet: '#8b5cff',
  cyan: '#36c9ff',
  mint: '#7cf0c4',
  amber: '#ffb648',
  metal: '#c9c6e6',
  warm: '#ffd38a',
};

const X = new THREE.Vector3(),
  Y = new THREE.Vector3(),
  Z = new THREE.Vector3(),
  A = new THREE.Matrix4(),
  B = new THREE.Matrix4(),
  at0 = {};
/** The frame of something that stands on the planet: up is away from the middle, its front (z) looks downhill, away from the pole; yaw turns it. */
export function stand(p, a, h = 0, yaw = 0, size = 1, out = new THREE.Matrix4()) {
  Y.copy(dirOf(p, a, at0));
  const cp = Math.cos(p * RAD),
    sa = Math.sin(a * RAD),
    ca = Math.cos(a * RAD);
  Z.set(cp * sa, -Math.sin(p * RAD), cp * ca);
  X.crossVectors(Y, Z);
  out.makeBasis(X, Y, Z).setPosition(Y.x * (R + h), Y.y * (R + h), Y.z * (R + h));
  if (yaw) out.multiply(A.makeRotationY(yaw * RAD));
  if (size !== 1) out.multiply(B.makeScale(size, size, size));
  return out;
}
/**
 * The same for a point of the world;
   `lift` is added to its height. From far away one looks at the front of the planet from above, so whoever stands there
 * leans towards the top of it, as far as `upright` says; from near they stand straight.
 */
export function standAt(point, yaw = 0, size = 1, out = new THREE.Matrix4(), lift = 0) {
  const q = placeOf(point, at0),
    { p, a, h } = q,
    k = 0.62 * lean,
    up = Math.atan2((1 - k) * Math.sin(p * RAD), (1 - k) * Math.cos(p * RAD) + k) / RAD;
  stand(p, a, Math.max(0, h) + lift, 0, 1, out);
  out.multiply(A.makeRotationX(-Math.min(40, p - up) * RAD));
  if (yaw) out.multiply(A.makeRotationY(yaw * RAD));
  return size === 1 ? out : out.multiply(B.makeScale(size, size, size));
}
/** A point high over another one, for a light that must be seen: up on the page rather than out to the side, wherever on the planet it stands. */
export function skyward(point, far, out) {
  const l = Math.hypot(point.x, point.y, point.z) || 1,
    x = (point.x / l) * 0.35,
    y = (point.y / l) * 0.35 + 0.8,
    z = (point.z / l) * 0.35,
    k = far / Math.hypot(x, y, z);
  out.x = point.x + x * k;
  out.y = point.y + y * k;
  out.z = point.z + z * k;
  return out;
}
let lean = 1;
/** 1: everybody leans as the first sight needs it, 0: they stand straight. */
export const upright = (k) => {
  lean = k;
};
const E = new THREE.Euler(),
  Q = new THREE.Quaternion(),
  P = new THREE.Vector3(),
  S = new THREE.Vector3();
/** A place inside a thing: moved, turned, sized; written into a matrix. */
export function into(out, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = sx, sz = sx) {
  return out.compose(P.set(x, y, z), Q.setFromEuler(E.set(rx, ry, rz)), S.set(sx, sy, sz));
}
/** The same as a new matrix, for building shapes. */
export const at = (...numbers) => into(new THREE.Matrix4(), ...numbers);

export class Shape {
  constructor() {
    this.position = [];
    this.normal = [];
    this.color = [];
    this.glow = [];
    this.house = [];
  }
  /** colour: a colour or a function (x, y, z of the corner in the solid's own space) → colour. glow: shines by itself. house: whose window it is. */
  add(geometry, colour, matrix = null, { glow = 0, smooth = false, house = 0 } = {}) {
    const g = geometry.index ? geometry.toNonIndexed() : geometry,
      own = g.attributes.position.array.slice(),
      c = new THREE.Color();
    if (matrix) g.applyMatrix4(matrix);
    if (!smooth) g.computeVertexNormals();
    const p = g.attributes.position.array,
      n = g.attributes.normal.array;
    for (let i = 0; i < p.length; i += 3) {
      this.position.push(p[i], p[i + 1], p[i + 2]);
      this.normal.push(n[i], n[i + 1], n[i + 2]);
      c.set(typeof colour === 'function' ? colour(own[i], own[i + 1], own[i + 2]) : colour);
      this.color.push(c.r, c.g, c.b);
      this.glow.push(glow);
      this.house.push(house);
    }
    g.dispose();
    if (g !== geometry) geometry.dispose();
    return this;
  }
  /** Everything of another shape, moved. */
  join(other, matrix) {
    const g = other.build();
    g.applyMatrix4(matrix);
    const { position, normal } = g.attributes,
      push = (to, from) => {
        for (const v of from) to.push(v);
      };
    push(this.position, position.array);
    push(this.normal, normal.array);
    push(this.color, other.color);
    push(this.glow, other.glow);
    push(this.house, other.house);
    g.dispose();
    return this;
  }
  build() {
    const g = new THREE.BufferGeometry();
    for (const [k, w] of [
      ['position', 3],
      ['normal', 3],
      ['color', 3],
      ['glow', 1],
      ['house', 1],
    ])
      g.setAttribute(k, new THREE.Float32BufferAttribute(this[k], w));
    return g;
  }
}
export const box = (w, h, d) => new THREE.BoxGeometry(w, h, d);
export const cyl = (top, foot, h, n = 8, open = false) => new THREE.CylinderGeometry(top, foot, h, n, 1, open);
export const cone = (r, h, n = 7, open = false) => new THREE.ConeGeometry(r, h, n, 1, open);
export const ball = (r, d = 1) => new THREE.IcosahedronGeometry(r, d);
export const ring = (r, t, n = 24, arc = Math.PI * 2) => new THREE.TorusGeometry(r, t, 6, n, arc);
/** A box with soft edges. */
export function soft(w, h, d, r, n = 3) {
  const g = new THREE.BoxGeometry(w, h, d, n, n, n),
    p = g.attributes.position,
    o = g.attributes.normal,
    v = new THREE.Vector3(),
    c = new THREE.Vector3(),
    keep = THREE.MathUtils.clamp,
    edge = (x, s) => {
      const t = x / (s / 2);
      return Math.sign(t) * (Math.abs(t) > 0.99 ? s / 2 : s / 2 - r);
    };
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    v.set(edge(v.x, w), edge(v.y, h), edge(v.z, d)); // rows of corners sit where the rounding begins
    c.set(keep(v.x, -w / 2 + r, w / 2 - r), keep(v.y, -h / 2 + r, h / 2 - r), keep(v.z, -d / 2 + r, d / 2 - r));
    v.sub(c).normalize();
    o.setXYZ(i, v.x, v.y, v.z);
    p.setXYZ(i, c.x + v.x * r, c.y + v.y * r, c.z + v.z * r);
  }
  return g;
}
export const SMOOTH = { smooth: true };
