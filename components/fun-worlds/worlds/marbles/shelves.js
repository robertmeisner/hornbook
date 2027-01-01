// shelves.js: the part of the machine that grows. With more agents another shelf comes out of the lowest one and lifts everything above it; the lamps
// along the shelves count what moved forward in the last hour.
import * as THREE from 'three';
import { shelfParts } from './cabinet.js';
import { plateOf } from './crew.js';

const M = new THREE.Matrix4(),
  P = new THREE.Vector3(),
  LAMP_STEP = 0.29;

export class Shelves {
  constructor(kit, S, { metal, glass, beads }) {
    Object.assign(this, {
      kit,
      S,
      metal,
      glass,
      beads,
      low: null,
      high: null,
      panes: null,
      rise: 0,
      step: 0,
      lit: 0,
      count: 0,
      sign: new THREE.Color(S.c.sign),
    });
  }
  /** A new plan. The part above the first shelf comes from where it stood before. */
  build(plan, paths, instant) {
    const { kit } = this,
      old = this.plan;
    this.rise = old && !instant ? this.rise + old.top.y - plan.top.y : 0;
    this.plan = plan;
    for (const m of [this.low, this.high, this.panes]) kit.drop(m);
    const { low, high, glass } = shelfParts(this.S, plan, paths),
      mesh = (parts, material) => {
        const m = new THREE.Mesh(kit.melt(parts), material);
        kit.scene.add(m);
        return m;
      };
    this.low = mesh(low, this.metal);
    this.high = mesh(high, this.metal);
    this.panes = mesh(glass, this.glass);
    this.panes.renderOrder = 6;
    for (const m of [this.low, this.high]) m.castShadow = m.receiveShadow = true;
    this.lamps = this.#lampsOf(plan);
    this.changed = true;
    this.signed = null;
    this.#place();
  }
  /** One lamp every hand's breadth along the lower edge of all shelves, in the order in which the work flows. */
  #lampsOf(plan) {
    const out = [],
      row = (d, left, high) => {
        const n = Math.floor((d.x1 - d.x0 - 0.3) / LAMP_STEP);
        for (let i = 0; i < n; i++) {
          const x = d.x0 + 0.15 + ((i + 0.5) / n) * (d.x1 - d.x0 - 0.3);
          out.push([left ? d.x0 + d.x1 - x : x, d.y - d.thick - 0.03, d.z1 + 0.02, high]);
        }
      };
    row(plan.top, false, 1);
    plan.shelves.forEach((d, i) => row(d, true, i ? 1 : 0));
    return out;
  }
  #place() {
    this.high.position.y = this.panes.position.y = this.rise;
  }
  /** How much higher or lower than planned the upper part stands right now. */
  offset(row) {
    return row > 0 ? this.rise : 0;
  }
  get growing() {
    return Math.abs(this.rise) > 0.01;
  }

  /** moved: how many tasks went forward in the last hour. signs: the counts for the plates. */
  frame(dt, time, { moved, counts }) {
    const { kit, beads } = this,
      { ink } = kit;
    const before = this.rise;
    if (this.growing) {
      this.rise = kit.near(this.rise, 0, 2.6 * kit.pace, dt);
      if (!this.growing) this.rise = 0;
      this.#place();
      this.changed = true;
    }
    this.step = this.rise - before; // what stands on the upper shelves goes along with them, by as much
    this.lit = kit.still ? moved : kit.near(this.lit, moved, 3, dt);
    const share = Math.min(1, this.lit / Math.max(1, this.lamps.length)),
      run = time * (1.2 + 2 * share);
    this.lamps.forEach(([x, y, z, high], i) => {
      const on = kit.clamp(this.lit - i),
        wave = kit.still ? 0.6 : 0.5 + 0.5 * Math.sin(i * 0.7 - run * 3);
      beads.add(x, y + (high ? this.rise : 0), z, 0.042 + on * 0.018, on > 0 ? ink.mint : ink.violet, on * (0.65 + 0.35 * wave), on > 0 ? 1 : 0.3);
      if (on > 0.5 && i % 2 === 0) kit.lights.glow(P.set(x, y + (high ? this.rise : 0), z + 0.04), 0.3, ink.mint, 0.22 + 0.2 * wave);
    });
    this.#signs(counts);
  }
  /** The plates of the shelves. Those of the work shelves say how many tasks stand there, and how many agents work on them when that is another number. */
  #signs(counts) {
    const key = JSON.stringify(counts) + this.rise.toFixed(3);
    if (key === this.signed) return;
    this.signed = key;
    const { top, shelves, bowl, bins, mids, parts, own, tall } = this.plan,
      size = tall ? 0.29 : 0.27;
    const say = (name, text, x, d, { dy = this.rise, wide = Infinity } = {}) => {
      if (!text) return this.kit.letters.drop(name);
      const at = M.makeTranslation(x, d.y + dy - d.thick * 0.5, d.z1 + 0.012);
      this.kit.letters.set(name, text, at, { size, colour: this.sign, width: wide });
    };
    const { names } = counts,
      plate = (part) => plateOf(names[part], counts[part], 0).brief;
    say('idea', plate('idea'), bowl.x, top);
    say('refine', plate('refine'), mids.refine, top);
    say('ready', plate('ready'), (bins.ready.x0 + bins.ready.x1) / 2, top);
    say('refiners', own && `${counts.agents.refine} ${counts.agents.refine === 1 ? 'agent' : 'agents'}`, own && (own.x0 + own.x1) / 2, own);
    const long = (text) => text.length * 0.52 * size,
      room = (part) => parts[part].wide * (shelves.length > 1 ? 1 : 1.12);
    for (const [part, name] of [
      ['after', counts.merging ? 'Merging' : tall ? 'After' : 'After review'],
      ['build', names.build],
      ['review', names.review],
    ]) {
      const { x, known } = parts[part],
        wide = room(part),
        { text, brief, more } = plateOf(name, counts[part], counts.agents[part]),
        whole = more ? `${text} · ${more}` : text,
        inline = long(whole) < wide * 1.2,
        none = part === 'after' && !known;
      say(part, none ? null : inline ? whole : long(text) < wide * 1.2 ? text : brief, x, shelves[0], { dy: 0, wide });
      // where the number of agents finds no room beside the number of tasks it stands on the shelf above
      say(`${part} more`, !none && !inline && this.plan.rows > 1 ? more : null, x, shelves[Math.min(1, shelves.length - 1)], { wide });
    }
  }
}
