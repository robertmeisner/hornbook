// sheet-shapes.js: the shapes of the book: an open page, the edge of the block of sheets, and the leaf that turns.
import * as THREE from 'three';
import { PIECES } from './leaf.js';

function dip(x) {
  return -0.3 * Math.exp(-Math.abs(x) / 0.42);
}
/** One of the two open pages; side: -1 the left one, 1 the right one. */
export function page({ W, D }, side) {
  const p = [],
    u = [],
    index = [];
  for (let i = 0; i <= 20; i++) {
    const x = side * (i / 20) ** 2.2 * W;
    for (const z of [-D, D]) {
      p.push(x, dip(x), z);
      u.push((x + W) / (2 * W), z < 0 ? 1 : 0);
    }
    if (i) {
      const a = i * 2 - 2;
      index.push(...(side > 0 ? [a, a + 1, a + 2, a + 1, a + 3, a + 2] : [a, a + 2, a + 1, a + 1, a + 2, a + 3]));
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(u, 2));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}
/** The front and the outer side of the block of sheets; it is one high and is stretched to the thickness of the book. */
export function edge({ W, D }, side) {
  const p = [],
    u = [],
    quad = (...c) => {
      for (const i of [0, 1, 2, 0, 2, 3]) {
        p.push(...c[i].slice(0, 3));
        u.push(c[i][3], c[i][1] < -0.9 ? 0 : 1);
      }
    };
  for (let i = 0; i < 14; i++) {
    const [a, b] = [i, i + 1].map((n) => side * (n / 14) ** 2 * W).sort((x, y) => x - y),
      h = (x) => dip(x) * 0.8;
    quad([a, -1, D, (a + W) / W / 2], [b, -1, D, (b + W) / W / 2], [b, h(b), D, (b + W) / W / 2], [a, h(a), D, (a + W) / W / 2]);
  }
  const f = side < 0 ? -D : D;
  quad([side * W, -1, f, 0], [side * W, -1, -f, 1], [side * W, 0, -f, 1], [side * W, 0, f, 0]);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(u, 2));
  g.computeVertexNormals();
  return g;
}
/** The leaf in the air: its corners are set for every picture. */
export function leafShape() {
  const g = new THREE.PlaneGeometry(1, 1, PIECES, 1);
  g.attributes.position.setUsage(THREE.DynamicDrawUsage);
  return g;
}

// ----- what is printed -----
/** Prints the spread of now; again only when the project was blank and is no longer. */
