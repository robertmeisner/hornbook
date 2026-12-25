// drum.js: the landing. A drum of a music box with one pin for each test file: gold and raised when it has passed,
// long and red when it has failed. A comb is plucked by the pins that passed, and a gold pointer with the wagon of the landing rides exactly as far as
// the pins are gold. Where the numbers are not on record no pin is gold and there is no pointer.
import * as THREE from 'three';
import { cradleParts, toothShape, wagonParts } from './carriage.js';
import { wagonOf } from './heaps.js';
import { Pins } from './pinwork.js';
import { PIN_ROWS, pinInRow, pinRow } from './pins.js';
import { ball, cyl, ring } from './shapes.js';

const TAU = Math.PI * 2,
  TEETH = 52;

export class Drum {
  constructor(kit, S, plan, { material, linear }) {
    Object.assign(this, {
      kit,
      D: plan.drum,
      y: plan.wagonY,
      k: plan.tall ? 0.72 : 1,
      landing: null,
      shown: 0,
      cheer: 0,
      finish: 0,
      proved: false,
      sad: 0,
      spin: 0,
      from: 0,
      step: 1,
      row: 0,
      wagon: { x: plan.drum.x0 + 0.9, v: 0 },
      sign: new THREE.Color(S.c.sign),
    });
    const { x0, x1, y, z, r } = plan.drum,
      long = (this.long = x1 - x0),
      middle = (x0 + x1) / 2,
      mesh = (parts) => {
        const m = new THREE.Mesh(kit.melt(parts), material);
        m.castShadow = m.receiveShadow = true;
        kit.scene.add(m);
        return m;
      };
    // the barrel turns; its ends and hoops with it
    const lacquer = S.paint(S.c.barrel, 0.3, 0.4),
      flat = [0, 0, Math.PI / 2],
      barrel = [{ shape: cyl(r - 0.02, r - 0.02, long - 0.1, 56), ...lacquer, turn: flat }];
    for (const s of [-1, 1])
      barrel.push(
        { shape: cyl(r + 0.07, r + 0.07, 0.09, 56), ...S.brass, at: [s * (long / 2 - 0.02), 0, 0], turn: flat },
        { shape: cyl(r + 0.02, r + 0.02, 0.05, 56), ...S.deep, at: [s * (long / 2 - 0.12), 0, 0], turn: flat },
      );
    for (let i = 1; i < 8; i++)
      barrel.push({ shape: ring(r - 0.02, 0.009, 56, 4), ...S.deep, at: [-long / 2 + (i / 8) * long, 0, 0], turn: [0, Math.PI / 2, 0] });
    this.barrel = mesh(barrel);
    this.barrel.position.set(middle, y, z);
    this.pins = new Pins(kit, { x0, y, z, long, r }, linear);
    this.uniforms = this.pins.uniforms;
    Object.assign(this, { S, mesh });
    this.#cradle(S);
    this.pointer = mesh([
      { shape: cyl(0.022, 0.035, 0.3, 6), ...S.brass, at: [0, -0.2, 0] },
      { shape: ball(0.06, 10, 8), ...S.paint(kit.ink.gold, 0.2, 0.2, 0, 0.9), at: [0, -0.36, 0] },
    ]);
    this.pointer.scale.setScalar(this.k);
    this.pointer.castShadow = false;
    this.#wagon(1);
    this.spot = new THREE.Vector3(middle, y, z);
    this.front = new THREE.Vector3(middle, y, z + r + 1.1);
    this.hurt = new THREE.Vector3(middle, y + r, z);
  }
  /** The bed and the comb with its teeth. */
  #cradle(S) {
    const { parts, comb } = cradleParts(S, this.D, this.y, this.k);
    this.mesh(parts);
    this.comb = comb;
    this.teeth = this.kit.crowd(toothShape(this.kit, S, (this.long / TEETH) * 0.72), this.barrel.material, TEETH, { receive: true });
    this.notes = Array.from({ length: TEETH }, () => ({ up: 0, since: 0 }));
    this.#teeth(0);
  }
  /** The wagon is as long as its load. */
  #wagon(n) {
    this.load = wagonOf(n, this.k < 1);
    this.kit.drop(this.car);
    this.car = this.mesh(wagonParts(this.S, this.load, n, this.k));
    this.car.castShadow = false;
    this.loaded = n;
  }

  // ----- what is told -----
  /** landing: of the state, or null; load: how many tasks stand at Landing, also while no landing is on record. */
  set(landing, { instant, load }) {
    if (this.landing?.key !== landing?.key) this.proved = Boolean(this.landing?.tests); // were the tests of the landing that ends now counted?
    const l = (this.landing = landing),
      t = l?.tests ?? null;
    if (load && load !== this.loaded) this.#wagon(load); // an empty wagon stays as long as it was
    this.#say(Boolean(l && !t));
    this.first = this.pins.set({ total: l ? (t?.total ?? null) : this.count, failed: Math.max(l?.failed.length ?? 0, t?.failed.length ?? 0), from: this.from });
    this.goal = t ? t.done : 0;
    this.uniforms.uKnown.value = l && !t ? 0 : 1;
    this.uniforms.uAwake.value = l ? 1 : 0;
    if (instant) {
      this.shown = this.goal;
      this.finish = 0;
      this.wagon.x = this.#rest();
      this.wagon.v = 0;
    }
  }
  get count() {
    return this.pins.count;
  }
  /** On the wood under the comb: that nobody knows how far the tests were. */
  #say(unknown) {
    const { kit, D, comb } = this,
      { letters } = kit;
    this.unknown = unknown;
    if (!unknown) return letters.drop('tests');
    const [x, y, size] = kit.tall ? [D.x0 + this.long / 2, comb.y * 0.5 + 0.1, 0.21] : [D.x0 + 1.55, comb.y * 0.5 - 0.02, 0.24];
    letters.set('tests', 'Tests: not on record', SIGN.makeTranslation(x, y, comb.z + 0.24), { size, colour: this.sign });
  }
  /** What happens to the landing. A feast is one light over the whole drum, never pin by pin: that would tell a progress nobody knows. */
  play(kind) {
    const { kit, D } = this,
      { ink } = kit;
    if (kind === 'landed') {
      this.cheer = 1.25;
      this.feast = ink.mint;
      this.finish = 1.3;
      if (!kit.still)
        for (let i = 0; i < 14; i++)
          kit.sparks.burst({ x: D.x0 + ((i + 0.5) / 14) * this.long, y: D.y + D.r, z: D.z + 0.3 }, i % 2 ? ink.gold : ink.mint, 7, 1.5, {
            up: 1.5,
            size: 0.07,
            seconds: 1.3,
          });
    }
    if (kind === 'dropped') {
      this.sad = 1;
      this.shown = 0;
    }
    if (kind === 'landing') {
      this.cheer = 0.45;
      this.feast = ink.pale;
    }
  }
  /** How far along the drum the pins are gold. */
  get #reach() {
    return this.D.x0 + (this.shown / this.count) * this.long;
  }
  /** Where the wagon belongs: its front end over the last gold pin. Without numbers it waits at the beginning. */
  #rest() {
    const { D, landing, load } = this,
      a = D.x0 + load.half + 0.05,
      b = D.x1 - load.half;
    return landing?.tests ? Math.min(b, Math.max(a, this.#reach - load.half)) : this.finish > 0 ? b : a;
  }
  /** The place of task i in the wagon. */
  seat(i, out) {
    this.load.at(i, out);
    out.x += this.wagon.x;
    out.y += this.y;
    out.z += this.D.z;
    return out;
  }

  frame(dt, time) {
    const { kit, landing, uniforms: u } = this,
      { still } = kit,
      jam = Boolean(landing?.failed.length),
      pace = kit.pace,
      row = TAU / PIN_ROWS;
    this.finish = Math.max(0, this.finish - dt * pace);
    this.sad = Math.max(0, this.sad - dt * 0.8);
    const turns = (landing || this.finish > 0) && !jam && !still;
    if (turns) {
      this.step += dt / (this.finish > 0 ? 0.05 : pace > 1 ? 0.14 : 0.36);
      while (this.step >= 1) {
        this.step -= 1;
        this.from += row;
        this.row = (this.row + 1) % PIN_ROWS;
        this.#pluck();
      }
    }
    const e = this.step < 0.45 ? 1 - (1 - this.step / 0.45) ** 3 : 1;
    this.spin = this.from + (turns ? row * e : 0) + (jam && !still ? Math.max(0, Math.sin(time * 2.2)) ** 6 * 0.03 : 0);
    this.barrel.rotation.x = u.uSpin.value = this.spin;
    const feast = this.finish > 0 && this.proved,
      goal = feast ? this.count : (this.goal ?? 0);
    this.shown = still ? goal : kit.near(this.shown, goal, 2.4 * pace, dt);
    if (Math.abs(this.shown - goal) < 0.6) this.shown = goal;
    u.uDone.value = this.shown;
    if (feast) u.uKnown.value = 1;
    else if (landing && !landing.tests) u.uKnown.value = 0;
    this.cheer = Math.max(0, this.cheer - dt * (pace > 1 ? 1.4 : 0.8));
    u.uCheer.value = Math.min(1, this.cheer);
    if (this.feast) u.uFeast.value.copy(kit.seen(this.feast));
    const w = this.wagon,
      to = this.#rest();
    if (still) w.x = to;
    else {
      const s = pace > 1 ? 120 : 24,
        h = Math.min(dt, 0.03);
      w.v += ((to - w.x) * s - w.v * 1.7 * Math.sqrt(s)) * h;
      w.x += w.v * h;
    }
    this.car.position.set(w.x, this.y + 0.04, this.D.z);
    this.pointer.visible = Boolean(landing?.tests);
    this.pointer.position.set(this.#reach, this.y, this.D.z);
    this.#teeth(dt);
    this.#light(time, jam);
  }
  #light(time, jam) {
    const { kit, D, k } = this,
      { ink, lights } = kit,
      beat = kit.still ? 0.8 : 0.7 + 0.3 * Math.sin(time * 3),
      P = SPOT;
    if (this.cheer > 0) {
      P.set(D.x0, D.y, D.z + D.r);
      END.set(D.x1, D.y, D.z + D.r);
      lights.beam(P, END, D.r * 1.15, D.r * 1.15, this.feast, 0.55 * Math.min(1, this.cheer), 'line');
    }
    if (!this.landing && !this.sad) return;
    P.set(this.#reach, this.y - 0.36 * k, D.z + 0.1);
    if (this.landing?.tests && !jam) lights.glow(P, 0.62 * k, ink.gold, 0.85);
    if (jam && this.first >= 0) {
      const a = (pinRow(this.first) * TAU) / PIN_ROWS + this.spin,
        r = D.r + 0.3;
      this.hurt.set(D.x0 + ((this.first + 0.5) / this.count) * this.long, D.y + Math.cos(a) * r, D.z + Math.sin(a) * r);
      END.copy(this.hurt);
      END.y += 3.4;
      lights.glow(this.hurt, 2.0, ink.red, 0.9 * beat);
      lights.glow(this.hurt, 1.7, ink.red, 0.9, 'call');
      lights.beam(this.hurt, END, 0.16, 0.05, ink.red, 0.85, 'pillar');
    }
    if (this.sad) lights.glow(this.spot, D.r * 2.6, ink.amber, this.sad * 0.45);
  }
  /** Which pins stand at the comb now? Each of them that is gold lifts its tooth. */
  #pluck() {
    const line = Math.round((Math.PI / 2 + this.comb.tilt - this.from) / (TAU / PIN_ROWS)),
      row = ((line % PIN_ROWS) + PIN_ROWS) % PIN_ROWS;
    for (let b = 0; b * PIN_ROWS < this.count; b++) {
      const i = pinInRow(b, row);
      if (i >= this.count || !this.pins.passed(i, this.shown)) continue;
      const t = this.notes[Math.min(TEETH - 1, Math.floor((i / this.count) * TEETH))];
      t.up = 1;
      t.since = 0;
    }
  }
  #teeth(dt) {
    const { kit, comb, D, long } = this;
    if (dt && !this.notes.some((t) => t.up > 0.02)) return;
    this.teeth.begin();
    this.notes.forEach((t, i) => {
      t.since += dt;
      t.up *= Math.exp(-dt * 7);
      const x = D.x0 + ((i + 0.5) / TEETH) * long;
      M.makeRotationX(comb.tilt - 0.02 + t.up * 0.05 * Math.cos(t.since * 70)).setPosition(x, comb.y + 0.08, comb.z - 0.02);
      this.teeth.put(M);
      if (t.up > 0.15) {
        SPOT.set(x, comb.y + 0.62, comb.z - 0.6);
        kit.lights.glow(SPOT, 0.2, kit.ink.gold, t.up * 0.6);
      }
    });
    this.teeth.end();
  }
}
const M = new THREE.Matrix4(),
  SPOT = new THREE.Vector3(),
  END = new THREE.Vector3(),
  SIGN = new THREE.Matrix4();
