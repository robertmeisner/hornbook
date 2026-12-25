// balloon.js: the version in use hangs over the hills as a paper balloon with its number on a band. When a new version is out, the old
// balloon drifts away to the side and a new one is blown up in its place.
import * as THREE from 'three';
import { CREAM, PINK, VIOLET, WHITE, box, folded, glue, gold } from './paper.js';

const M = new THREE.Matrix4(),
  N = new THREE.Matrix4(),
  S = new THREE.Vector3(),
  VERSION_INK = new THREE.Color('#3a1f86'),
  GORES = 12,
  OUTLINE = [
    [0.2, -1.42],
    [0.62, -0.95],
    [1.02, -0.3],
    [1.16, 0.28],
    [1.0, 0.86],
    [0.6, 1.24],
    [0, 1.4],
  ],
  AWAY = 5;
export const BALLOON_PIECES = {
  balloon: () =>
    glue(
      Array.from({ length: GORES }, (_, i) => {
        const at = (r, j) => {
          const a = ((i + j - 0.5) / GORES) * Math.PI * 2;
          return [Math.sin(a) * r, Math.cos(a) * r];
        };
        return folded(
          OUTLINE.slice(1).map(([r, y], k) => {
            const [q, x] = OUTLINE[k],
              a = at(q, 0),
              b = at(q, 1),
              c = at(r, 1),
              d = at(r, 0);
            return [
              [a[0], x, a[1]],
              [b[0], x, b[1]],
              [c[0], y, c[1]],
              [d[0], y, d[1]],
            ];
          }),
          [PINK, WHITE, VIOLET, WHITE][i % 4],
          0.16,
        );
      }),
      box(0.44, 0.34, 0.44, '#a98a7c', 0, -2.15, 0),
      box(0.5, 0.06, 0.5, CREAM, 0, -1.96, 0),
      [
        [1, 1],
        [1, -1],
        [-1, 1],
        [-1, -1],
      ].map(([x, z]) =>
        folded(
          [
            [
              [x * 0.2, -1.95, z * 0.2],
              [x * 0.215, -1.95, z * 0.2],
              [x * 0.165, -1.4, z * 0.15],
              [x * 0.15, -1.4, z * 0.15],
            ],
          ],
          '#8a6f66',
        ),
      ),
      [-1, 0, 1].map((k) =>
        folded(
          [
            [
              [(k - 0.5) * 0.7, -0.02, 1.2 - (k < 0 ? 0.1 : 0)],
              [(k + 0.5) * 0.7, -0.02, 1.2 - (k > 0 ? 0.1 : 0)],
              [(k + 0.5) * 0.7, 0.42, 1.2 - (k > 0 ? 0.1 : 0)],
              [(k - 0.5) * 0.7, 0.42, 1.2 - (k < 0 ? 0.1 : 0)],
            ],
          ],
          WHITE,
          0.3,
        ),
      ),
      box(2.14, 0.035, 0.02, gold(), 0, 0.44, 1.15, 0.2),
      box(2.14, 0.035, 0.02, gold(), 0, -0.04, 1.15, 0.2),
    ),
};

export class Balloon {
  constructor(kit, { balloon }) {
    Object.assign(this, {
      kit,
      at: new THREE.Vector3(balloon.x, balloon.y, balloon.z),
      release: null,
      age: 9,
      old: [],
      made: 0,
      thing: { id: 'station:version', at: new THREE.Vector3(balloon.x, balloon.y, balloon.z), size: 1.3, side: 'left' },
    });
  }
  set(release, instant) {
    if (release === this.release) return;
    if (this.release && !instant && !this.kit.still) {
      this.old.push({ release: this.release, key: `old${this.made++}`, t: 0, at: this.at.clone() });
      if (this.old.length > 3) this.kit.letters.drop(this.old.shift().key);
    }
    this.release = release;
    this.age = instant || this.kit.still ? 9 : -0.5;
    if (!release) this.kit.letters.drop('version');
  }
  frame(dt, bits, fold) {
    const { kit, at } = this,
      t = kit.t;
    this.age += dt * Math.sqrt(kit.pace);
    if (this.release) {
      const grow = this.age < 0 ? 0 : kit.spring(this.age / 1.5) * fold,
        s = Math.max(0.001, grow * (kit.marked('station:version') ? 1.08 : 1)),
        y = (at.y + Math.sin(t * 0.6) * 0.12) * fold;
      this.#draw(bits, 'version', this.release, at.x + Math.sin(t * 0.37) * 0.1, y, at.z, s, Math.sin(t * 0.5) * 0.1 - 0.1);
    }
    this.old = this.old.filter((o) => {
      o.t += dt * Math.sqrt(kit.pace);
      const k = o.t / AWAY;
      if (k >= 1) {
        kit.letters.drop(o.key);
        return false;
      }
      this.#draw(
        bits,
        o.key,
        o.release,
        o.at.x + 0.5 * o.t + 0.42 * o.t * o.t,
        o.at.y + 0.12 * o.t + Math.sin(o.t) * 0.2,
        o.at.z - k * 2,
        Math.min(1, (1 - k) * 4) * (1 - k * 0.35),
        -0.1 + o.t * 0.12,
      );
      return true;
    });
  }
  #draw(bits, key, release, x, y, z, s, yaw) {
    M.makeRotationY(yaw).scale(S.setScalar(s)).setPosition(x, y, z);
    bits.put('balloon', M);
    if (s > 0.3)
      this.kit.letters.set(key, release, M.multiply(N.makeTranslation(0, 0.2, 1.22)), {
        size: 0.31 * s,
        width: 1.9 * s,
        colour: VERSION_INK,
      });
    else this.kit.letters.drop(key);
  }
}
