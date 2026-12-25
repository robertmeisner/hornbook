// houses.js: a task on its plot. In the works it is a house with one storey for each step of its run: done ones are lit, the present one glows, the others
// are only drawn. While a task is refined it is a plan on a sheet of light. How far a run is may not be on record: then no storey is counted.
export const STOREY = 0.62;
const C = {}, TALLEST = 12; // storeys of the full height; a run with more steps gets lower ones
/** The storeys of a run and how high each one is; none when it is not known which step it is at. */
export function storeysOf(run) {
  const n = run && run.step !== null && run.step !== undefined ? run.steps.length : 0; return { n, high: STOREY * Math.min(1, TALLEST / (n || 1)) };
}

export class Houses {
  /** put: draws one shape of a crowd (works.js). */
  constructor(kit, put) { Object.assign(this, { kit, put }); }
  /** One storey, whose foot stands `y` over the plot. light: how strongly it shines; wire: 1 for the edges alone; panes: lit windows. */
  storey(at, y, [wide, high], s, colour, light, { wire = 0, panes = 0, hot = 0 } = {}) {
    C.x = at.x; C.y = at.y + (0.12 + y) * s; C.z = at.z;
    this.put('storey', C, [wide * s, high * s, wide * s], null, colour, light, wire, panes, hot);
  }
  /** a: the actor of the task; group: the agents on it. */
  house(a, group, s, tone, hot, t) {
    const { ink, lights } = this.kit, { data: d, at } = a, run = group.find((g) => !g.stopped) ?? group[0], colour = ink.station(d.station);
    const lit = d.stopped ? ink.red : colour, { n, high } = storeysOf(run);
    this.put('plot', at, [3.7 * s, 1, 3.7 * s], null, lit, run ? 0.55 + 0.2 * Math.min(3, group.length) : 0.14, 0, 0, hot);
    a.high = n ? n * high + 0.4 : 3.2;
    for (let i = 0; i < n; i++) {
      const y = i * high;
      if (i < run.step) this.storey(at, y, [2.3, 0.94 * high], s, tone, 1, { panes: 0.95, hot });
      else if (i > run.step) this.storey(at, y, [2.3, high], s, colour, 0.42, { wire: 1, hot });
      else {
        this.storey(at, y, [2.3, 0.5 * high], s, tone, 0.6, { hot });
        this.storey(at, y, [2.42, high], s, lit, 1.5, { wire: 1, hot: 1 });
        C.y += high * s * 0.5; lights.glow(C, 2.5 * s, lit, 0.34 + 0.12 * Math.sin(t * 2.2 + a.seed * 9));
      }
    }
    if (n) return;
    // the records do not say how far it is, or nobody works on it: a house in cloth, without storeys to count
    this.storey(at, 0, [2.1, 2.85], s, tone, 1, { panes: run ? 0.55 : 0.12, hot });
    this.storey(at, 0, [2.5, 3.04], s, lit, run ? 0.9 : 0.4, { wire: 1, hot });
    if (run) { C.y = at.y + 1.6 * s; lights.glow(C, 2.7 * s, lit, 0.22); }
  }
  /** A task that is being refined, with as much of the house as is written. */
  drawing(a, group, s, tone, hot) {
    const { ink, lights } = this.kit, { data: d, at } = a, run = group.find((g) => !g.stopped) ?? group[0], lit = d.stopped ? ink.red : ink.violet;
    const { n } = storeysOf(run), high = STOREY * 0.8 * Math.min(1, 8 / (n || 1));
    a.high = 2.9;
    this.put('sheet', at, [2.7 * s, 1, 2.7 * s], [0, 0.12, 0], tone, run ? 1.5 : 0.8, 0, 0, hot);
    for (let i = 0; i < n; i++) {
      const light = i < run.step ? 1.25 : i === run.step ? 1.7 : 0.3;
      this.storey(at, i * high, [1.35, high], s, i <= run.step ? lit : tone, light, { wire: 1, hot });
    }
    if (!n) this.storey(at, 0, [1.35, 1], s, tone, run ? 0.9 : 0.4, { wire: 1, hot });
    if (!run) return;
    C.x = at.x; C.y = at.y + 0.3; C.z = at.z; lights.glow(C, 2.2 * s, lit, 0.35);
  }
  /** The dark house that a stopped run left behind, while its task waits in the yard again. */
  wreck(at, s, hot) {
    const { ink } = this.kit;
    this.put('plot', at, [3.7 * s, 1, 3.7 * s], null, ink.red, 0.7, 0, 0, hot);
    this.storey(at, 0, [2.1, 2.7], s, ink.violet, 0.2, { hot }); this.storey(at, 0, [2.5, 2.9], s, ink.red, 0.75, { wire: 1, hot });
  }
}

/** One storey or one crate: a box on its foot, whose edges can be drawn alone. */
export function storeyShape(kit) {
  const { THREE } = kit, g = kit.own(new THREE.BoxGeometry(1, 1, 1)).translate(0, 0.5, 0), n = g.attributes.position.count, skin = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) skin[i * 2 + 1] = 1;
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3).fill(1), 3)); g.setAttribute('aSkin', new THREE.BufferAttribute(skin, 2));
  return g;
}
