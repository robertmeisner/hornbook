// others.js: the other projects as small prisms far away, each with as many stars as it has finished tasks.
import * as THREE from 'three';
import { Arm } from './arm.js';
import { Heart } from './heart.js';
import { FAR_MOST, FAR_SIZE, farAt } from './places.js';

const A = new THREE.Vector3(), B = new THREE.Vector3(), FLOCK = 8, REST = 24;                       // birds drawn at one of them; lights of the rest

export class Others {
  constructor(kit, { dim, sky, tall }) {
    Object.assign(this, { kit, dim, sky, tall, far: new Map(), rest: [] }); const at = new THREE.Vector3(...farAt(FAR_MOST, tall));
    this.crowd = { id: 'extra:others', at, size: 5.5, side: 'below', label: true, rank: 480, anchor: at.clone().add(A.set(0, -5, 0)) };
  }
  all() { return this.far.values(); }
  get(key) { return this.far.get(key) ?? null; }

  /** Who is there already keeps its place, a new one takes the first that is free, and who left is gone with everything it had. */
  show(list, instant) {
    const here = new Set(list.map((p) => p.key));
    for (const [key, o] of this.far) if (!here.has(key)) { o.heart.dispose(); o.arm.dispose(); this.far.delete(key); }
    this.rest = [];
    for (const p of list) {
      const o = this.far.get(p.key) ?? this.#settle(p); if (!o) { this.rest.push(p); continue; }
      o.data = p; if ((p.done ?? 0) > o.arm.room) { o.arm.dispose(); o.arm = this.#arm(p, o.at); }
      o.arm.count(p.done ?? 0); o.arm.uniforms.uRoot.value = 0.4; o.heart.uniforms.uOpen.value = p.landing ? 1 : 0;
      o.heart.landing = p.landing ? { failed: p.failed ? ['?'] : [] } : null; if (instant) o.heart.fail = p.failed ? 1 : 0;
    }
    const n = this.rest.length, sum = (k) => this.rest.reduce((all, p) => all + (p[k] ?? 0), 0),
      failed = sum('failed'), stopped = sum('stopped'), waits = sum('needsYou');
    this.crowd.words = { head: `${n} more ${n === 1 ? 'project' : 'projects'}`, tone: failed + stopped ? 'bad' : waits ? 'wait' : null,
      text: [failed && `${failed} ${failed === 1 ? 'check' : 'checks'} failed`, stopped && `${stopped} ${stopped === 1 ? 'agent' : 'agents'} stopped`,
        waits && `${waits} for you`].filter(Boolean).join(', ') };
  }
  #settle(p) {
    const taken = new Set([...this.far.values()].map((o) => o.slot)), slot = Array.from({ length: FAR_MOST }, (_, i) => i).find((i) => !taken.has(i));
    if (slot === undefined) return null;
    const at = new THREE.Vector3(...farAt(slot, this.tall)), o = { slot, at, arm: this.#arm(p, at),
      heart: new Heart(this.kit, { dim: this.dim, at: at.toArray(), scale: FAR_SIZE, sky: this.sky, ring: false }),
      thing: { id: `project:${p.key}`, at, size: 5.5, side: 'below', anchor: at.clone().add(A.set(0, -4, 0)) } };
    this.far.set(p.key, o); return o;
  }
  #arm(p, at) { return new Arm(this.kit, { dim: this.dim, at: at.toArray(), scale: FAR_SIZE, list: [], count: p.done ?? 0, dust: 5, pieces: 120 }); }

  frame(dt, t) {
    const { ink, lights } = this.kit;
    for (const o of this.far.values()) {
      const p = o.data, c = o.at, birds = Math.min(p.agents, FLOCK); o.heart.frame(dt, t); A.set(c.x - 34, c.y - 13, c.z + 14);
      if (p.open) lights.beam(A, c, 0.3, 0.12, ink.pale, 0.25 + Math.min(0.6, p.agents * 0.15), 'flow', 1.5);
      for (let i = 0; i < birds; i++) { const a = t * 0.35 + i / birds * 6.283; B.set(c.x + Math.cos(a) * 8.5, c.y + Math.sin(a) * 4, c.z + Math.sin(a) * 7);
        lights.glow(B, 1.5, i < p.stopped ? ink.red : ink.violet, 0.9); }
      if (p.stopped + p.failed) { B.set(c.x, c.y + 26, c.z); lights.beam(c, B, 0.6, 0.1, ink.red, 0.9, 'pillar'); lights.glow(c, 9, ink.red, 0.9, 'call'); }
      else if (p.needsYou) { B.set(c.x, c.y + 8, c.z + 4); lights.glow(B, 6, ink.amber, 0.9, 'call'); }
    }
    this.rest.slice(0, REST).forEach((p, i) => { const a = i * 2.4, r = 1.3 * Math.sqrt(i + 0.5);
      B.copy(this.crowd.at); B.x += Math.cos(a) * r; B.y += Math.sin(a) * r;
      lights.glow(B, 2, p.failed + p.stopped ? ink.red : p.needsYou ? ink.amber : ink.pale, 0.9); });
  }
  things(out) { for (const o of this.far.values()) out.push(o.thing); if (this.rest.length) out.push(this.crowd); }
}
