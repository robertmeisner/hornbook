// arm.js: the finished work of one project: a star for each task and a sheet of light that shines as each day was busy.
import * as THREE from 'three';
import { clamp, hash, mix, smooth } from '../../stage/kit/ease.js';
import { DUST, SHEET, STARS } from './light.js';
import { arm, freshStar, onArm } from './places.js';

const SPARE = 300, COLUMNS = 512;                                    // stars that may be added while one watches; days along the sheet

export class Arm {
  /** dust: small lights around each star. waves: the uniform of the new versions. */
  constructor(kit, { list, count, dust = 13, dim, pieces = 420, at = [0, 0, 0], scale = 1 }) {
    this.kit = kit; this.list = list; this.plan = arm(list, count); this.room = this.plan.stars.length + SPARE; this.shown = -1; this.word = null;
    this.places = new Float32Array(this.room * 3); this.lamps = kit.lamps({ spare: this.room - list.length, instanced: false });
    const v3 = () => ({ value: new THREE.Vector3() });
    this.uniforms = { uDim: dim, uCount: { value: 0 }, uHot: { value: 0.4 }, uRoot: { value: 0 }, uReach: { value: this.plan.reach },
      uWave: { value: [-99, -99, -99] }, uDays: { value: null }, uGather: { value: 0 }, uWordW: { value: 1 },
      uWordC: v3(), uWordX: v3(), uWordY: v3(), ...this.lamps.uniforms };
    this.root = new THREE.Group(); this.root.position.set(...at); this.root.scale.setScalar(scale); kit.scene.add(this.root);
    this.#stars(); this.#dust(dust); this.#sheet(pieces);
  }
  #stars() {
    const { stars } = this.plan, n = this.room, info = new Float32Array(n * 4), look = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) { const s = stars[i] ?? (stars[i] = freshStar(i, this.list[i]?.priority)); this.places.set(s.at, i * 3);
      info.set([i, s.s, s.v, hash(`${i}t`)], i * 4); look.set([s.milestone ? 2.3 : s.size * 1.02, s.milestone ? 2 : s.plain ? 1 : 0], i * 2); }
    this.stars = this.#points(STARS, n, { position: [this.places, 3], aStar: [info, 4], aLook: [look, 2] });
    this.stars.geometry.setAttribute('aLit', this.lamps.attribute);
  }
  #dust(each) {
    const n = this.plan.stars.length - SPARE, all = n * each, pos = new Float32Array(all * 3), info = new Float32Array(all * 4), size = new Float32Array(all);
    for (let i = 0; i < n; i++) for (let k = 0; k < each; k++) {
      const s = this.plan.stars[i], j = i * each + k, r = (t) => hash(`${i}.${k}${t}`) - 0.5, far = k < 3 ? 0.35 : 1.6,
        v = clamp(s.v + r('v') * 0.62 * far, -1.4, 1.4), along = s.s + r('s') * 0.03 * far * (0.35 + s.s);
      pos.set(onArm(Math.max(0.03, along), v, r('h') * (2 + 6 * s.s) * far), j * 3); info.set([i, s.s, v, hash(`${j}`)], j * 4);
      size[j] = 0.22 + 0.95 * hash(`${j}z`) ** 5;
    }
    this.dust = this.#points(DUST, all, { position: [pos, 3], aStar: [info, 4], aSize: [size, 1] });
  }
  #points(shader, n, data) {
    const g = new THREE.BufferGeometry(); for (const [k, [a, w]] of Object.entries(data)) g.setAttribute(k, new THREE.BufferAttribute(a, w));
    g.setAttribute('aGather', new THREE.BufferAttribute(new Float32Array(n * 2), 2));
    const p = new THREE.Points(g, this.kit.light(shader, this.uniforms)); p.frustumCulled = false; p.renderOrder = 1; this.root.add(p); return p;
  }
  #sheet(pieces) {
    const across = 8, pos = [], own = [], index = [];
    for (let i = 0; i <= pieces; i++) for (let j = 0; j <= across; j++) {
      const s = (i / pieces) ** 1.25, v = (j / across * 2 - 1) * 1.3, a = i * (across + 1) + j, b = a + across + 1; pos.push(...onArm(s, v)); own.push(s, v);
      if (i < pieces && j < across) index.push(a, b, a + 1, b, b + 1, a + 1);
    }
    const g = new THREE.BufferGeometry(); g.setIndex(index); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('aP', new THREE.Float32BufferAttribute(own, 2));
    const m = new THREE.Mesh(g, this.kit.light(SHEET, this.uniforms, { side: THREE.DoubleSide })); m.frustumCulled = false; this.root.add(m);
    const t = this.days = this.kit.own(new THREE.DataTexture(new Uint8Array(COLUMNS * 4), COLUMNS, 1)); t.minFilter = t.magFilter = THREE.LinearFilter;
    this.uniforms.uDays.value = t;
  }

  /** So many are done now. Answers true when the picture changed. */
  count(n) {
    n = Math.min(n, this.room); if (n === this.shown) return false; this.shown = this.uniforms.uCount.value = n;
    const px = this.days.image.data.fill(0), most = Math.max(1, ...this.plan.days.map((d) => d.count));
    for (const d of this.plan.days) {
      const level = (0.32 + 0.68 * Math.sqrt(d.count / most)) * clamp((n - d.from) / d.count);
      for (let i = Math.floor(d.s * COLUMNS); i <= Math.min(COLUMNS - 1, (d.s + d.w) * COLUMNS); i++) { const x = (i / COLUMNS - d.s) / d.w;
        px[i * 4] = Math.max(px[i * 4], 255 * level * mix(0.3, 1, smooth(x * 6) * smooth((1 - x) * 6))); }
    }
    this.days.needsUpdate = true; return true;
  }
  dispose() { for (const m of this.root.children.slice()) { this.kit.drop(m.material); this.kit.drop(m); }
    this.kit.drop(this.days); this.root.removeFromParent(); }
  star(i, out) { const p = this.places, o = i * 3; out.x = p[o]; out.y = p[o + 1]; out.z = p[o + 2]; return out; }
  /** A new version runs along the arm. */
  wave() { const w = this.uniforms.uWave.value; w.shift(); w.push(this.kit.now); }

  /** The stars leave their places and write a word; each one is still the task it was. */
  write(text, seconds = 6.5) {
    if (this.kit.still || this.shown < 60) return false; const spots = lettersOf(text), n = this.stars.geometry.attributes.aGather,
      d = this.dust.geometry.attributes.aGather, each = d.count / (this.room - SPARE), r = (t) => hash(t) - 0.5;
    for (let i = 0; i < n.count; i++) {
      const p = spots[Math.floor((i + 0.5) / this.shown * spots.length * 7919) % spots.length], x = p[0] + r(`${i}p`) * 0.004, y = p[1] + r(`${i}q`) * 0.004;
      n.setXY(i, x, y);
      if (i < this.room - SPARE) for (let k = 0; k < each; k++) d.setXY(i * each + k, x + r(`${i}r${k}`) * 0.03, y + r(`${i}s${k}`) * 0.03);
    }
    n.needsUpdate = d.needsUpdate = true; this.word = { from: this.kit.now, seconds }; return true;
  }
  /** Answers 0..1: how far a word is written. */
  frame(dt, camera) {
    this.lamps.frame(dt); if (!this.word) return 0; const u = this.uniforms, t = this.kit.now - this.word.from, g = smooth(Math.min(t, this.word.seconds
      - t) / 1.8); u.uGather.value = g; if (t > this.word.seconds) this.word = null;
    const far = 60, e = camera.matrixWorld.elements; u.uWordW.value = 2 * far * Math.tan(camera.fov * Math.PI / 360) * camera.aspect * 0.43;
    u.uWordX.value.set(e[0], e[1], e[2]); u.uWordY.value.set(e[4], e[5], e[6]);
    u.uWordC.value.set(e[12] - e[8] * far, e[13] - e[9] * far, e[14] - e[10] * far); return g;
  }
}

/** Places inside the letters of a word, from -1 to 1 across. */
function lettersOf(text) {
  const c = document.createElement('canvas'), pen = c.getContext('2d', { willReadFrequently: true }), out = []; c.width = 640; c.height = 200;
  let size = 190; pen.textAlign = 'center'; pen.textBaseline = 'middle';
  do pen.font = `800 ${size -= 4}px "Inter Tight", Inter, "Segoe UI", system-ui, sans-serif`; while (pen.measureText(text).width > 620);
  pen.fillText(text, 320, 104); const px = pen.getImageData(0, 0, 640, 200).data;
  for (let y = 0; y < 200; y += 2) for (let x = 0; x < 640; x += 2) if (px[(y * 640 + x) * 4 + 3] > 128) out.push([(x - 320) / 320, (100 - y) / 320]);
  return out;
}
