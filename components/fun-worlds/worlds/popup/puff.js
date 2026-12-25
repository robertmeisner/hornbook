// puff.js: what rises when the dragon touches the paper: small clouds of card along its body, that swell, drift aside and are gone.
import * as THREE from 'three';

const CLOUDS = 14,
  LONG = 1.15; // seconds
const M = new THREE.Matrix4(),
  HERE = new THREE.Vector3(),
  WHITE = new THREE.Color('#fff6ea');

export class Puff {
  constructor(kit) {
    this.kit = kit;
    this.age = LONG;
    this.clouds = Array.from({ length: CLOUDS }, () => ({ x: 0, z: 0, u: 0, w: 0, s: 1, late: 0, tip: 0 }));
  }
  /** All along the body, on both sides, as large as the dragon is. */
  rise(dragon) {
    const { random } = this.kit;
    this.age = 0;
    this.clouds.forEach((c, i) => {
      const k = (i + 0.5) / CLOUDS,
        side = i % 2 ? 1 : -1;
      dragon.at(k, HERE);
      const r = dragon.radius(k);
      Object.assign(c, { x: HERE.x, z: HERE.z + side * r * 0.7, u: (random() - 0.5) * 1.1, w: side * (0.9 + random() * 0.8) });
      Object.assign(c, { s: dragon.size * (0.75 + random() * 0.6), late: k * 0.16 + random() * 0.05, tip: (random() - 0.5) * 0.5 });
    });
  }
  frame(dt, bits) {
    if (this.age >= LONG) return;
    this.age += dt * this.kit.pace;
    for (const c of this.clouds) {
      const k = (this.age - c.late) / (LONG - 0.22);
      if (k <= 0 || k >= 1) continue;
      const far = 1 - (1 - k) ** 3,
        s = c.s * Math.sin(Math.min(1, k * 1.35) * 1.571) * (1 - k ** 4);
      M.makeRotationZ(c.tip * (1 + k)).scale(HERE.setScalar(Math.max(1e-4, s)));
      bits.put('puff', M.setPosition(c.x + c.u * far, 0.12 + far * 0.75 * c.s, c.z + c.w * far * c.s), WHITE);
    }
  }
}
