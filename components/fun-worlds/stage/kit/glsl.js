// glsl.js: pieces for own shaders. COMMON stands in front of every shader made with kit.light, kit.solid and kit.screen.
export const COMMON = /* glsl */`
  uniform float uTime, uNow, uDay, uPx, uWork; uniform vec3 uMag, uVio, uCya, uPale, uMint, uAmber, uRed, uGold, uBg;
  // one way to lay light on a picture for both looks: it adds up in the dark, and lies on the page like pigment in the light
  vec4 lay(vec3 c, float a) { a = max(a, 0.); return vec4(c * mix(a, min(a, 1.), uDay), min(a, 1.) * uDay); }
  float h11(float p) { p = fract(p * .1031); p *= p + 33.33; return fract(p * (p + p)); }
  float h21(vec2 p) { vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
  float n2(vec2 p) {
    vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
    return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + 1.), f.x), f.y);
  }
  float fbm(vec2 p) { return .5 * n2(p) + .27 * n2(p * 2.1 + 7.) + .15 * n2(p * 4.3 + 3.) + .08 * n2(p * 8.7); }
  vec3 spectrum(float v) { return v > 0. ? mix(uVio, uMag, smoothstep(0., .75, v)) : mix(uVio, uCya, smoothstep(0., .75, -v));
    }   // -1 cyan, 0 violet, 1 magenta
`;
