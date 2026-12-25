// rings.js: the rings of the dragon's body: where each of them is, how it leans, and how a piece sits on it.
import * as THREE from 'three';

export const N = 150, // rings
  HOP = 1.5; // seconds of a small jump
const M = new THREE.Matrix4();

/** Where each ring of the body is, and its three axes: T along, U out of the back, B to the side. */
export function line(dragon, fold) {
  const { P, T, U, B, base, curl, size, flight, now, t } = dragon,
    still = 1 - now.hurt * 0.85,
    amp = (0.13 * (1 - curl) + 0.035 * curl) * still * size,
    high = Math.max(0.02, now.show * fold),
    hop = dragon.hop > 0 ? Math.sin((1 - dragon.hop / HOP) * Math.PI) * 1.2 : 0;
  for (let i = 0; i < N; i++) {
    const j = i * 3,
      up = flight.on ? flight.air[i] : 0,
      breath = amp * (1 - up),
      bow = now.hurt * Math.max(0, 1 - (i / N) * 9) * size * (1 - up * 0.4);
    P[j] = base[j];
    P[j + 1] = 0.05 * (1 - up) + (base[j + 1] + Math.sin(t * 1.15 - i * 0.13) * breath - bow * 1.05 + hop * (1 + 0.3 * Math.sin(i * 0.12))) * high;
    P[j + 2] = base[j + 2] + Math.cos(t * 0.8 - i * 0.1) * breath * 0.7 + bow * 0.5;
  }
  for (let i = 0; i < N; i++) {
    const j = i * 3,
      n = Math.min(N - 1, i + 1) * 3,
      p = Math.max(0, i - 1) * 3,
      x = P[n] - P[p],
      y = P[n + 1] - P[p + 1],
      z = P[n + 2] - P[p + 2],
      l = Math.hypot(x, y, z) || 1;
    T[j] = x / l;
    T[j + 1] = y / l;
    T[j + 2] = z / l;
  }
  let ux = 0,
    uy = 1,
    uz = 0;
  for (let i = 0; i < N; i++) {
    const j = i * 3,
      x = T[j],
      y = T[j + 1],
      z = T[j + 2],
      a = Math.max(0, i - 4) * 3,
      b = Math.min(N - 1, i + 4) * 3,
      lean = flight.on ? flight.air[i] * 0.32 : 0; // in the air it leans into its curves
    uy += 0.16 * (1 - Math.abs(y)) * (uy < 0 ? 2 : 1);
    uz += 0.035;
    ux += (T[b] - T[a]) * lean;
    uy += (T[b + 1] - T[a + 1]) * lean * 0.3;
    uz += (T[b + 2] - T[a + 2]) * lean;
    const d = ux * x + uy * y + uz * z;
    ux -= x * d;
    uy -= y * d;
    uz -= z * d;
    const l = Math.hypot(ux, uy, uz) || 1;
    ux /= l;
    uy /= l;
    uz /= l;
    U[j] = ux;
    U[j + 1] = uy;
    U[j + 2] = uz;
    B[j] = y * uz - z * uy;
    B[j + 1] = z * ux - x * uz;
    B[j + 2] = x * uy - y * ux;
  }
}

/**
 * The matrix of a piece on ring i, turned by `pitch` around the axis across the body; the answer is used again. lift: so far out of its back; flat: how
 * wide it is; drop: so far along its own upward axis.
 */
export function ringAt(dragon, i, pitch, size, lift, flat, drop) {
  const { P, T, U, B } = dragon,
    e = M.elements,
    c = Math.cos(pitch),
    s = Math.sin(pitch);
  for (let v = 0, j = i * 3; v < 3; v++, j++) {
    const up = U[j] * c + T[j] * s;
    e[v] = (U[j] * s - T[j] * c) * size;
    e[4 + v] = up * size;
    e[8 + v] = -B[j] * size * flat;
    e[12 + v] = P[j] + U[j] * lift + up * drop;
  }
  e[3] = e[7] = e[11] = 0;
  e[13] = Math.max(0.1, e[13]);
  e[15] = 1;
  return M;
}
