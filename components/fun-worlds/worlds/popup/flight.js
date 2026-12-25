// flight.js: the flight of the dragon from the place where it lies to the place where it will lie, over a page that turns meanwhile. Pure:
// numbers in, numbers out, so that its rules can be tested without a picture. It flies like a snake swims: the whole body goes the way of the
// head. How high each part of it is, the moment says: the head rises first, over the leaf it is above everything that the leaf does and will do
// in the next moments, and only when the leaf lies flat does it come down. A turn that comes while it flies goes on from where it is.
import { clamp, mix, smooth } from '../../stage/kit/ease.js';
import { PIECES, leafLine, leafShare, leafTop } from './leaf.js';
import { curled, evenly, soften } from './lines.js';
import { wayOn } from './round.js';

const STEP = 0.3, // between two points of its way
  AHEAD = 1.15, // so many seconds before the leaf comes it begins to make room for it
  AFTER = 0.95, // and so many after it has passed it may come down again
  CELLS = 72, // columns over the width of the book in which the height of the leaf is known
  CLEAR = 3.6, // over the trees of a day and the animals
  LOOKS = 4,
  HOLDS = 16,
  REACH = 5, // so many points before and after each one say how tightly the body bends there: in the air they stay apart …
  APART = 0.65, // … by this part of the body between them
  FAST = 30, // no part of it takes more than this speed along into a new flight …
  CARRY = 0.5, // … and it is gone after so many seconds
  RING = 6.6, // so far around goes the ring to which a curl opens …
  GROWS = 0.35, // … so much wider is it at the tail …
  SKEW = 2.3, // … and so far is it turned
  TIMES = 64; // moments of a turn that are looked at beforehand
const glide = (x) => {
  const k = clamp(x);
  return k * k * k * (k * (k * 6 - 15) + 10);
};
/**
 * wide and tall: how high it flies over the leaf and at the end of its round, the gates of its way, how wide its curves are, its speed.
 * near: where the body is on the map while it rises. sight: over this height only what is near enough can be seen, and how much nearer it must be for
 * each unit that it is higher.
 * uncurls: the gate for who lay curled up: first straight to the left, so that the body is laid out before the leaf stands under it. When the leaf goes
 * back to a day, the way from there keeps near the rear edge, or the tail would sweep over the first trees; otherwise there is room for a wider curve.
 * proud: the gates of a round of honour, how wide its curves are, how high it flies there, and its speed.
 */
const SKY = {
  wide: {
    top: 9.5,
    low: 4.2,
    near: 4.4,
    sight: [9.6, 1.6],
    choices: [[[0, 6]], [[-2.5, 6]], [[2.5, 6]], []],
    uncurls: { back: [-7, -5, Math.PI / 4], on: [-8, 2, Math.PI / 2] },
    radii: [3.4, 4, 4.7, 5.4],
    room: [-11.4, 11.8, -8, 7.2],
    speed: 14,
    proud: { high: 6.6, radii: [5], choices: [[-5.6, 4.6], [-5.6, -5.4, 0], [5.6, -5.4, 0], [5.6, 4.6], [-5.6, 4.6], [-5.6, -5.4, 0]], speed: 15 },
  },
  tall: {
    top: 7,
    low: 4,
    near: 1.5,
    sight: [11.5, 1.2],
    choices: [[[0, 5]], [[-1.5, 4.5]], [[1.5, 5]], []],
    uncurls: { back: [-4.8, -6, Math.PI / 4], on: [-4.8, -2, Math.PI / 2] },
    radii: [2.6, 3, 3.5, 4],
    room: [-6.3, 6.4, -9.8, 8.4],
    speed: 11,
    proud: { high: 6, radii: [4.4], choices: [[-1.4, 5], [-1.4, -4, 0], [1.4, -4, 0], [1.4, 5], [-1.4, 5], [-1.4, -4, 0]], speed: 12 },
  },
};

export class Flight {
  /** n: points of the body; layout: the shape of the book; thick: how thick the body is at its thickest. */
  constructor(n, { W, tall }, thick) {
    Object.assign(this, { n, W, thick, sky: SKY[tall ? 'tall' : 'wide'], on: false, s: 0, leaf: null, asleep: true, proud: false });
    const list = (k) => new Float32Array(k);
    this.from = list(n * 3); // where the body was when this flight began
    this.to = list(n * 3); // where it will lie
    this.off = list(n * 3); // what is left of the old movement: its place …
    this.run = list(n * 3); // … and its speed
    this.air = list(n); // 0 where the body lies, 1 where it flies
    this.air0 = list(n);
    this.rose = list(n); // 0 where the body has not left the paper yet, 1 where it has
    this.nearer = list(n); // how much nearer to the reader it comes than its way, to stay in the picture
    this.tight = list(n); // how much closer two points are on the map than along the body
    this.track = list(0);
    this.count = 0;
    this.line = list((PIECES + 1) * 3);
    this.floor = list(CELLS + 1); // below this height it does not want to be, in this picture, for the leaf that comes …
    this.least = list(CELLS + 1); // … and never is, for the leaf that is there
    this.ahead = list(TIMES * (CELLS + 1)); // what the leaf will need there at each moment of its turn
    this.point = [0, 0, 0]; // x, y, z
  }

  /**
   * A new flight. P: the body now, long: its length; to, toLong: the line on which it will lie; leaf: the turn that it flies over, in its own seconds
   * from now, or null; asleep: it touches the paper first and then curls up; proud: a round of honour over the whole book; wave: the clock of its waves;
   * curled: how far it lies curled up now.
   */
  begin({ P, long, to, toLong, leaf = null, asleep = false, proud = false, wave = 0, curled = 0 }) {
    const { n, from, off, run, air, air0 } = this,
      now = this.on ? this.#speeds(wave) : null;
    from.set(P);
    this.to.set(to);
    for (let i = 0; i < n; i++) air0[i] = this.on ? air[i] : 0;
    Object.assign(this, { long0: long, long1: toLong, leaf: leaf && { ...leaf }, asleep, proud, s: 0, on: true });
    this.#way(now?.head ?? 0, now ? 0 : curled);
    if (leaf) this.#lookAhead();
    off.fill(0);
    run.fill(0);
    // the new way passes near the place where it is now; the rest of the way there, and the old speed, die away softly
    const a = new Float32Array(n * 3),
      b = new Float32Array(n * 3);
    this.at(0, a, wave);
    this.at(0.02, b, wave + 0.02);
    for (let i = 0; i < n * 3; i++) {
      off[i] = from[i] - a[i];
      run[i] = clamp((now ? now.each[i] : 0) - (b[i] - a[i]) / 0.02, -FAST, FAST);
    }
    if (now) even(run, 40, 3);
    this.at(0, a, wave);
  }
  /** A landing begins or ends while it flies: it will lie down in the other way, if there is still time to change. */
  wake({ at, long }, asleep, { P, length, wave }) {
    if (this.lies - this.s < 1.5) return;
    this.begin({ P, long: length, to: at, toLong: long, leaf: this.leaf && this.comes(), asleep, proud: this.proud, wave });
  }
  /** The leaf over which it flies, in the seconds from now. */
  comes() {
    const { leaf, s } = this;
    return leaf && { ...leaf, rise: leaf.rise - s, flat: leaf.flat - s };
  }
  /** How much of it is out of the way of a leaf: 0 it lies on the page, 1 all of it is high. */
  get clear() {
    let sum = 0;
    if (this.on) for (let i = 0; i < this.n; i++) sum += this.air[i];
    return sum / this.n;
  }
  /** One step on: the body into out. */
  go(dt, out, wave, line, share) {
    this.s += dt;
    if (this.s < this.ends) this.at(this.s, out, wave, line, share);
    else {
      out.set(this.to);
      this.air.fill(0);
      this.on = false;
    }
  }
  /** How fast the head and each point are at this moment. */
  #speeds(wave) {
    const { n, s } = this,
      was = new Float32Array(n * 3),
      each = new Float32Array(n * 3),
      before = Math.max(0, s - 0.02);
    this.at(before, was, wave - 0.02);
    const head = (this.#flown(s) - this.#flown(before)) / 0.02;
    this.at(s, each, wave);
    for (let i = 0; i < n * 3; i++) each[i] = s > 0.02 ? (each[i] - was[i]) / 0.02 : 0;
    return { each, head };
  }

  // ----- the way -----
  /** Its own line, from the tail to the head, then the round, then the line on which it will lie: one track, evenly divided and soft. */
  #way(speed, curled) {
    const { n, to, sky, proud, leaf, asleep } = this,
      from = curled ? opened(this.from, this.long0, curled) : this.from,
      heading = (P, a, b) => Math.atan2(P[a * 3 + 2] - P[b * 3 + 2], P[a * 3] - P[b * 3]),
      start = { x: from[0], z: from[2], dir: heading(from, 0, 14) },
      end = { x: to[n * 3 - 3], z: to[n * 3 - 1], dir: heading(to, n - 26, n - 1) },
      gate = ([x, z, dir = Math.PI]) => ({ x, z, dir }),
      down = asleep ? [1.9, 1.3] : [2.2, 0.4]; // seconds from the leaf that lies to the touch, and to its rest
    const times = (flat) => Object.assign(this, { sinks: flat, lies: flat + down[0], ends: flat + down[0] + down[1] });
    times(leaf ? Math.max(leaf.flat, -0.6) : 0);
    const wish = Math.max(12, sky.speed * (this.ends - 1.4) - this.long1),
      left = [...sky.uncurls[leaf?.back ? 'back' : 'on']],
      choices = (proud ? [sky.proud.choices] : curled > 0.5 ? [[left]] : sky.choices).map((c) => c.map(gate)),
      way = wayOn(start, end, { choices, radii: proud ? sky.proud.radii : sky.radii, wish, room: sky.room, step: STEP });
    const raw = [],
      m = way.points.length / 2,
      put = (P, i) => raw.push(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]);
    for (let i = n - 1; i >= 0; i--) put(from, i);
    for (let i = 0; i < m; i++) raw.push(way.points[i * 2], mix(from[1], to[n * 3 - 2], smooth((i + 0.5) / m)), way.points[i * 2 + 1]);
    for (let i = n - 1; i >= 0; i--) put(to, i);
    // its own lines keep their curves; where they meet the round everything becomes soft
    const even = evenly(raw, STEP, [n - 1, n + m]),
      [first, last] = even.marks;
    soften(even.at, 34, (i) => 1 - smooth(Math.max(first - i * STEP, i * STEP - last), 1, 5));
    const { at, long, marks } = evenly(even.at, STEP, [first / STEP, last / STEP]);
    Object.assign(this, { track: Float32Array.from(at), count: at.length / 3, way, start: marks[0], nest: marks[1], total: long });
    this.peak = this.start + way.gate;
    let middle = 0;
    for (let i = 0; i < n; i++) middle += from[i * 3 + 2] / n;
    this.comesNear = proud ? 0 : Math.max(0, sky.near - middle);
    // the speed: it goes on from what it has, flies evenly and glides out
    this.fast0 = speed;
    this.whole = this.total - this.start;
    if (!leaf || proud) times(Math.max(this.sinks, this.whole / (proud ? sky.proud.speed : sky.speed) + 1.5 - down[0] - down[1]));
    this.speeding = Math.min(1.1, this.ends * 0.34);
    this.slowing = Math.min(2, this.ends * 0.46);
    this.fast = (this.whole - (speed * this.speeding) / 2) / (this.ends - this.speeding / 2 - this.slowing / 2);
  }
  /** How far the head has come on the track after s seconds. */
  #flown(s) {
    const { ends, speeding: a, slowing: b, fast, fast0, start, total } = this,
      t = clamp(s, 0, ends),
      ramp = (x) => x * x * x - (x * x * x * x) / 2,
      up = Math.min(1, t / a),
      out = Math.max(0, (t - (ends - b)) / b);
    const flown = fast0 * t + (fast - fast0) * (a * ramp(up) + Math.max(0, t - a)) - fast * (out * b - b * (0.5 - ramp(1 - out)));
    return Math.min(total, start + flown);
  }

  // ----- the leaf -----
  /** For each moment of the turn and each column: how high it must be there. */
  #lookAhead() {
    const { leaf, ahead, line, W, thick } = this;
    for (let j = 0; j < TIMES; j++) {
      const s = mix(leaf.rise, leaf.flat, (j + 0.5) / TIMES),
        share = leafShare(leaf, s);
      leafLine(share, leaf.back, leaf.back ? -1 : 1, W, line);
      for (let c = 0; c <= CELLS; c++) ahead[j * (CELLS + 1) + c] = leafTop(line, this.#column(c)) + roomOver(share, thick + 0.9);
    }
  }
  #column(c) {
    return (c / CELLS - 0.5) * 2 * (this.W + 2);
  }
  /** What the leaf needs now, in the next moments and, dying away, what it needed a moment ago. */
  #raise(s, line, share) {
    const { floor, least, ahead, leaf, thick } = this;
    floor.fill(0);
    least.fill(0);
    if (line) for (let c = 0; c <= CELLS; c++) least[c] = leafTop(line, this.#column(c)) + roomOver(share, thick + 0.35);
    if (!leaf || s < leaf.rise - AHEAD || s > leaf.flat + AFTER) return;
    for (let j = 0; j < TIMES; j++) {
      const away = mix(leaf.rise, leaf.flat, (j + 0.5) / TIMES) - s,
        near = away < 0 ? 1 - smooth(-away, 0, AFTER) : 1 - smooth(away, 0.05, AHEAD);
      if (near > 0) for (let c = 0; c <= CELLS; c++) floor[c] = Math.max(floor[c], near * ahead[j * (CELLS + 1) + c]);
    }
    // between two of the moments it looked at there is a dent: the middle of the neighbours fills it
    for (let turn = 0; turn < 4; turn++)
      for (let c = 1, last = floor[0]; c < CELLS; c++) {
        const here = floor[c];
        floor[c] = Math.max(here, (last + here * 2 + floor[c + 1]) / 4);
        last = here;
      }
  }
  /** The height of such a row of columns at x. */
  #over(row, x) {
    const k = clamp((x / (this.W + 2) / 2 + 0.5) * CELLS, 0, CELLS - 1e-3),
      i = Math.floor(k);
    return mix(row[i], row[i + 1], k - i);
  }

  // ----- one moment -----
  /** How large it is on its way from one place to the other, 0 as before, 1 as it will be. */
  get grown() {
    return smooth(this.s, 0.2, this.lies - 0.2);
  }
  /** The body after s seconds into out. wave: the clock of its waves; line, share: the leaf as the book draws it now, if it moves. */
  at(s, out, wave = 0, line = null, share = 0) {
    const { n, to, off, run, point: p, air, rose, tight, nearer, sky, ends, lies, sinks, air0 } = this,
      gap = mix(this.long0, this.long1, smooth(s, 0.2, lies - 0.2)) / (n - 1),
      left = 1 - clamp(s / Math.min(1, lies * 0.45)),
      still = left * left * (3 - 2 * left), // how much of the old place …
      goes = s < CARRY ? s * (1 - s / CARRY) ** 2 : 0, // … and of the old speed is left
      last = smooth(s, ends - 0.7, ends);
    this.#raise(s, line, share);
    for (let i = 0; i < n; i++) {
      const k = i / (n - 1);
      rose[i] = mix(air0[i], 1, glide((s - k * 0.32) / 1.15));
      air[i] = rose[i] * (1 - glide((s - sinks - k * 0.2) / (lies - sinks - 0.2)));
      tight[i] = 1;
    }
    // no part of the body is stretched: where it climbs, it comes less far on the map. How far, a few looks at the whole body tell; to work it out
    // from one point to the next would let a small change at the neck throw the tail about
    for (let look = 0; look <= LOOKS; look++) {
      let u = this.#flown(s);
      for (let i = 0, j = 0; i < n; i++, j += 3) {
        if (i) u -= gap * tight[i];
        this.#place(i, u, wave);
        if (i && look < LOOKS) {
          const d = Math.hypot(p[0] - out[j - 3], p[1] - out[j - 2], p[2] - out[j - 1]);
          tight[i] = clamp(tight[i] * Math.sqrt(gap / Math.max(d, 1e-5)), 0.25, 1.4);
        }
        out[j] = p[0];
        out[j + 1] = p[1];
        out[j + 2] = p[2];
      }
      if (look < LOOKS) even(tight, 3, 1);
    }
    // the higher it is, the nearer it comes to the reader: over the rear edge it would leave the picture at the top. Much of the body does so
    // together, or a curve would be pressed flat and the head would lie on the neck
    for (let i = 0, j = 0; i < n; i++, j += 3) {
      nearer[i] = Math.log1p(Math.exp(clamp((out[j + 1] - sky.sight[0]) * sky.sight[1] - out[j + 2], -20, 20))) * air[i];
    }
    even(nearer, 500, 1);
    for (let i = 0; i < n; i++) out[i * 3 + 2] += nearer[i];
    for (let i = 0; i < n * 3; i++) {
      const here = out[i] + off[i] * still + run[i] * goes;
      out[i] = here + (to[i] - here) * last;
    }
    hold(out, gap, air);
    if (line) for (let j = 0; j < n * 3; j += 3) out[j + 1] = above(out[j + 1], this.#over(this.least, out[j]));
    return out;
  }
  /** Point i of the body when it is at u on the track. */
  #place(i, u, wave) {
    const { track, count, point: p, sky, air, n } = this,
      at = clamp(u / STEP, 0, count - 1.001),
      a = Math.floor(at),
      k = at - a,
      a0 = Math.max(0, a - 1) * 3,
      a1 = a * 3,
      a2 = Math.min(count - 1, a + 1) * 3,
      a3 = Math.min(count - 1, a + 2) * 3;
    // a soft curve near the points of the track
    const w0 = (1 - k) ** 3 / 6,
      w1 = (3 * k ** 3 - 6 * k * k + 4) / 6,
      w2 = (-3 * k ** 3 + 3 * k * k + 3 * k + 1) / 6,
      w3 = k ** 3 / 6;
    let x = track[a0] * w0 + track[a1] * w1 + track[a2] * w2 + track[a3] * w3,
      y = track[a0 + 1] * w0 + track[a1 + 1] * w1 + track[a2 + 1] * w2 + track[a3 + 1] * w3,
      z = track[a0 + 2] * w0 + track[a1 + 2] * w1 + track[a2 + 2] * w2 + track[a3 + 2] * w3;
    const over = u / STEP - at;
    if (over) {
      // behind the end of the tail and before the nose the way goes straight on
      const e = over < 0 ? 3 : count * 3 - 3;
      x += (track[e] - track[e - 3]) * over;
      y += (track[e + 1] - track[e - 2]) * over;
      z += (track[e + 2] - track[e - 1]) * over;
    }
    const dx = track[a2] - track[a1],
      dz = track[a2 + 2] - track[a1 + 2],
      l = Math.hypot(dx, dz) || 1,
      up = air[i];
    if (up > 0) {
      const body = i / (n - 1),
        much = up * (0.25 + 0.75 * smooth(body, 0, 0.35)) * (this.thick / 0.78),
        phase = wave * 4.6 - i * 0.085,
        end = this.total - this.long1 * 0.85,
        high = this.proud ? sky.proud.high + Math.sin(u * 0.19) * 0.9 : mix(sky.top, sky.low, smooth(u, this.peak, end));
      y += (high - y) * up + Math.sin(phase) * 0.6 * much;
      const aside = Math.sin(phase * 0.62 + 1) * 0.55 * much;
      x -= (dz / l) * aside;
      z += (dx / l) * aside + this.comesNear * up * (1 - smooth(u, this.start, Math.max(this.peak, this.start + 12)));
    }
    // what stands on the open page is not swept away: the body comes down only on the line on which it will lie
    const away = (1 - smooth(u, this.nest - 5, this.nest)) * this.rose[i];
    y = above(y, Math.max(this.#over(this.floor, x), away * CLEAR));
    p[0] = x;
    p[1] = y;
    p[2] = z;
  }
}
/**
 * A curl opened to one wide ring, along which the body leaves: a curl is too tight to fly along. The middle stays, and the nose leaves it to the left.
 */
function opened(P, long, much) {
  const n = P.length / 3,
    out = Float32Array.from(P);
  let x = 0,
    z = 0;
  for (let i = 0; i < n * 3; i += 3) {
    x += P[i] / n;
    z += P[i + 2] / n;
  }
  const wide = long / RING / (1 + GROWS / 2);
  let a = 2.3 + SKEW;
  for (let i = 0; i < n; i++) {
    const k = i / (n - 1),
      r = wide * (1 + GROWS * k);
    out[i * 3] = mix(P[i * 3], x + Math.cos(a) * r, much);
    out[i * 3 + 2] = mix(P[i * 3 + 2], z + Math.sin(a) * r, much);
    a += long / (n - 1) / r;
  }
  return out;
}
/** Between the leaf and the middle of the body, as long as the leaf does not lie. */
const roomOver = (share, room) => room * smooth(share, 0, 0.05) * (1 - smooth(share, 0.95, 1));
/** The higher of both, without an edge; nothing changes where nothing is below. */
function above(y, floor) {
  if (floor <= 0) return y;
  const soft = 0.8 * Math.min(1, floor / 3),
    k = (floor - y) / soft;
  return k > 24 ? floor : k < -24 ? y : y + soft * Math.log1p(Math.exp(k));
}
/** Neighbours along the body get alike: `size` numbers for each of its points, made soft. */
function even(list, times, size) {
  for (let turn = 0; turn < times; turn++)
    for (let c = 0; c < size; c++)
      for (let i = c, last = list[c]; i < list.length; i += size) {
        const here = list[i];
        list[i] = (last + here * 2 + (i + size < list.length ? list[i + size] : here)) / 4;
        last = here;
      }
}
/** Two neighbours that are too near or too far each give way by half: a paper body is neither stretched nor crumpled, and in the air it does not fold. */
function hold(P, gap, air) {
  const wide = gap * REACH * 2 * APART;
  for (let turn = 0; turn < HOLDS; turn++) {
    for (let i = REACH; i < air.length - REACH; i++) {
      const a = (i - REACH) * 3,
        b = (i + REACH) * 3,
        far = Math.hypot(P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]);
      if (far < wide) apart(P, a, b, (0.12 * air[i] * (far - wide)) / Math.max(far, wide * 0.1));
    }
    for (let i = 3; i < P.length; i += 3) {
      const far = Math.hypot(P[i] - P[i - 3], P[i + 1] - P[i - 2], P[i + 2] - P[i - 1]);
      apart(P, i - 3, i, 0.5 - gap / 2 / Math.max(far, gap * 0.05));
    }
  }
}
/** Two points come nearer to each other by twice this part of their distance, or, below 0, go apart. */
function apart(P, a, b, k) {
  for (let c = 0; c < 3; c++) {
    const d = (P[b + c] - P[a + c]) * k;
    P[a + c] += d;
    P[b + c] -= d;
  }
}
