// confetti.js: scraps of paper that are thrown up when something is finished. They lie on the page for a moment and are gone.
import * as THREE from 'three';
import { cut, oval } from './paper.js';

const MOST = 280,
  M = new THREE.Matrix4(),
  O = new THREE.Vector3(),
  Q = new THREE.Quaternion(),
  E = new THREE.Euler(),
  S = new THREE.Vector3(),
  TONES = ['#ff62ac', '#9468ff', '#36c9ff', '#7cf0c4', '#fff3e2'];

export class Confetti {
  constructor(kit, paper) {
    this.kit = kit;
    this.scraps = [];
    this.tones = TONES.map((c) => new THREE.Color(c));
    this.gold = new THREE.Color('#ffc94d');
    this.crowd = kit.crowd(
      kit.own(cut(oval(0, 0, 0.12, 0.12, 7), '#ffffff', { depth: 0.01, glow: 0.12 })),
      paper,
      MOST,
      { colour: true },
    );
  }
  throw({ x, y, z }, n, { gold = false, wide = 1 } = {}) {
    if (this.kit.still) return;
    const r = this.kit.random;
    for (let i = 0; i < n && this.scraps.length < MOST; i++)
      this.scraps.push({
        x,
        y,
        z,
        u: (r() - 0.5) * 13 * wide,
        v: 3 + r() * 9 * Math.sqrt(wide),
        w: (r() - 0.4) * 9 * wide,
        a: r() * 6,
        s: 3 + r() * 8,
        life: (3 + r() * 2.4) / Math.sqrt(this.kit.pace),
        size: 0.7 + r() * 0.8,
        tone: gold ? this.gold : this.tones[i % 5],
      });
  }
  frame(dt) {
    this.crowd.begin();
    const slow = Math.exp(-dt * 1.9);
    this.scraps = this.scraps.filter((p) => {
      p.life -= dt;
      p.v = Math.max(-2.2, p.v - 9 * dt);
      p.u *= slow;
      p.w *= slow;
      const falls = p.y > 0.05;
      if (falls) {
        p.x += (p.u + Math.sin(p.a + p.life * 3) * 0.8) * dt;
        p.y = Math.max(0.05, p.y + p.v * dt);
        p.z += p.w * dt;
        p.a += p.s * dt;
      }
      E.set(falls ? p.a : -1.57, falls ? p.a * 0.7 : 0, 0);
      this.crowd.put(M.compose(O.set(p.x, p.y, p.z), Q.setFromEuler(E), S.setScalar(p.size * Math.min(1, p.life * 1.5))), p.tone);
      return p.life > 0;
    });
    this.crowd.end();
  }
}
