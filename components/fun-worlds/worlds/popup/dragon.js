// dragon.js: the landing is a paper dragon that carries the tasks. Every scale is one test file: it lies white side up until its file has
// passed and is then turned over. Nothing lands: it sleeps. A test fails: it hangs its head, and one scale stands up red. Its place on the
// body says nothing, the records do not hold it. When a leaf of the book turns, it flies over it (flight.js) and lies down on the open page.
import * as THREE from 'three';
import { clamp, mix } from '../../stage/kit/ease.js';
import { ACROSS, Coat, MOST, tone } from './dragon-coat.js';
import { Flight } from './flight.js';
import { BACK, REST, curled, lineThrough, placed, seatOf } from './lines.js';
import { nestOf } from './places.js';

// where a failed file shows: where the body is seen from the front, the hanging head does not cover it and nobody rides
const WOUND = { wide: 0.47, tall: 0.6 };
const N = 150,
  SPOTS = 24,
  UNKNOWN = 900, // scales while nobody knows how many test files there are
  HOP = 1.5, // seconds of a small jump
  MOODS = ['sleep', 'show', 'hurt', 'joy'];
const C = new THREE.Color(),
  M = new THREE.Matrix4(),
  Q = new THREE.Quaternion(),
  S = new THREE.Vector3(),
  HERE = new THREE.Vector3();

export class Dragon {
  #dirty = true;
  #blink = 3;
  #skip = 0;

  constructor(kit, material, layout) {
    const { tall } = layout,
      list = () => new Float32Array(N * 3);
    Object.assign(this, { kit, tall, R: tall ? 0.72 : 0.78, egg: false, landing: false, known: false, red: new Set(), riders: 0 });
    Object.assign(this, { total: UNKNOWN, target: 0, shown: 0, count: 0, sneeze: 0, wobble: 0, hop: 0, t: 0 });
    // where it lies: beside the river, and smaller on the page of a day
    const awake = lineThrough(REST[tall ? 'tall' : 'wide'], N),
      asleep = lineThrough(curled(tall), N),
      nest = nestOf(layout),
      lie = ({ at, long }, size) => ({ at: size === 1 ? at : placed(at, nest, tall), long: long * size });
    this.lines = Object.fromEntries([1, nest.size].map((size, i) => [i ? 'day' : 'now', { awake: lie(awake, size), asleep: lie(asleep, size), size }]));
    this.place = 'now';
    this.flight = new Flight(N, layout, this.R);
    this.proud = false; // it flies a round of honour
    this.curl = 1; // how far it lies curled up
    this.size = 1;
    this.sizes = [1, 1];
    this.length = this.lines.now.asleep.long;
    this.base = list(); // the line of its body without its breath
    this.P = list();
    this.T = list();
    this.U = list();
    this.B = list();
    this.now = { sleep: 1, show: 1, hurt: 0, big: 1, joy: 0 };
    this.goal = { ...this.now };
    this.wound = new THREE.Vector3();
    this.along = Array.from({ length: SPOTS + 2 }, () => new THREE.Vector3()); // its line from the nose to the tip of the tail, for pointing
    this.sore = 1 + Math.round(WOUND[layout.tall ? 'tall' : 'wide'] * (SPOTS - 1)); // which of them is nearest to the wound
    this.coat = new Coat(kit, material, N);
    this.#lie();
    this.#line(1);
    this.#trace();
  }

  /** The landing of the state, or null; egg: nothing was ever finished here. */
  set(landing, egg, instant) {
    const failed = landing?.failed.length ?? 0,
      tests = landing?.tests;
    this.landing = Boolean(landing);
    this.egg = egg && !landing;
    this.known = Boolean(tests);
    this.untold = this.landing && !tests;
    const share = tests ? Math.min(1, MOST / tests.total) : 1; // more files than scales share them
    if (tests) this.total = Math.max(1, Math.round(tests.total * share));
    this.count = this.total;
    this.goal.sleep = landing ? 0 : 1;
    this.goal.hurt = failed ? 1 : 0;
    this.goal.show = this.egg ? 0 : 1;
    const bad = failed && Math.min(this.total, Math.ceil(failed * share)),
      places = this.#redPlaces(bad);
    if (places.length !== this.red.size || places.some((i) => !this.red.has(i))) {
      this.red = new Set(places);
      if (bad) this.coat.wear(this, 1); // so that the place of the wound is known before anybody shows it
    }
    this.target = tests ? Math.min(this.total - bad, Math.round(tests.done * share)) : 0;
    if (instant) {
      Object.assign(this.now, this.goal);
      this.shown = this.target;
      this.stand(this.place);
    } else if (this.flight.on && !this.proud && this.flight.asleep !== !landing) {
      this.flight.wake(this.#bed(), !landing, { P: this.base, length: this.length, wave: this.t });
      this.curl0 = this.curl;
    }
    this.#dirty = true;
  }
  /** The scales of n failed files: the first at the wound, the others around it, along the top of the back before its sides. */
  #redPlaces(n) {
    const out = [],
      rows = Math.max(40, Math.ceil(this.total / ACROSS)),
      last = Math.ceil(this.total / ACROSS) - 1,
      middle = Math.min(last, Math.round(((0.985 - WOUND[this.tall ? 'tall' : 'wide']) / 0.978) * rows)),
      near = Array.from({ length: last + 1 }, (_, r) => r).sort((a, b) => Math.abs(a - middle) - Math.abs(b - middle));
    for (const across of [
      [5, 8, 2, 6],
      [7, 4, 9, 3, 1, 10, 0],
    ])
      for (const odd of [0, 1])
        for (const r of near)
          for (const c of (r - middle) % 2 ? (odd ? across : []) : odd ? [] : across)
            if (out.length < n && r * ACROSS + c < this.total) out.push(r * ACROSS + c);
    return out;
  }
  play(what, quick) {
    if (this.kit.still) return;
    if (what === 'landed') {
      if (quick) this.hop = HOP;
      else this.#start({ leaf: this.flight.on ? this.flight.comes() : null, proud: true });
    } else if (what === 'sneeze') this.sneeze = 0.7;
    else if (what === 'wobble') this.wobble = 1.6;
  }

  // ----- from page to page -----
  /** A leaf that wants to turn asks how long it must wait until nobody lies in its way. */
  wait() {
    return this.goal.show ? 0.5 * (1 - this.flight.clear) : 0;
  }
  /** The leaf turns: it flies over it and lies down on the spread that is open then. */
  fly(turn) {
    this.place = turn.to === 'now' ? 'now' : 'day';
    if (this.goal.show) this.#start({ leaf: turn, proud: this.proud });
    else this.stand(turn.to);
  }
  /** Without a story: it lies there. */
  stand(to) {
    this.place = to === 'now' ? 'now' : 'day';
    this.flight.on = this.proud = false;
    this.curl = this.goal.sleep;
    this.hop = 0;
    this.#dirty = true;
  }
  #bed() {
    return this.lines[this.place][this.goal.sleep ? 'asleep' : 'awake'];
  }
  #start({ leaf, proud }) {
    const { at, long } = this.#bed();
    this.sizes = [this.size, this.lines[this.place].size];
    this.flight.begin({ P: this.base, long: this.length, to: at, toLong: long, leaf, asleep: this.goal.sleep > 0, proud, wave: this.t, curled: this.curl });
    this.proud = proud;
    this.curl0 = this.curl;
  }
  /** The middle of its body, wherever it is. */
  get middle() {
    return this.along[SPOTS >> 1];
  }
  /** Is it in the air, or on its way down? */
  get aloft() {
    return this.flight.on && this.flight.s < this.flight.lies;
  }
  /** How much of it flies: 0 it lies there, 1 nothing touches the paper. */
  get high() {
    return this.flight.clear * this.now.show;
  }

  // ----- its body -----
  /** A place on its back, k from 0 at the head to 1 at the tail. */
  at(k, out, lift = 0) {
    const i = Math.round(clamp(k) * (N - 1)) * 3,
      { P, U } = this;
    out.x = P[i] + U[i] * lift;
    out.y = P[i + 1] + U[i + 1] * lift;
    out.z = P[i + 2] + U[i + 2] * lift;
    return out;
  }
  seat(i) {
    return seatOf(i, this.riders, this.tall);
  }
  /** How big a rider is: smaller on the page of a day, and where many share the back: in its hollows they come nearer to each other than along it. */
  get riderSize() {
    return Math.min(0.92 * (0.3 + 0.7 * this.size), (0.82 * BACK.share * this.length) / Math.max(1, this.riders));
  }
  rider(i, out) {
    const k = this.seat(i);
    return this.at(k, out, this.radius(k));
  }
  /** How rider i sits while it flies: looking ahead and tilted as its back is. out: how it sits while the dragon lies. */
  tilt(rider, out) {
    const { T, U, B, flight } = this,
      n = Math.round(clamp(this.seat(rider)) * (N - 1)),
      i = n * 3;
    if (!flight.on) return out;
    Q.setFromRotationMatrix(M.set(-T[i], U[i], -B[i], 0, -T[i + 1], U[i + 1], -B[i + 1], 0, -T[i + 2], U[i + 2], -B[i + 2], 0, 0, 0, 0, 1));
    return out.slerp(Q, flight.air[n]);
  }
  radius(k) {
    const { R, size, now } = this;
    return R * size * now.big * (k < 0.12 ? 0.5 + 0.5 * Math.sin((k / 0.12) * 1.57) : k > 0.55 ? 1 - ((k - 0.55) / 0.45) ** 1.6 * 0.72 : 1);
  }

  /** book: the leaf in the air, and how far everything has unfolded at the first sight. */
  frame(dt, bits, book) {
    const { now, goal, kit, flight } = this,
      still = kit.still,
      fold = book.turn ? 1 : clamp(book.opening(4), 0, 1.1),
      e = still ? 1 : 1 - Math.exp(-dt * 2.2 * kit.pace);
    if (!still) this.t += dt;
    goal.joy = this.proud && flight.s < flight.lies ? 1 : 0;
    for (const k of MOODS) now[k] += ((k === 'sleep' && goal.joy ? 0 : goal[k]) - now[k]) * e;
    // the scales turn over one by one; when many files have passed at once they hurry
    const end = (goal.joy || this.hop > 0.3) && !this.landing ? this.count : this.target,
      gap = end - this.shown,
      step = dt * Math.max(14, Math.abs(gap) * 2.4 * kit.pace);
    this.shown = still || Math.abs(gap) <= step ? end : this.shown + Math.sign(gap) * step;
    const big = kit.marked('landing') || kit.marked('station:landing') ? 1.07 : 1;
    if (Math.abs(now.big - big) > 0.002) {
      now.big = still ? big : kit.near(now.big, big, 7, dt);
      this.#dirty = true;
    }
    this.sneeze = Math.max(0, this.sneeze - dt);
    this.wobble = Math.max(0, this.wobble - dt);
    this.hop = Math.max(0, this.hop - dt);
    this.#blink -= dt;
    if (this.#blink < -0.13) this.#blink = 2.5 + kit.random() * 4;
    // asleep it breathes so slowly that every third picture is enough
    const moves = flight.on || this.hop > 0 || gap !== 0 || this.sneeze > 0 || fold < 0.999 || this.lastFold < 0.999,
      calm = now.sleep > 0.98 && this.curl > 0.98 && !moves && !this.#dirty;
    if (flight.on) this.#fly(dt * book.haste, book);
    else this.#lie(e);
    if (!calm || this.#skip++ % 3 === 0) {
      this.#line(fold);
      this.#trace();
      this.coat.wear(this, 0.12 + 0.88 * fold);
      this.#dirty = false;
    }
    this.lastFold = fold;
    this.#pieces(bits, fold, book.fold(0.01));
    this.#shine(fold);
  }
  #lie(e = 1) {
    const { base, curl, place } = this,
      { awake, asleep, size } = this.lines[place];
    if (Math.abs(this.goal.sleep - curl) > 1e-3) this.curl += (this.goal.sleep - curl) * e;
    else this.curl = this.goal.sleep;
    for (let i = 0; i < N * 3; i++) base[i] = mix(awake.at[i], asleep.at[i], this.curl);
    this.length = mix(awake.long, asleep.long, this.curl);
    this.size = size;
  }
  #fly(dt, book) {
    const { flight, sizes, curl0 } = this,
      down = flight.s < flight.lies - 0.1;
    flight.go(dt, this.base, this.t, book.share > 0 && book.share < 1 ? book.line : null, book.share);
    this.size = mix(sizes[0], sizes[1], flight.grown);
    this.length = mix(flight.long0, flight.long1, flight.grown);
    this.curl = mix(curl0, flight.asleep ? 1 : 0, flight.grown);
    if (down && flight.s >= flight.lies - 0.1) this.touches?.();
    if (!flight.on) this.proud = false;
  }

  /** The line of the body with its head and its tuft. */
  #trace() {
    const { along, P, T, size } = this,
      tip = (out, i, far) => out.set(P[i] + T[i] * far, P[i + 1] + T[i + 1] * far, P[i + 2] + T[i + 2] * far);
    tip(along[0], 0, -2 * size);
    for (let i = 0; i < SPOTS; i++) this.at(i / (SPOTS - 1), along[i + 1]);
    tip(along[SPOTS + 1], (N - 1) * 3, 1.5 * size);
  }
  /** Does the body stand between the eye and this place? While it flies nothing is counted as hidden: it is gone in a moment. */
  covers(place, eye) {
    if (this.aloft || this.now.show < 0.5) return false;
    const dx = place.x - eye.x,
      dy = place.y - eye.y,
      dz = place.z - eye.z,
      long = dx * dx + dy * dy + dz * dz;
    return this.along.some((p, i) => {
      const x = p.x - eye.x,
        y = p.y - eye.y,
        z = p.z - eye.z,
        k = (x * dx + y * dy + z * dz) / long,
        r = i < 2 ? 0.95 * this.size : this.radius((i - 1) / SPOTS);
      return k > 0 && k < 1 && (x - dx * k) ** 2 + (y - dy * k) ** 2 + (z - dz * k) ** 2 < r * r;
    });
  }

  /** Where each ring of the body is, and its three axes: T along, U out of the back, B to the side. */
  #line(fold) {
    const { P, T, U, B, base, curl, size, flight, now, t } = this,
      still = 1 - now.hurt * 0.85,
      amp = (0.13 * (1 - curl) + 0.035 * curl) * still * size,
      high = Math.max(0.02, now.show * fold),
      hop = this.hop > 0 ? Math.sin((1 - this.hop / HOP) * Math.PI) * 1.2 : 0;
    for (let i = 0; i < N; i++) {
      const j = i * 3,
        up = flight.on ? flight.air[i] : 0,
        breath = amp * (1 - up),
        bow = now.hurt * Math.max(0, 1 - (i / N) * 9) * size * (1 - up * 0.4);
      P[j] = base[j];
      P[j + 1] = 0.05 * (1 - up) + (base[j + 1] + Math.sin(t * 1.15 - i * 0.13) * breath - bow * 1.05 + hop * (1 + 0.3 * Math.sin(i * 0.12))) * high;
      P[j + 2] = base[j + 2] + Math.cos(t * 0.8 - i * 0.1) * breath * 0.7 + bow * 0.5;
    }
    for (let i = 0; i < N; i++) {
      const j = i * 3,
        n = Math.min(N - 1, i + 1) * 3,
        p = Math.max(0, i - 1) * 3,
        x = P[n] - P[p],
        y = P[n + 1] - P[p + 1],
        z = P[n + 2] - P[p + 2],
        l = Math.hypot(x, y, z) || 1;
      T[j] = x / l;
      T[j + 1] = y / l;
      T[j + 2] = z / l;
    }
    let ux = 0,
      uy = 1,
      uz = 0;
    for (let i = 0; i < N; i++) {
      const j = i * 3,
        x = T[j],
        y = T[j + 1],
        z = T[j + 2],
        a = Math.max(0, i - 4) * 3,
        b = Math.min(N - 1, i + 4) * 3,
        lean = flight.on ? flight.air[i] * 0.32 : 0; // in the air it leans into its curves
      uy += 0.16 * (1 - Math.abs(y)) * (uy < 0 ? 2 : 1);
      uz += 0.035;
      ux += (T[b] - T[a]) * lean;
      uy += (T[b + 1] - T[a + 1]) * lean * 0.3;
      uz += (T[b + 2] - T[a + 2]) * lean;
      const d = ux * x + uy * y + uz * z;
      ux -= x * d;
      uy -= y * d;
      uz -= z * d;
      const l = Math.hypot(ux, uy, uz) || 1;
      ux /= l;
      uy /= l;
      uz /= l;
      U[j] = ux;
      U[j + 1] = uy;
      U[j + 2] = uz;
      B[j] = y * uz - z * uy;
      B[j + 1] = z * ux - x * uz;
      B[j + 2] = x * uy - y * ux;
    }
  }

  /**
   * The matrix of a piece on ring i, turned by `pitch` around the axis across the body; the answer is used again. lift: so far out of its back; flat: how
   * wide it is; drop: so far along its own upward axis.
   */
  #on(i, pitch, size, lift, flat, drop) {
    const { P, T, U, B } = this,
      e = M.elements,
      c = Math.cos(pitch),
      s = Math.sin(pitch);
    for (let v = 0, j = i * 3; v < 3; v++, j++) {
      const up = U[j] * c + T[j] * s;
      e[v] = (U[j] * s - T[j] * c) * size;
      e[4 + v] = up * size;
      e[8 + v] = -B[j] * size * flat;
      e[12 + v] = P[j] + U[j] * lift + up * drop;
    }
    e[3] = e[7] = e[11] = 0;
    e[13] = Math.max(0.1, e[13]);
    e[15] = 1;
    return M;
  }
  #pieces(bits, fold, page) {
    const { now, t, flight } = this,
      flat = 0.12 + 0.88 * fold,
      size = (this.tall ? 1.25 : 1.3) * now.show * this.size;
    if (now.show > 0.02) {
      const air = flight.on ? flight.air[0] : 0,
        achoo = this.sneeze > 0 ? Math.sin(this.sneeze * 9) * 0.35 : 0,
        nod = Math.sin(t * 0.9) * 0.05 * (1 - now.sleep) - now.hurt * 0.25 + achoo + Math.sin(t * 3.1) * 0.07 * air,
        open = 0.1 + now.joy * 0.3 + (this.sneeze > 0 ? 0.35 : 0) + (1 - now.sleep) * 0.05 * (1 + Math.sin(t * 1.7));
      bits.put('dragon.head', this.#on(0, nod, size, 0, flat, -0.5 * size));
      bits.put(this.#eyes(), M);
      bits.put('dragon.jaw', this.#on(0, nod - open, size * 0.94, 0, flat, -0.42 * size));
      const wind = flight.on ? flight.air[N - 1] : 0,
        whole = now.show * this.size;
      bits.put('dragon.tail', this.#on(N - 1, Math.sin(t * 5.2) * 0.4 * wind, whole, 0, flat, 0));
      for (let i = 0; i < 26; i++) {
        const k = 0.05 + (i / 26) * 0.88,
          r = this.radius(k),
          flap = Math.sin(t * 8 - i * 0.8) * 0.3 * wind;
        bits.put('dragon.fin', this.#on(Math.round(k * (N - 1)), flap, (0.55 * this.size + r * 0.6) * now.show, r * fold, 1, 0));
      }
    }
    const egg = this.egg ? (1 - now.show) * clamp(page) : 0;
    if (egg < 0.01) return;
    const z = this.tall ? -3.9 : -2.6;
    bits.put(
      'egg',
      M.makeRotationZ(this.wobble * Math.sin(t * 14) * 0.14)
        .scale(S.setScalar(egg * 1.25))
        .setPosition(0, 0.16, z),
    );
    bits.put('nest', M.makeScale(egg * 1.3, egg * 1.3, 1).setPosition(0, 0, z));
  }
  /** Awake, asleep, or half open: who is woken for a flight sees little. */
  #eyes() {
    const { now, flight, sneeze } = this,
      sleepy = now.sleep > 0.6 && sneeze === 0;
    if ((this.#blink < 0 && !this.kit.still) || sneeze > 0.3) return 'dragon.shut';
    if (!sleepy) return 'dragon.awake';
    return flight.on && flight.s > 0.15 && flight.s < flight.ends - 0.35 ? 'dragon.half' : 'dragon.shut';
  }
  /** At night the scales that are turned shine like a paper lantern. */
  #shine(fold) {
    const { kit, now, size } = this,
      share = this.count ? this.shown / this.count : 0,
      on = now.show * fold * (kit.dark ? 0.34 : 0);
    if (on < 0.02 || share < 0.02) return;
    for (let i = 0; i < 14; i++) {
      const k = 0.97 - ((i + 0.5) / 14) * 0.95;
      this.at(k, HERE);
      HERE.z -= 0.9 * size;
      kit.lights.glow(HERE, 2.5 * size, tone(k, C), on * clamp((share - (i + 0.2) / 14) * 12));
    }
  }
}
