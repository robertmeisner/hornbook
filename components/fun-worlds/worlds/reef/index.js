// index.js: The glowing reef. Work rises with the current as jellyfish, is carried through the landing by a whale, leaves its leap as a pearl, and becomes
// coral when it is done. The world itself: what it is told, and one picture. What happens is in story.js, the names in names.js, the views in eye.js.
import * as THREE from 'three';
import { near } from '../../stage/kit/ease.js';
import { Finds, Fleet, Solids } from './boats.js';
import { Currents } from './currents.js';
import { Eye } from './eye.js';
import { FarReefs } from './far.js';
import { outcome } from './leap.js';
import { LEGEND } from './legend.js';
import { Names } from './names.js';
import { WAYS, arrangement, mound, planReef, wayPoints } from './places.js';
import { Reef } from './reef.js';
import { Spray } from './spray.js';
import { Story } from './story.js';
import { Swarm } from './swarm.js';
import { Paint, Sea } from './water.js';
import { Whale } from './whale.js';

const BOTTLES = 5, ROUND = 500, CALLS = 5, A = new THREE.Vector3(), B = new THREE.Vector3(), number = (n) => n.toLocaleString('en-GB');

class GlowingReef {
  constructor({ camera, kit, finished, tall }) {
    const spots = arrangement(tall);
    Object.assign(this, { kit, camera, book: finished, tall, spots, shown: 0, days: [], spray: new Spray(kit), alarms: new Set() });
    this.paint = new Paint(kit, spots.surface, spots.centres.version); this.whale = new Whale(kit, this.paint, spots.whale);
    this.paths = Object.fromEntries(WAYS.map((w) => [w, kit.path(wayPoints(w, spots))]));
    this.swarm = new Swarm(kit, this.paint, { spots, ways: this.paths, whale: this.whale, coralOf: (key) => this.coralOf(key),
      numberOf: (key) => this.book.get(key)?.n, touched: (a) => this.story.touch(a), spray: this.spray, eye: camera.position });
    this.currents = new Currents(kit, this.paint, this.paths, this.swarm.middles, spots); this.solids = new Solids(kit, this.paint);
    this.fleet = new Fleet(kit, this.solids, { paint: this.paint, tasks: this.swarm, middle: (t) => this.swarm.middle(t), home: spots.centres.version, tall });
    this.finds = new Finds(kit, this.solids, spots.clam); this.far = new FarReefs(kit, this.paint, this);
    this.bottles = Array.from({ length: BOTTLES }, (_, i) => new THREE.Vector3(...spots.needs(i))); this.star = new THREE.Vector3();
    this.names = new Names(this); this.story = new Story(this); this.eye = new Eye(this);
    this.limits = { el: [-0.3, 1.25], dist: [4, 95], box: [[-60, 1, tall ? -92 : -76], [60, spots.surface, 16]] };
  }
  /** Where a finished task belongs in the reef, or null. */
  coralOf(key) { const f = this.book.get(key); return f && this.reef ? this.reef.place(f.n - 1) : null; }
  /** Where a landing, an open task or an agent is now, or null. */
  at(id) { return !id ? null : id === 'landing' ? this.whale.at : id === 'needs' ? this.bottles[0]
    : this.swarm.get(id)?.at ?? this.fleet.cast.get(id)?.at ?? null; }
  /** How many messages of the page stand at its upper left. */
  get messages() { return Math.min(3, this.state?.alarms.length ?? 0); }
  get feast() { const d = new Date(this.state.time); return this.state.done.count > 0 && d.getMonth() === 11 && d.getDate() >= 24 && d.getDate() <= 26; }

  // ----- what is told -----
  show(state, { flows, since, moments, past, fast, instant }) {
    const { kit, names, story, whale } = this, end = instant || kit.still ? null : outcome(this.state?.landing, state, this.book); if (instant) story.calm();
    story.fast = Boolean(fast); this.state = state; if (!this.reef) this.#build(state);
    this.reef.tell(state.done.count, state.done.today, instant); story.landed(end); whale.tell(state.landing, instant);
    if (instant) whale.frame(0.001); this.swarm.tell(state, instant, story.fast); if (end?.landed.length) this.swarm.hold(end.landed);
    this.fleet.tell(state.agents, instant); this.currents.tell(flows, instant, { since, time: state.time });
    names.tell(state, instant); this.far.tell(state.others);
    for (const m of moments) story.play(m, past); this.hour = kit.daylight(state.time);
    const next = Math.ceil((state.done.count + 1) / ROUND) * ROUND; this.toPearl = 1 - (next - state.done.count) / ROUND;
    names.clam.words = { head: `A pearl for number ${number(next)}`, text: `${number(next - state.done.count)} to go` };
    this.alarms = new Set(state.alarms.map((a) => (a.target === 'landing' ? names.landing.anchor : this.at(a.target))));  // these keep their names
  }
  #build(state) {
    const { kit, paint, spots } = this, plan = planReef(this.book.days, Math.max(this.book.list.length, state.done.count));
    this.rise = mound(plan.heads.length - 5);
    this.sea = new Sea(kit, paint, { rise: this.rise, door: spots.centres.version, ceiling: spots.surface });
    this.reef = new Reef(kit, paint, plan, { lamps: kit.lamps({ spare: plan.total - this.book.list.length }) });
    this.heads = new Map(plan.heads.filter((h) => h.id).map((h) => [h.id, h]));
    this.days = [...this.heads.values()].map((h) => ({ id: h.id, at: new THREE.Vector3(h.x, h.y + h.size * 0.6, h.z),
      size: h.size, label: false, first: h.first }));
  }

  // ----- each picture -----
  frame(dt) {
    const { kit, state, whale, reef, finds } = this, { day, dusk } = this.hour, c = state.computer;
    this.sea.frame(dt, { sun: 0.15 + day * 0.55, dusk, load: c ? Math.min(1.3, c.load / c.cores / 2.2) : null,
      trouble: state.alarms.some((a) => a.kind !== 'needs') });
    whale.frame(dt); this.story.frame(); this.spray.frame(); reef.below = this.swarm.below; reef.frame(dt); this.swarm.frame(dt);
    this.solids.begin(); this.fleet.frame(dt, (a) => this.#stopped(a)); this.names.frame(dt); this.#wounds(); this.#needs(dt);
    this.currents.frame(dt, this.names.eddies); this.far.frame(dt); this.swarm.end();
    const [a, b] = [kit.hover, kit.chosen].map((id) => (id?.startsWith('task:') && !this.swarm.get(id) && this.book.get(id.slice(5))?.n) || 0);
    reef.pick(a ? a - 1 : -9, b ? b - 1 : -9); for (const n of new Set([a, b])) if (n) kit.lights.glow(reef.place(n - 1, A), 0.9, kit.ink.gold, 0.4);
    if (state.done.count) finds.clam(dt, this.toPearl);
    if (this.feast) { const t = reef.top; this.star.set(t.x, t.tip, t.z); finds.star(this.star, kit.marked('extra:star')); }
    const door = kit.marked('station:version') ? 1.4 : 1; kit.lights.glow(this.names.door.at, 3.4 * door, kit.dark ? kit.ink.gold : kit.ink.pale,
      state.project.release ? 0.55 * door : 0.2); this.solids.end();
  }
  /** Impossible to miss: a red light stands over what failed, and rings keep calling. */
  #cry(at, high, size, phase = 0) { const { ink, lights } = this.kit; B.set(at.x, at.y + high, at.z); lights.beam(at, B, 0.36, 0.05, ink.red, 1, 'pillar');
    lights.glow(at, size, ink.red, 1, 'call', phase); }
  #stopped(a) { this.#cry(a.at, 10, 4.2 * a.show, a.seed); this.kit.lights.glow(a.at, 2.4, this.kit.ink.red, 0.6 * a.show); }
  #wounds() {
    const { kit: { ink, lights }, whale, camera } = this, failed = this.state.landing?.failed.length ?? 0;
    if (whale.sag > 0 && !failed) {                                   // given up: the red light goes down with it
      const l = Math.min(1, whale.sag / 1.5);
      whale.wound(0, camera.position, A); lights.glow(A, 6, ink.red, 0.75 * l); lights.glow(A, 0.6, ink.red, l, 'spot'); }
    // one spot for each failed file; only the first few shine far, or many would cover the whale
    for (let i = failed - 1; i >= 0; i--) { whale.wound(i, camera.position, A); if (i < CALLS) lights.glow(A, 1.5, ink.red, 1);
      lights.glow(A, 0.45, ink.red, 1, 'spot'); }
    if (failed) this.#cry(A, 9, 6);
  }
  #needs(dt) {
    const { kit, names } = this, n = Math.min(BOTTLES, this.state.project.needsYou ?? 0); this.shown = near(this.shown, n ? 1 : 0, kit.still ? 1e3 : 3, dt);
    if (n) { const [x, y, z] = this.bottle((n - 1) / 2); names.waits.anchor.set(x, y - (this.tall ? 2 : 1.5), z); }
    for (let i = 0; i < n; i++) { const b = this.bottles[i], [x, y, z] = this.bottle(i); b.set(x, y + Math.sin(kit.t * 0.7 + i * 2) * 0.3, z);
      this.finds.bottle(b, i, this.shown, kit.marked('needs')); }
  }
  /** In a new project the bottle floats beside the first idea. */
  bottle(i) { const { spots, state } = this, few = state && !state.done.count && state.tasks.length <= 2, p = few ? spots.first : spots.needs(i);
    return few ? [p[0] + i * 2.4, p[1], p[2]] : p; }

  // ----- for the stage -----
  finished(ids) { this.reef?.light(ids); }
  finishedAt() { return this.reef ? { places: this.reef.places, count: this.state.done.listed, size: 0.2 } : null; }
  setLook() { this.paint.wear(); }
  things() { return this.names.all(); }
  view(id) { return this.eye.view(id); }
  hides(p) { return this.eye.hides(p); }
  guard(p) { this.eye.guard(p); }
  touched(id) { this.story.touched(id); }
}

export default {
  picture: { managed: false }, lens: { fov: [42, 50], near: 0.3, far: 320 }, legend: LEGEND, create: (given) => new GlowingReef(given),
};
