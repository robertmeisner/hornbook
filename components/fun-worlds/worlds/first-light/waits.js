// waits.js: what waits for the person: amber gems in front, near the lower edge, each with a pillar and rings that call.
import * as THREE from 'three';
import { near } from '../../stage/kit/ease.js';
import { needsAt } from './places.js';

export const MOST = 5;                                               // shortcut: gems at most, the label says how many wait
const FALL = 2.6, B = {};                                            // from a gem to its label

export class Waits {
  constructor(kit, { gems, tall }) {
    Object.assign(this, { kit, gems, tall, n: 0, show: 0, spots: Array.from({ length: MOST }, (_, i) => new THREE.Vector3(...needsAt(i, tall))) });
    this.rest = new THREE.Vector3(...needsAt(0, tall)); this.below = this.rest.clone(); this.below.y -= FALL;       // the gems sway, their label does not
    this.thing = { id: 'needs', at: this.spots[0], size: 1.6, side: 'below' };
    // a label may lie on the body of its own thing, so the gems are a thing beside it: then no label covers them, their own neither
    this.bodies = { id: 'extra:waits', at: this.thing.at, size: 1.6, hidden: true, body: [] };
  }
  /** One gem is found at its place; a pointer finds several along the line through them, for a line of one point is found nowhere. */
  set(count) {
    const n = this.n = Math.min(MOST, count ?? 0), { thing } = this; this.bodies.body = this.holds();
    thing.along = n > 1 ? this.spots.slice(0, n) : undefined; thing.anchor = n > 1 ? this.rest : this.below;
  }
  /** The places of the gems, for a view that has to hold them. */
  holds() { return Array.from({ length: this.n }, (_, i) => [...needsAt(i, this.tall), 1.6]); }
  /** The same with the room their label takes below them. */
  sight(r) { const { x, y, z } = this.below; return this.n ? [...this.holds().map((g) => [g[0], g[1], g[2], r]), [x, y - 1.6, z, 3]] : []; }
  /** Before all other gems and lights of a picture, so that their limits never take these away. */
  frame(dt, t) {
    const { ink, lights } = this.kit, on = this.show = near(this.show, this.n ? 1 : 0, 2, dt);
    for (let i = 0; i < this.n; i++) {
      const at = this.spots[i]; at.y = needsAt(i, this.tall)[1] + Math.sin(t * 0.7 + i * 2) * 0.3; B.x = at.x; B.y = at.y + 11; B.z = at.z;
      const g = this.gems.add(at, 0.95 * on); this.gems.set('aGem', g, 0.8, 0.9, 0.2 + i * 0.13, 0);
      this.gems.set('aTint', g, ink.amber.r, ink.amber.g, ink.amber.b); lights.glow(at, 4.4, ink.amber, 0.85 * on, 'call', i * 0.21);
      lights.glow(at, 2.6, ink.amber, 0.5 * on); lights.beam(at, B, 0.2, 0.04, ink.amber, 0.6 * on, 'pillar');
    }
  }
}
