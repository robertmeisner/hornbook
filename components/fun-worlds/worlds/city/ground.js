// ground.js: what stands still: the two banks, quays, the power station, the park, the street lamps and the light under them.
import { LAMP, POOL } from './shade.js';
import { lighthouse } from './models.js';
import { LAND } from './map.js';

/** A slab of land with round corners: [x0, z0, x1, z1]. */
export function slab(kit, [x0, z0, x1, z1], top = LAND, deep = 1.8, r = 2.2) {
  const { THREE } = kit,
    s = new THREE.Shape(),
    l = x0,
    b = -z1,
    w = x1 - x0,
    h = z1 - z0;
  s.moveTo(l + r, b);
  s.lineTo(l + w - r, b);
  s.quadraticCurveTo(l + w, b, l + w, b + r);
  s.lineTo(l + w, b + h - r);
  s.quadraticCurveTo(l + w, b + h, l + w - r, b + h);
  s.lineTo(l + r, b + h);
  s.quadraticCurveTo(l, b + h, l, b + h - r);
  s.lineTo(l, b + r);
  s.quadraticCurveTo(l, b, l + r, b);
  const g = new THREE.ExtrudeGeometry(s, { depth: deep, bevelEnabled: false, curveSegments: 6 });
  g.rotateX(-Math.PI / 2);
  g.translate(0, top - deep, 0);
  return g;
}
/** A slab with a colour; paved ones carry the pattern of the ground. */
const land = (kit, box, colour, top, deep, glow, r, paved = 0) => ({
  shape: slab(kit, box, top, deep, r),
  colour,
  own: { aSkin: [glow, paved], aFrom: [-1, 0, 0] },
});

/** All parts of the ground that never change. rows: streets of the city. */
export function groundParts(kit, parts, plan, city) {
  const p = (...a) => parts.make(...a),
    [ix0, , ix1] = plan.island,
    iz1 = plan.island[1],
    iz0 = city.z - city.rows * city.pitch[1] - 1.5,
    isle = [ix0, iz0, ix1, iz1],
    out = [];
  for (const box of [plan.shore, isle]) {
    const grow = (d) => [box[0] - d, box[1] - d, box[2] + d, box[3] + d];
    out.push(
      land(kit, grow(0), '#6a5cb0', LAND, 1.6, 0, 2.2, 1),
      land(kit, grow(0.28), '#a36bff', LAND - 0.26, 0.12, 0.62, 2.4),
      land(kit, grow(0.22), '#40366e', LAND - 0.36, 2, 0, 2.4),
    );
  }
  // each station has a floor of its own, in the colour that it has in all worlds
  for (const [key, a] of Object.entries(plan.areas))
    if (key !== 'idea') {
      const c = `#${kit.ink.station(key).getHexString()}`,
        box = [a[0] - 0.7, a[1] - 0.7, a[2] + 0.7, a[3] + 0.7];
      out.push(
        land(kit, box, c, LAND + 0.03, 0.05, 0.62, 0.8),
        land(
          kit,
          box.map((v, i) => v + (i < 2 ? 0.16 : -0.16)),
          '#8574d8',
          LAND + 0.045,
          0.05,
          0,
          0.7,
          1,
        ),
      );
    }
  for (const box of plan.streets) out.push(land(kit, box, '#4c4390', LAND + 0.02, 0.05, 0, 0.9, 1));
  for (const [x, z] of plan.green) out.push(...park(p, x, z, kit.dice(Math.round(x * 7 + z * 3))));
  const [bx0, bz0, bx1, bz1] = plan.areas.idea,
    pier = kit.tall
      ? [
          [(bx0 + bx1) / 2, bz0 - 1.1],
          [bx1 - bx0, 0.9],
        ]
      : [
          [bx1 + 0.8, (bz0 + bz1) / 2],
          [0.9, bz1 - bz0],
        ];
  out.push(p('box', [pier[0][0], 0.26, pier[0][1]], [pier[1][0], 0.16, pier[1][1]], '#8d7bd0'));
  out.push(...lighthouse(parts, plan.rock), ...power(p, plan.power), ...bigtree(p, plan, city.houses.length + 1));
  return { parts: out, isle };
}
/** The power station on a small island: its smoke is the load of the computer. */
function power(p, [x, z]) {
  return [
    p('ball', [x, -0.5, z], [9, 1.8, 5.4], '#4d4378', { middle: true }),
    p('box', [x - 0.8, 0.3, z], [3.6, 1.7, 2.2], '#8a76d6'),
    p('box', [x - 0.8, 0.9, z + 1.12], [3, 0.4, 0.04], 'gold', { glow: 1 }),
    ...[1.6, 2.7].map((dx) => p('tube', [x + dx, 0.3, z], [0.72, 4.2, 0.72], '#c9bcf5')),
    ...[1.6, 2.7].map((dx) => p('tube', [x + dx, 4, z], [0.78, 0.26, 0.78], '#b79cff', { glow: 0.8 })),
  ];
}
export const treeAt = (plan) => {
  const a = plan.areas.accept;
  return [a[0] - 2.1, a[1] + 1.6];
};
/** house: its number among the things that can sink, so that it hides no window behind it. */
function bigtree(p, plan, house) {
  const [x, z] = treeAt(plan);
  return [
    p('tube', [x, LAND, z], [0.4, 0.8, 0.4], '#6b4a7a', { house }),
    ...[
      [2.6, 1.8, 0.6],
      [2, 1.6, 1.7],
      [1.3, 1.4, 2.7],
    ].map(([w, h, y]) => p('cone', [x, LAND + y, z], [w, h, w], '#3fa587', { house })),
  ];
}

/** Trees for a day on which nothing was finished. */
export function park(p, x, z, dice) {
  return Array.from({ length: 4 }, (_, i) => {
    const a = i * 1.57 + dice(),
      r = 0.7 + dice() * 0.5,
      h = 0.9 + dice() * 0.8;
    return p(
      dice() > 0.5 ? 'ball' : 'cone',
      [x + Math.cos(a) * r, LAND + 0.2, z + Math.sin(a) * r],
      [h * 0.8, h, h * 0.8],
      dice() > 0.5 ? '#3f8f8a' : '#5b6bc4',
    );
  });
}

/** Street lamps and the light that lies under them. */
export class StreetLamps {
  constructor(kit, plan, city, uniforms) {
    const { THREE } = kit,
      spots = [],
      [x0, z0, x1, z1] = plan.shore,
      a = plan.areas;
    this.level = uniforms.uStreet = { value: 0.6 };
    const along = (from, to, n, warm = 1) => {
      for (let i = 0; i <= n; i++) spots.push([from[0] + ((to[0] - from[0]) * i) / n, from[1] + ((to[1] - from[1]) * i) / n, warm]);
    };
    if (kit.tall) {
      along([x0 + 1, 16.8], [x1 - 1, 16.8], 5);
      along([x0 + 1, 32], [x1 - 1, 32], 5);
      along([x0 + 1, z1 - 0.6], [x1 - 1, z1 - 0.6], 5);
    } else {
      along([x0 + 1.4, 15.7], [x1 - 1.4, 15.7], 8);
      along([x0 + 1.4, z0 + 0.5], [x1 - 1.4, z0 + 0.5], 7);
      along([x0 + 1.4, z1 - 0.5], [x1 - 1.4, z1 - 0.5], 8);
    }
    along([city.isle[0] + 1.4, a.accept[3] + 1], [city.isle[2] - 1.4, a.accept[3] + 1], 8);
    for (let r = 0; r < city.rows; r++)
      along([city.x - 2, city.z - (r + 0.5) * city.pitch[1]], [city.x + 6.5 * city.pitch[0], city.z - (r + 0.5) * city.pitch[1]], 7, 0.7);
    const quad = kit.own(new THREE.PlaneGeometry(1, 1)),
      lamps = kit.pool(quad, { aPos: 4, aCol: 4 }, spots.length, kit.light(LAMP, uniforms), { order: 5 }),
      pools = kit.pool(
        quad,
        { aPos: 4, aCol: 4 },
        spots.length,
        kit.light(POOL, uniforms, { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, side: THREE.DoubleSide }),
        { order: 2 },
      );
    for (const [x, z, k] of spots) {
      const i = lamps.next(),
        gold = kit.ink.seen.gold,
        c = kit.dark ? [gold.r, gold.g, gold.b] : [1, 0.95, 0.85];
      lamps.set('aPos', i, x, LAND + 1.55 * k, z, 0.26 * k);
      lamps.set('aCol', i, ...c, -1);
      pools.next();
      pools.set('aPos', i, x, LAND + 0.07, z, 2.6 * k);
      pools.set('aCol', i, ...c, 1);
    }
    lamps.end();
    pools.end();
    lamps.mesh.layers.enable(1);
    this.spots = spots;
  }
  /** The poles belong to the ground that stands still. */
  poles(p) {
    return this.spots.map(([x, z, k]) => p('box', [x, LAND, z], [0.07, 1.5 * k, 0.07], '#8d7bd0'));
  }
}
