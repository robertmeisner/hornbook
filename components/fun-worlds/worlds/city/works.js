// works.js: the work at hand. A task is a room on its way through the city: it comes by boat, is drawn, waits in the yard, becomes a house (houses.js),
// drives over the bridge and is lifted into today's tower. The agents are the machines beside it: crew.js.
import { Crew, stationOf } from './crew.js';
import { Houses, storeyShape } from './houses.js';
import { LAND } from './map.js';
import { berth, cells, idleAt, keep, onBridge, roomFor, stack } from './places.js';

const PLOTS = { refine: 3.3, build: 4.3, review: 4.6, waiting: 1.75, accept: 1.75 }, HOUSES = new Set(['refine', 'build', 'review']),
  QUEUES = new Set(['waiting', 'accept']), HALF = 0.85, TRUCK = 0.72; // half a room is so long; a truck of the convoy is smaller by this
/** How many of each shape there may be. shortcut: more than twice the fullest day on record; what is above it is not drawn, but still found, and a
 *  sign says how many tasks that are (`left`). */
const MOST = { room: 900, truck: 400, boat: 200, mast: 200, arm: 200, copter: 200, rotor: 200, lampFoot: 200, lampHead: 200, sheet: 200, plot: 300 };
const C = {}, turnTo = (a, b) => a + ((((b - a + Math.PI) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) - Math.PI;

export class Works {
  constructor(kit, { plan, shapes, thing, paths, bridge, skyline }) {
    Object.assign(this, { kit, plan, paths, bridge, skyline, slots: new Map(), layout: {}, groups: new Map(), order: new Map(), wrecks: new Map() });
    const crowd = (shape, most) => {
      const c = kit.crowd(shape, thing, most, { colour: true, data: { aLook: 4 } }); c.mesh.layers.enable(1); return c;
    };
    this.crowds = Object.fromEntries(Object.entries(MOST).map(([name, most]) => [name, crowd(shapes[name], most)]));
    this.crowds.storey = crowd(storeyShape(kit), 3000);
    this.houses = new Houses(kit, (...a) => this.put(...a));
    this.tasks = kit.cast({ place: (t, out, a) => this.#home(t, out, a), way: (a, from, to) => this.#way(from, to), exit: (a) => this.#last(a),
      arc: 3, seconds: 2.4 });
    this.agents = kit.cast({ place: (d, out) => this.#beside(d, out), stop: () => '', seconds: 1 });
    this.crew = new Crew(kit, this);
  }
  // ----- what is told -----
  show(state, instant) {
    this.state = state; this.order.clear(); this.groups.clear();
    this.counts = Object.fromEntries(state.stations.map((s) => [s.key, s.tasks.length]));
    this.convoy = Math.max(this.counts.landing ?? 0, state.landing?.tasks.length ?? 0);
    const wrecks = this.#stopped(state);
    for (const s of state.stations) {
      s.tasks.forEach((key, i) => this.order.set(`task:${key}`, i)); if (PLOTS[s.key]) this.#plots(s, wrecks.get(s.key) ?? []);
    }
    state.landing?.tasks.forEach((key, i) => this.order.set(`task:${key}`, i));
    for (const a of state.agents) this.groups.set(a.task, [...this.groups.get(a.task) ?? [], a]);
    this.tasks.sync(state.tasks, instant); this.agents.sync(state.agents, instant); this.crew.show();
  }
  /**
   * An agent that stopped while its task went back to the yard: the house stays on the plot where it stopped, so that one sees where it happened.
   * Answers a Map: station → those agents; `this.wrecks` says for each where it stands.
   */
  #stopped(state) {
    const standing = new Map(state.tasks.map((t) => [t.key, t.station])), out = new Map(); this.wrecks.clear();
    for (const a of state.agents) {
      if (!a.stopped || !a.task || !['idea', 'ready', undefined].includes(standing.get(a.task))) continue;
      const key = stationOf(a.kind); this.wrecks.set(a.id, key); out.set(key, [...(out.get(key) ?? []), a]);
    }
    return out;
  }
  /** A task keeps its plot as long as it stays at its station, and the wreck of its house takes it over. */
  #plots({ key, tasks: own }, wrecks) {
    const kept = this.slots.get(key) ?? new Map(), here = new Set(own);
    for (const a of wrecks) if (!kept.has(a.id) && kept.has(a.task) && !here.has(a.task)) { kept.set(a.id, kept.get(a.task)); kept.delete(a.task); }
    this.slots.set(key, keep(kept, [...own, ...wrecks.map((a) => a.id)]));
    this.layout[key] = cells(roomFor(Math.max(1, ...kept.values()) + 1), this.plan.areas[key], PLOTS[key], QUEUES.has(key) ? 1.75 : 1);
  }
  #home(t, out, a) {
    const { areas } = this.plan, i = this.order.get(t.id) ?? 0; let place;
    if (t.station === 'idea') { const [x, z, size] = berth(i, areas.idea, this.kit.tall, this.counts.idea); place = [x, 0.03, z, size]; }
    else if (t.station === 'ready') { const [x, y, z, size] = stack(i, this.counts.ready, areas.ready); place = [x, LAND + 0.06 + y, z, size]; }
    else if (t.station === 'landing') { place = onBridge(this.plan, this.#share(), i, this.convoy); place[3] *= TRUCK; }
    else { const [x, z] = this.layout[t.station].at(this.slots.get(t.station)?.get(t.key) ?? 0); place = [x, LAND + 0.06, z, this.scaleAt(t.station)]; }
    [out.x, out.y, out.z, a.scale] = place;
  }
  /** How far the convoy has come: as far as the check, in the middle while nobody counts. */
  #share() {
    const l = this.state.landing; if (l?.tests) return this.bridge.front;
    return l?.step > 1 ? 1 : l?.step === 0 ? 0 : 0.5;
  }
  #way(from, to) {
    return this.paths[`${from}>${to}`] ?? (['landing', 'waiting'].includes(from) && to === 'done' ? this.paths['accept>done'] : null);
  }
  /** The last journey: along the main street to today's tower and up to its window. */
  #last(a) {
    const f = this.kit.finished.get(a.data.key), w = f && this.skyline.window(f.n, {}); if (!w) return null;
    const street = this.paths['accept>done'], s = street.at(0, {}), e = street.at(0.92, {});
    this.kit.sparks.burst(w, this.kit.ink.mint, 10, 1.6, { seconds: 1.4 });
    return this.kit.path([[a.at.x, a.at.y, a.at.z], [s.x, s.y, s.z], [e.x, e.y, e.z + 1.2], [w.x, w.y, w.z + 1.4], [w.x, w.y, w.z]]);
  }
  /** Over the house of its task; an agent without a task waits beside the airship. */
  #beside(d, out) {
    const wreck = this.wrecks.get(d.id), t = d.task && this.tasks.get(`task:${d.task}`); let place;
    if (wreck) { const [x, z] = this.layout[wreck].at(this.slots.get(wreck).get(d.id)); place = [x, LAND + 0.06, z]; }
    else if (t) place = [t.at.x, t.at.y + this.height(t) + 0.5, t.at.z];
    else place = idleAt(this.plan.idle, this.state.agents.filter((a) => !this.wrecks.has(a.id) && !(a.task && this.tasks.get(`task:${a.task}`))).indexOf(d));
    [out.x, out.y, out.z] = place;
  }
  /** How large the things on the plots of a station are. */
  scaleAt(key) { return this.layout[key].size / PLOTS[key]; }
  height(a) { return a.trip || !HOUSES.has(a.data.station) ? 1.2 : (a.high ?? 2) * a.scale; }

  // ----- each picture -----
  frame(dt, t) {
    const { kit } = this; for (const c of Object.values(this.crowds)) c.begin();
    this.tasks.frame(dt, kit.pace); this.agents.frame(dt, kit.pace);
    this.left = 0;
    for (const a of this.tasks) { this.asked = this.drawn = 0; this.#task(a, dt, t); if (this.asked && !this.drawn && !a.leaving) this.left++; }
    this.crew.frame(dt);
  }
  /** After everything that uses these shapes has drawn: the crane of the city, the fisherman's boat. */
  end() { for (const c of Object.values(this.crowds)) c.end(); }

  put(name, at, size, turn, colour, light = 1, wire = 0, panes = 0, hot = 0) {
    const c = this.crowds[name], i = c.add(at, size, turn, colour); c.set('aLook', i, light, wire, panes, hot); this.asked++; if (i >= 0) this.drawn++;
  }
  boat(at, size, turn, colour) { this.put('boat', at, size, [0, turn, 0], colour, 1); }
  person(at, size) {
    this.put('storey', { x: at.x, y: at.y - 0.2, z: at.z }, [0.26 * size, 0.62 * size, 0.26 * size], null, this.kit.ink.violet, 0.5);
    this.put('storey', { x: at.x, y: at.y + 0.42 * size, z: at.z }, 0.24 * size, null, this.kit.ink.pale, 1);
  }
  #task(a, dt, t) {
    const { kit } = this, { ink, lights } = kit, { data: d, at } = a, s = a.scale * a.show, tone = ink.priority(d.priority),
      hot = kit.marked(a.id) || kit.marked(d.agent) ? 1 : 0, home = !a.trip && !a.leaving, built = HOUSES.has(d.station) && home;
    a.built = kit.near(a.built ?? (built ? 1 : 0), built ? 1 : 0, 6 * kit.pace, dt); this.#heading(a, dt);
    if (hot && home) lights.glow({ x: at.x, y: at.y + 0.6, z: at.z }, 2.6, tone, 0.45);
    if (a.built > 0.04 && built) {
      const group = this.groups.get(d.key) ?? [];
      if (d.station === 'refine') this.houses.drawing(a, group, s * a.built, tone, hot); else this.houses.house(a, group, s * a.built, tone, hot, t);
      if (a.built > 0.9) return;
    }
    const size = s * (1 - a.built) * (a.trip ? 0.86 : 1); if (size < 0.03) return;
    const turn = [0, a.face, 0], up = a.trip && a.leaving && at.y > LAND + 0.9;
    if (at.y < LAND - 0.12) { this.#afloat(a, size, turn, tone, hot, t); return; }
    if ((d.station === 'ready' && home) || up) {
      this.put('room', at, size * (up ? 0.6 : 1), turn, tone, 1, 0, 0, hot); if (up) lights.glow(at, 1.6, ink.mint, 0.9); return;
    }
    this.put('truck', at, size, turn, tone, 1, 0, 0, hot);
    C.x = at.x - Math.cos(a.face) * 0.12 * size; C.z = at.z + Math.sin(a.face) * 0.12 * size; C.y = at.y + 0.38 * size;
    this.put('room', C, size * 0.98, turn, tone, 1, 0, 0, hot);
    if (a.trip || d.station === 'landing') {
      C.x = at.x + Math.cos(a.face) * 1.9 * size; C.z = at.z - Math.sin(a.face) * 1.9 * size; C.y = at.y + 0.4 * size; lights.glow(C, 0.9, ink.pale, 0.5);
    }
    if (d.station === 'accept' && home) lights.glow({ x: at.x, y: at.y + 1.6 * size, z: at.z }, 0.5, ink.mint, 0.75);
  }
  /** A room on its boat, with a lantern on the mast. */
  #afloat({ at, seed, face }, size, turn, tone, hot, t) {
    const y = at.y + Math.sin(t * 1.1 + seed * 9) * 0.06; turn[2] = Math.sin(t * 0.9 + seed * 7) * 0.05;
    C.x = at.x; C.y = y; C.z = at.z; this.put('boat', C, size * 0.92, turn, tone, 1, 0, 0, hot);
    C.x = at.x + 0.1 * size; C.y = y + 0.32 * size; this.put('room', C, size * 0.82, turn, tone, 1, 0, 0, hot);
    this.kit.lights.glow({ x: at.x - Math.cos(face) * size, y: y + 2 * size, z: at.z + Math.sin(face) * size }, 0.9 * size, tone, 0.8);
  }
  /** Where it looks: along its way, and when it stands, to the next station. */
  #heading(a, dt) {
    const { kit } = this, s = a.data.station, x = a.at.x - (a.wasX ?? a.at.x), z = a.at.z - (a.wasZ ?? a.at.z); a.wasX = a.at.x; a.wasZ = a.at.z;
    let goal = 0;
    if (a.trip) goal = Math.hypot(x, z) > 1e-3 ? Math.atan2(-z, x) : (a.face ?? 0);
    else if (s === 'landing') goal = this.bridge.turn;
    else if (s === 'idea') goal = kit.tall ? 1.4 : 0.12;
    else if (QUEUES.has(s)) goal = Math.PI / 2;
    a.face = a.face === undefined ? goal : kit.near(a.face, turnTo(a.face, goal), 9 * kit.pace, dt);
  }
  // ----- for the stage -----
  where(id) { return this.tasks.get(id)?.at ?? this.agents.get(id)?.at ?? null; }
  things(out) {
    for (const a of this.tasks) {
      if (a.leaving) continue;
      const t = (a.thing ??= { id: a.id, at: { x: 0, y: 0, z: 0 }, size: 1 }), big = HOUSES.has(a.data.station) && !a.trip;
      t.at.x = a.at.x; t.at.y = a.at.y + (big ? this.height(a) * 0.4 : 0.5 * a.scale); t.at.z = a.at.z;
      t.size = (big ? 1.4 : HALF) * a.scale; out.push(t);
    }
    for (const a of this.agents) if (!a.leaving) out.push(this.crew.head(a));
  }
}
