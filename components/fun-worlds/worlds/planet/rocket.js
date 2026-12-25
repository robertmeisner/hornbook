// rocket.js: the versions. A new version goes up from the top of the planet, flies once around it and stays in its sky as a satellite.
import * as THREE from 'three';
import { PLAZAS, R, pointAt } from './places.js';
import { stand } from './shape.js';
import { rocket, satellite } from './rocket-shapes.js';

const SIZE = 1.45,
  SECONDS = 5.4,
  LIFT = 0.12, // the share of the flight in which it only rises, slowly
  TAIL = 0.24, // how much of the way behind it still shines: about a second
  KEPT = 16,
  PAD = PLAZAS.version,
  M = new THREE.Matrix4(),
  T = new THREE.Matrix4(),
  V = new THREE.Vector3(),
  D = new THREE.Vector3(),
  X = new THREE.Vector3(),
  Z = new THREE.Vector3(),
  P = {};
/** Straight up, down on the right, in front over the forest and below the village, up on the left and out of sight behind. */
const FLIGHT = [
  [PAD.p, PAD.a, 0.1],
  [PAD.p, PAD.a, 1.8],
  [22, 96, 3],
  [50, 88, 3.6],
  [78, 66, 3.3],
  [87, 32, 2.5],
  [89, -8, 2.4],
  [82, -52, 2.8],
  [62, -92, 3.6],
  [42, -145, 5],
  [32, 170, 6],
];
// the trail is one band that looks at the eye: bright and narrow behind the rocket, then wider, then gone
const TRAIL = {
  v: /* glsl */ `attribute vec3 aAlong; attribute vec2 aSpot; uniform float uRun; varying vec2 vQ;
    void main() { float old = (uRun - aSpot.x) / ${TAIL.toFixed(2)}; vQ = vec2(old, aSpot.y);
      vec4 m = modelViewMatrix * vec4(position, 1.); vec3 s = normalize(cross((modelViewMatrix * vec4(aAlong, 0.)).xyz, m.xyz));
      m.xyz += s * aSpot.y * (.1 + .42 * clamp(old, 0., 1.)); gl_Position = projectionMatrix * m; }`,
  f: /* glsl */ `varying vec2 vQ; void main() { if (vQ.x < 0. || vQ.x > 1.) discard; float left = 1. - vQ.x, y = abs(vQ.y);
      vec3 c = mix(uVio, mix(uMag, uPale, smoothstep(.75, 1., left)), smoothstep(0., .7, left));
      gl_FragColor = lay(c, (exp(-y * y * 4.5) - .011) * left * left * .95 * smoothstep(0., .04, vQ.x)); }`,
};

export class Rocket {
  constructor(kit, look, clouds) {
    this.kit = kit;
    this.look = look;
    this.clouds = clouds;
    this.crowd = kit.crowd(rocket().build(), look.solid, 2, { cast: true });
    this.moons = kit.crowd(satellite().build(), look.solid, KEPT);
    this.age = null;
    this.grown = 1;
    this.kept = [];
    // a phone has no room beside the planet: there it flies close to the ground
    const low = kit.tall ? 0.36 : 1;
    this.path = kit.path(
      FLIGHT.map(([p, a, h], i) => ({ ...pointAt(p, a, i > 1 ? h * low + 0.5 * (1 - low) : h, P) })),
      { per: 10 },
    );
    this.run = { value: -1 };
    this.trail = new THREE.Mesh(this.#band(), kit.light(TRAIL, { uRun: this.run }, { side: THREE.DoubleSide }));
    this.trail.frustumCulled = false;
    this.trail.visible = false;
    this.trail.renderOrder = 6;
    kit.scene.add(this.trail);
  }
  #band() {
    const n = 150,
      pos = [],
      along = [],
      spot = [],
      index = [];
    for (let i = 0; i <= n; i++) {
      this.path.at(i / n, V);
      this.path.ahead(Math.min(0.999, i / n), D);
      for (const side of [-1, 1]) {
        pos.push(V.x, V.y, V.z);
        along.push(D.x, D.y, D.z);
        spot.push(i / n, side);
      }
      if (i) index.push(i * 2 - 2, i * 2, i * 2 - 1, i * 2 - 1, i * 2, i * 2 + 1);
    }
    const g = new THREE.BufferGeometry();
    g.setIndex(index);
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('aAlong', new THREE.Float32BufferAttribute(along, 3));
    g.setAttribute('aSpot', new THREE.Float32BufferAttribute(spot, 2));
    return g;
  }
  /** While one still flies, the next one only adds its satellite. */
  launch(version) {
    if (!version) return;
    if (this.kept.length >= KEPT) this.kept.shift();
    this.kept.push({
      id: `version:${version}`,
      at: new THREE.Vector3(),
      size: 0.3,
      label: false,
      born: this.kit.now + (this.kit.still ? 0 : (SECONDS * 0.5) / this.kit.pace),
      k: this.kept.length,
    });
    if (this.age !== null || this.kit.still) return;
    this.age = 0;
    this.grown = 0;
  }
  clear() {
    this.kept = [];
    this.age = null;
    this.grown = 1;
  }
  frame(dt, waits) {
    const { kit, crowd, moons } = this;
    crowd.begin();
    moons.begin();
    if (this.age === null || this.age > 0.3) this.grown = Math.min(1, this.grown + dt * 0.7);
    if (waits && this.grown)
      crowd.put(stand(PAD.p, PAD.a, 0.02, -PAD.a, SIZE * kit.spring(this.grown) * (kit.marked('station:version') ? 1.08 : 1), M));
    this.trail.visible = this.age !== null;
    if (this.age !== null) this.#fly(dt);
    crowd.end();
    for (const s of this.kept) {
      const on = kit.clamp(kit.now - s.born),
        w = kit.t * 0.05 + s.k * 0.71;
      if (!on) continue;
      V.set(Math.sin(w), Math.sin(w + 0.9) * 0.42 + 0.12, Math.cos(w)).multiplyScalar(R + 3.3 + (s.k % 3) * 0.4);
      s.at.copy(V);
      moons.put(
        M.makeRotationY(w)
          .setPosition(V)
          .multiply(T.makeScale(on, on, on)),
      );
    }
    moons.end();
  }
  #fly(dt) {
    const { kit, clouds } = this,
      { ink } = kit;
    this.age += (dt * kit.pace) / SECONDS;
    const k = this.age,
      slow = LIFT * LIFT * 1.2,
      run = k < LIFT ? k * k * 1.2 : slow + ((k - LIFT) * (1 - slow)) / (1 - LIFT);
    this.run.value = run;
    if (run > 1 + TAIL) this.age = null;
    if (run >= 1) return;
    this.path.at(run, V);
    this.path.ahead(Math.min(0.999, run), D);
    X.set(1, 0, 0).addScaledVector(D, -D.x).normalize();
    Z.crossVectors(X, D);
    const s = SIZE * (1 - kit.smooth(k, 0.8, 1) * 0.8);
    M.makeBasis(X, D, Z)
      .setPosition(V)
      .multiply(T.makeScale(s, s, s));
    this.crowd.put(M);
    V.set(0, 0.1, 0).applyMatrix4(M);
    kit.lights.glow(V, 1.5, this.look.candle, 1);
    kit.lights.glow(V, 3, ink.magenta, 0.5);
    this.puff = (this.puff ?? 0) + dt;
    if (this.puff < 0.035) return;
    this.puff = 0;
    if (k < LIFT) clouds.steam(V, { size: 0.34, seconds: 1.5, up: 0.1, wild: 1.6 });
    kit.sparks.burst(V, ink.magenta, 2, 0.6, { seconds: 1, size: 0.1 });
  }
  things() {
    return this.kept.filter((s) => this.kit.now > s.born);
  }
}
