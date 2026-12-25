// glassy.js: every ball of the machine. A ball is one flat square on which the graphics card works out a round glass marble,
// so thousands cost next to nothing.
import * as THREE from 'three';

// Light on a ball: a soft lamp high on the left, a cool one behind, the bench from below. Shared by all balls.
const LIT = /* glsl */ `
  uniform float uSharp, uLinear;
  vec4 seen(vec3 c, float a) { return vec4(mix(c, c * c, uLinear), a);
    }                       // the mirror of the bench wants plain light, the screen does not
  vec3 room(vec3 r) {                                               // what a ball mirrors
    float lamp = smoothstep(.80, .90, dot(r, normalize(vec3(-.45, .72, .55)))), strip = smoothstep(.07, .02, abs(r.x - .72)) * smoothstep(-.3, .3,
      r.y);
    vec3 dark = mix(vec3(.10, .05, .16), vec3(.30, .20, .52), smoothstep(-.4, .9, r.y)), day = mix(vec3(.72, .62, .84), vec3(1.), smoothstep(-.5, .7,
      r.y));
    return mix(dark, day, uDay) + vec3(1., .93, .84) * lamp * 1.5 + vec3(.6, .8, 1.) * strip * .5; }
  float cover(vec2 q, out vec3 n) { float d = length(q), e = fwidth(d) * uSharp; n = vec3(q, sqrt(max(0., 1. - d * d))) * mat3(viewMatrix);
    return smoothstep(1., 1. - e, d); }`;

const MARBLE = {
  v: /* glsl */ `attribute vec4 aPos, aCol, aTurn; varying vec2 vQ; varying vec4 vCol, vTurn;
    void main() { vQ = position.xy * 2.; vCol = aCol; vTurn = aTurn; vec4 m = viewMatrix * vec4(aPos.xyz, 1.); m.xy += vQ * aPos.w * 1.02;
      gl_Position = projectionMatrix * m; }`,
  f: /* glsl */ `varying vec2 vQ; varying vec4 vCol, vTurn; ${LIT}
    vec3 turned(vec3 v, vec4 q) { return v + 2. * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
    float ribbon(vec3 p) { float r = length(p.xz);
      return smoothstep(.2, .85, sin((atan(p.z, p.x) + p.y * 2.4) * 2.)) * smoothstep(.88, .4, r) * smoothstep(.95, .6, abs(p.y)); }
    void main() {
      vec3 n; float a = cover(vQ, n); if (a < .02) discard;
      vec3 v = vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]), c = vCol.rgb; vec4 back = vec4(-vTurn.xyz, vTurn.w);
      vec3 o = turned(n, back), rd = turned(refract(-v, n, .68), back); float band = 0., pale = 0.;
      for (int i = 1; i < 4; i++) { vec3 q = o + rd * (float(i) * .42); band = max(band, ribbon(q));
        pale = max(pale, ribbon(q.zyx * vec3(1., -1., 1.)) * .8); }
      float facing = max(dot(n, v), 0.), rim = pow(1. - facing, 2.4), under = smoothstep(-1., .5, n.y);
      vec3 inner = mix(c * mix(.42, .62, uDay), c * 1.18 + .06, band); inner = mix(inner, vec3(1., .97, .95), pale * (1. - band) * .42);
      inner *= mix(.5, 1., under) * (1. + .5 * pow(max(dot(n, -normalize(vec3(-.45, .72, .3))), 0.), 2.));
                                // light gathers on the far side
      vec3 col = inner + c * rim * .3 + room(reflect(-v, n)) * (.05 + .55 * rim) + c * vCol.a;
      gl_FragColor = seen(col, a); }`,
};
// Small balls without a pattern inside: lamps, pearls on the rails. aCol.a says how much light of its own it has.
const BEAD = {
  v: /* glsl */ `attribute vec4 aPos, aCol; varying vec2 vQ; varying vec4 vCol;
    void main() { vQ = position.xy * 2.; vCol = aCol; vec4 m = viewMatrix * vec4(aPos.xyz, 1.); m.xy += vQ * max(aPos.w, 1.2 * -m.z / uPx);
      gl_Position = projectionMatrix * m; }`,
  f: /* glsl */ `varying vec2 vQ; varying vec4 vCol; ${LIT}
    void main() { vec3 n; float a = cover(vQ, n); if (a < .02) discard; vec3 v = vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]);
      float f = max(dot(n, v), 0.), rim = pow(1. - f, 2.);
        vec3 body = vCol.rgb * (.35 + .5 * smoothstep(-.6, .8, n.y)) + room(reflect(-v, n)) * (.1 + .4 * rim);
      gl_FragColor = seen(mix(body, mix(vCol.rgb, vec3(1.), f * f * .55 * (1. - uDay * .6)), clamp(vCol.a, 0., 1.)), a); }`,
};
// The finished marbles stand on the wall of a glass column that turns; the far side is not drawn.
const DONE = {
  v: /* glsl */ `attribute vec4 aSpot; attribute vec3 aTone; attribute float aLit; uniform vec3 uAxis;
    uniform float uTurn, uRadius, uSize, uLit, uWave, uHot; varying vec2 vQ; varying vec4 vCol; varying float vSeed;
    void main() {
      vQ = position.xy * 2.; float a = aSpot.x + uTurn;
        vec3 p = uAxis + vec3(sin(a) * uRadius, aSpot.y, cos(a) * uRadius), eye = cameraPosition - uAxis;
      float front = dot(vec2(sin(a), cos(a)), normalize(eye.xz)); if (front < -.12) { gl_Position = vec4(2., 2., 2., 1.); return; }
      float hot = max(aLit * uLit, step(abs(aSpot.w - uHot), .25)), w = exp(-pow((aSpot.y - uWave) * 1.6, 2.)),
        r = uSize * (1. + .32 * hot) * aSpot.z;
      p += vec3(sin(a), 0., cos(a)) * hot * uSize * .9; vec4 m = viewMatrix * vec4(p, 1.); m.xy += vQ * r * 1.03; gl_Position = projectionMatrix * m;
      float rests = uLit * (1. - aLit);                          // the others step back: into the dark, or into the pale room
      vec3 c = mix(aTone * mix(1., .30, rests), mix(aTone, vec3(.86, .82, .95), .8 * rests), uDay);
      vCol = vec4(mix(c, mix(aTone, vec3(1.), .16 * (1. - uDay)), hot), max(hot * mix(.55, .15, uDay), w * .8));
        vCol.rgb *= mix(.62, 1., smoothstep(-.1, .7, front)); vSeed = aSpot.w; }`,
  f: /* glsl */ `varying vec2 vQ; varying vec4 vCol; varying float vSeed; ${LIT}
    void main() { vec3 n; float a = cover(vQ, n); if (a < .02) discard; vec3 v = vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]);
      float f = max(dot(n, v), 0.), rim = pow(1. - f, 2.2), s = h11(vSeed); vec3 q = n * 2.2 + s * 9.;
        float vein = smoothstep(.35, .8, sin(q.x * 2. + q.y * 3. * (s - .5) + s * 20.) * .5 + .5);
      vec3 c = vCol.rgb * mix(.62, 1.12, vein) * mix(.55, 1., smoothstep(-1., .5, n.y));
        c += room(reflect(-v, n)) * (.05 + .4 * rim) + vCol.rgb * vCol.a * .9;
      gl_FragColor = seen(c, a); }`,
};
const OPTIONS = { alphaToCoverage: true, toneMapped: false },
  square = (kit) => kit.own(new THREE.PlaneGeometry(1, 1));
/** Set to 1 while the picture for the mirror of the bench is drawn. */
export const forMirror = { value: 0 };
const sharp = () => ({ uSharp: { value: 1.6 }, uLinear: forMirror });

/** Marbles with a ribbon inside: open tasks, and what waits for a person. add(place, radius, colour, glow, quaternion). */
export class Marbles {
  constructor(kit, most) {
    this.kit = kit;
    this.pool = kit.pool(square(kit), { aPos: 4, aCol: 4, aTurn: 4 }, most, kit.solid(MARBLE, sharp(), OPTIONS));
  }
  begin() {
    this.pool.begin();
  }
  /** Answers false when there is no room for one more. */
  add(at, r, colour, glow = 0, turn = null) {
    const i = this.pool.next();
    if (i < 0) return false;
    const c = this.kit.seen(colour);
    this.pool.set('aPos', i, at.x, at.y, at.z, r);
    this.pool.set('aCol', i, c.r, c.g, c.b, glow);
    if (turn) this.pool.set('aTurn', i, turn.x, turn.y, turn.z, turn.w);
    else this.pool.set('aTurn', i, 0, 0, 0, 1);
    return true;
  }
  end() {
    this.pool.end();
  }
  get mesh() {
    return this.pool.mesh;
  }
}
/** Small balls: lamps and pearls. */
export class Beads {
  constructor(kit, most) {
    this.kit = kit;
    this.pool = kit.pool(square(kit), { aPos: 4, aCol: 4 }, most, kit.solid(BEAD, sharp(), OPTIONS));
  }
  begin() {
    this.pool.begin();
  }
  add(x, y, z, r, colour, glow = 0, dim = 1) {
    const i = this.pool.next();
    if (i < 0) return;
    const c = this.kit.seen(colour);
    this.pool.set('aPos', i, x, y, z, r);
    this.pool.set('aCol', i, c.r * dim, c.g * dim, c.b * dim, glow);
  }
  end() {
    this.pool.end();
  }
}
/** The balls of the column: `spots` (angle, height, size, number) and `tones` are written once; only the uniforms change from picture to picture. */
export function doneBalls(kit, { spots, tones, lit, uniforms }) {
  const g = kit.own(new THREE.InstancedBufferGeometry()),
    q = square(kit);
  g.index = q.index;
  g.setAttribute('position', q.attributes.position);
  g.setAttribute('aSpot', new THREE.InstancedBufferAttribute(spots, 4));
  g.setAttribute('aTone', new THREE.InstancedBufferAttribute(tones, 3));
  g.setAttribute('aLit', lit);
  g.instanceCount = 0;
  const mesh = new THREE.Mesh(g, kit.solid(DONE, { ...sharp(), ...uniforms }, OPTIONS));
  mesh.frustumCulled = false;
  kit.scene.add(mesh);
  return mesh;
}
