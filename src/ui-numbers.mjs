// DH-1836: the one form of each kind of number on every hb ui view: money, token counts, durations and percentages.
// Command-line output keeps its own forms (src/costs.mjs, src/limits.mjs, src/archon.mjs, bin/hb.mjs).

// DH-1766: '45 s', '9 min 35 s', '1 h 05 min'; a time above zero that rounds to 0 s reads 'under 1 s'. The page's counting
// clocks (src/ui-shell.mjs, src/ui-live.mjs) run this function's own source in the browser, so it stays self-contained.
export function duration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return null;
  const s = Math.round(ms / 1000);
  if (s < 60) return s === 0 && ms > 0 ? 'under 1 s' : `${s} s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m} min ${String(s % 60).padStart(2, '0')} s` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}

// DH-1905: each number of a headline figure's text or markup joined to the unit after it, so it wraps only between parts.
// The page's clock (src/ui-shell.mjs) runs this function's own source too, so it stays self-contained.
export const unitsJoined = (text) => text.replace(/(\d) (?=[^\d\s<])/g, '$1\u00a0');

// DH-2966: each number of a text in a slot of its own, which the top bar gives a fixed smallest width, so a figure that
// changes moves no word. The live script (src/ui-live.mjs) runs this function's own source too.
export const figures = (text) => text.replace(/\d+(?:\.\d+)?/g, '<span class="fig">$&</span>');

// Dollars and cents; a cost above zero that rounds to $0.00 is never shown as free.
export const money = (usd) => (typeof usd !== 'number' ? null : usd > 0 && usd.toFixed(2) === '0.00' ? 'under $0.01' : `$${usd.toFixed(2)}`);

// A token count: under 1,000 the exact number, else one decimal with k, M or B ('1.0k', '6.5M'), taking the next unit
// when the decimal rounds up to 1,000 of this one (999,950 reads '1.0M').
export function tokenText(n) {
  if (Math.abs(n) < 1000) return String(n);
  let i = 0;
  let v = n / 1000;
  while (i < 2 && Math.abs(Number(v.toFixed(1))) >= 1000) { v /= 1000; i++; }
  return `${v.toFixed(1)}${'kMB'[i]}`;
}
// The short form in markup, the exact count and the word tokens on hover; its text needs no escaping.
export const tokens = (n) => `<span title="${Number(n).toLocaleString('en-US')} tokens">${tokenText(n)}</span>`;

// A whole percentage with no space before the sign: percent(64.2) is '64%'.
export const percent = (points) => `${Math.round(points)}%`;
