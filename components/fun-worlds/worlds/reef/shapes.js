// shapes.js: the living and the built things of the reef. Every form is made from numbers; nothing here moves.
import { BufferAttribute, BufferGeometry } from 'three';
import { dice } from '../../stage/kit/ease.js';
import { Clay, TAU, add, cross, unit } from './clay.js';

const { PI, abs, acos, cos, max, min, pow, sin } = Math;

/** A jellyfish of radius 1. aJelly: part (0 bell, 1 thread, 2 arm), along (0 top, 1 end), around. simple: a third of the corners, for a small one among
 *  hundreds. */
export function jelly(simple = false) {
  const c = new Clay(3), line = (t) => { const a = t * 1.75; return [sin(a) * (1 - 0.1 * t * t), cos(a) * 0.86 + 0.05]; };
  const [down, around, long, threads, arm] = simple ? [5, 24, 7, 7, 1] : [11, 26, 12, 14, 2];
  c.sheet(down, around, (u, v) => {
    const a = v * TAU, [r, y] = line(u), [r2, y2] = line(u + 0.02), n = unit([y - y2, r2 - r, 0]), hem = u > 0.86 ? 1 + 0.35 * sin(a * 12) * (u - 0.86) : 1;
    return [[r * hem * cos(a), y, r * hem * sin(a)], [n[0] * cos(a), n[1], n[0] * sin(a)], [0, u, a]];
  });
  const hanging = (part, a, r, top, length, wide, across) => c.sheet(long, across, (u, v) => {
    const w = (v - 0.5) * wide(u);
    return [[r * cos(a) - w * sin(a), top - u * length, r * sin(a) + w * cos(a)], [cos(a), 0, sin(a)], [part, u, a]];
  });
  for (let k = 0; k < threads; k++) hanging(1, k / threads * TAU + 0.2, 0.86, -0.1, 2.1 + (k % 3) * 0.55, (u) => 0.075 * (1 - u * 0.75), 1);
  for (let k = 0; k < 4; k++) hanging(2, k / 4 * TAU + 0.5, 0.2, 0.35, 2.2, (u) => 0.42 * (1 - u * 0.8) * (0.7 + 0.3 * sin(u * 17 + k)), arm);
  return c.geometry({ aJelly: 3 });
}

/** A small fish, 1 long, head towards +x. aFish: along (0 nose, 1 tail), fin. */
export function fish() {
  const c = new Clay(2), body = (u) => 0.17 * pow(sin(PI * min(1, u * 0.92 + 0.06)), 0.8) * (1 - 0.35 * u);
  c.sheet(7, 7, (u, v) => { const a = v * TAU, r = body(u); return [[0.5 - u * 0.78, r * 1.25 * cos(a), r * 0.62 * sin(a)], [0, cos(a), sin(a)], [u, 0]]; });
  for (const side of [1, -1]) {                                     // the tail, and one long fin on the back
    c.sheet(2, 1, (u, v) => [[-0.24 - u * 0.3, side * u * (0.24 - v * 0.2 * (1 - u)) * (v ? 1 : 0.35), 0], [0, 0, 1], [0.8 + u * 0.3, 1]]);
  }
  c.sheet(3, 1, (u, v) => [[0.16 - u * 0.34, body(0.4 + u * 0.4) * 1.1 + v * 0.13 * (1 - u), 0], [0, 0, 1], [0.45 + u * 0.3, 1]]);
  return c.geometry({ aFish: 2 });
}

// ----- solid things share one shader; aPart: what a corner belongs to, and a number -----
export const PART = { hull: 0, metal: 1, visor: 2, lamp: 3, screw: 4, port: 5, glass: 6, paper: 7, shell: 8, pearl: 9, star: 10, trim: 11 };
export const PORTS = 8;

/** The little boat of an agent, 2.2 long, looking towards +x. Its window is its face, its portholes are its steps, the lamp is what it does. */
export function boat() {
  const c = new Clay(2), P = PART, girth = (x) => 0.6 * pow(sin(acos(max(-1, x / (x > 0 ? 0.72 : 1.05)))), 0.72);
  c.sheet(14, 18, (u, v) => {
    const a = u * PI, b = v * TAU, r = 0.6 * pow(sin(a), 0.72), x = cos(a), l = x > 0 ? 0.72 : 1.05;
    return [[x * l, r * cos(b), r * sin(b)], unit([x * 0.55 / l, sin(a) * cos(b), sin(a) * sin(b)])];
  }, [P.hull, 0]);
  c.ball([0.36, 0.05, 0], [0.62, 0.56, 0.56], 12, 20, [P.visor, 0]);
  const hoop = (x, wide, r, inside, part) => c.sheet(1, 22, (u, v) => {
    const a = v * TAU, s = inside ? -1 : 1; return [[x + u * wide, cos(a) * r, sin(a) * r], [0.1, cos(a) * s, sin(a) * s]];
  }, [part, 0]);
  hoop(0.26, 0.13, 0.595, false, P.trim); hoop(-1.2, 0.2, 0.4, false, P.trim); hoop(-1.2, 0.2, 0.36, true, P.trim);
  // the tower with its periscope, and the lamp on its arm
  c.tube([[-0.12, 0.5, 0], [-0.12, 0.76, 0]], [0.24, 0.2], 12, [P.hull, 0]); c.ball([-0.12, 0.76, 0], [0.2, 0.05, 0.2], 4, 12, [P.trim, 0]);
  c.tube([[-0.2, 0.76, 0], [-0.2, 1.06, 0], [-0.1, 1.14, 0], [0.02, 1.14, 0]], [0.035, 0.035, 0.04, 0.055], 6, [P.metal, 0]);
  c.tube([[0.1, 0.62, 0], [0.42, 0.78, 0]], [0.04, 0.04], 6, [P.metal, 0]); c.ball([0.5, 0.8, 0], [0.17, 0.14, 0.14], 6, 10, [P.lamp, 0]);
  for (let k = 0; k < 4; k++) {                                     // fins at the stern, and the screw between them
    const a = k * PI / 2 + PI / 4, d = [0, cos(a), sin(a)], n = unit(cross(d, [1, 0, 0])), turn = k * TAU / 4;
    for (const s of [1, -1]) {
      c.sheet(4, 3, (u, v) => [add(add([-0.7 - v * (0.36 - u * 0.12) - u * 0.2, 0, 0], d, 0.2 + u * 0.3), n, 0.045 * (1 - abs(v - 0.5) * 1.8) * s),
        unit(add([n[0] * s, n[1] * s, n[2] * s], [1, 0, 0], (0.5 - v) * 0.6))], [P.hull, 0]);
    }
    c.sheet(2, 1, (u, v) => { const t = turn + (v - 0.5) * 0.55;
      return [[-1.12 + (v - 0.5) * 0.12, cos(t) * u * 0.34, sin(t) * u * 0.34], [1, 0, 0]]; }, [P.screw, 0]);
  }
  c.ball([-1.1, 0, 0], [0.1, 0.07, 0.07], 5, 8, [P.metal, 0]);
  for (const z of [1, -1]) {                                        // portholes and a working arm on both sides
    for (let k = 0; k < PORTS; k++) { const x = 0.12 - k * 0.135; c.ball([x, -0.08, girth(x) * 0.985 * z], [0.052, 0.052, 0.03], 4, 8, [P.port, k]); }
    c.tube([[0.1, -0.46, 0.3 * z], [0.55, -0.62, 0.42 * z], [0.95, -0.42, 0.24 * z]], [0.05, 0.045, 0.035], 5, [P.metal, 0]);
    c.ball([0.97, -0.41, 0.23 * z], 0.075, 4, 8, [P.trim, 0]);
  }
  return c.geometry({ aPart: 2 });
}

/** The light of a lamp: a cone from the origin along +x, 1 long. */
export function cone() {
  return new Clay(0).sheet(5, 22, (u, v) => { const a = v * TAU, r = 0.03 + u * 0.27; return [[u, cos(a) * r, sin(a) * r], [-0.27, cos(a), sin(a)]];
    }).geometry();
}

/** A message in a bottle: something waits for the person. */
export function bottle() {
  const c = new Clay(2), P = PART;
  c.lathe([[0.02, -0.9], [0.42, -0.88], [0.46, -0.7], [0.46, 0.1], [0.36, 0.38], [0.17, 0.56], [0.15, 0.86], [0.19, 0.88], [0.19, 0.96], [0.12, 0.97]], 18,
    [P.glass, 0]);
  c.tube([[0, 0.86, 0], [0, 1.12, 0]], [0.13, 0.15], 10, [P.metal, 0]); c.ball([0, 1.12, 0], [0.15, 0.03, 0.15], 3, 10, [P.metal, 0]);
  return c.tube([[-0.05, -0.62, 0], [0.05, 0.2, 0]], [0.2, 0.2], 10, [P.paper, 0]).geometry({ aPart: 2 });
}

/** A giant clam with a pearl; the half with the number 1 opens. */
export function clam() {
  const c = new Clay(2);
  for (const half of [0, 1]) {
    const s = half ? 1 : -1;
    c.sheet(10, 40, (u, v) => {
      const a = v * PI, r = u * (1 + 0.07 * sin(v * TAU * 6) * u), y = s * (0.62 * (1 - u * u) + 0.1 * abs(sin(v * TAU * 3)) * u * u);
      return [[-cos(a) * r * 1.25, y, sin(a) * r * 1.15], unit([-cos(a) * u, s * 0.8, sin(a) * u])];
    }, [PART.shell, half]);
  }
  return c.ball([0, 0.02, 0.5], 0.26, 10, 16, [PART.pearl, 0]).geometry({ aPart: 2 });
}

export function seaStar() {
  const c = new Clay(2);
  for (const s of [1, -1]) {
    c.sheet(5, 50, (u, v) => {
      const a = v * TAU, arm = 0.42 + 0.58 * pow(0.5 + 0.5 * cos(a * 5), 1.4), r = u * arm;
      return [[sin(a) * r, cos(a) * r, s * 0.16 * (1 - u) * (0.6 + 0.4 * arm)], unit([sin(a) * 0.4 * u, cos(a) * 0.4 * u, s]), [PART.star, u]];
    });
  }
  return c.geometry({ aPart: 2 });
}

// ----- the floor -----
/** Loose stones. feet: [x, y, z, size, chance]. */
export function stones(feet) {
  const c = new Clay(0);
  for (const [x, y, z, size, chance] of feet) {
    const r = dice(Math.floor(chance * 1e6)), k = [1 + r() * 0.8, 0.55 + r() * 0.4, 1 + r() * 0.6], w = r() * 6;
    c.sheet(5, 8, (u, v) => {
      const a = u * PI, b = v * TAU, d = [sin(a) * cos(b), cos(a), sin(a) * sin(b)];
      const g = size * (1 + 0.16 * sin(b * 3 + w) * sin(a * 2 + w) + 0.1 * sin(b * 5 + w * 2));
      return [[x + d[0] * g * k[0], y + d[1] * g * k[1], z + d[2] * g * k[2]], unit([d[0] / k[0], d[1] / k[1], d[2] / k[2]])];
    });
  }
  return c.geometry();
}
/** Kelp: ribbons that lean with the current. feet: [x, y, z, height, chance]. aBlade: along, chance. */
export function kelp(feet) {
  const c = new Clay(5);
  for (const [x, y, z, tall, chance] of feet) {
    for (let b = 0; b < 3; b++) {
      const a = chance * 9 + b * 2.1, px = x + cos(a) * 0.4, pz = z + sin(a) * 0.4, long = tall * (0.7 + b * 0.16);
      c.sheet(14, 1, (u, v) => {
        const w = (v - 0.5) * 0.5 * pow(sin(min(1, u * 0.94 + 0.06) * PI), 0.6) * (1 + 0.25 * sin(u * 40 + b));
        return [[px + w * cos(a), y + u * long, pz + w * sin(a)], [-sin(a), 0, cos(a)], [u, chance + b * 0.3, x, y, z]];
      });
    }
  }
  return c.geometry({ aBlade: 2, aFoot: 3 });
}
/** The floor as rings around the reef, finer near the middle. height(x, z) */
export function ground(height, { rings = 44, around = 84, wide = 110 } = {}) {
  const c = new Clay(0), e = 0.12;
  c.sheet(rings, around, (u, v) => {
    const r = wide * u ** 1.9, a = v * TAU, x = cos(a) * r, z = sin(a) * r;
    return [[x, height(x, z) - 0.15, z], unit([height(x - e, z) - height(x + e, z), 2 * e, height(x, z - e) - height(x, z + e)])];
  });
  return c.geometry();
}
/** A strip of n pieces: position.x along (0..1), position.y -1 or 1. */
export function strip(n) {
  const g = new BufferGeometry(), at = [], index = [];
  for (let i = 0; i <= n; i++) { at.push(i / n, -1, 0, i / n, 1, 0); if (i < n) { const k = i * 2; index.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); } }
  g.setAttribute('position', new BufferAttribute(new Float32Array(at), 3)); g.setIndex(index); return g;
}
