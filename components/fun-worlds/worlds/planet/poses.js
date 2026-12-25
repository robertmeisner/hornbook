// poses.js: how a robot stands at time t at each kind of work: lean, look, nod, arms as [forward, turn, out], legs, and the tool in the right hand. Pure.
const { sin, cos, abs, max } = Math;

export const POSES = {
  build: (t) => {
    const s = sin(t * 5.2);
    return {
      lean: 0.16,
      z: s * 0.025,
      nod: 0.2,
      look: 0.15,
      right: [-0.95 + s * 0.38, 0, 0.05],
      left: [-0.8, 0, -0.15],
      tool: 'saw',
      grip: [1 - s * 0.38, 0, 0],
      legL: 0.18,
      legR: -0.18,
    };
  },
  repair: (t) => {
    const s = sin(t * 4);
    return {
      lean: 0.1,
      turn: 0.5,
      nod: 0.08,
      right: [-1.5, 0.5 + s * 0.3, -0.1],
      left: [-1.1, -0.3, 0],
      tool: 'wrench',
      grip: [1.2, 0, s * 0.7],
      y: abs(s) * 0.015,
    };
  },
  review: (t) => {
    const s = sin(t * 0.9),
      w = t * 1.7;
    return {
      lean: 0.14 + s * 0.05,
      turn: 0.35,
      nod: 0.02 + sin(t * 0.7) * 0.12,
      tilt: sin(t * 0.5) * 0.14,
      y: abs(sin(w)) * 0.02,
      right: [-1.75 + s * 0.12, -0.55, -0.35],
      left: [0.35, 0, 0.25],
      tool: 'loupe',
      grip: [1.65, 0, 0],
      legL: sin(w) * 0.25,
      legR: -sin(w) * 0.25,
    };
  },
  draft: (t) => {
    const s = sin(t * 3.1),
      c = cos(t * 1.9);
    return {
      turn: 0.35,
      nod: 0.05 * c - 0.05,
      look: 0.1,
      right: [-1.55 + s * 0.16, 0.25 + c * 0.2, 0],
      left: [0.2, 0, 0.3],
      tool: 'pencil',
      grip: [1.5, 0, 0.2],
    };
  },
  question: (t) => {
    const s = sin(t * 0.8);
    return {
      turn: 0.4 + s * 0.08,
      lean: 0.12,
      nod: sin(t * 0.6) * 0.1,
      tilt: sin(t * 0.45) * 0.16,
      right: [-1.6 + s * 0.12, 0.1 + s * 0.25, -0.1],
      left: [-2.35, 0.9, -0.1],
      tool: 'loupe',
      grip: [1.55, 0, 0],
    };
  },
  settle: (t) => ({
    turn: 0.3,
    tilt: 0.16 + sin(t * 0.8) * 0.06,
    nod: -0.06,
    right: [-1.4 + sin(t * 2.4) * 0.12, 0.3, 0],
    left: [-2.5, 0.75, -0.25],
    tool: 'pencil',
    grip: [1.45, 0, 0.3],
  }),
  check: (t) => ({
    nod: 0.12 + sin(t * 1.1) * 0.12,
    look: sin(t * 0.55) * 0.45,
    right: [-1.15, -0.5, -0.25],
    left: [-1.25 + max(0, sin(t * 2.6)) * 0.25, 0.6, -0.1],
    tool: 'list',
    grip: [0.75, 0, 0],
  }),
  merge: (t) => {
    const s = sin(t * 2.2);
    return { roll: s * 0.1, y: abs(s) * 0.03, right: [-0.9, 0.5, 0.9 + s * 0.1], left: [-0.9, -0.5, 0.9 - s * 0.1], nod: 0.05, look: s * 0.35 };
  },
  stopped: (t) => ({ sit: true, y: -0.17, lean: 0.12, nod: 0.38 + sin(t * 0.8) * 0.02, right: [-0.5, 0, 0.1], left: [-0.5, 0, 0.1] }),
  sign: (t) => {
    const s = sin(t * 7);
    return {
      y: max(0, sin(t * 3)) * 0.07,
      look: sin(t * 0.7) * 0.25,
      tilt: sin(t * 1.5) * 0.08,
      right: [-2.7, 0, 0.35],
      left: [-2.7 + s * 0.12, 0, 0.55 + s * 0.25],
      tool: 'sign',
      grip: [2.7, 0, -0.28],
    };
  },
  wave: (t) => {
    const s = sin(t * 14) * 0.3;
    return { right: [-2.8, 0, 0.3 + s], left: [-2.8, 0, 0.3 - s], nod: -0.15 };
  },
  walk: (t) => {
    const s = sin(t * 11);
    return { lean: 0.12, y: abs(s) * 0.05, right: [-s * 0.6, 0, 0.15], left: [s * 0.6, 0, 0.15], legL: -s * 0.6, legR: s * 0.6 };
  },
};
