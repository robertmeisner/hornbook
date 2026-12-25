// clouds.js: the load of this computer as weather: clouds that go around the planet and keep off the names, and falling snow; and the steam of chimneys
// and engines.
import * as THREE from 'three';
import { R, RAD, dirOf } from './places.js';
import { SMOOTH, Shape, ball, into } from './shape.js';
import { points } from './sky.js';
import { MOST_CLOUDS, cloudAt, leaves, weatherOf } from './weather.js';

const LOOKS = { dark: ['#c3b6ef', '#fff2f8'], light: ['#d5cdf0', '#ffffff'] }; // the shade of a cloud, and its bright side
const SNOW = {
  v: /* glsl */ `attribute float aK; uniform float uFall; varying float vA; void main() {
    float h = fract(aK * 13. - uTime * (.05 + .03 * aK)); vec3 q = position + .03 * vec3(sin(uTime * .7 + aK * 30.), 0., cos(uTime * .6 + aK * 50.));
    vec4 m = modelViewMatrix * vec4(normalize(q) * (${R.toFixed(1)} + h * 4.4), 1.); gl_Position = projectionMatrix * m;
      vA = step(aK, uFall) * smoothstep(0., .08, h) * smoothstep(1., .8, h);
      gl_PointSize = uPx * (.05 + .05 * fract(aK * 77.)) / -m.z * step(aK, uFall); }`,
  f: /* glsl */ `varying float vA; void main() { float a = smoothstep(1., .3, length(gl_PointCoord * 2. - 1.)) * vA * .8;
    gl_FragColor = vec4(mix(vec3(.97, .96, 1.), vec3(1.), uDay) * a, a); }`,
};
const PUFFS = [-2, -1, 0, 1, 2].map((j) => [j * 0.42, j % 2 ? 0.02 : 0.12, 0.16 * Math.cos(j * 3), [0.62, 1.02, 1.3, 1, 0.6][j + 2]]);
const V = new THREE.Vector3(),
  M = new THREE.Matrix4(),
  N = new THREE.Matrix4(),
  COPY = new THREE.Matrix4(),
  COL = new THREE.Color(),
  WHITE = new THREE.Color('#ffffff');

export class Clouds {
  constructor(kit, look, camera) {
    Object.assign(this, { kit, look, camera, list: [], fall: { value: 0 }, now: weatherOf(null) });
    this.open = false; // the clouds go while somebody looks at finished work: they would hide it
    this.colours = { uCloud: { value: new THREE.Color() }, uLitCloud: { value: new THREE.Color() } };
    kit.scene.add(points(kit, 1500, SNOW, { uFall: this.fall }, 4, (i) => dirOf(Math.acos(1 - 1.5 * ((i * 0.618034) % 1)) / RAD, i * 508.8, V)));
    this.puff = kit.crowd(
      new Shape().add(ball(0.5, 3), '#ffffff', null, SMOOTH).build(),
      look.make({
        uniforms: this.colours,
        head: 'uniform vec3 uCloud, uLitCloud;',
        paint:
          'float up = .5 + .5 * dot(normalize(vNormal), normalize((viewMatrix * vec4(.4, 1., .5, 0.)).xyz)); shine = .82; ' +
          'tone = mix(uCloud, uLitCloud, smoothstep(.2, .85, up)) * mix(vec3(1.), diffuseColor.rgb, .8);',
      }),
      260,
      { colour: true },
    );
    this.clouds = Array.from({ length: MOST_CLOUDS }, (_, i) => {
      const [h1, h2, h3] = ['c', 'h', 'z'].map((k) => kit.hash(k + i));
      return { h1, h2, size: 0.75 + h3 * 0.5, on: 0 };
    });
    this.weather = { id: 'extra:weather', at: new THREE.Vector3(), size: 0.9, label: false, words: { head: '', text: '' } };
  }
  set(computer) {
    this.now = weatherOf(computer);
    this.weather.words = { head: this.now.head, text: this.now.text };
  }
  dress() {
    const [shade, lit] = LOOKS[this.kit.look] ?? LOOKS.dark;
    this.colours.uCloud.value.set(shade);
    this.colours.uLitCloud.value.set(lit);
  }
  /** A small cloud of steam: from chimneys, the engine, the rocket. */
  steam(at, { size = 0.13, seconds = 2, up = 0.45, wild = 0.12 } = {}) {
    if (this.list.length > 170 || this.kit.still) return;
    const n = V.copy(at).normalize(),
      r = () => (this.kit.random() - 0.5) * wild * 2;
    this.list.push({
      at: new THREE.Vector3().copy(at),
      speed: new THREE.Vector3(n.x * up + r(), n.y * up + r(), n.z * up + r()),
      age: 0,
      seconds: seconds * (0.75 + this.kit.random() * 0.5),
      size,
    });
  }
  /** names: the points at which names hang now. */
  frame(dt, names) {
    const { kit, puff } = this;
    this.fall.value = kit.near(this.fall.value, this.now.snow, 1, dt);
    puff.begin();
    COL.set(this.colours.uCloud.value).lerp(WHITE, 1 - this.now.dull);
    this.clouds.forEach((c, i) => this.#cloud(c, i, dt, names));
    this.list = this.list.filter((q) => (q.age += dt) < q.seconds);
    for (const q of this.list) {
      const k = q.age / q.seconds;
      q.at.addScaledVector(q.speed, dt);
      q.speed.multiplyScalar(1 - dt * 0.8);
      puff.put(into(N, q.at.x, q.at.y, q.at.z, 0, 0, 0, q.size * (0.5 + k * 1.5) * (1 - k * k * k) * 2), WHITE);
    }
    puff.end();
  }
  #cloud(c, i, dt, names) {
    const { kit, camera, weather } = this,
      eye = camera.position;
    cloudAt(i, kit.t, c.h1, c.h2, V);
    const room = i < this.now.many && !this.open ? leaves(eye, V, names) : 0;
    c.on = kit.near(c.on, room, this.open ? 3 : 1.6, dt);
    if (!i) weather.hidden = c.on < 0.3;
    if (c.on < 0.02) return;
    const s = c.size * c.on * (kit.marked(weather.id) ? 1.12 : 1);
    if (!i) {
      weather.at.copy(V);
      weather.size = 0.8 * s;
    }
    M.makeRotationY(Math.atan2(eye.x, eye.z) + Math.sin(i) * 0.5).setPosition(V);
    for (const [x, y, z, k] of PUFFS) this.puff.put(COPY.copy(M).multiply(into(N, x * s, y * s, z * s, 0, 0, 0, k * s, k * s * 0.72, k * s * 0.95)), COL);
  }
}
