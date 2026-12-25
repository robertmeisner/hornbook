// marks.js: solid rings of light on the ground, for what must be seen: a stop, a failure, something that waits for the person, a place that is kept.
// The soft light of the kit adds up and turns pale on snow; these keep their colour.
import * as THREE from 'three';
import { placeOf } from './places.js';
import { SMOOTH, Shape, at, stand } from './shape.js';

const M = new THREE.Matrix4(),
  Q = {};

export class Marks {
  constructor(kit, look) {
    this.kit = kit;
    const flat = [-Math.PI / 2, 0, 0],
      shape = new Shape();
    for (const [r, wide] of [
      [0.86, 0.1],
      [0.66, 0.035],
    ])
      shape.add(new THREE.RingGeometry(r, r + wide, 44), '#ffffff', at(0, 0, 0, ...flat), { ...SMOOTH, glow: 1 });
    this.rings = kit.crowd(shape.build(), look.solid, 24, { colour: true });
  }
  /** near: seen from close by a ring is smaller, it need not call any more. */
  begin(near) {
    this.near = near;
    this.small = 1 - 0.3 * near;
    this.rings.begin();
  }
  /** A ring around a point; it breathes a little. lift: over the ground. */
  ring(point, size, colour, lift = 0.07) {
    const q = placeOf(point, Q),
      s = size * this.small * (1 + 0.06 * Math.sin(this.kit.t * 2.6));
    this.rings.put(stand(q.p, q.a, Math.max(0, q.h) + lift, 0, s, M), colour);
  }
  end() {
    this.rings.end();
  }
}
