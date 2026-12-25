// train.js: the landing. The finished trees go once around the planet; along the railway stands one lamp for each test file, lit when it has passed.
import * as THREE from 'three';
import { DECK, HOME, RAD, TRACK, lampsFor, pointAt, trainAngle } from './places.js';
import { PINK } from './material.js';
import { skyward, stand } from './shape.js';
import { trainParts } from './rail-shapes.js';
import { engineAt, houseAt, landingName } from './stands.js';
import { hidden, trainHidden } from './views.js';

const WAGONS = 12,
  GAP = 7.7,
  SIZE = 1.28,
  ROWS = [
    [0.4, -0.02],
    [0.4, -0.12],
    [0.37, 0.08],
    [-0.37, 0.08],
  ],
  IDLE = 0.018;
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
      vC = f < .5 ? mix(uVio, uCya, f * 2.) : mix(uCya, uMint, f * 2. - 1.); vC = mix(mix(vC, uMint, fresh * .8), uRed, bad);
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
    this.candle = look.candle;
    this.marks = marks;
    const p = trainParts(),
      dyed = { colour: true, cast: true };
    this.landing = null;
    this.share = 0; // where the train is, whatever is told: it only ever drives on from here
    this.goal = 0;
    this.known = false;
    this.count = 0;
    this.after = null;
    this.house = houseAt(new THREE.Vector3());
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
    if (landing) {
      const t = landing.tests,
        other = old?.key !== landing.key;
      this.known = Boolean(t) || (landing.share ?? null) !== null;
      this.goal = t?.total ? t.done / t.total : (landing.share ?? 0);
      this.count = Math.min(WAGONS, landing.tasks.length);
      this.#lamps(t?.total || this.number || 600);
      if (other) this.after = null;
      if (instant) this.share = this.known ? this.goal : other ? 0.55 : this.share;
      else if (other && this.share > HOME / 2) this.share -= HOME; // the shorter way back to the start
    } else {
      if (!this.number) this.#lamps(600);
      if (instant) {
        this.share = 0;
        this.count = 0;
        this.after = null;
      } else if (old && !this.after) this.after = 'home';
    }
  }
  /** landed: it drives the rest of the way and home; dropped: it rolls back. */
  end(how) {
    this.after = how;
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
    return trainAngle(this.share) - (i ? i * GAP + 1.4 : 0);
  }

  frame(dt) {
    const { kit, landing, uniforms: u } = this,
      { ink } = kit,
      bad = Boolean(landing?.failed.length),
      drives = landing && !bad && !kit.still;
    if (landing) {
      if (this.known) this.share = kit.still ? this.goal : kit.near(this.share, this.goal, 1.3 * kit.pace, dt);
      else if (drives) this.share = (this.share + dt * IDLE * kit.pace * 2) % HOME;
    } else if (this.after) {
      if (this.after === 'landed') this.goal = 1;
      const to = this.after === 'landed' ? HOME : 0;
      this.share = kit.near(this.share, to, 1.6 * kit.pace, dt);
      if (Math.abs(this.share - to) < 0.004 || kit.still) {
        this.after = null;
        this.share = 0;
        this.count = 0;
      }
    }
    const shown = landing || this.after,
      lit = shown && this.known ? Math.max(0, Math.min(this.share, this.goal)) * this.number : 0; // never more than passed, wherever the train still is
    u.uLit.value = lit;
    u.uBad.value = bad ? Math.max(1, landing.failed.length) : 0;
    this.engine.begin();
    this.wagon.begin();
    this.wheels.begin();
    const place = (i) => stand(TRACK, this.#angle(i), DECK + 0.04 + (drives ? Math.sin(kit.t * 9 + i * 1.7) * 0.008 : 0), 0, SIZE, M);
    this.engine.put(place(0), bad ? ink.red : shown ? PINK : PAINT.copy(DARK).lerp(PINK, 0.35));
    this.wheels.put(M);
    E.copy(M);
    for (let i = 1; i <= (shown ? this.count : 0); i++) {
      this.wagon.put(place(i));
      this.wheels.put(M);
    }
    for (const c of [this.engine, this.wagon, this.wheels]) c.end();
    engineAt(this.#angle(0), this.at);
    if (shown && !bad) {
      V.set(0.62, 0.36, 0).applyMatrix4(E);
      W.set(2.6, 0.1, 0).applyMatrix4(E);
      kit.lights.glow(V, 0.5, this.candle, 0.8);
      kit.lights.beam(V, W, 0.05, 0.4, this.candle, 0.35, 'pillar');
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
    if (this.thing.at === this.house) this.marks.ring(this.house, 1.75, red, -1.2);
  }
  /** The landing as a thing. Where the train is not seen the station house speaks for it (see landingName). eye: where one looks from. */
  tell(eye) {
    const t = this.thing,
      sight = { away: trainHidden(eye, this.at), hidden: (point) => hidden(eye, point), over: this.kit.marked('landing') },
      { house, side } = landingName(this.at, sight, t.anchor);
    t.at = house ? this.house : this.at;
    t.side = side;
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
