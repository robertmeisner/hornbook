// shapes.js: the few basic shapes of the workshop. Everything on the bench is melted together from these.
import * as THREE from 'three';

/** A box with soft edges: a grid of three by three whose outer cells are the bevel. */
export function rbox(w, h, d, r = 0.04) {
  const g = new THREE.BoxGeometry(w, h, d, 3, 3, 3),
    p = g.attributes.position,
    n = g.attributes.normal,
    half = [w / 2, h / 2, d / 2],
    v = [0, 0, 0],
    o = [0, 0, 0];
  r = Math.min(r, w / 2.01, h / 2.01, d / 2.01);
  for (let i = 0; i < p.count; i++) {
    v[0] = p.getX(i);
    v[1] = p.getY(i);
    v[2] = p.getZ(i);
    for (let c = 0; c < 3; c++) {
      const s = Math.sign(v[c]);
      o[c] = Math.abs(v[c]) > half[c] * 0.9 ? s : 0;
      v[c] = s * (half[c] - r);
    }
    const l = Math.hypot(...o) || 1;
    p.setXYZ(i, v[0] + (o[0] / l) * r, v[1] + (o[1] / l) * r, v[2] + (o[2] / l) * r);
    n.setXYZ(i, o[0] / l, o[1] / l, o[2] / l);
  }
  return g;
}
/** A plain box: twelve triangles, for what is thin or far away. */
export const box = (w, h, d) => new THREE.BoxGeometry(w, h, d);
export const cyl = (above, below, h, seg = 16, open = false) => new THREE.CylinderGeometry(above, below, h, seg, 1, open);
export const ball = (r, w = 12, h = 8) => new THREE.SphereGeometry(r, w, h);
export const ring = (r, thick, seg = 28, side = 6) => new THREE.TorusGeometry(r, thick, side, seg);
export const lathe = (points, seg = 18) =>
  new THREE.LatheGeometry(
    points.map(([x, y]) => new THREE.Vector2(x, y)),
    seg,
  );
/** A flat shape made thick: its outline as a function that draws on a THREE.Shape. */
export const slab = (draw, depth, round = 10) => {
  const s = new THREE.Shape();
  draw(s);
  return new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: false, curveSegments: round });
};

/** A toothed wheel lying in the x-y plane, with holes between its spokes. */
export function gear(r, teeth, depth = 0.12, spokes = 5) {
  const s = new THREE.Shape(),
    n = teeth * 4;
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * Math.PI * 2,
      q = i % 4 < 2 ? r : r * 0.87;
    s[i ? 'lineTo' : 'moveTo'](Math.cos(a) * q, Math.sin(a) * q);
  }
  for (let i = 0; i < spokes; i++) {
    const a = ((i + 0.5) / spokes) * Math.PI * 2,
      w = (Math.PI / spokes) * 0.72,
      h = new THREE.Path();
    h.absarc(0, 0, r * 0.7, a - w, a + w, false);
    h.absarc(0, 0, r * 0.27, a + w * 0.6, a - w * 0.6, true);
    h.closePath();
    s.holes.push(h);
  }
  const g = new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: false, curveSegments: 4 });
  g.translate(0, 0, -depth / 2);
  return g;
}

const T = new THREE.Vector3(),
  U = new THREE.Vector3(),
  B = new THREE.Vector3(),
  P = {};
/** A round wire along a kit path, `side` beside it and `drop` below it. */
export function wire(path, thick, { side = 0, drop = 0, sides = 5, step = 0.3 } = {}) {
  const n = Math.max(2, Math.round(path.length / step)),
    pos = [],
    nor = [],
    index = [];
  for (let i = 0; i <= n; i++) {
    path.at(i / n, P);
    path.ahead(i / n, T);
    B.set(-T.z, 0, T.x);
    if (B.lengthSq() < 1e-3) B.set(1, 0, 0);
    B.normalize();
    U.crossVectors(B, T).normalize();
    if (U.y < 0) U.negate();
    for (let k = 0; k < sides; k++) {
      const q = (k / sides) * Math.PI * 2,
        x = Math.cos(q),
        y = Math.sin(q);
      nor.push(B.x * x + U.x * y, B.y * x + U.y * y, B.z * x + U.z * y);
      pos.push(P.x + B.x * (side + x * thick) + U.x * y * thick, P.y + U.y * y * thick - drop, P.z + B.z * (side + x * thick) + U.z * y * thick);
      if (i) {
        const a = (i - 1) * sides + k,
          b = (i - 1) * sides + ((k + 1) % sides);
        index.push(a, b, a + sides, b, b + sides, a + sides);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setIndex(index);
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  return g;
}

/** One moving part, from its parts. */
export function part(kit, material, parts, at) {
  const m = new THREE.Mesh(kit.melt(parts), material);
  m.position.set(...at);
  m.castShadow = true;
  kit.scene.add(m);
  return m;
}
