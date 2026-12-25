// crew.js: the agents, paper animals at their desks in front of the river. The animal is the trade, the tool is the step, and the tabs on
// the desk are the steps of the run. An animal moves as long as its agent shows signs of life, nods off when it has been quiet for long,
// and hangs its head when it has stopped. Desks never slide: one that gets another seat folds away and pops up there.
import * as THREE from 'three';
import { smooth } from '../../stage/kit/ease.js';
import { PINS, trade } from './animals.js';
import { MINT, RED } from './paper.js';
import { freeSeat, frontRow, seatAll, seatsFor } from './places.js';

const M = new THREE.Matrix4(),
  N = new THREE.Matrix4(),
  O = new THREE.Vector3(),
  Q = new THREE.Quaternion(),
  E = new THREE.Euler(),
  S = new THREE.Vector3(),
  C = new THREE.Color();
const DULL = new THREE.Color(0.5, 0.46, 0.56),
  FRESH = new THREE.Color(1, 1, 1),
  ASLEEP = new THREE.Color(0.8, 0.8, 0.92),
  DONE = new THREE.Color(MINT),
  STOP = new THREE.Color(RED),
  NEXT = new THREE.Color('#ddd3ea');
const coatOf = (animal, seed) => (animal === 'fox' ? ['fox', 'fox1', 'fox2'][Math.floor(seed * 3)] : animal);
const FAREWELL = { usual: 1.5, film: 0.42 }, // seconds a finished agent stays with its green tick
  CALM = 6, // seconds with seats to spare until the desks move together
  DROWSY = 10, // minutes without a sign of life until the lids sink
  SLEEP = 25, // and until the head lies on the desk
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
      this.#puppet(bits, a, dt, { pop, fold: foldAt(a.at.x) });
    }
    this.leaving = this.leaving.filter((l) => {
      l.t += dt / stay;
      const out = 1 - smooth(l.t, 0.62, 1),
        small = stay < 1 ? 0.6 : 1; // the ticks of the replay come many at a time
      l.trade ??= trade(l.data);
      this.#puppet(bits, l, dt, { pop: out, fold: foldAt(l.at.x), jump: stay < 1 ? 0 : Math.abs(Math.sin(Math.min(1, l.t * 3.3) * Math.PI)) * 0.4 });
      const k = l.size * small * 1.05 * kit.spring(l.t * 3.9) * out;
      bits.put('tick', M.makeScale(k, k, k).setPosition(l.at.x + 0.1, 3.1 * l.size, l.at.z + 0.5));
      return l.t < 1;
    });
  }

  /** 0 awake, 0.5 with sinking lids, 1 asleep: by the minutes since the last sign of life. */
  #tired(a, dt) {
    const { quietMinutes: quiet, stopped } = a.data,
      goal = stopped || quiet === null || quiet < DROWSY ? 0 : quiet < SLEEP ? 0.5 : 1;
    return (a.tired = a.tired === undefined || this.kit.still ? goal : this.kit.near(a.tired, goal, 2.5, dt));
  }

  #puppet(bits, a, dt, { pop, fold, jump = 0 }) {
    const { kit } = this,
      d = a.data,
      stopped = Boolean(d.stopped),
      up = pop * fold;
    if (up < 0.01) return;
    const { animal, tool } = a.trade,
      coat = coatOf(animal, a.seed),
      pins = PINS[animal],
      tired = this.#tired(a, dt),
      nap = smooth(tired, 0.5, 1);
    const life = stopped ? 0 : (d.life ?? 0) * (1 - nap),
      amp = kit.still ? 0 : life,
      s = a.size * (kit.marked(a.id) ? 1.07 : 1),
      { x, z } = a.at,
      colour = stopped ? DULL : C.copy(FRESH).lerp(ASLEEP, nap);
    a.T = (a.T ?? a.seed * 9) + dt * (0.35 + life * 0.65);
    const T = a.T;
    let hi = this.wave.get(a.id) ?? 0;
    if (hi > 0) {
      hi -= dt;
      this.wave.set(a.id, hi);
      hi = Math.sin(hi * 14) * 0.5;
    } else hi = 0;
    const high = jump + Math.max(0, hi) * 0.35;
    E.set(-(1 - up) * 1.5, 0, 0);
    N.compose(O.set(x, 0, z), Q.setFromEuler(E), S.set(s, s, s * kit.clamp(up, 0.04, 1)));
    const part = (kind, px, py, turn, lift = 0, wide = 1) => {
      M.makeRotationZ(turn).setPosition(px, py + lift + high, 0);
      if (wide !== 1) M.scale(S.set(wide, 1, 1));
      bits.put(kind, M.premultiply(N), colour);
    };
    // how far the head hangs: a little with sinking lids, down to the desk asleep or stopped
    const doze = stopped ? 0.2 : Math.min(tired, 0.5) * 0.12 + nap * (animal === 'heron' ? 0.1 : 0.2),
      breath = nap ? Math.sin(kit.t * 1.1 + a.seed * 9) * 0.02 : Math.sin(T * 2) * 0.018 * amp,
      writes = tool === 'nib' ? (Math.sin(T * 9) * 0.05 + Math.sin(T * 1.3) * 0.09) * amp : 0;
    const looks = tool === 'lens' ? Math.sin(T * 0.9) * 0.16 * amp : Math.sin(T * 0.7) * 0.06 * amp,
      beat = tool === 'stamp' ? Math.max(0, Math.sin(T * 2.2)) ** 3 * 0.32 : 0;
    const reach = {
        scissors: Math.sin(T * 2.3) * 0.14,
        lens: Math.sin(T * 0.9) * 0.3,
        needle: Math.sin(T * 3.1) * 0.32,
        stamp: beat,
        nib: 0,
      }[tool],
      arm = reach * amp + hi * 1.4 - doze * 1.5;
    part(`${coat}.tail`, pins.tail[0], pins.tail[1] + 0.1, Math.sin(T * 1.6) * 0.16 * pins.sway * amp);
    part(`${coat}.body`, 0, 0.1, 0, breath);
    const head = [pins.head[0], pins.head[1] + 0.1 - doze * 1.1, looks + writes - doze * (animal === 'heron' ? 0.5 : 0.9), breath * 1.6];
    part(`${coat}.head`, ...head);
    if (tired > 0.25) part(`${coat}.${tired > 0.75 ? 'shut' : 'half'}`, ...head);
    part(`${coat}.arm`, pins.arm[0], pins.arm[1] + 0.1, arm);
    const hx = pins.arm[0] + Math.cos(arm - 0.35) * 0.5,
      hy = pins.arm[1] + 0.1 + Math.sin(arm - 0.35) * 0.5;
    if (tool === 'scissors') part(tool, hx, hy + 0.08, -0.5 + arm * 0.6, 0, 0.55 + (0.6 * Math.abs(Math.sin(T * 4.2)) - 0.4) * amp + 0.4);
    else if (tool === 'lens') part(tool, hx, hy + 0.25, -0.35 + arm * 0.5);
    else if (tool === 'needle') part(tool, hx, hy + 0.1, -0.45 + arm);
    else if (tool === 'stamp') part(tool, hx, hy + 0.12 + beat * 0.5, 0.05);
    if (nap > 0.05) this.#snore(bits, x, z, s * nap * up);
    this.#desk(bits, a, x, z, s, up);
    if (stopped) this.#stopped(bits, a, x, z, s, up);
  }
  /** Three paper Z over a sleeper. They rise and sway a little and stand still in reduced motion. */
  #snore(bits, x, z, s) {
    for (let i = 0; i < 3; i++) {
      const sway = Math.sin(this.kit.t * 0.9 - i * 0.8) * 0.06,
        k = s * (0.75 + i * 0.32);
      M.makeRotationZ(-0.16 + sway * 1.5)
        .scale(S.set(k, k, k))
        .setPosition(x + (0.62 + i * 0.34 + sway) * s, (2.05 + i * 0.42) * s, z + 0.1);
      bits.put('zed', M);
    }
  }
  /** The desk and on its front one tab for each step: mint is done, the tall one is now, pale is still to come. In the past the steps are not known. */
  #desk(bits, a, x, z, s, up) {
    const { kit } = this,
      d = a.data,
      n = d.steps.length,
      at = (px, py, pz, w, h) => {
        E.set(-0.36, 0, 0);
        return M.compose(O.set(x + px * s, py * s * up, z + pz * s), Q.setFromEuler(E), S.set(w * s, h * s * up, s));
      };
    M.makeScale(s, s * up, s).setPosition(x, 0, z);
    bits.put('bench', M);
    C.copy(d.stopped ? kit.ink.red : kit.ink.kind(d.kind)).lerp(FRESH, 0.12);
    if (!n || d.step === null) {
      bits.put('tab', at(0, 0.24, 1.32, 2.4, 0.13), C);
      return;
    }
    const w = 2.5 / n;
    for (let i = 0; i < n; i++)
      bits.put(
        'tab',
        at((i - (n - 1) / 2) * w, 0.14, 1.36, w - 0.07, i === d.step ? 0.46 : 0.24),
        i === d.step ? C : i < d.step ? DONE : NEXT,
      );
  }
  #stopped(bits, a, x, z, s, up) {
    const { kit } = this;
    a.flag = kit.still ? 1 : Math.min(1, (a.flag ?? 0) + kit.dt * 1.8 * kit.pace);
    const k = s * kit.spring(a.flag) * up * 1.06;
    M.makeRotationY(Math.sin(kit.t * 3.1) * 0.1)
      .scale(S.set(k, k, k))
      .setPosition(x - 1.3 * s, 0.05, z + 0.15);
    bits.put('flag', M);
    O.set(x - 0.9 * s, 2.2 * s, z);
    const top = (this.top ??= new THREE.Vector3());
    top.set(O.x - 0.36 * s, O.y + 4.5, O.z);
    kit.lights.glow(O, 2.6 * s, STOP, 0.85 * up, 'call');
    kit.lights.beam(O, top, 0.14, 0.03, STOP, 0.75 * up, 'pillar');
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
