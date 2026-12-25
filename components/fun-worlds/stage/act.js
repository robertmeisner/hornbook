// act.js: one world on the stage with all that belongs to it: its scene, its eye, its kit and its way of turning colours into light. Two acts can stand
// side by side, so that the next world is made and warmed up while the last one still plays.
import * as THREE from 'three';
import { Kit } from './kit.js';
import { sweep } from './stage-sweep.js';

const LENS = { fov: [38, 52], near: 0.5, far: 900 };
const PICTURE = { managed: true, shadows: false, exposure: 1, tone: THREE.NoToneMapping };
const MUST = ['show', 'frame', 'things', 'view'];

export class Act {
  /** def: what a world exports, with its id and name; page: { look, still, tall, finished }; heard(name): it asks for a sound. Throws what the world throws, and leaves nothing behind then. */
  constructor(def, renderer, page, heard) {
    Object.assign(this, { def, renderer, look: page.look, tall: page.tall, book: page.finished });
    this.lens = { ...LENS, ...def.lens }; this.picture = { ...PICTURE, ...def.picture }; this.autoShadow = true;
    this.scene = new THREE.Scene(); this.camera = new THREE.PerspectiveCamera(this.fov, 1, this.lens.near, this.lens.far); this.wear();
    this.kit = new Kit({ scene: this.scene, ...page, heard });
    try {
      const live = this.live = def.create({ THREE, renderer, scene: this.scene, camera: this.camera, kit: this.kit, ...page });
      for (const call of MUST) if (typeof live?.[call] !== 'function') throw new Error(`create() answers without ${call}()`);
    } catch (error) { this.dispose(); throw error; }
    this.autoShadow = renderer.shadowMap.autoUpdate;               // a world may draw its shadows less often
  }
  get fov() { return this.lens.fov[this.tall ? 1 : 0]; }

  /** The renderer is one for all: before an act draws, it is set the way its world wants it. */
  wear() {
    const r = this.renderer, p = this.picture;
    THREE.ColorManagement.enabled = p.managed; r.outputColorSpace = p.managed ? THREE.SRGBColorSpace : THREE.LinearSRGBColorSpace;
    r.toneMapping = p.tone; r.toneMappingExposure = p.exposure; r.shadowMap.enabled = p.shadows; r.shadowMap.type = THREE.PCFShadowMap;
    r.shadowMap.autoUpdate = this.autoShadow; r.shadowMap.needsUpdate = true; r.setClearColor(0, 1); r.autoClear = true;
    r.setScissorTest(false); r.setRenderTarget(null);
  }
  size({ w, h, ratio, quality }) {
    this.camera.fov = this.fov; this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
    this.kit.tall = this.tall; this.kit.quality = quality; this.live.size?.({ w, h, ratio, tall: this.tall });
  }
  /** told: what the page told last; moments empty and instant set for a jump. */
  tell({ state, flows, since, moments, fast, instant }) {
    this.live.show(state, { work: state.work, flows, since, moments, past: state.past, fast, instant });
    if (instant) this.kit.work = state.work;
  }
  /** One picture; the eye stands already where it belongs. px: pixels of the canvas for one unit at distance one. */
  frame(dt, { px, work, pace }) {
    this.kit.tick(dt, { px, work, pace }); this.live.frame(dt, this.kit.t); this.kit.flush();
    if (this.live.draw) this.live.draw(this.renderer); else this.renderer.render(this.scene, this.camera);
  }
  /** The programs of the scene are on their way to the graphics card, beside whatever plays now. */
  warm() { this.renderer.compile(this.scene, this.camera); }

  /** Everything goes, also of a world that was only half made. One that breaks while it goes is not on show any more: only the console hears. */
  dispose() {
    for (const step of [() => this.live?.dispose?.(), () => this.kit.dispose(), () => sweep(this.scene), () => this.renderer.renderLists.dispose()]) {
      try { step(); } catch (error) { console.error(error); }
    }
    this.renderer.setRenderTarget(null);
  }
}
