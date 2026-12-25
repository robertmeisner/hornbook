// clock.js: the clock of the machine with its bird. It shows the time of the facts, also while a day of the past is played.
import * as THREE from 'three';
import { ball, box, cyl, part, rbox } from './shapes.js';

const PI = Math.PI,
  two = (n) => String(n).padStart(2, '0');
/** A moment as people read it from a clock. */
export const clockTime = (time) => {
  const d = new Date(time);
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
};

export class Clock {
  constructor(kit, S, C, metal) {
    Object.assign(this, { kit, C, bird: 0, out: 0, hour: null });
    const mesh = (parts, at) => part(kit, metal, parts, at);
    const hand = (w, h) => {
      const g = rbox(w, h, 0.02, 0.008);
      g.translate(0, h * 0.4, 0);
      return g;
    };
    this.hours = mesh([{ shape: hand(0.075, 0.5), ...S.ink }], [C.x, C.y, C.z + 0.46]);
    this.minutes = mesh([{ shape: hand(0.045, 0.72), ...S.ink }], [C.x, C.y, C.z + 0.48]);
    this.cuckoo = mesh(
      [
        { shape: ball(0.16, 12, 8), ...S.paint('#36c9ff', 0.5), size: [0.85, 0.95, 1.2] },
        { shape: ball(0.11, 10, 8), ...S.paint('#36c9ff', 0.5), at: [0, 0.17, 0.1] },
        { shape: cyl(0, 0.04, 0.12, 6), ...S.paint('#fff1e2', 0.4), at: [0, 0.16, 0.24], turn: [PI / 2, 0, 0] },
        { shape: ball(0.018, 6, 5), ...S.ink, at: [0.07, 0.2, 0.17] },
        { shape: ball(0.018, 6, 5), ...S.ink, at: [-0.07, 0.2, 0.17] },
        { shape: box(0.12, 0.03, 0.26), ...S.paint('#ff4fa3', 0.5), at: [0, 0.03, -0.24], turn: [0.3, 0, 0] },
        { shape: cyl(0.02, 0.02, 0.7, 6), ...S.brass, at: [0, -0.1, -0.3], turn: [PI / 2, 0, 0] },
      ],
      [C.x, C.y - 1.35, C.z],
    );
    this.door = mesh([{ shape: cyl(0.27, 0.27, 0.03, 20), ...S.ink, turn: [PI / 2, 0, 0] }], [C.x, C.y - 1.3, C.z + 0.41]);
    this.thing = {
      id: 'extra:clock',
      at: new THREE.Vector3(C.x, C.y, C.z + 0.45),
      size: C.r,
      label: false,
      words: { head: '', text: 'The bird calls when a landing is through' },
    };
  }
  show(time, instant) {
    const d = new Date(time);
    this.goal = d.getHours() + d.getMinutes() / 60;
    if (instant || this.hour === null) this.hour = this.goal;
    this.thing.words.head = clockTime(time);
  }
  /** The bird comes out and calls. */
  call() {
    this.bird = 2.6;
  }
  frame(dt) {
    const { kit, C } = this;
    let d = this.goal - this.hour;
    if (d > 12) d -= 24;
    if (d < -12) d += 24;
    this.hour += kit.still ? d : d * Math.min(1, dt * 9);
    this.hours.rotation.z = (-this.hour / 6) * PI;
    this.minutes.rotation.z = -(this.hour % 1) * PI * 2;
    this.bird = Math.max(0, this.bird - dt);
    this.out = kit.near(this.out, this.bird > 0 ? 1 : 0, 9, dt);
    const c = this.cuckoo;
    c.position.z = C.z + 0.05 + this.out * 0.75;
    c.rotation.x = this.out * (kit.still ? 0 : Math.max(0, Math.sin(this.bird * 9)) * 0.3);
    c.visible = this.out > 0.03;
  }
}
