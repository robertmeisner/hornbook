// heart.js: the prism (the main branch) and the ring of test files around it, which is a landing.
import * as THREE from 'three';
import { clamp, near } from '../../stage/kit/ease.js';
import { BLADES, PRISM, SEEDS } from './glass.js';
import { RING } from './places.js';
import { bladesOf } from './ring.js';
import { bladeShape, prismShape } from './shapes.js';

const CANDLES = 1.8;                                                 // seconds of the wave on a feast day
const BURN = 8;                                                      // shortcut: so many failed blades get a pillar; more of them are red blades only

export class Heart {
  /** ring: false for the prism of another project, which never shows its test files. */
  constructor(kit, { sky, dim, at = [0, 0, 0], scale = 1, turn = 0.3, ring = true }) {
    this.kit = kit; this.turn = turn; this.landing = null;
    this.goal = this.done = this.open = this.fail = this.flash = this.drop = this.swing = this.feast = this.hush = 0;
    this.uniforms = { uSky: { value: sky }, uDim: dim, uInv: { value: new THREE.Matrix4() }, uTurn: { value: new THREE.Matrix3() },
      uSeeds: { value: Array.from({ length: SEEDS }, () => new THREE.Vector4()) },
      uSeedC: { value: Array.from({ length: SEEDS }, () => new THREE.Color()) }, uCols: { value: 1 }, uRows: { value: RING.rows } };
    for (const k of ['uFlow', 'uKnown', 'uShare', 'uOpen', 'uFail', 'uFlash', 'uSwing', 'uDone', 'uDrop', 'uFeast', 'uHush', 'uSpread', 'uShake', 'uThrow'])
      this.uniforms[k] = { value: 0 };
    this.root = new THREE.Group(); this.root.position.set(...at); this.root.scale.setScalar(scale); kit.scene.add(this.root);
    this.prism = new THREE.Mesh(prismShape(), kit.solid(PRISM, this.uniforms)); this.prism.renderOrder = 3; this.root.add(this.prism);
    this.spin = new THREE.Matrix4(); this.seeds = 0; this.wound = new THREE.Vector3();                // where the first failed test stands
    this.shown = bladesOf({ tests: null, share: null, failed: [] }); if (ring) this.#blades();
  }
  /** The ring for the test files that `shown` tells of. */
  #blades() {
    const { blades: n, failed } = this.shown, u = this.uniforms;
    if (this.ring?.geometry.instanceCount !== n) {
      const rows = n > 2400 ? 12 : n < 60 ? 1 : RING.rows; u.uRows.value = rows; u.uCols.value = Math.ceil(n / rows); this.kit.drop(this.ring);
      this.ring = new THREE.Mesh(bladeShape(n), this.blades ??= this.kit.light(BLADES, u)); this.ring.frustumCulled = false; this.ring.position.z = -0.6;
      this.ring.renderOrder = 2; this.ring.visible = false; this.root.add(this.ring);
    }
    const bad = this.ring.geometry.attributes.aBad; bad.array.fill(0); for (const i of failed) bad.array[i] = 1; bad.needsUpdate = true;
  }
  #bladeAt(i, out) { const u = this.uniforms, rows = u.uRows.value, col = Math.floor(i / rows), a = Math.PI / 2 - (col + 0.5) / u.uCols.value * Math.PI * 2,
    r = RING.inner + (i - col * rows) * RING.step; return out.set(Math.cos(a) * r, Math.sin(a) * r, -0.6).applyMatrix4(this.root.matrixWorld); }

  set(landing, instant) {
    this.landing = landing;
    if (landing) { this.shown = bladesOf(landing, this.shown.files); this.#blades(); this.uniforms.uKnown.value = this.shown.known ? 1 : 0; }
    this.goal = landing ? this.shown.ran : 0;
    if (instant) { this.done = this.goal; this.open = landing ? 1 : 0; this.fail = landing?.failed.length ? 1 : 0; }
  }
  /** Something is over: 'landed' flashes, 'dropped' scatters the ring. */
  play(kind) { const k = this.kit.still ? 0.35 : this.kit.pace > 1 ? 0.75 : 1; if (kind === 'landed') this.flash = k;
    else if (kind === 'dropped') this.drop = k; else this.swing = 1; }
  /** A feast day: one wave of candle light over the blades whose files have passed. Never over a failure. */
  candles() { if (this.landing?.failed.length || this.feast || this.kit.still) return; this.feast = 0.001; }
  /** The tasks inside: lights in the glass. Answers false when there is no room for one more. */
  seed(at, colour, strength) { if (this.seeds >= SEEDS) return false; const s = this.uniforms.uSeeds.value[this.seeds]; V.copy(at); this.prism.worldToLocal(V);
    s.set(V.x, V.y, V.z, strength + this.flash * 2); this.uniforms.uSeedC.value[this.seeds++].copy(colour); return true; }

  frame(dt, t) {
    const { kit, uniforms: u, landing: l } = this, p = this.prism;
    this.open = near(this.open, l ? 1 : 0, l ? 2.4 : 1.6, dt); if (l) this.done = kit.still ? this.goal : near(this.done, this.goal, 3.5, dt);
    this.fail = near(this.fail, l?.failed.length ? 1 : 0, 3, dt);
    for (const [k, rate] of [['flash', 1.7], ['drop', 1.6], ['swing', 1.1]]) this[k] = this[k] < 0.004 ? 0 : near(this[k], 0, rate, dt);
    if (this.feast && ((this.feast += dt / CANDLES) >= 1 || l?.failed.length)) this.feast = 0;
    this.hush = near(this.hush, l?.failed.length && kit.marked('landing') ? 1 : 0, 5, dt);     // who looks at a failure sees the failed blade first
    p.rotation.set(0.05 * Math.sin(t * 0.17), this.turn + 0.16 * Math.sin(t * 0.13), 0.02 * Math.sin(t * 0.21)); p.position.y = 0.25 * Math.sin(t * 0.3);
    this.root.updateMatrixWorld();
    u.uInv.value.copy(p.matrixWorld).invert(); u.uTurn.value.setFromMatrix4(this.spin.extractRotation(p.matrixWorld));
    u.uOpen.value = this.open; u.uDone.value = this.done; u.uShare.value = l && this.ring ? clamp(this.done / this.shown.blades) : 1;
    u.uFail.value = this.fail; u.uFlash.value = this.flash; u.uDrop.value = this.drop;
    // the same as far as it moves something: in reduced motion the blades stay where they belong, and only their light tells what happened
    const moves = kit.still ? 0 : 1; u.uSpread.value = moves ? this.open : 1; u.uShake.value = this.flash * moves; u.uThrow.value = this.drop * moves;
    u.uSwing.value = this.swing * moves;
    u.uFeast.value = this.feast; u.uHush.value = this.hush; if (this.ring) this.ring.visible = this.open > 0.01 || this.feast > 0 || this.flash > 0;
    for (let i = this.seeds; i < SEEDS; i++) u.uSeeds.value[i].w = 0; this.seeds = 0;
    if (!this.ring || !l?.failed.length) return;
    this.#bladeAt(this.shown.failed[0], this.wound);
    for (const i of this.shown.failed.slice(0, BURN)) this.#burns(this.#bladeAt(i, A), kit.lights, kit.ink.red);
  }
  dispose() { for (const x of [this.ring, this.prism, this.prism.material, this.blades]) this.kit.drop(x); this.root.removeFromParent(); }
  /** A failed test: its blade burns, and a red ray stands between it and the prism. */
  #burns(p, lights, red) {
    B.copy(p).sub(this.root.position).normalize().multiplyScalar(26).add(p); lights.beam(p, B, 0.4, 0.1, red, this.fail, 'pillar');
    lights.beam(this.root.position, p, 0.05, 0.16, red, this.fail * 0.8, 'line'); lights.glow(p, 5.5, red, this.fail, 'call', 0.3);
  }
}
const V = new THREE.Vector3(), A = new THREE.Vector3(), B = new THREE.Vector3();
