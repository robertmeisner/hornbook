// stations.js: the places of the city that have a name: the fields of the work, the bridge with its landing, the finished city and the tree on the quay.
// And what is not on record: the mist over the reviews of the past, and the sign for a last hour that nobody wrote down as a whole.
import { RED } from './bridge.js';
import { treeAt } from './ground.js';
import { LAND, deckAt, middle } from './map.js';
import { MIST } from './shade.js';

export class Stations {
  constructor(kit, { plan, bridge, city, uniforms }) {
    const { THREE } = kit, v = (...a) => new THREE.Vector3(...a), { areas, names } = plan, { isle } = city;
    Object.assign(this, { kit, plan, bridge, uniforms });
    this.fields = Object.entries(areas).map(([key, a]) => {
      const [nx, ny, nz, side] = names[key], at = v(middle(a)[0], LAND, kit.mix(a[1], a[3], key === 'ready' ? 0.9 : 0.12));
      // it answers where its first things do not stand, so that they can be pointed at
      return { id: `station:${key}`, at, size: Math.min(a[2] - a[0], a[3] - a[1]) * 0.42, anchor: v(nx, ny, nz), side };
    });
    this.rest = { at: v().copy(bridge.at(0.5, 0, 2.6)), anchor: v(...names.landing.slice(0, 3)) };
    this.landing = { id: 'landing', at: this.rest.at.clone(), size: 7, anchor: this.rest.anchor.clone(), side: names.landing[3] };
    this.noLanding = { id: 'station:landing', at: this.rest.at, size: 6, anchor: this.rest.anchor, side: 'below' };
    this.done = { id: 'station:done', at: v((isle[0] + isle[2]) / 2, 6, (isle[1] + isle[3]) / 2), size: 7, anchor: v(city.x + 5.6 * 3.95, 12.4, city.z - 8),
      side: 'above' };
    const [tx, tz] = treeAt(plan), sign = (id, at, head, text) => ({ id, at, size: 1.2, label: true, rank: 520, side: 'below', words: { head, text } });
    this.tree = { id: 'extra:tree', at: v(tx, 3, tz), size: 1.4, label: false,
      words: { head: 'The tree on the quay', text: 'Its candles burn from the 24th to the 26th of December' } };
    const [rx, rz] = middle(areas.review), [wx, wz] = plan.ways['ready>build'][2];
    this.noReviews = sign('extra:review', v(rx, 1.8, rz), 'Reviews not recorded', 'Nobody wrote down which reviews ran at that time');
    this.noHour = sign('extra:roads', v(wx, 0.8, wz), '', '');
    // these stay where they are named while the eye is among the towers
    const accept = this.fields.find((s) => s.id === 'station:accept');
    this.near = new Set([this.done.at, this.done.anchor, this.tree.at, accept.at, accept.anchor]);
    this.#mist();
  }
  /** Reviews of the past are not on record: then a mist lies over their field, in two layers. */
  #mist() {
    const { kit } = this, { THREE } = kit, [x0, z0, x1, z1] = this.plan.areas.review,
      sheet = kit.own(new THREE.PlaneGeometry(x1 - x0 + 2.6, z1 - z0 + 2.6).rotateX(-Math.PI / 2));
    this.uniforms.uMist = { value: 0 };
    this.mist = [0, 1].map((layer) => {
      const m = new THREE.Mesh(sheet, kit.solid(MIST, { ...this.uniforms, uLayer: { value: layer } }, { transparent: true, depthWrite: false }));
      m.position.set((x0 + x1) / 2, LAND + 0.16 + layer * 0.9, (z0 + z1) / 2); m.renderOrder = 3 + layer; kit.scene.add(m); return m;
    });
    this.question = new THREE.Matrix4().makeRotationY(this.plan.eye.az).setPosition((x0 + x1) / 2, LAND + 2.6, (z0 + z1) / 2);
  }
  /** hour: { since, flows }, the moves of the last hour. Answers whether that hour is known as a whole. */
  show(state, { since, flows }, instant) {
    const { letters, ink } = this.kit; this.state = state; this.unknown = state.stations.some((s) => s.key === 'review' && !s.known) ? 1 : 0;
    if (instant) this.uniforms.uMist.value = this.unknown;
    if (this.unknown) letters.set('review', '?', this.question, { size: 2.4, colour: ink.pale, alpha: 0.8 }); else letters.drop('review');
    this.hourKnown = since === null && flows.length > 0;
    this.noHour.words = since === null ? { head: 'No move on record', text: 'For the last hour hb has no move on record, so the roads are only dashed' }
      : { head: `Counted only from ${clock(since)}`, text: 'What moved before that is not on record, so the roads are only dashed' };
    return this.hourKnown;
  }
  frame(dt) {
    const u = this.uniforms.uMist, { bridge, landing, rest } = this;
    u.value = this.kit.near(u.value, this.unknown, 2, dt); for (const m of this.mist) m.visible = u.value > 0.01;
    // a landing is named in the middle of the bridge; when a test failed, where the check has come to
    const failed = this.state.landing?.failed.length > 0; landing.size = failed ? 4 : 7;
    if (failed) landing.anchor.copy(bridge.at(bridge.front, 0, RED, landing.at)); else { landing.at.copy(rest.at); landing.anchor.copy(rest.anchor); }
  }
  at(id) { return this.fields.find((s) => s.id === id)?.at ?? null; }
  things(out) {
    out.push(...this.fields, this.done, this.state.landing ? this.landing : this.noLanding, this.tree);
    if (this.unknown) out.push(this.noReviews);
    if (!this.hourKnown) out.push(this.noHour);
  }
}

/** What stands about the city besides its houses, as boxes that can hide a window: the tree, the airship and the far end of the bridge. */
export function obstacles(plan, bridge) {
  const box = (x, z, w, top, bottom = 0) => ({ x0: x - w, x1: x + w, z0: z - w, z1: z + w, top, bottom }), [x, z] = treeAt(plan), [ax, ay, az] = plan.airship;
  const ends = [0.72, 0.79, 0.86, 0.93, 1].map((u) => {
    const p = bridge.at(u); return box(p.x, p.z, 1.6, deckAt(u) + (u < 0.8 ? 7.8 : 3.4));
  });
  return { tree: box(x, z, 1.4, 5.4), fixed: [{ x0: ax - 7, x1: ax + 7, z0: az - 2, z1: az + 2, bottom: ay - 2.6, top: ay + 2 }, ...ends] };
}

const clock = (time) => { const d = new Date(time), two = (n) => String(n).padStart(2, '0'); return `${two(d.getHours())}:${two(d.getMinutes())}`; };
