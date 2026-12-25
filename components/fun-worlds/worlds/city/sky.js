// sky.js: the air, the water that mirrors the city, the moon as it is on that day, and the hours that pass.
import { moonAge, moonName } from './calendar.js';
import { MOON, SKY, WATER } from './shade.js';

const SHARE = 0.5; // of the picture's size is enough for a mirror on moving water

export class Sky {
  constructor(kit, renderer, plan, uniforms) {
    const { THREE } = kit;
    Object.assign(this, { kit, renderer, uniforms, plan });
    kit.screen(SKY, uniforms);
    this.target = kit.own(new THREE.WebGLRenderTarget(8, 8, { depthBuffer: true, minFilter: THREE.LinearFilter }));
    this.eye = new THREE.PerspectiveCamera();
    this.eye.matrixAutoUpdate = false;
    this.eye.layers.set(1);
    this.age = { value: 0.5 };
    this.moon = new THREE.Mesh(
      kit.own(new THREE.PlaneGeometry(1, 1)),
      kit.light(MOON, { uAge: this.age, uSize: { value: 5 } }, { transparent: false, depthTest: false }),
    );
    this.moon.position.set(...plan.moon);
    this.arc = 0;
    this.moon.renderOrder = -5; // over the far water, under everything else
    this.moon.frustumCulled = false;
    kit.scene.add(this.moon);
    this.thing = { id: 'extra:moon', at: this.moon.position, size: 5, label: false, words: { head: '', text: '' } };
    this.water = new THREE.Mesh(
      kit.own(new THREE.PlaneGeometry(900, 900).rotateX(-Math.PI / 2)),
      kit.solid(WATER, { ...uniforms, uMirror: { value: this.target.texture } }),
    );
    this.water.renderOrder = -10;
    kit.scene.add(this.water);
    this.full = new THREE.Vector2(8, 8);
    this.flip = new THREE.Matrix4().makeScale(1, -1, 1);
    this.turn = new THREE.Matrix4().makeScale(-1, 1, 1);
    this.spot = new THREE.Vector3();
    this.isle = new THREE.Vector3();
    this.middle = { x: 0, z: -30 };
    this.clear = new THREE.Color();
  }
  size(w, h, ratio) {
    this.full.set(Math.floor(w * ratio), Math.floor(h * ratio));
    this.target.setSize(Math.max(8, Math.ceil(this.full.x * SHARE)), Math.max(8, Math.ceil(this.full.y * SHARE)));
    this.uniforms.uRes.value.copy(this.full);
  }
  show(state, instant) {
    this.hours = this.kit.daylight(state.time);
    this.age.value = moonAge(state.time);
    this.thing.words = { head: moonName(this.age.value), text: 'It hangs here as it really is on this day' };
    if (instant) this.#hour(1);
  }
  #hour(k) {
    const u = this.uniforms,
      { mix } = this.kit;
    u.uHour.value = mix(u.uHour.value, this.hours.day, k);
    u.uDusk.value = mix(u.uDusk.value, this.hours.dusk, k);
    u.uLate.value = mix(u.uLate.value, Math.exp(-(((this.hours.hour - 3.5) / 2) ** 2)), k);
    // the moon goes round once in a day: a replay of 24 hours carries it over the sea and back. It is at home in the middle of the afternoon
    const goal = ((this.hours.hour - 14.7) / 24) * Math.PI * 2;
    this.arc += Math.atan2(Math.sin(goal - this.arc), Math.cos(goal - this.arc)) * k;
    const [x, y, z] = this.plan.moon,
      wide = this.kit.tall ? 9 : 21;
    this.moon.position.set(x + Math.sin(this.arc) * wide, y + (1 - Math.cos(this.arc)) * wide * 0.2, z);
  }
  frame(dt, camera) {
    this.#hour(1 - Math.exp(-dt * 1.5));
    const p = this.spot.copy(this.moon.position).project(camera),
      full = 0.5 - 0.5 * Math.cos(this.age.value * Math.PI * 2);
    const c = this.isle.set(this.middle.x, 7, this.middle.z).project(camera);
    this.uniforms.uCity.value.set(c.x * 0.5 + 0.5, c.y * 0.5 + 0.5, 0.25 + 0.75 * Math.min(1.2, this.kit.work), 0);
    this.uniforms.uMoon.value.set(p.x * 0.5 + 0.5, p.y * 0.5 + 0.5, 0.03, 0.15 + 0.85 * full);
  }
  /**
   * The picture upside down, for the water, and then the picture itself. The mirrored eye looks through a glass turned left to right,
   * so that faces keep their fronts.
   */
  draw(scene, camera) {
    const r = this.renderer,
      e = this.eye,
      u = this.uniforms;
    e.matrixWorld.copy(this.flip).multiply(camera.matrixWorld).multiply(this.turn);
    e.matrixWorldInverse.copy(e.matrixWorld).invert();
    e.matrixWorldAutoUpdate = false;
    e.projectionMatrix.copy(camera.projectionMatrix);
    e.projectionMatrix.elements[8] *= -1;
    e.projectionMatrixInverse.copy(e.projectionMatrix).invert();
    r.getClearColor(this.clear);
    const alpha = r.getClearAlpha();
    u.uClip.value = 1;
    u.uRes.value.set(this.target.width, this.target.height);
    r.setClearColor(0, 0);
    r.setRenderTarget(this.target);
    r.render(scene, e);
    u.uClip.value = 0;
    u.uRes.value.copy(this.full);
    r.setClearColor(this.clear, alpha);
    r.setRenderTarget(null);
    r.render(scene, camera);
  }
}
