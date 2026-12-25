// kit.js: what a world is given besides the scene: colours, clocks, light, crowds, journeys, streams, letters. Each helper has a file of its own in kit/.
// WORLD.md names every call a world may use. What only the stage calls stands in `stageOnly` of its class; a test compares both.
import * as THREE from 'three';
import { Cast } from './kit/cast.js';
import * as ease from './kit/ease.js';
import { COMMON } from './kit/glsl.js';
import { Ink } from './kit/ink.js';
import { Lamps } from './kit/lamps.js';
import { Letters } from './kit/letters.js';
import { Lights } from './kit/lights.js';
import { melt } from './kit/melt.js';
import { makePath, travellers } from './kit/path.js';
import { Crowd, Pool } from './kit/pools.js';
import { Sparks } from './kit/sparks.js';
import { Streams } from './kit/streams.js';

const NAMES = { uMag: 'magenta', uVio: 'violet', uCya: 'cyan', uPale: 'pale', uMint: 'mint', uAmber: 'amber', uRed: 'red', uGold: 'gold', uBg: 'ground' };
/** Light of the kit: laid on the picture by `lay` of glsl.js, in the dark and in the light look alike. */
const LAID = { transparent: true, depthWrite: false, toneMapped: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor,
  blendDst: THREE.OneMinusSrcAlphaFactor };

export class Kit {
  static stageOnly = ['hover', 'chosen', 'setLook', 'tick', 'flush', 'dispose'];
  #owned = new Set(); #tone = new THREE.Color(); #lights = null; #sparks = null; #letters = null; #heard;

  constructor({ scene, look, still, tall, finished, heard = () => {} }) {
    this.#heard = heard;
    Object.assign(this, ease, { THREE, scene, still, tall, finished, melt, travellers, path: makePath });
    this.ink = new Ink(); this.random = ease.dice(7);
    this.t = 0;                                                     // seconds for calm motion that goes on by itself; stands still in reduced motion
    this.now = 0;                                                   // seconds for shows that were started; always runs
    // pace: 1, more in the replay; work: STATE.md, moving softly; quality: below 1 the computer is slow
    this.dt = 0; this.pace = 1; this.work = 0; this.quality = 1;
    this.hover = null; this.chosen = null;                          // the id under the pointer, the id somebody chose
    this.uniforms = { uTime: { value: 0 }, uNow: { value: 0 }, uDay: { value: 0 }, uPx: { value: 1 }, uWork: { value: 0 } };
    for (const [u, k] of Object.entries(NAMES)) this.uniforms[u] = { value: this.ink.seen[k] };
    this.setLook(look);
  }
  setLook(look) { this.look = look; this.dark = look !== 'light'; this.ink.set(look); this.uniforms.uDay.value = this.dark ? 0 : 1; }

  /** Is this thing pointed at or chosen? Nothing is never marked, also while nothing is pointed at. */
  marked(id) { return Boolean(id) && (this.hover === id || this.chosen === id); }
  /** A colour as it is seen on the screen, for own shaders. The answer is used again by the next call: copy it to keep it. */
  seen(colour) { this.#tone.copy(colour); return THREE.ColorManagement.enabled ? this.#tone.convertLinearToSRGB() : this.#tone; }
  /** Whatever has dispose() and is not in the scene (or was taken out of it): the stage disposes it with the world. Answers the same thing. */
  own(thing) { this.#owned.add(thing); return thing; }
  /** Dispose something before the end of the world, for example a shape that is built anew. */
  drop(thing) { if (!thing) return; thing.removeFromParent?.(); thing.geometry?.dispose(); thing.dispose?.(); this.#owned.delete(thing); }

  /** Asks the page for the sound of this name; 'page' is the only one. Whether anything is heard is up to the page and the person. */
  sound(name) { this.#heard(name); }

  // ----- materials: { v, f } are the two shaders; COMMON of glsl.js with its uniforms stands in front of both -----
  #material(shader, own, options) {
    return this.own(new THREE.ShaderMaterial({ vertexShader: COMMON + shader.v, fragmentShader: COMMON + shader.f, uniforms: { ...this.uniforms, ...own },
      ...options }));
  }
  /** Light: ends with gl_FragColor = lay(colour, strength). */
  light(shader, own = {}, options = {}) { return this.#material(shader, own, { ...LAID, ...options }); }
  /** Something solid with an own shader. */
  solid(shader, own = {}, options = {}) { return this.#material(shader, own, options); }
  /** A picture behind everything: f gets vAt, from -1 to 1 over the screen. */
  screen(f, own = {}) {
    const v = 'varying vec2 vAt; void main() { vAt = position.xy; gl_Position = vec4(position.xy, 1., 1.); }',
      material = this.#material({ v, f: `varying vec2 vAt; ${f}` }, own, { depthTest: false, depthWrite: false, toneMapped: false });
    const m = new THREE.Mesh(this.own(new THREE.PlaneGeometry(2, 2)), material); m.frustumCulled = false; m.renderOrder = -100; this.scene.add(m); return m;
  }

  // ----- many things -----
  /** Equal solid shapes in one call (pools.js). It is in the scene at once. */
  crowd(shape, material, max, options) { const c = this.own(new Crowd(shape, material, max, options)); this.scene.add(c.mesh); return c; }
  /** Equal shapes whose shader gets plain numbers. */
  pool(shape, layout, max, material, options) { const p = this.own(new Pool(shape, layout, max, material, options)); this.scene.add(p.mesh); return p; }
  /** Things that come, travel and leave (cast.js). */
  cast(options) { return new Cast({ still: this.still, ...options }); }
  /** The ways between the stations as lines of light (streams.js). */
  streams(paths, options) { const s = new Streams(this, paths, options); this.scene.add(s.root); return s; }
  /** Which finished tasks are lit (lamps.js). */
  lamps(options) { return new Lamps(this.finished, options); }

  // ----- one of each, made when it is first used -----
  get lights() { if (!this.#lights) { this.#lights = new Lights(this); this.scene.add(this.#lights.root); } return this.#lights; }
  get sparks() { if (!this.#sparks) { this.#sparks = new Sparks(this); this.scene.add(this.#sparks.root); } return this.#sparks; }
  get letters() { if (!this.#letters) { this.#letters = new Letters(this); this.scene.add(this.#letters.root); } return this.#letters; }

  // ----- called by the stage only -----
  /** Before the world draws its picture. px: pixels of the canvas for one unit at distance one. */
  tick(dt, { px, work, pace }) {
    this.dt = dt; this.now += dt; if (!this.still) this.t += dt; this.pace = pace; this.work = ease.near(this.work, work, 0.9 * pace, dt);
    const u = this.uniforms; u.uTime.value = this.t; u.uNow.value = this.now; u.uPx.value = px; u.uWork.value = this.work;
  }
  /** After it: the lights of this picture go to the graphics card. */
  flush() { this.#lights?.frame(); this.#sparks?.frame(); this.#letters?.frame(); }
  dispose() { for (const x of this.#owned) x.dispose?.(); this.#owned.clear(); }
}
