// dial.js: how much the computer has to do, and under it one lamp for each place for long checks. Without a record there is no pointer and no lamp.
import * as THREE from 'three';
import { ball, part, rbox } from './shapes.js';

const PI = Math.PI;

export class Dial {
  constructor(kit, S, G, metal, beads) {
    Object.assign(this, { kit, G, beads, needle: 0 });
    const mesh = (parts, at) => part(kit, metal, parts, at);
    const g = rbox(0.032, G.r * 0.74, 0.02, 0.008);
    g.translate(0, G.r * 0.25, 0);
    this.pointer = mesh(
      [
        { shape: g, ...S.paint('#5a2ca8', 0.35) },
        { shape: ball(0.05, 8, 6), ...S.brass },
      ],
      [G.x, G.y, G.z + 0.115],
    );
    this.thing = { id: 'extra:dial', at: new THREE.Vector3(G.x, G.y, G.z), size: G.r, label: false, words: { head: '', text: '' } };
  }
  show({ computer: c, testPlaces: t }) {
    Object.assign(this, { computer: c, places: t });
    const w = this.thing.words,
      said = [];
    w.head = c ? `The computer has ${Math.round(c.load)} things to do at once` : 'How busy the computer was is not on record';
    if (c) said.push(`and ${c.cores} hands for it`);
    if (t) said.push(`${t.taken} of ${t.total} places for long checks are taken${t.waiting ? `, ${t.waiting} wait` : ''}`);
    w.text = said.join('. ');
  }
  frame(dt, time) {
    const { kit, G, computer: c, places: t } = this,
      { ink } = kit;
    this.pointer.visible = Boolean(c);
    if (c) {
      const load = kit.clamp(c.load / c.cores / 4);
      this.needle = kit.near(this.needle, load, 2.5, dt);
      this.pointer.rotation.z = PI * 0.75 - (this.needle + (load > 0.6 && !kit.still ? Math.sin(time * 23) * 0.004 : 0)) * PI * 1.5;
    }
    if (!t) return;
    const n = Math.min(12, t.total + t.waiting);
    for (let i = 0; i < n; i++) {
      const on = i < t.taken,
        waits = i >= t.total;
      this.beads.add(
        G.x + (i - (n - 1) / 2) * 0.17,
        G.y - G.r - 0.16,
        G.z + 0.1,
        0.06,
        on ? ink.mint : waits ? ink.cyan : ink.violet,
        on || waits ? 0.8 : 0,
        on || waits ? 1 : 0.4,
      );
    }
  }
}
