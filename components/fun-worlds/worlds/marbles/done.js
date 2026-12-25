// done.js: the finished work. One marble for each task, ring upon ring on the wall of a glass column, day after day; the column turns slowly, and it
// turns to the viewer what was picked.
import * as THREE from 'three';
import { doneBalls } from './glassy.js';
import { ages, rings } from './rings.js';

const STOPS = ['#6a3df0', '#9a5cff', '#e24fd8', '#ee8ae8', '#7a78ff', '#36c9ff'].map((c) =>
    new THREE.Color().setStyle(c, THREE.LinearSRGBColorSpace),
  ),
  TAU = Math.PI * 2;
const C = new THREE.Color();
const SPARE = 320;
/** The day of a moment where the reader is, as the finished work names its days. */
const dayOf = (time) => {
  const d = new Date(time),
    two = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};

export class DoneColumn {
  constructor(kit, plan, state) {
    const list = kit.finished.list,
      n = Math.max(list.length, state.done.count, 60) + SPARE;
    Object.assign(this, { kit, K: plan.column, turn: 0, goal: null, shown: null, wave: -9 });
    const { K } = this,
      g = (this.grid = rings(n, K));
    this.lamps = kit.lamps({ spare: n - list.length, instanced: true });
    this.angles = new Float32Array(n);
    this.heights = new Float32Array(n);
    this.places = new Float32Array(n * 3);
    const spots = new Float32Array(n * 4),
      tones = new Float32Array(n * 3);
    this.uniforms = {
      uAxis: { value: new THREE.Vector3(K.x, K.y + 0.05, K.z) },
      uTurn: { value: 0 },
      uRadius: { value: g.radius },
      uSize: { value: g.r },
      uWave: { value: -9 },
      uHot: { value: -1 },
      ...this.lamps.uniforms,
    };
    for (let i = 0; i < n; i++) {
      const p = g.at(i);
      this.angles[i] = p.angle;
      this.heights[i] = K.y + 0.05 + p.y;
      spots.set([p.angle, p.y, 1, i], i * 4);
    }
    this.max = n;
    this.balls = doneBalls(kit, { spots, tones, lit: this.lamps.attribute, uniforms: this.uniforms });
    this.#paint(dayOf(state.time));
    this.#days();
  }
  /** Old days are violet, newer ones go to magenta and cyan, today is mint; every hundredth task is gold. */
  #paint(today) {
    const days = this.kit.finished.days,
      age = ages(days, today),
      a = this.balls.geometry.attributes.aTone,
      { gold, mint } = this.kit.ink.seen,
      light = !this.kit.dark;
    let i = 0;
    const put = (c, k) => {
      const m = (i + 1) % 100 === 0 ? gold : c,
        d = light ? 0.86 : 1;
      a.setXYZ(i++, m.r * k * d, m.g * k * d, m.b * k * d);
    };
    days.forEach((d, j) => {
      if (age[j] === 2) C.copy(mint);
      else {
        const k = age[j] * (STOPS.length - 1.001),
          s = Math.floor(k);
        C.copy(STOPS[s]).lerp(STOPS[s + 1], k - s);
      }
      for (let q = 0; q < d.count; q++) put(C, j % 2 ? 0.78 : 1.12);
    });
    while (i < this.max) put(mint, 1);
    a.needsUpdate = true;
    this.today = today;
    this.known = this.kit.finished.list.length;
  }
  /** Each day can be pointed at on a scale beside the glass. */
  #days() {
    const { K, grid: g } = this;
    this.days = this.kit.finished.days.map((d) => {
      const y = K.y + 0.05 + g.at(d.from + (d.count - 1) / 2).y;
      return { id: d.id, at: new THREE.Vector3(K.x + K.r + 0.13, y, K.z + 0.1), size: 0.09, label: false, last: d.from };
    });
  }
  show(state, instant) {
    const today = dayOf(state.time);
    if (today !== this.today || this.known !== this.kit.finished.list.length) {
      this.#paint(today);
      this.#days();
    }
    this.state = state;
    this.goalCount = Math.min(this.max, state.done.count);
    if (instant || this.shown === null) this.shown = this.goalCount;
  }
  /** The place of finished task number n (from 1) as it is now. */
  at(n, out) {
    const i = Math.min(this.max, n) - 1,
      a = this.angles[i] + this.turn,
      r = this.grid.radius;
    out.x = this.K.x + Math.sin(a) * r;
    out.y = this.heights[i];
    out.z = this.K.z + Math.cos(a) * r;
    return out;
  }
  finishedAt() {
    if (this.placed !== this.turn) {
      this.placed = this.turn;
      for (let i = 0; i < this.max; i++) {
        const a = this.angles[i] + this.turn,
          r = this.grid.radius;
        this.places[i * 3] = this.K.x + Math.sin(a) * r;
        this.places[i * 3 + 1] = this.heights[i];
        this.places[i * 3 + 2] = this.K.z + Math.cos(a) * r;
      }
    }
    return { places: this.places, count: Math.min(this.state.done.listed, this.max), size: this.grid.r };
  }
  /** Light up these, and turn the middle of them to the viewer. */
  pick(ids) {
    this.lamps.set(ids);
    this.goal = null;
    if (!ids?.length) return;
    let x = 0,
      z = 0;
    for (const id of ids) {
      const f = this.kit.finished.get(id.slice(5));
      if (f && f.n <= this.max) {
        x += Math.sin(this.angles[f.n - 1]);
        z += Math.cos(this.angles[f.n - 1]);
      }
    }
    this.goal = Math.atan2(x, z);
  }
  /** Is this place on the far side, behind the core? */
  hides({ x, y, z }, eye) {
    const { K } = this,
      dx = x - K.x,
      dz = z - K.z;
    if (dx * dx + dz * dz > (K.r + 0.05) ** 2 || y < K.y || y > K.y + K.h + 0.1) return false;
    const ex = eye.x - K.x,
      ez = eye.z - K.z;
    return (dx * ex + dz * ez) / (Math.hypot(ex, ez) * this.grid.radius) < 0.12;
  }
  ring() {
    this.wave = this.K.h + 0.5;
  }

  frame(dt, eye) {
    const { kit, uniforms: u } = this,
      one = [kit.chosen, kit.hover].find((id) => id?.startsWith('task:') && kit.finished.get(id.slice(5))),
      f = one && kit.finished.get(one.slice(5));
    u.uHot.value = f ? f.n - 1 : -1;
    let goal = this.goal;
    if (kit.chosen && f && one === kit.chosen) goal = this.angles[f.n - 1];
    const face = Math.atan2(eye.x - this.K.x, eye.z - this.K.z);
    if (goal !== null) {
      let d = (face - goal - this.turn) % TAU;
      if (d > Math.PI) d -= TAU;
      if (d < -Math.PI) d += TAU;
      this.turn = kit.still ? this.turn + d : Math.abs(d) < 0.004 ? this.turn : this.turn + d * (1 - Math.exp(-dt * 3));
    } else if (!kit.still && !(kit.hover && (f || kit.hover.startsWith('day:')))) this.turn += dt * (0.025 + 0.05 * Math.min(1, kit.work));
    u.uTurn.value = this.turn;
    this.lamps.frame(dt);
    this.shown = kit.still ? this.goalCount : kit.near(this.shown, this.goalCount, 6, dt);
    this.balls.geometry.instanceCount = Math.round(this.shown);
    if (this.wave > -1) this.wave -= dt * 5 * (kit.pace > 1 ? 1.6 : 1);
    u.uWave.value = kit.still || this.wave <= -1 ? -9 : this.wave;
  }
  /** Where the next one falls to. */
  get level() {
    return this.K.y + 0.05 + this.grid.at(Math.min(this.max - 1, Math.round(this.shown ?? 0))).y;
  }
  things(out) {
    for (const d of this.days) if (d.last < this.state.done.listed) out.push(d);
  }
}
