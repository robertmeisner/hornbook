// cat.js: the cat of the workshop. It sleeps when nobody works, sits up when somebody does, and looks at what has just rolled past.
import * as THREE from 'three';
import { Puppets } from './puppets.js';
import { ball, cyl, lathe } from './shapes.js';
import { stuff } from './stuff.js';

const BONE = { sit: 0, lie: 1, head: 2, open: 3, shut: 4, tail: 5 },
  TAIL = 7,
  PI = Math.PI;
const M = new THREE.Matrix4(),
  N = new THREE.Matrix4(),
  ROOT = new THREE.Matrix4(),
  HEAD = new THREE.Matrix4(),
  Q = new THREE.Quaternion(),
  E = new THREE.Euler(),
  P = new THREE.Vector3(),
  S1 = new THREE.Vector3(1, 1, 1);
const put = (x, y, z, rx = 0, ry = 0, rz = 0) => M.compose(P.set(x, y, z), Q.setFromEuler(E.set(rx, ry, rz)), S1);

function parts(S) {
  const fur = S.paint(S.c.fur, 0.85),
    pale = S.paint(S.c.cream, 0.85),
    out = [],
    add = (bone, shape, stuffed, at = [0, 0, 0], turn = [0, 0, 0], size = 1) =>
      out.push({ shape, ...stuffed, at, turn, size, own: { ...stuffed.own, aBone: [bone, 0] } });
  add(
    BONE.sit,
    lathe(
      [
        [0, 0],
        [0.26, 0.01],
        [0.29, 0.1],
        [0.24, 0.3],
        [0.15, 0.48],
        [0.1, 0.56],
        [0, 0.6],
      ],
      16,
    ),
    fur,
  );
  add(BONE.sit, ball(0.13, 10, 8), pale, [0, 0.3, 0.13], [0, 0, 0], [0.9, 1.4, 0.8]);
  for (const x of [-0.09, 0.09]) {
    add(BONE.sit, cyl(0.045, 0.05, 0.32, 8), fur, [x, 0.17, 0.2]);
    add(BONE.sit, ball(0.06, 8, 6), pale, [x, 0.03, 0.24], [0, 0, 0], [1, 0.7, 1.3]);
  }
  add(BONE.lie, ball(0.3, 16, 10), fur, [0, 0.16, 0], [0, 0, 0], [1.25, 0.62, 0.95]);
  add(BONE.head, ball(0.17, 14, 10), fur, [0, 0, 0], [0, 0, 0], [1.08, 0.94, 0.95]);
  add(BONE.head, ball(0.075, 8, 6), pale, [0, -0.055, 0.125], [0, 0, 0], [1.2, 0.8, 0.8]);
  add(BONE.head, ball(0.02, 6, 5), S.paint('#ff8fa8', 0.5), [0, -0.025, 0.185]);
  for (const x of [-0.105, 0.105]) {
    add(BONE.head, cyl(0.004, 0.07, 0.14, 4), fur, [x, 0.17, -0.01], [0, PI / 4, 0], [1, 1, 0.7]);
    add(BONE.open, ball(0.034, 8, 6), S.paint('#a6f3ff', 0.2, 0, 0, 0.7), [x * 0.68, 0.025, 0.142]);
    add(BONE.open, ball(0.017, 6, 5), S.ink, [x * 0.69, 0.025, 0.166], [0, 0, 0], [0.7, 1.5, 0.8]);
    add(BONE.shut, ball(0.03, 8, 4), S.ink, [x * 0.68, 0.01, 0.146], [0, 0, 0], [1.1, 0.22, 0.6]);
  }
  for (let i = 0; i < TAIL; i++) add(BONE.tail + i, ball(0.055 - i * 0.003, 8, 6), i > TAIL - 3 ? pale : fur, [0, 0, 0], [0, 0, 0], [1.1, 1.1, 1.5]);
  return out;
}

export class Cat {
  constructor(kit, S, { cat, tall }) {
    this.kit = kit;
    this.k = tall ? 0.95 : 1.25;
    this.at = new THREE.Vector3(cat.x, 0, cat.z);
    this.rig = new Puppets(kit, { parts: parts(S), bones: BONE.tail + TAIL, tints: 1, most: 1, material: stuff });
    this.wake = 0;
    this.yaw = 0;
    this.tip = 0;
    this.purr = 0;
    this.look = null;
    this.thing = {
      id: 'extra:cat',
      at: new THREE.Vector3(cat.x, 0.4 * this.k, cat.z),
      size: 0.42 * this.k,
      label: false,
      words: { head: '', text: '' },
    };
  }
  /** at work: how many agents. */
  show(working) {
    this.awake = working > 0;
    const w = this.thing.words;
    w.head = 'The workshop cat';
    w.text = this.awake ? `Awake, because ${working === 1 ? 'one agent is' : `${working} agents are`} at work` : 'Asleep, because nobody is at work';
  }
  watch(at) {
    this.look = at;
    this.seen = this.kit.now;
  }
  frame(dt, time) {
    const { kit, rig } = this,
      up = (this.wake = kit.still ? (this.awake || this.purr > 0 ? 1 : 0) : kit.near(this.wake, this.awake || this.purr > 0 ? 1 : 0, 3, dt));
    this.purr = Math.max(0, this.purr - dt);
    if (this.look && kit.now - this.seen > 6) this.look = null;
    const dx = this.look ? this.look.x - this.at.x : Math.sin(time * 0.23) * 3,
      dy = this.look ? this.look.y - 0.8 : 0.6 + Math.sin(time * 0.17),
      dz = this.look ? Math.max(2, 8 - Math.abs(dx) * 0.4) : 6;
    this.yaw = kit.near(this.yaw, kit.clamp(Math.atan2(dx, dz) - 0.35, -1.1, 1.1), 3, dt);
    this.tip = kit.near(this.tip, kit.clamp(-Math.atan2(dy, 9), -0.6, 0.2), 3, dt);
    rig.begin();
    const i = rig.add(),
      breath = 1 + Math.sin(time * 1.3) * 0.02,
      sits = up > 0.5;
    ROOT.compose(P.set(this.at.x, 0, this.at.z), Q.setFromEuler(E.set(0, 0.35, 0)), S1.setScalar(this.k * (kit.marked('extra:cat') ? 1.06 : 1)));
    S1.set(1, 1, 1);
    if (sits) rig.bone(i, BONE.sit, N.multiplyMatrices(ROOT, put(0, 0, 0)).scale(P.set(1, (0.7 + 0.3 * up) * breath, 1)));
    else rig.bone(i, BONE.lie, N.multiplyMatrices(ROOT, put(0, 0, 0)).scale(P.set(1, breath, 1)));
    HEAD.multiplyMatrices(
      ROOT,
      sits ? put(0, 0.42 + 0.28 * up, 0.05, this.tip, this.yaw, Math.sin(time * 0.4) * 0.05) : put(0.28, 0.17, 0.16, 0.25, 0.5, 0.18),
    );
    rig.bone(i, BONE.head, HEAD);
    const blink = sits && (time * 0.21) % 1 < 0.97;
    rig.bone(i, blink ? BONE.open : BONE.shut, HEAD);
    for (let j = 0; j < TAIL; j++) {
      const q = j / (TAIL - 1),
        swing = Math.sin(time * (1.1 + kit.work) - q * 2) * q * 0.12,
        a = sits ? 2.6 - q * 2.3 : 3.3 - q * 2.7,
        r = sits ? 0.34 : 0.42;
      rig.bone(
        i,
        BONE.tail + j,
        N.multiplyMatrices(
          ROOT,
          put(
            Math.sin(a) * r + 0.02,
            0.055 + (sits ? Math.max(0, q - 0.75) * 0.4 + Math.abs(swing) * 0.3 : 0),
            Math.cos(a) * r + swing,
            0,
            a + PI / 2,
            0,
          ),
        ),
      );
    }
    rig.end();
    if (this.purr > 0 && !kit.still && Math.floor(this.purr * 3) !== Math.floor((this.purr + dt) * 3))
      kit.sparks.fly({ x: this.at.x, y: this.k, z: this.at.z }, { x: this.at.x + 0.3, y: this.k + 1.1, z: this.at.z }, kit.ink.magenta, {
        seconds: 1.6,
        size: 0.09,
        near: true,
      });
  }
  touch() {
    this.purr = 4;
  }
}
