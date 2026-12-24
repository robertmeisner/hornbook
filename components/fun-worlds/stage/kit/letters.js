// letters.js: numbers and short words on things in the world. Every sign is drawn from one small picture of the alphabet, so a new text costs a few numbers.
import * as THREE from 'three';

const COLUMNS = 16, ROWS = 8, CELL = 64, TALL = 0.72;              // a letter is TALL of its cell high
const FONT = `650 ${Math.floor(CELL * TALL)}px "Inter Tight", Inter, "Segoe UI", system-ui, sans-serif`;
const M = new THREE.Matrix4(), N = new THREE.Matrix4();

export class Letters {
  static stageOnly = ['frame'];
  constructor(kit, { most = 600, order = 3 } = {}) {
    this.most = most; this.kit = kit; this.signs = new Map(); this.glyphs = new Map(); this.dirty = false;
    const c = this.canvas = document.createElement('canvas'); c.width = COLUMNS * CELL; c.height = ROWS * CELL;
    this.pen = c.getContext('2d'); this.pen.font = FONT; this.pen.textBaseline = 'middle'; this.pen.fillStyle = '#fff';
    this.map = kit.own(new THREE.CanvasTexture(c)); this.map.anisotropy = 4;
    const g = kit.own(new THREE.PlaneGeometry(1, 1)), f = (w) => new THREE.InstancedBufferAttribute(new Float32Array(most * w), w);
    g.setAttribute('aCell', this.cells = f(4)); g.setAttribute('aTone', this.tones = f(4));
    const material = kit.own(new THREE.ShaderMaterial({ transparent: true, depthWrite: false, toneMapped: false, polygonOffset: true,
      polygonOffsetFactor: -2, polygonOffsetUnits: -2, uniforms: { uMap: { value: this.map } },
      vertexShader: `attribute vec4 aCell, aTone; varying vec2 vUv; varying vec4 vTone;
        void main() { vUv = aCell.xy + uv * aCell.zw; vTone = aTone; gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.);
          }`,
      fragmentShader: `uniform sampler2D uMap; varying vec2 vUv; varying vec4 vTone;
        void main() { float a = texture2D(uMap, vUv).a * vTone.a; if (a < .02) discard; gl_FragColor = vec4(vTone.rgb, a); }` }));
    this.root = kit.own(new THREE.InstancedMesh(g, material, most)); this.root.frustumCulled = false; this.root.renderOrder = order; this.root.count = 0;
    for (const x of '0123456789') this.#glyph(x);
  }
  #glyph(x) {
    let g = this.glyphs.get(x); if (g) return g;
    if (this.glyphs.size >= COLUMNS * ROWS) return this.glyphs.get('0');
    const i = this.glyphs.size, px = (i % COLUMNS) * CELL, py = Math.floor(i / COLUMNS) * CELL, w = Math.min(CELL - 6, this.pen.measureText(x).width);
    this.pen.fillText(x, px + 3, py + CELL / 2 + 1); this.map.needsUpdate = true;
    g = { u: px / this.canvas.width, v: 1 - (py + CELL) / this.canvas.height, w: (w + 6) / this.canvas.width, h: 1 / ROWS, step: w / (CELL * TALL),
      full: (w + 6) / CELL };
    this.glyphs.set(x, g); return g;
  }
  /** key: name of the sign; matrix: where its middle lies (it looks along +z); size: height of the letters; width: the longest it may be. */
  set(key, text, matrix, { size = 0.2, colour = this.kit.ink.text, width = Infinity, alpha = 1 } = {}) {
    const s = this.signs.get(key), c = this.kit.seen(colour), t = String(text);
    if (s && s.text === t && s.size === size && s.alpha === alpha && s.r === c.r && s.g === c.g && s.b === c.b && s.matrix.equals(matrix)) return;
    this.signs.set(key, { text: t, matrix: matrix.clone(), size, width, alpha, r: c.r, g: c.g, b: c.b }); this.dirty = true;
  }
  drop(key) { if (this.signs.delete(key)) this.dirty = true; }
  frame() {
    if (!this.dirty) return;
    this.dirty = false; let i = 0;
    for (const s of this.signs.values()) {
      const glyphs = [...s.text].map((x) => (x === ' ' ? null : this.#glyph(x))), long = glyphs.reduce((n, g) => n + (g?.step ?? 0.3), 0) * s.size,
        k = Math.min(1, s.width / (long || 1)), h = s.size * k;
      let x = -long * k / 2;
      for (const g of glyphs) {
        const step = (g?.step ?? 0.3) * h;
        if (g && i < this.most) {
          M.makeScale(g.full * h / TALL, h / TALL, 1).setPosition(x + step / 2, 0, 0); this.root.setMatrixAt(i, N.multiplyMatrices(s.matrix, M));
          this.cells.setXYZW(i, g.u, g.v, g.w, g.h); this.tones.setXYZW(i++, s.r, s.g, s.b, s.alpha);
        }
        x += step;
      }
    }
    this.root.count = i; this.root.visible = i > 0; this.root.instanceMatrix.needsUpdate = this.cells.needsUpdate = this.tones.needsUpdate = true;
  }
}
