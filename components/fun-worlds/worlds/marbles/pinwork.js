// pinwork.js: the pins of the drum, all of them one shape that the graphics card sets up: gold when a test file has passed, long and red when it failed.
import * as THREE from 'three';
import { hurtPins, pinNumbers } from './pins.js';
import { cyl } from './shapes.js';

const USUAL = 1024; // pins of a drum of which nobody knows how many files there are
const PIN = {
  v: /* glsl */ `attribute vec4 aPin; uniform vec3 uFrom; uniform float uLong, uRadius, uSpin, uDone, uCheer, uKnown, uAwake;
    uniform vec3 uFeast; varying vec3 vN, vV;
    varying vec4 vCol;
    void main() {
      float on = (1. - smoothstep(uDone - .5, uDone + .5, aPin.z)) * uKnown, bad = aPin.w;
      float a = aPin.y + uSpin, high = mix(.55 + .5 * on, 2.3, bad), thick = mix(.9 + .15 * on, 1.7, bad);
      vec3 out3 = vec3(0., cos(a), sin(a)), side = vec3(0., -sin(a), cos(a)), at = uFrom + vec3(aPin.x * uLong, 0., 0.) + out3 * (uRadius - .03);
      vec3 p = at + vec3(1., 0., 0.) * position.x * thick + out3 * position.y * high + side * position.z * thick;
        vN = vec3(normal.x, 0., 0.) + out3 * normal.y + side * normal.z;
      vV = cameraPosition - p; gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.);
      vec3 off = mix(mix(vec3(.30, .27, .46), vec3(.62, .57, .78), uDay), uPale * .8, (1. - uKnown) * .45 * uAwake);
      vCol = vec4(mix(mix(mix(off, uGold, on), uFeast, uCheer * .85), uRed, bad), max(uCheer * .7, bad * .9)); }`,
  f: /* glsl */ `uniform float uLinear; varying vec3 vN, vV; varying vec4 vCol;
    void main() { vec3 n = normalize(vN), v = normalize(vV), h = normalize(v + normalize(vec3(-.45, .72, .55)));
      vec3 c = vCol.rgb * (.42 + .75 * max(dot(n, normalize(vec3(-.45, .72, .55))), 0.)) + vec3(1., .92, .85) * pow(max(dot(n, h), 0.),
        18.) * .7 + vCol.rgb * vCol.a;
      gl_FragColor = vec4(mix(c, c * c, uLinear), 1.); }`,
};

export class Pins {
  constructor(kit, { x0, y, z, long, r }, linear) {
    this.kit = kit;
    this.uniforms = {
      uFrom: { value: new THREE.Vector3(x0, y, z) },
      uLong: { value: long },
      uRadius: { value: r },
      uSpin: { value: 0 },
      uDone: { value: 0 },
      uCheer: { value: 0 },
      uFeast: { value: new THREE.Color() },
      uKnown: { value: 1 },
      uAwake: { value: 0 },
      uLinear: linear,
    };
    this.material = kit.solid(PIN, this.uniforms, { toneMapped: false });
    this.#make(USUAL);
  }
  #make(n) {
    const { kit } = this;
    if (this.mesh) kit.drop(this.mesh);
    const shape = cyl(0.024, 0.036, 0.14, 5),
      g = new THREE.InstancedBufferGeometry();
    shape.translate(0, 0.07, 0);
    g.index = shape.index;
    g.setAttribute('position', shape.attributes.position);
    g.setAttribute('normal', shape.attributes.normal);
    g.setAttribute('aPin', (this.marks = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4)));
    g.instanceCount = n;
    this.mesh = new THREE.Mesh(g, this.material);
    this.mesh.frustumCulled = false;
    kit.scene.add(this.mesh);
    this.count = n;
  }
  /** One pin for each file; total: null when it is not on record. Answers the first pin that failed, or -1. from: how far the drum has turned. */
  set({ total, failed, from }) {
    const n = Math.max(1, failed, total ?? USUAL);
    if (n !== this.count) this.#make(n);
    const hurt = hurtPins(failed, n, from);
    this.marks.array.set(pinNumbers(n, hurt));
    this.marks.needsUpdate = true;
    return hurt.size ? Math.min(...hurt) : -1;
  }
  /** Is pin i one of the `done` gold ones? */
  passed(i, done) {
    const a = this.marks.array;
    return !a[i * 4 + 3] && a[i * 4 + 2] < done;
  }
}
