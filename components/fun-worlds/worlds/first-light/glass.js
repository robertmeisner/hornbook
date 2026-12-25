// glass.js: the shaders of what one could touch: the sky, the prism, the gems and birds, the blades of the ring, the lenses.
// Colours are plain screen colours here (picture.managed: false), so what a shader says is what one sees.

const DIM = 'uniform float uDim;';
/** shortcut: so many tasks of a landing shine in the glass; the prism would have to trace more rays for more of them. */
export const SEEDS = 12;

// ----- the sky: baked once for each look into a cube, ink night or lilac daylight, without stars -----
export const SKY = {
  v: 'varying vec3 vD; void main() { vD = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
  f: /* glsl */`varying vec3 vD;
    float n3(vec3 p) { return (fbm(p.xy + p.z * 1.7) + fbm(p.yz + p.x * 1.3 + 9.) + fbm(p.zx + p.y * 1.9 + 4.)) / 3.; }
    void main() {
      vec3 d = normalize(vD); float a = n3(d * 1.7 + 3.), b = n3(d * 2.6 + vec3(a * 2.4)), c = n3(d * 5. + b * 2.);
      float left = smoothstep(.2, -1., d.x + d.y * .3), right = smoothstep(-.1, 1., d.x - d.y * .2), up = smoothstep(-.6, .9, d.y),
        cloud = smoothstep(.36, .72, b), wisp = smoothstep(.45, .75, c) * cloud;
      vec3 night = uMag * (.10 * left * cloud + .05 * wisp * left) + uVio * (.13 * cloud * (1. - left * .5) + .06 * wisp) + uCya
        * (.075 * right * cloud + .05 * wisp * right);
      night = (uBg + night * 1.35) * (.6 + .55 * up);
      vec3 day = mix(uBg, vec3(.955, .935, .985), cloud * .75); day = mix(day, vec3(.965, .80, .90), left * cloud * .55);
      day = mix(day, vec3(.76, .87, .985), right * cloud * .6);
      day = mix(day, vec3(.80, .765, .93), (1. - up) * .5) + wisp * .03; gl_FragColor = vec4(mix(night, day, uDay), 1.); }`,
};
export const BACK = {
  v: 'varying vec3 vD; void main() { vD = position; gl_Position = (projectionMatrix * mat4(mat3(viewMatrix)) * vec4(position, 1.)).xyww; }',
  f: /* glsl */`uniform samplerCube uSky; uniform float uPulse, uGrain; varying vec3 vD;
    void main() { vec3 c = textureCube(uSky, vD).rgb; float g = h21(gl_FragCoord.xy) - .5; c *= mix(mix(.72, 1.3, min(uWork, 1.2) / 1.2), 1., uDay);
      c *= 1. + uPulse * .8 * (1. - uDay * .8);
      gl_FragColor = vec4(c + g * uGrain * mix(.022, .026, uDay), 1.); }`,
};

// ----- the prism: a real glass body, each colour is traced through it with its own refraction -----
export const PRISM = {
  v: /* glsl */`uniform mat4 uInv; varying vec3 vP, vN, vEye;
    void main() { vP = position; vN = normal; vEye = (uInv * vec4(cameraPosition, 1.)).xyz;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`,
  f: /* glsl */`uniform samplerCube uSky; uniform mat3 uTurn; uniform float uDim, uShare, uOpen, uFail, uFlash, uSwing, uFlow; uniform vec4 uSeeds[${SEEDS}];
  uniform vec3 uSeedC[${SEEDS}]; varying vec3 vP, vN, vEye;
    const float R = 4.5, D = 3.4;
    vec3 nrm(int i) { return i == 0 ? vec3(0, -1, 0) : i == 1 ? vec3(.8660254, .5, 0) : i == 2 ? vec3(-.8660254, .5, 0) : i == 3 ? vec3(0, 0, 1)
      : vec3(0, 0, -1); }
    float off(int i) { return i < 3 ? R : D; }
    vec3 env(vec3 d) {
      vec3 w = uTurn * d, c = textureCube(uSky, w).rgb;
      float bar = smoothstep(.12, .0, abs(w.y - .55 + w.x * .25)) + .7 * smoothstep(.05, .0, abs(w.x + .62));
      return c * mix(2.3, 1.02, uDay) + bar * mix(vec3(.17, .14, .27), vec3(.10), uDay); }
    // the fan of colours inside: it reaches as far as the landing is
    vec3 fan(vec2 q) {
      vec2 e = vec2(-3.4, .9); float u = q.x - e.x; if (u < 0.) return vec3(0); float len = 7.4, w = .10 + u * .25, y = (q.y - e.y + u * .12) / w;
      float body = exp(-y * y * y * y * .8), go = smoothstep(uShare * len + .5, uShare * len - .9, u),
        power = mix(.14 + uFlow * .75, 1., uOpen) * go + uFlash * 1.6;
      vec3 c = mix(mix(uPale, spectrum(y * .8), smoothstep(.0, 2.6, u)), uRed, uFail); float tip = uOpen * exp(-pow((u - uShare * len) * 1.6, 2.)) * body;
      return c * body * power * 1.35 / (.55 + u * .16) + uPale * tip * .45 * (1. - uFail); }
    vec3 inside(vec3 p, vec3 d, float t, float first) {
      vec3 g = vec3(0); float tz = -p.z / d.z; if (tz > 0. && tz < t) g += fan((p + d * tz).xy) * min(1.15, .45 / abs(d.z)) * first;
      for (int i = 0; i < ${SEEDS}; i++) {
        vec4 s = uSeeds[i]; if (s.w <= 0.) continue; float k = clamp(dot(s.xyz - p, d), 0., t); vec3 x = p + d * k - s.xyz; float r = dot(x, x);
        g += (uSeedC[i] * .055 / (r + .035) + uPale * .012 / (r + .008)) * s.w * first; }
      return g; }
    vec3 trace(vec3 p, vec3 d, float ior, vec3 pick) {
      vec3 g = vec3(0); float keep = 1.;
      for (int b = 0; b < 4; b++) {
        float t = 1e4; int hit = 0;
        for (int i = 0; i < 5; i++) { float dn = dot(d, nrm(i)); if (dn > 1e-4) { float k = (off(i) - dot(p, nrm(i))) / dn; if (k < t) { t = k; hit = i; } } }
        t = max(t, 0.); g += inside(p, d, t, keep) * pick; p += d * t; vec3 m = nrm(hit), o = refract(d, -m, ior);
        if (dot(o, o) > 0.) { float F = pow(1. - abs(dot(o, m)), 4.); g += env(o) * pick * keep * (1. - F * .8); keep *= .12 + F * .7;
          if (keep < .15) return g; } else keep *= .82;
        d = reflect(d, -m); }
      return g + env(d) * pick * keep * .6; }
    void main() {
      vec3 rd = normalize(vP - vEye), n = normalize(vN); float cs = clamp(-dot(rd, n), 0., 1.), F = .05 + .95 * pow(1. - cs, 4.5);
      vec3 c = trace(vP, refract(rd, n, 1. / 1.385), 1.385, vec3(1, 0, 0)) + trace(vP, refract(rd, n, 1. / 1.42), 1.42, vec3(0, 1, 0))
        + trace(vP, refract(rd, n, 1. / 1.462), 1.462, vec3(0, 0, 1));
      c = mix(c, env(reflect(rd, n)) * 1.4, F * .8);
      float a = 1e3, b = 1e3; for (int i = 0; i < 5; i++) { float k = off(i) - dot(vP, nrm(i)); if (k < a) { b = a; a = k; } else b = min(b, k);
        }   // b: how far the nearest edge is
      float edge = smoothstep(.16, .02, b), halo = exp(-b * 2.6), sweep = .5 + .5 * sin(vP.x * .35 - vP.y * .28 + vP.z * .5 - uTime * .35 + uSwing * 9.);
      vec3 ec = mix(mix(spectrum(sin(vP.y * .33 + vP.x * .2 + uTime * .1)), uPale, .45 + .3 * sweep), uRed, uFail * .7);
      float eg = edge * (.5 + .7 * sweep) + halo * .13;
      float lit = dot(c, vec3(.33)); vec3 night = c + ec * (eg * (1. + uSwing * 2.) + uFlash * (.12 + halo * .6)),
        // on the light page a dark side of the glass is not grey: it takes a pale lilac on the left and a pale cyan on the right
        pale = mix(vec3(.82, .74, 1.), vec3(.68, .87, 1.), smoothstep(-.7, .9, vN.x + vP.y * .06)), rich = pale * (.86 + .22 * lit),
        day = mix(mix(c * vec3(.90, .885, .96), rich, .85 * smoothstep(1., .6, lit)), mix(uVio * .8, vec3(1.), sweep * .75), edge * .85)
          + spectrum(sin(b * 2.4 + vP.y * .4)) * halo * .16;
      gl_FragColor = vec4(mix(night, mix(day, uRed, uFail * (.12 + edge * .6)), uDay) * mix(.16, 1., uDim), 1.); }`,
};

// ----- the ring: one blade of glass for each test file, lit when its file has passed -----
export const BLADES = {
  v: /* glsl */`attribute float aI, aBad; uniform float uDim, uDone, uOpen, uCols, uRows, uFlash, uDrop, uFeast, uHush, uKnown, uSpread, uShake, uThrow;
    varying vec3 vC; varying float vA, vT;
    void main() {
      vT = position.y / .36; float col = floor(aI / uRows), row = aI - col * uRows, ang = 1.5708 - (col + .5) / uCols * 6.28318,
        open = smoothstep(0., 1., clamp(uSpread * 1.8 - (col / uCols) * .8, 0., 1.));
      float on = smoothstep(aI - .5, aI + 1.5, uDone) * uOpen, front = exp(-abs(uDone - aI) * .035) * step(aI, uDone),
        tip = front * uOpen, bad = aBad * uOpen;
      float r = 12.6 + mix(row * .16 + 1.6, row * .74, open) + aBad * uSpread * 1.1,
        big = 1. + (aBad * 2.6 + front * .5) * uSpread; vec3 p = position; p.y *= mix(.55, 1., open);
      float tw = (1. - open) * 1.2 + sin(uTime * .5 + col * .117 + row * .5) * .16 + uShake * sin(col * .4 + uNow * 9.) * .6, cw = cos(tw), sw = sin(tw);
      p = vec3(p.x * cw + p.z * sw, p.y, -p.x * sw + p.z * cw) * big; vec3 n = vec3(normal.x * cw + normal.z * sw, normal.y, -normal.x * sw + normal.z * cw);
      vec2 er = vec2(cos(ang), sin(ang)), et = vec2(-er.y, er.x); r += uThrow * h11(aI + 3.) * 3.;
      float lift = sin(col / uCols * 18.85 + uTime * .25) * .18 + (row - 3.) * -.12 + uShake * sin(row * .9 - uNow * 7.) * .5
        + uThrow * (h11(aI) - .5) * 5.;
      vec3 q = vec3(er * (r + p.y) + et * p.x, p.z + lift), N = normalize(normalMatrix * vec3(er * n.y + et * n.x, n.z));
      gl_Position = projectionMatrix * modelViewMatrix * vec4(q, 1.);
      float f = pow(abs(N.z), 3.) * .35 + pow(max(dot(N, normalize(vec3(sin(uTime * .21) * .8, .7, .6))), 0.), 9.) * 2.2;
      vec3 lit = mix(uMint, uPale, clamp(tip * .85 + f * .22 * (1. - uDay), 0., 1.));
      vC = mix(mix(uVio, uPale, .25), lit, on); vA = mix(.15 + f * .14, .42 + .26 * h11(aI * 1.7) + f * .6 + tip * 1.1 + uDay * .1, on);
      vA = mix(vA * .7, vA, uOpen);
      // how many files have passed is not on record: the ring only says that a landing is under way
      float run = pow(.5 + .5 * sin(ang * 3. + uTime * .9), 5.); vC = mix(mix(uVio, uPale, .35 + .5 * run), vC, uKnown);
      vA = mix((.3 + f * .3 + .55 * run) * uOpen, vA, uKnown);
      vA += uFlash * .6 + uShake * .5 * sin(ang * 6. - uNow * 8.); vC = mix(vC, uPale, uFlash * .4);
      if (uFeast > 0.) { float x = (col / uCols - uFeast * 1.2 * mix(1., uDone / (uCols * uRows), uOpen) + .06) * 16.,
          k = exp(-x * x) * mix(1., on, uOpen) * (.6 + .4 * step(.5, h11(aI + 9.)));
        vC = mix(vC, uGold, k); vA = vA * max(uOpen, sin(uFeast * 3.1416)) + k * .9; }
      vA *= 1. - .72 * uHush;
      vC = mix(vC, uRed, max(bad, uDrop)); vA = mix(vA, 1.1 + .5 * sin(uTime * 3.), bad) * uDim * (1. - .5 * uDrop); vA = mix(vA, vA * 1.1 + .06, uDay); }`,
  f: /* glsl */`varying vec3 vC; varying float vA, vT;
  void main() { float t = vT * .5 + .5; gl_FragColor = lay(mix(vC, uPale, pow(t, 5.) * .5 * (1. - uDay)), vA * (.45 + 1.05 * t * t)); }`,
};

// ----- gems and birds: glass that bends the baked sky. aGem: cut 0..1, glow, seed, wisp · aTint: colour -----
export const GEMS = {
  v: /* glsl */`attribute vec3 aCut, aTint; attribute vec4 aGem; varying vec3 vW, vL, vTint; varying vec4 vGem;
    void main() {
      vGem = aGem; vTint = aTint;
      #ifdef BIRD                                                       // aGem.x: how far the wings are up, in radians
        float far = abs(position.x), beat = aGem.x * smoothstep(.1, .8, far) + aGem.x * .35 * smoothstep(.8, 1.6, far);
        vec3 p = vec3(position.x * cos(beat), position.y + far * sin(beat), position.z); vL = p * .7;
      #else
        float sp = uTime * .3 + aGem.z * 40.; vec3 p = mix(position * (1. + .16 * sin(aGem.z * 60. + position.yzx * 7.)), aCut, aGem.x); vL = p;
        p = vec3(p.x * cos(sp) + p.z * sin(sp), p.y, -p.x * sin(sp) + p.z * cos(sp));
      #endif
      vec4 w = instanceMatrix * vec4(p, 1.); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
  f: /* glsl */`uniform samplerCube uSky; ${DIM} varying vec3 vW, vL, vTint; varying vec4 vGem;
    void main() {
      vec3 n = normalize(cross(dFdx(vW), dFdy(vW))), v = normalize(vW - cameraPosition), t = refract(v, n, .68), m = reflect(v, n);
      float c = abs(dot(n, v)), F = .06 + .94 * pow(1. - c, 3.);
      vec3 g = vec3(textureCube(uSky, t + n * .10).r, textureCube(uSky, t).g, textureCube(uSky, t - n * .10).b), r = textureCube(uSky, m).rgb;
      float s = pow(max(dot(m, normalize(vec3(-.35, .8, .45))), 0.), 14.) + .55 * pow(max(dot(m, normalize(vec3(.8, .1, .5))), 0.), 8.),
        core = exp(-dot(vL, vL) * 1.1);
      vec3 q = t * 2.7 + vL * .7; float cell = h11(dot(floor(q), vec3(1., 7., 13.)) + 3.), cell2 = h11(dot(floor(q.zxy * 1.9 + 5.), vec3(3., 11., 5.))),
        fire = cell * cell * .85 + pow(cell2, 6.) * 1.3;
      vec3 night = g * 1.6 + vTint * (.07 + fire * (.35 + .55 * c) + core * .16 + vGem.y * .34) + mix(vTint, spectrum(cell2 * 2. - 1.), .6) * pow(cell2, 5.)
        * .5 + r * F * 1.7 + uPale * s * .95 + vTint * F * .75;
      #ifdef BIRD
        float deep = .95;
      #else
        float deep = .42 + .3 * (1. - c) + .28 * cell;
      #endif
      vec3 day = mix(g, vTint, deep) * (.6 + .42 * c + .3 * cell2) + r * F * .2 + s * .75 + vGem.y * .05;
      gl_FragColor = vec4(mix(night * mix(.35, 1., uDim), day, uDay), 1.) * mix(1., .35 + F * .5, vGem.w); }`,
};

// ----- the lenses. aLens: strength, flash, marked -----
export const LENS = {
  v: /* glsl */`attribute vec3 aLens; varying vec2 vQ; varying vec3 vLens;
  void main() { vQ = position.xy * 2.; vLens = aLens; gl_Position = projectionMatrix * viewMatrix * instanceMatrix * vec4(position, 1.); }`,
  f: /* glsl */`${DIM} varying vec2 vQ; varying vec3 vLens;
    void main() {
      float r = length(vQ), an = atan(vQ.y, vQ.x); if (r > 1.) discard;
      float w = fwidth(r), rim = smoothstep(.022 + w, .01, abs(r - .93)), rim2 = smoothstep(.006 + w, .0, abs(r - .86));
      float glint = pow(.5 + .5 * sin(an * 2. + .6 + uTime * .12), 6.) + .5 * pow(.5 + .5 * sin(an + 2.4), 12.),
        body = smoothstep(.93, .9, r) * (.035 + .16 * pow(r, 7.)), ca = smoothstep(.70, .92, r) * smoothstep(.95, .92, r);
      vec3 c = mix(uPale, spectrum(sin(an * 1.5 + 1.)), .55); c = mix(c, mix(uVio, uPale, .2 + glint * .3), uDay * .8);
      float a = (rim * (.35 + glint) + rim2 * .22 + body + ca * .13) * vLens.x + vLens.y * (exp(-r * r * 4.) * .7 + rim) + vLens.z * rim * .8;
      gl_FragColor = lay(c, a * uDim * mix(1., 1.15, uDay)); }`,
};
