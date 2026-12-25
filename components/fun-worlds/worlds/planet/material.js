// material.js: the one way solid things of the planet are lit: soft light, a coloured rim, and corners that shine by themselves (windows, eyes, lamps).
import * as THREE from 'three';

const HOUSES = 10;
export class Look {
  constructor(kit) {
    this.kit = kit;
    this.uniforms = {
      uRim: { value: new THREE.Color() },
      uGlow: { value: 1 },
      uHeat: { value: new Float32Array(HOUSES).fill(1) },
      uOwn: { value: new THREE.Color(0, 0, 0) },
    };
    this.dusk = { value: 0 };
    this.solid = this.make();
  }
  /** At night only the ground gets dark. What has a meaning keeps its colour: it gets a little cool light of its own. night: 0 to 1. */
  night(night, dark) {
    this.uniforms.uOwn.value.set(dark ? '#aab4ea' : '#c9c9f0').multiplyScalar(night * (dark ? 0.42 : 0.12));
    this.dusk.value = night * (dark ? 1 : 0.35);
  }
  /**
   * ground: no light of its own at night. uniforms and `head` (declarations) for own numbers; vertex: lines after the corner is known
   * (`transformed`); paint: lines that change diffuseColor.rgb and may set `shine` (0..1, how much of the colour shines by itself) and `tone` (its colour).
   */
  make({ uniforms = {}, head = '', vertex = '', paint = '', ground = false, ...options } = {}) {
    const m = new THREE.MeshLambertMaterial({ vertexColors: true, ...options }),
      common = { uTime: this.kit.uniforms.uTime, uNow: this.kit.uniforms.uNow };
    m.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, this.uniforms, common, uniforms);
      s.vertexShader = s.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
        attribute float glow, house; uniform float uHeat[${HOUSES}], uTime, uNow; varying float vGlow; ${head.replaceAll('@in', 'attribute')}`,
        )
        .replace('#include <begin_vertex>', `#include <begin_vertex>\nvGlow = glow * uHeat[int(house + .5)]; ${vertex}`);
      s.fragmentShader = s.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
        uniform vec3 uRim, uOwn; uniform float uGlow, uTime, uNow; varying float vGlow; ${head.replaceAll(/@in[^;]*;/g, '')}`,
        )
        .replace('#include <color_fragment>', `#include <color_fragment>\nfloat shine = vGlow * uGlow; vec3 tone = diffuseColor.rgb * 1.1; ${paint}`)
        .replace(
          '#include <opaque_fragment>',
          `float edge = pow(1. - saturate(dot(normal, normalize(vViewPosition))), 3.);
          outgoingLight = mix(outgoingLight + uRim * edge${ground ? '' : ' + diffuseColor.rgb * uOwn'}, tone, saturate(shine));\n#include <opaque_fragment>`,
        );
    };
    m.customProgramCacheKey = () => head + vertex + paint + ground;
    return m;
  }
}
