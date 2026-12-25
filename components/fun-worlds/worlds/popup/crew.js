// crew.js: the agents, paper animals at their desks in front of the river. The animal is the trade, the tool is the step, and the tabs on
// the desk are the steps of the run. An animal moves as long as its agent shows signs of life, nods off when it has been quiet for long,
// and hangs its head when it has stopped. Desks never slide: one that gets another seat folds away and pops up there.
import * as THREE from 'three';
import { smooth } from '../../stage/kit/ease.js';
import { trade } from './animals.js';
import { freeSeat, frontRow, seatAll, seatsFor } from './places.js';
import { puppet } from './puppet.js';

const M = new THREE.Matrix4();
const FAREWELL = { usual: 1.5, film: 0.42 }, // seconds a finished agent stays with its green tick; one that had stopped gets none
  CALM = 6, // seconds with seats to spare until the desks move together
  FILM = 1.5; // from this pace on it is the replay

export class Crew {
  constructor(kit, layout) {
    Object.assign(this, { kit, layout, level: 0, places: [], seats: new Map(), leaving: [], wave: new Map(), list: [], calm: 0 });
    this.cast = kit.cast({
      place: (a, out, actor) => {
        const s = (actor.seat ??= this.seats.get(a.id));
        out.x = s.x;
        out.y = 0;
        out.z = s.z;
      },
      stop: (a) => trade(a).animal,
      seconds: 0.9,
    });
  }
  /** x of the harbour at which an agent works; its desk stands as near to it as it can. */
  #x(a) {
    const { at } = this.layout;
    return at[a.station]?.x ?? (a.station === 'version' ? this.layout.W : 0);
  }
  show(state, moments, instant) {
    const list = (this.list = state.agents);
    for (const m of moments)
      if (m.kind === 'agent-end') {
        const a = this.cast.get(m.agent ?? m.target);
        if (a && !a.leaving) this.#farewell(a);
      }
    if (instant) this.leaving = [];
    if (instant || list.length > this.places.length) this.#seatAll(0);
    else this.#seatNew();
    this.cast.sync(
      list.filter((a) => this.seats.has(a.id)),
      instant,
    );
    for (const l of this.leaving) this.cast.actors.delete(l.id);
    if (instant) for (const a of this.cast) this.#sit(a, this.seats.get(a.id));
  }
  /** Everybody gets a seat anew: at the first sight, when the seats run out, and when far too many are free. */
  #seatAll(least) {
    const { level, seats } = seatsFor(this.list.length, this.layout.tall, least);
    this.level = level;
    this.places = seats;
    this.calm = 0;
    this.seats = seatAll(
      this.list.map((a) => ({ id: a.id, x: this.#x(a), first: Boolean(a.stopped) })),
      seats,
    );
  }
  /** Who works keeps the seat; a newcomer takes the nearest free one, rather not one from which somebody is just leaving. */
  #seatNew() {
    const here = new Set(this.list.map((a) => a.id));
    for (const id of this.seats.keys()) if (!here.has(id)) this.seats.delete(id);
    const taken = new Set(this.seats.values()),
      warm = new Set([...taken, ...this.leaving.map((l) => l.seat)]);
    for (const a of this.list) {
      if (!this.seats.has(a.id)) {
        const s = freeSeat(this.#x(a), this.places, warm) ?? freeSeat(this.#x(a), this.places, taken);
        this.seats.set(a.id, s);
        taken.add(s);
        warm.add(s);
      }
      if (a.stopped && this.kit.pace < FILM) this.#toFront(a.id);
    }
  }
  /** An agent that stopped changes places with one in the front row, so that nobody hides it. */
  #toFront(id) {
    const front = frontRow(this.places),
      mine = this.seats.get(id);
    if (front.includes(mine)) return;
    const stopped = new Set(this.list.filter((a) => a.stopped).map((a) => this.seats.get(a.id))),
      seat = freeSeat(mine.x, front, stopped);
    if (!seat) return;
    for (const [other, s] of this.seats) if (s === seat) this.seats.set(other, mine);
    this.seats.set(id, seat);
  }
  #sit(a, seat) {
    a.seat = seat;
    a.size = seat.s;
    a.at.x = seat.x;
    a.at.z = seat.z;
    a.down = 0;
  }
  #farewell(a) {
    if (this.kit.still) return;
    this.leaving.push({ id: a.id, data: a.data, at: { ...a.at }, seat: a.seat, seed: a.seed, size: a.size ?? a.seat.s, t: 0, T: a.T ?? 0 });
    if (this.leaving.length > 14) this.leaving.shift();
  }
  get(id) {
    return this.cast.get(id);
  }
  /** Where the task of an agent lies: on its desk. */
  desk(id, out) {
    const a = this.cast.get(id);
    if (!a) return null;
    const s = a.size ?? a.seat.s;
    out.x = a.at.x - 0.72 * s;
    out.y = 0.8 * s;
    out.z = a.at.z + 0.68 * s;
    return s;
  }
  /** How far an agent has folded down before the chosen one, 0 to 1: the task on its desk goes with it. */
  bow(id) {
    return this.cast.get(id)?.bow ?? 0;
  }
  hello(id) {
    this.wave.set(id, 1.4);
  }
  /** How steeply one has to look down to see this desk over the ones in front of it; 0 when there is none. */
  above(a) {
    let el = 0;
    for (const b of this.cast) {
      const gap = b.at.z - a.at.z,
        s = b.seat.s;
      if (b !== a && gap > 0.5 && Math.abs(b.at.x - a.at.x) < 2.9 * s) el = Math.max(el, Math.atan((2.4 * s - 0.4) / gap) + 0.06);
    }
    return el;
  }

  /** Does an animal sit between the eye and this place on the river? The desks themselves are never asked about. */
  covers(place, eye) {
    if (place.z > Math.min(...this.places.map((s) => s.z)) - 1.2) return false;
    const dx = place.x - eye.x,
      dy = place.y - eye.y,
      dz = place.z - eye.z,
      long = dx * dx + dy * dy + dz * dz;
    for (const a of this.cast) {
      if (a.leaving || !(a.up > 0.5) || a.bow > 0.5) continue;
      const s = a.seat.s,
        x = a.at.x - eye.x,
        y = 1.4 * s - eye.y,
        z = a.at.z - eye.z,
        k = (x * dx + y * dy + z * dz) / long;
      if (k > 0 && k < 1 && (x - dx * k) ** 2 + (y - dy * k) ** 2 + (z - dz * k) ** 2 < (0.85 * s) ** 2) return true;
    }
    return false;
  }

  /** On a phone the rows stand close behind each other: who sits right in front of the chosen agent folds down for as long as it is chosen. */
  #hides(a) {
    const { kit, layout } = this,
      chosen = layout.tall && kit.chosen ? (this.cast.get(kit.chosen) ?? this.cast.get(this.agentOf(kit.chosen))) : null;
    return Boolean(chosen) && a !== chosen && a.at.z > chosen.at.z + 0.5 && Math.abs(a.at.x - chosen.at.x) < 2 * a.seat.s;
  }
  agentOf(task) {
    return this.list.find((a) => `task:${a.task}` === task)?.id;
  }

  frame(dt, bits, foldAt) {
    const { kit } = this,
      quick = Math.sqrt(kit.pace),
      stay = kit.pace < FILM ? FAREWELL.usual : FAREWELL.film;
    if (this.level && this.list.length < seatsFor(0, this.layout.tall, this.level - 1).seats.length) this.calm += dt;
    else this.calm = 0;
    if (this.calm > CALM) this.#seatAll(0);
    // a seat is busy as long as somebody else has not folded away from it
    const busy = new Set(this.leaving.map((l) => l.seat));
    for (const a of this.cast) if (a.leaving || a.seat !== this.seats.get(a.id)) busy.add(a.seat);
    this.cast.frame(dt, kit.pace);
    for (const a of this.cast) {
      const seat = this.seats.get(a.id);
      if (!a.leaving && seat !== a.seat) {
        a.down = kit.still ? 1 : (a.down ?? 0) + dt * 3.5 * quick;
        if (a.down >= 1) {
          this.#sit(a, seat);
          a.up = 0;
        }
      }
      a.size ??= a.seat.s;
      if (kit.still) a.up = 1;
      else if (a.up === undefined) a.up = a.show > 0.99 ? 1 : 0;
      else if (a.up || !busy.has(a.seat)) a.up = Math.min(1, a.up + dt * 1.1 * kit.pace);
      // another trade: the old animal folds down and the new one pops up at the same desk
      const change = a.trip ? 1 - Math.sin(Math.min(1, a.trip.k) * Math.PI) : 1,
        late = a.trip && a.trip.k < 0.5,
        down = 1 - smooth(a.down ?? 0);
      if (!late) a.trade = trade(a.data);
      a.bow = kit.near(a.bow ?? 0, this.#hides(a) ? 1 : 0, 6, dt);
      const pop = kit.spring(a.up) * change * down * (1 - a.bow) * (a.leaving ? a.show : 1);
      puppet(this, bits, a, dt, { pop, fold: foldAt(a.at.x) });
    }
    this.leaving = this.leaving.filter((l) => {
      l.t += dt / stay;
      const out = 1 - smooth(l.t, 0.62, 1),
        small = stay < 1 ? 0.6 : 1; // the ticks of the replay come many at a time
      l.trade ??= trade(l.data);
      puppet(this, bits, l, dt, { pop: out, fold: foldAt(l.at.x), jump: stay < 1 ? 0 : Math.abs(Math.sin(Math.min(1, l.t * 3.3) * Math.PI)) * 0.4 });
      const k = l.size * small * 1.05 * kit.spring(l.t * 3.9) * out;
      if (!l.data.stopped) bits.put('tick', M.makeScale(k, k, k).setPosition(l.at.x + 0.1, 3.1 * l.size, l.at.z + 0.5));
      return l.t < 1;
    });
  }

  /**
   * The agents as things of the stage. The place is that of the desk, so that a label does not dance with its animal; the label of one
   * that stopped behind others belongs over its head, because below it sits somebody else.
   */
  things(out) {
    const front = frontRow(this.places);
    for (const a of this.cast)
      if (!a.leaving) {
        const s = a.seat.s,
          t = (a.thing ??= { id: a.id, at: new THREE.Vector3(), head: new THREE.Vector3(), edge: new THREE.Vector3() }),
          behind = Boolean(a.data.stopped) && !front.includes(a.seat),
          side = behind ? 'above' : this.#free(a.seat);
        t.at.set(a.at.x, 1.0 * s, a.at.z + 0.5);
        t.head.set(a.at.x, 2.6 * s, a.at.z + 0.15);
        t.edge.set(a.at.x + (side === 'left' ? -1.5 : 1.5) * s, 0.9 * s, a.at.z + 0.5);
        t.anchor = behind ? t.head : side === 'left' || side === 'right' ? t.edge : undefined;
        t.side = side ?? 'below';
        t.label = side ? undefined : false; // among the others there is no room: its name would lie on the desk of a neighbour
        t.size = 1.1 * s;
        t.hidden = a.bow > 0.5; // who is folded down cannot be seen, pointed at or named
        out.push(t);
      }
  }
  /** On which side of a desk nobody sits: before it, or beside it at the end of a row; null in the middle of the others. */
  #free(seat) {
    let before = true,
      left = true,
      right = true;
    for (const { seat: o } of this.cast) {
      if (o === seat) continue;
      if (o.z > seat.z + 0.1 && Math.abs(o.x - seat.x) < 3 * seat.s) before = false;
      if (Math.abs(o.z - seat.z) < 0.1) o.x < seat.x ? (left = false) : (right = false);
    }
    return before ? 'below' : left ? 'left' : right ? 'right' : null;
  }
}
