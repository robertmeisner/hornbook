// waits.js: what waits for the person: amber gems in front, near the lower edge, each with a pillar and rings that call.
import * as THREE from 'three';
import { near } from '../../stage/kit/ease.js';
import { needsAt } from './places.js';

const MOST = 5, FALL = 2.6, A = {}, B = {};                          // shortcut: gems at most, the label says how many wait; FALL: from them to the label

export class Waits {
  constructor(kit, { gems, tall }) {
    Object.assign(this, { kit, gems, tall, n: 0, show: 0 });
    this.thing = { id: 'needs', at: new THREE.Vector3(...needsAt(0, tall)), size: 1.6, anchor: new THREE.Vector3(), side: 'below' };
    // a label may lie on the body of its own thing, so the gems are a thing beside it: then no label covers them, their own neither
    this.bodies = { id: 'extra:waits', at: this.thing.at, size: 1.6, hidden: true, body: [] };
  }
  set(count) {
    const n = this.n = Math.min(MOST, count ?? 0), { anchor } = this.thing; this.bodies.body = this.holds();
    anchor.set(...needsAt((Math.max(1, n) - 1) / 2, this.tall)); anchor.y -= FALL;
  }
  /** The places of the gems, for a view that has to hold them. */
  holds() { return Array.from({ length: this.n }, (_, i) => [...needsAt(i, this.tall), 1.6]); }
  /** The same with the room their label takes below them. */
  sight(r) { const { x, y, z } = this.thing.anchor; return this.n ? [...this.holds().map((g) => [g[0], g[1], g[2], r]), [x, y - 1.6, z, 3]] : []; }
  /** Before the crowd of gems ends its picture. */
  frame(dt, t) {
    const { ink, lights } = this.kit, on = this.show = near(this.show, this.n ? 1 : 0, 2, dt);
    for (let i = 0; i < this.n; i++) {
      [A.x, A.y, A.z] = needsAt(i, this.tall); A.y += Math.sin(t * 0.7 + i * 2) * 0.3; B.x = A.x; B.y = A.y + 11; B.z = A.z;
      const g = this.gems.add(A, 0.95 * on); this.gems.set('aGem', g, 0.8, 0.9, 0.2 + i * 0.13, 0);
      this.gems.set('aTint', g, ink.amber.r, ink.amber.g, ink.amber.b); lights.glow(A, 4.4, ink.amber, 0.85 * on, 'call', i * 0.21);
      lights.glow(A, 2.6, ink.amber, 0.5 * on); lights.beam(A, B, 0.2, 0.04, ink.amber, 0.6 * on, 'pillar');
    }
  }
}
