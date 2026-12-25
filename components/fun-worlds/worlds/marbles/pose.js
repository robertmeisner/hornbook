// pose.js: how a figure holds itself at one moment of its work. Pure numbers but for the spark of a hammer, which the caller strikes.
const PI = Math.PI,
  POSE = { right: 0, left: 0, lean: 0, yaw: 0, pitch: 0 },
  smooth = (k) => k * k * (3 - 2 * k);

/** One that stopped lets its arms hang. */
export const HANGS = { right: -1.15, left: -1.15, lean: 0, pitch: 0, yaw: -0.7 };

/** The angles of the joints. act: what it does; phase: how often it has done it; work: it moves; the beam of the scales goes to t.beam. */
export function poseOf(t, act, work) {
  const o = POSE,
    ph = t.phase % 1;
  o.pitch = -0.12;
  o.yaw = -0.05;
  o.left = -0.5;
  if (act === 'hammer') {
    // slow lift, fast strike, a small rebound
    const a = ph < 0.62 ? smooth(ph / 0.62) : ph < 0.72 ? 1 - ((ph - 0.62) / 0.1) ** 2 : ph < 0.82 ? 0.16 * Math.sin(((ph - 0.72) / 0.1) * PI) : 0;
    o.right = -0.42 + a * 1.75;
    o.lean = -0.12 + a * 0.24;
  } else if (act === 'polish') {
    const a = t.phase * PI * 4;
    o.right = -0.42 + Math.sin(a) * 0.13;
    o.left = -0.45;
    o.lean = -0.1 + Math.cos(a) * 0.04;
    o.yaw = Math.cos(a) * 0.12;
  } else if (act === 'write') {
    o.right = -0.34 + Math.sin(t.phase * PI * 9) * 0.05;
    o.lean = -0.14;
    o.yaw = -0.05 + Math.sin(t.phase * PI * 1.3) * 0.16;
  } else if (act === 'stamp') {
    const a = Math.max(0, Math.sin(t.phase * PI * 2));
    o.right = -0.38 + a * 0.95;
    o.lean = -0.14 + a * 0.12;
  } else {
    const a = Math.sin(t.phase * PI * 2);
    o.lean = -0.16 - Math.abs(a) * 0.12;
    o.right = -0.12 + a * 0.1;
    o.left = -0.75;
    o.pitch = -0.14;
    o.yaw = a * 0.12;
    t.beam = work ? Math.sin(t.phase * PI * 1.4) * 0.13 * (0.4 + 0.6 * Math.abs(Math.sin(t.phase))) : 0.12;
  }
  return o;
}

/** Did the hammer meet the anvil since the last picture? */
export function struck(t) {
  const ph = t.phase % 1,
    last = t.last ?? ph;
  t.last = ph;
  return last < 0.72 && ph >= 0.72 && ph - last < 0.5;
}
