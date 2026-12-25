// paper.js: how paper is made here. Shapes are cut out of coloured sheets with a real thickness, and a white core shows at every cut edge,
// as in good card.
import * as THREE from 'three';

export const INK = '#241a3d',
  CREAM = '#fff3e2',
  WHITE = '#fffaf2',
  PINK = '#ff5fae',
  VIOLET = '#8b5cff',
  CYAN = '#36c9ff',
  MINT = '#4fdcae',
  RED = '#ff2f3f';
// colours that mean the same in all worlds and change with the look: the card takes them from the ink of the kit. k: how light this piece is
export const gold = (k = 1) => ({ ink: 1, k }),
  amber = (k = 1) => ({ ink: 2, k });
const ONE = new THREE.Color(),
  TWO = new THREE.Color(),
  CORE = new THREE.Color(WHITE);

export const poly = (pts) => new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)));
/** A soft closed outline through the points. */
export function blob(pts) {
  const c = new THREE.CatmullRomCurve3(
    pts.map(([x, y]) => new THREE.Vector3(x, y, 0)),
    true,
    'centripetal',
  );
  return new THREE.Shape(
    c
      .getPoints(pts.length * 4)
      .slice(0, -1)
      .map((p) => new THREE.Vector2(p.x, p.y)),
  );
}
export const oval = (x, y, rx, ry = rx, n = 18) =>
  poly(
    Array.from({ length: n }, (_, i) => {
      const a = (i / n) * Math.PI * 2;
      return [x + Math.cos(a) * rx, y + Math.sin(a) * ry];
    }),
  );
export const mirror = (pts) => pts.map(([x, y]) => [-x, y]);

function paint(shape, colour, glow, edge) {
  const n = shape.attributes.position.count,
    c = new Float32Array(n * 3);
  if (colour.ink) ONE.setScalar(colour.k);
  else ONE.set(colour);
  TWO.copy(ONE).lerp(CORE, colour.ink ? 0 : edge);
  const fill = (from, count, k) => {
    for (let i = from; i < from + count; i++) k.toArray(c, i * 3);
  };
  fill(0, n, ONE);
  for (const g of shape.groups ?? []) fill(g.start, g.count, g.materialIndex === 1 ? TWO : ONE);
  shape.setAttribute('color', new THREE.BufferAttribute(c, 3));
  shape.setAttribute('glow', new THREE.BufferAttribute(new Float32Array(n).fill((colour.ink ?? 0) * 10 + glow), 1));
  shape.clearGroups();
  return shape;
}
/** One piece cut out of card. z: the layer it lies on; glow: light of its own; edge: how white the cut edge is. */
export function cut(outline, colour, { z = 0, depth = 0.05, glow = 0, edge = 0.55, turn = null, move = null } = {}) {
  let g = new THREE.ExtrudeGeometry(outline, { depth, bevelEnabled: false, curveSegments: 5, steps: 1 });
  if (g.index) g = g.toNonIndexed();
  g.translate(0, 0, z);
  paint(g, colour, glow, edge);
  if (turn) {
    g.rotateX(turn[0]);
    g.rotateY(turn[1]);
    g.rotateZ(turn[2]);
  }
  if (move) g.translate(...move);
  return g;
}
/** Folded paper: flat panels given by their corners, each lit on its own, so the creases show. */
export function folded(panels, colour, glow = 0) {
  const p = [];
  for (const q of panels) for (let i = 1; i < q.length - 1; i++) p.push(...q[0], ...q[i], ...q[i + 1]);
  const g = new THREE.BufferGeometry(),
    uv = new Float32Array((p.length / 3) * 2);
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  g.computeVertexNormals();
  for (let i = 0; i < p.length / 3; i++) {
    uv[i * 2] = p[i * 3] + p[i * 3 + 2] * 0.5;
    uv[i * 2 + 1] = p[i * 3 + 1] + p[i * 3 + 2];
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return paint(g, colour, glow, 0);
}
export function box(w, h, d, colour, x = 0, y = 0, z = 0, glow = 0) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  g.clearGroups();
  g.translate(x, y, z);
  return paint(g, colour, glow, 0);
}
/** Several pieces glued into one. */
export function glue(...pieces) {
  const all = pieces.flat(3),
    out = new THREE.BufferGeometry();
  for (const [name, size] of [
    ['position', 3],
    ['normal', 3],
    ['uv', 2],
    ['color', 3],
    ['glow', 1],
  ]) {
    const a = new Float32Array(all.reduce((n, g) => n + g.attributes[name].array.length, 0));
    let at = 0;
    for (const g of all) {
      a.set(g.attributes[name].array, at);
      at += g.attributes[name].array.length;
    }
    out.setAttribute(name, new THREE.BufferAttribute(a, size));
  }
  for (const g of all) g.dispose();
  return out;
}

/**
 * Printed paper: one material for pages, edges, desk and wheel, so that the graphics card has one program to make for all of them.
 * shade: the shadow of who flies over it.
 */
export function printed(map, color = '#ffffff', shade) {
  const m = new THREE.MeshLambertMaterial({ map, color, side: THREE.DoubleSide });
  m.onBeforeCompile = shade.falls;
  return m;
}

/**
 * Card as a material: soft, two-sided, with light of its own where a piece asks for it. `light` = { lift, power, gold, amber } are shared by all paper of
 * the world. The tens of `glow` say which ink a piece takes: 1 gold, 2 amber.
 */
export function card(light, options = {}) {
  const m = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, ...options });
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, { uLift: light.lift, uPower: light.power, uGold: light.gold, uAmber: light.amber });
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float glow; varying float vGlow, vInk;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvInk = floor(glow / 10. + .01); vGlow = glow - vInk * 10.;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vGlow, vInk; uniform float uLift, uPower; uniform vec3 uGold, uAmber;')
      .replace('#include <color_fragment>', '#include <color_fragment>\nif (vInk > .5) diffuseColor.rgb *= vInk < 1.5 ? uGold : uAmber;')
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += diffuseColor.rgb * (vGlow * uPower + uLift);');
  };
  return m;
}

const M = new THREE.Matrix4(),
  O = new THREE.Vector3(),
  Q = new THREE.Quaternion(),
  E = new THREE.Euler(),
  S = new THREE.Vector3(),
  PLAIN = new THREE.Color(1, 1, 1);
const LEAST = 1e-4;
/**
 * The matrix of a piece that stands on the page. fold: 1 it stands, 0 it lies flat, folded away backwards; tip: leaning to the side.
 * The answer is used again by the next call.
 */
export function stand(x, y, z, { yaw = 0, fold = 1, s = 1, tip = 0 } = {}) {
  E.set(-(1 - fold) * 1.5, yaw, tip);
  const k = Math.max(LEAST, s);
  return M.compose(O.set(x, y, z), Q.setFromEuler(E), S.set(k, k, k * Math.min(1.2, Math.max(0.04, fold))));
}

/** All small pieces of the book in one batch: one call to the graphics card for hundreds of them. Filled anew in every picture: begin(), put(), end(). */
export class Bits {
  constructor(shapes, material, most) {
    const made = Object.entries(shapes).map(([k, make]) => [k, make()]),
      corners = made.reduce((n, [, g]) => n + g.attributes.position.count, 0);
    const m = (this.mesh = new THREE.BatchedMesh(most, corners, 1, material));
    this.most = most;
    this.count = 0;
    this.pools = new Map();
    m.perObjectFrustumCulled = m.sortObjects = m.frustumCulled = false;
    m.castShadow = m.receiveShadow = true;
    for (const [k, g] of made) {
      this.pools.set(k, { shape: m.addGeometry(g), ids: [], used: 0, shown: 0 });
      g.dispose();
    }
    this.gone = new THREE.Matrix4().makeScale(0, 0, 0);
    // one piece at once: with its colour the material is compiled in its final form while the world is still hidden
    this.begin();
    this.put(made[0][0], this.gone);
    this.end();
  }
  begin() {
    for (const p of this.pools.values()) p.used = 0;
  }
  /** One more piece. Answers false when the paper is used up. */
  put(kind, matrix, colour = PLAIN) {
    const p = this.pools.get(kind);
    let id = p.ids[p.used];
    if (id === undefined) {
      if (this.count >= this.most) return false;
      this.count++;
      p.ids.push((id = this.mesh.addInstance(p.shape)));
    }
    p.used++;
    this.mesh.setMatrixAt(id, matrix);
    this.mesh.setColorAt(id, colour);
    return true;
  }
  end() {
    for (const p of this.pools.values()) {
      for (let i = p.used; i < p.shown; i++) this.mesh.setMatrixAt(p.ids[i], this.gone);
      p.shown = p.used;
    }
  }
}
