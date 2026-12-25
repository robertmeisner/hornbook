// shapes.js: the bodies of First Light: the prism, the gems, the birds, and flat strips for light.
import * as THREE from 'three';

export function prismShape() {
  const s = new THREE.Shape(), r = 9;
  for (let i = 0; i < 3; i++) { const a = Math.PI / 2 + i * Math.PI * 2 / 3; s[i ? 'lineTo' : 'moveTo'](r * Math.cos(a), r * Math.sin(a)); }
  s.closePath(); return new THREE.ExtrudeGeometry(s, { depth: 6.8, bevelEnabled: false }).translate(0, 0, -3.4);
}

/** A rough ball whose corners know where they lie on a brilliant (aCut): the shader cuts it finer from station to station. */
export function gemShape() {
  const g = new THREE.IcosahedronGeometry(1, 1), p = g.attributes.position, cut = new Float32Array(p.count * 3), v = new THREE.Vector3(),
    side = (a, y) => new THREE.Vector3(Math.cos(a), y, Math.sin(a)).normalize();
  const planes = [[new THREE.Vector3(0, 1, 0), 0.62], [new THREE.Vector3(0, -1, 0), 1.05]];
  for (let i = 0; i < 8; i++) { const a = i / 8 * Math.PI * 2, b = a + Math.PI / 8;
    planes.push([side(a, 0.95), 0.84], [side(b, -0.85), 0.76], [side(b, 0), 0.98]); }
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i).normalize(); let r = 9;
    for (const [n, d] of planes) { const k = n.dot(v); if (k > 1e-3) r = Math.min(r, d / k); }
    cut.set([v.x * r, v.y * r, v.z * r], i * 3);
  }
  return g.setAttribute('aCut', new THREE.BufferAttribute(cut, 3));
}

/** An agent: a folded bird of glass, beak along +z. The shader beats everything that lies far from its middle. */
export function birdShape() {
  const beak = [0, 0.04, 1.3], head = [0, 0.2, 0.62], back = [0, 0.17, -0.1], belly = [0, -0.22, 0.05], rump = [0, 0.03, -0.72], tail = [0, 0.05, -1.05],
    f = [];
  for (const side of [-1, 1]) {
    const at = (x, y, z) => [x * side, y, z], chest = at(0.17, 0, 0.32), hip = at(0.11, 0.02, -0.38), elbow = at(0.72, 0.1, 0.52),
      tip = at(1.6, 0.04, -0.3), feather = at(0.78, 0.04, -0.4), fan = at(0.36, 0.1, -1.38);
    f.push(beak, chest, head, beak, belly, chest, head, chest, back, back, chest, hip, back, hip, rump, belly, hip, chest, belly, rump, hip,
      chest, elbow, hip, elbow, feather, hip, elbow, tip, feather, rump, fan, tail);
  }
  const p = new THREE.Float32BufferAttribute(f.flat(), 3); return new THREE.BufferGeometry().setAttribute('position', p).setAttribute('aCut', p);
}

export const strip = (pieces) => new THREE.PlaneGeometry(1, 1, pieces, 1);
/** One blade of the ring for each test file. aBad: 1 for a test that failed. */
export function bladeShape(count) {
  const one = new THREE.OctahedronGeometry(1, 0).scale(0.19, 0.38, 0.11), g = new THREE.InstancedBufferGeometry();
  for (const k of ['position', 'normal']) g.setAttribute(k, one.attributes[k]);
  g.setAttribute('aI', new THREE.InstancedBufferAttribute(Float32Array.from({ length: count }, (_, i) => i), 1));
  g.setAttribute('aBad', new THREE.InstancedBufferAttribute(new Float32Array(count), 1)); g.instanceCount = count; return g;
}
