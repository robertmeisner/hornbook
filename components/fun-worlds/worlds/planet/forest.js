// forest.js: the finished work. One plant for each finished task, day after day around the planet; what is finished while one watches blooms along the railway.
import * as THREE from 'three';
import { forest, height, pointAt } from './places.js';
import { stand } from './shape.js';
import { forestParts } from './tree-shapes.js';

const SPARE = 300,
  DAY = 864e5,
  JUBILEE = 500,
  M = new THREE.Matrix4(),
  COL = new THREE.Color();
/** Neighbouring days have different greens, so that a day is a stripe one can see. */
const GREENS = {
  dark: ['#5fd3b2', '#3f9fae', '#7fe0c0', '#5a83c9', '#48b89c', '#8a86e0', '#66c7c9'],
  light: ['#4fc4a2', '#4a9fc0', '#76d6b6', '#6f8fd8', '#46b096', '#9690e8', '#5fc0cc'],
};
const PETALS = ['#ff7ab8', '#a98bff', '#6bd3ff', '#ffc4de', '#c9b6ff'];

const LIT = {
  head: '@in float aLit, aBorn; varying float vLit, vYoung, vHigh; uniform float uLit;',
  // a new plant comes out of the ground, too large for a moment
  vertex: `vLit = aLit; vHigh = position.y; float age = uNow - aBorn, pop = age > 3. ? 1. : 1. - cos(age * 5.) * exp(-age * 2.6);
    vYoung = smoothstep(4., 0., age); transformed *= max(pop, .001) * (1. + .35 * aLit * uLit);`,
  paint: `diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.2, .16, .38), uLit * (1. - vLit) * .62);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(1., .55, .12), vLit * uLit);
    shine = max(shine, max(vLit * uLit * .55, vYoung * .7)) * (1. - uLit * (1. - vLit));
    tone = mix(diffuseColor.rgb * 1.2, mix(vec3(.85, .3, .05), vec3(1.25, .95, .4), smoothstep(.1, .85, vHigh)), vLit * uLit);`,
};
const TIP = {
  v: /* glsl */ `attribute vec2 aTip; uniform float uCount, uDim; varying vec3 vC; varying float vA;
    void main() { vec4 m = modelViewMatrix * vec4(position, 1.); gl_Position = projectionMatrix * m; float k = aTip.y, h = fract(k * 7.);
      vC = h < .34 ? uMag : h < .67 ? uGold : uCya; vA = (.65 + .35 * sin(uTime * (.8 + k * 1.4) + k * 50.)) * (1. - uDim);
        gl_PointSize = step(aTip.x, uCount) * max(1.5, uPx * .2 / -m.z); }`,
  f: /* glsl */ `varying vec3 vC; varying float vA;
    void main() { float r = length(gl_PointCoord * 2. - 1.); if (r > 1.) discard; float core = smoothstep(.42, .2, r), halo = pow(1. - r, 2.5) * .5;
      gl_FragColor = vec4((mix(vC, vec3(1.), .35) * core + vC * halo) * vA, max(core * .9, halo * uDay) * min(1., vA * 2.)); }`,
};

export class Forest {
  /** count: how many are finished, also those the list does not name. time: the last moment known, for the feast days. */
  constructor(kit, look, { book, count, time }) {
    const n = (this.n = Math.max(book.list.length, count)),
      list = book.list;
    this.kit = kit;
    this.book = book;
    this.plan = forest(n, SPARE);
    this.count = 0;
    this.lamps = kit.lamps({ spare: Math.max(0, n - list.length) + SPARE });
    const all = n + SPARE;
    this.places = new Float32Array(all * 3);
    this.born = new THREE.InstancedBufferAttribute(new Float32Array(all).fill(-99), 1);
    const parts = forestParts(),
      day = new Map(book.days.map((d, i) => [d.day, i])),
      last = list.at(-1)?.time ?? time;
    this.size = new Float32Array(all);
    this.stripe = new Int16Array(all);
    this.tree = this.#mesh(parts.tree.build(), n, 0, look);
    this.flower = this.#mesh(parts.flower.build(), SPARE, n, look);
    for (let i = 0; i < all; i++) {
      const p = this.plan.p[i],
        a = this.plan.a[i],
        h = kit.hash(list[i]?.key ?? `n${i}`),
        late = list[i]?.time ? last - list[i].time : Infinity,
        gold = i < n && (i + 1) % JUBILEE === 0,
        up = height(p, a);
      // the young ones are smaller, every five hundredth is golden and large
      const s = (this.size[i] =
        i >= n ? 0.95 + h * 0.4 : (gold ? 2 : (late < DAY ? 0.72 : late < 7 * DAY ? 0.86 : 1) * (0.78 + h * 0.4)) * this.plan.size * 0.96);
      this.stripe[i] = gold ? -1 : (day.get(list[i]?.day ?? null) ?? i % 7);
      stand(p, a, up - 0.02, h * 360, s, M);
      const mesh = i < n ? this.tree : this.flower;
      mesh.setMatrixAt(i < n ? i : i - n, M);
      if (i >= n) mesh.setColorAt(i - n, COL.set(PETALS[Math.floor(h * PETALS.length)]));
      const at = pointAt(p, a, up + 0.4 * s, AT);
      this.places[i * 3] = at.x;
      this.places[i * 3 + 1] = at.y;
      this.places[i * 3 + 2] = at.z;
    }
    this.dress(kit.look);
    this.#tips(new Date(time));
    kit.scene.add(this.tree, this.flower);
  }
  #mesh(shape, n, from, look) {
    shape.setAttribute('aLit', from ? new THREE.InstancedBufferAttribute(this.lamps.attribute.array.subarray(from), 1) : this.lamps.attribute);
    if (!from) this.first = this.lamps.attribute;
    shape.setAttribute('aBorn', from ? new THREE.InstancedBufferAttribute(this.born.array.subarray(from), 1) : this.born);
    this.material ??= look.make({ uniforms: this.lamps.uniforms, ...LIT });
    const m = new THREE.InstancedMesh(shape, this.material, Math.max(1, n));
    m.count = 0;
    m.frustumCulled = false;
    return m;
  }
  /** A light in the top of every tree of the last two days; from 20 December to 6 January in all of them. */
  #tips(now) {
    const feast = (now.getMonth() === 11 && now.getDate() >= 20) || (now.getMonth() === 0 && now.getDate() <= 6),
      pos = [],
      tip = [],
      last = this.book.list.at(-1)?.time ?? 0;
    for (let i = 0; i < this.n; i++) {
      const young = last - (this.book.list[i]?.time ?? 0) < 2 * DAY;
      if (!young && !feast) continue;
      const k = (0.86 * this.size[i]) / 0.4,
        j = i * 3;
      const p = this.plan.p[i],
        a = this.plan.a[i],
        at = pointAt(p, a, height(p, a) + 0.4 * k, AT);
      pos.push(at.x, at.y, at.z);
      tip.push(i + 1, this.kit.hash(`t${i}`));
      if (feast && i % 2) {
        const h = this.kit.hash(`s${i}`) * 6.3,
          x = this.places;
        pos.push(x[j] + Math.cos(h) * 0.12, x[j + 1], x[j + 2] + Math.sin(h) * 0.12);
        tip.push(i + 1, h / 6.3);
      }
    }
    this.tipLight = { uCount: { value: 0 }, uDim: { value: 0 } };
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('aTip', new THREE.Float32BufferAttribute(tip, 2));
    this.tips = new THREE.Points(g, this.kit.light(TIP, this.tipLight));
    this.tips.frustumCulled = false;
    this.tips.renderOrder = 3;
    this.tips.visible = pos.length > 0;
    this.kit.scene.add(this.tips);
  }
  dress(look) {
    const greens = GREENS[look] ?? GREENS.dark;
    for (let i = 0; i < this.n; i++)
      this.tree.setColorAt(
        i,
        this.stripe[i] < 0 ? COL.set('#ffcf6a') : COL.set(greens[this.stripe[i] % greens.length]).offsetHSL(0, 0, (this.kit.hash(i) - 0.5) * 0.09),
      );
    if (this.tree.instanceColor) this.tree.instanceColor.needsUpdate = true;
  }
  /** How many are finished at the moment that is shown. They come out of the ground when somebody watches. */
  show(count, instant) {
    const n = Math.min(count, this.n + SPARE),
      old = this.count;
    if (n === old) return;
    this.count = n;
    if (!instant && !this.kit.still) {
      for (let i = old; i < n; i++) this.born.array[i] = this.kit.now + 0.9 / this.kit.pace;
      this.#send(this.born, this.flower.geometry.attributes.aBorn);
    }
    this.tree.count = Math.min(n, this.n);
    this.flower.count = Math.max(0, n - this.n);
    this.tipLight.uCount.value = n;
  }
  #send(a, b) {
    a.needsUpdate = true;
    b.needsUpdate = true;
  }
  light(ids) {
    this.lamps.set(ids);
    this.#send(this.lamps.attribute, this.flower.geometry.attributes.aLit);
  }
  frame(dt) {
    this.lamps.frame(dt);
    this.tipLight.uDim.value = this.lamps.uniforms.uLit.value;
  }
  /** The place of one finished task, or null. */
  spot(key, out) {
    const f = this.book.get(key),
      i = f && f.n <= this.places.length / 3 ? (f.n - 1) * 3 : -1;
    if (i < 0) return null;
    out.x = this.places[i];
    out.y = this.places[i + 1];
    out.z = this.places[i + 2];
    return out;
  }
  /** The middle of a day: { p, a } of its stripe and how wide it is, in degrees. */
  day(id) {
    const d = this.book.days.find((x) => x.id === id);
    if (!d) return null;
    const a = this.plan.a,
      from = a[d.from],
      to = a[Math.min(d.from + d.count, a.length) - 1];
    return { a: (from + to) / 2, wide: Math.abs(to - from) };
  }
}
const AT = {};
