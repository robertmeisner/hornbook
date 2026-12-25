// light.js: the shaders of what is only light: the spectrum, the stars and their dust, trails, the steps of a run, the shell of a new version.

/** Three waves of a new version run along the arm; they are times of uNow. */
const WAVE = /* glsl */`uniform float uWave[3]; float wave(float s, float sharp) { float w = 0.; for (int i = 0; i < 3; i++) { float t = uNow - uWave[i];
  if (t > 0. && t < 6.) { float x = s - t * .24; w += exp(-x * x * sharp) * (1. - t / 6.); } } return w; }`;

/** onArm of places.js once more, for what the graphics card moves along the arm. */
const ARM = /* glsl */`vec3 onArm(float s, float v, float h) {
  float a = 10.2102 * s, t = a - 1.5708, r = 13.2 + 5.6 * pow(a, 1.06), w = .5 + 8.6 * pow(clamp(s * 5.5, 0., 1.), .72) + s * 5.,
    x = 4.2 + (r + v * w) * cos(t) * 1.12, y = 13.2 + (r + v * w) * sin(t), lean = clamp(s * 7., 0., 1.);
  return vec3(x, y * (1. - lean * .18612) + h * .58104 * lean, -y * .58104 * lean + h - 62. * pow(s, 1.2)); }`;

// ----- the spectrum: a sheet of light along the arm, as bright as each day was busy -----
export const SHEET = {
  v: /* glsl */`attribute vec2 aP; varying vec2 vP; varying float vFar;
  void main() { vP = aP; vec4 m = modelViewMatrix * vec4(position, 1.); vFar = -m.z; gl_Position = projectionMatrix * m; }`,
  f: /* glsl */`uniform sampler2D uDays; uniform float uDim, uRoot, uReach, uCount; ${WAVE} varying vec2 vP; varying float vFar;
    void main() {
      float s = vP.x, v = vP.y, day = texture2D(uDays, vec2(s, .5)).r, along = s * 60., n = fbm(vec2(along * .55 - uTime * .035, v * 2.4 + s * 9.)),
        f = fbm(vec2(along * .16 - uTime * .02, v * 11. + n * 2.2));
      float body = exp(-pow(abs(v) / .86, 4.) * 1.6), silk = smoothstep(.34, .78, f) * .8 + smoothstep(.35, .8, n) * .55,
        root = smoothstep(.105, .0, s) * uRoot;
      float a = body * (silk * day * .62 + day * .07 + root * (.8 + .6 * silk)) * smoothstep(uReach, uReach - .09, s + (n - .5) * .05), w = wave(s, 900.);
      vec3 c = mix(spectrum(v * 1.15 + (n - .5) * .5), uPale, clamp(w, 0., .8) + root * .22 * (1. - uDay));
      a = (a * mix(.34, 1.25, min(uWork, 1.1) / 1.1) + w * body * .5) * mix(1., smoothstep(8., 40., vFar), .8) * uDim;   // brighter when much goes on
      a *= mix(.95, .62, uDay);
      // a young project: only the lines on which its stars will stand
      float lines = smoothstep(.02, .0, abs(fract((v + 1.02) * 1.5) - .5) / 1.5), dots = smoothstep(.35, .5, abs(fract(s * 170. - uTime * .05) - .5));
      a += lines * step(abs(v), 1.) * (.12 + .5 * dots) * smoothstep(.75, .1, s) * smoothstep(.03, .09, s) * smoothstep(60., 0., uCount) * uDim;
      gl_FragColor = lay(c, a); }`,
};

// ----- stars, one for each finished task, and dust around them. aStar: number, s, v, chance · aLook: size, plain or milestone -----
const GATHER = /* glsl */`uniform float uGather, uWordW; uniform vec3 uWordC, uWordX, uWordY; attribute vec2 aGather;
  vec3 gather(vec3 p, float c) {                                    // the stars leave their places and write a word
    float k = clamp(uGather * 1.6 - c * .6, 0., 1.); k = k * k * (3. - 2. * k); vec3 g = uWordC + (uWordX * aGather.x + uWordY * aGather.y) * uWordW;
    return mix(p, g, k) + vec3(sin(c * 40.) * 14., cos(c * 31.) * 14., 10.) * sin(k * 3.1416); }`;
export const STARS = {
  v: /* glsl */`attribute vec4 aStar; attribute vec2 aLook; attribute float aLit; uniform float uCount, uHot, uLit, uDim; ${WAVE} ${GATHER} varying vec3 vC;
  varying float vA, vB, vCross;
    void main() {
      float w = wave(aStar.y, 700.), fresh = exp(-(uCount - 1. - aStar.x) * .22) * uHot, tw = .82 + .18 * sin(uTime * (.5 + aStar.w * 1.7) + aStar.w * 50.),
        rest = mix(.62, 1.08, min(uWork, 1.1) / 1.1),
        mile = step(1.5, aLook.y), on = aLit * uLit;
      vec3 p = position + normalize(position + vec3(0, 0, -30)) * w * 1.6; if (uGather > 0.) p = gather(p, aStar.w);
      vec4 m = modelViewMatrix * vec4(p, 1.); gl_Position = projectionMatrix * m;
      float far = -m.z, px = max(aLook.x * (1. + fresh * 1.6 + w * .7 + on * .8) * uPx / far, on * uPx * .011); vB = clamp(fresh + w + on * .45, 0., 1.);
      vCross = max(mile * .75, vB * .5) + on * .3;
      vA = tw * mix(rest, 1., max(uLit, uGather)) * (1. + w * .3 + on * .25) * mix(1., mix(.22, 1., on), uLit)
        * mix(uDim, 1., step(.001, uGather)) * smoothstep(4., 14., far);
      if (uGather > 0.) { float k = smoothstep(.5, 1., uGather); px *= 1. - .34 * k; vA *= 1. - .35 * k; }
      if (px < 1.6) { vA *= max(px / 1.6, .25); px = 1.6; } gl_PointSize = min(px, 64.);
      vC = mix(spectrum(aStar.z * 1.15), uPale, .75 * step(.5, aLook.y) * (1. - mile)); vC = mix(vC, uPale, mix(.3, .0, uDay) + vB * .6 * (1. - uDay));
      if (aStar.x >= uCount) gl_Position = vec4(2., 2., 2., 1.); }`,
  f: /* glsl */`varying vec3 vC; varying float vA, vB, vCross;
    void main() {
      vec2 q = gl_PointCoord * 2. - 1.; float r = length(q); if (r > 1.) discard;
      float a = mix(exp(-r * r * 26.) * 1.7, smoothstep(.36, .27, r), uDay) + exp(-r * r * 5.) * mix(.33, .26, uDay) * (1. - r);
      if (vCross > .2) a += (exp(-abs(q.x) * 26.) * (1. - abs(q.y)) + exp(-abs(q.y) * 26.) * (1. - abs(q.x))) * vCross;
      gl_FragColor = lay(mix(vC, uPale, exp(-r * r * 30.) * .55 * (1. - uDay)), a * vA); }`,
};
export const DUST = {
  v: /* glsl */`attribute vec4 aStar; attribute float aSize; uniform float uCount, uLit, uDim; ${WAVE} ${GATHER} varying vec3 vC; varying float vA;
    void main() {
      float w = wave(aStar.y, 700.); vec3 p = position + normalize(position + vec3(0, 0, -30)) * w * 1.6; if (uGather > 0.) p = gather(p, aStar.w);
      vec4 m = modelViewMatrix * vec4(p, 1.); gl_Position = projectionMatrix * m; float far = -m.z, px = aSize * (1. + w * .5) * uPx / far;
      vA = .34 * mix(.3, 1.2, max(min(uWork, 1.1) / 1.1, uGather)) * (1. + w * .5) * mix(1., .45, uLit) * uDim * smoothstep(4., 14., far);
      if (px < 1.6) { vA *= max(px / 1.6, .25); px = 1.6; } gl_PointSize = min(px, 60.); vC = mix(spectrum(aStar.z * 1.15), uPale, w * .6 * (1. - uDay));
      if (aStar.x >= uCount) gl_Position = vec4(2., 2., 2., 1.); }`,
  f: /* glsl */`varying vec3 vC; varying float vA; void main() { float r = length(gl_PointCoord * 2. - 1.); if (r > 1.) discard; gl_FragColor = lay(mix(vC,
    uPale, exp(-r * r * 30.) * .55 * (1. - uDay)), exp(-r * r * 3.5) * .78 * vA); }`,
};

// ----- the light an agent leaves behind on its way round a task: longer is more alive -----
export const TRAIL = {
  // centre, angle · the two axes of the orbit, how far back it reaches, width
  v: /* glsl */`attribute vec4 aC, aU, aV, aCol; varying vec2 vQ; varying vec4 vCol;
    vec3 at(float a) { return aC.xyz + aU.xyz * cos(a) + aV.xyz * sin(a); }
    void main() {
      float k = position.x + .5, a = aC.w - (1. - k) * aU.w; vec4 m = viewMatrix * vec4(at(a), 1.), n = viewMatrix * vec4(at(a + .05), 1.);
      vec3 s = normalize(cross(n.xyz - m.xyz, m.xyz));
      m.xyz += s * position.y * 2. * max(aV.w * k, 1.1 * -m.z / uPx * k); vQ = vec2(k, position.y * 2.); vCol = aCol; gl_Position = projectionMatrix * m; }`,
  f: /* glsl */`varying vec2 vQ; varying vec4 vCol;
  void main() { gl_FragColor = lay(mix(vCol.rgb, uPale, vQ.x * .5 * (1. - uDay)), exp(-vQ.y * vQ.y * 4.) * vQ.x * vQ.x * vCol.a); }`,
};

// ----- the river: the light on its way through the lenses, white before the prism and in colours behind it -----
// aRun: where it began, how far from the middle, turn, chance. A stretch of the way holds as many of them as tasks went through it lately (uLevel).
export const RIVER = {
  v: /* glsl */`attribute vec4 aRun; uniform vec3 uAt[7]; uniform float uCut[9], uLevel[8], uRun, uDim; varying vec3 vC; varying float vA;
    ${ARM}
    void main() {
      float way = fract(aRun.x + uRun * (.75 + .5 * aRun.w)) * uCut[8], f = 0.; int i = 0;
      for (int j = 0; j < 8; j++) if (way >= uCut[j]) { i = j; f = (way - uCut[j]) / (uCut[j + 1] - uCut[j]); }
      float r = aRun.y, a = aRun.z * 6.28318 + way * .16 + uTime * .1; vec3 p;
      if (i < 6) { p = mix(uAt[i], uAt[i + 1], f); vec3 d = normalize(uAt[0] - uAt[6]), u = normalize(cross(vec3(0, 1, 0), d)), v = cross(d, u);
        p += (u * cos(a) + v * sin(a)) * (.12 + 1.25 * r * r) * (i == 5 ? 1. - f * .85 : 1.); vC = uPale; }
      else { float s = i == 6 ? f * .06 : .06 + f * .2, v = (r * 2. - 1.) * 1.1; p = onArm(s, v, (aRun.z - .5) * 3. + 1.); vC = spectrum(v * 1.15); }
      float level = uLevel[i], on = smoothstep(aRun.w, aRun.w + .12, level * 1.05); vC = mix(vC, i < 6 ? uVio : vC, uDay);
      vec4 m = modelViewMatrix * vec4(p, 1.); gl_Position = projectionMatrix * m; float px = (.26 + .7 * pow(fract(aRun.w * 91.), 6.)) * uPx / -m.z;
      vA = on * (.35 + .5 * level) * uDim * smoothstep(4., 12., -m.z); if (px < 1.6) { vA *= max(px / 1.6, .3); px = 1.6; } gl_PointSize = min(px, 40.);
      if (on < .01) gl_Position = vec4(2., 2., 2., 1.); }`,
  f: /* glsl */`varying vec3 vC; varying float vA; void main() { float r = length(gl_PointCoord * 2. - 1.); if (r > 1.) discard;
    gl_FragColor = lay(mix(vC, uPale, exp(-r * r * 30.) * .5 * (1. - uDay)), (exp(-r * r * 5.) * .6 + exp(-r * r * 30.)) * vA); }`,
};

// ----- flat rings that face the viewer. aArg: 0 the steps of a run (how many, at which, how alive) or 1 a place kept free -----
export const DIAL = {
  v: /* glsl */`attribute vec4 aPos, aCol, aArg; varying vec2 vQ; varying vec4 vCol, vArg;
  void main() { vQ = position.xy * 2.; vCol = aCol; vArg = aArg; vec4 m = viewMatrix * vec4(aPos.xyz, 1.); m.xy += vQ * aPos.w;
    gl_Position = projectionMatrix * m; }`,
  f: /* glsl */`varying vec2 vQ; varying vec4 vCol, vArg;
    void main() {
      float r = length(vQ), a, w = fwidth(r) * 1.1, turn = atan(vQ.y, vQ.x) / 6.28318; vec3 c = vCol.rgb; if (r > 1.) discard;
      if (vArg.x < .5) {
        float n = vArg.y, u = fract(.25 - turn) * n, i = floor(u), f = fract(u), gap = min(f, 1. - f) / n * 6.28 * r, seg = smoothstep(.02, .02 + w, gap),
          line = smoothstep(.075 + w, .075, abs(r - .86)), thin = smoothstep(.02 + w, .02, abs(r - .86));
        if (i < vArg.z) a = line * .95; else if (i < vArg.z + .5) { a = line
          * (.45 + .75 * smoothstep(.25, 0., abs(f - fract(uTime * .5 * vArg.w))) * vArg.w) + thin * .3; c = mix(c, uPale, .55 * (1. - uDay));
          } else a = thin * .55;
        a *= seg;
      } else a = smoothstep(.012 + w, .012, abs(r - .9)) * step(.45, fract(turn * 34.558 + uTime * .1));
      gl_FragColor = lay(c, a * vCol.a); }`,
};

// ----- a new version: a bubble of light that grows to about the size of the ring; its edge is soft and it has nothing inside -----
export const SHELL = {
  v: /* glsl */`varying vec3 vN, vV; void main() { vec4 m = modelViewMatrix * vec4(position, 1.); vN = normalize(normalMatrix * normal);
    vV = normalize(m.xyz); gl_Position = projectionMatrix * m; }`,
  f: /* glsl */`uniform float uLife; varying vec3 vN, vV;
    void main() { float c = abs(dot(normalize(vN), normalize(vV))), rim = smoothstep(0., .3, c) * smoothstep(.75, .3, c);
      gl_FragColor = lay(mix(uCya, uMag, smoothstep(.15, .6, c)), rim * rim * .55 * uLife); }`,
};
