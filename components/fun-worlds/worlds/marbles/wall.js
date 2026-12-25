// wall.js: the room behind the machine, and its clockwork: as many wheels turn as agents are at work, and they shine in the colour of what is done.
import * as THREE from 'three';
import { gear } from './shapes.js';

const TAU = Math.PI * 2,
  PER = 0.045; // radius for one tooth: so any two wheels fit together
const SIZES = [12, 20, 30];
// The chain of wheels: which size, and in which direction from the one before it (degrees).
const CHAIN = [
  [2, 0],
  [1, 135],
  [0, 170],
  [2, 130],
  [1, 20],
  [0, 60],
  [2, 15],
  [1, -30],
  [0, 10],
  [2, 80],
  [1, 165],
  [0, 100],
  [2, 170],
  [1, 200],
  [2, 150],
  [0, 75],
  [1, 20],
  [2, -5],
  [0, 50],
  [1, 10],
  [2, 60],
  [0, 180],
  [1, 190],
  [2, 175],
];

const ROOM = /* glsl */ `uniform float uAspect, uBusy, uAlarm, uDusk; uniform vec2 uShift;
  float streak(vec2 p, float a, float o, float w) { float d = abs(p.x * sin(a) + p.y * cos(a) - o); return exp(-d * d / (w * w)); }
  void main() {
    vec2 p = vAt * vec2(uAspect, 1.), q = p + uShift;
      float g = exp(-dot((q - vec2(.05, .1)) * vec2(.6, .95), (q - vec2(.05, .1)) * vec2(.6, .95)) * 1.5);
    vec3 dark = mix(vec3(.045, .028, .10), vec3(.027, .023, .055), smoothstep(-.6, 1., vAt.y)), day = mix(vec3(.80, .75, .90), vec3(.87, .85, .94),
      smoothstep(-.6, 1., vAt.y));
    vec3 c = mix(mix(dark, vec3(.17, .085, .33), g * (.45 + .5 * uBusy)), mix(day, vec3(.955, .91, .97), g * (.6 + .3 * uBusy)), uDay);
    vec3 light = uVio * streak(q, .32, .55, .006) * smoothstep(-1.4, .4, p.x) + uCya * streak(q, -.22, .66, .004) * smoothstep(1.6, -.2,
      p.x) + uMag * streak(q, .12, -.12, .004);
    light += uMag * exp(-length((q - vec2(-1.5, .3)) * vec2(.8, 1.)) * 2.6) * .4 + uCya * exp(-length((q - vec2(1.6, .5)) * vec2(.8,
      1.)) * 2.8) * .32;
    c = mix(c + light * (.10 + .16 * uBusy), mix(c, c * (.55 + .45 * light), .22 * min(1., light.r + light.g + light.b)), uDay);
    c += vec3(.42, .14, .36) * uDusk * exp(-length(q - vec2(-1.3, -.2)) * 1.6) * mix(.45, .12, uDay);
    c = mix(c, mix(vec3(.24, .02, .06), vec3(1., .76, .80), uDay), uAlarm * g * .5); c += (h21(vAt * 991.) - .5) * .014; gl_FragColor = vec4(c, 1.);
      }`;

export class Wall {
  constructor(kit, S, material, { tall }) {
    this.kit = kit;
    this.uniforms = {
      uAspect: { value: 1.6 },
      uBusy: { value: 0 },
      uAlarm: { value: 0 },
      uDusk: { value: 0 },
      uShift: { value: new THREE.Vector2() },
    };
    this.back = kit.screen(ROOM, this.uniforms);
    this.turned = 0;
    this.on = CHAIN.map(() => 0);
    this.crowds = SIZES.map((n) =>
      kit.crowd(kit.own(kit.melt([{ shape: gear(n * PER, n, 0.16, n > 12 ? 5 : 3), ...S.brass, colour: '#ffffff' }])), material, CHAIN.length, {
        colour: true,
      }),
    );
    const k = tall ? 0.62 : 1;
    let x = tall ? 1.0 : 0.6,
      y = tall ? 3.1 : 2.75;
    this.wheels = CHAIN.map(([size, degrees], i) => {
      const n = SIZES[size],
        a = (degrees / 360) * TAU;
      if (i) {
        const far = (SIZES[CHAIN[i - 1][0]] + n - 1.4) * PER * k;
        x += Math.cos(a) * far;
        y += Math.sin(a) * far;
      }
      return { size, n, a, x, y, k, z: tall ? -2.9 : -3.75 };
    });
    this.metal = new THREE.Color('#f0cddc');
    this.rest = new THREE.Color(S.c.asleep);
  }
  /** kinds: what each agent at work does. */
  frame(dt, camera, { kinds, alarm, dusk }) {
    const { kit, uniforms: u } = this;
    u.uAspect.value = camera.aspect;
    u.uBusy.value = Math.min(1.3, kit.work);
    u.uAlarm.value = kit.near(u.uAlarm.value, alarm, 4, dt);
    u.uDusk.value = dusk;
    camera.getWorldDirection(DIR);
    u.uShift.value.set(Math.atan2(DIR.x, -DIR.z) * -0.9, DIR.y * 0.9);
    if (kinds.length && !kit.still) this.turned += dt * (0.25 + 0.3 * Math.min(1.4, kit.work)) * (kit.pace > 1 ? 1.7 : 1);
    for (const c of this.crowds) c.begin();
    let phase = 0,
      before = null;
    this.wheels.forEach((w, i) => {
      const c = Math.PI / 4 / w.n;
      if (!before) phase = (this.turned * 12) / w.n;
      else {
        const share = ((w.a - phase - Math.PI / 4 / before.n) * before.n) / TAU;
        phase = w.a + Math.PI - c - ((0.5 - share) * TAU) / w.n;
      }
      before = w;
      const on = (this.on[i] = kit.near(this.on[i], i < kinds.length ? 1 : 0, 3, dt));
      Q.setFromAxisAngle(Z, on > 0.5 ? phase : phase - (phase % (TAU / w.n)));
      COLOUR.copy(this.rest).lerp(this.metal, on);
      this.crowds[w.size].put(M.compose(P.set(w.x, w.y, w.z + on * 0.35), Q, SCALE.setScalar(w.k)), COLOUR);
      if (on > 0.05) {
        P.z += 0.2;
        kit.lights.glow(P, w.n * PER * 1.5 * w.k, kit.ink.kind(kinds[i] ?? 'build'), 0.16 * on);
      }
    });
    for (const c of this.crowds) c.end();
  }
}
const DIR = new THREE.Vector3(),
  P = new THREE.Vector3(),
  Z = new THREE.Vector3(0, 0, 1),
  SCALE = new THREE.Vector3(),
  Q = new THREE.Quaternion(),
  M = new THREE.Matrix4(),
  COLOUR = new THREE.Color();
