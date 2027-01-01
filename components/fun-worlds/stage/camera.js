// camera.js: the eye. It flies home, to a thing or after an agent, visits what is going on when nobody touches it, and gives way to a hand at once.
import { clamp, near, smooth } from './kit/ease.js';
import { axes, between, eye, pose, turnTo, within } from './camera-pose.js';

const REST = 40;                                                    // seconds after the last touch until the idle flight goes on

export class Rig {
  constructor({ still = false, calm = false, onTaken = () => {} } = {}) {
    this.still = still; this.calm = calm || still; this.onTaken = onTaken;
    this.now = pose({}); this.mode = 'home'; this.time = 0; this.idle = 0; this.breath = 0; this.wild = 0; this.shift = [0, 0]; this.fresh = true;
    this.out = [0, 0, 0]; this.last = [0, 0, 0];
  }

  /** What a world brings: home() and stops() answer with poses that may change from picture to picture. */
  use({ home, stops, limits = {}, guard = null, breathe = 0.07 }) {
    Object.assign(this, { home, stops, limits, guard, breathe, breath: 0, time: 0, seen: null, fresh: true, flight: null, mode: 'home', goal: home, idle: 0, stop: 0, stay: 20 });
  }

  /** Fly to a goal, a function that answers with a pose (things move). mode: 'home', 'visit' (from the idle flight), 'go' or 'follow'. */
  fly(goal, { mode = 'go', seconds = 3 } = {}) {
    this.goal = goal; this.mode = mode; this.idle = 0;
    this.flight = this.still || this.fresh ? null : { from: pose(this.now), k: 0, seconds };
  }
  goHome(seconds = 2.6) { this.fly(this.home, { mode: 'home', seconds }); this.stay = 20; }

  // Hold the current angle while someone points. Dragging takes over the whole view.
  attend() { this.idle = 0; }

  // ----- a hand -----
  #take() {
    if (this.mode !== 'hand') {
      // Start a drag from the last picture, including the distance and angle of the idle flight.
      if (this.seen) this.now = pose(this.seen);
      this.breath = 0; this.want = pose(this.now); this.mode = 'hand'; this.flight = null; this.onTaken();
    }
    this.idle = 0;
  }
  turn(dx, dy) {
    // Turning should not also zoom a fitted view on a narrow phone.
    this.#take(); this.want.az -= dx * 0.0048;
    this.want.el = clamp(this.want.el + dy * 0.0042, ...(this.limits.el ?? [-1.45, 1.45]));
  }
  slide(dx, dy, { tx, ty }) {
    this.#take(); const { right, up } = axes(this.want), x = -dx * 2 * tx * this.want.dist, y = dy * 2 * ty * this.want.dist;
    this.want.at = this.want.at.map((v, i) => v + right[i] * x + up[i] * y); within(this.want, this.limits);
  }
  /** by < 1 comes closer; (x, y) from -1 to 1: the spot of the picture that stays where it is. */
  zoom(by, x, y, { tx, ty }) {
    this.#take(); const w = this.want, old = w.dist; w.dist *= by; within(w, this.limits);
    const { right, up } = axes(w), d = old - w.dist; w.at = w.at.map((v, i) => v + right[i] * x * tx * d + up[i] * y * ty * d); within(w, this.limits);
  }

  /** How fast the picture moves: 0 still, 1 and more in a flight. The labels are quiet while it is high. */
  get stir() { return this.wild; }

  frame(dt, camera, area) {
    this.idle += dt;
    const n = this.now, free = this.mode === 'home' || this.mode === 'visit';
    if (this.mode === 'hand') {
      if (this.idle > REST && !this.calm) this.goHome(4);
      else for (const [k, v] of Object.entries(this.want)) n[k] = k === 'at' ? n.at.map((x, i) => near(x, v[i], 11, dt)) : near(n[k], v, 11, dt);
    } else {
      if (!this.calm && free && this.idle > this.stay && !this.flight) this.#next();
      const goal = this.goal?.() ?? (this.goHome(), this.home());
      if (this.fresh || this.still) { Object.assign(n, pose(goal)); this.fresh = false; }          // reduced motion: there at once, never on the way
      else if (this.flight) { const f = this.flight; f.k += dt / f.seconds; Object.assign(n, between(f.from, pose(goal), f.k));
        if (f.k >= 1) this.flight = null; }
      else {
        const g = pose(goal), rate = this.mode === 'follow' ? 2.4 : 3.5;
        n.at = n.at.map((x, i) => near(x, g.at[i], rate, dt)); n.az = near(n.az, turnTo(n.az, g.az), rate, dt);
        for (const k of ['el', 'dist', 'roll']) n[k] = near(n[k], g[k], rate, dt);
      }
    }
    if (!free || this.flight || this.idle > 2) {
      this.time += dt;
      const sweep = !this.calm && free && !this.flight ? smooth(this.time, 0, 3) : 0;
      this.breath = near(this.breath, this.breathe * sweep, 1.4, dt);
    }
    this.#place(dt, camera, area);
  }

  /** The idle flight: home for a while, then one of the things that go on, and home again. */
  #next() {
    const stops = this.stops?.() ?? [];
    if (this.mode === 'visit') return this.goHome(4.5);
    if (!stops.length) { this.idle = this.stay - 4; return; }
    const s = stops[this.stop++ % stops.length];
    this.fly(s.goal, { mode: 'visit', seconds: 4.5 }); this.stay = 13;
  }

  #place(dt, camera, area) {
    const n = pose(this.now), t = this.time;
    // A broad arc with a slower rise. Draw back at the sides to keep the foreground in the picture.
    if (this.breath > 0) {
      const side = Math.sin(t * 0.19), swing = this.breath * 4;
      n.az += swing * side;
      // A fitted view on a narrow phone can already lie beyond the limits for manual zoom.
      const [low, high] = this.limits.el ?? [-1.45, 1.45], far = this.limits.dist?.[1] ?? 500;
      n.el = clamp(n.el + swing * 0.32 * Math.sin(t * 0.13), Math.min(low, n.el), Math.max(high, n.el));
      n.dist = Math.min(Math.max(far, n.dist), n.dist * (1 + swing * (0.08 + 0.36 * side * side)));
    }
    this.guard?.(n); this.seen = n;
    const p = eye(n, this.out);
    camera.up.set(0, 1, 0); camera.position.set(...p); camera.lookAt(...n.at); if (n.roll) camera.rotateZ(n.roll);
    // the middle of the picture lies in the middle of what the page leaves free
    const { w, h, free } = area, x = w / 2 - (free[0] + free[2]) / 2, y = h / 2 - (free[1] + free[3]) / 2, rate = this.still || !this.placed ? 1e3 : 3;
    this.shift[0] = near(this.shift[0], x, rate, dt); this.shift[1] = near(this.shift[1], y, rate, dt); this.placed = true;
    camera.setViewOffset(w, h, this.shift[0], this.shift[1], w, h);
    camera.updateMatrixWorld();
    const moved = Math.hypot(p[0] - this.last[0], p[1] - this.last[1], p[2] - this.last[2]) / Math.max(0.001, dt * n.dist);
    this.wild = near(this.wild, moved / 0.35, 8, dt); this.last = [...p];
  }
}
