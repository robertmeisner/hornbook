// pins.js: which pin of the drum stands for which test file, and which of them show that they failed. Pure numbers.

export const PIN_ROWS = 64;
// Scattered like those of a real music box, yet every row has its turn: the bits of the number are read backwards.
const flip = (n) => ((n & 1) << 5) | ((n & 2) << 3) | ((n & 4) << 1) | ((n & 8) >> 1) | ((n & 16) >> 3) | ((n & 32) >> 5);
/** In which of the 64 rows around the drum the pin of a test file stands. */
export const pinRow = (i) => (flip(i & 63) + (i >> 6) * 11) & 63;
/** Which pin of a block of 64 stands in a row. */
export const pinInRow = (block, row) => block * 64 + flip((row - block * 11) & 63);

/**
 * The n pins that stand for failed files, spread over the drum of `count` pins, each in a row that looks at the viewer; `from`: how far the drum has turned.
 * Which pin a file has is not recorded, so these are ones that can be seen.
 */
export function hurtPins(n, count, from) {
  const out = new Set(),
    most = Math.min(n, count);
  for (let i = 0; i < most; i++) {
    const row = ((Math.round(((0.95 + (i % 12) * 0.12 - from) / (Math.PI * 2)) * PIN_ROWS) % PIN_ROWS) + PIN_ROWS) % PIN_ROWS,
      share = ((i + 0.5) / most) * 0.7 + 0.15;
    let pin = Math.min(count - 1, pinInRow(Math.floor((share * count) / 64), row));
    while (out.has(pin)) pin = (pin + 1) % count;
    out.add(pin);
  }
  return out;
}
/** What the graphics card is told of each pin: its share of the drum, its angle, its turn among those that can pass, and whether it failed. */
export function pinNumbers(count, hurt) {
  const a = new Float32Array(count * 4);
  let turn = 0;
  for (let i = 0; i < count; i++) {
    const bad = hurt.has(i);
    a.set([(i + 0.5) / count, (pinRow(i) * Math.PI * 2) / PIN_ROWS, (bad ? count : turn++) + 0.5, bad ? 1 : 0], i * 4);
  }
  return a;
}
