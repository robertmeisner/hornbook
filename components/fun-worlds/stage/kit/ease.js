// ease.js: small numbers every world needs. Pure: no three.js, no page.

export const TAU = Math.PI * 2;
export const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
export const mix = (a, b, k) => a + (b - a) * k;
/** 0 below `a`, 1 above `b`, soft in between. */
export const smooth = (x, a = 0, b = 1) => { const k = clamp((x - a) / (b - a)); return k * k * (3 - 2 * k); };
/** Slow at both ends, for a flight of known length. */
export const glide = (x) => { const k = clamp(x); return k * k * k * (k * (k * 6 - 15) + 10); };
/** A little too far and back, for things that pop up. Ends exactly at 1. */
export const spring = (x) => (x >= 1 ? 1 : x <= 0 ? 0 : 1 - Math.cos(x * 7.5) * Math.exp(-x * 4.6) * (1 - x));
/** Moves `a` towards `b`; the same at 30 and at 60 pictures a second. `rate`: 1 is slow, 4 brisk, 10 at once. */
export const near = (a, b, rate, dt) => a + (b - a) * (1 - Math.exp(-dt * rate));

/** The same number between 0 and 1 for the same text, on every computer and in every visit. */
export function hash(text) {
  let h = 2166136261;
  for (const c of String(text)) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

/** A row of chance numbers that is the same in every visit. */
export function dice(seed = 1) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** The hour of a moment where the reader is, and how bright the day is then: { hour: 0..24, day: 0..1, dusk: 0..1 }. */
export function daylight(at) {
  const d = new Date(at), hour = d.getHours() + d.getMinutes() / 60;
  const day = smooth(Math.sin((hour - 6) / 12 * Math.PI), -0.25, 0.45);
  return { hour, day, dusk: clamp(Math.exp(-((hour - 7) ** 2) / 2) + Math.exp(-((hour - 18) ** 2) / 2)) };
}
