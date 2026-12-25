// sky.js: what is around the planet: the night or the pale day, stars, sun and moon where the hour puts them, the light that comes from them,
// northern lights as strong as the work, clouds and snow as heavy as the load of the computer, and steam.
import * as THREE from 'three';
import { R, RAD, dirOf } from './places.js';
import { SMOOTH, Shape, ball, into } from './shape.js';

const LOOKS = {
  dark: {
    top: '#0b0822',
    low: '#05040d',
    left: '#48123f',
    right: '#141a5c',
    rim: '#9a6bff',
    edge: 0.55,
    sky: '#b9b0ff',
    under: '#5b44a0',
    soft: 1.15,
    sun: 3,
    moon: 1.9,
    air: '#8a8cff',
    cloud: '#c3b6ef',
    lit: '#fff2f8',
  },
  light: {
    top: '#ece7f9',
    low: '#dcd8f5',
    left: '#f5d3e8',
    right: '#c9d8fa',
    rim: '#ffffff',
    edge: 0.4,
    sky: '#f4efff',
    under: '#b4a8e2',
    soft: 1.85,
    sun: 2.3,
    moon: 1.7,
    air: '#a08cf0',
    cloud: '#d5cdf0',
    lit: '#ffffff',
  },
};
const BACK = /* glsl */ `uniform vec3 uTop, uLow, uLeft, uRight; uniform float uWide;
  void main() { vec2 p = vAt * vec2(uWide, 1.); vec3 c = mix(uLow, uTop, smoothstep(-1., 1., vAt.y));
    c = mix(c, uLeft, .78 * smoothstep(1.8, 0., length((p - vec2(-1.25, -.35)) * vec2(1., .8))));
      c = mix(c, uRight, .75 * smoothstep(1.9, 0., length((p - vec2(1.35, .15)) * vec2(1., .8))));
    c += (h21(gl_FragCoord.xy) - .5) * .012; gl_FragColor = vec4(c, 1.); }`;
const STAR = {
  v: /* glsl */ `attribute float aK; varying float vK, vA; void main() { vK = aK;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); vA = .55 + .45 * sin(uTime * (.4 + aK) + aK * 40.);
    gl_PointSize = 1.6 + 3.4 * aK * aK * aK; }`,
  f: /* glsl */ `varying float vK, vA; void main() { float r = length(gl_PointCoord * 2. - 1.);
    gl_FragColor = vec4(mix(vec3(1., .8, .95), vec3(.75, .88, 1.), vK) * vA * smoothstep(1., .2, r) * (1. - uDay), 0.); }`,
};
// the edge of the air, and the northern lights that stand around it: one sheet behind the planet that looks at the eye
const CROWN = {
  // the sheet stands square to the line from the eye to the middle of the planet, whatever the eye looks at: only so its edge is a circle in it.
  // vQ is measured as if the edge had the radius of the planet
  v: /* glsl */ `varying vec2 vQ; uniform float uLimb;
    void main() { vec3 c = (viewMatrix * vec4(0., 0., 0., 1.)).xyz, n = normalize(c), y = (viewMatrix * vec4(0., 1., 0., 0.)).xyz;
      y = normalize(y - n * dot(y, n)); vec3 x = cross(n, y); vQ = position.xy * 40.;
      gl_Position = projectionMatrix * vec4(c + (x * vQ.x + y * vQ.y) * uLimb, 1.); }`,
  f: /* glsl */ `varying vec2 vQ; uniform vec3 uAir; uniform float uTurn, uAlive;
    void main() { float r = length(vQ), x = r - ${R.toFixed(1)}, an = atan(vQ.y, vQ.x); if (x < -.4 || r > 17.) discard;
      float top = smoothstep(-.75, .95, vQ.y / r);
      float air = exp(-max(x, 0.) * 2.6) * .55 * (.35 + .65 * top) + exp(-max(x, 0.) * .55) * .12 * smoothstep(17., 11., r);
      vec2 q = vec2(cos(an + uTurn), sin(an + uTurn)) * 2.6;
        float fold = fbm(q + uTime * .035), ray = n2(q * 9. + vec2(fold * 7., uTime * .22)), tall = .7 + 5.2 * uAlive * (.35 + fold);
      float glow = smoothstep(-.1, .35, x) * exp(-max(x, 0.) / tall * 2.1) * (.25 + 1.1 * ray * ray + .5 * smoothstep(.45, .75,
        fold)) * top * min(1.25, uAlive * 1.5) * smoothstep(17., 13., r);
      vec3 c = mix(uMint, uCya, smoothstep(0., .45, x / tall)); c = mix(c, uVio, smoothstep(.3, .9, x / tall));
        c = mix(c, uMag, smoothstep(.8, 1.5, x / tall) * .8);
      c = mix(c, vec3(1.), uDay * .45);
      vec4 a = lay(uAir, air), b = lay(c, glow * mix(1., .55, uDay)); gl_FragColor = vec4(a.rgb + b.rgb, a.a + b.a); }`,
};
const SNOW = {
  v: /* glsl */ `attribute float aK; uniform float uFall; varying float vA; void main() {
    float h = fract(aK * 13. - uTime * (.05 + .03 * aK)); vec3 q = position + .03 * vec3(sin(uTime * .7 + aK * 30.), 0., cos(uTime * .6 + aK * 50.));
    vec4 m = modelViewMatrix * vec4(normalize(q) * (${R.toFixed(1)} + h * 4.4), 1.); gl_Position = projectionMatrix * m;
      vA = step(aK, uFall) * smoothstep(0., .08, h) * smoothstep(1., .8, h);
      gl_PointSize = uPx * (.05 + .05 * fract(aK * 77.)) / -m.z * step(aK, uFall); }`,
  f: /* glsl */ `varying float vA; void main() { float a = smoothstep(1., .3, length(gl_PointCoord * 2. - 1.)) * vA * .8;
    gl_FragColor = vec4(mix(vec3(.97, .96, 1.), vec3(1.), uDay) * a, a); }`,
};
const CLOUDS = 13,
  V = new THREE.Vector3(),
  M = new THREE.Matrix4(),
  N = new THREE.Matrix4(),
  COL = new THREE.Color(),
  STEAM = new THREE.Color('#ffffff');
const PUFFS = [-2, -1, 0, 1, 2].map((j) => [j * 0.42, j % 2 ? 0.02 : 0.12, 0.16 * Math.cos(j * 3), [0.62, 1.02, 1.3, 1, 0.6][j + 2]]);

export class Sky {
  constructor(kit, look, camera) {
    this.kit = kit;
    this.look = look;
    this.camera = camera;
    this.fall = { value: 0 };
    this.on = 0;
    this.grey = 0;
    this.list = [];
    this.hour = 12;
    this.open = false; // the clouds go while somebody looks at finished work: they would hide it
    const c = () => ({ value: new THREE.Color() });
    this.back = { uTop: c(), uLow: c(), uLeft: c(), uRight: c(), uWide: { value: 1.6 } };
    kit.screen(BACK, this.back);
    this.crown = { uAir: c(), uLimb: { value: 1 }, uTurn: { value: 0 }, uAlive: { value: 0 } };
    const crown = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), kit.light(CROWN, this.crown));
    crown.frustumCulled = false;
    crown.renderOrder = -5;
    kit.scene.add(
      this.#points(1300, STAR, {}, (i, k) => dirOf(Math.acos(1 - 2 * ((i + 0.5) / 1300)) / RAD, i * 137.5 + k * 40, V).multiplyScalar(120), -90),
      crown,
      this.#points(1500, SNOW, { uFall: this.fall }, (i) => dirOf(Math.acos(1 - 1.5 * ((i * 0.618034) % 1)) / RAD, i * 508.8, V), 4),
    );
    this.key = new THREE.DirectionalLight('#fff', 2.5);
    const s = this.key.shadow,
      box = s.camera;
    this.key.castShadow = true;
    s.mapSize.set(1536, 1536);
    box.left = box.bottom = -9;
    box.right = box.top = 9;
    box.near = 4;
    box.far = 42;
    s.bias = -0.0008;
    s.normalBias = 0.035;
    s.intensity = 0.7;
    this.key.target.position.set(0, 2.6, 1);
    this.around = new THREE.HemisphereLight('#fff', '#000', 1);
    kit.scene.add(this.key, this.key.target, this.around);
    const round = (r, colour) => {
      const m = new THREE.Mesh(new Shape().add(ball(r, 4), colour, null, { ...SMOOTH, glow: 1 }).build(), look.solid);
      kit.scene.add(m);
      return m;
    };
    this.sun = round(0.95, '#ffd58a');
    this.moon = round(0.72, (x, y, z) =>
      [
        [0.22, 0.27, 0.62, 0.24],
        [-0.27, -0.1, 0.65, 0.15],
        [0.08, -0.38, 0.6, 0.13],
        [-0.1, 0.4, 0.55, 0.1],
      ].some(([a, b, d, q]) => Math.hypot(x - a, y - b, z - d) < q)
        ? '#c2bdf0'
        : '#eeecff',
    );
    this.puff = kit.crowd(
      new Shape().add(ball(0.5, 3), '#ffffff', null, SMOOTH).build(),
      look.make({
        uniforms: (this.soft = { uCloud: c(), uLitCloud: c() }),
        head: 'uniform vec3 uCloud, uLitCloud;',
        paint:
          'float up = .5 + .5 * dot(normalize(vNormal), normalize((viewMatrix * vec4(.4, 1., .5, 0.)).xyz)); shine = .82; ' +
          'tone = mix(uCloud, uLitCloud, smoothstep(.2, .85, up)) * mix(vec3(1.), diffuseColor.rgb, .8);',
      }),
      260,
      { colour: true },
    );
    this.clouds = Array.from({ length: CLOUDS }, (_, i) => ({
      p: 74 + kit.hash(`c${i}`) * 12,
      a: 75 + i * 137.5,
      h: 2.2 + kit.hash(`h${i}`) * 1.7,
      s: 0.75 + kit.hash(`z${i}`) * 0.5,
      on: 0,
    }));
    this.weather = { id: 'extra:weather', at: new THREE.Vector3(), size: 0.9, label: false, words: { head: '', text: '' } };
  }
  #points(n, shader, own, place, order) {
    const pos = [],
      k = [];
    for (let i = 0; i < n; i++) {
      const h = this.kit.hash(`p${i}`),
        q = place(i, h);
      pos.push(q.x, q.y, q.z);
      k.push(h);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('aK', new THREE.Float32BufferAttribute(k, 1));
    const m = new THREE.Points(g, this.kit.light(shader, own));
    m.frustumCulled = false;
    m.renderOrder = order;
    return m;
  }
  /** The hour and the load of the computer. */
  set(state) {
    const c = state.computer,
      per = c && Number.isFinite(c.load) ? c.load / Math.max(1, c.cores || 1) : null,
      w = this.weather.words;
    this.hour = this.kit.daylight(state.time).hour;
    this.many = per === null ? 2 : per < 0.3 ? 1 : Math.round(this.kit.clamp(1.5 + per * 3, 2, CLOUDS));
    this.heavy = per === null ? 0 : this.kit.clamp((per - 1.2) / 2);
    this.dull = this.kit.clamp((per ?? 0.4) / 4, 0, 0.7);
    w.head =
      per === null
        ? 'The weather'
        : per < 0.3
          ? 'A clear sky'
          : per < 1
            ? 'A few clouds'
            : per < 2
              ? 'Snow in the air'
              : per < 3
                ? 'Heavy snow'
                : 'A snow storm';
    w.text =
      per === null
        ? 'How busy the computer was is not recorded'
        : `This computer has work for ${Math.max(0, per).toFixed(1)} times its ${c.cores} cores`;
    this.#light();
  }
  dress() {
    const L = (this.now = LOOKS[this.kit.look] ?? LOOKS.dark),
      seen = (u, x) => u.value.set(x).convertLinearToSRGB(),
      b = this.back;
    seen(b.uTop, L.top);
    seen(b.uLow, L.low);
    seen(b.uLeft, L.left);
    seen(b.uRight, L.right);
    seen(this.crown.uAir, L.air);
    this.soft.uCloud.value.set(L.cloud);
    this.soft.uLitCloud.value.set(L.lit);
    this.around.color.set(L.sky);
    this.around.groundColor.set(L.under);
    this.#light();
  }
  /** Sun and moon go around the planet like the hand of a clock: noon above, evening on the right. It is winter: the sun is down by half past five,
    and it sinks out of the picture as the light goes, while the moon comes up. */
  #light() {
    const L = this.now;
    if (!L) return;
    const { kit, key } = this,
      w = ((this.hour - 12) / 12) * Math.PI,
      x = kit.tall ? 5.4 : 13.6,
      y = Math.cos(w),
      day = kit.smooth(y, 0.1, 0.45);
    this.sun.position.set(Math.sin(w) * x, 2.4 + y * 7.4 - (1 - day) * 7, -5);
    this.moon.position.set(-Math.sin(w) * x, 2.4 - y * 7.4 - day * 7, -5);
    this.day = day;
    this.look.night(1 - day, kit.dark);
    this.look.uniforms.uRim.value.set(L.rim).multiplyScalar(L.edge * (1 - 0.3 * day));
    this.look.uniforms.uGlow.value = kit.dark ? 1 : 0.9;
    if (day > 0.5) {
      key.color.set('#fff0dc').lerp(COL.set('#ffc6b4'), 1 - kit.smooth(y, 0, 0.6));
      this.bright = L.sun * (0.75 + 0.25 * day);
      key.position.set(Math.sin(w) * 0.8 + 0.35, 0.55 + 0.35 * y, 0.62);
    } else {
      key.color.set(kit.dark ? '#c3ccff' : '#dadcff');
      this.bright = L.moon;
      key.position.set(-0.62, 0.7, 0.5);
    }
    key.position.normalize().multiplyScalar(22).add(key.target.position);
    this.gentle = L.soft * (kit.dark ? 0.72 + 0.28 * day : 0.88 + 0.12 * day);
  }
  size(wide) {
    this.back.uWide.value = wide;
  }
  /** A small cloud of steam: from chimneys, the engine, the rocket. */
  steam(at, { size = 0.13, seconds = 2, up = 0.45, wild = 0.12, colour = STEAM } = {}) {
    if (this.list.length > 170 || this.kit.still) return;
    const n = V.copy(at).normalize(),
      r = () => (this.kit.random() - 0.5) * wild * 2;
    this.list.push({
      x: at.x,
      y: at.y,
      z: at.z,
      vx: n.x * up + r(),
      vy: n.y * up + r(),
      vz: n.z * up + r(),
      age: 0,
      seconds: seconds * (0.75 + this.kit.random() * 0.5),
      size,
      colour,
    });
  }
  frame(dt) {
    const { kit, puff, camera, crown, now: L } = this,
      d = camera.position.length();
    this.fall.value = kit.near(this.fall.value, kit.still ? 0 : this.heavy, 1, dt);
    crown.uLimb.value = d / Math.sqrt(Math.max(1, d * d - R * R));
    crown.uTurn.value = Math.atan2(camera.position.x, camera.position.z) * 0.7;
    crown.uAlive.value = Math.min(1.35, kit.work);
    puff.begin();
    const awake = 0.8 + 0.2 * Math.min(1, kit.work * 2.5);
    this.key.intensity = this.bright * awake;
    this.around.intensity = this.gentle * awake;
    const turn = Math.atan2(camera.position.x, camera.position.z);
    for (const [i, c] of this.clouds.entries()) {
      c.on = kit.near(c.on, i < this.many && !this.open ? 1 : 0, this.open ? 3 : 1.2, dt);
      if (c.on < 0.02) continue;
      const a = c.a + kit.t * (0.8 + (i % 3) * 0.22),
        p = c.p + 34 * Math.cos(a * RAD),
        s = c.s * c.on * (kit.marked(this.weather.id) ? 1.12 : 1);
      M.makeRotationY(turn + Math.sin(i) * 0.5).setPosition(V.copy(dirOf(p, a)).multiplyScalar(R + c.h));
      if (!i) {
        this.weather.at.copy(V);
        this.weather.size = 0.8 * s;
      }
      COL.set('#ffffff').lerp(GLOOM.set(L.cloud), this.dull);
      for (const [x, y, z, k] of PUFFS)
        puff.put(COPY.copy(M).multiply(into(N, x * s, y * s, z * s, 0, 0, 0, k * s, k * s * 0.72, k * s * 0.95)), COL);
    }
    this.list = this.list.filter((q) => (q.age += dt) < q.seconds);
    for (const q of this.list) {
      const k = q.age / q.seconds,
        s = q.size * (0.5 + k * 1.5) * (1 - k * k * k) * 2,
        slow = 1 - dt * 0.8;
      q.x += q.vx * dt;
      q.y += q.vy * dt;
      q.z += q.vz * dt;
      q.vx *= slow;
      q.vy *= slow;
      q.vz *= slow;
      puff.put(into(N, q.x, q.y, q.z, 0, 0, 0, s), q.colour);
    }
    puff.end();
    if (this.day > 0.05) kit.lights.glow(this.sun.position, 4.6, kit.ink.gold, 0.55 * this.day);
    if (this.day < 0.95) kit.lights.glow(this.moon.position, 3.2, kit.ink.pale, 0.35 * (1 - this.day));
    // from the far side one comes near them; they stay as small as from home
    for (const m of [this.sun, this.moon]) m.scale.setScalar(kit.clamp(camera.position.distanceTo(m.position) / 38, 0.25, 1));
    this.sun.scale.multiplyScalar(Math.min(1, this.day * 2));
    this.moon.scale.multiplyScalar(Math.min(1, (1 - this.day) * 2));
    this.sun.visible = this.day > 0.02;
    this.moon.visible = this.day < 0.98;
  }
}
const COPY = new THREE.Matrix4(),
  GLOOM = new THREE.Color();
