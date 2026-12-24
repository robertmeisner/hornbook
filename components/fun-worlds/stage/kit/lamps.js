// lamps.js: which of the finished tasks are lit (one task, a day, a search). One number for each, in the order of finished.list.
import * as THREE from 'three';
import { near } from './ease.js';

/** `attribute` (0 or 1 for each finished task) goes on the instances or points of the finished work; `uniforms.uLit` (0..1) says how far the picking is on. */
export class Lamps {
  constructor(finished, { spare = 300, instanced = true } = {}) {
    this.finished = finished; const a = new Float32Array(finished.list.length + spare);
    this.attribute = instanced ? new THREE.InstancedBufferAttribute(a, 1) : new THREE.BufferAttribute(a, 1); this.uniforms = { uLit: { value: 0 } };
    this.on = false;
  }
  /** ids: names such as 'task:DH-19', or null for none. */
  set(ids) {
    this.on = Boolean(ids?.length); if (!this.on) return;
    const a = this.attribute.array; a.fill(0);
    for (const id of ids) { const f = this.finished.get(id.slice(id.indexOf(':') + 1)); if (f && f.n <= a.length) a[f.n - 1] = 1; }
    this.attribute.needsUpdate = true;
  }
  frame(dt) { this.uniforms.uLit.value = near(this.uniforms.uLit.value, this.on ? 1 : 0, 5, dt); }
}
