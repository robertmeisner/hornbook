// others.js: the other projects of this computer: small planets far away, as green as they have finished tasks, with a light for each agent.
import * as THREE from 'three';
import { R } from './places.js';
import { C, SMOOTH, Shape, ball, cone, stand } from './shape.js';

const WIDE = [
    [17.5, -1, -7],
    [-17, -4.6, -7],
    [21, 6.4, -14],
    [-25, 1.5, -16],
    [24, -9, -14],
  ],
  TALL = [
    [-6.4, 9.6, -12],
    [6.6, 10.6, -14],
    [-6.4, -9.8, -10],
    [6.6, -9.6, -10],
    [0, 15, -20],
  ];
const A = new THREE.Vector3(),
  B = new THREE.Vector3();

export class Others {
  constructor(kit, look) {
    this.kit = kit;
    this.look = look;
    this.far = new Map();
    this.things = [];
  }
  sync(list) {
    const spots = this.kit.tall ? TALL : WIDE;
    this.things = [];
    for (const [key, o] of this.far)
      if (!list.some((p) => p.key === key)) {
        this.kit.drop(o.mesh);
        this.far.delete(key);
      }
    list.slice(0, spots.length).forEach((p, i) => {
      let o = this.far.get(p.key);
      if (!o || o.done !== p.done) {
        if (o) this.kit.drop(o.mesh);
        o = this.#make(p, spots[i]);
        this.far.set(p.key, o);
      }
      o.data = p;
      this.things.push(o.thing);
    });
  }
  #make(p, spot) {
    const r = 1.05 + 0.75 * Math.min(1, Math.sqrt((p.done ?? 0) / 2000)),
      k = new Shape().add(ball(r, 4), (x, y) => (y > r * 0.42 ? C.snow : y > -r * 0.25 ? '#4f9aa6' : '#6a59ad'), null, SMOOTH);
    for (let j = 0; j < Math.min(70, p.done ?? 0); j++)
      k.add(cone(0.1, 0.27, 5), j % 3 ? '#6fe0bd' : '#8f86ee', stand(52 + this.kit.hash(p.key + j) * 100, j * 137.5, r + 0.08 - R));
    const mesh = new THREE.Mesh(k.build(), this.look.solid),
      at = new THREE.Vector3(...spot);
    mesh.position.copy(at);
    this.kit.scene.add(mesh);
    return { mesh, r, done: p.done, at, thing: { id: `project:${p.key}`, at, size: r + 0.3, side: 'below' } };
  }
  frame() {
    const { kit } = this,
      { ink, lights } = kit;
    for (const o of this.far.values()) {
      const p = o.data,
        big = kit.marked(o.thing.id) ? 1.12 : 1;
      o.mesh.rotation.y = kit.t * 0.12;
      o.mesh.scale.setScalar(big);
      for (let i = 0; i < Math.min(8, p.agents + p.stopped); i++) {
        const w = kit.t * 0.4 + i * 0.785;
        A.set(Math.cos(w) * (o.r + 0.55), Math.sin(w * 1.3) * 0.5, Math.sin(w) * (o.r + 0.55)).add(o.at);
        lights.glow(A, 0.42, i < p.stopped ? ink.red : ink.magenta, 1);
      }
      if (p.landing) {
        for (let i = 0; i < 10; i++) {
          const w = i * 0.628 + kit.t * 0.2;
          A.set(Math.cos(w) * (o.r + 0.2), -0.2, Math.sin(w) * (o.r + 0.2)).add(o.at);
          lights.glow(A, 0.16, ink.cyan, 0.9);
        }
      }
      const sign = p.stopped + p.failed ? ink.red : p.needsYou ? ink.amber : null;
      if (!sign) continue;
      A.copy(o.at);
      A.y += o.r;
      B.copy(A);
      B.y += 3.4;
      lights.beam(A, B, 0.28, 0.06, sign, 1, 'pillar');
      lights.glow(A, 1.5, sign, 0.9, 'call');
    }
  }
}
