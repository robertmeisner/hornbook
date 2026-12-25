// shade.js: the shadow of the dragon while it flies. The lamp stands so low that the shadow of something high falls far behind the book. So this
// one is worked out from the line of the body, for every point of the paper below it: small and dark when the body is near, wide and pale when it
// is high. It lies on the pages, on the leaf that turns and on the desk.
import * as THREE from 'three';

const SPOTS = 20, // points of the body that are asked for each point of the paper
  WIDE = 5; // so far beside the body there may still be something of it

export class Shade {
  constructor() {
    this.body = Array.from({ length: SPOTS }, () => new THREE.Vector4());
    this.uniforms = { uBody: { value: this.body }, uBox: { value: new THREE.Vector4() }, uShade: { value: 0 } };
    /** For the material of the paper: the same words for each of them, so that the graphics card has one program to make. */
    this.falls = (s) => {
      Object.assign(s.uniforms, this.uniforms);
      s.vertexShader = s.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vAt;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvAt = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', `#include <common>\n${FALLS}`)
        .replace('#include <opaque_fragment>', 'outgoingLight *= 1.0 - shadeOf(vAt);\n#include <opaque_fragment>');
    };
  }
  /** dragon: its line now; much: 0 when it lies, 1 when all of it flies. */
  follow(dragon, much) {
    const { body, uniforms } = this,
      box = uniforms.uBox.value;
    uniforms.uShade.value = much;
    if (much <= 0) return;
    box.set(1e3, 1e3, -1e3, -1e3);
    for (let i = 0; i < SPOTS; i++) {
      const k = i / (SPOTS - 1),
        p = dragon.at(k, body[i]);
      p.w = dragon.radius(Math.min(0.97, Math.max(0.05, k))) * (i ? 1 : 1.5);
      box.set(Math.min(box.x, p.x), Math.min(box.y, p.z), Math.max(box.z, p.x), Math.max(box.w, p.z));
    }
    box.x -= WIDE;
    box.y -= WIDE;
    box.z += WIDE;
    box.w += WIDE;
  }
}
const FALLS = `
varying vec3 vAt;
uniform vec4 uBody[${SPOTS}], uBox;
uniform float uShade;
float shadeOf(vec3 at) {
  if (uShade <= 0.0 || at.x < uBox.x || at.z < uBox.y || at.x > uBox.z || at.z > uBox.w) return 0.0;
  float dark = 0.0;
  for (int i = 1; i < ${SPOTS}; i++) {
    vec4 a = uBody[i - 1], b = uBody[i];
    // the light comes from the front and from the left, but steeper than the lamp
    vec2 p = a.xz + (a.y - at.y) * vec2(0.1, -0.13), d = b.xz + (b.y - at.y) * vec2(0.1, -0.13) - p, q = at.xz - p;
    float k = clamp(dot(q, d) / max(dot(d, d), 1e-4), 0.0, 1.0), high = mix(a.y, b.y, k) - at.y, r = mix(a.w, b.w, k);
    if (high < 0.0) continue;
    float soft = 0.25 + high * 0.13;
    dark = max(dark, (1.0 - smoothstep(r - soft * 0.55, r + soft, length(q - d * k))) * smoothstep(0.0, 1.6, high) / (1.0 + high * high * 0.012));
  }
  return dark * uShade * 0.62;
}`;
