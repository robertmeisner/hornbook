// pools.js: many equal shapes in one draw call. A Crowd places solid shapes by matrix, a Pool hands plain numbers to an own shader.
// Both are filled anew in every picture: begin(), one put() for each, end().
import * as THREE from 'three';

const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), S = new THREE.Vector3(), P = new THREE.Vector3(), E = new THREE.Euler();

const attribute = (max, width, still) => new THREE.InstancedBufferAttribute(new Float32Array(max * width),
  width).setUsage(still ? THREE.StaticDrawUsage : THREE.DynamicDrawUsage);
const send = (a, n) => { a.clearUpdateRanges(); a.addUpdateRange(0, n * a.itemSize); a.needsUpdate = true; };

export class Crowd {
  static stageOnly = ['dispose'];
  /** data: own numbers of each one, { aMood: 4 }. colour: put() takes a colour. */
  constructor(geometry, material, max, { data = {}, colour = false, order = 0, cast = false, receive = false } = {}) {
    this.max = max; this.own = geometry.clone(); this.data = {};                          // a copy, because the numbers hang on the shape
    for (const [k, w] of Object.entries(data)) this.own.setAttribute(k, this.data[k] = attribute(max, w));
    const m = this.mesh = new THREE.InstancedMesh(this.own, material, max);
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); m.frustumCulled = false; m.renderOrder = order; m.castShadow = cast; m.receiveShadow = receive;
    m.count = 0;
    if (colour) m.instanceColor = attribute(max, 3).setUsage(THREE.DynamicDrawUsage);
  }
  begin() { this.mesh.count = 0; }
  /** One more, by a ready matrix. Answers its number for set(), or -1 when the pool is full. */
  put(matrix, colour) {
    const m = this.mesh; if (m.count >= this.max) return -1;
    m.setMatrixAt(m.count, matrix); if (colour) m.setColorAt(m.count, colour);
    return m.count++;
  }
  /** One more, by place, size (a number or [x, y, z]) and turn (a quaternion, [x, y, z] in radians, or nothing). */
  add(at, size = 1, turn = null, colour = null) {
    const q = turn === null ? Q.identity() : Array.isArray(turn) ? Q.setFromEuler(E.set(...turn)) : turn;
    return this.put(M.compose(P.set(at.x, at.y, at.z), q, Array.isArray(size) ? S.set(...size) : S.setScalar(size)), colour);
  }
  set(name, i, ...numbers) { if (i >= 0) this.data[name].array.set(numbers, i * this.data[name].itemSize); }
  end() {
    const m = this.mesh, n = m.count; m.visible = n > 0; if (!n) return;
    send(m.instanceMatrix, n); if (m.instanceColor) send(m.instanceColor, n); for (const a of Object.values(this.data)) send(a, n);
  }
  dispose() { this.mesh.dispose(); this.own.dispose(); }
}

export class Pool {
  static stageOnly = ['dispose'];
  constructor(shape, layout, max, material, { order = 0 } = {}) {
    const g = this.geometry = new THREE.InstancedBufferGeometry(); this.max = max; this.n = 0; this.data = {};
    g.index = shape.index; for (const k in shape.attributes) g.setAttribute(k, shape.attributes[k]);
    for (const [k, w] of Object.entries(layout)) g.setAttribute(k, this.data[k] = attribute(max, w));
    g.instanceCount = 0; this.mesh = new THREE.Mesh(g, material); this.mesh.frustumCulled = false; this.mesh.renderOrder = order;
  }
  begin() { this.n = 0; }
  /** A place for one more: its number for set(), or -1 when the pool is full. */
  next() { return this.n < this.max ? this.n++ : -1; }
  set(name, i, a, b = 0, c = 0, d = 0) { const x = this.data[name], o = i * x.itemSize, r = x.array; r[o] = a; if (x.itemSize > 1) r[o + 1] = b;
    if (x.itemSize > 2) r[o + 2] = c; if (x.itemSize > 3) r[o + 3] = d; }
  end() { this.geometry.instanceCount = this.n; this.mesh.visible = this.n > 0; if (this.n) for (const a of Object.values(this.data)) send(a, this.n); }
  dispose() { this.geometry.dispose(); }
}
