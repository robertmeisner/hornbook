// places.js: where the stage finds the stations, the landing and the agents: the things of the world that have a name.
import * as THREE from 'three';

const v = (x, y, z) => new THREE.Vector3(x, y, z),
  mid = (b) => (b.x0 + b.x1) / 2;

/** The stations, where their plates are, by name; and the landing, whose words stand in front of the drum. */
export function stationsOf(p) {
  const { bins, drum: D, mids, column: K, tall } = p,
    low = p.shelves[0],
    plate = (d) => d.y - d.thick,
    front = tall ? v(mid(D), -0.4, p.bench.z1) : v(mid(D), 0.75, D.z + D.r + 0.9),
    of = (key, x, y, z, size) => ({ id: `station:${key}`, at: v(x, y, z), size, label: false });
  const list = [
    of('idea', p.bowl.x, p.bowl.y - 0.3, p.bowl.z, p.bowl.r),
    of('refine', mids.refine, plate(p.top), p.top.z1, 0.4),
    of('ready', mid(bins.ready), p.top.y + 0.35, p.top.z1, 0.7),
    of('build', mids.build, plate(low), low.z1, 0.45),
    of('review', mids.review, plate(low), low.z1, 0.45),
    of('waiting', mid(bins.waiting), bins.waiting.y + 0.25, bins.waiting.z, 0.75),
    { id: 'station:landing', at: v(mid(D), D.y, D.z), size: tall ? 1.6 : 2.2, side: 'below', anchor: front },
    of('accept', mid(bins.accept), bins.accept.y + 0.3, bins.accept.z, 0.85),
    of('done', K.x, K.y + K.h * 0.45, K.z, K.r * 0.4),
  ];
  return { fixed: Object.fromEntries(list.map((s) => [s.id, s])), landing: { ...list.find((s) => s.id === 'station:landing'), id: 'landing' } };
}

/** The agents as things. One that stopped is named under the lowest shelf, where the picture is empty, or from its flag when it stands higher. */
export class StageThings {
  constructor(stages) {
    Object.assign(this, { stages, known: new Map() });
  }
  of(t) {
    let e = this.known.get(t.key);
    if (!e) {
      if (this.known.size > 300) this.known.clear();
      this.known.set(t.key, (e = { id: t.id, at: v(0, 0, 0), size: 1, label: false, side: 'above', flag: v(0, 0, 0) }));
    }
    const { stopped } = t.agent;
    e.at.set(t.at.x, t.at.y + 1.05 * t.at.k, t.at.z + 0.2);
    e.size = 0.9 * t.at.k;
    e.anchor = stopped ? this.stages.flag(t, e.flag) : undefined;
    e.side = stopped && !t.high ? 'below' : 'above';
    return e;
  }
  /**
   * While somebody has stopped, what is written on every stage, and the lamps, as balls that labels keep off. A label may cover its own thing, so these
   * belong to a station: then not even the agent's own label covers them.
   */
  kept() {
    const out = [],
      all = [...this.stages];
    if (!all.some((t) => t.agent.stopped)) return out;
    for (const t of all) {
      if (t.leaving || t.fresh) continue;
      const { x, y, z, k } = t.at;
      for (const dx of [-0.32, 0, 0.32]) out.push([x + dx * k, y + 1.82 * k, z - 0.29 * k, 0.2 * k], [x + dx * k, y + 0.38 * k, z + 0.54 * k, 0.24 * k]);
      out.push([x, y + 2.12 * k, z - 0.44 * k, 0.1 * k]);
    }
    return out;
  }
}
