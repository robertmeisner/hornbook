// puppets.js: many jointed figures in one draw call. Each corner of the shape belongs to a bone; where the bones of each figure are stands in a small
// picture of numbers that the graphics card reads. A bone that is not given hides its parts.
import * as THREE from 'three';

const ROWS = /* glsl */ `uniform highp sampler2D uRig; attribute vec2 aBone;
  vec4 rigRow(int k) { return texelFetch(uRig, ivec2(int(aBone.x + .5) * 3 + k, gl_InstanceID), 0); }`;
const PLACED = 'vec3 transformed = vec3(dot(rigRow(0), vec4(position, 1.)), dot(rigRow(1), vec4(position, 1.)), dot(rigRow(2), vec4(position, 1.)));';

export class Puppets {
  /** parts: for kit.melt, each with own.aBone = [bone, tint]; tint 0 keeps the colour of the part. */
  constructor(kit, { parts, bones, tints, most, material }) {
    Object.assign(this, { bones, most, n: 0 });
    this.wide = bones * 3 + tints;
    this.numbers = new Float32Array(this.wide * most * 4);
    this.map = kit.own(new THREE.DataTexture(this.numbers, this.wide, most, THREE.RGBAFormat, THREE.FloatType));
    const rig = { uRig: { value: this.map } };
    const g = (this.geometry = kit.own(new THREE.InstancedBufferGeometry())),
      whole = kit.melt(parts);
    g.index = whole.index;
    g.instanceCount = 0;
    for (const [k, a] of Object.entries(whole.attributes)) g.setAttribute(k, a);
    const m = (this.mesh = new THREE.Mesh(
      g,
      kit.own(
        material({
          key: 'puppets',
          uniforms: rig,
          more: (s) => {
            s.vertexShader = s.vertexShader
              .replace('#include <common>', `#include <common>\n${ROWS}`)
              .replace(
                '#include <color_vertex>',
                `#include <color_vertex>
          if (aBone.y > .5) { vec4 t = texelFetch(uRig, ivec2(${bones * 3 - 1} + int(aBone.y + .5), gl_InstanceID), 0); vColor.rgb *= t.rgb; vMat.w += t.a; }`,
              )
              .replace(
                '#include <beginnormal_vertex>',
                'vec3 objectNormal = vec3(dot(rigRow(0).xyz, normal), dot(rigRow(1).xyz, normal), dot(rigRow(2).xyz, normal));',
              )
              .replace('#include <begin_vertex>', PLACED);
          },
        }),
      ),
    ));
    const depth = (m.customDepthMaterial = kit.own(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking })));
    depth.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, rig);
      s.vertexShader = s.vertexShader.replace('#include <common>', `#include <common>\n${ROWS}`).replace('#include <begin_vertex>', PLACED);
    };
    m.frustumCulled = false;
    m.castShadow = m.receiveShadow = true;
    kit.scene.add(m);
  }
  begin() {
    this.n = 0;
  }
  /** A new figure with all its bones hidden: its number for bone() and tint(), or -1. */
  add() {
    if (this.n >= this.most) return -1;
    const i = this.n++,
      o = i * this.wide * 4;
    this.numbers.fill(0, o, o + this.wide * 4);
    return i;
  }
  bone(i, b, { elements: e }) {
    const o = (i * this.wide + b * 3) * 4,
      a = this.numbers;
    for (let r = 0; r < 3; r++) {
      a[o + r * 4] = e[r];
      a[o + r * 4 + 1] = e[r + 4];
      a[o + r * 4 + 2] = e[r + 8];
      a[o + r * 4 + 3] = e[r + 12];
    }
  }
  tint(i, t, { r, g, b }, dim = 1, glow = 0) {
    const o = (i * this.wide + this.bones * 3 + t - 1) * 4;
    this.numbers.set([r * dim, g * dim, b * dim, glow], o);
  }
  end() {
    this.geometry.instanceCount = this.n;
    this.mesh.visible = this.n > 0;
    this.map.needsUpdate = true;
  }
}
