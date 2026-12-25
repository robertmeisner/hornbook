// sky.js: the sky as a cube, and once more with the finished work in it: that is what the glass bends.
import * as THREE from 'three';
import { BACK, SKY } from './glass.js';

const cube = () => new THREE.WebGLCubeRenderTarget(512, { generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });

export class Sky {
  constructor(kit, renderer) {
    this.kit = kit; this.renderer = renderer; this.old = true; this.plain = kit.own(cube()); this.full = kit.own(cube());
    this.uniforms = { uSky: { value: this.plain.texture }, uPulse: { value: 0 }, uGrain: { value: 1 } };
    this.room = new THREE.Scene(); this.room.add(new THREE.Mesh(kit.own(new THREE.BoxGeometry(10, 10, 10)), kit.solid(SKY, {}, { side: THREE.BackSide })));
    this.back = new THREE.Mesh(kit.own(new THREE.BoxGeometry(2, 2, 2)),
      kit.solid(BACK, this.uniforms, { side: THREE.BackSide, depthWrite: false, depthTest: false }));
    this.back.frustumCulled = false; this.back.renderOrder = -9; kit.scene.add(this.back);
    this.eyes = [new THREE.CubeCamera(0.1, 100, this.plain), new THREE.CubeCamera(12, 600, this.full)];
  }
  get texture() { return this.full.texture; }
  /** Bakes when the look or the finished work changed. shown: what of the scene is mirrored in the glass besides the sky. */
  bake(shown) {
    if (!this.old) return; this.old = false; const { scene, uniforms } = this.kit, was = scene.children.map((o) => o.visible), px = uniforms.uPx.value;
    this.eyes[0].update(this.renderer, this.room); for (const o of scene.children) o.visible = o === this.back || shown.includes(o);
    // the fine grain is for the screen: enlarged in the glass it would be blocks
    this.uniforms.uGrain.value = 0; uniforms.uPx.value = 380;
    this.eyes[1].update(this.renderer, scene); uniforms.uPx.value = px; this.uniforms.uGrain.value = 1;
    scene.children.forEach((o, i) => { o.visible = was[i]; });
  }
}
