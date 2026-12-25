// lamp.js: the room around the book: a warm lamp at night, soft daylight in the light look, and the colour of the desk in both.
import * as THREE from 'three';

const ROOM = {
  dark: {
    back: '#0c0819',
    desk: '#4d3690',
    key: '#ffe6c9',
    power: 3.7,
    sky: '#9a90ff',
    ground: '#8a57c8',
    fill: 1.35,
    rim: '#ff6fb8',
    rim2: '#46cfff',
    edge: 0.6,
    lift: 0.05,
    glow: 1.5,
    at: [-11, 26, 22],
    cone: 0.6,
  },
  light: {
    back: '#ddd5f2',
    desk: '#cbbfe9',
    key: '#fff3e4',
    power: 2.7,
    sky: '#f6f2ff',
    ground: '#d3bfee',
    fill: 1.75,
    rim: '#ffd0e8',
    rim2: '#d6f3ff',
    edge: 0.4,
    lift: 0,
    glow: 0.7,
    at: [-14, 26, 18],
    cone: 0.74,
  },
};

const MIST = { from: 62, deep: 73 }; // the desk ends in it
export class Lamp {
  constructor(kit, renderer, tall) {
    this.kit = kit;
    this.renderer = renderer;
    this.tall = tall;
    this.light = { lift: { value: 0 }, power: { value: 1 }, gold: { value: kit.ink.gold }, amber: { value: kit.ink.amber } };
    const s = kit.scene,
      k = (this.key = new THREE.SpotLight(0xffffff, 3, 0, 0.6, 0.95, 0));
    k.castShadow = true;
    k.shadow.mapSize.set(2048, 2048);
    Object.assign(k.shadow.camera, { near: 8, far: 75 });
    k.shadow.bias = -0.0012;
    k.shadow.normalBias = 0.06;
    k.shadow.radius = 3;
    this.fill = new THREE.HemisphereLight();
    this.rims = [
      [14, 7, -12],
      [-16, 6, -8],
    ].map((p) => {
      const l = new THREE.DirectionalLight();
      l.position.set(...p);
      return l;
    });
    s.add(k, k.target, this.fill, ...this.rims);
    s.background = new THREE.Color();
    s.fog = new THREE.Fog(0, MIST.from, MIST.from + MIST.deep);
    renderer.shadowMap.autoUpdate = false;
    this.count = 0;
  }
  /** desk: the material of the desk, which changes with the room; wide: other books lie around the big one and want light too. */
  set(look, desk, wide = false) {
    const r = ROOM[look] ?? ROOM.dark,
      f = this.tall ? 1.15 : 1;
    this.kit.scene.background.set(r.back);
    this.kit.scene.fog.color.set(r.back);
    desk.color.set(r.desk);
    this.key.color.set(r.key);
    this.key.intensity = r.power;
    this.key.position.set(...r.at.map((x) => x * f));
    this.key.angle = wide ? Math.max(0.82, r.cone) : r.cone;
    this.fill.color.set(r.sky);
    this.fill.groundColor.set(r.ground);
    this.fill.intensity = r.fill;
    this.rims[0].color.set(r.rim);
    this.rims[1].color.set(r.rim2);
    for (const l of this.rims) l.intensity = r.edge;
    this.light.lift.value = r.lift;
    this.light.power.value = r.glow;
    this.count = 0;
  }
  /**
   * The shadows are drawn for every second picture: nobody sees the difference, and it halves their cost. turns: only a page that turns is so fast that
   * it would fall into its own old shadow and flicker.
   * eye: over an open panel on a phone it stands far away; the mist steps back with it, so that it never lies on the book.
   */
  frame(eye, turns) {
    const { fog } = this.kit.scene;
    fog.near = Math.max(MIST.from, eye.length() + 14);
    fog.far = fog.near + MIST.deep;
    if (this.kit.still || turns || this.count++ % 2 === 0) this.renderer.shadowMap.needsUpdate = true;
  }
}
