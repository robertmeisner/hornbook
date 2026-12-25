// boats.js: the agents. Each is a little boat beside its task and shines on it; what waits for the person floats in bottles. All solid things share a shader.
import * as THREE from 'three';
import { near, smooth } from '../../stage/kit/ease.js';
import { berth, boatScale } from './places.js';
import { PART, PORTS, boat, bottle, clam, cone, seaStar } from './shapes.js';
import { aim } from './whale.js';

const P = PART, MOST = 140;
const TURN = 'vec3 turn(vec3 p, vec4 q) { return p + 2. * cross(q.xyz, cross(q.xyz, p) + q.w * p); }';
// aAt: place, size · aTurn: quaternion · aTint: colour, light · aInfo: step, steps, life, chance (boat); how far open (clam)
const SOLID = {
  v: /* glsl */`attribute vec2 aPart; attribute vec4 aAt, aTurn, aTint, aInfo;
  varying vec3 vL, vW, vN, vC; varying vec2 vP; varying vec4 vI; varying float vG; ${TURN}
  void main() {
    vec3 p = position; float a = 0.; if (aPart.x == ${P.screw}.) a = uTime * 9. * aInfo.z; if (aPart.x == ${P.shell}. && aPart.y > .5) a = -aInfo.x;
    if (a != 0.) { float c = cos(a), s = sin(a); p.yz = mat2(c, s, -s, c) * p.yz; }
    vL = p; vP = aPart; vI = aInfo; vG = aTint.a; vC = aTint.rgb; vN = turn(normal, aTurn); vW = aAt.xyz + turn(p, aTurn) * aAt.w;
    gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.); }`,
  f: /* glsl */`varying vec3 vL, vW, vN, vC; varying vec2 vP; varying vec4 vI; varying float vG;
  void main() {
    vec3 v = normalize(cameraPosition - vW), n = normalize(vN); if (dot(n, v) < 0.) n = -n; int part = int(vP.x + .5);
    float sky = .5 + .5 * n.y, in_ = max(dot(n, v), 0.), rim = pow(1. - in_, 2.5), shine = pow(max(dot(n, normalize(v + vec3(.2, 1.1, .1))), 0.), 40.); vec3 c;
    if (part == ${P.hull}) c = vC * (.34 + .75 * sky) * mix(.85, 1., uDay) + shine * .5 + rim * mix(vC, vec3(1.), .3) * .35;
    else if (part == ${P.metal}) c = mix(vec3(.2, .2, .34), vec3(.75, .78, .95), sky) * .75 + shine;
    else if (part == ${P.visor}) {   // the face: two calm eyes behind dark glass, closed when the work has stopped
      c = mix(vec3(.03, .03, .10), vec3(.10, .12, .3), sky) + rim * mix(vC, vec3(1.), .4) * .6 + shine * .9; vec2 q = vec2(abs(vL.z) - .19, vL.y - .06);
      float up = step(.05, vI.z), blink = mix(.1, max(.1, 1. - smoothstep(.985, 1., sin(uTime * .9 + vI.w * 30.))), up);
      float eye = smoothstep(.105, .075, length(q * vec2(1., .72 / blink))) * step(.5, vL.x);
      c = mix(c, mix(vec3(1., .5, .5), vec3(.75, 1., 1.), up), eye * (.7 + .3 * up)); }
    else if (part == ${P.lamp}) c = mix(vec3(.25), mix(vC, vec3(1.), .75), min(1., vG));
    else if (part == ${P.screw}) c = vec3(.75, .78, .95) * (.4 + .5 * sky);
    else if (part == ${P.port}) {                                   // portholes: steps done, the step it is at, steps to come
      float i = vP.y, known = step(.5, vI.y), there = step(i + .5, vI.y) * known, gone = step(i, vI.x - .5) * there,
        here = (1. - step(.5, abs(i - vI.x))) * there;
      c = mix(vec3(.10, .09, .22), mix(uMint, vec3(1.), .2), gone); c = mix(c, mix(vec3(1.) * (.8 + .2 * sin(uTime * 4.)), uRed, step(vI.z, .05)), here);
      c = mix(vC * .5, c, known); }
    else if (part == ${P.glass}) {                                  // amber glass with a rolled letter inside
      c = uAmber * (.5 + .55 * sky) + rim * vec3(1., .85, .5) + shine;
      float note = smoothstep(.62, .8, in_) * smoothstep(-.74, -.66, vL.y) * smoothstep(.16, .08, vL.y);
      c = mix(c, vec3(1., .95, .82) * (.5 + .5 * in_) * (1. - .25 * step(.6, fract(vL.y * 7.)) * smoothstep(.8, .9, in_)), note * .9); }
    else if (part == ${P.paper}) c = vec3(1., .95, .8) * (.7 + .3 * sky);
    else if (part == ${P.shell}) c = mix(mix(uVio, uCya, .3), vec3(1.), .25 + .4 * uDay) * (.25 + .6 * sky) + rim * uMag * .5;
    else if (part == ${P.pearl}) c = mix(vec3(.9, .85, 1.), uMint, .15) * (.55 + .5 * sky) + shine + .25 * vG;
    else if (part == ${P.star}) c = mix(vC, vec3(1.), .15 + .3 * n2(vL.xy * 14.)) * (.5 + .5 * sky + .5 * vG) + rim * .2;
    else c = mix(vC, vec3(1.), .55) * (.4 + .6 * sky) + shine * .5;
    float k; rings(vW, k); c += vC * k * .12; gl_FragColor = vec4(hazy(c, vW), 1.); }`,
};
// the light of a lamp. aInfo.x: how long, y: 0 hands (steady), 1 eyes (a fan that sweeps), 2 check (rings that travel)
const LAMP = {
  v: /* glsl */`attribute vec4 aAt, aTurn, aTint, aInfo; varying vec3 vC, vW; varying float vT, vF, vKind, vRound, vA; ${TURN}
  void main() {
    vec3 w = aAt.xyz + turn(position * aInfo.x, aTurn), n = turn(normal, aTurn); vT = position.x; vF = abs(dot(n, normalize(cameraPosition - w)));
    vC = aTint.rgb; vA = aTint.a; vKind = aInfo.y; vRound = atan(position.z, position.y); vW = w; gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.); }`,
  f: /* glsl */`varying vec3 vC, vW; varying float vT, vF, vKind, vRound, vA;
  void main() {
    float a = pow(1. - vT, 1.2) * pow(vF, 1.3) * .62; if (vKind > .5 && vKind < 1.5) a *= .35 + 1.3 * pow(.5 + .5 * sin(vRound * 2. + uTime * 1.7), 6.);
    if (vKind > 1.5) a *= .4 + .9 * smoothstep(.6, 1., sin(vT * 22. - uTime * 4.));
    gl_FragColor = lay(mix(vC, vec3(1.), .35 * (1. - vT)), a * vA * clear(vW)); }`,
};
const LAMPS = { review: 1, question: 1, check: 2 };
const A = new THREE.Vector3(), B = new THREE.Vector3(), GOAL = new THREE.Vector3(), LIGHT = new THREE.Vector3(),
  Q = new THREE.Quaternion(), R = new THREE.Quaternion(),
  X = new THREE.Vector3(1, 0, 0),
  UP = new THREE.Vector3(0, 1, 0), C = new THREE.Color();

/** Pools of all solid things. */
export class Solids {
  constructor(kit, paint) {
    const own = { aAt: 4, aTurn: 4, aTint: 4, aInfo: 4 }, solid = paint.solid(SOLID, {}, { side: THREE.DoubleSide }),
      of = (shape, n) => kit.pool(kit.own(shape), own, n, solid);
    this.pools = { boat: of(boat(), MOST), bottle: of(bottle(), 9), clam: of(clam(), 1), star: of(seaStar(), 1),
      lamp: kit.pool(kit.own(cone()), own, MOST, paint.light(LAMP, {}, { side: THREE.DoubleSide }), { order: 7 }) }; this.kit = kit;
  }
  begin() { for (const p of Object.values(this.pools)) p.begin(); }
  end() { for (const p of Object.values(this.pools)) p.end(); }
  put(name, at, size, turn, colour, light, info) {
    const p = this.pools[name], i = p.next(); if (i < 0) return; const c = this.kit.seen(colour); p.set('aAt', i, at.x, at.y, at.z, size);
    p.set('aTurn', i, turn.x, turn.y, turn.z, turn.w); p.set('aTint', i, c.r, c.g, c.b, light); p.set('aInfo', i, ...info);
  }
}

export class Fleet {
  /** tasks: the swarm of the open tasks; middle(task): the middle of its station; home: where an agent without a task waits; tall: a phone. */
  constructor(kit, solids, { paint, tasks, middle, home, tall }) {
    Object.assign(this, { kit, solids, paint, tasks, middle, home, tall, mates: new Map() });
    this.cast = kit.cast({ place: (d, out, a) => this.#place(d, out, a), stop: () => '', seconds: 2.2,
      exit: ({ at: { x, y, z } }) => kit.path([{ x, y, z }, { x: x - 2.5, y: y + 1, z: z - 4 }, { x: x - 9, y: y + 5, z: z - 18 }]) });
  }
  tell(agents, instant) {
    const by = new Map(); this.order = new Map(); this.crowd = agents.length;
    for (const a of agents) { const k = a.task ?? '', n = by.get(k) ?? 0; this.order.set(a.id, n); by.set(k, n + 1); }
    this.mates = by; const old = new Set([...this.cast].map((a) => a.id)); this.cast.sync(agents, instant);
    if (!instant && !this.kit.still) for (const a of this.cast) if (!old.has(a.id)) {
      a.dive = this.kit.now; a.ahead = this.tasks.get(`task:${a.data.task}`)?.trip ?? null; }
  }
  /** Beside its task, on the side away from the middle of the station; the second one opposite. */
  #place(d, out, a) {
    const t = d.task && this.tasks.get(`task:${d.task}`), n = this.order?.get(d.id) ?? 0, sway = this.kit.t; let x, y, z;
    if (t) {
      // a new boat waits where its task is going, so that nobody crowds the place the task comes from
      // On a phone every boat does: there all ways cross the middle, and boats that travelled with their tasks would hide each other in it
      const c = this.middle(t.data), goes = Boolean(t.trip) && (this.tall || t.trip === a.ahead); if (goes) this.tasks.goal(t, GOAL);
      if (goes && t.trip === a.ahead) a.lead = 1; a.lead = near(a.lead ?? 0, goes ? 1 : 0, 3 * this.kit.pace, this.kit.dt);
      const spot = goes ? GOAL.lerpVectors(t.at, GOAL, a.lead) : t.at, to = goes ? this.tasks.goal(t, A) : t.at,
        [dx, dy, dz] = berth(n, to.x - c.x >= -0.01 ? 1 : -1, t.size ?? 0.9, this.tall, this.kit.still ? 0 : Math.sin(sway * 0.12 + a.seed * 9) * 0.16);
      x = spot.x + dx; y = spot.y + dy + (d.stopped ? -0.75 : this.kit.still ? 0 : Math.sin(sway * 0.6 + a.seed * 30) * 0.14); z = spot.z + dz;
    } else { x = this.home[0] + 3.4 + n * 2.4; y = this.home[1] - 3.2 - n * 0.7; z = this.home[2] + 5; }
    // a new one comes in from the open water behind
    const far = a.dive === undefined ? 0 : 1 - smooth((this.kit.now - a.dive) / (1.7 / this.kit.pace)); out.x = x - far * 7; out.y = y + far * 4;
    out.z = z - far * 14;
  }

  frame(dt, trouble) {
    const { kit } = this; this.cast.frame(dt, kit.pace); this.boats = 0; for (const a of this.cast) this.#draw(a, dt, trouble);
  }
  #draw(a, dt, trouble) {
    const { kit, solids } = this, { ink, lights } = kit, d = a.data, stopped = Boolean(d.stopped), t = d.task && this.tasks.get(`task:${d.task}`),
      hot = kit.marked(a.id);
    // nobody knows how lively it is: a steady middling lamp, open eyes, and no bubbles that would say it breathes
    const known = d.life !== null, life = stopped ? 0 : d.life ?? 0.5, own = this.paint.ink(ink.kind(d.kind)), colour = C.copy(stopped ? ink.red : own);
    if (stopped) colour.multiplyScalar(kit.dark ? 0.5 : 0.8);   // out of order: dark red, its lamp off
    a.lamp = near(a.lamp ?? life, life, 2, dt); a.dir ??= new THREE.Vector3(-1, 0, 0);
    if (a.leaving) A.set(-1, 0.4, -1.4); else if (t) A.copy(t.at).sub(a.at); else A.set(-1, 0.1, 0.4);
    a.dir.lerp(A.normalize(), a.met && !kit.still ? 1 - Math.exp(-dt * 3) : 1).normalize(); a.met = true;
    A.copy(a.dir); A.y = Math.max(-0.3, Math.min(0.3, A.y)) - (stopped ? 0.35 : 0); aim(Q, A.normalize()); if (stopped) Q.multiply(R.setFromAxisAngle(X, 0.32));
    const size = boatScale(this.crowd, this.tall) * a.show * (hot ? 1.18 : 1), n = d.steps.length, k = n > PORTS ? PORTS / n : 1;
    solids.put('boat', a.at, size, Q, colour, a.lamp,
      [Math.floor((d.step ?? -1) * k), d.step === null ? 0 : Math.min(n, PORTS), stopped ? 0 : known ? 0.3 + 0.7 * life : 0.3, a.seed]);
    LIGHT.set(0.5, 0.8, 0).multiplyScalar(size).applyQuaternion(Q).add(a.at); const shine = a.lamp * a.show; colour.copy(own);
    if (shine > 0.02 && !a.leaving) {
      let long = 4; if (t) { B.copy(t.at).sub(LIGHT); long = Math.min(5.5, B.length() + (t.size ?? 1) * 0.8); aim(R, B); } else R.copy(Q);
      solids.put('lamp', LIGHT, 1, R, colour, shine * 0.9, [long, LAMPS[d.kind] ?? 0, 0, 0]);
    }
    lights.glow(LIGHT, 0.75, colour, shine * 0.8); if (stopped) trouble(a); else if (known) this.#air(a, dt, size, life);
  }
  /** Bubbles rise from a boat that works; a silent one lets go of few. */
  #air(a, dt, size, life) {
    const { kit } = this; a.air = (a.air ?? a.seed * 2) - dt * kit.pace; if (a.air > 0 || a.show < 0.6 || kit.still) return;
    a.air = (0.7 + 2.6 * (1 - life)) * (0.6 + kit.random());
    A.set(-0.9, 0.35, 0).multiplyScalar(size).applyQuaternion(Q).add(a.at);
    for (let k = 0; k < 2; k++) {
      B.set(A.x + kit.random() - 0.5, A.y + 2.4 + kit.random() * 2.6, A.z + kit.random() - 0.5);
      kit.sparks.fly(A, B, kit.ink.pale, { seconds: 2.4 + kit.random() * 1.4, size: 0.07 + kit.random() * 0.08, bubble: true, wait: k * 0.2 });
    }
  }
  /** One boat more that belongs to another project: small, far away, without a name. */
  far(at, size, colour, stopped, seed) { aim(Q, A.set(-1, stopped ? -0.4 : 0, 0.6));
    this.solids.put('boat', at, size, Q, colour, stopped ? 0 : 1, [0, 0, stopped ? 0 : 0.8, seed]); }
}

/** The clam that opens as the next round number comes near, the sea star of the feast days, and the bottles for the person. */
export class Finds {
  constructor(kit, solids, spot) { Object.assign(this, { kit, solids, spot, at: new THREE.Vector3(...spot), open: 0.12, wide: 0 }); }
  clam(dt, near1) {
    const { kit } = this; this.wide = Math.max(0, this.wide - dt); this.open = near(this.open, this.wide > 0 ? 1 : 0.1 + 0.6 * near1 ** 2, 2, dt);
    this.solids.put('clam', this.at, kit.marked('extra:clam') ? 1.45 : 1.3, Q.setFromAxisAngle(UP, 0.35), kit.ink.pale, this.open, [this.open * 0.95, 0, 1, 0]);
    LIGHT.copy(this.at); LIGHT.y += 0.3; LIGHT.z += 0.5; kit.lights.glow(LIGHT, 1.5, kit.ink.mint, 0.2 + this.open * 0.6);
  }
  star(at, hot) {
    const { ink, lights } = this.kit, turn = Math.sin(this.kit.t * 0.2) * 0.4 + 0.2;
    this.solids.put('star', at, hot ? 0.95 : 0.78, Q.setFromAxisAngle(UP, turn), ink.gold, 0.35, [0, 0, 1, 0]);
    lights.glow(at, 1.9, ink.gold, 0.5);
  }
  bottle(at, i, shown, hot) {
    const { ink, lights, t } = this.kit; A.set(Math.cos(i * 2.7), 0, Math.sin(i * 2.7)); Q.setFromAxisAngle(A, 0.35 + Math.sin(t * 0.9 + i * 2) * 0.16);
    this.solids.put('bottle', at, (hot ? 1.25 : 1.08) * shown, Q, ink.pale, 1, [0, 0, 1, i * 0.2]);
    lights.glow(at, 2.6, ink.amber, 0.55 * shown); lights.glow(at, 3.6, ink.amber, 0.7 * shown, 'call', i * 0.21);
  }
}
