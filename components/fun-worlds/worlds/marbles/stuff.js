// stuff.js: the materials. One for wood, brass, steel, enamel and lacquer together (what a corner is made of is written in the corner), the polished
// bench that mirrors the machine, and clear glass.
import * as THREE from 'three';

const GRAIN = /* glsl */ `
  varying vec4 vMat; varying vec3 vLoc;
  float gh(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float gn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
    return mix(mix(gh(i), gh(i + vec2(1, 0)), f.x), mix(gh(i + vec2(0, 1)), gh(i + 1.), f.x), f.y); }`;

/** A standard material that reads aMat (roughness, metal, grain, glow) from the corners. more(shader) may change the shader further. */
export function stuff({ key = 'plain', uniforms = {}, more = null } = {}) {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true });
  m.customProgramCacheKey = () => `marbles-${key}`;
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, uniforms);
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 aMat; varying vec4 vMat; varying vec3 vLoc;')
      .replace('#include <color_vertex>', '#include <color_vertex>\nvMat = aMat; vLoc = position;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>${GRAIN}`)
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float grain = .5;
        if (vMat.z > .01) {
          float w = gn(vec2(vLoc.x * .55, vLoc.z * 2.2 + vLoc.y * 2.6)), rings = sin((vLoc.z * 9. + vLoc.y * 11. + w * 9.) * 2.2) * .5 + .5;
          grain = mix(rings, gn(vec2(vLoc.x * 3., (vLoc.y + vLoc.z) * 70.)), .45); diffuseColor.rgb *= 1. + (grain - .5) * .5 * vMat.z; }`,
      )
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = clamp(vMat.x + (grain - .5) * .16, .05, 1.);')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = vMat.y;')
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += diffuseColor.rgb * vMat.w;');
    more?.(s);
  };
  return m;
}

/** The bench is polished: it shows what `mirror` holds upside down, softly, and more of it where one looks along the table. */
export const polished = (uniforms) =>
  stuff({
    key: 'bench',
    uniforms,
    more: (s) => {
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', 'uniform sampler2D uMirror; uniform vec2 uSize; uniform float uShine;\n#include <common>')
        .replace(
          '#include <opaque_fragment>',
          `
      { vec2 q = gl_FragCoord.xy / uSize; q.y = 1. - q.y; q.x += (grain - .5) * .004; vec4 r = vec4(0.); float w = 0.;
        for (int i = -2; i < 3; i++) for (int j = 0; j < 2; j++) { float k = exp(-float(i * i) * .3);
          r += texture2D(uMirror, q + vec2((float(j) - .5) * .0035, float(i) * .0042)) * k; w += k; }
        r /= w; float f = .16 + .6 * pow(1. - max(dot(normalize(vNormal), normalize(vViewPosition)), 0.), 3.); f *= uShine * step(.0, vLoc.y);
        outgoingLight = mix(outgoingLight, r.rgb, clamp(r.a, 0., 1.) * f); }
      #include <opaque_fragment>`,
        );
    },
  });

/** Clear glass: only its rim, and two tall windows mirrored in it, are drawn. */
export function clearGlass(kit, { glass, shine }) {
  const seen = (c) => ({ value: new THREE.Color().setStyle(c, THREE.LinearSRGBColorSpace) });
  return kit.solid(
    {
      v: `varying vec3 vN, vV; void main() { vec4 w = modelMatrix * vec4(position, 1.); vN = normalize(mat3(modelMatrix) * normal); vV = cameraPosition - w.xyz;
      gl_Position = projectionMatrix * viewMatrix * w; }`,
      f: `uniform vec3 uRim, uShine; varying vec3 vN, vV;
      void main() { vec3 n = normalize(vN), v = normalize(vV); float d = dot(n, v); if (d < 0.) { n = -n; d = -d; }
        vec3 r = reflect(-v, n); float rim = pow(1. - d, 2.6), a = atan(r.x, r.z);
        float window = smoothstep(.09, .05, abs(a + .95)) + .5 * smoothstep(.16, .12, abs(a - 1.25)); window *= smoothstep(-.6, .2, r.y + .5);
        gl_FragColor = vec4(mix(uRim, uShine, clamp(window, 0., 1.)), clamp(rim * .5 + window * .3 + .035, 0., .8)); }`,
    },
    { uRim: seen(glass), uShine: seen(shine) },
    { transparent: true, depthWrite: false, side: THREE.DoubleSide, toneMapped: false },
  );
}
