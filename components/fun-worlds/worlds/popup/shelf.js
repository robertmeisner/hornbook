// shelf.js: the other projects of this computer: small open books on the desk around the big one. A tree for every few finished tasks, a
// boat for each open one, an animal for each agent; a red flag when something failed or stopped, an amber letter when something waits for
// the person.
import * as THREE from 'three';
import { steady } from './chance.js';
import { shelfPlace } from './layout.js';

const SMALL = 0.36,
  M = new THREE.Matrix4(),
  B = new THREE.Matrix4(),
  O = new THREE.Vector3(),
  UP = new THREE.Vector3(),
  S = new THREE.Vector3(),
  Q = new THREE.Quaternion(),
  E = new THREE.Euler(),
  C = new THREE.Color();
const COVERS = ['#2f8f86', '#b0487f', '#3f66c8', '#8a55c9', '#4f8f5f'],
  FEW = 60;

export class Shelf {
  constructor(kit, layout) {
    Object.assign(this, { kit, layout, books: new Map() });
  }
  show(list) {
    for (const k of this.books.keys()) if (!list.some((p) => p.key === k)) this.books.delete(k);
    const taken = new Set([...this.books.values()].map((b) => b.place));
    for (const p of list) {
      let b = this.books.get(p.key);
      if (!b) {
        let i = 0;
        while (taken.has(i)) i++;
        taken.add(i);
        const [x, z] = shelfPlace(i, this.layout);
        this.books.set(
          p.key,
          (b = {
            place: i,
            yaw: x === 0 ? 0 : x < 0 ? 0.16 : -0.16,
            cover: new THREE.Color(COVERS[i % COVERS.length]),
            thing: {
              id: `project:${p.key}`,
              at: new THREE.Vector3(x, 0, z),
              size: SMALL * 7.7, // half as wide as it is drawn
              side: 'below',
              anchor: new THREE.Vector3(x, 0, z + 2.2),
            },
          }),
        );
      }
      b.data = p;
    }
  }
  frame(bits, low) {
    const { kit } = this,
      t = kit.t;
    for (const b of this.books.values()) {
      const p = b.data,
        { x, z } = b.thing.at,
        s = SMALL * (kit.marked(b.thing.id) ? 1.06 : 1);
      b.thing.at.y = low + 0.5;
      b.thing.anchor.y = low + 0.2;
      B.compose(O.set(x, low, z), Q.setFromEuler(E.set(0, b.yaw, 0)), S.setScalar(s));
      const put = (kind, px, py, pz, size, colour, yaw = 0) => {
        M.compose(O.set(px, py, pz), Q.setFromEuler(E.set(0, yaw, 0)), Array.isArray(size) ? S.set(...size) : S.setScalar(size));
        bits.put(kind, M.premultiply(B), colour);
      };
      put('tab', 0, 0, 0, [15.4, 0.3, 210], b.cover);
      put('tab', -3.7, 0.3, 0, [7.2, 0.75, 196], C.setRGB(1, 0.96, 0.9));
      put('tab', 3.7, 0.3, 0, [7.2, 0.6, 196], C.setRGB(1, 0.97, 0.92));
      const trees = Math.min(FEW, p.done ?? 0);
      for (let i = 0; i < trees; i++) {
        const a = steady(p.key + i),
          c = steady(i + p.key);
        put(
          ['pine', 'fir', 'round'][i % 3],
          -6.6 + (i % 20) * 0.7 + a * 0.3,
          1,
          -3.9 + Math.floor(i / 20) * 1.05 + c * 0.3,
          1.1 + 0.5 * a,
          C.setHSL(0.42 + c * 0.4, 0.6, 0.68),
        );
      }
      const boats = Math.min(12, p.open);
      for (let i = 0; i < boats; i++) put('boat.none', -5.6 + (i % 6) * 2.2, 1.05, 0.2 + Math.floor(i / 6) * 1.1, 1.05, undefined, 0.2);
      const agents = Math.min(4, p.agents + p.stopped);
      for (let i = 0; i < agents; i++) {
        const px = (i - (agents - 1) / 2) * 3.4,
          bob = Math.sin(t * 1.4 + i * 2) * 0.05;
        for (const k of ['tail', 'body', 'head'])
          put(`fox.${k}`, px + (k === 'tail' ? 0.42 : 0), 1 + { tail: 0.3, body: 0, head: 1.12 + bob }[k], 3, 1.15);
      }
      const wrong = p.stopped + p.failed;
      if (wrong) {
        put('flag', 5.4, 1, 2, 2.2);
        UP.set(x + 5.4 * s, low + 5.4 * s, z + 2 * s);
        kit.lights.glow(UP, 2.2, kit.ink.red, 0.8, 'call');
        S.copy(UP).setY(low + 9);
        kit.lights.beam(UP, S, 0.12, 0.03, kit.ink.red, 0.7, 'pillar');
      } else if (p.needsYou) {
        put('letter', 5, 1, 3.6, 1.7);
        UP.set(x + 5 * s, low + 2 * s, z + 3.8 * s);
        kit.lights.glow(UP, 1.6, kit.ink.amber, 0.7, 'call');
      }
    }
  }
  /** The middles of the first n books, for the first sight. */
  spots(n) {
    return [...this.books.values()].slice(0, n).map((b) => [b.thing.at.x, b.thing.at.z]);
  }
  things(out) {
    for (const b of this.books.values()) out.push(b.thing);
  }
}
