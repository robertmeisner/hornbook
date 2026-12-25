// river.js: the water. Rows of cut paper waves follow the river through the spread and run as fast as the work goes; with no work they
// rest.
import * as THREE from 'three';
import { INK } from './paper.js';

const LANES = [-0.92, -0.42, 0.1, 0.62, 1.02],
  TONES = ['#c2f0ff', '#96dcff', '#7cc6ff', '#83b4ff', '#94a9ff'],
  STEP = 0.11,
  CREST = 1.02;
const WAVE = /* glsl */ `float u = fract((aFlow.x - uFlow) / ${CREST.toFixed(2)}), high = .1 + .19 * pow(1. - abs(sin(3.14159 * u)), 1.3);
  transformed.y = aFlow.y * high + aFlow.z; transformed.y *= position.x < 0. ? uFold.x : uFold.y;`;

export class River {
  constructor(kit, line, { wide }) {
    this.kit = kit;
    this.flow = { value: 0 };
    const p = [],
      c = [],
      f = [],
      index = [],
      C = new THREE.Color(),
      a = {},
      d = {},
      n = Math.round(line.length / STEP);
    LANES.forEach((lane, l) => {
      for (const [low, high, tone] of [
        [0, 1, TONES[l]],
        [1, 1, '#ffffff'],
      ])
        for (let i = 0; i <= n; i++) {
          line.at(i / n, a);
          line.ahead(i / n, d);
          const x = a.x - d.z * lane * wide,
            z = a.z + d.x * lane * wide,
            s = (i / n) * line.length + l * 0.37;
          for (const t of [low, high]) {
            p.push(x, 0, z + (tone === '#ffffff' ? 0.012 : 0));
            f.push(s, t, t === high && low === high ? 0 : tone === '#ffffff' ? -0.05 : 0);
            C.set(tone).toArray(c, c.length);
          }
          if (tone === '#ffffff') f[f.length - 4] = -0.045;
          if (i) {
            const k = p.length / 3 - 4;
            index.push(k, k + 2, k + 1, k + 1, k + 2, k + 3);
          }
        }
    });
    const g = new THREE.BufferGeometry();
    for (const [k, v] of [
      ['position', p],
      ['color', c],
      ['aFlow', f],
    ])
      g.setAttribute(k, new THREE.Float32BufferAttribute(v, 3));
    g.setAttribute(
      'normal',
      new THREE.Float32BufferAttribute(
        p.map((_, i) => (i % 3 === 0 ? 0 : i % 3 === 1 ? 0.55 : 0.83)),
        3,
      ),
    );
    g.setIndex(index);
    const m = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, emissive: INK, emissiveIntensity: 0.3 });
    this.fold = { value: new THREE.Vector2(1, 1) };
    m.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, { uFlow: this.flow, uFold: this.fold });
      s.vertexShader = s.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec3 aFlow; uniform float uFlow; uniform vec2 uFold;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>\n${WAVE}`);
    };
    this.mesh = new THREE.Mesh(g, m);
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    kit.scene.add(this.mesh);
  }
  frame(dt, left, right) {
    const { kit } = this;
    if (!kit.still) this.flow.value += dt * kit.work * 0.95;
    this.fold.value.set(left, right);
    this.mesh.visible = left + right > 0.02;
  }
}
