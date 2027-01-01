// crew.js: the open tasks as gems on their lenses, and the birds that work on them.
import * as THREE from 'three';
import { Cast } from '../../stage/kit/cast.js';
import { near } from '../../stage/kit/ease.js';
import { Birds } from './birds.js';
import { GEMS, LENS } from './glass.js';
import { CROWN, LENSES, TALL_AZ, atExit, lensAt, onLens, seats } from './places.js';
import { gemShape } from './shapes.js';

const CUT = { idea: 0, refine: 0.18, ready: 0.6, build: 0.72, review: 0.85, waiting: 0.95, landing: 1, accept: 1 };   // how finely a gem is cut
const MOST = 420, CROWDED = 12;                                      // shortcut: gems that can be drawn; more than so many on a lens are a pile of smaller ones
const SIZE = { busy: 1.04, tight: 0.9, idea: 0.82, one: 0.8, pile: 0.47 }, CELL = { busy: 3.3, tight: 2.75, one: 2.2, pile: 1.25 };
const LARGE = SIZE.busy * 1.25;                                      // the chosen gem, as large in a pile as one in work
const SEED = 0.3;                                                    // a task in the glass of the prism is a light of this size
const TURN = 0.028;                                                  // how fast the gems go round their lens
const TIGHT = 7;                                                     // so many gems in work at one lens move closer together
const COOL = 0.62;                                                   // on the light page a gem without a rating is pale violet: white would have no facets
const P = new THREE.Vector3(), V = new THREE.Vector3(), S = { x: 0, y: 0, z: 0 };

export class Crew {
  constructor(kit, { light, heart, dim, sky, ways, starOf, tall }) {
    Object.assign(this, { kit, light, heart, tall, piles: {}, flash: {}, tight: {}, plain: new THREE.Color(), calm: 1,
      entries: new Map(), seats: new Map(), helpers: new Set(), stops: new Set(), over: new THREE.Vector3() });
    const uniforms = { uSky: { value: sky }, uDim: dim },
      glass = (defines) => kit.light(GEMS, uniforms, { defines, depthWrite: true, side: THREE.DoubleSide });
    this.gems = kit.crowd(kit.own(gemShape()), glass({}), MOST, { data: { aGem: 4, aTint: 3 }, order: 5 });
    this.lenses = kit.crowd(kit.own(new THREE.PlaneGeometry(1, 1)), kit.light(LENS, { uDim: dim }, { side: THREE.DoubleSide }), 12,
      { data: { aLens: 3 }, order: 4 });
    const x = new THREE.Vector3(...light.face.u), y = new THREE.Vector3(...light.face.v);
    this.beside = new THREE.Vector3(Math.cos(TALL_AZ), 0, -Math.sin(TALL_AZ));
    this.facing = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, x.clone().cross(y)));
    this.centres = Object.fromEntries(LENSES.map((k) => [k, lensAt(k, light)])); this.shapes = Object.fromEntries(LENSES.map((k) => [k, seats([])]));
    this.rims = Object.fromEntries(LENSES.map((k) => [k, this.shapes[k].rim]));
    this.face = { u: x, v: y };
    this.tasks = kit.cast({ place: (d, out, a) => this.#place(d, out, a), way: (a, from, to) => ways[`${from}>${to}`] ?? null,
      exit: (a) => { const s = starOf(a.data.key);
        return s && kit.path([a.at, { x: (a.at.x + s.x) / 2, y: (a.at.y + s.y) / 2 + 4, z: (a.at.z + s.z) / 2 + 6 }, s]); } });
    this.birds = new Birds(kit, { glass, tall, face: light.face, gemOf: (a) => this.#gemOf(a), roundOf: (station) => this.#roundOf(station) });
  }

  show(state, instant) {
    const piles = {}; for (const t of state.tasks) (piles[t.station] ??= []).push(t); this.piles = piles; this.seats.clear();
    this.helpers = new Set(state.agents.map((a) => a.task)); this.stops = new Set(state.agents.filter((a) => a.stopped).map((a) => `${a.task}|${a.station}`));
    const busy = (t) => (this.helpers.has(t.key) ? 1 : 0);
    for (const [k, list] of Object.entries(piles)) {
      list.sort((a, b) => busy(a) - busy(b) || (a.id < b.id ? -1 : 1)); const crowd = list.length > CROWDED;
      const tight = this.tight[k] = list.reduce((n, t) => n + busy(t), 0) > TIGHT;
      const shape = seats(list.map((t) => (busy(t) ? (tight ? CELL.tight : CELL.busy) : crowd ? CELL.pile : CELL.one))); this.shapes[k] = shape;
      const lanes = {};                                              // behind the prism each urgency has a lane of its own
      list.forEach((t, i) => { const lane = lanes[t.priority] ?? 0; lanes[t.priority] = lane + 1;
        this.seats.set(t.id, { ...shape.seats[i], slot: i, lane, of: list.length }); });
    }
    for (const k of LENSES) if (!piles[k]) this.shapes[k] = seats([]);
    this.tasks.sync(state.tasks, instant); this.birds.sync(state.agents, instant);
  }
  /** The gem an agent stands at. One that stopped stands there only while its task has not moved on; a gem inside the prism has no room around it. */
  #gemOf({ task, station, stopped }) {
    const a = task ? this.tasks.get(`task:${task}`) : null; if (!a || a.leaving || a.data.station === 'landing') return null;
    return stopped && a.data.station !== station ? null : { at: a.at, station: a.data.station };
  }
  /** The circle of the agents of a station that have no gem: round its lens, before the prism, or round the star of the versions. */
  #roundOf(station) {
    if (this.centres[station]) return { at: V.set(...this.centres[station]), r: this.shapes[station].reach + 2.8 };
    if (station === 'landing') return { at: V.set(0, 0.5, 6.5), r: 2.6 };
    return station === 'accept' ? { at: V.set(...atExit(0, 'medium', 0)), r: 3 } : { at: V.set(...CROWN), r: 2.4 };
  }
  /** A task came to a station: its lens lights up. While it still shines, more of them add nothing. */
  arrive(station) { if (!(this.flash[station] > 0.25)) this.flash[station] = 1; }

  #place(d, out, a) {
    const seat = this.seats.get(d.id) ?? a.seat ?? { a: 0, r: 0, slot: 0, lane: 0, of: 1 }, { t } = this.kit; a.seat = seat;
    if (d.station === 'landing') {                                   // inside the glass
      const n = seat.slot / seat.of * 6.283 + t * 0.22, r = seat.of > 1 ? Math.max(1.75, Math.min(2.9, seat.of * 0.13)) : 0.2;
      P.set(Math.cos(n) * r - 0.1, Math.sin(n) * r * 0.8 + 0.1, 0.9 * Math.sin(n * 2 + 1)); this.heart.prism.localToWorld(P);
      out.x = P.x; out.y = P.y; out.z = P.z; return;
    }
    const seed = a.seed ?? 0.5;
    [out.x, out.y, out.z] = d.station === 'accept' ? atExit(seat.lane, d.priority, Math.sin(t * 0.5 + seed * 9) * 0.12)
      : onLens(seat, t * TURN, this.light, this.centres[d.station] ?? this.centres.idea);
  }

  /** The world begins and ends the picture of the gems, for those that wait for the person come first. */
  frame(dt) {
    const { kit } = this; this.plain.lerpColors(kit.ink.violet, kit.ink.pale, COOL); this.lenses.begin(); this.left = 0;
    this.tasks.frame(dt, kit.pace); this.#lenses(dt);
    // the light of all journeys together has a limit: ten at once are ten gems and not a glare
    let under = 0; for (const a of this.tasks) if (a.trip) under++; this.calm = 1 / Math.max(1, under / 2.5);
    const first = this.tasks.get(kit.chosen); if (first) this.#gem(first, dt);         // so that the limit of gems and of lights never takes it away
    for (const a of this.tasks) if (a !== first) this.#gem(a, dt);
    this.lenses.end(); this.birds.frame(dt);
  }
  #lenses(dt) {
    const { kit } = this;
    for (const k of LENSES) {
      const n = this.piles[k]?.length ?? 0, r = this.rims[k] = near(this.rims[k], this.shapes[k].rim, kit.still ? 1e3 : 3, dt),
        f = this.flash[k] = near(this.flash[k] ?? 0, 0, 2.2, dt); [S.x, S.y, S.z] = this.centres[k];
      this.lenses.set('aLens', this.lenses.add(S, [r * 2.15, r * 2.15, 1], this.facing), n ? 1 : 0.4, f, kit.marked(`station:${k}`) ? 1 : 0);
    }
  }
  /** A task at the landing is a light in the glass, but on its way there it is still a gem. */
  #inside(a) { return a.data.station === 'landing' && !a.trip && !a.leaving; }
  #gem(a, dt) {
    const { kit } = this, d = a.data, of = this.piles[d.station]?.length ?? 1, inside = this.#inside(a),
      busy = this.helpers.has(d.key), hot = kit.marked(a.id) ? 1 : 0, idea = d.station === 'idea' ? 1 : 0, way = Cast.moving(a),
      tight = busy && this.tight[d.station],
      want = inside ? 0 : kit.chosen === a.id ? SIZE.busy : tight ? SIZE.tight : busy || this.tasks.size < 4 ? SIZE.busy
        : of > CROWDED ? SIZE.pile : idea ? SIZE.idea : SIZE.one,
      colour = this.stops.has(`${d.key}|${d.station}`) ? kit.ink.red : d.priority || kit.dark ? kit.ink.priority(d.priority) : this.plain;
    a.size = near(a.size ?? want, want, 4, dt); const size = a.size * a.show * (1 + hot * 0.25 + way * 0.25);
    const lit = inside && this.heart.seed(a.at, colour, a.show * (0.85 + hot * 1.2)), i = size < 0.015 ? -1 : this.gems.add(a.at, size);
    if (!lit && i < 0 && !a.leaving && (inside || size >= 0.015)) this.left++;
    if (size < 0.015) return;
    this.gems.set('aGem', i, CUT[d.station] ?? 0.5, (busy ? 0.55 : 0.1) + hot * 0.6 + way * 0.6, a.seed, idea * 0.8);
    this.gems.set('aTint', i, colour.r, colour.g, colour.b);
    if (idea || busy || hot || way) kit.lights.glow(a.at, size * (idea ? 3.2 : 2.9) * (1 + way * 0.8 * this.calm), colour,
      (tight ? 0.24 : 0.42) * (way ? this.calm : 1) + way * 0.5 * this.calm);
    if (way > 0.15 && !kit.still && (a.trail = (a.trail ?? 0) + dt * this.calm) > 0.05) { a.trail = 0; S.x = a.at.x; S.y = a.at.y - 0.4; S.z = a.at.z;
      kit.sparks.fly(a.at, S, way > 0.5 ? kit.ink.pale : colour, { seconds: 0.9, size: 0.34 }); }
  }

  /** What can be pointed at, with live places. */
  things(out) {
    for (const k of LENSES) {
      // its name hangs on the outer edge of the pile, below it on a wide page and beside it on a phone: right of the way, but left where the ring is near
      const left = k === 'review' || k === 'waiting', e = this.#entry(`station:${k}`, () => ({ at: new THREE.Vector3(...this.centres[k]),
        anchor: new THREE.Vector3(), side: this.tall ? left ? 'left' : 'right' : 'below' }), this.shapes[k].reach);
      if (this.tall) P.copy(this.beside).multiplyScalar(left ? -1 : 1); else P.set(0, -1, 0);
      e.anchor.copy(e.at).addScaledVector(P, this.#edge(k, P) + 0.3); if (!this.tall && k === 'waiting') e.anchor.x += 2.4;       // room for the name before it
      out.push(e);
    }
    for (const a of this.tasks) if (!a.leaving) {
      const inside = this.#inside(a), e = this.#entry(a.id, () => ({ at: a.at }), (inside ? SEED : a.size ?? 0.7) + 0.2, a.at);
      e.anchor = e.side = undefined; out.push(e); if (inside || this.kit.chosen !== a.id) continue;
      // the chosen gem is large, so its label stands over it. A label may lie on its own thing, so the body it keeps off is a thing beside it
      const { x, y, z } = a.at; this.over.set(x, y + LARGE, z); e.anchor = this.over; e.side = 'above'; e.size = LARGE;
      out.push({ id: 'extra:chosen', at: a.at, size: LARGE, hidden: true, body: [[x, y, z, LARGE]] });
    }
    this.birds.things(out);
  }
  /** How far a lens and its gems with their rings of steps reach in one direction. */
  #edge(k, to) {
    const x = this.face.u.dot(to), y = this.face.v.dot(to), turn = this.kit.t * TURN; let far = this.shapes[k].rim * Math.hypot(x, y);
    for (const t of this.piles[k] ?? []) { const { a, r } = this.seats.get(t.id);
      far = Math.max(far, (Math.cos(a + turn) * x + Math.sin(a + turn) * y) * r + (this.helpers.has(t.key) ? 1.6 : 0.8)); }
    return far;
  }
  #entry(id, make, size, at = null) {
    let e = this.entries.get(id); if (!e || (at && e.at !== at)) { if (this.entries.size > 900) this.entries.clear(); e = { id, ...make() };
      this.entries.set(id, e); } e.size = size; return e;
  }
  /** What belongs to a task or an agent in a view of it: the gem and the circle around it. */
  holds(id) { const at = this.birds.all.get(id)?.thing.anchor ?? this.tasks.get(id)?.at; return at ? [[at.x, at.y, at.z, 2.8]] : []; }
  where(id) { return this.tasks.get(id)?.at ?? this.birds.where(id); }
}
