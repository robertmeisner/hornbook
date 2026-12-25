// train.js: the landing. The finished trees go once around the planet; along the railway stands one lamp for each test file, lit when it has passed.
import * as THREE from 'three';
import { DECK, GATE, HOUSE, RAD, TRACK, lampsFor, placeOf, pointAt, trainAngle } from './places.js';
import { skyward, stand } from './shape.js';
import { trainParts } from './village-shapes.js';

const WAGONS = 12,
  GAP = 7.7,
  SIZE = 1.28,
  ROWS = [
    [0.4, -0.02],
    [0.4, -0.12],
    [0.37, 0.08],
    [-0.37, 0.08],
  ],
  IDLE = 0.018,
  CLEAR = 34, // degrees around the railway that the sign at the gate keeps for itself
  PLACE = {};
const M = new THREE.Matrix4(),
  E = new THREE.Matrix4(),
  V = new THREE.Vector3(),
  W = new THREE.Vector3(),
  PAINT = new THREE.Color(),
  DARK = new THREE.Color('#6d648f');
const LAMP = {
  v: /* glsl */ `attribute float aNumber; uniform float uLit, uAll, uBad, uSeen; varying vec3 vC; varying float vOn;
    void main() {
      vec4 m = modelViewMatrix * vec4(position, 1.); gl_Position = projectionMatrix * m; float f = aNumber / uAll; vOn = step(aNumber + .5, uLit);
      float fresh = vOn * smoothstep(30., 0., uLit - aNumber), bad = step(.5, uBad) * vOn * step(uLit - uBad - 5.5, aNumber);
      vC = f < .5 ? mix(uMag, uVio, f * 2.) : mix(uVio, uCya, f * 2. - 1.); vC = mix(mix(vC, uGold, fresh * .8), uRed, bad);
      gl_PointSize = max(1.6, uPx / -m.z * (vOn > .5 ? .27 + .12 * fresh + .3 * bad * (.75 + .25 * sin(uTime * 3.)) : .07)) * uSeen; }`,
  f: /* glsl */ `varying vec3 vC; varying float vOn;
    void main() { float r = length(gl_PointCoord * 2. - 1.); if (r > 1.) discard;
      if (vOn < .5) { gl_FragColor = mix(vec4(.42, .36, .62, .8), vec4(.55, .5, .72, .9), uDay) * smoothstep(1., .6, r); return; }
      float core = smoothstep(.5, .3, r), halo = pow(1. - r, 2.) * .7; vec3 c = mix(vC, vec3(1.), .45 * smoothstep(.35, 0., r) * (1. - .6 * uDay));
      gl_FragColor = vec4(c * core + vC * halo * (1. - core), max(core, halo * (.3 + .7 * uDay))); }`,
};

export class Train {
  constructor(kit, look, marks) {
    this.kit = kit;
    this.marks = marks;
    const p = trainParts(),
      dyed = { colour: true, cast: true };
    this.landing = null;
    this.share = 0;
    this.goal = 0;
    this.count = 0;
    this.after = null;
    this.run = 0;
    this.house = pointAt(HOUSE.p, HOUSE.a, 1.3, new THREE.Vector3());
    this.engine = kit.crowd(p.engine.build(), look.solid, 1, dyed);
    this.wagon = kit.crowd(p.wagon.build(), look.solid, WAGONS, { cast: true });
    this.wheels = kit.crowd(p.wheels.build(), look.solid, WAGONS + 1);
    this.uniforms = { uLit: { value: 0 }, uAll: { value: 1 }, uBad: { value: 0 }, uSeen: { value: 1 } };
    this.number = 0;
    this.lamps = null;
    this.light = kit.light(LAMP, this.uniforms);
    this.at = new THREE.Vector3();
    this.thing = { id: 'landing', at: this.at, size: 0.9, anchor: new THREE.Vector3(), side: 'below' };
  }
  /** A lamp for each test file, in four rows along the viaduct; with very many files one lamp stands for several. */
  #lamps(files) {
    const n = lampsFor(files);
    if (n === this.number) return;
    this.number = n;
    if (this.lamps) this.kit.drop(this.lamps);
    const pos = new Float32Array(n * 3),
      num = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const [z, y] = ROWS[i % 4];
      stand(TRACK, trainAngle((Math.floor(i / 4) + 0.5) / Math.ceil(n / 4)), DECK, 0, 1, M);
      V.set(0, y, z)
        .applyMatrix4(M)
        .toArray(pos, i * 3);
      num[i] = i;
    }
    const g = this.kit.own(new THREE.BufferGeometry());
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aNumber', new THREE.BufferAttribute(num, 1));
    this.lamps = new THREE.Points(g, this.light);
    this.lamps.frustumCulled = false;
    this.lamps.renderOrder = 3;
    this.kit.scene.add(this.lamps);
    this.uniforms.uAll.value = n;
  }
  /** What is told about the landing. Without numbers (in the past they are not recorded) the train drives, and no lamp says how far it is. */
  set(landing, instant) {
    const old = this.landing;
    this.landing = landing;
    this.known = Boolean(landing?.tests) || (landing?.share ?? null) !== null;
    if (landing) {
      const t = landing.tests;
      this.goal = t?.total ? t.done / t.total : (landing.share ?? 0);
      this.count = Math.min(WAGONS, landing.tasks.length);
      this.#lamps(t?.total || this.number || 600);
      if (!old || old.key !== landing.key) {
        this.share = instant && this.known ? this.goal : 0;
        this.after = null;
        this.run = instant ? 0.55 : 0;
      } else if (instant) this.share = this.goal;
    } else {
      if (!this.number) this.#lamps(600);
      if (instant) {
        this.share = 0;
        this.count = 0;
        this.after = null;
      } else if (old && !this.after) this.after = 'home';
    }
  }
  /** landed: it drives the rest of the way; dropped: it rolls back. */
  end(how) {
    this.after = how;
  }
  #place() {
    return this.known || !this.landing ? this.share : this.run % 1;
  }
  /** The place of a task on its wagon; more tasks than wagons sit side by side. */
  seat(i, out) {
    const n = Math.max(1, this.landing?.tasks.length ?? 1),
      per = Math.ceil(n / WAGONS),
      w = Math.floor(i / per),
      k = ((i % per) - (per - 1) / 2) * 0.3;
    return pointAt(TRACK, this.#angle(w + 1) + k / 8 / RAD, DECK + 0.29 * SIZE, out);
  }
  #angle(i) {
    return trainAngle(this.#place()) - (i ? i * GAP + 1.4 : 0);
  }

  frame(dt) {
    const { kit, landing, uniforms: u } = this,
      { ink } = kit,
      bad = Boolean(landing?.failed.length),
      drives = landing && !bad && !kit.still;
    if (landing) {
      this.share = kit.still ? this.goal : kit.near(this.share, this.goal, 1.3 * kit.pace, dt);
      if (drives) this.run += dt * IDLE * kit.pace * 2;
    } else if (this.after) {
      if (!this.known) this.share = this.run % 1;
      this.known = true;
      const to = this.after === 'landed' ? 1 : 0;
      this.share = kit.near(this.share, to, 1.6 * kit.pace, dt);
      if (Math.abs(this.share - to) < 0.004 || kit.still) {
        this.after = null;
        this.share = 0;
        this.count = 0;
      }
    }
    const shown = landing || this.after,
      lit = shown && this.known ? this.share * this.number : 0;
    u.uLit.value = lit;
    u.uBad.value = bad ? Math.max(1, landing.failed.length) : 0;
    this.engine.begin();
    this.wagon.begin();
    this.wheels.begin();
    const place = (i) => stand(TRACK, this.#angle(i), DECK + 0.04 + (drives ? Math.sin(kit.t * 9 + i * 1.7) * 0.008 : 0), 0, SIZE, M);
    this.engine.put(place(0), bad ? ink.red : shown ? ink.magenta : PAINT.copy(DARK).lerp(ink.magenta, 0.35));
    this.wheels.put(M);
    E.copy(M);
    for (let i = 1; i <= (shown ? this.count : 0); i++) {
      this.wagon.put(place(i));
      this.wheels.put(M);
    }
    for (const c of [this.engine, this.wagon, this.wheels]) c.end();
    this.at.set(0, 0.45, 0).applyMatrix4(E);
    if (shown && !bad) {
      V.set(0.62, 0.36, 0).applyMatrix4(E);
      W.set(2.6, 0.1, 0).applyMatrix4(E);
      kit.lights.glow(V, 0.5, ink.gold, 0.8);
      kit.lights.beam(V, W, 0.05, 0.4, ink.gold, 0.35, 'pillar');
    }
    if (bad) this.#alarm(ink.red);
  }
  /** A failed test: the train stands, and a red light over it is seen from the other side of the planet too. */
  #alarm(red) {
    const { lights } = this.kit;
    this.marks.ring(this.at, 1.5, red, -0.28);
    skyward(this.at, 8, V);
    lights.beam(this.at, V, 0.55, 0.2, red, 0.9, 'pillar');
    lights.glow(this.at, 2.4, red, 0.6, 'call');
    lights.glow(this.house, 0.7, red, 0.9, 'call');
  }
  /** Behind the planet the train is not seen: then the station house speaks for it. */
  tell(hidden) {
    const t = this.thing;
    t.at = hidden(this.at) ? this.house : this.at;
    t.side = 'below';
    if (this.kit.marked('landing') || t.at === this.house) {
      // over the smoke, when one looks at the train itself
      t.anchor.copy(t.at).setLength(t.at.length() + (t.at === this.house ? 0.6 : 1.9));
      t.side = 'above';
      return t;
    }
    // under the railway, below the first wagons, and never on the sign with the number of finished tasks
    const a = placeOf(this.at, PLACE).a - 1.5 * GAP,
      off = a - GATE.a;
    pointAt(TRACK + 7, Math.abs(off) < CLEAR ? GATE.a + (off < CLEAR * 0.4 ? -CLEAR : CLEAR) : a, 0.3, t.anchor);
    return t;
  }
  /** The smoke of the engine rises here. */
  chimney(out) {
    return out.set(0.33, 0.72, 0).applyMatrix4(E);
  }
  get driving() {
    return Boolean(this.landing || this.after) && !this.landing?.failed.length;
  }
}
