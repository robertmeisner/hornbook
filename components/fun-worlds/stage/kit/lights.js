// lights.js: soft light without post-processing: glows and rings that face the viewer, and lines of light between two points. One call each.
import * as THREE from 'three';
import { Pool } from './pools.js';

const KINDS = { soft: 0, ring: 1, burst: 2, call: 3, spot: 4 };
const GLOW = {
  v: /* glsl */`attribute vec4 aPos, aCol, aArg; varying vec2 vQ; varying vec4 vCol, vArg;
    void main() { vQ = position.xy * 2.; vCol = aCol; vArg = aArg; vec4 m = viewMatrix * vec4(aPos.xyz, 1.); m.xy += vQ * aPos.w;
      gl_Position = projectionMatrix * m; }`,
  f: /* glsl */`varying vec2 vQ; varying vec4 vCol, vArg;
    void main() {
      float r = length(vQ), a, k = vArg.x, p = vArg.y; vec3 c = vCol.rgb; if (r > 1.) discard;
      if (k < .5) { a = exp(-r * r * 7.) * (1. - r) + exp(-r * r * 60.) * 1.1; c = mix(c, uPale, exp(-r * r * 60.) * .8 * (1. - uDay)); }
      else if (k < 1.5) { float w = .05 + .12 * (1. - p), x = (r - (.12 + .84 * p)) / w;
        a = (exp(-x * x * 3.) * .35 + exp(-x * x * 60.)) * (1. - p) * (1. - p) * 1.5; }
      else if (k < 2.5) { float an = atan(vQ.y, vQ.x),
        ray = pow(.5 + .5 * sin(an * 9. + vArg.z * 20.), 10.) + pow(.5 + .5 * sin(an * 14. - vArg.z * 9.), 16.);
        a = (ray * exp(-r * 3.) * 1.3 + exp(-r * r * 12.) * 1.6) * (1. - p) * smoothstep(0., .08, p); }
      else if (k < 3.5) { float u = fract(uTime * .33 + p), q = fract(u + .5);
        a = exp(-pow((r - u) * 16., 2.)) * (1. - u) + exp(-pow((r - q) * 16., 2.)) * (1. - q) + exp(-r * r * 40.) * .8; }
      else a = smoothstep(1., .72, r);
      gl_FragColor = lay(c, a * vCol.a); }`,
};
const BEAM = {
  v: /* glsl */`attribute vec4 aA, aB, aCol, aArg; varying vec2 vQ; varying vec4 vCol, vArg; varying float vL;
    void main() {
      vec4 a = viewMatrix * vec4(aA.xyz, 1.), b = viewMatrix * vec4(aB.xyz, 1.); float k = position.x + .5;
      if (a.z > -1.) a = mix(a, b, clamp((a.z + 1.) / (a.z - b.z), 0., 1.)); if (b.z > -1.) b = mix(b, a, clamp((b.z + 1.) / (b.z - a.z), 0., 1.));
      vec4 m = mix(a, b, k); vec3 d = b.xyz - a.xyz, s = normalize(cross(d, m.xyz)); float w = mix(aA.w, aB.w, k), lo = 1.1 * -m.z / uPx;
      vCol = aCol; vCol.a *= min(1., w / lo); m.xyz += s * position.y * 2. * max(w, lo); vQ = vec2(k, position.y * 2.); vL = length(d); vArg = aArg;
      gl_Position = projectionMatrix * m; }`,
  f: /* glsl */`varying vec2 vQ; varying vec4 vCol, vArg; varying float vL;
    void main() {
      float y = abs(vQ.y), k = vArg.x, a;
      if (k < .5) { a = exp(-y * y * 5.) * .5 + exp(-y * y * 60.); a *= .72 + .5 * smoothstep(.45, .8, n2(vec2(vQ.x * vL * .5 - uTime * vArg.y, 3.))); }
      else if (k < 1.5) a = (exp(-y * y * 5.) * .5 + exp(-y * y * 70.)) * (1. - vQ.x) * (.8 + .2 * sin(uTime * 2.));
      else a = exp(-y * y * 6.) * smoothstep(0., .04, vQ.x) * smoothstep(1., .96, vQ.x);
      gl_FragColor = lay(mix(vCol.rgb, uPale, exp(-y * y * 50.) * .7 * (1. - uDay) * step(k, .5)), a * vCol.a); }`,
};
const BEAMS = { flow: 0, pillar: 1, line: 2 };

/** Everything here is written anew in every picture; what plays by itself (stamp) is remembered until it is over. */
export class Lights {
  static stageOnly = ['frame'];
  constructor(kit, { glows = 420, beams = 220, order = 7 } = {}) {
    const quad = new THREE.PlaneGeometry(1, 1); this.kit = kit; this.playing = [];
    this.glows = kit.own(new Pool(quad, { aPos: 4, aCol: 4, aArg: 4 }, glows, kit.light(GLOW), { order }));
    this.beams = kit.own(new Pool(quad, { aA: 4, aB: 4, aCol: 4, aArg: 4 }, beams, kit.light(BEAM, {}, { side: THREE.DoubleSide }), { order: order - 1 }));
    this.root = new THREE.Group(); this.root.add(this.glows.mesh, this.beams.mesh);
  }
  /**
   * at: place, size: radius in the world, colour from kit.ink, strength 0..1.5.
   * kind: 'soft', 'spot' (a disc), 'call' (rings that keep going out), 'ring' and 'burst' at `phase` 0..1.
   */
  glow(at, size, colour, strength = 1, kind = 'soft', phase = 0, turn = 0) {
    const p = this.glows, i = strength > 0.004 ? p.next() : -1; if (i < 0) return; const c = this.kit.seen(colour);
    p.set('aPos', i, at.x, at.y, at.z, size); p.set('aCol', i, c.r, c.g, c.b, strength); p.set('aArg', i, KINDS[kind], phase, turn, 0);
  }
  /** A line of light from a to b, wide at a and at b. kind: 'flow' (moves with `speed`), 'pillar' (fades towards b: something failed or waits), 'line'. */
  beam(a, b, wideA, wideB, colour, strength = 1, kind = 'flow', speed = 1) {
    const p = this.beams, i = strength > 0.004 ? p.next() : -1; if (i < 0) return; const c = this.kit.seen(colour);
    p.set('aA', i, a.x, a.y, a.z, wideA); p.set('aB', i, b.x, b.y, b.z, wideB); p.set('aCol', i, c.r, c.g, c.b, strength);
    p.set('aArg', i, BEAMS[kind], speed, 0, 0);
  }
  /** A ring or a burst that opens once at a place: the mark of an event. */
  stamp(at, size, colour, kind = 'ring', seconds = 1.2) {
    if (this.playing.length > 80) this.playing.shift();
    this.playing.push({ at: { x: at.x, y: at.y, z: at.z }, size, colour, kind, seconds, start: this.kit.now, turn: this.kit.random() });
  }
  frame() {
    this.playing = this.playing.filter((s) => {
      const p = (this.kit.now - s.start) / s.seconds; if (p >= 1) return false;
      // reduced motion: the mark stands half open and fades
      if (this.kit.still) this.glow(s.at, s.size, s.colour, 1 - p, s.kind, 0.4, s.turn); else this.glow(s.at, s.size, s.colour, 1, s.kind, p, s.turn);
      return true;
    });
    this.glows.end(); this.beams.end(); this.glows.begin(); this.beams.begin();
  }
}
