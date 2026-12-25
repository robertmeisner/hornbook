// others.js: the other projects of this computer, as small music boxes under glass, each at the place it keeps (slots.js): on a wide page at the ends of
// the bench, on a phone on steps in front of it. The name stands on the wood of each box; a label is added only when a project needs a look.
import * as THREE from 'three';
import { cyl, ring, rbox } from './shapes.js';
import { MOST, slotAt, slotsOf } from './slots.js';

const R = 0.5,
  REST = 'rest',
  M = new THREE.Matrix4(),
  P = new THREE.Vector3(),
  END = new THREE.Vector3();

export class Others {
  constructor(kit, S, plan, { metal, glass, beads, marbles }) {
    Object.assign(this, {
      kit,
      S,
      plan,
      metal,
      glass,
      beads,
      marbles,
      boxes: new Map(),
      boards: new Map(),
      slots: new Map(),
      rest: [],
      held: [],
      sign: new THREE.Color(S.c.sign),
    });
  }
  show(list) {
    this.slots = slotsOf(
      list.map((p) => p.key),
      this.slots,
    );
    for (const data of list) if (this.slots.has(data.key)) this.#box(data.key, data, this.slots.get(data.key), data.name);
    this.#together(list.filter((p) => !this.slots.has(p.key)));
    for (const [key, b] of this.boxes)
      if (key === REST ? !this.rest.length : !this.slots.has(key)) {
        for (const m of b.root.children) m.geometry.dispose();
        b.root.removeFromParent();
        this.kit.letters.drop(`box ${key}`);
        this.boxes.delete(key);
      }
    this.#stands();
    this.held = [...this.boxes.values()].map(({ at }) => [at.x, at.y, at.z, this.kit.tall ? 0.8 : 1.15]);
  }
  /** Those who find no place of their own stand together in one box that says how many they are. */
  #together(list) {
    const sum = (part) => list.reduce((n, p) => n + (p[part] ?? 0), 0),
      n = list.length;
    this.rest = list.map((p) => ({ id: `project:${p.key}`, at: P, size: 0.1, label: false, hidden: true }));
    if (!n) return;
    const data = { agents: sum('agents'), stopped: sum('stopped'), failed: sum('failed'), needsYou: sum('needsYou'), open: sum('open'), done: null };
    this.#box(REST, data, MOST, `${n} more`);
    for (const t of this.rest) t.at = this.boxes.get(REST).thing.at;
    Object.assign(this.boxes.get(REST).thing, {
      id: 'extra:projects',
      label: true,
      words: { head: `${n} more ${n === 1 ? 'project' : 'projects'}`, text: list.map((p) => p.name).join(', ') },
    });
  }
  #box(key, data, slot, name) {
    const { kit, S } = this;
    let b = this.boxes.get(key);
    if (!b) {
      const at = slotAt(this.plan.others, slot),
        { x, y, z } = at,
        root = new THREE.Group();
      root.position.set(x, y, z);
      const body = new THREE.Mesh(
          kit.melt([
            { shape: rbox(1.6, 0.34, 1.1, 0.06), ...S.wood, at: [0, 0.17, 0] },
            { shape: rbox(1.64, 0.04, 1.14, 0.015), ...S.brass, at: [0, 0.34, 0] },
            { shape: ring(R + 0.01, 0.025, 28), ...S.brass, at: [0, 0.37, 0], turn: [Math.PI / 2, 0, 0] },
            { shape: cyl(0.15, 0.17, 0.06, 14), ...S.brass, at: [-0.14, 0.39, -0.08] },
          ]),
          this.metal,
        ),
        dome = new THREE.Mesh(new THREE.SphereGeometry(R, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), this.glass);
      body.castShadow = body.receiveShadow = true;
      dome.position.y = 0.37;
      dome.scale.y = 1.7;
      dome.renderOrder = 6;
      root.add(body, dome);
      kit.scene.add(root);
      const anchor = new THREE.Vector3(x, y - 0.9, z + 0.6); // below the name on the wood
      b = { root, at, thing: { id: `project:${key}`, at: new THREE.Vector3(x, y + 0.6, z), size: 0.7, side: 'below', anchor } };
      this.boxes.set(key, b);
    }
    b.data = data;
    b.thing.label = !kit.tall && (data.stopped + data.failed > 0 || data.needsYou > 0); // on a phone the page says it above the picture
    kit.letters.set(`box ${key}`, name, M.makeTranslation(b.at.x, b.at.y + 0.165, b.at.z + 0.56), { size: 0.27, colour: this.sign, width: 1.46 });
  }
  /** What the boxes stand on where there is no bench: on a phone a step for each row, on a wide page a shelf over the left end. */
  #stands() {
    const { plan, boards } = this,
      o = plan.others,
      need = new Map();
    for (const { at } of this.boxes.values())
      if (at.y !== 0) {
        const n = need.get(at.y) ?? { x0: at.x, x1: at.x, z: at.z };
        need.set(at.y, { ...n, x0: Math.min(n.x0, at.x), x1: Math.max(n.x1, at.x) });
      }
    for (const [y, b] of boards) b.visible = need.has(y);
    for (const [y, n] of need) if (!boards.has(y)) boards.set(y, o.across ? this.#step(o, y, n.z) : this.#shelf(o, y, n.z));
  }
  #stand(parts) {
    const m = new THREE.Mesh(this.kit.melt(parts), this.metal);
    m.castShadow = m.receiveShadow = true;
    this.kit.scene.add(m);
    return m;
  }
  #step(o, y, z) {
    const { S } = this,
      wide = o.across * o.step + 0.5;
    return this.#stand([
      { shape: rbox(wide, 0.2, 1.7, 0.05), ...S.paint(S.c.bench, 0.5, 0, 0.6), at: [o.x, y - 0.1, z] },
      { shape: rbox(wide, 0.05, 0.05, 0.02), ...S.brass, at: [o.x, y - 0.06, z + 0.85] },
    ]);
  }
  #shelf(o, y, z) {
    const { S } = this,
      [b, a] = [Math.max(...o.left), Math.min(...o.left)],
      parts = [
        { shape: rbox(b - a + 1.9, 0.1, 1.2, 0.03), ...S.wood, at: [(a + b) / 2, y - 0.05, z] },
        { shape: rbox(b - a + 1.94, 0.03, 0.04, 0.01), ...S.brass, at: [(a + b) / 2, y - 0.05, z + 0.6] },
      ];
    for (const x of [a - 0.9, b + 0.9]) parts.push({ shape: cyl(0.04, 0.04, o.rise, 8), ...S.brass, at: [x, y - o.rise / 2, z - 0.45] });
    return this.#stand(parts);
  }
  frame(time) {
    const { kit, beads, marbles } = this,
      { ink, lights } = kit;
    for (const { at: q, data: d } of this.boxes.values()) {
      const done = Math.min(10, Math.ceil(Math.log2(1 + (d.done ?? 0)))),
        run = d.agents && !kit.still ? time * 0.5 : 0,
        bad = d.stopped + d.failed;
      for (let i = 0; i < done; i++) beads.add(q.x - 0.14, q.y + 0.46 + i * 0.07, q.z - 0.08, 0.07, ink.mint, 0.35); // a small stack: the more, the higher
      for (let i = 0; i < Math.min(12, d.open); i++) {
        const a = (i / Math.min(12, d.open)) * Math.PI * 2 + run;
        P.set(q.x + Math.cos(a) * 0.38, q.y + 0.44, q.z + Math.sin(a) * 0.38);
        marbles.add(P, 0.075, i % 3 ? ink.violet : ink.magenta);
      }
      for (let i = 0; i < Math.min(8, d.agents + d.stopped); i++)
        beads.add(q.x + 0.68, q.y + 0.4, q.z + 0.42 - i * 0.12, 0.045, i < d.stopped ? ink.red : ink.mint, 0.9);
      P.set(q.x, q.y + 0.6, q.z);
      if (d.agents) lights.glow(P, 0.9, ink.violet, 0.3);
      if (bad) {
        END.set(P.x, P.y + 1.6, P.z);
        lights.glow(P, 1.1, ink.red, 0.9, 'call');
        lights.beam(P, END, 0.09, 0.03, ink.red, 0.8, 'pillar');
      } else if (d.needsYou) lights.glow(P, 1.0, ink.amber, 0.8, 'call');
    }
  }
  things(out) {
    for (const b of this.boxes.values()) out.push(b.thing);
    out.push(...this.rest);
  }
}
