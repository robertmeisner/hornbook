// rings.js: where finished work lies: one ring upon the other round the inside of the glass column. Pure numbers.

/** Places for n marbles on the wall of a glass column, from below. The marbles are as big as the number allows. */
export function rings(n, { r, h }, most = 0.14) {
  let m = Math.min(most, r * 0.13),
    per,
    step;
  for (; ; m *= 0.985) {
    per = Math.floor((Math.PI * 2 * (r - m * 1.35)) / (m * 2.03));
    step = m * 1.78;
    if (Math.ceil(n / per) * step < h - 0.1 || m < 0.02) break;
  }
  return {
    r: m,
    per,
    step,
    radius: r - m * 1.35,
    at(i) {
      const row = Math.floor(i / per);
      return { angle: ((i - row * per + (row % 2) * 0.5) / per) * Math.PI * 2, y: m + row * step };
    },
  };
}

/** A strip for each day: which colour it has, from 0 (long ago) to 1 (yesterday); today is 2. */
export function ages(days, today) {
  const old = days.filter((d) => d.day !== today).length;
  return days.map((d, i) => (d.day === today ? 2 : old > 1 ? Math.min(1, i / (old - 1)) : 1));
}
