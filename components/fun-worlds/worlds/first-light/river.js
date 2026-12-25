// river.js: the light on its way. Each stretch between two stations shines as much as tasks went through it in the last hour, and lies dark when none did.
import * as THREE from 'three';
import { near } from '../../stage/kit/ease.js';
import { RIVER } from './light.js';
import { LENSES, onArm, onLight } from './places.js';

const STOPS = [...LENSES, 'landing', 'accept', 'done'], MOST = 1100;
const FULL = 24;                                                     // tasks an hour that fill a stretch

export class River {
  constructor(kit, { light, dim }) {
    this.kit = kit; this.levels = new Float32Array(STOPS.length - 1); this.goal = new Float32Array(STOPS.length - 1); this.run = 0;
    this.at = [...light.at, 0].map((d) => new THREE.Vector3(...onLight(d, light))); this.source = new THREE.Vector3(...onLight(light.at[0] + 34, light));
    this.exit = [0, 0.03, 0.06].map((s) => new THREE.Vector3(...onArm(s, 0, 0.8)));
    const cut = [0]; for (let i = 0; i < 6; i++) cut.push(cut[i] + this.at[i].distanceTo(this.at[i + 1])); cut.push(cut[6] + 10, cut[6] + 34);
    this.uniforms = { uAt: { value: this.at }, uCut: { value: cut }, uLevel: { value: this.levels }, uRun: { value: 0 }, uDim: dim };
    const g = new THREE.BufferGeometry(), chance = kit.dice(11), run = Float32Array.from({ length: MOST * 4 }, chance);
    g.setAttribute('aRun', new THREE.BufferAttribute(run, 4)); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MOST * 3), 3));
    this.motes = new THREE.Points(g, kit.light(RIVER, this.uniforms)); this.motes.frustumCulled = false; this.motes.renderOrder = 4; kit.scene.add(this.motes);
  }
  /** flows of the state: a leap over a station goes through all stretches below it. */
  set(flows, instant) {
    this.goal.fill(0);
    for (const f of flows) { const a = STOPS.indexOf(f.from), b = STOPS.indexOf(f.to); if (a >= 0) for (let i = a; i < b; i++) this.goal[i] += f.count; }
    this.goal.forEach((n, i) => { this.goal[i] = Math.min(1.15, Math.sqrt(n / FULL)); if (instant) this.levels[i] = this.goal[i]; });
  }
  /** What leaves the prism: 0 nothing, 1 very much. */
  get out() { return Math.max(this.levels[6], this.levels[7]); }

  /** fail: 0..1, the landing has failed. lit: something is there at all. */
  frame(dt, { fail = 0, swing = 0, lit = true }) {
    const { kit, levels } = this, { ink, lights } = kit, tone = fail > 0.3 ? ink.red : kit.dark ? ink.pale : ink.violet; let sum = 0;
    levels.forEach((l, i) => { levels[i] = near(l, this.goal[i], 1.6, dt * kit.pace); sum += levels[i]; });
    if (!kit.still) this.run += dt * (0.012 + 0.006 * sum) * Math.sqrt(kit.pace); this.uniforms.uRun.value = this.run;
    if (!lit) return; const w = Math.min(1.2, kit.work), flow = 0.8 + w * 2.6;
    lights.beam(this.source, this.at[0], 0.3, 0.09 + 0.12 * levels[0], tone, 0.14 + 0.4 * levels[0], 'flow', flow);
    if (!kit.dark) { this.#ribbon(fail, flow); return; }
    for (let i = 0; i < 6; i++) {
      const l = levels[i], wide = 0.07 + 0.3 * l; lights.beam(this.at[i], this.at[i + 1], wide, wide, tone, 0.13 + 0.42 * l + (i === 5 ? swing * 0.4 : 0),
        'flow', flow);
      if (l > 0.05) lights.beam(this.at[i], this.at[i + 1], wide * 5, wide * 5, tone, 0.09 * l, 'line');           // the haze it lights up
    }
  }
  /** On the light page light is colour: a soft wide band, as wide as much went through, with a white core. */
  #ribbon(fail, flow) {
    const { levels } = this, { ink, lights } = this.kit;
    levels.subarray(0, 6).forEach((l, i) => { const a = this.at[i], b = this.at[i + 1], wide = 0.42 + 1.15 * l;
      lights.beam(a, b, wide, wide, fail > 0.3 ? ink.red : ink.station(STOPS[i + 1]), 0.2 + 0.3 * l, 'line');
      lights.beam(a, b, 0.12 + 0.3 * l, 0.12 + 0.3 * l, ink.pale, 0.55 + 0.4 * l, 'flow', flow); });
  }
}
