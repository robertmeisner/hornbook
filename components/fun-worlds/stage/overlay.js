// overlay.js: thin lines from the labels to their things and the ring around what is pointed at. Drawn in pixels over the picture of any world, in one call.
import * as THREE from 'three';

const MOST = 96;
const VERTEX = /* glsl */`
  attribute vec4 aFrom, aTone; attribute vec4 aKind;   // from x, y to x, y in pixels · colour, strength · kind (0 line, 1 ring, 2 dot), radius, width
  uniform vec2 uSize; varying vec2 vAt; varying vec4 vTone; varying vec4 vKind; varying float vLong;
  void main() {
    vTone = aTone; vKind = aKind; vec2 p;
    if (aKind.x < .5) {
      vec2 d = aFrom.zw - aFrom.xy; float l = max(length(d), .001); d /= l; float w = aKind.z * .5 + 1.;
      p = mix(aFrom.xy, aFrom.zw, position.x + .5) + vec2(-d.y, d.x) * position.y * 2. * w; vAt = vec2(position.x + .5, position.y * 2. * w); vLong = l;
    } else { float r = aKind.y + aKind.z + 2.; p = aFrom.xy + position.xy * 2. * r; vAt = position.xy * 2. * r; vLong = r; }
    gl_Position = vec4(p.x / uSize.x * 2. - 1., 1. - p.y / uSize.y * 2., 0., 1.);
  }`;
const FRAGMENT = /* glsl */`
  varying vec2 vAt; varying vec4 vTone; varying vec4 vKind; varying float vLong;
  void main() {
    float a, w = vKind.z * .5;
    if (vKind.x < .5) a = smoothstep(w + .7, w - .3, abs(vAt.y)) * mix(.35, 1., vAt.x);
    else if (vKind.x < 1.5) a = smoothstep(w + .8, w - .4, abs(length(vAt) - vKind.y));
    else a = smoothstep(vKind.y + .8, vKind.y - .4, length(vAt));
    a *= vTone.a; gl_FragColor = vec4(vTone.rgb * a, a);
  }`;

export class Overlay {
  constructor() {
    const quad = new THREE.PlaneGeometry(1, 1), g = this.geometry = new THREE.InstancedBufferGeometry();
    g.index = quad.index; g.setAttribute('position', quad.attributes.position); this.n = 0;
    this.data = {};
    for (const k of ['aFrom', 'aTone', 'aKind']) g.setAttribute(k,
      this.data[k] = new THREE.InstancedBufferAttribute(new Float32Array(MOST * 4), 4).setUsage(THREE.DynamicDrawUsage));
    this.material = new THREE.ShaderMaterial({ vertexShader: VERTEX, fragmentShader: FRAGMENT, uniforms: { uSize: { value: new THREE.Vector2(1, 1) } },
      transparent: true, depthTest: false, side: THREE.DoubleSide,
      depthWrite: false, toneMapped: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor });
    this.scene = new THREE.Scene(); this.camera = new THREE.Camera();
    const mesh = new THREE.Mesh(g, this.material); mesh.frustumCulled = false; this.scene.add(mesh); this.scene.matrixWorldAutoUpdate = false;
  }
  #put(from, tone, alpha, kind) {
    if (this.n >= MOST || alpha < 0.01) return;
    const i = this.n++; this.data.aFrom.setXYZW(i, ...from); this.data.aTone.setXYZW(i, ...tone, alpha); this.data.aKind.setXYZW(i, ...kind, 0);
  }
  /** From the label (x0, y0) to the thing (x1, y1); tone is [r, g, b] as seen on the screen. */
  line(x0, y0, x1, y1, tone, alpha, width = 1.1) { this.#put([x0, y0, x1, y1], tone, alpha, [0, 0, width]); }
  ring(x, y, r, tone, alpha, width = 1.6) { this.#put([x, y, 0, 0], tone, alpha, [1, r, width]); }
  dot(x, y, r, tone, alpha) { this.#put([x, y, 0, 0], tone, alpha, [2, r, 0]); }
  /** Also with nothing to draw: so its shape and program are ready from a world's first picture on, not whenever the first line comes. */
  draw(renderer, w, h) {
    this.geometry.instanceCount = this.n; this.n = 0; for (const a of Object.values(this.data)) a.needsUpdate = true;
    this.material.uniforms.uSize.value.set(w, h);
    const clear = renderer.autoClear; renderer.autoClear = false; renderer.render(this.scene, this.camera); renderer.autoClear = clear;
  }
  dispose() { this.geometry.dispose(); this.material.dispose(); }
}
