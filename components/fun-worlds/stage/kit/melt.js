// melt.js: many shapes melted into one geometry with colours in its corners: a whole house, or a whole town that stands still, is one draw call.
import * as THREE from 'three';

const M = new THREE.Matrix4(), N = new THREE.Matrix3(), Q = new THREE.Quaternion(), E = new THREE.Euler(), P = new THREE.Vector3(), S = new THREE.Vector3(),
  V = new THREE.Vector3(), C = new THREE.Color();

/**
 * parts: [{ shape, colour, at: [x, y, z], turn: [x, y, z], size: number or [x, y, z], matrix?, own? }]. own: { glow: 1, aMood: [1, 0, 0, 0] }, the same
 * names in every part; a part without one gets zeros. The shapes handed in are used up (disposed); to use one twice, set keep on its part.
 */
export function melt(parts) {
  const names = new Map(); let corners = 0, edges = 0;
  for (const p of parts) {
    corners += p.shape.attributes.position.count; edges += p.shape.index?.count ?? p.shape.attributes.position.count;
    for (const [k, v] of Object.entries(p.own ?? {})) names.set(k, Array.isArray(v) ? v.length : 1);
  }
  const pos = new Float32Array(corners * 3), nor = new Float32Array(corners * 3), col = new Float32Array(corners * 3),
    index = corners > 65535 ? new Uint32Array(edges) : new Uint16Array(edges);
  const own = new Map([...names].map(([k, w]) => [k, new Float32Array(corners * w)])), used = new Set(); let o = 0, e = 0;
  for (const p of parts) {
    const { position, normal } = p.shape.attributes, n = position.count, size = p.size ?? 1;
    const m = p.matrix ?? M.compose(P.set(...(p.at ?? [0, 0, 0])), Q.setFromEuler(E.set(...(p.turn ?? [0, 0, 0]))),
      Array.isArray(size) ? S.set(...size) : S.setScalar(size));
    N.getNormalMatrix(m); C.set(p.colour ?? '#fff');
    for (let i = 0; i < n; i++) {
      V.fromBufferAttribute(position, i).applyMatrix4(m).toArray(pos, (o + i) * 3);
      if (normal) V.fromBufferAttribute(normal, i).applyMatrix3(N).normalize().toArray(nor, (o + i) * 3);
      C.toArray(col, (o + i) * 3); for (const [k, w] of names) { const v = p.own?.[k]; if (v !== undefined) own.get(k).set(w === 1 ? [v] : v, (o + i) * w); }
    }
    const x = p.shape.index; for (let i = 0; i < (x?.count ?? n); i++) index[e++] = (x ? x.getX(i) : i) + o;
    o += n; if (!p.keep) used.add(p.shape);
  }
  const g = new THREE.BufferGeometry(); g.setIndex(new THREE.BufferAttribute(index, 1));
  for (const [k, a, w] of [['position', pos, 3], ['normal', nor, 3], ['color', col, 3], ...[...own].map(([k, a]) => [k, a, names.get(k)])]) g.setAttribute(k,
    new THREE.BufferAttribute(a, w));
  for (const s of used) s.dispose();
  return g;
}
