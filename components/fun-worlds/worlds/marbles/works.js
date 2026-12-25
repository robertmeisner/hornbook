// works.js: the small things that move or speak: the screw of the lift, the bell of the versions over the column, and the plates of the stations that never
// change their place. The clock, the dial and the tray have files of their own.
import * as THREE from 'three';
import { Clock, clockTime } from './clock.js';
import { plateOf } from './crew.js';
import { Dial } from './dial.js';
import { ball, cyl, lathe, part, wire } from './shapes.js';
import { Tray } from './tray.js';

const TAU = Math.PI * 2,
  P = new THREE.Vector3(),
  M = new THREE.Matrix4();

export class Works {
  constructor(kit, S, plan, { metal, beads }) {
    Object.assign(this, { kit, plan, swing: 0, speed: 0, halo: 0, hourSaid: false });
    const mesh = (parts, at) => part(kit, metal, parts, at);
    const { lift: F, crown: B, tall } = plan,
      turns = Math.round((F.y1 - 0.5) / 0.42),
      screw = [];
    for (let i = 0; i <= turns * 8; i++) {
      const a = (i / 8) * TAU;
      screw.push([Math.sin(a) * 0.17, 0.42 + (i / 8) * 0.42, Math.cos(a) * 0.17]);
    }
    this.screw = mesh(
      [
        { shape: wire(kit.path(screw, { round: false }), 0.035, { step: 0.14, sides: 4 }), ...S.deep },
        { shape: cyl(0.07, 0.07, F.y1 + 0.1, 10), ...S.steel, at: [0, F.y1 / 2 + 0.1, 0] },
      ],
      [F.x, 0, F.z - 0.26],
    );
    const k = tall ? 0.8 : 1.15,
      shape = [
        [0, 0],
        [0.1, -0.02],
        [0.17, -0.12],
        [0.2, -0.32],
        [0.25, -0.48],
        [0.36, -0.6],
        [0.36, -0.64],
        [0.3, -0.62],
        [0.2, -0.45],
        [0.14, -0.15],
        [0, -0.06],
      ];
    this.bell = mesh(
      [
        { shape: lathe(shape, 26), ...S.brass, size: k },
        { shape: ball(0.07, 10, 8), ...S.deep, at: [0, -0.64 * k, 0], size: k },
      ],
      [B.x, B.y + (tall ? 0.42 : 0.58), B.z],
    );
    this.bellThing = { id: 'station:version', at: new THREE.Vector3(B.x, B.y + 0.15, B.z), size: 0.55, label: false };
    this.sign = new THREE.Color(S.c.sign);
    this.clock = plan.clock && new Clock(kit, S, plan.clock, metal);
    this.dial = plan.gauge && new Dial(kit, S, plan.gauge, metal, beads);
    this.tray = new Tray(kit, S, plan.tray, metal);
  }
  /** count(key): how many tasks stand at a station, or null; flows, since: what is known of the last hour. */
  show(state, { count, flows, since, instant }) {
    this.release = state.project.release;
    this.clock?.show(state.time, instant);
    this.dial?.show(state);
    this.tray.show(state.project.needsYou);
    const { column: K, bins, crown, bench, tall } = this.plan,
      { accept: A, waiting: W } = bins,
      plate = (name, key) => plateOf(name, count(key), 0).brief;
    this.#say('done', `Done ${state.done.count.toLocaleString('en-GB')}`, [K.x, K.y + K.h + (tall ? 0.3 : 0.38), K.z + K.r + 0.072], tall ? 0.34 : 0.42);
    this.#say('accept', plate('To accept', 'accept'), [(A.x0 + A.x1) / 2, 0.19, A.z + 0.462], 0.25);
    this.#say('waiting', plate(tall ? 'To land' : 'Waiting to land', 'waiting'), [(W.x0 + W.x1) / 2, W.y - 0.2, W.z + 0.282], tall ? 0.29 : 0.23);
    this.#say('version', this.release ?? 'Version ?', [K.x, crown.y + (tall ? 0.55 : 0.71), K.z + K.r + 0.05], 0.27, tall ? 1.3 : 1.45);
    // rails without lights could mean that nothing moved or that nobody wrote it down: the front edge of the bench says which. Without `since` the whole
    // hour is on record
    const said = since !== null ? `Counted since ${clockTime(since)}` : flows.length ? null : 'Last hour: no task moved';
    this.hourSaid = said !== null;
    this.#say('hour', said, [tall ? 0 : -3, -0.32, bench.z1 + 0.012], tall ? 0.3 : 0.27);
  }
  #say(key, text, at, size, width) {
    if (text === null) this.kit.letters.drop(key);
    else this.kit.letters.set(key, text, M.makeTranslation(...at), { size, width, colour: this.sign });
  }
  /** The bell of a new version. */
  ring() {
    this.speed += 8;
    this.halo = 1;
  }
  frame(dt, time, lifting) {
    const { kit } = this,
      { ink, lights, still } = kit,
      B = this.bell;
    if (!still) {
      this.screw.rotation.y -= dt * (lifting ? 9 : 0.9 * Math.min(1, kit.work));
      const h = Math.min(dt, 0.03);
      this.speed += (-34 * this.swing - 0.9 * this.speed) * h;
      this.swing += this.speed * h;
    }
    B.rotation.z = kit.clamp(this.swing, -0.8, 0.8);
    if (this.halo > 0) {
      this.halo -= dt * 0.7;
      P.copy(B.position);
      P.y -= 0.4;
      lights.glow(P, 2.4, ink.gold, this.halo * 0.8);
    }
    if (this.release) {
      P.copy(B.position);
      P.y -= 0.45;
      lights.glow(P, 0.8, ink.gold, kit.marked('station:version') ? 0.8 : 0.28);
    }
    this.clock?.frame(dt);
    this.dial?.frame(dt, time);
    this.tray.frame(dt, time);
  }
  things(out) {
    out.push(this.bellThing);
    if (this.tray.need) out.push(this.tray.thing);
    if (this.clock) out.push(this.clock.thing);
    if (this.dial) out.push(this.dial.thing);
  }
}
