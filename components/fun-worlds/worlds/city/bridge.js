// bridge.js: the bridge between the work and the city. It carries a landing: one lamp for each test file, lit from the near bank to the far one.
import { deckAt } from './map.js';
import { LAMP } from './shade.js';

const TOWERS = [0.24, 0.76],
  HIGH = 7.6,
  SIDE = 1.35,
  LAMPS = 6000, // shortcut: a check of more files shares its lamps out among them
  UNKNOWN = 700;
export const RED = 1.4; // so high over the road stands the red light of a failed test

/** Height of the main cable over the road at share u: hangs between the towers and runs down to both banks. */
function cable(u) {
  const [a, b] = TOWERS;
  if (u >= a && u <= b) {
    const k = (u - 0.5) / (0.5 - a);
    return 1 + (HIGH - 1) * k * k;
  }
  const k = u < a ? u / a : (1 - u) / (1 - b);
  return 0.4 + (HIGH - 0.4) * k ** 1.35;
}

export class Bridge {
  constructor(kit, { parts, plan, solid, uniforms }) {
    const { THREE } = kit;
    this.kit = kit;
    this.uniforms = Object.assign(uniforms, {
      uShown: { value: 0 },
      uFail: { value: 0 },
      uOpen: { value: 0 },
      uBlind: { value: 0 },
      uWaveAt: { value: -2 },
      uLampTone: { value: kit.ink.seen.mint },
    });
    const [a, b] = plan.bridge;
    this.a = a;
    this.d = [b[0] - a[0], b[1] - a[1]];
    this.long = Math.hypot(...this.d);
    this.turn = Math.atan2(-this.d[1], this.d[0]);
    this.lamps = kit.pool(kit.own(new THREE.PlaneGeometry(1, 1)), { aPos: 4, aCol: 4 }, LAMPS, kit.light(LAMP, uniforms), { order: 6 });
    this.lamps.mesh.layers.enable(1);
    this.body = new THREE.Mesh(parts.melt(this.#parts(parts)), solid);
    this.body.frustumCulled = false;
    this.body.layers.enable(1);
    kit.scene.add(this.body);
    this.total = 0;
    this.goal = 0;
    this.wave = -99;
    this.failed = 0;
    this.tests = null;
    this.#place(UNKNOWN);
  }
  /** A place at share u, `side` beside the middle and `up` over the road. */
  at(u, side = 0, up = 0, out = {}) {
    const [dx, dz] = this.d,
      l = this.long;
    out.x = this.a[0] + dx * u - (dz / l) * side;
    out.y = deckAt(u) + up;
    out.z = this.a[1] + dz * u + (dx / l) * side;
    return out;
  }
  #parts(parts) {
    const list = [],
      slope = (u) => Math.atan2(deckAt(u + 0.01) - deckAt(u - 0.01), this.long * 0.02),
      put = (u, side, up, size, colour, more) => {
        const p = this.at(u, side, up),
          turn = [0, this.turn, size[0] > 0.9 ? slope(u) : 0];
        list.push(parts.make('box', [p.x, p.y, p.z], size, colour, { turn, ...more }));
      };
    const n = 26,
      piece = this.long / n + 0.06;
    for (let i = 0; i < n; i++) {
      const u = (i + 0.5) / n;
      put(u, 0, -0.32, [piece, 0.36, 3], '#6d5fb0');
      for (const s of [1.45, -1.45]) put(u, s, 0, [piece, 0.24, 0.1], '#a99be6');
    }
    for (const u of TOWERS) {
      for (const s of [SIDE, -SIDE]) {
        put(u, s, -3.4, [0.7, 3.2, 0.8], '#574a90');
        put(u, s, -0.3, [0.46, HIGH + 0.7, 0.46], '#8f7fdc');
        put(u, s, HIGH + 0.4, [0.6, 0.2, 0.6], '#d9d0ff', { glow: 0.7 });
      }
      for (const y of [2.5, 4.9, HIGH - 0.3]) put(u, 0, y, [0.3, 0.34, SIDE * 2], '#8f7fdc');
    }
    return list;
  }
  /** As many lamps as there are test files, spread over cables, hangers and rails, in the order of the way across. */
  #place(total) {
    if (total === this.total) return;
    this.total = total;
    const most = Math.min(LAMPS, total),
      spots = [];
    let gap = 0.5;
    // hangers stand apart so that together they hold the number that is asked for
    for (let turn = 0; turn < 40; turn++) {
      spots.length = 0;
      const columns = Math.round(this.long / gap);
      for (let i = 0; i <= columns; i++) {
        const u = 0.01 + (0.98 * i) / columns;
        for (const s of [SIDE, -SIDE]) {
          const top = cable(u),
            hangs = i % 2 ? 0 : Math.floor((top - 0.5) / Math.max(0.42, gap * 1.15));
          spots.push([u, s, top], [u, s * 1.09, 0.26]);
          for (let k = 1; k <= hangs; k++) spots.push([u, s, 0.3 + ((top - 0.3) * k) / (hangs + 1)]);
        }
      }
      if (spots.length >= most) break;
      gap *= 0.95;
    }
    const step = spots.length / most,
      p = {};
    this.lamps.begin();
    for (let i = 0; i < most; i++) {
      const [u, s, y] = spots[Math.floor(i * step)],
        k = this.lamps.next();
      this.at(u, s, y, p);
      this.lamps.set('aPos', k, p.x, p.y, p.z, this.kit.tall ? 0.27 : 0.2);
      this.lamps.set('aCol', k, u, 0, 0, i);
    }
    this.lamps.end();
    this.count = most;
  }
  show(landing, instant) {
    const tests = (this.tests = landing?.tests?.total ? landing.tests : null);
    this.landing = landing;
    if (tests) this.#place(tests.total);
    // `done` are the files that passed; those that failed are through as well, and burn red behind them
    const per = tests ? this.count / tests.total : 0;
    this.failed = tests ? Math.ceil(Math.min(tests.failed.length, tests.total) * per) : 0;
    this.goal = tests ? Math.min(this.count, Math.round(tests.done * per) + this.failed) : 0;
    if (instant) this.uniforms.uShown.value = this.goal;
  }
  land() {
    this.wave = this.kit.now;
  }
  frame(dt) {
    const u = this.uniforms,
      { kit } = this,
      age = (kit.now - this.wave) / 1.5;
    u.uShown.value = kit.near(u.uShown.value, this.goal, 1.6 * kit.pace, dt);
    u.uOpen.value = kit.near(u.uOpen.value, this.landing ? 1 : 0, 3, dt);
    u.uBlind.value = kit.near(u.uBlind.value, this.landing && !this.tests ? 1 : 0, 3, dt);
    u.uFail.value = this.failed;
    u.uWaveAt.value = age >= 0 && age < 1.2 && !kit.still ? age * 1.1 : -2;
  }
  /** The lamps of the landing: how many there are, passed and failed; null when nobody counted. */
  get lit() {
    return this.tests && { all: this.count, passed: this.goal - this.failed, failed: this.failed };
  }
  /** Where the checking stands now: the last lamp that was lit, or the middle when nobody counts. */
  get front() {
    return this.tests ? Math.min(0.99, this.uniforms.uShown.value / this.count) : 0.5;
  }
}
