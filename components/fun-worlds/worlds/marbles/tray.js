// tray.js: the tray at the front with what waits for the person: an amber marble for each, a raised arm and rings of light.
import * as THREE from 'three';
import { heap } from './heaps.js';
import { ball, cyl, part, rbox } from './shapes.js';

const P = new THREE.Vector3(),
  TRAY = {};

export class Tray {
  constructor(kit, S, T, metal) {
    Object.assign(this, { kit, T, need: 0, raised: 0 });
    const { tall } = kit,
      mesh = (parts, at) => part(kit, metal, parts, at);
    this.arm = mesh(
      [
        { shape: cyl(0.022, 0.022, 1.35, 8), ...S.brass, at: [0, 0.67, 0] },
        { shape: rbox(0.62, 0.36, 0.04, 0.03), ...S.paint(kit.ink.amber, 0.4, 0, 0, 0.35), at: [0.32, 1.16, 0] },
        { shape: ball(0.055, 8, 6), ...S.brass, at: [0, 1.38, 0] },
      ],
      [T.x - (tall ? 0.78 : 1.02), 0, T.z],
    );
    this.thing = {
      id: 'needs',
      at: new THREE.Vector3(T.x, 0.32, T.z),
      size: tall ? 0.7 : 0.95,
      anchor: new THREE.Vector3(T.x, 0.45, T.z),
      side: 'above',
    };
  }
  /** need: how many things wait, or null when that is not on record: then nothing is said. */
  show(need) {
    this.need = need ?? 0;
  }
  /** Amber marbles, a raised arm and rings of light: this waits for a person. */
  frame(dt, time) {
    const { kit, T } = this,
      { ink, lights } = kit;
    this.raised = kit.near(this.raised, this.need ? 1 : 0, 5, dt);
    this.arm.visible = this.raised > 0.01;
    if (!this.arm.visible) return;
    this.arm.rotation.z = (1 - this.raised) * -1.5;
    const beat = kit.still ? 0.8 : 0.65 + 0.35 * Math.sin(time * 2.4);
    P.set(T.x, 0.42, T.z);
    lights.glow(P, 2.1, ink.amber, 0.5 * beat * this.raised);
    lights.glow(P, 1.9, ink.amber, 0.8 * this.raised, 'call');
  }
  /** The marbles in the tray. */
  waiting(marbles) {
    if (this.raised < 0.02 || !this.need) return;
    const { T, kit } = this,
      w = kit.tall ? 0.65 : 0.9,
      n = Math.min(this.need, 24),
      h = heap({ x0: T.x - w, x1: T.x + w, y: 0.1, z: T.z + 0.18, deep: 2 }, n),
      wide = Math.min(n, Math.floor((w * 2) / (h.r * 2.06))) * h.r * 2.06;
    for (let i = 0; i < n; i++) {
      h.at(i, TRAY);
      TRAY.x -= w - wide / 2;
      marbles.add(TRAY, h.r * 1.15 * this.raised, kit.ink.amber, 0.5);
    }
  }
}
