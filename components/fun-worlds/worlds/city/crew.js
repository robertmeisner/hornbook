// crew.js: the agents as machines beside the work: a crane builds, a helicopter inspects, a drawing lamp writes. Each one also has a floodlight on its
// plot and a searchlight behind the works, so that fourteen of them light up more of the night than six. A stopped one is red, still and called out.
import { LAND } from './map.js';

const MACHINE = { draft: 'lamp', question: 'lamp', settle: 'lamp', build: 'crane', repair: 'crane', merge: 'crane', review: 'copter', check: 'copter' };
const A = {}, B = {}, C = {}, WRECK = 3.2,
  CORNERS = [[-1, -1], [1, -1], [-1, 1], [1, 1]], // of the plot, in the order in which cranes and drawing lamps take them
  POINTED = 0.45, // half of a machine's cab or head: so large is what one points at
  MANY = 3, // from so many stops on one pillar of light stands for all of them
  UNSURE = 0.5; // nobody knows when it gave the last sign of life: neither bright nor dim
/** The station at which an agent of a kind does its work. */
export const stationOf = (kind) => ({ lamp: 'refine', copter: 'review' })[MACHINE[kind]] ?? 'build';
/** Number j of n helicopters over one house: how far from its middle, at which angle and how large, so that they neither meet nor leave its plot. */
export function ringOf(j, n) {
  const angle = (j * Math.PI * 2) / n; if (n < 2) return { far: 0.3, angle, size: 0.95 };
  return { far: 1.25, angle, size: Math.min(n < 3 ? 0.7 : 0.62, 1.2 * Math.sin(Math.PI / n)) };
}

export class Crew {
  constructor(kit, works) {
    const { THREE } = kit; Object.assign(this, { kit, works, heads: new Map(), red: [], big: kit.tall ? 1.15 : 1 }); // a phone shows them a little larger
    this.turn = new THREE.Quaternion(); this.spin = new THREE.Quaternion(); this.euler = new THREE.Euler();
  }
  show() { for (const id of this.heads.keys()) if (!this.works.agents.get(id)) this.heads.delete(id); }
  frame(dt) {
    this.red.length = 0; for (const a of this.works.agents) this.#agent(a, dt);
    this.#alarms(); this.#searchlights(dt);
  }
  #turned(x, y, z) { return this.turn.setFromEuler(this.euler.set(x, y, z, 'YXZ')); }

  #agent(a, dt) {
    const { kit, works } = this, d = a.data, task = d.task && works.tasks.get(`task:${d.task}`), wreck = works.wrecks.get(d.id),
      life = d.stopped ? 0 : (d.life ?? UNSURE), kind = MACHINE[d.kind] ?? 'copter', group = ((task || wreck) && works.groups.get(d.task)) || [d];
    a.phase = (a.phase ?? a.seed * 20) + (kit.still ? 0 : dt * (0.15 + 0.85 * life));
    if (a.kind !== kind) { a.kind = kind; a.grown = kit.still ? 1 : 0; }
    a.grown = kit.near(a.grown ?? 1, 1, 4, dt);
    const scale = wreck ? works.scaleAt(wreck) : (task?.scale ?? 1), at = wreck ? a.at : (task?.at ?? a.at), mates = wreck ? [d] : group;
    const m = { a, d, at, task: wreck ? null : task, s: a.show * a.grown * scale, j: Math.max(0, mates.indexOf(d)), mates,
      high: wreck ? WRECK * scale : task ? works.height(task) : 0, light: 0.35 + 0.75 * life, colour: kit.ink.agent(d), hot: kit.marked(a.id) ? 1 : 0 };
    if (wreck) works.houses.wreck(at, a.show * scale, m.hot);
    if (d.stopped && mates.find((g) => g.stopped) === d) this.red.push({ x: at.x, y: at.y + m.high, z: at.z });
    if (kind === 'crane') this.#builder(m); else if (kind === 'copter') this.#copter(m); else this.#lamp(m);
    const head = this.head(a); Object.assign(head.anchor, a.at); if (wreck) head.anchor.y += m.high;
    if (task && !wreck && !d.stopped && kind !== 'lamp') this.#floodlight(m);
  }
  /** Failures cannot be missed: a red lamp on each roof, and a pillar of light over it, or over the middle one of many. */
  #alarms() {
    const { ink, lights } = this.kit, { red } = this, many = red.length >= MANY; if (!red.length) return;
    const x = red.reduce((n, p) => n + p.x, 0) / red.length, z = red.reduce((n, p) => n + p.z, 0) / red.length,
      far = (p) => Math.hypot(p.x - x, p.z - z), middle = red.reduce((a, b) => (far(b) < far(a) ? b : a));
    for (const p of red) {
      C.x = p.x; C.z = p.z; C.y = p.y + 0.3; lights.glow(C, many ? 1.5 : 3.2, ink.red, many ? 1 : 0.7);
      if (many && p !== middle) continue;
      B.x = p.x; B.z = p.z; B.y = p.y + 17; lights.beam(C, B, many ? 1.1 : 0.75, 0.3, ink.red, 1, 'pillar');
      lights.glow(C, many ? 7.5 : 5.4, ink.red, 0.95, 'call');
    }
  }
  /** One searchlight for each agent at work, all along the quay behind the works: how much goes on is seen from afar. */
  #searchlights(dt) {
    const { kit, works } = this, { lights } = kit, [x0, z0, x1] = works.plan.shore,
      crew = works.state.agents.filter((a) => !a.stopped), high = kit.tall ? 13 : 24;
    crew.forEach((d, i) => {
      const a = works.agents.get(d.id); if (!a) return;
      const lean = Math.sin(kit.t * 0.19 + i * 2.4) * 0.3 + (((i * 0.618) % 1) - 0.5) * 0.4, lane = (i + 0.5) / crew.length;
      a.lane = kit.near(a.lane ?? lane, lane, 3, dt);
      A.x = kit.mix(x0 + 2.5, x1 - 2.5, a.lane); A.y = LAND; A.z = z0 + 0.5;
      B.x = A.x + Math.sin(lean) * high; B.y = LAND + Math.cos(lean) * high; B.z = A.z - 5;
      lights.beam(A, B, 0.22, 2.3, kit.ink.kind(d.kind), (0.4 + 0.22 * kit.work) * a.show * (0.45 + 0.55 * (d.life ?? UNSURE)), 'pillar');
      lights.glow(A, 0.7, kit.ink.pale, 0.7 * a.show);
    });
  }
  /** A floodlight on the corner of the plot for each agent at work on it. */
  #floodlight({ at, s, j, high, light, colour }) {
    const { ink, lights } = this.kit, [cx, cz] = CORNERS[3 - (j % 4)], up = 1.5 * s + Math.floor(j / 4) * 0.5;
    A.x = at.x + cx * 1.72 * s; A.y = at.y; A.z = at.z + cz * 1.72 * s; this.works.put('storey', A, [0.09, up, 0.09], null, ink.pale, 0.6);
    A.y += up; B.x = at.x + cx * 0.3 * s; B.y = at.y + high * 0.45; B.z = at.z + cz * 0.3 * s;
    lights.beam(A, B, 0.12, 0.85 * s, colour, 0.55 * light, 'pillar'); lights.glow(A, 0.85 * s, ink.pale, 0.85 * light);
  }

  /** A crane at a place: how high, how large, where the arm points, how far it hangs down. */
  crane(at, high, size, angle, colour, light, droop = 0, hot = 0) {
    this.works.put('mast', at, [size, high, size], null, colour, light, 0, 0, hot);
    A.x = at.x; A.y = at.y + high; A.z = at.z; this.works.put('arm', A, size, this.#turned(0, angle, droop), colour, light, 0, 0, hot);
  }
  /** Each crane of a house has a corner of its own, and its arm swings over the arms of those before it. */
  #builder({ a, d, at, s, j, high, light, colour, hot }) {
    const { works } = this, { ink, lights } = this.kit, [cx, cz] = CORNERS[j % 4], mast = { x: at.x + cx * 1.62 * s, y: at.y, z: at.z + cz * 1.35 * s };
    const tall = high + ((d.stopped ? 0.9 : 1.5) * this.big + 0.9 * j) * s, base = Math.atan2(cz * 1.35, -cx * 1.62),
      angle = base + (d.stopped ? 0.5 : Math.sin(a.phase * 0.5) * 0.75), size = 0.98 * s * this.big;
    this.#point(a, mast.x, mast.y + tall + 0.3, mast.z, s); this.crane(mast, tall, size, angle, colour, light, d.stopped ? -0.22 : 0, hot);
    if (d.stopped) return;
    const reach = (2.2 + Math.sin(a.phase * 0.37) * 1.1) * size, top = mast.y + tall + 0.7 * size;
    A.x = B.x = mast.x + Math.cos(angle) * reach; A.z = B.z = mast.z - Math.sin(angle) * reach; A.y = top;
    B.y = Math.max(mast.y + high + 0.2, top - (1.3 + 0.6 * Math.sin(a.phase * 0.83)) * size); lights.beam(A, B, 0.02, 0.02, ink.pale, 0.8, 'line');
    works.put('storey', { x: B.x, y: B.y - 0.3 * s, z: B.z }, [0.62 * s, 0.3 * s, 0.62 * s], [0, angle, 0], colour, 1, 0, 0, 0.6);
    if (d.kind !== 'repair') return;
    // sparks where it repairs; on half the height when nobody knows at which storey that is
    C.x = at.x + Math.sin(a.phase * 3) * s; C.y = at.y + high * (d.step === null || !d.steps.length ? 0.5 : (d.step + 0.6) / d.steps.length);
    C.z = at.z + 1.2 * s; lights.glow(C, 1.1, ink.amber, 0.5 + 0.5 * Math.sin(a.phase * 17));
  }
  /** Helicopters circle over their house together, so that they never meet; a stopped one lies in front of it. */
  #copter({ a, d, at, task, s, mates, high, light, colour, hot }) {
    const { works, kit } = this, { lights } = kit, peers = mates.filter((g) => MACHINE[g.kind] === 'copter' && !g.stopped === !d.stopped),
      ring = ringOf(Math.max(0, peers.indexOf(d)), peers.length || 1), size = ring.size * s,
      turned = d.stopped ? -0.5 : kit.t * 0.35 + kit.hash(d.task ?? d.id) * 6,
      angle = ring.angle + turned, r = d.stopped ? 2.2 * s : task ? ring.far * s : 0;
    A.x = at.x + Math.cos(angle) * r; A.z = at.z - Math.sin(angle) * r;
    A.y = d.stopped ? at.y + 1.2 * size : at.y + high + (task ? 2.2 + 0.5 * (peers.indexOf(d) % 3) : 0) * size + Math.sin(a.phase * 1.3) * 0.16 * size;
    this.#turned(0.16, d.stopped ? 0.6 : angle + Math.PI / 2, d.stopped ? 0 : -0.1); works.put('copter', A, 1.85 * size, this.turn, colour, light, 0, 0, hot);
    this.#point(a, A.x, A.y, A.z, 2 * size);
    C.x = A.x; C.y = A.y + 1.2 * size; C.z = A.z; this.spin.setFromEuler(this.euler.set(0, d.stopped ? 0.4 : a.phase * 19, 0));
    works.put('rotor', C, 1.6 * size, this.turn.multiply(this.spin), colour, light, 0, 0, hot);
    if (!task || d.stopped) return;
    B.x = at.x; B.y = at.y + 0.2; B.z = at.z; lights.beam(A, B, 0.2, 1.5 * s, colour, 0.7 * light, 'pillar');
    lights.glow({ x: at.x, y: at.y + high * 0.75, z: at.z }, 1.9 * s, colour, 0.3 * light);
  }
  /** Drawing lamps stand at the corners of the sheet and bend over it, from the fifth on higher ones behind them. */
  #lamp({ a, d, at, s, j, light, colour, hot }) {
    const { works } = this, [side, back] = CORNERS[j % 4], size = s * 1.02 * this.big, up = 2.2 * size + Math.floor(j / 4) * 1.1 * s,
      face = Math.atan2(back * 0.45, -side * 1.5), look = face + (d.stopped ? 0 : Math.sin(a.phase * 0.6) * 0.2),
      nod = d.stopped ? -0.85 : Math.sin(a.phase * 1.4) * 0.13 + 0.08 * Math.sin(a.phase * 3.1);
    A.x = at.x + side * 1.5 * s; A.y = at.y; A.z = at.z + (back < 0 ? -0.8 : 1) * s;
    works.put('lampFoot', A, [size, up / 2.2, size], [0, face, 0], colour, light, 0, 0, hot);
    C.x = A.x; C.y = A.y + up; C.z = A.z; this.#point(a, C.x + Math.cos(face) * 0.75 * size, C.y + 0.1, C.z - Math.sin(face) * 0.75 * size, s);
    works.put('lampHead', C, size, this.#turned(0, look, nod), colour, light, 0, 0, hot); if (d.stopped) return;
    A.x = C.x + Math.cos(look) * 1.66 * size; A.z = C.z - Math.sin(look) * 1.66 * size; A.y = C.y + nod * 1.6 * size;
    B.x = A.x + Math.cos(look) * 0.2; B.z = A.z - Math.sin(look) * 0.2; B.y = at.y + 0.1;
    this.kit.lights.beam(A, B, 0.32 * size, 1.05 * size, colour, 0.75 * light, 'pillar');
  }

  /** An agent is pointed at where its machine is; its label stays over the house and does not dance. */
  head(a) {
    let h = this.heads.get(a.id); if (!h) this.heads.set(a.id, (h = { id: a.id, at: { ...a.at }, anchor: { ...a.at }, size: POINTED, side: 'above' }));
    return h;
  }
  #point(a, x, y, z, s) { const h = this.head(a); h.at.x = x; h.at.y = y; h.at.z = z; h.size = Math.max(0.05, POINTED * s); }
}
