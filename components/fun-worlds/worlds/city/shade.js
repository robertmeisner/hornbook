// shade.js: the shaders of the city. COMMON of the kit stands in front of each: ink colours, uDay (1 in the light look), noise and lay().
// Air is one function of the screen, so that everything far away melts into the same picture. uHour: 0 deep night … 1 noon, uDusk: near sunrise and sunset.

const AIR = /* glsl */ `
uniform vec2 uRes; uniform vec4 uMoon, uCity; uniform float uHour, uDusk, uAlarm;
vec3 air(vec2 q) {
  vec3 low = mix(vec3(.112, .060, .190), vec3(.150, .130, .330), uHour), high = mix(vec3(.034, .026, .085), vec3(.070, .075, .200), uHour);
  low = mix(low, vec3(.330, .130, .270), uDusk * .7); vec3 c = mix(low, high, smoothstep(.55, 1.02, q.y));
  float band = (q.y - .84 - .05 * q.x) / .13; c += uDusk * exp(-band * band) * vec3(.36, .16, .34);                    // the first and the last light
  c += mix(vec3(.30, .06, .22), vec3(.32, .10, .28), uDusk) * pow(max(0., 1. - distance(q, vec2(-.02, .62)) * 1.5), 2.);
  c += vec3(.03, .13, .25) * pow(max(0., 1. - distance(q, vec2(1., .84)) * 1.2), 2.);
  // the light of the city in the haze over it
  vec2 t = (q - uCity.xy) * vec2(1.5, 2.3); c += vec3(.36, .17, .44) * uCity.z * exp(-dot(t, t) * 5.);
  vec3 dlow = mix(vec3(.905, .870, .955), vec3(.975, .860, .880), uDusk), dhigh = mix(vec3(.700, .690, .905), vec3(.760, .790, .955), uHour);
  vec3 d = mix(dlow, dhigh, smoothstep(.52, 1.05, q.y)); return mix(c, d, uDay) + vec3(.10, -.01, -.005) * uAlarm * mix(1., .6, uDay);
}
float faraway(vec3 w) { return smoothstep(44., 118., length(w.xz - vec2(-4., -6.)) - w.y * .4) * .97; }
const float LAND = .6, SINK = 20.;
/** One light for everything solid: moon or sun, the glow of the streets from below, and the colour of the thing itself. */
vec3 lit(vec3 base, vec3 n, vec3 w) {
  vec3 to = normalize(mix(vec3(.45, .62, .52), vec3(.55, .72, .42), uDay));
    float up = max(n.y, 0.), sun = max(dot(n, to), 0.), low = exp(-max(w.y - LAND, 0.) * .5) * (1. - up);
  vec3 night = vec3(.052, .044, .100) * (.8 + .8 * up) + base * (.10 + .20 * sun + .10 * up) + vec3(.09, .08, .19) * sun * (.7 + .8 * uHour);
  night += mix(vec3(.55, .15, .46), vec3(.12, .36, .66), smoothstep(-26., 24., w.x)) * (.12 + .20 * min(uWork, 1.2)) * low;
  vec3 day = mix(vec3(.955, .940, .985), base, .42) * (vec3(.60, .59, .69) + vec3(.44, .41, .35) * sun) * mix(.84, 1., smoothstep(0., 2.4,
    w.y - LAND + up * 2.));
  return mix(night, day, uDay);
}`;

/** Everything solid. One thing by itself (melted, with colours in its corners),
  or many of a kind: then `instanceColor` tints what is marked for it. */
export const SOLID = {
  v: /* glsl */ `${AIR}
  attribute vec2 aSkin; uniform float uCount, uClip, uSink[96]; varying vec3 vN, vW, vC; varying vec2 vUvs, vSize; varying vec4 vLook;
    varying float vGlow, vPave, vNeon;
  #ifdef USE_INSTANCING
  attribute vec4 aLook;
  #else
  attribute vec3 aFrom;
  #endif
  void main() {
    bool gold = aSkin.x >= 2.;                                                                          // the gold of the kit, see models.js
    vC = color; vGlow = gold ? aSkin.x - 2. : aSkin.x; vPave = vNeon = 0.; vec3 p = position; vN = normal; vUvs = vec2(0.); vSize = vec2(1.);
    #ifdef USE_INSTANCING
    vC = mix(color, instanceColor, aSkin.y); vLook = aLook; vec4 w = modelMatrix * instanceMatrix * vec4(p, 1.);
      vec3 s = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
    vN = mat3(instanceMatrix) * (normal / max(s * s, vec3(1e-5))); vUvs = uv; vSize = abs(normal.x) > .5 ? s.zy : abs(normal.y) > .5 ? s.xz : s.xy;
    #else
    vPave = aSkin.y; vNeon = 1.; vGlow *= mix(.40 + .60 * min(uWork * 1.25, 1.), 1., uDay * .6);  // the neon of the quays rests when the work does
    // a storey is there as soon as its first task is done
    float on = clamp((uCount - aFrom.x) * .7, 0., 1.); if (aFrom.x < 0.) on = 1.; vLook = vec4(1., 0., 0., 0.); p.y = mix(aFrom.y, p.y, on);
    p.y -= SINK * uSink[int(aFrom.z + .5)];                                                            // into the ground, to make way for a window behind it
      vec4 w = modelMatrix * vec4(p, 1.); if (on <= 0.) w.xyz = vec3(0., -9., 0.);
    #endif
    if (gold) vC = mix(uGold, uPale, mix(.12, .5, uDay));
    vN = normalize(vN); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
  // aLook: light of the glowing parts, 1 = only the edges (a drawing), rows of lit windows, brighter because it is pointed at
  f: /* glsl */ `${AIR}
  uniform float uClip; varying vec3 vN, vW, vC; varying vec2 vUvs, vSize; varying vec4 vLook; varying float vGlow, vPave, vNeon;
  void main() {
    if (uClip > .5 && vW.y < 0.) discard; vec3 n = normalize(vN), c;
    if (vLook.y > .5) { vec2 e = min(vUvs, 1. - vUvs) * vSize; float d = min(e.x, e.y), w = max(.045, fwidth(d) * .9); if (d > w) discard;
      c = mix(vC * (.35 + .8 * vLook.x), mix(air(gl_FragCoord.xy / uRes), vC, min(1., .25 + .75 * vLook.x)), uDay); }
    else {
      c = lit(vC, n, vW);
      if (vPave > .5) { // paving: large slabs, worn here and there, wet enough to shine a little
        vec2 g = abs(fract(vW.xz / 1.7) - .5); float seam = smoothstep(.485, .5, max(g.x, g.y)) * n.y,
          wear = n2(vW.xz * .5) * .6 + n2(vW.xz * 2.3) * .4, tile = h21(floor(vW.xz / 1.7));
        vec3 night = vec3(.034, .029, .066) + vC * (.10 + .10 * wear + .05 * tile) + vC * seam * .16, day = mix(vec3(.93, .915, .97), vC,
          .20) * (.90 + .07 * wear + .04 * tile) - seam * .05;
        c = mix(c, mix(night, day, uDay), n.y); }
      #ifdef USE_INSTANCING
      c += vC * (.16 + .16 * max(n.y, 0.) + .12 * max(n.z, 0.)) * (.4 + .6 * vLook.x) * (1. - uDay);             // the work stands in work light
      #endif
      if (vLook.z > .01 && abs(n.y) < .5) { vec2 g = vec2(max(1., floor(vSize.x / .62)), 1.), f = fract(vUvs * g), i = floor(vUvs * g);
        float seed = h21(i + floor(vW.xz * 3.));
        float pane = smoothstep(.20, .25, f.x) * smoothstep(.80, .75, f.x) * smoothstep(.22, .30, f.y) * smoothstep(.86, .78, f.y);
        c = mix(c, mix(mix(uGold, uPale, seed * .6) * (.72 + .4 * f.y), mix(uGold, vC, .25) * 1.05, uDay), pane * vLook.z); }
      c = mix(c, vC * mix(1.12 + .5 * smoothstep(.55, 1.1, uWork) * vNeon, .98, uDay), clamp(vGlow * vLook.x, 0., 1.)); }
    c += vLook.w * mix(vec3(.16, .14, .22), vec3(.08), uDay); gl_FragColor = vec4(mix(c, air(gl_FragCoord.xy / uRes), faraway(vW)), 1.); }`,
};

/** The windows: one finished task each. uCount says how many are lit, aLit and uLit which ones a person has picked. */
export const WINDOW = {
  v: /* glsl */ `${AIR}
  attribute vec4 aPos, aCol; attribute float aLit, aHouse; uniform float uCount, uLit, uFresh, uCat, uSink[96]; uniform vec4 uWave; varying vec2 vQ;
    varying vec3 vC, vW; varying vec4 vMood; varying float vPick;
  void main() {
    float id = float(gl_InstanceID), on = clamp(uCount - id, 0., 1.), unit = fract(aPos.w) * 2.; bool side = aPos.w >= 1.; vPick = aLit;
    float sink = SINK * uSink[int(aHouse + .5)];
    vec2 q = position.xy * vec2(.40, .42) * unit * on * (1. + aLit * uLit * .14); vec3 p = side ? vec3(0., q.y, -q.x) : vec3(q, 0.); p += aPos.xyz; p.y -= sink;
      vW = p; vQ = uv; vC = aCol.rgb;
    float r = distance(p, uWave.xyz) - (uNow - uWave.w) * 24.;
      vMood = vec4(aCol.w, step(uFresh, id), abs(id - uCat) < .5 ? 1. : 0., exp(-r * r * .06) * step(uNow - uWave.w, 4.));
    gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.); }`,
  f: /* glsl */ `${AIR}
  uniform float uLit, uLate; varying vec2 vQ; varying vec3 vC, vW; varying vec4 vMood; varying float vPick;
  void main() {
    float s = vMood.x, lamp = .70 + .42 * smoothstep(.05, 1., vQ.y), blind = step(1. - .5 * fract(s * 7.3) * step(.62, fract(s * 3.1)), vQ.y),
      frame = step(abs(vQ.x - .5), .04) * step(.5, fract(s * 5.7));
    vec3 tone = mix(vC, uMint, vMood.y * .55); float level = (.62 + .42 * s) * lamp * (1. - .4 * blind) * (1. - .45 * frame) * (.80
      + .42 * min(uWork * 1.2, 1.2)) * (1. - uLate * (.08 + .34 * step(.55, fract(s * 9.1))));              // in the small hours some are dimmed
    vec3 night = mix(tone, vec3(1., .95, .88), .20 + .25 * s * lamp) * level, day = mix(tone, vec3(1.),
      .10 + .22 * vQ.y) * (.90 + .16 * s) * (1. - .18 * frame);
    if (vMood.z > .5) { // the cat that lives here
      vec2 c = (vQ - vec2(.52, 0.)) * vec2(1.1, 1.); float body = min(length((c - vec2(0., .2)) * vec2(1., .8)) - .2, length(c - vec2(0., .5)) - .14);
      body = min(body, length(c - vec2(.3 + .05 * sin(uTime * 1.7) * c.y * 3., clamp(c.y, .05, .42))) - .035);
        body = min(body, max(abs(abs(c.x) - .09) - .045 + (c.y - .58) * .4, abs(c.y - .63) - .07));
      float in_ = smoothstep(.02, -.02, body); night = mix(uGold, vec3(.03, .02, .05), in_);
        day = mix(vec3(1., .86, .6), vec3(.16, .1, .22), in_); }
    vec3 c = mix(night, day, uDay) + vMood.w * vec3(.5, .45, .6) * (1. - uDay);
    c = mix(c, mix(mix(c * .16, vec3(1., .93, .72) * (.82 + .28 * lamp) * (1. - .4 * frame), vPick), mix(mix(c, vec3(.93, .91, .97), .82), uMag,
      vPick), uDay), uLit);
    gl_FragColor = vec4(mix(c, air(gl_FragCoord.xy / uRes), faraway(vW) * (1. - vPick * uLit)), 1.); }`,
};

/** Small lamps that always face the eye, in one call. Street lamps (aCol.w < 0) shine with uStreet;
  those of the bridge have a number and pass one test file each. */
export const LAMP = {
  v: /* glsl */ `${AIR}
  attribute vec4 aPos, aCol; uniform float uStreet, uShown, uFail, uOpen, uBlind, uWaveAt; uniform vec3 uLampTone; varying vec2 vQ; varying vec4 vC;
    varying vec3 vW;
  void main() {
    vec4 m = viewMatrix * vec4(aPos.xyz, 1.); float size = aPos.w, px = -m.z / uPx, n = aCol.w; vC = vec4(aCol.rgb, uStreet);
    if (n >= 0.) {
      float on = clamp(uShown - n, 0., 1.), edge = exp(-abs(uShown - n) * .05) * on, bad = uFail * step(uShown - uFail - .01, n) * on * step(.5,
        uFail);
      vec3 off = mix(uVio * .55, uVio * .6, uDay); float wave = exp(-pow((aCol.x - uWaveAt) * 14., 2.));
      vC = vec4(mix(off, mix(uLampTone, uPale, edge * .7 * (1. - uDay)), on), mix(.34 + .3 * uDay, .95, on)); size *= 1. + .5 * edge * uOpen + wave;
      vC = mix(vC, vec4(uGold, .30 + .45 * pow(.5 + .5 * sin(aCol.x * 26. - uTime * 1.6), 3.)), uBlind); if (bad > .5) { vC = vec4(uRed, 1.);
        size *= 2.3; }
      vC = mix(vC, vec4(uMint, 1.), min(1., wave)); }
    size = max(size, px * 2.3); m.xy += position.xy * 2. * size; vQ = position.xy * 2.; vW = aPos.xyz; gl_Position = projectionMatrix * m; }`,
  f: /* glsl */ `${AIR}
  uniform float uClip; varying vec2 vQ; varying vec4 vC; varying vec3 vW;
  void main() { if (uClip > .5 && vW.y < 0.) discard; float r = length(vQ); if (r > 1.) discard;
    float a = exp(-r * r * 6.) * .55 * (1. - r) + smoothstep(.46, .26, r);
      gl_FragColor = lay(mix(vC.rgb, uPale, smoothstep(.3, 0., r) * .6 * (1. - uDay)), a * vC.a * (1. - faraway(vW))); }`,
};

/** Light that lies on the ground under a lamp. */
export const POOL = {
  v: /* glsl */ `${AIR} attribute vec4 aPos, aCol; varying vec2 vQ; varying vec3 vC, vW; void main() { vQ = position.xy * 2.; vC = aCol.rgb;
    vW = aPos.xyz + vec3(vQ.x, 0., vQ.y) * aPos.w; gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.); }`,
  f: /* glsl */ `${AIR} uniform float uStreet; varying vec2 vQ; varying vec3 vC, vW; void main() { float r = dot(vQ, vQ); if (r > 1.) discard;
    gl_FragColor = lay(vC, (1. - r) * (1. - r) * .30 * uStreet * (1. - uDay * .85) * (1. - faraway(vW))); }`,
};

/** The water: it mirrors the picture that was drawn upside down before (uMirror), and the moon lays a road of light on it. */
export const WATER = {
  v: 'varying vec3 vW; void main() { vec4 w = modelMatrix * vec4(position, 1.); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
  f: /* glsl */ `${AIR}
  uniform sampler2D uMirror; varying vec3 vW;
  void main() {
    vec2 q = gl_FragCoord.xy / uRes, p = vW.xz; float far = faraway(vW), near = 1. - smoothstep(20., 90., length(p + vec2(4., 6.)));
    float w = n2(p * vec2(.55, 1.6) + vec2(uTime * .22, uTime * .35)) + .5 * n2(p * vec2(1.4, 3.6) - uTime * .4) - .75; w *= .22 + .78 * near;
    float dither = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715)))); vec4 m = vec4(0.);
    for (int i = 0; i < 8; i++) { float k = (float(i) + dither * .6) / 8.;
      m += texture2D(uMirror, vec2(1. - q.x - w * .008, q.y + w * .022 + (k - .3) * .05)) * (1.25 - k * .8); } m /= 6.8;
    vec3 sky = air(vec2(q.x, 1.1 - q.y * .3)), night = vec3(.020, .016, .050) + sky * .30
      + m.rgb * (.82 + .34 * min(uWork, 1.2)), day = mix(vec3(.72, .765, .945), sky,
      .35) * (1. - m.a * .52) + m.rgb * .50;
    night += vec3(.055, .050, .115) * smoothstep(.22, .72, w) * (.6 + uHour); day += vec3(.10) * smoothstep(.22, .72, w);
    vec3 c = mix(mix(night, day, uDay), air(q), far);
    float below = uMoon.y - q.y, wide = .014 + .11 * max(below, 0.), side = abs(q.x - uMoon.x) * uRes.x / uRes.y, ripple = n2(vec2(q.x * 70.,
      q.y * 330. + uTime * .9)) * n2(vec2(q.x * 24. - uTime * .3, q.y * 120.));
    c += mix(vec3(.62, .55, .95), vec3(.26, .25, .22), uDay) * uMoon.w * step(0., below) * exp(-pow(side / wide, 2.)) * exp(-max(below,
      0.) * 2.4) * smoothstep(.12, .60, ripple) * .75;
    gl_FragColor = vec4(c, 1.); }`,
};

export const SKY = /* glsl */ `${AIR}
  void main() { vec2 q = gl_FragCoord.xy / uRes; vec3 c = air(q); vec2 g = q * uRes / 3.2, i = floor(g);
    float s = h21(i), star = step(.9972, s) * smoothstep(.9, .1, length(fract(g) - .5) * 2.);
    c += star * (.35 + .4 * sin(uTime * (.4 + s * 3.) + s * 90.) * .5) * smoothstep(.62, 1., q.y) * (1. - uDay) * (1. - uHour * .7);
      gl_FragColor = vec4(c, 1.); }`;

/** Mist over a field of which nothing is known: it dims the frame and the ground, and drifts. */
export const MIST = {
  v: /* glsl */ `varying vec2 vQ; varying vec3 vW; void main() { vQ = uv * 2. - 1.;
    vec4 w = modelMatrix * vec4(position, 1.); vW = w.xyz;
    gl_Position = projectionMatrix * viewMatrix * w; }`,
  f: /* glsl */ `${AIR}
  uniform float uMist, uLayer; varying vec2 vQ; varying vec3 vW;
  void main() { vec2 e = 1. - abs(vQ); float edge = smoothstep(0., .16, e.x) * smoothstep(0., .16, e.y),
      puff = fbm(vW.xz * .34 + vec2(uTime * .05, uLayer * 7.) - uTime * .02);
    vec3 c = mix(mix(vec3(.075, .062, .145), vec3(.20, .17, .34), puff), mix(vec3(.72, .71, .85), vec3(.86, .85, .94), puff), uDay);
    gl_FragColor = vec4(c, edge * uMist * mix(.82, .60 * smoothstep(.25, .75, puff), uLayer)); }`,
};

/** The moon as it really is on that day: uAge 0 new, .5 full. */
export const MOON = {
  v: /* glsl */ `uniform float uSize; varying vec2 vQ;
  void main() { vQ = position.xy * 4.; vec4 m = modelViewMatrix * vec4(0., 0., 0., 1.); m.xy += vQ * uSize; gl_Position = projectionMatrix * m; }`,
  f: /* glsl */ `uniform float uAge; varying vec2 vQ;
  void main() { float r = length(vQ), side = uAge < .5 ? 1. : -1., edge = cos(uAge * 6.2832) * sqrt(max(0., 1. - vQ.y * vQ.y)),
    light = smoothstep(-.06, .06, vQ.x * side - edge);
    float seas = smoothstep(-.1, .6, sin(vQ.x * 3.1 + sin(vQ.y * 4.)) * sin(vQ.y * 2.3 + 1.)), disc = smoothstep(1., .955, r),
      full = .5 - .5 * cos(uAge * 6.2832);
    vec3 face = mix(vec3(.97, .93, 1.) * (1. - .17 * seas), vec3(1., .985, .94), uDay);
      float a = disc * mix(.10, 1., light), halo = exp(-max(r - .9, 0.) * 2.6) * .26 * full * smoothstep(2., 1.4, r) * (1. - disc);
    gl_FragColor = vec4(face * a * mix(.92, .95, uDay) + mix(vec3(.55, .45, .95), vec3(1., .95, .8), uDay) * halo, a * .96 + halo * uDay * .4); }`,
};

/** The roads: dark tar with a line of light in the colour of what comes next, as strong as the traffic of the last hour. aWay: number, units, side. */
export const ROAD = {
  v: /* glsl */ `${AIR} attribute vec4 aWay; uniform float uPower[WAYS], uHot[WAYS]; uniform vec3 uTone[WAYS]; varying vec4 vRun; varying vec3 vC, vW;
  void main() { int i = int(aWay.x + .5); vRun = vec4(aWay.y, aWay.z, uPower[i], uHot[i]); vC = uTone[i]; vW = position;
    gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.); }`,
  f: /* glsl */ `${AIR} uniform float uDash; varying vec4 vRun; varying vec3 vC, vW;
  void main() { float y = abs(vRun.y), p = vRun.z, edge = smoothstep(.98, .86, y) * mix(.16, 1., smoothstep(.02, .16, p)), rim = smoothstep(.70, .80,
    y) * smoothstep(.94, .86, y), core = exp(-y * y * mix(26., 5., min(p, 1.)));
    vec3 tar = mix(vec3(.046, .040, .092), vec3(.71, .69, .83), uDay), glow = mix(vC, uPale, core * .25 * (1. - uDay));
    float gap = uDash * smoothstep(.22, .28, abs(fract(vRun.x / 1.6) - .5));                 // dashed: the last hour is not known as a whole
    float a = (rim * (.13 + .55 * p + .6 * vRun.w) + core * (.05 + .55 * p + .5 * vRun.w)) * (1. - gap);
      vec3 c = mix(tar + glow * a, mix(tar, vC, min(1., a * 1.05)), uDay);
    gl_FragColor = vec4(mix(c, air(gl_FragCoord.xy / uRes), faraway(vW)), edge * .94); }`,
};
